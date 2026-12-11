import { useEffect, useState } from "react";
import { Icon } from "./Icons";
import { BlockBox, CustomBlockContent, Picture, alignment, isStyled, surface, textSize, tint, useDesignOrientation } from "./FreeBlocks";
import type { BoothConfig } from "@/lib/boothConfigStore";
import type { ScreenBlock, ScreenDesign } from "../../../../server/lib/screenDesign";

// The start screen drawn from the tenant's free layout (see server/lib/screenDesign.ts). Texts and pictures come from the
// booth's settings unless a block brings its own; a block with nothing to show draws nothing.

/** Font size that keeps a line of `length` characters inside its box, switching to two smaller lines when very long. */
const fitText = (block: ScreenBlock, length: number, oneLine: number, byWidth: number) =>
  length > 28 ? textSize(block, oneLine * 0.62, (byWidth * 2) / length) : textSize(block, oneLine, byWidth / Math.max(length, 8));

function StartButton({ block, text, onStart }: { block: ScreenBlock; text: string; onStart: () => void }) {
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [block.image]);
  const press = (event: React.MouseEvent) => {
    event.stopPropagation(); // the screen itself may also start on a tap
    onStart();
  };
  if (block.image && !imageFailed) {
    return (
      <button type="button" onClick={press} aria-label={text} className="h-full w-full">
        <img src={block.image} alt="" onError={() => setImageFailed(true)} draggable={false} className="h-full w-full object-contain" />
      </button>
    );
  }
  const styled = isStyled(block);
  const label = block.label ?? text;
  return (
    <button
      type="button"
      onClick={press}
      className={`flex h-full w-full items-center justify-center gap-[0.5em] overflow-hidden font-semibold ${styled ? "shadow-lg" : "k-btn k-btn-accent !min-h-0 !py-0"}`}
      style={{ ...(styled ? surface(block, { bg: "var(--accent)", color: "#FFFFFF", radius: 999 }) : null), fontSize: fitText(block, label.length + 4, 38, 150), paddingInline: "4cqw" }}
    >
      {!block.hideIcon && <span className="flex shrink-0" style={{ width: "1.25em" }}><Icon name="camera" className="h-auto w-full" /></span>}
      <span className="truncate">{label}</span>
    </button>
  );
}

function IdleBlock({ block, config, onStart }: { block: ScreenBlock; config: BoothConfig; onStart: () => void }) {
  switch (block.type) {
    case "logo": {
      if (!block.image && config.idleLogoVideoUrl) {
        return <video src={config.idleLogoVideoUrl} autoPlay muted loop playsInline className="h-full w-full object-contain" />;
      }
      const src = block.image ?? config.logoUrl;
      return src ? <Picture block={block} src={src} /> : null;
    }
    case "headline":
    case "subheadline": {
      const headline = block.type === "headline";
      const text = (block.label ?? (headline ? config.idleHeadline : config.idleSubheadline) ?? "").trim();
      if (!text) return null;
      return (
        <div
          // The theme's title color only applies while the block has no color of its own.
          className={`flex h-full w-full items-center overflow-hidden leading-[1.1] ${headline ? `font-display font-semibold ${block.color ? "" : "kinetic-title"}` : ""}`}
          style={{ ...surface(block, { bg: "transparent", color: headline ? "var(--kiosk-text)" : "var(--kiosk-muted)", radius: 12 }), ...alignment(block), fontSize: headline ? fitText(block, text.length, 66, 170) : fitText(block, text.length, 52, 185) }}
        >
          <span className="line-clamp-2 px-[0.5cqw]">{text}</span>
        </div>
      );
    }
    case "start":
      return <StartButton block={block} text={config.idleStartText || "Sentuh layar untuk mulai"} onStart={onStart} />;
    case "promo": {
      const text = (block.label ?? config.promoText ?? "").trim();
      if (!text) return null;
      const styled = isStyled(block);
      return (
        <div className={`flex h-full w-full items-center justify-center gap-[0.5em] overflow-hidden px-[3cqw] font-semibold ${styled ? "" : "glass-panel rounded-full"}`} style={{ ...(styled ? surface(block, { bg: "rgba(10, 12, 20, 0.58)", color: "#FFFFFF", radius: 999 }) : null), ...alignment(block), fontSize: fitText(block, text.length + 3, 38, 165) }}>
          {!block.hideIcon && <span className="flex shrink-0 text-accent" style={{ width: "1.2em" }}><Icon name="sparkles" className="h-auto w-full" /></span>}
          <span className="line-clamp-2">{text}</span>
        </div>
      );
    }
    case "banner": {
      const src = block.image ?? (config.idleBannerEnabled ? config.idleBannerUrl : null);
      return src ? <Picture block={block} src={src} /> : null;
    }
    default:
      return <CustomBlockContent block={block} />;
  }
}

export default function FreeIdleLayout({ design, config, onStart }: { design: ScreenDesign; config: BoothConfig; onStart: () => void }) {
  const orientation = useDesignOrientation();
  return (
    <>
      {config.idleCoverUrl && (
        <>
          {config.idleCoverType === "video" ? (
            <video src={config.idleCoverUrl} autoPlay muted loop playsInline className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <img src={config.idleCoverUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
          )}
          <div className="absolute inset-0" style={{ background: tint("#000000", design.coverDim ?? 30) }} />
        </>
      )}
      {design[orientation].map((block) =>
        block.hidden ? null : (
          <BlockBox key={block.id} block={block}>
            <IdleBlock block={block} config={config} onStart={onStart} />
          </BlockBox>
        ),
      )}
    </>
  );
}
