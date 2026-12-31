import { Router } from "express";
import { encryptSecret, readStoredSecret } from "../lib/secretBox.js";
import { createDokuQris, testDoku, type DokuCfg } from "../lib/doku.js";
import crypto from "node:crypto";
import { testXenditQris } from "../lib/xenditBilling.js";
import { logEvent } from "../lib/platformEvents.js";
import { loadPlatformDoku } from "../lib/platformDoku.js";
import { loadBoothSettings } from "../lib/boothSettings.js";
import { authenticateKiosk } from "../lib/kioskAccess.js";
import { eventForKiosk, eventPrintConfig, getBoothMode, loadEventFrameIds, resolveActiveEvent } from "../lib/events.js";
import { getEffectivePolicy, unsettledAmount } from "../lib/qrisBalance.js";
import { isUsable, loadGateway } from "../lib/gateways.js";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { boothSettings, events, frameOverlays, kioskKeys, packages, sessions, templates, tenantSettings, tenants } from "../db/schema.js";
import { requireAdminAuth } from "../middleware/adminAuth.js";
import { requireAnyAuth } from "../middleware/anyAuth.js";
import { getStorageSettings, resetStorageSettingsCache } from "../lib/storageConfig.js";
import { getKeyLock } from "../lib/license.js";
import { resetR2Client } from "../storage.js";
import { resetDriveClient } from "../lib/gdrive.js";
import { validateFlowOrder } from "../lib/kioskFlowRules.js";
import { getKeyPlanFeatures, getTenantBoothFeatures, getTenantPlanFeatures } from "../lib/planFeatures.js";
import { createPresignedUpload, saveUploadedFile } from "../storage.js";
import { resolveFrameUrl } from "../lib/frameUrl.js";
import multer from "multer";
import { transcodeToMp4 } from "../lib/ffmpeg.js";
import { sanitizeBrandTheme, sanitizeCustomFonts, sanitizeScreenBackgrounds } from "../lib/kioskTheme.js";
import { sanitizeScreenDesign } from "../lib/screenDesign.js";

export const configRouter = Router();

// Branding videos (idle cover / animated logo). Multipart instead of a base64 JSON body: these are tens of MB.
const brandingUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 120 * 1024 * 1024 } });

// POST /api/config/upload-url — admin asks for a one-time URL to PUT a file straight to object storage (R2). Used for frame,
// package, branding and screen-layout images/videos, which can be bigger than the 4.5 MB request body Vercel accepts.
// Answers { direct: false } when this tenant's storage is not R2; the dashboard then sends the file through the API as before.
const PRESIGN_FOLDERS = new Set(["branding", "templates", "packages", "layouts"]);
const PRESIGN_TYPES: Record<string, { ext: string; max: number }> = {
  "image/png": { ext: ".png", max: 20 * 1024 * 1024 },
  "image/jpeg": { ext: ".jpg", max: 20 * 1024 * 1024 },
  "image/webp": { ext: ".webp", max: 20 * 1024 * 1024 },
  "image/gif": { ext: ".gif", max: 20 * 1024 * 1024 },
  "video/mp4": { ext: ".mp4", max: 120 * 1024 * 1024 },
  "video/webm": { ext: ".webm", max: 120 * 1024 * 1024 },
};
configRouter.post("/upload-url", requireAdminAuth, async (req, res) => {
  const folder = String(req.body?.folder ?? "");
  const contentType = String(req.body?.contentType ?? "").toLowerCase();
  const size = Number(req.body?.size);
  const rule = PRESIGN_TYPES[contentType];
  if (!PRESIGN_FOLDERS.has(folder)) return res.status(400).json({ error: "Folder upload tidak valid" });
  if (!rule) return res.status(400).json({ error: "Tipe file harus PNG, JPG, WebP, GIF, MP4, atau WebM" });
  if (!Number.isInteger(size) || size <= 0) return res.status(400).json({ error: "Ukuran file tidak valid" });
  if (size > rule.max) return res.status(413).json({ error: `File terlalu besar (maksimal ${Math.round(rule.max / 1024 / 1024)} MB)` });
  const upload = await createPresignedUpload(req.tenantId!, folder, { contentType, size, extension: rule.ext });
  res.json(upload ? { direct: true, ...upload } : { direct: false });
});

// POST /api/config/branding-video — admin uploads an MP4 or MOV; it is converted to a muted, web-safe H.264 MP4
// (MOV from iPhones is usually HEVC, which kiosk browsers cannot play) and stored. Returns the absolute URL.
configRouter.post("/branding-video", requireAdminAuth, brandingUpload.single("file"), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: "File video wajib diupload" });
  const looksLikeVideo = /^video\//.test(file.mimetype) || /\.(mp4|mov|m4v|webm)$/i.test(file.originalname);
  if (!looksLikeVideo) return res.status(400).json({ error: "File harus berupa video (.mp4 atau .mov)" });
  const mp4 = await transcodeToMp4(file.buffer, { maxWidth: 1280, crf: 26 });
  if (!mp4) {
    const isMp4 = /mp4/i.test(file.mimetype) || /\.mp4$/i.test(file.originalname);
    if (!isMp4) return res.status(422).json({ error: "Server belum bisa mengonversi video ini. Unggah file .mp4 atau hubungi admin." });
    if (file.buffer.length > 40 * 1024 * 1024) return res.status(413).json({ error: "Video terlalu besar (maks 40 MB tanpa kompresi)." });
  }
  const buffer = mp4 ?? file.buffer;
  const stored = await saveUploadedFile(req.tenantId!, { buffer, originalname: "branding.mp4", mimetype: "video/mp4" }, "branding", ".mp4");
  let url = resolveFrameUrl(stored);
  if (url.startsWith("/")) url = `${req.protocol}://${req.get("host")}${url}`;
  res.json({ url, sizeBytes: buffer.length, converted: Boolean(mp4) });
});

async function ensureTenantSettingsRow(tenantId: string) {
  const [existing] = await db.select({ tenantId: tenantSettings.tenantId }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));
  if (!existing) await db.insert(tenantSettings).values({ tenantId });
}

// GET /api/config/plan-features — what this tenant's current plan includes,
// so the admin dashboard/Screen Builder/package editor can show a locked
// state proactively instead of only finding out from a 403 after trying.
configRouter.get("/plan-features", requireAnyAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  // A kiosk asks about itself; the dashboard asks about the tenant (best of its booths) and gets the per-booth breakdown too.
  const [features, booths, [{ kioskCount }]] = await Promise.all([
    req.kioskKeyId ? getKeyPlanFeatures(req.kioskKeyId) : getTenantPlanFeatures(tenantId),
    req.kioskKeyId ? Promise.resolve([]) : getTenantBoothFeatures(tenantId),
    db.select({ kioskCount: sql<number>`count(*)::int` }).from(kioskKeys).where(and(eq(kioskKeys.tenantId, tenantId), isNull(kioskKeys.revokedAt))),
  ]);
  res.json({
    ...features, kioskCount,
    booths: booths.map((b) => ({ id: b.keyId, label: b.label, planSlug: b.features.planSlug, planName: b.features.planName, screenBuilderEnabled: b.features.screenBuilderEnabled, gifVideoEnabled: b.features.gifVideoEnabled })),
  });
});

