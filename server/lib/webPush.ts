import webpush from "web-push";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { kioskKeys, pushSubscriptions, pushVapid } from "../db/schema.js";
import { decryptSecret, encryptSecret } from "./secretBox.js";

// Web Push to the owner's phone (the PWA at /m): a payment came in, a booth went quiet, the camera or printer broke.
// Sending is always fire-and-forget: a push problem must never break the payment or heartbeat that triggered it.

export type PushKind = "payments" | "problems" | "offline";
export interface PushMessage { title: string; body: string; url?: string; tag?: string }

let vapidReady: Promise<{ publicKey: string } | null> | null = null;

/** The VAPID key pair: env vars when set, otherwise generated once and kept in the database (private key encrypted). */
function ensureVapid(): Promise<{ publicKey: string } | null> {
  vapidReady ??= (async () => {
    try {
      let publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
      let privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
      if (!publicKey || !privateKey) {
        const [row] = await db.select().from(pushVapid).limit(1);
        privateKey = row ? decryptSecret(row.privateKeyEnc) ?? undefined : undefined;
        publicKey = row?.publicKey;
        if (!publicKey || !privateKey) {
          const keys = webpush.generateVAPIDKeys();
          await db.insert(pushVapid).values({ id: 1, publicKey: keys.publicKey, privateKeyEnc: encryptSecret(keys.privateKey) })
            .onConflictDoUpdate({ target: pushVapid.id, set: { publicKey: keys.publicKey, privateKeyEnc: encryptSecret(keys.privateKey) } });
          publicKey = keys.publicKey;
          privateKey = keys.privateKey;
        }
      }
      webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@studiodo.id", publicKey, privateKey);
      return { publicKey };
    } catch (error) {
      console.error("[push] kunci VAPID tidak bisa disiapkan", error);
      vapidReady = null; // try again on the next call (e.g. the migration had not run yet)
      return null;
    }
  })();
  return vapidReady;
}

export async function getPublicKey(): Promise<string | null> {
  return (await ensureVapid())?.publicKey ?? null;
}

/** Pushes `message` to every device of the tenant that wants this kind; devices the push service reports gone are removed. */
export async function pushToTenant(tenantId: string, kind: PushKind, message: PushMessage): Promise<number> {
  try {
    if (!(await ensureVapid())) return 0;
    const subs = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.tenantId, tenantId));
    const wanted = subs.filter((s) => s.prefs?.[kind] !== false);
    if (wanted.length === 0) return 0;
    const payload = JSON.stringify({ title: message.title.slice(0, 80), body: message.body.slice(0, 200), url: message.url ?? "/#/m", tag: message.tag ?? kind });
    const dead: string[] = [];
    let sent = 0;
    await Promise.all(wanted.map(async (sub) => {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 3600, urgency: kind === "payments" ? "normal" : "high" });
        sent += 1;
      } catch (error: any) {
        if (error?.statusCode === 404 || error?.statusCode === 410) dead.push(sub.id);
        else console.error("[push] gagal kirim", error?.statusCode ?? error?.message);
      }
    }));
    if (dead.length) await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, dead));
    if (sent) await db.update(pushSubscriptions).set({ lastPushAt: new Date() }).where(and(eq(pushSubscriptions.tenantId, tenantId), inArray(pushSubscriptions.id, wanted.map((w) => w.id))));
    return sent;
  } catch (error) {
    console.error("[push] gagal", error);
    return 0;
  }
}

const rupiah = (n: number) => `Rp ${Math.round(n).toLocaleString("id-ID")}`;
const SOURCE: Record<string, string> = { session: "Sesi foto", additional_print: "Cetak tambahan", pos_order: "Kasir", cash_invoice: "Invoice cash" };
const METHOD: Record<string, string> = { qris: "QRIS", cash: "Cash", transfer: "Transfer" };

