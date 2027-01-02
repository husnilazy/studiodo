import { and, asc, eq } from "drizzle-orm";
import puppeteer from "puppeteer-core";
import { db } from "../db/client.js";
import { kioskKeys, paymentRecords, revenueShares, sessions, voucherRedemptions, vouchers, type EventShare } from "../db/schema.js";
import { wibDay } from "./pos.js";
import { findChrome } from "./contentStudio/render.js";
import type { EventRow } from "./events.js";

// The report of one event: every session with HOW it was paid, what that money is, who used which voucher and what the partner
// is owed. The arithmetic (buildEventReport) is pure; money comes from the money book, never from what a kiosk claims.

export type PayCategory = "qris" | "cash" | "voucher" | "staff" | "free" | "other";
export const CATEGORY_LABEL: Record<PayCategory, string> = {
  qris: "Bayar QRIS", cash: "Bayar cash", voucher: "Voucher pengunjung", staff: "Voucher karyawan/gratis", free: "Event gratis", other: "Lainnya",
};

export interface ReportSession {
  id: string; createdAt: Date; kioskKeyId: string | null; paymentStatus: string; paymentMethod: string;
  voucherCode: string | null; shareUrl: string | null; photos: number; extraPrints: number;
}
export interface ReportMoney { sessionId: string | null; source: string; method: string; amount: number; flag: string | null }
export interface ReportRedemption { sessionId: string | null; purpose: string; voucherType: string; code: string; finalAmount: number }
/** A booth agreement from Finance → Bagi Hasil, used when the event has no sharing of its own. */
export interface BoothAgreement {
  partnerName: string; kioskKeyId: string | null; allBooths: boolean; sharePercent: number; fixedAmount: number | null;
  costPercent: number; basis: string; startsOn: string | null; endsOn: string | null;
}

export interface ReportRow {
  sessionId: string; code: string; at: string; booth: string; category: PayCategory; voucherCode: string | null;
  qris: number; cash: number; other: number; extraSheets: number; extra: number; gross: number; partner: number; owner: number;
  photos: number; shareUrl: string | null;
}
export interface ReportTotals {
  sessions: number; paidSessions: number; unpaid: number;
  qris: { count: number; amount: number }; cash: { count: number; amount: number }; other: { count: number; amount: number };
  voucher: { count: number }; staff: { count: number }; free: { count: number };
  extraPrint: { sheets: number; amount: number };
  gross: number; partner: number; owner: number;
}
export interface VoucherUse { code: string; category: "voucher" | "staff" | "cash"; uses: number; amount: number; sessions: { sessionId: string; code: string }[] }
export interface EventReport {
  eventName: string; from: string | null; to: string | null; generatedAt: string;
  sharing: { source: "event" | "booth" | "none"; partnerName: string; rule: string };
  totals: ReportTotals; rows: ReportRow[]; vouchers: VoucherUse[];
}

export const sessionCode = (id: string) => id.replaceAll("-", "").slice(0, 8).toUpperCase();
const rp = (n: number) => `Rp ${Math.round(n).toLocaleString("id-ID")}`;

const shareRule = (share: { mode: string; value: number }) => (share.mode === "fixed" ? `${rp(share.value)} per sesi berbayar` : `${share.value}% dari pemasukan`);

function eventPartner(share: EventShare, row: Pick<ReportRow, "category" | "gross" | "extra">): number {
  const sessionMoney = row.gross - row.extra;
  if (share.mode === "percent") return Math.round((((share.includeExtraPrint ? row.gross : sessionMoney)) * share.value) / 100);
  // Paid session: the fixed amount, but never more than the guest paid (a heavily discounted session).
  if (sessionMoney > 0) return Math.min(share.value, sessionMoney);
  if (row.category === "staff") return share.includeStaff ? share.value : 0;
  if (row.category === "voucher" || row.category === "free") return share.includeFree ? share.value : 0;
  return 0;
}

