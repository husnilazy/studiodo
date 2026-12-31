import { useEffect } from "react";
import { useHashLocation } from "wouter/use-hash-location";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { hushVoice, preloadVoice, say, type VoiceClip } from "@/lib/voiceGuide";

const BY_SCREEN: Record<string, VoiceClip> = { "/paket": "paket", "/bayar": "bayar", "/frame": "frame", "/hasil": "hasil" };

/** Says one line when a customer screen opens (only with "Panduan suara" switched on). */
export default function VoiceGuide() {
  const [location] = useHashLocation();
  const enabled = useBoothConfig((s) => s.config.voiceGuide);

  useEffect(() => { if (enabled) preloadVoice(); }, [enabled]);
  useEffect(() => {
    const clip = BY_SCREEN[location];
    if (!enabled || !clip) return;
    const timer = window.setTimeout(() => say(clip), 600);
    return () => { window.clearTimeout(timer); hushVoice(); };
  }, [location, enabled]);
  return null;
}
