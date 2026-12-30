import DesignScopeBar from "@/components/DesignScopeBar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pushConfigNow, syncBoothConfigFromServer } from "@/lib/boothConfigStore";
import { Link } from "wouter";
import { api } from "@/lib/api";
import { isViewOnlyAdmin, setAdminToken } from "@/lib/api";
import { useBoothConfig } from "@/lib/boothConfigStore";
import PrintPreviewModal from "@/components/PrintPreviewModal";
import { panel } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import UpdateNotice from "@/components/UpdateNotice";
import { useUpdaterStatus } from "@/lib/useUpdaterStatus";
import Spinner from "@/components/Spinner";
import TrendChart from "@/components/TrendChart";
import WithdrawalPanel from "@/components/WithdrawalPanel";
import AdminPlaceholder from "./AdminPlaceholder";
import CrmPanel from "@/components/CrmPanel";
import EventManager from "@/components/EventManager";
import LiveMonitorPanel from "@/components/LiveMonitorPanel";
import ReadinessCard from "@/components/ReadinessCard";
import GalleryProfile from "./GalleryProfile";
import KioskKeys from "./KioskKeys";
import KioskFlowSettings from "./KioskFlowSettings";
import AdvanceKiosk from "./AdvanceKiosk";
import PaymentSettings from "./PaymentSettings";
import VoucherManagement from "./VoucherManagement";
import DailyIncomePanel from "@/components/finance/DailyIncomePanel";
import TransactionHistory from "@/components/finance/TransactionHistory";
import BoothPricePanel from "@/components/finance/BoothPricePanel";
import RevenueSharePanel from "@/components/finance/RevenueSharePanel";
import AdditionalPrintCard from "@/components/AdditionalPrintCard";
import CashierPanel from "@/components/cashier/CashierPanel";
import { ownerApi } from "@/lib/financeApi";
import CameraSettings from "./CameraSettings";
import PrinterSettings from "./PrinterSettings";
import OperatorAccessSettings from "./OperatorAccessSettings";
import { Icon } from "@/components/kiosk/Icons";
import { BrandLogo } from "@/components/BrandLogo";
import { AdminKeyboardToggle, AdminThemeToggle } from "@/components/AdminControls";
import AdminNotificationBell from "@/components/AdminNotificationBell";
import CameraConnectionNotifier from "@/components/CameraConnectionNotifier";
import HelpChatButton from "@/components/HelpChatButton";
import NetProgressBar from "@/components/NetProgressBar";
import SetupGuideCard from "@/components/SetupGuideCard";
import PhoneLinkModal from "@/components/PhoneLinkModal";
import AppTour from "@/components/AppTour";
import { TOUR_STEPS, pendingTour, type TourStep } from "@/lib/tourSteps";
import type { StudiodoUpdaterStatus } from "@/types/electron";

type Section = "monitor" | "control" | "kiosk" | "events" | "cashier" | "finance" | "crm" | "media";
// Menus that used to be separate and now live as tabs inside another one (old tour steps / saved sessions still use these ids).
const LEGACY_SECTIONS = { advance: ["control", "design"], flow: ["control", "flow"], gallery: ["control", "gallery"], traffic: ["monitor", "stats"] } as const;
type LegacySection = keyof typeof LEGACY_SECTIONS;
const sections: { id: Section; label: string; icon: string; group: string; hint: string }[] = [
  { id: "monitor", label: "Beranda", icon: "dashboard", group: "Operasional", hint: "Semua booth dalam satu layar, plus statistik sesi per hari." },
  { id: "kiosk", label: "Perangkat Booth", icon: "monitor", group: "Operasional", hint: "Kunci booth, kamera, printer, dan akses operator di PC booth." },
  { id: "events", label: "Event", icon: "ticket", group: "Operasional", hint: "Atur event per booth, jadwal, dan kuota. Setiap event punya dashboard sendiri." },
  { id: "control", label: "Tampilan Kiosk", icon: "sliders", group: "Tampilan", hint: "Tema, desain tiap layar, urutan layar, dan galeri publik. Pratinjau memakai kiosk asli." },
  { id: "cashier", label: "Kasir", icon: "ticket", group: "Bisnis", hint: "Terima pembayaran cash, buat invoice dan kode booth, kelola shift dan akun crew." },
  { id: "finance", label: "Finance", icon: "wallet", group: "Bisnis", hint: "Penghasilan, transaksi, harga paket, voucher, penarikan, dan bagi hasil." },
  { id: "crm", label: "Pelanggan", icon: "users", group: "Bisnis", hint: "Semua pelanggan di satu tempat: hubungi lewat WhatsApp, catatan, label, dan riwayat sesi." },
  { id: "media", label: "Foto & Video", icon: "folder", group: "Bisnis", hint: "Semua foto, GIF, dan video dari setiap sesi, bisa difilter per booth." },
];
const sectionGroups = ["Operasional", "Tampilan", "Bisnis"];
const money = (value: number) => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value);

function Metric({ label, value, detail, icon = "chart" }: { label: string; value: string; detail?: string; icon?: string }) {
  return (
    <div className={panel}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-[.14em] text-fg/45">{label}</p>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent"><Icon name={icon} className="h-[18px] w-[18px]" /></span>
      </div>
      <p className="mt-3 font-display text-3xl font-semibold tracking-tight">{value}</p>
      {detail && <p className="mt-1.5 text-xs font-medium text-accent">{detail}</p>}
    </div>
  );
}

function CompactStat({ label, value, detail, icon = "chart" }: { label: string; value: string; detail?: string; icon?: string }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-fg/10 bg-surface px-4 py-3 shadow-glass">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent"><Icon name={icon} className="h-[18px] w-[18px]" /></span>
      <div className="min-w-0">
        <p className="text-[10px] font-semibold uppercase tracking-[.14em] text-fg/45">{label}</p>
        <p className="truncate font-display text-xl font-semibold leading-tight tracking-tight">{value}</p>
        {detail && <p className="truncate text-[11px] font-medium text-accent">{detail}</p>}
      </div>
    </div>
  );
}

// Shown only for the very first overview load — before this, the dashboard
// briefly rendered real (misleadingly empty/"0") content while the initial
// api.getAdminOverview() was still in flight.
function OverviewSkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={panel}>
            <div className="h-3 w-20 animate-pulse rounded bg-fg/10" />
            <div className="mt-4 h-8 w-16 animate-pulse rounded bg-fg/10" />
          </div>
        ))}
      </div>
      <div className={`${panel} h-64 animate-pulse`} />
    </div>
  );
}

type MeInfo = {
  tenantId?: string;
  subscriptionEndsAt: string | null;
  status: string | null;
  gracePeriodDays: number;
  renewalWhatsapp: string | null;
  renewalCheckoutUrl: string | null;
  portalUrl?: string;
  licenses?: { activeKeys: number; paid: number; trial: number; unpaid: number; locked: number; expiringSoon: number; nearestEndsAt: string | null };
} | null;

