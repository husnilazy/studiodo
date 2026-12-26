import { useCallback, useEffect, useState } from "react";
import Select from "@/components/Select";
import Spinner from "@/components/Spinner";
import { inputClass, panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import { useBoothConfig } from "@/lib/boothConfigStore";
import type { FinanceApi, PosCatalog, PosOrder, PosShift } from "@/lib/financeApi";
import TransactionHistory from "@/components/finance/TransactionHistory";
import { Badge, ErrorNote, Modal, boothName, chip, dateTime, ghostButton, methodLabel, primaryButton, rupiah, wibToday } from "@/components/finance/shared";
import SellScreen from "./SellScreen";
import QueuePanel from "./QueuePanel";
import CrewSettings from "./CrewSettings";
import { printReceipt } from "./receipt";
import ReceiptPrinterSelect from "./ReceiptPrinterSelect";

const DRAWER_KEY = "studiodo-cashier-drawer";
const CASHIER_NAME_KEY = "studiodo-cashier-name";
const digits = (v: string) => Number(v.replace(/\D/g, "")) || 0;

function OpenShift({ api, role, boothId, onDone }: { api: FinanceApi; role: "owner" | "crew"; boothId: string | null; onDone: () => void }) {
  const [name, setName] = useState(() => localStorage.getItem(CASHIER_NAME_KEY) ?? "");
  const [cash, setCash] = useState("");
  const [saving, setSaving] = useState(false);
  const open = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try { await api.openShift({ boothId, cashierName: name, openingCash: digits(cash) }); if (name.trim()) localStorage.setItem(CASHIER_NAME_KEY, name.trim()); onDone(); }
    catch (err) { pushToast({ type: "error", title: "Shift gagal dibuka", sub: err instanceof Error ? err.message : undefined }); }
    finally { setSaving(false); }
  };
  return (
    <form onSubmit={open} className={`${panel} mx-auto w-full max-w-[460px] space-y-3`}>
      <h3 className="font-display text-xl font-semibold">Buka shift dulu</h3>
      <p className="text-sm text-fg/55">Hitung uang modal di laci kas, lalu buka shift. Semua penjualan tercatat atas shift ini.</p>
      {role === "owner" && <label className="block text-sm text-fg/60">Nama kasir<input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} /></label>}
      <label className="block text-sm text-fg/60">Uang modal di laci (Rp)<input className={inputClass} inputMode="numeric" placeholder="0" value={cash} onChange={(e) => setCash(e.target.value.replace(/\D/g, ""))} /></label>
      <button type="submit" className={`${primaryButton} w-full`} disabled={saving || (role === "owner" && !name.trim())}>{saving && <Spinner size="sm" />}Buka shift</button>
    </form>
  );
}

