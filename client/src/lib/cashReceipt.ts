import { readCashReceiptEnabled, readReceiptPrinter } from "@/lib/receiptPrinter";

export interface CashSlip { brand: string; sessionCode: string; amount: number; code: string; at?: Date }

type Line = { text: string; size: number; bold?: boolean };

export function cashSlipLines(slip: CashSlip): Line[] {
  return [
    { text: slip.brand || "STUDIODO", size: 52, bold: true },
    { text: "BUKTI BAYAR TUNAI", size: 28, bold: true },
    { text: (slip.at ?? new Date()).toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }), size: 24 },
    { text: `Rp ${Math.round(slip.amount).toLocaleString("id-ID")}`, size: 56, bold: true },
    { text: `Kode sesi: ${slip.sessionCode}`, size: 30, bold: true },
    { text: `Kode cash: ${slip.code}`, size: 22 },
    { text: "Terima kasih", size: 24 },
  ];
}

/** Silent print on the booth's receipt printer; does nothing unless it was switched on in Admin → Printer. */
export async function printCashReceipt(slip: CashSlip): Promise<{ ok: boolean; error?: string }> {
  const printerName = readReceiptPrinter();
  if (!readCashReceiptEnabled() || !printerName || !window.studiodo?.printImage) return { ok: false };
  const lines = cashSlipLines(slip);
  const canvas = document.createElement("canvas");
  canvas.width = 850;
  canvas.height = lines.reduce((h, l) => h + l.size + 28, 80);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#111111";
  ctx.textAlign = "center";
  let y = 40;
  for (const line of lines) {
    y += line.size;
    ctx.font = `${line.bold ? "bold " : ""}${line.size}px sans-serif`;
    ctx.fillText(line.text, canvas.width / 2, y, canvas.width - 80);
    y += 28;
  }
  return window.studiodo.printImage({ dataUrl: canvas.toDataURL("image/jpeg", 0.95), printerName, copies: 1, pageSize: "receipt", fit: "contain" });
}
