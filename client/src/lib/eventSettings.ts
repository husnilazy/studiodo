// What one event may change on the kiosk beyond branding: the look (style, layouts, fonts) and how a session runs.
// Anything left out follows the booth, and goes back to it by itself when the event ends.
import { KIOSK_STYLES, type KioskStyleId } from "./kioskStyles";

export type EventSettings = Record<string, unknown> & { features?: Record<string, boolean> };

/** A chosen style replaces the booth's own paints, backgrounds and custom screen layouts, or it would not look like itself. */
const STYLE_CLEARS = ["brandTheme", "screenBackgrounds", "captureDesign", "idleDesign", "packagesDesign", "paymentDesign", "resultDesign", "frameDesign", "editDesign", "orientationDesign", "tutorialDesign"] as const;

/** The booth settings an event overrides. `base` is the booth's normal design, `defaults` the app's. */
export function eventOverlay(settings: EventSettings, base: Record<string, unknown>, defaults: Record<string, unknown>): Record<string, unknown> {
  const { features, kioskStyle, steps, ...rest } = settings;
  const patch: Record<string, unknown> = {};
  const style = typeof kioskStyle === "string" ? KIOSK_STYLES[kioskStyle as KioskStyleId] : undefined;
  if (style) {
    Object.assign(patch, style.palette, { kioskStyle, stepBar: "auto", idleLayout: "auto", packageLayout: "auto", captureLayout: "auto" });
    for (const key of STYLE_CLEARS) patch[key] = defaults[key];
  }
  Object.assign(patch, rest);
  // Screens the event switches on or off (the flow's own order stays).
  if (steps && typeof steps === "object" && Object.keys(steps).length > 0) {
    const flow = (base.kioskFlow ?? defaults.kioskFlow) as { enabled?: Record<string, boolean> };
    patch.kioskFlow = { ...flow, enabled: { ...flow.enabled, ...(steps as Record<string, boolean>) } };
  }
  if (features && Object.keys(features).length > 0) patch.features = { ...(defaults.features as object), ...(base.features as object | undefined), ...features };
  return patch;
}
