import { motion, useMotionValue, useTransform, animate } from "framer-motion";
import { useRef } from "react";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { BrandLogo } from "./parts";

/** Start screen: a line of copy over the studio's name, and a slider to begin (a tap anywhere works too). */
export default function ButikIdle({ headline, onStart }: { headline: string; onStart: () => void }) {
  const config = useBoothConfig((s) => s.config);
  const track = useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const fade = useTransform(x, [0, 140], [1, 0.15]);
  const dragged = useRef(false);

  return (
    <div
      role="button" tabIndex={0} aria-label={config.idleStartText || "Geser untuk mulai"}
      onClick={() => { if (!dragged.current) onStart(); dragged.current = false; }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onStart(); }}
      className="k-idle kinetic-page relative flex h-full w-full cursor-pointer select-none flex-col items-center justify-center overflow-hidden text-center"
    >
      {config.idleCoverUrl && (config.idleCoverType === "video"
        ? <video src={config.idleCoverUrl} autoPlay muted loop playsInline className="absolute inset-0 h-full w-full object-cover" />
        : <img src={config.idleCoverUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />)}
      {config.idleCoverUrl && <div className="absolute inset-0 bg-black/45" />}
      <div className="relative z-10 flex flex-col items-center">
        {headline && <p className="font-display text-[4.6vh] font-light">{headline}</p>}
        <div className="mt-[2vh]">
          {config.logoUrl
            ? <BrandLogo className="!h-[16vh] !max-w-[60vw]" />
            : <span className="font-display text-[14vh] font-medium leading-none tracking-tight">{config.brandName}</span>}
        </div>
      </div>
      <div ref={track} className="absolute bottom-[11vh] z-10 flex w-[clamp(280px,30vw,420px)] items-center rounded-full bg-surface p-[0.9vh] text-fg">
        <motion.div
          drag="x" dragConstraints={track} dragElastic={0} dragMomentum={false} style={{ x }}
          onDragStart={() => { dragged.current = true; }}
          onDragEnd={() => {
            const width = track.current?.offsetWidth ?? 300;
            if (x.get() > width * 0.45) onStart();
            void animate(x, 0, { duration: 0.25 });
          }}
          className="flex h-[6.6vh] w-[9vh] shrink-0 items-center justify-center rounded-full bg-fg text-[3vh] font-semibold text-canvas"
        >
          <span aria-hidden>»</span>
        </motion.div>
        <motion.span style={{ opacity: fade }} className="flex-1 pr-[5vh] text-[2.2vh] text-fg/60">{config.idleStartText || "Geser untuk mulai"}</motion.span>
      </div>
    </div>
  );
}
