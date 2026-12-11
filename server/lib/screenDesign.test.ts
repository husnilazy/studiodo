import { describe, expect, it } from "vitest";
import { MAX_BLOCKS, SCREEN_SPECS, designWarnings, fitBox, photoColumns, sanitizeCaptureDesign, sanitizeIdleDesign, sanitizeScreenDesign, templateDesign, type DesignScreen } from "./screenDesign";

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
});

describe("helpers", () => {
  it("keeps a dragged box inside the screen", () => {
    expect(fitBox({ x: 95, y: 50.04, w: 20, h: 200 })).toEqual({ x: 80, y: 0, w: 20, h: 100 });
  });

  it("picks photo columns from the shape of the box", () => {
    expect(photoColumns(3, 200, 500)).toBe(1);
    expect(photoColumns(6, 700, 280)).toBe(3);
    expect(photoColumns(6, 1000, 110)).toBe(6);
  });

  it("warns about a tiny or covered shutter", () => {
    const blocks = templateDesign("capture", "panel").landscape.map((b) => (b.type === "shutter" ? { ...b, w: 5, h: 5 } : b));
    blocks.push({ id: "cover", type: "image", x: 78, y: 80, w: 20, h: 18, z: 9 });
    const messages = designWarnings(blocks, 1280, 800).map((w) => w.message).join(" ");
    expect(messages).toContain("terlalu kecil");
    expect(messages).toContain("menutupi tombol jepret");
  });
});

describe("unreadable colors", () => {
  it("warns when the total or a button can hardly be read, and not otherwise", () => {
    const paint = (extra: object) => templateDesign("payment").landscape.map((b) => (b.type === "total" ? { ...b, ...extra } : b));
    expect(designWarnings(paint({ bg: "#111827", priceColor: "#1F2937" }), 1280, 800).map((w) => w.message)).toEqual(["Warna harga/ikon di total harga sulit dibaca di warna latarnya."]);
    expect(designWarnings(paint({ bg: "#111827", color: "#F9FAFB", priceColor: "#FACC15" }), 1280, 800)).toEqual([]);
    expect(designWarnings(paint({ buttonBg: "#FFFFFF", buttonColor: "#FFFFFF" }), 1280, 800)).toHaveLength(1);
  });
});

describe("start screen", () => {
  it("keeps its own blocks, rejects photo session blocks and always has a start button", () => {
    const design = sanitizeIdleDesign({
      enabled: true,
      coverDim: 500,
      landscape: [
        { id: "shutter", type: "shutter", x: 0, y: 0, w: 20, h: 20, z: 1 },
        { id: "marquee-1", type: "marquee", x: 0, y: 0, w: 100, h: 10, z: 1, label: "Halo", speed: 999, reverse: true },
        { id: "video-1", type: "video", x: 0, y: 20, w: 50, h: 40, z: 1, video: "data:video/mp4;base64,AAAA" },
      ],
      portrait: [],
    })!;
    expect(design.landscape.map((b) => b.type)).toEqual(["marquee", "video", "start"]);
    expect(design.landscape[0]).toMatchObject({ speed: 60, reverse: true });
    expect(design.landscape[1].video).toBeUndefined();
    expect(design).toMatchObject({ tapAnywhere: true, coverDim: 80 });
  });

  it("warns when words land on each other, like a promo on top of running text", () => {
    const blocks = templateDesign("idle").landscape.concat({ id: "marquee-1", type: "marquee", x: 0, y: 85, w: 100, h: 12, z: 3 });
    expect(designWarnings(blocks, 1280, 800).map((w) => w.message).join(" ")).toContain("Promo dan teks berjalan saling menimpa");
  });
});
