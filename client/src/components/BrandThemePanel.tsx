import { useState, type ReactNode } from "react";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { api } from "@/lib/api";
import { imageFileToDataUrl } from "@/lib/imageDownscale";
import { inputClass } from "@/lib/adminUi";
import { pushToast } from "@/lib/toastStore";
import type { PreviewStage } from "@/lib/previewMode";
import {
  MAX_CUSTOM_FONTS,
  MAX_FONT_BYTES,
  fontFamilyOf,
  sanitizeCustomFonts,
  type BackgroundScreen,
  type BrandTheme,
  type ButtonPaint,
  type CustomFont,
  type ScreenBackground,
} from "../../../server/lib/kioskTheme";

// "Tema bebas": the tenant's own colors, shapes, fonts and screen backgrounds on top of the chosen kiosk style.
// Everything starts as "Ikuti gaya" (unset); the live preview next to this panel shows the result immediately.

const SCREENS: { id: BackgroundScreen; label: string; stage: PreviewStage }[] = [
  { id: "all", label: "Semua layar", stage: "packages" },
  { id: "idle", label: "Layar awal", stage: "idle" },
  { id: "tutorial", label: "Tutorial", stage: "idle" },
  { id: "packages", label: "Pilih paket", stage: "packages" },
  { id: "orientation", label: "Tampilan kamera", stage: "orientation" },
  { id: "payment", label: "Pembayaran", stage: "payment" },
  { id: "frame", label: "Pilih frame", stage: "frame" },
  { id: "capture", label: "Sesi foto", stage: "capture" },
  { id: "preview", label: "Edit foto", stage: "preview" },
  { id: "result", label: "Hasil", stage: "result" },
];

function Card({ title, description, children, action }: { title: string; description?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-3xl border border-fg/10 bg-surface p-5 shadow-glass md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-semibold tracking-tight">{title}</h3>
          {description && <p className="mt-1 max-w-xl text-sm leading-relaxed text-fg/55">{description}</p>}
        </div>
        {action}
      </div>
      <div className="mt-5 space-y-4">{children}</div>
    </section>
  );
}

const chip = (active: boolean) => `rounded-full border px-3.5 py-1.5 text-sm font-semibold transition ${active ? "border-accent bg-accent/10 text-accent" : "border-fg/15 text-fg/65 hover:border-fg/35"}`;

export function Chips<T extends string>({ label, value, options, onChange }: { label: string; value: T | undefined; options: { value: T | undefined; label: string }[]; onChange: (value: T | undefined) => void }) {
  return (
    <div>
      <span className="text-sm font-medium text-fg/70">{label}</span>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {options.map((option) => (
          <button key={option.label} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)} className={chip(value === option.value)}>{option.label}</button>
        ))}
      </div>
    </div>
  );
}

/** A color that can also be left alone. */
export function Color({ label, value, onChange, unset = "Ikuti gaya" }: { label: string; value: string | undefined; onChange: (value: string | undefined) => void; unset?: string }) {
  return (
    <div>
      <span className="text-sm font-medium text-fg/70">{label}</span>
      <div className="mt-1.5 flex items-center gap-2">
        <label className={`relative flex h-10 w-14 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-xl border ${value ? "border-fg/15" : "border-dashed border-fg/30"}`} style={{ background: value }}>
          {!value && <span className="text-lg leading-none text-fg/35">+</span>}
          <input type="color" aria-label={label} value={value ?? "#4f4fe8"} onChange={(event) => onChange(event.target.value.toUpperCase())} className="absolute inset-0 cursor-pointer opacity-0" />
        </label>
        {value ? (
          <>
            <span className="font-mono text-xs uppercase text-fg/60">{value}</span>
            <button type="button" onClick={() => onChange(undefined)} className="ml-auto text-xs font-semibold text-fg/45 underline decoration-dotted hover:text-fg">{unset}</button>
          </>
        ) : (
          <span className="text-xs text-fg/45">{unset}</span>
        )}
      </div>
    </div>
  );
}

