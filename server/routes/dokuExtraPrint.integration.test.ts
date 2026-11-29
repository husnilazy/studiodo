import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// An extra print paid through DOKU must be paid by ITS OWN invoice. Real routes and real SQL on PGlite; only the booth's device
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
const BOOTH = "00000000-0000-0000-0000-00000000aa01";
vi.mock("../middleware/kioskAuth.js", () => ({
  requireKioskAuth: (req: any, _res: any, next: () => void) => { req.tenantId = T; req.kioskKeyId = BOOTH; next(); }, // eslint-disable-line @typescript-eslint/no-explicit-any
  requireKioskAuthUpload: (_r: unknown, _s: unknown, next: () => void) => next(),
  clearKioskAuthCache: () => undefined,
}));
vi.mock("../middleware/requireActiveSubscription.js", () => ({ requireActiveSubscription: (_r: unknown, _s: unknown, next: () => void) => next() }));

const paidAtDoku = new Set<string>();
vi.mock("../lib/doku.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/doku.js")>()),
  createDokuCheckout: async (_cfg: unknown, input: { invoiceNumber: string }) => ({ url: `https://pay.test/${input.invoiceNumber}` }),
  dokuInvoicePaid: async (_cfg: unknown, invoice: string) => paidAtDoku.has(invoice),
}));
const SECRET = "doku-test-secret";

describe.skipIf(!PGlite)("DOKU extra prints are paid only by their own invoice", () => {
  let server: ReturnType<ReturnType<typeof express>["listen"]>;
  let base = "";
  let db: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  let schema: typeof import("../db/schema.js");
  let doku: typeof import("../lib/doku.js");
  let clock = Date.now();

  const post = async (url: string, body: unknown) => (await fetch(`${base}${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The status check asks DOKU at most every 4 s per session, so the clock is moved on before each call. */
  const status = async (id: string) => {
    clock += 5000;
    vi.setSystemTime(clock);
    return (await fetch(`${base}/payment/status/${id}`)).json() as Promise<{ status: string; additionalPrintsPaid: number; additionalPrintsPending: number }>;
  };
  const webhook = async (invoice: string, amount: number) => {
    const target = `/api/payment/webhook/doku/${T}`;
    const raw = JSON.stringify({ order: { invoice_number: invoice, amount }, transaction: { status: "SUCCESS" } });
    const parts = { clientId: "BRN-1", requestId: "r-1", timestamp: "2026-11-29T03:00:00Z" };
    await fetch(`${base}/payment/webhook/doku/${T}`, { method: "POST", body: raw, headers: { "Content-Type": "application/json", "client-id": parts.clientId, "request-id": parts.requestId, "request-timestamp": parts.timestamp, signature: doku.signDoku(SECRET, { ...parts, target, body: raw }) } });
  };
  const row = async (id: string) => (await db.select().from(schema.sessions)).find((s: { id: string }) => s.id === id);
  /** A session the customer has just paid with DOKU. */
  const paidSession = async () => {
    const [s] = await db.insert(schema.sessions).values({ tenantId: T, totalAmount: "30000" }).returning();
    const invoice = (await post("/payment/qris", { sessionId: s.id })).invoiceId as string;
    paidAtDoku.add(invoice);
    expect((await status(s.id)).status).toBe("success");
    return { id: s.id as string, invoice };
  };
  const buyExtra = async (id: string, quantity: number) => {
    clock += 10;
    vi.setSystemTime(clock);
    return (await post("/payment/additional-print", { sessionId: id, quantity })).invoiceId as string;
  };

  beforeAll(async () => {
    process.env.JWT_SECRET = "integration-test-secret";
    delete process.env.PAYMENT_DEMO_MODE;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock);
    const pg = new PGlite!();
    const dir = path.resolve(__dirname, "../db/migrations");
    for (const { tag } of JSON.parse(fs.readFileSync(path.join(dir, "meta/_journal.json"), "utf8")).entries as { tag: string }[]) {
      for (const stmt of fs.readFileSync(path.join(dir, `${tag}.sql`), "utf8").split("--> statement-breakpoint")) if (stmt.trim()) await pg.exec(stmt);
    }
    await pg.exec(`INSERT INTO platform_settings (default_trial_days) VALUES (14); INSERT INTO tenants (id, name, slug) VALUES ('${T}', 'Studio Uji', 'studio-uji');`);
    const { drizzle } = await import("drizzle-orm/pglite");
    schema = await import("../db/schema.js");
    db = drizzle(pg as never, { schema });
    holder.db = db;
    doku = await import("../lib/doku.js");
    const { encryptSecret } = await import("../lib/secretBox.js");
    await db.insert(schema.tenantSettings).values({ tenantId: T, paymentProvider: "doku", dokuClientId: "BRN-1", dokuSecretKeyEnc: encryptSecret(SECRET), dokuEnvironment: "production", additionalPrintPrice: "15000" });
    const { paymentRouter } = await import("./payment.js");
    const app = express();
    app.use(express.json({ verify: (req, _res, buf) => { (req as { rawBody?: string }).rawBody = buf.toString("utf8"); } }));
    app.use("/api/payment", paymentRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  }, 120_000);

  afterAll(() => { server?.close(); holder.db = undefined; vi.useRealTimers(); });

  it("the already paid session invoice does not pay for an extra print", async () => {
    const { id } = await paidSession();
    const extra = await buyExtra(id, 2);
    expect(await status(id)).toMatchObject({ status: "pending", additionalPrintsPaid: 0, additionalPrintsPending: 2 });
    paidAtDoku.add(extra);
    expect(await status(id)).toMatchObject({ status: "success", additionalPrintsPaid: 2, additionalPrintsPending: 0 });
    expect(Number((await row(id)).totalAmount)).toBe(60000);
  });

  it("a paid earlier extra print does not pay for the next one", async () => {
    const { id } = await paidSession();
    const first = await buyExtra(id, 1);
    paidAtDoku.add(first);
    expect(await status(id)).toMatchObject({ additionalPrintsPaid: 1 });
    await buyExtra(id, 3);
    expect(await status(id)).toMatchObject({ status: "pending", additionalPrintsPaid: 1, additionalPrintsPending: 3 });
  });

  it("re-delivered notifications of old invoices are ignored; the new invoice's own notification works", async () => {
    const { id, invoice } = await paidSession();
    const first = await buyExtra(id, 1);
    await webhook(first, 15000);
    expect(await row(id)).toMatchObject({ additionalPrintsPaid: 1, paymentStatus: "success" });
    const second = await buyExtra(id, 1);
    await webhook(invoice, 30000);
    await webhook(first, 15000);
    expect(await row(id)).toMatchObject({ additionalPrintsPaid: 1, additionalPrintsPending: 1, paymentStatus: "pending" });
    await webhook(second, 15000);
    expect(await row(id)).toMatchObject({ additionalPrintsPaid: 2, additionalPrintsPending: 0, paymentStatus: "success" });
  });

  it("still accepts the older QR of the session itself after 'Buat QRIS baru'", async () => {
    const [s] = await db.insert(schema.sessions).values({ tenantId: T, totalAmount: "30000" }).returning();
    const older = (await post("/payment/qris", { sessionId: s.id })).invoiceId as string;
    clock += 10;
    vi.setSystemTime(clock);
    await post("/payment/qris", { sessionId: s.id });
    paidAtDoku.add(older);
    expect((await status(s.id)).status).toBe("success");
  });
});
