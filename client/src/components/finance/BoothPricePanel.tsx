import { useCallback, useEffect, useState } from "react";
import { api, type BoothSummary } from "@/lib/api";
import Select from "@/components/Select";
import Spinner from "@/components/Spinner";
import { inputClass, panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import { DEFAULT_KIOSK_FLOW } from "@/lib/kioskFlow";
import { ErrorNote, chip, ghostButton, primaryButton, rupiah } from "./shared";

// "Harga photobooth": one default price for the whole tenant (the customer picks no package, only how many extra prints), with an
// optional different price per booth. It is built on things the server already enforces: the one-price flow (Flow Kiosk), the
// chosen package's price, per-booth price overrides, and the "tambah print" setting.

interface Pkg { id: string; name: string; price: string | number; photoCount: number; active?: boolean }
type Flow = { order: string[]; enabled: Record<string, boolean>; mode?: "standard" | "single"; singlePackageId?: string | null };
const NEW = "__new";
const digits = (v: string) => v.replace(/\D/g, "");

export default function BoothPricePanel({ onSaved }: { onSaved: () => void }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [packages, setPackages] = useState<Pkg[]>([]);
  const [flow, setFlow] = useState<Flow>(DEFAULT_KIOSK_FLOW as Flow);
  const [mode, setMode] = useState<"single" | "standard">("standard");
  const [packageId, setPackageId] = useState<string>(NEW);
  const [price, setPrice] = useState("");
  const [photoCount, setPhotoCount] = useState("4");
  const [printing, setPrinting] = useState({ enabled: true, label: "Tambah print 4R", price: "15000", max: "5" });
  const [booths, setBooths] = useState<BoothSummary[]>([]);
  const [boothPrices, setBoothPrices] = useState<Record<string, string>>({});
  const [savedBoothPrices, setSavedBoothPrices] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [config, list, print, boothList] = await Promise.all([api.getTenantConfig(), api.getPackagesAll(), api.getPrintingConfig(), api.getBooths()]);
      const stored = config?.kioskFlow as Flow | undefined;
      const currentFlow = stored?.order?.length ? stored : (DEFAULT_KIOSK_FLOW as Flow);
      const active: Pkg[] = (list ?? []).filter((p: Pkg) => p.active !== false);
      const chosen = active.find((p) => p.id === currentFlow.singlePackageId) ?? active[0];
      setFlow(currentFlow);
      setPackages(active);
      setMode(currentFlow.mode === "single" ? "single" : "standard");
      setPackageId(chosen?.id ?? NEW);
      setPrice(chosen ? String(Math.round(Number(chosen.price))) : "");
      setPhotoCount(chosen ? String(chosen.photoCount) : "4");
      if (print) setPrinting({ enabled: print.enabled, label: print.label, price: String(Math.round(print.price)), max: String(print.max) });
      setBooths(boothList ?? []);
      const details = await Promise.all((boothList ?? []).map((b) => api.getBooth(b.id)));
      const prices: Record<string, string> = {};
      for (const [i, detail] of details.entries()) {
        const own = chosen ? detail?.packageOverrides?.[chosen.id]?.price : undefined;
        prices[boothList![i].id] = own === undefined ? "" : String(own);
      }
      setBoothPrices(prices);
      setSavedBoothPrices(prices);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat harga");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const choosePackage = (id: string) => {
    const pkg = packages.find((p) => p.id === id);
    setPackageId(id);
    setPrice(pkg ? String(Math.round(Number(pkg.price))) : "");
    setPhotoCount(pkg ? String(pkg.photoCount) : "4");
    // Per-booth prices belong to a package, so they are reloaded for the newly chosen one.
    void Promise.all(booths.map((b) => api.getBooth(b.id))).then((details) => {
      const prices = Object.fromEntries(details.map((d, i) => [booths[i].id, d?.packageOverrides?.[id]?.price === undefined ? "" : String(d.packageOverrides[id].price)]));
      setBoothPrices(prices);
      setSavedBoothPrices(prices);
    }).catch(() => undefined);
  };

  const valid = mode === "standard" || (price !== "" && Number(photoCount) >= 1);

  const save = async () => {
    const pkg = packages.find((p) => p.id === packageId);
    if (mode === "single" && pkg && (Number(price) !== Math.round(Number(pkg.price)) || Number(photoCount) !== pkg.photoCount)
      && !window.confirm(`Paket “${pkg.name}” akan diubah menjadi ${rupiah(Number(price))} dengan ${photoCount} foto di semua tempat yang memakainya. Lanjutkan?`)) return;
    setSaving(true);
    try {
      await api.updatePrintingConfig({ enabled: printing.enabled, label: printing.label, price: Number(printing.price) || 0, max: Number(printing.max) || 5 });
      let id = packageId;
      if (mode === "single") {
        if (id === NEW) {
          const created = await api.createPackage({ name: "Photobooth", price: Number(price), photoCount: Number(photoCount) });
          id = created.id;
        } else {
          await api.updatePackage(id, { price: Number(price), photoCount: Number(photoCount) });
        }
        // Per-booth prices: read the booth's other settings first, because saving replaces them all.
        for (const booth of booths) {
          const wanted = boothPrices[booth.id] ?? "";
          if (wanted === (savedBoothPrices[booth.id] ?? "") && packageId !== NEW) continue;
          const detail = await api.getBooth(booth.id);
          if (!detail) continue;
          const overrides = { ...(detail.packageOverrides ?? {}) };
          const entry = { ...(overrides[id] ?? {}) };
          if (wanted === "") delete entry.price; else entry.price = Number(wanted);
          if (Object.keys(entry).length) overrides[id] = entry; else delete overrides[id];
          await api.saveBooth(booth.id, { overrides: detail.overrides ?? {}, packageOverrides: overrides });
        }
      }
      await api.updateKioskFlow({ order: flow.order, enabled: flow.enabled, mode, singlePackageId: mode === "single" ? id : null });
      pushToast({ type: "success", title: "Harga tersimpan", sub: "Kiosk memakai harga baru saat memuat ulang layar paket." });
      await load();
      onSaved();
    } catch (e) {
      pushToast({ type: "error", title: "Gagal menyimpan harga", sub: e instanceof Error ? e.message : undefined });
      await load();
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <section className={panel}><div className="flex justify-center py-6"><Spinner /></div></section>;
  if (error) return <ErrorNote message={error} onRetry={load} />;
  return (
    <section className={panel}>
      <h3 className="font-display text-xl font-semibold">Harga photobooth</h3>
      <div className="mt-3 inline-flex flex-wrap gap-1 rounded-2xl border border-fg/10 bg-fg/[0.05] p-1">
        <button type="button" className={chip(mode === "single")} aria-pressed={mode === "single"} onClick={() => setMode("single")}>Satu harga (tanpa pilih paket)</button>
        <button type="button" className={chip(mode === "standard")} aria-pressed={mode === "standard"} onClick={() => setMode("standard")}>Pelanggan memilih paket</button>
      </div>
      <p className="mt-2 text-sm text-fg/55">
        {mode === "single"
          ? printing.enabled ? "Pelanggan langsung melihat halaman “tambah cetak foto”; harga dasarnya sudah terisi." : "Cetak tambahan sedang mati, jadi pelanggan langsung lanjut ke pembayaran."
          : "Kiosk menampilkan daftar paket aktif di bawah."}
      </p>

      {mode === "single" && (
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <label className="text-sm text-fg/60">Harga dasar (Rp)<input className={inputClass} inputMode="numeric" placeholder="30000" value={price} onChange={(e) => setPrice(digits(e.target.value))} /></label>
          <label className="text-sm text-fg/60">Jumlah foto<input className={inputClass} inputMode="numeric" value={photoCount} onChange={(e) => setPhotoCount(digits(e.target.value).slice(0, 2))} /></label>
          <label className="text-sm text-fg/60">Isi paket diambil dari<Select className={inputClass} value={packageId} onChange={(e) => choosePackage(e.target.value)}>{packages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}<option value={NEW}>+ Buat paket baru “Photobooth”</option></Select></label>
        </div>
      )}

      {mode === "single" && booths.length > 0 && (
        <div className="mt-4">
          <p className="text-sm font-semibold">Harga khusus per booth <span className="font-normal text-fg/45">(kosongkan = ikut harga dasar)</span></p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {booths.map((b) => (
              <label key={b.id} className="flex items-center gap-3 rounded-xl border border-fg/10 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{b.label || `Booth ${b.id.slice(0, 4)}`}</span>
                <input className={`${inputClass} !mt-0 !w-36`} inputMode="numeric" aria-label={`Harga ${b.label ?? "booth"}`} placeholder={price || "ikut dasar"} value={boothPrices[b.id] ?? ""} onChange={(e) => setBoothPrices({ ...boothPrices, [b.id]: digits(e.target.value) })} />
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="mt-4 border-t border-fg/10 pt-4">
        <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={printing.enabled} onChange={(e) => setPrinting({ ...printing, enabled: e.target.checked })} />Jual cetak tambahan</label>
        {printing.enabled && (
          <div className="mt-2 grid gap-3 sm:grid-cols-3">
            <label className="text-sm text-fg/60">Nama di layar<input className={inputClass} value={printing.label} onChange={(e) => setPrinting({ ...printing, label: e.target.value })} /></label>
            <label className="text-sm text-fg/60">Harga per lembar (Rp)<input className={inputClass} inputMode="numeric" value={printing.price} onChange={(e) => setPrinting({ ...printing, price: digits(e.target.value) })} /></label>
            <label className="text-sm text-fg/60">Maksimal lembar<input className={inputClass} inputMode="numeric" value={printing.max} onChange={(e) => setPrinting({ ...printing, max: digits(e.target.value).slice(0, 2) })} /></label>
          </div>
        )}
      </div>

      <div className="mt-4 flex gap-2">
        <button type="button" className={primaryButton} disabled={!valid || saving} onClick={save}>{saving && <Spinner size="sm" />}Simpan harga</button>
        <button type="button" className={ghostButton} disabled={saving} onClick={() => void load()}>Batalkan perubahan</button>
      </div>
    </section>
  );
}
