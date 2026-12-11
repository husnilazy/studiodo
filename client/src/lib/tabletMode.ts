// "UI tablet" = tampilan khusus booth tablet. Semua gayanya digantung pada class `tablet-ui` di <html>
// (varian Tailwind `tablet:`, atau selector `html.tablet-ui` di CSS), jadi kiosk Windows tidak ikut berubah.
// Untuk sekarang hanya dinyalakan lewat `?tabletUi=1` (dipakai bingkai preview /tablet.html saat dev);
// aplikasi Android nanti menyalakan class yang sama.
export const isTabletUi = () => document.documentElement.classList.contains("tablet-ui");

export function installTabletMode() {
  if (new URLSearchParams(window.location.search).has("tabletUi")) {
    document.documentElement.classList.add("tablet-ui");
  }
}
