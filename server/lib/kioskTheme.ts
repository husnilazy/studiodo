// Tenant brand theme: button paints, shapes, cards, own fonts and per-screen backgrounds.
//
// Shared by the server (validates what the dashboard saves) and the kiosk (turns it into CSS), so this file must stay
// PURE: no imports, nothing Node- or browser-only. Everything is optional — an unset value means "follow the kiosk style",
// so a booth that never opened the theme panel looks exactly as before.
//
// Every value ends up inside a <style> element, so only whitelisted shapes survive sanitising: #RRGGBB colors, clamped
// numbers, fixed keywords and generated ids. Free text from the tenant never reaches the CSS.

export interface ButtonPaint {
  bg?: string;
  /** Second color: turns the background into a diagonal gradient. */
  bg2?: string;
  text?: string;
  border?: string;
}

export type ButtonShadow = "none" | "soft" | "hard";
export type ShutterShape = "circle" | "rounded" | "square";

export interface BrandTheme {
  /** The one "do it" button on a screen (Lanjut, Bayar, Pilih paket …). */
  primary?: ButtonPaint;
  /** Ordinary buttons (Kembali, Tanpa frame …). */
  secondary?: ButtonPaint;
  /** The camera shutter on the photo session screen. */
  shutter?: ButtonPaint & { shape?: ShutterShape };
  buttonRadius?: number;
  buttonBorderWidth?: number;
  buttonShadow?: ButtonShadow;
  buttonUppercase?: boolean;
  card?: { bg?: string; opacity?: number; border?: string; borderWidth?: number; radius?: number };
  headingColor?: string;
  /** Ids of CustomFont; unset = the chosen font pairing. */
  fontDisplay?: string;
  fontBody?: string;
}

export interface CustomFont {
  id: string;
  name: string;
  /** The font file itself: it travels with the design, so it works offline and passes the app's font-src policy. */
  dataUrl: string;
}

export const BACKGROUND_SCREENS = ["all", "idle", "tutorial", "packages", "orientation", "payment", "frame", "capture", "preview", "result"] as const;
export type BackgroundScreen = (typeof BACKGROUND_SCREENS)[number];
export type BackgroundType = "color" | "gradient" | "image" | "video";

export interface ScreenBackground {
  type: BackgroundType;
  color?: string;
  color2?: string;
  angle?: number;
  url?: string;
  /** 0–80: how much a black layer dims a picture/video so text stays readable. */
  dim?: number;
}

export type ScreenBackgrounds = Partial<Record<BackgroundScreen, ScreenBackground>>;

export const MAX_CUSTOM_FONTS = 3;
export const MAX_FONT_BYTES = 700 * 1024;

const HEX = /^#[0-9a-fA-F]{6}$/;
const FONT_ID = /^f[a-z0-9]{4,20}$/;

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const hex = (value: unknown) => (typeof value === "string" && HEX.test(value) ? value : undefined);
const int = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(Math.min(max, Math.max(min, value))) : undefined;
const oneOf = <T extends string>(value: unknown, options: readonly T[]) => (options.includes(value as T) ? (value as T) : undefined);
const fontId = (value: unknown) => (typeof value === "string" && FONT_ID.test(value) ? value : undefined);

/** Drops unset keys; an object with nothing left becomes undefined. */
function compact<T extends object>(value: T): T | undefined {
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return entries.length ? (Object.fromEntries(entries) as T) : undefined;
}

function paint(value: unknown): ButtonPaint | undefined {
  if (!isObj(value)) return undefined;
  return compact<ButtonPaint>({ bg: hex(value.bg), bg2: hex(value.bg2), text: hex(value.text), border: hex(value.border) });
}

