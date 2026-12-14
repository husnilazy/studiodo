import { Router, type Request } from "express";
import { and, desc, eq, gt, gte, inArray, isNull, lt, lte, ne, or } from "drizzle-orm";
import { db } from "../db/client.js";
import { kioskKeys, packages, paymentRecords, posOrders, posRefunds, sessions, voucherRedemptions, vouchers } from "../db/schema.js";
import { requireOwner, requireStaffAuth } from "../middleware/staffAuth.js";
import { parseRange, summarizeIncome } from "../lib/dailyIncome.js";
import { posOrderSummary, sessionOrderSummary, type OrderSummary } from "../lib/orderDetail.js";
import { dokuInvoicePaid, queryDokuQris } from "../lib/doku.js";
import { getDokuConfig } from "./payment.js";
import { recordPayment } from "../lib/moneyBook.js";
import { expireSiblingPendingSessions } from "../lib/sessionHygiene.js";
import { logEvent } from "../lib/platformEvents.js";
import { posShifts } from "../db/schema.js";

// Finance (mounted at /api/finance): daily income and the transaction history, both from the money book (payment_records).
// The owner sees everything; a crew member only the transactions of their own booth. Every query is scoped to req.tenantId.

export const financeRouter = Router();
financeRouter.use(requireStaffAuth);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (v: unknown) => Number(v ?? 0);

/** The booth this request is limited to: always their own for crew; for the owner an optional filter. */
function boothFilter(req: Request): string | null {
  if (req.staff!.role === "crew") return req.staff!.boothId;
  const wanted = String(req.query.boothId ?? "");
  return UUID.test(wanted) ? wanted : null;
}

async function boothList(tenantId: string) {
  const rows = await db.select({ id: kioskKeys.id, label: kioskKeys.label, revokedAt: kioskKeys.revokedAt }).from(kioskKeys).where(eq(kioskKeys.tenantId, tenantId));
  return rows.map((b) => ({ id: b.id, label: b.label || `Booth ${b.id.slice(0, 4)}`, revoked: Boolean(b.revokedAt) }));
}

async function moneyRows(tenantId: string, start: Date, end: Date, boothId: string | null) {
  const rows = await db.select().from(paymentRecords).where(and(
    eq(paymentRecords.tenantId, tenantId), gte(paymentRecords.paidAt, start), lt(paymentRecords.paidAt, end),
    ...(boothId ? [eq(paymentRecords.kioskKeyId, boothId)] : []),
  )).orderBy(desc(paymentRecords.paidAt));
  return rows.map((r) => ({ ...r, amount: num(r.amount) }));
}

// GET /api/finance/summary?from&to&boothId — WIB days
financeRouter.get("/summary", requireOwner, async (req, res) => {
  const range = parseRange(req.query.from, req.query.to);
  if ("error" in range) return res.status(400).json({ error: range.error });
  const tenantId = req.tenantId!;
  const boothId = boothFilter(req);
  const [rows, booths, redemptions, freeSessions, offline] = await Promise.all([
    moneyRows(tenantId, range.start, range.end, boothId),
    boothList(tenantId),
    db.select({ discount: voucherRedemptions.discountAmount }).from(voucherRedemptions).where(and(
      eq(voucherRedemptions.tenantId, tenantId), gte(voucherRedemptions.redeemedAt, range.start), lt(voucherRedemptions.redeemedAt, range.end),
      ...(boothId ? [eq(voucherRedemptions.kioskKeyId, boothId)] : []),
    )),
    db.select({ method: sessions.paymentMethod, total: sessions.totalAmount }).from(sessions).where(and(
      eq(sessions.tenantId, tenantId), eq(sessions.paymentStatus, "success"), gte(sessions.createdAt, range.start), lt(sessions.createdAt, range.end),
      ...(boothId ? [eq(sessions.kioskKeyId, boothId)] : []),
    )),
    // Sold while the booth was offline: nobody has confirmed that the money was taken, so it is not income yet.
    db.select({ total: sessions.totalAmount }).from(sessions).where(and(
      eq(sessions.tenantId, tenantId), eq(sessions.paymentMethod, "offline"), ne(sessions.paymentStatus, "success"), gt(sessions.totalAmount, "0"),
      gte(sessions.createdAt, range.start), lt(sessions.createdAt, range.end),
      ...(boothId ? [eq(sessions.kioskKeyId, boothId)] : []),
    )),
  ]);
  const summary = summarizeIncome(rows, range.from, range.to);
  const label = new Map(booths.map((b) => [b.id, b.label]));
  res.json({
    from: range.from, to: range.to, boothId, boothOptions: booths.filter((b) => !b.revoked),
    ...summary,
    booths: summary.booths.map((b) => ({ ...b, label: b.boothId ? label.get(b.boothId) ?? "Booth dihapus" : "Tanpa booth (kasir pusat / data lama)" })),
    // Activity that moved no money at the booth, shown next to the money so the two are never confused.
    activity: {
      offlinePending: { count: offline.length, amount: offline.reduce((sum, s) => sum + num(s.total), 0) },
      paidSessions: freeSessions.length,
      cashCodeSessions: freeSessions.filter((s) => s.method === "cash").length,
      freeVoucherSessions: freeSessions.filter((s) => s.method === "voucher" && num(s.total) === 0).length,
      eventSessions: freeSessions.filter((s) => s.method === "event").length,
      voucherRedemptions: redemptions.length,
      discountGiven: redemptions.reduce((sum, r) => sum + num(r.discount), 0),
    },
  });
});

