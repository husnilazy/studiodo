import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { inputClass, sectionClass } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";

// Sells extra 4R sheets from the result screen once the main session is paid. It is a price setting, so it lives with the packages
// in Finance, not with the printer.
export default function AdditionalPrintCard() {
  const [config, setConfig] = useState({ enabled: true, label: "Tambah print 4R", price: 15000, max: 5 });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getPrintingConfig().then((result) => { if (result) setConfig(result); }).catch((error) => console.error("Gagal memuat konfigurasi print tambahan", error));
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const saved = await api.updatePrintingConfig(config);
      if (saved) setConfig(saved);
      pushToast({ type: "success", title: "Print tambahan tersimpan" });
    } catch (error) {
      pushToast({ type: "error", title: "Gagal menyimpan print tambahan", sub: error instanceof Error ? error.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={sectionClass}>
      <p className="eyebrow">PENJUALAN</p>
      <h2 className="font-display text-xl font-semibold">Print tambahan</h2>
      <p className="mt-1 text-sm text-[var(--kiosk-muted)]">Customer bisa membeli lembar 4R tambahan dari halaman hasil setelah sesi utama lunas.</p>
      <label className="mt-4 flex items-center gap-3">
        <input type="checkbox" checked={config.enabled} onChange={(e) => setConfig({ ...config, enabled: e.target.checked })} />
        <span className="text-sm text-fg/70">Aktifkan pembelian print tambahan</span>
      </label>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="block"><span className="text-sm text-fg/60">Label untuk customer</span><input className={inputClass} value={config.label} onChange={(e) => setConfig({ ...config, label: e.target.value })} /></label>
        <label className="block"><span className="text-sm text-fg/60">Harga per lembar</span><input className={inputClass} type="number" min={0} value={config.price} onChange={(e) => setConfig({ ...config, price: Math.max(0, Number(e.target.value) || 0) })} /></label>
        <label className="block"><span className="text-sm text-fg/60">Maksimal per transaksi</span><input className={inputClass} type="number" min={1} max={20} value={config.max} onChange={(e) => setConfig({ ...config, max: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} /></label>
      </div>
      <button type="button" onClick={() => void save()} disabled={saving} className="mt-3 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? "Menyimpan…" : "Simpan"}</button>
    </section>
  );
}