export function sanitizeBrandTheme(value: unknown): BrandTheme {
  if (!isObj(value)) return {};
  const shutter = isObj(value.shutter) ? compact({ ...paint(value.shutter), shape: oneOf(value.shutter.shape, ["circle", "rounded", "square"] as const) }) : undefined;
  const card = isObj(value.card)
    ? compact({ bg: hex(value.card.bg), opacity: int(value.card.opacity, 0, 100), border: hex(value.card.border), borderWidth: int(value.card.borderWidth, 0, 6), radius: int(value.card.radius, 0, 60) })
    : undefined;
  return (
    compact<BrandTheme>({
      primary: paint(value.primary),
      secondary: paint(value.secondary),
      shutter,
      buttonRadius: int(value.buttonRadius, 0, 60),
      buttonBorderWidth: int(value.buttonBorderWidth, 0, 6),
      buttonShadow: oneOf(value.buttonShadow, ["none", "soft", "hard"] as const),
      buttonUppercase: value.buttonUppercase === true ? true : undefined,
      card,
      headingColor: hex(value.headingColor),
      fontDisplay: fontId(value.fontDisplay),
      fontBody: fontId(value.fontBody),
    }) ?? {}
  );
}

/** The real file type, read from the first bytes — the browser's own mime type for fonts is unreliable. */
export function fontMimeOf(base64: string): string | null {
  let head: string;
  try {
    head = atob(base64.slice(0, 8));
  } catch {
    return null;
  }
  const magic = head.slice(0, 4);
  if (magic === "wOF2") return "font/woff2";
  if (magic === "wOFF") return "font/woff";
  if (magic === "OTTO") return "font/otf";
  if (magic === "\u0000\u0001\u0000\u0000" || magic === "true") return "font/ttf";
  return null;
}

export function sanitizeCustomFonts(value: unknown): { ok: true; fonts: CustomFont[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: "Daftar font tidak valid" };
  if (value.length > MAX_CUSTOM_FONTS) return { ok: false, error: `Maksimal ${MAX_CUSTOM_FONTS} font` };
  const fonts: CustomFont[] = [];
  for (const raw of value) {
    const id = isObj(raw) ? fontId(raw.id) : undefined;
    if (!isObj(raw) || !id || fonts.some((f) => f.id === id)) return { ok: false, error: "Data font tidak valid" };
    const match = /^data:[^;,]*;base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(raw.dataUrl ?? ""));
    const mime = match ? fontMimeOf(match[1]) : null;
    if (!match || !mime) return { ok: false, error: "File font harus TTF, OTF, WOFF, atau WOFF2" };
    if ((match[1].length * 3) / 4 > MAX_FONT_BYTES + 2) return { ok: false, error: `Font terlalu besar (maksimal ${MAX_FONT_BYTES / 1024} KB per file)` };
    const name = String(raw.name ?? "").replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 60) || "Font";
    fonts.push({ id, name, dataUrl: `data:${mime};base64,${match[1]}` });
  }
  return { ok: true, fonts };
}

