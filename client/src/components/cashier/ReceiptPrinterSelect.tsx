import { useEffect, useState } from "react";
import { inputClass } from "@/lib/adminUi";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { readReceiptPrinter, saveReceiptPrinter } from "@/lib/receiptPrinter";

/** Desktop only: where receipts come out. A remembered printer that is gone falls back to the photo printer. */
export default function ReceiptPrinterSelect() {
  const photoPrinter = useBoothConfig((s) => s.config.printerName);
  const [printers, setPrinters] = useState<{ name: string; displayName: string }[]>([]);
  const [printer, setPrinter] = useState(readReceiptPrinter);

  useEffect(() => {
    window.studiodo?.listPrinters?.().then((r) => {
      setPrinters(r.printers);
      setPrinter((current) => (current && !r.printers.some((p) => p.name === current) ? "" : current));
    }).catch(() => undefined);
  }, []);

  if (!window.studiodo?.printImage) return null;
  return (
    <label className="flex items-center gap-2 text-fg/50">
      Printer struk
      {/* A native select: the list comes from Windows and is only shown in the desktop app. */}
      <select className={`${inputClass} !mt-0 !w-52`} value={printer} onChange={(e) => { setPrinter(e.target.value); saveReceiptPrinter(e.target.value); }}>
        <option value="">Printer foto{photoPrinter ? ` (${photoPrinter})` : ""}</option>
        {printers.map((p) => <option key={p.name} value={p.name}>{p.displayName || p.name}</option>)}
      </select>
    </label>
  );
}
