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
    app.use("/sessions", (await import("../routes/sessions.js")).sessionsRouter);
    app.use("/payment", (await import("../routes/payment.js")).paymentRouter);
    app.use("/config", (await import("../routes/config.js")).configRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(() => { server?.close(); holder.db = undefined; });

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

  it("a Rp 0 session needs no event to be marked free", async () => {
    await pg.exec(`INSERT INTO packages (id, tenant_id, name, price, photo_count) VALUES ('${FREE_PACKAGE}', '${TENANT}', 'Gratis', '0', 3)`);
    const free = await newSession({ packageId: FREE_PACKAGE });
    expect(free.status).toBe(201);
    expect((await call("POST", `/sessions/${free.body.id}/mark-event-free`, {})).body.paymentStatus).toBe("success");
  });
});