// GET /api/config/public?sessionId=... — dibuka dari halaman gallery publik (tanpa auth).
// tenantId di-resolve dari session yang sedang ditampilkan, bukan dari input client.
configRouter.get("/public", async (req, res) => {
  const baseUrl = String(process.env.PUBLIC_BASE_URL ?? "http://localhost:4000").replace(/\/$/, "");
  const sessionId = String(req.query.sessionId ?? "");
  // The Admin's UI preview sends a made-up id ("preview-session"): the same answer as no session, not a database error.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) return res.json({ baseUrl });

  const [session] = await db.select({ tenantId: sessions.tenantId, eventId: sessions.eventId }).from(sessions).where(eq(sessions.id, sessionId));
  if (!session) return res.json({ baseUrl });

  const [profile] = await db.select({
    brandName: tenantSettings.brandName,
    tagline: tenantSettings.tagline,
    logoUrl: tenantSettings.logoUrl,
    contactWhatsapp: tenantSettings.contactWhatsapp,
    socialInstagram: tenantSettings.socialInstagram,
    socialTiktok: tenantSettings.socialTiktok,
    socialFacebook: tenantSettings.socialFacebook,
    socialYoutube: tenantSettings.socialYoutube,
    hashtag: tenantSettings.hashtag,
    websiteUrl: tenantSettings.websiteUrl,
    address: tenantSettings.address,
    // accentColor is the only theme value stored server-side (everything
    // else — background/gradient/text colors — lives only in the kiosk
    // device's own localStorage) but it's enough for the public gallery
    // page to pick up the tenant's actual brand color instead of always
    // falling back to the default terracotta.
    accentColor: tenantSettings.accentColor,
  }).from(tenantSettings).where(eq(tenantSettings.tenantId, session.tenantId));

  // A session from an event shows that event's own branding on the guest's gallery page.
  const [event] = session.eventId ? await db.select({ branding: events.branding }).from(events).where(eq(events.id, session.eventId)) : [];
  const b = event?.branding ?? {};
  res.json({ baseUrl, ...profile, ...(b.brandName ? { brandName: b.brandName } : {}), ...(b.tagline ? { tagline: b.tagline } : {}), ...(b.logoUrl ? { logoUrl: b.logoUrl } : {}), ...(b.accentColor ? { accentColor: b.accentColor } : {}), ...(b.hashtag ? { hashtag: b.hashtag } : {}) });
});

// GET /api/config/tenant — dipakai kiosk untuk re-sync branding lokal begitu
// paired/reconnect, supaya kalau hardware dipindah ke tenant lain, branding
// lama di localStorage tidak nyangkut. Juga dipakai admin dashboard (Fase 4
// KioskFlowSettings) buat baca kioskFlow saat ini — admin browser belum tentu
// pernah di-pairing sebagai kiosk, jadi requireAnyAuth (admin token ATAU kiosk key).
configRouter.get("/tenant", requireAnyAuth, async (req, res) => {
  const [config] = await db.select({
    brandName: tenantSettings.brandName,
    tagline: tenantSettings.tagline,
    logoUrl: tenantSettings.logoUrl,
    contactWhatsapp: tenantSettings.contactWhatsapp,
    socialInstagram: tenantSettings.socialInstagram,
    socialTiktok: tenantSettings.socialTiktok,
    socialFacebook: tenantSettings.socialFacebook,
    socialYoutube: tenantSettings.socialYoutube,
    hashtag: tenantSettings.hashtag,
    websiteUrl: tenantSettings.websiteUrl,
    address: tenantSettings.address,
    accentColor: tenantSettings.accentColor,
    fontFamily: tenantSettings.fontFamily,
    captureVibe: tenantSettings.captureVibe,
    countdownSeconds: tenantSettings.countdownSeconds,
    beepEnabled: tenantSettings.beepEnabled,
    sessionTimerMinutes: tenantSettings.sessionTimerMinutes,
    cameraMode: tenantSettings.cameraMode,
    tetherBridgeUrl: tenantSettings.tetherBridgeUrl,
    stripLayout: tenantSettings.stripLayout,
    stripTemplate: tenantSettings.stripTemplate,
    kioskFlow: tenantSettings.kioskFlow,
    kioskConfig: tenantSettings.kioskConfig,
  }).from(tenantSettings).where(eq(tenantSettings.tenantId, req.tenantId!));
  // A kiosk also gets what is special about ITS booth (look / text overrides); the dashboard sees the tenant's main settings.
  // A booth computer with the admin logged in sends both credentials: it is still that booth and gets its own look and event.
  if (!req.kioskKeyId && req.headers["x-kiosk-key"]) {
    const booth = await authenticateKiosk(req);
    if (booth.ok && booth.row.tenantId === req.tenantId) req.kioskKeyId = booth.row.id;
  }
  const boothSetting = req.kioskKeyId ? await loadBoothSettings(req.kioskKeyId) : null;
  const boothOverrides = boothSetting?.overrides ?? {};
  // The booth's own design is laid over the main one, unless the admin is editing the main one (?design=main).
  const boothDesign = req.query.design === "main" ? {} : boothSetting?.design ?? {};
  // The event live on this booth right now, decided on the server (lib/events.ts); the dashboard (no kiosk key) gets none.
  const [activeEvent, boothMode] = req.kioskKeyId ? await Promise.all([resolveActiveEvent(req.tenantId!, req.kioskKeyId), getBoothMode(req.kioskKeyId)]) : [null, "standard" as const];
  const eventFrameCount = activeEvent ? (await loadEventFrameIds([activeEvent.id])).get(activeEvent.id)?.length ?? 0 : 0;
  const kioskConfig = Object.keys(boothDesign).length > 0 ? { ...(config?.kioskConfig ?? {}), ...boothDesign } : config?.kioskConfig;
  res.json({ ...(config ?? {}), kioskConfig, boothDesignKeys: Object.keys(boothDesign), boothId: req.kioskKeyId ?? null, boothOverrides, activeEvent: eventForKiosk(activeEvent, eventFrameCount), boothMode });
});

// --- Kiosk design config (customizer) ---------------------------------------------------------------------
// Whitelist of what the dashboard may save. Anything else in the body is dropped, so this column can never be
// used as a free-form blob. Device-specific settings (camera mode, tether URL, printer) are deliberately NOT in
// here: one tenant can run several booths with different hardware, and each keeps its own.
const KIOSK_CONFIG_STRINGS = [
  "brandName", "tagline", "contactWhatsapp", "socialInstagram", "socialTiktok", "socialFacebook", "websiteUrl", "address",
  "accentColor", "backgroundColor", "surfaceColor", "textColor", "mutedTextColor", "fontFamily", "themeMode", "fontPairing",
  "eventName", "eventDescription", "eventStartAt", "eventEndAt", "buttonStyle", "kioskDensity", "sessionLayout", "backgroundStyle",
  "backgroundGradientStart", "backgroundGradientEnd", "promoText", "idleStartText", "idleHeadline", "idleSubheadline",
  "packageHeadline", "orientationHeadline", "paymentHeadline", "captureHeadline", "previewHeadline", "frameHeadline", "resultHeadline",
  "idleCoverType", "captureVibe", "kioskStyle", "stepBar", "idleLayout", "packageLayout", "captureLayout", "socialYoutube", "hashtag", "stripLayout", "stripTemplate",
] as const;
const KIOSK_CONFIG_NUMBERS = ["logoScale", "keyboardScale", "countdownSeconds", "sessionTimerMinutes", "eventSessionTimerMinutes", "eventMaxPhotosPerSession", "maxPhotosPerSession", "printCopies"] as const;
const KIOSK_CONFIG_BOOLS = [
  "eventEnabled", "eventFreeEntry", "eventTimerEnabled", "eventHasGif", "eventHasVideo", "backgroundGradientEnabled", "animationsEnabled",
  "idleBannerEnabled", "beepEnabled", "voiceGuide", "autoCaptureEnabled", "qrisEnabled", "outputPresetEnabled", "autoPrintEnabled",
] as const;
// Images arrive as data: URIs from the browser; they are moved to file storage (same as package thumbnails) so this
// row stays small and the kiosks load a normal URL.
const KIOSK_CONFIG_IMAGES = ["logoUrl", "idleCoverUrl", "idleBannerUrl", "eventImageUrl", "idleLogoVideoUrl"] as const;
const MAX_STRING = 600;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const COLOR_KEYS = new Set(["accentColor", "backgroundColor", "surfaceColor", "textColor", "mutedTextColor", "backgroundGradientStart", "backgroundGradientEnd"]);

