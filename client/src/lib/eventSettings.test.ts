import { describe, expect, it } from "vitest";
import { eventOverlay } from "./eventSettings";

const defaults = { features: { retake: true, filters: true, print: true }, captureDesign: null, brandTheme: {}, screenBackgrounds: {} };

describe("event overlay", () => {
  it("changes nothing for an event without settings", () => {
    expect(eventOverlay({}, {}, defaults)).toEqual({});
  });
  it("applies a whole style, clears the booth's custom screens, and lets single choices win", () => {
    const patch = eventOverlay({ kioskStyle: "film", buttonStyle: "square", countdownSeconds: 5 }, {}, defaults);
    expect(patch).toMatchObject({ kioskStyle: "film", captureLayout: "auto", captureDesign: null, buttonStyle: "square", countdownSeconds: 5 });
    expect(patch.accentColor).toBe("#D9482B");
  });
  it("switches screens on or off without losing the rest of the flow", () => {
    const patch = eventOverlay({ steps: { orientation: false } }, { kioskFlow: { order: ["a"], enabled: { frame: false } } }, defaults);
    expect(patch.kioskFlow).toEqual({ order: ["a"], enabled: { frame: false, orientation: false } });
  });
  it("overrides only the features it names, on top of the booth's own", () => {
    const patch = eventOverlay({ features: { retake: false } }, { features: { filters: false } }, defaults);
    expect(patch.features).toEqual({ retake: false, filters: false, print: true });
  });
});
