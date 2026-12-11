import { describe, expect, it } from "vitest";
import { buildReceipt, wrapText, type ReceiptOrder } from "./voucherReceipt";

const order: ReceiptOrder = {
  orderNumber: "KSR-20261129-001",
  items: [{ name: "Paket Strip", qty: 1, unitPrice: 25000 }, { name: "Frame custom · Rina", qty: 1, unitPrice: 5000 }],
  discount: 0,
  total: 30000,
  paymentMethod: "cash",
  cashReceived: 50000,
  changeGiven: 20000,
  customerName: "Rina",
  kioskVoucherCode: "CASH-AF6D9C71",
  createdAt: "2026-11-29T05:21:00.000Z",
};
const shop = { brandName: "Studio Uji", header: "  Jl. Contoh 1 ", footer: "", cashierName: "Kru", frameName: "Wedding Rina" };
const flat = (rows: [string, string][]) => rows.map(([a, b]) => `${a}=${b}`.replace(/\s/g, " "));

describe("buildReceipt", () => {
  it("carries the sale, the code and the frame it opens", () => {
    const receipt = buildReceipt(order, shop);
    expect(receipt.title).toBe("Studio Uji");
    expect(receipt.header).toBe("Jl. Contoh 1");
    expect(receipt.code).toBe("CASH-AF6D9C71");
    expect(flat(receipt.details)).toContain("No=KSR-20261129-001");
    expect(flat(receipt.details)).toContain("Pelanggan=Rina");
    expect(receipt.lines).toHaveLength(2);
    expect(flat(receipt.totals)).toEqual(expect.arrayContaining([expect.stringMatching(/^TOTAL=.*30\.000/), "Bayar=Tunai", expect.stringMatching(/^Kembalian=.*20\.000/)]));
    expect(receipt.instructions.join(" ")).toContain("Wedding Rina");
  });

  it("leaves cash lines out of a QRIS sale and shows a discount only when there is one", () => {
    const labels = (o: ReceiptOrder) => buildReceipt(o, shop).totals.map(([label]) => label);
    expect(labels({ ...order, paymentMethod: "qris", cashReceived: null, changeGiven: null })).toEqual(["TOTAL", "Bayar"]);
    expect(labels({ ...order, discount: 2000 })[0]).toBe("Diskon");
  });

  it("never prints a slip without a voucher code", () => {
    expect(() => buildReceipt({ ...order, kioskVoucherCode: null }, shop)).toThrow(/voucher/);
  });
});

describe("wrapText", () => {
  const max10 = (s: string) => s.length <= 10;
  it("wraps at words and cuts a word wider than the paper", () => {
    expect(wrapText("satu dua tiga empat", max10)).toEqual(["satu dua", "tiga empat"]);
    expect(wrapText("abcdefghijklmnop x", max10)).toEqual(["abcdefghij", "klmnop x"]);
    expect(wrapText("", max10)).toEqual([]);
  });
});
