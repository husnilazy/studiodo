import { describe, expect, it } from "vitest";
import { isSolidWindow } from "./frameWindows";

const image = (alphaAt: (x: number, y: number) => number) => {
  const px = new Uint8ClampedArray(100 * 100 * 4);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) px[(y * 100 + x) * 4 + 3] = alphaAt(x, y);
  return px;
};
const slot = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };

describe("photo windows", () => {
  it("sees a painted-over window as solid", () => {
    expect(isSolidWindow(image(() => 255), 100, 100, slot)).toBe(true);
  });
  it("leaves a properly transparent window alone, with or without a decoration on it", () => {
    expect(isSolidWindow(image((x, y) => (x >= 20 && x < 80 && y >= 20 && y < 80 ? 0 : 255)), 100, 100, slot)).toBe(false);
    expect(isSolidWindow(image((x, y) => (x >= 20 && x < 60 && y >= 20 && y < 80 ? 0 : 255)), 100, 100, slot)).toBe(false);
  });
});
