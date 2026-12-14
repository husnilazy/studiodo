import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { motion } from "framer-motion";
import { Icon } from "./Icons";
import StepProgress from "./StepProgress";
import { IS_DESIGNER_PREVIEW } from "@/lib/previewMode";
import CaptureFramePreview, { type CaptureFramePreviewData } from "./CaptureFramePreview";
import { BlockBox, BlockButton, CustomBlockContent, PILL, isStyled, surface, textSize, tint } from "./FreeBlocks";
import { photoColumns, withoutFramePreview, type DesignOrientation, type ScreenBlock, type ScreenDesign } from "../../../../server/lib/screenDesign";
import type { BrandTheme } from "../../../../server/lib/kioskTheme";

// Renders the photo session screen from the tenant's free layout (see server/lib/screenDesign.ts). Only drawing lives
// here: everything a block does is handed in by SesiFoto, so the capture logic is the same for every layout.

export interface FreeCaptureProps {
  design: ScreenDesign;
  orientation: DesignOrientation;
  theme: BrandTheme;
  /** The camera picture with its loading/error/countdown layers. */
  liveSurface: (fit: "cover" | "contain") => ReactNode;
  /** Shown over the live view but never clipped by its shape: popups, notices, the retake banner. */
  liveOverlay: ReactNode;
  flash: boolean;
  photoCount: number;
  renderPhoto: (index: number) => ReactNode;
  photoGridRef: Ref<HTMLDivElement>;
  headline: string;
  counterText: string;
  timer: { text: string; urgent: boolean } | null;
  autoMode: boolean;
  onAutoMode: (auto: boolean) => void;
  /** A countdown or capture is running. */
  busy: boolean;
  zoom: { value: number; min: number; max: number; onStep: (direction: 1 | -1) => void; onReset: () => void };
  mirrored: boolean;
  onMirror: () => void;
  filters: { current: string; order: readonly string[]; labels: Record<string, string>; css: Record<string, string>; onPick: (key: string) => void; open: boolean; setOpen: (open: boolean) => void } | null;
  shutter: { onClick: () => void; disabled: boolean; countdown: number | null; focusing: boolean };
  /** The chosen frame with the photos placed in it; null when the session has no frame. */
  framePreview?: CaptureFramePreviewData | null;
  /** "all" = every photo is taken (the shutter makes way); "early" = the frame is full but shots remain. */
  next: { state: "all" | "early" | null; busy: boolean; onClick: () => void };
}

function Shutter({ block, theme, shutter }: { block: ScreenBlock; theme: BrandTheme; shutter: FreeCaptureProps["shutter"] }) {
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [block.image]);
  const picture = block.image && !imageFailed ? block.image : null;
  const brand = theme.shutter ?? {};
  const shape = block.shape ?? brand.shape ?? "circle";
  const fill = shape === "fill";
  const background = block.bg
    ? tint(block.bg, block.bgOpacity)
    : brand.bg
      ? brand.bg2 ? `linear-gradient(135deg, ${brand.bg}, ${brand.bg2})` : brand.bg
      : picture ? "transparent" : "var(--accent)";
  const counting = shutter.countdown !== null;
  return (
    <div className="flex h-full w-full items-center justify-center">
      <motion.button
        type="button"
        onClick={shutter.onClick}
        disabled={shutter.disabled}
        whileTap={{ scale: 0.92 }}
        aria-label="Ambil foto"
        className={`flex items-center justify-center overflow-hidden font-semibold transition-opacity disabled:cursor-not-allowed ${fill && block.label ? "flex-row gap-[4cqw]" : "flex-col gap-[2cqh]"} ${counting ? "opacity-30" : shutter.disabled ? "opacity-50" : ""} ${shutter.focusing ? "animate-pulse" : ""}`}
        style={{
          width: fill ? "100%" : "min(100cqw, 100cqh)",
          height: fill ? "100%" : "min(100cqw, 100cqh)",
          background,
          color: block.color ?? brand.text ?? "#FFFFFF",
          borderStyle: "solid",
          borderWidth: block.borderWidth ?? (picture ? 0 : 5),
          borderColor: block.border ?? brand.border ?? "#FFFFFF",
          borderRadius: shape === "circle" ? "50%" : shape === "rounded" ? "28%" : shape === "square" ? block.radius ?? 8 : block.radius ?? 999,
          boxShadow: picture ? "none" : "0 10px 28px rgba(0, 0, 0, 0.25)",
        }}
      >
        {picture ? (
          <img src={picture} alt="" onError={() => setImageFailed(true)} className="h-full w-full object-contain" draggable={false} />
        ) : (
          <>
            {!block.hideIcon && <span style={{ width: fill && block.label ? "min(44cqh, 22cqw)" : block.label ? "min(34cqh, 34cqw)" : "min(44cqh, 44cqw)" }}><Icon name="camera" className="h-auto w-full" strokeWidth={1.6} /></span>}
            {block.label && <span className="max-w-full truncate px-[6cqw] leading-none" style={{ fontSize: fill ? textSize(block, 32, 11) : textSize(block, block.hideIcon ? 20 : 13, block.hideIcon ? 20 : 13) }}>{block.label}</span>}
          </>
        )}
      </motion.button>
    </div>
  );
}

