import { Router } from "express";
import crypto from "node:crypto";
import { db } from "../db/client.js";
import { tenantSettings, tenants, sessions, templates, vouchers, voucherRedemptions, paymentRecords, walletLedger, events } from "../db/schema.js";
import { resolveFrameUrl } from "../lib/frameUrl.js";
import { and, eq, ne, sql, notInArray } from "drizzle-orm";
import { requireKioskAuth } from "../middleware/kioskAuth.js";
import { requireActiveSubscription } from "../middleware/requireActiveSubscription.js";
import { loadGateway } from "../lib/gateways.js";
import { expireSiblingPendingSessions } from "../lib/sessionHygiene.js";
import { createDokuCheckout, createDokuQris, dokuInvoicePaid, queryDokuQris, verifyDokuNotification, type DokuCfg } from "../lib/doku.js";
import { decryptSecret, readStoredSecret } from "../lib/secretBox.js";
import { loadPlatformDoku } from "../lib/platformDoku.js";
import { creditPlatformPayment } from "../lib/qrisBalance.js";
import { makeRateLimiter } from "../lib/clientIp.js";
import { dokuDetails, gatewayRecordRef, recordPayment, xenditDetails, type GatewayProof } from "../lib/moneyBook.js";
import { eventPrintConfig } from "../lib/events.js";
import { boothsOfVouchers } from "../lib/voucherBooths.js";
import { boothRefusesVoucher, cashShortfall, discountFor, isCashVoucher, sessionRefusesVoucher, voucherUnusable } from "../lib/voucherRules.js";

export const paymentRouter = Router();

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// No env-var fallback for Xendit credentials — unlike a single-tenant install,
// a shared env var here would mean every tenant without its own configured
// key/token implicitly shares one Xendit account and one webhook secret,
// letting any of them forge "payment succeeded" webhooks for the others.
// Each tenant must configure its own via Admin → Pembayaran QRIS Xendit.
//
// The one deliberate exception is a tenant a superadmin switched to platform settlement
// (tenants.qrisSettlement = 'platform'): their QRIS is collected on STUDIODO's own Xendit account — the platform
// gateway saved in Superadmin — and the tenant withdraws the balance (see routes/withdrawals.ts). The callback URL
// still carries the tenant id, and the token checked is the platform's, so one tenant still can't forge another's payment.
async function getXenditConfig(tenantId: string) {
  const [tenant] = await db.select({ qrisSettlement: tenants.qrisSettlement }).from(tenants).where(eq(tenants.id, tenantId));
  if (tenant?.qrisSettlement === "platform") {
    const gateway = await loadGateway("xendit");
    return {
      secretKey: gateway.enabled ? gateway.secretKey ?? undefined : undefined,
      webhookToken: gateway.webhookToken ?? undefined,
      demoMode: false,
    };
  }
  const [config] = await db
    .select({ secretKey: tenantSettings.xenditSecretKey, webhookToken: tenantSettings.xenditWebhookToken })
    .from(tenantSettings)
    .where(eq(tenantSettings.tenantId, tenantId));
  // Stored encrypted (older rows may still hold plain text — readStoredSecret handles both).
  const secretKey = readStoredSecret(config?.secretKey) ?? undefined;
  return {
    secretKey,
    webhookToken: readStoredSecret(config?.webhookToken) ?? undefined,
    demoMode: process.env.PAYMENT_DEMO_MODE === "true" && !secretKey,
  };
}

// DOKU: the tenant opts in via tenantSettings.paymentProvider = 'doku' (their own DOKU account). Platform-settled tenants use
// STUDIODO's DOKU account instead (lib/platformDoku.ts), since their money must land on STUDIODO's account; if that is not
// configured yet they fall back to the platform Xendit gateway so payments never stop.
export async function getDokuConfig(tenantId: string): Promise<DokuCfg | null> {
  // Platform-settled tenants are collected on STUDIODO's own DOKU account (Superadmin -> Pembayaran), whatever the tenant picked.
  const [owner] = await db.select({ settlement: tenants.qrisSettlement }).from(tenants).where(eq(tenants.id, tenantId));
  if (owner?.settlement === "platform") return loadPlatformDoku();
  const [row] = await db.select({
    provider: tenantSettings.paymentProvider, clientId: tenantSettings.dokuClientId, secretEnc: tenantSettings.dokuSecretKeyEnc, environment: tenantSettings.dokuEnvironment, settlement: tenants.qrisSettlement,
    qrisMode: tenantSettings.dokuQrisMode, merchantId: tenantSettings.dokuMerchantId, terminalId: tenantSettings.dokuTerminalId, postalCode: tenantSettings.dokuPostalCode, privateKeyEnc: tenantSettings.dokuSnapPrivateKeyEnc,
  }).from(tenantSettings).innerJoin(tenants, eq(tenants.id, tenantSettings.tenantId)).where(eq(tenantSettings.tenantId, tenantId));
  if (!row || row.provider !== "doku" || row.settlement === "platform") return null;
  const secretKey = decryptSecret(row.secretEnc);
  if (!row.clientId || !secretKey) return null;
  const cfg: DokuCfg = { clientId: row.clientId, secretKey, production: row.environment === "production" };
  // "QRIS langsung" (SNAP) needs the full set; anything missing falls back to the hosted checkout so payments never stop.
  if (row.qrisMode === "snap") {
    const privateKeyPem = decryptSecret(row.privateKeyEnc);
    if (row.merchantId && row.terminalId && privateKeyPem) cfg.snap = { merchantId: row.merchantId, terminalId: row.terminalId, postalCode: row.postalCode || "10110", privateKeyPem };
    else console.warn(`[doku] Mode QRIS langsung dipilih untuk tenant ${tenantId} tapi Merchant ID / Terminal ID / kunci privat belum lengkap - memakai Checkout.`);
  }
  return cfg;
}

// SNAP QRIS: the gateway reference is kept as "<partnerReferenceNo>|<DOKU referenceNo>" in xendit_invoice_id (both are needed to query it).
const dokuQrisRef = (invoice: string, referenceNo: string) => `${invoice}|${referenceNo}`;
const parseDokuQrisRef = (value: string | null | undefined) => {
  const [partnerReferenceNo, referenceNo] = String(value ?? "").split("|");
  return partnerReferenceNo && referenceNo ? { partnerReferenceNo, referenceNo } : null;
};

