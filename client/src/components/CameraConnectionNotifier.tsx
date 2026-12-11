import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Icon } from "@/components/kiosk/Icons";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { detectTetherCameras, startTetherLiveView, stopTetherLiveView } from "@/lib/camera";
import { cameraTitle, diffConnections, emptyTracker, type CameraBrand, type CameraEvent, type TrackerState } from "@/lib/cameraConnections";

// Notifikasi di tengah layar saat kamera tersambung (atau terputus) — hanya dipasang di admin. Mengamati bridge kamera di
// PC ini; kartu hilang sendiri, berhenti menghitung mundur saat disorot atau saat live view dinyalakan.

const POLL_MS = 4000;
const SHOW_MS = { connected: 9000, disconnected: 7000 } as const;
const MAX_CARDS = 3;

const BRAND_CHIP: Record<CameraBrand, { label: string; className: string }> = {
  canon: { label: "Canon", className: "bg-red-500/10 text-red-600" },
  sony: { label: "Sony", className: "bg-fg/10 text-fg" },
  digicam: { label: "digiCamControl", className: "bg-indigo-500/10 text-indigo-600" },
  other: { label: "Kamera", className: "bg-fg/10 text-fg/70" },
};

interface Item { id: string; event: CameraEvent }

function hostOf(url: string) {
  return url.replace(/^https?:\/\//, "");
}

function Burst({ reduce }: { reduce: boolean }) {
  if (reduce) return null;
  const colors = ["bg-emerald-400", "bg-sky-400", "bg-amber-300", "bg-pink-400"];
  return (
    <>
      {Array.from({ length: 12 }, (_, i) => {
        const angle = (i / 12) * Math.PI * 2;
        return (
          <motion.span
            key={i}
            aria-hidden="true"
            className={`absolute left-1/2 top-1/2 h-2 w-2 rounded-full ${colors[i % colors.length]}`}
            initial={{ x: 0, y: 0, opacity: 1, scale: 1 }}
            animate={{ x: Math.cos(angle) * 78, y: Math.sin(angle) * 78, opacity: 0, scale: 0.3 }}
            transition={{ duration: 0.95, delay: 0.25, ease: "easeOut" }}
          />
        );
      })}
    </>
  );
}

function StatusBadge({ ok, reduce }: { ok: boolean; reduce: boolean }) {
  return (
    <div className="relative mx-auto flex h-28 w-28 items-center justify-center">
      {!reduce && ok && [0, 1, 2].map((i) => (
        <motion.span
          key={i}
          aria-hidden="true"
          className="absolute inset-2 rounded-full border-2 border-emerald-400/60"
          initial={{ scale: 0.8, opacity: 0.7 }}
          animate={{ scale: 1.75, opacity: 0 }}
          transition={{ duration: 1.8, delay: 0.5 + i * 0.45, repeat: 2, ease: "easeOut" }}
        />
      ))}
      <motion.div
        className={`relative flex h-24 w-24 items-center justify-center rounded-full text-white shadow-lg ${ok ? "bg-emerald-500 shadow-emerald-500/40" : "bg-amber-500 shadow-amber-500/40"}`}
        initial={{ scale: reduce ? 1 : 0 }}
        animate={ok || reduce ? { scale: 1 } : { scale: 1, x: [0, -7, 7, -5, 5, 0] }}
        transition={ok || reduce ? { type: "spring", stiffness: 260, damping: 16 } : { duration: 0.5, delay: 0.15 }}
      >
        {ok ? (
          <svg viewBox="0 0 24 24" className="h-12 w-12" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <motion.path d="M5 12.5l4.5 4.5L19 7.5" initial={{ pathLength: reduce ? 1 : 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.25, duration: 0.45 }} />
          </svg>
        ) : (
          <Icon name="warning" className="h-11 w-11" strokeWidth={2.2} />
        )}
      </motion.div>
      {ok && <Burst reduce={reduce} />}
    </div>
  );
}

function CameraCard({ event, onClose, onOpenSettings }: { event: CameraEvent; onClose: () => void; onOpenSettings: () => void }) {
  const ok = event.kind === "connected";
  const reduce = useReducedMotion() ?? false;
  const total = SHOW_MS[event.kind];
  const [remaining, setRemaining] = useState<number>(total);
  const [hover, setHover] = useState(false);
  const [live, setLive] = useState(false);
  const [frame, setFrame] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const url = event.camera.url;
  const chip = BRAND_CHIP[event.camera.brand];
  const paused = hover || live;

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => setRemaining((r) => Math.max(0, r - 100)), 100);
    return () => clearInterval(timer);
  }, [paused]);
  useEffect(() => { if (remaining === 0) closeRef.current(); }, [remaining]);

  // Tes live view: gambar langsung dari kamera membuktikan bahwa kamera benar-benar bisa dipakai.
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    let current: string | null = null;
    setLiveError(null);
    setFrame(null);
    void (async () => {
      const ready = await startTetherLiveView(url);
      if (cancelled) return;
      if (!ready) { setLiveError("Live view belum siap. Coba lagi sebentar lagi."); setLive(false); return; }
      while (!cancelled) {
        try {
          const response = await fetch(`${url}/liveview.jpg?ts=${Date.now()}`, { cache: "no-store" });
          const blob = response.ok ? await response.blob() : null;
          if (blob && blob.size > 1000 && !cancelled) {
            const next = URL.createObjectURL(blob);
            if (current) URL.revokeObjectURL(current);
            current = next;
            setFrame(next);
          }
        } catch { /* bridge masih menyiapkan frame pertama */ }
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    })();
    return () => {
      cancelled = true;
      stopTetherLiveView(url);
      if (current) URL.revokeObjectURL(current);
    };
  }, [live, url]);

  const accent = ok ? "bg-emerald-500" : "bg-amber-500";

  return (
    <motion.div
      layout
      role={ok ? "status" : "alert"}
      initial={{ opacity: 0, y: reduce ? 0 : 28, scale: reduce ? 1 : 0.92 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: reduce ? 0 : -12, scale: reduce ? 1 : 0.95 }}
      transition={{ type: "spring", stiffness: 300, damping: 26 }}
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className="relative w-[min(420px,92vw)] overflow-hidden rounded-[28px] border border-fg/10 bg-surface px-6 pb-7 pt-9 text-center text-fg shadow-[0_30px_80px_-20px_rgba(0,0,0,0.55)]"
    >
      <button type="button" onClick={onClose} aria-label="Tutup" className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full text-fg/40 transition hover:bg-fg/10 hover:text-fg">
        <Icon name="x" className="h-4 w-4" />
      </button>

      <StatusBadge ok={ok} reduce={reduce} />

      <motion.h2 initial={{ opacity: 0, y: reduce ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }} className="mt-2 font-display text-2xl font-semibold">
        {ok ? "Kamera terhubung" : "Kamera terputus"}
      </motion.h2>

      <motion.div initial={{ opacity: 0, y: reduce ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.4 }} className="mx-auto mt-3 flex max-w-full items-center justify-center gap-2">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${ok ? "bg-emerald-500/10 text-emerald-600" : "bg-amber-500/10 text-amber-600"}`}><Icon name="camera" className="h-5 w-5" /></span>
        <span className="truncate text-lg font-semibold">{cameraTitle(event.camera)}</span>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${chip.className}`}>{chip.label}</span>
      </motion.div>

      <p className="mx-auto mt-2 max-w-[320px] text-sm text-fg/60">
        {ok
          ? "Siap dipakai untuk sesi foto. Tekan Tes live view untuk memastikan gambarnya muncul."
          : "Kamera tidak terdeteksi lagi. Cek kabel USB, pastikan kamera menyala dan tidak tertidur, lalu tunggu sebentar."}
      </p>

      <div className="mt-4 grid grid-cols-2 gap-2 text-left text-xs">
        <div className="rounded-xl bg-fg/5 px-3 py-2"><p className="text-fg/45">Mesin</p><p className="mt-0.5 truncate font-semibold">{event.camera.engineLabel}</p></div>
        <div className="rounded-xl bg-fg/5 px-3 py-2"><p className="text-fg/45">Bridge</p><p className="mt-0.5 truncate font-mono font-semibold">{hostOf(url)}</p></div>
      </div>

      <AnimatePresence initial={false}>
        {live && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="relative mt-4 aspect-[3/2] overflow-hidden rounded-2xl bg-black">
              {frame ? <img src={frame} alt="Live view kamera" className="h-full w-full object-cover" /> : (
                <div className="flex h-full items-center justify-center gap-2 text-xs text-white/60">
                  <motion.span className="h-2 w-2 rounded-full bg-white/70" animate={{ opacity: [0.2, 1, 0.2] }} transition={{ duration: 1, repeat: Infinity }} />
                  Menyalakan live view…
                </div>
              )}
              {frame && <span className="absolute left-2 top-2 flex items-center gap-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-bold tracking-wider text-white"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />LIVE</span>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {liveError && <p className="mt-3 text-xs text-amber-600">{liveError}</p>}

      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {ok && (
          <button type="button" onClick={() => setLive((v) => !v)} className={`rounded-full px-4 py-2 text-sm font-semibold transition ${live ? "bg-red-500/10 text-red-600 hover:bg-red-500/20" : "bg-emerald-500 text-white shadow-md shadow-emerald-500/25 hover:bg-emerald-600"}`}>
            {live ? "Matikan live view" : "Tes live view"}
          </button>
        )}
        <button type="button" onClick={onOpenSettings} className="rounded-full border border-fg/15 px-4 py-2 text-sm font-semibold text-fg/70 transition hover:border-fg/30 hover:text-fg">Pengaturan kamera</button>
        <button type="button" onClick={onClose} className="rounded-full px-4 py-2 text-sm font-semibold text-fg/50 transition hover:text-fg">Tutup</button>
      </div>

      <div className="absolute inset-x-0 bottom-0 h-1 bg-fg/5" aria-hidden="true">
        <div className={`h-full ${accent} transition-[width,opacity] duration-100 ease-linear ${paused ? "opacity-30" : "opacity-100"}`} style={{ width: `${(remaining / total) * 100}%` }} />
      </div>
    </motion.div>
  );
}

