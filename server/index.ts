import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "node:path";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { packagesRouter } from "./routes/packages.js";
import { sessionsRouter } from "./routes/sessions.js";
import { paymentRouter } from "./routes/payment.js";
import { framesRouter } from "./routes/frames.js";
import { configRouter } from "./routes/config.js";
import { screenLayoutsRouter } from "./routes/screenLayouts.js";
import { vouchersRouter } from "./routes/vouchers.js";
import { googleRouter } from "./routes/google.js";
import { authRouter } from "./routes/auth.js";
import { authAltRouter } from "./routes/authAlt.js";
import { kioskKeysRouter } from "./routes/kioskKeys.js";
import { boothsRouter } from "./routes/booths.js";
import { eventsRouter } from "./routes/events.js";
import { superadminRouter } from "./routes/superadmin.js";
import { publicLeadsRouter } from "./routes/publicLeads.js";
import { instantSignupRouter } from "./routes/instantSignup.js";
import { supportTenantRouter } from "./routes/supportAlerts.js";
import { runLeadReminders } from "./lib/leadReminders.js";
import { runTenantWaReminders } from "./lib/tenantWhatsapp.js";
import { runDailyDigest } from "./lib/digest.js";
import { withdrawalsRouter } from "./routes/withdrawals.js";
import { tenantApplicationsRouter } from "./routes/tenantApplications.js";
import { publicPlansRouter } from "./routes/publicPlans.js";
import { publicContentRouter } from "./routes/siteContent.js";
import { portalRouter, billingWebhookRouter } from "./routes/portal.js";
import { posRouter } from "./routes/pos.js";
import { crewRouter, crewAuthRouter } from "./routes/crew.js";
import { financeRouter } from "./routes/finance.js";
import { revenueSharesRouter } from "./routes/revenueShares.js";
import { pushRouter } from "./routes/push.js";
import { watchBooths } from "./lib/webPush.js";
import { publicInvoiceRouter } from "./routes/publicInvoice.js";
import { crmRouter } from "./routes/crm.js";
import { accountEmailRouter } from "./routes/accountEmail.js";
import { contentMediaRouter } from "./routes/contentMedia.js";
import { startContentPublisher } from "./lib/contentStudio/publisher.js";
import { notificationsTenantRouter } from "./routes/notifications.js";
import { liveRouter } from "./routes/live.js";
import { publicBlogRouter } from "./routes/blog.js";
import { publicMarketplaceRouter, marketplaceTenantRouter } from "./routes/marketplace.js";
import { publicCreatorsRouter } from "./routes/creators.js";
import { publicDirectoryRouter, directoryTenantRouter } from "./routes/directory.js";
import { publicAssetsRouter } from "./routes/siteAssets.js";
import { creatorPortalRouter } from "./routes/creatorPortal.js";
import { client } from "./db/client.js";
import { runNotificationRules } from "./lib/notificationRules.js";
import { pruneEmailLog } from "./lib/emailLog.js";
import { logEvent } from "./lib/platformEvents.js";
import { corsOptions, rejectForeignWrites } from "./lib/cors.js";
import { publicEventGalleryRouter } from "./routes/publicEventGallery.js";

// Without these, an error thrown outside an Express route handler (e.g. the
// postgres driver's internal reconnect logic hitting a dead socket when
// Neon's serverless compute auto-suspends mid-request) is an *uncaught*
// exception — Node's default behavior is to crash the whole process on
// that, which pm2 then restarts. That crash-loop is what was silently
// killing every in-flight kiosk request each time (confirmed live: 100+
// pm2 restarts from ECONNRESET/CONNECT_TIMEOUT to Neon), even though the
// server "looks" like it's running again seconds later.
process.on("uncaughtException", (error) => {
  console.error("[STUDIODO] uncaughtException:", error);
});
process.on("unhandledRejection", (reason) => {
  console.error("[STUDIODO] unhandledRejection:", reason);
});

const app = express();
const PORT = process.env.PORT ? Number(process.env.PORT) : 4000;
const clientDist = path.resolve(dirname(fileURLToPath(import.meta.url)), "../dist-client");

