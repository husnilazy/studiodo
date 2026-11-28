import { Icon } from "./Icons";
import { ActionBlock } from "./FreeResultLayout";
import { cardSkin } from "./FreePackagesLayout";
import { BlockBox, CustomBlockContent, TitleBlock, useDesignOrientation } from "./FreeBlocks";
import { contrastRatio, type ScreenBlock, type ScreenDesign } from "../../../../server/lib/screenDesign";

// The "how to use" screen drawn from the tenant's free layout (see server/lib/screenDesign.ts).

export interface TutorialStep {
  key: string;
  icon: string;
  title: string;
  text: string;
}

function Steps({ block, steps, landscape }: { block: ScreenBlock; steps: TutorialStep[]; landscape: boolean }) {
  // A card color picked on its own must not leave the theme's dark words on a dark card.
  const solid = block.bg && (block.bgOpacity ?? 100) >= 70 ? block.bg : undefined;
  const readable = solid && (contrastRatio(solid, "#111111") > contrastRatio(solid, "#FFFFFF") ? "#111111" : "#FFFFFF");
  const skin = cardSkin({ ...block, color: block.color ?? readable });
  const rows = block.cardLayout === "list";
  const columns = rows ? 1 : block.columns || Math.min(steps.length, landscape ? 4 : 2);
  return (
    // Scrolls inside its box; centered while everything fits.
    <div className="h-full w-full overflow-y-auto overflow-x-hidden overscroll-contain">
      <div className="flex min-h-full w-full flex-col items-center justify-center py-1">
        <ol className={`grid w-full ${rows ? "gap-2" : "gap-3"} px-1 ${rows ? "max-w-3xl" : ""}`} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {steps.map((step, index) => (
            <li key={step.key} className={`flex rounded-3xl ${skin.card ? "shadow-lg" : "glass-panel"} ${rows ? "items-center gap-3 px-3 py-2 text-left" : "flex-col items-center gap-2 p-4 text-center"}`} style={skin.card}>
              {!block.hideImage && (
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-accent/12 text-accent" style={{ color: block.priceColor }}>
                  <Icon name={step.icon} className="h-6 w-6" />
                </span>
              )}
              <span className={`min-w-0 ${rows ? "flex flex-1 flex-wrap items-baseline gap-x-2" : ""}`}>
                {!block.hideFeatures && <span className="block text-xs font-bold uppercase tracking-wider text-accent" style={{ color: block.priceColor }}>Langkah {index + 1}</span>}
                <span className="block font-display text-lg font-semibold leading-snug">{step.title}</span>
                {!block.hideDescription && <span className={`${rows ? "w-full" : "mt-1"} block text-xs leading-snug text-muted`}>{step.text}</span>}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

export default function FreeTutorialLayout({ design, steps, onStart }: { design: ScreenDesign; steps: (block: ScreenBlock) => TutorialStep[]; onStart: () => void }) {
  const orientation = useDesignOrientation();
  return (
    <>
      {design[orientation].map((block) =>
        block.hidden ? null : (
          <BlockBox key={block.id} block={block}>
            {block.type === "title" ? (
              <TitleBlock block={block} text="Cara menggunakan" subtitle={block.hideDescription ? undefined : "Ikuti langkah berikut. Kiosk akan memandu sampai fotomu siap dibawa pulang."} />
            ) : block.type === "steps" ? (
              <Steps block={block} steps={steps(block)} landscape={orientation === "landscape"} />
            ) : block.type === "next" ? (
              <ActionBlock block={block} action={{ text: "Mulai sekarang", onClick: onStart }} icon="arrow-right" look="k-btn k-btn-accent" />
            ) : (
              <CustomBlockContent block={block} />
            )}
          </BlockBox>
        ),
      )}
    </>
  );
}
