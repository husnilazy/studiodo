import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useBoothConfig, useConfigSync } from "@/lib/boothConfigStore";
import { api, isViewOnlyAdmin } from "@/lib/api";
import { imageFileToDataUrl } from "@/lib/imageDownscale";
import { pushToast } from "@/lib/toastStore";
import { STEP_DEFS } from "@/lib/kioskFlow";
import { PREVIEW_CONFIG_MESSAGE, PREVIEW_MESSAGE, PREVIEW_PING_MESSAGE, PREVIEW_READY_MESSAGE } from "@/lib/previewMode";
import { Icon } from "@/components/kiosk/Icons";
import { Amount, Chips, Color } from "@/components/BrandThemePanel";
import {
  BLOCK_LABEL,
  MAX_BLOCKS,
  REPEATABLE_BLOCKS,
  SCREEN_SPECS,
  TUTORIAL_STEPS,
  designWarnings,
  fitBox,
  sanitizeScreenDesign,
  templateDesign,
  type BlockShape,
  type BlockType,
  type DesignOrientation,
  type DesignScreen,
  type ScreenBlock,
  type ScreenDesign,
} from "../../../server/lib/screenDesign";

// UI Builder for the start screen, the package picker and the photo session screen. The canvas is the REAL kiosk in an iframe (preview mode, sample camera) and the
// draggable boxes lie on top of it: block geometry is in % of the screen, so the overlay always matches what is drawn.
// Editing changes a draft kept in this browser; booths only get it on "Terbitkan".

const CONFIG_KEY = { capture: "captureDesign", idle: "idleDesign", packages: "packagesDesign", orientation: "orientationDesign", tutorial: "tutorialDesign", payment: "paymentDesign", frame: "frameDesign", preview: "editDesign", result: "resultDesign" } as const;
const FIRST_SELECTED: Record<DesignScreen, string> = { capture: "shutter", idle: "start", packages: "packages", orientation: "choices", tutorial: "steps", payment: "methods", frame: "frames", preview: "tools", result: "qr" };
const draftKey = (screen: DesignScreen) => `studiodo-${screen}-draft`;
const previousKey = (screen: DesignScreen) => `studiodo-${screen}-previous`;
const LABELLED: readonly BlockType[] = ["shutter", "title", "text", "mirror", "continue", "headline", "subheadline", "start", "promo", "marquee", "back", "qr", "finish", "print", "send", "extra", "next", "noframe"];
const TEXTUAL: readonly BlockType[] = ["shutter", "title", "text", "counter", "timer", "mode", "zoom", "mirror", "filter", "continue", "headline", "subheadline", "start", "promo", "marquee", "back", "qr", "finish", "print", "send", "extra", "countdown", "next", "noframe"];
const WITH_ICON: readonly BlockType[] = ["shutter", "counter", "timer", "mirror", "filter", "start", "promo", "back", "finish", "print", "send", "extra", "next", "noframe"];
const ALIGNABLE: readonly BlockType[] = ["text", "headline", "subheadline", "promo", "logo", "banner", "title", "countdown"];
// "packages" and "methods" have their own panels: their colors paint the cards, not a box.
const UNSTYLED: readonly BlockType[] = ["live", "image", "video", "logo", "banner", "packages", "methods", "frames", "filters", "tabs", "tools", "choices", "steps"];

const SCREENS = [
  { id: "tablet", label: "Tablet 10–11″ (1280×800)", long: 1280, short: 800 },
  { id: "small", label: "Tablet kecil (1024×600)", long: 1024, short: 600 },
  { id: "kiosk", label: "Layar kiosk (1920×1080)", long: 1920, short: 1080 },
] as const;

/** A new start screen design respects what the tenant already switched off. */
function freshDesign(screen: DesignScreen, template?: string): ScreenDesign {
  const design = templateDesign(screen, template);
  if (screen !== "idle") return design;
  const config = useBoothConfig.getState().config;
  const off = new Set<BlockType>([...(config.idleShowHeadline === false ? ["headline" as const] : []), ...(config.idleShowSubheadline === false ? ["subheadline" as const] : [])]);
  const apply = (list: ScreenBlock[]) => list.map((b) => (off.has(b.type) ? { ...b, hidden: true } : b));
  return { ...design, landscape: apply(design.landscape), portrait: apply(design.portrait) };
}

/** The screens in the order a customer meets them. */
const SCREEN_ORDER: readonly DesignScreen[] = ["idle", "tutorial", "packages", "orientation", "payment", "frame", "capture", "preview", "result"];

/** Properties that describe where a block is on ONE orientation; everything else is its look. */
const GEOMETRY = new Set(["x", "y", "w", "h", "z", "hidden", "columns"]);
type Patch = Partial<Omit<ScreenBlock, "id" | "type">>;
type Handle = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

