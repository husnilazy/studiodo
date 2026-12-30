import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useBoothConfig, applyThemeToDocument } from "@/lib/boothConfigStore";
import { useStickerLibrary } from "@/lib/stickerStore";
import { useOfflineStore, startNetworkMonitor } from "@/lib/offlineStore";
import { startKioskHeartbeat } from "@/lib/kioskHeartbeat";
import NetworkToast from "@/components/NetworkToast";
import OperatorConsole from "@/components/OperatorConsole";
import { useHiddenAdminEntry } from "@/lib/adminEntry";
import { useAutoInstallUpdate } from "@/lib/autoInstallUpdate";
import UpdateNotice from "@/components/UpdateNotice";
import { IS_KIOSK_PREVIEW } from "@/lib/previewMode";
import ScreenBackgroundLayer from "@/components/ScreenBackgroundLayer";
import { useHashLocation } from "wouter/use-hash-location";
import { isDashboardPath } from "@/lib/dashboardRoute";

export default function KioskShell({ children }: { children: React.ReactNode }) {
  const config = useBoothConfig((s) => s.config);
  const isOnline = useOfflineStore((s) => s.isOnline);
  const pendingCount = useOfflineStore((s) => s.pendingSessionCount + s.pendingPhotoCount + s.pendingStripCount);
  const syncInProgress = useOfflineStore((s) => s.syncInProgress);
  const queueProblem = useOfflineStore((s) => s.queueFailed || s.storageLow);
  const [showStatus, setShowStatus] = useState(false);
  // The admin and cashier pages live inside this shell too: they get none of the booth's background or decoration.
  const [location] = useHashLocation();
  const dashboard = isDashboardPath(location);

  // Crew shortcut: five quick taps on the bottom-left corner open the admin (see lib/adminEntry.ts).
  useHiddenAdminEntry();
  // A downloaded app update restarts the kiosk by itself while it sits idle (see lib/autoInstallUpdate.ts).
  const { countdown: updateCountdown } = useAutoInstallUpdate();

  // Start network monitor + fleet heartbeat once
  useEffect(() => {
    if (IS_KIOSK_PREVIEW) return; // the admin's preview frame must not report heartbeats or sync offline data
    startNetworkMonitor();
    startKioskHeartbeat();
  }, []);

  // Apply theme
  useEffect(() => {
    // The admin pages own the theme while they are open (see lib/adminTheme.ts) and hand it back when they close.
    if (document.documentElement.classList.contains("admin-themed")) return;
    applyThemeToDocument(config);
  }, [config]);

  // Cross-tab config sync
  useEffect(() => {
    if (IS_KIOSK_PREVIEW) return; // the admin's preview frame gets its design by postMessage instead
    const refreshConfig = (event: StorageEvent) => {
      if (event.key === "studiodo-booth-config") useBoothConfig.persist.rehydrate();
      if (event.key === "studiodo-sticker-library") useStickerLibrary.persist.rehydrate();
    };
    window.addEventListener("storage", refreshConfig);
    return () => window.removeEventListener("storage", refreshConfig);
  }, []);

  // Show status pill for 3s whenever status changes
  useEffect(() => {
    setShowStatus(true);
    const t = setTimeout(() => setShowStatus(false), 3000);
    return () => clearTimeout(t);
  }, [isOnline]);

  return (
    <div
      className="kinetic-shell relative h-full w-full overflow-hidden font-body antialiased"
      style={{
        backgroundColor: "var(--kiosk-background)",
        color: "var(--kiosk-text)",
        backgroundImage: !dashboard && config.backgroundGradientEnabled
          ? "linear-gradient(135deg, var(--kiosk-gradient-start), var(--kiosk-gradient-end))"
          : "none",
      }}
    >
      <ScreenBackgroundLayer />
      {!dashboard && <div className="kinetic-noise" />}

      {/* Network status pill (top-right) */}
      <AnimatePresence>
        {showStatus && (location === "/" || location === "" || dashboard) && (
          <motion.div
            initial={{ opacity: 0, x: 12 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 12 }}
            transition={{ duration: 0.2 }}
            className={`absolute right-4 top-4 z-50 flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium backdrop-blur-md ${
              isOnline
                ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-700"
                : "border-amber-400/40 bg-amber-500/15 text-amber-700"
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${isOnline ? "bg-emerald-400 animate-pulse" : "bg-amber-400"}`} />
            {isOnline ? "Online" : "Offline"}
            {!isOnline && config.offlineModeEnabled && <span className="opacity-60">· Mode lokal aktif</span>}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Persistent minimal indicator when offline (no popup) */}
      {!isOnline && !showStatus && config.offlineModeEnabled && (
        <div className="absolute right-4 top-4 z-50 flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-500/10 px-2.5 py-1 text-[10px] text-amber-700 backdrop-blur-sm">
          <span className="h-1 w-1 rounded-full bg-amber-400/70" />
          Offline
        </div>
      )}

      {/* The offline queue cannot be trusted: photos taken now might not survive until the internet is back. */}
      {queueProblem && (
        <div role="alert" className="absolute left-1/2 top-3 z-[60] -translate-x-1/2 rounded-full border border-red-400/50 bg-red-500/90 px-4 py-1.5 text-xs font-semibold text-white shadow-lg">
          Penyimpanan offline bermasalah (penuh/tidak tersedia). Hubungi crew.
        </div>
      )}

      {/* Pending sync badge */}
      {pendingCount > 0 && isOnline && (location === "/" || location === "" || dashboard) && (
        <div className={`k-sync-badge absolute right-4 top-10 z-50 flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] backdrop-blur-sm ${syncInProgress ? "border-sky-400/40 bg-sky-500/10 text-sky-700" : "border-accent/30 bg-accent/10 text-accent"}`}>
          {syncInProgress && <span className="h-1 w-1 animate-spin rounded-full border border-sky-400 border-t-transparent" />}
          {syncInProgress ? "Sync..." : `${pendingCount} pending`}
        </div>
      )}

      {children}

      {/* Global network change toasts */}
      {!IS_KIOSK_PREVIEW && <NetworkToast />}

      {/* Update notices: a countdown before the idle kiosk restarts itself (touch to postpone), and the "installing" screen */}
      {!IS_KIOSK_PREVIEW && <UpdateNotice mode="kiosk" />}
      <AnimatePresence>
        {updateCountdown && (
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }} className="absolute inset-x-0 bottom-6 z-[9000] mx-auto w-[min(90%,420px)] rounded-2xl border border-accent/40 bg-black/80 px-5 py-4 text-center text-white shadow-2xl backdrop-blur-md">
            <p className="text-sm font-semibold">Pembaruan{updateCountdown.version ? ` v${updateCountdown.version}` : ""} akan dipasang dalam {updateCountdown.seconds} detik</p>
            <p className="mt-1 text-xs text-white/70">Aplikasi akan restart sebentar. Sentuh layar untuk menunda.</p>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Operator console overlay — hidden until Ctrl+Shift+O */}
      {!IS_KIOSK_PREVIEW && <OperatorConsole />}
    </div>
  );
}
