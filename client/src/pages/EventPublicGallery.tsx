import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getApiBaseUrl } from "@/lib/apiConfig";

// The public gallery of one event (#/g/<token>), opened on guests' phones: find your framed photo and save it.

type Item = { id: string; at: string };
type Gallery = { name: string; brand: string; items: Item[] };
const PAGE = 40;

const hourKey = (iso: string) => { const d = new Date(iso); return `${d.toLocaleDateString("id-ID", { day: "numeric", month: "short" })} · ${String(d.getHours()).padStart(2, "0")}.00`; };
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });

export default function EventPublicGallery({ token }: { token: string }) {
  const [data, setData] = useState<Gallery | null | false>(null);
  const [hour, setHour] = useState<string | null>(null);
  const [newestFirst, setNewestFirst] = useState(true);
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<number | null>(null);
  const [sharing, setSharing] = useState(false);
  const more = useRef<HTMLDivElement>(null);
  // The page scrolls inside its own box: the kiosk shell around it would otherwise carry the sticky header away.
  const scroller = useRef<HTMLDivElement>(null);
  const touch = useRef<number | null>(null);
  const base = `${getApiBaseUrl()}/public/event-gallery/${encodeURIComponent(token)}`;

  useEffect(() => {
    document.documentElement.classList.add("public-gallery-mode");
    document.body.classList.add("public-gallery-mode");
    const robots = Object.assign(document.createElement("meta"), { name: "robots", content: "noindex, nofollow" });
    document.head.appendChild(robots);
    return () => { document.documentElement.classList.remove("public-gallery-mode"); document.body.classList.remove("public-gallery-mode"); robots.remove(); };
  }, []);

  const load = useCallback(() => {
    fetch(base, { cache: "no-store" })
      .then(async (r) => { if (r.status === 404) return setData(false); if (!r.ok) throw new Error(); const next = (await r.json()) as Gallery; setData(next); document.title = `${next.name} · Galeri foto`; })
      .catch(() => setData((current) => current ?? false));
  }, [base]);
  useEffect(() => {
    load();
    // Guests keep the page open while the event runs: new results appear by themselves.
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const all = data ? data.items : [];
  const hours = useMemo(() => [...new Set(all.map((i) => hourKey(i.at)))], [all]);
  const list = useMemo(() => {
    const filtered = hour ? all.filter((i) => hourKey(i.at) === hour) : all;
    return newestFirst ? [...filtered].reverse() : filtered;
  }, [all, hour, newestFirst]);

  useEffect(() => {
    const node = more.current;
    if (!node) return;
    const seen = new IntersectionObserver((entries) => { if (entries[0].isIntersecting) setShown((n) => n + PAGE); }, { root: scroller.current, rootMargin: "800px" });
    seen.observe(node);
    return () => seen.disconnect();
  }, [shown, list.length]);

  const move = useCallback((step: number) => setOpen((i) => (i === null ? i : Math.max(0, Math.min(list.length - 1, i + step)))), [list.length]);
  useEffect(() => {
    if (open === null) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); if (e.key === "ArrowLeft") move(-1); if (e.key === "ArrowRight") move(1); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, move]);

  const current = open === null ? null : list[open] ?? null;

  /** The phone's own share sheet: on an iPhone this is the way into the Photos app ("Simpan Gambar"). */
  const canShare = typeof navigator.canShare === "function";
  const share = async (item: Item) => {
    setSharing(true);
    try {
      const blob = await (await fetch(`${base}/${item.id}/image`)).blob();
      const file = new File([blob], `foto-${item.id.slice(0, 8)}.jpg`, { type: blob.type || "image/jpeg" });
      if (navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
      else window.location.href = `${base}/${item.id}/image?download=1`;
    } catch { /* the guest closed the share sheet */ } finally { setSharing(false); }
  };

  if (data === null) return <div className="flex min-h-screen items-center justify-center bg-canvas"><span className="h-10 w-10 animate-spin rounded-full border-2 border-fg/15 border-t-accent" /></div>;
  if (data === false) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-canvas p-8 text-center font-body text-fg">
        <p className="font-display text-2xl font-semibold">Galeri tidak tersedia</p>
        <p className="text-sm text-fg/50">Link sudah ditutup, salah, atau koneksi terputus.</p>
        <button type="button" onClick={() => { setData(null); load(); }} className="rounded-xl border border-fg/15 px-5 py-2.5 text-sm font-semibold">Coba lagi</button>
      </div>
    );
  }

  const chip = (active: boolean) => `shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-sm font-semibold transition ${active ? "bg-fg text-canvas" : "bg-fg/[0.07] text-fg/65"}`;

  return (
    <div ref={scroller} className="public-gallery h-[100dvh] overflow-y-auto overscroll-contain bg-canvas font-body text-fg">
      <header className="sticky top-0 z-20 border-b border-fg/10 bg-canvas/95 backdrop-blur">
        <div className="mx-auto max-w-6xl px-3 pb-3 pt-3 sm:px-6">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-[.16em] text-accent">{data.brand}</p>
              <h1 className="truncate font-display text-xl font-bold leading-tight sm:text-2xl">{data.name}</h1>
              <p className="text-xs text-fg/50">{data.items.length} foto · cari fotomu, ketuk, lalu unduh</p>
            </div>
            <button type="button" onClick={() => { setNewestFirst((v) => !v); setShown(PAGE); }} className="shrink-0 rounded-full border border-fg/15 px-3 py-1.5 text-xs font-semibold">{newestFirst ? "Terbaru dulu" : "Terlama dulu"}</button>
          </div>
          {hours.length > 1 && (
            <nav className="mt-3 flex gap-2 overflow-x-auto [scrollbar-width:none]" aria-label="Saring menurut jam foto">
              <button type="button" onClick={() => { setHour(null); setShown(PAGE); }} className={chip(hour === null)}>Semua</button>
              {hours.map((h) => <button key={h} type="button" onClick={() => { setHour(h); setShown(PAGE); scroller.current?.scrollTo({ top: 0 }); }} className={chip(hour === h)}>{h}</button>)}
            </nav>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-3 py-3 sm:px-6">
        {list.length === 0 && <p className="py-20 text-center text-sm text-fg/45">Belum ada foto. Halaman ini terisi sendiri begitu ada hasil baru.</p>}
        <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {list.slice(0, shown).map((item, index) => (
            <li key={item.id}>
              <button type="button" onClick={() => setOpen(index)} className="block w-full overflow-hidden rounded-2xl border border-fg/10 bg-fg/[0.04] transition active:scale-[0.97]">
                <div className="aspect-[2/3] w-full"><img src={`${base}/${item.id}/thumb`} alt={`Foto jam ${timeOf(item.at)}`} loading="lazy" decoding="async" className="h-full w-full object-contain" /></div>
                <p className="py-1.5 text-xs font-medium text-fg/55">{timeOf(item.at)}</p>
              </button>
            </li>
          ))}
        </ul>
        {shown < list.length && <div ref={more} className="py-8 text-center text-sm text-fg/40">Memuat…</div>}
      </main>

      {current && open !== null && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white" role="dialog" aria-modal="true" aria-label="Foto">
          <div className="flex items-center justify-between px-4 py-3 text-sm">
            <span className="text-white/70">{hourKey(current.at).split(" · ")[0]}, {timeOf(current.at)} · {open + 1}/{list.length}</span>
            <button type="button" onClick={() => setOpen(null)} className="rounded-full bg-white/15 px-4 py-2 font-semibold">Tutup</button>
          </div>
          <div
            className="relative flex min-h-0 flex-1 items-center justify-center px-3"
            onTouchStart={(e) => { touch.current = e.touches.length === 1 ? e.touches[0].clientX : null; }}
            onTouchEnd={(e) => { const from = touch.current; if (from === null) return; const by = e.changedTouches[0].clientX - from; if (Math.abs(by) > 50) move(by < 0 ? 1 : -1); }}
          >
            {/* The small copy is already loaded, so something shows at once while the full picture arrives. */}
            <img key={current.id} src={`${base}/${current.id}/image`} alt="Foto penuh" className="h-full w-full bg-contain bg-center bg-no-repeat object-contain" style={{ backgroundImage: `url(${base}/${current.id}/thumb)` }} />
            {open > 0 && <button type="button" onClick={() => move(-1)} aria-label="Sebelumnya" className="absolute left-2 rounded-full bg-black/50 px-3.5 py-2 text-xl">‹</button>}
            {open < list.length - 1 && <button type="button" onClick={() => move(1)} aria-label="Berikutnya" className="absolute right-2 rounded-full bg-black/50 px-3.5 py-2 text-xl">›</button>}
          </div>
          <div className="mx-auto flex w-full max-w-md gap-2 px-4 pb-6 pt-3">
            <a href={`${base}/${current.id}/image?download=1`} className="flex min-h-12 flex-1 items-center justify-center rounded-2xl bg-white text-sm font-bold text-black">Unduh foto</a>
            {canShare && <button type="button" onClick={() => void share(current)} disabled={sharing} className="min-h-12 flex-1 rounded-2xl border border-white/30 text-sm font-semibold disabled:opacity-50">{sharing ? "Menyiapkan…" : "Simpan / bagikan"}</button>}
          </div>
        </div>
      )}
    </div>
  );
}
