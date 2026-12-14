import { useEffect, useState, type ReactNode } from "react";
import Spinner from "@/components/Spinner";
import { pushToast } from "@/lib/toastStore";
import type { DokuStatus, FinanceApi, PosOrder, TransactionDetail } from "@/lib/financeApi";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { printReceipt } from "@/components/cashier/receipt";
import { sessionReceipt } from "./sessionReceipt";
import { Badge, ErrorNote, FLAG_LABEL, Modal, dateTime, ghostButton, methodLabel, rupiah, sourceLabel } from "./shared";

export type DetailTarget = { type: "session" | "order" | "voucher"; id: string };

function Copyable({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="text-fg/35">-</span>;
  const copy = () => navigator.clipboard?.writeText(value).then(() => pushToast({ type: "success", title: "Disalin" }), () => pushToast({ type: "error", title: "Gagal menyalin" }));
  return <button type="button" onClick={copy} title="Klik untuk menyalin" className="max-w-full break-all text-left font-mono text-xs underline decoration-dotted underline-offset-4 hover:text-accent">{value}</button>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-fg/10 bg-fg/[0.03] p-4">
      <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-[.16em] text-fg/45">{title}</h4>
      {children}
    </section>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {rows.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([label, value]) => (
        <div key={label} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-fg/5 pb-1">
          <dt className="shrink-0 text-fg/50">{label}</dt>
          <dd className="min-w-0 text-right font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const DETAIL_LABEL: Record<string, string> = { channel: "Channel", service: "Layanan", acquirer: "Acquirer", originalRequestId: "Request ID asli", transactionDate: "Waktu di gateway", approvalCode: "Kode persetujuan", paymentId: "Payment ID", receiptId: "Receipt ID / RRN", source: "Sumber bayar", qrId: "QR ID", confirmedAt: "Dikonfirmasi" };
const VIA_LABEL: Record<string, string> = { webhook: "Notifikasi gateway", status_check: "Cek status ke gateway", cashier: "Diterima kasir", backfill: "Disusun dari data lama" };

export default function TransactionDetailModal({ api, target, canAskDoku, onClose, onChanged }: { api: FinanceApi; target: DetailTarget; canAskDoku: boolean; onClose: () => void; onChanged?: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<TransactionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doku, setDoku] = useState<DokuStatus | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null); setError(null); setDoku(null);
    api.detail(target.type, target.id).then((d) => { if (alive) setData(d); }).catch((e: Error) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [api, target.type, target.id, version]);

  const confirmOffline = async (sessionId: string, total: number) => {
    if (!window.confirm(`Uang cash ${rupiah(total)} untuk sesi ini benar sudah diterima? Namamu tercatat sebagai yang mengonfirmasi.`)) return;
    setConfirming(true);
    try {
      const r = await api.confirmOfflineCash(sessionId);
      pushToast({ type: "success", title: "Cash tercatat sebagai pemasukan", sub: r.inShift ? "Ikut dihitung di laci shift yang masih berjalan." : "Shift saat itu sudah ditutup atau belum dibuka." });
      setVersion((v) => v + 1);
      onChanged?.();
    } catch (e) { pushToast({ type: "error", title: "Gagal mengonfirmasi", sub: e instanceof Error ? e.message : undefined }); }
    finally { setConfirming(false); }
  };

  const askDoku = async (sessionId: string) => {
    setAsking(true);
    try { setDoku(await api.dokuStatus(sessionId)); }
    catch (e) { pushToast({ type: "error", title: "Gagal cek ke DOKU", sub: e instanceof Error ? e.message : undefined }); }
    finally { setAsking(false); }
  };

  const { session, order, voucher } = data ?? {};
  const config = useBoothConfig((s) => s.config);
  const [printing, setPrinting] = useState(false);
  const print = async () => {
    setPrinting(true);
    try {
      // The cashier settings only add the header and footer text; a receipt without them is still a receipt.
      const settings = await api.catalog(null).then((c) => c.settings).catch(() => undefined);
      const receipt: PosOrder | null = order ? await api.order(order.id) : session ? sessionReceipt(session) : null;
      if (!receipt) return;
      const result = await printReceipt(receipt, settings, config.brandName, config.printerName);
      if (!result.ok) throw new Error(result.error);
    } catch (e) { pushToast({ type: "error", title: "Struk gagal dicetak", sub: e instanceof Error ? e.message : undefined }); }
    finally { setPrinting(false); }
  };
  return (
    <Modal wide title="Detail transaksi" onClose={onClose}>
      {error && <ErrorNote message={error} />}
      {!data && !error && <div className="flex justify-center py-10"><Spinner /></div>}
      {data && (
        <div className="space-y-3">
          {(order || session?.status === "success") && (
            <div className="flex justify-end"><button type="button" className={ghostButton} disabled={printing} onClick={print}>{printing && <Spinner size="sm" />}Cetak struk</button></div>
          )}
          {session && session.method === "offline" && session.status !== "success" && session.total > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/40 bg-amber-500/10 p-4 text-sm">
              <p className="min-w-0 flex-1">Sesi ini dijual saat booth offline. Uang {rupiah(session.total)} <b>belum</b> dihitung sebagai pemasukan sampai ada yang memastikan sudah diterima.</p>
              <button type="button" className={ghostButton} disabled={confirming} onClick={() => confirmOffline(session.id, session.total)}>{confirming && <Spinner size="sm" />}Uang sudah diterima</button>
            </div>
          )}
          <Section title="Uang yang tercatat">
            {data.records.length === 0 && <p className="text-sm text-fg/50">Tidak ada uang yang tercatat untuk transaksi ini{session?.method === "cash" ? " — uang kode cash dicatat saat kasir menerimanya." : "."}</p>}
            <div className="space-y-3">
              {data.records.map((r) => (
                <div key={r.id} className="rounded-xl border border-fg/10 bg-surface p-3">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold">{sourceLabel(r.source)} · {methodLabel(r.method, r.provider)}</p>
                    <div className="flex items-center gap-2">
                      {r.flag && <Badge tone={r.flag === "sandbox" ? "mute" : "bad"}>{FLAG_LABEL[r.flag] ?? r.flag}</Badge>}
                      {r.estimated && <Badge tone="mute">Perkiraan</Badge>}
                      <span className={`font-display text-lg font-semibold ${r.amount < 0 ? "text-red-500" : ""}`}>{rupiah(r.amount)}</span>
                    </div>
                  </div>
                  <Rows rows={[
                    [r.estimated ? "Waktu (perkiraan)" : "Waktu tercatat", dateTime(r.paidAt)],
                    ["Dikonfirmasi lewat", VIA_LABEL[r.confirmedVia] ?? r.confirmedVia],
                    [r.provider ? "No. invoice (cari di gateway)" : "No. transaksi", <Copyable value={r.reference} />],
                    ["Referensi gateway", r.gatewayTxnId ? <Copyable value={r.gatewayTxnId} /> : null],
                    ...Object.entries(r.details).map(([k, v]) => [DETAIL_LABEL[k] ?? k, k === "confirmedAt" ? dateTime(v) : <Copyable value={v} />] as [string, ReactNode]),
                    ["Kasir", r.cashier],
                    ["Booth", r.booth],
                  ]} />
                </div>
              ))}
            </div>
          </Section>

          {session && (
            <Section title="Sesi foto">
              <Rows rows={[
                ["ID sesi", <Copyable value={session.id} />],
                ["Dibuat", dateTime(session.createdAt)],
                ["Selesai", session.completedAt ? dateTime(session.completedAt) : null],
                ["Status bayar", session.status === "success" ? "Berhasil" : session.status === "pending" ? "Menunggu" : session.status === "expired" ? "Kedaluwarsa" : "Gagal"],
                ["Metode", methodLabel(session.method)],
                ["Catatan", session.method === "offline" && session.status !== "success" ? "Menunggu konfirmasi cash" : null],
                ["Total sesi", rupiah(session.total)],
                ["Booth", session.booth],
                ["Paket", session.packageName],
                ["Tambahan", session.extras.some((x) => x.id !== "print-qty") ? session.extras.filter((x) => x.id !== "print-qty").map((x) => `${x.name} (${rupiah(x.price)})`).join(", ") : null],
                ["Print tambahan saat pesan", session.extras.find((x) => x.id === "print-qty")?.qty ?? "Tidak ada"],
                ["Cetak tambahan di layar hasil", session.additionalPrintsPaid || "Tidak ada"],
                ["Cetak tambahan menunggu", session.additionalPrintsPending || null],
                ["Kode voucher", session.voucherCode ? <Copyable value={session.voucherCode} /> : null],
                ["WhatsApp", session.customerWhatsapp],
                ["Email", session.customerEmail],
                ["Dibayar terlambat", session.paidLateAt ? dateTime(session.paidLateAt) : null],
              ]} />
              {session.gatewayInvoices.length > 0 && (
                <div className="mt-3">
                  <p className="text-xs text-fg/50">Semua invoice gateway yang pernah dibuat untuk sesi ini:</p>
                  <ul className="mt-1 space-y-1.5">
                    {session.gatewayInvoices.map((g) => {
                      const found = doku?.results.find((x) => x.invoice === g.invoice);
                      return (
                        <li key={g.invoice} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-fg/10 px-3 py-2">
                          <span className="min-w-0"><Copyable value={g.invoice} />{g.txnId && <span className="ml-2 text-xs text-fg/50">ref <Copyable value={g.txnId} /></span>}</span>
                          {found && (found.paid === null ? <Badge tone="mute">DOKU tidak menjawab</Badge>
                            : found.paid ? (found.recorded ? <Badge tone="ok">Lunas di DOKU · tercatat</Badge> : <Badge tone="bad">Lunas di DOKU · belum tercatat</Badge>)
                            : found.recorded ? <Badge tone="warn">Tercatat, DOKU belum bilang lunas</Badge> : <Badge tone="mute">Tidak dibayar</Badge>)}
                        </li>
                      );
                    })}
                  </ul>
                  {canAskDoku && <button type="button" disabled={asking} onClick={() => askDoku(session.id)} className={`${ghostButton} mt-2`}>{asking && <Spinner size="sm" />}Cek status ke DOKU</button>}
                  {doku && <p className="mt-1.5 text-xs text-fg/45">Mode DOKU: {doku.environment === "production" ? "produksi" : "sandbox (uji coba)"}. Pengecekan ini tidak mengubah data apa pun.</p>}
                </div>
              )}
            </Section>
          )}

          {order && (
            <Section title="Transaksi kasir">
              <Rows rows={[
                ["Nomor", <Copyable value={order.orderNumber} />],
                ["Waktu", dateTime(order.createdAt)],
                ["Kasir", order.cashier],
                ["Booth", order.booth ?? "Kasir pusat"],
                ["Metode", methodLabel(order.method)],
                ["Subtotal", rupiah(order.subtotal)],
                ["Diskon", order.discount ? rupiah(order.discount) : null],
                ["Total", rupiah(order.total)],
                ["Uang diterima", order.cashReceived === null ? null : rupiah(order.cashReceived)],
                ["Kembalian", order.change === null ? null : rupiah(order.change)],
                ["Pelanggan", order.customerName],
                ["WhatsApp", order.customerWhatsapp],
              ]} />
              <ul className="mt-3 space-y-1 text-sm">
                {order.items.map((item, i) => <li key={i} className="flex justify-between gap-3"><span>{item.qty}× {item.name}</span><span>{rupiah(item.qty * item.unitPrice)}</span></li>)}
              </ul>
              {data.refunds.map((r) => <p key={r.id} className="mt-2 text-sm text-red-500">Refund {rupiah(r.amount)} · {dateTime(r.at)} · {r.reason}</p>)}
            </Section>
          )}

          {voucher && (
            <Section title={voucher.type === "cash" ? "Kode cash / invoice" : "Voucher"}>
              <Rows rows={[
                ["Kode", <Copyable value={voucher.code} />],
                ["No. invoice", voucher.invoiceNumber ? <Copyable value={voucher.invoiceNumber} /> : null],
                ["Nilai cash", voucher.cashAmount === null ? null : rupiah(voucher.cashAmount)],
                ["Pelanggan", voucher.customerName],
                ["Dibuat oleh", voucher.createdBy],
                ["Dibuat", dateTime(voucher.createdAt)],
                ["Dipakai", `${voucher.usedCount}×`],
                ["Berlaku di", voucher.boothScope === "all" ? "Semua booth" : "Booth tertentu"],
              ]} />
            </Section>
          )}

          {data.redemptions.length > 0 && (
            <Section title="Penukaran voucher">
              <ul className="space-y-1.5 text-sm">
                {data.redemptions.map((r) => (
                  <li key={r.id} className="flex flex-wrap justify-between gap-2">
                    <span><span className="font-mono">{r.code}</span> · {r.purpose === "additional_print" ? "cetak tambahan" : "sesi"} · {r.booth ?? "booth tidak tercatat"} · {dateTime(r.at)}</span>
                    <span>{rupiah(r.original)} − diskon {rupiah(r.discount)} = {rupiah(r.final)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
      )}
    </Modal>
  );
}
