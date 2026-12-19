// A short two-note chime for new chat replies / alerts, generated with the Web Audio API (no audio file to ship).
// Browsers only allow sound after the person has interacted with the page once, so the audio context is unlocked on the first click or
// key press; before that the chime is silently skipped (the popup and tab title still tell them). The on/off choice is remembered.

const KEY = "studiodo-chat-sound";
let ctx: AudioContext | null = null;

export function isChatSoundOn(): boolean {
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
}

export function setChatSound(on: boolean) {
  try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* the choice just is not remembered */ }
}

function audio(): AudioContext | null {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx ??= new Ctor();
    return ctx;
  } catch { return null; }
}

if (typeof window !== "undefined") {
  const unlock = () => { void audio()?.resume().catch(() => undefined); };
  window.addEventListener("pointerdown", unlock, { once: true });
  window.addEventListener("keydown", unlock, { once: true });
}

export function playChime() {
  if (!isChatSoundOn()) return;
  const c = audio();
  if (!c || c.state !== "running") return;
  try {
    const now = c.currentTime;
    [[880, 0], [1175, 0.16]].forEach(([freq, offset]) => {
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.18, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.32);
      osc.connect(gain).connect(c.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.34);
    });
  } catch { /* a missing chime must never break the chat */ }
}

// "Uang masuk" sound for a paid QRIS: a brighter, longer three-note rise than the chat chime so it is recognisable across a booth.
// Its own on/off switch (Admin -> Pembayaran), on by default.
const PAYMENT_KEY = "studiodo-payment-sound";

export function isPaymentSoundOn(): boolean {
  try { return localStorage.getItem(PAYMENT_KEY) !== "off"; } catch { return true; }
}

export function setPaymentSound(on: boolean) {
  try { localStorage.setItem(PAYMENT_KEY, on ? "on" : "off"); } catch { /* the choice just is not remembered */ }
}

export function playPaymentChime(force = false) {
  if (!force && !isPaymentSoundOn()) return;
  const c = audio();
  if (!c) return;
  void c.resume().catch(() => undefined);
  try {
    const now = c.currentTime;
    // C6 - E6 - G6 - C7, each note with a quiet octave shimmer on top, like a till.
    [[1047, 0], [1319, 0.13], [1568, 0.26], [2093, 0.4]].forEach(([freq, offset], i) => {
      const last = i === 3;
      [[freq, 0.22], [freq * 2, 0.06]].forEach(([f, peak]) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = "sine";
        osc.frequency.value = f;
        const end = offset + (last ? 0.9 : 0.34);
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(peak, now + offset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + end);
        osc.connect(gain).connect(c.destination);
        osc.start(now + offset);
        osc.stop(now + end + 0.02);
      });
    });
  } catch { /* a missing sound must never break the payment screen */ }
}