// Only shown once subscriptionEndsAt is within 14 days (or already past) — Fase 6
// made this grace-period-aware and tied to real enforcement (see
// server/middleware/requireActiveSubscription.ts): the two most urgent tiers below
// now describe something that's actually about to happen or already happening, not
// just a cosmetic countdown.
function SubscriptionBanner({ me }: { me: MeInfo }) {
  const [dismissed, setDismissed] = useState(false);
  if (!me) return null;
  const suspended = me.status === "suspended";
  const lic = me.licenses;
  // Newer servers report per-booth licences: say how many booths need attention rather than one account-wide countdown.
  if (lic && !suspended) {
    const needAttention = lic.locked + lic.expiringSoon;
    if (needAttention === 0 && lic.unpaid === 0) return null;
    if (dismissed && lic.locked === 0) return null;
    const parts = [
      lic.locked > 0 ? `${lic.locked} booth terkunci` : null,
      lic.expiringSoon > 0 ? `${lic.expiringSoon} booth berakhir dalam 7 hari` : null,
      lic.trial > 0 ? `${lic.trial} booth masih trial` : null,
    ].filter(Boolean);
    const urgent = lic.locked > 0;
    return (
      <div className={`mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-4 ${urgent ? "border-red-400/30 bg-red-500/10" : "border-amber-400/30 bg-amber-500/10"}`}>
        <div>
          <p className={`text-sm font-semibold ${urgent ? "text-red-200" : "text-amber-200"}`}>{parts.join(" · ") || "Ada booth yang belum berlangganan"}</p>
          <p className="mt-1 text-xs text-fg/50">Satu booth = satu langganan. Kelola dan bayar semua booth sekaligus di dashboard web (ada potongan harga untuk banyak booth).</p>
        </div>
        <div className="flex items-center gap-2">
          <a href={me.portalUrl ?? "https://www.studiodo.id/portal/booth"} target="_blank" rel="noreferrer" className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold">Kelola langganan</a>
          {!urgent && <button type="button" onClick={() => setDismissed(true)} className="text-sm text-fg/40 hover:text-fg/70">Tutup</button>}
        </div>
      </div>
    );
  }
  if (!me.subscriptionEndsAt && !suspended) return null;

  const daysLeft = me.subscriptionEndsAt ? Math.ceil((new Date(me.subscriptionEndsAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000)) : 0;
  const pastGrace = daysLeft < 0 && Math.abs(daysLeft) > me.gracePeriodDays;
  const lockedNow = suspended || pastGrace;
  const inGrace = !lockedNow && daysLeft < 0;
  if (daysLeft > 14 && !lockedNow) return null;
  if (dismissed && !lockedNow) return null; // the "locked right now" tier can't be dismissed away

  const renewUrl = me.renewalWhatsapp
    ? `https://wa.me/${me.renewalWhatsapp.replace(/[^0-9]/g, "")}?text=${encodeURIComponent("Halo, saya mau perpanjang langganan STUDIODO.")}`
    : me.renewalCheckoutUrl || null;

  const title = lockedNow
    ? "KIOSK SEDANG TERKUNCI — customer tidak bisa memakai kiosk sampai diperpanjang"
    : inGrace
      ? `Langganan kedaluwarsa ${Math.abs(daysLeft)} hari lalu. Kiosk akan terkunci dalam ${me.gracePeriodDays - Math.abs(daysLeft)} hari kalau belum diperpanjang.`
      : `Langganan tinggal ${daysLeft} hari`;
  const tone = lockedNow ? "red" : "amber";

  return (
    <div className={`mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-4 ${tone === "red" ? "border-red-400/30 bg-red-500/10" : "border-amber-400/30 bg-amber-500/10"}`}>
      <div>
        <p className={`text-sm font-semibold ${tone === "red" ? "text-red-200" : "text-amber-200"}`}>{title}</p>
        <p className="mt-1 text-xs text-fg/50">Perpanjang sebelum habis biar booth tidak berhenti.</p>
      </div>
      <div className="flex items-center gap-2">
        {renewUrl && (
          <a href={renewUrl} target="_blank" rel="noreferrer" className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold">
            Perpanjang
          </a>
        )}
        {!lockedNow && (
          <button type="button" onClick={() => setDismissed(true)} className="text-sm text-fg/40 hover:text-fg/70">
            Tutup
          </button>
        )}
      </div>
    </div>
  );
}

function TrafficMonitor({ sessions, traffic, metrics }: { sessions: any[]; traffic: any[]; metrics: any }) {
  const sortedTraffic = [...traffic].sort((left, right) => left.date.localeCompare(right.date));
  const peak = sortedTraffic.reduce((current, item) => item.visits > current.visits ? item : current, { date: "-", visits: 0, revenue: 0 });
  const latest = sortedTraffic.at(-1);
  const previous = sortedTraffic.at(-2);
  const trend = previous?.visits ? Math.round(((latest.visits - previous.visits) / previous.visits) * 100) : 0;
  const successCount = sessions.filter((item) => item.paymentStatus === "success").length;
  const pendingCount = sessions.filter((item) => item.paymentStatus === "pending").length;
  const failedCount = sessions.filter((item) => item.paymentStatus === "failed").length;
  const unpaidCount = sessions.filter((item) => item.paymentStatus === "expired").length;
  const formatDate = (date: string) => date === "-" ? "-" : new Date(`${date}T00:00:00`).toLocaleDateString("id-ID", { day: "2-digit", month: "short" });

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="grid shrink-0 grid-cols-2 gap-3 xl:grid-cols-4">
        <CompactStat icon="activity" label="Total sesi" value={String(metrics.totalSessions ?? 0)} detail="Semua kunjungan tercatat" />
        <CompactStat icon="check" label="Sesi berhasil" value={String(metrics.paidSessions ?? 0)} detail={`${metrics.totalSessions ? Math.round((metrics.paidSessions / metrics.totalSessions) * 100) : 0}% conversion`} />
        <CompactStat icon="clock" label="Hari tersibuk" value={formatDate(peak.date)} detail={`${peak.visits} sesi pada hari tersebut`} />
        <CompactStat icon="chart" label="Tren terbaru" value={`${trend >= 0 ? "+" : ""}${trend}%`} detail={latest ? `${latest.visits} sesi di ${formatDate(latest.date)}` : "Belum ada data"} />
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pb-3">
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(280px,1fr)]">
        <section className={`${panel} overflow-hidden`}>
          {sortedTraffic.length > 0 ? <TrendChart data={sortedTraffic} /> : <div className="flex h-72 items-center justify-center rounded-xl border border-dashed border-fg/10 text-sm text-fg/35">Belum ada aktivitas traffic.</div>}
        </section>

        <section className={panel}>
          <p className="text-xs uppercase tracking-[.16em] text-accent">SESSION FUNNEL</p>
          <h3 className="mt-2 font-display text-2xl font-semibold">Status sesi</h3>
          <div className="mt-6 space-y-5">
            {[{ label: "Berhasil bayar", value: successCount, color: "bg-emerald-400", text: "text-emerald-300" }, { label: "Menunggu", value: pendingCount, color: "bg-amber-300", text: "text-amber-200" }, { label: "Gagal", value: failedCount, color: "bg-red-400", text: "text-red-300" }, { label: "Tidak dibayar", value: unpaidCount, color: "bg-fg/30", text: "text-fg/60" }].map((item) => <div key={item.label}><div className="flex items-center justify-between text-sm"><span className="text-fg/55">{item.label}</span><span className={`font-semibold ${item.text}`}>{item.value}</span></div><div className="mt-2 h-2 overflow-hidden rounded-full bg-fg/10"><div className={`h-full rounded-full ${item.color}`} style={{ width: `${metrics.totalSessions ? Math.max(item.value ? 4 : 0, (item.value / metrics.totalSessions) * 100) : 0}%` }} /></div></div>)}
          </div>
          <div className="mt-8 grid grid-cols-2 gap-3 border-t border-fg/10 pt-5"><div><p className="text-[10px] uppercase tracking-wider text-fg/40">Foto dibuat</p><p className="mt-1 text-xl font-semibold">{metrics.photos ?? 0}</p></div><div><p className="text-[10px] uppercase tracking-wider text-fg/40">Revenue</p><p className="mt-1 text-xl font-semibold text-accent">{money(metrics.revenue ?? 0)}</p></div></div>
        </section>
      </div>

      </div>
    </div>
  );
}

type SessionAsset = { url: string; downloadUrl: string; type: "Strip final" | "Foto" | "GIF" | "Video" | "Stop Motion"; index: number };
const isMotionAsset = (type: string) => type === "Video" || type === "GIF" || type === "Stop Motion";