function boothPartner(agreements: BoothAgreement[], row: Pick<ReportRow, "gross" | "extra">, kioskKeyId: string | null, day: string): number {
  let total = 0;
  for (const a of agreements) {
    if (!a.allBooths && a.kioskKeyId !== kioskKeyId) continue;
    if ((a.startsOn && day < a.startsOn) || (a.endsOn && day > a.endsOn)) continue;
    const base = Math.max(0, row.gross - (a.basis === "net" ? (row.gross * a.costPercent) / 100 : 0));
    if (a.fixedAmount) total += row.gross - row.extra > 0 ? Math.min(a.fixedAmount, base) : 0;
    else total += Math.round((base * a.sharePercent) / 100);
  }
  return Math.round(total);
}

export function buildEventReport(input: {
  eventName: string; sessions: ReportSession[]; money: ReportMoney[]; redemptions: ReportRedemption[];
  share: EventShare | null; agreements: BoothAgreement[]; booths: Map<string, string>; from?: string | null; to?: string | null; now?: Date;
}): EventReport {
  const { share, agreements, booths, from = null, to = null } = input;
  const moneyOf = new Map<string, ReportMoney[]>();
  // Test money is never income.
  for (const m of input.money) if (m.sessionId && m.flag !== "sandbox") (moneyOf.get(m.sessionId) ?? moneyOf.set(m.sessionId, []).get(m.sessionId)!).push(m);
  const usesOf = new Map<string, ReportRedemption[]>();
  for (const r of input.redemptions) if (r.sessionId) (usesOf.get(r.sessionId) ?? usesOf.set(r.sessionId, []).get(r.sessionId)!).push(r);

  const totals: ReportTotals = {
    sessions: 0, paidSessions: 0, unpaid: 0, qris: { count: 0, amount: 0 }, cash: { count: 0, amount: 0 }, other: { count: 0, amount: 0 },
    voucher: { count: 0 }, staff: { count: 0 }, free: { count: 0 }, extraPrint: { sheets: 0, amount: 0 }, gross: 0, partner: 0, owner: 0,
  };
  const rows: ReportRow[] = [];
  const voucherUse = new Map<string, VoucherUse>();

  for (const s of [...input.sessions].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const day = wibDay(s.createdAt);
    if ((from && day < from) || (to && day > to)) continue;
    const money = moneyOf.get(s.id) ?? [];
    const uses = usesOf.get(s.id) ?? [];
    const paid = s.paymentStatus === "success";
    // An extra print being paid for leaves the session "pending" for a moment: money or a redemption still makes it a real session.
    if (!paid && money.length === 0 && uses.length === 0) { totals.unpaid += 1; continue; }

    let qris = 0, cash = 0, other = 0, extra = 0;
    const add = (method: string, amount: number) => {
      if (method === "qris") qris += amount;
      else if (method === "cash") cash += amount;
      else other += amount;
    };
    for (const m of money) {
      add(m.method, m.amount);
      if (m.source === "additional_print") extra += m.amount;
    }
    // A prepaid cashier invoice was booked when the crew took the money (not on the session): the redemption says what it paid.
    for (const u of uses) {
      if (u.voucherType !== "cash") continue;
      cash += u.finalAmount;
      if (u.purpose === "additional_print") extra += u.finalAmount;
    }

    const sessionUses = uses.filter((u) => u.purpose === "session");
    const has = (type: string) => sessionUses.some((u) => u.voucherType === type);
    const sessionMoney = (method: string) => money.some((m) => m.source !== "additional_print" && m.method === method && m.amount > 0);
    let category: PayCategory;
    // Money actually received decides first; the session's method only speaks when the book has nothing for it.
    if (has("cash") || has("cash_code") || sessionMoney("cash")) category = "cash";
    else if (sessionMoney("qris")) category = "qris";
    else if (s.paymentMethod === "cash") category = "cash";
    else if (s.paymentMethod === "qris" || s.paymentMethod === "doku") category = "qris";
    else if (has("staff") || s.paymentMethod === "staff") category = "staff";
    else if (has("discount") || s.paymentMethod === "voucher") category = "voucher";
    else if (s.paymentMethod === "event" || s.paymentMethod === "free") category = "free";
    else category = "other";

    const row: ReportRow = {
      sessionId: s.id, code: sessionCode(s.id), at: s.createdAt.toISOString(), booth: s.kioskKeyId ? booths.get(s.kioskKeyId) ?? "Booth dihapus" : "Tanpa booth",
      category, voucherCode: sessionUses[0]?.code ?? (category === "free" ? null : s.voucherCode),
      qris, cash, other, extraSheets: s.extraPrints, extra, gross: qris + cash + other, partner: 0, owner: 0, photos: s.photos, shareUrl: s.shareUrl,
    };
    row.partner = share ? eventPartner(share, row) : boothPartner(agreements, row, s.kioskKeyId, day);
    row.owner = row.gross - row.partner;
    rows.push(row);

    totals.sessions += 1;
    if (row.gross - row.extra > 0) totals.paidSessions += 1;
    totals[category].count += 1;
    totals.qris.amount += qris - extraOf(money, uses, "qris");
    totals.cash.amount += cash - extraOf(money, uses, "cash");
    totals.other.amount += other - extraOf(money, uses, "other");
    totals.extraPrint.sheets += s.extraPrints;
    totals.extraPrint.amount += extra;
    totals.gross += row.gross;
    totals.partner += row.partner;
    totals.owner += row.owner;

    for (const u of uses) {
      const kind = u.voucherType === "staff" ? "staff" : u.voucherType === "cash" || u.voucherType === "cash_code" ? "cash" : "voucher";
      const entry = voucherUse.get(u.code) ?? voucherUse.set(u.code, { code: u.code, category: kind, uses: 0, amount: 0, sessions: [] }).get(u.code)!;
      entry.uses += 1;
      entry.amount += kind === "cash" ? u.finalAmount : 0;
      if (!entry.sessions.some((x) => x.sessionId === s.id)) entry.sessions.push({ sessionId: s.id, code: row.code });
    }
  }

  const sharing = share
    ? { source: "event" as const, partnerName: share.partnerName, rule: shareRule(share) }
    : agreements.length > 0
      ? { source: "booth" as const, partnerName: agreements.map((a) => a.partnerName).join(", "), rule: agreements.map((a) => `${a.partnerName}: ${a.fixedAmount ? `${rp(a.fixedAmount)} per sesi berbayar` : `${a.sharePercent}%`}`).join("; ") }
      : { source: "none" as const, partnerName: "", rule: "" };

  return { eventName: input.eventName, from, to, generatedAt: (input.now ?? new Date()).toISOString(), sharing, totals, rows, vouchers: [...voucherUse.values()].sort((a, b) => b.uses - a.uses) };
}

