// Free layout of the photo session screen ("UI Builder"): the tenant places every block — live view, shutter, photo list,
// buttons, own texts and pictures — and styles each one.
//
// Shared by the server (validation) and the kiosk + editor, so this file must stay PURE: no imports, no Node/browser APIs.
// Boxes are in % of the screen, one layout per orientation. Every block fills its box and sizes its content from it, so
// the same design works on screens of different sizes and shapes.

export const BLOCK_TYPES = ["live", "shutter", "photos", "title", "counter", "timer", "mode", "zoom", "mirror", "filter", "continue", "text", "image"] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];
export type BlockShape = "circle" | "rounded" | "square" | "fill" | "arch";
export type DesignOrientation = "landscape" | "portrait";

export interface CaptureBlock {
  id: string;
  type: BlockType;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Stacking order, 0–50. */
  z: number;
  hidden?: boolean;
  bg?: string;
  /** 0–100, how solid `bg` is. */
  bgOpacity?: number;
  /** Text and icon color. */
  color?: string;
  border?: string;
  borderWidth?: number;
  /** Corner rounding in px. */
  radius?: number;
  /** Words on the block: shutter / button label, title, free text. */
  label?: string;
  /** Text size in % of the automatic size (100 = automatic). */
  textScale?: number;
  /** Shutter: circle/rounded/square (kept square) or fill (follows the box). Live view: fill (box), circle, arch. */
  shape?: BlockShape;
  /** Live view and pictures. */
  fit?: "cover" | "contain";
  /** Picture of an image block, a picture used as the shutter, or a transparent frame laid over the live view. */
  image?: string;
  /** Photo list columns; 0 = automatic. */
  columns?: number;
  hideIcon?: boolean;
}

export interface CaptureDesign {
  enabled: boolean;
  /** The step indicator at the top of the screen. */
  showSteps: boolean;
  landscape: CaptureBlock[];
  portrait: CaptureBlock[];
}

export const BLOCK_LABEL: Record<BlockType, string> = {
  live: "Live view",
  shutter: "Tombol jepret",
  photos: "Daftar foto",
  title: "Judul",
  counter: "Hitungan foto",
  timer: "Sisa waktu",
  mode: "Otomatis / Manual",
  zoom: "Zoom",
  mirror: "Mirror",
  filter: "Filter",
  continue: "Lanjut ke hasil",
  text: "Teks",
  image: "Gambar",
};

/** Without these the booth cannot take a photo or move on, so they can be restyled and moved but never removed. */
export const REQUIRED_BLOCKS: readonly BlockType[] = ["live", "shutter", "continue"];
/** These two may appear any number of times; every other block exists at most once. */
export const REPEATABLE_BLOCKS: readonly BlockType[] = ["text", "image"];
export const MAX_BLOCKS = 30;
export const MIN_BLOCK_SIZE = 3;

type Box = [x: number, y: number, w: number, h: number, z?: number, extra?: Partial<CaptureBlock>];
type TemplateBoxes = Partial<Record<Exclude<BlockType, "text" | "image">, Box>>;

export type TemplateId = "panel" | "fullscreen" | "strip";

