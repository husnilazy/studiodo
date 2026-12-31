import { getKioskKey } from "./apiConfig";
import { eventOverlay, type EventSettings } from "./eventSettings";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api, getAdminToken, isViewOnlyAdmin, type KioskActiveEvent } from "./api";
import { clearFramesCache, prefetchFrames } from "./framesCache";
import { DEFAULT_KIOSK_FLOW, type KioskFlowConfig } from "./kioskFlow";
import { LEGACY_ACCENTS, LEGACY_PALETTES, THEME_PRESETS, type ThemeMode } from "./themePresets";
import { FONT_PAIRINGS, type FontPairingKey } from "./fontPairings";
import type { CaptureLayoutId, IdleLayoutId, KioskStyleId, PackageLayoutId } from "./kioskStyles";

import { buildThemeCss, fontFamilyOf, sanitizeBrandTheme, sanitizeCustomFonts, sanitizeScreenBackgrounds, type BrandTheme, type CustomFont, type ScreenBackgrounds } from "../../../server/lib/kioskTheme";

import { sanitizeCaptureDesign, sanitizeIdleDesign, sanitizePackagesDesign, sanitizePaymentDesign, sanitizeResultDesign, sanitizeFrameDesign, sanitizeEditDesign, sanitizeOrientationDesign, sanitizeTutorialDesign, type ScreenDesign } from "../../../server/lib/screenDesign";

export type CaptureVibe = "Electric" | "Cotton Candy" | "Ocean" | "Sunset" | "Mono";
export type CameraMode = "webcam" | "tether";
/** off = one camera (legacy path). alternate = photo 1 from the main camera, photo 2 from angle 2, and so on. dual = every shutter press takes both. */
export type MultiCameraMode = "off" | "alternate" | "dual";
/**
 * An extra camera beyond the main one (which stays in cameraMode/tetherBridgeUrl so single-camera configs are unchanged).
 * Only the first enabled entry is used as "Sudut 2" for now.
 */
export interface ExtraCamera {
  id: string;
  name: string;
  kind: CameraMode;
  /** webcam: MediaDeviceInfo.deviceId */
  deviceId?: string;
  /** tether: bridge URL (must differ from the main camera's). */
  bridgeUrl?: string;
  enabled: boolean;
}
export type ButtonStyle = "rounded" | "pill" | "square";
export type ButtonSize = "small" | "medium" | "large";
export type KioskDensity = "comfortable" | "compact";
export type SessionLayout = "immersive" | "split" | "centered" | "gallery";
export type KioskPageKey = "idle" | "packages" | "orientation" | "payment" | "capture" | "preview" | "frame" | "result";
export type KioskBackgroundStyle = "ambient" | "solid" | "cover";
export type StripLayout =
  | "classic-vertical"
  | "classic-3cut"
  | "grid-2x2"
  | "grid-2x3"
  | "wide-filmstrip"
  | "polaroid"
  | "4r";
export type StripVisualTemplate =
  | "solid"
  | "gradient"
  | "pastel-pop"
  | "sunset"
  | "neon-glow"
  | "film-noir"
  | "retro-cream"
  | "confetti"
  | "mint-fresh"
  | "bubblegum";