function ShiftPanel({ api, shift, boothId, onChanged }: { api: FinanceApi; shift: PosShift; boothId: string | null; onChanged: () => void }) {
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const difference = digits(counted) - shift.expectedCash;
  const close = async () => {
    if (!window.confirm(`Tutup shift ${shift.cashierName}? Uang di laci yang kamu hitung: ${rupiah(digits(counted))}.`)) return;
    setSaving(true);
    try { await api.closeShift({ boothId, countedCash: digits(counted), note }); pushToast({ type: "success", title: "Shift ditutup" }); onChanged(); }
    catch (err) { pushToast({ type: "error", title: "Shift gagal ditutup", sub: err instanceof Error ? err.message : undefined }); }
    finally { setSaving(false); }
  };
  const rows: [string, number][] = [
    ["Modal awal", shift.openingCash], ["Penjualan cash", shift.salesByMethod.cash ?? 0], ["Cash sesi offline (dikonfirmasi)", shift.offlineCash ?? 0], ["Refund cash", -shift.cashRefunds],
    ["Penjualan QRIS (kasir)", shift.salesByMethod.qris ?? 0], ["Penjualan transfer", shift.salesByMethod.transfer ?? 0], ["Penjualan lainnya", shift.salesByMethod.other ?? 0],
  ];
  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      <section className={panel}>
        <h3 className="font-display text-lg font-semibold">Shift {shift.cashierName}</h3>
        <p className="text-xs text-fg/45">Dibuka {dateTime(shift.openedAt)} · {shift.orderCount} transaksi</p>
        <dl className="mt-3 space-y-1.5 text-sm">
          {rows.map(([label, value]) => <div key={label} className="flex justify-between border-b border-fg/5 pb-1"><dt className="text-fg/55">{label}</dt><dd className="font-medium">{rupiah(value)}</dd></div>)}
        </dl>
        <div className="mt-3 flex items-baseline justify-between"><span className="font-semibold">Uang cash seharusnya di laci</span><span className="font-display text-2xl font-semibold">{rupiah(shift.expectedCash)}</span></div>
      </section>
      <section className={`${panel} space-y-3`}>
        <h3 className="font-display text-lg font-semibold">Tutup shift</h3>
        <label className="block text-sm text-fg/60">Uang yang dihitung di laci (Rp)<input className={inputClass} inputMode="numeric" value={counted} onChange={(e) => setCounted(e.target.value.replace(/\D/g, ""))} /></label>
        {counted !== "" && <p className={`text-sm font-medium ${difference === 0 ? "text-emerald-600" : "text-red-500"}`}>{difference === 0 ? "Pas, tidak ada selisih." : difference > 0 ? `Lebih ${rupiah(difference)}` : `Kurang ${rupiah(-difference)}`}</p>}
        <label className="block text-sm text-fg/60">Catatan (opsional)<input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <button type="button" className={primaryButton} disabled={saving || counted === ""} onClick={close}>{saving && <Spinner size="sm" />}Tutup shift</button>
      </section>
    </div>
  );
}