async function storeImage(tenantId: string, value: unknown): Promise<string | null> {
  if (value === null || value === "" || value === undefined) return null;
  const text = String(value);
  const match = /^data:([^;]+);base64,(.+)$/.exec(text);
  if (!match) return /^(https?:|\/)/.test(text) ? text : null; // already a real URL (unchanged on this save)
  const [, mimetype, base64] = match;
  if (!/^(image|video)\//.test(mimetype)) return null;
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length > 40 * 1024 * 1024) throw new Error("File terlalu besar (maksimal 40 MB)");
  const extension = `.${(mimetype.split("/")[1] ?? "bin").replace(/[^a-z0-9]/gi, "").slice(0, 5) || "bin"}`;
  return saveUploadedFile(tenantId, { buffer, originalname: `branding${extension}`, mimetype }, "branding", extension);
}

const DESIGN_KEY = /(Color|Headline|Subheadline|Layout|Design|Url)$|^(brandName|tagline|promoText|idleStartText|idleCoverType|idleBannerEnabled|logoScale|keyboardScale|fontFamily|themeMode|fontPairing|buttonStyle|kioskDensity|backgroundStyle|backgroundGradient[A-Za-z]*|animationsEnabled|captureVibe|kioskStyle|stepBar|brandTheme|customFonts|screenBackgrounds|enabledPages)$/;
const NOT_DESIGN = new Set(["stripLayout", "websiteUrl"]); // paper layout and contact info are the tenant's
const isDesignKey = (key: string) => DESIGN_KEY.test(key) && !NOT_DESIGN.has(key);

/** JSON with object keys in one order: the database reorders them, which would make equal values look different. */
const stableJson = (value: unknown): string => JSON.stringify(value, (_key, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

// DELETE /api/config/kiosk-config/booth — this booth goes back to the main design.
configRouter.delete("/kiosk-config/booth", requireAdminAuth, async (req, res) => {
  const booth = await authenticateKiosk(req);
  if (!booth.ok || booth.row.tenantId !== req.tenantId) return res.status(400).json({ error: "Komputer ini belum terpasang key booth.", code: "booth_unknown" });
  await db.update(boothSettings).set({ design: {}, updatedAt: new Date() }).where(eq(boothSettings.kioskKeyId, booth.row.id));
  res.json({ ok: true });
});

// PATCH /api/config/kiosk-config — admin saves the customizer state. Returns the stored image URLs so the dashboard
// can swap its big local data: URIs for the real files.
configRouter.patch("/kiosk-config", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const body = (req.body?.config && typeof req.body.config === "object" ? req.body.config : {}) as Record<string, unknown>;
  const clean: Record<string, unknown> = {};

  for (const key of KIOSK_CONFIG_STRINGS) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "string") return res.status(400).json({ error: `Nilai "${key}" harus berupa teks` });
    const v = (body[key] as string).slice(0, MAX_STRING);
    if (COLOR_KEYS.has(key) && !HEX_COLOR.test(v)) return res.status(400).json({ error: `Warna "${key}" tidak valid` });
    clean[key] = v;
  }
  for (const key of KIOSK_CONFIG_NUMBERS) {
    if (body[key] === undefined) continue;
    const n = Number(body[key]);
    if (!Number.isFinite(n) || n < 0 || n > 100000) return res.status(400).json({ error: `Angka "${key}" tidak valid` });
    clean[key] = n;
  }
  for (const key of KIOSK_CONFIG_BOOLS) {
    if (body[key] === undefined) continue;
    clean[key] = body[key] === true;
  }
  // Nested switches: only known keys, booleans only.
  for (const group of ["enabledPages", "features"] as const) {
    const src = body[group];
    if (src && typeof src === "object") {
      const out: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(src as Record<string, unknown>)) if (/^[a-zA-Z]{1,32}$/.test(k)) out[k] = v === true;
      clean[group] = out;
    }
  }

  // Brand theme (button paints, shapes, cards, fonts) and per-screen backgrounds: see lib/kioskTheme.ts.
  if (body.brandTheme !== undefined) clean.brandTheme = sanitizeBrandTheme(body.brandTheme);
  if (body.customFonts !== undefined) {
    const fonts = sanitizeCustomFonts(body.customFonts);
    if (!fonts.ok) return res.status(400).json({ error: fonts.error });
    clean.customFonts = fonts.fonts;
  }

  const images: Record<string, unknown> = {};
  try {
    if (body.screenBackgrounds !== undefined) {
      const backgrounds = sanitizeScreenBackgrounds(body.screenBackgrounds);
      let uploaded = false;
      for (const background of Object.values(backgrounds)) {
        if (!background?.url?.startsWith("data:")) continue;
        const stored = await storeImage(tenantId, background.url);
        if (!stored) throw new Error("Gambar latar tidak dapat disimpan");
        background.url = resolveFrameUrl(stored);
        uploaded = true;
      }
      clean.screenBackgrounds = backgrounds;
      // Hand the stored URLs back so the dashboard drops its big inline pictures.
      if (uploaded) images.screenBackgrounds = backgrounds;
    }

    // Free screen layouts (lib/screenDesign.ts). Their pictures go to file storage like every other image.
    const storedByData = new Map<string, string>(); // the same picture is often used on both orientations and screens
    for (const [key, screen] of [["captureDesign", "capture"], ["idleDesign", "idle"], ["packagesDesign", "packages"], ["paymentDesign", "payment"], ["resultDesign", "result"], ["frameDesign", "frame"], ["editDesign", "preview"], ["orientationDesign", "orientation"], ["tutorialDesign", "tutorial"]] as const) {
      if (body[key] === undefined) continue;
      const design = sanitizeScreenDesign(screen, body[key]);
      let uploaded = false;
      for (const block of design ? [...design.landscape, ...design.portrait] : []) {
        if (!block.image?.startsWith("data:")) continue;
        let url = storedByData.get(block.image);
        if (!url) {
          const stored = await storeImage(tenantId, block.image);
          if (!stored) throw new Error("Gambar desain tidak dapat disimpan");
          url = resolveFrameUrl(stored);
          storedByData.set(block.image, url);
        }
        block.image = url;
        uploaded = true;
      }
      clean[key] = design;
      if (uploaded) images[key] = design;
    }
    for (const key of KIOSK_CONFIG_IMAGES) {
      if (body[key] === undefined) continue;
      const stored = await storeImage(tenantId, body[key]);
      const url = stored ? resolveFrameUrl(stored) : null;
      images[key] = url;
      clean[key] = url;
    }
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : "Gambar tidak dapat disimpan" });
  }

  await ensureTenantSettingsRow(tenantId);
  const [current] = await db.select({ kioskConfig: tenantSettings.kioskConfig }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId));

  // A picture or video that belongs to an event's branding is never saved as the tenant's or a booth's own design: a kiosk
  // showing the event used to send it back, and it then appeared on every booth.
  const ofEvents = await db.select({ branding: events.branding }).from(events).where(eq(events.tenantId, tenantId));
  for (const key of ["logoUrl", "idleCoverUrl", "idleBannerUrl"] as const) {
    const value = clean[key];
    if (typeof value !== "string" || value === (current?.kioskConfig as Record<string, unknown> | null)?.[key]) continue;
    if (!ofEvents.some((e) => (e.branding as Record<string, string> | null)?.[key] === value)) continue;
    delete clean[key];
    delete images[key];
    if (key === "idleCoverUrl") delete clean.idleCoverType;
  }

  let boothDesignKeys: string[] | undefined;
  // "Booth ini saja": keep only what differs from the main design, so later changes to the main one still reach this booth.
  if (req.body?.scope === "booth") {
    const booth = await authenticateKiosk(req);
    if (!booth.ok || booth.row.tenantId !== tenantId) return res.status(400).json({ error: "Komputer ini belum terpasang key booth, jadi desain khusus booth tidak bisa disimpan.", code: "booth_unknown" });
    const main = (current?.kioskConfig ?? {}) as Record<string, unknown>;
    // Only the look belongs to the booth; payment, printing and feature settings saved in the same request stay tenant-wide.
    const look = Object.fromEntries(Object.entries(clean).filter(([key]) => isDesignKey(key)));
    for (const key of Object.keys(look)) delete clean[key];
    const design: Record<string, unknown> = { ...(await loadBoothSettings(booth.row.id)).design, ...look };
    for (const key of Object.keys(design)) if (stableJson(design[key]) === stableJson(main[key])) delete design[key];
    await db.insert(boothSettings).values({ kioskKeyId: booth.row.id, tenantId, design })
      .onConflictDoUpdate({ target: boothSettings.kioskKeyId, set: { design, updatedAt: new Date() } });
    boothDesignKeys = Object.keys(design);
  }
  const merged = { ...(current?.kioskConfig ?? {}), ...clean };
  // The public gallery and other readers still use the dedicated columns, so keep them in step.
  const columns: Partial<typeof tenantSettings.$inferInsert> = { kioskConfig: merged, updatedAt: new Date() };
  if (typeof clean.brandName === "string" && clean.brandName.trim()) columns.brandName = clean.brandName.trim().slice(0, 80);
  if (typeof clean.tagline === "string") columns.tagline = clean.tagline.slice(0, 160);
  if (typeof clean.accentColor === "string") columns.accentColor = clean.accentColor;
  if ("logoUrl" in clean) columns.logoUrl = images.logoUrl as string | null;
  // Social/contact lines are read by the customer's result page from these columns, so a save from the design screen
  // has to land here too (empty string = cleared).
  const mirror = (key: "contactWhatsapp" | "socialInstagram" | "socialTiktok" | "socialFacebook" | "socialYoutube" | "websiteUrl" | "address" | "hashtag") => {
    if (typeof clean[key] === "string") columns[key] = (clean[key] as string).trim() || null;
  };
  for (const key of ["contactWhatsapp", "socialInstagram", "socialTiktok", "socialFacebook", "socialYoutube", "websiteUrl", "address", "hashtag"] as const) mirror(key);
  await db.update(tenantSettings).set(columns).where(eq(tenantSettings.tenantId, tenantId));

  res.json({ ok: true, images, ...(boothDesignKeys ? { boothDesignKeys } : {}) });
});

