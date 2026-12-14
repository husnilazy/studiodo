import { useState } from "react";
import Spinner from "@/components/Spinner";
import { inputClass, panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import { useBoothConfig } from "@/lib/boothConfigStore";
import type { FinanceApi, PosCatalog, PosItem, PosOrder } from "@/lib/financeApi";
import { Modal, chip, ghostButton, primaryButton, rupiah } from "@/components/finance/shared";
import BoothScopePicker, { scopeReady, type BoothScopeValue } from "./BoothScopePicker";
import { printReceipt } from "./receipt";
import { readReceiptPrinter } from "@/lib/receiptPrinter";

type CartLine = PosItem & { key: string };
const METHODS = [{ id: "cash", label: "Cash" }, { id: "qris", label: "QRIS" }, { id: "transfer", label: "Transfer" }, { id: "other", label: "Lainnya" }];
const digits = (v: string) => Number(v.replace(/\D/g, "")) || 0;
const AUTO_PRINT_KEY = "studiodo-receipt-auto";

function ItemButton({ name, note, price, onClick }: { name: string; note?: string; price: number; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-[84px] flex-col justify-between rounded-2xl border border-fg/10 bg-surface p-3 text-left shadow-glass transition hover:border-accent hover:bg-accent/[0.06] active:scale-[0.99]">
      <span><span className="block text-sm font-semibold leading-snug">{name}</span>{note && <span className="block text-xs text-fg/45">{note}</span>}</span>
      <span className="mt-1 font-display text-base font-semibold text-accent">{rupiah(price)}</span>
    </button>
  );
}

export default function SellScreen({ api, catalog, boothId, onSold }: { api: FinanceApi; catalog: PosCatalog; boothId: string | null; onSold: () => void }) {
  const config = useBoothConfig((s) => s.config);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [quick, setQuick] = useState("");
  const [discount, setDiscount] = useState("");
  const [method, setMethod] = useState("cash");
  const [received, setReceived] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerWhatsapp, setCustomerWhatsapp] = useState("");
  const [scope, setScope] = useState<BoothScopeValue>({ boothScope: "all", boothIds: [] });
  const [saving, setSaving] = useState(false);
  const [sold, setSold] = useState<PosOrder | null>(null);
  const [makeTicket, setMakeTicket] = useState(false);
  const [ticketLabel, setTicketLabel] = useState<string | null>(null);
  // Automatic printing is on by default only once a receipt printer is chosen, so it never uses up photo paper by surprise.
  const [autoPrint, setAutoPrint] = useState(() => (localStorage.getItem(AUTO_PRINT_KEY) ?? (readReceiptPrinter() ? "1" : "0")) === "1");
  const desktop = Boolean(window.studiodo?.printImage);

  const add = (line: Omit<CartLine, "qty">) => setCart((c) => {
    const same = c.find((x) => x.key === line.key);
    if (same && line.type !== "frame" && line.type !== "credit") return c.map((x) => (x.key === line.key ? { ...x, qty: Math.min(99, x.qty + 1) } : x));
    return same ? c : [...c, { ...line, qty: 1 }];
  });
  const change = (key: string, by: number) => setCart((c) => c.flatMap((x) => (x.key !== key ? [x] : x.qty + by < 1 ? [] : [{ ...x, qty: Math.min(99, x.qty + by) }])));
  const addQuick = () => {
    const amount = digits(quick);
    if (!amount) return;
    add({ key: `credit:${Date.now()}`, type: "credit", name: "Invoice cash (bayar di booth)", unitPrice: amount });
    setQuick("");
  };

  const subtotal = cart.reduce((s, x) => s + x.qty * x.unitPrice, 0);
  const off = Math.min(subtotal, digits(discount));
  const total = subtotal - off;
  // Left empty means the exact amount was handed over: the common case needs no typing.
  const paid = received === "" ? total : digits(received);
  const needsCode = cart.some((x) => x.type === "package" || x.type === "print" || x.type === "credit" || x.type === "frame");
  // A booth drawer's codes work on that booth; only the shared drawer asks (the server applies the same default).
  const askScope = catalog.me.role === "owner" && !boothId && needsCode;
  const hasFrame = cart.some((x) => x.type === "frame");
  const needsPackage = hasFrame && !cart.some((x) => x.type === "package");
  const ready = cart.length > 0 && !needsPackage && (method !== "cash" || paid >= total) && (!askScope || scopeReady(scope));

  const submit = async () => {
    setSaving(true);
    try {
      // The queue number is a convenience: if it fails the sale still goes through.
      const ticket = makeTicket && needsCode ? await api.addTicket({ customerName, customerWhatsapp }).catch(() => null) : null;
      if (makeTicket && needsCode && !ticket) pushToast({ type: "error", title: "Nomor antrean gagal dibuat", sub: "Tambahkan manual di tab Antrean." });
      const order = await api.createOrder({
        queueTicketId: ticket?.id,
        boothId, items: cart.map(({ key: _key, ...line }) => line), discount: off, paymentMethod: method,
        cashReceived: method === "cash" ? paid : undefined, customerName, customerWhatsapp, ...(askScope ? scope : {}),
      });
      setSold(order);
      if (desktop && autoPrint) void print(order);
      setTicketLabel(ticket?.label ?? null);
      setCart([]); setDiscount(""); setReceived(""); setCustomerName(""); setCustomerWhatsapp(""); setMethod("cash");
      onSold();
    } catch (e) {
      pushToast({ type: "error", title: "Transaksi gagal disimpan", sub: e instanceof Error ? e.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  const print = async (order: PosOrder) => {
    const result = await printReceipt(order, catalog.settings, config.brandName, config.printerName);
    if (!result.ok) pushToast({ type: "error", title: "Struk gagal dicetak", sub: result.error });
  };

  const prints = catalog.packages.flatMap((p) => p.prints);
  return (
    <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-3">
        <section className={panel}>
          <h3 className="font-display text-lg font-semibold">Invoice cash cepat</h3>
          <p className="text-xs text-fg/45">Terima uang berapa pun, pelanggan mendapat kode sekali pakai untuk bayar di booth.</p>
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); addQuick(); }}>
            <input className={`${inputClass} !mt-0 min-w-[160px] flex-1`} inputMode="numeric" placeholder="Nominal, mis. 30000" aria-label="Nominal invoice cash" value={quick} onChange={(e) => setQuick(e.target.value.replace(/\D/g, ""))} />
            <button type="submit" className={primaryButton} disabled={!digits(quick)}>Tambah {digits(quick) ? rupiah(digits(quick)) : ""}</button>
          </form>
        </section>

        <section>
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[.16em] text-fg/45">Paket foto</h3>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
            {catalog.packages.map((p) => <ItemButton key={p.id} name={p.name} note={`${p.photoCount} foto`} price={p.price} onClick={() => add({ key: p.id, type: "package", refId: p.id, name: p.name, unitPrice: p.price })} />)}
          </div>
          {catalog.packages.length === 0 && <p className="text-sm text-fg/45">Belum ada paket aktif di booth ini.</p>}
        </section>

        {(catalog.extraPrint || prints.length > 0) && (
          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[.16em] text-fg/45">Cetak tambahan</h3>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
              {catalog.extraPrint && <ItemButton name={catalog.extraPrint.name} note="per lembar" price={catalog.extraPrint.price} onClick={() => add({ key: catalog.extraPrint!.key, type: "print", refId: catalog.extraPrint!.key, name: catalog.extraPrint!.name, unitPrice: catalog.extraPrint!.price })} />}
              {prints.map((p) => <ItemButton key={p.key} name={p.name} price={p.price} onClick={() => add({ key: p.key, type: "print", refId: p.key, name: p.name, unitPrice: p.price })} />)}
            </div>
          </section>
        )}

        {(catalog.customFrames?.length ?? 0) > 0 && (
          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[.16em] text-fg/45">Frame custom (harus bersama paket foto)</h3>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
              {catalog.customFrames.map((f) => <ItemButton key={f.id} name={f.name} note={f.customerName ? `Untuk ${f.customerName}` : "Frame custom"} price={f.price} onClick={() => {
                if (cart.some((x) => x.type === "frame" && x.refId !== f.id)) return pushToast({ type: "error", title: "Satu transaksi hanya untuk satu frame custom" });
                add({ key: `frame:${f.id}`, type: "frame", refId: f.id, name: `Frame custom · ${f.name}`, unitPrice: f.price });
              }} />)}
            </div>
          </section>
        )}

        {catalog.products.length > 0 && (
          <section>
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[.16em] text-fg/45">Produk lain</h3>
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
              {catalog.products.map((p) => <ItemButton key={p.id} name={p.name} price={p.price} onClick={() => add({ key: p.id, type: "product", refId: p.id, name: p.name, unitPrice: p.price })} />)}
            </div>
          </section>
        )}
      </div>

      <section className={`${panel} lg:sticky lg:top-0`}>
        <h3 className="font-display text-lg font-semibold">Pesanan</h3>
        {cart.length === 0 && <p className="mt-2 text-sm text-fg/45">Ketuk paket atau produk untuk menambahkan.</p>}
        <ul className="mt-2 space-y-2">
          {cart.map((x) => (
            <li key={x.key} className="flex items-center gap-2 text-sm">
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" aria-label={`Kurangi ${x.name}`} onClick={() => change(x.key, -1)} className="h-8 w-8 rounded-lg border border-fg/15">−</button>
                <span className="w-6 text-center font-semibold">{x.qty}</span>
                <button type="button" aria-label={`Tambah ${x.name}`} disabled={x.type === "credit" || x.type === "frame"} onClick={() => change(x.key, 1)} className="h-8 w-8 rounded-lg border border-fg/15 disabled:opacity-30">+</button>
              </div>
              <span className="min-w-0 flex-1 leading-snug">{x.name}</span>
              <span className="font-semibold">{rupiah(x.qty * x.unitPrice)}</span>
            </li>
          ))}
        </ul>

        <div className="mt-3 space-y-3 border-t border-fg/10 pt-3">
          <label className="block text-sm text-fg/60">Diskon (Rp)<input className={inputClass} inputMode="numeric" placeholder="0" value={discount} onChange={(e) => setDiscount(e.target.value.replace(/\D/g, ""))} /></label>
          <div className="flex items-baseline justify-between"><span className="text-sm text-fg/60">Total</span><span className="font-display text-3xl font-semibold">{rupiah(total)}</span></div>
          <div className="flex flex-wrap gap-1 rounded-2xl border border-fg/10 bg-fg/[0.05] p-1">
            {METHODS.map((m) => <button key={m.id} type="button" aria-pressed={method === m.id} className={`${chip(method === m.id)} flex-1`} onClick={() => setMethod(m.id)}>{m.label}</button>)}
          </div>
          {method === "cash" && (
            <div>
              <label className="block text-sm text-fg/60">Uang diterima<input className={inputClass} inputMode="numeric" placeholder={total ? `Uang pas (${rupiah(total)})` : "0"} value={received} onChange={(e) => setReceived(e.target.value.replace(/\D/g, ""))} /></label>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="rounded-full border border-fg/15 px-3 py-1 text-xs" onClick={() => setReceived(String(total))}>Uang pas</button>
                {[20000, 50000, 100000].filter((v) => v > total).map((v) => <button key={v} type="button" className="rounded-full border border-fg/15 px-3 py-1 text-xs" onClick={() => setReceived(String(v))}>{rupiah(v)}</button>)}
              </div>
              {cart.length > 0 && <p className={`mt-2 text-sm ${paid >= total ? "text-fg/60" : "text-amber-600"}`}>{paid >= total ? `Kembalian ${rupiah(paid - total)}` : `Kurang ${rupiah(total - paid)}`}</p>}
            </div>
          )}
          {method === "qris" && <p className="text-xs text-fg/45">Untuk QRIS yang dibayar langsung ke kasir. Pastikan notifikasi uang masuk sudah ada sebelum menyimpan.</p>}
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-sm text-fg/60">Nama (opsional)<input className={inputClass} value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></label>
            <label className="block text-sm text-fg/60">WhatsApp<input className={inputClass} inputMode="tel" value={customerWhatsapp} onChange={(e) => setCustomerWhatsapp(e.target.value)} /></label>
          </div>
          {needsCode && <label className="flex items-center gap-2 text-sm text-fg/60"><input type="checkbox" checked={makeTicket} onChange={(e) => setMakeTicket(e.target.checked)} />Buat nomor antrean</label>}
          {needsPackage && <p role="alert" className="text-sm text-amber-600">Frame custom harus dibeli bersama paket foto. Tambahkan paketnya dulu.</p>}
          {desktop && <label className="flex items-center gap-2 text-sm text-fg/60"><input type="checkbox" checked={autoPrint} onChange={(e) => { setAutoPrint(e.target.checked); localStorage.setItem(AUTO_PRINT_KEY, e.target.checked ? "1" : "0"); }} />Cetak struk otomatis</label>}
          {askScope && <BoothScopePicker booths={catalog.booths} value={scope} onChange={setScope} label="Kode booth berlaku di" />}
          <button type="button" className={`${primaryButton} w-full !py-3 !text-base`} disabled={!ready || saving} onClick={submit}>{saving && <Spinner size="sm" />}{saving ? "Menyimpan…" : `Terima ${rupiah(total)}`}</button>
        </div>
      </section>

      {sold && (
        <Modal title="Pembayaran tersimpan" onClose={() => setSold(null)}>
          <div className="text-center">
            <p className="text-sm text-fg/55">{sold.orderNumber}</p>
            <p className="mt-1 font-display text-3xl font-semibold">{rupiah(sold.total)}</p>
            {sold.changeGiven ? <p className="mt-1 text-lg">Kembalian <span className="font-semibold">{rupiah(sold.changeGiven)}</span></p> : null}
            {sold.kioskVoucherCode && (
              <div className="mt-4 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                <p className="text-xs text-fg/55">Kode untuk dimasukkan di layar bayar booth</p>
                <p className="mt-1 font-mono text-3xl font-bold tracking-[0.12em] text-emerald-600">{sold.kioskVoucherCode}</p>
                {sold.items.some((i) => i.type === "frame") && <p className="mt-1 text-xs text-fg/55">Kode ini membuka frame custom pelanggan; sesinya langsung memakai frame itu.</p>}
              </div>
            )}
            {ticketLabel && <p className="mt-3 text-sm">Nomor antrean <span className="ml-1 font-display text-2xl font-semibold">{ticketLabel}</span></p>}
            <div className="mt-5 flex justify-center gap-2">
              <button type="button" className={ghostButton} onClick={() => print(sold)}>Cetak struk</button>
              <button type="button" className={primaryButton} onClick={() => setSold(null)}>Transaksi baru</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
