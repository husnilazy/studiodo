import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const { parseInstanceSpec } = createRequire(import.meta.url)("./canon-bridge.cjs");

describe("parseInstanceSpec", () => {
  afterEach(() => vi.restoreAllMocks());

  it("defaults to a single auto bridge on 5514", () => {
    expect(parseInstanceSpec(undefined)).toEqual([{ engine: "auto", port: 5514 }]);
    expect(parseInstanceSpec("   ")).toEqual([{ engine: "auto", port: 5514 }]);
  });

  it("reads one bridge per camera (engine:port)", () => {
    expect(parseInstanceSpec("canon:5514,sony:5515")).toEqual([
      { engine: "canon", port: 5514 },
      { engine: "sony", port: 5515 },
    ]);
    expect(parseInstanceSpec(" Sony : 5520 ")).toEqual([{ engine: "sony", port: 5520 }]);
  });

  it("skips bad or duplicate entries but keeps the good ones", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(parseInstanceSpec("canon:5514,nikon:5516,sony:abc,sony:5514,sony:80,sony:5515")).toEqual([
      { engine: "canon", port: 5514 },
      { engine: "sony", port: 5515 },
    ]);
  });

  it("falls back to the default when nothing is valid", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(parseInstanceSpec("garbage")).toEqual([{ engine: "auto", port: 5514 }]);
  });
});
