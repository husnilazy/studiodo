import { useCallback, useEffect, useState } from "react";
import { api, type EventGalleryItem, type EventItem, type EventReportData, type EventReportRow, type PayCategory } from "@/lib/api";
import { inputClass, panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import { downloadCsv, ghostButton, Modal, primaryButton, rupiah } from "@/components/finance/shared";
import { ResultDialog } from "@/components/EventGallery";

// Laporan event: how every session was paid, who used which voucher, and what the partner is owed. Every session code opens
// that guest's photos.

const LABEL: Record<PayCategory, string> = { qris: "QRIS", cash: "Cash", voucher: "Voucher pengunjung", staff: "Karyawan/gratis", free: "Event gratis", other: "Lainnya" };
const CHIP: Record<PayCategory, string> = {
  qris: "bg-sky-500/15 text-sky-600", cash: "bg-emerald-500/15 text-emerald-600", voucher: "bg-violet-500/15 text-violet-600",
  staff: "bg-amber-500/15 text-amber-600", free: "bg-fg/10 text-fg/55", other: "bg-fg/10 text-fg/55",
};
const dateTime = (iso: string) => new Date(iso).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

function Box({ label, value, note, strong = false }: { label: string; value: string; note?: string; strong?: boolean }) {
  return (
    <div className={`rounded-2xl border px-4 py-3 ${strong ? "border-accent/40 bg-accent/10" : "border-fg/10 bg-surface"}`}>
      <p className="text-[10px] font-semibold uppercase tracking-[.14em] text-fg/45">{label}</p>
      <p className="mt-1 font-display text-xl font-semibold tracking-tight">{value}</p>
      {note && <p className="mt-0.5 text-[11px] text-fg/45">{note}</p>}
    </div>
  );
}

export default function EventReport({ event }: { event: EventItem }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<EventReportData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<PayCategory | "all">("all");
  const [gallery, setGallery] = useState(true);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [open, setOpen] = useState<EventGalleryItem | null>(null);
  const [refunding, setRefunding] = useState<EventReportRow | null>(null);
  const [reason, setReason] = useState("");
  const [refundBusy, setRefundBusy] = useState(false);

  const load = useCallback(() => {
    let alive = true;
    setLoading(true);
    api.getEventReport(event.id, { from, to })
      .then((r) => { if (alive && r) { setData(r); setError(""); } })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : "Gagal memuat laporan"); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [event.id, from, to]);
  useEffect(() => load(), [load]);

  const openSession = async (sessionId: string) => {
    try {
      const item = await api.getEventSession(event.id, sessionId);
      if (item) setOpen(item);
    } catch (e) { pushToast({ type: "error", title: "Galeri tidak bisa dibuka", sub: e instanceof Error ? e.message : undefined }); }
  };
  const codeButton = (sessionId: string, code: string) => (
    <button key={sessionId} type="button" onClick={() => void openSession(sessionId)} className="font-mono font-semibold text-accent underline underline-offset-2" title="Buka galeri tamu ini">{code}</button>
  );

  const submitRefund = async () => {
    if (!refunding || !reason.trim()) return;
    setRefundBusy(true);
    try {
      await api.refundEventSession(event.id, refunding.sessionId, reason);
      pushToast({ type: "success", title: "Refund dicatat", sub: `Sesi ${refunding.code} · ${rupiah(refunding.gross)}` });
      setRefunding(null);
      load();
    } catch (e) { pushToast({ type: "error", title: "Refund gagal dicatat", sub: e instanceof Error ? e.message : undefined }); } finally { setRefundBusy(false); }
  };

  const file = `laporan-${event.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}${from || to ? `-${from || "awal"}-sd-${to || "kini"}` : ""}`;
  const shared = data ? data.sharing.source !== "none" : false;

  const exportCsv = () => {
    if (!data) return;
    const t = data.totals;
    downloadCsv(`${file}.csv`, [
      ["Laporan event", data.eventName],
      ["Bagi hasil", data.sharing.rule || "tidak ada"],
      [],
      ["Ringkasan", "Jumlah", "Nominal"],
      ["Bayar QRIS", t.qris.count, t.qris.amount],
      ["Bayar cash", t.cash.count, t.cash.amount],
      ["Lainnya", t.other.count, t.other.amount],
      ["Voucher pengunjung", t.voucher.count, 0],
      ["Voucher karyawan/gratis", t.staff.count, 0],
      ["Event gratis", t.free.count, 0],
      ["Cetak tambahan (lembar)", t.extraPrint.sheets, t.extraPrint.amount],
      ["Refund (sudah dikurangi dari pemasukan)", t.refund.count, -t.refund.amount],
      [t.refund.count ? "Pemasukan bersih" : "Pemasukan kotor", t.sessions, t.gross],
      ["Bagian mitra", "", t.partner],
      ["Bagian saya", "", t.owner],
      [],
      ["Waktu", "Kode sesi", "Booth", "Cara bayar", "Kode voucher", "QRIS", "Cash", "Lainnya", "Lembar tambahan", "Refund", "Alasan refund", "Total", "Bagian mitra", "Bagian saya", "Link galeri"],
      ...data.rows.map((r) => [new Date(r.at).toLocaleString("id-ID"), r.code, r.booth, LABEL[r.category], r.voucherCode ?? "", r.qris, r.cash, r.other, r.extraSheets, r.refund, r.refundReason ?? "", r.gross, r.partner, r.owner, r.shareUrl ?? ""]),
    ]);
  };

  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      const blob = await api.getEventReportPdf(event.id, { from, to, gallery });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `${file}.pdf`; a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) { pushToast({ type: "error", title: "PDF gagal dibuat", sub: e instanceof Error ? e.message : undefined }); } finally { setPdfBusy(false); }
  };

  const rows = data?.rows.filter((r) => filter === "all" || r.category === filter) ?? [];
  const t = data?.totals;

  return (
    <div className="space-y-4">
      <div className={`${panel} flex flex-wrap items-end gap-3`}>
        <label className="text-xs text-fg/50">Dari<input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={`${inputClass} !mt-1`} /></label>
        <label className="text-xs text-fg/50">Sampai<input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={`${inputClass} !mt-1`} /></label>
        {(from || to) && <button type="button" onClick={() => { setFrom(""); setTo(""); }} className={ghostButton}>Semua tanggal</button>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-fg/55" title="Matikan kalau PDF diberikan ke orang yang tidak boleh membuka foto tamu">
            <input type="checkbox" checked={gallery} onChange={(e) => setGallery(e.target.checked)} /> Link galeri di PDF
          </label>
          <button type="button" onClick={load} disabled={loading} className={ghostButton}>Segarkan</button>
          <button type="button" onClick={exportCsv} disabled={!data} className={ghostButton}>Unduh CSV (Excel)</button>
          <button type="button" onClick={() => void exportPdf()} disabled={!data || pdfBusy} className={primaryButton}>{pdfBusy ? "Menyiapkan PDF…" : "Unduh PDF"}</button>
        </div>
      </div>

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {loading && !data && <p className="py-12 text-center text-fg/40">Memuat laporan…</p>}

      {data && t && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Box label={t.refund.count ? "Pemasukan bersih" : "Pemasukan kotor"} value={rupiah(t.gross)} note={`${t.sessions} sesi · ${t.paidSessions} berbayar${t.refund.count ? ` · ${t.refund.count} refund (−${rupiah(t.refund.amount)})` : ""}`} strong />
            <Box label={shared ? `Bagian mitra · ${data.sharing.partnerName}` : "Bagian mitra"} value={shared ? rupiah(t.partner) : "-"} note={shared ? data.sharing.rule : "Atur lewat Atur event → Bagi hasil"} />
            <Box label="Bagian saya" value={rupiah(t.owner)} />
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Box label="Bayar QRIS" value={rupiah(t.qris.amount)} note={`${t.qris.count} sesi`} />
            <Box label="Bayar cash" value={rupiah(t.cash.amount)} note={`${t.cash.count} sesi`} />
            <Box label="Voucher pengunjung" value={`${t.voucher.count} sesi`} note="Tidak ada uang di kiosk" />
            <Box label="Karyawan / gratis" value={`${t.staff.count} sesi`} note="Bukan pemasukan" />
            <Box label="Cetak tambahan" value={rupiah(t.extraPrint.amount)} note={`${t.extraPrint.sheets} lembar`} />
          </div>
          {(t.free.count > 0 || t.other.count > 0 || t.unpaid > 0) && (
            <p className="text-xs text-fg/45">
              {t.free.count > 0 && `${t.free.count} sesi event gratis. `}
              {t.other.count > 0 && `${t.other.count} sesi dibayar cara lain (${rupiah(t.other.amount)}). `}
              {t.unpaid > 0 && `${t.unpaid} sesi tidak selesai dibayar (tidak masuk daftar).`}
            </p>
          )}

          {data.vouchers.length > 0 && (
            <div className={panel}>
              <h3 className="font-semibold">Pemakaian voucher dan kode cash</h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[560px] text-sm">
                  <thead className="text-xs uppercase tracking-wider text-fg/45"><tr><th className="px-3 py-2 text-left">Kode</th><th className="px-3 py-2 text-left">Jenis</th><th className="px-3 py-2 text-right">Dipakai</th><th className="px-3 py-2 text-right">Cash diterima</th><th className="px-3 py-2 text-left">Kode sesi</th></tr></thead>
                  <tbody>
                    {data.vouchers.map((v) => (
                      <tr key={v.code} className="border-t border-fg/10 align-top">
                        <td className="px-3 py-2 font-mono">{v.code}</td>
                        <td className="px-3 py-2">{v.category === "staff" ? "Karyawan/gratis" : v.category === "cash" ? "Cash" : "Pengunjung"}</td>
                        <td className="px-3 py-2 text-right">{v.uses}×</td>
                        <td className="px-3 py-2 text-right">{v.category === "cash" ? rupiah(v.amount) : "-"}</td>
                        <td className="px-3 py-2"><div className="flex max-h-24 flex-wrap gap-x-3 gap-y-1 overflow-y-auto text-xs">{v.sessions.map((s) => codeButton(s.sessionId, s.code))}</div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className={panel}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">Detail per sesi ({rows.length})</h3>
              <div className="flex flex-wrap gap-1">
                {(["all", "qris", "cash", "voucher", "staff", "free", "other"] as const).filter((c) => c === "all" || data.rows.some((r) => r.category === c)).map((c) => (
                  <button key={c} type="button" onClick={() => setFilter(c)} className={`rounded-full px-3 py-1 text-xs font-semibold ${filter === c ? "bg-fg text-canvas" : "bg-fg/[0.06] text-fg/60"}`}>{c === "all" ? "Semua" : LABEL[c]}</button>
                ))}
              </div>
            </div>
            <div className="mt-3 max-h-[32rem] overflow-auto">
              <table className="w-full min-w-[760px] text-sm [&_td.text-right]:whitespace-nowrap">
                <thead className="sticky top-0 bg-surface text-xs uppercase tracking-wider text-fg/45">
                  <tr><th className="px-3 py-2 text-left">Waktu</th><th className="px-3 py-2 text-left">Kode sesi</th><th className="px-3 py-2 text-left">Booth</th><th className="px-3 py-2 text-left">Cara bayar</th><th className="px-3 py-2 text-right">Cetak +</th><th className="px-3 py-2 text-right">Total</th>{shared && <><th className="px-3 py-2 text-right">Mitra</th><th className="px-3 py-2 text-right">Saya</th></>}<th className="px-3 py-2 text-right">Refund</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.sessionId} className="border-t border-fg/10">
                      <td className="whitespace-nowrap px-3 py-2 text-fg/60">{dateTime(r.at)}</td>
                      <td className="px-3 py-2">{codeButton(r.sessionId, r.code)}{r.photos === 0 && <span className="ml-1 text-[10px] text-fg/40">tanpa foto</span>}</td>
                      <td className="px-3 py-2 text-fg/60">{r.booth}</td>
                      <td className="px-3 py-2"><span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold ${CHIP[r.category]}`}>{LABEL[r.category]}</span>{r.voucherCode && <span className="ml-2 font-mono text-xs text-fg/50">{r.voucherCode}</span>}</td>
                      <td className="px-3 py-2 text-right">{r.extraSheets ? `${r.extraSheets} lbr${r.extra ? ` · ${rupiah(r.extra)}` : ""}` : "-"}</td>
                      <td className="px-3 py-2 text-right font-semibold">{rupiah(r.gross)}</td>
                      {shared && <><td className="px-3 py-2 text-right">{rupiah(r.partner)}</td><td className="px-3 py-2 text-right">{rupiah(r.owner)}</td></>}
                      <td className="px-3 py-2 text-right">
                        {r.refund > 0 ? <span className="text-xs font-semibold text-red-500" title={r.refundReason ?? undefined}>Direfund {rupiah(r.refund)}</span>
                          : r.gross > 0 ? <button type="button" onClick={() => { setReason(""); setRefunding(r); }} className="text-xs font-semibold text-red-500 underline underline-offset-2">Catat refund</button> : "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length === 0 && <p className="py-8 text-center text-sm text-fg/40">Belum ada sesi.</p>}
            </div>
          </div>
        </>
      )}

      {refunding && (
        <Modal title={`Refund sesi ${refunding.code}`} onClose={() => setRefunding(null)}>
          <p className="text-sm text-fg/70">Catat bahwa <b>{rupiah(refunding.gross)}</b> dikembalikan ke tamu. Aplikasi hanya mencatat: uangnya kamu kembalikan sendiri.</p>
          <p className="mt-2 text-sm text-red-500">Catatan refund tidak bisa dibatalkan.</p>
          <label className="mt-3 block text-sm text-fg/60">Alasan<input autoFocus value={reason} maxLength={200} placeholder="mis. Batal karena hujan" onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void submitRefund(); }} className={inputClass} /></label>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => setRefunding(null)} className={ghostButton}>Batal</button>
            <button type="button" onClick={() => void submitRefund()} disabled={refundBusy || !reason.trim()} className={primaryButton}>{refundBusy ? "Menyimpan…" : "Catat refund"}</button>
          </div>
        </Modal>
      )}

      {open && <ResultDialog item={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
