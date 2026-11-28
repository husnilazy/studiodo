import type { ReactNode } from "react";
import StepProgress from "./StepProgress";
import { ActionBlock } from "./FreeResultLayout";
import { BackBlock, BlockBox, CustomBlockContent, TitleBlock, isStyled, surface, useDesignOrientation } from "./FreeBlocks";
import type { ScreenBlock, ScreenDesign } from "../../../../server/lib/screenDesign";

// The frame picker drawn from the tenant's free layout (see server/lib/screenDesign.ts). Only drawing lives here:
// loading, filtering and choosing frames stay in the screen.

interface Props {
  design: ScreenDesign;
  title: string;
  subtitle: string;
  /** Portrait / landscape switch and category chips; empty when there is nothing to filter. */
  filters: ReactNode;
  /** The frame cards, or the loading / failed / empty state. */
  renderFrames: (block: ScreenBlock) => ReactNode;
  /** The chosen frame, large; sized from the block around it. */
  chosen: ReactNode;
  /** null once the customer has paid: the steps before the payment are closed. */
  onBack: (() => void) | null;
  onNoFrame: () => void;
  onNext: () => void;
  canContinue: boolean;
}

export default function FreeFrameLayout({ design, title, subtitle, filters, renderFrames, chosen, onBack, onNoFrame, onNext, canContinue }: Props) {
  const orientation = useDesignOrientation();

  const content = (block: ScreenBlock): ReactNode => {
    switch (block.type) {
      case "title":
        return <TitleBlock block={block} text={title} subtitle={block.hideDescription ? undefined : subtitle} />;
      case "filters":
        // One line, so it fits a short block: the portrait / landscape switch stays put and the category chips scroll
        // sideways. The rows drop the built-in screen's outer spacing.
        return <div className="flex h-full w-full items-center gap-2 overflow-hidden [justify-content:safe_center] [&>div:has([role=tablist])]:shrink-0 [&>div]:!p-0 [&>div]:min-w-0">{filters}</div>;
      case "frames":
        return (
          <div className="h-full w-full overflow-y-auto overflow-x-hidden overscroll-contain px-1">
            <div className="flex min-h-full w-full flex-col items-center justify-center gap-4 py-1">{renderFrames(block)}</div>
          </div>
        );
      case "framepreview": {
        const styled = isStyled(block);
        return (
          <div className={`h-full w-full overflow-hidden p-3 ${styled ? "" : "glass-panel rounded-[2rem]"}`} style={styled ? surface(block, { bg: "var(--kiosk-surface)", color: "var(--kiosk-text)", radius: 28 }) : undefined}>
            <div className="flex h-full w-full flex-col items-center justify-center" style={{ containerType: "size" }}>{chosen}</div>
          </div>
        );
      }
      case "back":
        return onBack ? <BackBlock block={block} text="Kembali" onBack={onBack} /> : null;
      case "noframe":
        return <ActionBlock block={block} action={{ text: "Tanpa frame", onClick: onNoFrame }} icon="frame" look="k-btn" />;
      case "next":
        return <ActionBlock block={block} action={{ text: "Lanjut", onClick: onNext, disabled: !canContinue }} icon="arrow-right" look="k-btn k-btn-accent" />;
      default:
        return <CustomBlockContent block={block} />;
    }
  };

  return (
    <>
      {design.showSteps && <StepProgress current="frame" />}
      {design[orientation].map((block) =>
        block.hidden ? null : (
          // The back block stays empty after payment and must not swallow taps.
          <BlockBox key={block.id} block={block} className={block.type === "back" && !onBack ? "pointer-events-none" : ""}>
            {content(block)}
          </BlockBox>
        ),
      )}
    </>
  );
}
