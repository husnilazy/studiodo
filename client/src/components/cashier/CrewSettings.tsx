import { useCallback, useEffect, useState } from "react";
import Select from "@/components/Select";
import { inputClass, panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import type { BoothOption, CrewAccount, FinanceApi } from "@/lib/financeApi";
import { Badge, ErrorNote, boothName, dateTime, ghostButton, primaryButton } from "@/components/finance/shared";

const EMPTY = { name: "", login: "", password: "", kioskKeyId: "" };
const failed = (title: string) => (e: unknown) => pushToast({ type: "error", title, sub: e instanceof Error ? e.message : undefined });

/** Owner only: cashier accounts and the supervisor PIN that guards refunds. */
export default function CrewSettings({ api, booths, hasPin, onPinSaved }: { api: FinanceApi; booths: BoothOption[]; hasPin: boolean; onPinSaved: () => void }) {
  const [crew, setCrew] = useState<CrewAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState(EMPTY);
  const [pin, setPin] = useState("");

  const load = useCallback(() => { setError(null); api.crew().then(setCrew).catch((e: Error) => setError(e.message)); }, [api]);
  useEffect(load, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createCrew(draft);
      setDraft(EMPTY);
      load();
      pushToast({ type: "success", title: "Akun kasir dibuat" });
    } catch (err) { failed("Gagal membuat akun")(err); }
  };
  const update = (id: string, body: Record<string, unknown>, done: string) => api.updateCrew(id, body).then(() => { load(); pushToast({ type: "success", title: done }); }).catch(failed("Gagal menyimpan"));
  const resetPassword = (c: CrewAccount) => {
    const next = window.prompt(`Password baru untuk ${c.name} (minimal 8 karakter):`);
    if (next) void update(c.id, { password: next }, "Password diganti");
  };
  const remove = (c: CrewAccount) => {
    if (!window.confirm(`Hapus akun kasir ${c.name}? Riwayat penjualannya tetap ada.`)) return;
    api.deleteCrew(c.id).then(load).catch(failed("Gagal menghapus"));
  };
  const savePin = async () => {
    try { await api.saveSettings({ supervisorPin: pin }); setPin(""); onPinSaved(); pushToast({ type: "success", title: "PIN supervisor tersimpan" }); }
    catch (err) { failed("Gagal menyimpan PIN")(err); }
  };

  return (
    <div className="space-y-3">
      <section className={panel}>
        <h3 className="font-display text-lg font-semibold">Akun kasir / crew</h3>
        <p className="mt-1 text-sm text-fg/55">Setiap crew masuk dengan akunnya sendiri lewat “Masuk sebagai kasir” di layar login. Mereka hanya bisa memakai Kasir dan melihat transaksi booth tempatnya bertugas.</p>
        <p className="mt-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600">Aplikasi ini mengingat login pemilik. Di komputer yang dipakai crew, keluar dulu dari akun pemilik (menu samping → Lainnya → “Serahkan ke kasir”).</p>
        {error && <div className="mt-3"><ErrorNote message={error} onRetry={load} /></div>}
        <ul className="mt-3 space-y-2">
          {crew?.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-fg/10 bg-fg/[0.03] px-4 py-3">
              <div className="min-w-[180px] flex-1">
                <p className="font-semibold">{c.name} <span className="font-normal text-fg/45">· {c.login}</span></p>
                <p className="text-xs text-fg/45">{c.lastLoginAt ? `Terakhir masuk ${dateTime(c.lastLoginAt)}` : "Belum pernah masuk"}</p>
              </div>
              <Select className={`${inputClass} !mt-0 !w-44`} value={c.kioskKeyId ?? ""} onChange={(e) => e.target.value && update(c.id, { kioskKeyId: e.target.value }, "Booth diganti")}>
                {!booths.some((b) => b.id === c.kioskKeyId) && <option value={c.kioskKeyId ?? ""}>Belum ada booth</option>}
                {booths.map((b) => <option key={b.id} value={b.id}>{boothName(b)}</option>)}
              </Select>
              <Badge tone={c.active ? "ok" : "mute"}>{c.active ? "Aktif" : "Nonaktif"}</Badge>
              <button type="button" className={ghostButton} onClick={() => update(c.id, { active: !c.active }, c.active ? "Akun dinonaktifkan" : "Akun diaktifkan")}>{c.active ? "Nonaktifkan" : "Aktifkan"}</button>
              <button type="button" className={ghostButton} onClick={() => resetPassword(c)}>Ganti password</button>
              <button type="button" className="text-sm text-red-500" onClick={() => remove(c)}>Hapus</button>
            </li>
          ))}
          {crew?.length === 0 && <li className="text-sm text-fg/45">Belum ada akun kasir.</li>}
        </ul>
        <form onSubmit={create} className="mt-4 grid items-end gap-3 border-t border-fg/10 pt-4 sm:grid-cols-2 xl:grid-cols-5">
          <label className="text-sm text-fg/60">Nama<input className={inputClass} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
          <label className="text-sm text-fg/60">Username<input className={inputClass} autoComplete="off" placeholder="rani.studio" value={draft.login} onChange={(e) => setDraft({ ...draft, login: e.target.value.toLowerCase().trim() })} /></label>
          <label className="text-sm text-fg/60">Password<input className={inputClass} type="password" autoComplete="new-password" placeholder="Min. 8 karakter" value={draft.password} onChange={(e) => setDraft({ ...draft, password: e.target.value })} /></label>
          <label className="text-sm text-fg/60">Booth tugas<Select className={inputClass} value={draft.kioskKeyId} onChange={(e) => setDraft({ ...draft, kioskKeyId: e.target.value })}><option value="">Pilih booth</option>{booths.map((b) => <option key={b.id} value={b.id}>{boothName(b)}</option>)}</Select></label>
          <button type="submit" className={primaryButton} disabled={!draft.name || !draft.login || draft.password.length < 8 || !draft.kioskKeyId}>Tambah kasir</button>
        </form>
      </section>

      <section className={panel}>
        <h3 className="font-display text-lg font-semibold">PIN supervisor</h3>
        <p className="mt-1 text-sm text-fg/55">{hasPin ? "PIN sudah diatur. Setiap refund meminta PIN ini." : "Belum ada PIN. Selama kosong, crew tidak bisa melakukan refund sama sekali."}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input className={`${inputClass} !mt-0 !w-48`} type="password" inputMode="numeric" autoComplete="new-password" aria-label="PIN supervisor baru" placeholder={hasPin ? "PIN baru" : "4–8 angka"} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
          <button type="button" className={primaryButton} disabled={pin.length < 4} onClick={savePin}>Simpan PIN</button>
        </div>
      </section>
    </div>
  );
}
