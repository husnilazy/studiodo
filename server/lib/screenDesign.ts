// Free screen layouts ("UI Builder"): the tenant places every block of a kiosk screen — on the photo session the live view,
// shutter, photo list and buttons; on the start screen the logo, texts and start button; on both their own texts, pictures,
// videos and running text — and styles each one.
//
// Shared by the server (validation) and the kiosk + editor, so this file must stay PURE: no imports, no Node/browser APIs.
// Boxes are in % of the screen, one layout per orientation. Every block fills its box and sizes its content from it, so
// the same design works on screens of different sizes and shapes.

export const BLOCK_TYPES = [
  "live", "shutter", "photos", "title", "counter", "timer", "mode", "zoom", "mirror", "filter", "continue", // photo session (+ "framepreview")
  "logo", "headline", "subheadline", "start", "promo", "banner", // start screen
  "packages", "back", // package picker ("back" is shared with payment)
  "total", "methods", // payment
  "preview", "qr", "finish", "print", "send", "extra", "countdown", // result
  "filters", "frames", "framepreview", "next", "noframe", // frame picker
  "tabs", "tools", "options", // photo editor
  "choices", // camera view question
  "steps", // how to use
  "text", "image", "video", "marquee", // own blocks, any screen
] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];
export type BlockShape = "circle" | "rounded" | "square" | "fill" | "arch";
export type DesignOrientation = "landscape" | "portrait";

export interface ScreenBlock {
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
  /** Live view, pictures and videos. */
  fit?: "cover" | "contain";
  /** Picture of an image block or running text, a picture used as a button, or a transparent frame over the live view. */
  image?: string;
  /** Video file of a video block (already stored; never inline). */
  video?: string;
  align?: "left" | "center" | "right";
  /** Running text: seconds for one full pass, and travel direction. */
  speed?: number;
  reverse?: boolean;
  /** Photo list columns; 0 = automatic. */
  columns?: number;
  hideIcon?: boolean;
  // Package list: the block's own colors, border and radius paint each package card; these add the rest.
  /** Unset = the layout that belongs to the kiosk style. */
  cardLayout?: "grid" | "list" | "carousel";
  priceColor?: string;
  buttonBg?: string;
  buttonColor?: string;
  buttonRadius?: number;
  hideImage?: boolean;
  hideDescription?: boolean;
  hideFeatures?: boolean;
  // Payment choices: own names for the three ways to pay.
  qrisLabel?: string;
  voucherLabel?: string;
  cashLabel?: string;
  // Camera view question: own names for the two choices.
  mirrorLabel?: string;
  normalLabel?: string;
  // How to use: own wording per step, keyed by the step's name in the kiosk flow.
  stepTitles?: Record<string, string>;
  stepTexts?: Record<string, string>;
}

export type DesignScreen = "capture" | "idle" | "tutorial" | "packages" | "orientation" | "payment" | "frame" | "preview" | "result";

export interface ScreenDesign {
  enabled: boolean;
  /** The step indicator at the top of the screen. */
  showSteps: boolean;
  /** Start screen: a tap anywhere starts, not only the start button. */
  tapAnywhere?: boolean;
  /** Start screen: how much the cover picture/video is darkened, 0–80. */
  coverDim?: number;
  landscape: ScreenBlock[];
  portrait: ScreenBlock[];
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
  logo: "Logo",
  headline: "Judul besar",
  subheadline: "Subjudul",
  start: "Tombol mulai",
  promo: "Promo",
  banner: "Banner",
  text: "Teks",
  image: "Gambar",
  video: "Video",
  marquee: "Teks berjalan",
  packages: "Daftar paket",
  back: "Tombol kembali",
  total: "Total harga",
  methods: "Pilihan bayar",
  preview: "Hasil foto",
  qr: "Kode QR",
  finish: "Mulai sesi baru",
  print: "Tombol cetak",
  send: "Kirim hasil",
  extra: "Tambah cetak",
  countdown: "Hitung mundur",
  filters: "Filter frame",
  frames: "Daftar frame",
  framepreview: "Pratinjau frame",
  next: "Tombol lanjut",
  noframe: "Tanpa frame",
  tabs: "Pilihan alat",
  tools: "Panel alat",
  options: "Arah hasil & ulangi",
  choices: "Pilihan tampilan",
  steps: "Daftar langkah",
};
/** The steps a "how to use" list can describe (the kiosk flow without the tutorial itself). */
export const TUTORIAL_STEPS = ["packages", "orientation", "payment", "frame", "capture", "preview", "result"] as const;

/** These may appear any number of times, on any screen; every other block exists at most once. */
export const REPEATABLE_BLOCKS: readonly BlockType[] = ["text", "image", "video", "marquee"];
export const MAX_BLOCKS = 30;
export const MIN_BLOCK_SIZE = 3;

type Box = [x: number, y: number, w: number, h: number, z?: number, extra?: Partial<ScreenBlock>];
type TemplateBoxes = Partial<Record<BlockType, Box>>;
interface Template {
  label: string;
  hint: string;
  landscape: TemplateBoxes;
  portrait: TemplateBoxes;
}