// PATCH /api/config/kiosk-flow — admin mengatur urutan & on/off step kiosk (Fase 4).
// Selalu divalidasi server-side (validateFlowOrder) sebelum disimpan — body dari
// client tidak pernah dipercaya sebagai sudah valid hanya karena UI admin juga
// memvalidasi sebelum submit.
configRouter.patch("/kiosk-flow", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const order = Array.isArray(req.body?.order) ? req.body.order.map(String) : [];
  const enabled = req.body?.enabled && typeof req.body.enabled === "object" ? req.body.enabled : {};

  const result = validateFlowOrder({ order, enabled });
  if (!result.ok) return res.status(400).json({ error: result.error });

  // "single" mode skips the package list and always sells one package, so that package must exist, belong to this tenant and be active.
  const mode: "standard" | "single" = req.body?.mode === "single" ? "single" : "standard";
  let singlePackageId: string | null = null;
  if (mode === "single") {
    const wanted = String(req.body?.singlePackageId ?? "");
    const [pkg] = wanted ? await db.select({ id: packages.id, active: packages.active }).from(packages).where(and(eq(packages.id, wanted), eq(packages.tenantId, tenantId))) : [];
    if (!pkg) return res.status(400).json({ error: "Pilih paket yang akan dijual untuk mode satu harga." });
    if (pkg.active === false) return res.status(400).json({ error: "Paket yang dipilih sedang nonaktif. Aktifkan dulu atau pilih paket lain." });
    singlePackageId = pkg.id;
  }

  const kioskFlow = { order, enabled, mode, singlePackageId };
  await ensureTenantSettingsRow(tenantId);
  await db.update(tenantSettings).set({ kioskFlow, updatedAt: new Date() }).where(eq(tenantSettings.tenantId, tenantId));
  res.json({ ok: true, kioskFlow });
});

configRouter.patch("/gallery-profile", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  // Partial-safe: a field that is not in the request keeps its stored value. (It used to reset every missing field to
  // its default, so a client sending only the brand name silently wiped the logo, contacts and address.)
  const body = (req.body ?? {}) as Record<string, unknown>;
  const text = (key: string, max: number) => String(body[key] ?? "").trim().slice(0, max) || null;
  const values: Partial<typeof tenantSettings.$inferInsert> = { updatedAt: new Date() };
  if (body.brandName !== undefined) values.brandName = String(body.brandName).trim().slice(0, 80) || "STUDIODO";
  if (body.tagline !== undefined) values.tagline = String(body.tagline ?? "").trim().slice(0, 160);
  if (body.logoUrl !== undefined) values.logoUrl = String(body.logoUrl ?? "").trim() || null;
  if (body.contactWhatsapp !== undefined) values.contactWhatsapp = text("contactWhatsapp", 40);
  if (body.socialInstagram !== undefined) values.socialInstagram = text("socialInstagram", 160);
  if (body.socialTiktok !== undefined) values.socialTiktok = text("socialTiktok", 160);
  if (body.socialFacebook !== undefined) values.socialFacebook = text("socialFacebook", 160);
  if (body.websiteUrl !== undefined) values.websiteUrl = text("websiteUrl", 160);
  if (body.socialYoutube !== undefined) values.socialYoutube = text("socialYoutube", 160);
  if (body.hashtag !== undefined) values.hashtag = text("hashtag", 60);
  if (body.address !== undefined) values.address = text("address", 200);
  await ensureTenantSettingsRow(tenantId);
  await db.update(tenantSettings).set(values).where(eq(tenantSettings.tenantId, tenantId));
  res.json({ ok: true, ...values });
});

