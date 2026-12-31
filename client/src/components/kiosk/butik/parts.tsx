import { useBoothConfig } from "@/lib/boothConfigStore";
import { formatClock } from "@/lib/useSessionDeadline";

// Small pieces shared by the screens of the "Butik" style (kioskStyle "mono"). Colours come from the theme variables.

/** The studio's own logo, or its name in a hand-signed manner when there is no logo. */
export function BrandLogo({ className = "" }: { className?: string }) {
  const logo = useBoothConfig((s) => s.config.logoUrl);
  const name = useBoothConfig((s) => s.config.brandName);
  return logo
    ? <img src={logo} alt={name} className={`h-[5vh] w-auto max-w-[24vw] object-contain ${className}`} />
    : <span className={`font-display text-[3.4vh] font-medium tracking-tight ${className}`}>{name}</span>;
}

export function TimerChip({ seconds }: { seconds: number }) {
  return (
    <div className="flex items-center gap-[1.4vh] rounded-[1.6vh] border border-fg/15 bg-surface px-[2.4vh] py-[1.3vh] text-[2.2vh] font-semibold tabular-nums text-fg">
      <svg viewBox="0 0 24 24" className="h-[2.4vh] w-[2.4vh]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2 2M9 2h6M18.5 5.5 20 7" /></svg>
      {formatClock(Math.max(0, seconds))}
    </div>
  );
}

export const darkPill = "flex items-center justify-center gap-2 rounded-full bg-fg px-[5vh] py-[2vh] text-[2.2vh] font-medium text-canvas transition active:scale-95 disabled:opacity-35";
