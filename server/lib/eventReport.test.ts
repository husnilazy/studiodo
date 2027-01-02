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

  it("nets a refund, shows it on its own, and pays the partner nothing for that session", () => {
    const report = buildEventReport({
      ...base, sessions: [session("dddddddd-4", { paymentMethod: "qris" }), session("eeeeeeee-5", { paymentMethod: "qris" })],
      money: [
        { sessionId: "dddddddd-4", source: "session", method: "qris", amount: 35000, flag: null },
        { sessionId: "eeeeeeee-5", source: "session", method: "qris", amount: 35000, flag: null },
        { sessionId: "eeeeeeee-5", source: "additional_print", method: "qris", amount: 5000, flag: null },
        { sessionId: "eeeeeeee-5", source: "refund", method: "qris", amount: -40000, flag: null, reason: "hujan <deras>" },
      ],
      redemptions: [], share: { partnerName: "Damar", mode: "fixed", value: 10000, includeExtraPrint: false, includeStaff: true, includeFree: true },
    });
    expect(report.totals).toMatchObject({ qris: { count: 2, amount: 70000 }, extraPrint: { amount: 5000 }, refund: { count: 1, amount: 40000 }, gross: 35000, partner: 10000, owner: 25000, paidSessions: 1 });
    const html = eventReportHtml(report);
    expect(html).toContain("Pemasukan bersih");
    expect(html).toContain("hujan &lt;deras&gt;");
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