export interface BoothConfig {
  brandName: string;
  tagline: string;
  logoUrl: string | null;
  contactWhatsapp: string;
  socialInstagram: string;
  socialTiktok: string;
  socialFacebook: string;
  websiteUrl: string;
  socialYoutube: string;
  /** Shown on the customer's result page, e.g. "#studiodo". */
  hashtag: string;
  address: string;
  logoScale: number;
  accentColor: string;
  backgroundColor: string;
  surfaceColor: string;
  textColor: string;
  mutedTextColor: string;
  fontFamily: string;
  themeMode: ThemeMode;
  fontPairing: FontPairingKey;
  eventEnabled: boolean;
  eventName: string;
  eventDescription: string;
  eventImageUrl: string | null;
  eventStartAt: string;
  eventEndAt: string;
  eventFreeEntry: boolean;
  eventVoucherOnly: boolean;
  eventId: string;
  /** Paid event: its one price per session (0 = the booth's own packages). */
  eventEntryPrice: number;
  /** Payment methods the live event switched off (absent = offered as usual). */
  payments: { qris?: boolean; voucher?: boolean; cash?: boolean };
  eventTimerEnabled: boolean;
  eventSessionTimerMinutes: number;
  eventMaxPhotosPerSession: number;
  eventHasGif: boolean;
  eventHasVideo: boolean;
  /** This booth only runs events (set on the server) and none is live right now: the kiosk shows "belum ada event" and starts nothing. */
  eventRequired: boolean;
  /** The live event brings its own frames: the picker lists only those (set by the server). */
  eventFramesOnly: boolean;
  /** Whole-look style (Default / Minimalis / Sinematik / Ceria), see lib/kioskStyles.ts. */
  kioskStyle: KioskStyleId;
  /** "auto" = the layout that belongs to the style. */
  idleLayout: IdleLayoutId;
  packageLayout: PackageLayoutId;
  captureLayout: CaptureLayoutId;
  /** Step indicator at the top of the flow screens; "auto" follows the style. */
  stepBar: "auto" | "show" | "hide";
  buttonStyle: ButtonStyle;
  buttonSize: ButtonSize;
  /** Whole-kiosk text/element scale in percent (90–130); 100 = the automatic screen-based size. */
  uiScale: number;
  kioskDensity: KioskDensity;
  sessionLayout: SessionLayout;
  backgroundStyle: KioskBackgroundStyle;
  backgroundGradientEnabled: boolean;
  backgroundGradientStart: string;
  backgroundGradientEnd: string;
  animationsEnabled: boolean;
  keyboardScale: number;
  promoText: string;
  idleStartText: string;
  idleHeadline: string;
  idleSubheadline: string;
  idleShowHeadline: boolean;
  idleShowSubheadline: boolean;
  packageHeadline: string;
  orientationHeadline: string;
  paymentHeadline: string;
  captureHeadline: string;
  previewHeadline: string;
  frameHeadline: string;
  resultHeadline: string;
  idleCoverUrl: string | null;
  idleCoverType: "image" | "video";
  /** Looping muted video shown in place of the logo image on the idle screen (animated logo / branding clip). */
  idleLogoVideoUrl: string | null;
  idleBannerUrl: string | null;
  idleBannerEnabled: boolean;
  enabledPages: Record<KioskPageKey, boolean>;
  features: {
    tutorialEnabled: boolean;
    packageExtras: boolean;
    orientationChoice: boolean;
    qrisPayment: boolean;
    voucherPayment: boolean;
    frameChoice: boolean;
    filters: boolean;
    retake: boolean;
    advancedPhotoEditor: boolean;
    stickers: boolean;
    customerForm: boolean;
    /** Pop-up asked before the result screen: may the photos be posted on the booth's social media? Off by default. */
    socialConsentPopup: boolean;
    shareQr: boolean;
    download: boolean;
    print: boolean;
    mediaRecording: boolean;
    /** The brand logo / name above the download QR on the result screen. */
    resultBrand: boolean;
  };
  /** Own button paints, shapes, cards and fonts on top of the style; empty = follow the style (see server/lib/kioskTheme.ts). */
  brandTheme: BrandTheme;
  customFonts: CustomFont[];
  /** Per-screen backgrounds ("all" = every screen without its own). */
  screenBackgrounds: ScreenBackgrounds;
  /** The tenant's own photo session layout (UI Builder); null or disabled = the style's layout. */
  captureDesign: ScreenDesign | null;
  /** The same for the start screen, the package picker and the payment screen. */
  idleDesign: ScreenDesign | null;
  packagesDesign: ScreenDesign | null;
  paymentDesign: ScreenDesign | null;
  resultDesign: ScreenDesign | null;
  frameDesign: ScreenDesign | null;
  editDesign: ScreenDesign | null;
  orientationDesign: ScreenDesign | null;
  tutorialDesign: ScreenDesign | null;
  captureVibe: CaptureVibe;
  countdownSeconds: number;
  beepEnabled: boolean;
  /** Spoken guidance for guests ("Ready? tiga, dua, satu…"). */
  voiceGuide: boolean;
  // When on, the kiosk fires each shot's countdown itself (a short pause
  // after the previous photo, then it counts down again) instead of waiting
  // for the customer to tap the shutter for every single photo.
  autoCaptureEnabled: boolean;
  sessionTimerMinutes: number;
  cameraMode: CameraMode;
  tetherBridgeUrl: string;
  /** Camera settings saved from Admin > Kamera ({ iso: "400", shutterspeed: "1/125", ... }), pushed back to the camera when a session's live view starts. Device-local: depends on this PC's camera. */
  cameraPreset: Record<string, string>;
  /** Name shown for the main camera when multi-camera is on (photo angle label). */
  mainCameraName: string;
  /** Webcam deviceId of the main camera; empty = the browser default (the old behaviour). */
  mainCameraDeviceId: string;
  multiCameraMode: MultiCameraMode;
  extraCameras: ExtraCamera[];
  qrisEnabled: boolean;
  stripLayout: StripLayout;
  stripTemplate: StripVisualTemplate;
  outputPresetEnabled: boolean;
  /** Frame (a template saved in the "stop motion" category) used for the stop-motion video; null = plain photo. */
  stopMotionTemplateId: string | null;
  /** How long each photo stays on screen in the stop-motion video. */
  stopMotionSecondsPerPhoto: number;
  maxPhotosPerSession: number;
  autoPrintEnabled: boolean;
  printCopies: number;
  printerName: string | null;
  /** Physical sheet size sent to the printer driver. The strip is always rendered for it, so it must match the paper loaded. */
  printPaperSize: "2r" | "3r" | "4r" | "5r" | "6r" | "a4";
  /** cover = fill the sheet (edges may be cropped); contain = whole image visible with white edges. */
  printFit: "cover" | "contain";
  /** White margin around the print, in mm (0 = borderless). */
  printMarginMm: number;
  /** Print the strip twice side by side on one sheet (2x6 strips on 4R paper, cut in half). */
  printTwoUp: boolean;
  /** Crew PIN (digits) asked before the on-site operator console opens from the kiosk. Empty = no PIN. Device-local. */
  operatorPin: string;
  /** Which screen corner the hidden crew taps are counted in. */
  operatorEntryCorner: "bl" | "br" | "tl" | "tr";
  operatorEntryTaps: 3 | 5;
  offlineModeEnabled: boolean;
  kioskFlow: KioskFlowConfig;
}

