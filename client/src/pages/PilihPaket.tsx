import { PaperBundleRow } from "@/components/PaperPicker";
import { paperItemsSummary, paperSheetCount, paperShortLabel } from "@/lib/printLayout";
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { AnimatePresence, motion } from "framer-motion";
import { api } from "@/lib/api";
import { useKioskSession, type Package } from "@/lib/sessionStore";
import { cachePackages, isBrowserOnline, readCachedPackages } from "@/lib/offlineStore";
import { isEventActive, useBoothConfig } from "@/lib/boothConfigStore";
import { getNextRoute, getPreviousRoute } from "@/lib/kioskFlow";
import { ScreenLayoutBoundary } from "@/lib/screenBuilder/ScreenLayoutBoundary";
import { usePositionableContext } from "@/lib/screenBuilder/PositionableContext";
import { BackButton, KioskPage, ScreenTitle, Spinner } from "@/components/kiosk/KioskUI";
import { Icon } from "@/components/kiosk/Icons";
import { usePaidGuard } from "@/lib/usePaidGuard";
import { resolvePackageLayout } from "@/lib/kioskStyles";
import FreePackagesLayout, { cardSkin, type CardSkin } from "@/components/kiosk/FreePackagesLayout";

const EVENT_PACKAGE_ID = "event-session";

function formatIDR(v: string | number) {
  return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(Number(v));
}

export interface PrintOption { enabled: boolean; label: string; price: number; max: number }
type ChooseFn = (pkg: Package, extras: string[], printQty: number) => void;

/**
 * "Tambah print": a pop-up after a package is picked, or — with one price for the whole booth (`asPage`) — the only thing the
 * customer sees, standing where the package list would be.
 */
