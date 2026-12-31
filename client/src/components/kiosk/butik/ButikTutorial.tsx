import type { ReactNode } from "react";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { BrandLogo, darkPill } from "./parts";

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

const PackageIcon = () => (
  <svg viewBox="0 0 80 32" className="h-[5vh] w-auto" {...stroke}>
    <circle cx="18" cy="16" r="13" strokeDasharray="2.5 3" /><path d="M12 16h12" />
    <circle cx="60" cy="16" r="13" strokeDasharray="2.5 3" /><path d="M54 16h12M60 10v12" />
  </svg>
);
const PayIcon = () => (
  <svg viewBox="0 0 132 34" className="h-[5vh] w-auto" {...stroke}>
    <path d="M4 8h38v6a4 4 0 0 0 0 8v6H4v-6a4 4 0 0 0 0-8z" transform="rotate(-6 23 18)" />
    <path d="M10 22h4M18 22h4M26 22h4M10 13h10M31 8v20M26 8c0-4 5-4 5 0 0-4 5-4 5 0" transform="rotate(-6 23 18)" />
    <path d="M56 9V4h6M124 4h6v5M130 25v5h-6M62 30h-6v-5" strokeWidth="1.4" />
    <text x="93" y="25" textAnchor="middle" fontSize="23" fontWeight="800" fill="currentColor" stroke="none" style={{ letterSpacing: "-0.5px" }}>QRIS</text>
  </svg>
);
const StripIcon = () => (
  <svg viewBox="0 0 52 64" className="h-[7vh] w-auto" fill="currentColor">
    {[{ x: 3, r: 0 }, { x: 28, r: 6 }].map(({ x, r }) => (
      <g key={x} transform={`rotate(${r} ${x + 10} 32)`}>
        <rect x={x} y="3" width="20" height="58" rx="1" />
        {[0, 1, 2].map((i) => <rect key={i} x={x + 2.5} y={8 + i * 13} width="15" height="10.5" fill="var(--kiosk-surface)" />)}
      </g>
    ))}
  </svg>
);
const QrIcon = () => (
  <svg viewBox="0 0 40 40" className="h-[5.6vh] w-auto" {...stroke}>
    <path d="M2 9V2h7M31 2h7v7M38 31v7h-7M9 38H2v-7" />
    <path d="M8 8h9v9H8zM23 8h9v9h-9zM8 23h9v9H8zM11.5 11.5h2v2h-2zM26.5 11.5h2v2h-2zM11.5 26.5h2v2h-2zM23 23h4v4h-4zM30 23h2M23 31h2M29 29h3v3h-3z" />
  </svg>
);

/** A file folder with a tab, drawn once and scaled as a whole so its curves never stretch. */
function Folder({ icon, text, high }: { icon: ReactNode; text: string; high: boolean }) {
  return (
    <li className={`relative aspect-[256/212] w-[44vw] landscape:w-[21vw] ${high ? "landscape:-translate-y-[13vh]" : ""}`}>
      <svg viewBox="0 0 256 212" className="absolute inset-0 h-full w-full drop-shadow-[0_10px_22px_rgba(20,24,33,0.06)]" aria-hidden>
        <path d="M1 22Q1 1 22 1H86C104 1 108 39 130 39H234Q255 39 255 60V190Q255 211 234 211H22Q1 211 1 190Z" fill="var(--kiosk-surface)" stroke="color-mix(in srgb, var(--kiosk-text) 11%, transparent)" />
      </svg>
      <div className="relative flex h-full flex-col items-center justify-center gap-[2.4vh] px-[8%] pt-[12%] text-center">
        {icon}
        <p className="text-[clamp(12px,1.9vh,18px)] leading-relaxed">{text}</p>
      </div>
    </li>
  );
}

const Arrow = ({ d, head, className }: { d: string; head: string; className: string }) => (
  <svg viewBox="0 0 74 48" className={`pointer-events-none absolute hidden w-[5.6vw] landscape:block ${className}`} {...stroke} strokeWidth={1.4} aria-hidden><path d={d} /><path d={head} /></svg>
);

export default function ButikTutorial({ hasPackages, onBack, onContinue }: { hasPackages: boolean; onBack: () => void; onContinue: () => void }) {
  const events = useBoothConfig((s) => s.config.eventEnabled);
  return (
    <div className="kinetic-page relative flex h-full w-full flex-col items-center overflow-hidden text-fg">
      <button type="button" onClick={onBack} className="absolute left-[5vw] top-[5vh] z-10 flex items-center gap-2 text-[2.1vh]">
        <svg viewBox="0 0 24 24" className="h-[2.4vh] w-[2.4vh]" {...stroke}><path d="M19 12H5M11 18l-6-6 6-6" /></svg>Kembali
      </button>
      <h1 className="mt-[14vh] px-6 text-center font-display text-[4vh] font-normal">Beberapa langkah saja untuk momen terbaikmu</h1>
      <div className="flex w-full flex-1 items-center justify-center">
        <div className="relative landscape:mt-[9vh]">
          <ol className="grid grid-cols-2 gap-[2vh] landscape:flex landscape:gap-0 landscape:[&>li:not(:first-child)]:-ml-[0.9vw]">
            <Folder icon={<PackageIcon />} high={false} text={hasPackages && !events ? "Mulai dengan memilih paket foto yang kamu suka." : "Siapkan gaya terbaikmu, lalu kita mulai."} />
            <Folder icon={<PayIcon />} high text="Masukkan kode voucher kalau punya, lalu scan QRIS untuk membayar." />
            <Folder icon={<StripIcon />} high={false} text="Pilih frame. Bergaya! Lalu tambahkan filter favoritmu." />
            <Folder icon={<QrIcon />} high text="Jangan lupa scan QR di akhir untuk menyimpan fotomu." />
          </ol>
          <Arrow className="left-[12vw] -top-[10vh]" d="M4 44C16 18 38 8 68 10" head="M61 4l8 6-8 7" />
          <Arrow className="left-[31.5vw] top-[calc(100%-9vh)]" d="M4 6C16 32 38 42 68 40" head="M61 34l8 6-8 7" />
          <Arrow className="right-[9vw] top-[calc(100%-11vh)]" d="M4 44C34 42 56 28 68 6" head="M59 9l10-5 2 11" />
        </div>
      </div>
      <BrandLogo className="absolute bottom-[6vh] left-[5vw]" />
      <button type="button" onClick={onContinue} className={`${darkPill} absolute bottom-[5vh] right-[5vw]`}>Lanjut</button>
    </div>
  );
}