// Where this tenant must register its webhooks in its own Xendit / DOKU dashboard so paid kiosk sessions are confirmed.
function paymentWebhookUrls(tenantId: string) {
  const publicBase = String(process.env.PUBLIC_BASE_URL ?? "").replace(/\/$/, "");
  const xenditBase = (process.env.XENDIT_CALLBACK_URL || `${publicBase || "https://<alamat-server-anda>"}/api/payment/webhook/xendit`).replace(/\/$/, "");
  return {
    xendit: `${xenditBase}/${tenantId}`,
    doku: `${publicBase || "https://<alamat-server-anda>"}/api/payment/webhook/doku/${tenantId}`,
    dokuQris: `${publicBase || "https://<alamat-server-anda>"}/api/payment/webhook/doku-qris/${tenantId}`,
  };
}

/** Same self-describing prefixes the platform gateways check — the most common setup mistake is pasting the wrong key. */
function xenditKeyProblem(key: string): string | null {
  if (key.startsWith("xnd_public_")) return "Itu Public Key. Gunakan Secret Key Xendit (diawali \"xnd_production_\" atau \"xnd_development_\").";
  if (!/^xnd_(production|development)_/.test(key)) return "Itu bukan Secret Key Xendit (harus diawali \"xnd_production_\" atau \"xnd_development_\").";
  if (key.length < 20 || key.length > 300 || /\s/.test(key)) return "Secret Key Xendit tidak valid (terlalu pendek atau mengandung spasi).";
  return null;
}

// Can STUDIODO's own account take this tenant's kiosk payments right now? Production DOKU (the account that really moves money),
// or the platform Xendit gateway as the fallback. A sandbox DOKU account is not "ready": its payments are simulated and never credit a wallet.
async function platformCollectionReady(): Promise<{ ready: boolean; via: "doku" | "xendit" | null }> {
  const doku = await loadPlatformDoku();
  if (doku?.production) return { ready: true, via: "doku" };
  if (isUsable(await loadGateway("xendit"))) return { ready: true, via: "xendit" };
  return { ready: false, via: null };
}

configRouter.get("/payment", requireAnyAuth, async (req, res) => {
  const [config] = await db
    .select({
      hasSecretKey: tenantSettings.xenditSecretKey,
      hasWebhookToken: tenantSettings.xenditWebhookToken,
      cashPaymentEnabled: tenantSettings.cashPaymentEnabled,
      qrisEnabled: tenantSettings.qrisEnabled,
      paymentProvider: tenantSettings.paymentProvider,
      dokuClientId: tenantSettings.dokuClientId,
      dokuSecretKeyEnc: tenantSettings.dokuSecretKeyEnc,
      dokuEnvironment: tenantSettings.dokuEnvironment,
      dokuQrisMode: tenantSettings.dokuQrisMode,
      dokuMerchantId: tenantSettings.dokuMerchantId,
      dokuTerminalId: tenantSettings.dokuTerminalId,
      dokuPostalCode: tenantSettings.dokuPostalCode,
      dokuSnapPrivateKeyEnc: tenantSettings.dokuSnapPrivateKeyEnc,
    })
    .from(tenantSettings)
    .where(eq(tenantSettings.tenantId, req.tenantId!));
  const [tenant] = await db.select({ qrisSettlement: tenants.qrisSettlement }).from(tenants).where(eq(tenants.id, req.tenantId!));

  const hasSecretKey = Boolean(config?.hasSecretKey);
  const xenditKey = readStoredSecret(config?.hasSecretKey);
  res.json({
    hasSecretKey,
    hasWebhookToken: Boolean(config?.hasWebhookToken),
    // Only a hint of the key, never the key itself: enough to recognise which one is saved.
    xenditKeyTail: xenditKey ? `••••${xenditKey.slice(-4)}` : null,
    xenditMode: xenditKey ? (xenditKey.startsWith("xnd_production_") ? "production" : "sandbox") : null,
    demoMode: process.env.PAYMENT_DEMO_MODE === "true" && !hasSecretKey,
    cashPaymentEnabled: Boolean(config?.cashPaymentEnabled),
    qrisEnabled: config?.qrisEnabled ?? true,
    // When STUDIODO collects the QRIS money itself (platform settlement) the tenant needs no gateway keys of its own.
    qrisSettlement: tenant?.qrisSettlement === "platform" ? "platform" : "direct",
    // What the tenant needs to know to choose "terima lewat STUDIODO": is it available, and on what terms.
    platform: await (async () => {
      const [state, terms] = await Promise.all([platformCollectionReady(), getEffectivePolicy(req.tenantId!)]);
      return {
        ready: state.ready,
        feePercent: terms.policy.feePercent ?? terms.rules.feePercent,
        holdDays: terms.policy.holdDays,
        minWithdrawal: Math.max(terms.policy.minAmount ?? 0, terms.rules.minAmount),
        flatFee: terms.policy.flatFee ?? terms.rules.flatFee,
      };
    })(),
    paymentProvider: config?.paymentProvider === "doku" ? "doku" : "xendit",
    dokuClientId: config?.dokuClientId ?? "",
    hasDokuSecret: Boolean(config?.dokuSecretKeyEnc),
    dokuEnvironment: config?.dokuEnvironment === "production" ? "production" : "sandbox",
    dokuQrisMode: config?.dokuQrisMode === "snap" ? "snap" : "checkout",
    dokuMerchantId: config?.dokuMerchantId ?? "",
    dokuTerminalId: config?.dokuTerminalId ?? "",
    dokuPostalCode: config?.dokuPostalCode ?? "",
    hasDokuSnapKey: Boolean(config?.dokuSnapPrivateKeyEnc),
    webhookUrls: paymentWebhookUrls(req.tenantId!),
  });
});