function PrintSheet({ pkg, option, onCancel, onConfirm, asPage = false }: { pkg: Package; option: PrintOption; onCancel: () => void; onConfirm: (qty: number) => void; asPage?: boolean }) {
  // The big number is the TOTAL sheets that get printed (starts at what the package already includes), so it never
  // reads "0 prints" when the package does include one. `qty` stays the number of paid extras.
  const included = Math.max(1, paperSheetCount(pkg.paperItems));
  const [qty, setQty] = useState(0);
  const sheets = included + qty;
  const total = Number(pkg.price) + qty * option.price;
  const btn = "flex h-14 w-14 items-center justify-center rounded-full border-2 border-fg/15 bg-canvas text-2xl font-bold transition active:scale-90 disabled:opacity-35";
  const quick = Array.from({ length: Math.min(option.max, 5) + 1 }, (_, i) => i);
  return (
    <motion.div className={asPage ? "flex w-full justify-center" : "fixed inset-0 z-[60] flex items-end justify-center"} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} {...(asPage ? {} : { role: "dialog", "aria-modal": true })} aria-label={option.label || "Tambah print"}>
      {!asPage && <button type="button" aria-label="Tutup" onClick={onCancel} className="absolute inset-0 bg-black/50 backdrop-blur-sm" />}
      <motion.div
        initial={asPage ? { y: 24 } : { y: "100%" }}
        animate={{ y: 0 }}
        exit={asPage ? { y: 0 } : { y: "100%" }}
        transition={{ type: "spring", damping: 30, stiffness: 320 }}
        className={`glass-solid relative w-full max-w-[40rem] px-6 pb-6 pt-3 shadow-2xl md:px-8 ${asPage ? "rounded-[2rem]" : "rounded-t-[2rem]"}`}
        style={{ background: "var(--kiosk-surface, #fff)" }}
      >
        {!asPage && <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-fg/20" />}
        <div className={`flex items-start justify-between gap-4 ${asPage ? "pt-3" : ""}`}>
          <div className="min-w-0">
            <h3 className="font-display text-2xl font-semibold tracking-tight">Mau cetak lebih banyak?</h3>
            <p className="mt-1 inline-flex items-center gap-2 rounded-full bg-accent/12 px-3 py-1 text-sm font-semibold text-accent">
              <Icon name="check" className="h-4 w-4" />
              Paket {pkg.name} sudah termasuk {pkg.paperItems?.length ? paperItemsSummary(pkg.paperItems) : "1 print 4R"}
            </p>
            <p className="mt-1.5 text-sm text-muted">Print tambahan {formatIDR(option.price)} per lembar{pkg.paperItems?.length ? ` ${paperShortLabel(pkg.paperItems[0].size)}` : ""} · maks {option.max}</p>
          </div>
          {asPage
            ? <p className="shrink-0 text-right font-display text-3xl font-semibold tracking-tight text-accent">{Number(pkg.price) === 0 ? "Gratis" : formatIDR(pkg.price)}</p>
            : <button type="button" onClick={onCancel} aria-label="Batal" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-fg/10 text-lg font-bold">✕</button>}
        </div>

        <div className="mt-5 flex items-center justify-center gap-6">
          <button type="button" aria-label="Kurangi print" onClick={() => setQty(Math.max(0, qty - 1))} disabled={qty <= 0} className={btn}>−</button>
          <div className="w-32 text-center">
            <motion.span key={sheets} initial={{ scale: 1.25 }} animate={{ scale: 1 }} className="block font-display text-6xl font-semibold tabular-nums">{sheets}</motion.span>
            <span className="text-xs font-bold uppercase tracking-wider text-muted">lembar dicetak</span>
          </div>
          <button type="button" aria-label="Tambah print" onClick={() => setQty(Math.min(option.max, qty + 1))} disabled={qty >= option.max} className={btn}>+</button>
        </div>

        {quick.length > 1 && (
          <div className="mt-4 flex justify-center gap-2">
            {quick.map((n) => (
              <button key={n} type="button" onClick={() => setQty(n)} aria-pressed={qty === n} className={`h-10 min-w-[2.5rem] rounded-full border px-3 text-sm font-semibold transition ${qty === n ? "border-accent bg-accent text-on-accent" : "border-fg/15 bg-fg/5"}`}>{included + n}</button>
            ))}
          </div>
        )}

        <div className="mt-5 flex items-center justify-between rounded-2xl bg-fg/[0.06] px-5 py-3">
          <span className="text-sm font-bold uppercase tracking-wider text-muted">Total bayar{qty > 0 ? ` (+${formatIDR(qty * option.price)})` : ""}</span>
          <motion.span key={total} initial={{ scale: 1.12 }} animate={{ scale: 1 }} className="font-display text-2xl font-semibold tabular-nums">{Number(pkg.price) === 0 && qty === 0 ? "Gratis" : formatIDR(total)}</motion.span>
        </div>

        <button type="button" onClick={() => onConfirm(qty)} className="k-btn k-btn-accent k-btn-lg mt-4 w-full">
          {qty > 0 ? `Lanjut: ${sheets} print (${qty} tambahan)` : `Lanjut dengan ${sheets} print`}
          <Icon name="arrow-right" className="h-5 w-5" />
        </button>
      </motion.div>
    </motion.div>
  );
}

const PLAIN_CARD = "shadow-lg";
const choiceClass = (skin: CardSkin | undefined, base: string) => (skin?.button ? `inline-flex items-center justify-center gap-2 font-semibold shadow-lg ${base} px-6 py-3` : `k-btn k-btn-accent ${base}`);

function Feature({ icon, label }: { icon: string; label: string }) {
  return (
    <li className="flex items-center gap-3 text-sm md:text-base landscape:gap-2 landscape:text-sm">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/12 text-accent">
        <Icon name={icon} className="h-4 w-4" />
      </span>
      {label}
    </li>
  );
}

function PackageCard({ pkg, index, onChoose, skin }: { pkg: Package; index: number; onChoose: ChooseFn; skin?: CardSkin }) {
  const [selectedExtras, setSelectedExtras] = useState<string[]>([]);
  const extras = pkg.extraPrints ?? [];
  const extrasTotal = extras.filter((e) => selectedExtras.includes(e.id)).reduce((sum, e) => sum + Number(e.price), 0);
  const total = Number(pkg.price) + extrasTotal ;
  const isFree = Number(pkg.price) === 0 && total === 0;

  const toggleExtra = (id: string) => setSelectedExtras((prev) => (prev.includes(id) ? prev.filter((e) => e !== id) : [...prev, id]));

  return (
    <motion.article
      initial={{ opacity: 0, y: 28 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.08, duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      className={`${skin?.card ? PLAIN_CARD : "glass-panel"} kinetic-card-hover relative flex h-full flex-col overflow-hidden rounded-[2rem] text-left`}
      style={skin?.card}
    >
      {pkg.thumbnailUrl && !skin?.hideImage && (
        <div className="h-36 shrink-0 overflow-hidden landscape:h-20">
          <img src={pkg.thumbnailUrl} alt="" className="h-full w-full object-cover" />
        </div>
      )}
      <div className="flex flex-1 flex-col p-7 md:p-8 landscape:p-4 landscape:md:p-5">
        <h2 className="font-display text-2xl font-semibold tracking-tight md:text-3xl landscape:text-xl landscape:md:text-2xl">{pkg.name}</h2>
        {pkg.description && !skin?.hideDescription && <p className="mt-1.5 text-sm text-muted md:text-base landscape:mt-0.5 landscape:text-sm">{pkg.description}</p>}

        <p className="mt-5 font-display text-3xl font-semibold tracking-tight text-accent md:text-4xl landscape:mt-2 landscape:text-2xl landscape:md:text-3xl" style={{ color: skin?.priceColor }}>{isFree ? "Gratis" : formatIDR(pkg.price)}</p>

        {!skin?.hideFeatures && <ul className="mt-6 flex flex-col gap-3 landscape:mt-2 landscape:flex-row landscape:flex-wrap landscape:gap-x-4 landscape:gap-y-1">
          <Feature icon="camera" label={`${pkg.photoCount} foto`} />
          {pkg.hasGif && <Feature icon="gif" label="GIF animasi" />}
          {pkg.hasVideo && <Feature icon="video" label="Video singkat" />}
          {pkg.hasStopMotion && <Feature icon="video" label="Video stop motion" />}
          <span className="k-desc contents"><Feature icon="download" label="Unduh lewat QR code" /></span>
        </ul>}
        <PaperBundleRow items={pkg.paperItems} className="mt-4 landscape:mt-2" />

        {/* Extras are shown up front (they used to hide behind a collapsed row that customers never opened) */}
        {extras.length > 0 && (
          <div className="mt-6 rounded-2xl border border-fg/10 bg-fg/5 p-4 landscape:mt-3 landscape:p-3">
            <p className="mb-3 text-xs font-bold uppercase tracking-wider text-muted">Tambahan (opsional)</p>
            <div className="flex flex-col gap-2">
              {extras.map((extra) => {
                const checked = selectedExtras.includes(extra.id);
                return (
                  <button
                    key={extra.id}
                    type="button"
                    onClick={() => toggleExtra(extra.id)}
                    aria-pressed={checked}
                    className={`flex min-h-[3rem] items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm transition ${checked ? "border-accent bg-accent/10" : "border-fg/10 bg-canvas/50 hover:border-fg/25"}`}
                  >
                    <span className="flex items-center gap-3">
                      <span className={`flex h-5 w-5 items-center justify-center rounded-md border-2 ${checked ? "border-accent bg-accent text-on-accent" : "border-fg/30"}`}>
                        {checked && <Icon name="check" className="h-3 w-3" strokeWidth={3.5} />}
                      </span>
                      {extra.name}
                    </span>
                    <span className="font-semibold text-accent" style={{ color: skin?.priceColor }}>+{formatIDR(extra.price)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="mt-auto pt-7 landscape:pt-3"><button type="button" onClick={() => onChoose(pkg, selectedExtras, 0)} className={choiceClass(skin, "k-btn-lg w-full landscape:!min-h-[3rem] landscape:!py-2")} style={skin?.button}>
          {skin?.buttonLabel ?? "Pilih paket ini"}
          {total !== Number(pkg.price) && <span className="rounded-full bg-white/20 px-2.5 py-0.5 text-sm">{formatIDR(total)}</span>}
          <Icon name="arrow-right" className="h-5 w-5" />
        </button></div>
      </div>
    </motion.article>
  );
}

/** "Daftar" layout: one compact row per package, add-ons as chips — fastest to scan, used by the Minimalis style. */
function PackageRow({ pkg, index, onChoose, skin }: { pkg: Package; index: number; onChoose: ChooseFn; skin?: CardSkin }) {
  const [selectedExtras, setSelectedExtras] = useState<string[]>([]);
  const extras = pkg.extraPrints ?? [];
  const extrasTotal = extras.filter((e) => selectedExtras.includes(e.id)).reduce((sum, e) => sum + Number(e.price), 0);
  const total = Number(pkg.price) + extrasTotal ;
  const isFree = Number(pkg.price) === 0 && total === 0;
  const toggleExtra = (id: string) => setSelectedExtras((prev) => (prev.includes(id) ? prev.filter((e) => e !== id) : [...prev, id]));
  const included = [`${pkg.photoCount} foto`, pkg.hasGif && "GIF", pkg.hasVideo && "Video", pkg.hasStopMotion && "Stop motion"].filter(Boolean).join("  ·  ");

  return (
    <motion.article
      initial={{ opacity: 0, x: -20 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ delay: index * 0.07, duration: 0.4, ease: [0.22, 1, 0.36, 1] }}
      className={`${skin?.card ? PLAIN_CARD : "glass-panel"} flex w-full flex-col gap-4 rounded-3xl p-5 text-left md:flex-row md:items-center md:gap-6 md:p-6`}
      style={skin?.card}
    >
      {pkg.thumbnailUrl && !skin?.hideImage && <img src={pkg.thumbnailUrl} alt="" className="h-24 w-full shrink-0 rounded-2xl object-cover md:h-28 md:w-28" />}
      <div className="min-w-0 flex-1">
        <h2 className="font-display text-2xl font-semibold tracking-tight md:text-3xl">{pkg.name}</h2>
        {!skin?.hideFeatures && <p className="mt-1 text-sm font-semibold text-accent md:text-base" style={{ color: skin?.priceColor }}>{included}</p>}
        <PaperBundleRow items={pkg.paperItems} className="mt-3" />
        {pkg.description && !skin?.hideDescription && <p className="mt-1 text-sm text-muted md:text-base">{pkg.description}</p>}
        {extras.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {extras.map((extra) => {
              const checked = selectedExtras.includes(extra.id);
              return (
                <button key={extra.id} type="button" onClick={() => toggleExtra(extra.id)} aria-pressed={checked} className={`flex min-h-[2.5rem] items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm transition ${checked ? "border-accent bg-accent/10 font-semibold" : "border-fg/15 hover:border-fg/35"}`}>
                  <span className={`flex h-4 w-4 items-center justify-center rounded-full border-2 ${checked ? "border-accent bg-accent text-on-accent" : "border-fg/30"}`}>{checked && <Icon name="check" className="h-2.5 w-2.5" strokeWidth={4} />}</span>
                  {extra.name} <span className="text-accent" style={{ color: skin?.priceColor }}>+{formatIDR(extra.price)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between gap-5 md:flex-col md:items-end md:gap-3">
        <p className="font-display text-3xl font-semibold tracking-tight md:text-4xl" style={{ color: skin?.priceColor }}>{isFree ? "Gratis" : formatIDR(total)}</p>
        <button type="button" onClick={() => onChoose(pkg, selectedExtras, 0)} className={choiceClass(skin, "")} style={skin?.button}>
          {skin?.buttonLabel ?? "Pilih"} <Icon name="arrow-right" className="h-5 w-5" />
        </button>
      </div>
    </motion.article>
  );
}

/** One-price mode: no package list. The booth sells a single package; the customer only chooses how many extra prints. */
function SinglePriceCard({ pkg, onChoose, skin }: { pkg: Package; onChoose: ChooseFn; skin?: CardSkin }) {
  const total = Number(pkg.price) ;
  const included = [`${pkg.photoCount} foto`, pkg.hasGif && "GIF", pkg.hasVideo && "Video", pkg.hasStopMotion && "Stop motion"].filter(Boolean) as string[];
  return (
    <motion.article initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }} className={`${skin?.card ? PLAIN_CARD : "glass-panel"} flex w-full max-w-[34rem] flex-col gap-5 rounded-[2rem] p-7 text-center md:p-9 landscape:gap-3 landscape:p-5`} style={skin?.card}>
      {pkg.thumbnailUrl && !skin?.hideImage && <img src={pkg.thumbnailUrl} alt="" className="mx-auto h-36 w-full rounded-2xl object-cover landscape:h-24" />}
      <div>
        <h2 className="font-display text-3xl font-semibold tracking-tight md:text-4xl landscape:text-2xl">{pkg.name}</h2>
        {pkg.description && !skin?.hideDescription && <p className="mt-1.5 text-sm text-muted md:text-base">{pkg.description}</p>}
        <p className="mt-3 font-display text-5xl font-semibold tracking-tight text-accent landscape:text-4xl" style={{ color: skin?.priceColor }}>{Number(pkg.price) === 0 ? "Gratis" : formatIDR(pkg.price)}</p>
        {!skin?.hideFeatures && <p className="mt-2 text-sm font-semibold text-muted">{included.join("  ·  ")}</p>}
        <PaperBundleRow items={pkg.paperItems} className="mt-4 justify-center" />
      </div>
      <button type="button" onClick={() => onChoose(pkg, [], 0)} className={choiceClass(skin, "k-btn-lg w-full")} style={skin?.button}>
        {skin?.buttonLabel ?? "Mulai foto"} <Icon name="arrow-right" className="h-5 w-5" />
      </button>
    </motion.article>
  );
}

export default function PilihPaket() {
  const [, navigate] = useLocation();
  usePaidGuard();
  const [packages, setPackages] = useState<Package[]>([]);
  const [loading, setLoading] = useState(true);
  const { selectedPackage, setPackage, setSelectedExtras } = useKioskSession();
  const [printOption, setPrintOption] = useState<PrintOption | null>(null);
  const [printLoaded, setPrintLoaded] = useState(false);
  useEffect(() => { api.getPrintingConfig().then((result) => setPrintOption(result ?? null)).catch(() => setPrintOption(null)).finally(() => setPrintLoaded(true)); }, []);
  // True when the customer came BACK here from a later step (a choice was already made when this screen opened).
  const [cameBack] = useState(() => Boolean(useKioskSession.getState().selectedPackage));
  const boothConfig = useBoothConfig((state) => state.config);
  const offlineModeEnabled = boothConfig.offlineModeEnabled;
  const eventActive = isEventActive(boothConfig);
  // An event with its own way in (free, voucher, or one price) never shows the package menu.
  const eventPrice = eventActive && !boothConfig.eventFreeEntry && !boothConfig.eventVoucherOnly ? boothConfig.eventEntryPrice : 0;
  const eventCoversEntry = eventActive && (boothConfig.eventFreeEntry || boothConfig.eventVoucherOnly || eventPrice > 0);
  const packageLayout = resolvePackageLayout(boothConfig);
  // Mounted inside the WYSIWYG editor (ScreenBuilder.tsx) too — if this tenant has an event live, the
  // auto-redirect below would otherwise bounce the admin straight out of the editor.
  const positionable = usePositionableContext();

  useEffect(() => {
    // Only a free or voucher-entry event replaces the packages; a paid event keeps the booth's packages and prices.
    if (positionable?.editMode || !eventCoversEntry || selectedPackage?.id === EVENT_PACKAGE_ID) return;
    const eventPhotoCount = boothConfig.eventMaxPhotosPerSession > 0 ? boothConfig.eventMaxPhotosPerSession : Math.max(1, boothConfig.maxPhotosPerSession);
    setPackage({
      id: EVENT_PACKAGE_ID,
      name: boothConfig.eventName || "Event Session",
      price: String(eventPrice),
      photoCount: eventPhotoCount,
      hasGif: boothConfig.eventHasGif,
      hasVideo: boothConfig.eventHasVideo,
      extraPrints: [],
    });
    setSelectedExtras([]);
    navigate(getNextRoute("packages", boothConfig.kioskFlow));
  }, [boothConfig, eventCoversEntry, eventPrice, navigate, selectedPackage, setPackage, setSelectedExtras, positionable?.editMode]);

  useEffect(() => {
    let cancelled = false;

    // Stale-while-revalidate: show the cached copy instantly, refresh quietly underneath.
    const cachedFirst = readCachedPackages<Package>();
    if (cachedFirst.length > 0) {
      setPackages(cachedFirst);
      setLoading(false);
    }

    // First-ever load: a slow DB/venue wifi can take far longer than a customer will wait — fall back to cache.
    const timeoutId = window.setTimeout(() => {
      if (cancelled || cachedFirst.length > 0) return;
      const cached = readCachedPackages<Package>();
      if (cached.length > 0) {
        setPackages(cached);
        setLoading(false);
      }
    }, 6000);

    api.getPackages()
      .then((result) => {
        if (cancelled) return;
        setPackages(result ?? []);
        cachePackages(result ?? []);
      })
      .catch(() => {
        if (!cancelled && cachedFirst.length === 0) setPackages(readCachedPackages<Package>());
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, []);

  // One-price mode: show just the configured package (if it is still available), otherwise fall back to the normal list.
  const singlePackage = boothConfig.kioskFlow.mode === "single" && boothConfig.kioskFlow.singlePackageId
    ? packages.find((pkg) => pkg.id === boothConfig.kioskFlow.singlePackageId) ?? null
    : null;

  const [printPrompt, setPrintPrompt] = useState<{ pkg: Package; extraIds: string[] } | null>(null);
  /** A card was tapped: if extra prints are on sale, ask first in a pop-up; otherwise go straight on. */
  const requestChoose: ChooseFn = (pkg, extraIds) => {
    if (printOption?.enabled && printOption.max >= 1) setPrintPrompt({ pkg, extraIds });
    else choose(pkg, extraIds, 0);
  };

  const choose: ChooseFn = (pkg, extraIds, printQty) => {
    setPackage(pkg);
    const chosen: { id: string; name: string; price: number; qty?: number }[] = (pkg.extraPrints ?? []).filter((extra) => extraIds.includes(extra.id));
    // Extra print copies ride along as one line item: the server re-prices it from the tenant's own setting, this only shows it.
    if (printOption?.enabled && printQty > 0) {
      const qty = Math.min(printQty, printOption.max);
      chosen.push({ id: "print-qty", name: `${printOption.label || "Tambah print"} ×${qty}`, price: qty * printOption.price, qty });
    }
    setSelectedExtras(chosen);
    // A server session created for an earlier choice carries the earlier total: the payment screen must make a new one.
    const current = useKioskSession.getState();
    if (current.sessionId && !current.paymentDone) useKioskSession.setState({ sessionId: null });
    navigate(getNextRoute("packages", boothConfig.kioskFlow));
  };

  // One price for the booth: no package list at all. With extra prints on sale the customer lands straight on "how many prints";
  // without them there is nothing to ask, so go on to the next step (but not again when they come back, which would trap them).
  const onePriceActive = !eventCoversEntry && !!singlePackage && !positionable?.editMode;
  const printsOnSale = Boolean(printOption?.enabled && printOption.max >= 1);
  const skipAhead = onePriceActive && !loading && printLoaded && printOption !== null && !printsOnSale && !cameBack;
  useEffect(() => {
    if (skipAhead && singlePackage) choose(singlePackage, [], 0);
  }, [skipAhead, singlePackage?.id]);

  /** Event banner, loading / empty / offline notices and the packages, used by the built-in and the free layout. */
  const packageList = (layout: typeof packageLayout, skin?: CardSkin, columns?: number) => (
    <>
        {eventActive && (
          <div className="rounded-2xl border border-emerald-400/30 bg-emerald-500/10 px-5 py-3 text-center text-sm text-emerald-700">
            <span className="font-semibold">{boothConfig.eventName || "Event aktif"}</span> · {boothConfig.eventFreeEntry ? "Semua paket gratis di event ini" : boothConfig.eventVoucherOnly ? "Masuk dengan voucher event" : "Event sedang berlangsung"}
          </div>
        )}

        {loading && (
          <div className="flex items-center gap-3 text-muted">
            <Spinner />
            <span>Memuat paket…</span>
          </div>
        )}
        {!loading && packages.length === 0 && (
          <div className="glass-panel flex max-w-md flex-col items-center gap-3 rounded-3xl p-8 text-center">
            <Icon name="warning" className="h-8 w-8 text-accent" />
            <p className="font-display text-xl font-semibold">Paket belum tersedia</p>
            <p className="text-sm text-muted">Mohon hubungi petugas booth untuk menyiapkan paket foto.</p>
          </div>
        )}

        {!isBrowserOnline() && offlineModeEnabled && (
          <p className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-2 text-center text-sm text-amber-700">Mode offline aktif. Paket terakhir tersimpan di perangkat.</p>
        )}

        {!eventCoversEntry && singlePackage && (
          <SinglePriceCard pkg={singlePackage} onChoose={requestChoose} skin={skin} />
        )}
        {!eventCoversEntry && !singlePackage && layout === "list" && (
          <div className="flex w-full max-w-[1100px] flex-col gap-4">
            {packages.map((pkg, i) => <PackageRow key={pkg.id} pkg={pkg} index={i} onChoose={requestChoose} skin={skin} />)}
          </div>
        )}
        {!eventCoversEntry && !singlePackage && layout === "carousel" && (
          <>
            <div className="pkg-carousel">
              {packages.map((pkg, i) => (
                <div key={pkg.id} className="pkg-slot flex">
                  <div className="w-full"><PackageCard pkg={pkg} index={i} onChoose={requestChoose} skin={skin} /></div>
                </div>
              ))}
            </div>
            {packages.length > 1 && <p className="-mt-4 flex items-center gap-2 text-sm text-muted"><Icon name="arrow-left" className="h-4 w-4" /> Geser untuk melihat paket lain <Icon name="arrow-right" className="h-4 w-4" /></p>}
          </>
        )}
        {!eventCoversEntry && !singlePackage && layout === "grid" && (
          // Tablet tegak muat 2 kolom: kartu ganjil yang tersisa ditaruh di tengah (mulai 700px, di bawah itu cuma 1 kolom).
          <div className="grid w-full max-w-[1500px] items-stretch gap-6 tablet:portrait:min-[700px]:[&>*:last-child:nth-child(odd)]:col-span-2 tablet:portrait:min-[700px]:[&>*:last-child:nth-child(odd)]:max-w-[calc(50%-0.75rem)]" style={{ gridTemplateColumns: columns ? `repeat(${columns}, minmax(0, 1fr))` : "repeat(auto-fit, minmax(min(100%, 17rem), 1fr))" }}>
            {packages.map((pkg, i) => (
              <div key={pkg.id} className="pkg-slot mx-auto w-full max-w-[34rem]">
                <PackageCard pkg={pkg} index={i} onChoose={requestChoose} skin={skin} />
              </div>
            ))}
          </div>
        )}
    </>
  );

  const printSheet = (
    <AnimatePresence>
      {printPrompt && printOption && (
        <PrintSheet key="print-sheet" pkg={printPrompt.pkg} option={printOption} onCancel={() => setPrintPrompt(null)} onConfirm={(qty) => { const { pkg, extraIds } = printPrompt; setPrintPrompt(null); choose(pkg, extraIds, qty); }} />
      )}
    </AnimatePresence>
  );

  const back = () => navigate(getPreviousRoute("packages", boothConfig.kioskFlow));

  if (onePriceActive && singlePackage && (printsOnSale || skipAhead || !printLoaded)) {
    return (
      <KioskPage step="packages">
        <ScreenTitle title={singlePackage.name} />
        {printsOnSale && printOption
          ? <PrintSheet asPage pkg={singlePackage} option={printOption} onCancel={back} onConfirm={(qty) => choose(singlePackage, [], qty)} />
          : <div className="flex items-center gap-3 text-muted"><Spinner /><span>Menyiapkan…</span></div>}
        <BackButton onClick={back} label="Kembali ke awal" />
      </KioskPage>
    );
  }

  // The tenant's own layout (UI Builder). The old screen builder's canvas keeps showing the built-in screen it edits.
  const design = boothConfig.packagesDesign;
  if (design?.enabled && !positionable?.editMode) {
    return (
      <>
        <FreePackagesLayout
          design={design}
          headline={boothConfig.packageHeadline || "Pilih Paket"}
          onBack={back}
          renderList={(block) => packageList(block.cardLayout ?? packageLayout, cardSkin(block), block.columns || undefined)}
        />
        {printSheet}
      </>
    );
  }

  return (
    <ScreenLayoutBoundary screenKey="packages">
      <KioskPage step="packages">
        <ScreenTitle title={boothConfig.packageHeadline || "Pilih Paket"} />

        {packageList(packageLayout)}

        <BackButton onClick={back} label="Kembali ke awal" />
      </KioskPage>
      {printSheet}
    </ScreenLayoutBoundary>
  );
}
