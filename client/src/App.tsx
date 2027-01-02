import { Route, Switch, Router, useLocation } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import KioskShell from "@/components/KioskShell";
import { isDashboardPath } from "@/lib/dashboardRoute";
import Idle from "@/pages/Idle";
import Tutorial from "@/pages/Tutorial";
import PilihPaket from "@/pages/PilihPaket";
import PilihOrientasi from "@/pages/PilihOrientasi";
import Pembayaran from "@/pages/Pembayaran";
import SesiFoto from "@/pages/SesiFoto";
import PreviewFoto from "@/pages/PreviewFoto";
import PilihFrame from "@/pages/PilihFrame";
import Hasil from "@/pages/Hasil";
import AdminPlaceholder from "@/pages/AdminPlaceholder";
import ShareGallery from "@/pages/ShareGallery";
import EventPublicGallery from "@/pages/EventPublicGallery";
import AdminDashboard from "@/pages/AdminDashboard";
import FrameManagement from "@/pages/FrameManagement";
import CustomFrames from "@/pages/CustomFrames";
import AdminAuthGate from "@/components/AdminAuthGate";
import KioskPairing from "@/pages/KioskPairing";
import CrewCashier from "@/pages/CrewCashier";
import MobileMonitor from "@/pages/MobileMonitor";
import PhoneEntry from "@/pages/PhoneEntry";
import SuperadminDashboard from "@/pages/SuperadminDashboard";
import ScreenBuilder from "@/pages/ScreenBuilder";
import ScreenDesigner from "@/pages/ScreenDesigner";
import { SCREEN_SPECS, type DesignScreen } from "../../server/lib/screenDesign";
import BuilderFrame from "@/pages/BuilderFrame";
import { useEffect, useRef, useState } from "react";
import { useKioskSession } from "@/lib/sessionStore";
import { clearKioskPairing, getDeviceToken, getHardwareDeviceId, isKioskPaired, refreshDeviceIdentity, setBoundDeviceId, setDeviceToken } from "@/lib/apiConfig";
import { api } from "@/lib/api";
import { prefetchFrames } from "@/lib/framesCache";
import { refreshActiveEvent, syncBoothConfigFromServer } from "@/lib/boothConfigStore";
import { useLicenseLocked } from "@/lib/subscriptionLockStore";
import SubscriptionLockedScreen from "@/components/SubscriptionLockedScreen";
import DeviceMismatchScreen from "@/components/DeviceMismatchScreen";
import KioskBootScreen from "@/components/KioskBootScreen";
import { IS_KIOSK_PREVIEW } from "@/lib/previewMode";

const IDLE_WARNING_SECONDS = 30;