// For a Google Drive-backed session, session.photoUrls/stripUrl are Drive
// thumbnail URLs (good for display, but low-res) — the real full-quality
// file lives at driveLinks.photos[i].downloadUrl / session.stripUrl (the
// strip field itself already IS Drive's downloadUrl, see sessions.ts strip
// upload route). Falls back to the same url for local/R2-backed sessions,
// where photoUrls/stripUrl are already the real file.
function sessionAssets(session: any): SessionAsset[] {
  const driveLinks = session.driveLinks;
  const photoDownloads: (string | undefined)[] = driveLinks?.photos?.map((p: any) => p.downloadUrl) ?? [];
  return [
    ...(session.stripUrl ? [{ url: session.stripUrl, downloadUrl: session.stripUrl, type: "Strip final" as const, index: 0 }] : []),
    ...((session.photoUrls ?? []) as string[]).map((url, index) => ({ url, downloadUrl: photoDownloads[index] ?? url, type: "Foto" as const, index })),
    ...(session.gifUrl ? [{ url: session.gifUrl, downloadUrl: session.gifUrl, type: "GIF" as const, index: 0 }] : []),
    ...(session.videoUrl ? [{ url: session.videoUrl, downloadUrl: session.videoUrl, type: "Video" as const, index: 0 }] : []),
    ...(session.stopMotionUrl ? [{ url: session.stopMotionUrl, downloadUrl: session.stopMotionUrl, type: "Stop Motion" as const, index: 0 }] : []),
  ];
}

// Drive thumbnails default to 800px — far more than a 160px gallery tile needs, and 30+ of them load per page.
const galleryThumb = (url: string) => url.replace(/([?&]sz=)w\d+/, "$1w360");

function formatDateInput(date: Date) {
  return date.toISOString().slice(0, 10);
}

// The old version was one flat grid of every photo/video/GIF from every
// session ever run, newest and oldest mixed together with no way to narrow
// it down — fine for a handful of test sessions, unusable once a booth has
// actually been out at a few hundred real events. Grouping by session (so a
// client's whole set stays together), a date range, and a WhatsApp/email
// search turn it back into something you can actually find a specific
// customer's photos in.
const MEDIA_LIBRARY_PAGE_SIZE = 24;

