import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { kioskKeys, voucherBooths } from "../db/schema.js";

// Reading and writing which booths a voucher may be used on (rules in lib/voucherRules.ts).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BoothScope = { boothScope: "all" | "selected"; boothIds: string[] };

/** Validates { boothScope, boothIds } from a request: listed booths must be this tenant's own, active ones, and at least one. */
export async function parseBoothScope(tenantId: string, body: { boothScope?: unknown; boothIds?: unknown }): Promise<BoothScope | { error: string }> {
  if (body.boothScope === undefined || body.boothScope === "all") return { boothScope: "all", boothIds: [] };
  if (body.boothScope !== "selected") return { error: "Cakupan booth tidak valid" };
  const ids = Array.isArray(body.boothIds) ? [...new Set(body.boothIds.map(String))] : [];
  if (ids.length === 0) return { error: "Pilih minimal satu booth untuk voucher ini" };
  if (ids.length > 200 || ids.some((id) => !UUID.test(id))) return { error: "Daftar booth tidak valid" };
  const own = await db.select({ id: kioskKeys.id }).from(kioskKeys).where(and(eq(kioskKeys.tenantId, tenantId), inArray(kioskKeys.id, ids), isNull(kioskKeys.revokedAt)));
  if (own.length !== ids.length) return { error: "Ada booth yang bukan milik akun ini atau sudah dicabut" };
  return { boothScope: "selected", boothIds: ids };
}

/** Replaces the voucher's booth list. Call inside the same transaction that writes the voucher. */
export async function saveVoucherBooths(dbx: Pick<typeof db, "insert" | "delete">, voucherId: string, scope: BoothScope) {
  await dbx.delete(voucherBooths).where(eq(voucherBooths.voucherId, voucherId));
  if (scope.boothScope === "selected" && scope.boothIds.length > 0) {
    await dbx.insert(voucherBooths).values(scope.boothIds.map((kioskKeyId) => ({ voucherId, kioskKeyId })));
  }
}

export async function boothsOfVouchers(voucherIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (voucherIds.length === 0) return map;
  const rows = await db.select().from(voucherBooths).where(inArray(voucherBooths.voucherId, voucherIds));
  for (const row of rows) map.set(row.voucherId, [...(map.get(row.voucherId) ?? []), row.kioskKeyId]);
  return map;
}