const TEMPLATE_BOXES: Record<TemplateId, Record<DesignOrientation, TemplateBoxes>> = {
  panel: {
    landscape: {
      live: [1, 9, 77, 89, 1], title: [79.5, 9, 19.5, 6], counter: [79.5, 16, 9.5, 6], timer: [89.5, 16, 9.5, 6], mode: [79.5, 23.5, 19.5, 7],
      photos: [79.5, 32, 19.5, 40], continue: [79.5, 73, 19.5, 8, 6], shutter: [79.5, 82, 19.5, 16, 5],
      zoom: [57, 11, 13, 7, 5], mirror: [71, 11, 6, 7, 5], filter: [2.5, 88.5, 10, 7.5, 5],
    },
    portrait: {
      live: [2, 7, 96, 42, 1], title: [4, 50.5, 44, 4.5], counter: [58, 50.5, 18, 4.5], timer: [78, 50.5, 18, 4.5], mode: [4, 56, 92, 5],
      photos: [4, 62, 92, 22], continue: [18, 84.5, 64, 5, 6], shutter: [32, 90, 36, 9, 5],
      zoom: [55, 8.5, 28, 4.5, 5], mirror: [84, 8.5, 12, 4.5, 5], filter: [4, 43, 22, 4.5, 5],
    },
  },
  fullscreen: {
    landscape: {
      live: [0, 0, 100, 100, 0, { radius: 0 }], title: [40, 9, 20, 6, 5, { hidden: true }], counter: [1.5, 9, 9, 6, 5], timer: [11.5, 9, 9, 6, 5], mode: [22, 9, 20, 6, 5],
      photos: [1.5, 17, 9, 68, 5, { columns: 1 }], continue: [76, 88, 22.5, 9, 6], shutter: [42, 81, 16, 17, 5],
      zoom: [75, 9, 14, 7, 5], mirror: [90, 9, 8.5, 7, 5], filter: [1.5, 89, 10, 7.5, 5],
    },
    portrait: {
      live: [0, 0, 100, 100, 0, { radius: 0 }], title: [30, 12.5, 40, 4.5, 5, { hidden: true }], counter: [3, 7, 18, 4.5, 5], timer: [23, 7, 18, 4.5, 5], mode: [43, 7, 54, 4.5, 5],
      photos: [3, 73, 94, 11, 5], continue: [18, 84.5, 64, 5, 6], shutter: [32, 90, 36, 9, 5],
      zoom: [55, 13, 28, 4.5, 5], mirror: [84, 13, 13, 4.5, 5], filter: [3, 67, 22, 4.5, 5],
    },
  },
  strip: {
    landscape: {
      live: [1, 9, 98, 66, 1], title: [2.5, 11, 22, 6, 5, { hidden: true }], counter: [72.5, 77, 11, 6.5], timer: [72.5, 84.5, 11, 6.5], mode: [60, 11, 17, 7, 5],
      photos: [1, 77, 70, 21], continue: [39, 64, 22, 9, 6], shutter: [84.5, 77, 14.5, 21, 5],
      zoom: [78, 11, 13, 7, 5], mirror: [92, 11, 6, 7, 5], filter: [2.5, 66, 10, 7.5, 5],
    },
    portrait: {
      live: [2, 7, 96, 60, 1], title: [4, 68, 44, 4.5], counter: [58, 68, 18, 4.5], timer: [78, 68, 18, 4.5], mode: [4, 73.5, 92, 4.5],
      photos: [4, 79, 92, 10, 1, { columns: 6 }], continue: [18, 60, 64, 5.5, 6], shutter: [32, 89.5, 36, 9.5, 5],
      zoom: [55, 8.5, 28, 4.5, 5], mirror: [84, 8.5, 12, 4.5, 5], filter: [4, 8.5, 22, 4.5, 5],
    },
  },
};

export const TEMPLATE_INFO: Record<TemplateId, { label: string; hint: string }> = {
  panel: { label: "Panel samping", hint: "Kamera besar, kontrol di samping atau di bawah" },
  fullscreen: { label: "Layar penuh", hint: "Live view memenuhi layar, tombol melayang" },
  strip: { label: "Galeri bawah", hint: "Foto hasil berderet di bawah kamera" },
};
export const TEMPLATE_IDS = Object.keys(TEMPLATE_INFO) as TemplateId[];

function blocksOf(template: TemplateId, orientation: DesignOrientation): CaptureBlock[] {
  return Object.entries(TEMPLATE_BOXES[template][orientation]).map(([type, box]) => {
    const [x, y, w, h, z = 2, extra] = box as Box;
    return { id: type, type: type as BlockType, x, y, w, h, z, ...(type === "shutter" ? { shape: "circle" as const } : {}), ...extra };
  });
}

export function templateDesign(template: TemplateId): CaptureDesign {
  return { enabled: true, showSteps: true, landscape: blocksOf(template, "landscape"), portrait: blocksOf(template, "portrait") };
}

// ------------------------------------------------------------------ validation
const HEX = /^#[0-9a-fA-F]{6}$/;
const BLOCK_ID = /^[a-z0-9-]{1,40}$/;
const SHAPES: readonly BlockShape[] = ["circle", "rounded", "square", "fill", "arch"];

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const hex = (value: unknown) => (typeof value === "string" && HEX.test(value) ? value : undefined);
const clampNumber = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const num = (value: unknown, min: number, max: number) => (typeof value === "number" && Number.isFinite(value) ? clampNumber(value, min, max) : undefined);
const round1 = (value: number) => Math.round(value * 10) / 10;