configRouter.patch("/payment", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const secretKey = text(body.secretKey);
  const webhookToken = text(body.webhookToken);
  const dokuClientId = text(body.dokuClientId);
  const dokuSecretKey = text(body.dokuSecretKey);
  const values: Record<string, unknown> = {};

  if (secretKey) {
    const problem = xenditKeyProblem(secretKey);
    if (problem) return res.status(400).json({ error: problem });
    values.xenditSecretKey = encryptSecret(secretKey);
  }
  if (webhookToken) {
    if (webhookToken.length < 8 || webhookToken.length > 300 || /\s/.test(webhookToken)) return res.status(400).json({ error: "Webhook token tidak valid (minimal 8 karakter, tanpa spasi)." });
    values.xenditWebhookToken = encryptSecret(webhookToken);
  }
  if (body.clearXendit === true) { values.xenditSecretKey = null; values.xenditWebhookToken = null; }

  if (body.paymentProvider === "xendit" || body.paymentProvider === "doku") values.paymentProvider = body.paymentProvider;
  if (dokuClientId) {
    if (dokuClientId.length > 100 || /\s/.test(dokuClientId)) return res.status(400).json({ error: "Client ID DOKU tidak valid (tanpa spasi)." });
    values.dokuClientId = dokuClientId;
  }
  if (dokuSecretKey) {
    if (dokuSecretKey.length < 8 || dokuSecretKey.length > 300 || /\s/.test(dokuSecretKey)) return res.status(400).json({ error: "Secret Key DOKU tidak valid (minimal 8 karakter, tanpa spasi)." });
    values.dokuSecretKeyEnc = encryptSecret(dokuSecretKey);
  }
  if (body.clearDoku === true) { values.dokuClientId = null; values.dokuSecretKeyEnc = null; values.dokuMerchantId = null; values.dokuTerminalId = null; values.dokuSnapPrivateKeyEnc = null; values.dokuQrisMode = "checkout"; }
  if (body.dokuQrisMode === "checkout" || body.dokuQrisMode === "snap") values.dokuQrisMode = body.dokuQrisMode;
  if (typeof body.dokuMerchantId === "string") {
    const v = body.dokuMerchantId.trim();
    if (v.length > 64 || /\s/.test(v)) return res.status(400).json({ error: "Merchant ID (Mall ID) DOKU tidak valid (tanpa spasi)." });
    values.dokuMerchantId = v || null;
  }
  if (typeof body.dokuTerminalId === "string") {
    const v = body.dokuTerminalId.trim();
    if (v && !/^[A-Za-z0-9]{3,16}$/.test(v)) return res.status(400).json({ error: "Terminal ID harus 3-16 huruf/angka, tanpa spasi." });
    values.dokuTerminalId = v || null;
  }
  if (typeof body.dokuPostalCode === "string") {
    const v = body.dokuPostalCode.trim();
    if (v && !/^\d{1,5}$/.test(v)) return res.status(400).json({ error: "Kode pos harus angka (maksimal 5 digit)." });
    values.dokuPostalCode = v || null;
  }
  const dokuSnapPrivateKey = text(body.dokuSnapPrivateKey);
  if (dokuSnapPrivateKey) {
    try {
      const keyObject = crypto.createPrivateKey(dokuSnapPrivateKey);
      if (keyObject.asymmetricKeyType !== "rsa") throw new Error("bukan RSA");
    } catch {
      return res.status(400).json({ error: "Kunci privat tidak valid. Tempel seluruh isi file .pem (diawali -----BEGIN PRIVATE KEY-----)." });
    }
    values.dokuSnapPrivateKeyEnc = encryptSecret(dokuSnapPrivateKey);
  }
  if (body.dokuEnvironment === "sandbox" || body.dokuEnvironment === "production") values.dokuEnvironment = body.dokuEnvironment;
  if (typeof body.qrisEnabled === "boolean") values.qrisEnabled = body.qrisEnabled;
  if (typeof body.cashPaymentEnabled === "boolean") values.cashPaymentEnabled = body.cashPaymentEnabled;

  // Where the kiosk QRIS money lands: 'platform' = STUDIODO's account (default, no gateway account needed; paid out from the balance),
  // 'direct' = the tenant's own Xendit/DOKU. Same rules as the superadmin switch: the balance starts from the moment of the switch,
  // and leaving 'platform' is refused while STUDIODO still owes the tenant money (it would be stranded).
  let settlementChanged = false;
  if (body.qrisSettlement === "platform" || body.qrisSettlement === "direct") {
    const [current] = await db.select({ qrisSettlement: tenants.qrisSettlement }).from(tenants).where(eq(tenants.id, tenantId));
    const target = body.qrisSettlement;
    if (current && current.qrisSettlement !== target) {
      if (target === "platform") {
        if (!(await platformCollectionReady()).ready) return res.status(409).json({ error: "Penerimaan lewat akun STUDIODO belum aktif untuk saat ini. Gunakan akun gateway milikmu, atau hubungi STUDIODO." });
      } else {
        const owed = await unsettledAmount(tenantId);
        if (owed > 0) return res.status(409).json({ error: `Kamu masih punya saldo QRIS Rp ${Math.round(owed).toLocaleString("id-ID")} di STUDIODO (termasuk yang masih ditahan). Tarik dulu semuanya di menu Saldo & Penarikan sebelum pindah ke akun gateway sendiri.` });
      }
      await db.update(tenants).set({ qrisSettlement: target, qrisPlatformSince: target === "platform" ? new Date() : null }).where(eq(tenants.id, tenantId));
      logEvent({
        tenantId, category: "billing", action: "payment_settlement.changed",
        message: target === "platform" ? "Tenant memilih menerima pembayaran QRIS lewat akun STUDIODO." : "Tenant pindah ke akun gateway sendiri untuk pembayaran QRIS.",
        actorType: "tenant_admin",
      });
      settlementChanged = true;
    }
  }

  if (Object.keys(values).length === 0 && settlementChanged) return res.json({ ok: true });
  if (Object.keys(values).length === 0) {
    return res.status(400).json({ error: "Tidak ada perubahan pembayaran yang dikirim." });
  }
  values.updatedAt = new Date();

  await ensureTenantSettingsRow(tenantId);
  await db.update(tenantSettings).set(values).where(eq(tenantSettings.tenantId, tenantId));
  logEvent({
    tenantId, category: "billing", action: "payment_config.updated",
    message: `Pengaturan pembayaran kiosk diubah (${Object.keys(values).filter((k) => k !== "updatedAt").map((k) => k.replace(/Enc$/, "")).join(", ")})`,
    actorType: "tenant_admin",
  });
  res.json({ ok: true });
});


// --- "Kesiapan booth": one plain-language checklist so a tenant sees what is still missing (storage, payment, packages, frames, booths,
// subscription) instead of discovering it from a failed upload or a customer who cannot pay. Read-only; each item says what to do.
type Readiness = { id: string; title: string; status: "ok" | "warn" | "error"; message: string; action?: { label: string; target: string } };

