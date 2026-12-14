import type { PosCatalog, PosOrder } from "@/lib/financeApi";
import { dateTime, methodLabel, rupiah } from "@/components/finance/shared";
import { readReceiptPrinter } from "@/lib/receiptPrinter";

// The small receipt: drawn on a canvas for the desktop app's silent receipt printer, or printed as HTML in a browser.

type Line = { left: string; right?: string; size?: number; bold?: boolean; center?: boolean } | "rule" | { code: string };

function receiptLines(order: PosOrder, header: string, footer: string, brand: string): Line[] {
  return [
    { left: brand, size: 52, bold: true, center: true },
    ...(header ? [{ left: header, size: 24, center: true } as Line] : []),
    "rule",
    { left: order.orderNumber, right: "", size: 24 },
    { left: dateTime(order.createdAt), size: 22 },
    ...(order.cashierName ? [{ left: `Kasir: ${order.cashierName}`, size: 22 } as Line] : []),
    ...(order.customerName ? [{ left: `Pelanggan: ${order.customerName}`, size: 22 } as Line] : []),
    "rule",
    ...order.items.map((i): Line => ({ left: `${i.qty}x ${i.name}`, right: rupiah(i.qty * i.unitPrice), size: 24 })),
    "rule",
    ...(order.discount ? [{ left: "Diskon", right: `-${rupiah(order.discount)}`, size: 24 } as Line] : []),
    { left: "TOTAL", right: rupiah(order.total), size: 34, bold: true },
    { left: "Bayar", right: methodLabel(order.paymentMethod), size: 24 },
    ...(order.cashReceived !== null ? [{ left: "Diterima", right: rupiah(order.cashReceived), size: 24 } as Line, { left: "Kembali", right: rupiah(order.changeGiven ?? 0), size: 24 } as Line] : []),
    ...(order.kioskVoucherCode ? ["rule" as Line, { code: order.kioskVoucherCode }, { left: "Masukkan kode ini di layar bayar booth.", size: 22, center: true } as Line, { left: "Berlaku sekali pakai.", size: 22, center: true } as Line] : []),
    ...(footer ? ["rule" as Line, { left: footer, size: 22, center: true } as Line] : []),
  ];
}

export async function printReceipt(order: PosOrder, settings: PosCatalog["settings"] | undefined, brand: string, printerName: string | null | undefined): Promise<{ ok: boolean; error?: string }> {
  const lines = receiptLines(order, settings?.receiptHeader ?? "", settings?.receiptFooter ?? "", brand || "STUDIODO");
  if (window.studiodo?.printImage) {
    const width = 850;
    const height = lines.reduce((h, l) => h + (l === "rule" ? 36 : "code" in l ? 150 : (l.size ?? 24) + 20), 120);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#111111";
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = 2;
    let y = 60;
    for (const line of lines) {
      if (line === "rule") {
        ctx.beginPath(); ctx.moveTo(60, y); ctx.lineTo(width - 60, y); ctx.stroke();
        y += 36;
      } else if ("code" in line) {
        ctx.setLineDash([10, 8]); ctx.strokeRect(60, y, width - 120, 120); ctx.setLineDash([]);
        ctx.textAlign = "center"; ctx.font = "bold 52px monospace"; ctx.fillText(line.code, width / 2, y + 78);
        y += 150;
      } else {
        const size = line.size ?? 24;
        y += size;
        ctx.font = `${line.bold ? "bold " : ""}${size}px sans-serif`;
        ctx.textAlign = line.center ? "center" : "left";
        const room = line.right ? width - 120 - ctx.measureText(line.right).width - 24 : width - 120;
        ctx.fillText(line.left, line.center ? width / 2 : 60, y, room);
        if (line.right) { ctx.textAlign = "right"; ctx.fillText(line.right, width - 60, y); }
        y += 20;
      }
    }
    return window.studiodo.printImage({ dataUrl: canvas.toDataURL("image/jpeg", 0.95), printerName: readReceiptPrinter() || (printerName ?? ""), copies: 1, pageSize: "receipt", fit: "contain" });
  }
  const escape = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[c]!);
  const html = lines.map((l) => l === "rule" ? "<hr>" : "code" in l ? `<div class="code">${escape(l.code)}</div>`
    : `<div class="row${l.center ? " center" : ""}${l.bold ? " bold" : ""}"><span>${escape(l.left)}</span>${l.right ? `<span>${escape(l.right)}</span>` : ""}</div>`).join("");
  const win = window.open("", "studiodo-receipt", "width=420,height=640");
  if (!win) return { ok: false, error: "Jendela cetak diblokir browser" };
  win.document.write(`<html><head><title>${escape(order.orderNumber)}</title><style>@page{size:72mm auto;margin:0}body{font-family:Arial,sans-serif;width:64mm;margin:0 auto;padding:4mm 0;font-size:12px}.row{display:flex;justify-content:space-between;gap:8px;margin:3px 0}.center{justify-content:center;text-align:center}.bold{font-weight:bold;font-size:15px}.code{font-size:19px;font-weight:bold;letter-spacing:2px;text-align:center;border:1px dashed #111;padding:10px 2px;margin:8px 0}</style></head><body>${html}</body></html>`);
  win.document.close();
  win.focus();
  win.print();
  return { ok: true };
}