/** A stored file, or (images only, before the server stores it) an inline picture. */
function backgroundUrl(value: unknown, type: BackgroundType): string | undefined {
  if (typeof value !== "string") return undefined;
  if (/^(https?:\/\/|\/storage\/)[^\s"'<>\\]+$/.test(value)) return value;
  if (type === "image" && /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return value;
  return undefined;
}

export function sanitizeScreenBackgrounds(value: unknown): ScreenBackgrounds {
  if (!isObj(value)) return {};
  const out: ScreenBackgrounds = {};
  for (const screen of BACKGROUND_SCREENS) {
    const raw = value[screen];
    if (!isObj(raw)) continue;
    const type = oneOf(raw.type, ["color", "gradient", "image", "video"] as const);
    if (!type) continue;
    if (type === "color" || type === "gradient") {
      const color = hex(raw.color);
      if (!color) continue;
      out[screen] = type === "color" ? { type, color } : { type, color, color2: hex(raw.color2) ?? color, angle: int(raw.angle, 0, 360) ?? 135 };
    } else {
      const url = backgroundUrl(raw.url, type);
      if (!url) continue;
      out[screen] = { type, url, dim: int(raw.dim, 0, 80) ?? 0 };
    }
  }
  return out;
}

/** The background a screen shows: its own, else the one for all screens, else none (the style's normal background). */
export function backgroundFor(backgrounds: ScreenBackgrounds | undefined, screen: BackgroundScreen): ScreenBackground | null {
  return backgrounds?.[screen] ?? backgrounds?.all ?? null;
}

export const fontFamilyOf = (id: string) => `sd-${id}`;

// High enough to beat the style blocks in index.css, and switched off on the admin screens, which live in the same shell.
const SCOPE = "html[data-brand-theme]:not(.admin-themed):not(.superadmin-mode) .kinetic-shell";
const SHADOWS: Record<ButtonShadow, string> = { none: "none", soft: "0 10px 24px rgba(0, 0, 0, 0.18)", hard: "0 5px 0 rgba(0, 0, 0, 0.55)" };

function rule(selectors: string[], declarations: (string | boolean | undefined)[]): string {
  const body = declarations.filter((d): d is string => typeof d === "string" && d !== "").map((d) => `${d} !important;`);
  if (!body.length) return "";
  return `${selectors.map((s) => `${SCOPE} ${s}`).join(",\n")} { ${body.join(" ")} }`;
}

function paintDeclarations(p: ButtonPaint | undefined) {
  if (!p) return [];
  return [
    p.bg ? `background: ${p.bg2 ? `linear-gradient(135deg, ${p.bg}, ${p.bg2})` : p.bg}` : false,
    p.text ? `color: ${p.text}` : false,
    p.border ? `border-color: ${p.border}` : false,
    p.border ? "border-style: solid" : false,
  ];
}

/** CSS for everything the tenant actually set; an empty theme with no fonts gives an empty string. */
export function buildThemeCss(themeInput: BrandTheme | undefined, fontsInput: CustomFont[] | undefined): string {
  const theme = sanitizeBrandTheme(themeInput);
  const checked = sanitizeCustomFonts(fontsInput ?? []);
  const fonts = checked.ok ? checked.fonts : [];
  const used = new Set([theme.fontDisplay, theme.fontBody]);

  const primary = [".k-btn.k-btn-accent", "button.bg-accent:not(.k-shutter)"];
  const secondary = [".k-btn:not(.k-btn-accent):not(.k-btn-primary):not(.k-btn-ghost)"];
  const card = theme.card;
  const shutter = theme.shutter;

  return [
    ...fonts.filter((f) => used.has(f.id)).map((f) => `@font-face { font-family: "${fontFamilyOf(f.id)}"; src: url("${f.dataUrl}"); font-display: swap; }`),
    rule(primary, paintDeclarations(theme.primary)),
    rule(secondary, paintDeclarations(theme.secondary)),
    rule([".k-btn", 'button.bg-accent:not(.k-shutter):not([class*="rounded-full"])'], [theme.buttonRadius !== undefined && `border-radius: ${theme.buttonRadius}px`]),
    rule([".k-btn:not(.k-btn-ghost)"], [
      theme.buttonBorderWidth !== undefined && `border-width: ${theme.buttonBorderWidth}px`,
      theme.buttonBorderWidth !== undefined && "border-style: solid",
      theme.buttonShadow !== undefined && `box-shadow: ${SHADOWS[theme.buttonShadow]}`,
    ]),
    rule([".k-btn"], [theme.buttonUppercase && "text-transform: uppercase"]),
    rule(["button.k-shutter"], [
      ...paintDeclarations(shutter),
      shutter?.shape && `border-radius: ${shutter.shape === "circle" ? "9999px" : shutter.shape === "rounded" ? "28%" : "8px"}`,
    ]),
    rule([".glass-panel", ".kinetic-card"], [
      card?.bg && `background: ${card.opacity !== undefined && card.opacity < 100 ? `color-mix(in srgb, ${card.bg} ${card.opacity}%, transparent)` : card.bg}`,
      card?.border && `border-color: ${card.border}`,
      card?.borderWidth !== undefined && `border-width: ${card.borderWidth}px`,
      card?.borderWidth !== undefined && "border-style: solid",
    ]),
    rule(['.glass-panel:not([class*="rounded-full"]):not([class*="rounded-none"])', ".kinetic-card"], [card?.radius !== undefined && `border-radius: ${card.radius}px`]),
    rule(["h1", ".kinetic-title"], [theme.headingColor && `color: ${theme.headingColor}`]),
  ]
    .filter(Boolean)
    .join("\n");
}