/** The part of one bucket that was extra prints, so the QRIS / cash totals and the extra-print total never count a rupiah twice. */
function extraOf(money: ReportMoney[], uses: ReportRedemption[], bucket: "qris" | "cash" | "other"): number {
  const bucketOf = (method: string) => (method === "qris" || method === "cash" ? method : "other");
  let n = 0;
  for (const m of money) if (m.source === "additional_print" && bucketOf(m.method) === bucket) n += m.amount;
  if (bucket === "cash") for (const u of uses) if (u.voucherType === "cash" && u.purpose === "additional_print") n += u.finalAmount;
  return n;
}

export function parseReportRange(from: unknown, to: unknown): { from: string | null; to: string | null } | { error: string } {
  const read = (v: unknown) => (v === undefined || v === "" ? null : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : false);
  const a = read(from), b = read(to);
  if (a === false || b === false) return { error: "Tanggal tidak valid" };
  if (a && b && a > b) return { error: "Tanggal akhir harus setelah tanggal awal" };
  return { from: a, to: b };
}

export async function loadEventReport(tenantId: string, event: EventRow, range: { from: string | null; to: string | null } = { from: null, to: null }): Promise<EventReport> {
  const inEvent = and(eq(sessions.eventId, event.id), eq(sessions.tenantId, tenantId));
  const [rows, money, uses, booths, agreements] = await Promise.all([
    db.select({
      id: sessions.id, createdAt: sessions.createdAt, kioskKeyId: sessions.kioskKeyId, paymentStatus: sessions.paymentStatus, paymentMethod: sessions.paymentMethod,
      voucherCode: sessions.voucherCode, shareUrl: sessions.shareUrl, photoUrls: sessions.photoUrls, extraPrints: sessions.additionalPrintsPaid,
    }).from(sessions).where(inEvent),
    db.select({ sessionId: paymentRecords.sessionId, source: paymentRecords.source, method: paymentRecords.method, amount: paymentRecords.amount, flag: paymentRecords.flag })
      .from(paymentRecords).innerJoin(sessions, eq(sessions.id, paymentRecords.sessionId)).where(and(inEvent, eq(paymentRecords.tenantId, tenantId))),
    db.select({ sessionId: voucherRedemptions.sessionId, purpose: voucherRedemptions.redemptionPurpose, voucherType: vouchers.voucherType, code: vouchers.code, finalAmount: voucherRedemptions.finalAmount })
      .from(voucherRedemptions).innerJoin(vouchers, eq(vouchers.id, voucherRedemptions.voucherId)).innerJoin(sessions, eq(sessions.id, voucherRedemptions.sessionId))
      .where(and(inEvent, eq(voucherRedemptions.tenantId, tenantId))).orderBy(asc(voucherRedemptions.redeemedAt)),
    db.select({ id: kioskKeys.id, label: kioskKeys.label }).from(kioskKeys).where(eq(kioskKeys.tenantId, tenantId)),
    event.revenueShare ? Promise.resolve([]) : db.select().from(revenueShares).where(and(eq(revenueShares.tenantId, tenantId), eq(revenueShares.active, true))),
  ]);
  const usedBooths = new Set(rows.map((r) => r.kioskKeyId));
  return buildEventReport({
    eventName: event.name,
    sessions: rows.map((r) => ({ ...r, photos: Array.isArray(r.photoUrls) ? r.photoUrls.length : 0 })),
    money: money.map((m) => ({ ...m, amount: Number(m.amount) })),
    redemptions: uses.map((u) => ({ ...u, finalAmount: Number(u.finalAmount) })),
    share: event.revenueShare ?? null,
    // Only agreements that can apply to a booth this event actually ran on are mentioned.
    agreements: agreements.filter((a) => a.boothScopeAll || (a.kioskKeyId !== null && usedBooths.has(a.kioskKeyId))).map((a) => ({
      partnerName: a.partnerName, kioskKeyId: a.kioskKeyId, allBooths: a.boothScopeAll, sharePercent: Number(a.sharePercent), fixedAmount: a.fixedAmount,
      costPercent: Number(a.costPercent), basis: a.basis, startsOn: a.startsOn, endsOn: a.endsOn,
    })),
    booths: new Map(booths.map((b) => [b.id, b.label || "Booth tanpa nama"])),
    from: range.from, to: range.to,
  });
}

