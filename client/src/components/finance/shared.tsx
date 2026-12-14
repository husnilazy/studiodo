import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/kiosk/Icons";
import type { BoothOption } from "@/lib/financeApi";

export const rupiah = (n: number) => `${n < 0 ? "−" : ""}Rp ${Math.abs(Math.round(n)).toLocaleString("id-ID")}`;
export const dateTime = (v: string | null | undefined) => (v ? new Date(v).toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "-");
/** Today in WIB as YYYY-MM-DD (the business day the server uses). */
export const wibToday = (offsetDays = 0) => new Date(Date.now() + 7 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
export const boothName = (b: BoothOption) => b.label || `Booth ${b.id.slice(0, 4)}`;

export function methodLabel(method: string, provider?: string | null) {
  if (method === "qris" && provider) return `QRIS ${provider.toUpperCase()}`;
  const labels: Record<string, string> = { qris: "QRIS kasir", cash: "Cash", transfer: "Transfer", other: "Lainnya", unknown: "Tidak diketahui", voucher: "Voucher", cash_code: "Kode cash", event: "Event gratis", offline: "Offline", doku: "QRIS DOKU" };
  return labels[method] ?? method;
}
export const sourceLabel = (source: string) => ({ session: "Sesi foto", additional_print: "Cetak tambahan", pos_order: "Kasir", cash_invoice: "Invoice cash", refund: "Refund" }[source] ?? source);
export const FLAG_LABEL: Record<string, string> = { duplicate: "Bayar ganda — cek", underpaid: "Kurang bayar — cek", sandbox: "Uji coba (sandbox)", pending: "Menunggu", expired: "Kedaluwarsa", failed: "Gagal" };

export function Badge({ tone, children }: { tone: "ok" | "warn" | "bad" | "mute"; children: ReactNode }) {
  const tones = { ok: "bg-emerald-500/15 text-emerald-600", warn: "bg-amber-500/15 text-amber-600", bad: "bg-red-500/15 text-red-500", mute: "bg-fg/10 text-fg/55" };
  return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase ${tones[tone]}`}>{children}</span>;
}

export const chip = (active: boolean) => `whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-semibold transition ${active ? "bg-fg text-canvas shadow-md" : "text-fg/55 hover:text-fg"}`;
export const primaryButton = "inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40";
export const ghostButton = "inline-flex items-center justify-center gap-2 rounded-xl border border-fg/15 px-4 py-2.5 text-sm font-medium text-fg/75 transition hover:border-accent/60 hover:text-fg disabled:opacity-40";

/** Portal to <body>: the dashboards animate their pages with transforms, which would trap a position:fixed dialog. */
export function Modal({ title, onClose, children, wide = false }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" className={`flex max-h-[92vh] w-full flex-col overflow-hidden rounded-3xl border border-fg/10 bg-surface text-[var(--kiosk-text)] shadow-2xl ${wide ? "max-w-[860px]" : "max-w-[520px]"}`}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-fg/10 px-5 py-4">
          <h3 className="min-w-0 font-display text-lg font-semibold">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Tutup" className="rounded-full border border-fg/10 px-3 py-1 text-sm text-fg/60 hover:text-fg">Tutup</button>
        </div>
        <div className="min-h-0 overflow-y-auto p-5">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-400/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">
      <span className="flex items-center gap-2"><Icon name="warning" className="h-4 w-4" />{message}</span>
      {onRetry && <button type="button" onClick={onRetry} className="font-semibold underline">Coba lagi</button>}
    </div>
  );
}

export function downloadCsv(filename: string, rows: (string | number | null)[][]) {
  // A leading =, +, - or @ would be run as a formula by spreadsheet apps (names and codes are typed by people).
  const cell = (v: string | number | null) => {
    let text = String(v ?? "");
    if (typeof v === "string" && /^[=+\-@\t]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  const url = URL.createObjectURL(new Blob(["﻿" + rows.map((r) => r.map(cell).join(",")).join("\n")], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
