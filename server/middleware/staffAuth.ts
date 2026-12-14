import type { NextFunction, Request, Response } from "express";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { admins, crewMembers, kioskKeys } from "../db/schema.js";
import { verifyCrewToken } from "../lib/jwt.js";
import { sessionVersion } from "../lib/sessionGuard.js";
import { requireAdminAuth } from "./adminAuth.js";

/**
 * Who is working the cashier: the tenant owner (admin token) or a crew member (crew token).
 * Only the routes that use THIS middleware are reachable with a crew token — every other route keeps requireAdminAuth, which
 * cannot even parse one.
 */
export interface Staff {
  role: "owner" | "crew";
  /** Printed on receipts and written in the money book. */
  name: string;
  crewId: string | null;
  /** The one booth a crew member works on. Owners are not tied to a booth (null). */
  boothId: string | null;
}

export async function requireStaffAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  let claims: ReturnType<typeof verifyCrewToken> | null = null;
  try { claims = token ? verifyCrewToken(token) : null; } catch { claims = null; }

  if (!claims) {
    // Not a crew token: the normal admin rules (including read-only impersonation sessions) apply.
    return requireAdminAuth(req, res, async () => {
      const [admin] = await db.select({ email: admins.email }).from(admins).where(eq(admins.id, req.adminId!));
      req.staff = { role: "owner", name: admin?.email ?? "Admin", crewId: null, boothId: null };
      next();
    });
  }

  // Checked against the database on every request: switching an account off or moving it takes effect immediately.
  const [crew] = await db.select().from(crewMembers).where(and(eq(crewMembers.id, claims.crewId), eq(crewMembers.tenantId, claims.crewTenantId)));
  if (!crew || !crew.active || sessionVersion(crew.passwordHash) !== claims.pv) {
    return res.status(401).json({ error: "Sesi kasir tidak berlaku lagi, silakan login ulang", code: "admin_auth_required" });
  }
  const [booth] = crew.kioskKeyId
    ? await db.select({ id: kioskKeys.id }).from(kioskKeys).where(and(eq(kioskKeys.id, crew.kioskKeyId), eq(kioskKeys.tenantId, crew.tenantId), isNull(kioskKeys.revokedAt)))
    : [];
  if (!booth) return res.status(403).json({ error: "Akun kasir ini belum punya booth aktif. Minta pemilik akun mengaturnya.", code: "crew_without_booth" });
  req.tenantId = crew.tenantId;
  req.staff = { role: "crew", name: crew.name, crewId: crew.id, boothId: booth.id };
  next();
}

export function requireOwner(req: Request, res: Response, next: NextFunction) {
  if (req.staff?.role !== "owner") return res.status(403).json({ error: "Hanya pemilik akun yang bisa melakukan ini.", code: "owner_only" });
  next();
}
