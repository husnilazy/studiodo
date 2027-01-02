import { describe, expect, it } from "vitest";
import { buildEventReport, eventReportHtml, renderReportPdf, type ReportSession } from "./eventReport.js";
import { computeShare } from "./revenueShare.js";

const session = (id: string, over: Partial<ReportSession> = {}): ReportSession => ({
  id, createdAt: new Date("2027-01-01T05:00:00Z"), kioskKeyId: "b1", paymentStatus: "success", paymentMethod: "cash",
  voucherCode: null, shareUrl: "https://qr.example/#/share/" + id, photos: 3, extraPrints: 0, ...over,
});
const base = { eventName: "Damar <Valley>", booths: new Map([["b1", "Booth 1"]]), share: null, agreements: [] };

describe("buildEventReport", () => {
  it("counts a prepaid cashier invoice as cash and ignores sandbox money", () => {
    const report = buildEventReport({
      ...base,
      sessions: [session("aaaaaaaa-1"), session("bbbbbbbb-2", { paymentMethod: "qris" })],
      money: [{ sessionId: "bbbbbbbb-2", source: "session", method: "qris", amount: 35000, flag: "sandbox" }],
      redemptions: [{ sessionId: "aaaaaaaa-1", purpose: "session", voucherType: "cash", code: "CASH-1", finalAmount: 35000 }],
      agreements: [{ partnerName: "Kafe", kioskKeyId: "b1", allBooths: false, sharePercent: 0, fixedAmount: 10000, costPercent: 0, basis: "gross", startsOn: null, endsOn: null }],
    });
    expect(report.totals).toMatchObject({ cash: { count: 1, amount: 35000 }, qris: { count: 1, amount: 0 }, gross: 35000, partner: 10000, owner: 25000, paidSessions: 1 });
    expect(report.sharing).toMatchObject({ source: "booth", partnerName: "Kafe" });
  });

  it("escapes names in the printable report and can leave the gallery links out", () => {
    const report = buildEventReport({ ...base, sessions: [session("cccccccc-3")], money: [], redemptions: [] });
    expect(eventReportHtml(report)).toContain("Damar &lt;Valley&gt;");
    expect(eventReportHtml(report)).toContain("#/share/cccccccc-3");
    expect(eventReportHtml(report, false)).not.toContain("#/share/");
  });

  // Needs Chrome or Edge on this machine; set PDF_OUT to keep the file for a look.
  it.runIf(process.env.PDF_OUT)("renders a PDF", async () => {
    const rows = Array.from({ length: 70 }, (_, i) => session(`${String(i).padStart(8, "0")}-x`));
    const report = buildEventReport({
      ...base, sessions: rows, money: rows.map((r, i) => ({ sessionId: r.id, source: "session", method: i % 3 ? "qris" : "cash", amount: 35000, flag: null })), redemptions: [],
      share: { partnerName: "Damar Valley", mode: "fixed", value: 10000, includeExtraPrint: false, includeStaff: false, includeFree: false },
    });
    const pdf = await renderReportPdf(eventReportHtml(report));
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    const fs = await import("node:fs");
    fs.writeFileSync(process.env.PDF_OUT!, pdf);
    fs.writeFileSync(`${process.env.PDF_OUT}.html`, eventReportHtml(report));
  }, 60_000);
});

describe("booth agreement with a fixed amount", () => {
  it("pays per sale: not for extra prints or duplicates, and takes a refund back", () => {
    const row = (source: string, amount: number, flag: string | null = null) => ({ source, amount, flag, method: "cash", provider: null, estimated: false, paidAt: new Date("2027-01-01T05:00:00Z"), kioskKeyId: "b1", cashierName: null });
    const result = computeShare(
      [row("session", 35000), row("session", 35000), row("cash_invoice", 35000), row("additional_print", 5000), row("session", 35000, "duplicate"), row("refund", -35000)],
      { kioskKeyId: null, allBooths: true, sharePercent: 20, fixedAmount: 10000, costPercent: 0, basis: "gross", startsOn: null, endsOn: null }, "2027-01-01", "2027-01-01",
    );
    expect(result).toMatchObject({ gross: 110000, partner: 20000, owner: 90000 });
  });
});
