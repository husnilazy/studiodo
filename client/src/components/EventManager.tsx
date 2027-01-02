import { analyseFrame, FRAME_ACCEPT, FRAME_TYPES } from "@/lib/frameSlots";
import { KIOSK_STYLES, KIOSK_STYLE_IDS } from "@/lib/kioskStyles";
import { FONT_PAIRINGS } from "@/lib/fontPairings";
import { useCallback, useEffect, useMemo, useState } from "react";
import { MAX_NUMBERED, numberedCodes, readCodeFile } from "@/lib/codeImport";
import { api, type EventForm, type EventFrameOption, type EventItem, type EventShare, type EventState, type EventStats, type VoucherCategory } from "@/lib/api";
import { fileToDataUrl } from "@/lib/imageDownscale";
import { OUTPUT_PRESETS, orientCanvas, presetSize, type LocalTemplate, type OutputPreset } from "@/lib/templateStore";
import TemplateEditor from "@/components/TemplateEditor";
import EventGallery from "@/components/EventGallery";
import EventReport from "@/components/EventReport";
import { inputClass, panel } from "@/lib/adminUi";
import { Icon } from "@/components/kiosk/Icons";
import { pushToast } from "@/lib/toastStore";

// "Event": a tenant runs many events (a wedding, a company gathering, a mall weekend…), each on its own booths and schedule, and
// gets one dashboard per event. Whether an event is live is decided by the server; this screen only edits the plan and reads the results.

