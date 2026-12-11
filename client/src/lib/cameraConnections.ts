import type { DetectedCamera, TetherBridgeHealth } from "@/lib/camera";

// Pelacak sambungan kamera untuk notifikasi di admin: membandingkan hasil deteksi sekarang dengan sebelumnya dan
// menghasilkan kejadian "terhubung" / "terputus". Murni (tanpa React/jaringan) supaya mudah dites.

export type CameraBrand = "canon" | "sony" | "digicam" | "other";

export interface TrackedCamera {
  url: string;
  /** Nama model dari kamera, mis. "ILCE-6600"; kosong bila bridge tidak melaporkannya. */
  model: string;
  brand: CameraBrand;
  /** Penjelasan singkat mesin yang dipakai, mis. "Sony PTP (langsung)". */
  engineLabel: string;
}

export interface CameraEvent {
  kind: "connected" | "disconnected";
  camera: TrackedCamera;
}

export interface TrackerState {
  known: Map<string, TrackedCamera>;
  /** Berapa kali berturut-turut kamera yang dikenal tidak terdeteksi. */
  misses: Map<string, number>;
}

/** Kamera dianggap terputus setelah sekian deteksi gagal berturut-turut, supaya putus-nyambung sesaat tidak berisik. */
export const MISS_LIMIT = 2;

export const emptyTracker = (): TrackerState => ({ known: new Map(), misses: new Map() });

export function brandOf(engine: string | undefined, kind: "native" | "digicam"): CameraBrand {
  if (kind === "digicam") return "digicam";
  if (engine === "canon") return "canon";
  if (engine?.startsWith("sony")) return "sony";
  return "other";
}

export function engineLabelOf(engine: string | undefined, kind: "native" | "digicam"): string {
  if (kind === "digicam") return "digiCamControl";
  if (engine === "canon") return "Canon EDSDK";
  if (engine === "sony-ptp") return "Sony PTP (langsung)";
  if (engine === "sony") return "Sony Camera Remote SDK";
  return "Bridge kamera";
}

export function toTracked(camera: Pick<DetectedCamera, "url" | "engine"> & { health: Pick<TetherBridgeHealth, "engine" | "camera"> }): TrackedCamera {
  return {
    url: camera.url.replace(/\/$/, ""),
    model: camera.health.camera?.trim() ?? "",
    brand: brandOf(camera.health.engine, camera.engine),
    engineLabel: engineLabelOf(camera.health.engine, camera.engine),
  };
}

/** Nama yang enak dibaca: "Sony ILCE-6600", "Canon EOS 1300D", atau "Kamera digiCamControl". */
export function cameraTitle(camera: TrackedCamera): string {
  const brandName = camera.brand === "canon" ? "Canon" : camera.brand === "sony" ? "Sony" : "";
  const model = camera.model;
  if (!model) return camera.brand === "digicam" ? "Kamera (digiCamControl)" : brandName ? `Kamera ${brandName}` : "Kamera";
  return brandName && !model.toLowerCase().startsWith(brandName.toLowerCase()) ? `${brandName} ${model}` : model;
}

export function diffConnections(prev: TrackerState, detected: DetectedCamera[]): { state: TrackerState; events: CameraEvent[] } {
  const events: CameraEvent[] = [];
  const known = new Map(prev.known);
  const misses = new Map(prev.misses);
  const seen = new Set<string>();

  for (const d of detected) {
    const tracked = toTracked(d);
    seen.add(tracked.url);
    misses.delete(tracked.url);
    const before = known.get(tracked.url);
    // Kamera baru, atau kamera lain yang menggantikan di bridge yang sama (model berubah).
    if (!before || before.model !== tracked.model) events.push({ kind: "connected", camera: tracked });
    known.set(tracked.url, tracked);
  }

  for (const [url, camera] of prev.known) {
    if (seen.has(url)) continue;
    const count = (misses.get(url) ?? 0) + 1;
    if (count >= MISS_LIMIT) {
      known.delete(url);
      misses.delete(url);
      events.push({ kind: "disconnected", camera });
    } else {
      misses.set(url, count);
    }
  }

  return { state: { known, misses }, events };
}
