import { BrandLogo, TimerChip } from "@/components/kiosk/butik/parts";
import { useSessionDeadline } from "@/lib/useSessionDeadline";
import { fetchFrames, peekFrames } from "@/lib/framesCache";
import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { motion } from "framer-motion";
import { api } from "@/lib/api";
import { useKioskSession } from "@/lib/sessionStore";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { getNextRoute, getPreviousRoute } from "@/lib/kioskFlow";
import { CUSTOM_FRAME_LOCK, OUTPUT_PRESETS, presetSize, useTemplateLibrary, type LocalTemplate } from "@/lib/templateStore";
import { useFrameCategories, hydrateFrameCategoriesFromServer } from "@/lib/frameCategoryStore";
import { sendSessionOp } from "@/lib/offlineStore";
import { ScreenLayoutBoundary } from "@/lib/screenBuilder/ScreenLayoutBoundary";
import Positionable from "@/components/Positionable";
import StepProgress from "@/components/kiosk/StepProgress";
import { BackButton, ScreenTitle, Spinner } from "@/components/kiosk/KioskUI";
import { Icon } from "@/components/kiosk/Icons";
import { paperItemsSummary } from "@/lib/printLayout";
import { useWideLandscape } from "@/lib/useWideLandscape";
import FreeFrameLayout from "@/components/kiosk/FreeFrameLayout";
import { cardSkin, type CardSkin } from "@/components/kiosk/FreePackagesLayout";
import { usePositionableContext } from "@/lib/screenBuilder/PositionableContext";

interface FrameOption {
  id: string;
  kind: "template" | "overlay";
  name: string;
  imageUrl: string;
  category?: string;
  slots?: LocalTemplate["slots"];
  canvasWidth?: number;
  canvasHeight?: number;
  orientation?: "portrait" | "landscape";
  style?: string;
  outputPreset?: string;
}

// Photo windows in the frame thumbnails: soft pastel tiles numbered in shooting order (1, 2, 3 …), so the customer sees
// where each photo will land. Colors repeat in this order for frames with more slots than colors.
const SLOT_PASTELS = ["#FFD6E0", "#D6E8FF", "#D9F5E3", "#FFF1C9", "#E6DAFF", "#FFE0CC"];
const SLOT_NUMBER_COLOR = "rgba(40, 36, 60, 0.55)";

