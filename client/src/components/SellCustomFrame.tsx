import { useEffect, useRef, useState } from "react";
import PrintVoucherReceipt from "@/components/PrintVoucherReceipt";
import { ApiError } from "@/lib/api";
import { rupiah } from "@/lib/crmFormat";
import { customFrameApi, type CashierCatalog, type CashierOrder, type ManagedCustomFrame } from "@/lib/customFrameApi";
import { SALE_METHODS, orderBody, parseRupiah, saleProblem, saleTotal, type SaleForm } from "@/lib/customFrameSale";

const FIELD = "w-full rounded-xl border border-fg/15 bg-fg/5 px-3.5 py-2.5 text-sm text-fg outline-none focus:border-accent";
const PRIMARY = "rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-accent/20 disabled:cursor-not-allowed disabled:opacity-50";
const QUIET = "rounded-xl border border-fg/15 px-4 py-3 text-sm font-medium text-fg/70 hover:border-fg/40 disabled:opacity-50";

/** The customer has paid: record it in the Kasir and hand over a single-use voucher that starts a session with their frame. */
export default function SellCustomFrame({ frame, onClose }: { frame: ManagedCustomFrame; onClose: () => void }) {
  const framePrice = Number(frame.price ?? 0);
  const [catalog, setCatalog] = useState<CashierCatalog | null>(null);
  const [form, setForm] = useState<SaleForm>({ frameId: frame.id, packageId: "", method: "cash", cashReceived: "", customerName: frame.customerName ?? "", customerWhatsapp: "" });
  const [cashier, setCashier] = useState("");
  const [openingCash, setOpeningCash] = useState("0");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** No answer from the server: the sale may or may not have been recorded, so it must not simply be sent again. */
  const [unsure, setUnsure] = useState(false);
  const [order, setOrder] = useState<CashierOrder | null>(null);
  const [copied, setCopied] = useState(false);
  const sending = useRef(false);

  const load = () => customFrameApi.catalog()
    .then((result) => {
      if (!result) return;
      setCatalog(result);
      setForm((current) => (current.packageId || result.packages.length !== 1 ? current : { ...current, packageId: result.packages[0].id }));
    })
    .catch((err) => setError(err instanceof Error ? err.message : "Data kasir tidak bisa dibaca"));
  useEffect(() => { void load(); }, []);

  const set = <K extends keyof SaleForm>(key: K, value: SaleForm[K]) => setForm((current) => ({ ...current, [key]: value }));
  const chosen = catalog?.packages.find((item) => item.id === form.packageId);
  const total = saleTotal(chosen?.price ?? 0, framePrice);
  const problem = saleProblem(form, total);
  const change = form.method === "cash" && chosen ? parseRupiah(form.cashReceived) - total : 0;

  const openShift = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!cashier.trim()) return setError("Nama kasir wajib diisi");
    setBusy(true);
    setError(null);
    try {
      await customFrameApi.openShift(cashier.trim(), parseRupiah(openingCash));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Shift tidak bisa dibuka");
    } finally {
      setBusy(false);
    }
  };

  const sell = async (event: React.FormEvent) => {
    event.preventDefault();
    if (problem || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await customFrameApi.sell(orderBody(form));
      if (!result?.kioskVoucherCode) throw new ApiError(0, "Server tidak mengembalikan kode voucher");
      setOrder(result);
    } catch (err) {
      const answered = err instanceof ApiError && err.status >= 400 && err.status < 500;
      if (!answered) setUnsure(true);
      setError(err instanceof Error ? err.message : "Penjualan gagal");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!order?.kioskVoucherCode) return;
    try {
      await navigator.clipboard.writeText(order.kioskVoucherCode);
      setCopied(true);
    } catch {
      setError("Kode tidak bisa disalin otomatis. Salin manual dari layar.");
    }
  };

  return (
    <div className="fixed inset-0 z-[900] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={`Jual frame ${frame.name}`}>
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl border border-fg/10 bg-surface p-6 text-fg shadow-2xl">
        {order ? (
          <div className="text-center">
            <p className="text-sm font-semibold text-emerald-600">Pembayaran tercatat · {order.orderNumber}</p>
            <p className="mt-4 text-xs uppercase tracking-[.18em] text-fg/50">Kode voucher</p>
            <p className="mt-1 select-all font-mono text-3xl font-bold tracking-wider">{order.kioskVoucherCode}</p>
            <p className="mt-3 text-sm text-fg/65">Total {rupiah(order.total)}{order.changeGiven ? ` · kembalian ${rupiah(order.changeGiven)}` : ""}</p>
            <p className="mt-3 text-xs leading-relaxed text-fg/55">Berikan kode ini ke pelanggan. Di kiosk, masukkan di layar pembayaran: sesi langsung memakai frame “{frame.name}”. Kode hanya bisa dipakai satu kali.</p>
            <PrintVoucherReceipt order={order} shop={{ cashierName: catalog?.shift?.cashierName ?? "", header: catalog?.settings?.receiptHeader ?? "", footer: catalog?.settings?.receiptFooter ?? "", frameName: frame.name }} />
            {error && <p role="alert" className="mt-3 text-sm text-red-500">{error}</p>}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => void copy()} className={PRIMARY}>{copied ? "Tersalin" : "Salin kode"}</button>
              <button type="button" onClick={onClose} className={QUIET}>Selesai</button>
            </div>
          </div>
        ) : (
          <>
            <h2 className="font-display text-xl font-bold">Jual &amp; buat voucher</h2>
            <p className="mt-1 text-sm text-fg/60">{frame.name}{frame.customerName ? ` · ${frame.customerName}` : ""} · frame {rupiah(framePrice)}</p>

            {!catalog && !error && <p className="mt-5 text-sm text-fg/55">Membaca data kasir…</p>}

            {catalog && !catalog.shift && (
              <form onSubmit={openShift} className="mt-5 space-y-3">
                <p className="rounded-xl bg-amber-500/10 px-3.5 py-3 text-sm text-fg/75">Belum ada shift kasir yang berjalan. Buka shift dulu supaya uangnya masuk ke pembukuan.</p>
                <label className="block text-xs font-medium text-fg/60">Nama kasir<input autoFocus value={cashier} maxLength={60} onChange={(e) => setCashier(e.target.value)} className={`mt-1.5 ${FIELD}`} /></label>
                <label className="block text-xs font-medium text-fg/60">Modal awal di laci (Rp)<input inputMode="numeric" value={openingCash} onChange={(e) => setOpeningCash(e.target.value)} className={`mt-1.5 ${FIELD}`} /></label>
                {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
                <div className="grid grid-cols-2 gap-2"><button type="submit" disabled={busy} className={PRIMARY}>{busy ? "Membuka…" : "Buka shift"}</button><button type="button" onClick={onClose} className={QUIET}>Batal</button></div>
              </form>
            )}

            {catalog?.shift && (
              <form onSubmit={sell} className="mt-5 space-y-3">
                <p className="text-xs text-fg/50">Shift berjalan: {catalog.shift.cashierName}</p>
                <label className="block text-xs font-medium text-fg/60">Paket foto
                  <select value={form.packageId} onChange={(e) => set("packageId", e.target.value)} className={`mt-1.5 ${FIELD}`}>
                    <option value="">Pilih paket…</option>
                    {catalog.packages.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.photoCount} foto · {rupiah(item.price)}</option>)}
                  </select>
                </label>
                {catalog.packages.length === 0 && <p className="text-sm text-red-500">Belum ada paket foto aktif. Buat dulu di Finance → Paket Foto.</p>}
                <fieldset>
                  <legend className="text-xs font-medium text-fg/60">Dibayar dengan</legend>
                  <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                    {SALE_METHODS.map((method) => <button key={method.id} type="button" aria-pressed={form.method === method.id} onClick={() => set("method", method.id)} className={`rounded-xl border px-2 py-2 text-xs font-semibold ${form.method === method.id ? "border-accent bg-accent text-white" : "border-fg/15 text-fg/65"}`}>{method.label}</button>)}
                  </div>
                </fieldset>
                {form.method === "cash" && <label className="block text-xs font-medium text-fg/60">Uang diterima (Rp)<input inputMode="numeric" value={form.cashReceived} onChange={(e) => set("cashReceived", e.target.value)} className={`mt-1.5 ${FIELD}`} /></label>}
                <div className="grid grid-cols-2 gap-2">
                  <label className="block text-xs font-medium text-fg/60">Nama pelanggan<input value={form.customerName} maxLength={100} onChange={(e) => set("customerName", e.target.value)} className={`mt-1.5 ${FIELD}`} /></label>
                  <label className="block text-xs font-medium text-fg/60">WhatsApp (opsional)<input inputMode="tel" value={form.customerWhatsapp} maxLength={20} onChange={(e) => set("customerWhatsapp", e.target.value)} className={`mt-1.5 ${FIELD}`} /></label>
                </div>
                <div className="rounded-2xl bg-fg/[0.05] px-4 py-3">
                  <div className="flex justify-between text-sm text-fg/65"><span>Paket</span><span>{chosen ? rupiah(chosen.price) : "—"}</span></div>
                  <div className="flex justify-between text-sm text-fg/65"><span>Frame custom</span><span>{rupiah(framePrice)}</span></div>
                  <div className="mt-1.5 flex justify-between border-t border-fg/10 pt-1.5 text-base font-bold"><span>Total</span><span>{chosen ? rupiah(total) : "—"}</span></div>
                  {change > 0 && <div className="flex justify-between text-sm text-fg/65"><span>Kembalian</span><span>{rupiah(change)}</span></div>}
                </div>
                <p className="text-xs leading-relaxed text-fg/50">Tekan tombol di bawah hanya setelah uangnya benar-benar diterima. Penjualan ini masuk ke pembukuan Kasir.</p>
                {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
                {unsure && <p role="alert" className="rounded-xl bg-amber-500/15 px-3.5 py-3 text-sm text-fg">Tidak ada kepastian dari server, jadi penjualan ini mungkin sudah tercatat. Cek dulu riwayat Kasir di portal web sebelum mengulang, supaya tidak tercatat dua kali.</p>}
                <div className="grid grid-cols-2 gap-2">
                  <button type="submit" disabled={busy || unsure || Boolean(problem)} title={problem ?? undefined} className={PRIMARY}>{busy ? "Mencatat…" : "Sudah dibayar, buat voucher"}</button>
                  <button type="button" onClick={onClose} disabled={busy} className={QUIET}>{unsure ? "Tutup" : "Batal"}</button>
                </div>
              </form>
            )}
            {!catalog && error && <><p role="alert" className="mt-5 text-sm text-red-500">{error}</p><button type="button" onClick={onClose} className={`mt-3 w-full ${QUIET}`}>Tutup</button></>}
          </>
        )}
      </div>
    </div>
  );
}