export default function CameraConnectionNotifier({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const tracker = useRef<TrackerState>(emptyTracker());
  // Bridge dari konfigurasi booth (kamera utama + tambahan) yang bukan port bawaan ikut diamati.
  const extraKey = useBoothConfig((s) => {
    const c = s.config;
    const urls: string[] = [];
    if (c.cameraMode === "tether" && c.tetherBridgeUrl) urls.push(c.tetherBridgeUrl);
    for (const e of c.extraCameras ?? []) if (e.enabled && e.kind === "tether" && e.bridgeUrl) urls.push(e.bridgeUrl);
    return urls.join("|");
  });
  const extraUrls = useMemo(() => (extraKey ? extraKey.split("|") : []), [extraKey]);

  const close = useCallback((id: string) => setItems((list) => list.filter((i) => i.id !== id)), []);
  const closeAll = useCallback(() => setItems([]), []);
  const openSettings = useCallback(() => { closeAll(); onOpenSettings(); }, [closeAll, onOpenSettings]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (timer) clearTimeout(timer);
      if (!document.hidden) {
        try {
          const detected = await detectTetherCameras(extraUrls);
          if (cancelled) return;
          const { state, events } = diffConnections(tracker.current, detected);
          tracker.current = state;
          if (events.length > 0) {
            setItems((list) => {
              const fresh = events.map((event) => ({ id: crypto.randomUUID(), event }));
              const urls = new Set(fresh.map((f) => f.event.camera.url));
              return [...list.filter((i) => !urls.has(i.event.camera.url)), ...fresh].slice(-MAX_CARDS);
            });
          }
        } catch { /* pemeriksaan berikutnya mencoba lagi */ }
      }
      if (!cancelled) timer = setTimeout(tick, POLL_MS);
    };
    const onVisible = () => { if (!document.hidden) void tick(); };
    void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelled = true; if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [extraUrls]);

  useEffect(() => {
    if (items.length === 0) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeAll(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items.length, closeAll]);

  return (
    <AnimatePresence>
      {items.length > 0 && (
        <motion.div
          key="camera-notifier"
          className="fixed inset-0 z-[1300] flex items-center justify-center overflow-y-auto bg-black/40 p-4 backdrop-blur-[3px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={closeAll}
        >
          <div className="flex max-h-full flex-col items-center gap-4">
            <AnimatePresence>
              {items.map((item) => (
                <CameraCard key={item.id} event={item.event} onClose={() => close(item.id)} onOpenSettings={openSettings} />
              ))}
            </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
