import type { ReactNode } from "react";
import StepProgress from "./StepProgress";
import { BackBlock, BlockBox, CustomBlockContent, TitleBlock, useDesignOrientation } from "./FreeBlocks";
import type { ScreenBlock, ScreenDesign } from "../../../../server/lib/screenDesign";

// The "camera view" question drawn from the tenant's free layout (see server/lib/screenDesign.ts).

interface Props {
  design: ScreenDesign;
  title: string;
  /** The two choices, drawn by the screen with the block's skin. */
  renderChoices: (block: ScreenBlock) => ReactNode;
  onBack: () => void;
}

export default function FreeOrientationLayout({ design, title, renderChoices, onBack }: Props) {
  const orientation = useDesignOrientation();
  return (
    <>
      {design.showSteps && <StepProgress current="orientation" />}
      {design[orientation].map((block) =>
        block.hidden ? null : (
          <BlockBox key={block.id} block={block}>
            {block.type === "title" ? (
              <TitleBlock block={block} text={title} subtitle={block.hideDescription ? undefined : "Cara layar menampilkan kamera saat berfoto."} />
            ) : block.type === "back" ? (
              <BackBlock block={block} text="Kembali ke pilih paket" onBack={onBack} />
            ) : block.type === "choices" ? (
              <div className="h-full w-full overflow-y-auto overflow-x-hidden overscroll-contain">
                <div className="flex min-h-full w-full flex-col items-center justify-center py-3">{renderChoices(block)}</div>
              </div>
            ) : (
              <CustomBlockContent block={block} />
            )}
          </BlockBox>
        ),
      )}
    </>
  );
}