configRouter.get("/readiness", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const [storage, settingsRow, tenantRow, pkgCount, frameCount, overlayCount, keys] = await Promise.all([
    getStorageSettings(tenantId),
    db.select({ xendit: tenantSettings.xenditSecretKey, provider: tenantSettings.paymentProvider, dokuId: tenantSettings.dokuClientId, dokuSecret: tenantSettings.dokuSecretKeyEnc, cash: tenantSettings.cashPaymentEnabled }).from(tenantSettings).where(eq(tenantSettings.tenantId, tenantId)).then((r) => r[0]),
    db.select({ settlement: tenants.qrisSettlement }).from(tenants).where(eq(tenants.id, tenantId)).then((r) => r[0]),
    db.select({ n: sql<number>`count(*)::int` }).from(packages).where(and(eq(packages.tenantId, tenantId), eq(packages.active, true))).then((r) => r[0]?.n ?? 0),
    db.select({ n: sql<number>`count(*)::int` }).from(templates).where(and(eq(templates.tenantId, tenantId), eq(templates.active, true), sql`${templates.category} not in ('__custom', '__stopmotion')`)).then((r) => r[0]?.n ?? 0),
    db.select({ n: sql<number>`count(*)::int` }).from(frameOverlays).where(and(eq(frameOverlays.tenantId, tenantId), eq(frameOverlays.active, true))).then((r) => r[0]?.n ?? 0),
    db.select({ id: kioskKeys.id, label: kioskKeys.label, boundDeviceId: kioskKeys.boundDeviceId, lastUsedAt: kioskKeys.lastUsedAt }).from(kioskKeys).where(and(eq(kioskKeys.tenantId, tenantId), isNull(kioskKeys.revokedAt))),
  ]);
  const checks: Readiness[] = [];

  // 1. Storage
  const r2Complete = Boolean(storage.r2Bucket && storage.r2AccessKeyId && storage.r2SecretAccessKey && storage.r2PublicBaseUrl && (storage.r2Endpoint || storage.r2AccountId));
  if (storage.driver === "r2") {
    checks.push(r2Complete
      ? { id: "storage", title: "Penyimpanan foto", status: "ok", message: "Foto, video, dan frame disimpan di cloud." }
      : { id: "storage", title: "Penyimpanan foto", status: "error", message: "Penyimpanan cloud belum lengkap, jadi frame dan foto belum bisa diunggah. Hubungi STUDIODO, atau lengkapi di Pengaturan → Storage.", action: { label: "Buka pengaturan storage", target: "section:control" } });
  } else if (storage.driver === "gdrive") {
    checks.push(storage.gdriveFolderId && storage.gdriveServiceAccountJson
      ? { id: "storage", title: "Penyimpanan foto", status: "ok", message: "Foto disimpan di Google Drive kamu." }
      : { id: "storage", title: "Penyimpanan foto", status: "error", message: "Google Drive belum lengkap (folder atau akun layanan kosong).", action: { label: "Buka pengaturan storage", target: "section:control" } });
  } else {
    checks.push(process.env.VERCEL
      ? { id: "storage", title: "Penyimpanan foto", status: "error", message: "Server ini tidak punya tempat simpan lokal, jadi unggahan akan gagal. Hubungi STUDIODO untuk mengaktifkan penyimpanan cloud." }
      : { id: "storage", title: "Penyimpanan foto", status: "warn", message: "Foto hanya disimpan di komputer server. Aktifkan penyimpanan cloud supaya aman dan bisa dibuka dari mana saja." });
  }

  // 2. Payment
  if (tenantRow?.settlement === "platform") {
    const doku = await loadPlatformDoku();
    const ready = Boolean(doku?.production) || isUsable(await loadGateway("xendit"));
    checks.push(ready
      ? { id: "payment", title: "Pembayaran QRIS", status: "ok", message: "QRIS diterima lewat akun STUDIODO. Hasilnya menjadi saldo kamu di Finance → Saldo & Penarikan." }
      : { id: "payment", title: "Pembayaran QRIS", status: "error", message: "Akun pembayaran STUDIODO belum aktif, jadi QRIS belum bisa dipakai. Hubungi STUDIODO." });
  } else {
    const xenditOk = Boolean(settingsRow?.xendit);
    const dokuOk = Boolean(settingsRow?.dokuId && settingsRow?.dokuSecret);
    const configured = settingsRow?.provider === "doku" ? dokuOk : xenditOk;
    checks.push(configured
      ? { id: "payment", title: "Pembayaran QRIS", status: "ok", message: `QRIS memakai akun ${settingsRow?.provider === "doku" ? "DOKU" : "Xendit"} milikmu.` }
      : { id: "payment", title: "Pembayaran QRIS", status: settingsRow?.cash ? "warn" : "error", message: "QRIS belum diatur. Pilih \"Akun STUDIODO\" (tanpa perlu akun gateway) atau isi akun gateway kamu sendiri.", action: { label: "Atur pembayaran", target: "finance:gateway" } });
  }

  // 3. Packages
  checks.push(pkgCount > 0
    ? { id: "packages", title: "Paket foto", status: "ok", message: `${pkgCount} paket aktif dijual di kiosk.` }
    : { id: "packages", title: "Paket foto", status: "error", message: "Belum ada paket aktif. Customer tidak punya yang bisa dibeli.", action: { label: "Buat paket", target: "finance:packages" } });

  // 4. Frames
  const frames = frameCount + overlayCount;
  checks.push(frames > 0
    ? { id: "frames", title: "Frame", status: "ok", message: `${frames} frame aktif untuk dipilih customer.` }
    : { id: "frames", title: "Frame", status: "error", message: "Belum ada frame aktif. Customer tidak bisa memilih frame.", action: { label: "Kelola frame", target: "href:/admin/frames" } });

  // 5. Booths
  const online = keys.filter((k) => k.lastUsedAt && Date.now() - k.lastUsedAt.getTime() < 15 * 60_000).length;
  if (keys.length === 0) checks.push({ id: "booths", title: "Booth", status: "error", message: "Belum ada booth. Buat kiosk key lalu pasang ke komputer booth.", action: { label: "Buat kiosk key", target: "kiosk:keys" } });
  else if (!keys.some((k) => k.boundDeviceId)) checks.push({ id: "booths", title: "Booth", status: "warn", message: `${keys.length} key sudah dibuat, tapi belum ada yang dipasang di komputer booth. Buka aplikasi kiosk lalu masukkan key.`, action: { label: "Lihat kiosk key", target: "kiosk:keys" } });
  else checks.push({ id: "booths", title: "Booth", status: online > 0 ? "ok" : "warn", message: online > 0 ? `${online} dari ${keys.length} booth sedang online.` : `${keys.length} booth terdaftar, tapi belum ada yang online. Pastikan aplikasi kiosk menyala dan terhubung internet.`, action: online > 0 ? undefined : { label: "Lihat booth", target: "kiosk:keys" } });

  // 6. Subscription
  if (keys.length > 0) {
    const locks = await Promise.all(keys.slice(0, 25).map((k) => getKeyLock(k.id).catch(() => ({ locked: false }))));
    const locked = locks.filter((l) => l.locked).length;
    checks.push(locked === 0
      ? { id: "license", title: "Langganan", status: "ok", message: "Semua booth berlangganan aktif." }
      : { id: "license", title: "Langganan", status: "error", message: `${locked} booth terkunci karena belum berlangganan atau masa berlakunya habis. Kiosknya tidak bisa dipakai customer.`, action: { label: "Lihat booth", target: "kiosk:keys" } });
  }

  res.json({ checks, ready: checks.every((c) => c.status !== "error"), done: checks.filter((c) => c.status === "ok").length, total: checks.length });
});