const CAPTURE_BOXES: Record<"panel" | "fullscreen" | "strip", Record<DesignOrientation, TemplateBoxes>> = {
  panel: {
    landscape: {
      framepreview: [1, 9, 16.5, 89], live: [18.5, 9, 60, 89, 1], title: [79.5, 9, 19.5, 6], counter: [79.5, 16, 9.5, 6], timer: [89.5, 16, 9.5, 6], mode: [79.5, 23.5, 19.5, 7],
      photos: [79.5, 32, 19.5, 40], continue: [79.5, 73, 19.5, 8, 6], shutter: [79.5, 82, 19.5, 16, 5],
      zoom: [57, 11, 13, 7, 5], mirror: [71, 11, 6, 7, 5], filter: [20, 88.5, 10, 7.5, 5],
    },
    portrait: {
      live: [2, 7, 96, 42, 1], framepreview: [4, 62, 25, 22], title: [4, 50.5, 44, 4.5], counter: [58, 50.5, 18, 4.5], timer: [78, 50.5, 18, 4.5], mode: [4, 56, 92, 5],
      photos: [31, 62, 65, 22], continue: [18, 84.5, 64, 5, 6], shutter: [32, 90, 36, 9, 5],
      zoom: [55, 8.5, 28, 4.5, 5], mirror: [84, 8.5, 12, 4.5, 5], filter: [4, 43, 22, 4.5, 5],
    },
  },
  fullscreen: {
    landscape: {
      live: [0, 0, 100, 100, 0, { radius: 0 }], title: [40, 9, 20, 6, 5, { hidden: true }], counter: [1.5, 9, 9, 6, 5], timer: [11.5, 9, 9, 6, 5], mode: [22, 9, 20, 6, 5],
      photos: [1.5, 17, 9, 68, 5, { columns: 1 }], framepreview: [85, 17, 13.5, 62, 4], continue: [76, 88, 22.5, 9, 6], shutter: [42, 81, 16, 17, 5],
      zoom: [75, 9, 14, 7, 5], mirror: [90, 9, 8.5, 7, 5], filter: [1.5, 89, 10, 7.5, 5],
    },
    portrait: {
      live: [0, 0, 100, 100, 0, { radius: 0 }], title: [30, 12.5, 40, 4.5, 5, { hidden: true }], counter: [3, 7, 18, 4.5, 5], timer: [23, 7, 18, 4.5, 5], mode: [43, 7, 54, 4.5, 5],
      photos: [3, 73, 94, 11, 5], framepreview: [80, 20, 17, 40, 4, { hidden: true }], continue: [18, 84.5, 64, 5, 6], shutter: [32, 90, 36, 9, 5],
      zoom: [55, 13, 28, 4.5, 5], mirror: [84, 13, 13, 4.5, 5], filter: [3, 67, 22, 4.5, 5],
    },
  },
  strip: {
    landscape: {
      framepreview: [1, 9, 16.5, 66], live: [18.5, 9, 80.5, 66, 1], title: [2.5, 11, 22, 6, 5, { hidden: true }], counter: [72.5, 77, 11, 6.5], timer: [72.5, 84.5, 11, 6.5], mode: [60, 11, 17, 7, 5],
      photos: [1, 77, 70, 21], continue: [39, 64, 22, 9, 6], shutter: [84.5, 77, 14.5, 21, 5],
      zoom: [78, 11, 13, 7, 5], mirror: [92, 11, 6, 7, 5], filter: [20, 66, 10, 7.5, 5],
    },
    portrait: {
      live: [2, 7, 96, 60, 1], framepreview: [76, 22, 20, 40, 4], title: [4, 68, 44, 4.5], counter: [58, 68, 18, 4.5], timer: [78, 68, 18, 4.5], mode: [4, 73.5, 92, 4.5],
      photos: [4, 79, 92, 10, 1, { columns: 6 }], continue: [18, 60, 64, 5.5, 6], shutter: [32, 89.5, 36, 9.5, 5],
      zoom: [55, 8.5, 28, 4.5, 5], mirror: [84, 8.5, 12, 4.5, 5], filter: [4, 8.5, 22, 4.5, 5],
    },
  },
};

