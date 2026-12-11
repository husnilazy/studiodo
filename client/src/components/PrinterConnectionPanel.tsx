import { useCallback, useEffect, useState } from "react";
import { CONNECTION_LABEL, STATUS_LABEL, connectionSupport, loadPrinterConnections } from "@/lib/printerConnection";
import type { StudiodoPrinterConnection } from "@/types/electron";

const DOT: Record<StudiodoPrinterConnection["status"], string> = { ready: "bg-emerald-500", offline: "bg-red-500", unknown: "bg-amber-400" };
const BUTTON = "rounded-lg border border-fg/15 px-3 py-2 text-xs font-medium hover:border-accent disabled:cursor-not-allowed disabled:opacity-40";

interface Props {
  /** The printer chosen for this booth; empty = the Windows default. */
  selected: string | null;
  defaultName?: string;
  onSelect: (name: string) => void;
  /** The list of printers changed or should be read again (the dropdown next to this panel). */
  onRefresh: () => void;
  connections: StudiodoPrinterConnection[] | null;
  loading: boolean;
}

/** One check shared by a page's printer dropdown and its connection panel. */
export function usePrinterConnections() {
  const [connections, setConnections] = useState<StudiodoPrinterConnection[] | null>(null);
  const [loading, setLoading] = useState(connectionSupport() === "app");
  const reload = useCallback(async () => {
    if (connectionSupport() !== "app") return;
    setLoading(true);
    setConnections(await loadPrinterConnections());
    setLoading(false);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { connections, loading, reload };
}

function WifiSetup({ onRefresh, loading }: { onRefresh: () => void; loading: boolean }) {
  const [address, setAddress] = useState("");
  const [checking, setChecking] = useState(false);
  const [answer, setAnswer] = useState<{ good: boolean; text: string } | null>(null);

  const check = async () => {
    if (!window.studiodo?.probePrinterHost) return;
    setChecking(true);
    setAnswer(null);
    try {
      const result = await window.studiodo.probePrinterHost(address);
      if (!result.ok) setAnswer({ good: false, text: result.error ?? "Alamat tidak bisa dicek." });
      else if (result.reachable) setAnswer({ good: true, text: "Ada perangkat yang menjawab sebagai printer di alamat ini. Lanjutkan ke langkah 3." });
      else setAnswer({ good: false, text: "Tidak ada jawaban. Pastikan printer menyala, berada di Wi-Fi yang sama dengan komputer ini, dan alamatnya benar." });
    } catch {
      setAnswer({ good: false, text: "Alamat tidak bisa dicek." });
    }
    setChecking(false);
  };

  return (
    <ol className="mt-3 list-decimal space-y-3 pl-5 text-xs leading-relaxed text-fg/65">
      <li>Sambungkan printer ke Wi-Fi yang <strong>sama</strong> dengan komputer ini, lewat tombol Wi-Fi/WPS di printer atau aplikasi bawaan merek printer (Epson: Epson Smart Panel atau Epson Installer).</li>
      <li>
        Opsional: cek apakah printer sudah terjangkau. Alamat IP bisa dilihat di lembar status jaringan printer atau di halaman perangkat router.
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input aria-label="Alamat IP printer" inputMode="decimal" value={address} onChange={(event) => setAddress(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void check(); }} placeholder="192.168.1.25" className="w-44 rounded-lg border border-fg/15 bg-fg/5 px-3 py-2 text-sm text-fg outline-none focus:border-accent" />
          <button type="button" onClick={() => void check()} disabled={checking || !address.trim()} className={BUTTON}>{checking ? "Mengecek…" : "Cek alamat"}</button>
        </div>
        {answer && <p role="status" className={`mt-1.5 font-medium ${answer.good ? "text-emerald-600" : "text-red-500"}`}>{answer.text}</p>}
      </li>
      <li>
        Pasang printer jaringannya di Windows. Pakai installer driver dari merek printer dan pilih sambungan <strong>Wi-Fi / jaringan</strong>, atau tambahkan dari pengaturan Windows.
        <div className="mt-2"><button type="button" onClick={() => void window.studiodo?.openPrinterSettings?.()} className={BUTTON}>Buka pengaturan printer Windows</button></div>
      </li>
      <li>
        Muat ulang daftar, lalu pilih entri berlabel <strong>Wi-Fi / jaringan</strong>. Entri kabel USB tetap ada sebagai entri terpisah. Setelah dipilih, jalankan Test print.
        <div className="mt-2"><button type="button" onClick={onRefresh} disabled={loading} className={BUTTON}>{loading ? "Membaca…" : "Muat ulang daftar"}</button></div>
      </li>
    </ol>
  );
}

/** Shows whether each printer is on a cable or on the network, and guides connecting one over Wi-Fi. */
export default function PrinterConnectionPanel({ selected, defaultName, onSelect, onRefresh, connections, loading }: Props) {
  const support = connectionSupport();
  if (support !== "app") {
    return (
      <p className="text-xs leading-relaxed text-fg/50">
        {support === "old-app"
          ? "Perbarui aplikasi STUDIODO di komputer ini untuk melihat printer tersambung lewat kabel atau Wi-Fi."
          : "Cek sambungan printer (kabel atau Wi-Fi) hanya jalan di aplikasi STUDIODO untuk Windows, bukan di browser. Aplikasi untuk tablet Android belum tersedia."}
      </p>
    );
  }

  const physical = (connections ?? []).filter((printer) => printer.kind !== "virtual");
  const activeName = selected || defaultName;
  const active = connections?.find((printer) => printer.name === activeName);

  return (
    <div className="space-y-3">
      <div aria-live="polite" className={`rounded-xl border p-3 ${active?.status === "offline" || active?.kind === "virtual" ? "border-red-400/40 bg-red-500/[0.06]" : "border-fg/10 bg-fg/[0.03]"}`}>
        {loading && !connections ? (
          <p className="text-sm text-fg/55">Membaca sambungan printer…</p>
        ) : !connections ? (
          <p className="text-sm text-fg/55">Sambungan printer tidak bisa dibaca dari Windows.</p>
        ) : !active ? (
          <p className="text-sm text-fg/55">{activeName ? `Printer "${activeName}" tidak ditemukan.` : "Belum ada printer dipilih."}</p>
        ) : (
          <>
            <p className="text-xs text-fg/50">Printer yang dipakai{selected ? "" : " (default Windows)"}: {active.name}</p>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm font-semibold">
              <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${DOT[active.status]}`} />
              {CONNECTION_LABEL[active.kind]}
              {active.kind !== "virtual" && <span className="font-normal text-fg/60">· {STATUS_LABEL[active.status]}</span>}
            </p>
            {(active.host || active.port) && <p className="mt-0.5 break-all text-[11px] text-fg/45">{active.host ? `Alamat ${active.host} · ` : ""}Port {active.port}</p>}
            {active.kind === "virtual" && <p className="mt-1 text-xs text-red-500">Ini tidak mencetak ke kertas. Pilih printer foto.</p>}
          </>
        )}
      </div>

      {physical.length > 0 && (
        <ul className="space-y-1.5">
          {physical.map((printer) => (
            <li key={printer.name} className="flex items-center gap-2.5 rounded-lg border border-fg/10 px-3 py-2">
              <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${DOT[printer.status]}`} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{printer.name}</span>
                <span className="block text-[11px] text-fg/50">{CONNECTION_LABEL[printer.kind]} · {STATUS_LABEL[printer.status]}</span>
              </span>
              {printer.name === activeName ? <span className="text-[11px] font-semibold text-accent">Dipakai</span> : <button type="button" onClick={() => onSelect(printer.name)} aria-label={`Pakai ${printer.name}`} className={BUTTON}>Pakai</button>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onRefresh} disabled={loading} className={BUTTON}>{loading ? "Membaca…" : "Cek ulang sambungan"}</button>
      </div>
      <p className="text-[11px] leading-relaxed text-fg/45">Windows tidak bisa membedakan printer jaringan yang memakai Wi-Fi atau kabel LAN. Status printer jaringan yang tanpa alamat IP juga tidak bisa dipastikan sebelum Test print.</p>

      <details className="rounded-xl border border-fg/10 p-3">
        <summary className="cursor-pointer text-sm font-semibold">Sambungkan printer lewat Wi-Fi</summary>
        <WifiSetup onRefresh={onRefresh} loading={loading} />
      </details>
    </div>
  );
}
