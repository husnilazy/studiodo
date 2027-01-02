import fs from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Kiosk sessions, offline sync and event vouchers against a real Postgres engine (PGlite) with the real migrations.
// Same opt-in as billing.integration.test.ts: point PGLITE_MODULE at an installed copy, otherwise the suite skips itself.

const spec = process.env.PGLITE_MODULE ?? "@electric-sql/pglite";
let PGlite: (new () => { exec(sql: string): Promise<unknown> }) | null = null;
try {
  PGlite = ((await import(/* @vite-ignore */ spec)) as { PGlite: typeof PGlite }).PGlite;
} catch {
  PGlite = null;
}

const holder: { db?: unknown } = {};
vi.mock("../db/client.js", () => ({
  get db() { return holder.db; },
  client: { end: async () => undefined },
}));

const TENANT = "00000000-0000-0000-0000-0000000000aa";
const BOOTH = "10000000-0000-0000-0000-000000000001";
const pass = (req: express.Request, _res: express.Response, next: express.NextFunction) => { req.tenantId = TENANT; req.kioskKeyId = BOOTH; next(); };
vi.mock("../middleware/kioskAuth.js", () => ({ requireKioskAuth: pass, requireKioskAuthUpload: pass, clearKioskAuthCache: () => undefined }));
vi.mock("../middleware/adminAuth.js", () => ({ requireAdminAuth: pass }));
vi.mock("../middleware/anyAuth.js", () => ({ requireAnyAuth: pass }));
vi.mock("../middleware/requireActiveSubscription.js", () => ({ requireActiveSubscription: pass }));

const FREE_PACKAGE = "20000000-0000-0000-0000-000000000001";
vi.mock("../lib/kioskAccess.js", () => ({ authenticateKiosk: async () => ({ ok: true, row: { id: BOOTH, tenantId: TENANT } }), clearKioskAuthCache: () => undefined }));

const HOUR = 60 * 60 * 1000;

