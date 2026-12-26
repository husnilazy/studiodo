import { api } from "@/lib/api";

// Browser side of the phone notifications (PWA at #/m): service worker, install prompt, Web Push subscription.

export type PushPrefs = { payments: boolean; problems: boolean; offline: boolean };

export const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && /^https?:$/.test(window.location.protocol);
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
/** Running as an installed app (home-screen icon) rather than in a browser tab. */
export const isStandalone = () => window.matchMedia?.("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;

let installEvent: (Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }) | null = null;
const listeners = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); installEvent = event as typeof installEvent; listeners.forEach((fn) => fn()); });
  window.addEventListener("appinstalled", () => { installEvent = null; listeners.forEach((fn) => fn()); });
}
export const canPromptInstall = () => installEvent !== null;
export const onInstallChange = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export async function promptInstall(): Promise<boolean> {
  if (!installEvent) return false;
  await installEvent.prompt();
  const choice = await installEvent.userChoice;
  installEvent = null;
  listeners.forEach((fn) => fn());
  return choice.outcome === "accepted";
}

/** Makes the browser install this page as "STUDIODO Pantau" (own name, start page and icon) instead of the Superadmin app. */
export function applyMonitorManifest() {
  const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  const previous = link?.getAttribute("href") ?? null;
  link?.setAttribute("href", "/manifest-monitor.webmanifest");
  return () => { if (previous) link?.setAttribute("href", previous); };
}

export const registerWorker = () => navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready);

const keyBytes = (base64: string) => {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export async function enablePush(prefs: PushPrefs): Promise<PushSubscription> {
  if (!pushSupported()) throw new Error("Browser ini belum mendukung notifikasi. Di iPhone, tambahkan dulu ke Layar Utama.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Izin notifikasi ditolak. Aktifkan lewat pengaturan situs di browser/HP.");
  const reg = await registerWorker();
  const key = await api.getPushKey();
  if (!key?.publicKey) throw new Error("Server belum siap mengirim notifikasi.");
  const existing = await reg.pushManager.getSubscription();
  const subscription = existing ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key.publicKey) as BufferSource });
  await api.subscribePush(subscription.toJSON(), prefs);
  return subscription;
}

export async function disablePush(): Promise<void> {
  const subscription = await currentSubscription();
  if (!subscription) return;
  await api.unsubscribePush(subscription.endpoint).catch(() => undefined);
  await subscription.unsubscribe();
}