const DEFAULT_CONFIG: BoothConfig = {
  brandName: "STUDIODO",
  tagline: "Abadikan momen, bagikan senyum.",
  logoUrl: null,
  contactWhatsapp: "",
  socialInstagram: "",
  socialTiktok: "",
  socialFacebook: "",
  websiteUrl: "",
  socialYoutube: "",
  hashtag: "",
  address: "",
  logoScale: 100,
  accentColor: THEME_PRESETS.light.accentColor,
  backgroundColor: THEME_PRESETS.light.backgroundColor,
  surfaceColor: THEME_PRESETS.light.surfaceColor,
  textColor: THEME_PRESETS.light.textColor,
  mutedTextColor: THEME_PRESETS.light.mutedTextColor,
  fontFamily: "Sora",
  themeMode: "light",
  fontPairing: "studiodo",
  eventEnabled: false,
  eventName: "Event Spesial",
  eventDescription: "Acara khusus studio hari ini.",
  eventImageUrl: null,
  eventStartAt: "",
  eventEndAt: "",
  eventFreeEntry: true,
  eventVoucherOnly: false,
  eventId: "",
  eventEntryPrice: 0,
  payments: {},
  eventTimerEnabled: true,
  eventSessionTimerMinutes: 5,
  eventMaxPhotosPerSession: 0,
  eventHasGif: false,
  eventHasVideo: true,
  eventRequired: false,
  eventFramesOnly: false,
  kioskStyle: "default",
  idleLayout: "auto",
  packageLayout: "auto",
  captureLayout: "auto",
  stepBar: "auto",
  buttonStyle: "rounded",
  buttonSize: "medium",
  uiScale: 100,
  kioskDensity: "comfortable",
  sessionLayout: "immersive",
  backgroundStyle: "ambient",
  backgroundGradientEnabled: true,
  backgroundGradientStart: THEME_PRESETS.light.backgroundGradientStart,
  backgroundGradientEnd: THEME_PRESETS.light.backgroundGradientEnd,
  animationsEnabled: true,
  keyboardScale: 100,
  promoText: "",
  idleStartText: "Sentuh untuk mulai",
  idleHeadline: "STUDIODO",
  idleSubheadline: "",
  idleShowHeadline: true,
  idleShowSubheadline: true,
  packageHeadline: "Pilih Paket",
  orientationHeadline: "Tampilan Kamera",
  paymentHeadline: "Pembayaran",
  captureHeadline: "Sesi Foto",
  previewHeadline: "Edit Foto",
  frameHeadline: "Pilih Frame",
  resultHeadline: "Hasil Foto",
  idleCoverUrl: null,
  idleCoverType: "image",
  idleLogoVideoUrl: null,
  idleBannerUrl: null,
  idleBannerEnabled: true,
  enabledPages: {
    idle: true,
    packages: true,
    orientation: true,
    payment: true,
    capture: true,
    preview: true,
    frame: true,
    result: true,
  },
  features: {
    tutorialEnabled: false,
    packageExtras: true,
    orientationChoice: true,
    qrisPayment: true,
    voucherPayment: true,
    frameChoice: true,
    filters: true,
    retake: true,
    advancedPhotoEditor: true,
    stickers: true,
    customerForm: true,
    socialConsentPopup: false,
    shareQr: true,
    download: true,
    print: true,
    mediaRecording: true,
    resultBrand: true,
  },
  brandTheme: {},
  customFonts: [],
  screenBackgrounds: {},
  captureDesign: null,
  idleDesign: null,
  packagesDesign: null,
  paymentDesign: null,
  resultDesign: null,
  frameDesign: null,
  editDesign: null,
  orientationDesign: null,
  tutorialDesign: null,
  captureVibe: "Electric",
  countdownSeconds: 3,
  beepEnabled: true,
  voiceGuide: false,
  autoCaptureEnabled: false,
  sessionTimerMinutes: 7,
  cameraMode: "webcam",
  tetherBridgeUrl: "http://127.0.0.1:5510",
  cameraPreset: {},
  mainCameraName: "Kamera utama",
  mainCameraDeviceId: "",
  multiCameraMode: "off",
  extraCameras: [],
  qrisEnabled: true,
  stripLayout: "classic-vertical",
  stripTemplate: "solid",
  outputPresetEnabled: true,
  stopMotionTemplateId: null,
  stopMotionSecondsPerPhoto: 0.9,
  maxPhotosPerSession: 10,
  autoPrintEnabled: true,
  printCopies: 1,
  printerName: null,
  printPaperSize: "4r",
  printFit: "cover",
  printMarginMm: 0,
  printTwoUp: false,
  operatorPin: "",
  operatorEntryCorner: "bl",
  operatorEntryTaps: 5,
  offlineModeEnabled: true,
  kioskFlow: DEFAULT_KIOSK_FLOW,
};

