// One press, one print. A customer must not get more paper than their session includes by tapping the print button again.
//
// A "run" is one thing that may be printed once: the session's own prints, or one paid purchase of extra sheets. It lives
// in this module, not in the screen, so it holds even when the result screen is drawn again; the session itself is kept
// in memory too, so both are forgotten together.
//
// A run opens again ONLY when nothing reached the printer. Once Windows has accepted a job it is never sent again, even if
// the printer then runs out of paper: that job is still in the queue and prints by itself once the printer is fixed.

/** How often a run that never reached the printer may be tried, the first press included. */
export const MAX_PRINT_ATTEMPTS = 3;

/** ready: may print · sending: in progress · sent: the printer has it · blocked: failed too often, staff must look. */
export type PrintRunState = "ready" | "sending" | "sent" | "blocked";

interface Run {
  state: PrintRunState;
  /** Jobs the printer has accepted (a bundle package has one job per paper size). */
  sentJobs: number;
  attempts: number;
}

const runs = new Map<string, Run>();
const fresh = (): Run => ({ state: "ready", sentJobs: 0, attempts: 0 });

export const printRunState = (key: string): PrintRunState => runs.get(key)?.state ?? "ready";

/**
 * Locks the run and returns the index of the first job still to send, or null when it may not print.
 * Locking happens here and now, so two taps in the same instant cannot both get through.
 */
export function beginPrintRun(key: string): number | null {
  const run = runs.get(key) ?? fresh();
  if (run.state !== "ready") return null;
  runs.set(key, { ...run, state: "sending", attempts: run.attempts + 1 });
  return run.sentJobs;
}

export function markJobSent(key: string): void {
  const run = runs.get(key);
  if (run) run.sentJobs += 1;
}

/** Every job is with the printer: closed for good. */
export function closePrintRun(key: string): void {
  const run = runs.get(key) ?? fresh();
  runs.set(key, { ...run, state: "sent" });
}

/** A job could not be handed to the printer. Opens the run again for the jobs not sent yet, a limited number of times. */
export function failPrintRun(key: string): PrintRunState {
  const run = runs.get(key);
  if (!run || run.state !== "sending") return printRunState(key);
  run.state = run.attempts >= MAX_PRINT_ATTEMPTS ? "blocked" : "ready";
  return run.state;
}

export function resetPrintRuns(): void {
  runs.clear();
}
