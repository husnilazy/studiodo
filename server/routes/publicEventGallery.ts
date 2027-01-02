import { Router, type Response } from "express";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, isNotNull, ne } from "drizzle-orm";
import { db } from "../db/client.js";
import { events, sessions, tenantSettings } from "../db/schema.js";
import { clientIp, makeRateLimiter } from "../lib/clientIp.js";
import { resolveFfmpeg } from "../lib/ffmpeg.js";
import { getStorageSettings } from "../lib/storageConfig.js";

// The public gallery of ONE event (mounted at /api/public): anyone with the link can look through and download the FRAMED
// results, so a guest who does not remember their session code can find themself. Only the finished frame is served — never the
// single photos, videos, contacts or payment data. The token is random and the tenant can switch the link off at any time.

export const publicEventGalleryRouter = Router();

const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const UUID = /^[0-9a-f-]{36}$/i;
// Generous: a phone scrolling a big gallery asks for hundreds of thumbnails.
const tooMany = makeRateLimiter(4000, 10 * 60_000);

publicEventGalleryRouter.use("/event-gallery", (req, res, next) => {
  if (tooMany(clientIp(req))) return res.status(429).json({ error: "Terlalu banyak permintaan. Coba lagi sebentar." });
  res.setHeader("X-Robots-Tag", "noindex, nofollow"); // guests' faces do not belong in a search engine
  next();
});

async function eventByToken(token: string) {
  if (!TOKEN.test(token)) return null;
  const [row] = await db.select({ id: events.id, tenantId: events.tenantId, name: events.name }).from(events).where(eq(events.publicGalleryToken, token));
  return row ?? null;
}

const framed = (eventId: string, tenantId: string) => and(eq(sessions.eventId, eventId), eq(sessions.tenantId, tenantId), isNotNull(sessions.stripUrl), ne(sessions.stripUrl, ""));

publicEventGalleryRouter.get("/event-gallery/:token", async (req, res) => {
  const event = await eventByToken(String(req.params.token));
  if (!event) return res.status(404).json({ error: "Galeri tidak ditemukan atau sudah ditutup." });
  const [rows, [brand]] = await Promise.all([
    db.select({ id: sessions.id, at: sessions.createdAt }).from(sessions).where(framed(event.id, event.tenantId)).orderBy(asc(sessions.createdAt)).limit(5000),
    db.select({ name: tenantSettings.brandName }).from(tenantSettings).where(eq(tenantSettings.tenantId, event.tenantId)),
  ]);
  res.setHeader("Cache-Control", "no-store");
  res.json({ name: event.name, brand: brand?.name ?? "STUDIODO", items: rows.map((r) => ({ id: r.id, at: new Date(r.at).toISOString() })) });
});

// ---- the pictures -------------------------------------------------------------------------------------------------------

type Source = { file: string } | { url: string };

/**
 * Where a stored frame really is. The address was sent in by a booth, so it is never fetched blindly: only this tenant's own
 * files on this server, its own storage bucket, or Google Drive.
 */
export async function frameSource(stored: string, tenantId: string): Promise<Source | null> {
  const base = String(process.env.PUBLIC_BASE_URL ?? "").replace(/\/$/, "");
  const local = base && stored.startsWith(`${base}/`) ? stored.slice(base.length) : stored;
  if (local.startsWith("/storage/")) {
    const root = path.join(process.cwd(), "storage", tenantId);
    const file = path.resolve(process.cwd(), `.${local.split(/[?#]/)[0]}`);
    return file.startsWith(root + path.sep) ? { file } : null;
  }
  let url: URL;
  try { url = new URL(stored); } catch { return null; }
  if (url.protocol !== "https:") return null;
  const allowed = ["drive.google.com", "drive.usercontent.google.com", "lh3.googleusercontent.com"];
  const bucket = (await getStorageSettings(tenantId)).r2PublicBaseUrl;
  if (bucket) try { allowed.push(new URL(bucket).host); } catch { /* not a usable address */ }
  return allowed.includes(url.host) ? { url: url.href } : null;
}