const LEFT = { align: "left" as const };
const IDLE_TEMPLATES: Record<string, Template> = {
  center: {
    label: "Tengah",
    hint: "Logo, judul, dan tombol di tengah",
    landscape: { logo: [30, 12, 40, 24], headline: [10, 37, 80, 18], subheadline: [20, 56, 60, 8], start: [33, 68, 34, 13, 5], promo: [26, 87, 48, 9], banner: [78, 70, 19, 16] },
    portrait: { logo: [15, 18, 70, 15], headline: [6, 35, 88, 12], subheadline: [10, 48, 80, 6], start: [16, 58, 68, 8.5, 5], banner: [25, 70, 50, 15], promo: [8, 89, 84, 6] },
  },
  left: {
    label: "Rata kiri",
    hint: "Tulisan besar di kiri, gambar di kanan",
    landscape: { logo: [7, 12, 34, 22, 2, LEFT], headline: [7, 36, 56, 18, 2, LEFT], subheadline: [7, 55, 50, 8, 2, LEFT], start: [7, 67, 34, 13, 5], promo: [7, 87, 48, 9, 2, LEFT], banner: [68, 58, 26, 32] },
    portrait: { logo: [7, 16, 60, 14, 2, LEFT], headline: [7, 32, 86, 12, 2, LEFT], subheadline: [7, 45, 80, 6, 2, LEFT], start: [7, 55, 72, 8.5, 5], banner: [25, 68, 50, 17], promo: [7, 89, 86, 6, 2, LEFT] },
  },
  bottom: {
    label: "Di bawah",
    hint: "Cover terlihat penuh, ajakan di bawah",
    landscape: { logo: [6, 7, 28, 18, 2, LEFT], promo: [52, 7, 42, 9], headline: [6, 50, 62, 17, 2, LEFT], subheadline: [6, 68, 62, 8, 2, LEFT], start: [6, 79, 88, 14, 5], banner: [72, 45, 22, 28] },
    portrait: { logo: [8, 6, 60, 12, 2, LEFT], banner: [25, 36, 50, 18], headline: [6, 58, 88, 11, 2, LEFT], subheadline: [6, 70, 88, 6, 2, LEFT], start: [6, 79, 88, 9, 5], promo: [8, 91, 84, 6] },
  },
};

const PACKAGE_TEMPLATES: Record<string, Template> = {
  center: {
    label: "Judul di atas",
    hint: "Judul, daftar paket, tombol kembali di bawah",
    landscape: { title: [15, 9, 70, 10], packages: [3, 20.5, 94, 67], back: [37, 89, 26, 9] },
    portrait: { title: [8, 7, 84, 7], packages: [3, 15.5, 94, 73], back: [24, 90.5, 52, 6] },
  },
  side: {
    label: "Judul di samping",
    hint: "Judul dan tombol kembali di kiri, paket di kanan",
    landscape: { title: [2.5, 11, 26, 18, 2, { align: "left" }], packages: [30, 10, 68, 88], back: [2.5, 87, 22, 10] },
    portrait: { title: [5, 7, 90, 7, 2, { align: "left" }], packages: [3, 15, 94, 76], back: [5, 92.5, 50, 5.5] },
  },
  wide: {
    label: "Paket penuh",
    hint: "Daftar paket seluas mungkin",
    landscape: { title: [3, 9, 55, 8, 2, { align: "left" }], back: [76, 9, 21, 8], packages: [2, 18.5, 96, 80] },
    portrait: { title: [4, 7, 58, 6, 2, { align: "left" }], back: [65, 7.2, 31, 5.6], packages: [3, 14, 94, 84.5] },
  },
};

const PAYMENT_TEMPLATES: Record<string, Template> = {
  center: {
    label: "Di tengah",
    hint: "Judul, total, lalu pilihan bayar",
    landscape: { title: [15, 9, 70, 13], total: [33, 23, 34, 15], methods: [3, 40, 94, 48], back: [37, 89.5, 26, 8.5] },
    portrait: { title: [6, 7, 88, 10], total: [18, 18.5, 64, 10], methods: [4, 30, 92, 59], back: [24, 90.5, 52, 6] },
  },
  side: {
    label: "Total di samping",
    hint: "Judul dan total di kiri, pilihan bayar di kanan",
    landscape: { title: [3, 11, 31, 18, 2, { align: "left" }], total: [3, 33, 31, 24], methods: [37, 10, 60, 87], back: [3, 86.5, 24, 10] },
    portrait: { title: [5, 7, 90, 10, 2, { align: "left" }], total: [5, 18.5, 90, 11], methods: [4, 31, 92, 60], back: [5, 92.5, 55, 5.5] },
  },
};

const RESULT_TEMPLATES: Record<string, Template> = {
  split: {
    label: "Foto dan QR",
    hint: "Hasil foto di kiri atau atas, QR dan tombol di sampingnya",
    landscape: {
      title: [3, 9, 46, 12, 2, { align: "left" }], countdown: [51, 10.5, 23, 7], finish: [76, 9.5, 21, 9], preview: [3, 22, 58, 75],
      qr: [63, 22, 34, 49], print: [63, 72.5, 34, 11], send: [63, 85, 16.5, 12], extra: [80.5, 85, 16.5, 12],
    },
    portrait: {
      title: [5, 7, 55, 7.5, 2, { align: "left" }], finish: [62, 7.5, 33, 6], countdown: [62, 14, 33, 3], preview: [5, 18, 90, 40.5],
      qr: [5, 59.5, 90, 27.5], print: [5, 87.5, 90, 5.5], send: [5, 94, 44, 5], extra: [51, 94, 44, 5],
    },
  },
  scan: {
    label: "QR besar",
    hint: "Ajak pelanggan memindai: QR dibuat paling menonjol",
    landscape: {
      title: [3, 9, 46, 11, 2, { align: "left" }], countdown: [51, 10, 23, 7], finish: [76, 9, 21, 9], preview: [3, 22, 45, 75],
      qr: [50, 22, 47, 60], print: [50, 84, 23, 13], send: [74.5, 84, 11, 13], extra: [86, 84, 11, 13],
    },
    portrait: {
      title: [5, 7, 55, 7.5, 2, { align: "left" }], finish: [62, 7.5, 33, 6], countdown: [62, 14, 33, 3], preview: [8, 18, 84, 34],
      qr: [5, 53.5, 90, 33], print: [5, 87.5, 90, 5.5], send: [5, 94, 44, 5], extra: [51, 94, 44, 5],
    },
  },
};

