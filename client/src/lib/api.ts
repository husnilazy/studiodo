import { tracked } from "./netActivity";
import { getApiBaseUrl, getDeviceId, getDeviceToken, getKioskKey, refreshDeviceIdentity } from "./apiConfig";
import { videoExtension } from "@/lib/videoMime";
import type { LayoutElement, ScreenOrientation } from "./screenBuilder/types";

const ADMIN_TOKEN_KEY = "studiodo-admin-token";
// A phone/browser that signed in through "Luncurkan di HP" keeps its session here (a normal web page has no OS keystore).
// Never used inside the desktop app: its kiosk window shares this storage with the admin window.
const ADMIN_REMEMBER_KEY = "studiodo-admin-token-remember";

const inDesktopApp = () => Boolean(window.studiodo?.getAdminSession);
/** The desktop app's remembered login belongs to admin windows only; the customer-facing kiosk window must never pick it up. */
const inAdminContext = () => window.location.hash.startsWith("#/admin");

let adminToken: string | null = null;
try {
  adminToken = sessionStorage.getItem(ADMIN_TOKEN_KEY);
  if (!adminToken && !inDesktopApp()) adminToken = localStorage.getItem(ADMIN_REMEMBER_KEY);
} catch {
  // storage can throw in private/locked-down contexts — admin just has to log in again.
}

function tokenIsViewOnly(token: string | null): boolean {
  try { return Boolean(token && JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).ro === true); } catch { return false; }
}

/** Desktop app: load the remembered admin login from the OS keystore (admin windows only). Await before first render. */
export async function hydrateAdminSession(): Promise<void> {
  if (adminToken || !inDesktopApp() || !inAdminContext()) return;
  try {
    const saved = await window.studiodo!.getAdminSession!();
    if (saved) setAdminTokenInMemory(saved);
  } catch {
    // keystore unreadable: the admin just logs in again
  }
}

function setAdminTokenInMemory(token: string | null) {
  adminToken = token;
  try {
    if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // ignore — token still works for the rest of this session via the in-memory variable
  }
}

export function getAdminToken() {
  return adminToken;
}

/** True when the current admin token is a read-only "lihat sebagai tenant" session opened from Admin Pusat (server refuses every write). */
export function isViewOnlyAdmin(): boolean {
  return tokenIsViewOnly(adminToken);
}

/**
 * Sets (or clears, with null) the admin session. In an admin window of the desktop app it is also remembered in the OS keystore
 * (and on a phone, in local storage) so the tenant is not asked to log in at every launch. Logging out / an expired session clears it.
 */
export function setAdminToken(token: string | null) {
  const wasViewOnly = tokenIsViewOnly(adminToken);
  setAdminTokenInMemory(token);
  if (token && tokenIsViewOnly(token)) return; // a 30-minute impersonation is never remembered
  try {
    if (inDesktopApp()) {
      if (!inAdminContext()) return;
      if (token) void window.studiodo!.setAdminSession!(token);
      else if (!wasViewOnly) void window.studiodo!.clearAdminSession!();
    } else if (token) {
      if (localStorage.getItem(ADMIN_REMEMBER_KEY)) localStorage.setItem(ADMIN_REMEMBER_KEY, token); // keep a remembered phone session fresh
    } else if (!wasViewOnly) {
      localStorage.removeItem(ADMIN_REMEMBER_KEY);
    }
  } catch {
    // remembering is a convenience: failing to do it must never break signing in
  }
}

/** Remember this browser's admin login (used by the phone link: the phone should not need the QR again tomorrow). */
export function rememberAdminOnThisBrowser(token: string) {
  setAdminTokenInMemory(token);
  try { if (!inDesktopApp()) localStorage.setItem(ADMIN_REMEMBER_KEY, token); } catch { /* ignore */ }
}

/** Persist a token for the desktop app's admin windows from a non-admin window (the first-run pairing screen). */
export function rememberAdminForDesktop(token: string) {
  try { if (inDesktopApp()) void window.studiodo!.setAdminSession!(token); } catch { /* ignore */ }
}

/** Trade the current session for a fresh 30-day one. Best effort: a network blip just keeps the current token. */
export async function refreshAdminSession(): Promise<void> {
  if (!adminToken || tokenIsViewOnly(adminToken)) return;
  try {
    const result = await api.refreshAdminSession();
    if (result?.token) setAdminToken(result.token);
  } catch {
    // keep the current token
  }
}

