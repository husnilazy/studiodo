import type { PosItem, PosOrder, TransactionDetail } from "@/lib/financeApi";

/** A kiosk session as a receipt, so the Admin can hand a customer proof of what they ordered and how they paid. */
export function sessionReceipt(session: NonNullable<TransactionDetail["session"]>): PosOrder {
  const extras = session.extras.map((x): PosItem => ({ type: "print", name: x.name, qty: 1, unitPrice: x.price }));
  const extraTotal = extras.reduce((sum, x) => sum + x.unitPrice, 0);
  const items: PosItem[] = [
    { type: "package", name: session.packageName ?? "Sesi foto", qty: 1, unitPrice: Math.max(0, session.total - extraTotal) },
    ...extras,
    ...(session.additionalPrintsPaid ? [{ type: "print", name: "Print tambahan (layar hasil)", qty: session.additionalPrintsPaid, unitPrice: 0 } as PosItem] : []),
  ];
  return {
    id: session.id, orderNumber: `Sesi ${session.id.slice(0, 8).toUpperCase()}`, items, subtotal: session.total, discount: 0, total: session.total,
    paymentMethod: session.method, cashReceived: null, changeGiven: null, status: "paid", refundedAmount: 0, customerName: null,
    customerWhatsapp: session.customerWhatsapp, kioskVoucherCode: null, createdAt: session.createdAt, boothId: null, cashierName: null,
  };
}
