import { Router } from "express";
import { and, desc, eq, gte, lt } from "drizzle-orm";
import { db } from "../db/client.js";
import { kioskKeys, paymentRecords, revenueShareSettlements, revenueShares } from "../db/schema.js";
import { requireOwner, requireStaffAuth } from "../middleware/staffAuth.js";
import { parseRange } from "../lib/dailyIncome.js";
import { computeShare, type ShareAgreement } from "../lib/revenueShare.js";

// Profit sharing with a partner (mounted at /api/revenue-shares). Owner only. The amounts are computed from the money book
// every time (lib/revenueShare.ts); only the agreements and the "already paid to the partner" settlements are stored.

export const revenueSharesRouter = Router();
revenueSharesRouter.use(requireStaffAuth, requireOwner);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const num = (v: unknown) => Number(v ?? 0);

interface Parsed { partnerName: string; kioskKeyId: string | null; boothScopeAll: boolean; sharePercent: string; fixedAmount: number | null; costPercent: string; basis: "gross" | "net"; startsOn: string | null; endsOn: string | null; note: string | null; active: boolean }

function parseBody(body: any, partial: boolean): { ok: true; value: Partial<Parsed> } | { ok: false; error: string } {
  const out: Partial<Parsed> = {};
  if (!partial || body.partnerName !== undefined) {
    const name = String(body.partnerName ?? "").trim().slice(0, 80);
    if (!name) return { ok: false, error: "Nama mitra wajib diisi" };
    out.partnerName = name;
  }
  if (!partial || body.sharePercent !== undefined) {
    const percent = Number(body.sharePercent);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return { ok: false, error: "Persentase mitra harus 0–100" };
    out.sharePercent = percent.toFixed(2);
  }
  if (body.fixedAmount !== undefined) {
    const fixed = Number(body.fixedAmount || 0);
    if (!Number.isFinite(fixed) || fixed < 0 || fixed > 10_000_000) return { ok: false, error: "Nominal per sesi tidak valid" };
    out.fixedAmount = fixed > 0 ? Math.round(fixed) : null;
  }
  if (body.costPercent !== undefined) {
    const cost = Number(body.costPercent);
    if (!Number.isFinite(cost) || cost < 0 || cost > 100) return { ok: false, error: "Persentase biaya harus 0–100" };
    out.costPercent = cost.toFixed(2);
  }
  if (body.basis !== undefined) {
    if (body.basis !== "gross" && body.basis !== "net") return { ok: false, error: "Dasar hitung tidak dikenal" };
    out.basis = body.basis;
  }
  if (body.boothId !== undefined) {
    if (body.boothId === null || body.boothId === "" || body.boothId === "all") { out.kioskKeyId = null; out.boothScopeAll = true; }
    else if (UUID.test(String(body.boothId))) { out.kioskKeyId = String(body.boothId); out.boothScopeAll = false; }
    else return { ok: false, error: "Booth tidak valid" };
  }
  for (const key of ["startsOn", "endsOn"] as const) {
    if (body[key] === undefined) continue;
    if (body[key] === null || body[key] === "") out[key] = null;
    else if (DAY.test(String(body[key]))) out[key] = String(body[key]);
    else return { ok: false, error: "Tanggal tidak valid" };
  }
  if (body.note !== undefined) out.note = body.note ? String(body.note).slice(0, 300) : null;
  if (body.active !== undefined) out.active = Boolean(body.active);
  if (out.startsOn && out.endsOn && out.startsOn > out.endsOn) return { ok: false, error: "Tanggal berakhir harus setelah tanggal mulai" };
  return { ok: true, value: out };
}

const present = (row: typeof revenueShares.$inferSelect) => ({
  id: row.id, partnerName: row.partnerName, boothId: row.boothScopeAll ? null : row.kioskKeyId, allBooths: row.boothScopeAll,
  boothMissing: !row.boothScopeAll && !row.kioskKeyId, sharePercent: num(row.sharePercent), fixedAmount: row.fixedAmount, costPercent: num(row.costPercent),
  basis: row.basis as "gross" | "net", startsOn: row.startsOn, endsOn: row.endsOn, note: row.note, active: row.active, createdAt: row.createdAt,
});

