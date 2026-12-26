import { useCallback, useEffect, useRef, useState } from "react";
import { api, type LiveBooth, type LiveData } from "@/lib/api";
import { BrandLogo } from "@/components/BrandLogo";
import Spinner from "@/components/Spinner";
import { duration, relativeTime, rupiah } from "@/lib/crmFormat";
import {
  applyMonitorManifest, canPromptInstall, currentSubscription, disablePush, enablePush, isIos, isStandalone, onInstallChange,
  promptInstall, pushSupported, registerWorker, type PushPrefs,
} from "@/lib/push";

// STUDIODO Pantau — the owner's phone view (installable PWA at #/m): every booth's state, today's money, the latest
// transactions and problems, and phone notifications for payments and trouble. Data is the same /api/live the desktop monitor uses.

const POLL_MS = 10_000;
const STATE: Record<LiveBooth["state"], { label: string; dot: string }> = {
  capture: { label: "Sedang sesi foto", dot: "bg-emerald-400" },
  review: { label: "Preview & cetak", dot: "bg-sky-400" },
  payment: { label: "Menunggu pembayaran", dot: "bg-amber-400" },
  idle: { label: "Siaga", dot: "bg-fg/40" },
  offline: { label: "Offline", dot: "bg-red-400" },
  locked: { label: "Terkunci", dot: "bg-red-400" },
};
const card = "rounded-3xl border border-fg/10 bg-surface p-4 shadow-glass";