function MediaLibrary({ sessions, downloadAsset, printAsset, downloadingKeys }: { sessions: any[]; downloadAsset: (item: { url: string; type: string; session: any }) => void; printAsset: (item: { url: string; type: string; session: any }) => void; downloadingKeys: Set<string> }) {
  const brandName = useBoothConfig((state) => state.config.brandName) || "kami";
  // Defaults to the last 7 days (not "show everything") — with hundreds of
  // sessions this page used to render every photo/video/GIF from all of them
  // at once (hundreds of full-resolution <img>/<video> tags), which is what
  // made it laggy. Narrower default + pagination below keeps the DOM small;
  // widen the date range or use a preset to look further back.
  const [dateFrom, setDateFrom] = useState(() => formatDateInput(new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)));
  const [dateTo, setDateTo] = useState(() => formatDateInput(new Date()));
  const [query, setQuery] = useState("");
  // Per-booth view: "all" | a booth (kiosk key) id | "none" (sessions from before booths were recorded).
  const [boothFilter, setBoothFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<"all" | "Foto" | "Video" | "GIF" | "Stop Motion">("all");
  const [sortOrder, setSortOrder] = useState<"new" | "old" | "assets">("new");
  const [booths, setBooths] = useState<{ id: string; label: string | null; revokedAt: string | null }[]>([]);
  useEffect(() => { api.getKioskKeys().then((list) => setBooths(list ?? [])).catch(() => undefined); }, []);
  const boothName = (id?: string | null) => {
    if (!id) return "Tanpa booth";
    const booth = booths.find((item) => item.id === id);
    return booth ? (booth.label || `Booth ${id.slice(0, 4)}`) + (booth.revokedAt ? " (dicabut)" : "") : `Booth ${id.slice(0, 4)}`;
  };
  const [visibleCount, setVisibleCount] = useState(MEDIA_LIBRARY_PAGE_SIZE);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const copyShareLink = async (sessionId: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(sessionId);
      setTimeout(() => setCopiedId((current) => (current === sessionId ? null : current)), 1500);
    } catch (error) {
      console.error("Gagal menyalin link", error);
    }
  };

  const sessionsWithMedia = useMemo(
    () => sessions.filter((session) => sessionAssets(session).length > 0),
    [sessions],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessionsWithMedia
      .filter((session) => {
        const created = new Date(session.createdAt);
        if (dateFrom && created < new Date(`${dateFrom}T00:00:00`)) return false;
        if (dateTo && created > new Date(`${dateTo}T23:59:59`)) return false;
        if (boothFilter === "none" ? session.kioskKeyId : boothFilter !== "all" && session.kioskKeyId !== boothFilter) return false;
        if (typeFilter !== "all" && !sessionAssets(session).some((asset) => asset.type === typeFilter)) return false;
        if (q) {
          const haystack = `${session.customerWhatsapp ?? ""} ${session.customerEmail ?? ""} ${session.id}`.toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => sortOrder === "assets" ? sessionAssets(b).length - sessionAssets(a).length : sortOrder === "old" ? new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [sessionsWithMedia, dateFrom, dateTo, query, boothFilter, typeFilter, sortOrder]);

  // One summary card per booth, over the date range (before the booth/type filters so the cards stay clickable).
  const boothSummary = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, { id: string; sessions: number; photos: number; videos: number; gifs: number; revenue: number; last: number }>();
    for (const session of sessionsWithMedia) {
      const created = new Date(session.createdAt);
      if (dateFrom && created < new Date(`${dateFrom}T00:00:00`)) continue;
      if (dateTo && created > new Date(`${dateTo}T23:59:59`)) continue;
      if (q && !`${session.customerWhatsapp ?? ""} ${session.customerEmail ?? ""} ${session.id}`.toLowerCase().includes(q)) continue;
      const id = session.kioskKeyId ?? "none";
      const row = map.get(id) ?? { id, sessions: 0, photos: 0, videos: 0, gifs: 0, revenue: 0, last: 0 };
      const assets = sessionAssets(session);
      row.sessions += 1;
      row.photos += assets.filter((a) => a.type === "Foto").length;
      row.videos += assets.filter((a) => a.type === "Video" || a.type === "Stop Motion").length;
      row.gifs += assets.filter((a) => a.type === "GIF").length;
      if (session.paymentStatus === "success") row.revenue += Number(session.totalAmount ?? 0);
      row.last = Math.max(row.last, created.getTime());
      map.set(id, row);
    }
    return [...map.values()].sort((a, b) => b.sessions - a.sessions);
  }, [sessionsWithMedia, dateFrom, dateTo, query]);

  const resetFilters = () => { setDateFrom(""); setDateTo(""); setQuery(""); setBoothFilter("all"); setTypeFilter("all"); };
  const hasFilters = Boolean(dateFrom || dateTo || query || boothFilter !== "all" || typeFilter !== "all");
  const assetCount = filtered.reduce((sum, session) => sum + sessionAssets(session).length, 0);

  // Reset how many sessions are rendered whenever the filter changes, so
  // switching date range/search doesn't leave a huge visibleCount from a
  // previous wide search still in effect.
  useEffect(() => { setVisibleCount(MEDIA_LIBRARY_PAGE_SIZE); }, [dateFrom, dateTo, query, boothFilter, typeFilter, sortOrder]);
  const visibleSessions = filtered.slice(0, visibleCount);
  const openSession = openSessionId ? sessions.find((item) => item.id === openSessionId) ?? null : null;

  const setQuickRange = (days: number) => {
    const to = new Date();
    const from = new Date();
    from.setDate(from.getDate() - (days - 1));
    setDateFrom(formatDateInput(from));
    setDateTo(formatDateInput(to));
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      {boothSummary.length > 0 && (
        <section className="shrink-0">
          <div className="flex gap-3 overflow-x-auto pb-1">
            <button type="button" onClick={() => setBoothFilter("all")} className={`min-w-[150px] rounded-2xl border px-4 py-3 text-left transition ${boothFilter === "all" ? "border-accent bg-accent/10" : "border-fg/10 bg-surface hover:border-fg/30"}`}>
              <p className="text-xs font-semibold uppercase tracking-[.12em] text-fg/45">Semua booth</p>
              <p className="mt-1 font-display text-xl font-semibold">{boothSummary.reduce((n, b) => n + b.sessions, 0)} <span className="text-xs font-normal text-fg/45">sesi</span></p>
            </button>
            {boothSummary.map((booth) => (
              <button key={booth.id} type="button" onClick={() => setBoothFilter(boothFilter === booth.id ? "all" : booth.id)} className={`min-w-[190px] rounded-2xl border px-4 py-3 text-left transition ${boothFilter === booth.id ? "border-accent bg-accent/10" : "border-fg/10 bg-surface hover:border-fg/30"}`}>
                <p className="truncate text-sm font-semibold">{boothName(booth.id === "none" ? null : booth.id)}</p>
                <p className="mt-1 font-display text-xl font-semibold">{booth.sessions} <span className="text-xs font-normal text-fg/45">sesi · {money(booth.revenue)}</span></p>
                <p className="mt-0.5 text-[11px] text-fg/45">{booth.photos} foto · {booth.videos} video · {booth.gifs} GIF</p>
                <p className="mt-0.5 text-[11px] text-fg/35">Terakhir {new Date(booth.last).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</p>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className={`${panel} shrink-0 !p-4`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-semibold text-fg/70">Rentang cepat</p>
          <div className="flex flex-wrap gap-1.5">
            {[{ label: "Hari ini", days: 1 }, { label: "7 hari", days: 7 }, { label: "30 hari", days: 30 }, { label: "90 hari", days: 90 }].map((preset) => (
              <button key={preset.days} type="button" onClick={() => setQuickRange(preset.days)} className="rounded-lg border border-fg/15 px-3 py-1.5 text-xs text-fg/60 hover:border-accent hover:text-fg">
                {preset.label}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-xs text-fg/50">
            Dari tanggal
            <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} className="mt-1 block rounded-xl border border-fg/15 bg-fg/5 px-3 py-2 text-sm text-fg outline-none focus:border-accent" />
          </label>
          <label className="text-xs text-fg/50">
            Sampai tanggal
            <input type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} className="mt-1 block rounded-xl border border-fg/15 bg-fg/5 px-3 py-2 text-sm text-fg outline-none focus:border-accent" />
          </label>
          <label className="min-w-[220px] flex-1 text-xs text-fg/50">
            Cari nomor WA / email / ID sesi
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="mis. 0812… atau nama@email.com" className="mt-1 block w-full rounded-xl border border-fg/15 bg-fg/5 px-3 py-2 text-sm text-fg outline-none focus:border-accent" />
          </label>
          <label className="text-xs text-fg/50">
            Jenis file
            <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value as typeof typeFilter)} className="mt-1 block rounded-xl border border-fg/15 bg-fg/5 px-3 py-2 text-sm text-fg outline-none focus:border-accent">
              <option value="all">Semua</option><option value="Foto">Foto</option><option value="Video">Video</option><option value="GIF">GIF</option><option value="Stop Motion">Stop motion</option>
            </select>
          </label>
          <label className="text-xs text-fg/50">
            Urutkan
            <select value={sortOrder} onChange={(event) => setSortOrder(event.target.value as typeof sortOrder)} className="mt-1 block rounded-xl border border-fg/15 bg-fg/5 px-3 py-2 text-sm text-fg outline-none focus:border-accent">
              <option value="new">Terbaru</option><option value="old">Terlama</option><option value="assets">File terbanyak</option>
            </select>
          </label>
          {hasFilters && (
            <button type="button" onClick={resetFilters} className="rounded-xl border border-fg/15 px-4 py-2 text-sm text-fg/60 hover:border-fg/35 hover:text-fg">
              Reset filter
            </button>
          )}
        </div>
        <p className="mt-4 text-xs text-fg/40">{filtered.length} sesi · {assetCount} aset{hasFilters ? " (terfilter)" : ""}</p>
      </section>

      {/* One tile per session showing only its finished frame (strip) — the full set of photos/videos/GIFs
          loads only when a tile is opened, so the page never mounts hundreds of heavy media elements at once. */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain rounded-3xl border border-fg/10 bg-surface p-3 shadow-sm">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {visibleSessions.map((session) => {
          const assets = sessionAssets(session);
          const cover = session.stripUrl ? galleryThumb(session.stripUrl) : (session.photoUrls?.[0] ? galleryThumb(session.photoUrls[0]) : null);
          const photoCount = assets.filter((a) => a.type === "Foto").length;
          const motionCount = assets.filter((a) => isMotionAsset(a.type)).length;
          return (
            <button
              key={session.id}
              type="button"
              onClick={() => setOpenSessionId(session.id)}
              className="group overflow-hidden rounded-2xl border border-fg/10 bg-fg/[0.04] text-left transition hover:border-accent/60 hover:shadow-lg"
              style={{ contentVisibility: "auto", containIntrinsicSize: "auto 300px" }}
            >
              <div className="relative flex aspect-[3/4] items-center justify-center overflow-hidden bg-fg/[0.06]">
                {cover
                  ? <img src={cover} alt="Hasil sesi" loading="lazy" decoding="async" className="h-full w-full object-cover transition duration-300 group-hover:scale-105" />
                  : <span className="text-xs text-fg/30">Tanpa preview</span>}
                <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-gradient-to-t from-black/70 to-transparent p-2 pt-6 text-[10px] font-semibold text-white">
                  {photoCount > 0 && <span className="rounded-full bg-white/20 px-2 py-0.5 backdrop-blur">{photoCount} foto</span>}
                  {motionCount > 0 && <span className="rounded-full bg-accent/80 px-2 py-0.5">{motionCount} video/GIF</span>}
                </div>
              </div>
              <div className="p-2.5">
                <p className="truncate text-xs font-semibold">{new Date(session.createdAt).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</p>
                <p className="mt-0.5 truncate text-[11px] text-fg/45">{session.customerWhatsapp || session.customerEmail || `Sesi ${String(session.id).slice(0, 8)}`}</p>
                <p className="mt-0.5 truncate text-[10px] font-semibold text-accent">{boothName(session.kioskKeyId)}</p>
              </div>
            </button>
          );
        })}
      </div>
      {filtered.length === 0 && (
        <div className={`${panel} text-center text-sm text-fg/40`}>
          {sessionsWithMedia.length === 0 ? "Belum ada asset tersimpan." : "Tidak ada sesi yang cocok dengan filter ini."}
        </div>
      )}
      {visibleCount < filtered.length && (
        <button
          type="button"
          onClick={() => setVisibleCount((count) => count + MEDIA_LIBRARY_PAGE_SIZE)}
          className="w-full rounded-2xl border border-fg/15 py-3 text-sm text-fg/60 hover:border-accent hover:text-fg"
        >
          Muat lebih banyak ({filtered.length - visibleCount} sesi lagi)
        </button>
      )}
      </div>

      {openSession && (() => {
        const session = openSession;
        const assets = sessionAssets(session);
        const waDigits = session.customerWhatsapp ? String(session.customerWhatsapp).replace(/[^0-9]/g, "") : null;
        const waUrl = waDigits
          ? `https://wa.me/${waDigits}?text=${encodeURIComponent(`Halo! Ini foto/video sesi kamu dari ${brandName}.${session.shareUrl ? ` Bisa dilihat & didownload di sini: ${session.shareUrl}` : ""}`)}`
          : null;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpenSessionId(null); }}>
            <div className="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-fg/10 bg-canvas shadow-2xl">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-fg/10 p-5">
                <div>
                  <p className="text-sm font-semibold">{new Date(session.createdAt).toLocaleString("id-ID")}</p>
                  <p className="mt-1 text-xs text-fg/40">{boothName(session.kioskKeyId)} · Sesi {String(session.id).slice(0, 8)} · {session.paymentMethod ?? "belum dipilih"} · {money(Number(session.totalAmount ?? 0))}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-fg/55">
                    {session.customerWhatsapp && <span>📱 {session.customerWhatsapp}</span>}
                    {session.customerEmail && <span>✉️ {session.customerEmail}</span>}
                    {!session.customerWhatsapp && !session.customerEmail && <span className="text-fg/30">Belum ada kontak client</span>}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {waUrl && <a href={waUrl} target="_blank" rel="noreferrer" className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs font-semibold text-emerald-300 hover:bg-emerald-400/20">Hubungi via WhatsApp</a>}
                  {session.shareUrl && (
                    <>
                      <button type="button" onClick={() => copyShareLink(session.id, session.shareUrl)} className="rounded-xl border border-fg/15 px-3 py-2 text-xs text-fg/60 hover:border-accent hover:text-fg">{copiedId === session.id ? "Tersalin!" : "Salin link"}</button>
                      <a href={session.shareUrl} target="_blank" rel="noreferrer" className="rounded-xl border border-fg/15 px-3 py-2 text-xs text-fg/60 hover:border-accent hover:text-fg">Buka galeri</a>
                    </>
                  )}
                  <button type="button" onClick={() => setOpenSessionId(null)} aria-label="Tutup" className="rounded-xl border border-fg/15 px-3 py-2 text-xs text-fg/70 hover:border-fg/40 hover:text-fg">✕ Tutup</button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 overflow-y-auto p-5 sm:grid-cols-3 md:grid-cols-4">
                {assets.map((asset, assetIndex) => {
                  const key = `${session.id}-${asset.type}-${asset.index ?? 0}`;
                  const isDownloading = downloadingKeys.has(key);
                  return (
                    <div key={`${asset.url}-${assetIndex}`} className="group overflow-hidden rounded-2xl border border-fg/10 bg-fg/5">
                      <a href={asset.downloadUrl ?? asset.url} target="_blank" rel="noreferrer" className="block">
                        <div className="flex aspect-square items-center justify-center bg-fg/5">
                          {asset.type === "Video" || asset.type === "Stop Motion"
                            ? <video src={asset.url} muted preload="metadata" className="h-full w-full object-cover" />
                            : <img src={asset.type === "Foto" ? galleryThumb(asset.url) : asset.url} alt={asset.type} loading="lazy" decoding="async" className="h-full w-full object-cover transition group-hover:scale-105" />}
                        </div>
                      </a>
                      <div className="p-2.5">
                        <p className="text-xs font-semibold">{asset.type}{asset.type === "Foto" ? ` #${asset.index + 1}` : ""}</p>
                        <div className="mt-2 flex gap-1.5">
                          <button type="button" onClick={() => downloadAsset({ ...asset, session })} disabled={isDownloading} className="flex-1 rounded-lg border border-fg/15 px-2 py-1.5 text-[11px] text-fg/70 hover:border-accent hover:text-fg disabled:cursor-wait disabled:opacity-50">{isDownloading ? "Mengunduh…" : "Download"}</button>
                          {!isMotionAsset(asset.type) && (
                            <button type="button" onClick={() => printAsset({ ...asset, session })} disabled={!window.studiodo?.printImage} className="flex-1 rounded-lg bg-accent/80 px-2 py-1.5 text-[11px] font-semibold text-white hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40">Print</button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

function SubTabs<T extends string>({ label, items, value, onChange }: { label: string; items: readonly { id: T; label: string }[]; value: T; onChange: (id: T) => void }) {
  return (
    <nav className="flex shrink-0 gap-1 overflow-x-auto rounded-full border border-fg/10 bg-fg/[0.05] p-1" aria-label={label}>
      {items.map((tab) => (
        <button key={tab.id} type="button" onClick={() => onChange(tab.id)} aria-current={value === tab.id ? "page" : undefined} className={`flex-1 whitespace-nowrap rounded-full px-4 py-2 text-sm font-semibold transition ${value === tab.id ? "bg-accent text-white shadow-md shadow-accent/25" : "text-fg/55 hover:text-fg"}`}>{tab.label}</button>
      ))}
    </nav>
  );
}

const CONTROL_VIEWS = [
  { id: "style", label: "Tema & warna" },
  { id: "design", label: "Desain layar" },
  { id: "flow", label: "Urutan layar" },
  { id: "gallery", label: "Galeri publik" },
] as const;
type ControlView = (typeof CONTROL_VIEWS)[number]["id"];
const HOME_VIEWS = [{ id: "live", label: "Monitor booth" }, { id: "stats", label: "Statistik" }] as const;
type HomeView = (typeof HOME_VIEWS)[number]["id"];

const KIOSK_SUBTABS = [
  { id: "keys", label: "Booth & Key" },
  { id: "camera", label: "Kamera" },
  { id: "printer", label: "Printer" },
  { id: "access", label: "Operator & Offline" },
] as const;
type KioskSubtab = (typeof KIOSK_SUBTABS)[number]["id"];

const FINANCE_SUBTABS = [
  { id: "income", label: "Penghasilan" },
  { id: "transactions", label: "Transaksi" },
  { id: "packages", label: "Harga & Paket" },
  { id: "gateway", label: "Pembayaran" },
  { id: "promo", label: "Voucher & Promosi" },
  { id: "withdraw", label: "Saldo & Penarikan" },
  { id: "share", label: "Bagi Hasil" },
] as const;
type FinanceSubtab = (typeof FINANCE_SUBTABS)[number]["id"];
// Seven pages, four topics: what came in, what is sold, how it is paid and withdrawn, and who it is shared with.
const FINANCE_GROUPS: { id: string; label: string; items: { id: FinanceSubtab; label: string }[] }[] = [
  { id: "income", label: "Penghasilan", items: [{ id: "income", label: "Ringkasan harian" }, { id: "transactions", label: "Semua transaksi" }] },
  { id: "sell", label: "Paket & Promo", items: [{ id: "packages", label: "Harga & paket" }, { id: "promo", label: "Voucher & diskon" }] },
  { id: "pay", label: "Pembayaran & Saldo", items: [{ id: "gateway", label: "Metode pembayaran" }, { id: "withdraw", label: "Saldo & penarikan" }] },
  { id: "share", label: "Bagi Hasil", items: [{ id: "share", label: "Bagi hasil" }] },
];

// Version + update status used to live buried inside Kiosk -> API Key — an
// odd spot to look for "is this app up to date" (that page is about managing
// OTHER kiosks' keys, not this window's own install), and nothing like it
// showed up in the more conventional place other desktop software puts this
// (a Help/About menu, or a persistent footer). This app hides its native
// menu bar entirely (autoHideMenuBar in electron/main.cjs) to stay
// kiosk-appropriate, so a permanent sidebar footer — visible from every
// admin section, not just one tab — stands in for that convention instead.
function KioskWindowToggle() {
  const [open, setOpen] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!window.studiodo?.getKioskStatus) return;
    const refresh = () => window.studiodo!.getKioskStatus().then((r) => setOpen(r.open)).catch(() => undefined);
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, []);
  if (!window.studiodo?.getKioskStatus || open === null) return null;
  const toggle = async () => {
    if (open && !window.confirm("Tutup layar kiosk? Customer tidak bisa memakai photobooth sampai kiosk dibuka lagi.")) return;
    setBusy(true);
    try {
      const r = open ? await window.studiodo!.closeKiosk() : await window.studiodo!.openKiosk();
      setOpen(r.open);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" onClick={toggle} disabled={busy} className={`flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium transition disabled:opacity-50 ${open ? "border-amber-400/40 text-amber-500 hover:bg-amber-500/10" : "border-emerald-400/40 text-emerald-500 hover:bg-emerald-500/10"}`}>
      <Icon name="monitor" className="h-4 w-4" />{open ? "Tutup Kiosk" : "Buka Kiosk"}
    </button>
  );
}

function AppVersionFooter() {
  const live = useUpdaterStatus();
  const [checked, setChecked] = useState<StudiodoUpdaterStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const status = checked && live && checked.lastCheckedAt && (!live.lastCheckedAt || checked.lastCheckedAt > live.lastCheckedAt) ? checked : live;

  if (!window.studiodo?.getUpdaterStatus) return null;

  const installNow = async () => {
    await window.studiodo?.installUpdateNow?.();
  };

  const checkNow = async () => {
    setChecking(true);
    try {
      setChecked(await window.studiodo!.checkForUpdate());
    } finally {
      setChecking(false);
    }
  };

  const statusLabel = (() => {
    if (checking || status?.state === "checking") return "Mengecek...";
    switch (status?.state) {
      case "downloading": return `Mengunduh v${status.version} — ${status.progressPercent ?? 0}%`;
      case "downloaded": return `Update v${status.version} siap dipasang`;
      case "installing": return `Memasang v${status.version}...`;
      case "available": return `Update v${status.version} ditemukan...`;
      case "not-available": return "Versi terbaru";
      case "error": return "Gagal cek update";
      default: return "Belum pernah dicek";
    }
  })();
  const busyState = status?.state === "downloading" || status?.state === "installing";

  return (
    <div className="mt-auto border-t border-fg/10 pt-4 text-center">
      <p className="text-[11px] text-fg/35">STUDIODO v{status?.currentVersion ?? "-"} — {statusLabel}</p>
      {status?.state === "downloading" && (
        <div className="mx-auto mt-2 h-1.5 w-full overflow-hidden rounded-full bg-fg/10">
          <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${status.progressPercent ?? 0}%` }} />
        </div>
      )}
      {status?.state === "downloaded" ? (
        <button type="button" onClick={installNow} className="mt-2 w-full rounded-xl bg-accent px-3 py-2 text-xs font-semibold text-white shadow-md shadow-accent/25">
          Pasang update v{status.version} &amp; restart
        </button>
      ) : (
        <button type="button" onClick={checkNow} disabled={checking || busyState} className="mt-1 text-[11px] font-semibold text-accent hover:underline disabled:opacity-50">
          {checking ? "Mengecek..." : "Cek update"}
        </button>
      )}
      {status?.state === "error" && status.error && <p className="mt-1 break-words text-[10px] leading-snug text-red-500">{status.error}</p>}
    </div>
  );
}

export default function AdminDashboard() {
  // Remembered for this window, so coming back from the full-screen designer (which lives on its own page) lands on the same menu.
  const [controlView, setControlView] = useState<ControlView>("style");
  const [homeView, setHomeView] = useState<HomeView>("live");
  const [section, setSectionState] = useState<Section>(() => {
    try {
      const saved = sessionStorage.getItem("studiodo-admin-section");
      if (saved && saved in LEGACY_SECTIONS) return LEGACY_SECTIONS[saved as LegacySection][0];
      return saved && sections.some((item) => item.id === saved) ? (saved as Section) : "monitor";
    } catch { return "monitor"; }
  });
  // Also accepts the ids of menus that were folded into another one, and opens the right tab there.
  const setSection = (next: Section | LegacySection) => {
    let target: Section;
    if (next in LEGACY_SECTIONS) {
      const [parent, view] = LEGACY_SECTIONS[next as LegacySection];
      target = parent;
      if (parent === "control") setControlView(view as ControlView); else setHomeView(view as HomeView);
    } else target = next as Section;
    setSectionState(target);
    try { sessionStorage.setItem("studiodo-admin-section", target); } catch { /* not remembered */ }
  };
  const [kioskSubtab, setKioskSubtab] = useState<KioskSubtab>("keys");
  const [financeSubtab, setFinanceSubtab] = useState<FinanceSubtab>("income");
  // "Show me the transactions behind this day": carries the date range from the income screen to the history.
  const [historyRange, setHistoryRange] = useState<{ from: string; to: string; kind?: string } | null>(null);
  // The package list is reloaded after the one-price panel changed a package.
  const [packagesVersion, setPackagesVersion] = useState(0);
  const [overview, setOverview] = useState<any>({ sessions: [], metrics: {}, traffic: [] });
  const [me, setMe] = useState<MeInfo>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [tour, setTour] = useState<{ mode: "welcome" | "whatsnew" | "replay"; steps: TourStep[] } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  // Keyed by session id + asset type/index — the "Download" button used to
  // give zero feedback on failure (a caught error just went to
  // console.error, invisible on a screen nobody has DevTools open on), so an
  // admin who hit a failed download just kept clicking it with no idea
  // anything was wrong. This both disables the button while a download for
  // that exact asset is in flight (stops the repeat-click pile-up) and lets
  // a real error surface as a toast instead of silently doing nothing.
  const [downloadingKeys, setDownloadingKeys] = useState<Set<string>>(new Set());
  const [printTarget, setPrintTarget] = useState<{ url: string; title: string; isStrip: boolean } | null>(null);

  const overviewFingerprintRef = useRef("");
  const loadOverview = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setRefreshing(true);
    try {
      const result = await api.getAdminOverview();
      if (result) {
        // Background polls usually return identical data; swapping in a new object anyway re-rendered the whole
        // dashboard (every gallery card + image) each time, which is what made the admin feel heavy while idle.
        const fingerprint = JSON.stringify(result);
        if (fingerprint !== overviewFingerprintRef.current) {
          overviewFingerprintRef.current = fingerprint;
          setOverview(result);
        }
        setLastUpdated(new Date());
      }
    } catch (error) {
      console.error("Gagal memuat dashboard admin", error);
      if (!opts?.silent) pushToast({ type: "error", title: "Gagal memuat data terbaru", sub: "Coba lagi atau periksa koneksi." });
    } finally {
      setRefreshing(false);
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => { loadOverview(); }, [loadOverview]);

  // A new session created elsewhere (or one that just finished) used to only
  // show up in Database Foto & Video / Traffic / CRM after a manual page
  // reload — disruptive when an admin is watching this live at an event.
  // Polls in the background, paused while the tab isn't visible so a
  // forgotten background tab doesn't poll forever for nothing.
  useEffect(() => {
    const POLL_MS = 45000;
    let inFlight = false;
    const tick = async () => {
      if (document.visibilityState !== "visible" || inFlight) return;
      inFlight = true;
      await loadOverview({ silent: true });
      inFlight = false;
    };
    const interval = setInterval(tick, POLL_MS);
    const onVisibilityChange = () => { if (document.visibilityState === "visible") tick(); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [loadOverview]);

  useEffect(() => { api.getMe().then((result) => setMe(result ?? null)).catch(() => undefined); }, []);

  // First time in the desktop app: guided tour. After an update that added features: only the new steps (see lib/tourSteps.ts).
  // Not on a phone, where the tour would pop up again on every new browser.
  useEffect(() => {
    if (!me?.tenantId || !window.studiodo || isViewOnlyAdmin()) return;
    const pending = pendingTour(me.tenantId);
    if (pending) setTour(pending);
  }, [me?.tenantId]);
  const goToTourStep = useCallback((step: TourStep) => {
    if (step.section) setSection(step.section);
    if (step.kioskSubtab) setKioskSubtab(step.kioskSubtab);
    if (step.financeSubtab) setFinanceSubtab(step.financeSubtab);
  }, []);

  // On admin login: load the tenant's saved design from the server. A tenant that customized before design saving
  // existed has it only on this PC — in that case upload it once so it survives restarts and reaches other kiosks.
  useEffect(() => {
    syncBoothConfigFromServer()
      .then((result) => { if (!result.hadServerConfig) void pushConfigNow(); })
      .catch(() => undefined);
  }, []);
  const metrics = overview.metrics;
  const sessions = overview.sessions ?? [];

  const logout = async () => {
    try {
      await api.logoutAdmin();
    } catch {
      // token might already be expired server-side — still clear it locally
    } finally {
      setAdminToken(null);
      window.dispatchEvent(new Event("studiodo-admin-unauthorized"));
    }
  };

  const downloadAsset = async (item: any) => {
    // Previously ignored item.index — every "Foto" in a session shared the
    // exact same filename, so downloading photo #2 then #3 silently
    // overwrote #2's file on disk with no error and no visible sign anything
    // was wrong, which looked identical to "download doesn't work" from the
    // admin's side.
    const key = `${item.session?.id}-${item.type}-${item.index ?? 0}`;
    if (downloadingKeys.has(key)) return;
    setDownloadingKeys((prev) => new Set(prev).add(key));
    const suffix = item.type === "Foto" ? `-${(item.index ?? 0) + 1}` : "";
    const filename = `${item.type.toLowerCase().replace(/\s+/g, "-")}${suffix}-${item.session.id}.${isMotionAsset(item.type) ? (item.type === "GIF" ? "gif" : "mp4") : "jpg"}`;
    try {
      // In the Electron app, save straight to disk from the main process —
      // much faster and skips a save dialog per file (see electron/main.cjs
      // "download:asset"). Plain browser (dev/admin-in-a-tab) has no such
      // bridge, so it keeps the fetch-blob-then-<a download> fallback.
      if (window.studiodo?.downloadAsset) {
        const result = await window.studiodo.downloadAsset({ url: item.downloadUrl ?? item.url, filename });
        if (!result.ok) {
          console.error("Gagal download asset", item.type, result.error);
          pushToast({ type: "error", title: `Gagal download ${item.type}`, sub: result.error ?? "Coba lagi beberapa saat." });
          return;
        }
        pushToast({ type: "success", title: `${item.type} tersimpan`, sub: "Folder Downloads/STUDIODO" });
        return;
      }
      const response = await fetch(item.downloadUrl ?? item.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.click();
      URL.revokeObjectURL(objectUrl);
    } catch (error) {
      console.error("Gagal download asset", item.type, error);
      pushToast({ type: "error", title: `Gagal download ${item.type}`, sub: error instanceof Error ? error.message : "Coba lagi beberapa saat." });
    } finally {
      setDownloadingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  // "Print" opens the preview first; the copy count is chosen and the job is sent from there.
  const printAsset = (item: any) => {
    if (!window.studiodo?.printImage || isMotionAsset(item.type)) return;
    const date = new Date(item.session.createdAt).toLocaleString("id-ID");
    setPrintTarget({
      url: item.downloadUrl ?? item.url,
      title: `${item.type}${item.type === "Foto" ? ` #${item.index + 1}` : ""} · ${date} · Sesi ${String(item.session.id).slice(0, 8)}`,
      isStrip: item.type === "Strip final",
    });
  };

  // Where each "Kesiapan booth" step sends the tenant: "kiosk:keys", "finance:gateway", "section:control" or "href:/admin/frames".
  const goToReadinessTarget = (target: string) => {
    const [kind, value] = target.split(":");
    if (kind === "kiosk") { setSection("kiosk"); setKioskSubtab(value as KioskSubtab); }
    else if (kind === "finance") { setSection("finance"); setFinanceSubtab(value as FinanceSubtab); }
    else if (kind === "section") setSection(value as Section);
    else if (kind === "href") window.location.hash = `#${target.slice("href:".length)}`;
  };

  const currentSection = sections.find((item) => item.id === section)!;
  // Database-style sections fill the screen and scroll inside their own panel instead of making the whole page long.
  const fitSection = section !== "events";
  const navButton = (item: (typeof sections)[number]) => (
    <button
      key={item.id}
      type="button"
      onClick={() => setSection(item.id)}
      aria-current={section === item.id ? "page" : undefined}
      className={`group flex w-full items-center gap-3 rounded-[14px] px-3 py-2.5 text-left text-sm font-medium transition ${section === item.id ? "bg-fg text-canvas shadow-md" : "text-fg/60 hover:bg-fg/[0.06] hover:text-fg"}`}
    >
      <Icon name={item.icon} className="h-[18px] w-[18px] shrink-0" />
      {item.label}
    </button>
  );

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-[var(--kiosk-background)] p-0 text-[var(--kiosk-text)] md:p-3 md:gap-4">
      <NetProgressBar />
      <UpdateNotice mode="admin" />
      <CameraConnectionNotifier onOpenSettings={() => { setSection("kiosk"); setKioskSubtab("camera"); }} />
      <aside className="hidden w-64 shrink-0 flex-col gap-1 overflow-y-auto rounded-[28px] border border-fg/10 bg-surface p-4 shadow-sm md:flex">
        <div className="mb-4 px-2 pt-2">
          <BrandLogo className="h-8" />
          <p className="mt-1.5 text-[11px] font-medium text-fg/45">Admin booth</p>
        </div>
        <nav className="space-y-4">
          {sectionGroups.map((group) => (
            <div key={group}>
              <p className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[.16em] text-fg/35">{group}</p>
              <div className="space-y-0.5">
                {sections.filter((item) => item.group === group).map(navButton)}
                {group === "Tampilan" && (
                  <Link href="/admin/frames" className="group flex w-full items-center gap-3 rounded-[14px] px-3 py-2.5 text-left text-sm font-medium text-fg/60 transition hover:bg-fg/[0.06] hover:text-fg"><Icon name="frame" className="h-[18px] w-[18px] shrink-0" />Frame &amp; Stiker</Link>
                )}
              </div>
            </div>
          ))}
        </nav>
        <div className="mt-auto space-y-2 pt-6">
          {!isViewOnlyAdmin() && <button type="button" onClick={() => setPhoneOpen(true)} data-tour="phone" className="flex w-full items-center justify-center gap-2 rounded-xl border border-accent/30 bg-accent/[0.07] px-3 py-2.5 text-sm font-semibold text-accent transition hover:bg-accent/15"><Icon name="phone" className="h-4 w-4" />Pantau di HP</button>}
          {window.studiodo && <Link href="/" className="flex items-center justify-center gap-2 rounded-xl border border-fg/10 px-3 py-2.5 text-sm font-medium text-fg/60 transition hover:border-accent/40 hover:text-fg"><Icon name="arrow-left" className="h-4 w-4" />Kembali ke Kiosk</Link>}
          <KioskWindowToggle />
          <details className="group rounded-xl border border-fg/10 [&_summary::-webkit-details-marker]:hidden">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5 text-sm font-medium text-fg/60 hover:text-fg"><span>Lainnya</span><span aria-hidden className="text-xs transition group-open:rotate-180">▾</span></summary>
            <div className="space-y-2 border-t border-fg/10 p-2">
              <div className="flex items-center justify-between gap-2 px-1"><span className="text-[10px] font-semibold uppercase tracking-[.16em] text-fg/35">Tampilan</span><AdminThemeToggle /></div>
              <AdminKeyboardToggle showLabel />
              {window.studiodo && !isViewOnlyAdmin() && <button type="button" onClick={async () => { if (!window.confirm("Keluar dari akun pemilik di komputer ini dan buka layar masuk kasir?")) return; await logout(); window.location.hash = "#/kasir"; }} className="flex w-full items-center justify-center gap-2 rounded-xl border border-fg/10 px-3 py-2 text-sm font-medium text-fg/60 transition hover:border-accent/40 hover:text-fg"><Icon name="users" className="h-4 w-4" />Serahkan ke kasir</button>}
              <button type="button" onClick={() => setTour({ mode: "replay", steps: TOUR_STEPS })} className="flex w-full items-center justify-center gap-2 rounded-xl border border-fg/10 px-3 py-2 text-sm font-medium text-fg/60 transition hover:border-accent/40 hover:text-fg"><Icon name="sparkles" className="h-4 w-4" />Tur aplikasi</button>
              {window.studiodo?.restartApp && (
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => { if (window.confirm("Restart aplikasi STUDIODO? Kiosk & admin akan ditutup lalu dibuka lagi.")) void window.studiodo!.restartApp(); }} className="flex items-center justify-center gap-1.5 rounded-xl border border-fg/10 px-2 py-2 text-xs font-medium text-fg/60 transition hover:border-accent/50 hover:text-fg"><Icon name="refresh" className="h-4 w-4" />Restart</button>
                  <button type="button" onClick={() => { if (window.confirm("Tutup aplikasi STUDIODO sepenuhnya? Kiosk akan berhenti sampai aplikasi dibuka lagi.")) void window.studiodo!.quitApp(); }} className="flex items-center justify-center gap-1.5 rounded-xl border border-red-400/30 px-2 py-2 text-xs font-medium text-red-500/80 transition hover:bg-red-500/10 hover:text-red-500"><Icon name="power" className="h-4 w-4" />Tutup</button>
                </div>
              )}
            </div>
          </details>
          <button type="button" onClick={logout} className="flex w-full items-center justify-center gap-2 rounded-xl border border-fg/10 px-3 py-2.5 text-sm font-medium text-fg/60 transition hover:border-red-400/50 hover:text-red-500"><Icon name="logout" className="h-4 w-4" />Logout</button>
          <AppVersionFooter />
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto p-4 md:px-4 md:py-2">
        <div className={`mx-auto max-w-7xl ${fitSection ? "flex h-full min-h-0 flex-col" : ""}`}>
          <SubscriptionBanner me={me} />
          <div className="mb-5 flex shrink-0 flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="eyebrow">{currentSection.group}</p>
              <h2 className="mt-1 font-display text-2xl font-bold tracking-tight md:text-[32px]">{currentSection.label}</h2>
              <p className="mt-1.5 text-sm text-[var(--kiosk-muted)] md:text-base">{currentSection.hint}</p>
            </div>
            <div className="flex items-center gap-2">
              {lastUpdated && <span className="hidden text-xs text-fg/40 lg:inline">Diperbarui {lastUpdated.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</span>}
              <div className="flex items-center gap-2 md:hidden"><AdminKeyboardToggle /><AdminThemeToggle /></div>
              <AdminNotificationBell />
              <button
                type="button"
                onClick={() => loadOverview()}
                disabled={refreshing}
                className="flex h-10 items-center gap-2 rounded-full border border-fg/10 bg-surface px-4 text-sm font-medium text-fg/70 shadow-sm transition hover:border-accent/50 hover:text-fg disabled:opacity-50"
              >
                {refreshing ? <Spinner size="sm" /> : <Icon name="refresh" className="h-4 w-4" />}
                {refreshing ? "Memuat…" : "Refresh"}
              </button>
            </div>
          </div>
          <nav className="-mx-4 mb-5 flex gap-1.5 overflow-x-auto px-4 pb-1 md:hidden" aria-label="Menu admin">
            {sections.map((item) => (
              <button key={item.id} type="button" onClick={() => setSection(item.id)} className={`flex shrink-0 items-center gap-2 rounded-full px-3.5 py-2 text-xs font-semibold ${section === item.id ? "bg-accent text-white" : "bg-fg/[0.06] text-fg/60"}`}><Icon name={item.icon} className="h-4 w-4" />{item.label}</button>
            ))}
          </nav>
          {initialLoading ? <OverviewSkeleton /> : (
            <div className={`view-in ${fitSection ? "min-h-0 flex-1" : ""}`} key={section}>
          {section === "monitor" && (
            <div className="flex h-full min-h-0 flex-col gap-3">
              <SubTabs label="Beranda" items={HOME_VIEWS} value={homeView} onChange={setHomeView} />
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
                {homeView === "live" ? (
                  <>
                    <SetupGuideCard onOpenKeys={() => { setSection("kiosk"); setKioskSubtab("keys"); }} />
                    <ReadinessCard onGo={goToReadinessTarget} />
                    <LiveMonitorPanel />
                  </>
                ) : <TrafficMonitor sessions={sessions} traffic={overview.traffic} metrics={metrics} />}
              </div>
            </div>
          )}
          {section === "control" && (
            <div className="flex h-full min-h-0 flex-col gap-3">
              <SubTabs label="Tampilan kiosk" items={CONTROL_VIEWS} value={controlView} onChange={setControlView} />
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
                {(controlView === "style" || controlView === "design") && <DesignScopeBar />}
                {controlView === "style" && <AdminPlaceholder onOpenAdvance={() => setControlView("design")} />}
                {controlView === "design" && <AdvanceKiosk />}
                {controlView === "flow" && <KioskFlowSettings />}
                {controlView === "gallery" && <GalleryProfile />}
              </div>
            </div>
          )}
          {section === "kiosk" && (
            <div className="flex h-full min-h-0 flex-col gap-3">
              <nav className="flex shrink-0 gap-1 rounded-full border border-fg/10 bg-fg/[0.05] p-1" aria-label="Kategori pengaturan kiosk">
                {KIOSK_SUBTABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setKioskSubtab(tab.id)}
                    className={`flex-1 rounded-full px-4 py-2 text-sm font-semibold transition ${kioskSubtab === tab.id ? "bg-accent text-white shadow-md shadow-accent/25" : "text-fg/55 hover:text-fg"}`}
                  >
                    {tab.label}
                  </button>
                ))}
              </nav>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
                {kioskSubtab === "keys" && <KioskKeys />}
                {kioskSubtab === "camera" && <CameraSettings />}
                {kioskSubtab === "printer" && <PrinterSettings />}
                {kioskSubtab === "access" && <OperatorAccessSettings />}
              </div>
            </div>
          )}
          {section === "events" && <EventManager />}
          {section === "cashier" && <CashierPanel api={ownerApi} role="owner" />}
          {section === "finance" && (
            <div className="flex h-full min-h-0 flex-col gap-3">
              {(() => {
                const group = FINANCE_GROUPS.find((g) => g.items.some((item) => item.id === financeSubtab)) ?? FINANCE_GROUPS[0];
                return (
                  <>
                    <nav className="flex shrink-0 gap-1 overflow-x-auto rounded-full border border-fg/10 bg-fg/[0.05] p-1" aria-label="Kategori finance">
                      {FINANCE_GROUPS.map((g) => (
                        <button key={g.id} type="button" onClick={() => { setHistoryRange(null); setFinanceSubtab(g.items[0].id); }} aria-current={group.id === g.id ? "page" : undefined} className={`flex-1 whitespace-nowrap rounded-full px-4 py-2 text-sm font-semibold transition ${group.id === g.id ? "bg-accent text-white shadow-md shadow-accent/25" : "text-fg/55 hover:text-fg"}`}>{g.label}</button>
                      ))}
                    </nav>
                    {group.items.length > 1 && (
                      <div className="flex shrink-0 gap-2" role="tablist" aria-label={group.label}>
                        {group.items.map((item) => (
                          <button key={item.id} type="button" role="tab" aria-selected={financeSubtab === item.id} onClick={() => { setHistoryRange(null); setFinanceSubtab(item.id); }} className={`rounded-full border px-4 py-1.5 text-sm font-medium transition ${financeSubtab === item.id ? "border-fg bg-fg text-canvas" : "border-fg/15 text-fg/60 hover:border-fg/35 hover:text-fg"}`}>{item.label}</button>
                        ))}
                      </div>
                    )}
                  </>
                );
              })()}
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
                {financeSubtab === "income" && <DailyIncomePanel api={ownerApi} onOpenTransactions={(range) => { setHistoryRange(range); setFinanceSubtab("transactions"); }} />}
                {financeSubtab === "transactions" && <TransactionHistory key={historyRange ? `${historyRange.from}:${historyRange.to}` : "all"} api={ownerApi} role="owner" initialDate={historyRange} />}
                {financeSubtab === "packages" && (
                  <div className="space-y-3">
                    <BoothPricePanel onSaved={() => setPackagesVersion((v) => v + 1)} />
                    <PaymentSettings key={packagesVersion} view="packages" />
                    <AdditionalPrintCard />
                  </div>
                )}
                {financeSubtab === "gateway" && <PaymentSettings view="gateway" />}
                {financeSubtab === "promo" && <VoucherManagement />}
                {financeSubtab === "withdraw" && <WithdrawalPanel />}
                {financeSubtab === "share" && <RevenueSharePanel api={ownerApi} />}
              </div>
            </div>
          )}
          {section === "crm" && <CrmPanel />}
          {section === "media" && <MediaLibrary sessions={sessions} downloadAsset={downloadAsset} printAsset={printAsset} downloadingKeys={downloadingKeys} />}
            </div>
          )}
        </div>
      </main>
      <HelpChatButton />
      {printTarget && <PrintPreviewModal {...printTarget} onClose={() => setPrintTarget(null)} />}
      {phoneOpen && <PhoneLinkModal onClose={() => setPhoneOpen(false)} />}
      {tour && <AppTour steps={tour.steps} mode={tour.mode} tenantId={me?.tenantId ?? ""} onStep={goToTourStep} onClose={() => setTour(null)} />}
    </div>
  );
}