// Appends a gateway reference to the session's invoice history (never overwritten, unlike xenditInvoiceId which only holds the latest).
const addInvoice = (ref: string) => sql`${sessions.paymentInvoices} || ${JSON.stringify([ref])}::jsonb`;

const dokuNotificationPath = (tenantId: string) => `/api/payment/webhook/doku/${tenantId}`;

// Returns the DOKU checkout URL; the kiosk renders it as the QR code, exactly where a QRIS string would go.
async function createDokuPayment(cfg: DokuCfg, tenantId: string, invoiceNumber: string, amount: number) {
  const publicBase = String(process.env.PUBLIC_BASE_URL ?? "").replace(/\/$/, "");
  const checkout = await createDokuCheckout(cfg, {
    invoiceNumber, amount, dueMinutes: 15,
    notificationUrl: publicBase ? `${publicBase}${dokuNotificationPath(tenantId)}` : undefined,
  });
  return checkout.url;
}

async function createXenditQrisInvoice(tenantId: string, externalId: string, amount: number, secretKey: string) {
  // XENDIT_CALLBACK_URL, when set (e.g. an ngrok tunnel for local dev), is a
  // base URL up to ".../webhook/xendit" — the tenant-scoped path segment is
  // always appended, or Xendit's callback would hit a route that doesn't exist.
  const callbackBase = (process.env.XENDIT_CALLBACK_URL || `${process.env.PUBLIC_BASE_URL || "http://localhost:4050"}/api/payment/webhook/xendit`).replace(/\/$/, "");
  const callbackUrl = `${callbackBase}/${tenantId}`;
  const res = await fetch("https://api.xendit.co/qr_codes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Basic " + Buffer.from(`${secretKey}:`).toString("base64"),
    },
    body: JSON.stringify({
      external_id: externalId,
      type: "DYNAMIC",
      callback_url: callbackUrl,
      currency: "IDR",
      amount,
    }),
  });
  if (!res.ok) {
    throw new Error(`Xendit error: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as { id: string; qr_string: string };
}

/** `sessionId`: a session started in an event with its own print price is charged that price, even after the event ends. */
async function getPrintingConfig(tenantId: string, sessionId?: string) {
  const [config] = await db.select({ enabled: tenantSettings.additionalPrintEnabled, price: tenantSettings.additionalPrintPrice, max: tenantSettings.additionalPrintMax })
    .from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
  const base = { enabled: config?.enabled ?? true, price: Number(config?.price ?? 15000), max: config?.max ?? 5 };
  if (!sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId)) return base;
  const [own] = await db.select({ extraPrintPrice: events.extraPrintPrice, extraPrintMax: events.extraPrintMax })
    .from(sessions).innerJoin(events, eq(events.id, sessions.eventId)).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
  return eventPrintConfig(base, own);
}

// Shared by /voucher and /additional-print/voucher — the lookup, active-window,
// and quota checks are identical for both purposes; only what happens AFTER a
// voucher is found (which amount it's applied to, which session fields it
// touches) differs per caller.
type RedeemableVoucher = typeof vouchers.$inferSelect;
async function findRedeemableVoucher(tenantId: string, code: string, kioskKeyId: string | undefined): Promise<{ voucher: RedeemableVoucher } | { error: string; status: number }> {
  const normalizedCode = String(code ?? "").trim().toUpperCase();
  if (!normalizedCode) return { error: "Kode voucher wajib diisi", status: 400 };
  const byCode = (value: string) => db.select().from(vouchers).where(and(eq(vouchers.code, value), eq(vouchers.tenantId, tenantId)));
  let [voucher] = await byCode(normalizedCode);
  // A cashier's code may be typed without its "CASH-" prefix: less to type on the booth's screen.
  if (!voucher && /^[0-9A-F]{8}$/.test(normalizedCode)) [voucher] = await byCode(`CASH-${normalizedCode}`);
  if (!voucher) return { error: "Kode voucher tidak aktif", status: 404 };
  const unusable = voucherUnusable(voucher, new Date());
  if (unusable) return unusable;
  const allowed = voucher.boothScope === "all" ? [] : (await boothsOfVouchers([voucher.id])).get(voucher.id) ?? [];
  return boothRefusesVoucher(voucher.boothScope, allowed, kioskKeyId) ?? { voucher };
}

// Takes one use of a voucher in a single conditional UPDATE. The earlier "read usedCount, then write usedCount + 1" let two requests
// arriving together both pass the quota check, so a one-use cash voucher could pay for two sessions. Returns false when the
// voucher was used up (or switched off) by someone else in the meantime.
async function claimVoucherUse(dbx: Pick<typeof db, "update">, voucher: RedeemableVoucher, deactivate = false): Promise<boolean> {
  const claimed = await dbx.update(vouchers)
    .set(deactivate ? { usedCount: sql`${vouchers.usedCount} + 1`, active: false } : { usedCount: sql`${vouchers.usedCount} + 1` })
    .where(and(eq(vouchers.id, voucher.id), eq(vouchers.active, true), sql`(${vouchers.maxUses} is null or ${vouchers.usedCount} < ${vouchers.maxUses})`))
    .returning({ id: vouchers.id });
  return claimed.length > 0;
}
const VOUCHER_TAKEN = { error: "Kuota voucher sudah habis" };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A reusable cash code is money changing hands at every use, so every use is a row in the money book. */
async function recordCashCode(tx: Tx, entry: { tenantId: string; voucher: RedeemableVoucher; sessionId: string; redemptionId: string; source: "session" | "additional_print"; amount: number; kioskKeyId?: string }) {
  await recordPayment(tx, {
    tenantId: entry.tenantId, ref: `cashcode:${entry.redemptionId}`, source: entry.source, method: "cash", amount: entry.amount.toFixed(2),
    sessionId: entry.sessionId, voucherId: entry.voucher.id, kioskKeyId: entry.kioskKeyId ?? null, cashierName: `Kode cash ${entry.voucher.code}`, gatewayRef: entry.voucher.code,
  });
}

/** Adds the pending extra prints to the session. The row is locked, so two confirmations can never add the charge twice. */
async function completeAdditionalPrintPayment(tx: Tx, tenantId: string, sessionId: string, unitPrice: number): Promise<boolean> {
  const [session] = await tx.select().from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId))).for("update");
  if (!session || session.additionalPrintsPending <= 0) return false;
  const count = session.additionalPrintsPending;
  const amount = Number(session.totalAmount ?? 0) + count * unitPrice;
  await tx.update(sessions).set({
    additionalPrintsPaid: session.additionalPrintsPaid + count,
    additionalPrintsPending: 0,
    totalAmount: amount.toFixed(2),
    paymentStatus: "success",
    paymentPurpose: "session",
  }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
  return true;
}

// Marks a session (or its extra-print charge) as paid after a gateway confirmed it. The session must belong to this tenant,
// and an underpaid amount is ignored (a leaked webhook token/secret shouldn't be enough to mark an underpaid session as paid).
// Only enforced when the payload carried a parseable amount: silently rejecting a genuine payment over a missed field would hurt real customers.
// Credits the tenant's wallet for a gateway payment — except when STUDIODO's DOKU account is still in SANDBOX: those payments are
// simulated (no real money moved), and crediting them would let a tenant withdraw real money against fake sales. The session still
// completes, so sandbox testing works end to end; only the wallet stays untouched.
async function creditWallet(tenantId: string, sessionId: string, amount: number, ref: string, method: string) {
  if (method !== "qris" && method !== "doku") return;
  if (method === "doku") {
    const [owner] = await db.select({ settlement: tenants.qrisSettlement }).from(tenants).where(eq(tenants.id, tenantId));
    if (owner?.settlement === "platform" && !(await loadPlatformDoku())?.production) {
      console.warn(`[wallet] Pembayaran sesi ${sessionId} (Rp ${amount}) TIDAK dikreditkan: akun DOKU STUDIODO masih mode sandbox.`);
      return;
    }
  }
  await creditPlatformPayment(tenantId, sessionId, amount, ref);
}

/**
 * Credits money that did not settle a charge (a second QR was paid, or too little). It reached STUDIODO's account, so it is owed to
 * the tenant, who handles the customer. One guard: a payment credited BEFORE the money book existed would look new when the gateway
 * re-delivers it, so a session that only has old history is left for a manual adjustment instead of risking paying it twice.
 */
async function creditExtraMoney(tenantId: string, sessionId: string, amount: number, recordRef: string, method: string) {
  const [[wallet], records] = await Promise.all([
    db.select({ id: walletLedger.id }).from(walletLedger).where(and(eq(walletLedger.tenantId, tenantId), eq(walletLedger.sessionId, sessionId), eq(walletLedger.kind, "payment"))).limit(1),
    db.select({ ref: paymentRecords.ref, estimated: paymentRecords.estimated, flag: paymentRecords.flag }).from(paymentRecords).where(and(eq(paymentRecords.tenantId, tenantId), eq(paymentRecords.sessionId, sessionId))),
  ]);
  const hasOldHistory = Boolean(wallet) || records.some((r) => r.estimated);
  const settledSinceTheBook = records.some((r) => r.ref !== recordRef && !r.ref.startsWith("refund:") && !r.estimated && !r.flag);
  if (hasOldHistory && !settledSinceTheBook) {
    console.warn(`[wallet] Uang tambahan sesi ${sessionId} (Rp ${amount}) tidak otomatis dikreditkan: sesi berasal dari data lama. Periksa lalu koreksi manual bila perlu.`);
    return;
  }
  await creditWallet(tenantId, sessionId, amount, `extra:${recordRef}`, method);
}

// `forAdditional` is set by webhooks that learn WHICH invoice was paid from the payload (an extra-print invoice carries "-additional-"):
// a re-delivered notification for the first payment must never complete a later extra-print charge, and vice versa. Callers that
// asked the gateway about the session's CURRENT invoice themselves (status polling) leave it undefined.
// Every gateway-confirmed payment is also written to the money book, in the same transaction that settles the charge.
async function settlePayment(tenantId: string, sessionId: string, paidAmount: number, method: string, label: string, proof: GatewayProof, forAdditional?: boolean) {
  const [session] = await db.select({ paymentStatus: sessions.paymentStatus, paymentPurpose: sessions.paymentPurpose, tenantId: sessions.tenantId, totalAmount: sessions.totalAmount, additionalPrintsPending: sessions.additionalPrintsPending, additionalPrintsPaid: sessions.additionalPrintsPaid, kioskKeyId: sessions.kioskKeyId }).from(sessions).where(eq(sessions.id, sessionId));
  if (session?.tenantId !== tenantId) return;
  // An invoice that is already in the book has done its work: a re-delivered notification must never settle a LATER charge.
  const [seen] = await db.select({ id: paymentRecords.id }).from(paymentRecords).where(and(eq(paymentRecords.tenantId, tenantId), eq(paymentRecords.ref, gatewayRecordRef(proof))));
  if (seen) return;
  const unitPrice = (await getPrintingConfig(tenantId)).price;
  const additional = forAdditional ?? session.paymentPurpose === "additional_print";
  const expected = additional ? session.additionalPrintsPending * unitPrice : Number(session.totalAmount ?? 0);
  const amount = Number.isFinite(paidAmount) ? paidAmount : expected;
  const entry = (flag: "duplicate" | "underpaid" | null) => ({
    tenantId, ref: gatewayRecordRef(proof), source: additional ? "additional_print" : "session", method: "qris", provider: proof.provider,
    amount: amount.toFixed(2), sessionId, kioskKeyId: session.kioskKeyId, gatewayRef: proof.invoice, gatewayTxnId: proof.txnId ?? null,
    gatewayDetails: proof.details ?? {}, confirmedVia: proof.confirmedVia, flag: proof.sandbox ? "sandbox" : flag,
  });
  // Money for a charge that is not (or no longer) waiting: a re-delivery of the same invoice is ignored by the book's unique ref,
  // anything else is a second payment someone has to look at.
  const bookExtra = async (flag: "duplicate" | "underpaid") => {
    if (amount <= 0) return;
    const row = entry(flag);
    // Only the call that actually wrote the row credits it; sandbox money is never credited.
    if ((await recordPayment(db, row)) && !proof.sandbox) await creditExtraMoney(tenantId, sessionId, amount, row.ref, method);
  };
  const recordExtra = () => bookExtra("duplicate");

  if (forAdditional !== undefined && forAdditional !== (session.paymentPurpose === "additional_print")) {
    console.warn(`[${label}] Notifikasi ${forAdditional ? "cetak tambahan" : "pembayaran sesi"} tidak cocok dengan status sesi ${sessionId}, diabaikan (kemungkinan kiriman ulang).`);
    // An extra-print invoice only counts as extra money once that charge exists; before that the amount is unknown.
    if (Number.isFinite(paidAmount)) await recordExtra();
    return;
  }
  if (Number.isFinite(paidAmount) && paidAmount < expected) {
    console.warn(`[${label}] Jumlah dibayar (${paidAmount}) kurang dari ${additional ? "cetak tambahan" : "total sesi"} (${expected}) untuk sesi ${sessionId}, diabaikan.`);
    await bookExtra("underpaid");
    return;
  }

  if (session.paymentPurpose === "additional_print") {
    const done = await db.transaction(async (tx) => {
      if (!(await completeAdditionalPrintPayment(tx, tenantId, sessionId, unitPrice))) return false;
      await recordPayment(tx, entry(null));
      return true;
    });
    if (!done) return recordExtra();
    // Only money the gateway really received is credited to a platform-settled tenant's wallet (a voucher-paid extra print is not).
    await creditWallet(tenantId, sessionId, expected, `additional:${session.additionalPrintsPaid + session.additionalPrintsPending}`, method);
  } else {
    // Only the call that actually flips the session to paid credits the wallet / expires siblings: a notification delivered twice,
    // or arriving after a voucher already paid the session, finds it settled and does nothing (so it can never credit money twice).
    const flipped = await db.transaction(async (tx) => {
      const rows = await tx.update(sessions).set({ paymentStatus: "success", paymentMethod: method })
        .where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId), ne(sessions.paymentStatus, "success"))).returning({ id: sessions.id });
      if (rows.length > 0 && amount > 0) await recordPayment(tx, entry(null));
      return rows.length > 0;
    });
    if (!flipped) return recordExtra();
    // The session had already been closed (expired/failed) when the money arrived: a stale QR was paid or the callback came very late.
    // The payment is real and credited, so flag it for the admin (payment log) instead of letting it pass unnoticed.
    if (session.paymentStatus === "expired" || session.paymentStatus === "failed") {
      console.warn(`[${label}] Pembayaran sesi ${sessionId} masuk SETELAH sesi ditutup (${session.paymentStatus}) - ditandai terlambat.`);
      await db.update(sessions).set({ paidLateAt: new Date() }).where(eq(sessions.id, sessionId));
    }
    await creditWallet(tenantId, sessionId, expected, "session", method);
    expireSiblingPendingSessions(tenantId, sessionId).catch(console.error);
  }
}

// POST /api/payment/qris  { sessionId }
paymentRouter.post("/qris", requireKioskAuth, requireActiveSubscription, async (req, res) => {
  const tenantId = req.tenantId!;
  const { sessionId } = req.body as { sessionId: string };
  if (!sessionId) {
    return res.status(400).json({ error: "sessionId wajib diisi" });
  }
  // Independent reads — run concurrently instead of paying two sequential
  // DB round-trips before we're even able to start the Xendit call.
  const [[session], xendit, doku] = await Promise.all([
    db.select({ totalAmount: sessions.totalAmount, paymentStatus: sessions.paymentStatus }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId))),
    getXenditConfig(tenantId),
    getDokuConfig(tenantId),
  ]);
  const amount = Number(session?.totalAmount ?? 0);
  if (!session || amount <= 0) return res.status(400).json({ error: "Total pembayaran tidak valid" });
  // A new QR would put a paid session back to "pending" and rewrite how it was paid.
  if (session.paymentStatus === "success") return res.status(409).json({ error: "Sesi ini sudah lunas." });

  if (doku) {
    try {
      // DOKU rejects a repeated invoice number, so every attempt ("Buat QRIS baru", a retry after an error) gets its own;
      // the webhook strips the suffix again to find the session.
      const invoice = `${sessionId}-q-${Date.now().toString(36)}`;
      if (doku.snap) {
        const qr = await createDokuQris(doku, { partnerReferenceNo: invoice, amount });
        await db.update(sessions).set({ xenditInvoiceId: dokuQrisRef(invoice, qr.referenceNo), paymentInvoices: addInvoice(dokuQrisRef(invoice, qr.referenceNo)), paymentMethod: "doku", paymentStatus: "pending" }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
        return res.json({ demo: false, qrString: qr.qrContent, invoiceId: invoice, provider: "doku", direct: true });
      }
      const url = await createDokuPayment(doku, tenantId, invoice, amount);
      // xenditInvoiceId doubles as the gateway reference (for DOKU: the invoice number) so /status can double-check a missed notification.
      await db.update(sessions).set({ xenditInvoiceId: invoice, paymentInvoices: addInvoice(invoice), paymentMethod: "doku", paymentStatus: "pending" }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
      return res.json({ demo: false, qrString: url, invoiceId: invoice, provider: "doku" });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error("[doku] gagal membuat checkout", err);
      return res.status(502).json({ error: `Gagal membuat pembayaran DOKU: ${reason}` });
    }
  }

  if (xendit.demoMode) {
    await db.update(sessions).set({ paymentMethod: "qris", paymentStatus: "pending" }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
    setTimeout(async () => {
      await db
        .update(sessions)
        .set({ paymentStatus: "success", paymentMethod: "qris" })
        .where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
    }, 5000);
    return res.json({
      demo: true,
      qrString: `DEMO-QRIS-${sessionId}`,
      expiresInSeconds: 5,
    });
  }
  if (!xendit.secretKey) {
    return res.status(503).json({ error: "Pembayaran QRIS belum diatur untuk booth ini. Hubungi admin booth / STUDIODO." });
  }

  try {
    const invoice = await createXenditQrisInvoice(tenantId, sessionId, amount, xendit.secretKey);
    // The customer's QR only needs invoice.qr_string, already in hand — this
    // write is our own bookkeeping (and a resilience net: the webhook looks
    // the session up by id regardless, not by xenditInvoiceId), so it
    // doesn't need to block the response the kiosk is waiting on to render
    // the QR code.
    db.update(sessions)
      .set({ xenditInvoiceId: invoice.id, paymentInvoices: addInvoice(invoice.id), paymentMethod: "qris", paymentStatus: "pending" })
      .where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)))
      .catch((error) => console.error("[qris] Gagal mencatat xenditInvoiceId", error));
    return res.json({ demo: false, qrString: invoice.qr_string, invoiceId: invoice.id });
  } catch (err) {
    console.error(err);
    return res.status(502).json({ error: "Gagal membuat invoice QRIS Xendit" });
  }
});

paymentRouter.post("/additional-print", requireKioskAuth, requireActiveSubscription, async (req, res) => {
  const tenantId = req.tenantId!;
  const sessionId = String(req.body.sessionId ?? "");
  const quantity = Math.round(Number(req.body.quantity) || 0);
  const config = await getPrintingConfig(tenantId, sessionId);
  if (!sessionId || quantity < 1 || quantity > config.max || !config.enabled) return res.status(400).json({ error: "Permintaan print tambahan tidak valid" });
  const [session] = await db.select({ paymentStatus: sessions.paymentStatus, totalAmount: sessions.totalAmount }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
  // Split from a single shared check — a session-not-found-for-this-tenant
  // case and a genuinely-unpaid case used to return the exact same "Sesi
  // belum lunas" text, which made this message untrustworthy as a diagnosis
  // (confirmed live: an admin reported this error after a 100%-free voucher
  // that DOES correctly mark paymentStatus success, with no other code path
  // found that would leave it otherwise — the ambiguity itself was the bug
  // worth fixing regardless of which case actually fired).
  if (!session) return res.status(404).json({ error: "Sesi tidak ditemukan" });
  if (session.paymentStatus !== "success") return res.status(400).json({ error: "Sesi belum lunas" });
  const amount = quantity * config.price;
  // The previous invoice (already paid) must not stay "current": until this charge has its own invoice there is nothing to check.
  // Older invoices stay in paymentInvoices.
  await db.update(sessions).set({ additionalPrintsPending: quantity, paymentPurpose: "additional_print", paymentStatus: "pending", xenditInvoiceId: null }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
  const doku = await getDokuConfig(tenantId);
  if (doku) {
    try {
      const invoice = `${sessionId}-additional-${Date.now()}`;
      if (doku.snap) {
        const qr = await createDokuQris(doku, { partnerReferenceNo: invoice, amount });
        await db.update(sessions).set({ xenditInvoiceId: dokuQrisRef(invoice, qr.referenceNo), paymentInvoices: addInvoice(dokuQrisRef(invoice, qr.referenceNo)) }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
        return res.json({ demo: false, qrString: qr.qrContent, invoiceId: invoice, amount, provider: "doku", direct: true });
      }
      const url = await createDokuPayment(doku, tenantId, invoice, amount);
      await db.update(sessions).set({ xenditInvoiceId: invoice, paymentInvoices: addInvoice(invoice) }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
      return res.json({ demo: false, qrString: url, invoiceId: invoice, amount, provider: "doku" });
    } catch (error) {
      await db.update(sessions).set({ additionalPrintsPending: 0, paymentPurpose: "session", paymentStatus: "success" }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
      console.error("[doku] gagal membuat checkout print tambahan", error);
      return res.status(502).json({ error: "Gagal membuat pembayaran DOKU untuk print tambahan" });
    }
  }
  const xendit = await getXenditConfig(tenantId);
  if (xendit.demoMode) {
    setTimeout(() => db.transaction((tx) => completeAdditionalPrintPayment(tx, tenantId, sessionId, config.price)).catch(console.error), 3000);
    return res.json({ demo: true, qrString: `DEMO-ADDITIONAL-${sessionId}-${Date.now()}`, expiresInSeconds: 3, amount });
  }
  if (!xendit.secretKey) {
    await db.update(sessions).set({ additionalPrintsPending: 0, paymentPurpose: "session", paymentStatus: "success" }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
    return res.status(503).json({ error: "Pembayaran QRIS belum diatur untuk booth ini. Hubungi admin booth / STUDIODO." });
  }
  try {
    const invoice = await createXenditQrisInvoice(tenantId, `${sessionId}-additional-${Date.now()}`, amount, xendit.secretKey);
    await db.update(sessions).set({ xenditInvoiceId: invoice.id, paymentInvoices: addInvoice(invoice.id) }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
    return res.json({ demo: false, qrString: invoice.qr_string, invoiceId: invoice.id, amount });
  } catch (error) {
    await db.update(sessions).set({ additionalPrintsPending: 0, paymentPurpose: "session", paymentStatus: "success" }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
    console.error(error);
    return res.status(502).json({ error: "Gagal membuat invoice print tambahan" });
  }
});

// POST /api/payment/additional-print/voucher — an alternative to QRIS for
// buying extra prints on the Hasil screen. Deliberately a SEPARATE endpoint
// from /voucher below rather than a mode flag on it — that handler writes
// straight into sessions.totalAmount for a partial-discount voucher, which
// must never happen here (it would silently corrupt the original session's
// already-paid total). This computes its own charge from quantity * printing
// price and never touches sessions.totalAmount directly — completeAdditionalPrintPayment
// (below) is the one place that adds the print charge onto the session's
// running total, identically to the QRIS path above.
// Voucher codes are short, so guessing them must be slow: at most 20 attempts per booth key per 10 minutes (a real customer needs one or two).
const voucherAttempts = makeRateLimiter(20, 10 * 60_000);
const limitVoucherGuesses: import("express").RequestHandler = (req, res, next) => {
  if (voucherAttempts(String(req.kioskKeyId ?? req.ip))) return res.status(429).json({ error: "Terlalu banyak percobaan kode voucher. Tunggu beberapa menit lalu coba lagi." });
  next();
};

paymentRouter.post("/additional-print/voucher", requireKioskAuth, limitVoucherGuesses, requireActiveSubscription, async (req, res) => {
  const tenantId = req.tenantId!;
  const sessionId = String(req.body.sessionId ?? "");
  const code = String(req.body.code ?? "");
  const quantity = Math.round(Number(req.body.quantity) || 0);
  const config = await getPrintingConfig(tenantId, sessionId);
  if (!sessionId || quantity < 1 || quantity > config.max || !config.enabled) return res.status(400).json({ error: "Permintaan print tambahan tidak valid" });

  const [session] = await db.select({ paymentStatus: sessions.paymentStatus, eventId: sessions.eventId }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
  if (!session) return res.status(404).json({ error: "Sesi tidak ditemukan" });
  if (session.paymentStatus !== "success") return res.status(400).json({ error: "Sesi belum lunas" });

  const found = await findRedeemableVoucher(tenantId, code, req.kioskKeyId);
  if ("error" in found) return res.status(found.status).json({ error: found.error });
  const voucher = found.voucher;
  // An event's cash code also takes money for extra prints of that same event; its other codes only start sessions.
  if (voucher.eventId && !(voucher.voucherType === "cash_code" && voucher.eventId === session.eventId)) return res.status(400).json({ error: "Voucher event hanya untuk memulai sesi foto, bukan cetak tambahan." });
  if (voucher.frameId) return res.status(400).json({ error: "Voucher frame custom hanya untuk memulai sesi foto, bukan cetak tambahan." });
  const chargeAmount = quantity * config.price;

  const isCash = isCashVoucher(voucher.voucherType);
  const prepaid = voucher.voucherType === "cash"; // money already booked when the cashier received it
  if (prepaid) {
    const short = cashShortfall(voucher, chargeAmount, "Total cetak tambahan");
    if (short) return res.status(short.status).json({ error: short.error });
  }
  // No partial-then-QRIS-remainder flow exists for this charge (unlike the main session, which can top up the rest via QRIS after
  // a partial discount), so a discount voucher must cover the full print charge or the customer is pointed at QRIS instead.
  const { discount, payable: remaining } = isCash ? { discount: 0, payable: chargeAmount } : discountFor(voucher, chargeAmount);
  if (!isCash && remaining > 0) return res.status(400).json({ error: "Voucher ini tidak menutupi seluruh biaya cetak tambahan. Gunakan QRIS untuk melanjutkan." });

  const applied = await db.transaction(async (tx) => {
    const [locked] = await tx.select({ paymentStatus: sessions.paymentStatus }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId))).for("update");
    if (locked?.paymentStatus !== "success") return { error: "Sesi belum lunas", status: 400 };
    if (!(await claimVoucherUse(tx, voucher, prepaid))) return { ...VOUCHER_TAKEN, status: 410 };
    await tx.update(sessions).set({ additionalPrintsPending: quantity }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
    await completeAdditionalPrintPayment(tx, tenantId, sessionId, config.price);
    const [redemption] = await tx.insert(voucherRedemptions).values({
      tenantId, voucherId: voucher.id, sessionId, redemptionPurpose: "additional_print", kioskKeyId: req.kioskKeyId ?? null,
      originalAmount: chargeAmount.toFixed(2), discountAmount: discount.toFixed(2), finalAmount: (isCash ? chargeAmount : 0).toFixed(2),
    }).returning({ id: voucherRedemptions.id });
    if (voucher.voucherType === "cash_code") await recordCashCode(tx, { tenantId, voucher, sessionId, redemptionId: redemption.id, source: "additional_print", amount: chargeAmount, kioskKeyId: req.kioskKeyId });
    return null;
  });
  if (applied) return res.status(applied.status).json({ error: applied.error });
  res.json(isCash ? { valid: true, amount: 0, cash: true } : { valid: true, amount: 0 });
});

const lastDokuCheck = new Map<string, number>();

/** DOKU invoice numbers say which charge they belong to; a direct-QRIS reference is stored as "<invoice>|<DOKU reference>". */
const isAdditionalInvoice = (ref: string) => ref.split("|")[0].includes("-additional-");

// GET /api/payment/status/:sessionId — polled by kiosk while waiting for payment
paymentRouter.get("/status/:sessionId", requireKioskAuth, async (req, res) => {
  const [session] = await db
    .select({ paymentStatus: sessions.paymentStatus, additionalPrintsPaid: sessions.additionalPrintsPaid, additionalPrintsPending: sessions.additionalPrintsPending })
    .from(sessions)
    .where(and(eq(sessions.id, String(req.params.sessionId)), eq(sessions.tenantId, req.tenantId!)));
  if (!session) return res.status(404).json({ error: "Sesi tidak ditemukan" });
  // DOKU fallback: if the notification is late or lost, ask DOKU directly while the kiosk is still waiting.
  if (session.paymentStatus === "pending" || session.additionalPrintsPending > 0) {
    const [ref] = await db.select({ invoice: sessions.xenditInvoiceId, history: sessions.paymentInvoices }).from(sessions).where(and(eq(sessions.id, String(req.params.sessionId)), eq(sessions.tenantId, req.tenantId!)));
    const sid = String(req.params.sessionId);
    const due = ref?.invoice && Date.now() - (lastDokuCheck.get(sid) ?? 0) > 4000; // DOKU is asked at most every 4s per session
    if (due) lastDokuCheck.set(sid, Date.now());
    const doku = due ? await getDokuConfig(req.tenantId!) : null;
    // Waiting for an extra print: only its OWN invoice counts (there is exactly one per charge). Any older invoice of this session is
    // one that was already paid, and accepting it would hand out the extra prints for free.
    // Waiting for the session itself: the current invoice first, then the older ones (a customer may have paid the QR from before
    // "Buat QRIS baru"), never an extra-print invoice. An invoice already in the money book has been used. Capped at 3 DOKU calls.
    const wantsAdditional = session.additionalPrintsPending > 0;
    const used = doku ? new Set((await db.select({ gatewayRef: paymentRecords.gatewayRef }).from(paymentRecords).where(and(eq(paymentRecords.tenantId, req.tenantId!), eq(paymentRecords.sessionId, sid)))).map((r) => r.gatewayRef)) : new Set<string | null>();
    const candidates = wantsAdditional ? [ref?.invoice] : [ref?.invoice, ...[...(ref?.history ?? [])].reverse()];
    const refs = candidates
      .filter((v, i, all): v is string => Boolean(v) && all.indexOf(v) === i)
      .filter((v) => isAdditionalInvoice(v) === wantsAdditional && !used.has(v.split("|")[0]))
      .slice(0, 3);
    let paidRef = "";
    if (doku) {
      for (const invoiceRef of refs) {
        try {
          const qrisRef = parseDokuQrisRef(invoiceRef);
          if (qrisRef && doku.snap ? (await queryDokuQris(doku, qrisRef)).paid : await dokuInvoicePaid(doku, invoiceRef)) { paidRef = invoiceRef; break; }
        } catch (error) {
          console.error("[doku-status] gagal cek invoice", invoiceRef, error);
        }
      }
    }
    if (paidRef) {
      const [partnerReferenceNo, referenceNo] = paidRef.split("|");
      await settlePayment(req.tenantId!, String(req.params.sessionId), NaN, "doku", "doku-status", { provider: "doku", invoice: partnerReferenceNo, txnId: referenceNo || null, confirmedVia: "status_check", sandbox: !doku!.production });
      const [fresh] = await db.select({ paymentStatus: sessions.paymentStatus, additionalPrintsPaid: sessions.additionalPrintsPaid, additionalPrintsPending: sessions.additionalPrintsPending }).from(sessions).where(eq(sessions.id, String(req.params.sessionId)));
      if (fresh) return res.json({ status: fresh.paymentStatus, additionalPrintsPaid: fresh.additionalPrintsPaid, additionalPrintsPending: fresh.additionalPrintsPending });
    }
  }
  res.json({ status: session.paymentStatus, additionalPrintsPaid: session.additionalPrintsPaid, additionalPrintsPending: session.additionalPrintsPending });
});

// The customer-specific frame a custom-frame voucher is bound to, shaped like a /api/frames entry. Also pins it on the session.
async function applyVoucherFrame(tenantId: string, sessionId: string, frameId: string | null) {
  if (!frameId) return null;
  const [t] = await db.select().from(templates).where(and(eq(templates.id, frameId), eq(templates.tenantId, tenantId)));
  if (!t) return null;
  await db.update(sessions).set({ frameId: t.id }).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
  return { id: t.id, kind: "template" as const, name: t.name, imageUrl: resolveFrameUrl(t.frameImageUrl), slots: t.slots, canvasWidth: t.canvasWidth, canvasHeight: t.canvasHeight, orientation: t.orientation, outputPreset: t.outputPreset };
}

paymentRouter.post("/voucher", requireKioskAuth, limitVoucherGuesses, requireActiveSubscription, async (req, res) => {
  const tenantId = req.tenantId!;
  const { sessionId, code } = req.body as { sessionId: string; code: string };
  if (!sessionId || !String(code ?? "").trim()) return res.status(400).json({ error: "sessionId dan code wajib diisi" });

  const found = await findRedeemableVoucher(tenantId, code, req.kioskKeyId);
  if ("error" in found) return res.status(found.status).json({ error: found.error });
  const voucher = found.voucher;

  // One transaction with the session row locked: two redemptions arriving together are judged one after the other, and a code is
  // only used up when the session really accepts it.
  const outcome = await db.transaction(async (tx) => {
    const [session] = await tx
      .select({ totalAmount: sessions.totalAmount, paymentStatus: sessions.paymentStatus, paymentPurpose: sessions.paymentPurpose, eventId: sessions.eventId })
      .from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId))).for("update");
    if (!session) return { error: "Sesi tidak ditemukan", status: 404 };
    const [discounted] = await tx.select({ id: voucherRedemptions.id }).from(voucherRedemptions)
      .innerJoin(vouchers, eq(voucherRedemptions.voucherId, vouchers.id))
      .where(and(eq(voucherRedemptions.sessionId, sessionId), eq(voucherRedemptions.redemptionPurpose, "session"), notInArray(vouchers.voucherType, ["cash", "cash_code"]))).limit(1);
    const refusal = sessionRefusesVoucher(session, voucher, Boolean(discounted));
    if (refusal) return refusal;
    // An event's codes work only in that event, and a voucher-entry event accepts nothing else (its session costs Rp 0,
    // so any ordinary promo code would otherwise open it).
    if (voucher.eventId && voucher.eventId !== session.eventId) return { error: "Voucher ini hanya berlaku di event-nya.", status: 403 };
    if (session.eventId && !voucher.eventId) {
      const [event] = await tx.select({ voucherOnly: events.voucherOnly }).from(events).where(eq(events.id, session.eventId));
      if (event?.voucherOnly) return { error: "Event ini memakai voucher khusus event.", status: 403 };
    }

    let originalAmount = Number(session.totalAmount ?? 0);
    const isCash = isCashVoucher(voucher.voucherType);
    const cashCode = voucher.voucherType === "cash_code";
    if (voucher.voucherType === "cash") {
      const short = cashShortfall(voucher, originalAmount, "Total sesi");
      if (short) return short;
    }
    // A cash code takes the session's price. Where the session itself has none (a voucher-entry event), the code's own nominal.
    if (cashCode && originalAmount <= 0) originalAmount = Math.round(Number(voucher.cashAmount ?? 0));
    if (cashCode && originalAmount <= 0) return { error: "Sesi ini tidak punya harga. Isi nominal pada kode cash di admin.", status: 400 };
    const { discount, payable } = isCash ? { discount: 0, payable: originalAmount } : discountFor(voucher, originalAmount);
    if (!(await claimVoucherUse(tx, voucher, voucher.voucherType === "cash"))) return { ...VOUCHER_TAKEN, status: 410 };
    const paid = isCash || payable === 0;
    await tx.update(sessions).set(isCash
      ? { paymentStatus: "success", paymentMethod: "cash", voucherCode: voucher.code, ...(cashCode ? { totalAmount: originalAmount.toFixed(2) } : {}) }
      : { paymentStatus: paid ? "success" : "pending", paymentMethod: voucher.voucherType === "staff" ? "staff" : "voucher", voucherCode: voucher.code, totalAmount: payable.toFixed(2) })
      .where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
    const [redemption] = await tx.insert(voucherRedemptions).values({
      tenantId, voucherId: voucher.id, sessionId, redemptionPurpose: "session", kioskKeyId: req.kioskKeyId ?? null,
      originalAmount: originalAmount.toFixed(2), discountAmount: discount.toFixed(2), finalAmount: payable.toFixed(2),
    }).returning({ id: voucherRedemptions.id });
    if (cashCode) await recordCashCode(tx, { tenantId, voucher, sessionId, redemptionId: redemption.id, source: "session", amount: originalAmount, kioskKeyId: req.kioskKeyId });
    return { ok: true as const, isCash, paid, amount: payable, discount };
  });
  if (!("ok" in outcome)) return res.status(outcome.status).json({ error: outcome.error });

  if (outcome.paid) expireSiblingPendingSessions(tenantId, sessionId).catch(console.error);
  const frame = await applyVoucherFrame(tenantId, sessionId, voucher.frameId);
  if (outcome.isCash) return res.json({ valid: true, amount: outcome.amount, discount: 0, cash: true, invoiceNumber: voucher.invoiceNumber, frame });
  res.json({ valid: true, amount: outcome.amount, discount: outcome.discount, voucherCode: voucher.code, frame });
});

// Xendit webhook (for production mode) — one URL per tenant, registered by that tenant in their own Xendit dashboard
paymentRouter.post("/webhook/xendit/:tenantId", async (req, res) => {
  const tenantId = String(req.params.tenantId);
  const token = String(req.headers["x-callback-token"] ?? "");
  const xendit = await getXenditConfig(tenantId);
  if (!xendit.webhookToken || !timingSafeEqualStrings(token, xendit.webhookToken)) {
    return res.status(401).end();
  }
  const event = req.body;
  // The real "qr.payment" payload nests our external_id under qr_code.external_id
  // (confirmed against a live payment: { event, id, amount, qr_code: { external_id, ... },
  // status, payment_detail }) — Xendit's dashboard "Test and save" button sends a
  // flatter legacy shape with reference_id at the top level, so both are checked.
  const externalId = event?.qr_code?.external_id
    ?? event?.reference_id
    ?? event?.external_id
    ?? event?.data?.reference_id
    ?? event?.data?.external_id;
  const status = String(event?.status ?? event?.data?.status ?? "").toUpperCase();
  const sessionId = String(externalId ?? "").split("-additional-")[0];
  // Defense-in-depth beyond the token check above: a leaked/forged webhook
  // token shouldn't be enough to mark an underpaid session as fully paid.
  // Only enforced when the payload actually carries a parseable amount —
  // the exact field name isn't formally documented, and silently rejecting
  // a genuine payment because of a missed field would hurt real customers,
  // so an unparseable amount falls back to trusting the token check alone.
  const paidAmount = Number(event?.amount ?? event?.data?.amount ?? NaN);
  if (sessionId && ["SUCCEEDED", "COMPLETED", "PAID", "SETTLED"].includes(status)) {
    const details = xenditDetails(event);
    await settlePayment(tenantId, sessionId, paidAmount, "qris", "xendit-webhook",
      { provider: "xendit", invoice: String(externalId), txnId: details.paymentId ?? null, confirmedVia: "webhook", sandbox: Boolean(xendit.secretKey?.startsWith("xnd_development_")), details },
      String(externalId ?? "").includes("-additional-"));
  }
  res.status(200).end();
});

// DOKU notification — one URL per tenant. Authenticated by DOKU's HMAC signature over the raw body, using the tenant's own secret key.
paymentRouter.post("/webhook/doku/:tenantId", async (req, res) => {
  const tenantId = String(req.params.tenantId);
  const doku = await getDokuConfig(tenantId);
  const rawBody = (req as { rawBody?: string }).rawBody ?? "";
  const h = (name: string) => (req.headers[name] ? String(req.headers[name]) : undefined);
  if (!doku || !verifyDokuNotification(doku.secretKey, { clientId: h("client-id"), requestId: h("request-id"), timestamp: h("request-timestamp"), signature: h("signature") }, req.originalUrl.split("?")[0], rawBody)) {
    return res.status(401).end();
  }
  const event = req.body;
  const status = String(event?.transaction?.status ?? "").toUpperCase();
  const invoice = String(event?.order?.invoice_number ?? "");
  const sessionId = invoice.split(/-(?:additional|q)-/)[0];
  if (sessionId && status === "SUCCESS") {
    const additional = isAdditionalInvoice(invoice);
    // A re-delivered notification of an earlier extra print must not pay the one being waited for now.
    const [current] = additional ? await db.select({ invoice: sessions.xenditInvoiceId }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId))) : [];
    if (additional && current?.invoice?.split("|")[0] !== invoice) {
      console.warn(`[doku-webhook] Notifikasi invoice cetak tambahan lama (${invoice}) untuk sesi ${sessionId}, diabaikan.`);
    } else {
      // A direct-QRIS invoice is stored as "<invoice>|<DOKU reference>": recover that reference for the book.
      const [known] = await db.select({ history: sessions.paymentInvoices }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
      const snapRef = (known?.history ?? []).find((v) => v.startsWith(`${invoice}|`))?.split("|")[1];
      const details = dokuDetails(event);
      await settlePayment(tenantId, sessionId, Number(event?.order?.amount ?? NaN), "doku", "doku-webhook",
        { provider: "doku", invoice, txnId: snapRef || details.originalRequestId || null, confirmedVia: "webhook", sandbox: !doku.production, details },
        additional);
    }
  }
  res.status(200).json({ ok: true });
});

// DOKU QRIS notify URL (DOKU Back Office -> QRIS Notify URL). The payload format is not documented well, so the body is logged (to learn
// it) and is NEVER trusted: at most it names a partner reference, and the payment is only settled when DOKU itself confirms it via a
// signed status query. Anyone can call this URL; the worst they can do is trigger one status check.
paymentRouter.post("/webhook/doku-qris/:tenantId", async (req, res) => {
  const tenantId = String(req.params.tenantId);
  const body = (req.body ?? {}) as Record<string, unknown>;
  console.log("[doku-qris] notifikasi diterima", JSON.stringify(body).slice(0, 1500));
  const partnerRef = String(body.originalPartnerReferenceNo ?? body.partnerReferenceNo ?? (body.order as { invoice_number?: string } | undefined)?.invoice_number ?? "");
  const sessionId = partnerRef.split(/-(?:additional|q)-/)[0];
  if (/^[0-9a-f-]{36}$/i.test(sessionId)) {
    try {
      const doku = await getDokuConfig(tenantId);
      const [ref] = await db.select({ invoice: sessions.xenditInvoiceId }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, tenantId)));
      const qrisRef = parseDokuQrisRef(ref?.invoice);
      if (doku?.snap && qrisRef && (await queryDokuQris(doku, qrisRef)).paid) {
        await settlePayment(tenantId, sessionId, NaN, "doku", "doku-qris-notify", { provider: "doku", invoice: qrisRef.partnerReferenceNo, txnId: qrisRef.referenceNo, confirmedVia: "webhook", sandbox: !doku.production });
      }
    } catch (error) {
      console.error("[doku-qris] gagal memproses notifikasi", error);
    }
  }
  res.status(200).json({ responseCode: "2005600", responseMessage: "Successful" });
});