interface BoothConfigStore {
  config: BoothConfig;
  update: (patch: Partial<BoothConfig>) => void;
  reset: () => void;
}

/** Upgrades a theme that was never customized (still the pre-redesign clay palette) to the website look. */
function upgradeLegacyTheme(config: Partial<BoothConfig> | undefined): Partial<BoothConfig> | undefined {
  if (!config) return config;
  const next: Partial<BoothConfig> = { ...config };
  const same = (a?: string, b?: string) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
  const untouchedPalette = LEGACY_PALETTES.some((p) => same(p.backgroundColor, config.backgroundColor) && same(p.surfaceColor, config.surfaceColor) && same(p.textColor, config.textColor));
  if (untouchedPalette) Object.assign(next, THEME_PRESETS.light, { themeMode: "light" as ThemeMode });
  if (config.accentColor && LEGACY_ACCENTS.includes(config.accentColor.toUpperCase())) next.accentColor = THEME_PRESETS.light.accentColor;
  if ((config.fontPairing as string | undefined) === "classic" || !config.fontPairing) next.fontPairing = "studiodo";
  if (config.tagline === "Capture the moment, cinematically.") next.tagline = DEFAULT_CONFIG.tagline;
  if (config.idleSubheadline === "Capture the moment, cinematically.") next.idleSubheadline = DEFAULT_CONFIG.idleSubheadline;
  if (config.orientationHeadline === "Pilih Orientasi") next.orientationHeadline = DEFAULT_CONFIG.orientationHeadline;
  return next;
}

// Wordy default copy from earlier versions. A tenant who never edited it gets the short, informative text instead;
// anything they wrote themselves is untouched.
const OLD_COPY: Partial<Record<keyof BoothConfig, string[]>> = {
  idleSubheadline: ["Abadikan momen, bagikan senyum."],
  captureHeadline: ["Siap untuk momenmu?"],
  previewHeadline: ["Momenmu, siap diedit.", "Percantik fotomu"],
  resultHeadline: ["Hasil fotomu sudah siap.", "Cantik! Hasilmu sudah jadi."],
  promoText: ["Promo hari ini: cetak 2x, gratis 1x!"],
  idleStartText: ["Sentuh layar untuk mulai"],
};

function mergeConfig(config?: Partial<BoothConfig>): BoothConfig {
  if (config) {
    config = { ...config };
    for (const [key, olds] of Object.entries(OLD_COPY) as [keyof BoothConfig, string[]][]) {
      if (olds.includes(String(config[key] ?? ""))) (config as Record<string, unknown>)[key] = DEFAULT_CONFIG[key];
    }
  }
  const fonts = sanitizeCustomFonts(config?.customFonts ?? []);
  const tetherBridgeUrl = config?.tetherBridgeUrl?.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1):5513\/?$/, "$1$2:5510") ?? DEFAULT_CONFIG.tetherBridgeUrl;
  return {
    ...DEFAULT_CONFIG,
    ...config,
    tetherBridgeUrl,
    brandTheme: sanitizeBrandTheme(config?.brandTheme),
    customFonts: fonts.ok ? fonts.fonts : [],
    screenBackgrounds: sanitizeScreenBackgrounds(config?.screenBackgrounds),
    captureDesign: sanitizeCaptureDesign(config?.captureDesign),
    idleDesign: sanitizeIdleDesign(config?.idleDesign),
    packagesDesign: sanitizePackagesDesign(config?.packagesDesign),
    paymentDesign: sanitizePaymentDesign(config?.paymentDesign),
    resultDesign: sanitizeResultDesign(config?.resultDesign),
    frameDesign: sanitizeFrameDesign(config?.frameDesign),
    editDesign: sanitizeEditDesign(config?.editDesign),
    orientationDesign: sanitizeOrientationDesign(config?.orientationDesign),
    tutorialDesign: sanitizeTutorialDesign(config?.tutorialDesign),
    // Older saved configs have no multi-camera fields: stay on the single-camera path.
    extraCameras: Array.isArray(config?.extraCameras) ? config.extraCameras.filter((c) => c && typeof c.id === "string") : [],
    multiCameraMode: config?.multiCameraMode === "alternate" || config?.multiCameraMode === "dual" ? config.multiCameraMode : "off",
    enabledPages: { ...DEFAULT_CONFIG.enabledPages, ...(config?.enabledPages ?? {}) },
    features: { ...DEFAULT_CONFIG.features, ...(config?.features ?? {}) },
    // Server sends `null` (not just "missing") for tenants that never configured
    // this — a plain spread would let that null clobber the default, so fall back
    // explicitly. Also guards against a malformed/partial order (wrong length) by
    // discarding it wholesale rather than mixing it with defaults, which could
    // silently produce an invalid order the validator would never have allowed.
    kioskFlow: config?.kioskFlow && Array.isArray(config.kioskFlow.order) && config.kioskFlow.order.length === DEFAULT_KIOSK_FLOW.order.length
      ? { order: config.kioskFlow.order, enabled: { ...DEFAULT_KIOSK_FLOW.enabled, ...(config.kioskFlow.enabled ?? {}) }, mode: config.kioskFlow.mode === "single" ? "single" as const : "standard" as const, singlePackageId: config.kioskFlow.singlePackageId ?? null }
      : DEFAULT_KIOSK_FLOW,
  };
}

