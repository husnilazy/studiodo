import type { CSSProperties, ReactNode } from "react";
import StepProgress from "./StepProgress";
import { BackBlock, BlockBox, CustomBlockContent, TitleBlock, isStyled, surface, textSize, useDesignOrientation } from "./FreeBlocks";
import { cardSkin } from "./FreePackagesLayout";
import type { ScreenBlock, ScreenDesign } from "../../../../server/lib/screenDesign";

// The payment screen drawn from the tenant's free layout (see server/lib/screenDesign.ts). Only drawing lives here: the
// choices, the voucher form and every payment step come from the screen itself. Full-screen layers (QRIS, keyboard,
// scanner, PIN) must stay OUTSIDE the blocks — a block box would trap them inside itself.

export interface PaySkin {
  card?: CSSProperties;
  /** Color of the icons on the choices. */
  accentColor?: string;
  button?: CSSProperties;
  startLabel?: string;
  qrisLabel?: string;
  voucherLabel?: string;
  cashLabel?: string;
  hideDescription?: boolean;
  /** Choices as full-width rows instead of tiles side by side. */
  rows?: boolean;
}

export function paySkin(block: ScreenBlock): PaySkin {
  const shared = cardSkin(block);
  return {
    card: shared.card,
    accentColor: block.priceColor,
    button: shared.button,
    startLabel: block.label,
    qrisLabel: block.qrisLabel,
    voucherLabel: block.voucherLabel,
    cashLabel: block.cashLabel,
    hideDescription: block.hideDescription,
    rows: block.cardLayout === "list",
  };
}

export interface TotalInfo {
  caption: string;
  amount: string;
  /** The price before a voucher, shown struck through. */
  before: string | null;
}

function TotalBlock({ block, total }: { block: ScreenBlock; total: TotalInfo }) {
  const styled = isStyled(block);
  return (
    <div className={`flex h-full w-full flex-col items-center justify-center gap-[2cqh] overflow-hidden px-[4cqw] text-center ${styled ? "" : "glass-panel rounded-3xl"}`} style={styled ? surface(block, { bg: "var(--kiosk-surface)", color: "var(--kiosk-text)", radius: 24 }) : undefined}>
      <span className="line-clamp-2 font-bold uppercase leading-tight tracking-wider" style={{ fontSize: textSize(block, 13, 4.2), opacity: 0.68 }}>{total.caption}</span>
      <span className="whitespace-nowrap font-display font-semibold leading-none tracking-tight text-accent" style={{ fontSize: textSize(block, 42, 13), color: block.priceColor }}>{total.amount}</span>
      {total.before && <span className="leading-none line-through" style={{ fontSize: textSize(block, 12, 4), opacity: 0.6 }}>{total.before}</span>}
    </div>
  );
}

interface Props {
  design: ScreenDesign;
  title: string;
  subtitle: string;
  total: TotalInfo;
  /** Everything the customer pays with: free start, the choices, the voucher form, notices and errors. */
  renderMethods: (block: ScreenBlock) => ReactNode;
  onBack: () => void;
  /** Set while "back" leads somewhere else than the previous screen (leaving the voucher form). */
  backLabel?: string;
  /** The on-screen keyboard covers the lower half: the payment block moves above it until it closes. */
  keyboardOpen: boolean;
}

export default function FreePaymentLayout({ design, title, subtitle, total, renderMethods, onBack, backLabel, keyboardOpen }: Props) {
  const orientation = useDesignOrientation();
  return (
    <>
      {design.showSteps && <StepProgress current="payment" />}
      {design[orientation].map((block) => {
        if (block.hidden) return null;
        const lifted = keyboardOpen && block.type === "methods";
        return (
          // The box changes place, never the element: the voucher field keeps its focus and text.
          <BlockBox key={block.id} block={lifted ? { ...block, x: 3, y: 8, w: 94, h: 44, z: 28 } : block} className={lifted ? "rounded-3xl bg-canvas shadow-2xl" : ""}>
            {block.type === "title" ? (
              <TitleBlock block={block} text={title} subtitle={block.hideDescription ? undefined : subtitle} />
            ) : block.type === "total" ? (
              <TotalBlock block={block} total={total} />
            ) : block.type === "back" ? (
              <BackBlock block={block} text="Kembali" fixedLabel={backLabel} onBack={onBack} />
            ) : block.type === "methods" ? (
              <div className="h-full w-full overflow-y-auto overflow-x-hidden overscroll-contain px-1">
                <div className="flex min-h-full w-full flex-col items-center justify-center gap-4 py-1">{renderMethods(block)}</div>
              </div>
            ) : (
              <CustomBlockContent block={block} />
            )}
          </BlockBox>
        );
      })}
    </>
  );
}
