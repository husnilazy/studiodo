import { useState } from "react";
import { api } from "@/lib/api";
import { getKioskKey } from "@/lib/apiConfig";
import { eventOwnedKeys, useBoothConfig, getDesignScope, setDesignScope, syncBoothConfigFromServer, type DesignScope } from "@/lib/boothConfigStore";
import { pushToast } from "@/lib/toastStore";

/** Above the design screens: does a change apply to this booth only, or to every booth? */
export default function DesignScopeBar() {
  const [scope, setScope] = useState<DesignScope>(getDesignScope);
  const [busy, setBusy] = useState(false);
  const paired = Boolean(getKioskKey());
  const eventName = useBoothConfig((state) => (state.config.eventEnabled ? state.config.eventName : ""));
  const owned = eventName ? eventOwnedKeys() : [];

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); }
    catch (error) { pushToast({ type: "error", title: "Gagal memuat desain", sub: error instanceof Error ? error.message : undefined }); }
    finally { setBusy(false); }
  };
  const pick = (next: DesignScope) => run(async () => { setScope(next); await setDesignScope(next); });
  const reset = () => run(async () => {
    if (!window.confirm("Hapus desain khusus booth ini dan ikuti desain utama lagi?")) return;
    await api.clearBoothDesign();
    await syncBoothConfigFromServer();
    pushToast({ type: "success", title: "Booth ini kembali memakai desain utama" });
  });

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-fg/10 bg-surface px-4 py-3 text-sm">
      <span className="font-medium">Perubahan desain berlaku untuk:</span>
      {owned.length > 0 && (
        <p className="order-last w-full rounded-xl bg-amber-400/15 px-3 py-2 text-xs text-fg/75">
          Event "{eventName}" sedang menimpa {owned.includes("idleCoverUrl") ? "cover layar awal" : "sebagian tampilan"} booth ini. Yang berasal dari event tidak bisa dihapus di sini: ubah lewat menu Event → Atur event (Branding / Tampilan & mode sesi).
        </p>
      )}
      {paired ? (
        <>
          <div className="flex gap-1 rounded-full border border-fg/10 bg-fg/[0.05] p-1">
            {([["booth", "Booth ini saja"], ["all", "Semua booth"]] as const).map(([id, label]) => (
              <button key={id} type="button" disabled={busy} onClick={() => void pick(id)} className={`rounded-full px-4 py-1.5 text-xs font-semibold ${scope === id ? "bg-accent text-white" : "text-fg/55"}`}>{label}</button>
            ))}
          </div>
          {scope === "booth" && <button type="button" disabled={busy} onClick={() => void reset()} className="ml-auto rounded-lg border border-fg/15 px-3 py-1.5 text-xs">Samakan dengan desain utama</button>}
        </>
      ) : (
        <span className="text-fg/55">Semua booth. Untuk desain khusus satu booth, buka Admin di komputer booth itu.</span>
      )}
    </div>
  );
}