function GlobalIdleTimer() {
  const [location, navigate] = useLocation();
  const resetSession = useKioskSession((s) => s.resetSession);
  const timersRef = useRef<{ warn?: ReturnType<typeof setTimeout>; tick?: ReturnType<typeof setInterval> }>({});
  // Seconds left before the session is thrown away, or null while the customer is active.
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  useEffect(() => {
    // Jangan aktifkan idle timer di halaman ini
    const isSafeRoute = location === "/" || location.startsWith("/admin") || location === "/m" || location === "/kasir" || location.startsWith("/superadmin") || location.startsWith("/share") || location.startsWith("/g/") || location.startsWith("/hp/") || location === "/hasil";
    // Sesi foto sudah lunas dibayar sebelum sampai di sini — 3 menit terlalu ketat untuk layar ini (customer
    // mungkin sedang pose, ganti filter, atau kamera butuh waktu nyambung) dan diam-diam membuang sesi yang
    // SUDAH DIBAYAR kalau timer ini kena. Kasih waktu lebih longgar di sini saja, bukan dihilangkan total.
    const idleTimeoutMs = (location === "/sesi-foto" ? 8 : 3) * 60 * 1000;

    const clear = () => {
      if (timersRef.current.warn) clearTimeout(timersRef.current.warn);
      if (timersRef.current.tick) clearInterval(timersRef.current.tick);
      timersRef.current = {};
    };

    const resetTimer = () => {
      clear();
      setSecondsLeft(null);
      if (isSafeRoute) return;

      // A visible countdown BEFORE the reset: customers used to lose a half-finished session with no warning at all.
      timersRef.current.warn = setTimeout(() => {
        const deadline = Date.now() + IDLE_WARNING_SECONDS * 1000;
        setSecondsLeft(IDLE_WARNING_SECONDS);
        timersRef.current.tick = setInterval(() => {
          const left = Math.ceil((deadline - Date.now()) / 1000);
          if (left <= 0) {
            clear();
            setSecondsLeft(null);
            resetSession();
            navigate("/");
          } else {
            setSecondsLeft(left);
          }
        }, 500);
      }, Math.max(1000, idleTimeoutMs - IDLE_WARNING_SECONDS * 1000));
    };

    resetTimer();

    const events = ["mousemove", "touchstart", "keydown", "click"] as const;
    events.forEach((name) => window.addEventListener(name, resetTimer));
    return () => {
      clear();
      events.forEach((name) => window.removeEventListener(name, resetTimer));
    };
  }, [location, navigate, resetSession]);

  if (secondsLeft === null) return null;
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-canvas/70 px-6 backdrop-blur-md" role="alertdialog" aria-live="assertive" aria-label="Masih di sini?">
      <div className="glass-panel flex w-full max-w-md flex-col items-center gap-5 rounded-[2rem] p-10 text-center">
        <div className="relative flex h-28 w-28 items-center justify-center">
          <svg viewBox="0 0 100 100" className="absolute inset-0 -rotate-90">
            <circle cx="50" cy="50" r="44" fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth="7" />
            <circle cx="50" cy="50" r="44" fill="none" stroke="var(--accent)" strokeWidth="7" strokeLinecap="round" strokeDasharray={2 * Math.PI * 44} strokeDashoffset={(2 * Math.PI * 44) * (1 - secondsLeft / IDLE_WARNING_SECONDS)} style={{ transition: "stroke-dashoffset 0.5s linear" }} />
          </svg>
          <span className="font-display text-4xl font-semibold">{secondsLeft}</span>
        </div>
        <div>
          <h2 className="font-display text-3xl font-semibold tracking-tight">Masih di sini?</h2>
          <p className="mt-2 text-muted">Sesi akan diulang dari awal dalam {secondsLeft} detik kalau layar tidak disentuh.</p>
        </div>
        <button type="button" className="k-btn k-btn-accent k-btn-lg w-full">Ya, lanjutkan</button>
      </div>
    </div>
  );
}
function AnimatedRoutes() {
  const [location] = useLocation();
  // A leftover `filter: blur(0px)` makes this wrapper the containing block of every position:fixed element inside it, so dashboard
  // modals, drawers and the Ctrl+K palette would centre and clip inside the page area instead of the window. The dashboards
  // therefore animate opacity/position only; the customer-facing kiosk screens keep the soft blur.
  const dashboard = isDashboardPath(location);
  return (
    // Enter animation in CSS only. An exit-then-enter wrapper (AnimatePresence mode "wait") stalled on quick navigation and left
    // the new page fully transparent: a blank screen until the next click. See lib/pageTransitions.test.ts.
      <div key={location} className={`h-full w-full ${dashboard ? "view-in" : "view-in-soft"}`}>
        <Switch>
          <Route path="/" component={Idle} />
          <Route path="/tutorial" component={Tutorial} />
          <Route path="/paket" component={PilihPaket} />
          <Route path="/orientasi" component={PilihOrientasi} />
          <Route path="/bayar" component={Pembayaran} />
          <Route path="/sesi-foto" component={SesiFoto} />
          <Route path="/preview" component={PreviewFoto} />
          <Route path="/frame" component={PilihFrame} />
          <Route path="/hasil" component={Hasil} />
          <Route path="/admin">{() => <AdminAuthGate><AdminDashboard /></AdminAuthGate>}</Route>
          <Route path="/admin/customers">{() => { window.location.hash = "#/admin"; return null; }}</Route>
          <Route path="/admin/frames">{() => <AdminAuthGate><FrameManagement /></AdminAuthGate>}</Route>
          <Route path="/admin/custom-frames">{() => <AdminAuthGate><CustomFrames /></AdminAuthGate>}</Route>
          <Route path="/admin/customizer">{() => { window.location.hash = "#/admin"; return null; }}</Route>
          <Route path="/admin/ui-builder/:screen?">{(params) => { const screen: DesignScreen = params.screen && Object.prototype.hasOwnProperty.call(SCREEN_SPECS, params.screen) ? (params.screen as DesignScreen) : "idle"; return <AdminAuthGate><ScreenDesigner key={screen} screen={screen} /></AdminAuthGate>; }}</Route>
          <Route path="/admin/screen-builder/:screenKey">{(params) => <AdminAuthGate><ScreenBuilder screenKey={params.screenKey} /></AdminAuthGate>}</Route>
          <Route path="/__builder/:screenKey">{(params) => (IS_KIOSK_PREVIEW ? <BuilderFrame screenKey={params.screenKey} /> : null)}</Route>
          <Route path="/m">{() => <AdminAuthGate><MobileMonitor /></AdminAuthGate>}</Route>
          <Route path="/kasir" component={CrewCashier} />
          <Route path="/superadmin" component={SuperadminDashboard} />
          <Route path="/hp/:code">{(params) => <PhoneEntry code={params.code} />}</Route>
          <Route path="/g/:token">{(params) => <EventPublicGallery token={params.token} />}</Route>
          <Route path="/share/:id">{(params) => <ShareGallery id={params.id} />}</Route>
          <Route>
            <div className="flex h-full items-center justify-center text-muted">Halaman tidak ditemukan</div>
          </Route>
        </Switch>
      </div>
  );
}