const FRAME_TEMPLATES: Record<string, Template> = {
  side: {
    label: "Daftar dan pratinjau",
    hint: "Pilih di daftar, lihat besar di samping atau bawah",
    landscape: {
      title: [3, 8.5, 57, 12, 2, { align: "left" }], filters: [3, 21.5, 57, 11], frames: [3, 33.5, 57, 64.5], framepreview: [62, 9, 35, 75],
      back: [62, 86, 10.5, 12], noframe: [73.5, 86, 10.5, 12], next: [85, 86, 12, 12],
    },
    portrait: {
      title: [5, 7, 90, 9], filters: [3, 17, 94, 9], frames: [3, 27, 94, 40], framepreview: [3, 68, 94, 22],
      back: [3, 92, 27, 6], noframe: [32, 92, 27, 6], next: [61, 92, 36, 6],
    },
  },
  wide: {
    label: "Daftar penuh",
    hint: "Frame sebanyak mungkin di satu layar",
    landscape: {
      title: [3, 8.5, 94, 11], filters: [3, 20.5, 94, 10], frames: [3, 31.5, 94, 55],
      back: [3, 88, 18, 10], noframe: [57, 88, 18, 10], next: [77, 88, 20, 10],
    },
    portrait: {
      title: [5, 7, 90, 9], filters: [3, 17, 94, 9], frames: [3, 27, 94, 63.5],
      back: [3, 92, 27, 6], noframe: [32, 92, 27, 6], next: [61, 92, 36, 6],
    },
  },
};

const EDIT_TEMPLATES: Record<string, Template> = {
  right: {
    label: "Alat di kanan",
    hint: "Foto besar di kiri atau atas, alat di kanan atau bawah",
    landscape: {
      title: [3, 8.5, 45, 9, 2, { align: "left" }], timer: [62, 9, 13, 8], next: [76, 8.5, 21, 9],
      preview: [3, 19, 60, 79], tabs: [65, 19, 32, 12], tools: [65, 32, 32, 53], options: [65, 86, 32, 12],
    },
    portrait: {
      title: [4, 7, 44, 6, 2, { align: "left" }], timer: [50, 7.4, 17, 5.2], next: [69, 7, 28, 6],
      preview: [3, 14, 94, 44.5], tabs: [3, 59.5, 94, 7], tools: [3, 67.5, 94, 24], options: [3, 92.5, 94, 6.5],
    },
  },
  left: {
    label: "Alat di kiri",
    hint: "Untuk tablet yang alatnya lebih enak di tangan kiri",
    landscape: {
      title: [3, 8.5, 45, 9, 2, { align: "left" }], timer: [62, 9, 13, 8], next: [76, 8.5, 21, 9],
      preview: [37, 19, 60, 79], tabs: [3, 19, 32, 12], tools: [3, 32, 32, 53], options: [3, 86, 32, 12],
    },
    portrait: {
      title: [4, 7, 44, 6, 2, { align: "left" }], timer: [50, 7.4, 17, 5.2], next: [69, 7, 28, 6],
      tabs: [3, 14, 94, 7], tools: [3, 22, 94, 24], options: [3, 47, 94, 6.5], preview: [3, 54.5, 94, 44],
    },
  },
};

const ORIENTATION_TEMPLATES: Record<string, Template> = {
  center: {
    label: "Di tengah",
    hint: "Judul, dua pilihan, tombol kembali",
    landscape: { title: [15, 9, 70, 13], choices: [8, 23.5, 84, 63], back: [34, 88, 32, 10] },
    portrait: { title: [6, 7, 88, 10], choices: [4, 18.5, 92, 70], back: [20, 90.5, 60, 6] },
  },
  side: {
    label: "Judul di samping",
    hint: "Judul di kiri, pilihan di kanan",
    landscape: { title: [3, 11, 28, 24, 2, { align: "left" }], choices: [33, 10, 64, 88], back: [3, 87, 28, 10] },
    portrait: { title: [5, 7, 90, 10, 2, { align: "left" }], choices: [4, 18.5, 92, 72], back: [5, 92.5, 62, 5.5] },
  },
};

