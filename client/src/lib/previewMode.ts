import { useKioskSession, type Package } from "./sessionStore";
import { createJSONStorage } from "zustand/middleware";
import { getApiBaseUrl } from "./apiConfig";
import { kioskAuthHeaders } from "./api";
import { useBoothConfig, type BoothConfig } from "./boothConfigStore";

// "Kiosk preview" = the REAL kiosk app running inside an <iframe> on the admin's Kustomisasi Kiosk page, so the tenant
// sees exactly what a customer sees (same pages, fonts, buttons, animations) instead of a hand-drawn imitation.
//
// The iframe loads this same app with `?kioskPreview=1`. In that mode:
//  - the app never pairs / checks the subscription / starts the heartbeat, the updater, the operator console or the
//    hidden admin entry (see App.tsx and KioskShell.tsx),
//  - every API write (create session, start QRIS, upload photo …) is answered locally, so previewing the payment or
//    result screens can never create a real session or charge anyone,
//  - the admin page drives it with postMessage: pick a screen, and the frame seeds sample data for it.

export const IS_KIOSK_PREVIEW = (() => {
  try {
    return new URLSearchParams(window.location.search).has("kioskPreview");
  } catch {
    return false;
  }
})();

/** The preview frame is the UI Builder's canvas: nothing may start by itself while the admin is arranging the screen. */
export const IS_DESIGNER_PREVIEW = IS_KIOSK_PREVIEW && new URLSearchParams(window.location.search).has("designer");

export type PreviewStage = "idle" | "tutorial" | "packages" | "orientation" | "payment" | "frame" | "capture" | "preview" | "result";

export const PREVIEW_MESSAGE = "studiodo-kiosk-preview-goto";
/** parent → frame: the design being edited right now (applied instantly, nothing is saved from inside the frame). */
export const PREVIEW_CONFIG_MESSAGE = "studiodo-kiosk-preview-config";
/** frame → parent: the frame booted / the customer moved to another screen. */
export const PREVIEW_READY_MESSAGE = "studiodo-kiosk-preview-ready";
/** parent → frame: "are you up?" — answered with PREVIEW_READY_MESSAGE, so the handshake works whichever side loaded first. */
export const PREVIEW_PING_MESSAGE = "studiodo-kiosk-preview-ping";
export const PREVIEW_ROUTE_MESSAGE = "studiodo-kiosk-preview-route";

export const ROUTE_STAGE: Record<string, PreviewStage> = {
  "/": "idle",
  "/tutorial": "idle",
  "/paket": "packages",
  "/orientasi": "orientation",
  "/bayar": "payment",
  "/frame": "frame",
  "/sesi-foto": "capture",
  "/preview": "preview",
  "/hasil": "result",
};

const STAGE_ROUTE: Record<PreviewStage, string> = {
  idle: "/",
  tutorial: "/tutorial",
  packages: "/paket",
  orientation: "/orientasi",
  payment: "/bayar",
  frame: "/frame",
  capture: "/sesi-foto",
  preview: "/preview",
  result: "/hasil",
};

const MOCK_RESPONSE = {
  id: "preview-session",
  sessionId: "preview-session",
  qrString: "STUDIODO-PREVIEW-QRIS",
  demo: true,
  valid: true,
  ok: true,
  status: "pending",
  amount: 0,
  discount: 0,
  shareUrl: "https://studiodo.id/preview",
  stripUrl: "",
};