/** A payment was written to the money book. Refunds, zero amounts and sandbox (test) money stay silent. */
export function notifyPayment(row: { tenantId: string; amount: string | number; source: string; method: string; flag?: string | null; kioskKeyId?: string | null }) {
  const amount = Number(row.amount);
  if (!(amount > 0) || row.source === "refund" || row.flag === "sandbox") return;
  // After the surrounding database transaction has had time to commit.
  setTimeout(() => {
    void (async () => {
      let booth = "";
      if (row.kioskKeyId) {
        const [k] = await db.select({ label: kioskKeys.label }).from(kioskKeys).where(eq(kioskKeys.id, row.kioskKeyId));
        booth = k?.label ? ` · ${k.label}` : "";
      }
      await pushToTenant(row.tenantId, "payments", {
        title: `Pembayaran masuk ${rupiah(amount)}`,
        body: `${SOURCE[row.source] ?? row.source} · ${METHOD[row.method] ?? row.method}${booth}`,
        tag: `pay-${row.source}`,
      });
    })();
  }, 1500);
}

// A problem repeated by the same booth is pushed at most once per cooldown.
const lastProblem = new Map<string, number>();
export function pushProblemOnce(tenantId: string, key: string, kind: PushKind, message: PushMessage, cooldownMs = 30 * 60_000) {
  const id = `${tenantId}|${key}`;
  const last = lastProblem.get(id) ?? 0;
  if (Date.now() - last < cooldownMs) return;
  lastProblem.set(id, Date.now());
  void pushToTenant(tenantId, kind, message);
}

const OFFLINE_AFTER_MS = 12 * 60_000; // the kiosk reports every 5 minutes
const recovered = new Set<string>();

/** Every couple of minutes: booths that went quiet, and cameras/printers that the booth itself reports as broken. */
export async function watchBooths(now = Date.now()): Promise<void> {
  const keys = await db.select({
    id: kioskKeys.id, tenantId: kioskKeys.tenantId, label: kioskKeys.label, lastUsedAt: kioskKeys.lastUsedAt,
    diagnostics: kioskKeys.lastDiagnostics, boundDeviceId: kioskKeys.boundDeviceId, licenseType: kioskKeys.licenseType,
  }).from(kioskKeys).where(isNull(kioskKeys.revokedAt));
  for (const key of keys) {
    if (!key.boundDeviceId || key.licenseType === "unpaid" || !key.lastUsedAt) continue; // never paired / not licensed: nothing to watch
    const name = key.label?.trim() || "Booth";
    const silentMs = now - key.lastUsedAt.getTime();
    if (silentMs >= OFFLINE_AFTER_MS && silentMs <= 3 * 86_400_000) {
      pushProblemOnce(key.tenantId, `offline:${key.id}`, "offline", { title: `${name} tidak terhubung`, body: `Tidak ada kabar dari booth sejak ${Math.round(silentMs / 60_000)} menit lalu. Cek PC dan internetnya.`, tag: `offline-${key.id}` }, 3 * 3_600_000);
      recovered.delete(key.id);
      continue;
    }
    if (silentMs < OFFLINE_AFTER_MS && lastProblem.has(`${key.tenantId}|offline:${key.id}`) && !recovered.has(key.id)) {
      recovered.add(key.id);
      lastProblem.delete(`${key.tenantId}|offline:${key.id}`);
      void pushToTenant(key.tenantId, "offline", { title: `${name} terhubung lagi`, body: "Booth kembali online.", tag: `offline-${key.id}` });
    }
    const d = key.diagnostics;
    if (d && now - Date.parse(d.checkedAt) < 15 * 60_000) {
      if (!d.cameraOk) pushProblemOnce(key.tenantId, `camera:${key.id}`, "problems", { title: `Kamera ${name} bermasalah`, body: "Kamera tidak terdeteksi. Cek kabel/baterai kamera di booth.", tag: `camera-${key.id}` });
      if (!d.printerOk) pushProblemOnce(key.tenantId, `printer:${key.id}`, "problems", { title: `Printer ${name} bermasalah`, body: "Printer tidak siap. Cek kertas, tinta, dan kabel.", tag: `printer-${key.id}` });
      if (!d.networkOk) pushProblemOnce(key.tenantId, `net:${key.id}`, "problems", { title: `Internet ${name} bermasalah`, body: "Booth melaporkan koneksi internet terputus.", tag: `net-${key.id}` });
    }
  }
}