export const useBoothConfig = create<BoothConfigStore>()(
  persist(
    (set) => ({
      config: DEFAULT_CONFIG,
      update: (patch) => set((s) => ({ config: mergeConfig({ ...s.config, ...patch }) })),
      reset: () => set({ config: DEFAULT_CONFIG }),
    }),
    {
      name: "studiodo-booth-config",
      version: 2,
      // v2 = website redesign. Only a stored pre-v2 theme is upgraded; v2+ configs are the tenant's own choices.
      migrate: (persisted) => {
        const p = (persisted ?? {}) as Partial<BoothConfigStore>;
        return { ...p, config: mergeConfig(upgradeLegacyTheme(p.config)) } as BoothConfigStore;
      },
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as Partial<BoothConfigStore>),
        config: mergeConfig((persisted as Partial<BoothConfigStore>)?.config),
      }),
    }
  )
);

// Offline mode used to be off by default, so an internet outage left a booth showing "Gagal membuat sesi". Existing installs got
// that stored `false` without ever choosing it: switch it on once (the tenant can still turn it off again; paid offline sessions
// are protected by the crew PIN, see Pembayaran.tsx).
try {
  if (typeof localStorage !== "undefined" && !localStorage.getItem("studiodo-offline-default-v1")) {
    localStorage.setItem("studiodo-offline-default-v1", "1");
    if (!useBoothConfig.getState().config.offlineModeEnabled) useBoothConfig.getState().update({ offlineModeEnabled: true });
  }
} catch { /* storage unavailable: keep whatever is configured */ }

// Settings that belong to ONE physical booth, not to the tenant: another kiosk of the same tenant may have a different
// camera or printer, so these stay in this PC's localStorage and are never uploaded or overwritten.
const DEVICE_LOCAL_KEYS: (keyof BoothConfig)[] = ["cameraMode", "tetherBridgeUrl", "cameraPreset", "mainCameraName", "mainCameraDeviceId", "multiCameraMode", "extraCameras", "printerName", "printPaperSize", "printFit", "printMarginMm", "printTwoUp", "operatorPin", "operatorEntryCorner", "operatorEntryTaps", "offlineModeEnabled", "kioskFlow"];
// Profile columns the server has always stored (set from "Profil Gallery"); applied first, the design config on top.
const PROFILE_KEYS = ["brandName", "tagline", "logoUrl", "contactWhatsapp", "socialInstagram", "socialTiktok", "socialFacebook", "socialYoutube", "hashtag", "websiteUrl", "address"] as const;

// True while WE are writing server data into the store, so that write is not mistaken for an admin edit and pushed back.
let applyingRemote = false;
// Where design changes made on this computer are saved. A computer with a booth key keeps them to that booth unless told otherwise.
export type DesignScope = "booth" | "all";
const DESIGN_SCOPE_STORE = "studiodo-design-scope";
export function getDesignScope(): DesignScope {
  if (!getKioskKey()) return "all";
  try { return localStorage.getItem(DESIGN_SCOPE_STORE) === "all" ? "all" : "booth"; } catch { return "booth"; }
}
/** Switches what is being edited and loads that design. */
export async function setDesignScope(scope: DesignScope): Promise<void> {
  if (pushTimer) await pushConfigNow(); // finish saving under the old choice first
  try { localStorage.setItem(DESIGN_SCOPE_STORE, scope); } catch { /* private mode */ }
  await syncBoothConfigFromServer();
}

/** Takes over what another window of the app saved. That window already sent it to the server, so it is not sent again. */
export function rehydrateBoothConfig() {
  applyingRemote = true;
  try { void useBoothConfig.persist.rehydrate(); } finally { applyingRemote = false; }
}

// Keys this booth overrides for itself. They are shown here but must never be pushed back as the tenant's main settings.
let boothOverriddenKeys = new Set<string>();

export type ConfigSyncState = { status: "idle" | "saving" | "saved" | "error"; message?: string };
export const useConfigSync = create<ConfigSyncState>(() => ({ status: "idle" }));

// The event fields come from the server per booth and are never written back as the tenant's own settings.
const EVENT_SERVER_KEYS = new Set<string>(["eventEnabled", "eventId", "eventEntryPrice", "payments", "eventName", "eventDescription", "eventImageUrl", "eventStartAt", "eventEndAt", "eventFreeEntry", "eventVoucherOnly", "eventTimerEnabled", "eventSessionTimerMinutes", "eventMaxPhotosPerSession", "eventHasGif", "eventHasVideo", "eventRequired", "eventFramesOnly"]);

