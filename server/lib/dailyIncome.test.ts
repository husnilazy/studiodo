import { describe, expect, it } from "vitest";
import { daysBetween, parseRange, summarizeIncome, type MoneyRow } from "./dailyIncome.js";

const row = (over: Partial<MoneyRow>): MoneyRow => ({ amount: 10000, method: "cash", provider: null, source: "pos_order", flag: null, estimated: false, paidAt: new Date("2026-03-01T05:00:00Z"), kioskKeyId: "a", cashierName: "Rani", ...over });

describe("daily income", () => {
  it("uses the WIB business day, not the UTC date", () => {
    const s = summarizeIncome([row({ paidAt: new Date("2026-03-01T16:59:00Z") }), row({ paidAt: new Date("2026-03-01T17:00:00Z"), amount: 7000 })], "2026-03-01", "2026-03-02");
    expect(s.days.map((d) => [d.date, d.net])).toEqual([["2026-03-02", 7000], ["2026-03-01", 10000]]);
  });

  it("separates gateway QRIS, hand-taken QRIS, cash and transfer, and nets refunds in their own bucket", () => {
    const s = summarizeIncome([
      row({ method: "qris", provider: "doku", amount: 30000, source: "session", cashierName: null }),
      row({ method: "qris", amount: 20000 }),
      row({ amount: 50000 }),
      row({ method: "transfer", amount: 5000 }),
      row({ method: "unknown", amount: 15000, estimated: true }),
      row({ amount: -10000, source: "refund" }),
    ], "2026-03-01", "2026-03-01");
    expect(s.totals).toEqual({ qrisGateway: 30000, qrisManual: 20000, cash: 40000, transfer: 5000, other: 15000, refunds: 10000, net: 110000, count: 5 });
    // gateway money belongs to no cashier
    expect(s.cashiers).toHaveLength(1);
    expect(s.cashiers[0].net).toBe(80000);
    expect(s.review.estimated).toEqual({ count: 1, amount: 15000 });
  });

  it("never counts sandbox money, but counts and lists double payments", () => {
    const s = summarizeIncome([row({ flag: "sandbox", amount: 99000 }), row({ flag: "duplicate", method: "qris", provider: "doku", amount: 30000 })], "2026-03-01", "2026-03-01");
    expect(s.totals.net).toBe(30000);
    expect(s.review.sandbox.amount).toBe(99000);
    expect(s.review.duplicate).toEqual({ count: 1, amount: 30000 });
  });

  it("lists empty days and checks the asked range", () => {
    expect(daysBetween("2026-02-27", "2026-03-01")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
    expect(parseRange(undefined, undefined, new Date("2026-03-01T18:00:00Z"))).toMatchObject({ from: "2026-03-02", to: "2026-03-02" });
    expect(parseRange("2026-03-02", "2026-03-01")).toHaveProperty("error");
    expect(parseRange("2025-01-01", "2026-03-01")).toHaveProperty("error");
  });
});
