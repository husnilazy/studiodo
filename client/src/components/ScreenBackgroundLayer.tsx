import { useHashLocation } from "wouter/use-hash-location";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { backgroundFor, type BackgroundScreen } from "../../../server/lib/kioskTheme";

const SCREEN_OF_ROUTE: Record<string, BackgroundScreen> = {
  "/": "idle",
  "/tutorial": "tutorial",
  "/paket": "packages",
  "/orientasi": "orientation",
  "/bayar": "payment",
  "/frame": "frame",
  "/sesi-foto": "capture",
  "/preview": "preview",
  "/hasil": "result",
};

/** The tenant's own background for the current customer screen. Renders nothing for the admin pages or when unset. */
export default function ScreenBackgroundLayer() {
  const [location] = useHashLocation();
  const backgrounds = useBoothConfig((s) => s.config.screenBackgrounds);
  // The screen builder's canvas shows one screen under its own route.
  const screen = SCREEN_OF_ROUTE[location] ?? (location.startsWith("/__builder/") ? (location.slice("/__builder/".length) as BackgroundScreen) : null);
  const background = screen ? backgroundFor(backgrounds, screen) : null;
  if (!background) return null;

  const paint =
    background.type === "color"
      ? background.color
      : background.type === "gradient"
        ? `linear-gradient(${background.angle ?? 135}deg, ${background.color}, ${background.color2})`
        : undefined;

  // Behind every page (-z-10), but above the shell's own style background: the shell is an isolated stacking context.
  return (
    <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden" style={{ background: paint }} aria-hidden="true">
      {background.type === "image" && <img key={background.url} src={background.url} alt="" className="h-full w-full object-cover" />}
      {background.type === "video" && <video key={background.url} src={background.url} autoPlay muted loop playsInline className="h-full w-full object-cover" />}
      {Boolean(background.dim) && <div className="absolute inset-0 bg-black" style={{ opacity: (background.dim ?? 0) / 100 }} />}
    </div>
  );
}
