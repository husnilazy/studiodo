import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import BoothScopePicker, { scopeReady, scopeText, type BoothScopeValue } from "@/components/cashier/BoothScopePicker";
import type { BoothOption } from "@/lib/financeApi";
import { inputClass, sectionClass, panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import Spinner from "@/components/Spinner";
import Select from "@/components/Select";

function Field({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="text-sm text-fg/60">{label}</span>
      {children}
    </label>
  );
}

const money = (value: number) => `Rp ${Number(value || 0).toLocaleString("id-ID")}`;

// Split out of PaymentSettings.tsx — single-voucher CRUD + the cash-invoice
// generator are a pure relocation (unchanged behavior), "Buat banyak
// sekaligus" and "Laporan penggunaan" below are the genuinely new surfaces
// (see enumerated-finding-pine.md plan for the full reasoning).
export default function VoucherManagement() {
  const [booths, setBooths] = useState<BoothOption[]>([]);
  useEffect(() => { api.getBooths().then((list) => setBooths((list ?? []).map((b) => ({ id: b.id, label: b.label })))).catch(() => setBooths([])); }, []);
  const [draftScope, setDraftScope] = useState<BoothScopeValue>({ boothScope: "all", boothIds: [] });
  const [editScope, setEditScope] = useState<BoothScopeValue>({ boothScope: "all", boothIds: [] });
  const [bulkScope, setBulkScope] = useState<BoothScopeValue>({ boothScope: "all", boothIds: [] });

  // --- Single voucher CRUD (relocated, unchanged) ---------------------------
  const [view, setView] = useState<"vouchers" | "bulk" | "report">("vouchers");
  const [vouchers, setVouchers] = useState<any[]>([]);
  const emptyDraft = { voucherType: "discount", cashAmount: "", code: "", discountType: "percent", discountValue: "10", maxUses: "", startsAt: "", expiresAt: "" };
  const [voucherDraft, setVoucherDraft] = useState(emptyDraft);
  const [editingVoucherId, setEditingVoucherId] = useState<string | null>(null);
  const [editingVoucher, setEditingVoucher] = useState<Record<string, string>>({});

  const refreshVouchers = () => api.getVouchers().then((result) => setVouchers(result ?? [])).catch((error) => console.error("Gagal memuat voucher", error));
  useEffect(() => { refreshVouchers(); }, []);

  const createVoucher = async () => {
    if (!voucherDraft.code.trim()) return;
    try {
      await api.createVoucher({ ...voucherDraft, ...draftScope, maxUses: voucherDraft.maxUses || null, active: true });
      setVoucherDraft(emptyDraft);
      refreshVouchers();
      pushToast({ type: "success", title: "Voucher dibuat" });
    } catch (error) {
      pushToast({ type: "error", title: "Gagal membuat voucher", sub: error instanceof Error ? error.message : undefined });
    }
  };

  const beginVoucherEdit = (voucher: any) => {
    setEditingVoucherId(voucher.id);
    setEditScope({ boothScope: voucher.boothScope === "selected" ? "selected" : "all", boothIds: (voucher.boothIds ?? []).filter((id: string) => booths.some((b) => b.id === id)) });
    setEditingVoucher({
      code: voucher.code,
      discountType: voucher.discountType,
      discountValue: String(voucher.discountValue),
      maxUses: voucher.maxUses == null ? "" : String(voucher.maxUses),
      startsAt: voucher.startsAt ? String(voucher.startsAt).slice(0, 16) : "",
      expiresAt: voucher.expiresAt ? String(voucher.expiresAt).slice(0, 16) : "",
    });
  };

  const saveVoucherEdit = async () => {
    if (!editingVoucherId) return;
    try {
      await api.updateVoucher(editingVoucherId, { ...editingVoucher, ...editScope, maxUses: editingVoucher.maxUses || null });
      setEditingVoucherId(null);
      refreshVouchers();
      pushToast({ type: "success", title: "Perubahan voucher tersimpan" });
    } catch (error) {
      pushToast({ type: "error", title: "Gagal menyimpan voucher", sub: error instanceof Error ? error.message : undefined });
    }
  };

  // Toggle / delete used to fire with no feedback at all (and delete had no confirmation): the button looked dead while
  // the request ran and a failure vanished silently.
  const [voucherBusyId, setVoucherBusyId] = useState<string | null>(null);
  const toggleVoucher = async (voucher: any) => {
    setVoucherBusyId(voucher.id);
    try {
      await api.updateVoucher(voucher.id, { active: !voucher.active });
      await refreshVouchers();
      pushToast({ type: "success", title: voucher.active ? `Voucher ${voucher.code} dinonaktifkan` : `Voucher ${voucher.code} diaktifkan` });
    } catch (error) {
      pushToast({ type: "error", title: "Gagal mengubah status voucher", sub: error instanceof Error ? error.message : undefined });
    } finally {
      setVoucherBusyId(null);
    }
  };
  const removeVoucher = async (voucher: any) => {
    if (!window.confirm(`Hapus voucher ${voucher.code}? Tindakan ini tidak bisa dibatalkan.`)) return;
    setVoucherBusyId(voucher.id);
    try {
      await api.deleteVoucher(voucher.id);
      await refreshVouchers();
      pushToast({ type: "success", title: `Voucher ${voucher.code} dihapus` });
    } catch (error) {
      pushToast({ type: "error", title: "Gagal menghapus voucher", sub: error instanceof Error ? error.message : undefined });
    } finally {
      setVoucherBusyId(null);
    }
  };

  // --- Bulk generation (new) -------------------------------------------------
  const [bulkDraft, setBulkDraft] = useState({ voucherType: "discount", count: "10", codePrefix: "PROMO", discountType: "percent", discountValue: "10", maxUses: "1", startsAt: "", expiresAt: "" });
  const [bulkGenerating, setBulkGenerating] = useState(false);
  const [bulkResult, setBulkResult] = useState<any[] | null>(null);

  const generateBulkVouchers = async () => {
    const count = Number(bulkDraft.count);
    if (!count || count < 1) return;
    setBulkGenerating(true);
    setBulkResult(null);
    try {
      const result = await api.createVouchersBulk({ ...bulkDraft, ...bulkScope, count, maxUses: bulkDraft.maxUses || null });
      const codes = result?.codes ?? [];
      setBulkResult(codes);
      refreshVouchers();
      pushToast({ type: "success", title: `${codes.length} voucher dibuat`, sub: codes.length < count ? `Diminta ${count}, sebagian gagal dibuat.` : undefined });
    } catch (error) {
      pushToast({ type: "error", title: "Gagal generate voucher massal", sub: error instanceof Error ? error.message : undefined });
    } finally {
      setBulkGenerating(false);
    }
  };

  const copyBulkCodes = () => {
    if (!bulkResult?.length) return;
    navigator.clipboard?.writeText(bulkResult.map((v) => v.code).join("\n"));
    pushToast({ type: "success", title: "Semua kode disalin" });
  };

  const downloadBulkCodes = () => {
    if (!bulkResult?.length) return;
    const csv = ["code,discount_type,discount_value,max_uses,starts_at,expires_at", ...bulkResult.map((v) => [v.code, v.discountType, v.discountValue, v.maxUses ?? "", v.startsAt ?? "", v.expiresAt ?? ""].join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `voucher-${bulkDraft.codePrefix || "PROMO"}-${Date.now()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  // --- Usage report (new) -----------------------------------------------------
  const REPORT_PAGE_SIZE = 20;
  const [report, setReport] = useState<{ summary: { totalRedemptions: number; totalDiscountGiven: number; totalRevenueAfterDiscount: number }; items: any[]; total: number } | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportOffset, setReportOffset] = useState(0);

  const loadReport = async (offset: number) => {
    setReportLoading(true);
    try {
      const result = await api.getVoucherReport({ limit: REPORT_PAGE_SIZE, offset });
      if (result) setReport(result);
      setReportOffset(offset);
    } catch (error) {
      console.error("Gagal memuat laporan voucher", error);
    } finally {
      setReportLoading(false);
    }
  };
  useEffect(() => { loadReport(0); }, []);

  // Cash invoices live in the Kasir menu; their one-use codes are not promotions, so they are not listed here.
  const promoVouchers = vouchers.filter((v) => v.voucherType !== "cash");
  const tabs = [{ id: "vouchers", label: `Voucher (${promoVouchers.length})` }, { id: "bulk", label: "Buat banyak" }, { id: "report", label: "Laporan" }] as { id: "vouchers" | "bulk" | "report"; label: string }[];

  return (
    <div className="flex flex-col items-stretch gap-4">
      <nav className="flex gap-1 self-start rounded-full border border-fg/10 bg-fg/[0.05] p-1" aria-label="Voucher & promosi">
        {tabs.map((t) => <button key={t.id} type="button" onClick={() => setView(t.id)} className={`rounded-full px-4 py-1.5 text-sm font-semibold transition ${view === t.id ? "bg-fg text-canvas shadow-md" : "text-fg/55 hover:text-fg"}`}>{t.label}</button>)}
      </nav>
      {view === "vouchers" && (
      <section className={sectionClass}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="eyebrow">PROMO CONTROL</p>
            <h2 className="font-display text-xl font-semibold">Voucher & Diskon</h2>
            <p className="mt-1 text-sm text-[var(--kiosk-muted)]">Kelola kode, nilai diskon, kuota, periode aktif, dan penggunaan.</p>
          </div>
          <span className="rounded-full border border-accent/30 px-3 py-1 text-xs text-accent">{promoVouchers.length} voucher</span>
        </div>
        <details className="group mt-5 rounded-2xl border border-accent/20 bg-accent/[0.04] p-4">
          <summary className="cursor-pointer list-none text-xs font-semibold uppercase tracking-[0.16em] text-accent">+ Buat voucher baru <span className="ml-1 normal-case tracking-normal text-fg/40 group-open:hidden">(klik untuk membuka form)</span></summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Kategori"><Select className={inputClass} value={voucherDraft.voucherType} onChange={(e) => setVoucherDraft({ ...voucherDraft, voucherType: e.target.value })}><option value="discount">Pengunjung / promo</option><option value="staff">Karyawan / gratis</option><option value="cash_code">Kode cash (dipakai petugas)</option></Select></Field>
            <Field label="Kode voucher"><input className={inputClass} placeholder="HEMAT50" value={voucherDraft.code} onChange={(e) => setVoucherDraft({ ...voucherDraft, code: e.target.value.toUpperCase() })} /></Field>
            {voucherDraft.voucherType === "discount" && <>
              <Field label="Jenis diskon"><Select className={inputClass} value={voucherDraft.discountType} onChange={(e) => setVoucherDraft({ ...voucherDraft, discountType: e.target.value })}><option value="percent">Persen (%)</option><option value="fixed">Potongan Rp</option><option value="free">Gratis</option></Select></Field>
              <Field label="Nilai diskon"><input className={inputClass} type="number" min={0} placeholder="10" value={voucherDraft.discountValue} onChange={(e) => setVoucherDraft({ ...voucherDraft, discountValue: e.target.value })} /></Field>
            </>}
            {voucherDraft.voucherType === "cash_code" && <Field label="Nominal (opsional)"><input className={inputClass} type="number" min={0} placeholder="Ikut harga sesi" value={voucherDraft.cashAmount} onChange={(e) => setVoucherDraft({ ...voucherDraft, cashAmount: e.target.value })} /></Field>}
            <Field label="Kuota penggunaan"><input className={inputClass} type="number" min={1} placeholder="Tanpa batas" value={voucherDraft.maxUses} onChange={(e) => setVoucherDraft({ ...voucherDraft, maxUses: e.target.value })} /></Field>
            <Field label="Mulai aktif"><input className={inputClass} type="datetime-local" value={voucherDraft.startsAt} onChange={(e) => setVoucherDraft({ ...voucherDraft, startsAt: e.target.value })} /></Field>
            <Field label="Berakhir"><input className={inputClass} type="datetime-local" value={voucherDraft.expiresAt} onChange={(e) => setVoucherDraft({ ...voucherDraft, expiresAt: e.target.value })} /></Field>
          </div>
          {voucherDraft.voucherType === "staff" && <p className="mt-2 text-xs text-fg/50">Gratis untuk karyawan. Dicatat terpisah di laporan dan tidak dihitung sebagai pemasukan.</p>}
          {voucherDraft.voucherType === "cash_code" && <p className="mt-2 text-xs text-fg/50">Petugas mengetik kode ini setelah menerima uang tunai. Tiap pemakaian dicatat sebagai cash. Kosongkan kuota agar bisa dipakai berkali-kali; minimal 4 karakter.</p>}
          <div className="mt-3"><BoothScopePicker booths={booths} value={draftScope} onChange={setDraftScope} /></div>
          <button onClick={createVoucher} disabled={!voucherDraft.code.trim() || !scopeReady(draftScope)} className="mt-4 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40">+ Tambah voucher</button>
        </details>
        <div className="mt-5 grid gap-3 md:grid-cols-2">
          {promoVouchers.map((voucher) => (
            <div key={voucher.id} className="rounded-2xl border border-fg/10 bg-fg/5 p-4">
              {editingVoucherId === voucher.id ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Kode"><input className={inputClass} value={editingVoucher.code ?? ""} onChange={(e) => setEditingVoucher({ ...editingVoucher, code: e.target.value.toUpperCase() })} /></Field>
                  {voucher.voucherType === "discount" && <>
                    <Field label="Jenis"><Select className={inputClass} value={editingVoucher.discountType ?? "percent"} onChange={(e) => setEditingVoucher({ ...editingVoucher, discountType: e.target.value })}><option value="percent">Persen</option><option value="fixed">Nominal</option><option value="free">Gratis</option></Select></Field>
                    <Field label="Nilai"><input className={inputClass} type="number" value={editingVoucher.discountValue ?? "0"} onChange={(e) => setEditingVoucher({ ...editingVoucher, discountValue: e.target.value })} /></Field>
                  </>}
                  <Field label="Kuota"><input className={inputClass} type="number" placeholder="Tanpa batas" value={editingVoucher.maxUses ?? ""} onChange={(e) => setEditingVoucher({ ...editingVoucher, maxUses: e.target.value })} /></Field>
                  <Field label="Mulai aktif"><input className={inputClass} type="datetime-local" value={editingVoucher.startsAt ?? ""} onChange={(e) => setEditingVoucher({ ...editingVoucher, startsAt: e.target.value })} /></Field>
                  <Field label="Berakhir"><input className={inputClass} type="datetime-local" value={editingVoucher.expiresAt ?? ""} onChange={(e) => setEditingVoucher({ ...editingVoucher, expiresAt: e.target.value })} /></Field>
                  <div className="sm:col-span-2"><BoothScopePicker booths={booths} value={editScope} onChange={setEditScope} /></div>
                  <div className="flex gap-2 sm:col-span-2"><button onClick={saveVoucherEdit} disabled={!scopeReady(editScope)} className="rounded-xl bg-accent px-4 py-2 text-xs font-semibold disabled:opacity-40">Simpan perubahan</button><button onClick={() => setEditingVoucherId(null)} className="rounded-xl border border-fg/15 px-4 py-2 text-xs">Batal</button></div>
                </div>
              ) : <div className="flex items-start justify-between gap-3">
                <div><p className="font-semibold tracking-[0.16em] text-accent">{voucher.code}</p><p className="mt-1 text-lg font-semibold">{voucher.voucherType === "staff" ? "Karyawan / gratis" : voucher.voucherType === "cash_code" ? `Kode cash${voucher.cashAmount ? ` · ${money(Number(voucher.cashAmount))}` : ""}` : voucher.discountType === "percent" ? `${voucher.discountValue}%` : voucher.discountType === "free" ? "Gratis" : `Rp ${Number(voucher.discountValue).toLocaleString("id-ID")}`}</p><p className="mt-1 text-xs text-fg/45">Dipakai {voucher.usedCount}{voucher.maxUses === null ? " · Tanpa batas" : ` dari ${voucher.maxUses}`} · {voucher.startsAt ? new Date(voucher.startsAt).toLocaleDateString("id-ID") : "Mulai sekarang"}</p><p className={`mt-1 text-xs font-medium ${voucher.boothScope === "selected" ? "text-amber-600" : "text-fg/45"}`}>Berlaku di: {scopeText(voucher.boothScope, voucher.boothIds, booths)}</p></div>
                <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider ${voucher.active ? "bg-emerald-400/15 text-emerald-200" : "bg-fg/10 text-fg/50"}`}>{voucher.active ? "Aktif" : "Nonaktif"}</span>
              </div>}
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-fg/10 pt-3">
                <button onClick={() => beginVoucherEdit(voucher)} className="rounded-full border border-fg/15 px-3 py-1 text-xs">Edit</button>
                <button onClick={() => toggleVoucher(voucher)} disabled={voucherBusyId === voucher.id} className="rounded-full border border-fg/15 px-3 py-1 text-xs disabled:opacity-50">{voucherBusyId === voucher.id ? "Memproses…" : voucher.active ? "Nonaktifkan" : "Aktifkan"}</button>
                <button onClick={() => removeVoucher(voucher)} disabled={voucherBusyId === voucher.id} className="text-xs text-red-300 disabled:opacity-50">Hapus</button>
              </div>
            </div>
          ))}
          {promoVouchers.length === 0 && <p className="text-sm text-fg/40">Belum ada voucher. Buat promo pertama untuk customer.</p>}
        </div>
      </section>
      )}

      {view === "bulk" && (
      <section className={sectionClass}>
        <p className="eyebrow">BULK PROMO</p>
        <h2 className="font-display text-xl font-semibold">Buat banyak sekaligus</h2>
        <p className="mt-1 text-sm text-[var(--kiosk-muted)]">Generate banyak kode unik dengan aturan diskon/kuota/periode yang sama — misalnya 50 kode 20% off untuk dibagikan di sebuah event.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Kategori"><Select className={inputClass} value={bulkDraft.voucherType} onChange={(e) => setBulkDraft({ ...bulkDraft, voucherType: e.target.value })}><option value="discount">Pengunjung / promo</option><option value="staff">Karyawan / gratis</option></Select></Field>
          <Field label="Jumlah kode"><input className={inputClass} type="number" min={1} max={500} value={bulkDraft.count} onChange={(e) => setBulkDraft({ ...bulkDraft, count: e.target.value })} /></Field>
          <Field label="Prefix kode"><input className={inputClass} placeholder="PROMO" value={bulkDraft.codePrefix} onChange={(e) => setBulkDraft({ ...bulkDraft, codePrefix: e.target.value.toUpperCase() })} /></Field>
          <Field label="Jenis diskon"><Select className={inputClass} value={bulkDraft.discountType} onChange={(e) => setBulkDraft({ ...bulkDraft, discountType: e.target.value })}><option value="percent">Persen (%)</option><option value="fixed">Potongan Rp</option><option value="free">Gratis</option></Select></Field>
          <Field label="Nilai diskon"><input className={inputClass} type="number" min={0} value={bulkDraft.discountValue} onChange={(e) => setBulkDraft({ ...bulkDraft, discountValue: e.target.value })} /></Field>
          <Field label="Kuota per kode"><input className={inputClass} type="number" min={1} placeholder="Tanpa batas" value={bulkDraft.maxUses} onChange={(e) => setBulkDraft({ ...bulkDraft, maxUses: e.target.value })} /></Field>
          <Field label="Mulai aktif"><input className={inputClass} type="datetime-local" value={bulkDraft.startsAt} onChange={(e) => setBulkDraft({ ...bulkDraft, startsAt: e.target.value })} /></Field>
          <Field label="Berakhir"><input className={inputClass} type="datetime-local" value={bulkDraft.expiresAt} onChange={(e) => setBulkDraft({ ...bulkDraft, expiresAt: e.target.value })} /></Field>
        </div>
        <div className="mt-3"><BoothScopePicker booths={booths} value={bulkScope} onChange={setBulkScope} /></div>
        <button onClick={generateBulkVouchers} disabled={bulkGenerating || !Number(bulkDraft.count) || !scopeReady(bulkScope)} className="mt-4 flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40">
          {bulkGenerating && <Spinner size="sm" />}
          {bulkGenerating ? "Membuat…" : "Generate voucher"}
        </button>
        {bulkResult && (
          <div className="mt-4 rounded-2xl border border-emerald-300/20 bg-emerald-300/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm font-semibold text-emerald-200">{bulkResult.length} kode berhasil dibuat</p>
              <div className="flex gap-2">
                <button type="button" onClick={copyBulkCodes} className="rounded-lg border border-fg/15 px-3 py-1.5 text-xs text-fg/70 hover:border-accent hover:text-fg">Salin semua kode</button>
                <button type="button" onClick={downloadBulkCodes} className="rounded-lg border border-fg/15 px-3 py-1.5 text-xs text-fg/70 hover:border-accent hover:text-fg">Download CSV</button>
              </div>
            </div>
            <div className="mt-3 max-h-40 overflow-y-auto rounded-lg border border-fg/10 bg-fg/5 p-2">
              <p className="font-mono text-xs leading-relaxed text-fg/70">{bulkResult.map((v) => v.code).join(", ")}</p>
            </div>
          </div>
        )}
      </section>
      )}

      {view === "report" && (
      <section className={sectionClass}>
        <p className="eyebrow">LAPORAN</p>
        <h2 className="font-display text-xl font-semibold">Penggunaan voucher</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <div className={panel}><p className="text-xs uppercase tracking-[.16em] text-fg/45">Total dipakai</p><p className="mt-3 font-display text-3xl font-semibold">{report?.summary.totalRedemptions ?? 0}</p></div>
          <div className={panel}><p className="text-xs uppercase tracking-[.16em] text-fg/45">Diskon diberikan</p><p className="mt-3 font-display text-3xl font-semibold">{money(report?.summary.totalDiscountGiven ?? 0)}</p></div>
          <div className={panel}><p className="text-xs uppercase tracking-[.16em] text-fg/45">Revenue setelah diskon</p><p className="mt-3 font-display text-3xl font-semibold text-accent">{money(report?.summary.totalRevenueAfterDiscount ?? 0)}</p></div>
        </div>
        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-fg/45"><tr><th className="p-3">Waktu</th><th className="p-3">Kode</th><th className="p-3">Kategori</th><th className="p-3">Booth</th><th className="p-3">Tujuan</th><th className="p-3">Diskon</th><th className="p-3">Dibayar</th></tr></thead>
            <tbody>
              {(report?.items ?? []).map((item) => (
                <tr key={item.id} className="border-t border-fg/10">
                  <td className="p-3 text-fg/60">{new Date(item.redeemedAt).toLocaleString("id-ID")}</td>
                  <td className="p-3 font-semibold text-accent">{item.code}</td>
                  <td className="p-3 text-fg/60">{item.voucherType === "staff" ? "Karyawan" : item.voucherType === "cash_code" || item.voucherType === "cash" ? "Cash" : "Pengunjung"}</td>
                  <td className="p-3 text-fg/60">{item.boothLabel ?? "-"}</td>
                  <td className="p-3">{item.redemptionPurpose === "additional_print" ? "Print tambahan" : "Sesi"}</td>
                  <td className="p-3">{money(Number(item.discountAmount))}</td>
                  <td className="p-3">{money(Number(item.finalAmount))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {reportLoading && <p className="py-6 text-center text-sm text-fg/40">Memuat…</p>}
          {!reportLoading && (report?.items.length ?? 0) === 0 && <p className="py-6 text-center text-sm text-fg/40">Belum ada voucher yang dipakai.</p>}
        </div>
        {report && report.total > REPORT_PAGE_SIZE && (
          <div className="mt-4 flex items-center justify-between text-sm text-fg/50">
            <button type="button" disabled={reportOffset === 0} onClick={() => loadReport(Math.max(0, reportOffset - REPORT_PAGE_SIZE))} className="rounded-lg border border-fg/15 px-3 py-1.5 disabled:opacity-30">← Sebelumnya</button>
            <span>{reportOffset + 1}–{Math.min(reportOffset + REPORT_PAGE_SIZE, report.total)} dari {report.total}</span>
            <button type="button" disabled={reportOffset + REPORT_PAGE_SIZE >= report.total} onClick={() => loadReport(reportOffset + REPORT_PAGE_SIZE)} className="rounded-lg border border-fg/15 px-3 py-1.5 disabled:opacity-30">Berikutnya →</button>
          </div>
        )}
      </section>
      )}

    </div>
  );
}