// POST /api/config/payment/test { provider?: 'xendit' | 'doku' } — checks the SAVED credentials against the gateway so a
// wrong key is caught in the dashboard instead of at the first customer.
configRouter.post("/payment/test", requireAdminAuth, async (req, res) => {
  const [config] = await db
    .select({ xenditKey: tenantSettings.xenditSecretKey, clientId: tenantSettings.dokuClientId, dokuSecretEnc: tenantSettings.dokuSecretKeyEnc, dokuEnv: tenantSettings.dokuEnvironment, provider: tenantSettings.paymentProvider, qrisMode: tenantSettings.dokuQrisMode, merchantId: tenantSettings.dokuMerchantId, terminalId: tenantSettings.dokuTerminalId, postalCode: tenantSettings.dokuPostalCode, snapKeyEnc: tenantSettings.dokuSnapPrivateKeyEnc })
    .from(tenantSettings).where(eq(tenantSettings.tenantId, req.tenantId!));
  const provider = req.body?.provider === "doku" ? "doku" : req.body?.provider === "xendit" ? "xendit" : config?.provider === "doku" ? "doku" : "xendit";

  if (provider === "doku") {
    const secret = readStoredSecret(config?.dokuSecretEnc);
    if (!config?.clientId || !secret) return res.status(400).json({ ok: false, error: "Client ID dan Secret Key DOKU belum disimpan.", message: "Client ID dan Secret Key DOKU belum disimpan." });
    const cfg: DokuCfg = { clientId: config.clientId, secretKey: secret, production: config.dokuEnv === "production" };
    if (config.qrisMode === "snap") {
      // Creates a real (unpaid, 5 minute) dynamic QRIS for Rp 1.000 — the only way to prove Merchant ID, Terminal ID and the RSA key all work.
      const privateKeyPem = readStoredSecret(config.snapKeyEnc);
      if (!config.merchantId || !config.terminalId || !privateKeyPem) return res.status(400).json({ ok: false, error: "Lengkapi Merchant ID, Terminal ID, dan kunci privat lalu klik Simpan QRIS langsung, baru tes.", message: "Lengkapi Merchant ID, Terminal ID, dan kunci privat lalu klik Simpan QRIS langsung, baru tes." });
      try {
        cfg.snap = { merchantId: config.merchantId, terminalId: config.terminalId, postalCode: config.postalCode || "10110", privateKeyPem };
        const qr = await createDokuQris(cfg, { partnerReferenceNo: `test-${Date.now().toString(36)}`, amount: 1000, validityMinutes: 5 });
        return res.json({ ok: true, message: `QRIS langsung berhasil dibuat (referensi DOKU ${qr.referenceNo || "-"}). Belum ada pembayaran yang terjadi.` });
      } catch (error) {
        return res.json({ ok: false, message: error instanceof Error ? error.message : "Gagal membuat QRIS" });
      }
    }
    return res.json(await testDoku(cfg));
  }
  const key = readStoredSecret(config?.xenditKey);
  if (!key) return res.status(400).json({ ok: false, error: "Secret Key Xendit belum disimpan.", message: "Secret Key Xendit belum disimpan." });
  res.json(await testXenditQris(key));
});

configRouter.patch("/cash-payment", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const cashPaymentEnabled = Boolean(req.body.enabled);
  await ensureTenantSettingsRow(tenantId);
  await db.update(tenantSettings).set({ cashPaymentEnabled, updatedAt: new Date() }).where(eq(tenantSettings.tenantId, tenantId));
  res.json({ enabled: cashPaymentEnabled });
});

configRouter.get("/printing", requireAnyAuth, async (req, res) => {
  const [config] = await db.select({
    enabled: tenantSettings.additionalPrintEnabled,
    label: tenantSettings.additionalPrintLabel,
    price: tenantSettings.additionalPrintPrice,
    max: tenantSettings.additionalPrintMax,
  }).from(tenantSettings).where(eq(tenantSettings.tenantId, req.tenantId!));
  const base = {
    enabled: config?.enabled ?? true,
    label: config?.label ?? "Tambah print 4R",
    price: Number(config?.price ?? 15000),
    max: config?.max ?? 5,
  };
  // An event may sell extra prints at its own price: the session's event if it names one, else the one live on this booth.
  const sessionId = typeof req.query.sessionId === "string" && /^[0-9a-f-]{36}$/i.test(req.query.sessionId) ? req.query.sessionId : null;
  const [own] = sessionId
    ? await db.select({ extraPrintPrice: events.extraPrintPrice, extraPrintMax: events.extraPrintMax }).from(sessions).innerJoin(events, eq(events.id, sessions.eventId)).where(and(eq(sessions.id, sessionId), eq(sessions.tenantId, req.tenantId!)))
    : [];
  const event = own ?? (req.kioskKeyId ? await resolveActiveEvent(req.tenantId!, req.kioskKeyId) : null);
  res.json(eventPrintConfig(base, event));
});

configRouter.patch("/printing", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const enabled = Boolean(req.body.enabled);
  const label = String(req.body.label ?? "Tambah print 4R").trim().slice(0, 80) || "Tambah print 4R";
  const price = Math.max(0, Math.round(Number(req.body.price) || 0));
  const max = Math.max(1, Math.min(20, Math.round(Number(req.body.max) || 5)));
  const values = { additionalPrintEnabled: enabled, additionalPrintLabel: label, additionalPrintPrice: price.toFixed(2), additionalPrintMax: max, updatedAt: new Date() };
  await ensureTenantSettingsRow(tenantId);
  await db.update(tenantSettings).set(values).where(eq(tenantSettings.tenantId, tenantId));
  res.json({ enabled, label, price, max });
});

// GET /api/config/storage — admin: status kredensial penyimpanan (foto/video), tanpa membocorkan secret
configRouter.get("/storage", requireAdminAuth, async (req, res) => {
  const [config] = await db.select().from(tenantSettings).where(eq(tenantSettings.tenantId, req.tenantId!));
  res.json({
    driver: config?.storageDriver ?? "local",
    r2: {
      hasCredentials: Boolean(config?.r2AccessKeyId && config?.r2SecretAccessKey),
      accountId: config?.r2AccountId ?? "",
      endpoint: config?.r2Endpoint ?? "",
      bucket: config?.r2Bucket ?? "",
      publicBaseUrl: config?.r2PublicBaseUrl ?? "",
      prefix: config?.r2Prefix ?? "",
    },
    gdrive: {
      hasCredentials: Boolean(config?.gdriveServiceAccountJson),
      folderId: config?.gdriveFolderId ?? "",
    },
  });
});

// PATCH /api/config/storage — admin: atur driver penyimpanan + kredensial R2/Google Drive
// Field kosong/undefined dibiarkan (tidak menimpa yang sudah tersimpan), supaya admin bisa
// ganti satu field tanpa harus mengisi ulang semua kredensial setiap kali.
configRouter.patch("/storage", requireAdminAuth, async (req, res) => {
  const tenantId = req.tenantId!;
  const body = req.body as Record<string, unknown>;
  const values: Record<string, unknown> = { updatedAt: new Date() };

  if (body.driver !== undefined) {
    const driver = String(body.driver);
    if (!["local", "r2", "gdrive"].includes(driver)) return res.status(400).json({ error: "Driver storage tidak valid" });
    values.storageDriver = driver;
  }
  const stringField = (key: string, column: string) => {
    if (body[key] !== undefined) values[column] = String(body[key]).trim() || null;
  };
  stringField("r2AccountId", "r2AccountId");
  stringField("r2Endpoint", "r2Endpoint");
  stringField("r2Bucket", "r2Bucket");
  stringField("r2AccessKeyId", "r2AccessKeyId");
  stringField("r2SecretAccessKey", "r2SecretAccessKey");
  stringField("r2PublicBaseUrl", "r2PublicBaseUrl");
  stringField("r2Prefix", "r2Prefix");
  stringField("gdriveServiceAccountJson", "gdriveServiceAccountJson");
  stringField("gdriveFolderId", "gdriveFolderId");

  if (typeof values.gdriveServiceAccountJson === "string") {
    try {
      JSON.parse(values.gdriveServiceAccountJson);
    } catch {
      return res.status(400).json({ error: "Service account JSON Google Drive tidak valid" });
    }
  }

  await ensureTenantSettingsRow(tenantId);
  await db.update(tenantSettings).set(values).where(eq(tenantSettings.tenantId, tenantId));

  resetStorageSettingsCache(tenantId);
  resetR2Client(tenantId);
  resetDriveClient(tenantId);
  res.json({ ok: true });
});
