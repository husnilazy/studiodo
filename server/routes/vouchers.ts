import { Router } from "express";
import { validateUuidParam } from "../middleware/validateUuidParam.js";
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { vouchers, voucherRedemptions, admins, kioskKeys } from "../db/schema.js";
import { VOUCHER_CATEGORIES } from "../lib/voucherRules.js";
import { wibDay } from "../lib/pos.js";
import { boothsOfVouchers, type BoothScope, parseBoothScope, saveVoucherBooths } from "../lib/voucherBooths.js";
import { recordPayment } from "../lib/moneyBook.js";
import { tenantSettings } from "../db/schema.js";
import crypto from "node:crypto";
import { requireAdminAuth } from "../middleware/adminAuth.js";

export const vouchersRouter = Router();
const UUID = /^[0-9a-f-]{36}$/i;
vouchersRouter.param("id", validateUuidParam("Voucher tidak ditemukan"));

const adminEmail = async (adminId: string | undefined) => {
  if (!adminId) return null;
  const [row] = await db.select({ email: admins.email }).from(admins).where(eq(admins.id, adminId));
  return row?.email ?? null;
};

// Shared by the single-create and bulk-create endpoints — same validation
// either way, just applied to N generated codes instead of one given code.
type VoucherPayload = { voucherType: string; cashAmount: string | null; discountType: string; discountValue: string; maxUses: number | null; active: boolean; startsAt: Date | null; expiresAt: Date | null };

function validateVoucherPayload(raw: Record<string, unknown>): { error: string } | VoucherPayload {
  const voucherType = String(raw.voucherType ?? "discount");
  if (!(VOUCHER_CATEGORIES as readonly string[]).includes(voucherType)) return { error: "Kategori voucher tidak valid" };
  // Staff and cash codes have no discount of their own: staff is free, a cash code takes the session's price.
  const body: Record<string, unknown> = voucherType === "discount" ? raw : { ...raw, discountType: "free", discountValue: 0 };
  const cashAmount = voucherType === "cash_code" ? Math.round(Number(raw.cashAmount) || 0) : 0;
  const discountType = String(body.discountType ?? "percent");
  const discountValue = body.discountValue;
  if (!["percent", "fixed", "free"].includes(discountType) || Number(discountValue) < 0) {
    return { error: "Tipe diskon dan nilai diskon tidak valid" };
  }
  if (discountType === "percent" && Number(discountValue) > 100) {
    return { error: "Diskon persen maksimal 100" };
  }
  return {
    voucherType,
    cashAmount: cashAmount > 0 ? cashAmount.toFixed(2) : null,
    discountType,
    discountValue: String(Number(discountValue)),
    maxUses: body.maxUses === "" || body.maxUses == null ? null : Number(body.maxUses),
    active: body.active === undefined ? true : Boolean(body.active),
    startsAt: body.startsAt ? new Date(String(body.startsAt)) : null,
    expiresAt: body.expiresAt ? new Date(String(body.expiresAt)) : null,
  };
}

// Admin only: a cash code starts a free session, so a booth key on its own must never be able to mint one.
vouchersRouter.post("/cash", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const amount = Math.round(Number(req.body.amount) || 0);
  const customerName = String(req.body.customerName ?? "").trim().slice(0, 100) || null;
  const [config] = await db.select({ enabled: tenantSettings.cashPaymentEnabled }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
  if (!config?.enabled) return res.status(403).json({ error: "Pembayaran cash belum diaktifkan" });
  if (amount <= 0) return res.status(400).json({ error: "Nominal cash harus lebih dari nol" });
  const scope = await parseBoothScope(tenantId, req.body ?? {});
  if ("error" in scope) return res.status(400).json({ error: scope.error });
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
  const code = `CASH-${suffix}`;
  const invoiceNumber = `CASH-${wibDay(new Date()).replaceAll("-", "")}-${suffix}`;
  const createdBy = await adminEmail(req.adminId);
  const row = await db.transaction(async (tx) => {
    const [voucher] = await tx.insert(vouchers).values({
      tenantId, code, voucherType: "cash", discountType: "free", discountValue: "0", cashAmount: String(amount.toFixed(2)),
      invoiceNumber, customerName, maxUses: 1, active: true, boothScope: scope.boothScope, createdBy,
    }).returning();
    await saveVoucherBooths(tx, voucher.id, scope);
    // The cash is in hand now, so it is booked now — redeeming the code later adds nothing.
    await recordPayment(tx, {
      tenantId, ref: `invoice:${voucher.id}`, source: "cash_invoice", method: "cash", amount: amount.toFixed(2), voucherId: voucher.id,
      kioskKeyId: scope.boothIds.length === 1 ? scope.boothIds[0] : null, cashierName: createdBy, gatewayRef: invoiceNumber,
    });
    return voucher;
  });
  res.status(201).json({ ...row, boothIds: scope.boothIds });
});

