import { useCallback, useEffect, useState } from "react";
import Select from "@/components/Select";
import { inputClass, panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import type { BoothOption, FinanceApi, PosTicket } from "@/lib/financeApi";
import { Badge, ErrorNote, boothName, ghostButton, primaryButton } from "@/components/finance/shared";

const waited = (iso: string) => { const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000)); return m < 1 ? "baru" : `${m} mnt`; };
const STATUS: Record<PosTicket["status"], { label: string; tone: "ok" | "warn" | "bad" | "mute" }> = {
  waiting: { label: "Menunggu", tone: "warn" }, called: { label: "Dipanggil", tone: "ok" }, serving: { label: "Dilayani", tone: "ok" }, done: { label: "Selesai", tone: "mute" }, skipped: { label: "Dilewati", tone: "mute" },
};

/** The same daily queue as the web cashier. A cashier sees the tickets of their booth and the ones not yet sent to a booth. */
export default function QueuePanel({ api, role, booths, drawerBoothId }: { api: FinanceApi; role: "owner" | "crew"; booths: BoothOption[]; drawerBoothId: string | null }) {
  const [tickets, setTickets] = useState<PosTicket[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [booth, setBooth] = useState(drawerBoothId ?? booths[0]?.id ?? "");
  const [form, setForm] = useState({ name: "", wa: "", size: "1" });
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => api.queue().then((t) => { setTickets(t); setError(null); }).catch((e: Error) => setError(e.message)), [api]);
  // Several devices share the board, so it re-reads every few seconds (paused while the window is hidden).
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try { await action(); }
    catch (e) { pushToast({ type: "error", title: "Antrean gagal diperbarui", sub: e instanceof Error ? e.message : undefined }); }
    finally { await refresh(); setBusy(false); }
  };
  const move = (t: PosTicket, status: PosTicket["status"], withBooth = false) => run(() => api.updateTicket(t.id, { status, ...(withBooth && booth ? { kioskKeyId: booth } : {}) }));
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => { await api.addTicket({ customerName: form.name, customerWhatsapp: form.wa, partySize: Number(form.size) || 1 }); setForm({ name: "", wa: "", size: "1" }); });
  };
  const nameOf = (id: string | null) => { const b = booths.find((x) => x.id === id); return b ? boothName(b) : null; };

  const open = tickets?.filter((t) => t.status === "waiting" || t.status === "called" || t.status === "serving") ?? [];
  const closed = (tickets?.length ?? 0) - open.length;
  return (
    <div className="space-y-3">
      <section className={`${panel} flex flex-wrap items-end gap-3`}>
        <form onSubmit={add} className="flex flex-1 flex-wrap items-end gap-2">
          <label className="min-w-[160px] flex-1 text-sm text-fg/60">Nama<input className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="text-sm text-fg/60">WhatsApp<input className={`${inputClass} block !w-44`} inputMode="tel" value={form.wa} onChange={(e) => setForm({ ...form, wa: e.target.value })} /></label>
          <label className="text-sm text-fg/60">Orang<input className={`${inputClass} block !w-20`} inputMode="numeric" value={form.size} onChange={(e) => setForm({ ...form, size: e.target.value.replace(/\D/g, "").slice(0, 2) })} /></label>
          <button type="submit" className={ghostButton} disabled={busy}>Tambah antrean</button>
        </form>
        {role === "owner" && booths.length > 0 && (
          <label className="text-sm text-fg/60">Panggil ke<Select className={`${inputClass} block !w-44`} value={booth} onChange={(e) => setBooth(e.target.value)}>{booths.map((b) => <option key={b.id} value={b.id}>{boothName(b)}</option>)}</Select></label>
        )}
        <button type="button" className={primaryButton} disabled={busy || !open.some((t) => t.status === "waiting")} onClick={() => run(() => api.callNext(booth || null))}>Panggil berikutnya</button>
      </section>

      {error && <ErrorNote message={error} onRetry={() => void refresh()} />}
      <section className={panel}>
        <h3 className="font-display text-lg font-semibold">Antrean hari ini</h3>
        <ul className="mt-2 divide-y divide-fg/10">
          {open.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-3 py-3">
              <span className="w-20 font-display text-xl font-semibold">{t.label}</span>
              <div className="min-w-[160px] flex-1 text-sm">
                <p className="font-medium">{t.customerName ?? "Tanpa nama"} <span className="text-fg/45">· {t.partySize} orang</span></p>
                <p className="text-xs text-fg/45">{waited(t.createdAt)}{nameOf(t.kioskKeyId) ? ` · ${nameOf(t.kioskKeyId)}` : ""}</p>
              </div>
              <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
              <div className="flex flex-wrap gap-2">
                {t.status === "waiting" && <button type="button" className={ghostButton} disabled={busy} onClick={() => move(t, "called", true)}>Panggil</button>}
                {t.status === "called" && <button type="button" className={ghostButton} disabled={busy} onClick={() => move(t, "serving", true)}>Mulai layani</button>}
                {t.status !== "waiting" && <button type="button" className={ghostButton} disabled={busy} onClick={() => move(t, "done")}>Selesai</button>}
                <button type="button" className="text-sm text-fg/50 hover:text-red-500" disabled={busy} onClick={() => move(t, "skipped")}>Lewati</button>
              </div>
            </li>
          ))}
          {tickets && open.length === 0 && <li className="py-6 text-center text-sm text-fg/40">Tidak ada yang mengantre.</li>}
        </ul>
        {closed > 0 && <p className="mt-2 text-xs text-fg/45">{closed} tiket sudah selesai atau dilewati hari ini.</p>}
      </section>
    </div>
  );
}
