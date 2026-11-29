import { useCallback, useEffect, useState } from "react";
import Select from "@/components/Select";
import Spinner from "@/components/Spinner";
import { inputClass, panel } from "@/lib/adminUi";
import type { FinanceApi, IncomeSummary, Totals } from "@/lib/financeApi";
import { ErrorNote, boothName, chip, downloadCsv, ghostButton, rupiah, wibToday } from "./shared";

const PRESETS = [
  { id: "today", label: "Hari ini", range: () => [wibToday(), wibToday()] },
  { id: "yesterday", label: "Kemarin", range: () => [wibToday(-1), wibToday(-1)] },
  { id: "7d", label: "7 hari", range: () => [wibToday(-6), wibToday()] },
  { id: "30d", label: "30 hari", range: () => [wibToday(-29), wibToday()] },
  { id: "month", label: "Bulan ini", range: () => [`${wibToday().slice(0, 8)}01`, wibToday()] },
] as const;

const COLUMNS: { key: keyof Totals; label: string }[] = [
  { key: "qrisGateway", label: "QRIS gateway" },
  { key: "qrisManual", label: "QRIS kasir" },
  { key: "cash", label: "Cash" },
  { key: "transfer", label: "Transfer" },
  { key: "other", label: "Lainnya" },
];

function Card({ label, value, note, strong = false }: { label: string; value: number; note: string; strong?: boolean }) {
  return (
    <div className={`rounded-2xl border px-4 py-3 shadow-glass ${strong ? "border-accent/40 bg-accent/10" : "border-fg/10 bg-surface"}`}>
      <p className="text-[10px] font-semibold uppercase tracking-[.14em] text-fg/45">{label}</p>
      <p className="mt-1 font-display text-2xl font-semibold tracking-tight">{rupiah(value)}</p>
      <p className="mt-0.5 text-[11px] text-fg/45">{note}</p>
    </div>
  );
}

function Breakdown({ title, first, rows, onRow }: { title: string; first: string; rows: (Totals & { name: string; key: string })[]; onRow?: (key: string) => void }) {
  const visible = COLUMNS.filter((c) => c.key === "qrisGateway" || c.key === "cash" || rows.some((r) => r[c.key] !== 0));
  return (
    <section className={panel}>
      <h3 className="font-display text-lg font-semibold">{title}</h3>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[620px] text-sm">
          <thead className="text-xs uppercase tracking-wider text-fg/45"><tr><th className="px-3 py-2 text-left">{first}</th>{visible.map((c) => <th key={c.key} className="px-3 py-2 text-right">{c.label}</th>)}<th className="px-3 py-2 text-right">Refund</th><th className="px-3 py-2 text-right">Bersih</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} onClick={onRow ? () => onRow(r.key) : undefined} className={`border-t border-fg/10 ${onRow ? "cursor-pointer hover:bg-accent/[0.07]" : ""}`}>
                <td className="px-3 py-2 font-medium">{onRow ? <button type="button" className="text-left hover:text-accent">{r.name}</button> : r.name}</td>
                {visible.map((c) => <td key={c.key} className={`px-3 py-2 text-right ${r[c.key] ? "" : "text-fg/30"}`}>{rupiah(r[c.key])}</td>)}
                <td className={`px-3 py-2 text-right ${r.refunds ? "text-red-500" : "text-fg/30"}`}>{rupiah(r.refunds)}</td>
                <td className="px-3 py-2 text-right font-semibold">{rupiah(r.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="py-5 text-center text-sm text-fg/40">Belum ada uang pada rentang ini.</p>}
      </div>
    </section>
  );
}

