import { Link } from "wouter";
import { Icon } from "@/components/kiosk/Icons";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { panel } from "@/lib/adminUi";
import { SCREEN_SPECS, type DesignScreen, type ScreenDesign } from "../../../server/lib/screenDesign";

// "Advance": the one place where a tenant redesigns the kiosk freely. Every screen of the customer's path opens in the full
// designer (ScreenDesigner), where every block — buttons, texts, pictures, live view, shutter — can be moved, resized, recoloured,
// renamed or hidden, and own texts, pictures, videos and running text can be added. The simpler tabs under "Kustomisasi Kiosk"
// (style, colours, fonts) stay for people who just want a quick change.

const SCREENS: { key: DesignScreen; configKey: "idleDesign" | "tutorialDesign" | "packagesDesign" | "orientationDesign" | "paymentDesign" | "frameDesign" | "captureDesign" | "editDesign" | "resultDesign"; hint: string }[] = [
  { key: "idle", configKey: "idleDesign", hint: "Logo, judul, tombol mulai, promo, dan latar cover." },
  { key: "tutorial", configKey: "tutorialDesign", hint: "Langkah-langkah cara memakai booth." },
  { key: "packages", configKey: "packagesDesign", hint: "Kartu paket, harga, dan tombolnya." },
  { key: "orientation", configKey: "orientationDesign", hint: "Pilihan tampilan kamera (mirror atau asli)." },
  { key: "payment", configKey: "paymentDesign", hint: "Total, cara bayar, dan tombol kembali." },
  { key: "frame", configKey: "frameDesign", hint: "Pilihan frame, filter, dan pratinjaunya." },
  { key: "capture", configKey: "captureDesign", hint: "Live view, tombol jepret, daftar foto, zoom, mirror, filter." },
  { key: "preview", configKey: "editDesign", hint: "Edit foto: tab, alat, stiker, dan tombol selesai." },
  { key: "result", configKey: "resultDesign", hint: "Hasil foto, QR unduh, cetak, kirim, dan mulai ulang." },
];

export default function AdvanceKiosk() {
  const config = useBoothConfig((s) => s.config);
  const designOf = (configKey: (typeof SCREENS)[number]["configKey"]) => config[configKey] as ScreenDesign | null | undefined;
  const customCount = SCREENS.filter((screen) => designOf(screen.configKey)?.enabled).length;

  return (
    <div className="space-y-5 lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pb-3 lg:pr-2">
      <div className={`${panel} flex flex-wrap items-center justify-between gap-3 !p-4`}>
        <p className="max-w-2xl text-sm text-fg/55">Pilih satu layar lalu atur tiap elemennya: geser, besarkan, ganti warna dan tulisan, sembunyikan, atau tambah teks, gambar, dan video. Perubahan jadi draf dan baru dipakai pelanggan setelah Terbitkan.</p>
        <span className="rounded-full bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent">{customCount} dari {SCREENS.length} layar memakai desain sendiri</span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {SCREENS.map((screen, index) => {
          const design = designOf(screen.configKey);
          const custom = Boolean(design?.enabled);
          const blocks = design ? design.landscape.length : 0;
          return (
            <Link
              key={screen.key}
              href={`/admin/ui-builder/${screen.key}`}
              className={`group flex flex-col justify-between gap-4 rounded-3xl border bg-surface p-5 shadow-glass transition hover:-translate-y-0.5 hover:shadow-lift ${custom ? "border-accent/45" : "border-fg/10"}`}
            >
              <div>
                <div className="flex items-center justify-between gap-3">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-fg/[0.07] text-sm font-bold text-fg/70">{index + 1}</span>
                  <span className={`rounded-full px-2.5 py-1 text-[0.7rem] font-semibold ${custom ? "bg-emerald-500/12 text-emerald-600" : "bg-fg/[0.06] text-fg/50"}`}>{custom ? "Desain sendiri · aktif" : "Bawaan"}</span>
                </div>
                <h3 className="mt-3 font-display text-lg font-semibold">{SCREEN_SPECS[screen.key].label}</h3>
                <p className="mt-1 text-sm text-fg/55">{screen.hint}</p>
              </div>
              <div className="flex items-center justify-between text-sm font-semibold text-accent">
                <span>{custom ? `${blocks} elemen diatur` : "Mulai dari template"}</span>
                <span className="inline-flex items-center gap-1 transition group-hover:translate-x-0.5">Rancang <Icon name="arrow-right" className="h-4 w-4" /></span>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
