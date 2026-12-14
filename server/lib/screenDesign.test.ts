import { describe, expect, it } from "vitest";
import { MAX_BLOCKS, SCREEN_SPECS, designWarnings, fitBox, photoColumns, sanitizeCaptureDesign, sanitizeIdleDesign, sanitizeScreenDesign, templateDesign, withoutFramePreview, type DesignScreen } from "./screenDesign";

const SCREENS = { landscape: [1280, 800], portrait: [800, 1280] } as const;

const CASES = (Object.keys(SCREEN_SPECS) as DesignScreen[]).flatMap((screen) => Object.keys(SCREEN_SPECS[screen].templates).map((id) => [screen, id] as const));

describe("templates", () => {
  it.each(CASES)("%s / %s is valid and has no usability warnings on the tablet sizes", (screen, id) => {
    const design = templateDesign(screen, id);
    expect(sanitizeScreenDesign(screen, design)).toEqual(design);
    for (const orientation of ["landscape", "portrait"] as const) {
      const [width, height] = SCREENS[orientation];
      expect(designWarnings(design[orientation], width, height)).toEqual([]);
    }
  });
});

describe("sanitizeCaptureDesign", () => {
  it("means 'no free layout' for junk or nothing", () => {
    for (const junk of [null, undefined, {}, "x", { landscape: [] }]) expect(sanitizeCaptureDesign(junk)).toBeNull();
  });

  it("always keeps the blocks the booth cannot work without, visible", () => {
    const design = sanitizeCaptureDesign({ enabled: true, landscape: [{ id: "shutter", type: "shutter", x: 0, y: 0, w: 20, h: 20, z: 1, hidden: true }], portrait: [] })!;
    for (const type of SCREEN_SPECS.capture.required) {
      expect(design.landscape.find((b) => b.type === type)?.hidden).toBeUndefined();
      expect(design.portrait.some((b) => b.type === type)).toBe(true);
    }
  });

  it("drops unsafe values, duplicates and unknown blocks, and keeps boxes on screen", () => {
    const base = { x: 90, y: -5, w: 40, h: 1, z: 999 };
    const design = sanitizeCaptureDesign({
      enabled: "yes",
      landscape: [
        { id: "t1", type: "text", ...base, bg: "red;}", color: "#ABCDEF", image: "javascript:alert(1)", label: "x".repeat(200) },
        { id: "t1", type: "text", ...base },
        { id: "t2", type: "text", ...base },
        { id: "mirror", type: "mirror", ...base },
        { id: "mirror2", type: "mirror", ...base },
        { id: "evil", type: "script", ...base },
        { id: "Bad Id", type: "image", ...base },
      ],
      portrait: [],
    })!;
    expect(design.enabled).toBe(false);
    const ids = design.landscape.map((b) => b.id);
    expect(ids.filter((id) => ["t1", "t2", "mirror", "mirror2", "evil", "Bad Id"].includes(id))).toEqual(["t1", "t2", "mirror"]);
    const text = design.landscape[0];
    expect(text).toMatchObject({ x: 60, y: 0, w: 40, h: 3, z: 50, color: "#ABCDEF" });
    expect(text.bg).toBeUndefined();
    expect(text.image).toBeUndefined();
    expect(text.label).toHaveLength(80);
  });

  it("limits the number of blocks", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `t${i}`, type: "text", x: 0, y: 0, w: 10, h: 10, z: 1 }));
    expect(sanitizeCaptureDesign({ landscape: many, portrait: [] })!.landscape.length).toBeLessThanOrEqual(MAX_BLOCKS + SCREEN_SPECS.capture.required.length);
  });

  describe("frame preview on the photo session", () => {
    const legacy = () => {
      const base = templateDesign("capture", "panel");
      const strip = (blocks: typeof base.landscape) => blocks.filter((b) => b.type !== "framepreview");
      // A layout saved before the block existed: no block, no flag, and the live view still spans the old width.
      return { ...base, frameBlock: undefined, landscape: strip(base.landscape).map((b) => (b.type === "live" ? { ...b, w: 77 } : b)), portrait: strip(base.portrait) };
    };

    it("new templates include it and are flagged", () => {
      const design = sanitizeCaptureDesign(templateDesign("capture", "panel"))!;
      expect(design.landscape.some((b) => b.type === "framepreview" && !b.hidden)).toBe(true);
      expect(design.portrait.some((b) => b.type === "framepreview")).toBe(true);
    });

    it("heals the panel layout that v0.1.46 narrowed", () => {
      const base = templateDesign("capture", "panel");
      const broken = { ...base, landscape: base.landscape.filter((b) => b.type !== "framepreview").map((b) => (b.type === "live" ? { ...b, x: 1, w: 42 } : b)) };
      const healed = sanitizeCaptureDesign(broken)!;
      expect(healed.landscape.find((b) => b.type === "live")).toMatchObject({ x: 18.5, w: 60 });
      expect(healed.landscape.some((b) => b.type === "framepreview")).toBe(true);
      // Without a frame in the session the live view takes the whole left side.
      expect(withoutFramePreview(healed.landscape).find((b) => b.type === "live")).toMatchObject({ x: 1, w: 77.5 });
    });

    it("never changes a layout that was saved without it", () => {
      const base = templateDesign("capture", "panel");
      const old = { ...base, landscape: base.landscape.filter((b) => b.type !== "framepreview").map((b) => (b.type === "live" ? { ...b, x: 1, w: 77 } : b)) };
      const once = sanitizeCaptureDesign(old)!;
      expect(once.landscape).toHaveLength(old.landscape.length);
      expect(sanitizeCaptureDesign(once)).toEqual(once);
    });

    it("gives the space to the live view when the session has no frame", () => {
      const blocks = templateDesign("capture", "panel").landscape;
      const live = withoutFramePreview(blocks).find((b) => b.type === "live")!;
      expect(live.x).toBe(1);
      expect(live.x + live.w).toBe(78.5);
    });
  });
});
