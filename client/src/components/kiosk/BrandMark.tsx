import { useHashLocation } from "wouter/use-hash-location";
import { useBoothConfig } from "@/lib/boothConfigStore";

// Screens whose content is centred, so a signature in the bottom-left corner covers nothing.
const SCREENS = new Set(["/paket", "/orientasi", "/bayar"]);

/** The studio's own logo (or name) signed in the corner of the "Monokrom" style. */
export default function BrandMark() {
  const [location] = useHashLocation();
  const style = useBoothConfig((s) => s.config.kioskStyle);
  const logo = useBoothConfig((s) => s.config.logoUrl);
  const name = useBoothConfig((s) => s.config.brandName);
  if (style !== "mono" || !SCREENS.has(location)) return null;
  return (
    <div className="pointer-events-none absolute bottom-[3.5vh] left-[4vw] z-20">
      {logo ? <img src={logo} alt={name} className="h-[4.2vh] w-auto max-w-[22vw] object-contain opacity-90" /> : <span className="font-display text-[2.8vh] font-semibold text-fg">{name}</span>}
    </div>
  );
}
