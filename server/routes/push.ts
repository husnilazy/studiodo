import { Router } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { pushSubscriptions } from "../db/schema.js";
import { requireAdminAuth } from "../middleware/adminAuth.js";
import { getPublicKey, pushToTenant } from "../lib/webPush.js";

// Web Push for the owner's phone (mounted at /api/push, tenant-admin auth).
export const pushRouter = Router();
pushRouter.use(requireAdminAuth);

const PREF_KEYS = ["payments", "problems", "offline"] as const;
const cleanPrefs = (value: any) => ({
  payments: value?.payments !== false, problems: value?.problems !== false, offline: value?.offline !== false,
});

pushRouter.get("/key", async (_req, res) => {
  const key = await getPublicKey();
  if (!key) return res.status(503).json({ error: "Notifikasi HP belum siap di server (migrasi belum dijalankan?)" });
  res.json({ publicKey: key });
});

// POST /api/push/subscribe { subscription: PushSubscriptionJSON, prefs? }
pushRouter.post("/subscribe", async (req, res) => {
  const sub = req.body?.subscription;
  const endpoint = typeof sub?.endpoint === "string" ? sub.endpoint : "";
  const p256dh = sub?.keys?.p256dh, auth = sub?.keys?.auth;
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || typeof p256dh !== "string" || typeof auth !== "string") return res.status(400).json({ error: "Langganan notifikasi tidak valid" });
  const values = { tenantId: req.tenantId!, adminId: req.adminId ?? null, endpoint, p256dh, auth, userAgent: String(req.headers["user-agent"] ?? "").slice(0, 200), prefs: cleanPrefs(req.body?.prefs) };
  await db.insert(pushSubscriptions).values(values).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { tenantId: values.tenantId, adminId: values.adminId, p256dh, auth, userAgent: values.userAgent, prefs: values.prefs } });
  res.status(201).json({ ok: true });
});

pushRouter.post("/unsubscribe", async (req, res) => {
  const endpoint = String(req.body?.endpoint ?? "");
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.tenantId, req.tenantId!)));
  res.json({ ok: true });
});

// POST /api/push/prefs { endpoint, prefs }
pushRouter.post("/prefs", async (req, res) => {
  const endpoint = String(req.body?.endpoint ?? "");
  const prefs = cleanPrefs(req.body?.prefs);
  const [row] = await db.update(pushSubscriptions).set({ prefs }).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.tenantId, req.tenantId!))).returning({ id: pushSubscriptions.id });
  if (!row) return res.status(404).json({ error: "Perangkat ini belum berlangganan notifikasi" });
  res.json({ ok: true, prefs });
});

// GET /api/push/status?endpoint= — is this device subscribed, and with which preferences
pushRouter.get("/status", async (req, res) => {
  const endpoint = String(req.query.endpoint ?? "");
  const [row] = endpoint ? await db.select({ prefs: pushSubscriptions.prefs }).from(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.tenantId, req.tenantId!))) : [];
  const devices = (await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.tenantId, req.tenantId!))).length;
  res.json({ subscribed: Boolean(row), prefs: row?.prefs ?? null, devices, kinds: PREF_KEYS });
});

pushRouter.post("/test", async (req, res) => {
  const sent = await pushToTenant(req.tenantId!, "payments", { title: "Tes notifikasi STUDIODO", body: "Kalau ini muncul di HP, notifikasi pembayaran dan masalah booth sudah aktif.", tag: "test" });
  if (sent === 0) return res.status(409).json({ error: "Belum ada perangkat yang terdaftar untuk notifikasi" });
  res.json({ ok: true, sent });
});