/** A slider that stays "Ikuti gaya" until the tenant moves it. */
export function Amount({ label, value, fallback, min, max, unit = "px", unsetLabel = "Ikuti gaya", onChange }: { label: string; value: number | undefined; fallback: number; min: number; max: number; unit?: string; unsetLabel?: string; onChange: (value: number | undefined) => void }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-fg/70">{label}</span>
        {value === undefined ? (
          <span className="text-xs text-fg/45">{unsetLabel}</span>
        ) : (
          <span className="flex items-baseline gap-2">
            <span className="rounded-lg bg-fg/[0.06] px-2 py-0.5 text-xs font-semibold tabular-nums">{value}{unit}</span>
            <button type="button" onClick={() => onChange(undefined)} className="text-xs font-semibold text-fg/45 underline decoration-dotted hover:text-fg">{unsetLabel}</button>
          </span>
        )}
      </div>
      <input type="range" aria-label={label} min={min} max={max} value={value ?? fallback} onChange={(event) => onChange(Number(event.target.value))} className={`mt-2 w-full accent-[var(--accent)] ${value === undefined ? "opacity-50" : ""}`} />
    </div>
  );
}

/** WCAG contrast of two #RRGGBB colors (1 = identical, 21 = black on white). */
function contrast(a: string, b: string) {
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

function PaintFields({ value, onChange, textLabel = "Warna tulisan", gradient = true }: { value: ButtonPaint | undefined; onChange: (patch: ButtonPaint) => void; textLabel?: string; gradient?: boolean }) {
  const hardToRead = value?.bg && value.text && Math.min(contrast(value.bg, value.text), value.bg2 ? contrast(value.bg2, value.text) : 21) < 3;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Color label="Warna tombol" value={value?.bg} onChange={(bg) => onChange({ bg })} />
        <Color label={textLabel} value={value?.text} onChange={(text) => onChange({ text })} />
        {gradient && <Color label="Warna gradasi kedua" unset={value?.bg2 ? "Hapus" : "Tanpa gradasi"} value={value?.bg2} onChange={(bg2) => onChange({ bg2 })} />}
        <Color label="Warna garis tepi" value={value?.border} onChange={(border) => onChange({ border })} />
      </div>
      {value?.bg2 && !value.bg && <p className="text-xs text-amber-600">Isi “Warna tombol” juga supaya gradasinya muncul.</p>}
      {hardToRead && <p role="status" className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-600">Tulisan sulit dibaca di warna tombol ini. Pilih warna yang lebih kontras.</p>}
    </>
  );
}

const newFontId = () => `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

const fail = (title: string, error: unknown) => pushToast({ type: "error", title, sub: error instanceof Error ? error.message : undefined });

export default function BrandThemePanel({ onPreview }: { onPreview: (stage: PreviewStage) => void }) {
  const { config, update } = useBoothConfig();
  const theme = config.brandTheme ?? {};
  const fonts = config.customFonts ?? [];
  const [screen, setScreen] = useState<BackgroundScreen>("all");
  const [busy, setBusy] = useState(false);

  const setTheme = (patch: Partial<BrandTheme>) => update({ brandTheme: { ...useBoothConfig.getState().config.brandTheme, ...patch } });
  const setPaint = (key: "primary" | "secondary" | "shutter", patch: ButtonPaint) => setTheme({ [key]: { ...useBoothConfig.getState().config.brandTheme?.[key], ...patch } });
  const setCard = (patch: NonNullable<BrandTheme["card"]>) => setTheme({ card: { ...useBoothConfig.getState().config.brandTheme?.card, ...patch } });

  const background = config.screenBackgrounds?.[screen];
  const setBackground = (target: BackgroundScreen, next: ScreenBackground | null) => {
    const all = { ...useBoothConfig.getState().config.screenBackgrounds };
    if (next) all[target] = next;
    else delete all[target];
    update({ screenBackgrounds: all });
  };
  // A picture/video background only exists once a file is chosen, so the chosen type is remembered until then.
  const [pendingType, setPendingType] = useState<"image" | "video" | null>(null);
  const shownType = pendingType ?? background?.type;

  const chooseType = (type: ScreenBackground["type"] | undefined) => {
    setPendingType(null);
    if (!type) return setBackground(screen, null);
    if (type === "color") return setBackground(screen, { type, color: background?.color ?? config.backgroundColor });
    if (type === "gradient") return setBackground(screen, { type, color: background?.color ?? config.backgroundGradientStart, color2: background?.color2 ?? config.backgroundGradientEnd, angle: 135 });
    if (background?.type !== type) setPendingType(type);
  };

  const pickBackgroundFile = async (file: File, type: "image" | "video") => {
    const target = screen;
    setBusy(true);
    try {
      let url: string;
      if (type === "video") {
        if (file.size > 120 * 1024 * 1024) throw new Error("Video maksimal 120 MB.");
        url = (await api.uploadBrandingVideo(file)).url;
      } else {
        url = await imageFileToDataUrl(file, { maxDimension: 1920 });
      }
      setBackground(target, { type, url, dim: useBoothConfig.getState().config.screenBackgrounds?.[target]?.dim ?? 0 });
      setPendingType(null);
    } catch (error) {
      fail("File tidak bisa dipakai", error);
    } finally {
      setBusy(false);
    }
  };

  const addFont = async (file: File) => {
    try {
      if (file.size > MAX_FONT_BYTES) throw new Error(`Maksimal ${MAX_FONT_BYTES / 1024} KB per file. Pakai format WOFF2 supaya lebih kecil.`);
      const dataUrl = await readAsDataUrl(file);
      const candidate: CustomFont = { id: newFontId(), name: file.name.replace(/\.[^.]+$/, ""), dataUrl: dataUrl.replace(/^data:;base64,/, "data:font/ttf;base64,") };
      const checked = sanitizeCustomFonts([...useBoothConfig.getState().config.customFonts, candidate]);
      if (!checked.ok) throw new Error(checked.error);
      update({ customFonts: checked.fonts });
    } catch (error) {
      fail("Font tidak bisa dipakai", error);
    }
  };

  const removeFont = (id: string) => {
    update({
      customFonts: fonts.filter((f) => f.id !== id),
      brandTheme: { ...theme, fontDisplay: theme.fontDisplay === id ? undefined : theme.fontDisplay, fontBody: theme.fontBody === id ? undefined : theme.fontBody },
    });
  };

  const touched = Object.keys(theme).length > 0 || Object.keys(config.screenBackgrounds ?? {}).length > 0;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-fg/[0.04] px-4 py-3">
        <p className="max-w-xl text-xs leading-relaxed text-fg/60">Pengaturan di sini menimpa gaya kiosk. Yang bertuliskan <b>Ikuti gaya</b> tidak diubah. Warna dasar (latar, kartu, teks, aksen) ada di tab Warna & font.</p>
        <button
          type="button"
          disabled={!touched}
          onClick={() => { if (window.confirm("Kembalikan semua tombol, kartu, judul, dan latar layar ke gaya kiosk? File font tetap tersimpan.")) { setPendingType(null); update({ brandTheme: {}, screenBackgrounds: {} }); } }}
          className="rounded-xl border border-fg/10 px-3.5 py-2 text-sm font-medium text-fg/60 transition enabled:hover:border-red-400/50 enabled:hover:text-red-500 disabled:opacity-40"
        >
          Reset tema bebas
        </button>
      </div>

      <Card title="Tombol utama" description="Tombol aksi di tiap layar: Pilih paket, Lanjut, Bayar, dan sejenisnya.">
        <PaintFields value={theme.primary} onChange={(patch) => setPaint("primary", patch)} />
      </Card>

      <Card title="Tombol biasa" description="Tombol pendamping: Kembali, Tanpa frame, Tutup, dan sejenisnya.">
        <PaintFields value={theme.secondary} onChange={(patch) => setPaint("secondary", patch)} />
      </Card>

      <Card title="Bentuk semua tombol">
        <Amount label="Sudut membulat" value={theme.buttonRadius} fallback={14} min={0} max={60} onChange={(buttonRadius) => setTheme({ buttonRadius })} />
        <Amount label="Tebal garis tepi" value={theme.buttonBorderWidth} fallback={1} min={0} max={6} onChange={(buttonBorderWidth) => setTheme({ buttonBorderWidth })} />
        <Chips label="Bayangan" value={theme.buttonShadow} onChange={(buttonShadow) => setTheme({ buttonShadow })} options={[{ value: undefined, label: "Ikuti gaya" }, { value: "none", label: "Tanpa" }, { value: "soft", label: "Lembut" }, { value: "hard", label: "Tegas" }]} />
        <Chips label="Huruf tombol" value={theme.buttonUppercase ? "upper" : undefined} onChange={(v) => setTheme({ buttonUppercase: v === "upper" ? true : undefined })} options={[{ value: undefined, label: "Seperti ditulis" }, { value: "upper", label: "KAPITAL SEMUA" }]} />
      </Card>

      <Card title="Tombol jepret" description="Tombol kamera di layar Sesi foto." action={<button type="button" onClick={() => onPreview("capture")} className="text-sm font-semibold text-accent hover:underline">Lihat di pratinjau</button>}>
        <PaintFields value={theme.shutter} onChange={(patch) => setPaint("shutter", patch)} textLabel="Warna ikon" />
        <Chips label="Bentuk" value={theme.shutter?.shape} onChange={(shape) => setTheme({ shutter: { ...theme.shutter, shape } })} options={[{ value: undefined, label: "Ikuti gaya" }, { value: "circle", label: "Bulat" }, { value: "rounded", label: "Membulat" }, { value: "square", label: "Kotak" }]} />
      </Card>

      <Card title="Kartu, panel & judul">
        <div className="grid gap-4 sm:grid-cols-2">
          <Color label="Warna kartu" value={theme.card?.bg} onChange={(bg) => setCard({ bg })} />
          <Color label="Garis tepi kartu" value={theme.card?.border} onChange={(border) => setCard({ border })} />
          <Color label="Warna judul layar" value={theme.headingColor} onChange={(headingColor) => setTheme({ headingColor })} />
        </div>
        {theme.card?.bg && contrast(theme.card.bg, config.textColor) < 3 && <p role="status" className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-600">Tulisan di kartu sulit dibaca. Sesuaikan juga “Teks utama” dan “Teks sekunder” di tab Warna &amp; font.</p>}
        {theme.card?.bg && <Amount label="Kepekatan kartu" unit="%" value={theme.card.opacity} fallback={100} min={0} max={100} onChange={(opacity) => setCard({ opacity })} />}
        <Amount label="Tebal garis kartu" value={theme.card?.borderWidth} fallback={1} min={0} max={6} onChange={(borderWidth) => setCard({ borderWidth })} />
        <Amount label="Sudut kartu" value={theme.card?.radius} fallback={24} min={0} max={60} onChange={(radius) => setCard({ radius })} />
      </Card>

      <Card
        title="Font sendiri"
        description={`Upload font brand kamu (TTF, OTF, WOFF, WOFF2; maks ${MAX_FONT_BYTES / 1024} KB, ${MAX_CUSTOM_FONTS} file). Pastikan lisensinya boleh dipakai di aplikasi.`}
        action={
          <label className={`rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white transition ${fonts.length >= MAX_CUSTOM_FONTS ? "pointer-events-none opacity-40" : "cursor-pointer hover:brightness-110"}`}>
            Upload font
            <input type="file" accept=".ttf,.otf,.woff,.woff2" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void addFont(file); event.target.value = ""; }} />
          </label>
        }
      >
        {fonts.length === 0 && <p className="text-sm text-fg/45">Belum ada font sendiri. Font yang dipakai mengikuti pilihan Huruf di atas.</p>}
        {fonts.map((font) => (
          <div key={font.id} className="rounded-2xl border border-fg/10 p-3.5">
            {/* Registers the font for this sample even while it is not chosen for the kiosk yet. */}
            <style>{`@font-face { font-family: "${fontFamilyOf(font.id)}"; src: url("${font.dataUrl}"); }`}</style>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-2xl leading-tight" style={{ fontFamily: `"${fontFamilyOf(font.id)}", sans-serif` }}>Abadikan momen 123</p>
                <p className="mt-1 truncate text-xs text-fg/45">{font.name}</p>
              </div>
              <button type="button" onClick={() => removeFont(font.id)} className="shrink-0 text-xs font-semibold text-red-500 hover:underline">Hapus</button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" aria-pressed={theme.fontDisplay === font.id} onClick={() => setTheme({ fontDisplay: theme.fontDisplay === font.id ? undefined : font.id })} className={chip(theme.fontDisplay === font.id)}>Pakai untuk judul</button>
              <button type="button" aria-pressed={theme.fontBody === font.id} onClick={() => setTheme({ fontBody: theme.fontBody === font.id ? undefined : font.id })} className={chip(theme.fontBody === font.id)}>Pakai untuk teks</button>
            </div>
          </div>
        ))}
      </Card>

      <Card title="Latar layar" description="Satu latar untuk semua layar, atau beda tiap layar. Cover di tab Identitas & layar awal tetap tampil di atas latar layar awal.">
        <label className="block">
          <span className="text-sm font-medium text-fg/70">Layar yang diatur</span>
          <select
            className={inputClass}
            value={screen}
            onChange={(event) => {
              const next = event.target.value as BackgroundScreen;
              setScreen(next);
              setPendingType(null);
              onPreview(SCREENS.find((item) => item.id === next)!.stage);
            }}
          >
            {SCREENS.map((item) => <option key={item.id} value={item.id}>{item.label}{config.screenBackgrounds?.[item.id] ? " •" : ""}</option>)}
          </select>
        </label>
        <Chips
          label="Jenis latar"
          value={shownType}
          onChange={chooseType}
          options={[{ value: undefined, label: screen === "all" ? "Ikuti gaya" : "Ikut latar semua layar" }, { value: "color", label: "Warna" }, { value: "gradient", label: "Gradasi" }, { value: "image", label: "Gambar" }, { value: "video", label: "Video" }]}
        />
        {!pendingType && background && (background.type === "color" || background.type === "gradient") && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Color label={background.type === "color" ? "Warna latar" : "Warna awal"} unset="Hapus latar" value={background.color} onChange={(color) => setBackground(screen, color ? { ...background, color } : null)} />
            {background.type === "gradient" && <Color label="Warna akhir" unset="Samakan" value={background.color2} onChange={(color2) => setBackground(screen, { ...background, color2: color2 ?? background.color })} />}
          </div>
        )}
        {!pendingType && background?.type === "gradient" && <Amount label="Arah gradasi" unit="°" value={background.angle} fallback={135} min={0} max={360} onChange={(angle) => setBackground(screen, { ...background, angle: angle ?? 135 })} />}
        {(shownType === "image" || shownType === "video") && (
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-fg/20 p-3">
            {!pendingType && background?.url && (shownType === "video" ? <video src={background.url} muted className="h-16 w-24 rounded-xl object-cover" /> : <img src={background.url} alt="" className="h-16 w-24 rounded-xl object-cover" />)}
            <label className="cursor-pointer rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white transition hover:brightness-110">
              {busy ? "Memproses…" : !pendingType && background?.url ? "Ganti file" : shownType === "video" ? "Pilih video" : "Pilih gambar"}
              <input type="file" accept={shownType === "video" ? "video/mp4,video/quicktime,.mp4,.mov" : "image/*"} disabled={busy} className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void pickBackgroundFile(file, shownType); event.target.value = ""; }} />
            </label>
            <span className="text-xs text-fg/45">{shownType === "video" ? "MP4 / MOV, diputar berulang tanpa suara." : "Otomatis dikecilkan agar ringan."}</span>
          </div>
        )}
        {!pendingType && background?.url && <Amount label="Gelapkan latar" unit="%" value={background.dim} fallback={0} min={0} max={80} onChange={(dim) => setBackground(screen, { ...background, dim: dim ?? 0 })} />}
      </Card>
    </>
  );
}