export default function PilihFrame() {
  const wide = useWideLandscape();
  const [, navigate] = useLocation();

  const { photoUrls, setFrameId, setSelectedTemplateId, setSelectedTemplateData, setOrientation, outputPreset, sessionId, selectedPackage } = useKioskSession();
  // Which shape of frame the customer is browsing (and so which way the print comes out). The session's own
  // `orientation` used to be fixed to portrait, so landscape frames never reached this screen at all.
  const [orientation, setPickerOrientation] = useState<"portrait" | "landscape">(() => (useKioskSession.getState().orientation === "landscape" ? "landscape" : "portrait"));
  const [counts, setCounts] = useState<{ portrait: number; landscape: number } | null>(null);

  const kioskFlow = useBoothConfig((s) => s.config.kioskFlow);
  // Paid already: the steps before the payment are closed, so there is no "back" here (it used to land on the idle screen).
  const paymentDone = useKioskSession((s) => s.paymentDone);
  // A custom-frame voucher already put the customer's own frame in the session: nothing to choose, go on.
  const lockedFrame = useKioskSession((s) => s.selectedTemplateData?.style === CUSTOM_FRAME_LOCK);
  useEffect(() => {
    if (lockedFrame) navigate(getNextRoute("frame", kioskFlow), { replace: true });
  }, [lockedFrame, kioskFlow, navigate]);
  const frameHeadline = useBoothConfig((s) => s.config.frameHeadline);
  const frameDesign = useBoothConfig((s) => s.config.frameDesign);
  const positionable = usePositionableContext();
  const localTemplates = useTemplateLibrary((state) => state.templates);
  // The category list an admin builds in Kelola Frame (Admin → Kelola Frame →
  // "+ Kategori baru…") — read from the same shared store so a category
  // created there groups and labels correctly here too, instead of every
  // frame outside the old hardcoded six silently collapsing into "Custom".
  const { categories: knownCategories } = useFrameCategories();
  const categoryLabel = (key: string) => knownCategories.find((category) => category.key === key)?.label ?? key;
  const [frames, setFrames] = useState<FrameOption[]>(() => (peekFrames(orientation) as FrameOption[] | undefined) ?? []);
  const [loading, setLoading] = useState(() => !peekFrames(orientation));
  const [loadError, setLoadError] = useState<string | null>(null);
  // "__none__" = explicitly chose no frame; null = nothing chosen yet
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Category filter chip ("__all__" = every frame). The old two-step "pick a category, then swipe a carousel"
  // flow confused customers; everything is on one screen now.
  const [activeCategory, setActiveCategory] = useState<string>("__all__");
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // Show the warmed copy at once and refresh quietly; only a truly empty first load shows the spinner.
    const warm = peekFrames(orientation);
    if (warm) {
      setFrames(warm as FrameOption[]);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setLoadError(null);
    const loadFrames = async () => {
      try {
        const result = await fetchFrames(orientation);
        if (!cancelled) setFrames(result ?? []);
      } catch (error) {
        if (!cancelled && !peekFrames(orientation)) {
          setFrames([]);
          setLoadError(error instanceof Error ? error.message : "Frame gagal dimuat");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadFrames();
    return () => {
      cancelled = true;
    };
  }, [orientation, retryKey]);

  // Refreshed on every visit to this screen, same as the frames themselves
  // above — a category made in Kelola Frame on the admin's own device used to
  // never reach this kiosk (categories lived only in that browser's
  // localStorage), so a frame tagged with a brand-new category silently fell
  // back to "Custom" here. Errors are swallowed: worst case this kiosk keeps
  // using its last-known/default category list, not a broken frame screen.
  useEffect(() => { hydrateFrameCategoriesFromServer(); }, []);

  // Knowing both counts up front lets the toggle show only when there is a real choice, and lands the customer on
  // the orientation that actually has frames instead of an empty "Belum ada frame" screen.
  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchFrames("portrait"), fetchFrames("landscape")])
      .then(([portrait, landscape]) => {
        if (cancelled) return;
        const next = { portrait: (portrait ?? []).length, landscape: (landscape ?? []).length };
        setCounts(next);
        setPickerOrientation((current) => (next[current] === 0 && next[current === "portrait" ? "landscape" : "portrait"] > 0 ? (current === "portrait" ? "landscape" : "portrait") : current));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [retryKey]);

  const switchOrientation = (next: "portrait" | "landscape") => {
    if (next === orientation) return;
    setPickerOrientation(next);
    setSelectedId(null);
    setActiveCategory("__all__");
  };

  const eventFramesOnly = useBoothConfig((s) => s.config.eventFramesOnly);
  const options = useMemo<FrameOption[]>(() => {
    const serverIds = new Set(frames.map((frame) => frame.id));
    return [
      ...frames,
      // A live event with its own frames offers only those: this kiosk's local template library stays out of the picker.
      ...(eventFramesOnly ? [] : localTemplates)
        .filter((template) => !serverIds.has(template.id) && (template.orientation === "landscape" ? "landscape" : "portrait") === orientation)
        .map((template) => ({ id: template.id, kind: "template" as const, orientation: template.orientation, name: template.name, imageUrl: template.frameDataUrl, category: template.category, slots: template.slots, canvasWidth: template.canvasWidth, canvasHeight: template.canvasHeight })),
    ];
  }, [frames, localTemplates, orientation, eventFramesOnly]);

  // An event with a single frame: nothing to choose, so it is already selected and the customer just continues.
  useEffect(() => {
    if (eventFramesOnly && options.length === 1 && selectedId === null) setSelectedId(options[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventFramesOnly, options]);

  // Overlays have no category of their own (frame_overlays has never had that
  // column) — grouped under "custom" alongside uncategorized templates
  // rather than inventing a whole separate "Lainnya" bucket for one kind.
  const categoryGroups = useMemo(() => {
    const groups = new Map<string, FrameOption[]>();
    for (const option of options) {
      const key = option.category && knownCategories.some((category) => category.key === option.category) ? option.category : "custom";
      const list = groups.get(key) ?? [];
      list.push(option);
      groups.set(key, list);
    }
    return knownCategories
      .filter((category) => groups.has(category.key))
      .map((category) => ({ key: category.key, label: category.label, items: groups.get(category.key)! }));
  }, [options, knownCategories]);

  const visibleFrames = activeCategory === "__all__" ? options : categoryGroups.find((g) => g.key === activeCategory)?.items ?? [];
  const selected = options.find((option) => option.id === selectedId);
  const noFrameSelected = selectedId === "__none__";

  const choose = (forceNoFrame = false) => {
    const useNoFrame = forceNoFrame || noFrameSelected;
    const resolvedSelected = useNoFrame ? undefined : selected;
    const localTemplate = resolvedSelected?.kind === "template" && !frames.some((frame) => frame.id === resolvedSelected?.id)
      ? localTemplates.find((template) => template.id === selectedId)
      : undefined;
    setFrameId(resolvedSelected?.id ?? null);
    setSelectedTemplateId(localTemplate?.id ?? null);
    // The session follows the chosen frame, so the editor lists same-shape frames and the print comes out the same way
    // up. No frame (plain strip) is always the portrait strip.
    setOrientation(resolvedSelected ? orientation : "portrait");
    if (localTemplate) {
      setSelectedTemplateData(localTemplate);
    } else if (resolvedSelected?.kind === "template" && resolvedSelected.slots) {
      const preset = presetSize((outputPreset in OUTPUT_PRESETS ? outputPreset : "4r") as Exclude<LocalTemplate["outputPreset"], "custom">, orientation);
      setSelectedTemplateData({
        id: resolvedSelected.id,
        name: resolvedSelected.name,
        category: resolvedSelected.category ?? "custom",
        style: resolvedSelected.style ?? "Server template",
        orientation,
        outputPreset: outputPreset as LocalTemplate["outputPreset"],
        canvasWidth: resolvedSelected.canvasWidth ?? preset.width,
        canvasHeight: resolvedSelected.canvasHeight ?? preset.height,
        frameDataUrl: resolvedSelected.imageUrl,
        slots: resolvedSelected.slots,
      });
      setSelectedTemplateId(resolvedSelected.id);
    } else {
      setSelectedTemplateData(null);
    }
    // Navigate immediately — everything the next screens need (frame id,
    // template data) is already in the local session store above. Persisting
    // the choice to the server is just for admin/record-keeping, so it
    // shouldn't hold up the customer waiting on a Neon/tunnel round-trip
    // before the "pilih frame" tap visibly does anything.
    // Offline (or a failed request): queued and sent once the session exists on the server.
    if (sessionId) {
      sendSessionOp(sessionId, "patch", { frameId: resolvedSelected?.id ?? null, layout: outputPreset })
        .catch((error) => console.warn("Gagal menyimpan pilihan frame ke server", error));
    }
    navigate(getNextRoute("frame", kioskFlow));
  };

  // Frames are chosen BEFORE the photos are taken, so there is nothing to show inside the photo windows yet.
  // Draw numbered placeholder tiles exactly where the real slots are, so the customer sees where each photo will land.
  const renderPreview = (frame: FrameOption, big = false, fitBlock = false) => {
    const ratio = frame.canvasWidth && frame.canvasHeight ? `${frame.canvasWidth} / ${frame.canvasHeight}` : "2 / 3";
    const ratioNumber = frame.canvasWidth && frame.canvasHeight ? frame.canvasWidth / frame.canvasHeight : 2 / 3;
    // Big mode: as tall as the screen comfortably allows (height from vh, width follows the frame's real shape and is
    // capped by the panel) — a percentage height here would be circular inside a flex column.
    const style = fitBlock
      ? { aspectRatio: ratio, width: `min(100cqw, calc((100cqh - 2.5rem) * ${ratioNumber}))` }
      : big
      ? { aspectRatio: ratio, width: `min(100%, calc(clamp(300px, 54vh, 720px) * ${ratioNumber}))` }
      : { aspectRatio: ratio };
    return (
      <div className={`relative overflow-hidden rounded-xl bg-white shadow-md ring-1 ring-black/5 ${big ? "mx-auto shrink-0 shadow-2xl" : "w-full"}`} style={style}>
        {frame.slots && frame.slots.length > 0 ? (
          frame.slots.map((slot, i) => (
            <div key={i} className="absolute flex items-center justify-center overflow-hidden" style={{ left: `${slot.x * 100}%`, top: `${slot.y * 100}%`, width: `${slot.w * 100}%`, height: `${slot.h * 100}%`, backgroundColor: SLOT_PASTELS[i % SLOT_PASTELS.length], containerType: "size" }}>
              {photoUrls[i] ? <img src={photoUrls[i]} alt="" className="h-full w-full object-cover" /> : <span className="select-none font-display font-semibold leading-none" style={{ fontSize: "min(46cqmin, 4.5rem)", color: SLOT_NUMBER_COLOR }}>{i + 1}</span>}
            </div>
          ))
        ) : (
          <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-2 bg-slate-100 p-2">
            {[0, 1, 2, 3].map((i) => <div key={i} className="flex items-center justify-center rounded-md" style={{ backgroundColor: SLOT_PASTELS[i % SLOT_PASTELS.length], containerType: "size" }}>{photoUrls[i] ? <img src={photoUrls[i]} alt="" className="h-full w-full object-cover" /> : <span className="select-none font-display font-semibold leading-none" style={{ fontSize: "min(46cqmin, 3.5rem)", color: SLOT_NUMBER_COLOR }}>{i + 1}</span>}</div>)}
          </div>
        )}
        <img src={frame.imageUrl} alt="" className="pointer-events-none absolute inset-0 h-full w-full object-fill" draggable={false} />
      </div>
    );
  };

  // Pieces used by both the built-in screen and the free layout.
  const loadingNotice = (
    <>
        {loading && (
          <div className="flex flex-1 items-center justify-center gap-3 text-muted">
            <Spinner />
            <span>Memuat frame…</span>
          </div>
        )}
    </>
  );
  const errorNotice = (
    <>
        {!loading && loadError && (
          <div className="flex min-h-0 flex-1 items-center justify-center px-6">
            <div className="max-w-lg rounded-2xl border border-amber-400/30 bg-amber-400/10 p-5 text-center text-sm text-amber-700">
              <p className="font-semibold">Frame belum dapat dimuat.</p>
              <p className="mt-1">{loadError}. Kamu bisa mencoba lagi, atau lanjut tanpa frame.</p>
              <button type="button" onClick={() => setRetryKey((k) => k + 1)} className="k-btn mt-3">
                <Icon name="refresh" className="h-4 w-4" />
                Coba lagi
              </button>
            </div>
          </div>
        )}
    </>
  );
  const butik = useBoothConfig((s) => s.config.kioskStyle === "mono");
  const clock = useSessionDeadline();
  const orientationTabs = (
    <>
            {/* Portrait / landscape: only when this booth actually has both kinds */}
            {counts && counts.portrait > 0 && counts.landscape > 0 && (
              <div className="flex shrink-0 justify-center px-6 pb-3">
                <div className="glass-panel inline-flex gap-1 rounded-full p-1" role="tablist" aria-label="Orientasi frame">
                  {(["portrait", "landscape"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      role="tab"
                      aria-selected={orientation === option}
                      onClick={() => switchOrientation(option)}
                      className={`flex items-center gap-2.5 rounded-full px-6 py-2.5 text-base font-semibold transition ${orientation === option ? "bg-accent text-on-accent shadow-lg" : "text-muted hover:text-fg"}`}
                    >
                      <span className="inline-block shrink-0 rounded-[3px] border-2 border-current" style={option === "landscape" ? { width: 20, height: 14 } : { width: 14, height: 20 }} />
                      {option === "portrait" ? "Potret" : "Lanskap"}
                      <span className="text-sm opacity-60">{counts[option]}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
    </>
  );
  const categoryChips = (
    <>
            {/* Category chips */}
            {categoryGroups.length > 1 && (
              <div className="flex shrink-0 gap-2 overflow-x-auto px-6 pb-3 [&>*:first-child]:ml-auto [&>*:last-child]:mr-auto">
                {[{ key: "__all__", label: `Semua (${options.length})` }, ...categoryGroups.map((g) => ({ key: g.key, label: `${g.label} (${g.items.length})` }))].map((chip) => (
                  <button key={chip.key} type="button" onClick={() => setActiveCategory(chip.key)} className={`k-chip shrink-0 !px-5 !py-2.5 !text-sm ${activeCategory === chip.key ? "!border-transparent !bg-fg !text-canvas" : ""}`}>
                    {chip.label}
                  </button>
                ))}
              </div>
            )}
    </>
  );
  const frameGrid = (free?: { skin: CardSkin; columns?: number }) => (
    <>
              {options.length === 0 && (
                <div className="glass-panel mx-auto mt-6 flex max-w-md flex-col items-center gap-3 rounded-3xl p-8 text-center">
                  <Icon name="frame" className="h-8 w-8 text-accent" />
                  <p className="font-display text-xl font-semibold">Belum ada frame</p>
                  <p className="text-sm text-muted">Kamu tetap bisa berfoto tanpa frame.</p>
                </div>
              )}
              <div className={`mx-auto grid w-full justify-center ${wide ? "max-w-none gap-4 pr-1" : "max-w-[1400px] gap-5"}`} style={{ gridTemplateColumns: free ? (free.columns ? `repeat(${free.columns}, minmax(0, 1fr))` : `repeat(auto-fill, minmax(min(100%, ${orientation === "landscape" ? "12rem" : "8.5rem"}), ${orientation === "landscape" ? "17rem" : "11rem"}))`) : wide ? (orientation === "landscape" ? "repeat(auto-fill, minmax(min(100%, 11rem), 13rem))" : "repeat(auto-fill, minmax(min(100%, 7rem), 8.25rem))") : (orientation === "landscape" ? "repeat(auto-fit, minmax(min(100%, 16rem), 22rem))" : "repeat(auto-fit, minmax(min(100%, 12rem), 17rem))") }}>
                {visibleFrames.map((frame, i) => {
                  const active = selectedId === frame.id;
                  return (
                    <motion.button
                      key={frame.id}
                      type="button"
                      onClick={() => setSelectedId(frame.id)}
                      aria-pressed={active}
                      initial={{ opacity: 0, y: 16 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: Math.min(i, 8) * 0.04 }}
                      className={`k-frame-card ${free?.skin.card ? "shadow-lg" : "glass-panel"} relative flex flex-col text-left transition ${wide ? "gap-2 rounded-2xl p-2" : "gap-3 rounded-3xl p-3"} ${active ? "!border-accent shadow-[0_0_0_3px_var(--accent)]" : "hover:border-accent/50"}`}
                      // The outline of the chosen frame follows the tenant's marker color.
                      style={{ ...free?.skin.card, ...(active && (free?.skin.card || free?.skin.priceColor) ? { boxShadow: `0 0 0 4px ${free.skin.priceColor ?? "var(--accent)"}` } : null) }}
                    >
                      {renderPreview(frame)}
                      {!free?.skin.hideDescription && <span className={`truncate px-1 text-center font-semibold ${wide ? "text-xs" : "text-sm"}`}>{frame.name}</span>}
                      {active && (
                        <span className={`absolute flex items-center justify-center rounded-full bg-accent text-on-accent shadow-lg animate-pop-in ${wide ? "right-3 top-3 h-7 w-7" : "right-4 top-4 h-8 w-8"}`}><Icon name="check" className="h-4 w-4" strokeWidth={3} /></span>
                      )}
                    </motion.button>
                  );
                })}
              </div>
    </>
  );
  const subtitle = selectedPackage?.paperItems?.length ? `Opsional. Frame dipakai untuk semua cetakan: ${paperItemsSummary(selectedPackage.paperItems)}.` : "Opsional. Bisa lanjut tanpa frame.";
  const back = () => navigate(getPreviousRoute("frame", kioskFlow));

  // The tenant's own layout (UI Builder). The old screen builder's canvas keeps showing the built-in screen it edits.
  const design = frameDesign;
  if (design?.enabled && !positionable?.editMode) {
    return (
      <ScreenLayoutBoundary screenKey="frame">
        <div className="kinetic-page relative h-full min-h-0 w-full overflow-hidden">
          <FreeFrameLayout
            design={design}
            title={frameHeadline || "Pilih Frame"}
            subtitle={subtitle}
            filters={!loading && !loadError ? <>{orientationTabs}{categoryChips}</> : null}
            renderFrames={(block) => (
              <>
                {loadingNotice}
                {errorNotice}
                {!loading && !loadError && frameGrid({ skin: cardSkin(block), columns: block.columns || undefined })}
              </>
            )}
            chosen={
              selected && !noFrameSelected ? (
                <>
                  {renderPreview(selected, true, true)}
                  <p className="mt-2 max-w-full shrink-0 truncate text-center font-display text-lg font-semibold">{selected.name}</p>
                </>
              ) : (
                <div className="flex flex-col items-center gap-2 px-4 text-center">
                  <Icon name="frame" className="h-8 w-8 text-accent" />
                  <p className="font-display text-lg font-semibold">{noFrameSelected ? "Tanpa frame" : "Sentuh salah satu frame"}</p>
                </div>
              )
            }
            onBack={paymentDone ? null : back}
            onNoFrame={() => choose(true)}
            onNext={() => choose()}
            canContinue={Boolean(selected) || noFrameSelected}
          />
        </div>
      </ScreenLayoutBoundary>
    );
  }

  // "Butik": the strips stand in a row, the chosen one leans; arrows in the corners go back and on.
  if (butik && !positionable?.editMode) {
    const arrow = "flex h-[7vh] w-[9vh] items-center justify-center rounded-full bg-fg text-canvas transition active:scale-95 disabled:opacity-30";
    return (
      <ScreenLayoutBoundary screenKey="frame">
        <div className="kinetic-page relative flex h-full min-h-0 w-full flex-col overflow-hidden px-[5vw] pb-[5vh] pt-[5vh] text-fg">
          <header className="flex shrink-0 items-center justify-between gap-4"><BrandLogo />{clock.active && <TimerChip seconds={clock.remainingSeconds} />}</header>
          <div className="mt-[2vh] flex shrink-0 flex-col items-center gap-[1vh]">{orientationTabs}{categoryChips}</div>
          <div className="flex min-h-0 flex-1 items-center overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div className="mx-auto flex items-center gap-[4vw] px-[2vw] py-[4vh]">
              {loadingNotice}
              {errorNotice}
              {!loading && !loadError && visibleFrames.map((frame) => {
                const active = selectedId === frame.id;
                const ratio = frame.canvasWidth && frame.canvasHeight ? frame.canvasWidth / frame.canvasHeight : 2 / 3;
                return (
                  <button key={frame.id} type="button" onClick={() => setSelectedId(frame.id)} aria-pressed={active} aria-label={frame.name}
                    className={`shrink-0 rounded-[3px] bg-surface p-[0.8vh] transition duration-300 ${active ? "-rotate-3 scale-105 shadow-[0_28px_44px_rgba(20,24,33,0.2)]" : "opacity-80 shadow-sm"}`}
                    style={{ width: `calc(46vh * ${ratio} + 1.6vh)` }}>
                    {renderPreview(frame)}
                  </button>
                );
              })}
            </div>
          </div>
          <footer className="grid shrink-0 grid-cols-3 items-center">
            <div>{!paymentDone && <button type="button" onClick={back} aria-label="Kembali" className={arrow}><Icon name="arrow-left" className="h-[2.6vh] w-[2.6vh]" /></button>}</div>
            <button type="button" onClick={() => choose(true)} className="justify-self-center text-[2vh] text-muted underline underline-offset-4">Tanpa frame</button>
            <button type="button" onClick={() => choose()} disabled={!selected && !noFrameSelected} aria-label="Pilih frame ini" className={`${arrow} justify-self-end`}><Icon name="arrow-right" className="h-[2.6vh] w-[2.6vh]" /></button>
          </footer>
        </div>
      </ScreenLayoutBoundary>
    );
  }

  return (
    <ScreenLayoutBoundary screenKey="frame">
      <div className="kinetic-page relative flex h-full min-h-0 w-full flex-col">
        <StepProgress current="frame" />
        <div className={`shrink-0 px-6 md:px-10 ${wide ? "pb-2 pt-[112px]" : "pb-3 pt-20"}`}>
          <ScreenTitle compact={wide} title={frameHeadline || "Pilih Frame"} subtitle={subtitle} />
        </div>

        {loadingNotice}

        {errorNotice}

        {!loading && !loadError && (
          <>
            {orientationTabs}

            {categoryChips}

            <div className={`flex min-h-0 flex-1 gap-6 px-6 md:px-10 ${wide ? "pb-6" : "pb-0"}`}>
            <div className={`min-h-0 min-w-0 flex-1 overflow-y-auto ${wide ? "" : "pb-6"}`}>
              {frameGrid()}
            </div>

            {/* Wide screens: one big preview of the chosen frame, with the actions right under it (compact buttons —
                the old full-width bar stretched across the whole 1920px screen). */}
            {wide && (
              <aside className="glass-panel flex w-[clamp(420px,36vw,700px)] shrink-0 flex-col gap-4 rounded-[2rem] p-5">
                {/* The preview is sized from the space it has: a fixed share of the screen height used to spill over the buttons. */}
                <div className="flex min-h-0 flex-1 flex-col items-center justify-center" style={{ containerType: "size" }}>
                  {selected && !noFrameSelected ? (
                    <>
                      {renderPreview(selected, true, true)}
                      <p className="mt-2 max-w-full shrink-0 truncate text-center font-display text-xl font-semibold">{selected.name}</p>
                    </>
                  ) : (
                    <div className="flex flex-col items-center gap-3 px-6 text-center">
                      <span className="flex h-16 w-16 items-center justify-center rounded-3xl bg-accent/10 text-accent"><Icon name="frame" className="h-8 w-8" /></span>
                      <p className="font-display text-xl font-semibold">{noFrameSelected ? "Tanpa frame" : "Pilih frame di sebelah kiri"}</p>
                      <p className="k-desc text-sm text-muted">{noFrameSelected ? "Tanpa frame." : "Pilih frame untuk melihat pratinjau."}</p>
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center justify-between gap-3 border-t border-fg/10 pt-4">
                  <div className="[&_button]:!min-h-0 [&_button]:!gap-2 [&_button]:!px-[16px] [&_button]:!py-[10px] [&_button]:!text-[17px] [&_button]:whitespace-nowrap [&_svg]:!h-[18px] [&_svg]:!w-[18px]">{!paymentDone && <BackButton onClick={back} />}</div>
                  <div className="flex items-center gap-2">
                    <Positionable id="no-frame-button" type="system-button" label="Lanjut tanpa frame">
                      <button type="button" onClick={() => choose(true)} className="k-btn k-btn-ghost !min-h-0 !px-[14px] !py-[10px] !text-[17px] whitespace-nowrap">Tanpa frame</button>
                    </Positionable>
                    <Positionable id="next-button" type="system-button" label="Tombol Lanjut">
                      <button type="button" onClick={() => choose()} disabled={!selected && !noFrameSelected} className="k-btn k-btn-accent !min-h-0 !gap-2 !px-[20px] !py-[11px] !text-[17px] whitespace-nowrap">
                        Pilih frame ini
                        <Icon name="arrow-right" className="h-[18px] w-[18px]" />
                      </button>
                    </Positionable>
                  </div>
                </div>
              </aside>
            )}
            </div>
          </>
        )}

        {/* Action bar: always visible, so "what do I press now?" is never a question */}
        {/* Wide screens keep their buttons in the preview panel, which is not there when loading failed: show the bar then. */}
        {(!wide || (!loading && loadError)) && <div className="glass-panel shrink-0 rounded-none border-x-0 border-b-0 px-6 py-4 md:px-10">
          <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3">
            {!paymentDone && <BackButton onClick={back} />}
            <p className="hidden min-w-0 flex-1 truncate text-center text-sm text-muted xl:block">
              {noFrameSelected ? "Tanpa frame" : selected ? <>Dipilih: <strong className="text-fg">{selected.name}</strong></> : "Belum ada frame dipilih"}
            </p>
            <div className="flex items-center gap-3">
              <Positionable id="no-frame-button" type="system-button" label="Lanjut tanpa frame">
                <button type="button" onClick={() => choose(true)} className="k-btn">Tanpa frame</button>
              </Positionable>
              <Positionable id="next-button" type="system-button" label="Tombol Lanjut">
                <button type="button" onClick={() => choose()} disabled={!selected && !noFrameSelected} className="k-btn k-btn-accent k-btn-lg">
                  Lanjut
                  <Icon name="arrow-right" className="h-5 w-5" />
                </button>
              </Positionable>
            </div>
          </div>
        </div>}
      </div>
    </ScreenLayoutBoundary>
  );
}
