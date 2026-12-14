import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// End-to-end money and voucher rules: real Express routes, real SQL on PGlite with the real migrations. Only the booth's device
// authentication, the subscription lock and the calls to DOKU's servers are replaced. Skips itself without PGlite.

const spec = process.env.PGLITE_MODULE ?? "@electric-sql/pglite";
let PGlite: (new () => { exec(sql: string): Promise<unknown> }) | null = null;
try {
  PGlite = ((await import(/* @vite-ignore */ spec)) as { PGlite: typeof PGlite }).PGlite;
} catch {
  PGlite = null;
}

const holder: { db?: unknown } = {};
vi.mock("../db/client.js", () => ({ get db() { return holder.db; }, client: { end: async () => undefined } }));

const T = "00000000-0000-0000-0000-0000000000b1";
const OTHER = "00000000-0000-0000-0000-0000000000b2";
const ADMIN = "00000000-0000-0000-0000-0000000000d1";
const BOOTH_A = "00000000-0000-0000-0000-00000000aa01";
const BOOTH_B = "00000000-0000-0000-0000-00000000aa02";
const FOREIGN_BOOTH = "00000000-0000-0000-0000-00000000aa99";
const PKG = "00000000-0000-0000-0000-00000000bb01";
const LEGACY = "40000000-0000-0000-0000-00000000000";

// The booth's identity comes from authentication; tests pick it with a header that stands in for the paired kiosk key.
vi.mock("../middleware/kioskAuth.js", () => ({
  requireKioskAuth: (req: any, res: any, next: () => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const booth = String(req.headers["x-test-booth"] ?? "");
    if (!booth) return res.status(401).json({ error: "kiosk" });
    req.tenantId = T; req.kioskKeyId = booth; next();
  },
  requireKioskAuthUpload: (_r: unknown, _s: unknown, next: () => void) => next(),
  clearKioskAuthCache: () => undefined,
}));
vi.mock("../middleware/requireActiveSubscription.js", () => ({ requireActiveSubscription: (_r: unknown, _s: unknown, next: () => void) => next() }));

const dokuPaid = new Set<string>();
vi.mock("../lib/doku.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/doku.js")>()),
  createDokuCheckout: async (_cfg: unknown, input: { invoiceNumber: string }) => ({ url: `https://pay.test/${input.invoiceNumber}` }),
  dokuInvoicePaid: async (_cfg: unknown, invoice: string) => dokuPaid.has(invoice),
}));

const SECRET = "doku-test-secret";