export default function App() {
  // The admin's live-preview frame runs the real kiosk screens only: no pairing, no lock screens, no server sync.
  const [paired, setPaired] = useState(() => IS_KIOSK_PREVIEW || isKioskPaired());
  const [deviceMismatch, setDeviceMismatch] = useState(false);
  // A locally-stored kiosk key can be stale (revoked, or reset to a different
  // device by an admin) without this kiosk knowing yet — Idle itself makes no
  // API call, so it used to render fine and only fail once the customer had
  // already tapped in deep enough to hit a page that talks to the server.
  // This gate makes the very first boot confirm the key against the server
  // before ever showing Idle, so an invalid/locked kiosk goes straight to the
  // right screen (KioskPairing / DeviceMismatchScreen) instead of glitching
  // mid-session.
  const [checkingPairing, setCheckingPairing] = useState(() => !IS_KIOSK_PREVIEW && isKioskPaired());
  const [location] = useHashLocation();
  const locked = useLicenseLocked();
  const [pairingRejected, setPairingRejected] = useState(false);
  // /admin*, /superadmin, and /share/* don't need a kiosk pairing (and must stay
  // reachable even when the kiosk is subscription-locked — the tenant still needs to
  // see the banner/renew, and existing public share links shouldn't break): admin
  // logs in with its own tenant credentials, superadmin is a separate platform-wide
  // login, and the public share page is opened by customers, not the kiosk.
  const isExemptRoute = IS_KIOSK_PREVIEW || location.startsWith("/admin") || location === "/m" || location === "/kasir" || location.startsWith("/superadmin") || location.startsWith("/share") || location.startsWith("/g/") || location.startsWith("/hp/");
  const needsPairing = !paired && !isExemptRoute;
  const subscriptionLocked = locked && !isExemptRoute;
  const isDeviceMismatched = deviceMismatch && !isExemptRoute;
  const isBooting = checkingPairing && !isExemptRoute && !needsPairing && !isDeviceMismatched;

  useEffect(() => {
    const onMismatch = () => setDeviceMismatch(true);
    const onOk = () => setDeviceMismatch(false);
    const onAccepted = () => setPairingRejected(false);
    const onPairingRequired = () => setPairingRejected(true);
    // "Pasang key baru" on the mismatch screen: the operator asked, so the sign-in screen comes now, on any route.
    const onPairNew = () => { clearKioskPairing(); setPairingRejected(false); setDeviceMismatch(false); setPaired(false); };
    window.addEventListener("studiodo-kiosk-pair-new", onPairNew);
    window.addEventListener("studiodo-kiosk-device-mismatch", onMismatch);
    window.addEventListener("studiodo-kiosk-device-ok", onOk);
    window.addEventListener("studiodo-kiosk-device-ok", onAccepted);
    window.addEventListener("studiodo-kiosk-pairing-required", onPairingRequired);
    return () => {
      window.removeEventListener("studiodo-kiosk-pair-new", onPairNew);
      window.removeEventListener("studiodo-kiosk-device-mismatch", onMismatch);
      window.removeEventListener("studiodo-kiosk-device-ok", onOk);
      window.removeEventListener("studiodo-kiosk-device-ok", onAccepted);
      window.removeEventListener("studiodo-kiosk-pairing-required", onPairingRequired);
    };
  }, []);

  // A rejected key never interrupts a customer: their photos stay on this computer (upload queue) and print as usual. The
  // sign-in screen appears once the booth is back on the start screen.
  useEffect(() => {
    if (!pairingRejected || IS_KIOSK_PREVIEW) return;
    if (location !== "/" && location !== "") return;
    clearKioskPairing();
    setPairingRejected(false);
    setDeviceMismatch(false);
    setPaired(false);
  }, [pairingRejected, location]);

  // The key is shared by all windows of the app: when Admin activates another key, pick up its secret right away.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== "studiodo-kiosk-key" || !event.newValue) return;
      void refreshDeviceIdentity().then(() => { setPairingRejected(false); setPaired(true); return syncBoothConfigFromServer(); }).catch(() => undefined);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Events start and end on the server's schedule while the kiosk stays open: re-ask which one is live, but only while the kiosk
  // is idle, so a customer in the middle of a session never has the timer or price rules change under them.
  const locationRef = useRef(location);
  locationRef.current = location;
  useEffect(() => {
    if (IS_KIOSK_PREVIEW || !paired) return;
    const tick = () => {
      const path = locationRef.current;
      if ((path === "/" || path === "") && !document.hidden) void refreshActiveEvent();
    };
    const timer = window.setInterval(tick, 45_000);
    return () => window.clearInterval(timer);
  }, [paired]);

  useEffect(() => {
    if (IS_KIOSK_PREVIEW || !isKioskPaired()) {
      setCheckingPairing(false);
      return;
    }
    // A pure network failure (offline kiosk) must NOT be treated the same as
    // a real "the server rejected this key" — offline mode is intentional
    // (see offlineStore.ts), so this only ever reacts to the specific
    // pairing-required/device-mismatch events dispatched by api.ts on an
    // actual 401/403, same mechanism the listener above already handles.
    // A booth paired by an older app version has no per-device secret yet: trade key + device id for one, once (this also moves
    // it to the hardware-derived id). Offline or already done: nothing happens and it is retried next start.
    const upgrade = async () => {
      if (getDeviceToken()) return;
      try {
        const r = await api.upgradeKioskBinding({ newDeviceId: getHardwareDeviceId() });
        if (r?.deviceToken) {
          if (r.deviceId) setBoundDeviceId(r.deviceId);
          await setDeviceToken(r.deviceToken);
        }
      } catch {
        // ignore
      }
    };
    // A slow or dead network must not hold the booth on the boot screen: it runs on the saved design until the sync lands.
    const bootLimit = window.setTimeout(() => setCheckingPairing(false), 5000);
    upgrade()
      .then(() => syncBoothConfigFromServer())
      .catch(() => {})
      .finally(() => {
        window.clearTimeout(bootLimit);
        setCheckingPairing(false);
        prefetchFrames();
      });
  }, []);

  return (
    <KioskShell>
      <Router hook={useHashLocation}>
        {needsPairing ? (
          <KioskPairing onPaired={() => setPaired(true)} />
        ) : isDeviceMismatched ? (
          <DeviceMismatchScreen />
        ) : isBooting ? (
          <KioskBootScreen />
        ) : subscriptionLocked ? (
          <SubscriptionLockedScreen />
        ) : (
          <>
            {!IS_KIOSK_PREVIEW && <GlobalIdleTimer />}
            <AnimatedRoutes />
          </>
        )}
      </Router>
    </KioskShell>
  );
}
