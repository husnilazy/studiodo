import type { GifFrame } from "@/lib/gifEncoder";
import { loadImage, renderTemplate } from "@/lib/output";
import type { LocalTemplate } from "@/lib/templateStore";
import type { CameraFilter } from "@/lib/sessionStore";

// The session's GIF/video when there is no usable live-view footage: a session without a frame, a feed that was down, or a
// recorder/compose failure. Built from the photos that were actually taken, so it cannot come out empty while photos exist.

export const STILL_FRAME_MS = 600;
const GIF_WIDTH = 420;
const VIDEO_WIDTH = 720;
const VIDEO_MIN_MS = 8_000;

/** Which photo each frame slot shows on tick `k`: every photo moves through the slots, so the picture is never still. */
export function rotatedPhotoMap(slotCount: number, photoCount: number, k: number): Record<number, number> {
  const map: Record<number, number> = {};
  for (let slot = 0; slot < slotCount; slot++) map[slot] = (slot + k) % photoCount;
  return map;
}

/** One picture per photo: the frame with the photos moved along one slot, or (without a frame) the photo itself. */
async function renderStills(photos: string[], template: LocalTemplate | undefined, filterCss: string, filter: CameraFilter, mirror: boolean): Promise<HTMLCanvasElement[]> {
  const out: HTMLCanvasElement[] = [];
  for (let k = 0; k < photos.length; k++) {
    const canvas = document.createElement("canvas");
    if (template?.slots?.length) {
      await renderTemplate(photos, template, canvas, [], {}, filter, rotatedPhotoMap(template.slots.length, photos.length, k), undefined, mirror);
    } else {
      const image = await loadImage(photos[k]);
      canvas.width = VIDEO_WIDTH;
      canvas.height = Math.max(2, Math.round((VIDEO_WIDTH * image.naturalHeight) / Math.max(1, image.naturalWidth)) & ~1);
      const ctx = canvas.getContext("2d")!;
      ctx.filter = filterCss;
      if (mirror) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    }
    out.push(canvas);
  }
  return out;
}

export async function buildStillMedia(options: {
  photos: string[];
  template: LocalTemplate | undefined;
  filter: CameraFilter;
  filterCss: string;
  mirror: boolean;
  wantGif: boolean;
  videoMime: string | null;
  videoBitrate: number;
}): Promise<{ gifFrames: GifFrame[]; video: Blob | null }> {
  const photos = options.photos.filter(Boolean);
  if (photos.length === 0) return { gifFrames: [], video: null };
  const stills = await renderStills(photos, options.template, options.filterCss, options.filter, options.mirror);
  const sized = (width: number) => {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.min(width, stills[0].width) & ~1);
    canvas.height = Math.max(2, Math.round((canvas.width * stills[0].height) / stills[0].width) & ~1);
    return canvas;
  };
  const draw = (canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, still: HTMLCanvasElement) => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(still, 0, 0, canvas.width, canvas.height);
  };

  const gifFrames: GifFrame[] = [];
  if (options.wantGif) {
    const canvas = sized(GIF_WIDTH);
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    for (const still of stills) {
      draw(canvas, ctx, still);
      gifFrames.push({ data: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height });
    }
  }

  let video: Blob | null = null;
  const canvas = sized(VIDEO_WIDTH);
  const ctx = canvas.getContext("2d");
  if (options.videoMime && ctx && typeof canvas.captureStream === "function" && typeof MediaRecorder !== "undefined") {
    const recorder = new MediaRecorder(canvas.captureStream(15), { mimeType: options.videoMime, videoBitsPerSecond: options.videoBitrate });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
    const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); recorder.onerror = () => resolve(); });
    const ticks = Math.max(stills.length, Math.ceil(VIDEO_MIN_MS / STILL_FRAME_MS));
    draw(canvas, ctx, stills[0]);
    recorder.start(500);
    const startedAt = performance.now();
    await new Promise<void>((resolve) => {
      const timer = window.setInterval(() => {
        const tick = Math.floor((performance.now() - startedAt) / STILL_FRAME_MS);
        if (tick >= ticks) { window.clearInterval(timer); resolve(); return; }
        draw(canvas, ctx, stills[tick % stills.length]); // redrawn every tick: an unchanged canvas sends no video frames
      }, 66);
    });
    recorder.stop();
    await stopped;
    if (chunks.length > 0) video = new Blob(chunks, { type: options.videoMime });
  }
  return { gifFrames, video };
}