app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  // SAMEORIGIN (not DENY): the admin's "Kustomisasi Kiosk" page embeds the real kiosk in an iframe as its live preview.
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
app.use(cors(corsOptions));
app.use(rejectForeignWrites);
// rawBody is kept for gateways that sign the exact bytes they send (DOKU notifications).
const keepRawBody = (req: unknown, _res: unknown, buf: Buffer) => { (req as { rawBody?: string }).rawBody = buf.toString("utf8"); };
// Only the routes that really receive images as base64 (package photos, frames, branding, CMS assets) may carry a huge JSON
// body. Everything else — including every public, unauthenticated endpoint — is capped small, so a stranger can't make the
// server buffer 30 MB per request.
const largeJson = express.json({ limit: "30mb", verify: keepRawBody });
const smallJson = express.json({ limit: "512kb", verify: keepRawBody });
const LARGE_JSON_PREFIXES = ["/api/packages", "/api/frames", "/api/config", "/api/superadmin", "/api/creator", "/api/events"];
app.use((req, res, next) => {
  const large = LARGE_JSON_PREFIXES.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`));
  (large ? largeJson : smallJson)(req, res, next);
});
// Tenant-uploaded files live on this origin when storage is local. Even though uploads are restricted to image/video types (storage.ts),
// belt and braces: a sandboxed CSP makes the browser treat anything opened directly as an inert document with no script access.
app.use("/storage", (_req, res, next) => {
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src * data:; media-src *; style-src 'unsafe-inline'");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  next();
}, express.static(path.join(process.cwd(), "storage"), { dotfiles: "deny", index: false }));

app.get("/api/health", (_req, res) => res.json({ ok: true, service: "studiodo-server" }));

app.use("/api/packages", packagesRouter);
app.use("/api/sessions", sessionsRouter);
app.use("/api/payment", paymentRouter);
app.use("/api/frames", framesRouter);
app.use("/api/config", configRouter);
app.use("/api/config", screenLayoutsRouter);
app.use("/api/vouchers", vouchersRouter);
app.use("/api/google", googleRouter);
app.use("/api/auth", authRouter);
app.use("/api/auth", authAltRouter);
app.use("/api/kiosk-keys", kioskKeysRouter);
app.use("/api/booths", boothsRouter);
app.use("/api/events", eventsRouter);
app.use("/api/superadmin", superadminRouter);
app.use("/api/withdrawals", withdrawalsRouter);
app.use("/api/tenant-applications", tenantApplicationsRouter);
app.use("/api/public", publicPlansRouter);
app.use("/api/public", publicContentRouter);
app.use("/api/public", accountEmailRouter);
app.use("/api/public/cs-media", contentMediaRouter); // Instagram auto-post: media Instagram downloads (random per-post token)
app.use("/api/public", publicBlogRouter);
app.use("/api/public", publicMarketplaceRouter);
app.use("/api/public", publicCreatorsRouter);
app.use("/api/public", publicDirectoryRouter);
app.use("/api/public", publicInvoiceRouter);
app.use("/api/public", publicLeadsRouter);
app.use("/api/public", instantSignupRouter);
app.use("/api/public", publicAssetsRouter);
app.use("/api/public", publicEventGalleryRouter);
app.use("/api/creator", creatorPortalRouter);
app.use("/api/portal/notifications", notificationsTenantRouter);
app.use("/api/portal/support", supportTenantRouter);
app.use("/api/portal/directory", directoryTenantRouter);
app.use("/api/portal/marketplace", marketplaceTenantRouter);
app.use("/api/crm", crmRouter);
app.use("/api/pos", posRouter);
app.use("/api/crew", crewRouter);
app.use("/api/crew-auth", crewAuthRouter);
app.use("/api/finance", financeRouter);
app.use("/api/revenue-shares", revenueSharesRouter);
app.use("/api/push", pushRouter);
app.use("/api/live", liveRouter);
app.use("/api/portal", portalRouter);
app.use("/api/billing", billingWebhookRouter);

// The Electron kiosk loads its own bundled client locally (file://) and
// never hits this — but the customer-facing public gallery page
// (ShareGallery, opened by scanning the QR code on the Hasil screen) is a
// genuine public web page that needs to be served from somewhere reachable
// over HTTP, so this server also serves the built client for that case.
app.use(express.static(clientDist));
app.use((req, res, next) => {
  if (req.method === "GET" && req.accepts("html")) {
    res.sendFile(path.join(clientDist, "index.html"), (error) => {
      if (error) next(error);
    });
    return;
  }
  next();
});

// Global error handler — tanpa ini, error di route (mis. query DB gagal)
// cuma nongol sebagai "500" polos di browser tanpa pesan yang berguna.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(`[STUDIODO] Error di ${req.method} ${req.path}:`, err?.message || err);
  // Surface unhandled route errors in the superadmin's Activity & Error log
  // too — previously the only trace of a server-side bug was this console
  // line, invisible unless someone was watching the terminal at the moment
  // it happened.
  logEvent({
    tenantId: (req as any).tenantId ?? null,
    level: "error",
    category: "system",
    action: "server.unhandled_error",
    message: `${req.method} ${req.path}: ${err?.message ?? "Terjadi kesalahan di server"}`,
    actorType: "system",
    metadata: { status: err?.status ?? 500, code: err?.code },
  });
  if (err?.code === "42P01") {
    console.error("[STUDIODO] Tabel database belum ada. Jalankan: npm run db:push");
  }
  if (err?.code === "ECONNREFUSED") {
    console.error("[STUDIODO] Tidak bisa konek ke database Postgres. Pastikan DATABASE_URL benar dan Postgres bisa dijangkau.");
  }
  if (err?.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: "File terlalu besar. Gunakan gambar yang lebih kecil (maksimal 4 MB)." });
    return;
  }
  if (err?.type === "entity.too.large") {
    res.status(413).json({ error: "Ukuran file terlalu besar untuk disimpan. Gunakan gambar dengan resolusi lebih kecil." });
    return;
  }
  const status = Number(err?.status) >= 400 && Number(err?.status) < 600 ? Number(err.status) : 500;
  // Server-side failures are logged above and in the activity log; their raw message (often a database error with the SQL
  // and its parameters) is not for the client.
  res.status(status).json({ error: status >= 500 ? "Terjadi kesalahan di server. Coba lagi, atau hubungi admin STUDIODO bila berulang." : err?.message ?? "Permintaan tidak valid" });
});

async function checkDatabase() {
  try {
    await client`SELECT 1`;
    console.log("[STUDIODO] Koneksi database OK");
  } catch (error: any) {
    console.error("[STUDIODO] ⚠️  Gagal konek ke database:", error?.message ?? error);
    console.error("[STUDIODO] Server tetap jalan, tapi endpoint /api/* akan mengembalikan error 500 sampai database siap.");
  }
}

// Neon's serverless compute auto-suspends after a few minutes idle; the next
// query then pays a multi-second cold-start (measured ~6s) before it
// responds — that's what makes a customer's gallery QR feel slow or, if the
// idle stretch was long enough, time out into an outright error. A periodic
// no-op query keeps compute from ever suspending. Set KEEP_DB_WARM=false to
// disable — this does spend more Neon compute-hours than letting it suspend
// during genuinely idle periods, so it can push a free-tier project over its
// monthly compute-hour allowance faster.
function startKeepDbWarm() {
  if (process.env.KEEP_DB_WARM === "false") return;
  const intervalMs = Number(process.env.KEEP_DB_WARM_INTERVAL_MS) || 4 * 60 * 1000;
  setInterval(() => {
    client`SELECT 1`.catch((error: any) => console.error("[STUDIODO] keep-alive ping gagal:", error?.message ?? error));
  }, intervalMs);
}

// Automatic notifications (booth licence ending / locked / offline). Idempotent, so a restart or overlap is harmless.
function startNotificationRules() {
  const run = () => { void pruneEmailLog(); return runNotificationRules().catch((error: any) => console.error("[STUDIODO] aturan notifikasi gagal:", error?.message ?? error)); };
  setTimeout(run, 60_000);
  setInterval(run, 30 * 60 * 1000);
}

// Phone alerts (Web Push) for booths that went quiet or report a broken camera/printer. Memory-only cooldowns, so a restart may repeat one alert.
function startBoothWatch() {
  const run = () => watchBooths().catch((error: any) => console.error("[STUDIODO] pemantau booth gagal:", error?.message ?? error));
  setTimeout(run, 90_000);
  setInterval(run, 2 * 60 * 1000);
}

// Follow-up reminders: tasks that came due since the last run raise one entry in the activity feed. Idempotent.
function startLeadReminders() {
  const run = () => runLeadReminders().catch((error: any) => console.error("[STUDIODO] pengingat follow-up gagal:", error?.message ?? error));
  setTimeout(run, 90_000);
  setInterval(run, 15 * 60 * 1000);
  // Automatic WhatsApp renewal reminders to tenants (off until the owner switches it on; idempotent, only 08:00–20:00 WIB).
  const runTenantWa = () => runTenantWaReminders().catch((error: any) => console.error("[STUDIODO] pengingat WhatsApp tenant gagal:", error?.message ?? error));
  setTimeout(runTenantWa, 150_000);
  setInterval(runTenantWa, 30 * 60 * 1000);
  // Morning summary to the owner's WhatsApp (off until switched on; at most once per WIB day).
  const runDigest = () => runDailyDigest().catch((error: any) => console.error("[STUDIODO] ringkasan pagi gagal:", error?.message ?? error));
  setTimeout(runDigest, 180_000);
  setInterval(runDigest, 10 * 60 * 1000);
}

// On Vercel the platform calls the exported app per request (api/index.js): there is no long-lived process to listen on a
// port or to run the keep-alive / notification timers. The PC-hosted kiosk API keeps running those.
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`[STUDIODO] server jalan di http://localhost:${PORT}`);
    checkDatabase();
    startKeepDbWarm();
    startNotificationRules();
    startBoothWatch();
    startLeadReminders();
    startContentPublisher(); // Instagram scheduler (renders with Chrome, so only on the PC-hosted server)
  });
}

export default app;
