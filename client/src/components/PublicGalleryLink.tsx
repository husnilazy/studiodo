import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { api } from "@/lib/api";
import { panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";

/** Admin → Event → Galeri: the one link (and QR) anyone can open to find and download the framed results. */
export default function PublicGalleryLink({ eventId }: { eventId: string }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [qr, setQr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { api.getPublicGallery(eventId).then((r) => setUrl(r?.url ?? null)).catch(() => setUrl(null)); }, [eventId]);
  useEffect(() => { if (url) QRCode.toDataURL(url, { width: 600, margin: 1 }).then(setQr).catch(() => setQr("")); else setQr(""); }, [url]);

  const set = async (enabled: boolean) => {
    if (!window.confirm(enabled ? "Buat link publik? Siapa pun yang punya link bisa melihat dan mengunduh semua hasil foto berframe di event ini." : "Matikan link publik? Link dan QR yang sudah dibagikan tidak bisa dibuka lagi.")) return;
    setBusy(true);
    try { setUrl((await api.setPublicGallery(eventId, enabled))?.url ?? null); }
    catch (e) { pushToast({ type: "error", title: "Gagal mengubah link publik", sub: e instanceof Error ? e.message : undefined }); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(url!); pushToast({ type: "success", title: "Link disalin" }); } catch { pushToast({ type: "error", title: "Tidak bisa menyalin link" }); }
  };
  const button = "rounded-xl border border-fg/15 px-4 py-2 text-sm font-medium disabled:opacity-50";

  if (url === undefined) return null;
  return (
    <div className={`${panel} flex flex-wrap items-center gap-4`}>
      {qr && <img src={qr} alt="QR galeri publik" className="h-28 w-28 rounded-xl bg-white p-1" />}
      <div className="min-w-0 flex-1">
        <h3 className="font-semibold">Link galeri publik</h3>
        <p className="text-sm text-fg/55">{url ? "Aktif. Tamu membuka link atau scan QR, mencari fotonya sendiri, lalu mengunduh. Hanya hasil berframe yang tampil." : "Untuk tamu yang lupa fotonya yang mana: satu halaman berisi semua hasil berframe, bisa diunduh siapa pun yang punya link."}</p>
        {url && <p className="mt-1 truncate font-mono text-xs text-accent">{url}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          {!url && <button type="button" onClick={() => void set(true)} disabled={busy} className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Buat link publik</button>}
          {url && <>
            <button type="button" onClick={() => void copy()} className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-white">Salin link</button>
            <a href={url} target="_blank" rel="noreferrer" className={button}>Buka</a>
            {qr && <a href={qr} download="qr-galeri.png" className={button}>Unduh QR</a>}
            <button type="button" onClick={() => void set(false)} disabled={busy} className={`${button} text-red-400`}>Matikan link</button>
          </>}
        </div>
      </div>
    </div>
  );
}
