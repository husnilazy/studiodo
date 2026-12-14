import { useCallback, useEffect, useState } from "react";
import Select from "@/components/Select";
import Spinner from "@/components/Spinner";
import { inputClass, panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import type { FinanceApi, TransactionItem, TransactionList } from "@/lib/financeApi";
import TransactionDetailModal, { type DetailTarget } from "./TransactionDetailModal";
import { Badge, ErrorNote, FLAG_LABEL, boothName, dateTime, downloadCsv, ghostButton, methodLabel, rupiah, sourceLabel, wibToday } from "./shared";

const PAGE_SIZE = 25;

function statusBadge(item: TransactionItem) {
  if (item.kind === "offline") return <Badge tone="warn">Tunggu konfirmasi cash</Badge>;
  if (item.flag) return <Badge tone={item.kind === "unpaid" ? "warn" : item.flag === "sandbox" ? "mute" : "bad"}>{FLAG_LABEL[item.flag] ?? item.flag}</Badge>;
  if (item.kind === "refund") return <Badge tone="bad">Refund</Badge>;
  if (item.kind === "free") return <Badge tone="mute">Tanpa uang baru</Badge>;
  return <Badge tone="ok">Berhasil</Badge>;
}

export default function TransactionHistory({ api, role, initialDate }: { api: FinanceApi; role: "owner" | "crew"; initialDate?: { from: string; to: string; kind?: string } | null }) {
  const [from, setFrom] = useState(initialDate?.from ?? wibToday(-6));
  const [to, setTo] = useState(initialDate?.to ?? wibToday());
  const [boothId, setBoothId] = useState("");
  const [method, setMethod] = useState("");
  const [kind, setKind] = useState(initialDate?.kind ?? "");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<TransactionList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [target, setTarget] = useState<DetailTarget | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => { const t = setTimeout(() => { setQ(search.trim()); setPage(1); }, 350); return () => clearTimeout(t); }, [search]);

  const query = { from, to, boothId, method, kind, q };
  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    let alive = true;
    api.transactions({ from, to, boothId, method, kind, q, page, pageSize: PAGE_SIZE })
      .then((d) => { if (alive) setData(d); })
      .catch((e: Error) => { if (alive) { setError(e.message); setData(null); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [api, from, to, boothId, method, kind, q, page]);
  useEffect(() => load(), [load]);

  const filter = (set: (v: string) => void) => (v: string) => { set(v); setPage(1); };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const all: TransactionItem[] = [];
      for (let p = 1; p < 50; p += 1) {
        const r = await api.transactions({ ...query, page: p, pageSize: 5000 });
        all.push(...r.items);
        if (all.length >= r.total) break;
      }
      downloadCsv(`transaksi-${from}-sd-${to}.csv`, [
        ["Waktu", "Jenis", "Sumber", "Pesanan", "Print tambahan", "Metode", "Nominal", "Booth", "Kasir", "No. invoice", "Referensi gateway", "Kode voucher", "Catatan", "ID"],
        ...all.map((i) => [dateTime(i.at), i.kind, sourceLabel(i.source), i.orderLabel, i.printLabel, methodLabel(i.method, i.provider), i.amount, i.boothLabel, i.cashier, i.reference, i.gatewayTxnId, i.voucherCode, [i.flag ? FLAG_LABEL[i.flag] ?? i.flag : "", i.estimated ? "perkiraan" : ""].filter(Boolean).join(" · "), i.id]),
      ]);
    } catch (e) {
      pushToast({ type: "error", title: "Gagal mengunduh CSV", sub: e instanceof Error ? e.message : undefined });
    } finally {
      setExporting(false);
    }
  };

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  return (
    <section className={panel}>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-fg/50">Dari<input type="date" className={`${inputClass} block !w-40`} value={from} max={to} onChange={(e) => e.target.value && filter(setFrom)(e.target.value)} /></label>
        <label className="text-xs text-fg/50">Sampai<input type="date" className={`${inputClass} block !w-40`} value={to} min={from} onChange={(e) => e.target.value && filter(setTo)(e.target.value)} /></label>
        {role === "owner" && (
          <label className="text-xs text-fg/50">Booth<Select className={`${inputClass} block !w-44`} value={boothId} onChange={(e) => filter(setBoothId)(e.target.value)}><option value="">Semua booth</option>{(data?.boothOptions ?? []).map((b) => <option key={b.id} value={b.id}>{boothName(b)}</option>)}</Select></label>
        )}
        <label className="text-xs text-fg/50">Metode<Select className={`${inputClass} block !w-40`} value={method} onChange={(e) => filter(setMethod)(e.target.value)}><option value="">Semua</option><option value="qris">QRIS</option><option value="cash">Cash</option><option value="transfer">Transfer</option><option value="voucher">Voucher</option><option value="cash_code">Kode cash</option></Select></label>
        <label className="text-xs text-fg/50">Tampilkan<Select className={`${inputClass} block !w-48`} value={kind} onChange={(e) => filter(setKind)(e.target.value)}><option value="">Semua transaksi</option><option value="money">Hanya uang masuk</option><option value="refund">Refund</option><option value="free">Tanpa uang baru</option><option value="unpaid">QRIS belum lunas</option><option value="offline">Offline, tunggu konfirmasi</option></Select></label>
        <label className="min-w-[200px] flex-1 text-xs text-fg/50">Cari<input className={inputClass} placeholder="No. invoice, referensi, kode, nominal…" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
        <button type="button" className={ghostButton} disabled={exporting || !data?.total} onClick={exportCsv}>{exporting && <Spinner size="sm" />}Unduh CSV</button>
      </div>

      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <p className="text-fg/55">{data ? `${data.total} baris` : " "}{kind === "unpaid" ? " · cocokkan dengan daftar transaksi di gateway" : ""}</p>
        {data && kind !== "unpaid" && kind !== "offline" && <p>Jumlah uang sesuai filter: <span className="font-semibold">{rupiah(data.sum)}</span></p>}
      </div>
      {error && <div className="mt-3"><ErrorNote message={error} onRetry={load} /></div>}

      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="text-xs uppercase tracking-wider text-fg/45"><tr><th className="px-3 py-2">Waktu</th><th className="px-3 py-2">Pesanan</th><th className="px-3 py-2">Pembayaran</th><th className="px-3 py-2">Booth</th><th className="px-3 py-2">Referensi</th><th className="px-3 py-2">Status</th><th className="px-3 py-2 text-right">Nominal</th></tr></thead>
          <tbody>
            {data?.items.map((item) => {
              const open = () => setTarget({ type: item.type, id: item.id });
              return (
                <tr key={item.key} onClick={open} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } }} className="cursor-pointer border-t border-fg/10 transition hover:bg-accent/[0.07] focus:bg-accent/10 focus:outline-none">
                  <td className="px-3 py-2.5 text-fg/60">{dateTime(item.at)}{item.estimated && <span title="Disusun dari data lama: waktu perkiraan"> *</span>}</td>
                  <td className="max-w-[260px] px-3 py-2.5"><p className="font-medium">{item.orderLabel ?? "-"}</p>{item.printLabel && <p className={`text-xs ${item.printLabel.startsWith("Tanpa") ? "text-fg/45" : "font-semibold text-accent"}`}>{item.printLabel}</p>}</td>
                  <td className="px-3 py-2.5"><p className="font-medium">{methodLabel(item.method, item.provider)}</p><p className="text-xs text-fg/45">{sourceLabel(item.source)}{item.cashier ? ` · ${item.cashier}` : ""}</p></td>
                  <td className="px-3 py-2.5 text-fg/70">{item.boothLabel ?? "-"}</td>
                  <td className="max-w-[220px] truncate px-3 py-2.5 font-mono text-xs text-fg/60">{item.reference ?? item.voucherCode ?? "-"}</td>
                  <td className="px-3 py-2.5">{statusBadge(item)}</td>
                  <td className={`px-3 py-2.5 text-right font-semibold ${item.amount < 0 ? "text-red-500" : item.kind === "unpaid" || item.kind === "offline" ? "text-fg/40" : ""}`}>{rupiah(item.amount)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {loading && <div className="flex justify-center py-6"><Spinner /></div>}
        {!loading && !error && data?.items.length === 0 && <p className="py-8 text-center text-sm text-fg/40">Tidak ada transaksi pada filter ini.</p>}
      </div>
      {pages > 1 && (
        <div className="mt-3 flex items-center justify-between text-sm text-fg/55">
          <button type="button" className={ghostButton} disabled={page <= 1} onClick={() => setPage(page - 1)}>← Sebelumnya</button>
          <span>Halaman {page} dari {pages}</span>
          <button type="button" className={ghostButton} disabled={page >= pages} onClick={() => setPage(page + 1)}>Berikutnya →</button>
        </div>
      )}
      <p className="mt-3 text-xs text-fg/40">Klik baris untuk detail. Tanda * = disusun dari data sebelum buku pembayaran ada (waktunya perkiraan).</p>
      {target && <TransactionDetailModal api={api} target={target} canAskDoku={role === "owner"} onClose={() => setTarget(null)} onChanged={() => { load(); }} />}
    </section>
  );
}