export interface QrisBalance {
  settlement: "direct" | "platform";
  since: string | null;
  grossIncome: number;
  platformFee: number;
  netIncome: number;
  withdrawn: number;
  pending: number;
  available: number;
  paymentCount: number;
  rules: { feePercent: number; minAmount: number; flatFee: number };
  /** Received but still in the hold period (not withdrawable yet). */
  onHold?: number;
  adjustments?: number;
  policy?: { enabled: boolean; mode: "anytime" | "window"; minAmount: number; maxAmount: number; dailyMaxAmount: number; dailyMaxCount: number; holdDays: number; cooldownHours: number; flatFee: number | null };
  window?: { open: boolean; label: string; nextOpenAt: string | null };
}
export interface WithdrawalRow {
  id: string;
  amount: string;
  feeAmount: string;
  netAmount: string;
  status: "pending" | "processing" | "paid" | "rejected";
  bankName: string;
  accountNumber: string;
  accountName: string;
  requestNote: string | null;
  adminNote: string | null;
  transferReference: string | null;
  requestedAt: string;
  processedAt: string | null;
  holdUntil?: string | null;
}
export interface WithdrawalOverview {
  balance: QrisBalance;
  items: WithdrawalRow[];
  lastAccount: { bankName: string; accountNumber: string; accountName: string } | null;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Without this, a slow/hung request (cold-started Neon compute, a flaky
// tunnel hop) never actually failed — it just sat there forever, so a button
// with no loading indicator of its own (e.g. "Terapkan voucher") looked
// completely unresponsive with no way to tell if it was still trying or
// dead. 25s is generous enough for a real cold start while still giving
// every request a definite end.
const DEFAULT_TIMEOUT_MS = 25000;

/**
 * The credentials every kiosk request must carry: the booth key, this computer's id, and its device secret. Uploads used to build
 * their own headers with the key alone, which the stricter server (device binding, 0.1.19) no longer accepts, so ALL kiosk
 * requests go through this one function.
 */
export function kioskAuthHeaders(): Record<string, string> {
  const key = getKioskKey();
  if (!key) return {};
  const token = getDeviceToken();
  return { "x-kiosk-key": key, "x-device-id": getDeviceId(), ...(token ? { "x-device-token": token } : {}) };
}

// Big images/videos in admin saves (frame art, package photos, branding, screen-builder assets) travel as base64 data: URIs. A
// serverless host rejects request bodies over ~4.5 MB, so those are first PUT straight to object storage with a short-lived
// presigned URL and the save then carries the final https URL (the server already passes real URLs through unchanged).
// Any failure — storage is not R2, bucket CORS not set up yet, offline — leaves the data: URI in place: the old path.
const OFFLOAD_MIN_CHARS = 400_000;
const OFFLOAD_PATHS = /^\/(packages|frames|config)(\/|$|\?)/;
const DATA_URI = /^data:((?:image|video)\/[\w.+-]+);base64,/;

function uploadFolderFor(path: string): string {
  if (path.startsWith("/packages")) return "packages";
  if (path.startsWith("/frames")) return "templates";
  if (path.startsWith("/config/screen-layout")) return "layouts";
  return "branding";
}

type PresignedUpload = { direct: boolean; uploadUrl?: string; url?: string; headers?: Record<string, string> };

async function putToStorage(blob: Blob, folder: string): Promise<string | null> {
  const contentType = blob.type === "image/jpg" ? "image/jpeg" : blob.type;
  const meta = await request<PresignedUpload>("/config/upload-url", { method: "POST", body: JSON.stringify({ folder, contentType, size: blob.size }) });
  if (!meta?.direct || !meta.uploadUrl || !meta.url) return null;
  const put = await fetch(meta.uploadUrl, { method: "PUT", headers: meta.headers, body: blob });
  return put.ok ? meta.url : null;
}

async function offloadDataUris(path: string, body: string): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  const folder = uploadFolderFor(path);
  const done = new Map<string, string | null>();
  const walk = async (node: unknown): Promise<unknown> => {
    if (typeof node === "string") {
      if (node.length < OFFLOAD_MIN_CHARS || !DATA_URI.test(node)) return node;
      if (!done.has(node)) {
        try {
          done.set(node, await putToStorage(await (await fetch(node)).blob(), folder));
        } catch {
          done.set(node, null);
        }
      }
      return done.get(node) ?? node;
    }
    if (Array.isArray(node)) return Promise.all(node.map(walk));
    if (node && typeof node === "object") {
      const entries = await Promise.all(Object.entries(node).map(async ([k, v]) => [k, await walk(v)] as const));
      return Object.fromEntries(entries);
    }
    return node;
  };
  return JSON.stringify(await walk(parsed));
}

// Admin list screens (packages, frames, kiosk keys, vouchers, withdrawals) re-fetched the same data on every tab switch,
// and each request is a full round trip to the cloud server. Reads are now reused for a few seconds and identical requests
// that are already in flight are shared; ANY write clears the cache, so a saved change is never hidden behind stale data.
const READ_CACHE_TTL_MS = 15_000;
const CACHEABLE_READS = /^\/(packages|frames|kiosk-keys|vouchers|withdrawals)(\/|\?|$)/;
const readCache = new Map<string, { at: number; value: unknown }>();
const readInFlight = new Map<string, Promise<unknown>>();

export async function request<T>(path: string, options?: RequestInit): Promise<T | undefined> {
  const method = (options?.method ?? "GET").toUpperCase();
  if (method !== "GET") {
    readCache.clear();
    readInFlight.clear();
  } else if (adminToken && !options?.body && CACHEABLE_READS.test(path)) {
    const key = `${adminToken.slice(-12)}|${path}`;
    const hit = readCache.get(key);
    if (hit && Date.now() - hit.at < READ_CACHE_TTL_MS) return hit.value as T | undefined;
    const pending = readInFlight.get(key);
    if (pending) return pending as Promise<T | undefined>;
    const promise = requestUncached<T>(path, options)
      .then((value) => { readCache.set(key, { at: Date.now(), value }); return value; })
      .finally(() => readInFlight.delete(key));
    readInFlight.set(key, promise);
    return promise;
  }
  return requestUncached<T>(path, options);
}

const GATEWAY_ERRORS = new Set([502, 503, 504, 530]);

// Reads are safe to repeat: two more tries ride out a dropped handshake or a tunnel reconnecting.
async function retryReads(send: () => Promise<Response>, signal: AbortSignal): Promise<Response> {
  for (const wait of [800, 2500]) {
    try {
      const res = await send();
      if (!GATEWAY_ERRORS.has(res.status)) return res;
    } catch (error) {
      if (signal.aborted) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  return send();
}

const REJECTED_DEVICE = ["activation_required", "device_token_invalid", "device_required"];

async function requestUncached<T>(path: string, options?: RequestInit, credentialsRetried = false): Promise<T | undefined> {
  if (adminToken && typeof options?.body === "string" && options.body.length >= OFFLOAD_MIN_CHARS && OFFLOAD_PATHS.test(path)) {
    options = { ...options, body: await offloadDataUris(path, options.body) };
  }
  const kioskKey = getKioskKey();
  const sentToken = getDeviceToken();
  let res: Response;
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => timeoutController.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const send = () => fetch(`${getApiBaseUrl()}${path}`, {
      ...options,
      // Express sends an ETag on JSON responses but no Cache-Control, which left
      // the browser free to reuse a stale cached GET (confirmed live: after
      // saving/resetting a screen-layout override, a reload kept showing the old
      // one until the cache was forced clear). None of this API's responses
      // should ever be cached — every endpoint is per-tenant dynamic state.
      cache: "no-store",
      signal: timeoutController.signal,
      headers: {
        ...(options?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...(adminToken ? { Authorization: `Bearer ${adminToken}` } : {}),
        ...kioskAuthHeaders(),
        ...(options?.headers ?? {}),
      },
    });
    const isRead = (options?.method ?? "GET").toUpperCase() === "GET";
    res = await tracked(() => (isRead ? retryReads(send, timeoutController.signal) : send()));
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new ApiError(0, "Server tidak merespon. Periksa koneksi internet atau coba lagi.");
    }
    throw new ApiError(0, "Server tidak dapat dijangkau. Periksa koneksi internet atau status server.");
  } finally {
    clearTimeout(timeoutId);
  }

  if (!GATEWAY_ERRORS.has(res.status)) window.dispatchEvent(new Event("studiodo-server-reachable"));

  if (res.status === 204 || res.headers.get("content-length") === "0") {
    if (!res.ok) throw new ApiError(res.status, `API error ${res.status}`);
    if (kioskKey) window.dispatchEvent(new Event("studiodo-kiosk-device-ok"));
    return undefined;
  }
  const text = await res.text();
  let body: any;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }

  // Only treat this as "admin session expired" when the server says it was
  // specifically the admin auth that failed — most endpoints are kiosk-key
  // authenticated and 401 independently (e.g. a revoked kiosk key), which
  // must never log the admin out of the dashboard.
  if (res.status === 401 && body?.code === "admin_auth_required" && path !== "/auth/login") {
    setAdminToken(null);
    window.dispatchEvent(new Event("studiodo-admin-unauthorized"));
  }
  // The key or secret this window holds may be outdated (the Admin window just activated this computer): load the current
  // ones and try once more before ever asking for the key again.
  const rejected = kioskKey && ((res.status === 401 && body?.code === "kiosk_auth_required") || (res.status === 403 && REJECTED_DEVICE.includes(body?.code)));
  if (rejected && !credentialsRetried) {
    await refreshDeviceIdentity();
    if (getDeviceToken() !== sentToken || getKioskKey() !== kioskKey) return requestUncached<T>(path, options, true);
  }
  // The server really does not accept this install: App.tsx shows sign-in + key, but only once no customer is mid-session.
  if (rejected) window.dispatchEvent(new Event("studiodo-kiosk-pairing-required"));
  if (res.status === 403 && body?.code === "kiosk_device_mismatch") {
    window.dispatchEvent(new Event("studiodo-kiosk-device-mismatch"));
  }
  // The booth's licence ran out: show the lock screen right away instead of waiting for the next heartbeat.
  if (res.status === 403 && body?.code === "subscription_locked" && kioskKey) {
    window.dispatchEvent(new CustomEvent("studiodo-subscription-locked", { detail: { reason: body.reason ?? null, message: body.error ?? null } }));
  }
  // Recovery path for the screen above — once any kiosk-authenticated request
  // succeeds again (e.g. an admin reset the device lock and the next periodic
  // heartbeat got through), clear it. Without this, a kiosk that got unlocked
  // server-side would stay stuck on the lock screen until someone restarted the
  // app, since nothing else in the running app re-checks that state.
  if (res.ok && kioskKey) {
    window.dispatchEvent(new Event("studiodo-kiosk-device-ok"));
  }
  if (!res.ok) {
    const contentType = res.headers.get("content-type") ?? "";
    const message = body?.error ?? (contentType.includes("text/html")
      ? `Server sedang tidak tersedia (HTTP ${res.status}). Coba lagi beberapa saat.`
      : `API error ${res.status}`);
    throw new ApiError(res.status, message);
  }
  return body as T;
}

export type CrmCustomer = {
  key: string; name: string | null; whatsapp: string | null; email: string | null; sessions: number; paidSessions: number; totalSpend: number;
  firstSeen: string; lastSeen: string; consent: boolean; lastFeedback: string | null; lastShareUrl: string | null;
  notes: string | null; tags: string[]; marketingOptOut: boolean;
};
export type CrmQuery = { q?: string; filter?: string; tag?: string; sort?: string; limit?: number; offset?: number };
export type CrmSession = {
  id: string; createdAt: string; completedAt: string | null; paymentStatus: string; paymentMethod: string; totalAmount: number; voucherCode: string | null;
  shareUrl: string | null; feedback: string | null; publishConsent: boolean; packageName: string | null; boothLabel: string | null; photoCount: number;
};
export type LiveBooth = {
  id: string; label: string; state: "locked" | "offline" | "payment" | "capture" | "review" | "idle"; paired: boolean; lastUsedAt: string | null;
  appVersion: string | null; diagnostics: { cameraOk: boolean; printerOk: boolean; networkOk: boolean; checkedAt: string } | null;
  licenseType: "trial" | "paid" | "unpaid"; lockReason: string | null; daysRemaining: number | null;
  current: { sessionId: string; stage: "payment" | "capture" | "review"; packageName: string | null; photoCount: number; photoTarget: number | null; amount: number; startedAt: string } | null;
  waiting: number; today: { sessions: number; paid: number; revenue: number; photos: number }; lastSessionAt: string | null;
};
export type LiveData = {
  now: string;
  summary: { booths: number; online: number; inSession: number; waitingPayment: number; offline: number; locked: number; sessionsToday: number; paidToday: number; revenueToday: number };
  booths: LiveBooth[];
  recent: { id: string; at: string; booth: string; packageName: string | null; amount: number; paymentStatus: string; done: boolean; hasContact: boolean }[];
};

function crmQs(params: CrmQuery) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
  return qs.toString();
}