// An event brings its own look (colours, texts, logo / cover / banner). Which settings it overrode is remembered on this device, so
// that when the event ends — even while the app was closed — exactly those settings go back to the booth's normal design.
const BRANDING_KEYS_STORE = "studiodo-event-branding-keys";
function readBrandingKeys(): string[] {
  try { const v = JSON.parse(localStorage.getItem(BRANDING_KEYS_STORE) ?? "[]"); return Array.isArray(v) ? v.filter((k) => typeof k === "string") : []; } catch { return []; }
}
function writeBrandingKeys(keys: string[]) {
  try { localStorage.setItem(BRANDING_KEYS_STORE, JSON.stringify(keys)); } catch { /* private mode: the next sync still re-applies the right state */ }
}
/** Settings the live event is currently laying over the booth's design (they can only be changed in the event itself). */
export function eventOwnedKeys(): string[] {
  return readBrandingKeys();
}
// Never pushed back as the tenant's own settings.
let eventBrandingKeys = new Set<string>(readBrandingKeys());

function eventKey(event: KioskActiveEvent | null | undefined, boothMode: unknown) {
  return `${boothMode === "event_only" ? "eo" : "st"}|${event ? `${event.id}:${event.frameCount ?? 0}:${event.version ?? ""}` : "none"}`;
}

/**
 * The kiosk's event settings for what the server says is live on this booth (nothing live = event off). `base` is what the
 * sync already decided for the booth's normal design: an ended event's branding only falls back to the default for keys the
 * normal design does not define.
 */
let lastEventKey: string | undefined;
function eventPatch(event: KioskActiveEvent | null | undefined, boothMode: unknown, base: Record<string, unknown> = {}): Partial<BoothConfig> {
  // The frame list depends on which event is live, so a change drops the cached list (the next picker visit reloads it).
  const key = eventKey(event, boothMode);
  if (lastEventKey !== undefined && lastEventKey !== key) {
    clearFramesCache();
    window.setTimeout(prefetchFrames, 0); // save the event's frames now, while there is a connection
  }
  lastEventKey = key;

  const branding = (event?.branding ?? {}) as Record<string, string>;
  const defaults = DEFAULT_CONFIG as unknown as Record<string, unknown>;
  const overlay = { ...eventOverlay((event?.settings ?? {}) as EventSettings, base, defaults), ...branding };
  const patch: Record<string, unknown> = {};
  for (const k of readBrandingKeys()) if (!(k in overlay) && !(k in base)) patch[k] = defaults[k];
  Object.assign(patch, overlay);
  writeBrandingKeys(Object.keys(overlay));
  eventBrandingKeys = new Set(Object.keys(overlay));

  if (!event) return { ...patch, eventEnabled: false, eventRequired: boothMode === "event_only", eventFramesOnly: false, eventVoucherOnly: false, eventId: "", eventEntryPrice: 0 } as Partial<BoothConfig>;
  return {
    ...patch,
    eventEnabled: true, eventRequired: false, eventFramesOnly: (event.frameCount ?? 0) > 0,
    eventId: event.id, eventName: event.name, eventDescription: event.description, eventImageUrl: event.imageUrl,
    eventStartAt: event.startsAt, eventEndAt: event.endsAt, eventFreeEntry: event.freeEntry, eventVoucherOnly: event.voucherOnly === true, eventEntryPrice: event.entryPrice ?? 0,
    eventTimerEnabled: event.timerEnabled, eventSessionTimerMinutes: event.sessionTimerMinutes, eventMaxPhotosPerSession: event.maxPhotos,
    eventHasGif: event.hasGif, eventHasVideo: event.hasVideo,
  } as Partial<BoothConfig>;
}

/**
 * Re-asks the server which event is live on this booth (schedules start and end while the kiosk stays open). When the answer
 * changed, the whole design is re-synced so the event's look is laid over — or lifted off — the booth's normal design.
 * Offline or failing: keeps what it has.
 */
export async function refreshActiveEvent(): Promise<void> {
  try {
    const r = await api.getActiveEvent();
    if (!r) return;
    if (eventKey(r.event, r.boothMode) === lastEventKey) return;
    await syncBoothConfigFromServer();
  } catch {
    // a failed refresh must never disturb a running session
  }
}

/**
 * Loads the paired tenant's design from the server at boot / admin login.
 *
 * It used to copy EVERY server column over the local settings — columns nothing ever wrote to, still holding their
 * defaults (violet accent, no logo, 3s countdown …). That is why a tenant's colors and logo "reset themselves" the next
 * day. Now only data that really exists on the server is applied: the saved design (kioskConfig), the profile fields
 * that were actually filled in, and the flow. Anything the server doesn't have stays as it is on this device.
 */
