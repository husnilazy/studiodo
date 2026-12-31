import ButikTutorial from "@/components/kiosk/butik/ButikTutorial";
import { resolveKioskStyle } from "@/lib/kioskStyles";
import { useLocation } from "wouter";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { STEP_DEFS, LOCKED_STEPS, getNextRoute, type KioskStepKey } from "@/lib/kioskFlow";
import { ScreenLayoutBoundary } from "@/lib/screenBuilder/ScreenLayoutBoundary";
import { usePositionableContext } from "@/lib/screenBuilder/PositionableContext";
import Positionable from "@/components/Positionable";
import { KioskPage, ScreenTitle } from "@/components/kiosk/KioskUI";
import { Icon } from "@/components/kiosk/Icons";
import FreeTutorialLayout from "@/components/kiosk/FreeTutorialLayout";
import type { ScreenBlock } from "../../../server/lib/screenDesign";

const ICONS: Record<KioskStepKey, string> = {
  tutorial: "info", packages: "sparkles", orientation: "mirror", payment: "qr", frame: "frame", capture: "camera", preview: "smile", result: "download",
};

// What the CUSTOMER reads. STEP_DEFS carries the wording of the admin's flow settings ("Wajib — titik awal setiap sesi"),
// which used to show up on this screen.
const CUSTOMER_TEXT: Record<KioskStepKey, string> = {
  tutorial: "Ringkasan cara pakai.",
  packages: "Pilih paket foto yang kamu mau.",
  orientation: "Mau layar seperti cermin atau tampilan normal?",
  payment: "Bayar lewat QRIS atau pakai voucher.",
  frame: "Pilih bingkai untuk fotomu.",
  capture: "Bergaya, lalu kamera memotretmu.",
  preview: "Atur foto dan percantik hasilnya.",
  result: "Cetak, lalu pindai QR untuk mengunduh.",
};

export default function Tutorial() {
  const [, navigate] = useLocation();
  const config = useBoothConfig((s) => s.config);
  const positionable = usePositionableContext();

  // Derived from the tenant's actual configured flow, not a fixed list — only enabled steps in their real order
  // show up, so the tutorial never promises a screen the customer won't actually see.
  const order = config.kioskFlow.order as KioskStepKey[];
  const steps = order.filter((key) => key !== "tutorial" && (LOCKED_STEPS.includes(key) || config.kioskFlow.enabled[key] !== false));
  const start = () => navigate(getNextRoute("tutorial", config.kioskFlow));

  // The tenant's own layout (UI Builder). The old screen builder's canvas keeps showing the built-in screen it edits.
  const design = config.tutorialDesign;
  if (design?.enabled && !positionable?.editMode) {
    const own = (block: ScreenBlock) =>
      steps.map((key) => ({ key, icon: ICONS[key], title: block.stepTitles?.[key] ?? STEP_DEFS[key].label, text: block.stepTexts?.[key] ?? CUSTOMER_TEXT[key] }));
    return (
      <ScreenLayoutBoundary screenKey="tutorial">
        <div className="kinetic-page relative h-full min-h-0 w-full overflow-hidden">
          <FreeTutorialLayout design={design} steps={own} onStart={start} />
        </div>
      </ScreenLayoutBoundary>
    );
  }

  if (resolveKioskStyle(config) === "mono" && !positionable?.editMode) {
    return (
      <ScreenLayoutBoundary screenKey="tutorial">
        <ButikTutorial hasPackages={steps.includes("packages")} onBack={() => navigate("/")} onContinue={start} />
      </ScreenLayoutBoundary>
    );
  }

  return (
    <ScreenLayoutBoundary screenKey="tutorial">
      <KioskPage className="pt-16">
        <ScreenTitle eyebrow="Panduan singkat" title="Cara menggunakan" subtitle="Ikuti langkah berikut. Kiosk akan memandu sampai fotomu siap dibawa pulang." />

        <Positionable id="step-list" type="system-steplist" label="Daftar Langkah">
          <ol className="k-steps grid w-full max-w-5xl grid-cols-2 gap-4 md:grid-cols-4">
            {steps.map((key, index) => (
              <li key={key} className="k-step glass-panel flex flex-col items-center gap-2 rounded-3xl p-6 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/12 text-accent">
                  <Icon name={ICONS[key]} className="h-6 w-6" />
                </span>
                <span className="text-xs font-bold uppercase tracking-wider text-accent">Langkah {index + 1}</span>
                <p className="font-display text-lg font-semibold">{STEP_DEFS[key].label}</p>
                <p className="text-xs text-muted">{CUSTOMER_TEXT[key]}</p>
              </li>
            ))}
          </ol>
        </Positionable>

        <Positionable id="next-button" type="system-button" label="Tombol Lanjut">
          <button type="button" onClick={start} className="k-btn k-btn-accent k-btn-lg">
            Mulai sekarang
            <Icon name="arrow-right" className="h-5 w-5" />
          </button>
        </Positionable>
      </KioskPage>
    </ScreenLayoutBoundary>
  );
}
