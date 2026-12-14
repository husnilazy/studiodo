import { wibDay } from "./pos.js";

// Pure bookkeeping arithmetic over money-book rows (payment_records). Days are WIB business days.

export interface MoneyRow {
  amount: number;
  method: string;
  provider: string | null;
  source: string;
  flag: string | null;
  estimated: boolean;
  paidAt: Date;
  kioskKeyId: string | null;
  cashierName: string | null;
}

/** Buckets are NET of refunds; `refunds` shows how much was given back (positive), already subtracted from its bucket and from `net`. */
export interface Totals {
  qrisGateway: number; // confirmed by DOKU / Xendit
  qrisManual: number; // QRIS the cashier took by hand (static QR) — check it against the bank statement
  cash: number;
  transfer: number;
  other: number; // other + method unknown (older data)
  refunds: number;
  net: number;
  count: number; // payments (refunds not counted)
}

export const emptyTotals = (): Totals => ({ qrisGateway: 0, qrisManual: 0, cash: 0, transfer: 0, other: 0, refunds: 0, net: 0, count: 0 });

export function bucketOf(row: Pick<MoneyRow, "method" | "provider">): "qrisGateway" | "qrisManual" | "cash" | "transfer" | "other" {
  if (row.method === "qris") return row.provider ? "qrisGateway" : "qrisManual";
  if (row.method === "cash") return "cash";
  if (row.method === "transfer") return "transfer";
  return "other";
}

export function addRow(totals: Totals, row: Pick<MoneyRow, "amount" | "method" | "provider" | "source">): Totals {
  totals[bucketOf(row)] += row.amount;
  totals.net += row.amount;
  if (row.source === "refund") totals.refunds += -row.amount;
  else totals.count += 1;
  return totals;
}

/** Every day from `from` to `to` inclusive (YYYY-MM-DD), so a day without sales still shows as zero. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`) && days.length < 400; t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

export function summarizeIncome(rows: MoneyRow[], from: string, to: string) {
  const totals = emptyTotals();
  const days = new Map(daysBetween(from, to).map((d) => [d, emptyTotals()]));
  const booths = new Map<string | null, Totals>();
  const cashiers = new Map<string, Totals>();
  // Money to look at: paid twice or too little (counted, because it was received), sandbox (never counted), rebuilt from old data.
  const review = { duplicate: { count: 0, amount: 0 }, underpaid: { count: 0, amount: 0 }, sandbox: { count: 0, amount: 0 }, estimated: { count: 0, amount: 0 } };
  for (const row of rows) {
    const day = days.get(wibDay(row.paidAt));
    if (!day) continue; // outside the asked range
    if (row.flag === "sandbox") { review.sandbox.count += 1; review.sandbox.amount += row.amount; continue; }
    if (row.flag === "duplicate" || row.flag === "underpaid") { review[row.flag].count += 1; review[row.flag].amount += row.amount; }
    if (row.estimated) { review.estimated.count += 1; review.estimated.amount += row.amount; }
    addRow(totals, row);
    addRow(day, row);
    addRow(booths.get(row.kioskKeyId) ?? booths.set(row.kioskKeyId, emptyTotals()).get(row.kioskKeyId)!, row);
    // Gateway money has no cashier; only money taken by hand is attributed to a person.
    if (!row.provider) {
      const name = row.cashierName || "Tidak tercatat";
      addRow(cashiers.get(name) ?? cashiers.set(name, emptyTotals()).get(name)!, row);
    }
  }
  return {
    totals,
    days: [...days].map(([date, t]) => ({ date, ...t })).reverse(),
    booths: [...booths].map(([boothId, t]) => ({ boothId, ...t })).sort((a, b) => b.net - a.net),
    cashiers: [...cashiers].map(([name, t]) => ({ name, ...t })).sort((a, b) => b.net - a.net),
    review,
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_RANGE_DAYS = 93;

/** The asked WIB date range as UTC instants; defaults to today, never longer than MAX_RANGE_DAYS. */
export function parseRange(fromInput: unknown, toInput: unknown, now = new Date()): { from: string; to: string; start: Date; end: Date } | { error: string } {
  const today = wibDay(now);
  const to = DAY.test(String(toInput ?? "")) ? String(toInput) : today;
  const from = DAY.test(String(fromInput ?? "")) ? String(fromInput) : to;
  const start = new Date(`${from}T00:00:00+07:00`);
  const end = new Date(Date.parse(`${to}T00:00:00+07:00`) + 86_400_000);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return { error: "Tanggal tidak valid" };
  if (end <= start) return { error: "Tanggal akhir harus sama atau setelah tanggal awal" };
  if (end.getTime() - start.getTime() > MAX_RANGE_DAYS * 86_400_000) return { error: `Rentang maksimal ${MAX_RANGE_DAYS} hari` };
  return { from, to, start, end };
}