export async function syncBoothConfigFromServer(): Promise<{ hadServerConfig: boolean }> {
  // Deliberately NOT swallowed here — KioskPairing.tsx relies on this throwing to detect a bad/typo'd kiosk key.
  const remote = (await api.getTenantConfig(getAdminToken() && getDesignScope() === "all" && window.location.hash.startsWith("#/admin") ? "main" : undefined)) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of PROFILE_KEYS) {
    const value = remote[key];
    if (typeof value === "string" && value.trim() !== "") patch[key] = value;
  }
  const design = remote.kioskConfig && typeof remote.kioskConfig === "object" ? (remote.kioskConfig as Record<string, unknown>) : null;
  if (design) {
    for (const [key, value] of Object.entries(design)) {
      if (!DEVICE_LOCAL_KEYS.includes(key as keyof BoothConfig)) patch[key] = value;
    }
  }
  if (design?.customFonts) savedFontsSignature = fontsSignature(design.customFonts);
  if (remote.kioskFlow) patch.kioskFlow = remote.kioskFlow;
  // What is special about THIS booth (Admin -> Kiosk -> Pengaturan booth) wins over the tenant's main settings on this device.
  const booth = remote.boothOverrides && typeof remote.boothOverrides === "object" ? (remote.boothOverrides as Record<string, unknown>) : {};
  boothOverriddenKeys = new Set(Object.keys(booth));
  for (const [key, value] of Object.entries(booth)) if (typeof value === "string" && value !== "") patch[key] = value;
  // Events are decided by the server per booth (Admin -> Event); they replace the old single "Event Gratis" setting saved in the design.
  Object.assign(patch, eventPatch(remote.activeEvent as KioskActiveEvent | null | undefined, remote.boothMode, patch));

  applyingRemote = true;
  try {
    useBoothConfig.getState().update(patch as Partial<BoothConfig>);
  } finally {
    applyingRemote = false;
  }
  return { hadServerConfig: design !== null };
}

let pushTimer: ReturnType<typeof setTimeout> | null = null;

// Font files are big and the server keeps what a save leaves out, so they are only uploaded after they changed.
const fontsSignature = (fonts: unknown) => (Array.isArray(fonts) ? (fonts as CustomFont[]).map((f) => `${f.id}:${f.name}:${f.dataUrl.length}`).join("|") : "");
let savedFontsSignature = "";

function withStoredUrls(current: ScreenBackgrounds, sent: ScreenBackgrounds, stored: ScreenBackgrounds): ScreenBackgrounds {
  const next: ScreenBackgrounds = { ...current };
  for (const screen of Object.keys(stored) as (keyof ScreenBackgrounds)[]) {
    const now = next[screen];
    if (now?.url?.startsWith("data:") && now.url === sent?.[screen]?.url) next[screen] = { ...now, url: stored[screen]?.url };
  }
  return next;
}

function withStoredImages(current: ScreenDesign | null, sent: ScreenDesign | null, stored: ScreenDesign): ScreenDesign | null {
  if (!current) return current;
  const swap = (orientation: "landscape" | "portrait") =>
    current[orientation].map((block) => {
      if (!block.image?.startsWith("data:") || block.image !== sent?.[orientation].find((b) => b.id === block.id)?.image) return block;
      return { ...block, image: stored[orientation].find((b) => b.id === block.id)?.image };
    });
  return { ...current, landscape: swap("landscape"), portrait: swap("portrait") };
}

/** Uploads this device's design to the server right now (admin only). */
export async function pushConfigNow(): Promise<boolean> {
  if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
  if (!getAdminToken()) return false;
  if (isViewOnlyAdmin()) { useConfigSync.setState({ status: "idle", message: undefined }); return false; } // looking at a tenant from Admin Pusat: never write
  const config = useBoothConfig.getState().config as unknown as Record<string, unknown>;
  const body: Record<string, unknown> = {};
  // Read from storage too: another window (the kiosk) may have laid an event over the shared settings after this window
  // last looked, and those values must never be saved as the tenant's own.
  const fromEvent = new Set([...eventBrandingKeys, ...readBrandingKeys()]);
  for (const [key, value] of Object.entries(config)) {
    if (!DEVICE_LOCAL_KEYS.includes(key as keyof BoothConfig) && !boothOverriddenKeys.has(key) && !EVENT_SERVER_KEYS.has(key) && !fromEvent.has(key)) body[key] = value;
  }
  const sentFonts = fontsSignature(body.customFonts);
  if (sentFonts === savedFontsSignature) delete body.customFonts;
  useConfigSync.setState({ status: "saving", message: undefined });
  try {
    const result = await api.saveKioskConfig(body, getDesignScope());
    savedFontsSignature = sentFonts;
    // The server moved uploaded images to file storage: swap our multi-MB data: URIs for the real URLs.
    const images = result?.images ?? {};
    if (Object.keys(images).length > 0) {
      const patch = { ...images } as Partial<BoothConfig>;
      // Only swap the pictures that were uploaded: the admin may have changed other backgrounds while this save was running.
      if (patch.screenBackgrounds) patch.screenBackgrounds = withStoredUrls(useBoothConfig.getState().config.screenBackgrounds, config.screenBackgrounds as ScreenBackgrounds, patch.screenBackgrounds);
      for (const key of ["captureDesign", "idleDesign", "packagesDesign", "paymentDesign", "resultDesign", "frameDesign", "editDesign", "orientationDesign", "tutorialDesign"] as const) {
        const stored = patch[key];
        if (stored) patch[key] = withStoredImages(useBoothConfig.getState().config[key], config[key] as ScreenDesign | null, stored);
      }
      applyingRemote = true;
      try { useBoothConfig.getState().update(patch); } finally { applyingRemote = false; }
    }
    useConfigSync.setState({ status: "saved" });
    return true;
  } catch (error) {
    useConfigSync.setState({ status: "error", message: error instanceof Error ? error.message : "Gagal menyimpan ke server" });
    return false;
  }
}

