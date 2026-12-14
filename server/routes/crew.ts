import { Router } from "express";
import crypto from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { admins, crewMembers, kioskKeys } from "../db/schema.js";
import { requireAdminAuth } from "../middleware/adminAuth.js";
import { hashPassword, verifyPassword } from "../lib/passwordHash.js";
import { signCrewToken } from "../lib/jwt.js";
import { sessionVersion } from "../lib/sessionGuard.js";
import { createLoginGuard, minutesLabel } from "../lib/loginGuard.js";
import { clientIp } from "../lib/clientIp.js";
import { logEvent } from "../lib/platformEvents.js";
import { validateUuidParam } from "../middleware/validateUuidParam.js";

// Cashier ("crew") accounts: the owner manages them at /api/crew; crew sign in at /api/crew-auth/login.

export const MIN_CREW_PASSWORD = 8;
const LOGIN_PATTERN = /^[a-z0-9._@+-]{3,120}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const crewRouter = Router();
crewRouter.use(requireAdminAuth);
crewRouter.param("id", validateUuidParam("Akun kasir tidak ditemukan"));

const publicColumns = {
  id: crewMembers.id, name: crewMembers.name, login: crewMembers.login, kioskKeyId: crewMembers.kioskKeyId,
  active: crewMembers.active, lastLoginAt: crewMembers.lastLoginAt, createdAt: crewMembers.createdAt,
};

async function ownBooth(tenantId: string, value: unknown): Promise<string | null> {
  const id = String(value ?? "");
  if (!UUID.test(id)) return null;
  const [booth] = await db.select({ id: kioskKeys.id }).from(kioskKeys).where(and(eq(kioskKeys.id, id), eq(kioskKeys.tenantId, tenantId), isNull(kioskKeys.revokedAt)));
  return booth?.id ?? null;
}

crewRouter.get("/", async (req, res) => {
  res.json(await db.select(publicColumns).from(crewMembers).where(eq(crewMembers.tenantId, req.tenantId!)).orderBy(asc(crewMembers.createdAt)));
});

crewRouter.post("/", async (req, res) => {
  const tenantId = req.tenantId!;
  const name = String(req.body?.name ?? "").trim().slice(0, 60);
  const login = String(req.body?.login ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  if (!name) return res.status(400).json({ error: "Nama kasir wajib diisi" });
  if (!LOGIN_PATTERN.test(login)) return res.status(400).json({ error: "Username 3–120 karakter: huruf kecil, angka, titik, garis, atau alamat email." });
  if (password.length < MIN_CREW_PASSWORD) return res.status(400).json({ error: `Password minimal ${MIN_CREW_PASSWORD} karakter` });
  const kioskKeyId = await ownBooth(tenantId, req.body?.kioskKeyId);
  if (!kioskKeyId) return res.status(400).json({ error: "Pilih booth tempat kasir ini bertugas" });
  const [[takenCrew], [takenAdmin]] = await Promise.all([
    db.select({ id: crewMembers.id }).from(crewMembers).where(eq(crewMembers.login, login)),
    db.select({ id: admins.id }).from(admins).where(eq(admins.email, login)),
  ]);
  if (takenCrew || takenAdmin) return res.status(409).json({ error: "Username ini sudah dipakai" });
  const [row] = await db.insert(crewMembers).values({ tenantId, name, login, passwordHash: hashPassword(password), kioskKeyId }).returning(publicColumns);
  logEvent({ tenantId, level: "info", category: "auth", action: "crew.created", message: `Akun kasir "${name}" dibuat`, actorType: "tenant_admin" });
  res.status(201).json(row);
});

crewRouter.patch("/:id", async (req, res) => {
  const tenantId = req.tenantId!;
  const patch: Partial<typeof crewMembers.$inferInsert> = {};
  if (req.body?.name !== undefined) {
    patch.name = String(req.body.name).trim().slice(0, 60);
    if (!patch.name) return res.status(400).json({ error: "Nama kasir wajib diisi" });
  }
  if (req.body?.password !== undefined && req.body.password !== "") {
    if (String(req.body.password).length < MIN_CREW_PASSWORD) return res.status(400).json({ error: `Password minimal ${MIN_CREW_PASSWORD} karakter` });
    patch.passwordHash = hashPassword(String(req.body.password));
  }
  if (req.body?.kioskKeyId !== undefined) {
    const kioskKeyId = await ownBooth(tenantId, req.body.kioskKeyId);
    if (!kioskKeyId) return res.status(400).json({ error: "Booth tidak ditemukan" });
    patch.kioskKeyId = kioskKeyId;
  }
  if (req.body?.active !== undefined) patch.active = Boolean(req.body.active);
  if (Object.keys(patch).length === 0) return res.status(400).json({ error: "Tidak ada perubahan yang dikirim" });
  const [row] = await db.update(crewMembers).set(patch).where(and(eq(crewMembers.id, String(req.params.id)), eq(crewMembers.tenantId, tenantId))).returning(publicColumns);
  if (!row) return res.status(404).json({ error: "Akun kasir tidak ditemukan" });
  res.json(row);
});

crewRouter.delete("/:id", async (req, res) => {
  // Sales keep the cashier's name as text, so removing the account does not touch the books.
  await db.delete(crewMembers).where(and(eq(crewMembers.id, String(req.params.id)), eq(crewMembers.tenantId, req.tenantId!)));
  res.status(204).end();
});

export const crewAuthRouter = Router();
const DUMMY_HASH = hashPassword(crypto.randomUUID());
const accountGuard = createLoginGuard({ maxFailures: 5 });
const ipGuard = createLoginGuard({ maxFailures: 20 });

crewAuthRouter.post("/login", async (req, res) => {
  const login = String(req.body?.login ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  if (!login || !password) return res.status(400).json({ error: "Username dan password wajib diisi" });
  const ip = clientIp(req);
  const lockedForMs = Math.max(accountGuard.lockedFor(login), ipGuard.lockedFor(ip));
  if (lockedForMs > 0) return res.status(429).json({ error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${minutesLabel(lockedForMs)}.`, retryAfterSeconds: Math.ceil(lockedForMs / 1000) });
  const [crew] = await db.select().from(crewMembers).where(eq(crewMembers.login, login));
  const valid = verifyPassword(password, crew?.passwordHash ?? DUMMY_HASH);
  if (!crew || !valid || !crew.active) {
    accountGuard.fail(login);
    ipGuard.fail(ip);
    return res.status(401).json({ error: "Username atau password salah" });
  }
  accountGuard.succeed(login);
  db.update(crewMembers).set({ lastLoginAt: new Date() }).where(eq(crewMembers.id, crew.id)).catch(() => undefined);
  res.json({ token: signCrewToken({ crewId: crew.id, crewTenantId: crew.tenantId, pv: sessionVersion(crew.passwordHash) }), name: crew.name });
});