const TUTORIAL_TEMPLATES: Record<string, Template> = {
  center: {
    label: "Di tengah",
    hint: "Judul, langkah-langkah, tombol mulai",
    landscape: { title: [12, 5, 76, 17], steps: [4, 23.5, 92, 60], next: [33, 86, 34, 11] },
    portrait: { title: [6, 4, 88, 12], steps: [4, 17.5, 92, 70], next: [15, 90, 70, 7] },
  },
  side: {
    label: "Judul di samping",
    hint: "Judul dan tombol di kiri, langkah di kanan",
    landscape: { title: [3, 8, 28, 36, 2, { align: "left" }], next: [3, 83, 28, 13], steps: [33, 4, 64, 92] },
    portrait: { title: [5, 4, 90, 12, 2, { align: "left" }], steps: [4, 17.5, 92, 71], next: [5, 91, 90, 6.5] },
  },
};

const CAPTURE_TEMPLATES: Record<string, Template> = {
  panel: { label: "Panel samping", hint: "Kamera besar, kontrol di samping atau di bawah", ...CAPTURE_BOXES.panel },
  fullscreen: { label: "Layar penuh", hint: "Live view memenuhi layar, tombol melayang", ...CAPTURE_BOXES.fullscreen },
  strip: { label: "Galeri bawah", hint: "Foto hasil berderet di bawah kamera", ...CAPTURE_BOXES.strip },
};

export interface ScreenSpec {
  label: string;
  /** The built-in blocks of this screen (own blocks are allowed everywhere). */
  types: readonly BlockType[];
  /** Without these the screen cannot do its job, so they can be restyled and moved but never removed. */
  required: readonly BlockType[];
  templates: Record<string, Template>;
  /** The template that fills in missing required blocks and starts a new design. */
  base: string;
  extras: Partial<ScreenDesign>;
}

export const SCREEN_SPECS: Record<DesignScreen, ScreenSpec> = {
  idle: {
    label: "Layar awal",
    types: ["logo", "headline", "subheadline", "start", "promo", "banner"],
    required: ["start"],
    templates: IDLE_TEMPLATES,
    base: "center",
    extras: { showSteps: false, tapAnywhere: true, coverDim: 30 },
  },
  packages: {
    label: "Pilih paket",
    types: ["title", "packages", "back"],
    required: ["packages", "back"],
    templates: PACKAGE_TEMPLATES,
    base: "center",
    extras: { showSteps: true },
  },
  payment: {
    label: "Pembayaran",
    types: ["title", "total", "methods", "back"],
    // The customer must always see what they pay, be able to pay, and be able to step back.
    required: ["total", "methods", "back"],
    templates: PAYMENT_TEMPLATES,
    base: "center",
    extras: { showSteps: true },
  },
  result: {
    label: "Hasil",
    types: ["title", "preview", "qr", "finish", "print", "send", "extra", "countdown"],
    // The photo, the download code, printing (the only way to print when auto-print is off) and the way back.
    required: ["preview", "qr", "finish", "print"],
    templates: RESULT_TEMPLATES,
    base: "split",
    extras: { showSteps: true },
  },
  frame: {
    label: "Pilih frame",
    types: ["title", "filters", "frames", "framepreview", "next", "noframe", "back"],
    // The filters are the only way to the other frame shape, and "no frame" the only way on when frames cannot load.
    required: ["filters", "frames", "next", "noframe", "back"],
    templates: FRAME_TEMPLATES,
    base: "side",
    extras: { showSteps: true },
  },
  preview: {
    label: "Edit foto",
    types: ["title", "timer", "next", "preview", "tabs", "tools", "options"],
    // Without the photo, the tools, the output options (mirror / retake) or the way on, the step cannot be finished properly.
    required: ["preview", "tabs", "tools", "options", "next"],
    templates: EDIT_TEMPLATES,
    base: "right",
    extras: { showSteps: true },
  },
  orientation: {
    label: "Tampilan kamera",
    types: ["title", "choices", "back"],
    required: ["choices", "back"],
    templates: ORIENTATION_TEMPLATES,
    base: "center",
    extras: { showSteps: true },
  },
  tutorial: {
    label: "Tutorial",
    types: ["title", "steps", "next"],
    required: ["steps", "next"],
    templates: TUTORIAL_TEMPLATES,
    base: "center",
    // The tutorial is not a numbered step of the flow, so it has no step indicator.
    extras: { showSteps: false },
  },
  capture: {
    label: "Sesi foto",
    types: ["live", "shutter", "photos", "framepreview", "title", "counter", "timer", "mode", "zoom", "mirror", "filter", "continue"],
    required: ["live", "shutter", "continue"],
    templates: CAPTURE_TEMPLATES,
    base: "panel",
    extras: { showSteps: true },
  },
};