const toAgreement = (row: typeof revenueShares.$inferSelect): ShareAgreement => ({
  kioskKeyId: row.kioskKeyId, allBooths: row.boothScopeAll, sharePercent: num(row.sharePercent), fixedAmount: row.fixedAmount, costPercent: num(row.costPercent),
  basis: row.basis === "net" ? "net" : "gross", startsOn: row.startsOn, endsOn: row.endsOn,
});

async function boothOptions(tenantId: string) {
  const rows = await db.select({ id: kioskKeys.id, label: kioskKeys.label, revokedAt: kioskKeys.revokedAt }).from(kioskKeys).where(eq(kioskKeys.tenantId, tenantId));
  return rows.filter((b) => !b.revokedAt).map((b) => ({ id: b.id, label: b.label || `Booth ${b.id.slice(0, 4)}` }));
}

// GET /api/revenue-shares — the agreements and the booths they can point to.
revenueSharesRouter.get("/", async (req, res) => {
  const tenantId = req.tenantId!;
  const [rows, booths] = await Promise.all([
    db.select().from(revenueShares).where(eq(revenueShares.tenantId, tenantId)).orderBy(desc(revenueShares.createdAt)),
    boothOptions(tenantId),
  ]);
  res.json({ shares: rows.map(present), booths });
});

revenueSharesRouter.post("/", async (req, res) => {
  const parsed = parseBody(req.body ?? {}, false);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const v = parsed.value;
  if (v.boothScopeAll === undefined) { v.boothScopeAll = true; v.kioskKeyId = null; }
  if (v.kioskKeyId) {
    const [booth] = await db.select({ id: kioskKeys.id }).from(kioskKeys).where(and(eq(kioskKeys.id, v.kioskKeyId), eq(kioskKeys.tenantId, req.tenantId!)));
    if (!booth) return res.status(400).json({ error: "Booth tidak ditemukan" });
  }
  const [row] = await db.insert(revenueShares).values({ tenantId: req.tenantId!, ...v } as typeof revenueShares.$inferInsert).returning();
  res.status(201).json(present(row));
});

revenueSharesRouter.patch("/:id", async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: "ID tidak valid" });
  const parsed = parseBody(req.body ?? {}, true);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  if (parsed.value.kioskKeyId) {
    const [booth] = await db.select({ id: kioskKeys.id }).from(kioskKeys).where(and(eq(kioskKeys.id, parsed.value.kioskKeyId), eq(kioskKeys.tenantId, req.tenantId!)));
    if (!booth) return res.status(400).json({ error: "Booth tidak ditemukan" });
  }
  if (Object.keys(parsed.value).length === 0) return res.status(400).json({ error: "Tidak ada perubahan" });
  const [row] = await db.update(revenueShares).set(parsed.value).where(and(eq(revenueShares.id, req.params.id), eq(revenueShares.tenantId, req.tenantId!))).returning();
  if (!row) return res.status(404).json({ error: "Perjanjian tidak ditemukan" });
  res.json(present(row));
});

revenueSharesRouter.delete("/:id", async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: "ID tidak valid" });
  const [row] = await db.delete(revenueShares).where(and(eq(revenueShares.id, req.params.id), eq(revenueShares.tenantId, req.tenantId!))).returning({ id: revenueShares.id });
  if (!row) return res.status(404).json({ error: "Perjanjian tidak ditemukan" });
  res.status(204).end();
});

