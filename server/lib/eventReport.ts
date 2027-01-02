import { and, asc, eq } from "drizzle-orm";
import puppeteer from "puppeteer-core";
import { db } from "../db/client.js";
import { kioskKeys, paymentRecords, revenueShares, sessions, tenants, voucherRedemptions, vouchers, type EventShare } from "../db/schema.js";
import { wibDay } from "./pos.js";
import { recordPayment } from "./moneyBook.js";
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
/** `source: "refund"` rows carry a negative amount; `reason` is why the money went back. */
export interface ReportMoney { sessionId: string | null; source: string; method: string; amount: number; flag: string | null; reason?: string | null }
export interface ReportRedemption { sessionId: string | null; purpose: string; voucherType: string; code: string; finalAmount: number }
/** A booth agreement from Finance → Bagi Hasil, used when the event has no sharing of its own. */
export interface BoothAgreement {
  partnerName: string; kioskKeyId: string | null; allBooths: boolean; sharePercent: number; fixedAmount: number | null;
  costPercent: number; basis: string; startsOn: string | null; endsOn: string | null;
}

export interface ReportRow {
  sessionId: string; code: string; at: string; booth: string; category: PayCategory; voucherCode: string | null;
  /** qris / cash / other are what was received; `refund` is what went back; gross is the difference. */
  qris: number; cash: number; other: number; refund: number; refundReason: string | null; extraSheets: number; extra: number; gross: number; partner: number; owner: number;
  photos: number; shareUrl: string | null;
}
export interface ReportTotals {
  sessions: number; paidSessions: number; unpaid: number;
  qris: { count: number; amount: number }; cash: { count: number; amount: number }; other: { count: number; amount: number };
  voucher: { count: number }; staff: { count: number }; free: { count: number };
  extraPrint: { sheets: number; amount: number };
  refund: { count: number; amount: number };
  gross: number; partner: number; owner: number;
}
export interface VoucherUse { code: string; category: "voucher" | "staff" | "cash"; uses: number; amount: number; sessions: { sessionId: string; code: string }[] }
export interface EventReport {
  eventName: string; issuer: string; from: string | null; to: string | null; generatedAt: string;
  /** `perSession`: the fixed amount per paid session, when that is how the one partner is paid (else null). */
  sharing: { source: "event" | "booth" | "none"; partnerName: string; rule: string; perSession: number | null };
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
  share: EventShare | null; agreements: BoothAgreement[]; booths: Map<string, string>; from?: string | null; to?: string | null; now?: Date; issuer?: string;
}): EventReport {
  const { share, agreements, booths, from = null, to = null } = input;
  const moneyOf = new Map<string, ReportMoney[]>();
  // Test money is never income.
  for (const m of input.money) if (m.sessionId && m.flag !== "sandbox") (moneyOf.get(m.sessionId) ?? moneyOf.set(m.sessionId, []).get(m.sessionId)!).push(m);
  const usesOf = new Map<string, ReportRedemption[]>();
  for (const r of input.redemptions) if (r.sessionId) (usesOf.get(r.sessionId) ?? usesOf.set(r.sessionId, []).get(r.sessionId)!).push(r);

  const totals: ReportTotals = {
    sessions: 0, paidSessions: 0, unpaid: 0, qris: { count: 0, amount: 0 }, cash: { count: 0, amount: 0 }, other: { count: 0, amount: 0 },
    voucher: { count: 0 }, staff: { count: 0 }, free: { count: 0 }, extraPrint: { sheets: 0, amount: 0 }, refund: { count: 0, amount: 0 }, gross: 0, partner: 0, owner: 0,
  };
  const rows: ReportRow[] = [];
  const voucherUse = new Map<string, VoucherUse>();

  for (const s of [...input.sessions].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const day = wibDay(s.createdAt);
    if ((from && day < from) || (to && day > to)) continue;
    const booked = moneyOf.get(s.id) ?? [];
    const money = booked.filter((m) => m.source !== "refund");
    const returned = booked.filter((m) => m.source === "refund");
    const refund = returned.reduce((sum, m) => sum - m.amount, 0);
    const uses = usesOf.get(s.id) ?? [];
    const paid = s.paymentStatus === "success";
    // An extra print being paid for leaves the session "pending" for a moment: money or a redemption still makes it a real session.
    if (!paid && booked.length === 0 && uses.length === 0) { totals.unpaid += 1; continue; }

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
      qris, cash, other, refund, refundReason: returned[0]?.reason ?? null, extraSheets: s.extraPrints, extra, gross: qris + cash + other - refund, partner: 0, owner: 0, photos: s.photos, shareUrl: s.shareUrl,
    };
    // A refunded session earns the partner nothing.
    row.partner = refund > 0 ? 0 : share ? eventPartner(share, row) : boothPartner(agreements, row, s.kioskKeyId, day);
    row.owner = row.gross - row.partner;
    rows.push(row);

    totals.sessions += 1;
    if (row.gross > 0 && qris + cash + other - extra > 0 && refund === 0) totals.paidSessions += 1;
    if (refund > 0) { totals.refund.count += 1; totals.refund.amount += refund; }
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

  const sharing: EventReport["sharing"] = share
    ? { source: "event", partnerName: share.partnerName, rule: shareRule(share), perSession: share.mode === "fixed" ? share.value : null }
    : agreements.length > 0
      ? { source: "booth", partnerName: agreements.map((a) => a.partnerName).join(", "), rule: agreements.map((a) => `${a.partnerName}: ${a.fixedAmount ? `${rp(a.fixedAmount)} per sesi berbayar` : `${a.sharePercent}%`}`).join("; "), perSession: agreements.length === 1 ? agreements[0].fixedAmount : null }
      : { source: "none", partnerName: "", rule: "", perSession: null };

  return { eventName: input.eventName, issuer: input.issuer?.trim() || "Penyelenggara", from, to, generatedAt: (input.now ?? new Date()).toISOString(), sharing, totals, rows, vouchers: [...voucherUse.values()].sort((a, b) => b.uses - a.uses) };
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
  const [rows, money, uses, booths, agreements, [tenant]] = await Promise.all([
    db.select({
      id: sessions.id, createdAt: sessions.createdAt, kioskKeyId: sessions.kioskKeyId, paymentStatus: sessions.paymentStatus, paymentMethod: sessions.paymentMethod,
      voucherCode: sessions.voucherCode, shareUrl: sessions.shareUrl, photoUrls: sessions.photoUrls, extraPrints: sessions.additionalPrintsPaid,
    }).from(sessions).where(inEvent),
    db.select({ sessionId: paymentRecords.sessionId, source: paymentRecords.source, method: paymentRecords.method, amount: paymentRecords.amount, flag: paymentRecords.flag, details: paymentRecords.gatewayDetails })
      .from(paymentRecords).innerJoin(sessions, eq(sessions.id, paymentRecords.sessionId)).where(and(inEvent, eq(paymentRecords.tenantId, tenantId))),
    db.select({ sessionId: voucherRedemptions.sessionId, purpose: voucherRedemptions.redemptionPurpose, voucherType: vouchers.voucherType, code: vouchers.code, finalAmount: voucherRedemptions.finalAmount })
      .from(voucherRedemptions).innerJoin(vouchers, eq(vouchers.id, voucherRedemptions.voucherId)).innerJoin(sessions, eq(sessions.id, voucherRedemptions.sessionId))
      .where(and(inEvent, eq(voucherRedemptions.tenantId, tenantId))).orderBy(asc(voucherRedemptions.redeemedAt)),
    db.select({ id: kioskKeys.id, label: kioskKeys.label }).from(kioskKeys).where(eq(kioskKeys.tenantId, tenantId)),
    event.revenueShare ? Promise.resolve([]) : db.select().from(revenueShares).where(and(eq(revenueShares.tenantId, tenantId), eq(revenueShares.active, true))),
    db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)),
  ]);
  const usedBooths = new Set(rows.map((r) => r.kioskKeyId));
  return buildEventReport({
    eventName: event.name,
    issuer: tenant?.name,
    sessions: rows.map((r) => ({ ...r, photos: Array.isArray(r.photoUrls) ? r.photoUrls.length : 0 })),
    money: money.map(({ details, ...m }) => ({ ...m, amount: Number(m.amount), reason: details?.reason ?? null })),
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

// ---- Refund -------------------------------------------------------------------------------------------------------------

/**
 * Records that ALL the money of one event session was given back (e.g. cancelled because of rain). Bookkeeping only: the app
 * moves no money and leaves the wallet ledger alone — the tenant pays the guest themselves. One refund per session.
 */
export async function refundEventSession(tenantId: string, event: EventRow, sessionId: string, reason: string, by: string): Promise<{ amount: number } | { error: string; status: number }> {
  const why = reason.trim().slice(0, 200);
  if (!why) return { error: "Alasan refund wajib diisi", status: 400 };
  const row = (await loadEventReport(tenantId, event)).rows.find((r) => r.sessionId === sessionId);
  if (!row) return { error: "Sesi tidak ditemukan", status: 404 };
  if (row.refund > 0) return { error: "Sesi ini sudah direfund", status: 409 };
  if (row.gross <= 0) return { error: "Sesi ini tidak punya uang yang bisa direfund", status: 400 };
  const [session] = await db.select({ kioskKeyId: sessions.kioskKeyId }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
  const written = await db.transaction(async (tx) => {
    let count = 0;
    for (const method of ["qris", "cash", "other"] as const) {
      if (row[method] <= 0) continue;
      const added = await recordPayment(tx, {
        tenantId, ref: `refund:session:${sessionId}:${method}`, source: "refund", method, amount: (-row[method]).toFixed(2), sessionId,
        kioskKeyId: session?.kioskKeyId ?? null, cashierName: by, gatewayRef: row.code, gatewayDetails: { reason: why },
      });
      if (added) count += 1;
    }
    return count;
  });
  // Two clicks at once: the unique ref lets only one of them write.
  return written > 0 ? { amount: row.gross } : { error: "Sesi ini sudah direfund", status: 409 };
}

// ---- PDF ---------------------------------------------------------------------------------------------------------------

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const when = (iso: string) => new Date(iso).toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jakarta" });

const longDate = (d: Date) => d.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" });

/** The days the report covers: the chosen range, else from the first to the last session in it. */
function periodOf(r: EventReport): string {
  const day = (d: string) => longDate(new Date(`${d}T12:00:00+07:00`));
  const first = r.from ? day(r.from) : r.rows.length ? longDate(new Date(r.rows[0].at)) : null;
  const last = r.to ? day(r.to) : r.rows.length ? longDate(new Date(r.rows[r.rows.length - 1].at)) : null;
  if (!first || !last) return first ?? last ?? "Belum ada sesi";
  return first === last ? first : `${first} – ${last}`;
}

/** `gallery`: session codes link to the guest's gallery. Off for a copy handed to someone who should not open guests' photos. */
export function eventReportHtml(r: EventReport, gallery = true): string {
  const t = r.totals;
  const shared = r.sharing.source !== "none";
  const partner = esc(r.sharing.partnerName);
  const issuer = esc(r.issuer);
  const partnerSessions = r.rows.filter((x) => x.partner > 0).length;
  // "22 sesi × Rp 10.000" only when it really multiplies out (a heavily discounted session pays the partner less).
  const basis = r.sharing.perSession && partnerSessions * r.sharing.perSession === t.partner
    ? `${partnerSessions} sesi × ${rp(r.sharing.perSession)}`
    : esc(r.sharing.rule);
  const notShared = r.rows.filter((x) => x.gross === 0 && x.partner === 0 && x.refund === 0).length;
  const incomeLabel = t.refund.count ? "Pemasukan bersih" : "Pemasukan kotor";
  const manyBooths = new Set(r.rows.map((x) => x.booth)).size > 1;

  const income: [string, string, number][] = [
    ["Pembayaran QRIS", `${t.qris.count}`, t.qris.amount],
    ["Pembayaran cash", `${t.cash.count}`, t.cash.amount],
    ...(t.other.count || t.other.amount ? [["Pembayaran lain", `${t.other.count}`, t.other.amount] as [string, string, number]] : []),
    ...(t.extraPrint.sheets || t.extraPrint.amount ? [[`Cetak tambahan (${t.extraPrint.sheets} lembar)`, "-", t.extraPrint.amount] as [string, string, number]] : []),
  ];
  const activity = (["qris", "cash", "voucher", "staff", "free", "other"] as const)
    .filter((c) => t[c].count > 0).map((c) => [CATEGORY_LABEL[c], t[c].count] as const);

  const card = (label: string, amount: number, note: string, dark = false) =>
    `<div class="card${dark ? " dark" : ""}"><span>${label}</span><b>${rp(amount)}</b><span>${note}</span></div>`;
  const code = (x: ReportRow) =>
    gallery && x.shareUrl && /^https?:/i.test(x.shareUrl) ? `<a href="${esc(x.shareUrl)}">${x.code}</a>` : x.code;
  let section = 0;
  const h2 = (title: string) => `<h2>${++section}. ${title}</h2>`;

  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Laporan ${esc(r.eventName)}</title><style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:"Segoe UI",Arial,Helvetica,sans-serif;color:#17202a;font-size:10pt;line-height:1.45;-webkit-print-color-adjust:exact;print-color-adjust:exact}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:12pt;border-bottom:2.5pt solid #17202a;padding-bottom:8pt}
.brand{font-weight:800;letter-spacing:2pt;font-size:9pt;color:#5d6d7e;text-transform:uppercase}
h1{font-size:18pt;line-height:1.2;margin-top:2pt}.meta{text-align:right;font-size:8.5pt;color:#5d6d7e;white-space:nowrap}
h2{font-size:11pt;margin:13pt 0 4pt;break-after:avoid}
.cards{display:flex;gap:8pt;margin-top:12pt}.card{flex:1;border:1pt solid #d5d8dc;border-radius:6pt;padding:9pt 11pt}
.card.dark{background:#17202a;border-color:#17202a;color:#fff}.card span{display:block;font-size:8.5pt;opacity:.75}.card b{display:block;font-size:16pt}
table{width:100%;border-collapse:collapse}thead{display:table-header-group}tr{break-inside:avoid}
th{background:#eef0f2;text-align:left;font-size:8.5pt;padding:4pt 7pt}td{padding:3.6pt 7pt;border-bottom:.6pt solid #e1e4e7}
.n{text-align:right;white-space:nowrap}tr.sum td{font-weight:700;border-top:1.2pt solid #17202a;border-bottom:1.2pt solid #17202a}
.neg,tr.neg td{color:#a93226}
.note{font-size:8.5pt;color:#5d6d7e;margin-top:5pt}
.sign{display:flex;justify-content:space-between;margin-top:16pt;break-inside:avoid;text-align:center}.sign div{width:40%}
.sign i{display:block;height:36pt;border-bottom:.8pt solid #17202a;margin-bottom:3pt}
.detail{break-before:page}.detail h2{margin-top:0}.detail td{font-size:8.5pt}.mono{font-family:Consolas,monospace}a{color:#1d4ed8}
</style></head><body>
<header><div><div class="brand">${issuer}</div><h1>Laporan Event<br>${esc(r.eventName)}</h1></div>
<div class="meta">Periode: ${esc(periodOf(r))}<br>Disusun: ${esc(when(r.generatedAt))} WIB</div></header>

<div class="cards">
${card(incomeLabel, t.gross, `${t.paidSessions} sesi berbayar`)}
${shared ? card(`Bagi hasil ${partner}`, t.partner, basis, true) + card(`Bagian ${issuer}`, t.owner, "setelah bagi hasil") : ""}
</div>

${h2("Rekap pemasukan")}
<table><thead><tr><th>Keterangan</th><th class="n">Sesi</th><th class="n">Jumlah</th></tr></thead><tbody>
${income.map(([label, count, amount]) => `<tr><td>${label}</td><td class="n">${count}</td><td class="n">${rp(amount)}</td></tr>`).join("")}
${t.refund.count ? `<tr class="neg"><td>Refund</td><td class="n">−${t.refund.count}</td><td class="n">− ${rp(t.refund.amount)}</td></tr>` : ""}
<tr class="sum"><td>${incomeLabel}</td><td class="n">${t.qris.count + t.cash.count + t.other.count - t.refund.count}</td><td class="n">${rp(t.gross)}</td></tr>
</tbody></table>

${shared ? `${h2("Perhitungan bagi hasil")}
<table><thead><tr><th>Penerima</th><th>Dasar hitung</th><th class="n">Jumlah</th></tr></thead><tbody>
<tr><td>${partner}</td><td>${basis}</td><td class="n">${rp(t.partner)}</td></tr>
<tr><td>${issuer}</td><td>${rp(t.gross)} − ${rp(t.partner)}</td><td class="n">${rp(t.owner)}</td></tr>
<tr class="sum"><td>Total</td><td></td><td class="n">${rp(t.gross)}</td></tr>
</tbody></table>
<div class="note">Aturan: ${esc(r.sharing.rule)}.${notShared ? ` ${notShared} sesi tanpa uang masuk (voucher/gratis) tidak dihitung untuk mitra.` : ""}${t.refund.count ? ` ${t.refund.count} sesi yang direfund tidak dihitung untuk mitra.` : ""}</div>` : ""}

${h2("Aktivitas booth")}
<table><thead><tr><th>Cara masuk</th><th class="n">Sesi</th></tr></thead><tbody>
${activity.map(([label, count]) => `<tr><td>${label}</td><td class="n">${count}</td></tr>`).join("")}
<tr class="sum"><td>Total sesi</td><td class="n">${t.sessions}</td></tr>
</tbody></table>
<div class="note">Cetak tambahan: ${t.extraPrint.sheets} lembar.${t.unpaid ? ` ${t.unpaid} sesi tidak selesai dibayar (tidak masuk hitungan).` : ""}${t.refund.count ? ` Jumlah sesi di atas termasuk ${t.refund.count} yang direfund.` : ""}</div>

${shared ? `<div class="sign"><div>${issuer}<i></i>Nama &amp; tanggal</div><div>${partner}<i></i>Nama &amp; tanggal</div></div>` : ""}

<section class="detail"><h2>Lampiran: rincian ${t.sessions} sesi</h2>
<table><thead><tr><th>No</th><th>Waktu (WIB)</th><th>Kode sesi</th>${manyBooths ? "<th>Booth</th>" : ""}<th>Cara masuk</th><th class="n">Total</th>${shared ? '<th class="n">Mitra</th>' : ""}</tr></thead><tbody>
${r.rows.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(when(x.at))}</td><td class="mono">${code(x)}</td>${manyBooths ? `<td>${esc(x.booth)}</td>` : ""}<td>${CATEGORY_LABEL[x.category]}${x.voucherCode ? ` (${esc(x.voucherCode)})` : ""}${x.extraSheets ? ` + ${x.extraSheets} lbr` : ""}${x.refund ? ` · <span class="neg">Direfund ${rp(x.refund)}: ${esc(x.refundReason)}</span>` : ""}</td><td class="n">${rp(x.gross)}</td>${shared ? `<td class="n">${rp(x.partner)}</td>` : ""}</tr>`).join("")}
${r.rows.length === 0 ? `<tr><td colspan="7">Belum ada sesi pada periode ini.</td></tr>` : ""}
</tbody></table></section>
</body></html>`;
}

export async function renderReportPdf(html: string): Promise<Buffer> {
  const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true });
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setContent(html, { waitUntil: "load" });
    return Buffer.from(await page.pdf({ format: "A4", printBackground: true, margin: { top: "14mm", bottom: "15mm", left: "13mm", right: "13mm" },
      displayHeaderFooter: true, headerTemplate: "<span></span>",
      footerTemplate: `<div style="width:100%;font-size:7pt;color:#808b96;text-align:right;padding:0 13mm">Halaman <span class="pageNumber"></span> dari <span class="totalPages"></span></div>`,
    }));
  } finally {
    await browser.close();
  }
}