vouchersRouter.get("/", requireAdminAuth, async (req, res) => {
  const rows = await db.select().from(vouchers).where(eq(vouchers.tenantId, req.tenantId!)).orderBy(asc(vouchers.createdAt));
  const booths = await boothsOfVouchers(rows.filter((v) => v.boothScope !== "all").map((v) => v.id));
  res.json(rows.map((v) => ({ ...v, boothIds: booths.get(v.id) ?? [] })));
});

// GET /api/vouchers/report?voucherId=&from=&to=&limit=&offset= — usage
// reporting: redemption count, total discount given away, and total revenue
// actually collected after discount, plus the underlying redemption rows.
// Reads voucher_redemptions (an immutable event log written at redemption
// time in payment.ts) rather than the vouchers.usedCount counter, which can't
// answer "which session, when, how much" once a code is reused across many
// sessions (the normal case for a promo code).
vouchersRouter.get("/report", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const conditions = [eq(voucherRedemptions.tenantId, tenantId)];
  if (req.query.voucherId) conditions.push(eq(voucherRedemptions.voucherId, String(req.query.voucherId)));
  if (req.query.kioskKeyId && UUID.test(String(req.query.kioskKeyId))) conditions.push(eq(voucherRedemptions.kioskKeyId, String(req.query.kioskKeyId)));
  if (req.query.from) conditions.push(gte(voucherRedemptions.redeemedAt, new Date(String(req.query.from))));
  if (req.query.to) conditions.push(lte(voucherRedemptions.redeemedAt, new Date(String(req.query.to))));
  const whereClause = and(...conditions);

  const [[summary], items, [{ total }]] = await Promise.all([
    db.select({
      totalRedemptions: sql<number>`count(*)::int`,
      totalDiscountGiven: sql<number>`coalesce(sum(${voucherRedemptions.discountAmount}), 0)`,
      totalRevenueAfterDiscount: sql<number>`coalesce(sum(${voucherRedemptions.finalAmount}), 0)`,
    }).from(voucherRedemptions).where(whereClause),
    db.select({
      id: voucherRedemptions.id,
      voucherId: voucherRedemptions.voucherId,
      code: vouchers.code,
      voucherType: vouchers.voucherType,
      sessionId: voucherRedemptions.sessionId,
      redemptionPurpose: voucherRedemptions.redemptionPurpose,
      originalAmount: voucherRedemptions.originalAmount,
      discountAmount: voucherRedemptions.discountAmount,
      finalAmount: voucherRedemptions.finalAmount,
      redeemedAt: voucherRedemptions.redeemedAt,
      kioskKeyId: voucherRedemptions.kioskKeyId,
      boothLabel: kioskKeys.label,
    }).from(voucherRedemptions)
      .innerJoin(vouchers, eq(voucherRedemptions.voucherId, vouchers.id))
      .leftJoin(kioskKeys, eq(voucherRedemptions.kioskKeyId, kioskKeys.id))
      .where(whereClause)
      .orderBy(desc(voucherRedemptions.redeemedAt))
      .limit(limit).offset(offset),
    db.select({ total: sql<number>`count(*)::int` }).from(voucherRedemptions).where(whereClause),
  ]);

  res.json({
    summary: {
      totalRedemptions: summary?.totalRedemptions ?? 0,
      totalDiscountGiven: Number(summary?.totalDiscountGiven ?? 0),
      totalRevenueAfterDiscount: Number(summary?.totalRevenueAfterDiscount ?? 0),
    },
    items,
    total,
    limit,
    offset,
  });
});

vouchersRouter.post("/", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const normalizedCode = String(req.body.code ?? "").trim().toUpperCase();
  if (!normalizedCode) return res.status(400).json({ error: "Kode, tipe diskon, dan nilai diskon tidak valid" });
  // A cash code is all it takes to start a paid session, so it may not be short enough to stumble upon.
  if (req.body.voucherType === "cash_code" && normalizedCode.length < 4) return res.status(400).json({ error: "Kode cash minimal 4 karakter." });
  const validated = validateVoucherPayload(req.body);
  if ("error" in validated) return res.status(400).json({ error: validated.error });
  const scope = await parseBoothScope(tenantId, req.body ?? {});
  if ("error" in scope) return res.status(400).json({ error: scope.error });
  const createdBy = await adminEmail(req.adminId);
  try {
    const row = await db.transaction(async (tx) => {
      const [voucher] = await tx.insert(vouchers).values({ tenantId, code: normalizedCode, ...validated, boothScope: scope.boothScope, createdBy }).returning();
      await saveVoucherBooths(tx, voucher.id, scope);
      return voucher;
    });
    res.status(201).json({ ...row, boothIds: scope.boothIds });
  } catch (error) {
    console.error("Gagal membuat voucher", error);
    res.status(400).json({ error: "Kode voucher sudah digunakan atau data tidak valid" });
  }
});