const money = (n: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(n);
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("id-ID", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : null);
const pad = (n: number) => String(n).padStart(2, "0");
/** ISO → the value a datetime-local input wants (the browser's own time zone). */
const toLocalInput = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fromLocalInput = (value: string) => (value ? new Date(value).toISOString() : null);

const STATE_STYLE: Record<EventState, { label: string; chip: string }> = {
  live: { label: "Berlangsung", chip: "bg-emerald-400/15 text-emerald-600 dark:text-emerald-300" },
  scheduled: { label: "Terjadwal", chip: "bg-sky-400/15 text-sky-600 dark:text-sky-300" },
  ended: { label: "Selesai", chip: "bg-fg/10 text-fg/55" },
  off: { label: "Nonaktif", chip: "bg-fg/10 text-fg/45" },
  full: { label: "Kuota penuh", chip: "bg-amber-400/20 text-amber-600 dark:text-amber-300" },
};

const emptyForm = (): EventForm => ({
  name: "", description: "", enabled: true, startsAt: null, endsAt: null, freeEntry: true, voucherOnly: false, entryPrice: null, extraPrintPrice: null, extraPrintMax: 5, timerEnabled: true, sessionTimerMinutes: 5,
  maxPhotos: 0, hasGif: false, hasVideo: true, revenueShare: null, sessionCap: null, kioskKeyIds: [], frameIds: [], revertToStandard: false, branding: {}, settings: { steps: { tutorial: false, orientation: false } }, imageUrl: undefined,
});

function StateChip({ state }: { state: EventState }) {
  const s = STATE_STYLE[state];
  return <span className={`rounded-full px-3 py-1 text-[11px] font-semibold uppercase tracking-wide ${s.chip}`}>{s.label}</span>;
}

function Stat({ label, value, detail, icon }: { label: string; value: string; detail?: string; icon: string }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-fg/10 bg-surface px-4 py-3 shadow-glass">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent"><Icon name={icon} className="h-5 w-5" /></span>
      <div className="min-w-0">
        <p className="text-[10px] font-semibold uppercase tracking-[.14em] text-fg/45">{label}</p>
        <p className="truncate font-display text-2xl font-semibold leading-tight tracking-tight">{value}</p>
        {detail && <p className="truncate text-[11px] font-medium text-accent">{detail}</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Per-event dashboard
// ---------------------------------------------------------------------------------------------------------------------

function EventDashboard({ event, boothNames, onBack, onEdit }: { event: EventItem; boothNames: Map<string, string>; onBack: () => void; onEdit: () => void }) {
  const [stats, setStats] = useState<EventStats | null>(null);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [tab, setTab] = useState<"summary" | "report" | "gallery" | "vouchers">("summary");

  const load = useCallback(() => {
    api.getEventStats(event.id).then((r) => { if (r) { setStats(r); setError(""); } }).catch((e) => setError(e instanceof Error ? e.message : "Gagal memuat dashboard event"));
  }, [event.id]);
  useEffect(() => {
    load();
    const t = window.setInterval(() => { if (!document.hidden) load(); }, 20_000); // live while the event runs
    return () => window.clearInterval(t);
  }, [load]);

  const exportContacts = async () => {
    setExporting(true);
    try {
      const r = await api.getEventContacts(event.id);
      const rows = r?.contacts ?? [];
      if (rows.length === 0) { pushToast({ type: "info", title: "Belum ada kontak", sub: "Tamu belum mengisi WhatsApp atau email di event ini." }); return; }
      const esc = (v: string | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const csv = ["Waktu,WhatsApp,Email,Boleh dipublikasikan,Booth,Masukan", ...rows.map((c) => [esc(new Date(c.at).toLocaleString("id-ID")), esc(c.whatsapp), esc(c.email), esc(c.consent ? "ya" : "tidak"), esc(c.booth), esc(c.feedback)].join(","))].join("\r\n");
      const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url; a.download = `kontak-${event.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.csv`; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { pushToast({ type: "error", title: "Gagal mengekspor", sub: e instanceof Error ? e.message : undefined }); } finally { setExporting(false); }
  };

  // Hour-by-hour bars with the empty hours filled in, so a quiet afternoon shows as a gap rather than disappearing.
  const bars = useMemo(() => {
    if (!stats || stats.timeline.length === 0) return [];
    const counts = new Map(stats.timeline.map((t) => [new Date(t.hour).getTime(), t.count]));
    const first = Math.min(...counts.keys());
    const last = Math.max(...counts.keys());
    const out: { at: number; count: number }[] = [];
    for (let at = first; at <= last && out.length < 96; at += 3_600_000) out.push({ at, count: counts.get(at) ?? 0 });
    return out.slice(-48);
  }, [stats]);
  const peak = Math.max(1, ...bars.map((b) => b.count));
  const t = stats?.totals;
  const e = stats?.event ?? event;
  const target = e.sessionCap;
  const boothList = e.kioskKeyIds.length === 0 ? "Semua booth" : e.kioskKeyIds.map((id) => boothNames.get(id) ?? "Booth dihapus").join(", ");

  return (
    <div className="space-y-4">
      <div className={`${panel} flex flex-wrap items-start gap-4`}>
        <button type="button" onClick={onBack} className="rounded-xl border border-fg/15 px-3 py-2 text-sm text-fg/70 hover:text-fg">← Semua event</button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-3"><h2 className="font-display text-2xl font-semibold">{e.name}</h2><StateChip state={e.state} /></div>
          <p className="mt-1 text-sm text-fg/55">
            {when(e.startsAt) || "Tanpa batas mulai"} → {when(e.endsAt) || "tanpa batas selesai"} · {boothList} · {e.freeEntry ? "Gratis untuk tamu" : e.voucherOnly ? "Masuk pakai voucher" : e.entryPrice ? `Rp ${e.entryPrice.toLocaleString("id-ID")} per sesi` : "Berbayar (paket booth)"}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => void exportContacts()} disabled={exporting} className="rounded-xl border border-fg/15 px-4 py-2 text-sm font-medium disabled:opacity-50">{exporting ? "Menyiapkan…" : "Ekspor kontak (CSV)"}</button>
          <button type="button" onClick={onEdit} className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white">Atur event</button>
        </div>
      </div>

      <nav className="flex gap-1 rounded-full border border-fg/10 bg-fg/[0.05] p-1" aria-label="Tampilan event">
        {([["summary", "Ringkasan"], ["report", "Laporan"], ["gallery", "Galeri & cetak"], ["vouchers", "Voucher & kode cash"]] as const).map(([id, label]) => (
          <button key={id} type="button" onClick={() => setTab(id)} className={`flex-1 rounded-full px-4 py-2 text-sm font-semibold transition ${tab === id ? "bg-accent text-white shadow-md shadow-accent/25" : "text-fg/55 hover:text-fg"}`}>{label}</button>
        ))}
      </nav>

      {tab === "report" && <EventReport event={e} />}
      {tab === "gallery" && <EventGallery eventId={event.id} />}
      {tab === "vouchers" && <EventVouchers event={e} />}
      {tab === "summary" && error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {tab === "summary" && !stats && !error && <p className="py-12 text-center text-fg/40">Memuat dashboard…</p>}

      {tab === "summary" && stats && t && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat icon="camera" label="Sesi" value={String(t.sessions)} detail={target ? `${t.sessions} dari ${target} kuota` : `${t.completed} selesai berfoto`} />
            <Stat icon="image" label="Foto" value={String(t.photos)} detail={t.sessions ? `${(t.photos / Math.max(1, t.completed)).toFixed(1)} foto per sesi selesai` : undefined} />
            <Stat icon="users" label="Kontak tamu" value={String(t.contacts)} detail={t.consents ? `${t.consents} setuju dipublikasikan` : "WhatsApp / email terkumpul"} />
            <Stat icon="wallet" label="Pendapatan" value={money(t.revenue)} detail={`${t.paid} berbayar · ${t.free} voucher/gratis · rincian di tab Laporan`} />
          </div>

          {target ? (
            <div className={panel}>
              <div className="flex items-center justify-between text-sm"><span className="font-medium">Kuota sesi</span><span className="text-fg/55">{t.sessions} / {target}</span></div>
              <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-fg/10"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.min(100, (t.sessions / target) * 100)}%` }} /></div>
              <p className="mt-2 text-xs text-fg/45">Setelah kuota penuh, event berhenti menerima sesi baru.</p>
            </div>
          ) : null}

          <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
            <div className={panel}>
              <h3 className="font-semibold">Keramaian per jam</h3>
              {bars.length === 0 ? <p className="mt-6 text-center text-sm text-fg/40">Belum ada sesi di event ini.</p> : (
                <div className="mt-4 flex h-44 items-end gap-1" role="img" aria-label="Grafik jumlah sesi per jam">
                  {bars.map((b) => (
                    <div key={b.at} className="group relative flex h-full min-w-[6px] flex-1 flex-col justify-end" title={`${new Date(b.at).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · ${b.count} sesi`}>
                      <div className="w-full rounded-t-md bg-accent/80 transition group-hover:bg-accent" style={{ height: `${Math.max(b.count ? 4 : 0, (b.count / peak) * 100)}%` }} />
                    </div>
                  ))}
                </div>
              )}
              {bars.length > 0 && <div className="mt-2 flex justify-between text-[11px] text-fg/40"><span>{new Date(bars[0].at).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span><span>puncak {peak} sesi/jam</span><span>{new Date(bars[bars.length - 1].at).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></div>}
            </div>

            <div className={panel}>
              <h3 className="font-semibold">Per booth</h3>
              {stats.perBooth.length === 0 ? <p className="mt-6 text-center text-sm text-fg/40">Belum ada data.</p> : (
                <ul className="mt-3 space-y-3">
                  {stats.perBooth.map((b) => (
                    <li key={b.kioskKeyId ?? "none"}>
                      <div className="flex items-baseline justify-between text-sm"><span className="truncate font-medium">{b.label}</span><span className="text-fg/55">{b.sessions} sesi · {b.photos} foto</span></div>
                      <div className="mt-1 h-2 overflow-hidden rounded-full bg-fg/10"><div className="h-full rounded-full bg-accent" style={{ width: `${(b.sessions / Math.max(1, stats.perBooth[0].sessions)) * 100}%` }} /></div>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-5 grid grid-cols-2 gap-2 text-center text-sm">
                <div className="rounded-xl bg-fg/[0.05] px-3 py-2"><p className="font-display text-xl font-semibold">{t.gifs}</p><p className="text-[11px] text-fg/50">GIF</p></div>
                <div className="rounded-xl bg-fg/[0.05] px-3 py-2"><p className="font-display text-xl font-semibold">{t.videos}</p><p className="text-[11px] text-fg/50">Video</p></div>
              </div>
            </div>
          </div>

          <div className={panel}>
            <h3 className="font-semibold">Hasil terbaru</h3>
            {stats.recent.length === 0 ? <p className="mt-6 text-center text-sm text-fg/40">Belum ada hasil foto. Foto tamu muncul di sini begitu sesi selesai.</p> : (
              <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                {stats.recent.map((r) => (
                  <a key={r.id} href={r.shareUrl || r.thumb || undefined} target="_blank" rel="noreferrer" className="group block overflow-hidden rounded-2xl border border-fg/10 bg-fg/[0.04]">
                    <div className="aspect-[3/4] w-full overflow-hidden bg-fg/5">{r.thumb ? <img src={r.thumb} alt="" loading="lazy" className="h-full w-full object-cover transition group-hover:scale-105" /> : null}</div>
                    <p className="truncate px-2 py-1.5 text-[11px] text-fg/50">{new Date(r.createdAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}{r.booth ? ` · ${r.booth}` : ""}</p>
                  </a>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Entry vouchers of one event
// ---------------------------------------------------------------------------------------------------------------------

type EventVoucher = { id: string; code: string; usedCount: number; maxUses: number | null; active: boolean; category: VoucherCategory | "cash"; cashAmount: string | null };
const CATEGORY_NAME: Record<EventVoucher["category"], string> = { discount: "Pengunjung", staff: "Karyawan/gratis", cash_code: "Cash", cash: "Cash (invoice)" };

function EventVouchers({ event }: { event: EventItem }) {
  const [items, setItems] = useState<EventVoucher[]>([]);
  const [codes, setCodes] = useState("");
  const [count, setCount] = useState(20);
  const [seq, setSeq] = useState({ prefix: "", from: "1", to: "100", digits: 3, suffix: "" });
  const numbered = numberedCodes(seq.prefix, Number(seq.from || NaN), Number(seq.to || NaN), seq.digits, seq.suffix);
  const [prefix, setPrefix] = useState("EVENT");
  const [maxUses, setMaxUses] = useState(1);
  const [category, setCategory] = useState<"discount" | "staff">("discount");
  const [cash, setCash] = useState({ code: "", amount: "", maxUses: "" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(() => {
    api.getEventVouchers(event.id).then((r) => setItems(r?.items ?? [])).catch((e) => setMessage(e instanceof Error ? e.message : "Gagal memuat voucher"));
  }, [event.id]);
  useEffect(() => { load(); }, [load]);

  const run = async (action: () => Promise<string>) => {
    setBusy(true); setMessage("");
    try { setMessage(await action()); load(); }
    catch (e) { setMessage(e instanceof Error ? e.message : "Gagal menyimpan voucher"); }
    finally { setBusy(false); }
  };
  // One code per line; commas, semicolons and tabs (a pasted spreadsheet) separate too. Spaces stay part of a code.
  const manual = codes.split(/[\n\r,;\t]+/).map((c) => c.trim()).filter(Boolean);
  // A file only fills the box: the operator sees what was read before anything is saved.
  const importFile = (file: File | undefined) => file && run(async () => {
    const r = await readCodeFile(file);
    if (r.codes.length === 0) return "Tidak ada kode di file itu.";
    setCodes(r.codes.join("\n"));
    return `${r.codes.length} kode dibaca dari ${file.name}${r.column ? ` (${r.column})` : ""}. Periksa daftarnya, lalu klik Simpan.`;
  });
  const addManual = () => run(async () => {
    let added = 0;
    const skipped: string[] = [];
    for (let at = 0; at < manual.length; at += 2000) { // the server takes 2000 at a time
      const r = await api.addEventVouchers(event.id, { codes: manual.slice(at, at + 2000), maxUses, category });
      added += r?.added ?? 0;
      skipped.push(...(r?.skipped ?? []));
    }
    setCodes("");
    return `${added} kode disimpan.${skipped.length ? ` ${skipped.length} dilewati karena sudah ada: ${skipped.slice(0, 10).join(", ")}${skipped.length > 10 ? "…" : ""}` : ""}`;
  });
  const addNumbered = () => run(async () => {
    const r = await api.addEventVouchers(event.id, { codes: numbered, maxUses, category });
    const skipped = r?.skipped ?? [];
    return `${r?.added ?? 0} kode disimpan.${skipped.length ? ` ${skipped.length} dilewati karena sudah ada: ${skipped.slice(0, 10).join(", ")}${skipped.length > 10 ? "…" : ""}` : ""}`;
  });
  const generate = () => run(async () => `${(await api.addEventVouchers(event.id, { count, prefix, maxUses, category }))?.added ?? 0} voucher ${category === "staff" ? "karyawan" : "pengunjung"} dibuat.`);
  const addCash = () => run(async () => {
    const code = cash.code.trim().toUpperCase();
    const r = await api.addEventVouchers(event.id, { codes: [code], category: "cash_code", maxUses: Number(cash.maxUses) || 0, cashAmount: Number(cash.amount) || 0 });
    if (!r?.added) return `Kode ${code} sudah dipakai voucher lain. Pilih kode lain.`;
    setCash({ code: "", amount: "", maxUses: "" });
    return `Kode cash ${code} siap dipakai.`;
  });
  const download = () => {
    const url = URL.createObjectURL(new Blob([["kode,jenis,terpakai,maksimal", ...items.map((v) => `"${v.code.replace(/"/g, '""')}",${CATEGORY_NAME[v.category]},${v.usedCount},${v.maxUses ?? ""}`)].join("\r\n")], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = `voucher-${event.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.csv`; a.click();
    URL.revokeObjectURL(url);
  };
  const field = "mt-1 w-full rounded-xl border border-fg/15 bg-surface px-3 py-2 text-sm text-fg";

  return (
    <div className="space-y-4">
      {!event.voucherOnly && <p className="rounded-xl bg-amber-400/15 px-4 py-3 text-sm text-fg/70">Event ini belum memakai voucher sebagai cara masuk. Ubah lewat "Atur event" → Cara tamu masuk → Voucher event.</p>}
      <div className={panel}>
        <h3 className="font-semibold">Kode cash</h3>
        <p className="mt-1 text-xs text-fg/50">Diketik petugas di kiosk setelah menerima uang tunai. Bisa dipakai berkali-kali dan setiap pemakaian dicatat sebagai pembayaran cash seharga sesi. Siapa pun yang tahu kodenya bisa memakainya, jadi jangan ditempel di booth; nonaktifkan dan buat baru kalau bocor.</p>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          <label className="text-sm text-fg/60">Kode (mudah diketik)<input className={`${field} font-mono uppercase`} value={cash.code} maxLength={24} placeholder="mis. TUNAI27" onChange={(e) => setCash({ ...cash, code: e.target.value.toUpperCase().replace(/\s/g, "") })} /></label>
          <label className="text-sm text-fg/60">Maks. pemakaian<input className={field} type="number" min={1} value={cash.maxUses} placeholder="Tanpa batas" onChange={(e) => setCash({ ...cash, maxUses: e.target.value })} /></label>
          <label className="text-sm text-fg/60">Nominal (Rp, opsional)<input className={field} type="number" min={0} step={1000} value={cash.amount} placeholder="Ikut harga sesi" onChange={(e) => setCash({ ...cash, amount: e.target.value })} /></label>
        </div>
        <p className="mt-1 text-[11px] text-fg/40">Nominal hanya dipakai kalau sesinya tidak punya harga (event dengan cara masuk "Voucher event").</p>
        <button type="button" onClick={() => void addCash()} disabled={busy || cash.code.trim().length < 4} className="mt-3 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Buat kode cash</button>
      </div>
      <div className={`${panel} flex flex-wrap items-end gap-4`}>
        <label className="block text-sm text-fg/60">Voucher yang dibuat di bawah untuk
          <select className={field} value={category} onChange={(e) => setCategory(e.target.value as "discount" | "staff")}>
            <option value="discount">Pengunjung</option>
            <option value="staff">Karyawan / gratis</option>
          </select>
        </label>
        <label className="block text-sm text-fg/60">Berapa kali tiap kode bisa dipakai
          <input className={`${field} max-w-[160px]`} type="number" min={1} value={maxUses} onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))} />
        </label>
        <p className="max-w-sm text-xs text-fg/45">{category === "staff" ? "Dicatat terpisah di laporan, tidak dihitung pemasukan dan tidak masuk bagi hasil (kecuali diaktifkan di Atur event)." : "Tiket / voucher pengunjung. Gratis di kiosk, dicatat sebagai voucher pengunjung."}</p>
      </div>
      <div className={panel}>
        <h3 className="font-semibold">Buat kode berurutan</h3>
        <p className="mt-1 text-xs text-fg/50">Sesuai tiket yang dicetak penyelenggara, mis. PB-001 sampai PB-100. Awalan dan akhiran bebas.</p>
        <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-5">
          <label className="text-sm text-fg/60">Awalan<input className={`${field} uppercase`} value={seq.prefix} maxLength={32} placeholder="PB-" onChange={(e) => setSeq({ ...seq, prefix: e.target.value })} /></label>
          <label className="text-sm text-fg/60">Dari nomor<input className={field} type="number" min={0} value={seq.from} onChange={(e) => setSeq({ ...seq, from: e.target.value })} /></label>
          <label className="text-sm text-fg/60">Sampai nomor<input className={field} type="number" min={0} value={seq.to} onChange={(e) => setSeq({ ...seq, to: e.target.value })} /></label>
          <label className="text-sm text-fg/60">Jumlah digit<input className={field} type="number" min={1} max={8} value={seq.digits} onChange={(e) => setSeq({ ...seq, digits: Math.max(1, Math.min(8, Number(e.target.value) || 1)) })} /></label>
          <label className="text-sm text-fg/60">Akhiran<input className={`${field} uppercase`} value={seq.suffix} maxLength={16} onChange={(e) => setSeq({ ...seq, suffix: e.target.value })} /></label>
        </div>
        <p className="mt-2 text-sm text-fg/60">
          {numbered.length ? <><span className="font-mono">{numbered[0]}</span>{numbered.length > 1 && <> sampai <span className="font-mono">{numbered[numbered.length - 1]}</span></>} · {numbered.length} kode</> : `Isi nomor awal dan akhir (maksimal ${MAX_NUMBERED} kode sekali buat).`}
        </p>
        <button type="button" onClick={() => void addNumbered()} disabled={busy || numbered.length === 0} className="mt-3 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Simpan {numbered.length || ""} kode berurutan</button>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className={panel}>
          <h3 className="font-semibold">Masukkan kode sendiri</h3>
          <p className="mt-1 text-xs text-fg/50">Untuk tiket yang sudah dicetak penyelenggara. Tempel banyak sekaligus (satu kode per baris), atau ambil dari file CSV / Excel (.xlsx) dengan kolom berjudul "Kode".</p>
          <input type="file" accept=".csv,.txt,.xlsx,.xls" disabled={busy} aria-label="Impor file kode voucher" className="mt-3 block w-full text-sm text-fg/60 file:mr-3 file:rounded-xl file:border-0 file:bg-fg/10 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-fg" onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ""; }} />
          <textarea className={`${field} h-40 font-mono uppercase`} value={codes} onChange={(e) => setCodes(e.target.value)} aria-label="Kode voucher" placeholder={"001234\n001235\nPANITIA-07"} />
          <button type="button" onClick={() => void addManual()} disabled={busy || manual.length === 0} className="mt-3 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Simpan {manual.length || ""} kode</button>
        </div>
        <div className={panel}>
          <h3 className="font-semibold">Buat kode acak</h3>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm text-fg/60">Jumlah<input className={field} type="number" min={1} max={2000} value={count} onChange={(e) => setCount(Math.max(1, Math.min(2000, Number(e.target.value) || 1)))} /></label>
            <label className="text-sm text-fg/60">Awalan<input className={`${field} uppercase`} value={prefix} maxLength={16} onChange={(e) => setPrefix(e.target.value)} /></label>
          </div>
          <button type="button" onClick={() => void generate()} disabled={busy} className="mt-3 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Buat voucher</button>
        </div>
      </div>
      {message && <p role="status" className="text-sm text-fg/70">{message}</p>}
      <div className={panel}>
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">{items.length} kode · {items.filter((v) => v.usedCount > 0).length} sudah dipakai</h3>
          <button type="button" onClick={download} disabled={items.length === 0} className="rounded-xl border border-fg/15 px-3 py-1.5 text-sm disabled:opacity-50">Unduh CSV</button>
        </div>
        {items.length === 0 ? <p className="mt-6 text-center text-sm text-fg/40">Belum ada voucher untuk event ini.</p> : (
          <ul className="mt-3 grid max-h-96 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
            {items.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2 rounded-xl bg-fg/[0.05] px-3 py-2 text-sm">
                <span className={`min-w-0 ${v.active ? "" : "opacity-45"}`}>
                  <span className="block truncate font-mono">{v.code}</span>
                  <span className="block text-[11px] text-fg/50">{CATEGORY_NAME[v.category]} · {v.usedCount}/{v.maxUses ?? "∞"}{v.active ? "" : " · nonaktif"}</span>
                </span>
                <span className="flex shrink-0 gap-2 text-xs">
                  <button type="button" disabled={busy} onClick={() => void run(async () => { await api.updateVoucher(v.id, { active: !v.active }); return `Kode ${v.code} ${v.active ? "dinonaktifkan" : "diaktifkan"}.`; })} className="text-fg/60">{v.active ? "Matikan" : "Aktifkan"}</button>
                  {v.usedCount === 0 && <button type="button" disabled={busy} onClick={() => void run(async () => { await api.deleteEventVoucher(event.id, v.id); return `Kode ${v.code} dihapus.`; })} className="text-red-400">Hapus</button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Profit sharing of one event
// ---------------------------------------------------------------------------------------------------------------------

function ShareSection({ share, onChange }: { share: EventShare | null; onChange: (s: EventShare | null) => void }) {
  const set = (patch: Partial<EventShare>) => share && onChange({ ...share, ...patch });
  const toggle = (key: "includeExtraPrint" | "includeStaff" | "includeFree", label: string) => share && (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[var(--accent,#7c6cff)]" checked={share[key]} onChange={(e) => set({ [key]: e.target.checked })} /> {label}</label>
  );
  return (
    <section>
      <h4 className="font-semibold">Bagi hasil dengan tempat / mitra</h4>
      <label className="mt-2 flex items-center gap-2 text-sm">
        <input type="checkbox" className="h-4 w-4 accent-[var(--accent,#7c6cff)]" checked={Boolean(share)} onChange={(e) => onChange(e.target.checked ? { partnerName: "", mode: "fixed", value: 10000, includeExtraPrint: false, includeStaff: false, includeFree: false } : null)} />
        Event ini bagi hasil
      </label>
      {!share && <p className="mt-1 text-xs text-fg/45">Kalau tidak dicentang, laporan event memakai perjanjian booth di Finance → Bagi Hasil (bila ada).</p>}
      {share && (
        <div className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm text-fg/60">Nama mitra<input className={inputClass} value={share.partnerName} maxLength={80} placeholder="mis. Damar Valley" onChange={(e) => set({ partnerName: e.target.value })} /></label>
            <label className="text-sm text-fg/60">Cara hitung
              <select className={inputClass} value={share.mode} onChange={(e) => set({ mode: e.target.value as EventShare["mode"], value: e.target.value === "percent" ? 30 : 10000 })}>
                <option value="fixed">Nominal tetap per sesi</option>
                <option value="percent">Persentase</option>
              </select>
            </label>
            <label className="text-sm text-fg/60">{share.mode === "fixed" ? "Bagian mitra per sesi (Rp)" : "Bagian mitra (%)"}
              <input className={inputClass} type="number" min={0} max={share.mode === "percent" ? 100 : undefined} step={share.mode === "fixed" ? 1000 : 0.5} value={share.value || ""} onChange={(e) => set({ value: Math.max(0, Number(e.target.value) || 0) })} />
            </label>
          </div>
          {share.mode === "percent" ? toggle("includeExtraPrint", "Cetak tambahan ikut dibagi") : (
            <div className="space-y-1.5">
              {toggle("includeStaff", "Sesi voucher karyawan/gratis tetap dihitung untuk mitra")}
              {toggle("includeFree", "Sesi voucher pengunjung / event gratis (tanpa uang di kiosk) dihitung untuk mitra")}
              <p className="text-xs text-fg/45">Nominal tetap dihitung untuk tiap sesi yang dibayar (QRIS atau cash). Cetak tambahan tidak menambah bagian mitra.</p>
            </div>
          )}
          {!share.partnerName.trim() && <p className="text-xs text-amber-500">Isi nama mitra, kalau kosong bagi hasil tidak disimpan.</p>}
          <p className="text-xs text-fg/45">Jangan dibayar dua kali kalau booth yang sama juga punya perjanjian di Finance → Bagi Hasil.</p>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Branding of one event
// ---------------------------------------------------------------------------------------------------------------------

const BRAND_COLORS: { key: string; label: string; fallback: string }[] = [
  { key: "accentColor", label: "Warna utama (tombol)", fallback: "#7c6cff" },
  { key: "backgroundColor", label: "Warna latar", fallback: "#ffffff" },
  { key: "surfaceColor", label: "Warna kartu", fallback: "#f4f4f6" },
  { key: "textColor", label: "Warna teks", fallback: "#111111" },
];
const BRAND_TEXTS: { key: string; label: string; placeholder: string }[] = [
  { key: "brandName", label: "Nama di layar", placeholder: "mis. Sari & Dimas" },
  { key: "tagline", label: "Slogan", placeholder: "mis. 12 Desember 2026" },
  { key: "idleHeadline", label: "Judul layar awal", placeholder: "mis. Welcome to our wedding" },
  { key: "idleSubheadline", label: "Teks kecil layar awal", placeholder: "mis. Abadikan momen bersama kami" },
  { key: "idleStartText", label: "Tulisan tombol mulai", placeholder: "mis. Sentuh untuk berfoto" },
  { key: "promoText", label: "Teks promo / pesan", placeholder: "mis. Jangan lupa bagikan hasilnya!" },
  { key: "packageHeadline", label: "Judul layar pilih paket", placeholder: "mis. Pilih gaya fotomu" },
  { key: "resultHeadline", label: "Judul layar hasil", placeholder: "mis. Terima kasih sudah hadir" },
  { key: "hashtag", label: "Hashtag", placeholder: "mis. #SariDimas2026" },
];
const BRAND_IMAGES: { key: string; label: string; hint: string; accept: string }[] = [
  { key: "logoUrl", label: "Logo event", hint: "Pengganti logo di layar awal", accept: "image/*" },
  { key: "idleCoverUrl", label: "Cover layar awal", hint: "Foto atau video latar", accept: "image/*,video/mp4,video/webm" },
  { key: "idleBannerUrl", label: "Banner", hint: "Gambar kecil di sudut layar awal", accept: "image/*" },
];

/** Look & text used only while THIS event is live on its booths. Empty = follow the booth's normal design, so other booths and other events stay untouched. */
function BrandingSection({ branding, onChange }: { branding: Record<string, string>; onChange: (b: Record<string, string>) => void }) {
  const setKey = (key: string, value: string | null) => {
    const next = { ...branding };
    if (value) next[key] = value; else { delete next[key]; if (key === "idleCoverUrl") delete next.idleCoverType; }
    onChange(next);
  };
  const readFile = (key: string, file: File | undefined) => {
    if (!file) return;
    if (file.size > 40 * 1024 * 1024) { pushToast({ type: "error", title: "File terlalu besar", sub: "Maksimal 40 MB." }); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      onChange({ ...branding, [key]: url, ...(key === "idleCoverUrl" ? { idleCoverType: file.type.startsWith("video/") ? "video" : "image" } : {}) });
    };
    reader.readAsDataURL(file);
  };
  const count = Object.keys(branding).filter((k) => k !== "idleCoverType").length;
  const bg = branding.backgroundColor ?? "#ffffff";
  const fg = branding.textColor ?? "#111111";
  const accent = branding.accentColor ?? "#7c6cff";
  const isVideo = branding.idleCoverType === "video";

  return (
    <section>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="font-semibold">Branding khusus event</h4>
          <p className="text-xs text-fg/50">Warna, teks, dan gambar yang hanya dipakai selama event ini berlangsung di booth-nya. Yang dikosongkan mengikuti tampilan booth seperti biasa, dan kembali otomatis begitu event selesai. Booth lain tidak terpengaruh.</p>
        </div>
        {count > 0 && <button type="button" onClick={() => onChange({})} className="shrink-0 rounded-lg border border-fg/15 px-3 py-1.5 text-xs">Kosongkan semua</button>}
      </div>

      <div className="mt-3 grid gap-4 lg:grid-cols-[1fr_16rem]">
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-2">
            {BRAND_COLORS.map((c) => (
              <div key={c.key} className="rounded-xl border border-fg/10 p-3">
                <p className="text-sm font-medium">{c.label}</p>
                <div className="mt-2 flex items-center gap-2">
                  <input type="color" value={branding[c.key] ?? c.fallback} onChange={(e) => setKey(c.key, e.target.value)} className="h-9 w-12 cursor-pointer rounded-lg border border-fg/15 bg-transparent" aria-label={c.label} />
                  <span className="text-xs text-fg/55">{branding[c.key] ?? "Ikuti booth"}</span>
                  {branding[c.key] && <button type="button" onClick={() => setKey(c.key, null)} className="ml-auto rounded-lg border border-fg/15 px-2.5 py-1 text-xs">Ikuti booth</button>}
                </div>
              </div>
            ))}
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            {BRAND_IMAGES.map((img) => (
              <div key={img.key} className="rounded-xl border border-fg/10 p-3">
                <p className="text-sm font-medium">{img.label}</p>
                <p className="text-[11px] text-fg/40">{img.hint}</p>
                <div className="mt-2 flex h-16 items-center justify-center overflow-hidden rounded-lg bg-fg/[0.05]">
                  {branding[img.key] ? (img.key === "idleCoverUrl" && isVideo ? <video src={branding[img.key]} muted className="h-full w-full object-cover" /> : <img src={branding[img.key]} alt="" className="h-full w-full object-contain" />) : <Icon name="image" className="h-5 w-5 text-fg/30" />}
                </div>
                <input type="file" accept={img.accept} className="mt-2 w-full text-[11px]" onChange={(e) => { readFile(img.key, e.target.files?.[0]); e.target.value = ""; }} />
                {branding[img.key] && <button type="button" onClick={() => setKey(img.key, null)} className="mt-1 text-xs text-red-400">Hapus</button>}
              </div>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {BRAND_TEXTS.map((t) => (
              <label key={t.key} className="text-sm text-fg/60">{t.label}
                <input className={inputClass} value={branding[t.key] ?? ""} maxLength={200} placeholder={t.placeholder} onChange={(e) => setKey(t.key, e.target.value)} />
              </label>
            ))}
          </div>
        </div>

        <div className="lg:sticky lg:top-0 lg:self-start">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg/45">Pratinjau layar awal</p>
          <div className="relative flex aspect-[3/4] flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border border-fg/10 px-4 text-center" style={{ background: bg, color: fg }}>
            {branding.idleCoverUrl && (isVideo ? <video src={branding.idleCoverUrl} muted autoPlay loop className="absolute inset-0 h-full w-full object-cover" /> : <img src={branding.idleCoverUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />)}
            {branding.idleCoverUrl && <div className="absolute inset-0 bg-black/35" />}
            <div className="relative z-10 flex flex-col items-center gap-2" style={branding.idleCoverUrl ? { color: "#fff" } : undefined}>
              {branding.logoUrl && <img src={branding.logoUrl} alt="" className="max-h-12 max-w-[70%] object-contain" />}
              <p className="font-display text-lg font-semibold leading-tight">{branding.idleHeadline || branding.brandName || "Judul event"}</p>
              {(branding.idleSubheadline || branding.tagline) && <p className="text-[11px] opacity-75">{branding.idleSubheadline || branding.tagline}</p>}
              <span className="mt-2 rounded-full px-4 py-1.5 text-[11px] font-semibold text-white" style={{ background: accent }}>{branding.idleStartText || "Sentuh untuk mulai"}</span>
            </div>
            {branding.idleBannerUrl && <img src={branding.idleBannerUrl} alt="" className="absolute bottom-2 right-2 z-10 max-h-10 max-w-[40%] rounded-lg object-contain" />}
          </div>
          <p className="mt-1.5 text-[11px] text-fg/40">Perkiraan saja; tata letak asli mengikuti gaya kiosk.</p>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Look and session mode of one event
// ---------------------------------------------------------------------------------------------------------------------

type Choice = { key: string; label: string; options: [string | number | boolean, string][] };
const onOff: [boolean, string][] = [[true, "Aktif"], [false, "Mati"]];

const LOOK_CHOICES: Choice[] = [
  { key: "kioskStyle", label: "Gaya kiosk", options: KIOSK_STYLE_IDS.map((id) => [id, KIOSK_STYLES[id].label]) },
  { key: "idleLayout", label: "Tata letak layar awal", options: [["center", "Tengah"], ["left", "Kiri"], ["fullbleed", "Gambar penuh"], ["split", "Dua kolom"]] },
  { key: "packageLayout", label: "Tata letak paket", options: [["grid", "Kotak"], ["list", "Daftar"], ["carousel", "Geser"]] },
  { key: "captureLayout", label: "Tata letak sesi foto", options: [["panels", "Dengan panel"], ["fullscreen", "Kamera penuh"]] },
  { key: "fontPairing", label: "Huruf", options: Object.entries(FONT_PAIRINGS).map(([id, f]) => [id, f.label]) },
  { key: "buttonStyle", label: "Bentuk tombol", options: [["rounded", "Membulat"], ["pill", "Kapsul"], ["square", "Kotak"]] },
  { key: "buttonSize", label: "Ukuran tombol", options: [["small", "Kecil"], ["medium", "Sedang"], ["large", "Besar"]] },
  { key: "stepBar", label: "Bar langkah di atas", options: [["show", "Tampil"], ["hide", "Sembunyi"]] },
  { key: "animationsEnabled", label: "Animasi", options: onOff },
];
const SESSION_CHOICES: Choice[] = [
  { key: "countdownSeconds", label: "Hitung mundur", options: [1, 2, 3, 5, 7, 10].map((n) => [n, `${n} detik`]) },
  { key: "autoCaptureEnabled", label: "Jepret otomatis berurutan", options: onOff },
  { key: "beepEnabled", label: "Bunyi hitung mundur", options: onOff },
  { key: "voiceGuide", label: "Panduan suara", options: onOff },
  { key: "autoPrintEnabled", label: "Cetak otomatis", options: onOff },
  { key: "printCopies", label: "Jumlah cetak per sesi", options: [1, 2, 3, 4, 5].map((n) => [n, `${n} lembar`]) },
];
const FEATURE_CHOICES: [string, string][] = [
  ["retake", "Ulangi foto"], ["filters", "Filter"], ["stickers", "Stiker"], ["advancedPhotoEditor", "Edit foto lanjutan"], ["frameChoice", "Pilih frame"],
  ["orientationChoice", "Pilih orientasi"], ["tutorialEnabled", "Tutorial"], ["customerForm", "Form data tamu"], ["socialConsentPopup", "Izin unggah ke medsos"],
  ["print", "Tombol cetak"], ["shareQr", "QR galeri"], ["download", "Tombol unduh"], ["resultBrand", "Logo di atas QR"],
];

/** Which screens a guest goes through, and how they may pay. Unticked = skipped during this event. */
function EventFlowSwitches({ settings, paid, onChange }: { settings: Record<string, unknown>; paid: boolean; onChange: (s: Record<string, unknown>) => void }) {
  const row = (group: "steps" | "payments", items: [string, string][]) => {
    const current = (settings[group] ?? {}) as Record<string, boolean>;
    return (
      <div className="mt-1 flex flex-wrap gap-2">
        {items.map(([key, label]) => (
          <label key={key} className="flex items-center gap-2 rounded-full border border-fg/10 px-3 py-1.5 text-sm">
            <input type="checkbox" checked={current[key] !== false} onChange={(e) => onChange({ ...settings, [group]: { ...current, [key]: e.target.checked } })} />
            {label}
          </label>
        ))}
      </div>
    );
  };
  return (
    <div className="mt-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-fg/45">Alur tamu: {paid ? "bayar" : "masuk"} → foto → hasil. Langkah tambahan:</p>
      {row("steps", [["tutorial", "Tutorial"], ["orientation", "Tampilan kamera"], ["frame", "Pilih frame"], ["preview", "Edit foto"]])}
      {paid && (<><p className="mt-3 text-xs font-semibold uppercase tracking-wide text-fg/45">Cara bayar yang ditawarkan</p>{row("payments", [["qris", "QRIS"], ["voucher", "Voucher"], ["cash", "Tunai"]])}</>)}
    </div>
  );
}

function LookAndModeSection({ settings, onChange }: { settings: Record<string, unknown>; onChange: (s: Record<string, unknown>) => void }) {
  const features = (settings.features ?? {}) as Record<string, boolean>;
  const pick = (target: Record<string, unknown>, choice: Choice, write: (next: Record<string, unknown>) => void) => (
    <label key={choice.key} className="text-sm text-fg/60">{choice.label}
      <select
        className={inputClass}
        value={target[choice.key] === undefined ? "" : String(target[choice.key])}
        onChange={(e) => {
          const next = { ...target };
          const found = choice.options.find(([value]) => String(value) === e.target.value);
          if (found) next[choice.key] = found[0]; else delete next[choice.key];
          write(next);
        }}
      >
        <option value="">Ikuti booth</option>
        {choice.options.map(([value, label]) => <option key={String(value)} value={String(value)}>{label}</option>)}
      </select>
    </label>
  );
  const writeFeatures = (next: Record<string, unknown>) => {
    const rest = { ...settings };
    if (Object.keys(next).length) rest.features = next; else delete rest.features;
    onChange(rest);
  };

  return (
    <section>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="font-semibold">Tampilan & mode sesi</h4>
          <p className="text-xs text-fg/50">Berlaku hanya selama event di booth-nya, lalu kembali sendiri. Memilih gaya kiosk menggantikan warna, latar, dan desain layar khusus booth; warna di "Branding khusus event" tetap menang.</p>
        </div>
        {Object.keys(settings).length > 0 && <button type="button" onClick={() => onChange({ ...(settings.steps ? { steps: settings.steps } : {}), ...(settings.payments ? { payments: settings.payments } : {}) })} className="shrink-0 rounded-lg border border-fg/15 px-3 py-1.5 text-xs">Ikuti booth semua</button>}
      </div>
      <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-fg/45">Tampilan</p>
      <div className="mt-1 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{LOOK_CHOICES.map((c) => pick(settings, c, onChange))}</div>
      <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-fg/45">Mode sesi</p>
      <div className="mt-1 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{SESSION_CHOICES.map((c) => pick(settings, c, onChange))}</div>
      <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-fg/45">Fitur untuk tamu</p>
      <div className="mt-1 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{FEATURE_CHOICES.map(([key, label]) => pick(features, { key, label, options: onOff }, writeFeatures))}</div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Create / edit
// ---------------------------------------------------------------------------------------------------------------------

function EventEditor({ event, booths, onClose, onSaved, onFramesChanged }: { onFramesChanged: () => void; event: EventItem | null; booths: { id: string; label: string | null; boothMode: string }[]; onClose: () => void; onSaved: (saved: EventItem) => void }) {
  const [form, setForm] = useState<EventForm>(() => (event ? { ...event } : emptyForm()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = <K extends keyof EventForm>(key: K, value: EventForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const allBooths = form.kioskKeyIds.length === 0;

  // --- Frames: the templates this event offers (uploaded here, or borrowed from the normal library) ---
  const [library, setLibrary] = useState<EventFrameOption[]>([]);
  const [uploaded, setUploaded] = useState<string[]>([]); // frames made in this editor session (removed again if the editor is cancelled)
  const [working, setWorking] = useState<LocalTemplate | null>(null);
  const [workingMeta, setWorkingMeta] = useState<{ isNew: boolean; native: { w: number; h: number } }>({ isNew: true, native: { w: 1200, h: 1800 } });
  const [savingFrame, setSavingFrame] = useState(false);
  const loadLibrary = useCallback(() => { api.getEventFrames().then((r) => setLibrary(r ?? [])).catch(() => undefined); }, []);
  useEffect(() => { loadLibrary(); }, [loadLibrary]);
  const frameById = useMemo(() => new Map(library.map((f) => [f.id, f])), [library]);
  const chosen = form.frameIds.map((id) => frameById.get(id)).filter((f): f is EventFrameOption => Boolean(f));
  // Frames uploaded for an event but no longer on it stay pickable; hiding them made an upload look lost for good.
  const pickable = library.filter((f) => !form.frameIds.includes(f.id));
  const toggleFrame = (id: string) => set("frameIds", form.frameIds.includes(id) ? form.frameIds.filter((x) => x !== id) : [...form.frameIds, id]);

  const startUpload = async (file: File | undefined) => {
    if (!file) return;
    if (!FRAME_TYPES.test(file.type)) { pushToast({ type: "error", title: "Pakai file PNG atau JPG", sub: "Area foto diwarnai hijau, atau transparan (PNG)." }); return; }
    try {
      // Green or see-through areas become the photo windows; green is made transparent.
      const found = await analyseFrame(file, 3000);
      const frameDataUrl = found.slots.length > 0 ? found.dataUrl : await fileToDataUrl(file, 2400);
      const bitmap = await createImageBitmap(file);
      const orientation = bitmap.width > bitmap.height ? "landscape" : "portrait";
      setWorkingMeta({ isNew: true, native: { w: bitmap.width, h: bitmap.height } });
      bitmap.close();
      const size = presetSize("4r", orientation);
      const slotH = (0.4 * size.width) / size.height / (4 / 3);
      setWorking({
        id: crypto.randomUUID(), name: file.name.replace(/\.(png|jpe?g|webp)$/i, "") || "Frame event", category: "__event", style: "Event", orientation, outputPreset: "4r",
        frameDataUrl, canvasWidth: size.width, canvasHeight: size.height,
        slots: found.slots.length > 0 ? found.slots : orientation === "landscape"
          ? [{ x: 0.08, y: (1 - slotH) / 2, w: 0.4, h: slotH }, { x: 0.52, y: (1 - slotH) / 2, w: 0.4, h: slotH }]
          : [{ x: 0.1, y: 0.08, w: 0.4, h: slotH }, { x: 0.5, y: 0.08, w: 0.4, h: slotH }, { x: 0.1, y: 0.5, w: 0.4, h: slotH }],
      });
      if (found.slots.length === 0) pushToast({ type: "info", title: "Area foto tidak ditemukan", sub: "Gambar ini tidak punya bagian transparan atau hijau. Buat SEMUA kotak foto dan paskan posisinya; area di dalam kotak akan dilubangi." });
      else pushToast({ type: "success", title: `${found.slots.length} kotak foto terdeteksi`, sub: "Periksa posisinya lalu simpan." });
    } catch (e) { pushToast({ type: "error", title: "Gagal membaca file", sub: e instanceof Error ? e.message : undefined }); }
  };
  /** Open a frame uploaded earlier for this event to move its photo windows or change its size. */
  const editFrame = (f: EventFrameOption) => {
    if (!f.imageUrl) { pushToast({ type: "error", title: "Frame ini tidak bisa diedit", sub: "Unggah ulang file PNG-nya." }); return; }
    setWorkingMeta({ isNew: false, native: { w: f.canvasWidth, h: f.canvasHeight } });
    setWorking({ id: f.id, name: f.name, category: "__event", style: "Event", orientation: f.orientation === "landscape" ? "landscape" : "portrait", outputPreset: (f.outputPreset || "4r") as OutputPreset, frameDataUrl: f.imageUrl, canvasWidth: f.canvasWidth, canvasHeight: f.canvasHeight, slots: f.slots ?? [] });
  };
  /** Orientation and output size decide the canvas the photos are composed on (and the paper the frame prints on). */
  const applyShape = (orientation: "portrait" | "landscape", preset: OutputPreset) => {
    if (!working) return;
    const size = preset === "custom" ? orientCanvas(workingMeta.native.w, workingMeta.native.h, orientation) : presetSize(preset, orientation);
    setWorking({ ...working, orientation, outputPreset: preset, canvasWidth: size.width, canvasHeight: size.height });
  };
  const saveFrame = async () => {
    if (!working || savingFrame) return;
    setSavingFrame(true);
    try {
      if (workingMeta.isNew) {
        await api.createFrame(working);
        // An existing event takes the frame right away. A new one has nowhere to put it until it is saved.
        if (event) { await api.addEventFrame(event.id, working.id); onFramesChanged(); }
        else setUploaded((u) => [...u, working.id]);
        setForm((f) => ({ ...f, frameIds: [...f.frameIds, working.id] }));
      } else {
        // A changed picture ("Hapus green screen dari template") has to be sent too: without it the edit was silently dropped.
        const picture = working.frameDataUrl.startsWith("data:") ? { frameImageUrl: working.frameDataUrl } : {};
        await api.updateFrame(working.id, { ...picture, name: working.name, slots: working.slots, canvasWidth: working.canvasWidth, canvasHeight: working.canvasHeight, orientation: working.orientation, outputPreset: working.outputPreset });
      }
      setWorking(null);
      loadLibrary();
      pushToast({ type: "success", title: workingMeta.isNew ? "Frame ditambahkan ke event" : "Frame diperbarui", sub: workingMeta.isNew && !event ? "Frame ikut tersimpan saat kamu menyimpan event." : "Kiosk memakainya di sesi berikutnya." });
    } catch (e) { pushToast({ type: "error", title: "Frame gagal disimpan", sub: e instanceof Error ? e.message : undefined }); } finally { setSavingFrame(false); }
  };
  /** Closing without saving throws away frames uploaded in this session that no saved event points to. */
  const cancel = () => {
    const stray = uploaded.filter((id) => !(event?.frameIds ?? []).includes(id));
    for (const id of stray) void api.deleteFrame(id).catch(() => undefined);
    onClose();
  };
  const toggleBooth = (id: string) => set("kioskKeyIds", form.kioskKeyIds.includes(id) ? form.kioskKeyIds.filter((k) => k !== id) : [...form.kioskKeyIds, id]);

  const readImage = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => set("imageUrl", String(reader.result));
    reader.readAsDataURL(file);
  };

  const save = async () => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const r = await api.saveEvent(event?.id ?? null, form);
      if (r?.event) { pushToast({ type: "success", title: event ? "Event diperbarui" : "Event dibuat", sub: "Kiosk memakainya otomatis sesuai jadwal." }); onSaved(r.event); }
    } catch (e) { setError(e instanceof Error ? e.message : "Gagal menyimpan event"); } finally { setBusy(false); }
  };

  const check = (key: "enabled" | "freeEntry" | "timerEnabled" | "hasGif" | "hasVideo", label: string, hint?: string) => (
    <label className="flex items-start gap-3 rounded-xl border border-fg/10 px-3.5 py-3 text-sm">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--accent,#7c6cff)]" checked={form[key]} onChange={(e) => set(key, e.target.checked)} />
      <span><span className="font-medium">{label}</span>{hint && <span className="block text-xs text-fg/50">{hint}</span>}</span>
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Atur event" onMouseDown={(e) => { if (e.target === e.currentTarget && !working) cancel(); }}>
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-fg/10 bg-surface shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-fg/10 px-6 py-4">
          <div><p className="eyebrow">EVENT</p><h3 className="font-display text-xl font-semibold">{event ? "Atur event" : "Event baru"}</h3></div>
          <button type="button" onClick={cancel} aria-label="Tutup" className="rounded-full border border-fg/15 px-3 py-1.5 text-sm">✕</button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          <section className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm text-fg/60 sm:col-span-2">Nama event
              <input className={inputClass} value={form.name} maxLength={80} onChange={(e) => set("name", e.target.value)} placeholder="mis. Pernikahan Sari & Dimas" autoFocus />
            </label>
            <label className="text-sm text-fg/60 sm:col-span-2">Keterangan (tampil di kiosk)
              <input className={inputClass} value={form.description} maxLength={300} onChange={(e) => set("description", e.target.value)} placeholder="mis. Abadikan momen bahagia kami" />
            </label>
            <label className="text-sm text-fg/60">Mulai
              <input className={inputClass} type="datetime-local" value={toLocalInput(form.startsAt)} onChange={(e) => set("startsAt", fromLocalInput(e.target.value))} />
            </label>
            <label className="text-sm text-fg/60">Selesai
              <input className={inputClass} type="datetime-local" value={toLocalInput(form.endsAt)} onChange={(e) => set("endsAt", fromLocalInput(e.target.value))} />
            </label>
            <p className="text-xs text-fg/45 sm:col-span-2">Kosongkan jadwal kalau event dijalankan manual lewat tombol aktif / nonaktif. Waktu mengikuti zona waktu komputer ini.</p>
          </section>

          <section>
            <h4 className="font-semibold">Booth yang menjalankan event ini</h4>
            <p className="text-xs text-fg/50">Satu booth bisa punya beberapa event di hari berbeda. Event yang tidak memilih booth berlaku di semua booth.</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <label className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 text-sm ${allBooths ? "border-accent bg-accent/5" : "border-fg/10"}`}>
                <input type="radio" name="boothScope" checked={allBooths} onChange={() => set("kioskKeyIds", [])} className="accent-[var(--accent,#7c6cff)]" /> <span className="font-medium">Semua booth</span>
              </label>
              {booths.map((b) => (
                <label key={b.id} className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 text-sm ${form.kioskKeyIds.includes(b.id) ? "border-accent bg-accent/5" : "border-fg/10"}`}>
                  <input type="checkbox" checked={form.kioskKeyIds.includes(b.id)} onChange={() => toggleBooth(b.id)} className="h-4 w-4 accent-[var(--accent,#7c6cff)]" />
                  <span className="min-w-0 truncate font-medium">{b.label || "Booth tanpa nama"}</span>
                  {b.boothMode === "event_only" && <span className="ml-auto shrink-0 rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-accent">Khusus event</span>}
                </label>
              ))}
            </div>
            {booths.length === 0 && <p className="mt-2 text-xs text-amber-500">Belum ada booth. Buat key booth dulu di Perangkat Booth → Booth & Key.</p>}
            <div className="mt-3 rounded-xl bg-fg/[0.05] px-4 py-3 text-xs leading-relaxed text-fg/65">
              <p><b>Booth Standar</b> tetap berjualan seperti biasa di luar event, dan memakai tampilan event hanya saat event ini berlangsung.</p>
              <p className="mt-1"><b>Booth Khusus event</b> terkunci di luar jadwal event. Ubah mode booth kapan saja di Perangkat Booth → Booth & Key.</p>
            </div>
            <label className="mt-3 flex items-start gap-3 rounded-xl border border-fg/10 px-3.5 py-3 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--accent,#7c6cff)]" checked={form.revertToStandard} onChange={(e) => set("revertToStandard", e.target.checked)} />
              <span><span className="font-medium">Kembalikan booth ke mode standar setelah event selesai</span><span className="block text-xs text-fg/50">Khusus booth bermode "Khusus event": begitu event ini lewat dan tidak ada event lain yang berlangsung atau akan datang, booth otomatis bisa dipakai untuk photobooth biasa lagi. Perlu tanggal selesai.</span></span>
            </label>
            {form.revertToStandard && !form.endsAt && <p className="mt-1 text-xs text-amber-500">Isi waktu selesai agar booth bisa kembali ke mode standar otomatis.</p>}
          </section>

          <section>
            <h4 className="font-semibold">Frame untuk event ini</h4>
            <p className="text-xs text-fg/50">Saat event berlangsung, tamu hanya melihat frame di bawah ini. Kalau hanya satu frame, langsung terpilih otomatis. Tanpa frame di sini, kiosk memakai frame biasa.</p>
            <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4">
              {chosen.map((f) => (
                <div key={f.id} className="relative overflow-hidden rounded-2xl border border-fg/10 bg-fg/[0.04]">
                  <div className="flex aspect-[3/4] items-center justify-center bg-[repeating-conic-gradient(rgba(128,128,128,.18)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px]">{f.imageUrl ? <img src={f.imageUrl} alt="" className="h-full w-full object-contain" /> : <Icon name="image" className="h-6 w-6 text-fg/30" />}</div>
                  <p className="truncate px-2 py-1.5 text-[11px] text-fg/60">{f.name}{f.eventOnly ? "" : " · dari library"}</p>
                  <button type="button" onClick={() => toggleFrame(f.id)} aria-label={`Lepas frame ${f.name}`} className="absolute right-1.5 top-1.5 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white">✕</button>
                  {f.eventOnly && <button type="button" onClick={() => editFrame(f)} className="absolute left-1.5 top-1.5 rounded-full bg-black/60 px-2.5 py-0.5 text-xs text-white">Atur</button>}
                  <p className="px-2 pb-1.5 text-[10px] text-fg/40">{f.orientation === "landscape" ? "Landscape" : "Portrait"} · {f.outputPreset in OUTPUT_PRESETS ? f.outputPreset.toUpperCase() : "Ukuran asli"}</p>
                </div>
              ))}
              <label className="flex aspect-[3/4] cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border border-dashed border-fg/25 text-center text-xs font-medium text-fg/55 transition hover:border-accent hover:text-accent">
                <span className="text-2xl leading-none">+</span>Unggah frame PNG
                <input type="file" accept={FRAME_ACCEPT} className="hidden" onChange={(e) => { void startUpload(e.target.files?.[0]); e.target.value = ""; }} />
              </label>
            </div>
            {pickable.length > 0 && (
              <details className="mt-3 rounded-xl border border-fg/10 px-3.5 py-2.5 text-sm">
                <summary className="cursor-pointer font-medium text-fg/70">Pilih dari frame yang sudah ada ({pickable.length})</summary>
                <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-6">
                  {pickable.map((f) => (
                    <button key={f.id} type="button" onClick={() => toggleFrame(f.id)} className="overflow-hidden rounded-xl border border-fg/10 text-left transition hover:border-accent">
                      <div className="flex aspect-[3/4] items-center justify-center bg-fg/[0.04]">{f.imageUrl ? <img src={f.imageUrl} alt="" loading="lazy" className="h-full w-full object-contain" /> : null}</div>
                      <p className="truncate px-1.5 py-1 text-[10px] text-fg/60">{f.name}{f.eventOnly ? " · frame event" : ""}</p>
                    </button>
                  ))}
                </div>
              </details>
            )}
          </section>

          <LookAndModeSection settings={form.settings ?? {}} onChange={(s) => set("settings", s)} />

          <BrandingSection branding={form.branding} onChange={(b) => set("branding", b)} />

          <section>
            <h4 className="font-semibold">Aturan sesi saat event berlangsung</h4>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <label className="text-sm text-fg/60">Cara tamu masuk
                <select className={inputClass} value={form.freeEntry ? "free" : form.voucherOnly ? "voucher" : "paid"} onChange={(e) => { set("freeEntry", e.target.value === "free"); set("voucherOnly", e.target.value === "voucher"); }}>
                  <option value="free">Gratis</option>
                  <option value="voucher">Voucher event</option>
                  <option value="paid">Bayar (QRIS / voucher / tunai)</option>
                </select>
                <span className="text-[11px] text-fg/40">Kode voucher diatur di tab Voucher pada dashboard event.</span>
              </label>
              {!form.freeEntry && !form.voucherOnly && (
                <label className="text-sm text-fg/60">Harga per sesi (Rp)
                  <input className={inputClass} type="number" min={0} step={1000} value={form.entryPrice ?? ""} onChange={(e) => set("entryPrice", e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value) || 0)))} placeholder="mis. 30000" />
                  <span className="text-[11px] text-fg/40">Diisi: tamu langsung bayar tanpa memilih paket. Kosong: pakai paket booth.</span>
                </label>
              )}
              <label className="text-sm text-fg/60">Harga tambah cetak (Rp/lembar)
                <input className={inputClass} type="number" min={0} step={1000} value={form.extraPrintPrice ?? ""} onChange={(e) => set("extraPrintPrice", e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value) || 0)))} placeholder="Ikut pengaturan booth" />
                <span className="text-[11px] text-fg/40">Kosong = ikut booth · 0 = tidak dijual</span>
              </label>
              <label className="text-sm text-fg/60">Maks. tambahan lembar
                <input className={inputClass} type="number" min={1} max={20} disabled={form.extraPrintPrice === null} value={form.extraPrintMax} onChange={(e) => set("extraPrintMax", Math.max(1, Math.min(20, Number(e.target.value) || 1)))} />
              </label>
            </div>
            <EventFlowSwitches settings={form.settings ?? {}} paid={!form.freeEntry && !form.voucherOnly} onChange={(s) => set("settings", s)} />
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {check("timerEnabled", "Batasi waktu per sesi")}
              {check("hasVideo", "Rekam video")}
              {check("hasGif", "Rekam GIF")}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <label className="text-sm text-fg/60">Waktu per sesi (menit)
                <input className={inputClass} type="number" min={1} max={30} disabled={!form.timerEnabled} value={form.sessionTimerMinutes} onChange={(e) => set("sessionTimerMinutes", Math.max(1, Math.min(30, Number(e.target.value) || 1)))} />
              </label>
              <label className="text-sm text-fg/60">Maks. foto per sesi
                <input className={inputClass} type="number" min={0} max={50} value={form.maxPhotos} onChange={(e) => set("maxPhotos", Math.max(0, Math.min(50, Number(e.target.value) || 0)))} placeholder="0 = ikut pengaturan booth" />
                <span className="text-[11px] text-fg/40">0 = ikut pengaturan booth</span>
              </label>
              <label className="text-sm text-fg/60">Kuota total sesi
                <input className={inputClass} type="number" min={1} value={form.sessionCap ?? ""} onChange={(e) => set("sessionCap", e.target.value === "" ? null : Math.max(1, Math.round(Number(e.target.value) || 1)))} placeholder="Tanpa batas" />
                <span className="text-[11px] text-fg/40">Kosong = tanpa batas</span>
              </label>
            </div>
          </section>

          <ShareSection share={form.revenueShare ?? null} onChange={(s) => set("revenueShare", s)} />

          <section>
            <h4 className="font-semibold">Foto event (opsional)</h4>
            <div className="mt-2 flex items-center gap-4">
              <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-fg/10 bg-fg/[0.04]">
                {form.imageUrl ? <img src={form.imageUrl} alt="" className="h-full w-full object-cover" /> : <Icon name="image" className="h-6 w-6 text-fg/30" />}
              </div>
              <div className="text-sm">
                <input type="file" accept="image/*" className="text-xs" onChange={(e) => { const f = e.target.files?.[0]; if (f) readImage(f); }} />
                {form.imageUrl && <button type="button" onClick={() => set("imageUrl", null)} className="mt-1 block text-xs text-red-400">Hapus foto</button>}
              </div>
            </div>
          </section>

          {check("enabled", "Event aktif", "Matikan untuk menjeda event tanpa menghapus jadwalnya. Event hanya berlangsung kalau aktif DAN sesuai jadwal.")}
          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-fg/10 px-6 py-4">
          <button type="button" onClick={cancel} className="rounded-xl border border-fg/15 px-5 py-2.5 text-sm">Batal</button>
          <button type="button" onClick={() => void save()} disabled={busy || !form.name.trim()} className="rounded-xl bg-accent px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-accent/20 disabled:opacity-50">{busy ? "Menyimpan…" : event ? "Simpan perubahan" : "Buat event"}</button>
        </div>
      </div>

      {working && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label="Atur lubang foto frame">
          <div className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-fg/10 bg-surface shadow-2xl">
            <div className="border-b border-fg/10 px-6 py-4">
              <p className="eyebrow">FRAME EVENT</p>
              <h3 className="font-display text-xl font-semibold">Atur lubang foto</h3>
              <p className="text-sm text-fg/55">Geser dan ubah ukuran kotak agar pas dengan bagian transparan di frame.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <label className="block text-sm text-fg/60">Nama frame
                  <input className={inputClass} value={working.name} maxLength={80} onChange={(e) => setWorking({ ...working, name: e.target.value })} />
                </label>
                <label className="block text-sm text-fg/60">Orientasi
                  <select className={inputClass} value={working.orientation} onChange={(e) => applyShape(e.target.value as "portrait" | "landscape", working.outputPreset)}>
                    <option value="portrait">Portrait (tegak)</option>
                    <option value="landscape">Landscape (mendatar)</option>
                  </select>
                </label>
                <label className="block text-sm text-fg/60">Ukuran output
                  <select className={inputClass} value={working.outputPreset} onChange={(e) => applyShape(working.orientation, e.target.value as OutputPreset)}>
                    {(Object.keys(OUTPUT_PRESETS) as (keyof typeof OUTPUT_PRESETS)[]).map((k) => <option key={k} value={k}>{OUTPUT_PRESETS[k].label}</option>)}
                    <option value="custom">Ukuran asli PNG</option>
                  </select>
                </label>
              </div>
              {Math.abs(working.canvasWidth / working.canvasHeight - workingMeta.native.w / workingMeta.native.h) > 0.03 && (
                <p className="mt-2 rounded-lg bg-amber-400/15 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">Bentuk PNG berbeda dari ukuran output ini, jadi gambar frame akan melar. Pilih "Ukuran asli PNG" atau ukuran lain yang sebentuk.</p>
              )}
              <p className="mt-2 text-xs text-fg/45">Hasil cetak otomatis memakai kertas {["4r", "2r", "a4"].includes(working.outputPreset) ? working.outputPreset.toUpperCase() : "bawaan booth"} dan arah {working.orientation === "landscape" ? "mendatar" : "tegak"}.</p>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4"><TemplateEditor template={working} onChange={(patch) => setWorking((w) => (w ? { ...w, ...patch } : w))} /></div>
            <div className="flex items-center justify-end gap-3 border-t border-fg/10 px-6 py-4">
              <button type="button" onClick={() => setWorking(null)} className="rounded-xl border border-fg/15 px-5 py-2.5 text-sm">Batal</button>
              <button type="button" onClick={() => void saveFrame()} disabled={savingFrame || !working.name.trim() || working.slots.length === 0} className="rounded-xl bg-accent px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{savingFrame ? "Menyimpan…" : "Simpan frame"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------------------------------------------------

export default function EventManager() {
  const [data, setData] = useState<{ booths: { id: string; label: string | null; boothMode: string }[]; events: EventItem[] } | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<EventItem | "new" | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(() => {
    api.getEvents().then((r) => { if (r) { setData(r); setError(""); } }).catch((e) => setError(e instanceof Error ? e.message : "Gagal memuat event"));
  }, []);
  useEffect(() => { load(); }, [load]);

  const boothNames = useMemo(() => new Map((data?.booths ?? []).map((b) => [b.id, b.label || "Booth tanpa nama"])), [data]);
  const opened = data?.events.find((e) => e.id === openId) ?? null;

  const toggle = async (e: EventItem) => {
    try { await api.setEventEnabled(e.id, !e.enabled); load(); } catch (err) { pushToast({ type: "error", title: "Gagal mengubah event", sub: err instanceof Error ? err.message : undefined }); }
  };
  const remove = async (e: EventItem) => {
    if (!window.confirm(`Hapus event "${e.name}"?\n\nSesi dan foto yang sudah terkumpul tetap tersimpan, hanya tidak lagi terhubung ke event ini.`)) return;
    try { await api.deleteEvent(e.id); if (openId === e.id) setOpenId(null); load(); } catch (err) { pushToast({ type: "error", title: "Gagal menghapus", sub: err instanceof Error ? err.message : undefined }); }
  };

  const liveCount = data?.events.filter((e) => e.state === "live").length ?? 0;

  return (
    <div className="space-y-4">
      {opened ? (
        <EventDashboard event={opened} boothNames={boothNames} onBack={() => setOpenId(null)} onEdit={() => setEditing(opened)} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-fg/55">{liveCount > 0 ? <span className="rounded-full bg-emerald-400/15 px-3 py-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-300">{liveCount} sedang berlangsung</span> : "Atur jadwal, aturan sesi, frame, dan branding per acara. Selesai acara, booth kembali normal."}</p>
            <button type="button" onClick={() => setEditing("new")} className="rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-accent/20">+ Event baru</button>
          </div>

          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
          {!data && !error && <p className="py-12 text-center text-fg/40">Memuat event…</p>}
          {data && data.events.length === 0 && (
            <div className={`${panel} py-14 text-center`}>
              <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/10 text-accent"><Icon name="ticket" className="h-7 w-7" /></span>
              <h3 className="mt-4 font-display text-lg font-semibold">Belum ada event</h3>
              <p className="mx-auto mt-1 max-w-md text-sm text-fg/55">Buat event untuk pernikahan, gathering kantor, atau pameran. Pilih booth mana yang menjalankannya, lalu pantau hasilnya di dashboard event.</p>
              <button type="button" onClick={() => setEditing("new")} className="mt-5 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-white">Buat event pertama</button>
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
            {data?.events.map((e) => (
              <article key={e.id} className={`${panel} flex flex-col gap-3 ${e.state === "live" ? "!border-emerald-400/50" : ""}`}>
                <div className="flex items-start gap-3">
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-accent/10 text-accent">
                    {e.imageUrl ? <img src={e.imageUrl} alt="" className="h-full w-full object-cover" /> : <Icon name="ticket" className="h-6 w-6" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate font-display text-lg font-semibold">{e.name}</h3>
                    <p className="truncate text-xs text-fg/50">{when(e.startsAt) || "Tanpa batas mulai"} → {when(e.endsAt) || "tanpa batas selesai"}</p>
                  </div>
                  <StateChip state={e.state} />
                </div>
                <p className="text-sm text-fg/60">
                  {e.kioskKeyIds.length === 0 ? "Semua booth" : e.kioskKeyIds.map((id) => boothNames.get(id) ?? "Booth dihapus").join(", ")}
                  {" · "}{e.freeEntry ? "Gratis" : "Berbayar"}{e.sessionCap ? ` · kuota ${e.sessionCap}` : ""}
                </p>
                <div className="flex items-center justify-between rounded-xl bg-fg/[0.05] px-4 py-2.5 text-sm"><span className="text-fg/55">Sesi tercatat</span><span className="font-display text-lg font-semibold">{e.sessionCount}</span></div>
                <div className="mt-auto flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => setOpenId(e.id)} className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white">Buka dashboard</button>
                  <button type="button" onClick={() => setEditing(e)} className="rounded-xl border border-fg/15 px-4 py-2 text-sm">Atur</button>
                  <button type="button" onClick={() => void toggle(e)} className="rounded-xl border border-fg/15 px-4 py-2 text-sm">{e.enabled ? "Jeda" : "Aktifkan"}</button>
                  <button type="button" onClick={() => void remove(e)} className="ml-auto rounded-xl px-3 py-2 text-sm text-red-400 hover:bg-red-400/10">Hapus</button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {editing && data && (
        <EventEditor
          event={editing === "new" ? null : editing}
          booths={data.booths}
          onClose={() => setEditing(null)}
          onFramesChanged={load}
          onSaved={(saved) => { setEditing(null); load(); if (editing !== "new") setOpenId(saved.id); }}
        />
      )}
    </div>
  );
}