function readDesign(screen: DesignScreen, key: string): ScreenDesign | null {
  try {
    return sanitizeScreenDesign(screen, JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    return null;
  }
}
function writeDesign(key: string, design: ScreenDesign | null) {
  try {
    if (design) localStorage.setItem(key, JSON.stringify(design));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false; // storage full: the editor keeps working, only the draft will not survive a reload
  }
}
/** Compares designs without caring whether the free layout is switched on, or in which order their properties were written. */
const fingerprint = (screen: DesignScreen, design: ScreenDesign | null) => (design ? JSON.stringify(sanitizeScreenDesign(screen, { ...design, enabled: true })) : "");

const SNAP = 0.8;
/** Pulls a moving edge/centre onto the screen's and the other blocks' edges and centres. */
function snap(candidates: number[], targets: number[]): { delta: number; line: number } | null {
  let best: { delta: number; line: number } | null = null;
  for (const value of candidates) {
    for (const target of targets) {
      const delta = target - value;
      if (Math.abs(delta) <= SNAP && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, line: target };
    }
  }
  return best;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-b border-fg/10 px-4 py-4 last:border-b-0">
      <p className="mb-3 text-[11px] font-semibold uppercase tracking-[.14em] text-fg/45">{title}</p>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

const ghostButton = "rounded-lg border border-fg/15 px-3 py-2 text-xs font-semibold transition enabled:hover:border-accent enabled:hover:text-accent disabled:opacity-35";

export default function ScreenDesigner({ screen }: { screen: DesignScreen }) {
  const spec = SCREEN_SPECS[screen];
  const [, navigate] = useLocation();
  const configKey = CONFIG_KEY[screen];
  const config = useBoothConfig((s) => s.config);
  const update = useBoothConfig((s) => s.update);
  const syncState = useConfigSync();
  const published = config[configKey];

  const [draft, setDraft] = useState<ScreenDesign>(() => readDesign(screen, draftKey(screen)) ?? published ?? freshDesign(screen));
  const [orientation, setOrientation] = useState<DesignOrientation>("landscape");
  const [screenId, setScreenId] = useState<(typeof SCREENS)[number]["id"]>("tablet");
  const firstSelected = FIRST_SELECTED[screen];
  const [selectedId, setSelectedId] = useState<string | null>(firstSelected);
  const [bothOrientations, setBothOrientations] = useState(true);
  const [testing, setTesting] = useState(false);
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  const [ready, setReady] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [holder, setHolder] = useState({ width: 900, height: 600 });
  const [history, setHistory] = useState<{ past: ScreenDesign[]; future: ScreenDesign[] }>({ past: [], future: [] });
  const [previous, setPrevious] = useState<ScreenDesign | null>(() => readDesign(screen, previousKey(screen)));
  const [uploading, setUploading] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const drag = useRef<{ id: string; handle: Handle; startX: number; startY: number; box: ScreenBlock; before: ScreenDesign } | null>(null);
  const lastEdit = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const sentRef = useRef<Record<string, string>>({});

  const device = SCREENS.find((s) => s.id === screenId)!;
  const width = orientation === "landscape" ? device.long : device.short;
  const height = orientation === "landscape" ? device.short : device.long;
  const scale = Math.max(0.1, Math.min(1.2, (holder.width - 40) / width, (holder.height - 40) / height));
  const blocks = draft[orientation];
  const selected = blocks.find((b) => b.id === selectedId) ?? null;
  const warnings = useMemo(() => designWarnings(blocks, width, height), [blocks, width, height]);
  const live = Boolean(published?.enabled);
  const unpublished = fingerprint(screen, draft) !== fingerprint(screen, published);

  useEffect(() => { writeDesign(draftKey(screen), draft); }, [screen, draft]);

  useEffect(() => {
    const element = holderRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setHolder({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // ------------------------------------------------------------------ the preview frame
  const src = useMemo(() => `${window.location.href.split("#")[0].split("?")[0]}?kioskPreview=1&sampleCamera=1&designer=1&r=${reloadKey}#/`, [reloadKey]);
  const post = useCallback((message: Record<string, unknown>) => iframeRef.current?.contentWindow?.postMessage(message, "*"), []);

  useEffect(() => {
    setReady(false);
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow || (event.data as { type?: string })?.type !== PREVIEW_READY_MESSAGE) return;
      setReady((was) => {
        if (!was) sentRef.current = {};
        return true;
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [reloadKey]);

  useEffect(() => {
    if (ready) return;
    const timer = window.setInterval(() => post({ type: PREVIEW_PING_MESSAGE }), 400);
    return () => window.clearInterval(timer);
  }, [ready, post]);

  // Only what changed is sent: logos, fonts and pictures are large.
  useEffect(() => {
    if (!ready) return;
    const next = { ...config, [configKey]: { ...draft, enabled: true } } as unknown as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(next)) {
      const json = JSON.stringify(value);
      if (sentRef.current[key] !== json) {
        sentRef.current[key] = json;
        patch[key] = value;
      }
    }
    if (Object.keys(patch).length) post({ type: PREVIEW_CONFIG_MESSAGE, config: patch });
  }, [ready, config, configKey, draft, post]);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => post({ type: PREVIEW_MESSAGE, stage: screen }), 200);
    return () => window.clearTimeout(timer);
  }, [ready, post, screen]);

  // ------------------------------------------------------------------ editing
  const remember = useCallback((before: ScreenDesign) => setHistory((h) => ({ past: [...h.past.slice(-59), before], future: [] })), []);

  /** A change from a button or field. Quick repeats of the same one (a slider being dragged) are one undo step. */
  const change = useCallback((key: string, next: (design: ScreenDesign) => ScreenDesign) => {
    const now = Date.now();
    if (lastEdit.current.key !== key || now - lastEdit.current.at > 700) remember(draftRef.current);
    lastEdit.current = { key, at: now };
    const result = next(draftRef.current);
    draftRef.current = result;
    setDraft(result);
  }, [remember]);

  const patchBlock = useCallback((id: string, patch: Patch) => {
    change(`${orientation}:${id}:${Object.keys(patch).join()}`, (design) => {
      const apply = (list: ScreenBlock[], here: boolean) =>
        list.map((block) => {
          if (block.id !== id) return block;
          const part = here ? patch : bothOrientations ? (Object.fromEntries(Object.entries(patch).filter(([k]) => !GEOMETRY.has(k))) as Patch) : {};
          const merged = { ...block, ...part } as ScreenBlock;
          for (const [k, v] of Object.entries(part)) if (v === undefined) delete (merged as unknown as Record<string, unknown>)[k];
          return merged;
        });
      return { ...design, landscape: apply(design.landscape, orientation === "landscape"), portrait: apply(design.portrait, orientation === "portrait") };
    });
  }, [change, orientation, bothOrientations]);

  const setBox = (id: string, box: Partial<Pick<ScreenBlock, "x" | "y" | "w" | "h">>) => {
    const block = draftRef.current[orientation].find((b) => b.id === id);
    if (block) patchBlock(id, fitBox({ ...block, ...box }));
  };

  const addBlock = (type: "text" | "image" | "video" | "marquee", extra: Patch) => {
    if (Math.max(draft.landscape.length, draft.portrait.length) >= MAX_BLOCKS) return pushToast({ type: "error", title: `Maksimal ${MAX_BLOCKS} blok` });
    const id = `${type}-${Date.now().toString(36)}`;
    const size = type === "marquee" ? { x: 0, y: 2, w: 100, h: 8 } : { x: 35, y: 40, w: 30, h: type === "text" ? 8 : type === "video" ? 30 : 18 };
    const block: ScreenBlock = { id, type, ...size, z: 8, ...extra };
    // New blocks exist in both orientations, so the other one is never forgotten.
    change(`add:${id}`, (design) => ({ ...design, landscape: [...design.landscape, block], portrait: [...design.portrait, { ...block }] }));
    setSelectedId(id);
  };

  const removeBlock = useCallback((block: ScreenBlock) => {
    if (REPEATABLE_BLOCKS.includes(block.type)) {
      change(`remove:${block.id}`, (design) => ({ ...design, landscape: design.landscape.filter((b) => b.id !== block.id), portrait: design.portrait.filter((b) => b.id !== block.id) }));
      setSelectedId(null);
    } else if (!spec.required.includes(block.type)) {
      patchBlock(block.id, { hidden: true });
    }
  }, [change, patchBlock, spec]);

  const undo = useCallback(() => {
    setHistory((h) => {
      const last = h.past[h.past.length - 1];
      if (!last) return h;
      const current = draftRef.current;
      draftRef.current = last;
      setDraft(last);
      lastEdit.current = { key: "", at: 0 };
      return { past: h.past.slice(0, -1), future: [current, ...h.future] };
    });
  }, []);
  const redo = useCallback(() => {
    setHistory((h) => {
      const [first, ...rest] = h.future;
      if (!first) return h;
      const current = draftRef.current;
      draftRef.current = first;
      setDraft(first);
      lastEdit.current = { key: "", at: 0 };
      return { past: [...h.past, current], future: rest };
    });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
        event.preventDefault();
        if (key === "y" || event.shiftKey) redo();
        else undo();
        return;
      }
      const block = draftRef.current[orientation].find((b) => b.id === selectedId);
      if (!block) return;
      const step = event.shiftKey ? 5 : 0.5;
      const move: Record<string, [number, number]> = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] };
      if (move[key]) {
        event.preventDefault();
        patchBlock(block.id, fitBox({ ...block, x: block.x + move[key][0], y: block.y + move[key][1] }));
      } else if (key === "delete" || key === "backspace") {
        event.preventDefault();
        removeBlock(block);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [orientation, selectedId, patchBlock, removeBlock, undo, redo]);

  // ------------------------------------------------------------------ dragging on the canvas
  const startDrag = (event: ReactPointerEvent, block: ScreenBlock, handle: Handle) => {
    event.stopPropagation();
    event.preventDefault();
    setSelectedId(block.id);
    drag.current = { id: block.id, handle, startX: event.clientX, startY: event.clientY, box: block, before: draftRef.current };
    canvasRef.current?.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: ReactPointerEvent) => {
    const current = drag.current;
    const canvas = canvasRef.current?.getBoundingClientRect();
    if (!current || !canvas) return;
    const dx = ((event.clientX - current.startX) / canvas.width) * 100;
    const dy = ((event.clientY - current.startY) / canvas.height) * 100;
    if (Math.abs(dx) < 0.2 && Math.abs(dy) < 0.2) return;
    const { box, handle } = current;
    const others = draftRef.current[orientation].filter((b) => b.id !== current.id && !b.hidden);
    const xTargets = [0, 50, 100, ...others.flatMap((b) => [b.x, b.x + b.w / 2, b.x + b.w])];
    const yTargets = [0, 50, 100, ...others.flatMap((b) => [b.y, b.y + b.h / 2, b.y + b.h])];

    let { x, y, w, h } = box;
    let guideX: number | null = null;
    let guideY: number | null = null;
    if (handle === "move") {
      x += dx;
      y += dy;
      const sx = snap([x, x + w / 2, x + w], xTargets);
      const sy = snap([y, y + h / 2, y + h], yTargets);
      if (sx) { x += sx.delta; guideX = sx.line; }
      if (sy) { y += sy.delta; guideY = sy.line; }
    } else {
      let left = x, top = y, right = x + w, bottom = y + h;
      const edge = (value: number, targets: number[]) => snap([value], targets);
      if (handle.includes("w")) { left += dx; const s = edge(left, xTargets); if (s) { left += s.delta; guideX = s.line; } left = Math.min(left, right - 3); }
      if (handle.includes("e")) { right += dx; const s = edge(right, xTargets); if (s) { right += s.delta; guideX = s.line; } right = Math.max(right, left + 3); }
      if (handle.includes("n")) { top += dy; const s = edge(top, yTargets); if (s) { top += s.delta; guideY = s.line; } top = Math.min(top, bottom - 3); }
      if (handle.includes("s")) { bottom += dy; const s = edge(bottom, yTargets); if (s) { bottom += s.delta; guideY = s.line; } bottom = Math.max(bottom, top + 3); }
      left = Math.max(0, left); top = Math.max(0, top); right = Math.min(100, right); bottom = Math.min(100, bottom);
      x = left; y = top; w = right - left; h = bottom - top;
    }
    setGuides({ x: guideX, y: guideY });
    const fitted = fitBox({ x, y, w, h });
    const design = draftRef.current;
    const next = { ...design, [orientation]: design[orientation].map((b) => (b.id === current.id ? { ...b, ...fitted } : b)) };
    draftRef.current = next;
    setDraft(next);
  };

  const endDrag = () => {
    const current = drag.current;
    drag.current = null;
    setGuides({ x: null, y: null });
    if (current && fingerprint(screen, current.before) !== fingerprint(screen, draftRef.current)) {
      remember(current.before);
      lastEdit.current = { key: "", at: 0 };
    }
  };

  // ------------------------------------------------------------------ publishing
  const publish = () => {
    if (isViewOnlyAdmin()) return pushToast({ type: "error", title: "Mode lihat saja", sub: "Perubahan tidak bisa diterbitkan." });
    const serious = (["landscape", "portrait"] as const).flatMap((o) => designWarnings(draft[o], o === "landscape" ? device.long : device.short, o === "landscape" ? device.short : device.long).map((w) => `• ${o === "landscape" ? "Lebar" : "Tegak"}: ${w.message}`));
    if (serious.length && !window.confirm(`Ada yang perlu diperhatikan:\n\n${serious.join("\n")}\n\nTetap terbitkan?`)) return;
    if (published) {
      writeDesign(previousKey(screen), published);
      setPrevious(published);
    }
    update({ [configKey]: { ...draft, enabled: true } });
    pushToast({ type: "success", title: `Layout ${spec.label} diterbitkan` });
  };

  const switchOff = () => {
    if (!published || !window.confirm("Booth akan kembali memakai layout bawaan gaya kiosk. Desainmu tetap tersimpan. Lanjutkan?")) return;
    update({ [configKey]: { ...published, enabled: false } });
  };

  const applyTemplate = (id: string) => {
    if (!window.confirm(`Ganti susunan lebar dan tegak dengan template “${spec.templates[id].label}”? Teks, gambar, dan gaya tambahanmu ikut terganti. Bisa diurungkan.`)) return;
    // Screen-wide options stay; only the blocks are replaced.
    change(`template:${id}:${Date.now()}`, (design) => ({ ...design, landscape: freshDesign(screen, id).landscape, portrait: freshDesign(screen, id).portrait }));
    setSelectedId(firstSelected);
  };

  /** Brings over what was added with the old element mover ("Atur posisi elemen"), which a free layout replaces. */
  const importFromScreenBuilder = async () => {
    setUploading(true);
    try {
      const found: Record<DesignOrientation, ScreenBlock[]> = { landscape: [], portrait: [] };
      for (const o of ["landscape", "portrait"] as const) {
        const result = await api.getScreenLayout("idle", o);
        const custom = (result?.elements ?? []).filter((el) => el.id.startsWith("custom-") && !el.hidden && ["text", "image", "video", "marquee"].includes(el.type));
        custom.forEach((el, index) => {
          const type = el.type as "text" | "image" | "video" | "marquee";
          const source = el.src ?? (type === "image" ? el.content : undefined);
          found[o].push({
            id: `${type}-lama-${index}`, type, ...fitBox({ x: el.xPct, y: el.yPct, w: el.widthPct, h: el.heightPct }), z: Math.min(50, Math.max(0, Math.round(el.zIndex)) + 8),
            ...(type === "text" || type === "marquee" ? { label: el.content?.slice(0, 80) } : {}),
            ...(type === "video" ? { video: source } : type === "text" ? {} : { image: source }),
            color: el.color, align: el.align, fit: el.fit, speed: el.speed, reverse: el.reverse,
          });
        });
      }
      if (!found.landscape.length && !found.portrait.length) return pushToast({ type: "error", title: "Tidak ada elemen tambahan", sub: "Layar awal belum punya elemen dari “Atur posisi elemen”." });
      change(`import:${Date.now()}`, (design) => {
        const merge = (list: ScreenBlock[], extra: ScreenBlock[]) => [...list.filter((b) => !extra.some((e) => e.id === b.id)), ...extra];
        return sanitizeScreenDesign(screen, { ...design, landscape: merge(design.landscape, found.landscape), portrait: merge(design.portrait, found.portrait) }) ?? design;
      });
      pushToast({ type: "success", title: "Elemen lama sudah dipindahkan", sub: "Periksa ukuran huruf dan posisinya." });
    } catch (error) {
      pushToast({ type: "error", title: "Gagal mengambil elemen lama", sub: error instanceof Error ? error.message : undefined });
    } finally {
      setUploading(false);
    }
  };

  const pickVideo = async (file: File, apply: (url: string) => void) => {
    setUploading(true);
    try {
      if (file.size > 120 * 1024 * 1024) throw new Error("Video maksimal 120 MB.");
      apply((await api.uploadBrandingVideo(file)).url);
    } catch (error) {
      pushToast({ type: "error", title: "Video tidak bisa dipakai", sub: error instanceof Error ? error.message : undefined });
    } finally {
      setUploading(false);
    }
  };

  const videoButton = (label: string, onUrl: (url: string) => void) => (
    <label className={`${ghostButton} inline-block text-center ${uploading ? "pointer-events-none opacity-40" : "cursor-pointer hover:border-accent hover:text-accent"}`}>
      {uploading ? "Memproses…" : label}
      <input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void pickVideo(file, onUrl); event.target.value = ""; }} />
    </label>
  );

  const pickImage = async (file: File, apply: (dataUrl: string) => void) => {
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error("Gambar maksimal 15 MB.");
      apply(await imageFileToDataUrl(file, { maxDimension: 1600, keepAlpha: true }));
    } catch (error) {
      pushToast({ type: "error", title: "Gambar tidak bisa dipakai", sub: error instanceof Error ? error.message : undefined });
    }
  };

  const fileButton = (label: string, onFile: (dataUrl: string) => void) => (
    <label className={`${ghostButton} inline-block cursor-pointer text-center hover:border-accent hover:text-accent`}>
      {label}
      <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void pickImage(file, onFile); event.target.value = ""; }} />
    </label>
  );

  const ordered = [...blocks].map((block, index) => ({ block, index })).sort((a, b) => b.block.z - a.block.z || b.index - a.index).map((entry) => entry.block);
  const labelled = selected && LABELLED.includes(selected.type);
  const textual = selected && TEXTUAL.includes(selected.type);
  const styled = selected && !UNSTYLED.includes(selected.type);
  const placeholder: Partial<Record<BlockType, string>> = {
    title: screen === "packages" ? config.packageHeadline || "Pilih Paket" : screen === "payment" ? config.paymentHeadline || "Pembayaran" : screen === "result" ? config.resultHeadline || "Hasil Foto" : screen === "frame" ? config.frameHeadline || "Pilih Frame" : screen === "preview" ? config.previewHeadline || "Edit Foto" : screen === "orientation" ? config.orientationHeadline || "Tampilan Kamera" : screen === "tutorial" ? "Cara menggunakan" : config.captureHeadline || "Sesi Foto",
    next: screen === "preview" ? "Selesai & lanjut" : screen === "tutorial" ? "Mulai sekarang" : "Lanjut", noframe: "Tanpa frame",
    qr: "Scan & unduh", finish: "Mulai Sesi Baru", print: "Cetak foto", send: "Kirim hasil", extra: "Tambah cetak",
    back: screen === "payment" || screen === "frame" ? "Kembali" : screen === "orientation" ? "Kembali ke pilih paket" : "Kembali ke awal", continue: "Lanjut ke hasil", shutter: "mis. JEPRET",
    headline: config.idleHeadline || "Judul besar", subheadline: config.idleSubheadline || "Subjudul",
    start: config.idleStartText || "Sentuh layar untuk mulai", promo: config.promoText || "Teks promo",
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas text-fg">
      <header className="flex flex-wrap items-center gap-3 border-b border-fg/10 bg-surface px-4 py-2.5">
        <Link href="/admin" className="flex items-center gap-1.5 text-sm font-medium text-fg/60 hover:text-fg"><Icon name="arrow-left" className="h-4 w-4" /> Kembali</Link>
        <h1 className="font-display text-lg font-semibold">UI Builder</h1>
        <label className="flex items-center gap-2 text-xs font-semibold text-fg/60">
          Layar
          <select value={screen} onChange={(event) => navigate(`/admin/ui-builder/${event.target.value}`)} className="rounded-lg border border-accent/50 bg-surface px-2.5 py-1.5 text-sm font-semibold text-fg">
            {SCREEN_ORDER.map((key, index) => <option key={key} value={key}>{index + 1}. {SCREEN_SPECS[key].label}{config[CONFIG_KEY[key]]?.enabled ? " · aktif" : ""}</option>)}
          </select>
        </label>
        <div className="inline-flex rounded-lg border border-fg/10 bg-fg/[0.04] p-0.5 text-xs font-semibold">
          {(["landscape", "portrait"] as const).map((value) => (
            <button key={value} type="button" aria-pressed={orientation === value} onClick={() => setOrientation(value)} className={`rounded-md px-3 py-1.5 transition ${orientation === value ? "bg-surface text-fg shadow-sm" : "text-fg/50 hover:text-fg"}`}>{value === "landscape" ? "Lebar" : "Tegak"}</button>
          ))}
        </div>
        <select aria-label="Ukuran layar" value={screenId} onChange={(event) => setScreenId(event.target.value as typeof screenId)} className="rounded-lg border border-fg/15 bg-surface px-2.5 py-1.5 text-xs">
          {SCREENS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <button type="button" onClick={undo} disabled={!history.past.length} title="Urungkan (Ctrl+Z)" aria-label="Urungkan" className="flex h-8 w-8 items-center justify-center rounded-lg text-fg/60 hover:bg-fg/[0.06] disabled:opacity-30"><Icon name="undo" className="h-4 w-4" /></button>
        <button type="button" onClick={redo} disabled={!history.future.length} title="Ulangi (Ctrl+Y)" aria-label="Ulangi" className="flex h-8 w-8 items-center justify-center rounded-lg text-fg/60 hover:bg-fg/[0.06] disabled:opacity-30"><Icon name="undo" className="h-4 w-4 -scale-x-100" /></button>
        <button type="button" aria-pressed={testing} onClick={() => { if (testing) setReloadKey((k) => k + 1); setTesting((t) => !t); }} className={`${ghostButton} ${testing ? "!border-accent !text-accent" : ""}`}>{testing ? "Selesai mencoba" : screen === "capture" ? "Coba jepret" : "Coba layar"}</button>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span role="status" title={syncState.message} className={`flex items-center gap-1.5 text-xs font-medium ${syncState.status === "error" ? "text-red-500" : unpublished || !live ? "text-amber-600" : "text-emerald-600"}`}>
            <span className={`h-2 w-2 rounded-full ${syncState.status === "error" ? "bg-red-500" : unpublished || !live ? "bg-amber-500" : "bg-emerald-500"}`} />
            {syncState.status === "error" ? "Gagal menyimpan ke server" : !live ? "Belum aktif di booth" : unpublished ? "Ada draf yang belum diterbitkan" : "Aktif di booth"}
          </span>
          {live && <button type="button" onClick={switchOff} className={ghostButton}>Nonaktifkan</button>}
          <button type="button" onClick={publish} disabled={live && !unpublished} className="rounded-lg bg-accent px-5 py-2 text-sm font-semibold text-white shadow-md shadow-accent/25 transition hover:brightness-110 disabled:opacity-40 disabled:shadow-none">Terbitkan</button>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[248px_minmax(0,1fr)_320px]">
        <aside className="min-h-0 overflow-y-auto border-r border-fg/10 bg-surface">
          <Section title="Mulai dari template">
            {Object.entries(spec.templates).map(([id, template]) => (
              <button key={id} type="button" onClick={() => applyTemplate(id)} className="block w-full rounded-lg border border-fg/10 px-3 py-2 text-left transition hover:border-accent">
                <span className="block text-sm font-semibold">{template.label}</span>
                <span className="block text-[11px] leading-snug text-fg/50">{template.hint}</span>
              </button>
            ))}
            {published && <button type="button" disabled={!unpublished} onClick={() => change(`revert:${Date.now()}`, () => published)} className={`${ghostButton} w-full`}>Buang draf (pakai yang terbit)</button>}
            {previous && <button type="button" onClick={() => change(`previous:${Date.now()}`, () => previous)} className={`${ghostButton} w-full`}>Ambil versi terbit sebelumnya</button>}
          </Section>
          <Section title="Tambah">
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => addBlock("text", { label: "Tulis di sini" })} className={ghostButton}>+ Teks</button>
              <button type="button" onClick={() => addBlock("marquee", { label: "Selamat datang ✦" })} className={ghostButton}>+ Teks berjalan</button>
              {fileButton("+ Gambar", (image) => addBlock("image", { image }))}
              {videoButton("+ Video", (video) => addBlock("video", { video }))}
            </div>
            {screen === "idle" && <button type="button" onClick={() => void importFromScreenBuilder()} disabled={uploading} className={`${ghostButton} w-full`}>Ambil elemen dari “Atur posisi elemen”</button>}
          </Section>
          <Section title="Blok di layar">
            <ul className="space-y-1">
              {ordered.map((block) => (
                <li key={block.id} className={`flex items-center gap-1 rounded-lg border ${selectedId === block.id ? "border-accent bg-accent/[0.08]" : "border-transparent hover:bg-fg/[0.05]"}`}>
                  <button type="button" onClick={() => setSelectedId(block.id)} className={`min-w-0 flex-1 truncate px-2.5 py-1.5 text-left text-sm ${block.hidden ? "text-fg/35 line-through" : ""}`}>
                    {BLOCK_LABEL[block.type]}{block.type === "text" && block.label ? ` · ${block.label}` : ""}
                  </button>
                  {warnings.some((w) => w.id === block.id) && <span title="Ada peringatan" className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />}
                  {spec.required.includes(block.type) ? (
                    <span className="shrink-0 px-2 text-[10px] font-semibold uppercase text-fg/35">wajib</span>
                  ) : (
                    <button type="button" role="switch" aria-checked={!block.hidden} aria-label={`Tampilkan ${BLOCK_LABEL[block.type]}`} onClick={() => patchBlock(block.id, { hidden: block.hidden ? undefined : true })} className="shrink-0 px-2 text-[11px] font-semibold text-fg/50 hover:text-accent">{block.hidden ? "Tampilkan" : "Sembunyikan"}</button>
                  )}
                </li>
              ))}
            </ul>
            {screen === "tutorial" ? (
              <p className="pt-1 text-[11px] leading-snug text-fg/45">Tutorial hanya tampil kalau diaktifkan di Flow Kiosk. Langkahnya mengikuti alur booth.</p>
            ) : screen !== "idle" ? (
              <label className="flex items-center gap-2 pt-1 text-sm">
                <input type="checkbox" checked={draft.showSteps} onChange={(event) => change("steps", (design) => ({ ...design, showSteps: event.target.checked }))} />
                Penanda langkah di atas
              </label>
            ) : (
              <div className="space-y-3 pt-1">
                <label className="flex items-start gap-2 text-sm leading-snug">
                  <input type="checkbox" className="mt-0.5" checked={draft.tapAnywhere !== false} onChange={(event) => change("tap", (design) => ({ ...design, tapAnywhere: event.target.checked }))} />
                  Sentuh di mana saja untuk mulai
                </label>
                {config.idleCoverUrl && <Amount unsetLabel="Bawaan" label="Gelapkan cover" unit="%" value={draft.coverDim} fallback={30} min={0} max={80} onChange={(coverDim) => change("dim", (design) => ({ ...design, coverDim: coverDim ?? 30 }))} />}
                <p className="text-[11px] leading-snug text-fg/45">Logo, cover, banner, dan teks bawaan diambil dari Kustomisasi Kiosk. Selama desain ini aktif, elemen dari “Atur posisi elemen” di layar awal tidak ditampilkan.</p>
              </div>
            )}
          </Section>
        </aside>

        <main ref={holderRef} className="relative flex min-h-0 min-w-0 items-center justify-center overflow-hidden bg-fg/[0.05]">
          <div className="relative shrink-0 shadow-2xl" style={{ width: width * scale, height: height * scale }}>
            <iframe
              key={reloadKey}
              ref={iframeRef}
              src={src}
              title={`Kanvas ${spec.label}`}
              className="absolute left-0 top-0 border-0 bg-white"
              style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top left" }}
            />
            {!testing && (
              <div ref={canvasRef} className="absolute inset-0 touch-none select-none" onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onPointerDown={() => setSelectedId(null)}>
                {blocks.map((block, index) =>
                  block.hidden ? null : (
                    <div
                      key={block.id}
                      data-box={block.id}
                      onPointerDown={(event) => startDrag(event, block, "move")}
                      className={`group absolute cursor-move ${selectedId === block.id ? "outline outline-2 outline-accent" : "outline-1 outline-dashed outline-transparent hover:outline hover:outline-accent/70"}`}
                      // Same stacking as on the kiosk, but the selected block is always reachable.
                      style={{ left: `${block.x}%`, top: `${block.y}%`, width: `${block.w}%`, height: `${block.h}%`, zIndex: selectedId === block.id ? 200 : block.z * 40 + index + (block.type === "continue" ? -1 : 0) }}
                    >
                      <span className={`pointer-events-none absolute left-0 top-0 max-w-full truncate bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-white ${selectedId === block.id ? "" : "hidden group-hover:block"}`}>{BLOCK_LABEL[block.type]}</span>
                      {selectedId === block.id && (["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const).map((handle) => (
                        <span
                          key={handle}
                          data-handle={handle}
                          onPointerDown={(event) => startDrag(event, block, handle)}
                          className="absolute h-3 w-3 rounded-full border-2 border-accent bg-white"
                          style={{
                            left: handle.includes("w") ? 0 : handle.includes("e") ? "100%" : "50%",
                            top: handle.includes("n") ? 0 : handle.includes("s") ? "100%" : "50%",
                            transform: "translate(-50%, -50%)",
                            cursor: `${handle}-resize`,
                          }}
                        />
                      ))}
                    </div>
                  ),
                )}
                {guides.x !== null && <span className="pointer-events-none absolute inset-y-0 z-[300] w-px bg-fuchsia-500" style={{ left: `${guides.x}%` }} />}
                {guides.y !== null && <span className="pointer-events-none absolute inset-x-0 z-[300] h-px bg-fuchsia-500" style={{ top: `${guides.y}%` }} />}
              </div>
            )}
          </div>
          <p className="pointer-events-none absolute bottom-2 left-0 right-0 text-center text-[11px] text-fg/45">
            {testing ? "Mode coba: tombol di layar berfungsi dengan data contoh. Tidak ada foto atau sesi yang disimpan." : `Seret untuk memindah · tarik titik untuk mengubah ukuran · panah = geser halus (Shift = jauh)${screen === "capture" ? " · “Lanjut ke hasil” baru muncul setelah foto lengkap" : ""}`}
          </p>
        </main>

        <aside className="min-h-0 overflow-y-auto border-l border-fg/10 bg-surface">
          {warnings.length > 0 && (
            <div role="status" className="space-y-1 border-b border-fg/10 bg-amber-500/10 px-4 py-3">
              {warnings.map((warning, i) => (
                <button key={i} type="button" onClick={() => setSelectedId(warning.id)} className="block w-full text-left text-xs font-medium text-amber-600 hover:underline">⚠ {warning.message}</button>
              ))}
            </div>
          )}
          {!selected ? (
            <p className="px-6 py-10 text-center text-sm text-fg/45">Klik blok di layar atau di daftar untuk mengaturnya.</p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 border-b border-fg/10 px-4 py-3">
                <h2 className="font-display text-lg font-semibold">{BLOCK_LABEL[selected.type]}</h2>
                {REPEATABLE_BLOCKS.includes(selected.type) && <button type="button" onClick={() => removeBlock(selected)} className="text-xs font-semibold text-red-500 hover:underline">Hapus</button>}
              </div>
              <label className="flex items-start gap-2 border-b border-fg/10 px-4 py-3 text-xs leading-snug text-fg/60">
                <input type="checkbox" className="mt-0.5" checked={bothOrientations} onChange={(event) => setBothOrientations(event.target.checked)} />
                <span>Tulisan, warna, dan bentuk berlaku untuk layar <b>lebar dan tegak</b>. Posisi dan ukuran selalu terpisah.</span>
              </label>

              <Section title="Posisi & ukuran (% layar)">
                <div className="grid grid-cols-4 gap-2">
                  {([["x", "Kiri"], ["y", "Atas"], ["w", "Lebar"], ["h", "Tinggi"]] as const).map(([key, label]) => (
                    <label key={key} className="text-[11px] font-medium text-fg/55">
                      {label}
                      <input type="number" step={0.5} value={selected[key]} onChange={(event) => setBox(selected.id, { [key]: Number(event.target.value) })} className="mt-1 w-full rounded-lg border border-fg/15 bg-surface px-1.5 py-1.5 text-sm" />
                    </label>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => setBox(selected.id, { x: (100 - selected.w) / 2 })} className={ghostButton}>Tengah ↔</button>
                  <button type="button" onClick={() => setBox(selected.id, { y: (100 - selected.h) / 2 })} className={ghostButton}>Tengah ↕</button>
                  <button type="button" onClick={() => setBox(selected.id, { x: 0, w: 100 })} className={ghostButton}>Selebar layar</button>
                  <button type="button" onClick={() => setBox(selected.id, { x: 0, y: 0, w: 100, h: 100 })} className={ghostButton}>Penuhi layar</button>
                  <button type="button" onClick={() => patchBlock(selected.id, { z: Math.max(0, Math.min(...blocks.map((b) => b.z)) - 1) })} className={ghostButton}>Ke belakang</button>
                  <button type="button" onClick={() => patchBlock(selected.id, { z: Math.min(50, Math.max(...blocks.map((b) => b.z)) + 1) })} className={ghostButton}>Ke depan</button>
                </div>
              </Section>

              {selected.type === "live" && (
                <Section title="Live view">
                  <Chips<BlockShape> label="Bentuk" value={selected.shape} onChange={(shape) => patchBlock(selected.id, { shape })} options={[{ value: undefined, label: "Kotak" }, { value: "arch", label: "Lengkung atas" }, { value: "circle", label: "Bulat" }]} />
                  <Chips<"cover" | "contain"> label="Gambar kamera" value={selected.fit} onChange={(fit) => patchBlock(selected.id, { fit })} options={[{ value: undefined, label: "Penuhi (terpotong)" }, { value: "contain", label: "Utuh" }]} />
                  <p className="text-[11px] leading-snug text-fg/45">Hasil foto tetap utuh dari kamera. “Penuhi” hanya memotong tampilan di layar, jadi pakai “Utuh” kalau pelanggan perlu melihat tepi foto.</p>
                  <Amount unsetLabel="Bawaan" label="Sudut membulat" value={selected.radius} fallback={24} min={0} max={120} onChange={(radius) => patchBlock(selected.id, { radius })} />
                  <Color label="Warna garis tepi" unset="Tanpa garis" value={selected.border} onChange={(border) => patchBlock(selected.id, { border })} />
                  <Amount unsetLabel="Bawaan" label="Tebal garis tepi" value={selected.borderWidth} fallback={4} min={0} max={12} onChange={(borderWidth) => patchBlock(selected.id, { borderWidth })} />
                  <div className="flex flex-wrap items-center gap-2">
                    {fileButton(selected.image ? "Ganti bingkai PNG" : "Pasang bingkai PNG", (image) => patchBlock(selected.id, { image }))}
                    {selected.image && <button type="button" onClick={() => patchBlock(selected.id, { image: undefined })} className="text-xs font-semibold text-red-500 hover:underline">Lepas bingkai</button>}
                  </div>
                  <p className="text-[11px] leading-snug text-fg/45">Bingkai transparan ini hanya hiasan di layar, tidak ikut tercetak.</p>
                </Section>
              )}

              {selected.type === "shutter" && (
                <Section title="Bentuk tombol">
                  <Chips<BlockShape> label="Bentuk" value={selected.shape} onChange={(shape) => patchBlock(selected.id, { shape })} options={[{ value: "circle", label: "Bulat" }, { value: "rounded", label: "Membulat" }, { value: "square", label: "Kotak" }, { value: "fill", label: "Ikuti ukuran blok" }]} />
                  <div className="flex flex-wrap items-center gap-2">
                    {fileButton(selected.image ? "Ganti gambar tombol" : "Pakai gambar sendiri", (image) => patchBlock(selected.id, { image }))}
                    {selected.image && <button type="button" onClick={() => patchBlock(selected.id, { image: undefined })} className="text-xs font-semibold text-red-500 hover:underline">Hapus gambar</button>}
                  </div>
                </Section>
              )}

              {(selected.type === "logo" || selected.type === "banner") && (
                <Section title="Gambar">
                  <p className="text-[11px] leading-snug text-fg/45">Biasanya memakai {selected.type === "logo" ? "logo" : "banner"} dari Kustomisasi Kiosk. Kalau belum diisi, blok ini kosong.</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {fileButton("Pakai gambar lain", (image) => patchBlock(selected.id, { image }))}
                    {selected.image && <button type="button" onClick={() => patchBlock(selected.id, { image: undefined })} className="text-xs font-semibold text-red-500 hover:underline">Kembali ke bawaan</button>}
                  </div>
                </Section>
              )}

              {selected.type === "start" && (
                <Section title="Gambar tombol">
                  <div className="flex flex-wrap items-center gap-2">
                    {fileButton(selected.image ? "Ganti gambar tombol" : "Pakai gambar sendiri", (image) => patchBlock(selected.id, { image }))}
                    {selected.image && <button type="button" onClick={() => patchBlock(selected.id, { image: undefined })} className="text-xs font-semibold text-red-500 hover:underline">Hapus gambar</button>}
                  </div>
                </Section>
              )}

              {selected.type === "video" && (
                <Section title="Video">
                  {videoButton("Ganti video", (video) => patchBlock(selected.id, { video }))}
                  <Chips<"cover" | "contain"> label="Cara memenuhi kotak" value={selected.fit} onChange={(fit) => patchBlock(selected.id, { fit })} options={[{ value: undefined, label: "Penuhi (potong)" }, { value: "contain", label: "Utuh" }]} />
                  <Amount unsetLabel="Bawaan" label="Sudut membulat" value={selected.radius} fallback={0} min={0} max={200} onChange={(radius) => patchBlock(selected.id, { radius })} />
                </Section>
              )}

              {selected.type === "marquee" && (
                <Section title="Teks berjalan">
                  <Amount unsetLabel="Bawaan" label="Lama satu putaran" unit=" dtk" value={selected.speed} fallback={25} min={5} max={60} onChange={(speed) => patchBlock(selected.id, { speed })} />
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={Boolean(selected.reverse)} onChange={(event) => patchBlock(selected.id, { reverse: event.target.checked ? true : undefined })} />
                    Berjalan ke kanan
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    {fileButton(selected.image ? "Ganti logo" : "Tambah logo berjalan", (image) => patchBlock(selected.id, { image }))}
                    {selected.image && <button type="button" onClick={() => patchBlock(selected.id, { image: undefined })} className="text-xs font-semibold text-red-500 hover:underline">Hapus logo</button>}
                  </div>
                </Section>
              )}

              {ALIGNABLE.includes(selected.type) && (
                <Section title="Perataan">
                  <Chips<"left" | "center" | "right"> label="Rata" value={selected.align} onChange={(align) => patchBlock(selected.id, { align })} options={[{ value: "left", label: "Kiri" }, { value: undefined, label: "Tengah" }, { value: "right", label: "Kanan" }]} />
                </Section>
              )}

              {selected.type === "image" && (
                <Section title="Gambar">
                  {fileButton("Ganti gambar", (image) => patchBlock(selected.id, { image }))}
                  <Chips<"cover" | "contain"> label="Cara memenuhi kotak" value={selected.fit} onChange={(fit) => patchBlock(selected.id, { fit })} options={[{ value: undefined, label: "Utuh" }, { value: "cover", label: "Penuhi (potong)" }]} />
                  <Amount unsetLabel="Bawaan" label="Sudut membulat" value={selected.radius} fallback={0} min={0} max={200} onChange={(radius) => patchBlock(selected.id, { radius })} />
                </Section>
              )}

              {selected.type === "packages" && (
                <>
                  <Section title="Susunan paket">
                    <Chips<"grid" | "list" | "carousel"> label="Tampilan" value={selected.cardLayout} onChange={(cardLayout) => patchBlock(selected.id, { cardLayout })} options={[{ value: undefined, label: "Ikut gaya kiosk" }, { value: "grid", label: "Kartu" }, { value: "list", label: "Daftar" }, { value: "carousel", label: "Geser" }]} />
                    {(!selected.cardLayout || selected.cardLayout === "grid") && (
                      <Chips<string> label="Jumlah kolom kartu" value={selected.columns ? String(selected.columns) : undefined} onChange={(value) => patchBlock(selected.id, { columns: value ? Number(value) : undefined })} options={[{ value: undefined, label: "Otomatis" }, ...["1", "2", "3", "4"].map((n) => ({ value: n, label: n }))]} />
                    )}
                    <p className="text-[11px] leading-snug text-fg/45">Nama, harga, gambar, dan add-on diambil dari menu Paket. Mode satu harga tetap menampilkan satu kartu.</p>
                  </Section>
                  <Section title="Kartu paket">
                    <Color label="Warna kartu" unset="Bawaan" value={selected.bg} onChange={(bg) => patchBlock(selected.id, { bg })} />
                    {selected.bg && <Amount unsetLabel="Bawaan" label="Kepekatan kartu" unit="%" value={selected.bgOpacity} fallback={100} min={0} max={100} onChange={(bgOpacity) => patchBlock(selected.id, { bgOpacity })} />}
                    <Color label="Warna tulisan kartu" unset="Bawaan" value={selected.color} onChange={(color) => patchBlock(selected.id, { color })} />
                    <Color label="Warna harga" unset="Bawaan" value={selected.priceColor} onChange={(priceColor) => patchBlock(selected.id, { priceColor })} />
                    <Color label="Warna garis kartu" unset="Bawaan" value={selected.border} onChange={(border) => patchBlock(selected.id, { border })} />
                    <Amount unsetLabel="Bawaan" label="Tebal garis kartu" value={selected.borderWidth} fallback={1} min={0} max={12} onChange={(borderWidth) => patchBlock(selected.id, { borderWidth })} />
                    <Amount unsetLabel="Bawaan" label="Sudut kartu" value={selected.radius} fallback={28} min={0} max={60} onChange={(radius) => patchBlock(selected.id, { radius })} />
                  </Section>
                  <Section title="Tombol pilih">
                    <label className="block text-xs font-medium text-fg/55">
                      Tulisan tombol (kosong = bawaan)
                      <input maxLength={80} value={selected.label ?? ""} placeholder="Pilih paket ini" onChange={(event) => patchBlock(selected.id, { label: event.target.value || undefined })} className="mt-1 w-full rounded-lg border border-fg/15 bg-surface px-2.5 py-2 text-sm" />
                    </label>
                    <Color label="Warna tombol pilih" unset="Bawaan" value={selected.buttonBg} onChange={(buttonBg) => patchBlock(selected.id, { buttonBg })} />
                    <Color label="Warna tulisan tombol" unset="Bawaan" value={selected.buttonColor} onChange={(buttonColor) => patchBlock(selected.id, { buttonColor })} />
                    <Amount unsetLabel="Bawaan" label="Sudut tombol" value={selected.buttonRadius} fallback={14} min={0} max={60} onChange={(buttonRadius) => patchBlock(selected.id, { buttonRadius })} />
                  </Section>
                  <Section title="Isi kartu">
                    {([["hideImage", "Gambar paket"], ["hideDescription", "Deskripsi"], ["hideFeatures", "Daftar isi paket (jumlah foto, GIF, video)"]] as const).map(([key, label]) => (
                      <label key={key} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={!selected[key]} onChange={(event) => patchBlock(selected.id, { [key]: event.target.checked ? undefined : true })} />
                        {label}
                      </label>
                    ))}
                    <button type="button" onClick={() => patchBlock(selected.id, { bg: undefined, bgOpacity: undefined, color: undefined, priceColor: undefined, border: undefined, borderWidth: undefined, radius: undefined, label: undefined, buttonBg: undefined, buttonColor: undefined, buttonRadius: undefined, hideImage: undefined, hideDescription: undefined, hideFeatures: undefined })} className="text-xs text-fg/50 underline decoration-dotted hover:text-fg">Kembalikan gaya kartu bawaan</button>
                  </Section>
                </>
              )}

              {selected.type === "filters" && (
                <p className="border-b border-fg/10 bg-fg/[0.04] px-4 py-3 text-xs leading-snug text-fg/60">Pilihan Potret / Lanskap dan kategori. Hanya yang memang ada di booth yang tampil, jadi blok ini bisa kosong. Warnanya mengikuti Tema bebas.</p>
              )}
              {selected.type === "back" && screen === "frame" && (
                <p className="border-b border-fg/10 bg-fg/[0.04] px-4 py-3 text-xs leading-snug text-fg/60">Tombol ini hilang sendiri kalau pelanggan sudah membayar.</p>
              )}
              {selected.type === "frames" && (
                <>
                  <Section title="Susunan frame">
                    <Chips<string> label="Jumlah kolom" value={selected.columns ? String(selected.columns) : undefined} onChange={(value) => patchBlock(selected.id, { columns: value ? Number(value) : undefined })} options={[{ value: undefined, label: "Otomatis" }, ...["2", "3", "4", "5", "6"].map((n) => ({ value: n, label: n }))]} />
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={!selected.hideDescription} onChange={(event) => patchBlock(selected.id, { hideDescription: event.target.checked ? undefined : true })} />
                      Tampilkan nama frame
                    </label>
                    <p className="text-[11px] leading-snug text-fg/45">Frame diambil dari Kelola Frame. Di kanvas ini dipakai frame contoh kalau perangkat belum punya frame.</p>
                  </Section>
                  <Section title="Kartu frame">
                    <Color label="Warna kartu" unset="Bawaan" value={selected.bg} onChange={(bg) => patchBlock(selected.id, { bg })} />
                    {selected.bg && <Amount unsetLabel="Bawaan" label="Kepekatan kartu" unit="%" value={selected.bgOpacity} fallback={100} min={0} max={100} onChange={(bgOpacity) => patchBlock(selected.id, { bgOpacity })} />}
                    <Color label="Warna nama frame" unset="Bawaan" value={selected.color} onChange={(color) => patchBlock(selected.id, { color })} />
                    <Color label="Warna tanda terpilih" unset="Bawaan" value={selected.priceColor} onChange={(priceColor) => patchBlock(selected.id, { priceColor })} />
                    <Color label="Warna garis kartu" unset="Bawaan" value={selected.border} onChange={(border) => patchBlock(selected.id, { border })} />
                    <Amount unsetLabel="Bawaan" label="Tebal garis kartu" value={selected.borderWidth} fallback={1} min={0} max={12} onChange={(borderWidth) => patchBlock(selected.id, { borderWidth })} />
                    <Amount unsetLabel="Bawaan" label="Sudut kartu" value={selected.radius} fallback={20} min={0} max={60} onChange={(radius) => patchBlock(selected.id, { radius })} />
                  </Section>
                </>
              )}

              {(selected.type === "tabs" || selected.type === "tools") && (
                <p className="border-b border-fg/10 bg-fg/[0.04] px-4 py-3 text-xs leading-snug text-fg/60">
                  {selected.type === "tabs" ? "Alat yang tampil mengikuti fitur booth (stiker, filter, warna, ganti frame). Tombolnya menyusun diri sesuai bentuk blok: berderet kalau lebar, bertumpuk kalau tinggi." : "Isi panel mengikuti alat yang dipilih pelanggan."} Warnanya mengikuti <b>Tema bebas</b>.
                </p>
              )}
              {selected.type === "options" && (
                <p className="border-b border-fg/10 bg-fg/[0.04] px-4 py-3 text-xs leading-snug text-fg/60">Berisi pilihan hasil Mirror / Asli dan tombol Ulangi foto (kalau fitur ulangi aktif).</p>
              )}
              {selected.type === "preview" && screen === "preview" && (
                <p className="border-b border-fg/10 bg-fg/[0.04] px-4 py-3 text-xs leading-snug text-fg/60">Foto di blok ini bisa digeser dan dicubit pelanggan, jadi jangan ditutupi blok lain.</p>
              )}

              {selected.type === "choices" && (
                <>
                  <Section title="Susunan pilihan">
                    <Chips<"grid" | "list"> label="Tampilan" value={selected.cardLayout === "list" ? "list" : undefined} onChange={(cardLayout) => patchBlock(selected.id, { cardLayout })} options={[{ value: undefined, label: "Berdampingan" }, { value: "list", label: "Bertumpuk" }]} />
                    {([["hideImage", "Gambar contoh"], ["hideDescription", "Penjelasan"], ["hideFeatures", "Label “Disarankan”"]] as const).map(([key, label]) => (
                      <label key={key} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={!selected[key]} onChange={(event) => patchBlock(selected.id, { [key]: event.target.checked ? undefined : true })} />
                        {label}
                      </label>
                    ))}
                  </Section>
                  <Section title="Tulisan">
                    {([["mirrorLabel", "Pilihan cermin", "Seperti cermin"], ["normalLabel", "Pilihan normal", "Normal"], ["label", "Tombol", "Pilih"]] as const).map(([key, label, hint]) => (
                      <label key={key} className="block text-xs font-medium text-fg/55">
                        {label}
                        <input maxLength={80} value={selected[key] ?? ""} placeholder={hint} onChange={(event) => patchBlock(selected.id, { [key]: event.target.value || undefined })} className="mt-1 w-full rounded-lg border border-fg/15 bg-surface px-2.5 py-2 text-sm" />
                      </label>
                    ))}
                  </Section>
                  <Section title="Warna kartu & tombol">
                    <Color label="Warna kartu" unset="Bawaan" value={selected.bg} onChange={(bg) => patchBlock(selected.id, { bg })} />
                    <Color label="Warna tulisan kartu" unset="Bawaan" value={selected.color} onChange={(color) => patchBlock(selected.id, { color })} />
                    <Color label="Warna garis kartu" unset="Bawaan" value={selected.border} onChange={(border) => patchBlock(selected.id, { border })} />
                    <Amount unsetLabel="Bawaan" label="Sudut kartu" value={selected.radius} fallback={28} min={0} max={60} onChange={(radius) => patchBlock(selected.id, { radius })} />
                    <Color label="Warna tombol" unset="Bawaan" value={selected.buttonBg} onChange={(buttonBg) => patchBlock(selected.id, { buttonBg })} />
                    <Color label="Warna tulisan tombol" unset="Bawaan" value={selected.buttonColor} onChange={(buttonColor) => patchBlock(selected.id, { buttonColor })} />
                    <Amount unsetLabel="Bawaan" label="Sudut tombol" value={selected.buttonRadius} fallback={14} min={0} max={60} onChange={(buttonRadius) => patchBlock(selected.id, { buttonRadius })} />
                  </Section>
                </>
              )}

              {selected.type === "steps" && (
                <>
                  <Section title="Susunan langkah">
                    <Chips<"grid" | "list"> label="Tampilan" value={selected.cardLayout === "list" ? "list" : undefined} onChange={(cardLayout) => patchBlock(selected.id, { cardLayout })} options={[{ value: undefined, label: "Kartu" }, { value: "list", label: "Daftar" }]} />
                    {selected.cardLayout !== "list" && <Chips<string> label="Jumlah kolom" value={selected.columns ? String(selected.columns) : undefined} onChange={(value) => patchBlock(selected.id, { columns: value ? Number(value) : undefined })} options={[{ value: undefined, label: "Otomatis" }, ...["2", "3", "4", "6"].map((n) => ({ value: n, label: n }))]} />}
                    {([["hideImage", "Ikon"], ["hideFeatures", "Nomor langkah"], ["hideDescription", "Penjelasan"]] as const).map(([key, label]) => (
                      <label key={key} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={!selected[key]} onChange={(event) => patchBlock(selected.id, { [key]: event.target.checked ? undefined : true })} />
                        {label}
                      </label>
                    ))}
                  </Section>
                  <Section title="Warna kartu">
                    <Color label="Warna kartu" unset="Bawaan" value={selected.bg} onChange={(bg) => patchBlock(selected.id, { bg })} />
                    <Color label="Warna tulisan kartu" unset="Bawaan" value={selected.color} onChange={(color) => patchBlock(selected.id, { color })} />
                    <Color label="Warna ikon & nomor" unset="Bawaan" value={selected.priceColor} onChange={(priceColor) => patchBlock(selected.id, { priceColor })} />
                    <Color label="Warna garis kartu" unset="Bawaan" value={selected.border} onChange={(border) => patchBlock(selected.id, { border })} />
                    <Amount unsetLabel="Bawaan" label="Sudut kartu" value={selected.radius} fallback={24} min={0} max={60} onChange={(radius) => patchBlock(selected.id, { radius })} />
                  </Section>
                  <Section title="Tulisan tiap langkah">
                    <p className="text-[11px] leading-snug text-fg/45">Kosongkan untuk memakai tulisan bawaan.</p>
                    {TUTORIAL_STEPS.map((step) => {
                      const set = (field: "stepTitles" | "stepTexts", value: string) => {
                        const next = { ...selected[field] };
                        if (value) next[step] = value;
                        else delete next[step];
                        patchBlock(selected.id, { [field]: Object.keys(next).length ? next : undefined });
                      };
                      return (
                        <fieldset key={step} className="space-y-1.5 rounded-lg border border-fg/10 p-2">
                          <legend className="px-1 text-xs font-semibold text-fg/60">{STEP_DEFS[step].label}</legend>
                          <input aria-label={`Judul ${STEP_DEFS[step].label}`} maxLength={80} value={selected.stepTitles?.[step] ?? ""} placeholder="Judul" onChange={(event) => set("stepTitles", event.target.value)} className="w-full rounded-lg border border-fg/15 bg-surface px-2.5 py-1.5 text-sm" />
                          <input aria-label={`Penjelasan ${STEP_DEFS[step].label}`} maxLength={80} value={selected.stepTexts?.[step] ?? ""} placeholder="Penjelasan" onChange={(event) => set("stepTexts", event.target.value)} className="w-full rounded-lg border border-fg/15 bg-surface px-2.5 py-1.5 text-sm" />
                        </fieldset>
                      );
                    })}
                  </Section>
                </>
              )}

              {selected.type === "total" && (
                <Section title="Warna harga">
                  <Color label="Warna angka total" unset="Bawaan" value={selected.priceColor} onChange={(priceColor) => patchBlock(selected.id, { priceColor })} />
                  <p className="text-[11px] leading-snug text-fg/45">Nama paket dan angkanya diisi otomatis. Pastikan angka tetap mudah dibaca di atas warna latarnya.</p>
                </Section>
              )}

              {selected.type === "print" && config.autoPrintEnabled && (
                <p role="status" className="border-b border-fg/10 bg-fg/[0.04] px-4 py-3 text-xs leading-snug text-fg/60">Cetak otomatis sedang aktif, jadi tombol ini <b>tidak tampil</b> di booth. Posisinya dipakai kalau cetak otomatis dimatikan.</p>
              )}
              {selected.type === "extra" && (
                <p className="border-b border-fg/10 bg-fg/[0.04] px-4 py-3 text-xs leading-snug text-fg/60">Tombol ini hanya tampil kalau booth menjual cetak tambahan.</p>
              )}
              {selected.type === "qr" && (
                <Section title="Kode QR">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!selected.hideDescription} onChange={(event) => patchBlock(selected.id, { hideDescription: event.target.checked ? undefined : true })} />
                    Tampilkan petunjuk memindai
                  </label>
                  <p className="text-[11px] leading-snug text-fg/45">Kodenya selalu hitam di kotak putih agar bisa dipindai. Warna di bawah hanya mengubah kartunya. Status penyimpanan foto selalu tampil.</p>
                </Section>
              )}

              {selected.type === "title" && (screen === "payment" || screen === "result" || screen === "frame" || screen === "orientation" || screen === "tutorial") && (
                <Section title="Penjelasan">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={!selected.hideDescription} onChange={(event) => patchBlock(selected.id, { hideDescription: event.target.checked ? undefined : true })} />
                    Tampilkan kalimat petunjuk di bawah judul
                  </label>
                </Section>
              )}

              {selected.type === "methods" && (
                <>
                  <Section title="Susunan pilihan">
                    <Chips<"grid" | "list"> label="Tampilan" value={selected.cardLayout === "list" ? "list" : undefined} onChange={(cardLayout) => patchBlock(selected.id, { cardLayout })} options={[{ value: undefined, label: "Kartu berjajar" }, { value: "list", label: "Daftar" }]} />
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={!selected.hideDescription} onChange={(event) => patchBlock(selected.id, { hideDescription: event.target.checked ? undefined : true })} />
                      Tampilkan penjelasan tiap pilihan
                    </label>
                    <p className="text-[11px] leading-snug text-fg/45">Pilihan yang muncul mengikuti pengaturan pembayaran booth. Popup QRIS, keyboard, dan PIN petugas memakai tampilan bawaan supaya QR tetap mudah dipindai.</p>
                  </Section>
                  <Section title="Nama pilihan">
                    {([["qrisLabel", "QRIS", "Bayar dengan QRIS"], ["voucherLabel", "Voucher", "Pakai voucher"], ["cashLabel", "Tunai", "Bayar tunai"], ["label", "Paket gratis", "Mulai berfoto"]] as const).map(([key, label, hint]) => (
                      <label key={key} className="block text-xs font-medium text-fg/55">
                        {label}
                        <input maxLength={80} value={selected[key] ?? ""} placeholder={hint} onChange={(event) => patchBlock(selected.id, { [key]: event.target.value || undefined })} className="mt-1 w-full rounded-lg border border-fg/15 bg-surface px-2.5 py-2 text-sm" />
                      </label>
                    ))}
                  </Section>
                  <Section title="Kartu pilihan">
                    <Color label="Warna kartu" unset="Bawaan" value={selected.bg} onChange={(bg) => patchBlock(selected.id, { bg })} />
                    {selected.bg && <Amount unsetLabel="Bawaan" label="Kepekatan kartu" unit="%" value={selected.bgOpacity} fallback={100} min={0} max={100} onChange={(bgOpacity) => patchBlock(selected.id, { bgOpacity })} />}
                    <Color label="Warna tulisan kartu" unset="Bawaan" value={selected.color} onChange={(color) => patchBlock(selected.id, { color })} />
                    <Color label="Warna ikon" unset="Bawaan" value={selected.priceColor} onChange={(priceColor) => patchBlock(selected.id, { priceColor })} />
                    <Color label="Warna garis kartu" unset="Bawaan" value={selected.border} onChange={(border) => patchBlock(selected.id, { border })} />
                    <Amount unsetLabel="Bawaan" label="Tebal garis kartu" value={selected.borderWidth} fallback={1} min={0} max={12} onChange={(borderWidth) => patchBlock(selected.id, { borderWidth })} />
                    <Amount unsetLabel="Bawaan" label="Sudut kartu" value={selected.radius} fallback={28} min={0} max={60} onChange={(radius) => patchBlock(selected.id, { radius })} />
                  </Section>
                  <Section title="Tombol utama (Mulai & Terapkan voucher)">
                    <Color label="Warna tombol" unset="Bawaan" value={selected.buttonBg} onChange={(buttonBg) => patchBlock(selected.id, { buttonBg })} />
                    <Color label="Warna tulisan tombol" unset="Bawaan" value={selected.buttonColor} onChange={(buttonColor) => patchBlock(selected.id, { buttonColor })} />
                    <Amount unsetLabel="Bawaan" label="Sudut tombol" value={selected.buttonRadius} fallback={14} min={0} max={60} onChange={(buttonRadius) => patchBlock(selected.id, { buttonRadius })} />
                  </Section>
                </>
              )}

              {selected.type === "photos" && (
                <Section title="Susunan foto">
                  <Chips<string> label="Jumlah kolom" value={selected.columns ? String(selected.columns) : undefined} onChange={(value) => patchBlock(selected.id, { columns: value ? Number(value) : undefined })} options={[{ value: undefined, label: "Otomatis" }, ...["1", "2", "3", "4", "6"].map((n) => ({ value: n, label: n }))]} />
                </Section>
              )}

              {textual && (
                <Section title="Tulisan">
                  {labelled && (
                    <label className="block text-xs font-medium text-fg/55">
                      {selected.type === "shutter" ? "Tulisan di tombol (kosong = ikon saja)" : "Tulisan (kosong = bawaan)"}
                      <input maxLength={80} value={selected.label ?? ""} placeholder={placeholder[selected.type] ?? ""} onChange={(event) => patchBlock(selected.id, { label: event.target.value || undefined })} className="mt-1 w-full rounded-lg border border-fg/15 bg-surface px-2.5 py-2 text-sm" />
                    </label>
                  )}
                  <Amount unsetLabel="Bawaan" label="Ukuran huruf" unit="%" value={selected.textScale} fallback={100} min={40} max={300} onChange={(textScale) => patchBlock(selected.id, { textScale })} />
                  {WITH_ICON.includes(selected.type) && (
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={!selected.hideIcon} onChange={(event) => patchBlock(selected.id, { hideIcon: event.target.checked ? undefined : true })} />
                      Tampilkan ikon
                    </label>
                  )}
                </Section>
              )}

              {styled && (
                <Section title="Warna & garis">
                  <Color label="Warna latar / tombol" value={selected.bg} onChange={(bg) => patchBlock(selected.id, { bg })} unset="Bawaan" />
                  {selected.bg && <Amount unsetLabel="Bawaan" label="Kepekatan latar" unit="%" value={selected.bgOpacity} fallback={100} min={0} max={100} onChange={(bgOpacity) => patchBlock(selected.id, { bgOpacity })} />}
                  <Color label="Warna tulisan & ikon" value={selected.color} onChange={(color) => patchBlock(selected.id, { color })} unset="Bawaan" />
                  <Color label="Warna garis tepi" value={selected.border} onChange={(border) => patchBlock(selected.id, { border })} unset="Bawaan" />
                  <Amount unsetLabel="Bawaan" label="Tebal garis tepi" value={selected.borderWidth} fallback={selected.type === "shutter" ? 5 : 0} min={0} max={12} onChange={(borderWidth) => patchBlock(selected.id, { borderWidth })} />
                  {(selected.type !== "shutter" || selected.shape === "square" || selected.shape === "fill") && <Amount unsetLabel="Bawaan" label="Sudut membulat" value={selected.radius} fallback={24} min={0} max={200} onChange={(radius) => patchBlock(selected.id, { radius })} />}
                  <button type="button" onClick={() => patchBlock(selected.id, { bg: undefined, bgOpacity: undefined, color: undefined, border: undefined, borderWidth: undefined, radius: undefined, textScale: undefined })} className="text-xs text-fg/50 underline decoration-dotted hover:text-fg">Kembalikan gaya bawaan blok ini</button>
                </Section>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
