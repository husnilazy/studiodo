import type { Ref } from "react";
import { motion } from "framer-motion";
import { isStyled, surface } from "./FreeBlocks";
import type { ScreenBlock } from "../../../../server/lib/screenDesign";

export interface CaptureFramePreviewData {
  canvasRef: Ref<HTMLCanvasElement>;
  name: string;
  canvasWidth: number;
  canvasHeight: number;
  slots: { x: number; y: number; w: number; h: number; rotation?: number }[];
  /** Photo taken for each photo index ("" / missing = not taken yet). */
  photoUrls: string[];
  /** Frame slot -> photo index (the customer may have rearranged them). */
  photoMap: Record<number, number>;
  /** Index of the photo being taken now. */
  currentSlot: number;
  /** Photos in this session; slots beyond it stay empty. */
  total: number;
}

/**
 * The frame the photos are going into, drawn live (the canvas is filled by SesiFoto's render effect). On top of it each
 * slot says whether it is waiting, being shot now, or done, so a customer can see where the next photo will land.
 * Follows the tenant's block styling and the kiosk theme (glass panel by default, the block's own surface when styled).
 */
export default function CaptureFramePreview({ block, data }: { block: ScreenBlock; data: CaptureFramePreviewData }) {
  const styled = isStyled(block);
  const ratio = data.canvasWidth / Math.max(1, data.canvasHeight);
  const taken = data.slots.filter((_, i) => Boolean(data.photoUrls[data.photoMap[i] ?? i])).length;
  return (
    <div
      className={`flex h-full w-full flex-col overflow-hidden p-2 ${styled ? "" : "glass-panel rounded-3xl"}`}
      style={styled ? surface(block, { bg: "var(--kiosk-surface)", color: "var(--kiosk-text)", radius: 24 }) : undefined}
    >
      <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2 px-1 text-[0.7rem] font-semibold">
        <span className="min-w-0 truncate" title={data.name}>{block.label ?? "Frame"}</span>
        <span className="shrink-0 rounded-full bg-accent/15 px-2 py-0.5 tabular-nums text-accent">{taken}/{data.slots.length}</span>
      </div>
      <div className="relative min-h-0 flex-1" style={{ containerType: "size" }}>
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ aspectRatio: String(ratio), width: `min(100cqw, calc(100cqh * ${ratio}))` }}>
          <canvas ref={data.canvasRef} className="h-full w-full rounded-lg bg-white object-contain shadow-lg ring-1 ring-fg/15" />
          {data.slots.map((slot, index) => {
            const photoIndex = data.photoMap[index] ?? index;
            const done = Boolean(data.photoUrls[photoIndex]);
            const current = !done && photoIndex === data.currentSlot;
            return (
              <div key={index} className="pointer-events-none absolute" style={{ left: `${slot.x * 100}%`, top: `${slot.y * 100}%`, width: `${slot.w * 100}%`, height: `${slot.h * 100}%`, transform: slot.rotation ? `rotate(${slot.rotation}deg)` : undefined }}>
                {current && (
                  <motion.div className="absolute inset-0 rounded-md border-[3px] border-accent bg-accent/15" animate={{ opacity: [0.55, 1, 0.55] }} transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut" }} />
                )}
                {!done && (
                  <span className={`absolute left-1/2 top-1/2 flex h-[min(2.1rem,60%)] min-h-[1.1rem] aspect-square -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-[0.8rem] font-bold shadow ${current ? "bg-accent text-on-accent" : "bg-black/45 text-white"}`}>{photoIndex + 1}</span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
