import { describe, expect, it } from "vitest";
import { computeShare, overlap, type ShareAgreement } from "./revenueShare.js";
import type { MoneyRow } from "./dailyIncome.js";

const row = (amount: number, day: string, extra: Partial<MoneyRow> = {}): MoneyRow => ({
  amount, method: "qris", provider: "doku", source: amount < 0 ? "refund" : "session", flag: null, estimated: false,
  paidAt: new Date(`${day}T12:00:00+07:00`), kioskKeyId: "booth-a", cashierName: null, ...extra,
});
const agreement = (extra: Partial<ShareAgreement> = {}): ShareAgreement => ({ kioskKeyId: "booth-a", allBooths: false, sharePercent: 30, costPercent: 0, basis: "gross", startsOn: null, endsOn: null, ...extra });

describe("computeShare", () => {
  it("gives the partner their percentage of the gross income", () => {
    const result = computeShare([row(50_000, "2026-12-01"), row(50_000, "2026-12-02")], agreement(), "2026-12-01", "2026-12-31");
    expect(result).toMatchObject({ gross: 100_000, partner: 30_000, owner: 70_000, count: 2 });
  });
  it("subtracts refunds and ignores sandbox money and other booths", () => {
    const rows = [row(100_000, "2026-12-01"), row(-20_000, "2026-12-01"), row(999_000, "2026-12-01", { flag: "sandbox" }), row(500_000, "2026-12-01", { kioskKeyId: "booth-b" })];
    expect(computeShare(rows, agreement(), "2026-12-01", "2026-12-01")).toMatchObject({ gross: 80_000, refunds: 20_000, partner: 24_000, count: 1 });
  });
  it("covers every booth when the agreement is for all booths", () => {
    const rows = [row(10_000, "2026-12-01"), row(10_000, "2026-12-01", { kioskKeyId: null })];
    expect(computeShare(rows, agreement({ allBooths: true, kioskKeyId: null, sharePercent: 50 }), "2026-12-01", "2026-12-01")).toMatchObject({ gross: 20_000, partner: 10_000 });
  });
  it("takes the cost share off first on a net basis", () => {
    const result = computeShare([row(100_000, "2026-12-01")], agreement({ basis: "net", costPercent: 20, sharePercent: 50 }), "2026-12-01", "2026-12-01");
    expect(result).toMatchObject({ cost: 20_000, base: 80_000, partner: 40_000, owner: 60_000 });
  });
  it("only counts days inside the agreement dates", () => {
    const rows = [row(10_000, "2026-11-30"), row(10_000, "2026-12-05"), row(10_000, "2027-01-02")];
    const result = computeShare(rows, agreement({ startsOn: "2026-12-01", endsOn: "2026-12-31", sharePercent: 100 }), "2026-11-01", "2027-01-31");
    expect(result).toMatchObject({ gross: 10_000, partner: 10_000, from: "2026-12-01", to: "2026-12-31" });
  });
  it("never goes negative when refunds exceed income", () => {
    expect(computeShare([row(-5_000, "2026-12-01")], agreement(), "2026-12-01", "2026-12-01").partner).toBe(0);
  });
  it("overlap is null for disjoint ranges", () => {
    expect(overlap({ startsOn: "2027-01-01", endsOn: null }, "2026-12-01", "2026-12-31")).toBeNull();
  });
});