// POST /api/vouchers/bulk — generate many codes at once from one shared
// discount/type/quota/date-range config (a real promo batch, e.g. "50 codes
// of 20% off, valid this weekend" as one action instead of 50 manual
// submissions). Retries a fresh random suffix on a unique-code collision
// (capped) so the response always contains exactly `count` real, distinct
// codes — these are meant to go out to customers (printed, shared with a
// partner), so silently returning fewer than asked for would be worse than
// a slightly slower sequential insert loop.
vouchersRouter.post("/bulk", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const count = Math.round(Number(req.body.count) || 0);
  if (req.body.voucherType === "cash_code") return res.status(400).json({ error: "Kode cash dibuat satu per satu, bukan massal." });
  if (count < 1 || count > 500) return res.status(400).json({ error: "Jumlah voucher harus antara 1 dan 500" });
  const validated = validateVoucherPayload(req.body);
  if ("error" in validated) return res.status(400).json({ error: validated.error });
  const prefix = String(req.body.codePrefix ?? "PROMO").trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "PROMO";

  const scope = await parseBoothScope(tenantId, req.body ?? {});
  if ("error" in scope) return res.status(400).json({ error: scope.error });
  const createdBy = await adminEmail(req.adminId);

  const created: (typeof vouchers.$inferSelect)[] = [];
  for (let i = 0; i < count; i++) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 6).toUpperCase();
      try {
        const row = await db.transaction(async (tx) => {
          const [voucher] = await tx.insert(vouchers).values({ tenantId, code: `${prefix}-${suffix}`, ...validated, boothScope: scope.boothScope, createdBy }).returning();
          await saveVoucherBooths(tx, voucher.id, scope);
          return voucher;
        });
        created.push(row);
        break;
      } catch (error) {
        if (attempt === 4) console.error(`Gagal generate kode voucher unik untuk item ke-${i + 1}`, error);
      }
    }
  }
  res.status(201).json({ codes: created });
});

vouchersRouter.patch("/:id", requireAdminAuth, async (req, res) => {
  // Whitelisted: spreading the body let a client rewrite usedCount, voucherType, cashAmount, createdAt …
  const patch: Record<string, any> = {};
  for (const key of ["code", "discountType", "discountValue", "maxUses", "active", "startsAt", "expiresAt", "customerName", "cashAmount"]) {
    if (req.body?.[key] !== undefined) patch[key] = req.body[key];
  }
  if (patch.discountType !== undefined && !["percent", "fixed", "free"].includes(String(patch.discountType))) return res.status(400).json({ error: "Tipe diskon tidak valid" });
  if (patch.discountValue != null && (!Number.isFinite(Number(patch.discountValue)) || Number(patch.discountValue) < 0)) return res.status(400).json({ error: "Nilai diskon tidak valid" });
  if (patch.active !== undefined) patch.active = Boolean(patch.active);
  if (patch.maxUses != null && patch.maxUses !== "") patch.maxUses = Math.max(0, Math.floor(Number(patch.maxUses)) || 0);
  let scope: BoothScope | null = null;
  if (req.body?.boothScope !== undefined) {
    const parsed = await parseBoothScope(req.tenantId!, req.body);
    if ("error" in parsed) return res.status(400).json({ error: parsed.error });
    scope = parsed;
    patch.boothScope = parsed.boothScope;
  }
  if (Object.keys(patch).length === 0) return res.status(400).json({ error: "Tidak ada perubahan yang dikirim" });
  if (patch.code) patch.code = String(patch.code).trim().toUpperCase();
  if (patch.discountValue != null) patch.discountValue = String(Number(patch.discountValue));
  if (patch.cashAmount !== undefined) {
    const [current] = await db.select({ voucherType: vouchers.voucherType }).from(vouchers).where(and(eq(vouchers.id, String(req.params.id)), eq(vouchers.tenantId, req.tenantId!)));
    // The amount on a prepaid invoice is money already booked; only a cash code's nominal may be changed.
    if (current?.voucherType !== "cash_code") delete patch.cashAmount;
    else patch.cashAmount = Number(patch.cashAmount) > 0 ? Math.round(Number(patch.cashAmount)).toFixed(2) : null;
  }
  if (patch.maxUses === "") patch.maxUses = null;
  if (patch.startsAt !== undefined) patch.startsAt = patch.startsAt ? new Date(patch.startsAt) : null;
  if (patch.expiresAt !== undefined) patch.expiresAt = patch.expiresAt ? new Date(patch.expiresAt) : null;
  try {
    const row = await db.transaction(async (tx) => {
      const [updated] = await tx.update(vouchers).set(patch).where(and(eq(vouchers.id, String(req.params.id)), eq(vouchers.tenantId, req.tenantId!))).returning();
      if (updated && scope) await saveVoucherBooths(tx, updated.id, scope);
      return updated;
    });
    if (!row) return res.status(404).json({ error: "Voucher tidak ditemukan" });
    res.json({ ...row, boothIds: (await boothsOfVouchers([row.id])).get(row.id) ?? [] });
  } catch (error) {
    console.error("Gagal mengubah voucher", error);
    res.status(400).json({ error: "Data voucher tidak valid" });
  }
});

vouchersRouter.delete("/:id", requireAdminAuth, async (req, res) => {
  await db.delete(vouchers).where(and(eq(vouchers.id, String(req.params.id)), eq(vouchers.tenantId, req.tenantId!)));
  res.status(204).end();
});