export default function DailyIncomePanel({ api, onOpenTransactions }: { api: FinanceApi; onOpenTransactions: (range: { from: string; to: string; kind?: string }) => void }) {
  const [preset, setPreset] = useState<string>("7d");
  const [[from, to], setRange] = useState<[string, string]>([wibToday(-6), wibToday()]);
  const [boothId, setBoothId] = useState("");
  const [data, setData] = useState<IncomeSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    api.summary({ from, to, boothId })
      .then((d) => { if (alive) setData(d); })
      .catch((e: Error) => { if (alive) { setError(e.message); setData(null); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [api, from, to, boothId]);
  useEffect(() => load(), [load]);

  const exportCsv = () => data && downloadCsv(`penghasilan-harian-${from}-sd-${to}.csv`, [
    ["Tanggal (WIB)", ...COLUMNS.map((c) => c.label), "Refund (sudah dikurangkan)", "Bersih", "Jumlah pembayaran"],
    ...[...data.days].reverse().map((d) => [d.date, ...COLUMNS.map((c) => d[c.key]), d.refunds, d.net, d.count]),
    ["TOTAL", ...COLUMNS.map((c) => data.totals[c.key]), data.totals.refunds, data.totals.net, data.totals.count],
  ]);

  const review = data?.review;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex gap-1 overflow-x-auto rounded-full border border-fg/10 bg-fg/[0.05] p-1">
          {PRESETS.map((p) => <button key={p.id} type="button" className={chip(preset === p.id)} onClick={() => { setPreset(p.id); setRange([...p.range()] as [string, string]); }}>{p.label}</button>)}
        </div>
        <label className="text-xs text-fg/50">Dari<input type="date" className={`${inputClass} block !w-40`} value={from} max={to} onChange={(e) => { if (e.target.value) { setPreset(""); setRange([e.target.value, to]); } }} /></label>
        <label className="text-xs text-fg/50">Sampai<input type="date" className={`${inputClass} block !w-40`} value={to} min={from} onChange={(e) => { if (e.target.value) { setPreset(""); setRange([from, e.target.value]); } }} /></label>
        <label className="text-xs text-fg/50">Booth<Select className={`${inputClass} block !w-44`} value={boothId} onChange={(e) => setBoothId(e.target.value)}><option value="">Semua booth</option>{(data?.boothOptions ?? []).map((b) => <option key={b.id} value={b.id}>{boothName(b)}</option>)}</Select></label>
        <div className="ml-auto flex gap-2">
          <button type="button" className={ghostButton} onClick={() => onOpenTransactions({ from, to })}>Lihat transaksinya</button>
          <button type="button" className={ghostButton} disabled={!data} onClick={exportCsv}>Unduh CSV</button>
        </div>
      </div>

      {error && <ErrorNote message={error} onRetry={load} />}
      {loading && <div className="flex justify-center py-4"><Spinner /></div>}
      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card strong label="Uang masuk bersih" value={data.totals.net} note={`${data.totals.count} pembayaran${data.totals.refunds ? ` · refund ${rupiah(data.totals.refunds)}` : ""}`} />
            <Card label="QRIS gateway" value={data.totals.qrisGateway} note="Dikonfirmasi DOKU / Xendit — cocokkan dengan gateway" />
            <Card label="Cash" value={data.totals.cash} note="Diterima kasir — cocokkan dengan uang di laci" />
            <Card label="QRIS kasir + transfer" value={data.totals.qrisManual + data.totals.transfer} note="Dicatat manual — cocokkan dengan mutasi rekening" />
          </div>

          {data.activity.offlinePending.count > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm">
              <p><b>{data.activity.offlinePending.count} sesi offline</b> ({rupiah(data.activity.offlinePending.amount)}) belum dihitung. Konfirmasi dulu bahwa uang cashnya sudah diterima.</p>
              <button type="button" className={ghostButton} onClick={() => onOpenTransactions({ from, to, kind: "offline" })}>Periksa</button>
            </div>
          )}

          {review && (review.duplicate.count > 0 || review.underpaid.count > 0) && (
            <div className="rounded-2xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm">
              <p className="font-semibold">Perlu dicek</p>
              {review.duplicate.count > 0 && <p>{review.duplicate.count} pembayaran ganda ({rupiah(review.duplicate.amount)}) — uang masuk untuk tagihan yang sudah lunas. Sudah ikut dihitung; hubungi pelanggan bila perlu dikembalikan.</p>}
              {review.underpaid.count > 0 && <p>{review.underpaid.count} pembayaran kurang ({rupiah(review.underpaid.amount)}) — uang masuk, tetapi sesinya tidak dilunaskan.</p>}
              <p className="mt-1 text-xs text-fg/55">Buka tab Transaksi untuk melihat masing-masing.</p>
            </div>
          )}
          {review && (review.estimated.count > 0 || review.sandbox.count > 0) && (
            <p className="text-xs text-fg/50">
              {review.estimated.count > 0 && `${review.estimated.count} baris (${rupiah(review.estimated.amount)}) disusun dari data lama, jadi waktu dan metodenya perkiraan. `}
              {review.sandbox.count > 0 && `${review.sandbox.count} pembayaran uji coba (${rupiah(review.sandbox.amount)}) tidak ikut dihitung.`}
            </p>
          )}

          <Breakdown title="Per hari (WIB)" first="Tanggal" onRow={(date) => onOpenTransactions({ from: date, to: date })}
            rows={data.days.filter((d) => data.days.length <= 7 || d.count > 0 || d.refunds > 0).map((d) => ({ ...d, key: d.date, name: new Date(`${d.date}T12:00:00+07:00`).toLocaleDateString("id-ID", { weekday: "short", day: "2-digit", month: "short" }) }))} />
          <Breakdown title="Per booth" first="Booth" rows={data.booths.map((b) => ({ ...b, key: b.boothId ?? "none", name: b.label }))} />
          <Breakdown title="Diterima per kasir" first="Kasir" rows={data.cashiers.map((c) => ({ ...c, key: c.name }))} />

          <section className={panel}>
            <h3 className="font-display text-lg font-semibold">Aktivitas tanpa uang baru</h3>
            <p className="mt-1 text-sm text-fg/55">
              {data.activity.paidSessions} sesi jalan · {data.activity.cashCodeSessions} memakai kode cash (uangnya sudah dicatat di kasir) · {data.activity.freeVoucherSessions} gratis dengan voucher · {data.activity.eventSessions} sesi event · {data.activity.voucherRedemptions} penukaran voucher, total diskon {rupiah(data.activity.discountGiven)}.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
