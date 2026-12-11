// Selling a customer's own frame from the Admin: one Kasir sale of "a photo package + that frame", which gives back a
// single-use voucher bound to the frame. The server prices everything from the database (server/lib/pos.ts); the numbers here
// only show the cashier what to collect and stop an obviously incomplete form.

export type SaleMethod = "cash" | "qris" | "transfer" | "other";

export const SALE_METHODS: { id: SaleMethod; label: string }[] = [
  { id: "cash", label: "Tunai" },
  { id: "qris", label: "QRIS" },
  { id: "transfer", label: "Transfer" },
  { id: "other", label: "Lainnya" },
];

export interface SaleForm {
  frameId: string;
  packageId: string;
  method: SaleMethod;
  /** As typed; only used for cash. */
  cashReceived: string;
  customerName: string;
  customerWhatsapp: string;
}

export const saleTotal = (packagePrice: number, framePrice: number) => Math.round(packagePrice) + Math.round(framePrice);

/** Digits only: "50.000" and "Rp 50.000" both mean 50000. */
export const parseRupiah = (text: string) => Number(text.replace(/[^0-9]/g, "") || 0);

/** Why the sale cannot be recorded yet, or null when it can. */
export function saleProblem(form: SaleForm, total: number): string | null {
  if (!form.packageId) return "Pilih paket foto";
  if (form.method === "cash" && parseRupiah(form.cashReceived) < total) return "Uang diterima kurang dari total";
  return null;
}

export function orderBody(form: SaleForm) {
  return {
    items: [
      { type: "package", refId: form.packageId, qty: 1 },
      { type: "frame", refId: form.frameId, qty: 1 },
    ],
    discount: 0,
    paymentMethod: form.method,
    cashReceived: form.method === "cash" ? parseRupiah(form.cashReceived) : null,
    customerName: form.customerName.trim(),
    customerWhatsapp: form.customerWhatsapp.trim(),
  };
}