function blocksOf(screen: DesignScreen, template: string, orientation: DesignOrientation): ScreenBlock[] {
  return Object.entries(SCREEN_SPECS[screen].templates[template][orientation]).map(([type, box]) => {
    const [x, y, w, h, z = 2, extra] = box as Box;
    return { id: type, type: type as BlockType, x, y, w, h, z, ...(type === "shutter" ? { shape: "circle" as const } : {}), ...extra };
  });
}

export function templateDesign(screen: DesignScreen, template = SCREEN_SPECS[screen].base): ScreenDesign {
  return { enabled: true, showSteps: true, ...SCREEN_SPECS[screen].extras, landscape: blocksOf(screen, template, "landscape"), portrait: blocksOf(screen, template, "portrait") };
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

const STORED = /^(https?:\/\/|\/storage\/)[^\s"'<>\\]+$/;
const storedUrl = (value: unknown) => (typeof value === "string" && STORED.test(value) ? value : undefined);

/** A stored file, or an inline picture the server has not stored yet. */
function imageUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (STORED.test(value)) return value;
  return /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined;
}

/** Keeps a box inside the screen and not smaller than MIN_BLOCK_SIZE. */
export function fitBox(box: { x: number; y: number; w: number; h: number }) {
  const w = round1(clampNumber(box.w, MIN_BLOCK_SIZE, 100));
  const h = round1(clampNumber(box.h, MIN_BLOCK_SIZE, 100));
  return { w, h, x: round1(clampNumber(box.x, 0, 100 - w)), y: round1(clampNumber(box.y, 0, 100 - h)) };
}

const words = (value: unknown) => (typeof value === "string" && value !== "" ? value.slice(0, 80) : undefined);

function stepWords(value: unknown): Record<string, string> | undefined {
  if (!isObj(value)) return undefined;
  const entries = TUTORIAL_STEPS.flatMap((step) => {
    const text = words(value[step]);
    return text ? [[step, text] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function sanitizeBlock(raw: unknown, screen: DesignScreen): ScreenBlock | null {
  if (!isObj(raw)) return null;
  const type = BLOCK_TYPES.find((t) => t === raw.type && (SCREEN_SPECS[screen].types.includes(t) || REPEATABLE_BLOCKS.includes(t)));
  const id = typeof raw.id === "string" && BLOCK_ID.test(raw.id) ? raw.id : null;
  const geometry = [raw.x, raw.y, raw.w, raw.h].map((v) => num(v, -1000, 1000));
  if (!type || !id || geometry.some((v) => v === undefined)) return null;
  const [x, y, w, h] = geometry as number[];
  const block: ScreenBlock = { id, type, ...fitBox({ x, y, w, h }), z: Math.round(num(raw.z, 0, 50) ?? 2) };
  const optional: Partial<ScreenBlock> = {
    hidden: raw.hidden === true && !SCREEN_SPECS[screen].required.includes(type) ? true : undefined,
    bg: hex(raw.bg),
    bgOpacity: num(raw.bgOpacity, 0, 100),
    color: hex(raw.color),
    border: hex(raw.border),
    borderWidth: num(raw.borderWidth, 0, 12),
    radius: num(raw.radius, 0, 200),
    label: words(raw.label),
    textScale: num(raw.textScale, 40, 300),
    shape: SHAPES.find((s) => s === raw.shape),
    fit: raw.fit === "cover" || raw.fit === "contain" ? raw.fit : undefined,
    image: imageUrl(raw.image),
    video: storedUrl(raw.video),
    align: raw.align === "left" || raw.align === "center" || raw.align === "right" ? raw.align : undefined,
    speed: num(raw.speed, 5, 60),
    reverse: raw.reverse === true ? true : undefined,
    columns: num(raw.columns, 0, 6),
    hideIcon: raw.hideIcon === true ? true : undefined,
    cardLayout: raw.cardLayout === "grid" || raw.cardLayout === "list" || raw.cardLayout === "carousel" ? raw.cardLayout : undefined,
    priceColor: hex(raw.priceColor),
    buttonBg: hex(raw.buttonBg),
    buttonColor: hex(raw.buttonColor),
    buttonRadius: num(raw.buttonRadius, 0, 60),
    hideImage: raw.hideImage === true ? true : undefined,
    hideDescription: raw.hideDescription === true ? true : undefined,
    hideFeatures: raw.hideFeatures === true ? true : undefined,
    qrisLabel: words(raw.qrisLabel),
    voucherLabel: words(raw.voucherLabel),
    cashLabel: words(raw.cashLabel),
    mirrorLabel: words(raw.mirrorLabel),
    normalLabel: words(raw.normalLabel),
    stepTitles: stepWords(raw.stepTitles),
    stepTexts: stepWords(raw.stepTexts),
  };
  for (const [key, value] of Object.entries(optional)) if (value !== undefined) (block as unknown as Obj)[key] = value;
  return block;
}

function sanitizeBlocks(value: unknown, screen: DesignScreen, orientation: DesignOrientation): ScreenBlock[] {
  const out: ScreenBlock[] = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const block = sanitizeBlock(raw, screen);
    if (!block || out.length >= MAX_BLOCKS) continue;
    if (out.some((b) => b.id === block.id || (b.type === block.type && !REPEATABLE_BLOCKS.includes(block.type)))) continue;
    out.push(block);
  }
  // A required block that went missing comes back at its usual place.
  const fallback = blocksOf(screen, SCREEN_SPECS[screen].base, orientation);
  for (const type of SCREEN_SPECS[screen].required) {
    if (!out.some((b) => b.type === type)) out.push(fallback.find((b) => b.type === type)!);
  }
  return out;
}

/**
 * v0.1.46 narrowed the live view of "panel" layouts to make room for the frame preview, and a server that did not know the
 * block dropped it, leaving a small live view beside a hole. Such a layout (narrow full-height live view, photo list at the
 * panel position, no frame preview) gets the panel template's live view, frame preview and on-picture buttons back.
 */
function healNarrowedPanel(blocks: ScreenBlock[]): ScreenBlock[] {
  const live = blocks.find((b) => b.type === "live");
  const photos = blocks.find((b) => b.type === "photos");
  if (!live || !photos || blocks.some((b) => b.type === "framepreview")) return blocks;
  if (live.w > 60.5 || live.y !== 9 || live.h !== 89 || photos.x !== 79.5) return blocks;
  const template = blocksOf("capture", "panel", "landscape");
  const fixed = new Set<BlockType>(["live", "zoom", "mirror", "filter"]);
  const healed = blocks.map((b) => {
    const t = fixed.has(b.type) ? template.find((x) => x.type === b.type) : undefined;
    return t ? { ...b, x: t.x, y: t.y, w: t.w, h: t.h } : b;
  });
  return [...healed, template.find((b) => b.type === "framepreview")!];
}

/** null = no free layout: the screen keeps the layout of the kiosk style. */
export function sanitizeScreenDesign(screen: DesignScreen, value: unknown): ScreenDesign | null {
  if (!isObj(value) || !Array.isArray(value.landscape) || !Array.isArray(value.portrait)) return null;
  return {
    enabled: value.enabled === true,
    showSteps: value.showSteps !== false,
    ...(screen === "idle" ? { tapAnywhere: value.tapAnywhere !== false, coverDim: Math.round(num(value.coverDim, 0, 80) ?? 30) } : {}),
    landscape: screen === "capture" ? healNarrowedPanel(sanitizeBlocks(value.landscape, screen, "landscape")) : sanitizeBlocks(value.landscape, screen, "landscape"),
    portrait: sanitizeBlocks(value.portrait, screen, "portrait"),
  };
}

// ------------------------------------------------------------------ helpers for the kiosk and the editor
/**
 * A session without a frame has nothing to draw in the frame-preview block: the block beside it (live view or photo list)
 * takes that space, so there is never a hole in the screen and the live view stays big and centred.
 */
export function withoutFramePreview(blocks: ScreenBlock[]): ScreenBlock[] {
  const frame = blocks.find((b) => b.type === "framepreview" && !b.hidden);
  if (!frame) return blocks;
  const beside = (b: ScreenBlock) =>
    !b.hidden &&
    Math.min(b.y + b.h, frame.y + frame.h) - Math.max(b.y, frame.y) >= frame.h * 0.5 &&
    Math.max(b.x, frame.x) - Math.min(b.x + b.w, frame.x + frame.w) <= 3;
  const taker = blocks.find((b) => b.type === "live" && beside(b)) ?? blocks.find((b) => b.type === "photos" && beside(b));
  if (!taker) return blocks;
  const x = Math.min(taker.x, frame.x);
  const w = Math.max(taker.x + taker.w, frame.x + frame.w) - x;
  return blocks.map((b) => (b === taker ? { ...b, x, w } : b));
}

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

const PRESSABLE: readonly BlockType[] = ["shutter", "start", "back", "next", "noframe", "tabs", "finish", "print", "send", "extra", "mode", "zoom", "mirror", "filter", "continue"];
/** The block each screen is about: nothing may lie on top of it. */
const MAIN_ACTION: readonly BlockType[] = ["shutter", "start", "packages", "methods", "qr", "finish", "frames", "next", "tools", "choices", "steps"];
/** Blocks made of words: two of them on the same spot cannot be read. */
const WORDS: readonly BlockType[] = ["logo", "headline", "subheadline", "promo", "title", "total", "countdown", "text", "marquee"];
const overlaps = (a: ScreenBlock, b: ScreenBlock) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** WCAG contrast of two #RRGGBB colors: 1 = the same, 21 = black on white. */
export function contrastRatio(a: string, b: string): number {
  const luminance = (color: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const v = parseInt(color.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** Problems a customer would run into on a screen of the given size (CSS px). */
export function designWarnings(blocks: ScreenBlock[], width: number, height: number): { id: string; message: string }[] {
  const warnings: { id: string; message: string }[] = [];
  const visible = blocks.filter((b) => !b.hidden);
  const above = (a: ScreenBlock, b: ScreenBlock) => a.z > b.z || (a.z === b.z && visible.indexOf(a) > visible.indexOf(b));
  for (const block of visible) {
    const short = Math.min((block.w / 100) * width, (block.h / 100) * height);
    if (block.type === "shutter" && short < 80) warnings.push({ id: block.id, message: "Tombol jepret terlalu kecil untuk ditekan dengan mudah (minimal 80 px)." });
    else if (block.type === "start" && short < 56) warnings.push({ id: block.id, message: "Tombol mulai terlalu kecil untuk ditekan dengan mudah (minimal 56 px)." });
    else if (PRESSABLE.includes(block.type) && short < 40) warnings.push({ id: block.id, message: `${BLOCK_LABEL[block.type]} terlalu kecil untuk jari (minimal 40 px).` });
    if (block.type === "packages" && (block.w * block.h) / 10000 < 0.35) warnings.push({ id: block.id, message: "Area daftar paket sempit, pelanggan harus banyak menggeser." });
    if (block.type === "methods" && (block.w * block.h) / 10000 < 0.3) warnings.push({ id: block.id, message: "Area pilihan bayar sempit, pelanggan harus banyak menggeser." });
    if (block.type === "frames" && (block.w * block.h) / 10000 < 0.25) warnings.push({ id: block.id, message: "Area daftar frame sempit, pelanggan harus banyak menggeser." });
    if (block.type === "tools" && (block.w * block.h) / 10000 < 0.13) warnings.push({ id: block.id, message: "Panel alat sempit, pelanggan harus banyak menggeser." });
    if (block.type === "choices" && (block.w * block.h) / 10000 < 0.3) warnings.push({ id: block.id, message: "Area pilihan sempit, pelanggan harus banyak menggeser." });
    if (block.type === "qr" && short < 200) warnings.push({ id: block.id, message: "Kode QR terlalu kecil untuk dipindai dengan nyaman (blok minimal 200 px)." });
    if (block.type === "preview" && (block.w * block.h) / 10000 < 0.2) warnings.push({ id: block.id, message: "Hasil foto tampil sangat kecil." });
    if (block.type === "live" && (block.w * block.h) / 10000 < 0.2) warnings.push({ id: block.id, message: "Live view sangat kecil, pelanggan sulit melihat posenya." });
  }
  // Only colors the tenant chose on the same block can be compared; a see-through background cannot.
  for (const block of visible) {
    const name = BLOCK_LABEL[block.type].toLowerCase();
    const solid = block.bg && (block.bgOpacity ?? 100) >= 70 ? block.bg : null;
    const unreadable = (front: string | undefined, back: string | null | undefined) => Boolean(front && back && contrastRatio(front, back) < 3);
    if (unreadable(block.color, solid)) warnings.push({ id: block.id, message: `Tulisan di ${name} sulit dibaca di warna latarnya.` });
    // On the frame list that color marks the chosen frame (an outline), not words.
    if (block.type !== "frames" && unreadable(block.priceColor, solid)) warnings.push({ id: block.id, message: `Warna harga/ikon di ${name} sulit dibaca di warna latarnya.` });
    if (unreadable(block.buttonColor, block.buttonBg)) warnings.push({ id: block.id, message: `Tulisan tombol di ${name} sulit dibaca.` });
  }
  for (const action of visible.filter((b) => MAIN_ACTION.includes(b.type))) {
    // "continue" only shows once the photos are taken, so it may share the shutter's place.
    for (const other of visible) {
      if (other !== action && other.type !== "continue" && above(other, action) && overlaps(other, action)) {
        warnings.push({ id: other.id, message: `${BLOCK_LABEL[other.type]} menutupi ${BLOCK_LABEL[action.type].toLowerCase()}.` });
      }
    }
  }
  const words = visible.filter((b) => WORDS.includes(b.type));
  words.forEach((a, i) => {
    for (const b of words.slice(i + 1)) {
      if (overlaps(a, b)) warnings.push({ id: b.id, message: `${BLOCK_LABEL[a.type]} dan ${BLOCK_LABEL[b.type].toLowerCase()} saling menimpa.` });
    }
  });
  return warnings;
}

export const sanitizeCaptureDesign = (value: unknown) => sanitizeScreenDesign("capture", value);
export const sanitizePackagesDesign = (value: unknown) => sanitizeScreenDesign("packages", value);
export const sanitizePaymentDesign = (value: unknown) => sanitizeScreenDesign("payment", value);
export const sanitizeResultDesign = (value: unknown) => sanitizeScreenDesign("result", value);
export const sanitizeFrameDesign = (value: unknown) => sanitizeScreenDesign("frame", value);
export const sanitizeEditDesign = (value: unknown) => sanitizeScreenDesign("preview", value);
export const sanitizeOrientationDesign = (value: unknown) => sanitizeScreenDesign("orientation", value);
export const sanitizeTutorialDesign = (value: unknown) => sanitizeScreenDesign("tutorial", value);
export const sanitizeIdleDesign = (value: unknown) => sanitizeScreenDesign("idle", value);