function OrderModal({ api, id, catalog, onClose, onChanged }: { api: FinanceApi; id: string; catalog: PosCatalog; onClose: () => void; onChanged: () => void }) {
  const config = useBoothConfig((s) => s.config);
  const [order, setOrder] = useState<Awaited<ReturnType<FinanceApi["order"]>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refunding, setRefunding] = useState(false);
  const [qty, setQty] = useState<Record<number, number>>({});
  const [reason, setReason] = useState("");
  const [pin, setPin] = useState("");
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => { api.order(id).then(setOrder).catch((e: Error) => setError(e.message)); }, [api, id]);
  useEffect(load, [load]);
  const lines = Object.entries(qty).filter(([, n]) => n > 0).map(([index, n]) => ({ index: Number(index), qty: n }));

  const refund = async () => {
    if (!window.confirm("Proses refund ini? Uang harus benar-benar dikembalikan ke pelanggan.")) return;
    setSaving(true);
    try {
      const r = await api.refund(id, { items: lines, reason, pin });
      pushToast({ type: "success", title: `Refund ${rupiah(r.amount)} tercatat`, sub: r.voucher === "deactivated" ? "Kode booth ikut dinonaktifkan." : r.voucher === "already_used" ? "Kode booth sudah terlanjur dipakai." : undefined });
      setRefunding(false); setQty({}); setReason(""); setPin("");
      load(); onChanged();
    } catch (e) { pushToast({ type: "error", title: "Refund gagal", sub: e instanceof Error ? e.message : undefined }); }
    finally { setSaving(false); }
  };

  return (
    <Modal title={order?.orderNumber ?? "Transaksi"} onClose={onClose}>
      {error && <ErrorNote message={error} />}
      {!order && !error && <div className="flex justify-center py-8"><Spinner /></div>}
      {order && (
        <div className="space-y-3 text-sm">
          <p className="text-fg/55">{dateTime(order.createdAt)} · {order.cashierName ?? "-"} · {methodLabel(order.paymentMethod)}</p>
          <ul className="space-y-1.5">
            {order.items.map((item, i) => (
              <li key={i} className="flex items-center justify-between gap-3">
                <span className="min-w-0 flex-1">{item.qty}× {item.name}</span>
                {refunding && <input type="number" min={0} max={item.qty} aria-label={`Jumlah refund ${item.name}`} className={`${inputClass} !mt-0 !w-20`} value={qty[i] ?? 0} onChange={(e) => setQty({ ...qty, [i]: Math.max(0, Math.min(item.qty, Number(e.target.value) || 0)) })} />}
                <span>{rupiah(item.qty * item.unitPrice)}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-between border-t border-fg/10 pt-2 text-base font-semibold"><span>Total{order.discount ? ` (diskon ${rupiah(order.discount)})` : ""}</span><span>{rupiah(order.total)}</span></div>
          {order.kioskVoucherCode && <p>Kode booth: <span className="font-mono font-semibold">{order.kioskVoucherCode}</span></p>}
          {order.refunds.map((r) => <p key={r.id} className="text-red-500">Refund {rupiah(r.amount)} · {dateTime(r.createdAt)} · {r.reason}</p>)}
          {refunding ? (
            <div className="space-y-2 rounded-2xl border border-red-400/30 p-3">
              <p className="text-fg/60">Isi jumlah yang di-refund pada tiap item di atas.</p>
              <label className="block text-fg/60">Alasan<input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
              {catalog.settings.hasPin && <label className="block text-fg/60">PIN supervisor<input className={inputClass} type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} /></label>}
              <div className="flex gap-2">
                <button type="button" className={primaryButton} disabled={saving || !lines.length || !reason.trim()} onClick={refund}>{saving && <Spinner size="sm" />}Proses refund</button>
                <button type="button" className={ghostButton} onClick={() => setRefunding(false)}>Batal</button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2 pt-1">
              <button type="button" className={ghostButton} onClick={async () => { const r = await printReceipt(order, catalog.settings, config.brandName, config.printerName); if (!r.ok) pushToast({ type: "error", title: "Struk gagal dicetak", sub: r.error }); }}>Cetak struk</button>
              {order.status !== "refunded" && (catalog.me.role === "owner" || catalog.settings.hasPin) && <button type="button" className={ghostButton} onClick={() => setRefunding(true)}>Refund</button>}
              {catalog.me.role === "crew" && !catalog.settings.hasPin && <p className="text-xs text-fg/45">Refund belum bisa: pemilik belum mengatur PIN supervisor.</p>}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function TodayOrders({ api, catalog, boothId, version, onChanged }: { api: FinanceApi; catalog: PosCatalog; boothId: string | null; version: number; onChanged: () => void }) {
  const [orders, setOrders] = useState<PosOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    api.orders({ from: wibToday(), to: wibToday(), limit: 500 }).then((r) => setOrders(r.filter((o) => (o.boothId ?? null) === boothId))).catch((e: Error) => setError(e.message));
  }, [api, boothId]);
  useEffect(load, [load, version]);
  return (
    <section className={panel}>
      <h3 className="font-display text-lg font-semibold">Penjualan hari ini di laci kas ini</h3>
      {error && <div className="mt-2"><ErrorNote message={error} onRetry={load} /></div>}
      <ul className="mt-2 divide-y divide-fg/10">
        {orders?.map((o) => (
          <li key={o.id}>
            <button type="button" onClick={() => setOpen(o.id)} className="flex w-full flex-wrap items-center justify-between gap-2 py-3 text-left text-sm hover:text-accent">
              <span><span className="font-medium">{o.orderNumber}</span> <span className="text-fg/45">· {new Date(o.createdAt).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })} · {methodLabel(o.paymentMethod)}{o.customerName ? ` · ${o.customerName}` : ""}</span><span className="block text-xs text-fg/55">{o.items.map((i) => (i.qty > 1 ? `${i.qty}× ${i.name}` : i.name)).join(" + ")}</span></span>
              <span className="flex items-center gap-2">{o.status !== "paid" && <Badge tone="bad">{o.status === "refunded" ? "Refund" : "Refund sebagian"}</Badge>}<span className="font-semibold">{rupiah(o.total)}</span></span>
            </button>
          </li>
        ))}
        {orders?.length === 0 && <li className="py-6 text-center text-sm text-fg/40">Belum ada penjualan hari ini.</li>}
      </ul>
      {open && <OrderModal api={api} id={open} catalog={catalog} onClose={() => setOpen(null)} onChanged={() => { load(); onChanged(); }} />}
    </section>
  );
}

type Tab = "sell" | "queue" | "shift" | "history" | "crew";

export default function CashierPanel({ api, role }: { api: FinanceApi; role: "owner" | "crew" }) {
  const [drawer, setDrawer] = useState<string | null>(() => (role === "owner" ? localStorage.getItem(DRAWER_KEY) : null));
  const [catalog, setCatalog] = useState<PosCatalog | null>(null);
  const [shift, setShift] = useState<PosShift | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("sell");
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    setError(null);
    try {
      const next = await api.catalog(drawer);
      const current = await api.currentShift(next.boothId);
      setCatalog(next);
      setShift(current);
    } catch (e) {
      // A remembered booth that no longer exists: fall back to the shared drawer.
      if (drawer && (e as { status?: number }).status === 404) { localStorage.removeItem(DRAWER_KEY); setDrawer(null); return; }
      setError(e instanceof Error ? e.message : "Kasir gagal dimuat");
    }
  }, [api, drawer]);
  useEffect(() => { void load(); }, [load, version]);

  const chooseDrawer = (value: string) => {
    if (value) localStorage.setItem(DRAWER_KEY, value); else localStorage.removeItem(DRAWER_KEY);
    setCatalog(null); setShift(null); setDrawer(value || null);
  };
  const refresh = () => setVersion((v) => v + 1);

  if (error) return <ErrorNote message={error} onRetry={load} />;
  if (!catalog) return <div className="flex justify-center py-16"><Spinner /></div>;
  const boothId = catalog.boothId;
  const tabs: { id: Tab; label: string }[] = [
    { id: "sell", label: "Jual" }, { id: "queue", label: "Antrean" }, { id: "shift", label: "Shift & penjualan" },
    ...(role === "crew" ? [{ id: "history" as Tab, label: "Riwayat booth" }] : [{ id: "crew" as Tab, label: "Crew & PIN" }]),
  ];
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <nav className="flex gap-1 overflow-x-auto rounded-full border border-fg/10 bg-fg/[0.05] p-1" aria-label="Menu kasir">
          {tabs.map((t) => <button key={t.id} type="button" className={chip(tab === t.id)} onClick={() => setTab(t.id)}>{t.label}</button>)}
        </nav>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <ReceiptPrinterSelect />
          {shift ? <Badge tone="ok">Shift {shift.cashierName}</Badge> : <Badge tone="mute">Belum ada shift</Badge>}
          <span className="text-fg/50">Laci kas</span>
          {role === "owner" ? (
            <Select className={`${inputClass} !mt-0 !w-52`} value={drawer ?? ""} onChange={(e) => chooseDrawer(e.target.value)}>
              <option value="">Kasir pusat (semua booth)</option>
              {catalog.booths.map((b) => <option key={b.id} value={b.id}>{boothName(b)}</option>)}
            </Select>
          ) : <span className="font-semibold">{catalog.booths[0] ? boothName(catalog.booths[0]) : "-"}</span>}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
        {tab === "sell" && (shift ? <SellScreen key={boothId ?? "shared"} api={api} catalog={catalog} boothId={boothId} onSold={refresh} /> : <OpenShift api={api} role={role} boothId={boothId} onDone={refresh} />)}
        {tab === "queue" && <QueuePanel key={boothId ?? "shared"} api={api} role={role} booths={catalog.booths} drawerBoothId={boothId} />}
        {tab === "shift" && (
          <div className="space-y-3">
            {shift ? <ShiftPanel api={api} shift={shift} boothId={boothId} onChanged={refresh} /> : <OpenShift api={api} role={role} boothId={boothId} onDone={refresh} />}
            <TodayOrders api={api} catalog={catalog} boothId={boothId} version={version} onChanged={refresh} />
          </div>
        )}
        {tab === "history" && role === "crew" && <TransactionHistory api={api} role="crew" />}
        {tab === "crew" && role === "owner" && <CrewSettings api={api} booths={catalog.booths} hasPin={catalog.settings.hasPin} onPinSaved={refresh} />}
      </div>
    </div>
  );
}
