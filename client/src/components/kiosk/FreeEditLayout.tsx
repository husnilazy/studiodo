import type { ReactNode } from "react";
import { Icon } from "./Icons";
import StepProgress from "./StepProgress";
import { ActionBlock } from "./FreeResultLayout";
import { BlockBox, CustomBlockContent, PILL, TitleBlock, isStyled, surface, textSize, useDesignOrientation } from "./FreeBlocks";
import type { ScreenBlock, ScreenDesign } from "../../../../server/lib/screenDesign";

// The photo editor drawn from the tenant's free layout (see server/lib/screenDesign.ts). Only drawing lives here: the
// picture, the tools and every edit stay in the screen. The picture is a canvas that is repainted only when an edit
// changes, so its block must keep the same elements while the screen is open.

interface Props {
  design: ScreenDesign;
  title: string;
  timer: { text: string; urgent: boolean } | null;
  onNext: () => void;
  /** The picture with its touch layers (drag / pinch a photo, move stickers). */
  picture: ReactNode;
  tabs: ReactNode;
  /** The panel of the open tool; null while the customer has closed it. */
  tools: ReactNode;
  /** Mirror / original, and retaking the selected photo. */
  options: ReactNode;
}

/** A card around a block's content: the kiosk's glass panel until the tenant paints it. */
function Card({ block, className, children }: { block: ScreenBlock; className: string; children: ReactNode }) {
  const styled = isStyled(block);
  return (
    <div className={`h-full w-full overflow-hidden rounded-[1.5rem] ${styled ? "" : "glass-panel"} ${className}`} style={styled ? surface(block, { bg: "var(--kiosk-surface)", color: "var(--kiosk-text)", radius: 24 }) : undefined}>
      {children}
    </div>
  );
}

export default function FreeEditLayout({ design, title, timer, onNext, picture, tabs, tools, options }: Props) {
  const orientation = useDesignOrientation();

  const content = (block: ScreenBlock): ReactNode => {
    switch (block.type) {
      case "title":
        return <TitleBlock block={block} text={title} />;
      case "timer":
        return timer ? (
          <div className="flex h-full w-full items-center justify-center gap-[0.35em] overflow-hidden whitespace-nowrap font-semibold tabular-nums" aria-label="Sisa waktu sesi" style={{ ...surface(block, PILL), ...(timer.urgent ? { background: "#DC2626", color: "#FFFFFF" } : null), fontSize: textSize(block, 40, 20) }}>
            {!block.hideIcon && <span className="flex shrink-0" style={{ width: "1.15em" }}><Icon name="clock" className="h-auto w-full" /></span>}
            {timer.text}
          </div>
        ) : null;
      case "next":
        return <ActionBlock block={block} action={{ text: "Selesai & lanjut", onClick: onNext }} icon="arrow-right" look="k-btn k-btn-accent" />;
      case "preview":
        return isStyled(block) ? <div className="flex h-full w-full flex-col overflow-hidden p-2" style={surface(block, { bg: "transparent", color: "inherit", radius: 28 })}>{picture}</div> : <div className="flex h-full w-full flex-col">{picture}</div>;
      case "tabs":
        return <div className="h-full w-full">{tabs}</div>;
      case "tools":
        return tools ? (
          <div className="flex h-full w-full flex-col">{tools}</div>
        ) : (
          <Card block={block} className="flex items-center justify-center p-4 text-center"><p className="text-sm text-muted">Ketuk salah satu alat untuk mengedit foto.</p></Card>
        );
      case "options":
        return <Card block={block} className="flex flex-col justify-center overflow-y-auto px-3.5 py-2">{options}</Card>;
      default:
        return <CustomBlockContent block={block} />;
    }
  };

  return (
    <>
      {design.showSteps && <StepProgress current="preview" />}
      {design[orientation].map((block) =>
        block.hidden ? null : (
          <BlockBox key={block.id} block={block}>
            {content(block)}
          </BlockBox>
        ),
      )}
    </>
  );
}