function PhotoList({ block, props }: { block: ScreenBlock; props: FreeCaptureProps }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const columns = block.columns || photoColumns(props.photoCount, size.width, size.height);
  const rows = Math.ceil(props.photoCount / columns);
  const plain = !isStyled(block);
  return (
    <div ref={ref} className={`h-full w-full overflow-y-auto overscroll-contain ${plain ? "" : "p-1.5"}`} style={plain ? undefined : surface(block, { bg: "transparent", color: "inherit", radius: 16 })}>
      {/* Tiles share the box; they never get shorter than a finger, so a very long list scrolls instead. */}
      <div ref={props.photoGridRef} className="grid h-full gap-2" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(64px, 1fr))` }}>
        {Array.from({ length: props.photoCount }, (_, index) => props.renderPhoto(index))}
      </div>
    </div>
  );
}

function BlockContent({ block, props }: { block: ScreenBlock; props: FreeCaptureProps }): ReactNode {
  switch (block.type) {
    case "shutter":
      return props.next.state === "all" ? null : <Shutter block={block} theme={props.theme} shutter={props.shutter} />;
    case "photos":
      return <PhotoList block={block} props={props} />;
    case "title":
      return (
        <div className="flex h-full w-full items-center justify-center overflow-hidden text-center font-display font-semibold leading-tight" style={{ ...surface(block, { bg: "transparent", color: "var(--kiosk-text)", radius: 12 }), fontSize: textSize(block, 58, 12) }}>
          <span className="line-clamp-3 px-1">{block.label ?? props.headline}</span>
        </div>
      );
    case "counter":
    case "timer": {
      if (block.type === "timer" && !props.timer) return null;
      const urgent = block.type === "timer" && props.timer?.urgent;
      return (
        <div className="flex h-full w-full items-center justify-center gap-[0.35em] overflow-hidden whitespace-nowrap font-semibold tabular-nums backdrop-blur-md" style={{ ...surface(block, PILL), ...(urgent ? { background: "#DC2626", color: "#FFFFFF" } : null), fontSize: textSize(block, 42, 20) }}>
          {!block.hideIcon && <span className="flex shrink-0" style={{ width: "1.15em" }}><Icon name={block.type === "timer" ? "clock" : "camera"} className="h-auto w-full" /></span>}
          {block.type === "timer" ? props.timer!.text : props.counterText}
        </div>
      );
    }
    case "framepreview":
      return props.framePreview ? <CaptureFramePreview block={block} data={props.framePreview} /> : null;
    case "mode":
      return (
        <div className="flex h-full w-full gap-1 overflow-hidden p-1 font-semibold backdrop-blur-md" role="group" aria-label="Mode jepret" style={{ ...surface(block, PILL), fontSize: textSize(block, 32, 8) }}>
          {([[true, "Otomatis"], [false, "Manual"]] as const).map(([value, label]) => (
            // rounded-full keeps the brand theme's corner rule off these segments: they follow the block's own rounding.
            <button key={label} type="button" onClick={() => props.onAutoMode(value)} disabled={props.busy} aria-pressed={props.autoMode === value} className={`min-w-0 flex-1 truncate rounded-full transition disabled:opacity-60 ${props.autoMode === value ? "bg-accent text-on-accent shadow" : ""}`} style={{ borderRadius: block.radius ?? 999 }}>
              {label}
            </button>
          ))}
        </div>
      );
    case "zoom": {
      const { value, min, max, onStep, onReset } = props.zoom;
      return (
        <div className="flex h-full w-full items-stretch overflow-hidden font-semibold backdrop-blur-md" role="group" aria-label="Zoom kamera" style={{ ...surface(block, PILL), fontSize: textSize(block, 40, 13) }}>
          <button type="button" onClick={() => onStep(-1)} disabled={props.busy || value <= min} aria-label="Zoom out" className="flex-1 rounded-full text-[1.5em] leading-none disabled:opacity-35">−</button>
          <button type="button" onClick={onReset} disabled={props.busy || value === 1} aria-label="Reset zoom" className="flex-1 rounded-full tabular-nums">{value.toFixed(2).replace(/\.?0+$/, "")}×</button>
          <button type="button" onClick={() => onStep(1)} disabled={props.busy || value >= max} aria-label="Zoom in" className="flex-1 rounded-full text-[1.5em] leading-none disabled:opacity-35">+</button>
        </div>
      );
    }
    case "mirror":
      return <BlockButton block={block} icon="mirror" text={props.mirrored ? "Mirror" : "Mirror off"} onClick={props.onMirror} pressed={props.mirrored} />;
    case "filter": {
      const filters = props.filters;
      if (!filters) return null;
      return <BlockButton block={block} icon="sparkles" text={filters.current === "normal" ? "Filter" : filters.labels[filters.current]} onClick={() => filters.setOpen(!filters.open)} pressed={filters.open} />;
    }
    case "continue": {
      if (!props.next.state) return null;
      const text = props.next.busy ? "Menyimpan…" : block.label ?? "Lanjut ke hasil";
      return isStyled(block) ? (
        <BlockButton block={{ ...block, label: text }} icon="arrow-right" text={text} onClick={props.next.onClick} disabled={props.next.busy} />
      ) : (
        <button type="button" onClick={props.next.onClick} disabled={props.next.busy} className="k-btn k-btn-accent !min-h-0 h-full w-full !px-2 !py-0" style={{ fontSize: textSize(block, 34, 10) }}>
          <span className="truncate">{text}</span>
        </button>
      );
    }
    default:
      return <CustomBlockContent block={block} />;
  }
}

function LiveBlock({ block, props }: { block: ScreenBlock; props: FreeCaptureProps }) {
  const shape = block.shape ?? "fill";
  const radius = block.radius ?? 24;
  const clip: CSSProperties =
    shape === "circle"
      ? { width: "min(100cqw, 100cqh)", height: "min(100cqw, 100cqh)", borderRadius: "50%" }
      : { width: "100%", height: "100%", borderRadius: shape === "arch" ? `50cqw 50cqw ${radius}px ${radius}px` : radius };
  return (
    <>
      <div className="flex h-full w-full items-center justify-center">
        <motion.div
          animate={{ scale: props.flash ? 1.02 : 1 }}
          transition={{ duration: props.flash ? 0.18 : 0.4 }}
          className="relative overflow-hidden bg-[#0b0d16]"
          style={{ ...clip, borderStyle: "solid", borderWidth: block.borderWidth ?? (block.border ? 4 : 0), borderColor: block.border ?? "transparent" }}
        >
          {props.liveSurface(block.fit ?? "cover")}
          {/* A transparent picture laid over the camera (a booth frame, a mascot …). */}
          {block.image && <img src={block.image} alt="" draggable={false} className="pointer-events-none absolute inset-0 z-[25] h-full w-full object-fill" />}
        </motion.div>
      </div>
      {props.liveOverlay}
    </>
  );
}

// In the editor no frame is chosen, so the block shows a stand-in the tenant can see and arrange.
const SAMPLE_FRAME: Omit<CaptureFramePreviewData, "canvasRef"> = {
  name: "Frame", canvasWidth: 400, canvasHeight: 1200, photoUrls: [], photoMap: {}, currentSlot: 0, total: 3,
  slots: [0, 1, 2].map((i) => ({ x: 0.07, y: 0.03 + i * 0.31, w: 0.86, h: 0.28 })),
};

export default function FreeCaptureLayout(input: FreeCaptureProps) {
  const sample = !input.framePreview && IS_DESIGNER_PREVIEW;
  const props: FreeCaptureProps = sample ? { ...input, framePreview: { ...SAMPLE_FRAME, canvasRef: null } } : input;
  const blocks = props.framePreview ? props.design[props.orientation] : withoutFramePreview(props.design[props.orientation]);
  const filters = props.filters;
  return (
    <>
      {props.design.showSteps && <StepProgress current="capture" />}
      {blocks.map((block) =>
        block.hidden ? null : (
          // The continue block is empty until it is needed (and the shutter once all is shot): no taps may get stuck in them.
          <BlockBox key={block.id} block={block} className={(block.type === "continue" && !props.next.state) || (block.type === "shutter" && props.next.state === "all") ? "pointer-events-none" : ""}>
            {block.type === "live" ? <LiveBlock block={block} props={props} /> : <BlockContent block={block} props={props} />}
          </BlockBox>
        ),
      )}
      {filters?.open && (
        <div className="absolute inset-0 z-[70] flex items-end justify-center bg-black/30 p-4" onClick={() => filters.setOpen(false)}>
          <div className="flex max-w-full gap-2 overflow-x-auto rounded-3xl bg-black/75 p-3 backdrop-blur-xl" onClick={(event) => event.stopPropagation()}>
            {filters.order.map((key) => (
              <button key={key} type="button" onClick={() => { filters.onPick(key); filters.setOpen(false); }} aria-pressed={filters.current === key} className={`min-w-[5rem] shrink-0 rounded-2xl border p-2 text-center text-white ${filters.current === key ? "border-white bg-white/20" : "border-white/20 bg-white/5"}`}>
                <span className="block h-10 rounded-xl bg-white/35" style={{ filter: filters.css[key] }} />
                <span className="mt-1.5 block text-xs font-semibold">{filters.labels[key]}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
