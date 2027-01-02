import { useCallback, useEffect, useState } from "react";
import Select from "@/components/Select";
import Spinner from "@/components/Spinner";
import { inputClass, panel } from "@/lib/adminUi";
import type { FinanceApi, RevenueShare, RevenueShareInput, RevenueShareReport } from "@/lib/financeApi";
import { ErrorNote, Modal, chip, downloadCsv, ghostButton, primaryButton, rupiah, wibToday } from "./shared";

const PRESETS = [
  { id: "month", label: "Bulan ini", range: () => [`${wibToday().slice(0, 8)}01`, wibToday()] },
  { id: "7d", label: "7 hari", range: () => [wibToday(-6), wibToday()] },
  { id: "30d", label: "30 hari", range: () => [wibToday(-29), wibToday()] },
] as const;

const blank: RevenueShareInput = { partnerName: "", boothId: null, sharePercent: 20, fixedAmount: null, costPercent: 0, basis: "gross", startsOn: null, endsOn: null, note: "" };

function Stat({ label, value, note, strong = false }: { label: string; value: number; note?: string; strong?: boolean }) {
  return (
    <div className={`rounded-2xl border px-4 py-3 ${strong ? "border-accent/40 bg-accent/10" : "border-fg/10 bg-surface"}`}>
      <p className="text-[10px] font-semibold uppercase tracking-[.14em] text-fg/45">{label}</p>
      <p className="mt-1 font-display text-xl font-semibold tracking-tight">{rupiah(value)}</p>
      {note && <p className="mt-0.5 text-[11px] text-fg/45">{note}</p>}
    </div>
  );
}

