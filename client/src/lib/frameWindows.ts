// A photo window must let the photo through. A frame saved with its numbered placeholders still painted in (no transparency,
// no green) covered every photo, so windows the design leaves solid are cut out when the frame is loaded.

export type Window = { x: number; y: number; w: number; h: number };

/** True when (almost) nothing inside the window is see-through. Edges are ignored: borders may overlap the window. */
export function isSolidWindow(rgba: Uint8ClampedArray, width: number, height: number, slot: Window): boolean {
  const inset = 0.08;
  const x0 = Math.max(0, Math.floor((slot.x + slot.w * inset) * width)), x1 = Math.min(width, Math.ceil((slot.x + slot.w * (1 - inset)) * width));
  const y0 = Math.max(0, Math.floor((slot.y + slot.h * inset) * height)), y1 = Math.min(height, Math.ceil((slot.y + slot.h * (1 - inset)) * height));
  let seen = 0, open = 0;
  for (let y = y0; y < y1; y += 4) {
    for (let x = x0; x < x1; x += 4) {
      seen += 1;
      if (rgba[(y * width + x) * 4 + 3] < 250) open += 1;
    }
  }
  return seen > 0 && open / seen < 0.02;
}
