import { describe, expect, it } from "vitest";
import { rotatedPhotoMap } from "./rotatedPhotoMap";

describe("rotatedPhotoMap", () => {
  it("moves every photo one slot along per tick and wraps around", () => {
    expect(rotatedPhotoMap(3, 4, 0)).toEqual({ 0: 0, 1: 1, 2: 2 });
    expect(rotatedPhotoMap(3, 4, 2)).toEqual({ 0: 2, 1: 3, 2: 0 });
  });

  it("repeats photos when the frame has more slots than there are photos", () => {
    expect(rotatedPhotoMap(3, 1, 0)).toEqual({ 0: 0, 1: 0, 2: 0 });
  });
});
