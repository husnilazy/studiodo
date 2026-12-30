import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { Icon } from "@/components/kiosk/Icons";
import SellCustomFrame from "@/components/SellCustomFrame";
import { rupiah } from "@/lib/crmFormat";
import { customFrameApi, type ManagedCustomFrame } from "@/lib/customFrameApi";
import { parseRupiah } from "@/lib/customFrameSale";
import { analyseFrame, type AnalysedFrame } from "@/lib/frameSlots";
import { pushToast } from "@/lib/toastStore";

const FIELD = "w-full rounded-xl border border-fg/15 bg-fg/5 px-3.5 py-2.5 text-sm text-fg outline-none focus:border-accent";
const SMALL = "rounded-lg border border-fg/15 px-3 py-2 text-xs font-semibold text-fg/70 hover:border-accent hover:text-fg disabled:opacity-40";
const MAX_DATA_URI = 8_000_000;
const CHECKER = "bg-[repeating-conic-gradient(rgba(128,128,128,.16)_0_25%,transparent_0_50%)] [background-size:16px_16px]";

const message = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

function NewFrame({ onSaved }: { onSaved: () => void }) {
  const [file, setFile] = useState<AnalysedFrame | null>(null);
  const [name, setName] = useState("");
  const [customer, setCustomer] = useState("");
  const [price, setPrice] = useState("35000");
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pick = async (chosen: File | undefined) => {
    if (!chosen) return;
    setError(null);
    setBusy("reading");
    try {
      const result = await analyseFrame(chosen);
      if (result.dataUrl.length > MAX_DATA_URI) throw new Error("Ukuran frame terlalu besar. Pakai desain 1200 × 1800 px lalu unggah lagi.");
      if (result.slots.length === 0) throw new Error("Area foto tidak ditemukan. Warnai area foto dengan hijau murni (#00FF00), atau biarkan transparan, lalu unggah lagi.");
      if (result.slots.length > 12) throw new Error(`Terdeteksi ${result.slots.length} area foto, paling banyak 12. Cek desainnya.`);
      setFile(result);
      setName((current) => current || chosen.name.replace(/\.[^.]+$/, "").slice(0, 80));
    } catch (err) {
      setFile(null);
      setError(message(err, "File tidak dapat diproses"));
    } finally {
      setBusy(null);
    }
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!file || !name.trim() || busy) return;
    setBusy("saving");
    setError(null);
    try {
      await customFrameApi.create({ name: name.trim(), customerName: customer.trim(), price: parseRupiah(price), imageDataUrl: file.dataUrl, slots: file.slots, canvasWidth: file.width, canvasHeight: file.height, orientation: file.orientation });
      pushToast({ type: "success", title: "Frame pelanggan tersimpan", sub: "Tekan “Jual & buat voucher” setelah pelanggan membayar." });
      setFile(null);
      setName("");
      setCustomer("");
      onSaved();
    } catch (err) {
      setError(message(err, "Frame tidak bisa disimpan"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-3xl border border-fg/10 bg-surface p-5 shadow-glass md:p-6">
      <h2 className="font-display text-xl font-bold">Unggah desain pelanggan</h2>
      <form onSubmit={save} className="mt-4 grid gap-6 md:grid-cols-[240px_minmax(0,1fr)]">
        <div className="mx-auto w-full max-w-[240px]">
          <div className={`relative grid aspect-[2/3] place-items-center overflow-hidden rounded-2xl border border-fg/10 ${CHECKER}`}>
            {file ? (
              // The box takes the design's own shape, so the numbered windows sit exactly where they were found.
              <div className="relative max-h-full max-w-full" style={{ aspectRatio: `${file.width} / ${file.height}`, ...(file.width / file.height > 2 / 3 ? { width: "100%" } : { height: "100%" }) }}>
                <img src={file.dataUrl} alt="Pratinjau frame" className="h-full w-full" />
                {file.slots.map((slot, index) => <span key={index} className="pointer-events-none absolute grid place-items-center border-2 border-dashed border-accent bg-accent/20 text-sm font-bold text-accent" style={{ left: `${slot.x * 100}%`, top: `${slot.y * 100}%`, width: `${slot.w * 100}%`, height: `${slot.h * 100}%` }}>{index + 1}</span>)}
              </div>
            ) : <span className="px-4 text-center text-xs text-fg/50">{busy === "reading" ? "Membaca desain…" : "Pratinjau frame dan area foto"}</span>}
          </div>
          <label className={`mt-3 block cursor-pointer text-center ${SMALL}`}>
            {file ? "Ganti file desain" : "Pilih file PNG"}
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={Boolean(busy)} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          {file && <p className="mt-2 text-center text-xs text-fg/50">{file.width} × {file.height} px · {file.slots.length} area foto{file.usedGreen ? " (hijau dibuat transparan)" : ""}</p>}
        </div>
        <div className="grid content-start gap-3">
          <label className="text-xs font-medium text-fg/60">Nama frame<input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="mis. Wedding Rina & Dimas" className={`mt-1.5 ${FIELD}`} /></label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-fg/60">Untuk pelanggan<input value={customer} maxLength={100} onChange={(e) => setCustomer(e.target.value)} placeholder="Nama pelanggan" className={`mt-1.5 ${FIELD}`} /></label>
            <label className="text-xs font-medium text-fg/60">Harga frame (Rp)<input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} className={`mt-1.5 ${FIELD}`} /></label>
          </div>
          <p className="rounded-2xl bg-fg/[0.04] px-4 py-3 text-xs leading-relaxed text-fg/60">Buat PNG, disarankan 1200 × 1800 px untuk 4R. Warnai tiap area foto dengan <b>hijau murni (#00FF00)</b> atau biarkan transparan. Nomor pada pratinjau menunjukkan urutan foto. Harga frame ditambahkan di atas harga paket foto saat dijual.</p>
          {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
          <div><button type="submit" disabled={!file || !name.trim() || Boolean(busy)} className="rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-accent/20 disabled:cursor-not-allowed disabled:opacity-50">{busy === "saving" ? "Menyimpan…" : "Simpan frame pelanggan"}</button></div>
        </div>
      </form>
    </section>
  );
}

function FrameRow({ frame, onChanged, onSell }: { frame: ManagedCustomFrame; onChanged: () => void; onSell: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(frame.name);
  const [customer, setCustomer] = useState(frame.customerName ?? "");
  const [price, setPrice] = useState(String(Number(frame.price ?? 0)));
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<unknown>, done?: () => void) => {
    setBusy(true);
    try {
      await work();
      done?.();
      onChanged();
    } catch (err) {
      pushToast({ type: "error", title: "Perubahan gagal disimpan", sub: message(err, "Coba lagi.") });
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    setName(frame.name);
    setCustomer(frame.customerName ?? "");
    setPrice(String(Number(frame.price ?? 0)));
    setEditing(false);
  };

  return (
    <li className={`flex flex-wrap items-center gap-4 rounded-2xl border border-fg/10 bg-surface p-4 ${frame.active ? "" : "opacity-65"}`}>
      <div className={`grid h-24 w-16 shrink-0 place-items-center overflow-hidden rounded-xl ${CHECKER}`}>
        {frame.imageUrl && <img src={frame.imageUrl} alt={frame.name} loading="lazy" className="h-full w-full object-contain" />}
      </div>
      <div className="min-w-0 flex-1">
        {editing ? (
          <div className="grid gap-2 sm:grid-cols-3">
            <input aria-label="Nama frame" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={FIELD} />
            <input aria-label="Nama pelanggan" placeholder="Pelanggan" value={customer} maxLength={100} onChange={(e) => setCustomer(e.target.value)} className={FIELD} />
            <input aria-label="Harga frame" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} className={FIELD} />
          </div>
        ) : (
          <>
            <p className="font-semibold">{frame.name}{!frame.active && <span className="ml-2 rounded-full bg-fg/10 px-2 py-0.5 text-[11px] font-semibold text-fg/55">Disembunyikan</span>}</p>
            <p className="text-xs text-fg/55">{frame.customerName ? `Untuk ${frame.customerName} · ` : ""}{rupiah(Number(frame.price ?? 0))} · {frame.slotCount} foto · {frame.orientation === "landscape" ? "lanskap" : "potret"}</p>
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {editing ? (
          <>
            <button type="button" disabled={busy || !name.trim()} className={SMALL} onClick={() => void run(() => customFrameApi.update(frame.id, { name: name.trim(), customerName: customer.trim(), price: parseRupiah(price) }), () => setEditing(false))}>Simpan</button>
            <button type="button" className={SMALL} onClick={cancel}>Batal</button>
          </>
        ) : (
          <>
            {frame.active && <button type="button" className="rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-white" onClick={onSell}>Jual &amp; buat voucher</button>}
            <button type="button" className={SMALL} onClick={() => setEditing(true)}>Ubah</button>
            <button type="button" disabled={busy} className={SMALL} onClick={() => void run(() => customFrameApi.update(frame.id, { active: !frame.active }))}>{frame.active ? "Sembunyikan" : "Tampilkan"}</button>
            <button type="button" disabled={busy} className={`${SMALL} hover:!border-red-400 hover:!text-red-500`} onClick={() => { if (window.confirm(`Hapus frame "${frame.name}"? Voucher yang sudah diterbitkan untuk frame ini tidak akan bisa memakainya.`)) void run(() => customFrameApi.remove(frame.id)); }}>Hapus</button>
          </>
        )}
      </div>
    </li>
  );
}

/** Frames designed for one customer: upload the design, then sell it together with a photo package to get that customer's voucher. */
export default function CustomFrames() {
  const [frames, setFrames] = useState<ManagedCustomFrame[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selling, setSelling] = useState<ManagedCustomFrame | null>(null);

  const load = useCallback(() => {
    setError(null);
    customFrameApi.list()
      .then((list) => setFrames([...list].reverse()))
      .catch((err) => setError(message(err, "Daftar frame tidak bisa dibaca")));
  }, []);
  useEffect(() => load(), [load]);

  return (
    <div className="h-full overflow-y-auto bg-[var(--kiosk-background)] px-5 py-8 text-[var(--kiosk-text)] md:px-10">
      <div className="mx-auto max-w-5xl space-y-5">
        <header>
          <Link href="/admin" className="inline-flex items-center gap-2 rounded-full border border-fg/15 bg-surface px-4 py-2 text-sm font-semibold text-fg/80 shadow-sm transition hover:border-accent hover:text-fg"><Icon name="arrow-left" className="h-4 w-4" />Kembali ke Admin</Link>
          <h1 className="mt-2 font-display text-3xl font-bold md:text-4xl">Frame Pelanggan</h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--kiosk-muted)]">Untuk pelanggan yang ingin memakai desain sendiri. Unggah desainnya, lalu setelah dibayar buat voucher: di kiosk, sesi dengan voucher itu langsung memakai frame tersebut. Frame di sini tidak pernah muncul untuk pelanggan lain.</p>
        </header>

        <NewFrame onSaved={load} />

        <section>
          <h2 className="mb-3 font-display text-xl font-bold">Frame pelanggan tersimpan</h2>
          {error ? (
            <div className="rounded-2xl border border-red-400/40 bg-red-500/[0.06] p-4"><p role="alert" className="text-sm text-red-500">{error}</p><button type="button" onClick={load} className={`mt-2 ${SMALL}`}>Coba lagi</button></div>
          ) : frames === null ? <p className="text-sm text-fg/55">Memuat…</p>
            : frames.length === 0 ? <p className="text-sm text-fg/55">Belum ada frame pelanggan.</p>
              : <ul className="space-y-3">{frames.map((frame) => <FrameRow key={`${frame.id}-${frame.name}-${frame.price}-${frame.active}`} frame={frame} onChanged={load} onSell={() => setSelling(frame)} />)}</ul>}
        </section>
        <p className="pb-6 text-xs text-fg/45">Untuk acara dengan banyak tamu yang memakai frame sama, gunakan menu Event (voucher di sini hanya sekali pakai). Tutup shift dan batalkan penjualan lewat Kasir di portal web.</p>
      </div>
      {selling && <SellCustomFrame frame={selling} onClose={() => setSelling(null)} />}
    </div>
  );
}
