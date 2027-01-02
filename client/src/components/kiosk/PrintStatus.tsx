import { AnimatePresence, motion } from "framer-motion";

// How far the print is, as a small pill. It never covers the result screen: the guest must be able to scan the QR code and
// use the buttons while the printer works, which can take minutes. Only a failure grows into a card with buttons.

export type PrintStage = "idle" | "preparing" | "sending" | "printing" | "done" | "error";

interface Props {
  stage: PrintStage;
  /** Where to put it; the parent decides, this component only draws. */
  className: string;
  /** What went wrong, and what the guest should do about it. */
  error: string | null;
  hint: string | null;
  onClose: () => void;
  /** Absent when the run may not be tried again. */
  onRetry?: () => void;
}

const TEXT = {
  preparing: "Menyiapkan cetakan…",
  sending: "Mengirim ke printer…",
  printing: "Sedang mencetak…",
  done: "Cetak selesai, ambil di printer",
} as const;

export default function PrintStatus({ stage, className, error, hint, onClose, onRetry }: Props) {
  return (
    <div className={`pointer-events-none flex ${className}`}>
      <AnimatePresence>
        {stage !== "idle" && (
          <motion.div
            key={stage === "error" ? "error" : "progress"}
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 14 }}
            role={stage === "error" ? "alert" : "status"}
            aria-live={stage === "error" ? "assertive" : "polite"}
            className={
              stage === "error"
                ? "pointer-events-auto w-full max-w-sm rounded-2xl border border-red-400/50 bg-canvas p-3 text-left text-fg shadow-2xl"
                : "flex max-w-full items-center gap-2 rounded-full border border-fg/15 bg-canvas/95 py-1.5 pl-2.5 pr-4 text-fg shadow-lg"
            }
          >
            {stage === "error" ? (
              <>
                <p className="text-sm font-bold text-red-500">Print gagal</p>
                <p className="mt-0.5 text-xs leading-snug text-fg/65">{error ?? "Terjadi kesalahan saat mencetak."}</p>
                {hint && <p className="mt-1 text-xs font-semibold leading-snug">{hint}</p>}
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={onClose} className="flex-1 rounded-xl border border-fg/15 px-3 py-2 text-xs font-semibold">Tutup</button>
                  {onRetry && <button type="button" onClick={onRetry} className="flex-1 rounded-xl bg-accent px-3 py-2 text-xs font-semibold text-on-accent">Coba lagi</button>}
                </div>
              </>
            ) : (
              <>
                {stage === "done" ? (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-[10px] font-bold text-white">✓</span>
                ) : (
                  <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-fg/15 border-t-accent" />
                )}
                <span className="truncate text-sm font-semibold">{TEXT[stage]}</span>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
