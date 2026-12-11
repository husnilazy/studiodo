import { describe, expect, it } from "vitest";
import type { DetectedCamera } from "./camera";
import { MISS_LIMIT, cameraTitle, diffConnections, emptyTracker, toTracked } from "./cameraConnections";

const cam = (url: string, engine: string, camera: string, kind: "native" | "digicam" = "native"): DetectedCamera => ({
  url,
  engine: kind,
  name: camera,
  health: { ok: true, cameraConnected: true, engine, camera, state: "ready" },
});
const sony = cam("http://127.0.0.1:5515", "sony-ptp", "ILCE-6600");
const canon = cam("http://127.0.0.1:5514", "canon", "Canon EOS 1300D");

describe("diffConnections", () => {
  it("announces a camera the first time it is seen, and only once", () => {
    const first = diffConnections(emptyTracker(), [sony]);
    expect(first.events).toEqual([{ kind: "connected", camera: expect.objectContaining({ brand: "sony", model: "ILCE-6600", url: "http://127.0.0.1:5515" }) }]);
    expect(diffConnections(first.state, [sony]).events).toEqual([]);
  });

  it("announces several cameras connecting together", () => {
    const { events } = diffConnections(emptyTracker(), [canon, sony]);
    expect(events.map((e) => e.camera.brand)).toEqual(["canon", "sony"]);
  });

  it("only reports a disconnect after MISS_LIMIT missed checks in a row", () => {
    let state = diffConnections(emptyTracker(), [sony]).state;
    for (let i = 1; i < MISS_LIMIT; i++) {
      const r = diffConnections(state, []);
      expect(r.events).toEqual([]);
      state = r.state;
    }
    const last = diffConnections(state, []);
    expect(last.events).toEqual([{ kind: "disconnected", camera: expect.objectContaining({ model: "ILCE-6600" }) }]);
    expect(last.state.known.size).toBe(0);
  });

  it("a single missed check that recovers is silent", () => {
    let state = diffConnections(emptyTracker(), [sony]).state;
    state = diffConnections(state, []).state;
    const back = diffConnections(state, [sony]);
    expect(back.events).toEqual([]);
    expect(back.state.misses.size).toBe(0);
  });

  it("announces again after a real disconnect and reconnect", () => {
    let state = diffConnections(emptyTracker(), [sony]).state;
    for (let i = 0; i < MISS_LIMIT; i++) state = diffConnections(state, []).state;
    expect(diffConnections(state, [sony]).events).toHaveLength(1);
  });

  it("announces a different camera that takes over the same bridge", () => {
    const state = diffConnections(emptyTracker(), [cam("http://127.0.0.1:5514", "canon", "Canon EOS 1300D")]).state;
    const swapped = diffConnections(state, [cam("http://127.0.0.1:5514", "canon", "Canon EOS 77D")]);
    expect(swapped.events).toHaveLength(1);
    expect(swapped.events[0].camera.model).toBe("Canon EOS 77D");
  });

  it("does not mutate the previous state", () => {
    const prev = emptyTracker();
    diffConnections(prev, [sony]);
    expect(prev.known.size).toBe(0);
  });
});

describe("naming", () => {
  it("treats sony-ptp as Sony (not Canon) and adds the brand when the model lacks it", () => {
    expect(toTracked(sony).brand).toBe("sony");
    expect(cameraTitle(toTracked(sony))).toBe("Sony ILCE-6600");
    expect(cameraTitle(toTracked(canon))).toBe("Canon EOS 1300D");
    expect(toTracked(sony).engineLabel).toBe("Sony PTP (langsung)");
  });

  it("falls back gracefully when the bridge does not report a model", () => {
    expect(cameraTitle(toTracked(cam("http://127.0.0.1:5510", "", "", "digicam")))).toBe("Kamera (digiCamControl)");
    expect(cameraTitle(toTracked(cam("http://127.0.0.1:5514", "canon", "")))).toBe("Kamera Canon");
  });
});