/** Debounced version used while the admin is editing: waits for a pause so every keystroke isn't a request. */
export function schedulePush() {
  if (!getAdminToken() || isViewOnlyAdmin()) return;
  useConfigSync.setState({ status: "saving", message: undefined });
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { void pushConfigNow(); }, 1500);
}

// Any change made while an admin is logged in is saved to the server automatically — no separate "save to all kiosks" step.
useBoothConfig.subscribe((state, prev) => {
  if (applyingRemote || state.config === prev.config) return;
  schedulePush();
});

export function isEventActive(config: BoothConfig) {
  if (!config.eventEnabled) return false;
  const now = Date.now();
  if (config.eventStartAt) {
    const start = new Date(config.eventStartAt).getTime();
    if (!Number.isNaN(start) && now < start) return false;
  }
  if (config.eventEndAt) {
    const end = new Date(config.eventEndAt).getTime();
    if (!Number.isNaN(end) && now > end) return false;
  }
  return true;
}

/**
 * Bulk-fill the manual color fields from one of the two built-in palettes.
 * Switching `themeMode` alone does NOT do this (it only flips the structural
 * `data-theme-mode` CSS branching) — tenants that already hand-picked colors
 * shouldn't lose them just by toggling dark/light. This is an explicit,
 * admin-triggered convenience for starting from a sane default.
 */
export function applyThemePreset(mode: ThemeMode) {
  useBoothConfig.getState().update({ themeMode: mode, ...THEME_PRESETS[mode] });
}

function applyBrandCss(css: string) {
  let style = document.getElementById("studiodo-brand-theme") as HTMLStyleElement | null;
  if (!style) {
    if (!css) return;
    style = document.createElement("style");
    style.id = "studiodo-brand-theme";
    document.head.appendChild(style);
  }
  if (style.textContent !== css) style.textContent = css;
  document.documentElement.toggleAttribute("data-brand-theme", Boolean(css));
}

/** Apply accent color / font as CSS variables so every custom-styled screen picks it up live. */
export function applyThemeToDocument(config: BoothConfig) {
  const root = document.documentElement;
  root.style.setProperty("--accent", config.accentColor);
  root.style.setProperty("--kiosk-background", config.backgroundColor);
  root.style.setProperty("--kiosk-surface", config.surfaceColor);
  root.style.setProperty("--kiosk-text", config.textColor);
  root.style.setProperty("--kiosk-muted", config.mutedTextColor);
  const pairing = FONT_PAIRINGS[config.fontPairing] ?? FONT_PAIRINGS.studiodo;
  // The tenant's own font files win over the pairing, but only while that font is still in the list.
  const own = (id?: string) => (id && config.customFonts?.some((f) => f.id === id) ? `"${fontFamilyOf(id)}"` : null);
  root.style.setProperty("--font-display", own(config.brandTheme?.fontDisplay) ?? pairing.display);
  root.style.setProperty("--font-body", own(config.brandTheme?.fontBody) ?? pairing.body);
  applyBrandCss(buildThemeCss(config.brandTheme, config.customFonts));
  root.dataset.themeMode = config.themeMode ?? "light";
  root.dataset.kioskStyle = config.kioskStyle ?? "default";
  root.dataset.buttonStyle = config.buttonStyle;
  root.dataset.buttonSize = config.buttonSize ?? "medium";
  root.style.setProperty("--ui-scale", String(Math.max(80, Math.min(140, config.uiScale ?? 100)) / 100));
  root.dataset.kioskDensity = config.kioskDensity;
  root.dataset.animations = String(config.animationsEnabled);
  root.dataset.sessionLayout = config.sessionLayout ?? "immersive";
  root.dataset.backgroundStyle = config.backgroundStyle ?? "ambient";
  root.dataset.backgroundGradient = String(config.backgroundGradientEnabled ?? true);
  root.style.setProperty("--kiosk-gradient-start", config.backgroundGradientStart ?? config.backgroundColor);
  root.style.setProperty("--kiosk-gradient-end", config.backgroundGradientEnd ?? config.surfaceColor);
  root.style.setProperty("--logo-scale", `${Math.max(60, Math.min(180, config.logoScale ?? 100))}%`);
  root.style.setProperty("--keyboard-scale", String(Math.max(80, Math.min(140, config.keyboardScale ?? 100)) / 100));
}