// ---- PDF ---------------------------------------------------------------------------------------------------------------

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const when = (iso: string) => new Date(iso).toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });

/** `gallery`: session codes link to the guest's gallery. Off for a copy handed to someone who should not open guests' photos. */
export function eventReportHtml(r: EventReport, gallery = true): string {
  const t = r.totals;
  const shared = r.sharing.source !== "none";
  const code = (sessionId: string, label: string) => {
    const url = gallery ? r.rows.find((x) => x.sessionId === sessionId)?.shareUrl : null;
    return url && /^https?:/i.test(url) ? `<a href="${esc(url)}">${label}</a>` : label;
  };
  const summary: [string, string, string][] = [
    ["Bayar QRIS", `${t.qris.count} sesi`, rp(t.qris.amount)],
    ["Bayar cash", `${t.cash.count} sesi`, rp(t.cash.amount)],
    ...(t.other.count ? [["Lainnya", `${t.other.count} sesi`, rp(t.other.amount)] as [string, string, string]] : []),
    ["Voucher pengunjung", `${t.voucher.count} sesi`, "-"],
    ["Voucher karyawan/gratis", `${t.staff.count} sesi`, "tidak dihitung"],
    ...(t.free.count ? [["Event gratis", `${t.free.count} sesi`, "-"] as [string, string, string]] : []),
    ["Cetak tambahan", `${t.extraPrint.sheets} lembar`, rp(t.extraPrint.amount)],
  ];
  const period = r.from || r.to ? `${r.from ?? "awal"} s/d ${r.to ?? "sekarang"}` : "Seluruh event";
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Laporan ${esc(r.eventName)}</title><style>
*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#161616;font-size:10px;margin:0}
h1{font-size:18px;margin:0}h2{font-size:12px;margin:18px 0 6px}p{margin:3px 0;color:#555}
table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #ddd;padding:4px 5px;text-align:left;vertical-align:top}
th{background:#f2f2f4;font-size:9px;text-transform:uppercase}td.n,th.n{text-align:right;white-space:nowrap}
thead{display:table-header-group}tr{page-break-inside:avoid}a{color:#1d4ed8}
.cards{display:flex;gap:8px;margin-top:10px}.card{flex:1;border:1px solid #ddd;border-radius:8px;padding:8px}.card b{display:block;font-size:15px;color:#161616}
</style></head><body>
<h1>Laporan event: ${esc(r.eventName)}</h1>
<p>Periode: ${esc(period)} · dibuat ${esc(when(r.generatedAt))} WIB</p>
<div class="cards">
<div class="card">Pemasukan kotor<b>${rp(t.gross)}</b>${t.sessions} sesi · ${t.paidSessions} berbayar</div>
${shared ? `<div class="card">Bagian mitra<b>${rp(t.partner)}</b>${esc(r.sharing.partnerName)}</div><div class="card">Bagian saya<b>${rp(t.owner)}</b>setelah bagi hasil</div>` : ""}
</div>
${shared ? `<p>Aturan bagi hasil: ${esc(r.sharing.rule)}.</p>` : ""}
<h2>Ringkasan cara bayar</h2>
<table><thead><tr><th>Jenis</th><th>Jumlah</th><th class="n">Nominal</th></tr></thead><tbody>
${summary.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td class="n">${c}</td></tr>`).join("")}
</tbody></table>
${r.vouchers.length ? `<h2>Pemakaian voucher dan kode cash</h2><table><thead><tr><th>Kode</th><th>Jenis</th><th class="n">Dipakai</th><th class="n">Cash diterima</th><th>Kode sesi</th></tr></thead><tbody>
${r.vouchers.map((v) => `<tr><td>${esc(v.code)}</td><td>${v.category === "staff" ? "Karyawan/gratis" : v.category === "cash" ? "Cash" : "Pengunjung"}</td><td class="n">${v.uses}×</td><td class="n">${v.category === "cash" ? rp(v.amount) : "-"}</td><td>${v.sessions.map((s) => code(s.sessionId, s.code)).join(", ")}</td></tr>`).join("")}
</tbody></table>` : ""}
<h2>Detail per sesi</h2>
<table><thead><tr><th>Waktu (WIB)</th><th>Kode sesi</th><th>Booth</th><th>Cara bayar</th><th class="n">Cetak +</th><th class="n">Total</th>${shared ? '<th class="n">Mitra</th><th class="n">Saya</th>' : ""}</tr></thead><tbody>
${r.rows.map((x) => `<tr><td>${esc(when(x.at))}</td><td>${code(x.sessionId, x.code)}</td><td>${esc(x.booth)}</td><td>${CATEGORY_LABEL[x.category]}${x.voucherCode ? ` (${esc(x.voucherCode)})` : ""}</td><td class="n">${x.extraSheets ? `${x.extraSheets} lbr` : "-"}</td><td class="n">${rp(x.gross)}</td>${shared ? `<td class="n">${rp(x.partner)}</td><td class="n">${rp(x.owner)}</td>` : ""}</tr>`).join("")}
${r.rows.length === 0 ? `<tr><td colspan="${shared ? 8 : 6}">Belum ada sesi pada periode ini.</td></tr>` : ""}
</tbody></table>
</body></html>`;
}

export async function renderReportPdf(html: string): Promise<Buffer> {
  const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setContent(html, { waitUntil: "load" });
    return Buffer.from(await page.pdf({ format: "A4", printBackground: true, margin: { top: "12mm", bottom: "14mm", left: "10mm", right: "10mm" } }));
  } finally {
    await browser.close();
  }
}