describe.skipIf(!PGlite)("finance: money book, vouchers per booth, cashier accounts (real SQL, real HTTP)", () => {
  let server: ReturnType<ReturnType<typeof express>["listen"]>;
  let base = "";
  let owner = "";
  let pg: { exec(sql: string): Promise<unknown> };
  let db: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  let schema: typeof import("../db/schema.js");
  let doku: typeof import("../lib/doku.js");
  let legacyRows: Record<string, unknown>[] = [];

  type Opts = { token?: string; booth?: string; headers?: Record<string, string>; raw?: string };
  const call = async (method: string, p: string, body?: unknown, opts: Opts = {}) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { "Content-Type": "application/json", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...(opts.booth ? { "x-test-booth": opts.booth } : {}), ...(opts.headers ?? {}) },
      body: opts.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { json = await res.json(); } catch { json = undefined; }
    return { status: res.status, json };
  };
  const asOwner = (method: string, p: string, body?: unknown) => call(method, p, body, { token: owner });

  const newSession = async (booth: string, total: number, over: Record<string, unknown> = {}) => {
    const [row] = await db.insert(schema.sessions).values({ tenantId: T, kioskKeyId: booth, packageId: PKG, totalAmount: String(total), ...over }).returning();
    return row.id as string;
  };
  const sessionRow = async (id: string) => (await db.select().from(schema.sessions)).find((s: { id: string }) => s.id === id);
  const voucherRow = async (code: string) => (await db.select().from(schema.vouchers)).find((v: { code: string }) => v.code === code);
  const book = async (where: (r: any) => boolean = () => true): Promise<any[]> => (await db.select().from(schema.paymentRecords)).filter(where); // eslint-disable-line @typescript-eslint/no-explicit-any
  const makeVoucher = async (code: string, extra: Record<string, unknown> = {}) => {
    const r = await asOwner("POST", "/vouchers", { code, discountType: "free", discountValue: 0, ...extra });
    expect(r.status).toBe(201);
    return r.json;
  };

  const dokuWebhook = async (invoice: string, amount: number) => {
    const target = `/api/payment/webhook/doku/${T}`;
    const raw = JSON.stringify({ order: { invoice_number: invoice, amount }, transaction: { status: "SUCCESS", original_request_id: `REQ-${invoice.slice(-6)}`, date: "2026-11-29T03:00:00Z" }, channel: { id: "QRIS" } });
    const parts = { clientId: "BRN-1", requestId: "r-1", timestamp: "2026-11-29T03:00:00Z" };
    return call("POST", `/payment/webhook/doku/${T}`, undefined, {
      raw, headers: { "client-id": parts.clientId, "request-id": parts.requestId, "request-timestamp": parts.timestamp, signature: doku.signDoku(SECRET, { ...parts, target, body: raw }) },
    });
  };

  beforeAll(async () => {
    process.env.JWT_SECRET = "integration-test-secret";
    delete process.env.PAYMENT_DEMO_MODE;
    pg = new PGlite!();
    const dir = path.resolve(__dirname, "../db/migrations");
    const journal = JSON.parse(fs.readFileSync(path.join(dir, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
    const apply = async (tag: string) => {
      for (const stmt of fs.readFileSync(path.join(dir, `${tag}.sql`), "utf8").split("--> statement-breakpoint")) if (stmt.trim()) await pg.exec(stmt);
    };
    for (const { tag } of journal.entries) if (tag < "0058") await apply(tag);
    // Data as it existed BEFORE the money book, so the backfill in 0058 is tested on it.
    await pg.exec(`
      INSERT INTO platform_settings (default_trial_days) VALUES (14);
      INSERT INTO tenants (id, name, slug) VALUES ('${T}', 'Studio Uji', 'studio-uji'), ('${OTHER}', 'Studio Lain', 'studio-lain');
      INSERT INTO admins (id, tenant_id, email, password_hash) VALUES ('${ADMIN}', '${T}', 'budi@x.com', 'x');
      INSERT INTO kiosk_keys (id, tenant_id, label, key_hash) VALUES ('${BOOTH_A}', '${T}', 'Booth A', 'ha'), ('${BOOTH_B}', '${T}', 'Booth B', 'hb'), ('${FOREIGN_BOOTH}', '${OTHER}', 'Booth lain', 'hz');
      INSERT INTO packages (id, tenant_id, name, price, photo_count) VALUES ('${PKG}', '${T}', 'Paket Foto', 30000, 4);
      INSERT INTO vouchers (tenant_id, code, voucher_type, cash_amount, invoice_number, created_at) VALUES ('${T}', 'CASH-LAMA0001', 'cash', 25000, 'CASH-20260101-LAMA0001', '2026-01-01 02:00:00');
      INSERT INTO sessions (id, tenant_id, payment_method, payment_status, total_amount, xendit_invoice_id, additional_prints_paid, created_at) VALUES
        ('${LEGACY}1', '${T}', 'doku', 'success', 30000, '${LEGACY}1-q-abc|REF9', 0, '2026-01-01 03:00:00'),
        ('${LEGACY}2', '${T}', 'event', 'success', 15000, NULL, 1, '2026-01-01 04:00:00'),
        ('${LEGACY}3', '${T}', 'voucher', 'success', 0, NULL, 0, '2026-01-01 05:00:00'),
        ('${LEGACY}4', '${T}', 'cash', 'success', 25000, NULL, 0, '2026-01-01 06:00:00'),
        ('${LEGACY}5', '${T}', 'qris', 'expired', 30000, 'xnd-1', 0, '2026-01-01 07:00:00');
    `);
    for (const { tag } of journal.entries) if (tag >= "0058") await apply(tag);

    const { drizzle } = await import("drizzle-orm/pglite");
    schema = await import("../db/schema.js");
    db = drizzle(pg as never, { schema });
    holder.db = db;
    legacyRows = await book();

    doku = await import("../lib/doku.js");
    const { encryptSecret } = await import("../lib/secretBox.js");
    await db.insert(schema.tenantSettings).values({ tenantId: T, cashPaymentEnabled: true, paymentProvider: "doku", dokuClientId: "BRN-1", dokuSecretKeyEnc: encryptSecret(SECRET), dokuEnvironment: "production", additionalPrintPrice: "15000" });

    const { paymentRouter } = await import("./payment.js");
    const { vouchersRouter } = await import("./vouchers.js");
    const { posRouter } = await import("./pos.js");
    const { crewRouter, crewAuthRouter } = await import("./crew.js");
    const { financeRouter } = await import("./finance.js");
    const { signAdminToken } = await import("../lib/jwt.js");
    owner = signAdminToken({ adminId: ADMIN, tenantId: T });
    const app = express();
    app.use(express.json({ verify: (req, _res, buf) => { (req as { rawBody?: string }).rawBody = buf.toString("utf8"); } }));
    app.use("/api/payment", paymentRouter);
    app.use("/api/vouchers", vouchersRouter);
    app.use("/api/pos", posRouter);
    app.use("/api/crew", crewRouter);
    app.use("/api/crew-auth", crewAuthRouter);
    app.use("/api/finance", financeRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  }, 120_000);

  afterAll(() => { server?.close(); holder.db = undefined; });

  describe("migration 0058 backfill", () => {
    it("books old money once, marks it estimated, and never counts a redeemed cash code twice", () => {
      const view = legacyRows.map((r) => [r.source, r.method, Number(r.amount), r.estimated]).sort((a, b) => Number(a[2]) - Number(b[2]));
      expect(view).toEqual([
        ["additional_print", "unknown", 15000, true], // money on a free event session: the way it was paid was never stored
        ["cash_invoice", "cash", 25000, true], // booked at the invoice, NOT again at session ...4 that used it
        ["session", "qris", 30000, true],
      ]);
      expect(legacyRows.find((r) => r.method === "qris")).toMatchObject({ ref: `doku:${LEGACY}1-q-abc`, gatewayTxnId: "REF9", provider: "doku" });
    });
  });

  describe("redeeming a voucher", () => {
    it("never touches a session that is already paid", async () => {
      await makeVoucher("GRATIS1");
      const id = await newSession(BOOTH_A, 30000, { paymentStatus: "success", paymentMethod: "doku" });
      const r = await call("POST", "/payment/voucher", { sessionId: id, code: "GRATIS1" }, { booth: BOOTH_A });
      expect(r.status).toBe(409);
      expect(await sessionRow(id)).toMatchObject({ paymentMethod: "doku", paymentStatus: "success", totalAmount: "30000.00" });
      expect((await voucherRow("GRATIS1")).usedCount).toBe(0);
    });

    it("a new QR cannot put a paid session back to pending", async () => {
      const id = await newSession(BOOTH_A, 30000, { paymentStatus: "success", paymentMethod: "cash" });
      expect((await call("POST", "/payment/qris", { sessionId: id }, { booth: BOOTH_A })).status).toBe(409);
      expect(await sessionRow(id)).toMatchObject({ paymentStatus: "success", paymentMethod: "cash" });
    });

    it("does not stack discounts, but lets a cash code pay the remainder", async () => {
      await makeVoucher("HALF1", { discountType: "percent", discountValue: 50 });
      await makeVoucher("HALF2", { discountType: "percent", discountValue: 50 });
      const id = await newSession(BOOTH_A, 30000);
      expect((await call("POST", "/payment/voucher", { sessionId: id, code: "HALF1" }, { booth: BOOTH_A })).json.amount).toBe(15000);
      expect((await call("POST", "/payment/voucher", { sessionId: id, code: "HALF2" }, { booth: BOOTH_A })).status).toBe(409);
      const cash = await asOwner("POST", "/vouchers/cash", { amount: 15000 });
      expect((await call("POST", "/payment/voucher", { sessionId: id, code: cash.json.code }, { booth: BOOTH_A })).status).toBe(200);
      expect(await sessionRow(id)).toMatchObject({ paymentStatus: "success", paymentMethod: "cash", totalAmount: "15000.00" });
    });

    it("two codes arriving together: only one is used", async () => {
      await makeVoucher("RACE1");
      await makeVoucher("RACE2");
      const id = await newSession(BOOTH_A, 30000);
      const results = await Promise.all(["RACE1", "RACE2"].map((code) => call("POST", "/payment/voucher", { sessionId: id, code }, { booth: BOOTH_A })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await voucherRow("RACE1")).usedCount + (await voucherRow("RACE2")).usedCount).toBe(1);
    });
  });

  describe("cash codes", () => {
    it("cannot be created with a booth key alone", async () => {
      expect((await call("POST", "/vouchers/cash", { amount: 99000 }, { booth: BOOTH_A })).status).toBe(401);
    });

    it("can be typed without its CASH- prefix", async () => {
      const made = await asOwner("POST", "/vouchers/cash", { amount: 30000 });
      const id = await newSession(BOOTH_A, 30000);
      expect((await call("POST", "/payment/voucher", { sessionId: id, code: made.json.code.slice(5).toLowerCase() }, { booth: BOOTH_A })).status).toBe(200);
      expect(await sessionRow(id)).toMatchObject({ paymentStatus: "success", voucherCode: made.json.code });
    });

    it("is money when the crew takes it, and nothing more when the booth redeems it", async () => {
      const made = await asOwner("POST", "/vouchers/cash", { amount: 30000, customerName: "Rina" });
      expect(await book((r) => r.voucherId === made.json.id)).toMatchObject([{ source: "cash_invoice", method: "cash", amount: "30000.00", cashierName: "budi@x.com" }]);
      const before = (await book()).length;
      const id = await newSession(BOOTH_A, 30000);
      expect((await call("POST", "/payment/voucher", { sessionId: id, code: made.json.code }, { booth: BOOTH_A })).status).toBe(200);
      expect((await book()).length).toBe(before);
    });
  });

  describe("vouchers per booth (enforced by the server)", () => {
    it("works only on the listed booth, and a refused try does not use it up", async () => {
      await makeVoucher("ONLYA", { boothScope: "selected", boothIds: [BOOTH_A] });
      const atB = await newSession(BOOTH_B, 30000);
      // The session claims nothing: the booth is whoever authenticated, here booth B.
      const refused = await call("POST", "/payment/voucher", { sessionId: atB, code: "ONLYA", kioskKeyId: BOOTH_A }, { booth: BOOTH_B });
      expect(refused.status).toBe(403);
      expect((await voucherRow("ONLYA")).usedCount).toBe(0);
      const atA = await newSession(BOOTH_A, 30000);
      expect((await call("POST", "/payment/voucher", { sessionId: atA, code: "ONLYA" }, { booth: BOOTH_A })).status).toBe(200);
      expect((await db.select().from(schema.voucherRedemptions)).find((r: { sessionId: string }) => r.sessionId === atA).kioskKeyId).toBe(BOOTH_A);
    });

    it("applies to extra prints too", async () => {
      await makeVoucher("PRINTA", { boothScope: "selected", boothIds: [BOOTH_A] });
      const id = await newSession(BOOTH_B, 30000, { paymentStatus: "success" });
      const body = { sessionId: id, code: "PRINTA", quantity: 1 };
      expect((await call("POST", "/payment/additional-print/voucher", body, { booth: BOOTH_B })).status).toBe(403);
      expect((await sessionRow(id)).additionalPrintsPaid).toBe(0);
      expect((await call("POST", "/payment/additional-print/voucher", body, { booth: BOOTH_A })).status).toBe(200);
      expect((await sessionRow(id)).additionalPrintsPaid).toBe(1);
    });

    it("rejects another tenant's booth and an empty list", async () => {
      const bad = { code: "BAD1", discountType: "free", discountValue: 0, boothScope: "selected" };
      expect((await asOwner("POST", "/vouchers", { ...bad, boothIds: [FOREIGN_BOOTH] })).status).toBe(400);
      expect((await asOwner("POST", "/vouchers", { ...bad, boothIds: [] })).status).toBe(400);
    });

    it("stays valid NOWHERE when its only booth is deleted", async () => {
      await pg.exec(`INSERT INTO kiosk_keys (id, tenant_id, label, key_hash) VALUES ('00000000-0000-0000-0000-00000000aa03', '${T}', 'Booth C', 'hc')`);
      await makeVoucher("ONLYC", { boothScope: "selected", boothIds: ["00000000-0000-0000-0000-00000000aa03"] });
      await pg.exec(`DELETE FROM kiosk_keys WHERE id = '00000000-0000-0000-0000-00000000aa03'`);
      const id = await newSession(BOOTH_A, 30000);
      expect((await call("POST", "/payment/voucher", { sessionId: id, code: "ONLYC" }, { booth: BOOTH_A })).status).toBe(403);
    });

    it("can be changed from selected back to every booth", async () => {
      const v = await makeVoucher("MOVE1", { boothScope: "selected", boothIds: [BOOTH_A] });
      expect((await asOwner("PATCH", `/vouchers/${v.id}`, { boothScope: "all" })).json).toMatchObject({ boothScope: "all", boothIds: [] });
      const id = await newSession(BOOTH_B, 30000);
      expect((await call("POST", "/payment/voucher", { sessionId: id, code: "MOVE1" }, { booth: BOOTH_B })).status).toBe(200);
    });
  });

  describe("gateway payments", () => {
    const startQris = async (id: string) => (await call("POST", "/payment/qris", { sessionId: id }, { booth: BOOTH_A })).json.invoiceId as string;

    it("books a DOKU payment once, with what is needed to find it in DOKU", async () => {
      const id = await newSession(BOOTH_A, 30000);
      const invoice = await startQris(id);
      expect((await dokuWebhook(invoice, 30000)).status).toBe(200);
      await dokuWebhook(invoice, 30000); // re-delivered
      const rows = await book((r) => r.sessionId === id);
      expect(rows).toMatchObject([{ method: "qris", provider: "doku", amount: "30000.00", gatewayRef: invoice, kioskKeyId: BOOTH_A, flag: null, confirmedVia: "webhook" }]);
      expect(rows[0].gatewayDetails).toMatchObject({ channel: "QRIS" });
      expect(rows[0].gatewayTxnId).toMatch(/^REQ-/);
    });

    it("a second QR paid for the same session is kept and flagged for follow-up", async () => {
      const id = await newSession(BOOTH_A, 30000);
      const first = await startQris(id);
      await new Promise((r) => setTimeout(r, 5));
      const second = await startQris(id);
      await dokuWebhook(second, 30000);
      await dokuWebhook(first, 30000);
      expect((await book((r) => r.sessionId === id)).map((r) => [r.gatewayRef, r.flag])).toEqual([[second, null], [first, "duplicate"]]);
    });

    it("an underpayment does not complete the session but is not lost", async () => {
      const id = await newSession(BOOTH_A, 30000);
      await dokuWebhook(await startQris(id), 1000);
      expect((await sessionRow(id)).paymentStatus).toBe("pending");
      expect(await book((r) => r.sessionId === id)).toMatchObject([{ flag: "underpaid", amount: "1000.00" }]);
    });

    it("the paid session invoice never pays for an extra print", async () => {
      const id = await newSession(BOOTH_A, 30000);
      const sessionInvoice = await startQris(id);
      dokuPaid.add(sessionInvoice); // DOKU rightly says the ORIGINAL invoice is paid
      expect((await call("GET", `/payment/status/${id}`, undefined, { booth: BOOTH_A })).json.status).toBe("success");
      const extra = (await call("POST", "/payment/additional-print", { sessionId: id, quantity: 2 }, { booth: BOOTH_A })).json.invoiceId as string;
      await new Promise((r) => setTimeout(r, 4100)); // the status check asks DOKU at most every 4 s
      const waiting = await call("GET", `/payment/status/${id}`, undefined, { booth: BOOTH_A });
      expect(waiting.json).toMatchObject({ status: "pending", additionalPrintsPaid: 0, additionalPrintsPending: 2 });
      await dokuWebhook(sessionInvoice, 30000); // a re-delivery of the old payment
      expect((await sessionRow(id)).additionalPrintsPaid).toBe(0);
      dokuPaid.add(extra);
      await new Promise((r) => setTimeout(r, 4100));
      expect((await call("GET", `/payment/status/${id}`, undefined, { booth: BOOTH_A })).json).toMatchObject({ status: "success", additionalPrintsPaid: 2 });
      expect((await book((r) => r.sessionId === id)).map((r) => [r.source, Number(r.amount)])).toEqual([["session", 30000], ["additional_print", 30000]]);

      // ...and a re-delivery of that extra-print invoice cannot pay a LATER extra print.
      await call("POST", "/payment/additional-print", { sessionId: id, quantity: 1 }, { booth: BOOTH_A });
      await dokuWebhook(extra, 30000);
      expect(await sessionRow(id)).toMatchObject({ additionalPrintsPaid: 2, additionalPrintsPending: 1 });
    }, 20_000);
  });

  describe("wallet of a platform-settled tenant", () => {
    const credits = async (id: string): Promise<[string, number][]> => (await db.select().from(schema.walletLedger)).filter((w: { sessionId: string }) => w.sessionId === id).map((w: { ref: string; grossAmount: string }) => [w.ref.slice(id.length + 1).split(":")[0], Number(w.grossAmount)]);
    const startQris = async (id: string) => (await call("POST", "/payment/qris", { sessionId: id }, { booth: BOOTH_A })).json.invoiceId as string;

    beforeAll(async () => {
      const { encryptSecret } = await import("../lib/secretBox.js");
      await db.update(schema.platformSettings).set({ dokuClientId: "BRN-1", dokuSecretKeyEnc: encryptSecret(SECRET), dokuEnvironment: "production" });
      await pg.exec(`UPDATE tenants SET qris_settlement = 'platform' WHERE id = '${T}'`);
    });
    afterAll(async () => { await pg.exec(`UPDATE tenants SET qris_settlement = 'direct' WHERE id = '${T}'`); });

    it("also owes the tenant a second payment for the same session, once", async () => {
      const id = await newSession(BOOTH_A, 30000);
      const first = await startQris(id);
      await new Promise((r) => setTimeout(r, 5));
      const second = await startQris(id);
      await dokuWebhook(second, 30000);
      await dokuWebhook(first, 30000);
      await dokuWebhook(first, 30000); // re-delivered
      await dokuWebhook(second, 30000);
      expect(await credits(id)).toEqual([["session", 30000], ["extra", 30000]]);
    });

    it("owes an underpayment too, since the money arrived", async () => {
      const id = await newSession(BOOTH_A, 30000);
      await dokuWebhook(await startQris(id), 1000);
      expect(await credits(id)).toEqual([["extra", 1000]]);
    });

    it("never re-credits a payment the old code may already have credited", async () => {
      const id = await newSession(BOOTH_A, 30000, { paymentStatus: "success", paymentMethod: "doku" });
      await db.insert(schema.walletLedger).values({ tenantId: T, kind: "payment", sessionId: id, ref: `${id}:session`, grossAmount: "30000", netAmount: "29790" });
      await db.insert(schema.paymentRecords).values({ tenantId: T, ref: `backfill:session:${id}`, source: "session", method: "qris", provider: "xendit", amount: "30000", sessionId: id, estimated: true });
      await dokuWebhook(`${id}-q-oldone`, 30000);
      expect(await credits(id)).toEqual([["session", 30000]]);
      expect((await book((r) => r.sessionId === id)).map((r) => r.flag)).toEqual([null, "duplicate"]); // still visible to follow up
    });

    it("sandbox money is never owed", async () => {
      await db.update(schema.platformSettings).set({ dokuEnvironment: "sandbox" });
      const id = await newSession(BOOTH_A, 30000);
      await dokuWebhook(await startQris(id), 30000);
      await db.update(schema.platformSettings).set({ dokuEnvironment: "production" });
      expect(await credits(id)).toEqual([]);
    });
  });

  describe("cashier accounts and one drawer per booth", () => {
    let crew = "";
    let crewId = "";
    let ownerOrderAtB = "";

    it("the owner creates a cashier for one booth; the cashier signs in", async () => {
      expect((await asOwner("POST", "/crew", { name: "Rani", login: "rani.a", password: "pendek", kioskKeyId: BOOTH_A })).status).toBe(400);
      expect((await asOwner("POST", "/crew", { name: "Rani", login: "rani.a", password: "rahasia-123", kioskKeyId: FOREIGN_BOOTH })).status).toBe(400);
      const made = await asOwner("POST", "/crew", { name: "Rani", login: "Rani.A", password: "rahasia-123", kioskKeyId: BOOTH_A });
      expect(made.status).toBe(201);
      expect(made.json.passwordHash).toBeUndefined();
      crewId = made.json.id;
      expect((await call("POST", "/crew-auth/login", { login: "rani.a", password: "salah-salah" })).status).toBe(401);
      crew = (await call("POST", "/crew-auth/login", { login: "rani.a", password: "rahasia-123" })).json.token;
      expect(crew).toBeTruthy();
    });

    it("a cashier token opens no owner route", async () => {
      const as = { token: crew };
      for (const [method, url] of [["GET", "/vouchers"], ["POST", "/vouchers"], ["POST", "/vouchers/cash"], ["GET", "/crew"], ["POST", "/crew"]]) {
        expect([url, (await call(method, url, method === "POST" ? {} : undefined, as)).status]).toEqual([url, 401]);
      }
      for (const [method, url] of [["GET", "/finance/summary"], ["GET", "/pos/report"], ["PUT", "/pos/settings"], ["POST", "/pos/products"]]) {
        expect([url, (await call(method, url, method === "GET" ? undefined : {}, as)).status]).toEqual([url, 403]);
      }
    });

    it("each booth has its own drawer, and a drawer has one open shift", async () => {
      expect((await call("POST", "/pos/shifts/open", { openingCash: 100000, boothId: BOOTH_B, cashierName: "Orang lain" }, { token: crew })).json).toMatchObject({ boothId: BOOTH_A, cashierName: "Rani" });
      expect((await call("POST", "/pos/shifts/open", { openingCash: 0 }, { token: crew })).status).toBe(409);
      expect((await asOwner("POST", "/pos/shifts/open", { openingCash: 0, cashierName: "Owner", boothId: BOOTH_B })).status).toBe(201);
      const both = await Promise.all([1, 2].map(() => asOwner("POST", "/pos/shifts/open", { openingCash: 0, cashierName: "Pusat" })));
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    it("sells at the booth's own price, books the cash, and limits the code to that booth", async () => {
      await db.insert(schema.boothSettings).values({ kioskKeyId: BOOTH_A, tenantId: T, packageOverrides: { [PKG]: { price: 35000 } } });
      const order = await call("POST", "/pos/orders", { boothId: BOOTH_B, items: [{ type: "package", refId: PKG }, { type: "print", refId: "tambah-print", qty: 2 }], paymentMethod: "cash", cashReceived: 100000 }, { token: crew });
      expect(order.status).toBe(201);
      expect(order.json).toMatchObject({ boothId: BOOTH_A, total: 65000, changeGiven: 35000, cashierName: "Rani" });
      expect(await book((r) => r.posOrderId === order.json.id)).toMatchObject([{ method: "cash", amount: "65000.00", kioskKeyId: BOOTH_A, cashierName: "Rani", crewId }]);
      const code = order.json.kioskVoucherCode as string;
      const atB = await newSession(BOOTH_B, 65000);
      expect((await call("POST", "/payment/voucher", { sessionId: atB, code }, { booth: BOOTH_B })).status).toBe(403);
      const atA = await newSession(BOOTH_A, 65000);
      expect((await call("POST", "/payment/voucher", { sessionId: atA, code }, { booth: BOOTH_A })).status).toBe(200);
    });

    it("quick cash invoice: any amount becomes a booth code inside the shift", async () => {
      const order = await call("POST", "/pos/orders", { items: [{ type: "credit", unitPrice: 25000 }], paymentMethod: "cash", cashReceived: 25000 }, { token: crew });
      expect(order.status).toBe(201);
      expect((await voucherRow(order.json.kioskVoucherCode))).toMatchObject({ cashAmount: "25000.00", boothScope: "selected" });
    });

    it("refunds need the supervisor PIN, and are booked as money going out", async () => {
      const order = (await call("POST", "/pos/orders", { items: [{ type: "credit", unitPrice: 20000 }], paymentMethod: "cash", cashReceived: 20000 }, { token: crew })).json;
      const refund = { items: [{ index: 0, qty: 1 }], reason: "batal" };
      expect((await call("POST", `/pos/orders/${order.id}/refund`, refund, { token: crew })).status).toBe(403);
      await asOwner("PUT", "/pos/settings", { supervisorPin: "4321" });
      expect((await call("POST", `/pos/orders/${order.id}/refund`, { ...refund, pin: "4321" }, { token: crew })).status).toBe(200);
      expect((await book((r) => r.posOrderId === order.id)).map((r) => [r.source, Number(r.amount)])).toEqual([["pos_order", 20000], ["refund", -20000]]);
      expect((await voucherRow(order.kioskVoucherCode)).active).toBe(false);
    });

    it("a cashier sees only their own booth", async () => {
      ownerOrderAtB = (await asOwner("POST", "/pos/orders", { boothId: BOOTH_B, items: [{ type: "package", refId: PKG }], paymentMethod: "qris" })).json.id;
      const list = await call("GET", `/finance/transactions?boothId=${BOOTH_B}&pageSize=500`, undefined, { token: crew });
      expect(list.status).toBe(200);
      expect(list.json.items.length).toBeGreaterThan(0);
      expect(list.json.items.every((i: { boothId: string }) => i.boothId === BOOTH_A)).toBe(true);
      expect((await call("GET", `/finance/detail/order/${ownerOrderAtB}`, undefined, { token: crew })).status).toBe(404);
      expect((await call("GET", `/pos/orders/${ownerOrderAtB}`, undefined, { token: crew })).status).toBe(404);
      expect((await call("POST", `/pos/orders/${ownerOrderAtB}/refund`, { items: [{ index: 0, qty: 1 }], reason: "x", pin: "4321" }, { token: crew })).status).toBe(404);
    });

    it("the daily summary keeps gateway QRIS, cashier QRIS and cash apart", async () => {
      const r = await asOwner("GET", "/finance/summary");
      expect(r.status).toBe(200);
      const t = r.json.totals;
      expect(t.qrisManual).toBe(30000); // the owner's hand-taken QRIS sale at booth B
      expect(t.qrisGateway).toBeGreaterThan(0);
      expect(t.cash).toBeGreaterThan(0);
      expect(t.refunds).toBe(20000);
      expect(t.net).toBe(t.qrisGateway + t.qrisManual + t.cash + t.transfer + t.other);
      expect(r.json.review.duplicate.count).toBe(3); // one in "gateway payments", two in the wallet tests
      expect(r.json.cashiers.map((c: { name: string }) => c.name)).toContain("Rani");
    });

    it("the detail screen links cashier order, booth code and session", async () => {
      const [rec] = await book((r) => r.cashierName === "Rani" && Number(r.amount) === 65000);
      const d = await asOwner("GET", `/finance/detail/order/${rec.posOrderId}`);
      expect(d.status).toBe(200);
      expect(d.json.voucher.code).toMatch(/^CASH-/);
      expect(d.json.session).toMatchObject({ method: "cash", booth: "Booth A" });
      expect(d.json.records).toHaveLength(1);
    });

    it("offline cash is income only after someone confirms they took it, and then sits in the drawer", async () => {
      const mine = await newSession(BOOTH_A, 40000, { paymentMethod: "offline", paymentStatus: "expired" });
      const other = await newSession(BOOTH_B, 40000, { paymentMethod: "offline" });
      const before = (await asOwner("GET", "/finance/summary")).json;
      expect(before.activity.offlinePending).toEqual({ count: 2, amount: 80000 });
      const listed = await asOwner("GET", "/finance/transactions?kind=offline");
      expect(listed.json.items.map((i: { id: string }) => i.id).sort()).toEqual([mine, other].sort());
      expect((await asOwner("GET", "/finance/transactions?pageSize=500")).json.items.some((i: { id: string }) => i.id === mine)).toBe(false);

      const expectedBefore = (await call("GET", "/pos/shifts/current", undefined, { token: crew })).json.expectedCash;
      expect((await call("POST", `/finance/offline/${other}/confirm`, { received: true }, { token: crew })).status).toBe(404); // not their booth
      expect((await call("POST", `/finance/offline/${mine}/confirm`, {}, { token: crew })).status).toBe(400);
      const both = await Promise.all([1, 2].map(() => call("POST", `/finance/offline/${mine}/confirm`, { received: true }, { token: crew })));
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await book((r) => r.sessionId === mine)).toMatchObject([{ method: "cash", amount: "40000.00", cashierName: "Rani", ref: `offline:${mine}` }]);
      expect((await call("GET", "/pos/shifts/current", undefined, { token: crew })).json).toMatchObject({ offlineCash: 40000, expectedCash: expectedBefore + 40000 });
      const after = (await asOwner("GET", "/finance/summary")).json;
      expect(after.totals.cash).toBe(before.totals.cash + 40000);
      expect(after.activity.offlinePending).toEqual({ count: 1, amount: 40000 });

      // A normal unpaid session can never be turned into cash this way.
      const qris = await newSession(BOOTH_A, 30000, { paymentMethod: "qris" });
      expect((await asOwner("POST", `/finance/offline/${qris}/confirm`, { received: true })).status).toBe(409);
    });

    it("a cashier works only the queue tickets of their booth or not yet assigned", async () => {
      const free = (await asOwner("POST", "/pos/queue", { customerName: "Bebas" })).json;
      const away = (await asOwner("POST", "/pos/queue", { customerName: "Booth B" })).json;
      await asOwner("PATCH", `/pos/queue/${away.id}`, { status: "waiting", kioskKeyId: BOOTH_B });
      const seen = (await call("GET", "/pos/queue", undefined, { token: crew })).json.map((t: { id: string }) => t.id);
      expect(seen).toEqual([free.id]);
      expect((await call("PATCH", `/pos/queue/${away.id}`, { status: "done" }, { token: crew })).status).toBe(404);
      expect((await call("POST", "/pos/queue/next", { kioskKeyId: BOOTH_B }, { token: crew })).json).toMatchObject({ id: free.id, kioskKeyId: BOOTH_A });
    });

    it("switching a cashier off, or removing their booth, ends access at once", async () => {
      await pg.exec(`UPDATE kiosk_keys SET revoked_at = now() WHERE id = '${BOOTH_A}'`);
      expect((await call("GET", "/pos/catalog", undefined, { token: crew })).status).toBe(403);
      await pg.exec(`UPDATE kiosk_keys SET revoked_at = NULL WHERE id = '${BOOTH_A}'`);
      await asOwner("PATCH", `/crew/${crewId}`, { active: false });
      expect((await call("GET", "/pos/catalog", undefined, { token: crew })).status).toBe(401);
      expect((await call("POST", "/crew-auth/login", { login: "rani.a", password: "rahasia-123" })).status).toBe(401);
    });
  });
});
