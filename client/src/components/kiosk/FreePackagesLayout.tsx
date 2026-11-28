import type { CSSProperties, ReactNode } from "react";
import StepProgress from "./StepProgress";
import { BackBlock, BlockBox, CustomBlockContent, TitleBlock, isStyled, tint, useDesignOrientation } from "./FreeBlocks";
import type { ScreenBlock, ScreenDesign } from "../../../../server/lib/screenDesign";

// The package picker drawn from the tenant's free layout (see server/lib/screenDesign.ts). The package cards themselves
// stay the kiosk's own (add-ons, print sheet, one-price mode all keep working); the list block only gives them a skin.

export interface CardSkin {
  /** Set only when the tenant painted the cards; undefined keeps the style's glass card (and the brand theme). */
  card?: CSSProperties;
  priceColor?: string;
  /** Set only when the tenant painted or reshaped the "choose" button. */
  button?: CSSProperties;
  buttonLabel?: string;
  hideImage?: boolean;
  hideDescription?: boolean;
  hideFeatures?: boolean;
}

export function cardSkin(block: ScreenBlock): CardSkin {
  const painted = isStyled(block);
  const borderWidth = block.borderWidth ?? (block.border ? 2 : undefined);
  const button = block.buttonBg || block.buttonColor || block.buttonRadius !== undefined;
  return {
    card: painted
      ? {
          // Only what the tenant chose; the rest comes from the plain card underneath.
          background: block.bg ? tint(block.bg, block.bgOpacity) : "var(--kiosk-surface)",
          color: block.color,
          borderStyle: "solid",
          borderWidth: borderWidth ?? 1,
          borderColor: block.border ?? "transparent",
          borderRadius: block.radius ?? 28,
          // Secondary lines (description, feature notes) follow the card's text color so they stay readable on it.
          // Fields and chips inside the card sit on the card color, so text in them stays visible on a dark card.
          ...(block.bg ? ({ "--kiosk-surface": block.bg } as CSSProperties) : null),
          ...(block.color ? ({ "--kiosk-muted": `color-mix(in srgb, ${block.color} 72%, transparent)`, "--kiosk-text": block.color } as CSSProperties) : null),
        }
      : undefined,
    priceColor: block.priceColor,
    button: button ? { background: block.buttonBg ?? "var(--accent)", color: block.buttonColor ?? "#FFFFFF", borderRadius: block.buttonRadius ?? 999, border: "none" } : undefined,
    buttonLabel: block.label,
    hideImage: block.hideImage,
    hideDescription: block.hideDescription,
    hideFeatures: block.hideFeatures,
  };
}

interface Props {
  design: ScreenDesign;
  headline: string;
  onBack: () => void;
  /** The package list with its loading / empty / event states, drawn by the screen itself. */
  renderList: (block: ScreenBlock) => ReactNode;
}

export default function FreePackagesLayout({ design, headline, onBack, renderList }: Props) {
  const orientation = useDesignOrientation();
  return (
    <div className="kinetic-page relative h-full min-h-0 w-full overflow-hidden">
      {design.showSteps && <StepProgress current="packages" />}
      {design[orientation].map((block) => {
        if (block.hidden) return null;
        return (
          <BlockBox key={block.id} block={block}>
            {block.type === "title" ? (
              <TitleBlock block={block} text={headline} />
            ) : block.type === "back" ? (
              <BackBlock block={block} text="Kembali ke awal" onBack={onBack} />
            ) : block.type === "packages" ? (
              // Scrolls inside its box; centered while everything fits.
              <div className="h-full w-full overflow-y-auto overflow-x-hidden overscroll-contain">
                <div className="flex min-h-full w-full flex-col items-center justify-center gap-4">{renderList(block)}</div>
              </div>
            ) : (
              <CustomBlockContent block={block} />
            )}
          </BlockBox>
        );
      })}
    </div>
  );
}
