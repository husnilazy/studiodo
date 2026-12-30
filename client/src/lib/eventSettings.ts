// What one event may change on the kiosk beyond branding: the look (style, layouts, fonts) and how a session runs.
// Anything left out follows the booth, and goes back to it by itself when the event ends.
import { KIOSK_STYLES, type KioskStyleId } from "./kioskStyles";

export type EventSettings = Record<string, unknown> & { features?: Record<string, boolean> };

/** A chosen style replaces the booth's own paints, backgrounds and custom screen layouts, or it would not look like itself. */
const STYLE_CLEARS = ["brandTheme", "screenBackgrounds", "captureDesign", "idleDesign", "packagesDesign", "paymentDesign", "resultDesign", "frameDesign", "editDesign", "orientationDesign", "tutorialDesign"] as const;

/** The booth settings an event overrides. `base` is the booth's normal design, `defaults` the app's. */
export function eventOverlay(settings: EventSettings, base: Record<string, unknown>, defaults: Record<string, unknown>): Record<string, unknown> {
  const { features, kioskStyle, ...rest } = settings;
  const patch: Record<string, unknown> = {};
  const style = typeof kioskStyle === "string" ? KIOSK_STYLES[kioskStyle as KioskStyleId] : undefined;
  if (style) {
    Object.assign(patch, style.palette, { kioskStyle, idleLayout: "auto", packageLayout: "auto", captureLayout: "auto" });
    for (const key of STYLE_CLEARS) patch[key] = defaults[key];
  }
  Object.assign(patch, rest);
  if (features && Object.keys(features).length > 0) patch.features = { ...(defaults.features as object), ...(base.features as object | undefined), ...features };
  return patch;
}
