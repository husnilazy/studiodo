import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "./Icons";
import type { DesignOrientation, ScreenBlock } from "../../../../server/lib/screenDesign";

// Pieces shared by every free (UI Builder) screen: where a block sits, how its colors apply, and the tenant's own
// blocks (text, picture, video, running text) that may appear on any screen.

export function useDesignOrientation(): DesignOrientation {
  const read = (): DesignOrientation => (window.innerWidth >= window.innerHeight ? "landscape" : "portrait");
  const [orientation, setOrientation] = useState<DesignOrientation>(read);
  useEffect(() => {
    const onResize = () => setOrientation(read());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return orientation;
}

export const tint = (color: string, opacity: number | undefined) => (opacity === undefined || opacity >= 100 ? color : `color-mix(in srgb, ${color} ${opacity}%, transparent)`);

/** Text that follows the size of its block (container query units). */
export const textSize = (block: ScreenBlock, byHeight: number, byWidth: number) => `calc(min(${byHeight}cqh, ${byWidth}cqw) * ${(block.textScale ?? 100) / 100})`;

export interface Look {
  bg: string;
  color: string;
  radius: number;
}
/** Floating controls: readable on top of a camera or a photo as well as on a plain background. */
export const PILL: Look = { bg: "rgba(10, 12, 20, 0.58)", color: "#FFFFFF", radius: 999 };

export function surface(block: ScreenBlock, look: Look): CSSProperties {
  const borderWidth = block.borderWidth ?? (block.border ? 2 : 0);
  return {
    background: block.bg ? tint(block.bg, block.bgOpacity) : look.bg,
    color: block.color ?? look.color,
    borderRadius: block.radius ?? look.radius,
    borderStyle: "solid",
    borderWidth,
    borderColor: block.border ?? "transparent",
  };
}

/** Untouched blocks keep the kiosk's own look (and the brand theme); a styled block is drawn from its own values. */
export const isStyled = (block: ScreenBlock) => Boolean(block.bg || block.color || block.border || block.borderWidth !== undefined || block.radius !== undefined);

const JUSTIFY = { left: "flex-start", center: "center", right: "flex-end" } as const;
export const alignment = (block: ScreenBlock): CSSProperties => ({ justifyContent: JUSTIFY[block.align ?? "center"], textAlign: block.align ?? "center" });

/** The absolutely placed box of one block; its content sizes itself from this box. */
export function BlockBox({ block, className = "", children }: { block: ScreenBlock; className?: string; children: ReactNode }) {
  return (
    <div data-block={block.type} className={`absolute ${className}`} style={{ left: `${block.x}%`, top: `${block.y}%`, width: `${block.w}%`, height: `${block.h}%`, zIndex: 10 + block.z, containerType: "size" }}>
      {children}
    </div>
  );
}

/** One button filling its block. */
export function BlockButton({ block, icon, text, onClick, disabled, pressed }: { block: ScreenBlock; icon?: string; text: string; onClick: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={pressed} className="flex h-full w-full items-center justify-center gap-[0.4em] overflow-hidden rounded-full px-[4cqw] font-semibold backdrop-blur-md transition disabled:opacity-60" style={{ ...surface(block, PILL), fontSize: textSize(block, 34, 17) }}>
      {icon && !block.hideIcon && <span className="flex shrink-0" style={{ width: "1.25em" }}><Icon name={icon} className="h-auto w-full" /></span>}
      <span className="truncate">{block.label ?? text}</span>
    </button>
  );
}

export function Picture({ block, src, fit = "contain" }: { block: ScreenBlock; src: string; fit?: "contain" | "cover" }) {
  const side = block.align === "left" ? "left center" : block.align === "right" ? "right center" : "center";
  return <img src={src} alt="" draggable={false} className="pointer-events-none h-full w-full" style={{ objectFit: block.fit ?? fit, objectPosition: side, borderRadius: block.radius ?? 0 }} />;
}

/** A strip that scrolls endlessly: the logo and/or words repeat and wrap around without a gap. */
function Marquee({ block }: { block: ScreenBlock }) {
  const unit = (key: string) => (
    <span key={key} className="inline-flex h-full shrink-0 items-center gap-[24cqh] px-[40cqh]">
      {block.image && <img src={block.image} alt="" draggable={false} className="h-[78%] w-auto object-contain" />}
      {block.label && <span className="whitespace-pre font-semibold leading-none">{block.label}</span>}
    </span>
  );
  // Enough copies in each half that one half is always wider than the strip, even for a tiny logo.
  const half = (side: string) => (
    <div className="flex h-full shrink-0 items-center" aria-hidden={side === "b"}>{Array.from({ length: 8 }, (_, i) => unit(`${side}${i}`))}</div>
  );
  return (
    <div className="relative h-full w-full overflow-hidden" style={{ ...surface(block, { bg: "transparent", color: "var(--kiosk-text)", radius: 0 }), fontSize: `calc(55cqh * ${(block.textScale ?? 100) / 100})` }}>
      <div className="studiodo-marquee absolute left-0 top-0 flex h-full w-max items-center" style={{ animationDuration: `${block.speed ?? 25}s`, animationDirection: block.reverse ? "reverse" : "normal" }}>
        {half("a")}
        {half("b")}
      </div>
    </div>
  );
}

export function TitleBlock({ block, text, subtitle }: { block: ScreenBlock; text: string; subtitle?: string }) {
  return (
    <div className="flex h-full w-full flex-col justify-center overflow-hidden" style={{ ...surface(block, { bg: "transparent", color: "var(--kiosk-text)", radius: 12 }), textAlign: block.align ?? "center" }}>
      <span className="line-clamp-2 px-1 font-display font-semibold leading-tight tracking-tight" style={{ fontSize: textSize(block, subtitle ? 44 : 62, 9) }}>{block.label ?? text}</span>
      {subtitle && <span className="line-clamp-2 px-1 leading-snug" style={{ fontSize: textSize(block, 18, 3.4), opacity: 0.68 }}>{subtitle}</span>}
    </div>
  );
}

/** `fixedLabel` replaces the tenant's own wording when the button means something else at that moment. */
export function BackBlock({ block, text, fixedLabel, onBack }: { block: ScreenBlock; text: string; fixedLabel?: string; onBack: () => void }) {
  const styled = isStyled(block);
  return (
    <button
      type="button"
      onClick={onBack}
      className={`flex h-full w-full items-center justify-center gap-[0.4em] overflow-hidden font-semibold ${styled ? "" : "k-btn !min-h-0 !py-0"}`}
      style={{ ...(styled ? surface(block, { bg: "var(--kiosk-surface)", color: "var(--kiosk-text)", radius: 999 }) : null), fontSize: textSize(block, 36, 11), paddingInline: "4cqw" }}
    >
      {!block.hideIcon && <span className="flex shrink-0" style={{ width: "1.2em" }}><Icon name="arrow-left" className="h-auto w-full" /></span>}
      <span className="truncate">{fixedLabel ?? block.label ?? text}</span>
    </button>
  );
}

/** The tenant's own blocks. Returns null for every other type. */
export function CustomBlockContent({ block }: { block: ScreenBlock }) {
  switch (block.type) {
    case "text":
      return (
        <div className="flex h-full w-full items-center overflow-hidden font-medium leading-tight" style={{ ...surface(block, { bg: "transparent", color: "var(--kiosk-text)", radius: 12 }), ...alignment(block), fontSize: textSize(block, 58, 12) }}>
          <span className="line-clamp-3 whitespace-pre-line px-1">{block.label ?? "Teks"}</span>
        </div>
      );
    case "image":
      return block.image ? <Picture block={block} src={block.image} /> : null;
    case "video":
      return block.video ? <video key={block.video} src={block.video} autoPlay muted loop playsInline className="pointer-events-none h-full w-full" style={{ objectFit: block.fit ?? "cover", borderRadius: block.radius ?? 0 }} /> : null;
    case "marquee":
      return <Marquee block={block} />;
    default:
      return null;
  }
}