/** A stored file, or an inline picture the server has not stored yet. */
function imageUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (/^(https?:\/\/|\/storage\/)[^\s"'<>\\]+$/.test(value)) return value;
  return /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined;
}

/** Keeps a box inside the screen and not smaller than MIN_BLOCK_SIZE. */
export function fitBox(box: { x: number; y: number; w: number; h: number }) {
  const w = round1(clampNumber(box.w, MIN_BLOCK_SIZE, 100));
  const h = round1(clampNumber(box.h, MIN_BLOCK_SIZE, 100));
  return { w, h, x: round1(clampNumber(box.x, 0, 100 - w)), y: round1(clampNumber(box.y, 0, 100 - h)) };
}

function sanitizeBlock(raw: unknown): CaptureBlock | null {
  if (!isObj(raw)) return null;
  const type = BLOCK_TYPES.find((t) => t === raw.type);
  const id = typeof raw.id === "string" && BLOCK_ID.test(raw.id) ? raw.id : null;
  const geometry = [raw.x, raw.y, raw.w, raw.h].map((v) => num(v, -1000, 1000));
  if (!type || !id || geometry.some((v) => v === undefined)) return null;
  const [x, y, w, h] = geometry as number[];
  const block: CaptureBlock = { id, type, ...fitBox({ x, y, w, h }), z: Math.round(num(raw.z, 0, 50) ?? 2) };
  const optional: Partial<CaptureBlock> = {
    hidden: raw.hidden === true && !REQUIRED_BLOCKS.includes(type) ? true : undefined,
    bg: hex(raw.bg),
    bgOpacity: num(raw.bgOpacity, 0, 100),
    color: hex(raw.color),
    border: hex(raw.border),
    borderWidth: num(raw.borderWidth, 0, 12),
    radius: num(raw.radius, 0, 200),
    label: typeof raw.label === "string" && raw.label !== "" ? raw.label.slice(0, 80) : undefined,
    textScale: num(raw.textScale, 40, 300),
    shape: SHAPES.find((s) => s === raw.shape),
    fit: raw.fit === "cover" || raw.fit === "contain" ? raw.fit : undefined,
    image: imageUrl(raw.image),
    columns: num(raw.columns, 0, 6),
    hideIcon: raw.hideIcon === true ? true : undefined,
  };
  for (const [key, value] of Object.entries(optional)) if (value !== undefined) (block as unknown as Obj)[key] = value;
  return block;
}

function sanitizeBlocks(value: unknown, orientation: DesignOrientation): CaptureBlock[] {
  const out: CaptureBlock[] = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const block = sanitizeBlock(raw);
    if (!block || out.length >= MAX_BLOCKS) continue;
    if (out.some((b) => b.id === block.id || (b.type === block.type && !REPEATABLE_BLOCKS.includes(block.type)))) continue;
    out.push(block);
  }
  // A required block that went missing comes back at its usual place.
  const fallback = blocksOf("panel", orientation);
  for (const type of REQUIRED_BLOCKS) {
    if (!out.some((b) => b.type === type)) out.push(fallback.find((b) => b.type === type)!);
  }
  return out;
}

/** null = no free layout: the screen keeps the layout of the kiosk style. */
export function sanitizeCaptureDesign(value: unknown): CaptureDesign | null {
  if (!isObj(value) || !Array.isArray(value.landscape) || !Array.isArray(value.portrait)) return null;
  return {
    enabled: value.enabled === true,
    showSteps: value.showSteps !== false,
    landscape: sanitizeBlocks(value.landscape, "landscape"),
    portrait: sanitizeBlocks(value.portrait, "portrait"),
  };
}

// ------------------------------------------------------------------ helpers for the kiosk and the editor
/** Columns that give the biggest 3:2 photo tiles inside a box of `width` × `height` pixels. */
export function photoColumns(count: number, width: number, height: number): number {
  let best = 1;
  let bestSize = 0;
  for (let columns = 1; columns <= Math.max(1, Math.min(6, count)); columns++) {
    const rows = Math.ceil(count / columns);
    const size = Math.min(width / columns, (height / rows) * 1.5);
    if (size > bestSize + 0.5) {
      best = columns;
      bestSize = size;
    }
  }
  return best;
}

const PRESSABLE: readonly BlockType[] = ["shutter", "mode", "zoom", "mirror", "filter", "continue"];
const overlaps = (a: CaptureBlock, b: CaptureBlock) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Problems a customer would run into on a screen of the given size (CSS px). */
export function designWarnings(blocks: CaptureBlock[], width: number, height: number): { id: string; message: string }[] {
  const warnings: { id: string; message: string }[] = [];
  const visible = blocks.filter((b) => !b.hidden);
  for (const block of visible) {
    const short = Math.min((block.w / 100) * width, (block.h / 100) * height);
    if (block.type === "shutter" && short < 80) warnings.push({ id: block.id, message: "Tombol jepret terlalu kecil untuk ditekan dengan mudah (minimal 80 px)." });
    else if (PRESSABLE.includes(block.type) && short < 40) warnings.push({ id: block.id, message: `${BLOCK_LABEL[block.type]} terlalu kecil untuk jari (minimal 40 px).` });
    if (block.type === "live" && (block.w * block.h) / 10000 < 0.2) warnings.push({ id: block.id, message: "Live view sangat kecil, pelanggan sulit melihat posenya." });
  }
  const shutter = visible.find((b) => b.type === "shutter");
  if (shutter) {
    // "continue" only shows once the photos are taken, so it may share the shutter's place.
    for (const other of visible) {
      const above = other.z > shutter.z || (other.z === shutter.z && visible.indexOf(other) > visible.indexOf(shutter));
      if (other !== shutter && other.type !== "continue" && above && overlaps(other, shutter)) {
        warnings.push({ id: other.id, message: `${BLOCK_LABEL[other.type]} menutupi tombol jepret.` });
      }
    }
  }
  return warnings;
}
