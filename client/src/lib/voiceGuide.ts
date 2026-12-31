// Spoken guidance for guests (files in client/public/voice/, generated once; nothing is fetched at run time).
// A clip that does not exist is simply skipped, so lines can be added later just by dropping in the file.

export const VOICE_CLIPS = ["ready", "lima", "empat", "tiga", "dua", "satu", "selanjutnya", "terakhir", "ulang", "lengkap", "paket", "bayar", "frame", "favorit", "hasil"] as const;
export type VoiceClip = (typeof VOICE_CLIPS)[number];
const DIGITS: VoiceClip[] = ["satu", "dua", "tiga", "empat", "lima"];

const clips = new Map<VoiceClip, HTMLAudioElement>();
const missing = new Set<VoiceClip>();
let playing: HTMLAudioElement | null = null;

/** Loads the files once, so the first line is not late and missing ones are known. */
export function preloadVoice() {
  if (typeof Audio === "undefined" || clips.size > 0) return;
  for (const name of VOICE_CLIPS) {
    const audio = new Audio(`${import.meta.env.BASE_URL}voice/${name}.mp3`);
    audio.preload = "auto";
    audio.onerror = () => missing.add(name);
    clips.set(name, audio);
  }
}

export function hasClip(name: VoiceClip): boolean {
  preloadVoice();
  const audio = clips.get(name);
  return Boolean(audio && !missing.has(name) && audio.readyState > 0);
}

/** Plays a line (cutting off the one before). Returns how long it lasts in ms, 0 when nothing was played. */
export function say(name: VoiceClip): number {
  if (!hasClip(name)) return 0;
  const audio = clips.get(name)!;
  if (playing && playing !== audio) playing.pause();
  playing = audio;
  audio.currentTime = 0;
  void audio.play().catch(() => undefined); // a blocked or broken clip must never hold up the booth
  return Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 1200;
}

export function hushVoice() {
  playing?.pause();
}

/** The spoken digit for a countdown that starts at `total`; null unless every digit of that countdown exists. */
export function countdownClip(n: number, total: number): VoiceClip | null {
  if (n < 1 || n > DIGITS.length) return null;
  return DIGITS.slice(0, Math.min(total, DIGITS.length)).every(hasClip) ? DIGITS[n - 1] : null;
}
