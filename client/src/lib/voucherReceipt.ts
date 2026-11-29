// The customer's slip after buying a custom frame: what was paid, and the voucher code to type at the booth.
// buildReceipt() decides WHAT is on it (pure, tested); drawReceipt() turns that into a 72 × 120 mm picture for the printer.

import { rupiah } from "./crmFormat";
import { SALE_METHODS } from "./customFrameSale";

export interface ReceiptOrder {
  orderNumber: string;
  items: { name: string; qty: number; unitPrice: number }[];
  discount: number;
  total: number;
  paymentMethod: string;
  cashReceived: number | null;
  changeGiven: number | null;
  customerName: string | null;
  kioskVoucherCode: string | null;
  createdAt: string;
}

export interface ReceiptShop {
  brandName: string;
  /** From the Kasir settings; may be empty. */
  header: string;
  footer: string;
  cashierName: string;
  frameName: string;
}

export interface Receipt {
  title: string;
  header: string;
  details: [string, string][];
  lines: [string, string][];
  totals: [string, string][];
  code: string;
  instructions: string[];
  footer: string;
}

export function buildReceipt(order: ReceiptOrder, shop: ReceiptShop): Receipt {
  if (!order.kioskVoucherCode) throw new Error("Transaksi ini tidak punya kode voucher");
  const method = SALE_METHODS.find((item) => item.id === order.paymentMethod)?.label ?? order.paymentMethod;
  const when = new Date(order.createdAt);
  const details: [string, string][] = [
    ["No", order.orderNumber],
    ["Waktu", Number.isNaN(when.getTime()) ? "-" : when.toLocaleString("id-ID", { dateStyle: "short", timeStyle: "short" })],
    ["Kasir", shop.cashierName || "-"],
  ];
  if (order.customerName) details.push(["Pelanggan", order.customerName]);
  const totals: [string, string][] = [];
  if (order.discount > 0) totals.push(["Diskon", `- ${rupiah(order.discount)}`]);
  totals.push(["TOTAL", rupiah(order.total)], ["Bayar", method]);
  if (order.cashReceived !== null) totals.push(["Tunai diterima", rupiah(order.cashReceived)], ["Kembalian", rupiah(order.changeGiven ?? 0)]);
  return {
    title: shop.brandName || "STUDIODO",
    header: shop.header.trim(),
    details,
    lines: order.items.map((item) => [item.qty > 1 ? `${item.qty}× ${item.name}` : item.name, rupiah(item.unitPrice * item.qty)]),
    totals,
    code: order.kioskVoucherCode,
    instructions: ["Masukkan kode ini di layar pembayaran kiosk.", `Sesi langsung memakai frame “${shop.frameName}”.`, "Hanya bisa dipakai satu kali."],
    footer: shop.footer.trim(),
  };
}

/** Breaks text into lines that fit; a single word wider than the paper is cut. */
export function wrapText(text: string, fits: (candidate: string) => boolean): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (fits(joined)) { line = joined; continue; }
    if (line) lines.push(line);
    while (!fits(word) && word.length > 1) {
      let cut = word.length - 1;
      while (cut > 1 && !fits(word.slice(0, cut))) cut -= 1;
      lines.push(word.slice(0, cut));
      word = word.slice(cut);
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

const WIDTH = 850; // 72 mm at 300 dpi
const MIN_HEIGHT = 1417; // 120 mm
const MARGIN = 44;

function paint(context: CanvasRenderingContext2D, receipt: Receipt): number {
  const inner = WIDTH - MARGIN * 2;
  let y = 40;
  context.fillStyle = "#000000";
  context.strokeStyle = "#000000";
  context.lineWidth = 2;
  context.textBaseline = "top";
  const font = (size: number, bold = false) => { context.font = `${bold ? "bold " : ""}${size}px sans-serif`; };
  const fits = (width: number) => (candidate: string) => context.measureText(candidate).width <= width;
  const centered = (text: string, size: number, bold = false) => {
    font(size, bold);
    context.textAlign = "center";
    for (const line of wrapText(text, fits(inner))) {
      context.fillText(line, WIDTH / 2, y);
      y += Math.round(size * 1.3);
    }
  };
  const pair = (left: string, right: string, size: number, bold = false) => {
    font(size, bold);
    const rightWidth = Math.min(context.measureText(right).width, inner * 0.62);
    const leftLines = wrapText(left, fits(inner - rightWidth - 24));
    context.textAlign = "left";
    leftLines.forEach((line, index) => context.fillText(line, MARGIN, y + index * Math.round(size * 1.25)));
    context.textAlign = "right";
    context.fillText(right, WIDTH - MARGIN, y, inner * 0.62);
    y += Math.max(1, leftLines.length) * Math.round(size * 1.25) + 6;
  };
  const rule = () => {
    y += 10;
    context.beginPath();
    context.moveTo(MARGIN, y);
    context.lineTo(WIDTH - MARGIN, y);
    context.stroke();
    y += 18;
  };

  centered(receipt.title, 50, true);
  if (receipt.header) centered(receipt.header, 26);
  rule();
  for (const [label, value] of receipt.details) pair(label, value, 27);
  rule();
  for (const [name, amount] of receipt.lines) pair(name, amount, 29);
  rule();
  for (const [label, value] of receipt.totals) pair(label, value, label === "TOTAL" ? 38 : 27, label === "TOTAL");
  y += 20;
  const boxTop = y;
  y += 22;
  centered("KODE VOUCHER", 24, true);
  context.font = "bold 66px monospace";
  context.textAlign = "center";
  context.fillText(receipt.code, WIDTH / 2, y + 8, inner - 30);
  y += 100;
  context.setLineDash([12, 9]);
  context.strokeRect(MARGIN, boxTop, inner, y - boxTop);
  context.setLineDash([]);
  y += 22;
  for (const text of receipt.instructions) centered(text, 26);
  if (receipt.footer) {
    y += 16;
    centered(receipt.footer, 26);
  }
  return y + 40;
}

/** The slip as a JPEG data URL, at least 72 × 120 mm and taller only when the text needs it. */
export function drawReceipt(receipt: Receipt): string {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = MIN_HEIGHT * 2;
  const probe = canvas.getContext("2d");
  if (!probe) throw new Error("Canvas struk tidak tersedia");
  const used = paint(probe, receipt);
  canvas.height = Math.max(MIN_HEIGHT, Math.ceil(used)); // resizing clears the canvas
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  paint(context, receipt);
  return canvas.toDataURL("image/jpeg", 0.95);
}
