import { describe, expect, it } from "vitest";
import { MAX_FONT_BYTES, backgroundFor, buildThemeCss, sanitizeBrandTheme, sanitizeCustomFonts, sanitizeScreenBackgrounds } from "./kioskTheme";

const woff2 = `data:application/octet-stream;base64,${Buffer.from("wOF2abcdefgh").toString("base64")}`;

describe("sanitizeBrandTheme", () => {
  it("keeps valid values, clamps numbers and drops everything else", () => {
    expect(
      sanitizeBrandTheme({
        primary: { bg: "#FF0000", text: "red", extra: "x" },
        buttonRadius: 500,
        buttonShadow: "huge",
        card: { opacity: -3 },
        secondary: {},
        evil: "}</style>",
      }),
    ).toEqual({ primary: { bg: "#FF0000" }, buttonRadius: 60, card: { opacity: 0 } });
  });

  it("turns junk into an empty theme", () => {
    for (const junk of [null, undefined, 5, "x", []]) expect(sanitizeBrandTheme(junk)).toEqual({});
  });
});

describe("buildThemeCss", () => {
  it("is empty for a booth that never touched the theme", () => {
    expect(buildThemeCss({}, [])).toBe("");
    expect(buildThemeCss(undefined, undefined)).toBe("");
  });

  it("never lets free text into the stylesheet", () => {
    const css = buildThemeCss(
      { primary: { bg: "red; } body { display: none" }, headingColor: "#123456", fontDisplay: 'x"; }' } as never,
      [{ id: "fabcd1", name: '"} *{}', dataUrl: "data:font/woff2;base64,AAAA\") ; }" }],
    );
    expect(css).not.toContain("display: none");
    expect(css).not.toContain("*{}");
    expect(css).toContain("color: #123456 !important;");
  });

  it("paints buttons only outside the admin screens", () => {
    const css = buildThemeCss({ primary: { bg: "#000000", bg2: "#ffffff" }, shutter: { shape: "square" } }, []);
    expect(css).toContain(":not(.admin-themed)");
    expect(css).toContain("linear-gradient(135deg, #000000, #ffffff)");
    expect(css).toContain("button.k-shutter");
    expect(css).toContain("border-radius: 8px !important;");
  });

  it("embeds only the fonts that are in use", () => {
    const fonts = [{ id: "fused1", name: "A", dataUrl: woff2 }, { id: "fidle1", name: "B", dataUrl: woff2 }];
    const css = buildThemeCss({ fontDisplay: "fused1" }, fonts);
    expect(css).toContain('font-family: "sd-fused1"');
    expect(css).not.toContain("sd-fidle1");
  });
});

describe("sanitizeCustomFonts", () => {
  it("reads the real type from the file's first bytes", () => {
    const result = sanitizeCustomFonts([{ id: "fabcd1", name: "Brand Font!<>", dataUrl: woff2 }]);
    expect(result.ok && result.fonts[0].dataUrl.startsWith("data:font/woff2;base64,")).toBe(true);
    expect(result.ok && result.fonts[0].name).toBe("Brand Font");
  });

  it("rejects non-fonts, oversized files and too many fonts", () => {
    const html = `data:font/woff2;base64,${Buffer.from("<html></html>").toString("base64")}`;
    expect(sanitizeCustomFonts([{ id: "fabcd1", dataUrl: html }]).ok).toBe(false);
    const big = `data:font/ttf;base64,${Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.alloc(MAX_FONT_BYTES + 100)]).toString("base64")}`;
    expect(sanitizeCustomFonts([{ id: "fabcd1", dataUrl: big }]).ok).toBe(false);
    expect(sanitizeCustomFonts([1, 2, 3, 4].map((n) => ({ id: `fabcd${n}`, dataUrl: woff2 }))).ok).toBe(false);
  });
});

describe("screen backgrounds", () => {
  const backgrounds = sanitizeScreenBackgrounds({
    all: { type: "color", color: "#101010" },
    idle: { type: "image", url: "https://cdn.example/a.jpg", dim: 200 },
    payment: { type: "video", url: "data:video/mp4;base64,AAAA" },
    frame: { type: "image", url: 'https://x/a.jpg") ; }' },
    nowhere: { type: "color", color: "#000000" },
  });

  it("keeps safe entries only", () => {
    expect(backgrounds).toEqual({ all: { type: "color", color: "#101010" }, idle: { type: "image", url: "https://cdn.example/a.jpg", dim: 80 } });
  });

  it("falls back from the screen to all screens", () => {
    expect(backgroundFor(backgrounds, "idle")?.type).toBe("image");
    expect(backgroundFor(backgrounds, "payment")?.type).toBe("color");
    expect(backgroundFor({}, "payment")).toBeNull();
  });
});