function Dot({ ok, label }: { ok: boolean; label: string }) {
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${ok ? "border-emerald-400/30 text-emerald-500" : "border-red-400/40 bg-red-500/10 text-red-500"}`}><i className={`h-1.5 w-1.5 rounded-full ${ok ? "bg-emerald-400" : "bg-red-400"}`} />{label}</span>;
}

export default function MobileMonitor() {
  const [data, setData] = useState<LiveData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(Date.now());
  const [fresh, setFresh] = useState<string | null>(null);
  const seen = useRef<Set<string> | null>(null);

  const [subscribed, setSubscribed] = useState(false);
  const [prefs, setPrefs] = useState<PushPrefs>({ payments: true, problems: true, offline: true });
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [installable, setInstallable] = useState(canPromptInstall());

  useEffect(() => {
    const restore = applyMonitorManifest();
    if (pushSupported()) void registerWorker().catch(() => undefined);
    const off = onInstallChange(() => setInstallable(canPromptInstall()));
    return () => { restore(); off(); };
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const sub = await currentSubscription().catch(() => null);
      if (!sub || !alive) return;
      const status = await api.pushStatus(sub.endpoint).catch(() => undefined);
      if (alive && status) { setSubscribed(status.subscribed); if (status.prefs) setPrefs(status.prefs); }
    })();
    return () => { alive = false; };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await api.getLive();
      if (!next) return;
      setData(next);
      setError(null);
      // A transaction that was not in the list before = in-app alert (the phone buzzes even when push is off).
      const ids = new Set(next.recent.filter((r) => r.paymentStatus === "success").map((r) => r.id));
      if (seen.current) {
        const added = next.recent.find((r) => r.paymentStatus === "success" && !seen.current!.has(r.id));
        if (added) { setFresh(`${rupiah(added.amount)} · ${added.booth}`); try { navigator.vibrate?.(200); } catch { /* optional */ } window.setTimeout(() => setFresh(null), 8000); }
      }
      seen.current = ids;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat");
    }
  }, []);

  useEffect(() => {
    void load();
    const poll = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    const clock = window.setInterval(() => setTick(Date.now()), 15_000);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(poll); window.clearInterval(clock); document.removeEventListener("visibilitychange", onVisible); };
  }, [load]);

  const toggleNotifications = async () => {
    setPushBusy(true);
    setPushMsg(null);
    try {
      if (subscribed) { await disablePush(); setSubscribed(false); setPushMsg({ ok: true, text: "Notifikasi dimatikan di HP ini." }); }
      else { await enablePush(prefs); setSubscribed(true); setPushMsg({ ok: true, text: "Notifikasi aktif. Coba tombol Kirim tes." }); }
    } catch (e) { setPushMsg({ ok: false, text: e instanceof Error ? e.message : "Gagal mengatur notifikasi" }); }
    finally { setPushBusy(false); }
  };
  const changePref = async (key: keyof PushPrefs) => {
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    const sub = await currentSubscription().catch(() => null);
    if (sub) await api.setPushPrefs(sub.endpoint, next).catch(() => setPushMsg({ ok: false, text: "Gagal menyimpan pilihan" }));
  };
  const sendTest = async () => {
    setPushMsg(null);
    try { await api.testPush(); setPushMsg({ ok: true, text: "Tes dikirim. Notifikasi muncul dalam beberapa detik." }); }
    catch (e) { setPushMsg({ ok: false, text: e instanceof Error ? e.message : "Gagal mengirim tes" }); }
  };

  const problems = (data?.booths ?? []).flatMap((b) => {
    const list: string[] = [];
    if (b.state === "offline") list.push(`${b.label}: offline${b.lastUsedAt ? ` (${relativeTime(b.lastUsedAt, tick)})` : ""}`);
    if (b.state === "locked") list.push(`${b.label}: terkunci`);
    if (b.diagnostics && b.state !== "offline") {
      if (!b.diagnostics.cameraOk) list.push(`${b.label}: kamera bermasalah`);
      if (!b.diagnostics.printerOk) list.push(`${b.label}: printer bermasalah`);
      if (!b.diagnostics.networkOk) list.push(`${b.label}: internet putus`);
    }
    return list;
  });
  const needsHomeScreen = isIos() && !isStandalone();

  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col gap-3 bg-[var(--kiosk-background)] px-4 pb-10 pt-[max(1rem,env(safe-area-inset-top))] text-[var(--kiosk-text)]">
      <header className="flex items-center justify-between">
        <BrandLogo className="h-7" />
        <a href="#/admin" className="rounded-full border border-fg/15 px-3 py-1.5 text-xs font-semibold text-fg/70">Admin lengkap →</a>
      </header>

      {fresh && <div role="status" className="rounded-2xl bg-emerald-500 px-4 py-3 text-sm font-semibold text-white shadow-lg">💸 Pembayaran masuk {fresh}</div>}
      {error && <div role="alert" className="rounded-2xl border border-red-400/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">{error}</div>}
      {!data && !error && <div className="flex justify-center py-16"><Spinner /></div>}

      {data && (
        <>
          <section className={`${card} bg-accent/10`}>
            <p className="text-[11px] font-semibold uppercase tracking-[.14em] text-fg/50">Pendapatan hari ini</p>
            <p className="mt-1 font-display text-4xl font-semibold tracking-tight">{rupiah(data.summary.revenueToday)}</p>
            <p className="mt-1 text-sm text-fg/60">{data.summary.paidToday} sesi berbayar · {data.summary.sessionsToday} sesi dimulai</p>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
              <div className="rounded-2xl bg-fg/[0.06] py-2"><p className="font-display text-lg font-semibold">{data.summary.online}/{data.summary.booths}</p><p className="text-fg/50">Online</p></div>
              <div className="rounded-2xl bg-fg/[0.06] py-2"><p className="font-display text-lg font-semibold">{data.summary.inSession}</p><p className="text-fg/50">Sesi berjalan</p></div>
              <div className="rounded-2xl bg-fg/[0.06] py-2"><p className="font-display text-lg font-semibold">{data.summary.waitingPayment}</p><p className="text-fg/50">Menunggu bayar</p></div>
            </div>
          </section>

          {problems.length > 0 ? (
            <section className="rounded-3xl border border-red-400/40 bg-red-500/10 p-4">
              <p className="text-sm font-semibold text-red-500">⚠️ {problems.length} perlu perhatian</p>
              <ul className="mt-2 space-y-1 text-sm text-red-500/90">{problems.map((p) => <li key={p}>• {p}</li>)}</ul>
            </section>
          ) : (
            <section className="rounded-3xl border border-emerald-400/30 bg-emerald-400/10 px-4 py-3 text-sm font-semibold text-emerald-600">✅ Semua booth sehat</section>
          )}

          {data.booths.map((b) => {
            const s = STATE[b.state];
            return (
              <section key={b.id} className={card}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-display text-lg font-semibold">{b.label}</p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-sm text-fg/60"><i className={`h-2 w-2 rounded-full ${s.dot} ${b.state === "capture" ? "animate-pulse" : ""}`} />{s.label}{b.waiting > 0 ? ` · ${b.waiting} antre` : ""}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-display text-lg font-semibold">{rupiah(b.today.revenue)}</p>
                    <p className="text-xs text-fg/50">{b.today.paid} sesi · {b.today.photos} foto</p>
                  </div>
                </div>
                {b.current && (
                  <div className="mt-3 rounded-2xl bg-fg/[0.06] px-3 py-2 text-xs text-fg/70">
                    {b.current.packageName ?? "Sesi"} · {rupiah(b.current.amount)}{b.current.photoTarget ? ` · foto ${b.current.photoCount}/${b.current.photoTarget}` : ""} · berjalan {duration(Math.max(0, tick - Date.parse(b.current.startedAt)))}
                  </div>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  {b.diagnostics ? (<><Dot ok={b.diagnostics.cameraOk} label="Kamera" /><Dot ok={b.diagnostics.printerOk} label="Printer" /><Dot ok={b.diagnostics.networkOk} label="Internet" /></>) : <span className="text-[11px] text-fg/40">Belum ada laporan perangkat</span>}
                  <span className="ml-auto text-[11px] text-fg/40">{b.lastUsedAt ? `Terlihat ${relativeTime(b.lastUsedAt, tick)}` : "Belum terhubung"}{b.appVersion ? ` · v${b.appVersion}` : ""}</span>
                </div>
              </section>
            );
          })}

          <section className={card}>
            <p className="font-display text-lg font-semibold">Transaksi terakhir</p>
            {data.recent.length === 0 ? <p className="mt-2 text-sm text-fg/50">Belum ada sesi hari ini.</p> : (
              <ul className="mt-2 divide-y divide-fg/10">
                {data.recent.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{r.packageName ?? "Sesi foto"}</p>
                      <p className="truncate text-xs text-fg/50">{r.booth} · {relativeTime(r.at, tick)}{r.paymentStatus !== "success" ? " · menunggu bayar" : r.done ? "" : " · berjalan"}</p>
                    </div>
                    <p className={`shrink-0 font-semibold ${r.paymentStatus === "success" ? "" : "text-fg/40"}`}>{r.amount > 0 ? rupiah(r.amount) : "Gratis"}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      <section className={card}>
        <p className="font-display text-lg font-semibold">Notifikasi di HP</p>
        <p className="mt-1 text-sm text-fg/55">Dapat kabar saat ada pembayaran masuk, booth offline, atau kamera/printer bermasalah, walau aplikasi ditutup.</p>
        {needsHomeScreen && <p className="mt-3 rounded-2xl bg-amber-500/15 px-3 py-2 text-xs text-amber-600">Di iPhone: ketuk tombol Bagikan lalu "Tambah ke Layar Utama", buka aplikasinya dari ikon itu, baru aktifkan notifikasi.</p>}
        {!pushSupported() && !needsHomeScreen && <p className="mt-3 rounded-2xl bg-amber-500/15 px-3 py-2 text-xs text-amber-600">Browser ini belum mendukung notifikasi. Pakai Chrome (Android) atau Safari 16.4+ (iPhone, lewat Layar Utama).</p>}
        <button type="button" onClick={toggleNotifications} disabled={pushBusy || !pushSupported()} className={`mt-3 w-full rounded-2xl px-4 py-3 text-sm font-semibold disabled:opacity-40 ${subscribed ? "border border-fg/20" : "bg-accent text-white"}`}>
          {pushBusy ? "Memproses…" : subscribed ? "Matikan notifikasi di HP ini" : "Aktifkan notifikasi"}
        </button>
        {subscribed && (
          <div className="mt-3 space-y-2">
            {([["payments", "Pembayaran masuk"], ["problems", "Masalah kamera / printer / internet"], ["offline", "Booth offline"]] as const).map(([key, label]) => (
              <label key={key} className="flex items-center justify-between gap-3 text-sm"><span>{label}</span><input type="checkbox" checked={prefs[key]} onChange={() => void changePref(key)} className="h-5 w-5 accent-[var(--accent,#4f46e5)]" /></label>
            ))}
            <button type="button" onClick={() => void sendTest()} className="w-full rounded-2xl border border-fg/15 px-4 py-2.5 text-sm font-semibold">Kirim tes</button>
          </div>
        )}
        {pushMsg && <p className={`mt-3 text-xs ${pushMsg.ok ? "text-emerald-600" : "text-red-500"}`}>{pushMsg.text}</p>}
      </section>

      {!isStandalone() && !needsHomeScreen && (
        <section className={card}>
          <p className="font-display text-lg font-semibold">Pasang sebagai aplikasi</p>
          <p className="mt-1 text-sm text-fg/55">Ikon di layar utama, tampil penuh tanpa bilah browser.</p>
          {installable
            ? <button type="button" onClick={() => void promptInstall()} className="mt-3 w-full rounded-2xl bg-accent px-4 py-3 text-sm font-semibold text-white">Pasang STUDIODO Pantau</button>
            : <p className="mt-2 text-xs text-fg/50">Buka menu browser (⋮) lalu pilih "Pasang aplikasi" atau "Tambahkan ke layar utama".</p>}
        </section>
      )}
    </div>
  );
}