export interface TransactionItem {
  key: string;
  type: "session" | "order" | "voucher";
  id: string; // what the detail screen opens
  at: Date;
  kind: "money" | "refund" | "free" | "unpaid" | "offline";
  source: string;
  method: string;
  provider: string | null;
  amount: number;
  boothId: string | null;
  boothLabel: string | null;
  cashier: string | null;
  reference: string | null;
  gatewayTxnId: string | null;
  voucherCode: string | null;
  flag: string | null;
  estimated: boolean;
  orderLabel: string | null; // which package (or cashier items) was ordered
  printLabel: string | null; // whether extra prints were added
}

// GET /api/finance/transactions?from&to&boothId&method&kind&q&page&pageSize
// Money movements, plus paid sessions that moved no money (voucher / event / cash code) and, with kind=unpaid, sessions that
// reached a payment gateway but were never confirmed — the ones to compare against the gateway's own list.
financeRouter.get("/transactions", async (req, res) => {
  const range = parseRange(req.query.from, req.query.to);
  if ("error" in range) return res.status(400).json({ error: range.error });
  const tenantId = req.tenantId!;
  const boothId = boothFilter(req);
  const [rows, booths, sessionRows] = await Promise.all([
    moneyRows(tenantId, range.start, range.end, boothId),
    boothList(tenantId),
    db.select({
      id: sessions.id, createdAt: sessions.createdAt, method: sessions.paymentMethod, status: sessions.paymentStatus, total: sessions.totalAmount,
      voucherCode: sessions.voucherCode, boothId: sessions.kioskKeyId, invoice: sessions.xenditInvoiceId, invoices: sessions.paymentInvoices,
    }).from(sessions).where(and(
      eq(sessions.tenantId, tenantId), gte(sessions.createdAt, range.start), lt(sessions.createdAt, range.end),
      ...(boothId ? [eq(sessions.kioskKeyId, boothId)] : []),
    )),
  ]);
  const label = new Map(booths.map((b) => [b.id, b.label]));
  // A session may have been paid on another day than it started, so ask the book about these sessions, not only about this range.
  const booked = new Set<string>(rows.flatMap((r) => (r.sessionId ? [r.sessionId] : [])));
  const unbookedIds = sessionRows.map((s) => s.id).filter((id) => !booked.has(id));
  for (let i = 0; i < unbookedIds.length; i += 500) {
    const found = await db.select({ sessionId: paymentRecords.sessionId }).from(paymentRecords)
      .where(and(eq(paymentRecords.tenantId, tenantId), inArray(paymentRecords.sessionId, unbookedIds.slice(i, i + 500))));
    for (const f of found) booked.add(f.sessionId!);
  }
  const codeOfSession = new Map(sessionRows.map((s) => [s.id, s.voucherCode]));

  const items: TransactionItem[] = rows.map((r) => ({
    key: `r:${r.id}`,
    type: r.sessionId ? "session" : r.posOrderId ? "order" : "voucher",
    id: (r.sessionId ?? r.posOrderId ?? r.voucherId)!,
    at: r.paidAt, kind: r.source === "refund" ? "refund" : "money", source: r.source, method: r.method, provider: r.provider, amount: r.amount,
    boothId: r.kioskKeyId, boothLabel: r.kioskKeyId ? label.get(r.kioskKeyId) ?? "Booth dihapus" : null, cashier: r.cashierName,
    reference: r.gatewayRef, gatewayTxnId: r.gatewayTxnId, voucherCode: r.sessionId ? codeOfSession.get(r.sessionId) ?? null : null,
    flag: r.flag, estimated: r.estimated, orderLabel: null, printLabel: null,
  }));
  for (const s of sessionRows) {
    if (booked.has(s.id)) continue;
    const paid = s.status === "success";
    const triedGateway = Boolean(s.invoice) || (s.invoices?.length ?? 0) > 0;
    const awaitingCash = !paid && s.method === "offline" && num(s.total) > 0;
    if (!paid && !triedGateway && !awaitingCash) continue; // never reached a payment: nothing to reconcile
    items.push({
      key: `s:${s.id}`, type: "session", id: s.id, at: s.createdAt, kind: paid ? "free" : awaitingCash ? "offline" : "unpaid", source: "session",
      method: paid && s.method === "cash" ? "cash_code" : s.method, provider: null, amount: paid ? 0 : num(s.total),
      boothId: s.boothId, boothLabel: s.boothId ? label.get(s.boothId) ?? "Booth dihapus" : null, cashier: null,
      reference: s.invoice?.split("|")[0] ?? null, gatewayTxnId: s.invoice?.split("|")[1] ?? null, voucherCode: s.voucherCode, flag: paid || awaitingCash ? null : s.status, estimated: false, orderLabel: null, printLabel: null,
    });
  }
  await describeOrders(tenantId, items);

  const kind = String(req.query.kind ?? "");
  const method = String(req.query.method ?? "");
  const q = String(req.query.q ?? "").trim().toLowerCase();
  const filtered = items.filter((it) => {
    // "unpaid" and unconfirmed offline rows are only shown when asked for: they are not transactions.
    if (kind ? it.kind !== kind : it.kind === "unpaid" || it.kind === "offline") return false;
    if (method === "qris" && it.method !== "qris" && !(it.kind === "unpaid" && it.method === "doku")) return false;
    if (method && method !== "qris" && it.method !== method) return false;
    if (q && ![it.reference, it.gatewayTxnId, it.voucherCode, it.id, it.cashier, String(it.amount)].some((v) => v?.toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => b.at.getTime() - a.at.getTime());

  const pageSize = Math.min(5000, Math.max(1, Math.floor(num(req.query.pageSize)) || 25));
  const page = Math.max(1, Math.floor(num(req.query.page)) || 1);
  res.json({
    from: range.from, to: range.to, page, pageSize, total: filtered.length,
    sum: filtered.filter((i) => i.kind !== "unpaid" && i.kind !== "offline" && i.flag !== "sandbox").reduce((s, i) => s + i.amount, 0),
    boothOptions: booths.filter((b) => !b.revoked && (req.staff!.role === "owner" || b.id === boothId)),
    items: filtered.slice((page - 1) * pageSize, page * pageSize),
  });
});

/** Fills in what was ordered for every row that points at a kiosk session or a cashier sale. */
async function describeOrders(tenantId: string, items: TransactionItem[]) {
  const sessionIds = [...new Set(items.filter((i) => i.type === "session").map((i) => i.id))];
  const orderIds = [...new Set(items.filter((i) => i.type === "order").map((i) => i.id))];
  const summaries = new Map<string, OrderSummary>();
  if (sessionIds.length) {
    const names = new Map((await db.select({ id: packages.id, name: packages.name }).from(packages).where(eq(packages.tenantId, tenantId))).map((p) => [p.id, p.name]));
    for (let i = 0; i < sessionIds.length; i += 500) {
      const found = await db.select({ id: sessions.id, packageId: sessions.packageId, extras: sessions.selectedExtras, paid: sessions.additionalPrintsPaid, pending: sessions.additionalPrintsPending })
        .from(sessions).where(and(eq(sessions.tenantId, tenantId), inArray(sessions.id, sessionIds.slice(i, i + 500))));
      for (const s of found) summaries.set(s.id, sessionOrderSummary(s.packageId ? names.get(s.packageId) ?? null : null, s.extras, s.paid, s.pending));
    }
  }
  for (let i = 0; i < orderIds.length; i += 500) {
    const found = await db.select({ id: posOrders.id, items: posOrders.items }).from(posOrders).where(and(eq(posOrders.tenantId, tenantId), inArray(posOrders.id, orderIds.slice(i, i + 500))));
    for (const o of found) summaries.set(o.id, posOrderSummary(o.items));
  }
  for (const item of items) Object.assign(item, summaries.get(item.id) ?? {});
}

/** "<invoice>|<DOKU reference>" (direct QRIS) or just the invoice number. */
const splitInvoice = (value: string) => ({ invoice: value.split("|")[0], txnId: value.split("|")[1] || null });

// GET /api/finance/detail/:type/:id — everything known about one transaction, for matching with the gateway's records.
financeRouter.get("/detail/:type/:id", async (req, res) => {
  const tenantId = req.tenantId!;
  const type = String(req.params.type);
  const id = String(req.params.id);
  if (!UUID.test(id) || !["session", "order", "voucher"].includes(type)) return res.status(404).json({ error: "Transaksi tidak ditemukan" });

  let session: typeof sessions.$inferSelect | undefined;
  let order: typeof posOrders.$inferSelect | undefined;
  let voucher: typeof vouchers.$inferSelect | undefined;
  const mySessions = (where: ReturnType<typeof eq>) => db.select().from(sessions).where(and(eq(sessions.tenantId, tenantId), where));
  const myOrders = (where: ReturnType<typeof eq>) => db.select().from(posOrders).where(and(eq(posOrders.tenantId, tenantId), where));
  const myVouchers = (where: ReturnType<typeof eq>) => db.select().from(vouchers).where(and(eq(vouchers.tenantId, tenantId), where));

  if (type === "session") [session] = await mySessions(eq(sessions.id, id));
  if (type === "order") [order] = await myOrders(eq(posOrders.id, id));
  if (type === "voucher") [voucher] = await myVouchers(eq(vouchers.id, id));
  if (!session && !order && !voucher) return res.status(404).json({ error: "Transaksi tidak ditemukan" });
  if (req.staff!.role === "crew") {
    // A crew member opens only what happened in their own booth.
    const booth = req.staff!.boothId;
    const book = voucher ? await db.select({ k: paymentRecords.kioskKeyId }).from(paymentRecords).where(and(eq(paymentRecords.tenantId, tenantId), eq(paymentRecords.voucherId, voucher.id))) : [];
    const mine = session ? session.kioskKeyId === booth : order ? order.kioskKeyId === booth : book.some((b) => b.k === booth);
    if (!mine) return res.status(404).json({ error: "Transaksi tidak ditemukan" });
  }

  // Follow the chain: cashier order → booth code → the session that used it (and back).
  const redemptions = await db.select({ r: voucherRedemptions, v: vouchers }).from(voucherRedemptions).innerJoin(vouchers, eq(voucherRedemptions.voucherId, vouchers.id))
    .where(and(eq(voucherRedemptions.tenantId, tenantId), session ? eq(voucherRedemptions.sessionId, session.id) : undefined,
      session ? undefined : eq(voucherRedemptions.voucherId, voucher?.id ?? "00000000-0000-0000-0000-000000000000")));
  if (order?.kioskVoucherCode) [voucher] = await myVouchers(eq(vouchers.code, order.kioskVoucherCode));
  if (session && !voucher) voucher = redemptions.find((x) => x.v.voucherType === "cash")?.v ?? redemptions[0]?.v;
  if (voucher && !order) [order] = await myOrders(eq(posOrders.kioskVoucherCode, voucher.code));
  if (!session && voucher) {
    const [used] = await db.select({ sessionId: voucherRedemptions.sessionId }).from(voucherRedemptions).where(and(eq(voucherRedemptions.tenantId, tenantId), eq(voucherRedemptions.voucherId, voucher.id))).limit(1);
    if (used?.sessionId && voucher.voucherType === "cash") [session] = await mySessions(eq(sessions.id, used.sessionId));
  }

  const links = [
    session ? eq(paymentRecords.sessionId, session.id) : undefined,
    order ? eq(paymentRecords.posOrderId, order.id) : undefined,
    voucher?.voucherType === "cash" ? eq(paymentRecords.voucherId, voucher.id) : undefined,
  ].filter(Boolean);
  const [records, refunds, booths, pkg] = await Promise.all([
    links.length ? db.select().from(paymentRecords).where(and(eq(paymentRecords.tenantId, tenantId), or(...links))).orderBy(paymentRecords.paidAt) : Promise.resolve([]),
    order ? db.select().from(posRefunds).where(eq(posRefunds.orderId, order.id)).orderBy(posRefunds.createdAt) : Promise.resolve([]),
    boothList(tenantId),
    session?.packageId ? db.select({ name: packages.name, price: packages.price, photoCount: packages.photoCount }).from(packages).where(and(eq(packages.id, session.packageId), eq(packages.tenantId, tenantId))) : Promise.resolve([]),
  ]);
  const boothName = (key: string | null | undefined) => (key ? booths.find((b) => b.id === key)?.label ?? "Booth dihapus" : null);

  res.json({
    session: session ? {
      id: session.id, createdAt: session.createdAt, completedAt: session.completedAt, paidLateAt: session.paidLateAt,
      status: session.paymentStatus, method: session.paymentMethod, total: num(session.totalAmount),
      booth: boothName(session.kioskKeyId), packageName: pkg[0]?.name ?? null, packagePrice: pkg[0] ? num(pkg[0].price) : null,
      extras: session.selectedExtras, additionalPrintsPaid: session.additionalPrintsPaid, additionalPrintsPending: session.additionalPrintsPending,
      voucherCode: session.voucherCode, customerWhatsapp: session.customerWhatsapp, customerEmail: session.customerEmail,
      gatewayInvoices: [...new Set([...(session.paymentInvoices ?? []), ...(session.xenditInvoiceId ? [session.xenditInvoiceId] : [])])].map(splitInvoice),
    } : null,
    order: order ? {
      id: order.id, orderNumber: order.orderNumber, createdAt: order.createdAt, items: order.items, subtotal: num(order.subtotal), discount: num(order.discount),
      total: num(order.total), method: order.paymentMethod, cashReceived: order.cashReceived === null ? null : num(order.cashReceived),
      change: order.changeGiven === null ? null : num(order.changeGiven), status: order.status, refundedAmount: num(order.refundedAmount),
      cashier: order.cashierName, booth: boothName(order.kioskKeyId), customerName: order.customerName, customerWhatsapp: order.customerWhatsapp,
    } : null,
    voucher: voucher ? {
      id: voucher.id, code: voucher.code, type: voucher.voucherType, invoiceNumber: voucher.invoiceNumber, cashAmount: voucher.cashAmount === null ? null : num(voucher.cashAmount),
      customerName: voucher.customerName, createdBy: voucher.createdBy, createdAt: voucher.createdAt, usedCount: voucher.usedCount, active: voucher.active, boothScope: voucher.boothScope,
    } : null,
    redemptions: redemptions.map(({ r, v }) => ({ id: r.id, code: v.code, purpose: r.redemptionPurpose, original: num(r.originalAmount), discount: num(r.discountAmount), final: num(r.finalAmount), at: r.redeemedAt, booth: boothName(r.kioskKeyId), sessionId: r.sessionId })),
    records: records.map((r) => ({
      id: r.id, paidAt: r.paidAt, source: r.source, method: r.method, provider: r.provider, amount: num(r.amount), reference: r.gatewayRef, gatewayTxnId: r.gatewayTxnId,
      details: r.gatewayDetails, confirmedVia: r.confirmedVia, flag: r.flag, estimated: r.estimated, cashier: r.cashierName, booth: boothName(r.kioskKeyId),
    })),
    refunds: refunds.map((r) => ({ id: r.id, amount: num(r.amount), reason: r.reason, at: r.createdAt })),
  });
});

// POST /api/finance/offline/:id/confirm — { received: true }: the person confirms the cash for an offline session is really in
// hand. Only then is it income. Crew confirm only their own booth's sessions; the name of whoever confirmed is kept.
financeRouter.post("/offline/:id/confirm", async (req, res) => {
  const tenantId = req.tenantId!;
  const id = String(req.params.id);
  if (!UUID.test(id)) return res.status(404).json({ error: "Sesi tidak ditemukan" });
  if (req.body?.received !== true) return res.status(400).json({ error: "Centang bahwa uangnya sudah diterima." });
  const staff = req.staff!;
  const outcome = await db.transaction(async (tx) => {
    const [session] = await tx.select().from(sessions).where(and(eq(sessions.id, id), eq(sessions.tenantId, tenantId))).for("update");
    if (!session || (staff.role === "crew" && session.kioskKeyId !== staff.boothId)) return { error: "Sesi tidak ditemukan", status: 404 };
    if (session.paymentStatus === "success") return { error: "Sesi ini sudah lunas.", status: 409 };
    const amount = num(session.totalAmount);
    if (session.paymentMethod !== "offline" || amount <= 0) return { error: "Ini bukan sesi offline berbayar.", status: 409 };
    // If the booth's drawer that was open back then is still open, the cash is in it: count it in that shift.
    const [shift] = session.kioskKeyId
      ? await tx.select({ id: posShifts.id }).from(posShifts).where(and(eq(posShifts.tenantId, tenantId), eq(posShifts.kioskKeyId, session.kioskKeyId), isNull(posShifts.closedAt), lte(posShifts.openedAt, session.createdAt))).limit(1)
      : [];
    await tx.update(sessions).set({ paymentStatus: "success", paymentMethod: "cash" }).where(and(eq(sessions.id, id), eq(sessions.tenantId, tenantId)));
    await recordPayment(tx, {
      tenantId, ref: `offline:${id}`, source: "session", method: "cash", amount: amount.toFixed(2), paidAt: session.createdAt, sessionId: id,
      kioskKeyId: session.kioskKeyId, shiftId: shift?.id ?? null, crewId: staff.crewId, cashierName: staff.name, gatewayDetails: { confirmedAt: new Date().toISOString() },
    });
    return { ok: true as const, amount, inShift: Boolean(shift) };
  });
  if (!("ok" in outcome)) return res.status(outcome.status).json({ error: outcome.error });
  logEvent({ tenantId, level: "info", category: "kiosk", action: "session.offline_cash_confirmed", message: `${staff.name} mengonfirmasi cash sesi offline Rp ${Number(outcome.amount).toLocaleString("id-ID")}`, actorType: "tenant_admin", metadata: { sessionId: id } });
  expireSiblingPendingSessions(tenantId, id).catch(console.error);
  res.json({ ok: true, amount: outcome.amount, inShift: outcome.inShift });
});

// POST /api/finance/detail/session/:id/doku-status — asks DOKU about every invoice of a session. READ ONLY: it never changes the
// session or the books; it only shows where DOKU and STUDIODO disagree.
financeRouter.post("/detail/session/:id/doku-status", requireOwner, async (req, res) => {
  const tenantId = req.tenantId!;
  const id = String(req.params.id);
  const [session] = UUID.test(id) ? await db.select({ invoice: sessions.xenditInvoiceId, history: sessions.paymentInvoices }).from(sessions).where(and(eq(sessions.id, id), eq(sessions.tenantId, tenantId))) : [];
  if (!session) return res.status(404).json({ error: "Transaksi tidak ditemukan" });
  const doku = await getDokuConfig(tenantId);
  if (!doku) return res.status(400).json({ error: "DOKU belum diatur untuk akun ini." });
  // Only DOKU invoices (they are built from the session id); Xendit ids cannot be asked here.
  const refs = [...new Set([session.invoice, ...[...(session.history ?? [])].reverse()].filter((v): v is string => Boolean(v) && v!.startsWith(id)))].slice(0, 10);
  const booked = await db.select({ reference: paymentRecords.gatewayRef }).from(paymentRecords).where(and(eq(paymentRecords.tenantId, tenantId), eq(paymentRecords.sessionId, id)));
  const results = [];
  for (const ref of refs) {
    const { invoice, txnId } = splitInvoice(ref);
    let paid: boolean | null = null; // null = DOKU could not be asked
    try {
      paid = txnId && doku.snap ? (await queryDokuQris(doku, { partnerReferenceNo: invoice, referenceNo: txnId })).paid : await dokuInvoicePaid(doku, invoice);
    } catch (error) {
      console.error("[finance] gagal cek DOKU", invoice, error);
    }
    results.push({ invoice, txnId, paid, recorded: booked.some((b) => b.reference === invoice) });
  }
  res.json({ environment: doku.production ? "production" : "sandbox", results });
});