// GET /api/revenue-shares/report?from&to — what each active agreement owes its partner for the range, and what was already paid.
revenueSharesRouter.get("/report", async (req, res) => {
  const range = parseRange(req.query.from, req.query.to);
  if ("error" in range) return res.status(400).json({ error: range.error });
  const tenantId = req.tenantId!;
  const [agreements, records, settlements, booths] = await Promise.all([
    db.select().from(revenueShares).where(eq(revenueShares.tenantId, tenantId)).orderBy(desc(revenueShares.createdAt)),
    db.select().from(paymentRecords).where(and(eq(paymentRecords.tenantId, tenantId), gte(paymentRecords.paidAt, range.start), lt(paymentRecords.paidAt, range.end))),
    db.select().from(revenueShareSettlements).where(eq(revenueShareSettlements.tenantId, tenantId)).orderBy(desc(revenueShareSettlements.paidAt)),
    boothOptions(tenantId),
  ]);
  const money = records.map((r) => ({ ...r, amount: num(r.amount), provider: r.provider, kioskKeyId: r.kioskKeyId, estimated: r.estimated }));
  const items = agreements.map((row) => {
    const result = computeShare(money, toAgreement(row), range.from, range.to);
    const mine = settlements.filter((s) => s.shareId === row.id);
    // Paid for THIS range: settlements that sit inside it.
    const paid = mine.filter((s) => s.fromDay >= range.from && s.toDay <= range.to).reduce((sum, s) => sum + num(s.amount), 0);
    return {
      share: present(row), ...result, paid, outstanding: Math.max(0, result.partner - paid),
      settlements: mine.slice(0, 20).map((s) => ({ id: s.id, from: s.fromDay, to: s.toDay, amount: num(s.amount), paidAt: s.paidAt, note: s.note })),
    };
  });
  const active = items.filter((item) => item.share.active);
  res.json({
    from: range.from, to: range.to, booths, items,
    totals: { gross: active.reduce((n, i) => n + i.gross, 0), partner: active.reduce((n, i) => n + i.partner, 0), paid: active.reduce((n, i) => n + i.paid, 0), outstanding: active.reduce((n, i) => n + i.outstanding, 0) },
  });
});

// POST /api/revenue-shares/:id/settlements { from, to, amount?, note? } — record that the partner was paid for a period.
// Without an amount it is the computed share for that period.
revenueSharesRouter.post("/:id/settlements", async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: "ID tidak valid" });
  const tenantId = req.tenantId!;
  const range = parseRange(req.body?.from, req.body?.to);
  if ("error" in range) return res.status(400).json({ error: range.error });
  const [agreement] = await db.select().from(revenueShares).where(and(eq(revenueShares.id, req.params.id), eq(revenueShares.tenantId, tenantId)));
  if (!agreement) return res.status(404).json({ error: "Perjanjian tidak ditemukan" });
  let amount = req.body?.amount === undefined || req.body.amount === "" ? null : Number(req.body.amount);
  if (amount !== null && (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000)) return res.status(400).json({ error: "Jumlah pembayaran tidak valid" });
  if (amount === null) {
    const records = await db.select().from(paymentRecords).where(and(eq(paymentRecords.tenantId, tenantId), gte(paymentRecords.paidAt, range.start), lt(paymentRecords.paidAt, range.end)));
    amount = computeShare(records.map((r) => ({ ...r, amount: num(r.amount) })), toAgreement(agreement), range.from, range.to).partner;
    if (amount <= 0) return res.status(400).json({ error: "Tidak ada bagian mitra untuk periode ini" });
  }
  const [row] = await db.insert(revenueShareSettlements).values({ tenantId, shareId: agreement.id, fromDay: range.from, toDay: range.to, amount: String(Math.round(amount)), note: req.body?.note ? String(req.body.note).slice(0, 300) : null }).returning();
  res.status(201).json({ id: row.id, from: row.fromDay, to: row.toDay, amount: num(row.amount), paidAt: row.paidAt, note: row.note });
});

revenueSharesRouter.delete("/settlements/:id", async (req, res) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: "ID tidak valid" });
  const [row] = await db.delete(revenueShareSettlements).where(and(eq(revenueShareSettlements.id, req.params.id), eq(revenueShareSettlements.tenantId, req.tenantId!))).returning({ id: revenueShareSettlements.id });
  if (!row) return res.status(404).json({ error: "Catatan pembayaran tidak ditemukan" });
  res.status(204).end();
});