/** Draws one sample person inside a 600×800 box. */
function drawAvatar(ctx: CanvasRenderingContext2D, index: number) {
  // a flat vector avatar (hair, face, shoulders) instead of a grey silhouette, so the sample strips look like real portraits
  const skins = ["#f2c7a5", "#d9a077", "#8d5a3b", "#f6d2b8", "#c68a5e", "#e8b48f"];
  const hairs = ["#2b1d16", "#5a3a22", "#1c1c28", "#a9552a", "#3b2a4a", "#161616"];
  const shirts = ["#5b5bd6", "#ff7a59", "#2fb985", "#f5b83d", "#e5568f", "#3a8dde"];
  const skin = skins[index % 6];
  const hair = hairs[(index * 5 + 1) % 6];
  const shirt = shirts[(index * 2 + 3) % 6];
  ctx.fillStyle = shirt;
  ctx.beginPath();
  ctx.ellipse(300, 760, 230, 190, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillStyle = skin;
  ctx.fillRect(262, 470, 76, 90);
  if (index % 2 === 1) { // long hair behind the head
    ctx.fillStyle = hair;
    ctx.beginPath();
    ctx.ellipse(300, 400, 124, 150, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = skin;
  }
  ctx.beginPath();
  ctx.ellipse(300, 400, 100, 120, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.ellipse(300, 336, 108, 74, 0, Math.PI, 0);
  ctx.fill();
  ctx.fillStyle = "#1f1b2e";
  ctx.beginPath();
  ctx.arc(264, 410, 9, 0, Math.PI * 2);
  ctx.arc(336, 410, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#1f1b2e";
  ctx.lineWidth = 7;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(300, 440, 38, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
  ctx.fillStyle = "rgba(255,120,120,0.35)";
  ctx.beginPath();
  ctx.arc(238, 442, 17, 0, Math.PI * 2);
  ctx.arc(362, 442, 17, 0, Math.PI * 2);
  ctx.fill();
}

/** A stand-in 3:2 live view (the DSLR's shape) for places without a usable camera, e.g. the tablet preview. */
function sampleCameraStream() {
  const canvas = document.createElement("canvas");
  canvas.width = 1056;
  canvas.height = 704;
  const ctx = canvas.getContext("2d")!;
  const draw = () => {
    const sway = Math.sin(Date.now() / 700) * 6;
    const wall = ctx.createLinearGradient(0, 0, 1056, 704);
    wall.addColorStop(0, "#8d86c9");
    wall.addColorStop(1, "#e3a9b4");
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, 1056, 704);
    [{ index: 1, x: 170, y: 90 }, { index: 0, x: 470, y: 60 }].forEach((person, i) => {
      ctx.save();
      ctx.translate(person.x + (i ? -sway : sway), person.y);
      ctx.scale(0.8, 0.8);
      drawAvatar(ctx, person.index);
      ctx.restore();
    });
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.font = "600 24px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Contoh live view (3:2)", 528, 40);
  };
  draw();
  const stream = canvas.captureStream(15);
  const timer = window.setInterval(() => {
    if (stream.getTracks().every((track) => track.readyState === "ended")) window.clearInterval(timer);
    else draw();
  }, 66);
  return stream;
}

function samplePhoto(index: number) {
  const palettes = [["#fbc2eb", "#a6c1ee"], ["#fddb92", "#d1fdff"], ["#a1c4fd", "#c2e9fb"], ["#ffecd2", "#fcb69f"], ["#d4fc79", "#96e6a1"], ["#e0c3fc", "#8ec5fc"]];
  const [from, to] = palettes[index % palettes.length];
  const canvas = document.createElement("canvas");
  canvas.width = 600;
  canvas.height = 800;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createLinearGradient(0, 0, 600, 800);
  gradient.addColorStop(0, from);
  gradient.addColorStop(1, to);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 600, 800);
  drawAvatar(ctx, index);
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.font = "600 44px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(`Foto ${index + 1}`, 300, 760);
  return canvas.toDataURL("image/jpeg", 0.85);
}

async function pickPackage(): Promise<Package> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/packages`, { headers: kioskAuthHeaders(), cache: "no-store" });
    if (response.ok) {
      const list = (await response.json()) as Package[];
      if (Array.isArray(list) && list.length > 0) return list[0];
    }
  } catch {
    // fall through to the sample package
  }
  return { id: "preview-package", name: "Paket Contoh", price: "50000", photoCount: 4, hasGif: false, hasVideo: false, extraPrints: [] };
}

export async function seedStage(stage: PreviewStage) {
  const session = useKioskSession.getState();
  if (stage === "idle" || stage === "tutorial" || stage === "packages") {
    session.resetSession();
    return;
  }
  const pkg = session.selectedPackage ?? (await pickPackage());
  const photoCount = Math.max(2, Math.min(6, Number(pkg.photoCount) || 4));
  const needsPhotos = stage === "frame" || stage === "preview" || stage === "result";
  useKioskSession.setState({
    selectedPackage: pkg,
    sessionId: "preview-session",
    photoUrls: needsPhotos ? Array.from({ length: photoCount }, (_, i) => samplePhoto(i)) : [],
    currentSlot: 0,
    sessionStartedAt: null,
    paymentDone: false,
  });
}

// Shown on the package screen when the tenant has no packages yet (or the frame is not paired), so the buttons, cards
// and prices can still be judged.
const SAMPLE_PACKAGES = [
  { id: "preview-package-1", name: "Paket Hemat", price: "35000", photoCount: 3, hasGif: false, hasVideo: false, hasStopMotion: false, extraPrints: [], paperItems: [{ size: "4r", copies: 1 }, { size: "2r", copies: 2 }], description: "3 foto, cetak 4R + 2R" },
  { id: "preview-package-2", name: "Paket Seru", price: "60000", photoCount: 4, hasGif: true, hasVideo: false, hasStopMotion: false, extraPrints: [], description: "4 foto + GIF animasi" },
  { id: "preview-package-3", name: "Paket Lengkap", price: "95000", photoCount: 6, hasGif: true, hasVideo: true, hasStopMotion: true, extraPrints: [], description: "6 foto + GIF + video" },
];

/** A frame overlay with see-through photo windows, drawn on the spot. */
function sampleFrame(id: string, name: string, orientation: "portrait" | "landscape", color: string, category: string, slots: { x: number; y: number; w: number; h: number }[]) {
  const canvas = document.createElement("canvas");
  canvas.width = orientation === "portrait" ? 400 : 600;
  canvas.height = orientation === "portrait" ? 600 : 400;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const slot of slots) ctx.clearRect(slot.x * canvas.width, slot.y * canvas.height, slot.w * canvas.width, slot.h * canvas.height);
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.font = "700 26px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(name, canvas.width / 2, canvas.height - 18);
  return { id, kind: "template" as const, name, orientation, category, slots, canvasWidth: canvas.width, canvasHeight: canvas.height, imageUrl: canvas.toDataURL("image/png"), outputPreset: "4r" };
}

function sampleFrames(orientation: string) {
  const stack = [0, 1, 2].map((i) => ({ x: 0.07, y: 0.04 + i * 0.29, w: 0.86, h: 0.27 }));
  const grid = [0, 1, 2, 3].map((i) => ({ x: 0.06 + (i % 2) * 0.45, y: 0.05 + Math.floor(i / 2) * 0.43, w: 0.43, h: 0.41 }));
  const wideGrid = [0, 1, 2].map((i) => ({ x: 0.04 + i * 0.315, y: 0.12, w: 0.29, h: 0.68 }));
  if (orientation === "landscape") {
    return [sampleFrame("sample-land-1", "Contoh Lanskap", "landscape", "#0f766e", "minimal", wideGrid), sampleFrame("sample-land-2", "Contoh Pesta", "landscape", "#be185d", "birthday", wideGrid)];
  }
  return [
    sampleFrame("sample-port-1", "Contoh Putih", "portrait", "#334155", "minimal", stack),
    sampleFrame("sample-port-2", "Contoh Kotak", "portrait", "#7c3aed", "minimal", grid),
    sampleFrame("sample-port-3", "Contoh Pesta", "portrait", "#be185d", "birthday", stack),
    sampleFrame("sample-port-4", "Contoh Hangat", "portrait", "#b45309", "birthday", grid),
  ];
}

/** Called once from main.tsx when the app was opened as a preview frame. */
export function installKioskPreview() {
  if (!IS_KIOSK_PREVIEW) return;
  document.documentElement.classList.add("kiosk-preview");

  // The frame shows whatever design the admin is editing right now (pushed in by postMessage), so it must never write
  // that back to the shared localStorage — the admin page would see the write, push it again, and the two would
  // ping-pong forever. It also stops listening to storage events (see KioskShell).
  useBoothConfig.persist.setOptions({
    storage: createJSONStorage(() => ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined })),
  });

  // Writes are answered locally; reads (packages, frames, config) stay real so the preview shows the tenant's own data.
  const realFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    const isApi = url.startsWith(getApiBaseUrl());
    if (isApi && (method !== "GET" || url.includes("/payment/status"))) {
      return Promise.resolve(new Response(JSON.stringify(MOCK_RESPONSE), { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    if (isApi && method === "GET" && /\/packages\/?(\?.*)?$/.test(url)) {
      return realFetch(input, init)
        .then(async (response) => {
          const list = response.ok ? await response.clone().json().catch(() => null) : null;
          if (Array.isArray(list) && list.length > 0) return response;
          return new Response(JSON.stringify(SAMPLE_PACKAGES), { status: 200, headers: { "Content-Type": "application/json" } });
        })
        .catch(() => new Response(JSON.stringify(SAMPLE_PACKAGES), { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    if (isApi && method === "GET" && /\/frames\?orientation=/.test(url)) {
      const sample = () => new Response(JSON.stringify(sampleFrames(url.includes("landscape") ? "landscape" : "portrait")), { status: 200, headers: { "Content-Type": "application/json" } });
      return realFetch(input, init)
        .then(async (response) => {
          const list = response.ok ? await response.clone().json().catch(() => null) : null;
          return Array.isArray(list) && list.length > 0 ? response : sample();
        })
        .catch(sample);
    }
    return realFetch(input, init);
  };
  window.print = () => undefined;

  if (new URLSearchParams(window.location.search).has("sampleCamera") && navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = async () => sampleCameraStream();
  }

  window.addEventListener("message", (event) => {
    const data = event.data as { type?: string; stage?: PreviewStage; config?: Partial<BoothConfig> } | null;
    if (!data) return;
    if (data.type === PREVIEW_PING_MESSAGE) {
      window.parent?.postMessage({ type: PREVIEW_READY_MESSAGE }, "*");
      return;
    }
    if (data.type === PREVIEW_CONFIG_MESSAGE && data.config) {
      useBoothConfig.getState().update(data.config);
      return;
    }
    if (data.type !== PREVIEW_MESSAGE || !data.stage || !(data.stage in STAGE_ROUTE)) return;
    void seedStage(data.stage).then(() => {
      window.location.hash = `#${STAGE_ROUTE[data.stage!]}`;
    });
  });
  const reportRoute = () => window.parent?.postMessage({ type: PREVIEW_ROUTE_MESSAGE, route: window.location.hash.replace(/^#/, "") || "/" }, "*");
  window.addEventListener("hashchange", reportRoute);
  window.parent?.postMessage({ type: PREVIEW_READY_MESSAGE }, "*");
  reportRoute();
}
