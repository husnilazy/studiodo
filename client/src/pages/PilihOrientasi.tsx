import { useEffect } from "react";
import { useLocation } from "wouter";
import { motion } from "framer-motion";
import { useKioskSession } from "@/lib/sessionStore";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { getNextRoute, getPreviousRoute } from "@/lib/kioskFlow";
import { usePaidGuard } from "@/lib/usePaidGuard";
import { ScreenLayoutBoundary } from "@/lib/screenBuilder/ScreenLayoutBoundary";
import { usePositionableContext } from "@/lib/screenBuilder/PositionableContext";
import { BackButton, KioskPage, ScreenTitle } from "@/components/kiosk/KioskUI";
import { Icon } from "@/components/kiosk/Icons";
import FreeOrientationLayout from "@/components/kiosk/FreeOrientationLayout";
import { cardSkin } from "@/components/kiosk/FreePackagesLayout";
import type { ScreenBlock } from "../../../server/lib/screenDesign";

// "Orientasi" / "Live view" was jargon customers didn't understand. This step is really one question:
// do you want the camera to behave like a mirror, or show the picture as everyone else sees it?
const OPTIONS = [
  {
    mirror: true,
    title: "Seperti cermin",
    badge: "Disarankan",
    desc: "Layar menampilkan dirimu seperti berkaca. Paling natural untuk berpose.",
    sample: "scale-x-[-1]",
  },
  {
    mirror: false,
    title: "Normal",
    badge: null,
    desc: "Layar menampilkan dirimu persis seperti yang dilihat orang lain (tulisan tidak terbalik).",
    sample: "",
  },
];

export default function PilihOrientasi() {
  const [, navigate] = useLocation();
  usePaidGuard();
  const setMirrorLiveView = useKioskSession((s) => s.setMirrorLiveView);
  const selectedPackage = useKioskSession((s) => s.selectedPackage);
  const config = useBoothConfig((s) => s.config);
  // Mounted inside the WYSIWYG editor with no real session in progress, so selectedPackage is always null
  // there — skip the guard in that case instead of bouncing the admin straight back out of the editor.
  const positionable = usePositionableContext();
  const mustGoBack = !selectedPackage && !positionable?.editMode;

  useEffect(() => {
    if (mustGoBack) navigate("/paket");
  }, [mustGoBack, navigate]);
  if (mustGoBack) return null;

  const choose = (mirror: boolean) => {
    setMirrorLiveView(mirror);
    navigate(getNextRoute("orientation", config.kioskFlow));
  };

  /** The two choices; the built-in screen calls this without a block and looks as before. */
  const choiceCards = (block?: ScreenBlock) => {
    const skin = block ? cardSkin(block) : undefined;
    const rows = block?.cardLayout === "list";
    return (
        <div className={block ? (rows ? "flex w-full max-w-2xl flex-col gap-4 px-2" : "grid w-full max-w-4xl grid-cols-2 gap-5 px-2") : "flex flex-wrap justify-center gap-6"}>
          {OPTIONS.map((opt, i) => (
            <motion.button
              key={opt.title}
              type="button"
              onClick={() => choose(opt.mirror)}
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.15 + i * 0.1, duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              whileHover={{ y: -6 }}
              whileTap={{ scale: 0.97 }}
              className={`${skin?.card ? "shadow-lg" : "glass-panel"} group relative flex items-center rounded-[2rem] hover:border-accent/60 ${rows ? "w-full min-w-0 flex-row gap-4 p-4 text-left" : `flex-col gap-5 text-center ${block ? "w-full min-w-0 p-5" : "w-[clamp(15rem,30vw,20rem)] p-7"}`}`}
              style={skin?.card}
            >
              {opt.badge && !block?.hideFeatures && <span className={`k-chip k-chip-accent absolute -top-3 left-1/2 -translate-x-1/2 ${skin?.card ? "!bg-accent !text-white" : ""}`}>{opt.badge}</span>}
              {/* A tiny live demo of the difference: a person with a "label" held up, flipped or not */}
              {!block?.hideImage && <div className={`k-illus flex w-full items-center justify-center overflow-hidden rounded-2xl bg-gradient-to-br from-accent/15 to-fg/5 ${block ? (rows ? "!h-24 !w-32 shrink-0" : "aspect-[4/3] max-h-[34cqh]") : "aspect-[4/3]"}`}>
                <div className={`flex flex-col items-center gap-1 ${opt.sample}`}>
                  <Icon name="user" className="h-14 w-14 text-fg/70" strokeWidth={1.4} />
                  <span className={`rounded-md bg-fg px-2.5 py-0.5 font-display text-sm font-semibold ${skin?.card ? "text-surface" : "text-canvas"}`}>{config.brandName || "Brand"}</span>
                </div>
              </div>}
              <div className={rows ? "min-w-0 flex-1" : ""}>
                <p className="font-display text-2xl font-semibold">{(opt.mirror ? block?.mirrorLabel : block?.normalLabel) ?? opt.title}</p>
                {!block?.hideDescription && <p className="k-desc mt-2 text-sm leading-relaxed text-muted">{opt.desc}</p>}
              </div>
              <span className={`${skin?.button ? "inline-flex min-h-[3.25rem] items-center justify-center px-6 py-3 font-semibold shadow-lg" : "k-btn k-btn-accent"} group-hover:brightness-110 ${rows ? "shrink-0" : "mt-auto w-full"}`} style={skin?.button}>{block?.label ?? "Pilih"}</span>
            </motion.button>
          ))}
        </div>
    );
  };

  // The tenant's own layout (UI Builder). The old screen builder's canvas keeps showing the built-in screen it edits.
  const design = config.orientationDesign;
  if (design?.enabled && !positionable?.editMode) {
    return (
      <ScreenLayoutBoundary screenKey="orientation">
        <div className="kinetic-page relative h-full min-h-0 w-full overflow-hidden">
          <FreeOrientationLayout design={design} title={config.orientationHeadline || "Tampilan Kamera"} renderChoices={choiceCards} onBack={() => navigate(getPreviousRoute("orientation", config.kioskFlow))} />
        </div>
      </ScreenLayoutBoundary>
    );
  }

  return (
    <ScreenLayoutBoundary screenKey="orientation">
      <KioskPage step="orientation">
        <ScreenTitle title={config.orientationHeadline || "Tampilan Kamera"} subtitle="Cara layar menampilkan kamera saat berfoto." />

        {choiceCards()}

        <BackButton onClick={() => navigate(getPreviousRoute("orientation", config.kioskFlow))} label="Kembali ke pilih paket" />
      </KioskPage>
    </ScreenLayoutBoundary>
  );
}