async function frameOf(token: string, sessionId: string) {
  const event = await eventByToken(token);
  if (!event || !UUID.test(sessionId)) return null;
  const [row] = await db.select({ stripUrl: sessions.stripUrl }).from(sessions).where(and(framed(event.id, event.tenantId), eq(sessions.id, sessionId)));
  const source = row ? await frameSource(row.stripUrl!, event.tenantId) : null;
  return source ? { source, tenantId: event.tenantId } : null;
}

const MAX_BYTES = 25 * 1024 * 1024;
async function readSource(source: Source): Promise<{ data: Buffer; type: string }> {
  if ("file" in source) return { data: await fs.readFile(source.file), type: /\.png$/i.test(source.file) ? "image/png" : /\.webp$/i.test(source.file) ? "image/webp" : "image/jpeg" };
  const reply = await fetch(source.url, { signal: AbortSignal.timeout(30_000) });
  const type = (reply.headers.get("content-type") ?? "").split(";")[0];
  if (!reply.ok || !type.startsWith("image/") || Number(reply.headers.get("content-length") ?? 0) > MAX_BYTES) throw new Error(`sumber foto ${reply.status} ${type}`);
  const data = Buffer.from(await reply.arrayBuffer());
  if (data.length > MAX_BYTES) throw new Error("foto terlalu besar");
  return { data, type };
}

// Small copies for the grid, made once and kept on disk (a dot folder: /storage never serves it). At most 3 ffmpeg at a time.
let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= 3) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  try { return await work(); } finally { const next = waiting.shift(); if (next) next(); else running -= 1; }
}

async function makeThumb(source: Source, target: string): Promise<boolean> {
  const binary = resolveFfmpeg();
  if (!binary) return false;
  return slot(async () => {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.${crypto.randomUUID()}.tmp`;
    const input = "file" in source ? source.file : `${temp}.in`;
    try {
      if ("url" in source) await fs.writeFile(input, (await readSource(source)).data);
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(binary, ["-y", "-i", input, "-vf", "scale='min(400,iw)':-2", "-frames:v", "1", "-q:v", "5", "-f", "image2", "-c:v", "mjpeg", temp], { stdio: "ignore" });
        const timer = setTimeout(() => proc.kill("SIGKILL"), 30_000);
        proc.on("error", (error) => { clearTimeout(timer); reject(error); });
        proc.on("close", (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`ffmpeg ${code}`)); });
      });
      await fs.rename(temp, target);
      return true;
    } catch (error) {
      console.warn("[galeri-publik] thumbnail gagal", error);
      return false;
    } finally {
      await fs.rm(temp, { force: true }).catch(() => undefined);
      if ("url" in source) await fs.rm(input, { force: true }).catch(() => undefined);
    }
  });
}

const cached = (res: Response) => res.setHeader("Cache-Control", "public, max-age=3600").setHeader("Cross-Origin-Resource-Policy", "cross-origin");

async function sendImage(res: Response, source: Source, downloadName: string | null) {
  try {
    const { data, type } = await readSource(source);
    cached(res);
    if (downloadName) res.setHeader("Content-Disposition", `attachment; filename="${downloadName}.${type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg"}"`);
    res.type(type).send(data);
  } catch (error) {
    console.warn("[galeri-publik] foto tidak terbaca", error);
    res.status(404).json({ error: "Foto tidak ditemukan" });
  }
}

publicEventGalleryRouter.get("/event-gallery/:token/:sessionId/thumb", async (req, res) => {
  const sessionId = String(req.params.sessionId);
  const found = await frameOf(String(req.params.token), sessionId);
  if (!found) return res.status(404).json({ error: "Foto tidak ditemukan" });
  const target = path.join(process.cwd(), "storage", ".thumbs", found.tenantId, `${sessionId.toLowerCase()}.jpg`);
  const ready = await fs.access(target).then(() => true, () => false) || await makeThumb(found.source, target);
  if (!ready) return sendImage(res, found.source, null);
  cached(res).type("image/jpeg").send(await fs.readFile(target));
});

publicEventGalleryRouter.get("/event-gallery/:token/:sessionId/image", async (req, res) => {
  const sessionId = String(req.params.sessionId);
  const found = await frameOf(String(req.params.token), sessionId);
  if (!found) return res.status(404).json({ error: "Foto tidak ditemukan" });
  await sendImage(res, found.source, req.query.download ? `foto-${sessionId.slice(0, 8)}` : null);
});
