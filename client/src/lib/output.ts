import { isSolidWindow } from "./frameWindows";
import { frameImageKey, kvGet } from "./offlineStore";
import type { LocalTemplate } from "./templateStore";
import { composeFilterCss, type CameraFilter, type ColorCorrection, type PhotoEdit, type PhotoSticker } from "./sessionStore";

export function drawImageCover(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
  mirror = false,
  /** The customer's own framing of this photo inside its slot: zoom >= 1, pan -1..1 across the spare picture area. */
  edit?: Pick<PhotoEdit, "zoom" | "offsetX" | "offsetY">,
) {
  const zoom = Math.max(1, Math.min(4, edit?.zoom ?? 1));
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight) * zoom;
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  const slackX = Math.max(0, image.naturalWidth - sourceWidth);
  const slackY = Math.max(0, image.naturalHeight - sourceHeight);
  // Panning right shows more of the picture's right side; in a mirrored output the picture is flipped, so the direction flips too.
  const panX = Math.max(-1, Math.min(1, (edit?.offsetX ?? 0) * (mirror ? -1 : 1)));
  const panY = Math.max(-1, Math.min(1, edit?.offsetY ?? 0));
  const sourceX = slackX / 2 + (panX * slackX) / 2;
  const sourceY = slackY / 2 + (panY * slackY) / 2;
  if (mirror) {
    // Flip only this photo within its own slot (translate to the slot's
    // right edge, then scale -1 so the draw happens "backwards" into it) —
    // the frame artwork and any stickers drawn afterward are untouched, only
    // ever tied to slot position, not the flip.
    ctx.save();
    ctx.translate(x + width, y);
    ctx.scale(-1, 1);
    ctx.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
    ctx.restore();
  } else {
    ctx.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, x, y, width, height);
  }
}

// Every re-render of the preview (a colour slider moves 30 times a second) reloads the same photos and frame. Decoding them
// again each time was what made the picture blink; a picture is now decoded once and reused.
const imageCache = new Map<string, Promise<HTMLImageElement>>();
const IMAGE_CACHE_LIMIT = 80;

export function loadImage(src: string) {
  const cached = imageCache.get(src);
  if (cached) return cached;
  // Frames are saved on this computer while online (lib/framesCache.ts): use that copy first, so a frame goes onto the photos
  // even when the internet is slow or gone.
  const local = /^(data:|blob:)/i.test(src)
    ? Promise.resolve(src)
    : kvGet<Blob>(frameImageKey(src)).then((blob) => (blob ? URL.createObjectURL(blob) : src)).catch(() => src);
  const promise = local.then((url) => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Gagal memuat gambar: ${src}`));
    image.src = url;
  }));
  promise.catch(() => imageCache.delete(src));
  imageCache.set(src, promise);
  if (imageCache.size > IMAGE_CACHE_LIMIT) {
    const oldest = imageCache.keys().next().value;
    if (oldest !== undefined) imageCache.delete(oldest);
  }
  return promise;
}

const windowedFrames = new Map<string, Promise<HTMLImageElement>>();

/** The frame picture with its photo windows guaranteed open (see frameWindows.ts). */
export function loadFrameImage(template: Pick<LocalTemplate, "frameDataUrl" | "slots">): Promise<HTMLImageElement> {
  const key = `${template.frameDataUrl}|${JSON.stringify(template.slots)}`;
  const cached = windowedFrames.get(key);
  if (cached) return cached;
  const promise = loadImage(template.frameDataUrl).then(async (frame) => {
    const canvas = document.createElement("canvas");
    canvas.width = frame.naturalWidth;
    canvas.height = frame.naturalHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx || !canvas.width) return frame;
    ctx.drawImage(frame, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const solid = template.slots.filter((slot) => isSolidWindow(data, canvas.width, canvas.height, slot));
    if (solid.length === 0) return frame;
    for (const slot of solid) ctx.clearRect(slot.x * canvas.width, slot.y * canvas.height, slot.w * canvas.width, slot.h * canvas.height);
    return loadImage(canvas.toDataURL("image/png"));
  });
  promise.catch(() => windowedFrames.delete(key));
  windowedFrames.set(key, promise);
  if (windowedFrames.size > 12) windowedFrames.delete(windowedFrames.keys().next().value!);
  return promise;
}

export async function renderTemplate(
  photos: string[],
  template: LocalTemplate,
  canvas: HTMLCanvasElement,
  stickers: PhotoSticker[] = [],
  stickerAssets: Record<string, string> = {},
  filter: CameraFilter = "normal",
  photoMap: Record<number, number> = {},
  correction: ColorCorrection = { brightness: 100, contrast: 100, saturation: 100 },
  mirror = false,
  photoEdits: Record<number, PhotoEdit> = {},
) {
  canvas.width = template.canvasWidth;
  canvas.height = template.canvasHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas tidak tersedia");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const photoImages = await Promise.all(photos.map(loadImage));
  template.slots.forEach((slot, index) => {
    const photoIndex = photoMap[index] ?? index;
    const image = photoImages[photoIndex];
    if (!image) return;
    ctx.filter = composeFilterCss(filter, correction);
    drawImageCover(ctx, image, slot.x * canvas.width, slot.y * canvas.height, slot.w * canvas.width, slot.h * canvas.height, mirror, photoEdits[photoIndex]);
  });
  ctx.filter = "none";

  const frame = await loadFrameImage(template);
  ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
  await drawStickers(canvas, stickers, stickerAssets);
}

/**
 * Burns the customer's stickers into an already-rendered canvas (frame template OR plain strip). Positions are
 * 0..1 fractions of the canvas, size is a fraction of its short side — resolution independent, so the same
 * sticker list renders identically in the small editor preview, the result screen and the print.
 */
export async function drawStickers(canvas: HTMLCanvasElement, stickers: PhotoSticker[], stickerAssets: Record<string, string>) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  for (const sticker of stickers) {
    const source = stickerAssets[sticker.stickerId];
    if (!source) continue;
    const image = await loadImage(source);
    const size = Math.min(canvas.width, canvas.height) * 0.16 * sticker.scale;
    // Rotate/flip around the sticker's own centre.
    ctx.save();
    ctx.translate(sticker.x * canvas.width, sticker.y * canvas.height);
    if (sticker.rotation) ctx.rotate((sticker.rotation * Math.PI) / 180);
    if (sticker.flip) ctx.scale(-1, 1);
    ctx.drawImage(image, -size / 2, -size / 2, size, size);
    ctx.restore();
  }
}
