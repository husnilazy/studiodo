import type { MoneyRow } from "./dailyIncome.js";
import { wibDay } from "./pos.js";

// Profit sharing arithmetic, kept pure so it can be tested without a database. Money comes from the money book rows
// (payment_records): refunds are already negative, sandbox rows are test money and never count.

export interface ShareAgreement {
  kioskKeyId: string | null; // null together with allBooths = every booth
  allBooths: boolean;
  sharePercent: number;
  fixedAmount?: number | null; // Rp per paid session instead of the percentage
  costPercent: number;
  basis: "gross" | "net";
  startsOn: string | null;
  endsOn: string | null;
}

export interface ShareResult {
  from: string; // the part of the asked range this agreement covers
  to: string;
  count: number; // payments (refunds not counted)
  gross: number; // income net of refunds
  refunds: number; // positive amount given back (already inside gross)
  cost: number;
  base: number; // what the percentage is applied to
  partner: number;
  owner: number;
}

const round = (n: number) => Math.round(n);

/** The part of [from, to] (YYYY-MM-DD) the agreement is valid for, or null when they do not overlap. */
export function overlap(agreement: Pick<ShareAgreement, "startsOn" | "endsOn">, from: string, to: string): { from: string; to: string } | null {
  const start = agreement.startsOn && agreement.startsOn > from ? agreement.startsOn : from;
  const end = agreement.endsOn && agreement.endsOn < to ? agreement.endsOn : to;
  return start <= end ? { from: start, to: end } : null;
}

export function computeShare(rows: MoneyRow[], agreement: ShareAgreement, from: string, to: string): ShareResult {
  const span = overlap(agreement, from, to);
  const empty: ShareResult = { from, to, count: 0, gross: 0, refunds: 0, cost: 0, base: 0, partner: 0, owner: 0 };
  if (!span) return empty;
  let gross = 0, refunds = 0, count = 0, paidSessions = 0;
  for (const row of rows) {
    if (row.flag === "sandbox") continue;
    if (!agreement.allBooths && row.kioskKeyId !== agreement.kioskKeyId) continue;
    const day = wibDay(row.paidAt);
    if (day < span.from || day > span.to) continue;
    gross += row.amount;
    if (row.source === "refund") { refunds += -row.amount; paidSessions -= 1; }
    else {
      count += 1;
      // A second or short payment and extra prints are money, but not one more session.
      if (row.source !== "additional_print" && !row.flag) paidSessions += 1;
    }
  }
  const cost = agreement.basis === "net" ? round((Math.max(0, gross) * agreement.costPercent) / 100) : 0;
  const base = Math.max(0, gross - cost);
  const partner = agreement.fixedAmount ? Math.min(round(base), agreement.fixedAmount * Math.max(0, paidSessions)) : round((base * agreement.sharePercent) / 100);
  return { from: span.from, to: span.to, count, gross: round(gross), refunds: round(refunds), cost, base, partner, owner: round(gross) - partner };
}