/** Bagi hasil: agreements with partners (a café that hosts a booth, a venue, an event organiser) and what each is owed. */
export default function RevenueSharePanel({ api }: { api: FinanceApi }) {
  const [preset, setPreset] = useState<string>("month");
  const [[from, to], setRange] = useState<[string, string]>([`${wibToday().slice(0, 8)}01`, wibToday()]);
  const [data, setData] = useState<RevenueShareReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<{ id: string | null; form: RevenueShareInput } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [settle, setSettle] = useState<{ shareId: string; name: string; amount: string; note: string; suggested: number } | null>(null);

  const load = useCallback(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    api.shareReport({ from, to })
      .then((d) => { if (alive) setData(d); })
      .catch((e: Error) => { if (alive) { setError(e.message); setData(null); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [api, from, to]);
  useEffect(() => load(), [load]);

  const boothLabel = (share: RevenueShare) => share.allBooths ? "Semua booth" : share.boothMissing ? "Booth dihapus" : data?.booths.find((b) => b.id === share.boothId)?.label ?? "Booth";

  const openEdit = (share?: RevenueShare) => {
    setFormError(null);
    setEditing(share
      ? { id: share.id, form: { partnerName: share.partnerName, boothId: share.boothId, sharePercent: share.sharePercent, fixedAmount: share.fixedAmount, costPercent: share.costPercent, basis: share.basis, startsOn: share.startsOn, endsOn: share.endsOn, note: share.note ?? "", active: share.active } }
      : { id: null, form: { ...blank } });
  };
  const save = async () => {
    if (!editing) return;
    setSaving(true);
    setFormError(null);
    try {
      const body = { ...editing.form, note: editing.form.note?.trim() || null };
      if (editing.id) await api.updateShare(editing.id, body); else await api.createShare(body);
      setEditing(null);
      load();
    } catch (e) { setFormError((e as Error).message); }
    finally { setSaving(false); }
  };
  const remove = async (share: RevenueShare) => {
    if (!window.confirm(`Hapus perjanjian "${share.partnerName}" beserta catatan pembayarannya?`)) return;
    try { await api.deleteShare(share.id); load(); } catch (e) { setError((e as Error).message); }
  };
  const pay = async () => {
    if (!settle) return;
    setSaving(true);
    setFormError(null);
    try {
      const amount = settle.amount.trim() ? Number(settle.amount.replace(/[^\d]/g, "")) : undefined;
      await api.settleShare(settle.shareId, { from, to, amount, note: settle.note.trim() || undefined });
      setSettle(null);
      load();
    } catch (e) { setFormError((e as Error).message); }
    finally { setSaving(false); }
  };
  const exportCsv = () => data && downloadCsv(`bagi-hasil-${from}-sd-${to}.csv`, [
    ["Mitra", "Booth", "Bagian per sesi / persen", "Dasar", "Pemasukan", "Biaya", "Dasar hitung", "Bagian mitra", "Bagian kita", "Sudah dibayar", "Sisa"],
    ...data.items.filter((i) => i.share.active).map((i) => [i.share.partnerName, boothLabel(i.share), i.share.fixedAmount ? `Rp ${i.share.fixedAmount} per sesi` : `${i.share.sharePercent}%`, i.share.basis === "net" ? `Bersih (biaya ${i.share.costPercent}%)` : "Kotor", i.gross, i.cost, i.base, i.partner, i.owner, i.paid, i.outstanding]),
  ]);

  const setForm = (patch: Partial<RevenueShareInput>) => setEditing((cur) => (cur ? { ...cur, form: { ...cur.form, ...patch } } : cur));

  return (
    <div className="space-y-4">
      <section className={`${panel} !p-4`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[.16em] text-accent">BAGI HASIL</p>
            <h3 className="font-display text-xl font-semibold">Kerja sama dengan mitra</h3>
            <p className="mt-1 max-w-2xl text-sm text-fg/55">Cocok untuk booth yang ditaruh di kafe, mal, atau acara orang lain. Bagian mitra dihitung otomatis dari uang yang tercatat di Finance, sudah dikurangi refund.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={exportCsv} disabled={!data?.items.length} className={ghostButton}>Unduh CSV</button>
            <button type="button" onClick={() => openEdit()} className={primaryButton}>+ Perjanjian baru</button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="flex gap-1 rounded-full border border-fg/10 bg-fg/[0.05] p-1">
            {PRESETS.map((p) => <button key={p.id} type="button" onClick={() => { setPreset(p.id); setRange(p.range() as unknown as [string, string]); }} className={chip(preset === p.id)}>{p.label}</button>)}
          </div>
          <label className="text-xs text-fg/50">Dari<input type="date" value={from} max={to} onChange={(e) => { setPreset("custom"); setRange([e.target.value, to]); }} className={`${inputClass} !mt-1`} /></label>
          <label className="text-xs text-fg/50">Sampai<input type="date" value={to} min={from} onChange={(e) => { setPreset("custom"); setRange([from, e.target.value]); }} className={`${inputClass} !mt-1`} /></label>
        </div>
      </section>

      {error && <ErrorNote message={error} onRetry={load} />}
      {loading && !data && <div className="flex justify-center py-10"><Spinner /></div>}

      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Pemasukan (perjanjian aktif)" value={data.totals.gross} />
            <Stat label="Bagian mitra" value={data.totals.partner} strong />
            <Stat label="Sudah dibayarkan" value={data.totals.paid} />
            <Stat label="Belum dibayarkan" value={data.totals.outstanding} note="Sisa yang perlu ditransfer ke mitra" />
          </div>

          {data.items.length === 0 && (
            <div className={`${panel} text-center text-sm text-fg/50`}>Belum ada perjanjian bagi hasil. Klik "+ Perjanjian baru", mis. "Kafe Senja — 20% dari semua penjualan booth teras".</div>
          )}

          {data.items.map((item) => (
            <section key={item.share.id} className={`${panel} ${item.share.active ? "" : "opacity-60"}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h4 className="font-display text-lg font-semibold">{item.share.partnerName} {!item.share.active && <span className="ml-1 rounded-full bg-fg/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-fg/55">Nonaktif</span>}</h4>
                  <p className="mt-0.5 text-xs text-fg/55">
                    {boothLabel(item.share)} · {item.share.fixedAmount ? `${rupiah(item.share.fixedAmount)} per sesi berbayar` : `${item.share.sharePercent}%`} untuk mitra · dihitung dari {item.share.basis === "net" ? `pemasukan bersih (biaya ${item.share.costPercent}% dipotong dulu)` : "pemasukan kotor"}
                    {(item.share.startsOn || item.share.endsOn) && ` · berlaku ${item.share.startsOn ?? "…"} s/d ${item.share.endsOn ?? "…"}`}
                  </p>
                  {item.share.boothMissing && <p className="mt-1 text-xs text-amber-600">Booth untuk perjanjian ini sudah dihapus, jadi tidak ada uang yang terhitung. Edit dan pilih booth lain.</p>}
                  {item.share.note && <p className="mt-1 text-xs text-fg/45">{item.share.note}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => openEdit(item.share)} className={ghostButton}>Edit</button>
                  <button type="button" onClick={() => void remove(item.share)} className={`${ghostButton} !text-red-500`}>Hapus</button>
                </div>
              </div>
              {item.share.active && (
                <>
                  <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
                    <Stat label="Pemasukan" value={item.gross} note={`${item.count} pembayaran${item.refunds ? ` · refund ${rupiah(item.refunds)}` : ""}`} />
                    <Stat label="Biaya dipotong" value={item.cost} />
                    <Stat label="Bagian mitra" value={item.partner} strong />
                    <Stat label="Bagian kita" value={item.owner} />
                    <Stat label="Sisa dibayar" value={item.outstanding} note={item.paid ? `Sudah ${rupiah(item.paid)}` : "Belum ada pembayaran"} />
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button type="button" disabled={item.partner <= 0} onClick={() => { setFormError(null); setSettle({ shareId: item.share.id, name: item.share.partnerName, amount: "", note: "", suggested: item.outstanding || item.partner }); }} className={primaryButton}>Catat pembayaran ke mitra</button>
                    <span className="text-xs text-fg/45">Periode {item.from} s/d {item.to}</span>
                  </div>
                  {item.settlements.length > 0 && (
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full min-w-[480px] text-sm">
                        <thead className="text-xs uppercase tracking-wider text-fg/45"><tr><th className="px-3 py-2 text-left">Periode</th><th className="px-3 py-2 text-right">Dibayar</th><th className="px-3 py-2 text-left">Catatan</th><th /></tr></thead>
                        <tbody>
                          {item.settlements.map((s) => (
                            <tr key={s.id} className="border-t border-fg/10">
                              <td className="px-3 py-2">{s.from} s/d {s.to}<span className="ml-2 text-xs text-fg/40">dicatat {new Date(s.paidAt).toLocaleDateString("id-ID")}</span></td>
                              <td className="px-3 py-2 text-right font-semibold">{rupiah(s.amount)}</td>
                              <td className="px-3 py-2 text-fg/55">{s.note ?? "-"}</td>
                              <td className="px-3 py-2 text-right"><button type="button" onClick={async () => { if (window.confirm("Hapus catatan pembayaran ini?")) { try { await api.deleteSettlement(s.id); load(); } catch (e) { setError((e as Error).message); } } }} className="text-xs text-red-500 hover:underline">Hapus</button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </section>
          ))}
        </>
      )}

      {editing && (
        <Modal title={editing.id ? "Edit perjanjian" : "Perjanjian bagi hasil baru"} onClose={() => setEditing(null)}>
          <div className="space-y-3 p-5">
            <label className="block text-xs text-fg/55">Nama mitra
              <input className={inputClass} value={editing.form.partnerName} onChange={(e) => setForm({ partnerName: e.target.value })} placeholder="mis. Kafe Senja" maxLength={80} />
            </label>
            <label className="block text-xs text-fg/55">Booth
              <Select className={inputClass} value={editing.form.boothId ?? "all"} onChange={(e) => setForm({ boothId: e.target.value === "all" ? null : e.target.value })}>
                <option value="all">Semua booth</option>
                {data?.booths.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </Select>
            </label>
            <label className="block text-xs text-fg/55">Cara hitung bagian mitra
              <Select className={inputClass} value={editing.form.fixedAmount === null ? "percent" : "fixed"} onChange={(e) => setForm({ fixedAmount: e.target.value === "fixed" ? 10000 : null })}>
                <option value="percent">Persentase dari pemasukan</option>
                <option value="fixed">Nominal tetap per sesi berbayar</option>
              </Select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              {editing.form.fixedAmount === null ? (
                <label className="block text-xs text-fg/55">Bagian mitra (%)
                  <input type="number" min={0} max={100} step={0.5} className={inputClass} value={editing.form.sharePercent} onChange={(e) => setForm({ sharePercent: Number(e.target.value) })} />
                </label>
              ) : (
                <label className="block text-xs text-fg/55">Bagian mitra per sesi (Rp)
                  <input type="number" min={0} step={1000} className={inputClass} value={editing.form.fixedAmount || ""} onChange={(e) => setForm({ fixedAmount: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
                </label>
              )}
              <label className="block text-xs text-fg/55">Dihitung dari
                <Select className={inputClass} value={editing.form.basis} onChange={(e) => setForm({ basis: e.target.value as "gross" | "net" })}>
                  <option value="gross">Pemasukan kotor</option>
                  <option value="net">Setelah biaya dipotong</option>
                </Select>
              </label>
            </div>
            {editing.form.basis === "net" && (
              <label className="block text-xs text-fg/55">Biaya dipotong dulu (%) <span className="text-fg/35">— mis. biaya gateway, tinta, kertas</span>
                <input type="number" min={0} max={100} step={0.5} className={inputClass} value={editing.form.costPercent} onChange={(e) => setForm({ costPercent: Number(e.target.value) })} />
              </label>
            )}
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs text-fg/55">Mulai berlaku <span className="text-fg/35">(opsional)</span>
                <input type="date" className={inputClass} value={editing.form.startsOn ?? ""} onChange={(e) => setForm({ startsOn: e.target.value || null })} />
              </label>
              <label className="block text-xs text-fg/55">Berakhir <span className="text-fg/35">(opsional)</span>
                <input type="date" className={inputClass} value={editing.form.endsOn ?? ""} onChange={(e) => setForm({ endsOn: e.target.value || null })} />
              </label>
            </div>
            <label className="block text-xs text-fg/55">Catatan
              <input className={inputClass} value={editing.form.note ?? ""} onChange={(e) => setForm({ note: e.target.value })} maxLength={300} placeholder="mis. dibayar tiap tanggal 5 ke rekening BCA" />
            </label>
            {editing.id && (
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editing.form.active !== false} onChange={(e) => setForm({ active: e.target.checked })} /> Perjanjian aktif</label>
            )}
            {formError && <p className="text-sm text-red-500">{formError}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setEditing(null)} className={ghostButton}>Batal</button>
              <button type="button" onClick={() => void save()} disabled={saving || !editing.form.partnerName.trim()} className={primaryButton}>{saving ? "Menyimpan…" : "Simpan"}</button>
            </div>
          </div>
        </Modal>
      )}

      {settle && (
        <Modal title={`Pembayaran ke ${settle.name}`} onClose={() => setSettle(null)}>
          <div className="space-y-3 p-5">
            <p className="text-sm text-fg/60">Periode <b>{from}</b> s/d <b>{to}</b>. Kosongkan jumlah untuk memakai bagian mitra hasil hitungan ({rupiah(settle.suggested)} belum dibayar).</p>
            <label className="block text-xs text-fg/55">Jumlah yang ditransfer (Rp)
              <input inputMode="numeric" className={inputClass} value={settle.amount} onChange={(e) => setSettle({ ...settle, amount: e.target.value })} placeholder={String(Math.round(settle.suggested))} />
            </label>
            <label className="block text-xs text-fg/55">Catatan
              <input className={inputClass} value={settle.note} onChange={(e) => setSettle({ ...settle, note: e.target.value })} maxLength={300} placeholder="mis. transfer BCA 5 Jan" />
            </label>
            {formError && <p className="text-sm text-red-500">{formError}</p>}
            <p className="text-xs text-fg/45">Ini hanya mencatat. Aplikasi tidak mentransfer uang.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSettle(null)} className={ghostButton}>Batal</button>
              <button type="button" onClick={() => void pay()} disabled={saving} className={primaryButton}>{saving ? "Menyimpan…" : "Catat"}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