// Upload responses can carry local-storage paths ("/storage/..."). Those resolve against the kiosk's own origin and show
// blank previews on the result screen, so anchor them to the API server's origin (no-op for absolute URLs / same-origin APIs).
function absoluteAssetUrl<T>(value: T): T {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return value;
  const base = getApiBaseUrl();
  if (!/^https?:\/\//i.test(base)) return value;
  try { return `${new URL(base).origin}${value}` as unknown as T; } catch { return value; }
}
function absolutizeMedia<T extends Record<string, any> | null | undefined>(row: T): T {
  if (!row || typeof row !== "object") return row;
  const out: Record<string, any> = { ...row };
  for (const key of ["stripUrl", "gifUrl", "videoUrl", "stopMotionUrl"]) if (key in out) out[key] = absoluteAssetUrl(out[key]);
  for (const key of ["mediaUrls", "slotClipUrls"]) if (Array.isArray(out[key])) out[key] = out[key].map(absoluteAssetUrl);
  return out as T;
}

export const api = {
  getCrmCustomers: (params: CrmQuery = {}) =>
    request<{ items: CrmCustomer[]; total: number; limit: number; offset: number; summary: { customers: number; withWhatsapp: number; consent: number; returning: number; new30d: number; lifetimeSpend: number }; tags: string[] }>(`/crm/customers?${crmQs(params)}`),
  getCrmCustomer: (key: string) => request<{ customer: CrmCustomer; sessions: CrmSession[] }>(`/crm/customer?key=${encodeURIComponent(key)}`),
  saveCrmCustomer: (body: { key: string; name?: string; notes?: string; tags?: string[]; marketingOptOut?: boolean }) =>
    request<{ ok: boolean }>("/crm/customer", { method: "PUT", body: JSON.stringify(body) }),
  getCrmExport: (params: CrmQuery = {}) => request<{ items: CrmCustomer[] }>(`/crm/export?${crmQs(params)}`),
  getLive: () => request<LiveData>("/live"),
  getPushKey: () => request<{ publicKey: string }>("/push/key"),
  subscribePush: (subscription: unknown, prefs: { payments: boolean; problems: boolean; offline: boolean }) => request<{ ok: boolean }>("/push/subscribe", { method: "POST", body: JSON.stringify({ subscription, prefs }) }),
  unsubscribePush: (endpoint: string) => request<{ ok: boolean }>("/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint }) }),
  pushStatus: (endpoint: string) => request<{ subscribed: boolean; prefs: { payments: boolean; problems: boolean; offline: boolean } | null; devices: number }>(`/push/status?endpoint=${encodeURIComponent(endpoint)}`),
  setPushPrefs: (endpoint: string, prefs: { payments: boolean; problems: boolean; offline: boolean }) => request<{ ok: boolean }>("/push/prefs", { method: "POST", body: JSON.stringify({ endpoint, prefs }) }),
  testPush: () => request<{ ok: boolean; sent: number }>("/push/test", { method: "POST", body: "{}" }),
  /** First-run activation: needs the tenant admin's login (adminToken) and the booth key; binds this computer. */
  activateKiosk: (body: { key: string; deviceId: string }) =>
    request<{ deviceToken: string; booth: { id: string; label: string | null; licenseType: string; locked: boolean; reason: string | null } }>("/kiosk-keys/activate", { method: "POST", body: JSON.stringify(body) }),
  /** One-time upgrade of a booth paired before activation existed: trade key + device id for the per-device secret. */
  upgradeKioskBinding: (body: { newDeviceId?: string }) =>
    request<{ deviceToken: string; deviceId: string | null }>("/kiosk-keys/upgrade-binding", { method: "POST", body: JSON.stringify(body) }),
  // Inside the desktop app the login is kept for 30 days (encrypted in the OS keystore); a plain browser keeps the short session.
  loginAdmin: (email: string, password: string) => request<{ token: string }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password, remember: Boolean(window.studiodo?.getAdminSession) }) }),
  refreshAdminSession: () => request<{ token: string }>("/auth/refresh", { method: "POST", body: "{}" }),
  createPhoneLink: () => request<{ url: string; expiresInSeconds: number }>("/auth/phone-link", { method: "POST", body: "{}" }),
  redeemPhoneLink: (code: string) => request<{ token: string }>("/auth/phone-link/redeem", { method: "POST", body: JSON.stringify({ code }) }),
  // Passwordless sign-in (Google / email link) — see server/lib/loginHandoff.ts
  getLoginProviders: () => request<{ google: boolean; googleButton: boolean; googleClientId: string | null; magic: boolean }>("/auth/providers"),
  startGoogleHandoff: () => request<{ id: string; poll: string; url: string; expiresInSeconds: number }>("/auth/handoff/google", { method: "POST", body: "{}" }),
  startMagicHandoff: (email: string) => request<{ id: string; poll: string; expiresInSeconds: number }>("/auth/handoff/magic", { method: "POST", body: JSON.stringify({ email }) }),
  pollHandoff: (id: string, poll: string) => request<{ status: "pending" | "verified" | "approved" | "failed" | "expired" | "invalid"; token?: string; error?: string }>(`/auth/handoff/${id}/poll`, { method: "POST", body: JSON.stringify({ poll }) }),
  logoutAdmin: () => request<{ ok: boolean }>("/auth/logout", { method: "POST" }),
  getMe: () => request<{
    tenantId: string;
    email: string;
    plan: string | null;
    status: string | null;
    subscriptionEndsAt: string | null;
    renewalWhatsapp: string | null;
    renewalCheckoutUrl: string | null;
    gracePeriodDays: number;
    portalUrl?: string;
    /** Per-booth licence summary of the whole account (older servers don't send it). */
    licenses?: { activeKeys: number; paid: number; trial: number; unpaid: number; locked: number; expiringSoon: number; nearestEndsAt: string | null };
  }>("/auth/me"),
  getStorageConfig: () => request<any>("/config/storage"),
  updateStorageConfig: (body: Record<string, unknown>) => request<{ ok: boolean }>("/config/storage", { method: "PATCH", body: JSON.stringify(body) }),
  getTenantConfig: (design?: "main") => request<Record<string, unknown>>(`/config/tenant${design ? "?design=main" : ""}`),
  clearBoothDesign: () => request<{ ok: true }>("/config/kiosk-config/booth", { method: "DELETE" }),
  saveKioskConfig: (config: Record<string, unknown>, scope: "booth" | "all" = "all") =>
    request<{ ok: boolean; images: Record<string, unknown> }>("/config/kiosk-config", { method: "PATCH", body: JSON.stringify({ config, scope }) }),
  getPlanFeatures: () => request<{
    planSlug: string | null;
    planName: string | null;
    kioskLimit: number | null;
    screenBuilderEnabled: boolean;
    gifVideoEnabled: boolean;
    kioskCount: number;
  }>("/config/plan-features"),
  updateKioskFlow: (body: { order: string[]; enabled: Record<string, boolean>; mode?: "standard" | "single"; singlePackageId?: string | null }) =>
    request<{ ok: boolean; kioskFlow: { order: string[]; enabled: Record<string, boolean>; mode?: "standard" | "single"; singlePackageId?: string | null } }>("/config/kiosk-flow", { method: "PATCH", body: JSON.stringify(body) }),
  getScreenLayout: (screenKey: string, orientation: ScreenOrientation) =>
    request<{ elements: LayoutElement[]; updatedAt: string | null }>(`/config/screen-layout?screenKey=${screenKey}&orientation=${orientation}`),
  updateScreenLayout: (screenKey: string, orientation: ScreenOrientation, elements: LayoutElement[]) =>
    request<{ ok: boolean; elements: LayoutElement[] }>("/config/screen-layout", { method: "PATCH", body: JSON.stringify({ screenKey, orientation, elements }) }),
  getKioskKeys: () => request<{ id: string; label: string | null; createdAt: string; lastUsedAt: string | null; revokedAt: string | null; appVersion?: string | null; lastDiagnostics?: { cameraOk: boolean; printerOk: boolean; networkOk: boolean; checkedAt: string } | null; boundDeviceId?: string | null; boundAt?: string | null; autoUpdateEnabled?: boolean; licenseType?: "trial" | "paid" | "unpaid"; licenseEndsAt?: string | null; locked?: boolean; lockReason?: string | null; daysRemaining?: number | null; graceDaysRemaining?: number | null }[]>("/kiosk-keys"),
  createKioskKey: (label: string) => request<{ id: string; label: string | null; createdAt: string; key: string }>("/kiosk-keys", { method: "POST", body: JSON.stringify({ label }) }),
  resetKioskKeyDevice: (id: string) => request<{ ok: boolean; id: string }>(`/kiosk-keys/${id}/reset-device`, { method: "POST" }),
  revealKioskKey: (id: string) => request<{ key: string }>(`/kiosk-keys/${id}/reveal`),
  revokeKioskKey: (id: string) => request<{ ok: boolean; id: string }>(`/kiosk-keys/${id}`, { method: "DELETE" }),
  setKioskKeyAutoUpdate: (id: string, autoUpdateEnabled: boolean) =>
    request<{ id: string; autoUpdateEnabled: boolean }>(`/kiosk-keys/${id}`, { method: "PATCH", body: JSON.stringify({ autoUpdateEnabled }) }),
  sendKioskHeartbeat: (body: { appVersion?: string; diagnostics?: { cameraOk: boolean; printerOk: boolean; networkOk: boolean } }) =>
    request<{
      ok: boolean;
      autoUpdateEnabled: boolean;
      subscription: {
        locked: boolean;
        reason?: "suspended" | "unpaid" | "trial_expired" | "expired" | null;
        message?: string | null;
        licenseType?: "trial" | "paid" | "unpaid" | null;
        licenseEndsAt?: string | null;
        lockAt?: string | null;
        daysRemaining?: number | null;
        graceDaysRemaining: number | null;
        renewalWhatsapp: string | null;
        renewalCheckoutUrl: string | null;
        portalUrl?: string | null;
      };
    }>("/kiosk-keys/heartbeat", { method: "POST", body: JSON.stringify(body) }),
  // Fire-and-forget from client/src/main.tsx's console.error override — a
  // failure here must never throw back into the console override itself
  // (that would recurse), so call sites wrap this in its own try/catch.
  reportKioskError: (body: { level: "error" | "warning"; message: string; stack?: string; appVersion?: string }) =>
    request<{ ok: boolean }>("/kiosk-keys/report-error", { method: "POST", body: JSON.stringify(body) }),
  getPublicConfig: (sessionId?: string) => request<{ baseUrl: string; brandName?: string; tagline?: string; logoUrl?: string | null; contactWhatsapp?: string | null; socialInstagram?: string | null; socialTiktok?: string | null; socialFacebook?: string | null; websiteUrl?: string | null; address?: string | null; accentColor?: string | null }>(`/config/public${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`),
  updateGalleryProfile: (body: Record<string, unknown>) => request<any>("/config/gallery-profile", { method: "PATCH", body: JSON.stringify(body) }),
  getPackages: () => request<any[]>("/packages"),
  createSession: (body: { packageId?: string; orientation: string; selectedExtras?: { id: string; name: string; price: number; qty?: number }[]; printQty?: number; offline?: boolean; clientId?: string; startedAt?: number; eventId?: string }) =>
    request<any>("/sessions", { method: "POST", body: JSON.stringify(body) }),
  patchSession: (id: string, body: Record<string, unknown>) =>
    request<any>(`/sessions/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  markEventFree: (id: string, eventName?: string) =>
    request<any>(`/sessions/${id}/mark-event-free`, { method: "POST", body: JSON.stringify({ eventName }) }),
  uploadPhoto: async (sessionId: string, slotIndex: number, blob: Blob) => {
    const form = new FormData();
    form.append("photo", blob, `slot-${slotIndex}.jpg`);
    form.append("slotIndex", String(slotIndex));
    const kioskKey = getKioskKey();
    const res = await fetch(`${getApiBaseUrl()}/sessions/${sessionId}/photo`, { method: "POST", body: form, headers: kioskKey ? kioskAuthHeaders() : undefined });
    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`Upload gagal (${res.status})${detail ? `: ${detail}` : ""}`);
    }
    return res.json();
  },
  // Admin: send a branding video (.mp4/.mov) to the server, which converts it; returns its hosted URL.
  uploadBrandingVideo: async (file: File) => {
    // An .mp4 up to 40 MB goes straight to storage (no size limit from the API host). The server's re-encode/shrink step is skipped
    // for it; .mov and bigger files still go through the server, which converts them.
    if (file.type === "video/mp4" && file.size <= 40 * 1024 * 1024) {
      try {
        const url = await putToStorage(file, "branding");
        if (url) return { url, sizeBytes: file.size, converted: false };
      } catch {
        // fall through to the server upload
      }
    }
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await fetch(`${getApiBaseUrl()}/config/branding-video`, { method: "POST", body: form, headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : undefined });
    if (!res.ok) {
      const body = await res.json().catch(() => ({} as { error?: string }));
      throw new Error(body.error || `Upload video gagal (${res.status})`);
    }
    return (await res.json()) as { url: string; sizeBytes: number; converted: boolean };
  },
  uploadMedia: async (sessionId: string, kind: "gif" | "video" | "stopmotion", blob: Blob) => {
    const form = new FormData();
    form.append("media", blob, `${kind}-${Date.now()}.${kind === "gif" ? "gif" : videoExtension(blob.type)}`);
    form.append("kind", kind);
    const kioskKey = getKioskKey();
    const res = await fetch(`${getApiBaseUrl()}/sessions/${sessionId}/media`, { method: "POST", body: form, headers: kioskKey ? kioskAuthHeaders() : undefined });
    if (!res.ok) throw new Error(`Media upload gagal: ${res.status}`);
    return absolutizeMedia(await res.json());
  },
  // The short clip captured at one specific photo shot (slotIndex), as
  // opposed to uploadMedia above which is the combined all-slots-at-once clip.
  uploadSlotMedia: async (sessionId: string, slotIndex: number, kind: "gif" | "video", blob: Blob) => {
    const form = new FormData();
    form.append("media", blob, `slot-${slotIndex}.${kind === "gif" ? "gif" : videoExtension(blob.type)}`);
    form.append("slotIndex", String(slotIndex));
    form.append("kind", kind);
    const kioskKey = getKioskKey();
    const res = await fetch(`${getApiBaseUrl()}/sessions/${sessionId}/slot-media`, { method: "POST", body: form, headers: kioskKey ? kioskAuthHeaders() : undefined });
    if (!res.ok) throw new Error(`Slot media upload gagal: ${res.status}`);
    return absolutizeMedia(await res.json());
  },
  uploadStrip: async (sessionId: string, blob: Blob) => {
    const form = new FormData();
    form.append("strip", blob, `strip-${Date.now()}.jpg`);
    const kioskKey = getKioskKey();
    const res = await fetch(`${getApiBaseUrl()}/sessions/${sessionId}/strip`, { method: "POST", body: form, headers: kioskKey ? kioskAuthHeaders() : undefined });
    if (!res.ok) throw new Error(`Upload strip gagal: ${res.status}`);
    return res.json();
  },
  finalizeSession: (id: string, body: Record<string, unknown>) =>
    request<any>(`/sessions/${id}/finalize`, { method: "POST", body: JSON.stringify(body) }),
  updateCustomer: (id: string, body: { whatsapp?: string; email?: string; publishConsent: boolean; feedback?: string }) =>
    request<any>(`/sessions/${id}/customer`, { method: "PATCH", body: JSON.stringify(body) }),
  getPublicSession: (id: string) => request<any>(`/sessions/${id}/public`),
  getRecentSessions: () => request<any[]>("/sessions/recent"),
  getCustomers: (params?: { limit?: number; offset?: number }) =>
    request<{ items: any[]; total: number; limit: number; offset: number }>(
      `/sessions?limit=${params?.limit ?? 100}&offset=${params?.offset ?? 0}`,
    ),
  getAdminOverview: () => request<any>("/sessions/admin/overview"),
  getNotifications: (limit = 20) => request<{ items: AdminNotification[]; unread: number }>(`/portal/notifications?limit=${limit}`),
  markNotificationsRead: (body: { ids: string[] } | { all: true }) => request<{ unread: number }>("/portal/notifications/read", { method: "POST", body: JSON.stringify(body) }),
  getReadiness: () => request<{ checks: ReadinessCheck[]; ready: boolean; done: number; total: number }>("/config/readiness"),
  // Per-booth settings (one kiosk key = one booth)
  getBooths: () => request<BoothSummary[]>("/booths"),
  getBooth: (id: string) => request<BoothDetail>(`/booths/${id}`),
  saveBooth: (id: string, body: { label?: string; boothMode?: "standard" | "event_only"; overrides: Record<string, string>; packageOverrides: Record<string, { price?: number; active?: boolean }> }) =>
    request<{ ok: boolean }>(`/booths/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  setBoothMode: (id: string, boothMode: "standard" | "event_only") => request<{ ok: boolean; boothMode: string }>(`/booths/${id}/mode`, { method: "PATCH", body: JSON.stringify({ boothMode }) }),
  // Events (Acara)
  getEvents: () => request<{ booths: { id: string; label: string | null; boothMode: string }[]; events: EventItem[] }>("/events"),
  saveEvent: (id: string | null, body: EventForm) =>
    request<{ event: EventItem }>(id ? `/events/${id}` : "/events", { method: id ? "PUT" : "POST", body: JSON.stringify(body) }),
  setEventEnabled: (id: string, enabled: boolean) => request<{ ok: boolean }>(`/events/${id}/enabled`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
  deleteEvent: (id: string) => request<{ ok: boolean }>(`/events/${id}`, { method: "DELETE" }),
  addEventFrame: (eventId: string, templateId: string) => request<{ ok: true }>(`/events/${eventId}/frames`, { method: "POST", body: JSON.stringify({ templateId }) }),
  getEventFrames: () => request<EventFrameOption[]>("/events/frames"),
  getEventGallery: (id: string, before?: string | null) => request<{ items: EventGalleryItem[]; next: string | null }>(`/events/${id}/gallery?limit=48${before ? `&before=${encodeURIComponent(before)}` : ""}`),
  getEventStats: (id: string) => request<EventStats>(`/events/${id}/stats`),
  getEventReport: (id: string, range: { from?: string; to?: string } = {}) => request<EventReportData>(`/events/${id}/report?${new URLSearchParams({ from: range.from ?? "", to: range.to ?? "" })}`),
  refundEventSession: (id: string, sessionId: string, reason: string) => request<{ amount: number }>(`/events/${id}/sessions/${sessionId}/refund`, { method: "POST", body: JSON.stringify({ reason }) }),
  getEventReportPdf: async (id: string, options: { from?: string; to?: string; gallery: boolean }): Promise<Blob> => {
    const query = new URLSearchParams({ from: options.from ?? "", to: options.to ?? "", gallery: options.gallery ? "1" : "0" });
    const res = await fetch(`${getApiBaseUrl()}/events/${id}/report.pdf?${query}`, { cache: "no-store", headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : undefined });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({} as { error?: string }))).error || `PDF gagal dibuat (${res.status})`);
    return res.blob();
  },
  getPublicGallery: (id: string) => request<{ url: string | null }>(`/events/${id}/public-gallery`),
  setPublicGallery: (id: string, enabled: boolean) => request<{ url: string | null }>(`/events/${id}/public-gallery`, { method: "PUT", body: JSON.stringify({ enabled }) }),
  getEventSession: (id: string, sessionId: string) => request<EventGalleryItem>(`/events/${id}/sessions/${sessionId}`),
  getEventContacts: (id: string) => request<{ eventName: string; contacts: EventContact[] }>(`/events/${id}/contacts`),
  getActiveEvent: () => request<{ event: KioskActiveEvent | null; boothMode: "standard" | "event_only" }>("/events/active"),
  // Help chat with the STUDIODO team ("Bantuan")
  getSupport: () => request<SupportChat>("/portal/support"),
  sendSupport: (body: string, attachments: SupportAttachment[] = []) => request<SupportChat>("/portal/support", { method: "POST", body: JSON.stringify({ body, attachments }) }),
  uploadSupportImage: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<SupportAttachment>("/portal/support/upload", { method: "POST", body: form });
  },
  createSupportCase: (body: { category: string; title: string; description: string; attachments: SupportAttachment[]; context: Record<string, string> }) =>
    request<{ caseNo: number; chat: SupportChat }>("/portal/support/cases", { method: "POST", body: JSON.stringify(body) }),
  readSupport: () => request<{ unread: number }>("/portal/support/read", { method: "POST" }),
  startQris: (sessionId: string) =>
    request<{ demo: boolean; qrString: string; invoiceId?: string; expiresInSeconds?: number; provider?: string; direct?: boolean }>("/payment/qris", { method: "POST", body: JSON.stringify({ sessionId }) }),
  getPaymentStatus: (sessionId: string) => request<any>(`/payment/status/${sessionId}`),
  startAdditionalPrint: (sessionId: string, quantity: number) => request<{ demo: boolean; qrString: string; amount: number; expiresInSeconds?: number }>("/payment/additional-print", { method: "POST", body: JSON.stringify({ sessionId, quantity }) }),
  redeemAdditionalPrintVoucher: (sessionId: string, code: string, quantity: number) =>
    request<{ valid: boolean; amount: number; cash?: boolean }>("/payment/additional-print/voucher", { method: "POST", body: JSON.stringify({ sessionId, code, quantity }) }),
  getPrintingConfig: (sessionId?: string) => request<{ enabled: boolean; label: string; price: number; max: number }>(`/config/printing${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`),
  updatePrintingConfig: (body: { enabled: boolean; label: string; price: number; max: number }) => request<{ enabled: boolean; label: string; price: number; max: number }>("/config/printing", { method: "PATCH", body: JSON.stringify(body) }),
  redeemVoucher: (sessionId: string, code: string) =>
    request<{ valid: boolean; amount: number; discount: number; cash?: boolean; invoiceNumber?: string; frame?: { id: string; name: string; imageUrl: string; slots: any[]; canvasWidth: number; canvasHeight: number; orientation: string; outputPreset?: string } | null }>("/payment/voucher", { method: "POST", body: JSON.stringify({ sessionId, code }) }),
  getPaymentConfig: () => request<{ hasSecretKey: boolean; hasWebhookToken: boolean; demoMode: boolean; cashPaymentEnabled: boolean; paymentProvider: "xendit" | "doku"; dokuClientId: string; hasDokuSecret: boolean; dokuEnvironment: "sandbox" | "production"; dokuQrisMode?: "checkout" | "snap"; dokuMerchantId?: string; dokuTerminalId?: string; dokuPostalCode?: string; hasDokuSnapKey?: boolean; qrisSettlement?: "direct" | "platform"; platform?: { ready: boolean; feePercent: number; holdDays: number; minWithdrawal: number; flatFee: number } }>("/config/payment"),
  testPaymentConnection: (provider: "xendit" | "doku") => request<{ ok: boolean; message: string }>("/config/payment/test", { method: "POST", body: JSON.stringify({ provider }) }),
  updatePaymentConfig: (body: { secretKey?: string; webhookToken?: string; qrisSettlement?: "direct" | "platform"; paymentProvider?: "xendit" | "doku"; dokuClientId?: string; dokuSecretKey?: string; dokuEnvironment?: "sandbox" | "production"; dokuQrisMode?: "checkout" | "snap"; dokuMerchantId?: string; dokuTerminalId?: string; dokuPostalCode?: string; dokuSnapPrivateKey?: string }) =>
    request<{ ok: boolean }>("/config/payment", { method: "PATCH", body: JSON.stringify(body) }),
  updateCashPaymentConfig: (enabled: boolean) => request<{ enabled: boolean }>("/config/cash-payment", { method: "PATCH", body: JSON.stringify({ enabled }) }),
  createCashVoucher: (body: { amount: number; customerName?: string }) => request<any>("/vouchers/cash", { method: "POST", body: JSON.stringify(body) }),
  getVouchers: () => request<any[]>("/vouchers"),
  createVoucher: (body: Record<string, unknown>) => request<any>("/vouchers", { method: "POST", body: JSON.stringify(body) }),
  getEventVouchers: (eventId: string) => request<{ items: { id: string; code: string; usedCount: number; maxUses: number | null; active: boolean; category: VoucherCategory | "cash"; cashAmount: string | null }[] }>(`/events/${eventId}/vouchers`),
  addEventVouchers: (eventId: string, body: { codes?: string[]; count?: number; prefix?: string; maxUses: number; category?: VoucherCategory; cashAmount?: number }) => request<{ added: number; skipped: string[] }>(`/events/${eventId}/vouchers`, { method: "POST", body: JSON.stringify(body) }),
  deleteEventVoucher: (eventId: string, voucherId: string) => request<{ ok: true }>(`/events/${eventId}/vouchers/${voucherId}`, { method: "DELETE" }),
  createVouchersBulk: (body: Record<string, unknown>) => request<{ codes: any[] }>("/vouchers/bulk", { method: "POST", body: JSON.stringify(body) }),
  getVoucherReport: (params: { voucherId?: string; from?: string; to?: string; limit?: number; offset?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.voucherId) query.set("voucherId", params.voucherId);
    if (params.from) query.set("from", params.from);
    if (params.to) query.set("to", params.to);
    if (params.limit) query.set("limit", String(params.limit));
    if (params.offset) query.set("offset", String(params.offset));
    const qs = query.toString();
    return request<{ summary: { totalRedemptions: number; totalDiscountGiven: number; totalRevenueAfterDiscount: number }; items: any[]; total: number; limit: number; offset: number }>(`/vouchers/report${qs ? `?${qs}` : ""}`);
  },
  updateVoucher: (id: string, body: Record<string, unknown>) => request<any>(`/vouchers/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteVoucher: (id: string) => request<void>(`/vouchers/${id}`, { method: "DELETE" }),
  getWithdrawals: () => request<WithdrawalOverview>("/withdrawals"),
  requestWithdrawal: (body: { amount: number; bankName: string; accountNumber: string; accountName: string; note?: string }) =>
    request<WithdrawalRow>("/withdrawals", { method: "POST", body: JSON.stringify(body) }),
  cancelWithdrawal: (id: string) => request<{ ok: boolean }>(`/withdrawals/${id}`, { method: "DELETE" }),
  getFrames: (orientation: string) => request<any[]>(`/frames?orientation=${orientation}`),
  /** Frames reserved for the stop-motion video (category "__stopmotion"); the normal picker never lists these. */
  getStopMotionFrames: () => request<any[]>("/frames?purpose=stopmotion"),
  createFrame: (template: { id: string; name: string; frameDataUrl: string; slots: unknown[]; canvasWidth: number; canvasHeight: number; orientation: string; category?: string; style?: string; outputPreset?: string }) =>
    request<any>("/frames", {
      method: "POST",
      body: JSON.stringify({
        id: template.id,
        name: template.name,
        frameImageUrl: template.frameDataUrl,
        slots: template.slots,
        canvasWidth: template.canvasWidth,
        canvasHeight: template.canvasHeight,
        orientation: template.orientation,
        category: template.category,
        style: template.style,
        outputPreset: template.outputPreset,
      }),
    }),
  updateFrame: (id: string, body: Record<string, unknown>) => request<any>(`/frames/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  getFrameCategories: () => request<{ categories: { key: string; label: string }[] }>("/frames/categories"),
  addFrameCategory: (label: string) => request<{ categories: { key: string; label: string }[] }>("/frames/categories", { method: "POST", body: JSON.stringify({ label }) }),
  getPackagesAll: () => request<any[]>("/packages/all"),
  createPackage: (body: Record<string, unknown>) => request<any>("/packages", { method: "POST", body: JSON.stringify(body) }),
  updatePackage: (id: string, body: Record<string, unknown>) => request<any>(`/packages/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deletePackage: (id: string) => request<{ ok: boolean; deleted: boolean; softDeleted: boolean; id: string }>(`/packages/${id}`, { method: "DELETE" }),
  deleteFrame: (id: string) => request<{ ok: boolean; id: string }>(`/frames/${id}`, { method: "DELETE" }),
};

export interface ReadinessCheck { id: string; title: string; status: "ok" | "warn" | "error"; message: string; action?: { label: string; target: string } }
export interface BoothSummary { id: string; label: string | null; boothMode?: "standard" | "event_only"; lastUsedAt: string | null; appVersion: string | null; customPrices: number; hiddenPackages: number; customLook: number }
export type EventState = "live" | "scheduled" | "ended" | "off" | "full";
export interface EventItem {
  id: string; name: string; description: string; imageUrl: string | null; enabled: boolean;
  startsAt: string | null; endsAt: string | null; freeEntry: boolean; voucherOnly: boolean; entryPrice: number | null; extraPrintPrice: number | null; extraPrintMax: number; timerEnabled: boolean; sessionTimerMinutes: number; maxPhotos: number;
  hasGif: boolean; hasVideo: boolean; revenueShare?: EventShare | null; sessionCap: number | null; kioskKeyIds: string[]; frameIds: string[]; revertToStandard: boolean; branding: Record<string, string>; settings?: Record<string, unknown>; state: EventState; sessionCount: number;
}
export type VoucherCategory = "discount" | "staff" | "cash_code";
export interface EventShare { partnerName: string; mode: "fixed" | "percent"; value: number; includeExtraPrint: boolean; includeStaff: boolean; includeFree: boolean }
export type PayCategory = "qris" | "cash" | "voucher" | "staff" | "free" | "other";
export interface EventReportRow {
  sessionId: string; code: string; at: string; booth: string; category: PayCategory; voucherCode: string | null;
  qris: number; cash: number; other: number; extraSheets: number; extra: number; gross: number; refund: number; refundReason: string | null; partner: number; owner: number; photos: number; shareUrl: string | null;
}
export interface EventReportData {
  eventName: string; from: string | null; to: string | null; generatedAt: string;
  sharing: { source: "event" | "booth" | "none"; partnerName: string; rule: string };
  totals: {
    sessions: number; paidSessions: number; unpaid: number;
    qris: { count: number; amount: number }; cash: { count: number; amount: number }; other: { count: number; amount: number };
    voucher: { count: number }; staff: { count: number }; free: { count: number };
    extraPrint: { sheets: number; amount: number }; refund: { count: number; amount: number }; gross: number; partner: number; owner: number;
  };
  rows: EventReportRow[];
  vouchers: { code: string; category: "voucher" | "staff" | "cash"; uses: number; amount: number; sessions: { sessionId: string; code: string }[] }[];
}
export type EventForm = Omit<EventItem, "id" | "state" | "sessionCount" | "imageUrl"> & { imageUrl?: string | null };
export interface EventStats {
  event: EventItem;
  totals: { sessions: number; completed: number; photos: number; gifs: number; videos: number; contacts: number; consents: number; free: number; paid: number; revenue: number };
  perBooth: { kioskKeyId: string | null; label: string; sessions: number; photos: number }[];
  timeline: { hour: string; count: number }[];
  recent: { id: string; createdAt: string; booth: string | null; shareUrl: string | null; thumb: string }[];
}
export interface EventGalleryItem { id: string; createdAt: string; orientation: string; shareUrl: string | null; booth: string | null; stripUrl: string | null; photoUrls: string[]; gifUrl: string | null; videoUrl: string | null }
export interface EventContact { at: string; whatsapp: string | null; email: string | null; consent: boolean; feedback: string | null; booth: string }
export interface KioskActiveEvent {
  id: string; name: string; description: string; imageUrl: string | null; startsAt: string; endsAt: string; freeEntry: boolean; voucherOnly?: boolean; entryPrice?: number | null;
  timerEnabled: boolean; sessionTimerMinutes: number; maxPhotos: number; hasGif: boolean; hasVideo: boolean;
  /** How many frames this event offers; > 0 = the picker lists only those. */
  frameCount: number;
  /** Look of this event (colours, texts, logo / cover / banner) laid over the booth's own while it is live. */
  branding: Record<string, string>;
  version: string;
  settings?: Record<string, unknown>;
}
export interface EventFrameOption { id: string; name: string; orientation: string; eventOnly: boolean; imageUrl: string | null; slots: { x: number; y: number; w: number; h: number; rotation?: number }[]; canvasWidth: number; canvasHeight: number; outputPreset: string }
export interface BoothDetail {
  booth: { id: string; label: string | null; boothMode?: "standard" | "event_only" };
  overrides: Record<string, string>;
  packageOverrides: Record<string, { price?: number; active?: boolean }>;
  packages: { id: string; name: string; price: number; active: boolean; photoCount: number }[];
}
export interface SupportAttachment { url: string; name: string }
export interface SupportCaseSummary { id: string; caseNo: number; title: string; category: string; status: "new" | "investigating" | "waiting" | "resolved" | "wontfix"; createdAt: string; updatedAt: string }
export interface SupportChat {
  status: "open" | "resolved";
  unread: number;
  messages: { id: string; sender: "tenant" | "admin"; body: string; attachments?: SupportAttachment[]; caseId?: string | null; createdAt: string }[];
  /** International digits of the STUDIODO team's WhatsApp (wa.me format), when the platform has one set. */
  whatsapp?: string | null;
  cases?: SupportCaseSummary[];
}

export interface AdminNotification {
  id: string;
  kind: string;
  severity: "info" | "success" | "warning" | "critical" | string;
  title: string;
  body: string | null;
  linkUrl: string | null;
  createdAt: string;
  read: boolean;
}
