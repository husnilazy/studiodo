import { countdownClip, say } from "@/lib/voiceGuide";
import { BrandLogo, TimerChip, darkPill } from "@/components/kiosk/butik/parts";
import { useEffect, useRef, useState } from "react";
import { pickVideoMime } from "@/lib/videoMime";
import { useLocation } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import { api } from "@/lib/api";
import { useKioskSession, FILTER_CSS, FILTER_LABELS, type CameraFilter } from "@/lib/sessionStore";
import { isEventActive, useBoothConfig } from "@/lib/boothConfigStore";
import { openWebcam, snapshotVideo, applyCameraPreset, captureFromTether, focusTetherCamera, checkTetherBridge, startTetherLiveView, stopTetherLiveView } from "@/lib/camera";
import { loadFrameImage, loadImage, renderTemplate } from "@/lib/output";
import { buildStillMedia, STILL_FRAME_MS } from "@/lib/stillMedia";
import { getNextRoute } from "@/lib/kioskFlow";
import { useTemplateLibrary } from "@/lib/templateStore";
import { addPendingPhoto, isBrowserOnline, serverSessionId } from "@/lib/offlineStore";
import { encodeGifAsync, type GifFrame } from "@/lib/gifEncoder";
import { prepareClipFrameStyle, drawClipFrame, pickClipCanvasSize } from "@/lib/clipFrame";
import { ScreenLayoutBoundary } from "@/lib/screenBuilder/ScreenLayoutBoundary";
import { usePositionableContext } from "@/lib/screenBuilder/PositionableContext";
import Positionable from "@/components/Positionable";
import ZoomableImageModal from "@/components/ZoomableImageModal";
import { IS_DESIGNER_PREVIEW, IS_KIOSK_PREVIEW } from "@/lib/previewMode";
import { isTabletUi } from "@/lib/tabletMode";
import FreeCaptureLayout from "@/components/kiosk/FreeCaptureLayout";
import { useDesignOrientation } from "@/components/kiosk/FreeBlocks";
import Spinner from "@/components/Spinner";
import StepProgress from "@/components/kiosk/StepProgress";
import { Icon } from "@/components/kiosk/Icons";
import { CountdownOverlay, FilterControl, ShutterButton, SlotFullPopup } from "@/components/kiosk/CaptureUI";
import { resolveCaptureLayout, resolveKioskStyle } from "@/lib/kioskStyles";
import { clampZoom, cropBlobCenter, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from "@/lib/zoomCrop";

// Sony Imaging Edge Webcam / virtual cam warm-up guard
const CAMERA_WARMUP_MS = 2800;
const FILTER_ORDER: CameraFilter[] = ["normal", "bw", "warm", "cool", "vintage", "fade", "vivid"];

// Each photo shot also captures a short clip of that moment (a "living
// photo") — GIF compression doesn't scale past a couple of seconds anyway
// (huge file, slow to encode), and a brief loop is what "GIF" means
// everywhere else (messaging apps, social media).
// These were pushed higher once (2500ms/720px/1080p) chasing a "kualitas
// jelek" complaint, but real kiosk hardware testing then showed the combined
// GIF/video going blank on the result screen — most likely the heavier
// composite (more, bigger frames quantized/encoded synchronously right after
// the session) either failing or taking too long on modest kiosk hardware,
// not a display bug. Settled back to a more modest bump — still clearly
// better than the original 1600ms/480px/720p, but far less likely to choke a
// weak CPU right when it matters. See [[gif-video-quality-and-blank-preview-fix]].
// Every clip works like a Live Photo: it starts when the shot is triggered (the customer's tap in manual mode, the
// start of the countdown in auto mode) and runs on for CLIP_TAIL_MS after the picture, so the reaction is in it too.
const CLIP_MAX_PRE_MS = 8_000; // a very long countdown is cut to its last seconds
const CLIP_TAIL_MS = 1_500;
const SLOT_CLIP_FALLBACK_MS = 2000;
const SLOT_CLIP_GIF_FRAME_INTERVAL_MS = 125; // ~8fps — smooth enough for a loop, keeps file size/encode time small
const GIF_MAX_WIDTH = 420; // smaller GIFs encode and upload much faster; slots are small anyway
// MediaRecorder has no sane default bitrate — leaving it unset produced the
// muddy, blocky "kualitas jelek" complaint regardless of resolution. This is
// a near-free quality win (barely affects encode cost) unlike raising
// resolution/fps, so it stays even after the rest got dialed back.
const SLOT_VIDEO_BITRATE = 6_000_000;
// The "video" output is the whole photo session recorded in one take (not 2 s clips): HD, and a bitrate that keeps a
// few minutes of footage to a size that uploads in reasonable time (the server re-encodes it to a phone-friendly MP4).
const SESSION_VIDEO_BITRATE = 4_500_000;
const GIF_FRAME_DELAY_MS = 125; // GIF frame spacing (~8 fps)
const GIF_MAX_FRAMES = 56; // long segments get a wider spacing instead of a bigger file
const RAW_RECORD_WIDTH = 640; // the continuous live-view take is recorded this wide (slots are ~300 px, so this is plenty and far cheaper to encode/decode)
const RAW_RECORD_BITRATE = 2_000_000;
const WHOLE_TAKE_WIDTH = 1280; // no-frame sessions: the recording itself is the video, so it is recorded at HD
const SEGMENT_MAX_MS = CLIP_MAX_PRE_MS; // footage before the shot, at most
const SEGMENT_TAIL_MS = CLIP_TAIL_MS;
const VIDEO_MIN_MS = 8_000; // a short take is played twice so the video does not feel like a blink
const COMPOSE_HARD_LIMIT_MS = 22_000; // the compose pass runs in real time, in the background
const LIVE_VIEW_LOST_MS = 8_000; // no frame for this long (outside a shot) before saying anything

/** Fetches one live-view frame off screen; false when the camera has none to give right now. */
const loadFrame = (url: string) => new Promise<boolean>((resolve) => {
  const image = new Image();
  const timer = window.setTimeout(() => resolve(false), 3000);
  image.onload = () => { window.clearTimeout(timer); resolve(true); };
  image.onerror = () => { window.clearTimeout(timer); resolve(false); };
  image.src = url;
});

const yieldToUi = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function IconRefreshSmall({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 12a8 8 0 0 1 13.66-5.66L20 8.5M20 12a8 8 0 0 1-13.66 5.66L4 15.5M20 4v4.5h-4.5M4 20v-4.5h4.5" />
    </svg>
  );
}
function IconZoomSmall({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
      <circle cx="11" cy="11" r="6.5" />
      <path strokeLinecap="round" d="m20 20-4.2-4.2M11 8.5v5M8.5 11h5" />
    </svg>
  );
}
function IconCameraSmall({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 8h3l1.5-2h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
      <circle cx="12" cy="13" r="3.2" />
    </svg>
  );
}

/** Overlay yang muncul begitu timer sesi habis.
 *  Auto-redirect ke /preview setelah 3 detik — tapi ditahan selama GIF/video
 *  gabungan masih disimpan, supaya customer tidak lompat ke halaman hasil
 *  sebelum medianya jadi (itu yang sebelumnya bikin preview di Hasil.tsx
 *  kadang blank: combine belum selesai tapi timer sudah memaksa pindah halaman). */
function TimerExpiredOverlay({ onSkip, waitingForMedia }: { onSkip: () => void; waitingForMedia: boolean }) {
  const [countdown, setCountdown] = useState(3);
  useEffect(() => {
    if (waitingForMedia) return;
    const interval = setInterval(() => {
      setCountdown((n) => {
        if (n <= 1) {
          clearInterval(interval);
          onSkip();
          return 0;
        }
        return n - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [onSkip, waitingForMedia]);
  return (
    <div className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 bg-black/75 backdrop-blur-sm">
      <div className="flex h-20 w-20 items-center justify-center rounded-full bg-red-500/20 ring-1 ring-red-400/40">
        {waitingForMedia ? <Spinner size="md" /> : <span className="font-display text-3xl font-bold text-red-300">{countdown}</span>}
      </div>
      <div className="text-center">
        <p className="font-display text-2xl font-semibold text-fg">Waktu sesi habis</p>
        <p className="mt-1 text-fg/50">
          {waitingForMedia ? "Menyimpan GIF & video sesi..." : `Melanjutkan ke preview dalam ${countdown} detik...`}
        </p>
      </div>
      <button
        className="pointer-events-auto k-btn k-btn-accent k-btn-lg disabled:cursor-wait disabled:opacity-50"
        onClick={onSkip}
        disabled={waitingForMedia}
      >
        Lanjut sekarang →
      </button>
    </div>
  );
}

export default function SesiFoto() {
  const [, navigate] = useLocation();
  const config = useBoothConfig((s) => s.config);
  // The admin's live-preview frame must never drive the booth's real DSLR/live view, so it always uses the webcam.
  const cameraMode = IS_KIOSK_PREVIEW ? "webcam" : config.cameraMode;
  const eventActive = isEventActive(config);
  const eventTimerEnabled = !eventActive || config.eventTimerEnabled;
  const sessionTimerMinutes = eventActive ? config.eventSessionTimerMinutes : config.sessionTimerMinutes;
  const {
    sessionId,
    selectedPackage,
    orientation,
      mirrorLiveView,
    filter,
    setFilter,
    photoUrls,
    selectedTemplateId,
    selectedTemplateData,
    templatePhotoMap,
    setPhotoAtSlot,
    currentSlot,
    setCurrentSlot,
    sessionStartedAt,
    beginSessionTimer,
    setMediaUrl,
    setSlotClipUrl,
    setPhotoAngle,
    setAltPhoto,
  } = useKioskSession();

  // --- Multi-camera (optional; everything below is inert while multiCameraMode is "off" or no extra camera is enabled) ---
  const angle2 = IS_KIOSK_PREVIEW ? null : config.extraCameras.find((camera) => camera.enabled) ?? null;
  const multiMode = angle2 ? config.multiCameraMode : "off";
  const mainCameraLabel = config.mainCameraName || "Kamera utama";
  const angle2Label = angle2?.name || "Sudut 2";
  const video2Ref = useRef<HTMLVideoElement | null>(null);
  const stream2Ref = useRef<MediaStream | null>(null);
  const [angle2Ready, setAngle2Ready] = useState(false);
  const angle2ReadyRef = useRef(false);
  angle2ReadyRef.current = angle2Ready;
  // Which camera the big live view shows. Only meaningful with a second camera; the customer can flip it from the switch at the top.
  const [viewAngle, setViewAngle] = useState<"main" | "angle2">("main");
  const [angle2LiveUrl, setAngle2LiveUrl] = useState<string | null>(null);
  const viewingAngle2 = viewAngle === "angle2" && Boolean(angle2) && multiMode !== "off" && angle2Ready;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  // Per-slot clip storage — index matches photoUrls/currentSlot. GIF frames
  // are kept as raw pixel data (needed to recomposite at combine time);
  // video clips are kept as their already-encoded blob (recomposited by
  // playing them back through hidden <video> elements instead).
  const slotGifFramesRef = useRef<(GifFrame[] | null)[]>([]);
  const slotVideoBlobsRef = useRef<(Blob | null)[]>([]);
  const captureLockRef = useRef(false);
  // Customer-facing capture options for this session: digital zoom, and auto vs manual shutter (starts from the booth setting).
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  const [autoMode, setAutoMode] = useState(!IS_DESIGNER_PREVIEW && Boolean(config.autoCaptureEnabled));
  // Clips are recorded while the countdown runs, so the last one is still going when the session completes —
  // combine waits on these before it builds the GIF/video, and slotClipMsRef remembers each clip's length.
  const pendingClipsRef = useRef<Promise<void>[]>([]);
  const slotClipMsRef = useRef<number[]>([]);
  // One continuous recording of the whole session (the package's "video"); null until the first countdown starts.
  const sessionRecRef = useRef<{ recorder: MediaRecorder; chunks: Blob[]; mimeType: string; stopDrawing?: () => void; done: Promise<Blob | null>; startedAt: number } | null>(null);
  // When each photo was taken, in ms from the start of the session recording (index = photo number).
  // When each shot was triggered, on the session recording's clock: its clip starts there.
  const pressTimesRef = useRef<number[]>([]);
  const shotTimesRef = useRef<number[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
  // Which slots still have a photo upload in flight in the background —
  // purely an informational badge on the thumbnail, never blocks the shutter.
  const [syncingSlots, setSyncingSlots] = useState<Set<number>>(new Set());
  const [mediaUploading, setMediaUploading] = useState(false);
  const [savingStage, setSavingStage] = useState<string | null>(null);
  const [finishingEarly, setFinishingEarly] = useState(false);
  // Retake mode: the slot whose photo the next shutter press replaces. Without this, a full session (every slot filled)
  // refused to shoot at all — startCountdown bails on sessionComplete — so "ambil ulang" did nothing even with plenty of
  // time left. Arriving from PreviewFoto's "ulangi" button lands here with currentSlot already on a filled slot, which is
  // also a retake. The ref mirrors the state because capture() runs from a countdown-interval closure.
  const [retakeTarget, setRetakeTarget] = useState<number | null>(() => {
    const { photoUrls: urls, currentSlot: slot } = useKioskSession.getState();
    return urls[slot] ? slot : null;
  });
  // The customer picks "Otomatis" or "Manual" BEFORE the first shot, so the booth never starts countdowns by itself unannounced.
  // A retake / returning to this screen with shots already taken keeps the earlier choice and skips the question.
  const [modeChosen, setModeChosen] = useState(() => IS_DESIGNER_PREVIEW || retakeTarget !== null || useKioskSession.getState().photoUrls.some(Boolean));
  const retakeTargetRef = useRef<number | null>(retakeTarget);
  retakeTargetRef.current = retakeTarget;
  // A retake after leaving this screen starts with no local clips, so re-merging would replace the earlier GIF/video with a partial one.
  const skipCombineRef = useRef(retakeTarget !== null);
  const [retakeTick, setRetakeTick] = useState(0);
  // Persistent: camera/bridge genuinely unreachable — blocks the shutter and
  // shows the full "kamera belum tersedia" overlay.
  const [cameraError, setCameraError] = useState<string | null>(null);
  // Transient: a single capture/focus/upload attempt failed even though the
  // camera itself is fine — shown as a small dismissing note, never blocks
  // the view with wrong ("allow camera in your browser") wording for a Canon.
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const showCaptureNotice = (message: string) => {
    setCaptureNotice(message);
    window.setTimeout(() => setCaptureNotice((current) => (current === message ? null : current)), 5000);
  };
  const [focusing, setFocusing] = useState(false);
  const [capturedSlot, setCapturedSlot] = useState<number | null>(null);
  // The "slots are full — continue?" side popup; dismissed = the customer chose to keep shooting / swap photos.
  const [slotPopupDismissed, setSlotPopupDismissed] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  // Tapping a finished shot opens it full-screen (pinch/scroll to zoom) so the customer can really look at it — and
  // decide whether to retake — instead of the tap instantly throwing the photo away to reshoot.
  const [zoomSlot, setZoomSlot] = useState<number | null>(null);
  const [liveViewUrl, setLiveViewUrl] = useState<string | null>(null);
  const [liveViewLost, setLiveViewLost] = useState(false);
  const [liveViewStarting, setLiveViewStarting] = useState(false);
  // The live preview box's shape matches whatever the camera actually streams
  // (read off the feed itself) instead of a hardcoded 4:3/3:4 guess — a Canon's
  // live view is commonly 3:2 or 16:9, not 4:3, and forcing 4:3 on a feed that
  // isn't letterboxes or crops it visibly. Until the first real frame/metadata
  // arrives, it fills whatever space it's given (see the ResizeObserver effect
  // below) rather than guessing from the session's print orientation.
  const [liveAspect, setLiveAspect] = useState<number | null>(null);
  const lastMeasuredAspectRef = useRef<number | null>(null);
  // CSS aspect-ratio alone doesn't reliably fill a flex item here — the box
  // also needs an explicit height to actually grow to fill the column (a
  // flex parent with items-center doesn't stretch it), but an explicit
  // height makes aspect-ratio only solve for width, so width then just gets
  // clamped by max-width without height ever re-deriving from it — the box
  // ends up whatever shape the panel happens to be, exactly the original
  // bug. Measuring the panel and computing concrete pixel dimensions in JS
  // sidesteps that CSS sizing conflict entirely.
  const designOrientation = useDesignOrientation();
  const previewContainerRef = useRef<HTMLDivElement>(null);
  // Tablet side panel: on short screens the photo tiles scroll, so keep the one being filled in view.
  const tileGridRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tileGridRef.current?.children[currentSlot]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [currentSlot]);
  const [previewSize, setPreviewSize] = useState<{ width: number; height: number } | null>(null);
  const reportLiveAspect = (width: number, height: number) => {
    if (!width || !height) return;
    const ratio = width / height;
    const last = lastMeasuredAspectRef.current;
    // Skip re-render on every frame in tether mode (the feed is polled as a
    // plain <img>, so onLoad fires per frame) — only update when the shape
    // actually changed meaningfully.
    if (last !== null && Math.abs(last - ratio) < 0.01) return;
    lastMeasuredAspectRef.current = ratio;
    setLiveAspect(ratio);
  };
  const [capturing, setCapturing] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState(eventTimerEnabled ? sessionTimerMinutes * 60 : 0);
  const storedTemplate = useTemplateLibrary((state) => state.templates.find((item) => item.id === selectedTemplateId));
  const template = selectedTemplateData ?? storedTemplate;
  const templateCanvasRef = useRef<HTMLCanvasElement>(null);
  // This screen is the most state-heavy in the kiosk (webcam/tether polling,
  // countdown, recording) — when mounted inside the WYSIWYG editor, none of that
  // should actually run. Only the static header is made designable in Fase 5b;
  // everything else here stays completely untouched/unwrapped on purpose.
  const positionable = usePositionableContext();
  const isEditMode = Boolean(positionable?.editMode);

  // Persisted kiosk configs from older versions may not have the capture limit yet.
  const maxPhotosPerSession = Number.isFinite(config.maxPhotosPerSession) && config.maxPhotosPerSession > 0
    ? config.maxPhotosPerSession
    : 10;
  const eventMaxPhotos = eventActive && Number.isFinite(config.eventMaxPhotosPerSession) && config.eventMaxPhotosPerSession > 0
    ? config.eventMaxPhotosPerSession
    : Infinity;
  const packagePhotoCount = Number.isFinite(selectedPackage?.photoCount) && (selectedPackage?.photoCount ?? 0) > 0
    ? selectedPackage?.photoCount ?? 3
    : 3;
  const totalPhotos = Math.min(packagePhotoCount, maxPhotosPerSession, eventMaxPhotos);
  const capturedCount = photoUrls.filter(Boolean).length;
  const sessionComplete = capturedCount >= totalPhotos;
  // A chosen frame only has so many photo slots — once they're all filled,
  // shooting further photos (up to whatever the package quota allows) has
  // nowhere to go in that frame, so offer to move on early instead of
  // forcing the customer through unused shots.
  const templateSlotCount = template?.slots?.length ?? 0;
  const canFinishEarly = !sessionComplete && templateSlotCount > 0 && capturedCount >= templateSlotCount;
  // `cameraReady` alone (a bridge health-check / warmup timer) can flip true
  // before the preview box has ever measured the camera's real aspect ratio
  // (liveAspect) — the box then visibly resizes, from its "fill the whole
  // column" guess down to the camera's real (usually narrower) shape, the
  // moment the first real frame reports in. That resize landing right around
  // when the now-enabled shutter gets tapped is what looked like "tapping
  // the button moves it" — it wasn't the tap, it was this race. Requiring
  // liveAspect too means the box has already settled to its final size
  // before the shutter can ever be pressed.
  const previewReady = cameraReady && liveAspect !== null;

  useEffect(() => {
    if (isEditMode) return;
    if (!eventTimerEnabled) {
      setRemainingSeconds(0);
      return;
    }
    if (!IS_DESIGNER_PREVIEW) beginSessionTimer(); // normally already started by the payment (markPaid); only starts here if this screen was reached without one
    const tick = () => {
      const startedAt = useKioskSession.getState().sessionStartedAt;
      const elapsed = startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0;
      setRemainingSeconds(Math.max(0, sessionTimerMinutes * 60 - elapsed));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [beginSessionTimer, eventTimerEnabled, sessionTimerMinutes]);

  useEffect(() => {
    const container = previewContainerRef.current;
    if (!container) return;
    const compute = () => {
      const { width: containerWidth, height: containerHeight } = container.getBoundingClientRect();
      if (!containerWidth || !containerHeight) return;
      // Before the camera's real feed shape is known (still connecting, or an
      // error like "Kamera belum tersedia"), fill the WHOLE available box
      // instead of guessing from the session's target print orientation — a
      // portrait 4R output doesn't mean the live viewfinder should be
      // portrait-shaped too, that just wastes the wide screen either side of
      // it. The final photo is cropped to the chosen orientation later, when
      // it's composited into the frame template; the viewfinder's only job
      // here is to use the space it's given and match the camera once known.
      const ratio = liveAspect ?? (containerWidth / containerHeight);
      let width = containerWidth;
      let height = width / ratio;
      if (height > containerHeight) {
        height = containerHeight;
        width = height * ratio;
      }
      setPreviewSize((prev) => (prev && Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5) ? prev : { width, height });
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(container);
    return () => observer.disconnect();
  }, [liveAspect]);

  useEffect(() => {
    if (isEditMode) return;
    if (!selectedPackage || !sessionId) {
      navigate("/paket");
      return;
    }
    if (cameraMode === "tether") return;
    let stream: MediaStream | undefined;
    (async () => {
      try {
        try {
          stream = await openWebcam(config.mainCameraDeviceId || undefined);
        } catch (deviceError) {
          // A saved deviceId that is no longer plugged in must not black out the booth: fall back to the default camera.
          if (!config.mainCameraDeviceId) throw deviceError;
          console.warn("Webcam utama yang dipilih tidak ditemukan, memakai kamera default", deviceError);
          stream = await openWebcam();
        }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
        // Warm-up delay for Sony Imaging Edge Webcam / other virtual cams
        setTimeout(() => setCameraReady(true), CAMERA_WARMUP_MS);
      } catch (err) {
        console.error("Gagal akses kamera", err);
        setCameraError("Kamera webcam tidak dapat diakses. Periksa izin kamera.");
      }
    })();
    return () => stream?.getTracks().forEach((t) => t.stop());
  }, [cameraMode, selectedPackage, sessionId, config.mainCameraDeviceId]);

  // Second camera ("Sudut 2"): never blocks the booth. If it cannot be opened/reached the session simply stays single-camera.
  useEffect(() => {
    if (isEditMode || !selectedPackage || !sessionId || !angle2 || multiMode === "off") {
      setAngle2Ready(false);
      return;
    }
    let cancelled = false;
    if (angle2.kind === "tether") {
      const url = (angle2.bridgeUrl ?? "").trim();
      const trim = (value: string) => value.replace(/\/$/, "");
      if (!url || (cameraMode === "tether" && trim(url) === trim(config.tetherBridgeUrl))) {
        setAngle2Ready(false);
        return;
      }
      const check = async () => {
        const result = await checkTetherBridge(url);
        if (!cancelled) setAngle2Ready(Boolean(result.ok && result.digicamReachable && result.cameraConnected !== false));
      };
      void check();
      const interval = window.setInterval(check, 5000);
      return () => { cancelled = true; window.clearInterval(interval); setAngle2Ready(false); };
    }
    let stream: MediaStream | undefined;
    (async () => {
      try {
        stream = await openWebcam(angle2.deviceId);
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        stream2Ref.current = stream;
        if (video2Ref.current) video2Ref.current.srcObject = stream;
        window.setTimeout(() => { if (!cancelled) setAngle2Ready(true); }, CAMERA_WARMUP_MS);
      } catch (error) {
        console.warn("Kamera sudut 2 tidak dapat dibuka, sesi memakai satu kamera", error);
        if (!cancelled) setAngle2Ready(false);
      }
    })();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
      stream2Ref.current = null;
      setAngle2Ready(false);
    };
  }, [isEditMode, selectedPackage, sessionId, angle2?.id, angle2?.kind, angle2?.deviceId, angle2?.bridgeUrl, multiMode, cameraMode, config.tetherBridgeUrl]);

  // Fall back to the main camera when the second one goes away; in "alternate" mode the view follows the camera that takes this photo.
  useEffect(() => {
    if (!angle2 || multiMode === "off" || !angle2Ready) { setViewAngle("main"); return; }
    if (multiMode === "alternate") setViewAngle(currentSlot % 2 === 1 ? "angle2" : "main");
  }, [angle2, multiMode, angle2Ready, currentSlot]);

  // A tethered second camera has no always-on feed: its live view is only started while it is the one on screen.
  useEffect(() => {
    if (!viewingAngle2 || !angle2 || angle2.kind !== "tether") { setAngle2LiveUrl(null); return; }
    const bridgeUrl = (angle2.bridgeUrl ?? "").replace(/\/$/, "");
    const controller = new AbortController();
    (async () => {
      await startTetherLiveView(bridgeUrl);
      while (!controller.signal.aborted) {
        setAngle2LiveUrl(`${bridgeUrl}/liveview.jpg?ts=${Date.now()}`);
        await new Promise((resolve) => window.setTimeout(resolve, 160));
      }
    })();
    return () => { controller.abort(); setAngle2LiveUrl(null); stopTetherLiveView(bridgeUrl); };
  }, [viewingAngle2, angle2?.kind, angle2?.bridgeUrl]);

  // Tether mode: don't just assume the Canon bridge/camera is reachable —
  // actually check, and keep checking, so a customer never pays and steps up
  // to a dead camera without anyone knowing until the shutter is pressed.
  useEffect(() => {
    if (isEditMode || !selectedPackage || !sessionId || cameraMode !== "tether") return;
    let cancelled = false;

    let failures = 0;
    let wasReady = false;
    const check = async () => {
      if (captureLockRef.current) return; // the bridge is busy taking the picture: a slow answer here means nothing
      const result = await checkTetherBridge(config.tetherBridgeUrl);
      if (cancelled || captureLockRef.current) return;
      const ok = Boolean(result.ok && result.digicamReachable && result.cameraConnected !== false);
      // Once the camera has worked, one bad answer is noise; only three in a row take the screen away.
      failures = ok ? 0 : failures + 1;
      if (!ok && wasReady && failures < 3) return;
      wasReady = ok;
      setCameraReady(ok);
      setCameraError(ok
        ? null
        : (result.ok && result.digicamReachable
          ? "Kamera Canon tidak terdeteksi. Periksa kabel USB dan pastikan kamera menyala."
          : (result.digicamReachable === false
            ? "digiCamControl belum berjalan. Buka digiCamControl dan aktifkan webserver-nya."
            : "Bridge kamera tidak terjangkau. Pastikan digiCamControl dan bridge-nya berjalan.")));
    };

    check();
    const interval = window.setInterval(check, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [cameraMode, config.tetherBridgeUrl, selectedPackage, sessionId]);

  useEffect(() => {
    if (isEditMode || cameraMode !== "tether") return;
    const controller = new AbortController();
    const bridgeUrl = config.tetherBridgeUrl.replace(/\/$/, "");

    const refreshLiveView = async () => {
      // Live view is only switched on for the duration of a session (the
      // camera overheats if it streams all day) — ask the bridge to start it
      // and wait for the first frame before polling. A failed start isn't
      // fatal: polling below still picks up a feed that was already running.
      setLiveViewStarting(true);
      await startTetherLiveView(bridgeUrl);
      if (controller.signal.aborted) return;
      // Cameras forget settings changed over USB after a power cycle — push the booth's saved preset again.
      void applyCameraPreset(bridgeUrl, useBoothConfig.getState().config.cameraPreset);
      setLiveViewStarting(false);
      let lastRestart = Date.now();
      let lastFrameAt = Date.now();
      while (!controller.signal.aborted) {
        const url = `${bridgeUrl}/liveview.jpg?ts=${Date.now()}`;
        // Load first, show only a frame that arrived: while the camera takes the picture it has no frames to give, and
        // pointing the screen at a failing address blanked the monitor in the middle of every shot.
        const ok = await loadFrame(url);
        if (controller.signal.aborted) return;
        const shooting = captureLockRef.current;
        if (ok) {
          lastFrameAt = Date.now();
          setLiveViewUrl(url);
          setLiveViewLost(false);
        } else if (!shooting) {
          const silentMs = Date.now() - lastFrameAt;
          // A feed that stopped (camera slept or re-connected, bridge watchdog, USB hiccup) does not come back by asking for
          // more frames: live view has to be started again. Not awaited, so frames resume the moment it answers.
          if (silentMs > 4000 && Date.now() - lastRestart > 5000) {
            lastRestart = Date.now();
            void startTetherLiveView(bridgeUrl);
          }
          if (silentMs > LIVE_VIEW_LOST_MS) setLiveViewLost(true);
        }
        if (shooting) lastFrameAt = Date.now(); // the pause around a shot never counts as a lost feed
        await new Promise((resolve) => window.setTimeout(resolve, ok ? 90 : 250));
      }
    };

    refreshLiveView();
    return () => {
      controller.abort();
      setLiveViewUrl(null);
      setLiveViewStarting(false);
      stopTetherLiveView(bridgeUrl);
    };
  }, [cameraMode, config.tetherBridgeUrl]);

  useEffect(() => {
    if (!template || !templateCanvasRef.current) return;
    // Matches mirrorLiveView (not outputMirrored, decided later in
    // PreviewFoto) so this in-progress frame thumbnail doesn't look
    // flipped relative to the live camera feed sitting right next to it.
    renderTemplate(photoUrls, template, templateCanvasRef.current, [], {}, filter, templatePhotoMap, undefined, mirrorLiveView).catch((error) => {
      console.error("Preview frame live gagal", error);
    });
  }, [photoUrls, template, filter, templatePhotoMap, mirrorLiveView]);

  const playBeep = (n?: number) => {
    // A spoken digit replaces the beep.
    const digit = config.voiceGuide && n ? countdownClip(n, config.countdownSeconds) : null;
    if (digit) { say(digit); return; }
    if (!config.beepEnabled) return;
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = ctx.createOscillator();
    osc.frequency.value = 880;
    osc.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
  };

  const playShutter = () => {
    if (!config.beepEnabled) return;
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      // First click — mechanical shutter
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = "square";
      osc1.frequency.value = 180;
      gain1.gain.setValueAtTime(0.35, ctx.currentTime);
      gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.07);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(ctx.currentTime);
      osc1.stop(ctx.currentTime + 0.07);
      // Second pop — mirror bounce
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = "sine";
      osc2.frequency.value = 320;
      gain2.gain.setValueAtTime(0.15, ctx.currentTime + 0.06);
      gain2.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(ctx.currentTime + 0.06);
      osc2.stop(ctx.currentTime + 0.18);
    } catch (_) {/* silent fail if AudioContext unavailable */}
  };

  const capture = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !sessionId) return false;

    playShutter();
    setFlash(true);
    setTimeout(() => setFlash(false), 500);

    // Which camera takes THIS shot. "alternate": every second photo comes from angle 2; "dual": both cameras fire on every press.
    // If angle 2 is not ready (unplugged, bridge down) everything silently stays on the main camera.
    const angle2Usable = multiMode !== "off" && angle2ReadyRef.current && angle2 !== null;
    const takeAngle2Only = angle2Usable && multiMode === "alternate" && currentSlot % 2 === 1;
    const shootAngle2 = async (): Promise<Blob> => {
      if (!angle2) throw new Error("Tidak ada kamera sudut 2");
      if (angle2.kind === "tether") {
        const raw = await captureFromTether({ bridgeUrl: angle2.bridgeUrl ?? "", slotIndex: currentSlot, filter, orientation });
        return cropBlobCenter(raw, zoomRef.current);
      }
      const video = video2Ref.current;
      if (!video || !video.videoWidth) throw new Error("Kamera sudut 2 belum siap");
      return snapshotVideo(video, document.createElement("canvas"), FILTER_CSS[filter], zoomRef.current);
    };
    // Dual mode fires angle 2 at the same moment as the main camera; failures are swallowed so the main photo is never lost.
    const altPromise: Promise<Blob | null> | null = angle2Usable && multiMode === "dual"
      ? shootAngle2().catch((error) => { console.warn("Foto sudut 2 gagal, memakai kamera utama saja", error); return null; })
      : null;
    let blob: Blob | null = null;
    let shotBy: string | null = null;
    if (takeAngle2Only) {
      setCapturing(true);
      try {
        blob = await shootAngle2();
        shotBy = angle2Label;
      } catch (error) {
        console.warn("Foto sudut 2 gagal, memakai kamera utama", error);
        showCaptureNotice("Kamera sudut 2 gagal, foto diambil dari kamera utama.");
      } finally {
        setCapturing(false);
      }
    }
    if (!blob) {
    shotBy = angle2Usable ? mainCameraLabel : null;
    if (cameraMode === "tether") {
      setCapturing(true);
      try {
        // One bounded retry for the whole capture round-trip — the bridge
        // itself already retries the individual digiCamControl commands, but
        // this covers a stuck first shutter release without making the
        // customer press the button again themselves.
        try {
          blob = await captureFromTether({ bridgeUrl: config.tetherBridgeUrl, slotIndex: currentSlot, filter, orientation });
        } catch (firstError) {
          console.warn("Capture tether pertama gagal, mencoba sekali lagi", firstError);
          blob = await captureFromTether({ bridgeUrl: config.tetherBridgeUrl, slotIndex: currentSlot, filter, orientation });
        }
        // The camera shoots the whole frame; crop it to what the zoomed live view showed.
        blob = await cropBlobCenter(blob, zoomRef.current);
      } finally {
        setCapturing(false);
      }
    } else {
      const video = videoRef.current;
      if (!video) return false;
      const zoomNow = zoomRef.current;
      const cropW = Math.max(1, Math.round(video.videoWidth / zoomNow));
      const cropH = Math.max(1, Math.round(video.videoHeight / zoomNow));
      canvas.width = cropW;
      canvas.height = cropH;
      const ctx = canvas.getContext("2d")!;
      ctx.filter = FILTER_CSS[filter];
      ctx.drawImage(video, Math.round((video.videoWidth - cropW) / 2), Math.round((video.videoHeight - cropH) / 2), cropW, cropH, 0, 0, cropW, cropH);
      blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("Gagal membuat foto"))), "image/jpeg", 0.92)
      );
    }
    }
    const altBlob = altPromise ? await altPromise : null;

    // Local capture succeeded — show it and let the customer move on right
    // away. The server upload happens in the background: awaiting it here
    // used to freeze the shutter for however long that network round-trip
    // took (painful on slow venue wifi), even though nothing in the live
    // kiosk flow (strip preview, frame picker) actually needs the server
    // URL yet — only the QR share/gallery does, well after this point.
    const slotJustCaptured = currentSlot;
    const localUrl = URL.createObjectURL(blob);
    setPhotoAtSlot(slotJustCaptured, localUrl);
    // Angle bookkeeping for PreviewFoto (single-camera sessions leave these empty, as before).
    setPhotoAngle(slotJustCaptured, shotBy);
    setAltPhoto(slotJustCaptured, altBlob ? { url: URL.createObjectURL(altBlob), camera: angle2Label } : null);
    if (sessionRecRef.current) shotTimesRef.current[slotJustCaptured] = Math.round(performance.now() - sessionRecRef.current.startedAt);
    setCapturedSlot(slotJustCaptured);
    setTimeout(() => setCapturedSlot(null), 1600);
    setSyncingSlots((slots) => new Set(slots).add(slotJustCaptured));
    void (async () => {
      try {
        const remoteId = serverSessionId(sessionId);
        if (isBrowserOnline() && remoteId) {
          await api.uploadPhoto(remoteId, slotJustCaptured, blob);
        } else {
          // Offline (or the session itself is a client-only "offline-" id
          // with nothing to upload to yet) — queue it now rather than
          // silently dropping it. syncOfflineData() picks these up, in order,
          // once the session has a real server id.
          await addPendingPhoto(sessionId, slotJustCaptured, blob);
        }
      } catch (uploadError) {
        try {
          await addPendingPhoto(sessionId, slotJustCaptured, blob);
        } catch (queueError) {
          console.error("Gagal mengantrikan foto untuk sinkronisasi ulang", queueError);
        }
        console.warn("Upload foto ditunda untuk sinkronisasi", uploadError);
      } finally {
        setSyncingSlots((slots) => {
          if (!slots.has(slotJustCaptured)) return slots;
          const next = new Set(slots);
          next.delete(slotJustCaptured);
          return next;
        });
      }
    })();

    if (retakeTargetRef.current !== null) {
      // Retake done: go to the first still-empty slot if any (a partial session), otherwise stay put — shutter locks again.
      const urls = useKioskSession.getState().photoUrls;
      const firstEmpty = Array.from({ length: totalPhotos }).findIndex((_, i) => !urls[i]);
      if (firstEmpty >= 0) setCurrentSlot(firstEmpty);
      retakeTargetRef.current = null;
      setRetakeTarget(null);
      // The merged GIF/video was built from the old shot — rebuild it with the new one.
      combineTriggeredRef.current = false;
      setRetakeTick((tick) => tick + 1);
    } else if (currentSlot + 1 < totalPhotos) {
      setCurrentSlot(currentSlot + 1);
    }
    return true;
  };

  // --- Per-photo clips -----------------------------------------------------
  // Each shutter press also records a short (SLOT_CLIP_DURATION_MS) clip of
  // that exact moment, uploaded on its own as slotClipUrls[slot] — a "living
  // photo" per shot, not one long recording for the whole session. At the
  // end, combineSlotClips composites all of them into the template's frame
  // simultaneously (each in its own slot) for the single downloadable
  // video/GIF shown as the main result.
  const uploadSlotMediaResult = async (slotIndex: number, kind: "gif" | "video", blob: Blob) => {
    const remoteId = sessionId && serverSessionId(sessionId);
    if (!remoteId || !isBrowserOnline()) return;
    try {
      const result = await api.uploadSlotMedia(remoteId, slotIndex, kind, blob);
      const url = result?.slotClipUrls?.[slotIndex];
      if (url) setSlotClipUrl(slotIndex, url);
    } catch (error) {
      console.error(`Gagal upload klip slot ${slotIndex}`, error);
    }
  };

  // No frame baked in here on purpose — these are raw per-shot clips (like a
  // Live Photo), downloaded individually; the shared template frame only
  // gets composited once, in combineSlotClips, onto the merged output.
  const recordSlotGif = async (slotIndex: number, isTether: boolean, sourceWidth: number, sourceHeight: number, durationMs: number) => {
    const scale = Math.min(1, GIF_MAX_WIDTH / sourceWidth);
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    const frames: GifFrame[] = [];
    const captureFrame = (source: CanvasImageSource) => {
      ctx.drawImage(source, 0, 0, width, height);
      const { data } = ctx.getImageData(0, 0, width, height);
      frames.push({ data, width, height });
    };
    await new Promise<void>((resolve) => {
      const tick = isTether
        ? () => {
            const image = new Image();
            // Bridge is on a different port/origin — without this, getImageData
            // below throws a SecurityError on every frame (see the crossOrigin
            // note further down for the full story).
            image.crossOrigin = "anonymous";
            image.onload = () => captureFrame(image);
            image.src = `${liveViewUrl}${liveViewUrl!.includes("?") ? "&" : "?"}slot=${slotIndex}-${Date.now()}`;
          }
        : () => captureFrame(videoRef.current!);
      tick();
      const timer = window.setInterval(tick, SLOT_CLIP_GIF_FRAME_INTERVAL_MS);
      window.setTimeout(() => {
        window.clearInterval(timer);
        resolve();
      }, durationMs);
    });
    slotGifFramesRef.current[slotIndex] = frames;
    if (frames.length > 0) {
      await uploadSlotMediaResult(slotIndex, "gif", await encodeGifAsync(frames, SLOT_CLIP_GIF_FRAME_INTERVAL_MS));
    }
  };

  // Video: the reliable raw-stream path for webcam, crossOrigin-fixed canvas
  // capture for tether (root cause of the "110-byte empty .webm" bug —
  // confirmed live: the bridge's liveview.jpg is on a different origin, and
  // drawing it onto a canvas without the <img> opting into CORS mode taints
  // the canvas, so captureStream() silently produces no real frame data even
  // though the bridge already sends Access-Control-Allow-Origin).
  const recordSlotVideo = async (slotIndex: number, isTether: boolean, sourceWidth: number, sourceHeight: number, durationMs: number) => {
    if (typeof MediaRecorder === "undefined") return;
    if (sessionRecRef.current) return; // the whole-session recording is the video; no need to run a second HD encoder per shot
    let recordingStream: MediaStream | undefined = streamRef.current ?? undefined;
    let stopDrawing: (() => void) | undefined;
    if (!recordingStream && isTether) {
      const canvas = document.createElement("canvas");
      canvas.width = sourceWidth;
      canvas.height = sourceHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx || typeof canvas.captureStream !== "function") return;
      const draw = () => {
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        image.src = `${liveViewUrl}${liveViewUrl!.includes("?") ? "&" : "?"}slot=${slotIndex}-${Date.now()}`;
      };
      draw();
      const timer = window.setInterval(draw, 66);
      stopDrawing = () => window.clearInterval(timer);
      recordingStream = canvas.captureStream(15);
    }
    if (!recordingStream) return;
    const mimeType = pickVideoMime();
    const recorder = new MediaRecorder(recordingStream, { mimeType, videoBitsPerSecond: SLOT_VIDEO_BITRATE });
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    await new Promise<void>((resolve) => {
      recorder.onstop = () => {
        stopDrawing?.();
        const blob = new Blob(chunks, { type: mimeType });
        slotVideoBlobsRef.current[slotIndex] = blob;
        void uploadSlotMediaResult(slotIndex, "video", blob);
        resolve();
      };
      recorder.start();
      window.setTimeout(() => recorder.stop(), durationMs);
    });
  };

  // GIF and video recording used to be mutually exclusive here (a package
  // with BOTH enabled silently only ever got a GIF, since the old code
  // checked hasGif first and returned before ever reaching the video branch)
  // — confirmed live: enabling both on one package meant video was never
  // even attempted. Running both concurrently (not one-after-another) over
  // the same ~1.6s window means turning both on doesn't cost any extra
  // per-shot time — capture stays exactly as smooth as a single format.
  const captureSlotClip = async (slotIndex: number, durationMs: number) => {
    if (!selectedPackage?.hasVideo && !selectedPackage?.hasGif) return;
    if (sessionRecRef.current) return; // the session recording already covers GIF and video
    const isTether = cameraMode === "tether";
    if (isTether && !liveViewUrl) return;
    if (!isTether && !videoRef.current) return;

    slotClipMsRef.current[slotIndex] = durationMs;
    const sourceWidth = isTether ? 960 : (videoRef.current!.videoWidth || 960);
    const sourceHeight = isTether ? 640 : (videoRef.current!.videoHeight || 640);

    const tasks: Promise<void>[] = [];
    if (selectedPackage.hasGif) {
      tasks.push(recordSlotGif(slotIndex, isTether, sourceWidth, sourceHeight, durationMs).catch((error) => console.error(`Gagal rekam GIF slot ${slotIndex}`, error)));
    }
    if (selectedPackage.hasVideo) {
      tasks.push(recordSlotVideo(slotIndex, isTether, sourceWidth, sourceHeight, durationMs).catch((error) => console.error(`Gagal rekam video slot ${slotIndex}`, error)));
    }
    await Promise.all(tasks);
  };

  // --- Session recording → video & GIF with every slot moving at once --------------------------------------------------
  // While the session runs, the live view is recorded in one continuous take (downscaled, unframed) and the moment each
  // photo is taken is noted. When the session ends, composeSimultaneous() cuts that take into one segment per photo
  // (from just after the previous shot up to this shot, at most SEGMENT_MAX_MS) and plays ALL segments at the same time,
  // each inside its own slot of the frame — the same frame the photos use. That one pass is recorded as the video and
  // sampled as the GIF, so the kiosk result, the customer's page and the admin list all show the identical output.
  const startSessionRecording = () => {
    if (sessionRecRef.current || typeof MediaRecorder === "undefined" || (!selectedPackage?.hasVideo && !selectedPackage?.hasGif)) return;
    if (skipCombineRef.current || retakeTargetRef.current !== null) return;
    if (typeof HTMLCanvasElement.prototype.captureStream !== "function") return;
    // No frame means nothing to compose into: the whole take of the live view IS the video (HD, mirrored/filtered like the screen).
    const wholeTake = !template?.slots?.length;
    if (wholeTake && !selectedPackage?.hasVideo) return;
    const isTether = cameraMode === "tether";
    if (isTether && !liveViewUrl) return;
    const cleanups: (() => void)[] = [];
    const stopDrawing = () => { while (cleanups.length) cleanups.pop()!(); };

    let tetherFrame: HTMLImageElement | null = null; // latest live-view frame for tether cameras (crossOrigin keeps the canvas readable)
    if (isTether && liveViewUrl) {
      let busy = false;
      const poll = () => {
        if (busy) return;
        busy = true;
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => { tetherFrame = image; busy = false; };
        image.onerror = () => { busy = false; };
        image.src = `${liveViewUrl}${liveViewUrl.includes("?") ? "&" : "?"}rec=${Date.now()}`;
      };
      poll();
      const timer = window.setInterval(poll, 66);
      cleanups.push(() => window.clearInterval(timer));
    }
    const source = (): CanvasImageSource | null => (isTether ? tetherFrame : videoRef.current && videoRef.current.videoWidth ? videoRef.current : null);

    const aspect = liveAspect && liveAspect > 0.3 && liveAspect < 3.5 ? liveAspect : 16 / 9;
    const rawW = wholeTake ? WHOLE_TAKE_WIDTH : RAW_RECORD_WIDTH;
    const rawH = Math.max(2, Math.round(rawW / aspect) & ~1);
    const canvas = document.createElement("canvas");
    canvas.width = rawW;
    canvas.height = rawH;
    const ctx = canvas.getContext("2d");
    if (!ctx) { stopDrawing(); return; }
    const timer = window.setInterval(() => {
      const frame = source();
      if (!frame) return;
      if (wholeTake) {
        const live = useKioskSession.getState();
        ctx.save();
        ctx.filter = FILTER_CSS[live.filter] ?? "none";
        if (live.mirrorLiveView) { ctx.translate(rawW, 0); ctx.scale(-1, 1); }
        ctx.drawImage(frame, 0, 0, rawW, rawH);
        ctx.restore();
      } else ctx.drawImage(frame, 0, 0, rawW, rawH);
    }, 33);
    cleanups.push(() => window.clearInterval(timer));

    try {
      const mimeType = pickVideoMime();
      const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType, videoBitsPerSecond: wholeTake ? SESSION_VIDEO_BITRATE : RAW_RECORD_BITRATE });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
      const done = new Promise<Blob | null>((resolve) => {
        recorder.onstop = () => { stopDrawing(); resolve(chunks.length > 0 ? new Blob(chunks, { type: mimeType }) : null); };
        recorder.onerror = () => { stopDrawing(); resolve(null); };
      });
      shotTimesRef.current = [];
      pressTimesRef.current = [];
      recorder.start(500);
      sessionRecRef.current = { recorder, chunks, mimeType, stopDrawing, done, startedAt: performance.now() };
    } catch (error) {
      stopDrawing();
      console.error("Gagal memulai rekaman sesi", error);
    }
  };
  const stopSessionRecording = async (): Promise<Blob | null> => {
    const rec = sessionRecRef.current;
    if (!rec) return null;
    sessionRecRef.current = null;
    await new Promise((resolve) => window.setTimeout(resolve, SEGMENT_TAIL_MS + 300)); // the last shot's tail is part of its segment
    if (rec.recorder.state !== "inactive") rec.recorder.stop();
    return rec.done;
  };

  /** Plays every photo's segment of the session recording at once inside the frame; returns the video and GIF frames of that pass. */
  const composeSimultaneous = async (raw: Blob, wantGif: boolean): Promise<{ video: Blob | null; gifFrames: GifFrame[]; gifDelayMs?: number }> => {
    const tpl = template;
    if (!tpl?.slots?.length) return { video: null, gifFrames: [] };
    const state = useKioskSession.getState();
    const shots = shotTimesRef.current;
    const url = URL.createObjectURL(raw);
    const videos: HTMLVideoElement[] = [];
    try {
      const frameImage = await loadFrameImage(tpl).catch(() => null);
      const photoImages = new Map<number, HTMLImageElement>();
      await Promise.all(state.photoUrls.map(async (photoUrl, index) => { if (photoUrl) { const image = await loadImage(photoUrl).catch(() => null); if (image) photoImages.set(index, image); } }));

      // Segment per template slot: from the moment its shot was triggered until a moment after the picture.
      const segments = tpl.slots.map((_, slotIndex) => {
        const shot = state.templatePhotoMap[slotIndex] ?? slotIndex;
        const end = shots[shot];
        if (typeof end !== "number") return null;
        const pressed = pressTimesRef.current[shot];
        const start = Math.max(0, end - SEGMENT_MAX_MS, typeof pressed === "number" && pressed < end ? pressed : end - 3_000);
        return { shot, start, end: end + SEGMENT_TAIL_MS };
      });
      const longest = Math.max(0, ...segments.map((seg) => (seg ? seg.end - seg.start : 0)));
      if (longest <= 0) return { video: null, gifFrames: [] };

      // One <video> per segment, all on the same recording, each parked at its own start.
      const players = await Promise.all(segments.map(async (seg) => {
        if (!seg) return null;
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.preload = "auto";
        video.src = url;
        await new Promise<void>((resolve) => { video.onloadedmetadata = () => resolve(); video.onerror = () => resolve(); });
        video.currentTime = seg.start / 1000;
        await new Promise<void>((resolve) => { video.onseeked = () => resolve(); window.setTimeout(resolve, 1500); });
        videos.push(video);
        return video;
      }));

      const outW = Math.max(2, Math.min(720, tpl.canvasWidth) & ~1);
      const outH = Math.max(2, Math.round((outW * tpl.canvasHeight) / tpl.canvasWidth) & ~1);
      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");
      if (!ctx) return { video: null, gifFrames: [] };
      const cover = (src: CanvasImageSource, sw: number, sh: number, x: number, y: number, w: number, h: number) => {
        if (!sw || !sh) return;
        const scale = Math.max(w / sw, h / sh);
        const cw = w / scale, ch = h / scale;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        if (state.mirrorLiveView) { ctx.translate(x + w, y); ctx.scale(-1, 1); ctx.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, w, h); }
        else ctx.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, x, y, w, h);
        ctx.restore();
      };
      const draw = () => {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, outW, outH);
        ctx.filter = FILTER_CSS[state.filter] ?? "none";
        tpl.slots.forEach((slot, i) => {
          const x = slot.x * outW, y = slot.y * outH, w = slot.w * outW, h = slot.h * outH;
          const seg = segments[i];
          const video = players[i];
          if (seg && video && video.videoWidth) {
            if (!video.paused && video.currentTime * 1000 >= seg.end) video.pause(); // freeze on the shot moment
            cover(video, video.videoWidth, video.videoHeight, x, y, w, h);
          } else {
            const photo = photoImages.get(segments[i]?.shot ?? state.templatePhotoMap[i] ?? i);
            if (photo) cover(photo, photo.naturalWidth, photo.naturalHeight, x, y, w, h);
          }
        });
        ctx.filter = "none";
        if (frameImage) ctx.drawImage(frameImage, 0, 0, outW, outH);
      };

      // GIF samples: smaller canvas, ~6 fps
      const gifW = Math.min(GIF_MAX_WIDTH, outW);
      const gifH = Math.max(2, Math.round((gifW * outH) / outW));
      const small = wantGif ? document.createElement("canvas") : null;
      if (small) { small.width = gifW; small.height = gifH; }
      const smallCtx = small?.getContext("2d", { willReadFrequently: true }) ?? null;
      const gifFrames: GifFrame[] = [];

      const mimeType = pickVideoMime();
      const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType, videoBitsPerSecond: SESSION_VIDEO_BITRATE });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
      const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); recorder.onerror = () => resolve(); });

      draw();
      recorder.start(500);
      const play = () => Promise.all(players.map((video) => video?.play().catch(() => undefined)));
      const rewind = () => players.forEach((video, i) => { const seg = segments[i]; if (video && seg) { video.pause(); video.currentTime = seg.start / 1000; } });
      const loopMs = longest + 300; // shorter segments rest on their picture until everyone starts over
      const loops = longest >= VIDEO_MIN_MS ? 1 : 2;
      const gifDelayMs = Math.max(GIF_FRAME_DELAY_MS, Math.ceil(loopMs / GIF_MAX_FRAMES));
      await play();
      const startedAt = performance.now();
      let lastGif = -gifDelayMs;
      let loop = 0;
      await new Promise<void>((resolve) => {
        const timer = window.setInterval(() => {
          const elapsed = performance.now() - startedAt;
          if (loop + 1 < loops && elapsed >= (loop + 1) * loopMs) {
            loop += 1;
            rewind();
            void play();
          }
          draw();
          // The GIF repeats by itself, so one pass is enough for it.
          if (smallCtx && small && loop === 0 && elapsed - lastGif >= gifDelayMs) {
            lastGif = elapsed;
            smallCtx.drawImage(canvas, 0, 0, gifW, gifH);
            gifFrames.push({ data: smallCtx.getImageData(0, 0, gifW, gifH).data, width: gifW, height: gifH });
          }
          if (elapsed >= loops * loopMs || elapsed > COMPOSE_HARD_LIMIT_MS) { window.clearInterval(timer); resolve(); }
        }, 33);
      });
      recorder.stop();
      await stopped;
      return { video: chunks.length > 0 ? new Blob(chunks, { type: mimeType }) : null, gifFrames, gifDelayMs };
    } finally {
      videos.forEach((video) => { video.pause(); video.removeAttribute("src"); video.load(); });
      URL.revokeObjectURL(url);
    }
  };
  useEffect(() => () => {
    const rec = sessionRecRef.current;
    sessionRecRef.current = null;
    if (rec && rec.recorder.state !== "inactive") { try { rec.recorder.stop(); } catch { /* already stopped */ } }
    rec?.stopDrawing?.();
  }, []);

  // --- Combined "living template" output -----------------------------------
  // Once every slot has its clip, composite them all into the shared frame
  // at once (each clip looping in its own slot) for the one downloadable
  // video/GIF shown as the main result — the same frame image the still
  // photos get, but every window in it is moving instead of one.
  const combineSlotClips = async () => {
    if (!selectedPackage?.hasVideo && !selectedPackage?.hasGif) return;
    if (!sessionId) return;
    const frameSlots = template?.slots ?? [];
    // Runs in the background: the customer carries on to the edit/result screens while this finishes, so every write back to
    // the session store checks the session is still the one that started the work (a new customer may have begun since).
    const pipelineSession = sessionId;
    const stillCurrent = () => useKioskSession.getState().sessionId === pipelineSession;
    let producedMedia = false;
    useKioskSession.getState().setMediaPipeline("working");
    setMediaUploading(true);
    try {
      setSavingStage("Menyelesaikan rekaman…");
      // The last clip is still recording (it runs through the shot + a short tail) — let every clip finish first.
      await Promise.all(pendingClipsRef.current);
      const rawSession = await stopSessionRecording();
      let sessionVideoBlob: Blob | null = null;
      let sessionGifBlob: Blob | null = null;
      let composeProblem = rawSession && rawSession.size > 0 ? "" : frameSlots.length ? "rekaman live view kosong" : "sesi tanpa frame";
      if (rawSession && rawSession.size > 0 && !frameSlots.length) {
        // No frame: the whole live-view take is already the finished video.
        if (selectedPackage.hasVideo) sessionVideoBlob = rawSession;
      } else if (rawSession && rawSession.size > 0) {
        setSavingStage("Menyusun video ke dalam frame…");
        await yieldToUi();
        try {
          const composed = await composeSimultaneous(rawSession, Boolean(selectedPackage.hasGif));
          if (selectedPackage.hasVideo) sessionVideoBlob = composed.video && composed.video.size > 0 ? composed.video : rawSession;
          if (selectedPackage.hasGif && composed.gifFrames.length > 1) {
            setSavingStage("Membuat GIF…");
            await yieldToUi();
            sessionGifBlob = await encodeGifAsync(composed.gifFrames, composed.gifDelayMs ?? GIF_FRAME_DELAY_MS).catch((error) => { console.error("Gagal membuat GIF sesi", error); return null; });
          }
        } catch (error) {
          composeProblem = `gagal menyusun: ${error instanceof Error ? error.message : String(error)}`;
          // Composing failed but the live-view take exists: better a plain video of the session than a slideshow of stills.
          if (selectedPackage.hasVideo && !sessionVideoBlob) sessionVideoBlob = rawSession;
          console.error("Gagal menyusun video sesi", error);
        }
      }
      await yieldToUi();
      setSavingStage("Menyiapkan frame…");
      const style = template && frameSlots.length
        ? await prepareClipFrameStyle({ template, accentColor: config.accentColor, stripLayout: config.stripLayout, stripTemplate: config.stripTemplate }).catch(() => null)
        : null;
      // templatePhotoMap already answers "which captured photo goes in
      // template slot i" for the still-photo render — the same mapping is
      // exactly what a slot's clip should follow too.
      const sourceSlotFor = (templateSlotIndex: number) => templatePhotoMap[templateSlotIndex] ?? templateSlotIndex;

      // GIF and video used to be built as one shared `blob` behind an
      // if/else-if (hasGif always won when both were enabled — confirmed
      // live: a package with both on silently only ever produced a GIF, the
      // video branch was unreachable). Two independent blobs, each under its
      // own try/catch, so enabling both actually produces both, and one
      // failing doesn't take the other down with it.
      let gifBlob: Blob | null = sessionGifBlob;
      if (selectedPackage.hasGif && !gifBlob && style?.frameImage) {
        try {
          const { width, height } = pickClipCanvasSize(1, 1, style, GIF_MAX_WIDTH);
          const slotFrames = frameSlots.map((_, i) => slotGifFramesRef.current[sourceSlotFor(i)] ?? null);
          const maxLen = Math.max(0, ...slotFrames.map((frames) => frames?.length ?? 0));
          // Only a COMPLETE collage is worth uploading: a partial one (some slots without footage) would replace a good GIF on the server.
          if (maxLen > 0 && slotFrames.every((frames) => frames && frames.length > 0)) {
            setSavingStage("Membuat GIF…");
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d")!;
            const combined: GifFrame[] = [];
            for (let t = 0; t < maxLen; t++) {
              ctx.fillStyle = "#ffffff";
              ctx.fillRect(0, 0, width, height);
              frameSlots.forEach((slot, i) => {
                const frames = slotFrames[i];
                if (!frames || frames.length === 0) return;
                const frame = frames[t % frames.length];
                const frameCanvas = document.createElement("canvas");
                frameCanvas.width = frame.width;
                frameCanvas.height = frame.height;
                frameCanvas.getContext("2d")!.putImageData(new ImageData(frame.data as unknown as Uint8ClampedArray<ArrayBuffer>, frame.width, frame.height), 0, 0);
                const dx = slot.x * width, dy = slot.y * height, dw = slot.w * width, dh = slot.h * height;
                const coverScale = Math.max(dw / frame.width, dh / frame.height);
                const sw = dw / coverScale, sh = dh / coverScale;
                ctx.drawImage(frameCanvas, (frame.width - sw) / 2, (frame.height - sh) / 2, sw, sh, dx, dy, dw, dh);
              });
              ctx.drawImage(style.frameImage!, 0, 0, width, height);
              const { data } = ctx.getImageData(0, 0, width, height);
              combined.push({ data, width, height });
              await yieldToUi();
            }
            gifBlob = await encodeGifAsync(combined, SLOT_CLIP_GIF_FRAME_INTERVAL_MS);
          }
        } catch (error) {
          console.error("Gagal membuat GIF gabungan", error);
        }
      }

      let videoBlob: Blob | null = sessionVideoBlob && sessionVideoBlob.size > 0 ? sessionVideoBlob : null;
      // No whole-session recording (e.g. recorder unsupported): fall back to the framed collage of the per-shot clips.
      if (!videoBlob && selectedPackage.hasVideo && typeof MediaRecorder !== "undefined" && style?.frameImage) {
        try {
          const { width, height } = pickClipCanvasSize(1, 1, style, 720);
          setSavingStage("Membuat video…");
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d")!;
          if (typeof canvas.captureStream === "function") {
            const videos = await Promise.all(frameSlots.map(async (_, i) => {
              const clipBlob = slotVideoBlobsRef.current[sourceSlotFor(i)];
              if (!clipBlob) return null;
              const video = document.createElement("video");
              video.src = URL.createObjectURL(clipBlob);
              video.muted = true;
              video.loop = true;
              video.playsInline = true;
              await new Promise<void>((resolve) => {
                video.onloadeddata = () => resolve();
                video.onerror = () => resolve();
              });
              await video.play().catch(() => undefined);
              return video;
            }));

            if (videos.every(Boolean)) {
              const drawTick = () => {
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, width, height);
                frameSlots.forEach((slot, i) => {
                  const video = videos[i];
                  if (!video) return;
                  const dx = slot.x * width, dy = slot.y * height, dw = slot.w * width, dh = slot.h * height;
                  const vw = video.videoWidth || 1, vh = video.videoHeight || 1;
                  const coverScale = Math.max(dw / vw, dh / vh);
                  const sw = dw / coverScale, sh = dh / coverScale;
                  ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, dx, dy, dw, dh);
                });
                ctx.drawImage(style.frameImage!, 0, 0, width, height);
              };
              drawTick();
              const drawTimer = window.setInterval(drawTick, 66);

              const stream = canvas.captureStream(15);
              const mimeType = pickVideoMime();
              const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: SLOT_VIDEO_BITRATE });
              const chunks: Blob[] = [];
              recorder.ondataavailable = (event) => {
                if (event.data.size > 0) chunks.push(event.data);
              };
              videoBlob = await new Promise<Blob>((resolve) => {
                recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
                recorder.start();
                window.setTimeout(() => recorder.stop(), Math.max(VIDEO_MIN_MS, SLOT_CLIP_FALLBACK_MS, ...slotClipMsRef.current.filter(Boolean)) + 300);
              });
              window.clearInterval(drawTimer);
            }
            videos.forEach((video) => {
              if (!video) return;
              video.pause();
              URL.revokeObjectURL(video.src);
            });
          }
        } catch (error) {
          console.error("Gagal membuat video gabungan", error);
        }
      }

      // Still nothing for a format the package sells: build it from the photos, so the customer never gets "gagal".
      const needGif = Boolean(selectedPackage.hasGif) && !gifBlob;
      const needVideo = Boolean(selectedPackage.hasVideo) && !videoBlob;
      if (needGif || needVideo) {
        // console.error reaches the server's kiosk error log, so the reason is visible without the booth's console.
        console.error(`GIF/video sesi dibuat dari foto (cadangan): ${composeProblem || "rekaman tidak menghasilkan berkas"}; frame=${frameSlots.length} shot=${shotTimesRef.current.filter((t) => typeof t === "number").length}`);
        setSavingStage("Membuat GIF dari foto…");
        try {
          const state = useKioskSession.getState();
          const stills = await buildStillMedia({
            photos: state.photoUrls, template: frameSlots.length ? template : undefined, filter: state.filter, filterCss: FILTER_CSS[state.filter] ?? "none", mirror: state.mirrorLiveView,
            wantGif: needGif, videoMime: needVideo && typeof MediaRecorder !== "undefined" ? pickVideoMime() : null, videoBitrate: SESSION_VIDEO_BITRATE,
          });
          if (needGif && stills.gifFrames.length > 0) gifBlob = await encodeGifAsync(stills.gifFrames, STILL_FRAME_MS);
          if (needVideo && stills.video) videoBlob = stills.video;
        } catch (error) {
          console.error("Gagal membuat GIF/video dari foto", error);
        }
      }

      if (!gifBlob && !videoBlob) return;
      setSavingStage("Menyimpan hasil…");
      // Keep a local copy as the preview source if the upload can't happen or fails, so the result screen is never
      // blank. The "#clip.gif" / "#clip.video" fragment tells Hasil.tsx which kind it is (blob: URLs have no extension).
      const localGifUrl = gifBlob ? `${URL.createObjectURL(gifBlob)}#clip.gif` : null;
      const localVideoUrl = videoBlob ? `${URL.createObjectURL(videoBlob)}#clip.video` : null;
      // The result screen plays the local files straight away; it never waits for the upload (which only matters for the
      // share link and the admin list and runs in parallel below).
      producedMedia = true;
      if (stillCurrent()) {
        if (localGifUrl) setMediaUrl(localGifUrl, "gif");
        if (localVideoUrl) setMediaUrl(localVideoUrl, "video");
      }
      const remoteId = serverSessionId(sessionId);
      if (isBrowserOnline() && remoteId) {
        await Promise.all([
          gifBlob ? api.uploadMedia(remoteId, "gif", gifBlob).catch((error) => console.error("Gagal upload GIF gabungan", error)) : null,
          videoBlob ? api.uploadMedia(remoteId, "video", videoBlob).catch((error) => console.error("Gagal upload video gabungan", error)) : null,
        ]);
      }
    } catch (error) {
      console.error("Gagal menggabungkan klip semua slot", error);
      showCaptureNotice("Gagal membuat video/GIF gabungan, tapi foto & klip per-foto tetap tersimpan.");
    } finally {
      setMediaUploading(false);
      setSavingStage(null);
      if (stillCurrent()) useKioskSession.getState().setMediaPipeline(producedMedia ? "done" : "failed");
    }
  };

  const combineTriggeredRef = useRef(false);
  useEffect(() => {
    if (combineTriggeredRef.current || skipCombineRef.current || retakeTarget !== null) return;
    if (!selectedPackage?.hasVideo && !selectedPackage?.hasGif) return;
    if (!(sessionComplete || (eventTimerEnabled && remainingSeconds <= 0))) return;
    combineTriggeredRef.current = true;
    void combineSlotClips();
  }, [sessionComplete, eventTimerEnabled, remainingSeconds, selectedPackage?.hasVideo, selectedPackage?.hasGif, retakeTarget, retakeTick]);

  const startCountdown = () => {
    setModeChosen(true);
    if (!previewReady || countdown !== null || (eventTimerEnabled && remainingSeconds <= 0) || (sessionComplete && retakeTargetRef.current === null) || captureLockRef.current) return;
    captureLockRef.current = true;
    setCaptureNotice(null);
    startSessionRecording();
    // "Ready?" / "Foto selanjutnya!" finishes before the countdown starts.
    const line = retakeTargetRef.current !== null || capturedCount === 0 ? "ready" : capturedCount >= totalPhotos - 1 ? "terakhir" : "selanjutnya";
    const spoken = config.voiceGuide ? say(line) : 0;
    const countIn = () => {
    if (sessionRecRef.current) pressTimesRef.current[currentSlot] = Math.round(performance.now() - sessionRecRef.current.startedAt);
    if (cameraMode === "tether") {
      setFocusing(true);
      focusTetherCamera(config.tetherBridgeUrl)
        .catch((error) => showCaptureNotice(error instanceof Error ? error.message : "Autofocus kamera gagal."))
        .finally(() => setFocusing(false));
    }
    // Live-Photo style (see the CLIP_* constants): recording runs from this trigger through the shot and a little after.
    const countdownMs = config.countdownSeconds * 1000;
    const clipSlot = currentSlot;
    const startDelay = Math.max(0, countdownMs - CLIP_MAX_PRE_MS);
    const clipDuration = countdownMs - startDelay + CLIP_TAIL_MS;
    window.setTimeout(() => {
      pendingClipsRef.current.push(captureSlotClip(clipSlot, clipDuration).catch((error) => console.error(`Gagal merekam klip slot ${clipSlot}`, error)));
    }, startDelay);

    let n = config.countdownSeconds;
    setCountdown(n);
    playBeep(n);
    const interval = setInterval(() => {
      n -= 1;
      if (n <= 0) {
        clearInterval(interval);
        setCountdown(null);
        capture().catch((error) => {
          showCaptureNotice(error instanceof Error ? error.message : "Gagal mengambil foto dari kamera.");
        }).finally(() => {
          captureLockRef.current = false;
        });
      } else {
        setCountdown(n);
        playBeep(n);
      }
    }, 1000);
    };
    if (spoken > 0) window.setTimeout(countIn, Math.min(spoken + 150, 3000));
    else countIn();
  };

  // A photo was picked to be taken again ("Ganti" here, or "Ulangi foto" on the edit screen): acknowledge it.
  useEffect(() => {
    if (!config.voiceGuide || retakeTarget === null || isEditMode) return;
    say("ulang");
  }, [retakeTarget, config.voiceGuide, isEditMode]);

  // Every photo taken: say so once.
  useEffect(() => {
    if (!config.voiceGuide || !sessionComplete || isEditMode) return;
    const timer = window.setTimeout(() => say("lengkap"), 700);
    return () => window.clearTimeout(timer);
  }, [sessionComplete, config.voiceGuide, isEditMode]);

  // Auto-capture: fires startCountdown itself after a short pause instead of
  // waiting for a shutter tap, for every shot including the first — camera
  // ready + nothing already in progress is enough to (re)schedule it. Guarded
  // by captureLockRef (inside startCountdown) against the brief async window
  // right after a countdown ends where countdown is already null but the
  // previous capture() hasn't resolved yet, so this never double-fires.
  useEffect(() => {
    if (!autoMode || isEditMode || !modeChosen) return;
    if (!previewReady || (sessionComplete && retakeTarget === null) || countdown !== null || finishingEarly) return;
    const timer = window.setTimeout(() => startCountdown(), 2500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoMode, isEditMode, modeChosen, previewReady, sessionComplete, countdown, finishingEarly, currentSlot, retakeTarget]);

  const retake = (slot: number) => {
    if (countdown !== null || capturing || captureLockRef.current) return;
    if (mediaUploading) {
      showCaptureNotice("Tunggu sebentar, GIF/video sesi sedang disimpan.");
      return;
    }
    if (eventTimerEnabled && remainingSeconds <= 0) return;
    retakeTargetRef.current = slot;
    setSlotPopupDismissed(false);
    setRetakeTarget(slot);
    setCurrentSlot(slot);
  };

  const cancelRetake = () => {
    const urls = useKioskSession.getState().photoUrls;
    const firstEmpty = Array.from({ length: totalPhotos }).findIndex((_, i) => !urls[i]);
    setCurrentSlot(firstEmpty >= 0 ? firstEmpty : Math.max(0, totalPhotos - 1));
    retakeTargetRef.current = null;
    setRetakeTarget(null);
  };

  const finishEarly = async () => {
    if (finishingEarly || countdown !== null || capturing) return;
    setFinishingEarly(true);
    // Bypassing the natural sessionComplete/timer-expiry path (that's what
    // this button is for), so the combine effect below never fires on its
    // own here — trigger it directly, same guard ref so it can't also fire
    // twice if sessionComplete somehow flips true around the same time.
    if (!combineTriggeredRef.current) {
      combineTriggeredRef.current = true;
      void combineSlotClips(); // builds in the background; the customer does not wait for it
    }
    navigate(getNextRoute("capture", config.kioskFlow));
  };

  // --- Style-aware pieces (see components/kiosk/CaptureUI.tsx) ---------------------------------------------------
  const styleId = resolveKioskStyle(config);
  const fullscreen = resolveCaptureLayout(config) === "fullscreen";
  const slotsRemaining = Math.max(0, totalPhotos - capturedCount);
  const slotPopupKind: "frame" | "complete" | null = retakeTarget !== null ? null : sessionComplete ? "complete" : canFinishEarly ? "frame" : null;
  const showSlotPopup = slotPopupKind !== null && !slotPopupDismissed && countdown === null && !capturing && !(eventTimerEnabled && remainingSeconds <= 0);
  const goToResult = () => navigate(getNextRoute("capture", config.kioskFlow));
  const savingLabel = selectedPackage?.hasGif && selectedPackage?.hasVideo ? "Menyimpan GIF & video…" : selectedPackage?.hasGif ? "Menyimpan GIF…" : "Menyimpan video…";
  const shutterDisabled = !previewReady || countdown !== null || (sessionComplete && retakeTarget === null);

  // The live picture and everything that lives ON it (loading, errors, flash). `fit` = how the picture fills the box.
  const liveTransform = zoom === 1 && !mirrorLiveView ? undefined : `scale(${mirrorLiveView ? -zoom : zoom}, ${zoom})`;
  const liveSurface = (fit: "cover" | "contain") => (
    <>
      {!previewReady && !cameraError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/80">
          <div className="h-10 w-10 rounded-full border-2 border-white/20 border-t-accent animate-spin" />
          <span className="mt-4 text-sm text-white/70">{liveViewStarting ? "Menyalakan live view kamera..." : "Menyiapkan kamera..."}</span>
        </div>
      )}
      {cameraError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center px-6 text-center" style={{ backgroundColor: "var(--kiosk-background)" }}>
          <span className="flex h-16 w-16 items-center justify-center rounded-3xl bg-red-400/10 text-3xl">!</span>
          <p className="mt-4 font-display text-xl font-semibold">Kamera belum tersedia</p>
          <p className="mt-2 max-w-sm text-sm leading-6 text-fg/50">{cameraError}</p>
          <p className="mt-4 rounded-xl border border-fg/10 bg-fg/5 px-4 py-2 text-xs text-fg/40">
            {cameraMode === "tether"
              ? "Pastikan digiCamControl berjalan dan kamera Canon terhubung lewat USB — layar ini akan tertutup otomatis begitu terdeteksi lagi."
              : "Izinkan akses kamera pada browser, lalu muat ulang halaman."}
          </p>
        </div>
      )}
      {cameraMode === "tether" ? (
        <div className="relative h-full w-full overflow-hidden bg-black">
          <img
            src={liveViewUrl ?? undefined}
            alt="Live view kamera Canon"
            className={`h-full w-full ${fit === "cover" ? "object-cover" : "object-contain"}`}
            style={{ transform: liveTransform, transition: "transform 0.2s ease-out" }}
            onLoad={(event) => {
              reportLiveAspect(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight);
            }}
          />
          {liveViewLost && !cameraError && (
            // A small note over the last picture, never a dark screen over the customer.
            <div className="pointer-events-none absolute left-1/2 top-3 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/65 px-4 py-1.5 text-xs text-white/90">
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/25 border-t-amber-300" />
              Menunggu gambar kamera…
            </div>
          )}
        </div>
      ) : (
        <video
          // The element is new whenever the screen switches layout (a design published or switched off): give it the stream again.
          ref={(element) => {
            videoRef.current = element;
            if (element && streamRef.current && element.srcObject !== streamRef.current) element.srcObject = streamRef.current;
          }}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={(event) => reportLiveAspect(event.currentTarget.videoWidth, event.currentTarget.videoHeight)}
          className="h-full w-full object-cover"
          style={{ filter: FILTER_CSS[filter], transform: liveTransform, transition: "transform 0.2s ease-out" }}
        />
      )}
      {angle2 && multiMode !== "off" && (
        <>
          {/* The second camera's picture: full size while it is the one on screen; otherwise parked invisibly so "Sudut 2" photos can still be read from it. */}
          {angle2.kind === "webcam" ? (
            <video
              ref={(el) => { video2Ref.current = el; if (el && stream2Ref.current && el.srcObject !== stream2Ref.current) el.srcObject = stream2Ref.current; }}
              autoPlay playsInline muted
              className={viewingAngle2 ? "pointer-events-none absolute inset-0 z-[5] h-full w-full object-cover" : "pointer-events-none absolute left-0 top-0 h-px w-px opacity-0"}
              style={{ transform: viewingAngle2 ? liveTransform : undefined, filter: viewingAngle2 ? FILTER_CSS[filter] : undefined }}
            />
          ) : viewingAngle2 && angle2LiveUrl ? (
            <img src={angle2LiveUrl} alt={`Live view ${angle2Label}`} className={`pointer-events-none absolute inset-0 z-[5] h-full w-full bg-black ${fit === "cover" ? "object-cover" : "object-contain"}`} style={{ transform: liveTransform }} />
          ) : null}
          <div className="pointer-events-auto absolute left-3 top-3 z-30 flex items-center gap-1 rounded-full border border-white/25 bg-black/55 p-1 text-white shadow-lg backdrop-blur-md tablet:left-4 tablet:top-4">
            {([["main", mainCameraLabel, true], ["angle2", angle2Label, angle2Ready]] as const).map(([key, label, ready]) => {
              const active = key === "main" ? !viewingAngle2 : viewingAngle2;
              const shoots = multiMode === "alternate" ? (currentSlot % 2 === 1) === (key === "angle2") && (key === "main" || angle2Ready) : multiMode === "dual" && ready;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={!ready}
                  onClick={() => setViewAngle(key)}
                  aria-pressed={active}
                  className={`flex items-center gap-2 rounded-full px-3.5 py-2 text-xs font-bold transition tablet:px-5 tablet:py-3 tablet:text-base ${active ? "bg-white text-neutral-900" : "text-white/80 hover:bg-white/15"} ${ready ? "" : "opacity-40"}`}
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4 tablet:h-5 tablet:w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" /></svg>
                  <span className="max-w-[9rem] truncate">{label}{!ready ? " · tidak siap" : ""}</span>
                  {shoots && <span className={`rounded-full px-2 py-0.5 text-[0.6rem] font-bold uppercase tracking-wide tablet:text-xs ${active ? "bg-neutral-900 text-white" : "bg-white/25 text-white"}`}>foto ini</span>}
                </button>
              );
            })}
          </div>
        </>
      )}
      {flash && <div className="pointer-events-none absolute inset-0 z-40 animate-flash bg-white" />}
      <CountdownOverlay value={countdown} total={config.countdownSeconds} styleId={styleId} />
      {capturing && (
        <div className="pointer-events-none absolute inset-x-0 bottom-32 z-30 flex justify-center">
          <div className="flex items-center gap-2 rounded-full border border-white/20 bg-black/60 px-4 py-2 text-xs text-white/85 backdrop-blur-sm">
            <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
            Mengambil foto dari kamera...
          </div>
        </div>
      )}
    </>
  );

  const zoomLocked = countdown !== null || capturing;
  const zoomControl = (
    <div className="flex items-center gap-0.5 rounded-full border border-white/25 bg-black/40 p-1 text-white backdrop-blur-md" role="group" aria-label="Zoom kamera">
      <button type="button" onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))} disabled={zoomLocked || zoom <= ZOOM_MIN} aria-label="Zoom out" className="flex h-8 w-8 items-center justify-center rounded-full text-lg font-semibold leading-none transition hover:bg-white/15 disabled:opacity-35 tablet:h-11 tablet:w-11 tablet:text-2xl">−</button>
      <button type="button" onClick={() => setZoom(1)} disabled={zoomLocked || zoom === 1} aria-label="Reset zoom" title="Reset zoom" className="min-w-[3rem] px-1 text-center text-xs font-semibold tabular-nums disabled:opacity-100">{zoom.toFixed(2).replace(/\.?0+$/, "")}×</button>
      <button type="button" onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))} disabled={zoomLocked || zoom >= ZOOM_MAX} aria-label="Zoom in" className="flex h-8 w-8 items-center justify-center rounded-full text-lg font-semibold leading-none transition hover:bg-white/15 disabled:opacity-35 tablet:h-11 tablet:w-11 tablet:text-2xl">+</button>
    </div>
  );

  const mirrorButton = (
    <button
      type="button"
      onClick={() => useKioskSession.getState().setMirrorLiveView(!useKioskSession.getState().mirrorLiveView)}
      aria-pressed={mirrorLiveView}
      className="flex items-center gap-2 rounded-full border border-white/25 bg-black/40 px-3.5 py-2 text-xs font-semibold text-white backdrop-blur-md transition hover:bg-black/60 tablet:min-h-[52px] tablet:px-5 tablet:text-sm"
    >
      <Icon name="mirror" className="h-4 w-4" />
      {mirrorLiveView ? "Mirror" : "Mirror off"}
    </button>
  );

  // Replace-a-photo banner: sits ON the live view so it is obvious which photo the next shutter press replaces.
  const retakeBanner = retakeTarget !== null && countdown === null && !capturing && (
    <motion.div initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} className="absolute inset-x-0 top-3 z-30 flex justify-center px-3">
      <div className="flex max-w-full items-center gap-3 rounded-full border border-amber-300/60 bg-black/70 py-1.5 pl-4 pr-1.5 text-sm text-white shadow-xl backdrop-blur-md">
        <IconRefreshSmall className="h-4 w-4 shrink-0 text-amber-300" />
        <span className="min-w-0"><b>Mengganti foto ke-{retakeTarget + 1}</b> — tekan tombol kamera</span>
        <button type="button" onClick={cancelRetake} className="shrink-0 rounded-full bg-white/15 px-3.5 py-1.5 text-xs font-bold transition hover:bg-white/25">Batal</button>
      </div>
    </motion.div>
  );

  // One photo slot. The "just captured" confirmation lives HERE (a check pops on the slot), not in a toast.
  const renderSlot = (index: number, variant: "rail" | "float" | "tile" | "fill") => {
    const photoUrl = photoUrls[index];
    const isCurrent = index === currentSlot;
    const isRetaking = retakeTarget === index;
    const justCaptured = capturedSlot === index;
    const size = variant === "fill" ? "h-full w-full" : variant === "tile" ? `w-full ${totalPhotos <= 3 ? "aspect-[8/5]" : "aspect-square"} portrait:aspect-[4/3]` : variant === "float" ? "h-[4.25rem] w-[3.25rem] sm:h-24 sm:w-[4.5rem]" : "h-[5.5rem] w-[4.25rem] landscape:h-auto landscape:w-full landscape:aspect-[3/4]";
    return (
      <motion.div
        key={index}
        animate={justCaptured ? { scale: [1, 1.14, 1] } : { scale: 1 }}
        transition={{ duration: 0.45 }}
        className={`relative flex shrink-0 min-h-0 flex-col overflow-hidden rounded-2xl border-2 transition ${size} ${
          variant === "float" ? "bg-black/35 backdrop-blur-md" : "bg-fg/[0.04]"
        } ${isRetaking ? "border-amber-400 shadow-lg shadow-amber-400/30" : justCaptured ? "border-emerald-400 shadow-lg shadow-emerald-400/40" : isCurrent && !photoUrl ? "border-accent shadow-lg shadow-accent/25" : photoUrl ? (variant === "float" ? "border-white/40" : "border-fg/15") : variant === "float" ? "border-dashed border-white/35" : "border-dashed border-fg/15"}`}
      >
        {photoUrl ? (
          <>
            <button type="button" onClick={() => setZoomSlot(index)} aria-label={`Perbesar foto ${index + 1}`} className="relative block min-h-0 w-full flex-1 overflow-hidden">
              <img src={photoUrl} alt={`Hasil foto ${index + 1}`} className="block h-full w-full object-cover" style={{ transform: mirrorLiveView ? "scaleX(-1)" : undefined }} />
            </button>
            {config.features.retake && (
              <button type="button" onClick={() => retake(index)} disabled={countdown !== null || capturing} className={`flex shrink-0 items-center justify-center gap-1 py-1.5 text-[0.625rem] font-bold transition disabled:opacity-50 tablet:min-h-[40px] tablet:text-xs ${isRetaking ? "bg-amber-400 text-black" : "bg-black/75 text-white hover:bg-accent"}`}>
                <IconRefreshSmall className="h-3 w-3" /> {isRetaking ? "Diganti…" : "Ganti"}
              </button>
            )}
            {isRetaking && (
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55 px-1 text-center text-[0.625rem] font-bold leading-tight text-amber-200">Menunggu foto baru</span>
            )}
          </>
        ) : (
          <span className={`flex h-full flex-1 flex-col items-center justify-center gap-1.5 ${variant === "float" ? "text-white/60" : "text-fg/30"}`}>
            <IconCameraSmall className={variant === "float" ? "h-5 w-5" : "h-6 w-6"} />
          </span>
        )}
        <AnimatePresence>
          {justCaptured && (
            <motion.span initial={{ opacity: 0, scale: 0.4 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={{ type: "spring", stiffness: 420, damping: 18 }} className="pointer-events-none absolute inset-0 flex items-center justify-center bg-emerald-500/35">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-400 text-black shadow-lg"><Icon name="check" className="h-5 w-5" strokeWidth={3.5} /></span>
            </motion.span>
          )}
        </AnimatePresence>
        <span className={`absolute left-1.5 top-1.5 rounded-full px-2 py-0.5 text-[0.6875rem] font-bold ${isCurrent || isRetaking ? "bg-accent text-on-accent" : "bg-black/70 text-white/85"}`}>{index + 1}</span>
        {syncingSlots.has(index) && (
          <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/70" title="Menyimpan ke server...">
            <span className="h-2.5 w-2.5 animate-spin rounded-full border border-white/40 border-t-accent" />
          </span>
        )}
      </motion.div>
    );
  };

  const popup = (
    <SlotFullPopup
      show={showSlotPopup}
      kind={slotPopupKind ?? "complete"}
      slots={templateSlotCount}
      remaining={slotsRemaining}
      busy={finishingEarly}
      busyLabel={slotPopupKind === "complete" ? savingLabel : "Menyimpan…"}
      onContinue={() => (slotPopupKind === "complete" ? goToResult() : void finishEarly())}
      onStay={() => setSlotPopupDismissed(true)}
    />
  );

  // After the popup was dismissed there must still be an obvious way forward.
  const continueButtons = slotPopupDismissed && retakeTarget === null && (sessionComplete || canFinishEarly) && (
    <div className="relative z-10 mt-3 flex w-full flex-col gap-2">
      {sessionComplete ? (
        <button onClick={goToResult} className="k-btn k-btn-accent k-btn-lg w-full">
          Lanjut ke hasil <Icon name="arrow-right" className="h-5 w-5" />
        </button>
      ) : (
        <button onClick={finishEarly} disabled={finishingEarly} className="k-btn w-full !border-accent/40 !bg-accent/10 !text-accent disabled:cursor-wait disabled:opacity-60">
          {finishingEarly ? "Menyimpan..." : <>Lanjut ke hasil sekarang ({templateSlotCount} slot terisi) <Icon name="arrow-right" className="h-5 w-5" /></>}
        </button>
      )}
    </div>
  );

  const overlays = (
    <>
      {/* Building the GIF/video is heavy and used to leave a frozen-looking screen — say what is happening instead */}
      <AnimatePresence>
        {savingStage && !(eventTimerEnabled && remainingSeconds <= 0) && (
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4" role="status" aria-live="polite">
            <div className="flex items-center gap-3 rounded-full border border-fg/15 bg-black/70 px-4 py-2.5 text-sm text-white shadow-xl backdrop-blur-md">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
              <span>{savingStage} <span className="text-white/60">Kamu bisa lanjut, ini jalan di latar belakang.</span></span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {eventTimerEnabled && remainingSeconds <= 0 && <TimerExpiredOverlay onSkip={goToResult} waitingForMedia={false} />}
      <canvas ref={canvasRef} className="hidden" />
      {zoomSlot !== null && photoUrls[zoomSlot] && (
        <ZoomableImageModal
          src={photoUrls[zoomSlot]}
          alt={`Foto ${zoomSlot + 1}`}
          mirror={mirrorLiveView}
          title={`Foto ${zoomSlot + 1} dari ${totalPhotos}`}
          onClose={() => setZoomSlot(null)}
          footer={
            <>
              <button type="button" onClick={() => setZoomSlot(null)} className="k-btn !border-white/25 !bg-white/10 !text-white">Tutup</button>
              {config.features.retake ? (
                <button type="button" onClick={() => { retake(zoomSlot); setZoomSlot(null); }} disabled={countdown !== null || capturing} className="k-btn k-btn-accent disabled:opacity-50">
                  <IconRefreshSmall className="h-5 w-5" /> Ganti foto ini
                </button>
              ) : null}
            </>
          }
        />
      )}
    </>
  );

  // A small notice (not a step): tells the customer how shooting works and lets them pick with one tap. It does not block the
  // screen; any tap on a choice — or on the shutter itself — closes it. The Otomatis/Manual switch at the top stays available.
  const modeChooser = !modeChosen && !isEditMode ? (
    <div className="pointer-events-none absolute inset-x-0 bottom-24 z-[60] flex justify-center px-4 landscape:bottom-20" role="dialog" aria-label="Pilih cara mengambil foto">
      <div className="pointer-events-auto w-full max-w-md rounded-3xl bg-white/95 p-4 text-center text-neutral-900 shadow-2xl ring-1 ring-black/10 backdrop-blur">
        <p className="text-base font-semibold">Foto otomatis atau manual?</p>
        <p className="mt-0.5 text-xs text-neutral-600">Otomatis: kamera menghitung mundur &amp; memotret sendiri. Manual: kamu tekan tombol kamera.</p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          {([{ auto: true, title: "Otomatis" }, { auto: false, title: "Manual" }] as const).map((option) => (
            <button
              key={option.title}
              type="button"
              onClick={() => { setAutoMode(option.auto); setModeChosen(true); }}
              className="rounded-2xl bg-accent px-4 py-3 text-base font-semibold text-on-accent transition active:scale-[0.97]"
            >
              {option.title}
            </button>
          ))}
        </div>
      </div>
    </div>
  ) : null;

  const filterControl = (className: string) =>
    config.features.filters ? (
      <FilterControl filter={filter} onPick={(key) => setFilter(key as CameraFilter)} order={FILTER_ORDER} labels={FILTER_LABELS} css={FILTER_CSS} open={showFilters} setOpen={setShowFilters} className={className} />
    ) : null;

  // `wide` = the tablet side panel: full width with finger-sized buttons.
  const modeSwitch = (wide = false) => (
    <div className={`flex items-center rounded-full border border-fg/15 p-0.5 font-semibold backdrop-blur-md ${wide ? "w-full shrink-0 bg-fg/[0.06] text-sm" : "bg-black/30 text-xs"}`} role="group" aria-label="Mode jepret">
      {([[true, "Otomatis"], [false, "Manual"]] as const).map(([value, label]) => (
        <button key={label} type="button" onClick={() => setAutoMode(value)} disabled={countdown !== null || capturing} aria-pressed={autoMode === value} className={`flex items-center gap-1.5 rounded-full transition disabled:opacity-60 ${wide ? "min-h-[48px] flex-1 justify-center px-2" : "px-3 py-1.5"} ${autoMode === value ? "bg-accent text-on-accent shadow" : "text-fg/70 hover:text-fg"}`}>
          {value && autoMode && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />}
          {label}
        </button>
      ))}
    </div>
  );

  const counterChips = (
    <>
      <span className="k-chip k-chip-accent !text-sm"><Icon name="camera" className="h-4 w-4" />{Math.min(currentSlot + 1, totalPhotos)} / {totalPhotos}</span>
      {eventTimerEnabled && (
        <span className={`k-chip !text-sm ${remainingSeconds < 30 ? "!border-red-400/40 !bg-red-500/10 !text-red-500" : ""}`}>
          <Icon name="clock" className="h-4 w-4" />
          {Math.floor(remainingSeconds / 60)}:{String(remainingSeconds % 60).padStart(2, "0")}
        </span>
      )}
    </>
  );

  const statusChips = (
    <div className="flex flex-wrap items-center gap-2">
      {modeSwitch()}
      {counterChips}
    </div>
  );

  // =================================================================================================================
  // The tenant's own layout (UI Builder) wins over every built-in one.
  // =================================================================================================================
  const design = config.captureDesign;
  if (design?.enabled) {
    const allTaken = sessionComplete && retakeTarget === null;
    const nextState = !slotPopupDismissed || retakeTarget !== null ? null : allTaken ? "all" : canFinishEarly ? "early" : null;
    return (
      <ScreenLayoutBoundary screenKey="capture">
        <div className="kinetic-page kinetic-page-session relative h-full min-h-0 w-full overflow-hidden">
          {modeChooser}
          <FreeCaptureLayout
            design={design}
            orientation={designOrientation}
            theme={config.brandTheme}
            liveSurface={liveSurface}
            liveOverlay={
              <>
                {retakeBanner}
                {captureNotice && <p className="pointer-events-none absolute inset-x-0 bottom-3 z-30 mx-auto w-fit max-w-[90%] rounded-full bg-black/70 px-4 py-2 text-center text-sm text-amber-300">{captureNotice}</p>}
                {popup}
              </>
            }
            flash={flash}
            photoCount={totalPhotos}
            renderPhoto={(index) => renderSlot(index, "fill")}
            photoGridRef={tileGridRef}
            framePreview={template ? { canvasRef: templateCanvasRef, name: template.name, canvasWidth: template.canvasWidth, canvasHeight: template.canvasHeight, slots: template.slots, photoUrls, photoMap: templatePhotoMap, currentSlot, total: totalPhotos } : null}
            headline={config.captureHeadline || "Sesi Foto"}
            counterText={`${Math.min(currentSlot + 1, totalPhotos)} / ${totalPhotos}`}
            timer={eventTimerEnabled ? { text: `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, "0")}`, urgent: remainingSeconds < 30 } : null}
            autoMode={autoMode}
            onAutoMode={setAutoMode}
            busy={countdown !== null || capturing}
            zoom={{ value: zoom, min: ZOOM_MIN, max: ZOOM_MAX, onStep: (direction) => setZoom((z) => clampZoom(z + direction * ZOOM_STEP)), onReset: () => setZoom(1) }}
            mirrored={mirrorLiveView}
            onMirror={() => useKioskSession.getState().setMirrorLiveView(!useKioskSession.getState().mirrorLiveView)}
            filters={config.features.filters ? { current: filter, order: FILTER_ORDER, labels: FILTER_LABELS, css: FILTER_CSS, onPick: (key) => setFilter(key as CameraFilter), open: showFilters, setOpen: setShowFilters } : null}
            shutter={{ onClick: startCountdown, disabled: shutterDisabled, countdown, focusing }}
            next={{ state: nextState, busy: finishingEarly, onClick: () => (sessionComplete ? goToResult() : void finishEarly()) }}
          />
          {overlays}
        </div>
      </ScreenLayoutBoundary>
    );
  }

  // =================================================================================================================
  // "Butik": the live view alone on a white print mat, the studio's name and the clock above it.
  // =================================================================================================================
  if (styleId === "mono") {
    const allTaken = sessionComplete && retakeTarget === null;
    return (
      <ScreenLayoutBoundary screenKey="capture">
        <div className="kinetic-page kinetic-page-session relative flex h-full min-h-0 w-full flex-col overflow-hidden px-[5vw] pb-[4vh] pt-[5vh] text-fg">
          {modeChooser}
          <header className="flex shrink-0 items-center justify-between gap-4">
            <BrandLogo />
            <div className="flex items-center gap-3">{eventTimerEnabled && <TimerChip seconds={remainingSeconds} />}</div>
          </header>
          <div className="mx-auto mt-[3vh] flex min-h-0 w-full max-w-[74vw] flex-1 flex-col bg-surface p-[2.2vh] pb-[1.6vh] shadow-[0_12px_34px_rgba(20,24,33,0.12)] portrait:max-w-full">
            <div ref={previewContainerRef} className="relative flex min-h-0 flex-1 items-center justify-center">
              <div style={{ width: previewSize?.width, height: previewSize?.height }} className="relative max-h-full max-w-full overflow-hidden rounded-[0.6vh] bg-black">
                {liveSurface("contain")}
                <div className="absolute right-3 top-3 z-30 flex items-center gap-2">{zoomControl}{mirrorButton}</div>
                {retakeBanner && <div className="absolute inset-x-0 top-[4.25rem] z-30">{retakeBanner}</div>}
                {captureNotice && <p className="pointer-events-none absolute inset-x-0 bottom-3 z-30 mx-auto w-fit rounded-full bg-black/70 px-4 py-2 text-sm text-amber-300">{captureNotice}</p>}
                {filterControl("bottom-3 left-3")}
              </div>
            </div>
            <div className="mt-[1.6vh] grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3">
              <div className="flex min-w-0 gap-2 overflow-x-auto [&>*]:shrink-0">{Array.from({ length: totalPhotos }).map((_, index) => renderSlot(index, "float"))}</div>
              <button type="button" onClick={startCountdown} disabled={shutterDisabled} aria-label="Ambil foto" className="flex h-[9vh] w-[9vh] items-center justify-center rounded-full border-[0.4vh] border-fg p-[0.6vh] transition active:scale-95 disabled:opacity-30">
                <span className="h-full w-full rounded-full bg-fg" />
              </button>
              <div className="flex items-center justify-end gap-[1.6vw]">
                <p className="text-[2.1vh]"><span className="font-display text-[3.4vh] font-semibold">{capturedCount}/{totalPhotos}</span> foto</p>
                {allTaken && <button type="button" onClick={goToResult} className={darkPill}>Lanjut</button>}
              </div>
            </div>
          </div>
          {overlays}
        </div>
      </ScreenLayoutBoundary>
    );
  }

  // =================================================================================================================
  // Layar penuh: the live view fills the screen; every control floats on top, transparent.
  // Photo slots stand in a column on the LEFT edge (never over the picture's middle).
  // =================================================================================================================
  if (fullscreen) {
    return (
      <ScreenLayoutBoundary screenKey="capture">
        <div className="kinetic-page kinetic-page-session force-dark relative h-full min-h-0 w-full overflow-hidden bg-black">
          {modeChooser}
          <div ref={previewContainerRef} className="absolute inset-0">
            <motion.div animate={{ scale: flash ? 1.03 : 1 }} transition={{ duration: flash ? 0.18 : 0.4 }} className="relative h-full w-full overflow-hidden">
              {liveSurface("cover")}
            </motion.div>
          </div>
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-32 bg-gradient-to-b from-black/50 to-transparent" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-36 bg-gradient-to-t from-black/50 to-transparent" />
          <StepProgress current="capture" />

          <header className="absolute inset-x-3 top-[4.25rem] z-30 flex items-start justify-between gap-2 sm:inset-x-5">
            <div className="min-w-0">{statusChips}</div>
            <div className="flex items-center gap-2">{zoomControl}{mirrorButton}</div>
          </header>
          {retakeBanner && <div className="absolute inset-x-0 top-[7.25rem] z-30">{retakeBanner}</div>}

          {/* Photo slots: left edge, vertical, scrolls if there are many */}
          <div className="absolute bottom-24 left-3 top-[7.5rem] z-30 flex flex-col items-center gap-2 overflow-y-auto overscroll-contain [&>*:first-child]:mt-auto [&>*:last-child]:mb-auto sm:left-5">
            {Array.from({ length: totalPhotos }).map((_, index) => renderSlot(index, "float"))}
          </div>

          <ShutterButton onClick={startCountdown} disabled={shutterDisabled} countdown={countdown} focusing={focusing} styleId={styleId} />
          {filterControl("bottom-4 left-3 sm:left-5")}

          {captureNotice && <p className="absolute inset-x-0 top-[9.5rem] z-30 text-center text-sm text-amber-300">{captureNotice}</p>}
          {slotPopupDismissed && retakeTarget === null && (sessionComplete || canFinishEarly) && (
            <div className="absolute bottom-4 right-3 z-30 w-[min(44vw,18rem)] sm:right-5">{continueButtons}</div>
          )}
          {popup}
          {overlays}
        </div>
      </ScreenLayoutBoundary>
    );
  }

  // =================================================================================================================
  // Tablet (class tablet-ui): the DSLR picture is 3:2 and stays free of the shutter. The photos and the shutter sit in
  // one panel: right of the picture in landscape (under the thumb), below it in portrait.
  // =================================================================================================================
  if (isTabletUi()) {
    return (
      <ScreenLayoutBoundary screenKey="capture">
        <div className="kinetic-page kinetic-page-session relative flex h-full min-h-0 w-full flex-col overflow-hidden px-3 pb-3 pt-[4.25rem]">
          {modeChooser}
          <StepProgress current="capture" />
          <div className="relative z-10 flex min-h-0 flex-1 gap-3 portrait:flex-col">
            <main className="flex min-h-0 min-w-0 flex-col landscape:flex-1 portrait:shrink-0">
              <div ref={previewContainerRef} className="relative flex min-h-0 items-center justify-center landscape:flex-1 portrait:aspect-[3/2] portrait:w-full">
                <motion.div
                  animate={{ scale: flash ? 1.03 : 1 }}
                  transition={{ duration: flash ? 0.18 : 0.4, ease: flash ? "easeOut" : "easeInOut" }}
                  style={{ width: previewSize?.width, height: previewSize?.height }}
                  className="k-mat relative max-h-full max-w-full overflow-hidden rounded-3xl bg-[#0b0d16] shadow-2xl ring-1 ring-fg/10"
                >
                  {liveSurface("contain")}
                  <div className="absolute right-3 top-3 z-30 flex items-center gap-2">{zoomControl}{mirrorButton}</div>
                  {retakeBanner && <div className="absolute inset-x-0 top-[4.25rem] z-30">{retakeBanner}</div>}
                  {filterControl("bottom-3 left-3")}
                  {popup}
                </motion.div>
              </div>
              {captureNotice && <p className="mt-2 text-center text-sm text-amber-500">{captureNotice}</p>}
            </main>

            <aside className="glass-panel flex min-h-0 flex-col gap-3 rounded-3xl p-3 landscape:w-[232px] landscape:shrink-0 portrait:flex-1">
              <div className="flex shrink-0 flex-wrap items-center gap-2 landscape:justify-center portrait:justify-between">
                <Positionable id="heading" type="text" label="Judul">
                  <h1 className="font-display text-2xl font-semibold tracking-tight landscape:text-center landscape:text-xl">{config.captureHeadline || "Sesi Foto"}</h1>
                </Positionable>
                <div className="flex items-center justify-center gap-2 landscape:w-full">{counterChips}</div>
              </div>
              {modeSwitch(true)}
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                <div ref={tileGridRef} className={`grid content-start gap-2 portrait:grid-cols-3 ${totalPhotos <= 3 ? "landscape:grid-cols-1" : "landscape:grid-cols-2"}`}>
                  {Array.from({ length: totalPhotos }).map((_, index) => renderSlot(index, "tile"))}
                </div>
              </div>
              {continueButtons}
              {/* All shots taken and the popup dismissed: "Lanjut ke hasil" takes the shutter's place. */}
              {!(sessionComplete && retakeTarget === null && slotPopupDismissed) && (
                <ShutterButton solid onClick={startCountdown} disabled={shutterDisabled} countdown={countdown} focusing={focusing} styleId={styleId} />
              )}
            </aside>
          </div>
          {overlays}
        </div>
      </ScreenLayoutBoundary>
    );
  }

  // =================================================================================================================
  // Dengan panel. Portrait: camera on top, shots in a row below. Landscape: shots in a column on the left, camera
  // fills the rest, and the frame preview joins on wide screens (xl).
  // =================================================================================================================
  return (
    <ScreenLayoutBoundary screenKey="capture">
    <div className="kinetic-page kinetic-page-session relative flex h-full min-h-0 w-full flex-col overflow-hidden px-3 pb-3 pt-[4.25rem] sm:px-6 lg:px-8 landscape:pt-14">
      {modeChooser}
      <StepProgress current="capture" />
      <header className="relative z-10 mx-auto flex w-full max-w-[1800px] shrink-0 flex-wrap items-center justify-between gap-2">
        <Positionable id="heading" type="text" label="Judul">
          <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl landscape:text-xl">{config.captureHeadline || "Sesi Foto"}</h1>
        </Positionable>
        {statusChips}
      </header>

      <div className="relative z-10 mx-auto mt-2 grid min-h-0 w-full max-w-[1800px] flex-1 items-stretch gap-3 grid-cols-1 grid-rows-[minmax(0,1fr)_auto] landscape:grid-cols-[minmax(92px,128px)_minmax(0,1fr)] landscape:grid-rows-1 landscape:xl:grid-cols-[minmax(110px,150px)_minmax(0,1fr)_minmax(230px,320px)] xl:gap-4">
        <section className="glass-panel order-2 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-3xl p-2.5 landscape:order-1">
          <div className="flex gap-2 overflow-x-auto portrait:pb-0.5 landscape:min-h-0 landscape:flex-1 landscape:flex-col landscape:items-stretch landscape:overflow-y-auto landscape:overflow-x-hidden">
            {Array.from({ length: totalPhotos }).map((_, index) => renderSlot(index, "rail"))}
          </div>
        </section>

        <main className="order-1 flex min-h-0 min-w-0 flex-col landscape:order-2">
          {/* The box's pixel size is computed in JS (ResizeObserver effect above) to match the camera feed's real aspect
              ratio — see previewContainerRef. */}
          <div ref={previewContainerRef} className="k-mat-stage relative flex min-h-[200px] flex-1 items-center justify-center overflow-hidden rounded-3xl bg-[#0b0d16] p-1 shadow-2xl ring-1 ring-fg/10">
            <motion.div
              animate={{ scale: flash ? 1.08 : 1 }}
              transition={{ duration: flash ? 0.18 : 0.4, ease: flash ? "easeOut" : "easeInOut" }}
              style={{ zIndex: flash ? 30 : "auto", width: previewSize?.width, height: previewSize?.height }}
              className="k-mat relative max-h-full max-w-full overflow-hidden rounded-[1.3rem]"
            >
              {liveSurface("contain")}
              <div className="absolute right-3 top-3 z-30 flex items-center gap-2">{zoomControl}{mirrorButton}</div>
              {retakeBanner}
              <ShutterButton onClick={startCountdown} disabled={shutterDisabled} countdown={countdown} focusing={focusing} styleId={styleId} />
              {filterControl("bottom-4 left-3")}
              {popup}
            </motion.div>
          </div>
          {captureNotice && <p className="relative z-10 mt-2 text-center text-sm text-amber-300">{captureNotice}</p>}
          {continueButtons}
        </main>

        <section className="glass-panel order-3 hidden min-h-0 h-full flex-col overflow-hidden rounded-3xl p-3 landscape:xl:flex">
          <div className="flex items-center justify-between gap-2"><h2 className="font-display text-lg font-semibold">Frame</h2><span className="max-w-[60%] truncate rounded-full border border-accent/30 bg-accent/10 px-2 py-1 text-[0.625rem] text-accent">{template?.name ?? "Belum dipilih"}</span></div>
          {template ? (
            <div className="mt-2 flex min-h-0 flex-1 items-center justify-center rounded-2xl border border-fg/10 bg-fg/[0.04] p-2">
              <canvas ref={templateCanvasRef} className="h-full w-full rounded-xl object-contain" />
            </div>
          ) : <div className="mt-2 flex min-h-0 flex-1 items-center justify-center rounded-2xl border border-dashed border-fg/15 text-xs text-[var(--kiosk-muted)]">Tanpa frame</div>}
        </section>
      </div>
      {overlays}
    </div>
    </ScreenLayoutBoundary>
  );
}