describe.skipIf(!PGlite)("event kiosk flow (real SQL)", () => {
  let server: Server;
  let base = "";
  let pg: InstanceType<NonNullable<typeof PGlite>>;

  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(`${base}${url}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json()) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const newSession = (extra: Record<string, unknown> = {}) => call("POST", "/sessions", { orientation: "portrait", selectedExtras: [], printQty: 0, clientId: crypto.randomUUID(), ...extra });
  const event = (over: Record<string, unknown>) => ({
    name: "Uji", description: "", enabled: true, startsAt: new Date(Date.now() - HOUR).toISOString(), endsAt: new Date(Date.now() + HOUR).toISOString(),
    freeEntry: true, voucherOnly: false, extraPrintPrice: null, extraPrintMax: 5, timerEnabled: true, sessionTimerMinutes: 5, maxPhotos: 0,
    hasGif: false, hasVideo: true, sessionCap: null, kioskKeyIds: [], frameIds: [], revertToStandard: false, branding: {}, ...over,
  });

  beforeAll(async () => {
    process.env.JWT_SECRET = "integration-test-secret";
    pg = new PGlite!();
    const dir = path.resolve(__dirname, "../db/migrations");
    const journal = JSON.parse(fs.readFileSync(path.join(dir, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
    for (const { tag } of journal.entries) {
      for (const stmt of fs.readFileSync(path.join(dir, `${tag}.sql`), "utf8").split("--> statement-breakpoint")) {
        if (stmt.trim()) await pg.exec(stmt);
      }
    }
    const { drizzle } = await import("drizzle-orm/pglite");
    holder.db = drizzle(pg as never, { schema: await import("../db/schema.js") });
    await pg.exec(`
      INSERT INTO tenants (id, name, slug, plan, subscription_ends_at) VALUES ('${TENANT}', 'Uji', 'uji', 'trial', now());
      INSERT INTO kiosk_keys (id, tenant_id, key_hash, label, license_type) VALUES ('${BOOTH}', '${TENANT}', 'h', 'Booth', 'paid');
      INSERT INTO vouchers (tenant_id, code, discount_type, discount_value, active) VALUES ('${TENANT}', 'PROMO', 'free', '0', true);
    `);
    const app = express();
    app.use(express.json());
    app.use("/events", (await import("../routes/events.js")).eventsRouter);
    app.use("/public", (await import("../routes/publicEventGallery.js")).publicEventGalleryRouter);
    app.use("/sessions", (await import("../routes/sessions.js")).sessionsRouter);
    app.use("/payment", (await import("../routes/payment.js")).paymentRouter);
    app.use("/config", (await import("../routes/config.js")).configRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(() => { server?.close(); holder.db = undefined; });

  it("records one refund per event session and the report nets it", async () => {
    const eventId = (await call("POST", "/events", event({ startsAt: new Date(Date.now() - 48 * HOUR).toISOString(), endsAt: new Date(Date.now() - 47 * HOUR).toISOString() }))).body.event.id as string;
    const id = crypto.randomUUID();
    await pg.exec(`
      INSERT INTO sessions (id, tenant_id, event_id, kiosk_key_id, orientation, payment_status, payment_method) VALUES ('${id}', '${TENANT}', '${eventId}', '${BOOTH}', 'portrait', 'success', 'qris');
      INSERT INTO payment_records (tenant_id, ref, source, method, amount, session_id) VALUES ('${TENANT}', 'doku:refund-test', 'session', 'qris', '35000', '${id}');
    `);
    const url = `/events/${eventId}/sessions/${id}/refund`;
    expect((await call("POST", url, { reason: " " })).status).toBe(400);
    expect(await call("POST", url, { reason: "hujan" })).toMatchObject({ status: 200, body: { amount: 35000 } });
    expect((await call("POST", url, { reason: "hujan" })).status).toBe(409);
    const report = (await call("GET", `/events/${eventId}/report`)).body;
    expect(report.totals).toMatchObject({ qris: { count: 1, amount: 35000 }, refund: { count: 1, amount: 35000 }, gross: 0, paidSessions: 0 });
    expect(report.rows[0]).toMatchObject({ refund: 35000, refundReason: "hujan", gross: 0 });
  });

  it("a voucher-entry event: typed codes, idempotent session, only its own codes open it, its own print price", async () => {
    const created = await call("POST", "/events", event({ freeEntry: false, voucherOnly: true, extraPrintPrice: 5000, extraPrintMax: 3 }));
    expect(created.status).toBeLessThan(300);
    const eventId = created.body.event.id as string;

    const typed = await call("POST", `/events/${eventId}/vouchers`, { codes: ["tiket 001", "0002", "0002"], maxUses: 1 });
    expect(typed.body).toMatchObject({ added: 2, skipped: [] });
    expect((await call("POST", `/events/${eventId}/vouchers`, { codes: ["0002", "PROMO"], maxUses: 1 })).body).toMatchObject({ added: 0, skipped: ["0002", "PROMO"] });
    expect((await call("POST", `/events/${eventId}/vouchers`, { count: 3, prefix: "vip", maxUses: 1 })).body.added).toBe(3);

    const clientId = crypto.randomUUID();
    const first = await newSession({ clientId });
    const again = await newSession({ clientId });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(clientId);
    expect(first.body.eventId).toBe(eventId);

    expect((await call("POST", `/sessions/${clientId}/mark-event-free`, {})).body.code).toBe("voucher_required");
    expect((await call("POST", "/payment/voucher", { sessionId: clientId, code: "PROMO" })).status).toBe(403);
    expect((await call("POST", "/payment/voucher", { sessionId: clientId, code: "Tiket 001" })).body.valid).toBe(true);
    expect((await call("GET", `/config/printing?sessionId=${clientId}`)).body).toMatchObject({ enabled: true, price: 5000, max: 3 });

    const items = (await call("GET", `/events/${eventId}/vouchers`)).body.items as { id: string; code: string; usedCount: number }[];
    expect(items).toHaveLength(5);
    const used = items.find((v) => v.code === "TIKET 001")!;
    expect(used.usedCount).toBe(1);
    expect((await call("DELETE", `/events/${eventId}/vouchers/${used.id}`)).status).toBe(409);
    await call("DELETE", `/events/${eventId}`);
  });

  it("a session taken offline during a free event still counts, and is free, when it syncs after the event ended", async () => {
    const startedAt = Date.now() - 2 * HOUR;
    const created = await call("POST", "/events", event({ startsAt: new Date(Date.now() - 3 * HOUR).toISOString(), endsAt: new Date(Date.now() - HOUR).toISOString() }));
    const eventId = created.body.event.id as string;
    const synced = await newSession({ offline: true, eventId, startedAt });
    expect(synced.body.eventId).toBe(eventId);
    expect((await call("POST", `/sessions/${synced.body.id}/mark-event-free`, {})).body.paymentStatus).toBe("success");
    await call("DELETE", `/events/${eventId}`);
  });

  it("keeps an event's look and session settings, dropping anything unknown, and hands them to the kiosk", async () => {
    const settings = { kioskStyle: "film", countdownSeconds: 99, autoCaptureEnabled: true, operatorPin: "1", features: { retake: false, hacked: true } };
    const created = await call("POST", "/events", event({ settings }));
    const eventId = created.body.event.id as string;
    const kept = { kioskStyle: "film", countdownSeconds: 10, autoCaptureEnabled: true, features: { retake: false } };
    expect(created.body.event.settings).toEqual(kept);
    const { eventForKiosk, resolveActiveEvent } = await import("./events.js");
    expect(eventForKiosk(await resolveActiveEvent(TENANT, BOOTH))?.settings).toEqual(kept);
    await call("DELETE", `/events/${eventId}`);
  });

  it("keeps a booth's own design to that booth, storing only what differs from the main one", async () => {
    const theme = { idleHeadline: "Utama", accentColor: "#111111" };
    await call("PATCH", "/config/kiosk-config", { config: theme });
    const saved = await call("PATCH", "/config/kiosk-config", { scope: "booth", config: { ...theme, idleHeadline: "Khusus booth ini" } });
    expect(saved.body.boothDesignKeys).toEqual(["idleHeadline"]);
    await call("PATCH", "/config/kiosk-config", { scope: "booth", config: { qrisEnabled: false } });
    expect((await call("GET", "/config/tenant?design=main")).body.kioskConfig).toMatchObject({ qrisEnabled: false }); // not design: tenant-wide
    expect((await call("GET", "/config/tenant")).body.kioskConfig).toMatchObject({ idleHeadline: "Khusus booth ini", accentColor: "#111111" });
    expect((await call("GET", "/config/tenant?design=main")).body.kioskConfig).toMatchObject({ idleHeadline: "Utama" });
    await call("PATCH", "/config/kiosk-config", { config: { accentColor: "#222222" } });
    expect((await call("GET", "/config/tenant")).body.kioskConfig).toMatchObject({ idleHeadline: "Khusus booth ini", accentColor: "#222222" });
    await call("DELETE", "/config/kiosk-config/booth");
    expect((await call("GET", "/config/tenant")).body.kioskConfig).toMatchObject({ idleHeadline: "Utama" });
  });

  it("never saves an event's cover as the tenant's or a booth's own design", async () => {
    const cover = "https://example.test/event-cover.mp4";
    const created = await call("POST", "/events", event({ branding: { idleCoverUrl: cover } }));
    await call("PATCH", "/config/kiosk-config", { config: { idleCoverUrl: cover, idleCoverType: "video", idleHeadline: "Tetap tersimpan" } });
    await call("PATCH", "/config/kiosk-config", { scope: "booth", config: { idleCoverUrl: cover } });
    const config = (await call("GET", "/config/tenant")).body.kioskConfig;
    expect(config.idleCoverUrl).toBeUndefined();
    expect(config.idleHeadline).toBe("Tetap tersimpan");
    await call("DELETE", `/events/${created.body.event.id}`);
  });

  it("a paid event with its own price sells a session without a package, at the server's price", async () => {
    const created = await call("POST", "/events", event({ freeEntry: false, entryPrice: 30000, settings: { steps: { orientation: false, hacked: false }, payments: { cash: false } } }));
    expect(created.body.event.entryPrice).toBe(30000);
    expect(created.body.event.settings).toEqual({ steps: { orientation: false }, payments: { cash: false } });
    const session = await newSession();
    expect(session.body.totalAmount).toBe("30000.00");
    expect((await call("POST", `/sessions/${session.body.id}/mark-event-free`, {})).status).toBe(403);
    await call("DELETE", `/events/${created.body.event.id}`);
  });

  it("event report: cash code, visitor and staff vouchers, QRIS and extra prints stay apart, with a fixed share per paid session", async () => {
    const share = { partnerName: "Damar Valley", mode: "fixed", value: 10000 };
    const created = await call("POST", "/events", event({ freeEntry: false, entryPrice: 35000, extraPrintPrice: 5000, extraPrintMax: 3, revenueShare: share }));
    expect(created.body.event.revenueShare).toMatchObject({ partnerName: "Damar Valley", value: 10000, includeStaff: false });
    const eventId = created.body.event.id as string;

    expect((await call("POST", `/events/${eventId}/vouchers`, { category: "cash_code", codes: ["abc"] })).status).toBe(400); // too easy to stumble upon
    expect((await call("POST", `/events/${eventId}/vouchers`, { category: "cash_code", codes: ["tunai27"] })).body.added).toBe(1);
    await call("POST", `/events/${eventId}/vouchers`, { category: "staff", codes: ["KRU-1"], maxUses: 5 });
    await call("POST", `/events/${eventId}/vouchers`, { category: "discount", codes: ["TAMU-1"] });

    const redeem = async (code: string) => {
      const s = await newSession();
      const r = await call("POST", "/payment/voucher", { sessionId: s.body.id, code });
      expect(r.body.valid).toBe(true);
      return { id: s.body.id as string, result: r.body };
    };
    const cashA = await redeem("tunai27");
    const cashB = await redeem("TUNAI27"); // the same code, again
    expect(cashA.result).toMatchObject({ cash: true, amount: 35000 });
    const staff = await redeem("KRU-1");
    await redeem("TAMU-1");
    const extra = await call("POST", "/payment/additional-print/voucher", { sessionId: cashB.id, code: "TUNAI27", quantity: 2 });
    expect(extra.body).toMatchObject({ valid: true, cash: true });
    const qris = await newSession();
    await pg.exec(`UPDATE sessions SET payment_status = 'success', payment_method = 'qris' WHERE id = '${qris.body.id}';
      INSERT INTO payment_records (tenant_id, ref, source, method, provider, amount, session_id) VALUES ('${TENANT}', 'q1', 'session', 'qris', 'doku', 35000, '${qris.body.id}');`);
    await newSession(); // abandoned before paying

    const report = (await call("GET", `/events/${eventId}/report`)).body;
    expect(report.totals).toMatchObject({
      sessions: 5, paidSessions: 3, unpaid: 1,
      qris: { count: 1, amount: 35000 }, cash: { count: 2, amount: 70000 },
      voucher: { count: 1 }, staff: { count: 1 }, extraPrint: { sheets: 2, amount: 10000 },
      gross: 115000, partner: 30000, owner: 85000,
    });
    expect(report.rows.find((r: { sessionId: string }) => r.sessionId === staff.id)).toMatchObject({ category: "staff", gross: 0, partner: 0, voucherCode: "KRU-1" });
    expect(report.rows.find((r: { sessionId: string }) => r.sessionId === cashB.id)).toMatchObject({ category: "cash", cash: 45000, extra: 10000, partner: 10000, owner: 35000 });
    expect(report.vouchers.find((v: { code: string }) => v.code === "TUNAI27")).toMatchObject({ category: "cash", uses: 3, amount: 80000 });

    expect((await call("GET", `/events/${eventId}/stats`)).body.totals).toMatchObject({ revenue: 115000, paid: 3, free: 2 });
    expect((await call("GET", `/events/${eventId}/sessions/${cashA.id}`)).body.id).toBe(cashA.id);
    expect((await call("GET", `/events/${eventId}/sessions/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await call("GET", `/events/${eventId}/report?from=2099-01-01`)).body.totals.sessions).toBe(0);

    // Staff sessions count for the partner only when the tenant says so; an app that does not send the field keeps it.
    await call("PUT", `/events/${eventId}`, event({ freeEntry: false, entryPrice: 35000, revenueShare: { ...share, includeStaff: true } }));
    await call("PUT", `/events/${eventId}`, event({ freeEntry: false, entryPrice: 35000 }));
    expect((await call("GET", `/events/${eventId}/report`)).body.totals).toMatchObject({ partner: 40000, owner: 75000 });
    await call("DELETE", `/events/${eventId}`);
  });

  it("public gallery: only framed results of that event, only through its link, and never an address the booth made up", async () => {
    const eventId = (await call("POST", "/events", event({}))).body.event.id as string;
    const dir = path.join(process.cwd(), "storage", TENANT, "uji-galeri");
    fs.mkdirSync(dir, { recursive: true });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEElEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC", "base64");
    fs.writeFileSync(path.join(dir, "a.png"), png);
    try {
      const add = async (strip: string | null) => {
        const id = (await newSession()).body.id as string;
        await pg.exec(`UPDATE sessions SET strip_url = ${strip ? `'${strip}'` : "NULL"}, customer_whatsapp = '0800' WHERE id = '${id}'`);
        return id;
      };
      const good = await add(`/storage/${TENANT}/uji-galeri/a.png`);
      await add(null); // no frame: not listed
      const traversal = await add(`/storage/${TENANT}/../../package.json`);
      const internal = await add("http://127.0.0.1:1/secret");

      const url = (await call("PUT", `/events/${eventId}/public-gallery`, { enabled: true })).body.url as string;
      const token = url.split("/#/g/")[1];
      const list = (await call("GET", `/public/event-gallery/${token}`)).body;
      expect(list.items.map((i: { id: string }) => i.id)).toEqual([good, traversal, internal]);
      expect(Object.keys(list.items[0])).toEqual(["id", "at"]);

      const image = await fetch(`${base}/public/event-gallery/${token}/${good}/image?download=1`);
      expect(image.headers.get("content-disposition")).toContain("attachment");
      expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
      const thumb = await fetch(`${base}/public/event-gallery/${token}/${good}/thumb`);
      expect(thumb.status).toBe(200);
      for (const bad of [traversal, internal]) expect((await fetch(`${base}/public/event-gallery/${token}/${bad}/image`)).status).toBe(404);

      await call("PUT", `/events/${eventId}/public-gallery`, { enabled: false });
      expect((await call("GET", `/public/event-gallery/${token}`)).status).toBe(404);
      expect((await fetch(`${base}/public/event-gallery/${token}/${good}/image`)).status).toBe(404);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(path.join(process.cwd(), "storage", ".thumbs", TENANT), { recursive: true, force: true });
      await call("DELETE", `/events/${eventId}`);
    }
  });

  it("a frame uploaded on a saved event is offered at once, without saving the event again", async () => {
    const eventId = (await call("POST", "/events", event({}))).body.event.id as string;
    const frameId = crypto.randomUUID();
    await pg.exec(`INSERT INTO templates (id, tenant_id, name, category, frame_image_url, slots, canvas_width, canvas_height) VALUES ('${frameId}', '${TENANT}', 'Baru', '__event', '/storage/x.png', '[]', 1200, 1800)`);
    expect((await call("POST", `/events/${eventId}/frames`, { templateId: frameId })).status).toBe(200);
    expect((await call("POST", `/events/${eventId}/frames`, { templateId: frameId })).status).toBe(200);
    expect((await call("POST", `/events/${eventId}/frames`, { templateId: crypto.randomUUID() })).status).toBe(404);
    const listed = (await call("GET", "/events")).body.events.find((e: { id: string }) => e.id === eventId);
    expect(listed.frameIds).toEqual([frameId]);
    await call("DELETE", `/events/${eventId}`);
  });

  it("a Rp 0 session needs no event to be marked free", async () => {
    await pg.exec(`INSERT INTO packages (id, tenant_id, name, price, photo_count) VALUES ('${FREE_PACKAGE}', '${TENANT}', 'Gratis', '0', 3)`);
    const free = await newSession({ packageId: FREE_PACKAGE });
    expect(free.status).toBe(201);
    expect((await call("POST", `/sessions/${free.body.id}/mark-event-free`, {})).body.paymentStatus).toBe("success");
  });
});
