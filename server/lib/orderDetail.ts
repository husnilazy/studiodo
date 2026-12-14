// Pure: what a customer ordered, in the words the cashier and the owner read in the transaction list.

type Extra = { id: string; name: string; qty?: number };

export interface OrderSummary {
  orderLabel: string | null;
  printLabel: string | null;
}

/** A kiosk session: the package, and whether extra prints were bought when ordering and/or on the result screen. */
export function sessionOrderSummary(packageName: string | null, extras: Extra[] | null | undefined, additionalPaid: number, additionalPending: number): OrderSummary {
  const list = extras ?? [];
  const atOrder = list.filter((x) => x.id === "print-qty").reduce((sum, x) => sum + (x.qty ?? 0), 0);
  const others = list.filter((x) => x.id !== "print-qty").map((x) => x.name);
  const prints = [
    atOrder ? `+${atOrder} print saat pesan` : "",
    additionalPaid ? `+${additionalPaid} print di layar hasil` : "",
    additionalPending ? `${additionalPending} print belum dibayar` : "",
  ].filter(Boolean);
  return {
    orderLabel: [packageName, ...others].filter(Boolean).join(" + ") || null,
    printLabel: prints.join(" · ") || "Tanpa print tambahan",
  };
}

/** A cashier sale: its lines; prints are called out on their own so "did they add prints?" is answered at a glance. */
export function posOrderSummary(items: { type: string; name: string; qty: number }[]): OrderSummary {
  const line = (i: { name: string; qty: number }) => (i.qty > 1 ? `${i.qty}× ${i.name}` : i.name);
  const main = items.filter((i) => i.type !== "print");
  const prints = items.filter((i) => i.type === "print");
  return {
    orderLabel: main.map(line).join(" + ") || null,
    printLabel: prints.length ? prints.map(line).join(" · ") : main.some((i) => i.type === "package") ? "Tanpa print tambahan" : null,
  };
}
