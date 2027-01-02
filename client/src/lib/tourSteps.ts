// Tur aplikasi (Admin) — daftar langkah.
//
// CARA MENAMBAH FITUR BARU SAAT RILIS (lihat juga docs/app-tour.md):
//   1. Tambahkan satu objek di akhir TOUR_STEPS dengan `id` UNIK yang belum pernah dipakai (jangan pernah mengganti id lama:
//      id inilah yang mengingat langkah mana yang sudah dilihat tenant) dan `since` = versi aplikasi rilis itu.
//   2. Tenant lama yang sudah pernah melihat tur otomatis hanya diperlihatkan langkah BARU ("Yang baru di STUDIODO").
//      Tenant baru melihat semuanya. Tombol "Tur aplikasi" di sidebar memutar ulang semuanya kapan saja.
//   3. Mengubah teks langkah lama boleh; menghapus langkah juga aman.

export type TourSection = "monitor" | "control" | "advance" | "gallery" | "kiosk" | "flow" | "cashier" | "finance" | "crm" | "traffic" | "media" | "events";

export interface TourStep {
  /** Unik dan tetap selamanya. */
  id: string;
  /** Versi aplikasi saat langkah ini ditambahkan (hanya catatan). */
  since: string;
  title: string;
  body: string;
  /** Bagian dashboard yang dibuka otomatis saat langkah ini tampil. */
  section?: TourSection;
  kioskSubtab?: "keys" | "camera" | "printer" | "access";
  financeSubtab?: "income" | "transactions" | "packages" | "gateway" | "promo" | "withdraw" | "share";
}

export const TOUR_STEPS: TourStep[] = [
  { id: "welcome", since: "0.1.40", title: "Selamat datang di STUDIODO", body: "Ini tur singkat Admin: tempat kamu mengatur booth, harga, tampilan kiosk, dan melihat penghasilan. Cukup 2 menit. Kamu bisa keluar kapan saja dan memutarnya lagi lewat tombol “Tur aplikasi” di menu samping." },
  { id: "launch-kiosk", since: "0.1.40", section: "monitor", title: "Luncurkan & tutup kiosk", body: "Kiosk adalah layar yang dipakai customer. Tombol “Buka Kiosk” / “Tutup Kiosk” ada di bagian bawah menu samping. Saat kiosk berjalan layar penuh, kembali ke Admin dengan Ctrl+Shift+A atau ketuk sudut layar kiosk 5 kali." },
  { id: "monitor", since: "0.1.40", section: "monitor", title: "Monitor Booth", body: "Pantau semua booth dalam satu layar: siapa yang sedang sesi, menunggu bayar, atau offline. Di atasnya ada daftar “Kesiapan booth” yang menunjukkan apa lagi yang perlu dilengkapi sebelum dipakai customer." },
  { id: "control", since: "0.1.40", section: "control", title: "Kustomisasi Kiosk", body: "Ubah logo, warna, teks, dan tombol kiosk. Pratinjau di sebelahnya memakai kiosk asli, jadi apa yang kamu lihat sama dengan yang customer lihat." },
  { id: "gallery", since: "0.1.40", section: "gallery", title: "Profil Gallery", body: "Customer menerima foto lewat halaman galeri publik. Atur nama, logo, dan tampilannya di sini supaya terasa seperti brand kamu." },
  { id: "kiosk-keys", since: "0.1.40", section: "kiosk", kioskSubtab: "keys", title: "Key booth", body: "Setiap booth punya key. Tempel key di komputer booth untuk mengaktifkannya (satu key = satu komputer). Punya booth tambahan? Buat key baru di sini lalu masukkan di aplikasi komputer lain." },
  { id: "kiosk-camera-printer", since: "0.1.40", section: "kiosk", kioskSubtab: "camera", title: "Kamera & printer", body: "Pilih kamera, atur ISO / shutter / white balance, dan pilih printer + ukuran kertas. Lakukan satu kali uji sesi setelah mengubahnya." },
  { id: "kiosk-access", since: "0.1.40", section: "kiosk", kioskSubtab: "access", title: "Akses operator", body: "Atur PIN kru dan sudut layar yang diketuk untuk membuka konsol operator di kiosk, supaya staf bisa masuk tanpa keyboard." },
  { id: "flow", since: "0.1.40", section: "flow", title: "Flow Kiosk", body: "Atur urutan layar yang dilalui customer: pilih paket, bayar, foto, pilih frame, hasil. Layar yang tidak dibutuhkan bisa dimatikan." },
  { id: "finance-packages", since: "0.1.40", section: "finance", financeSubtab: "packages", title: "Paket & harga", body: "Buat paket foto (jumlah foto, harga, cetak). Ini yang customer pilih di kiosk." },
  { id: "finance-gateway", since: "0.1.40", section: "finance", financeSubtab: "gateway", title: "Pembayaran QRIS", body: "Hubungkan pembayaran supaya customer bisa bayar QRIS di kiosk. Tanpa ini kiosk hanya bisa dipakai gratis atau dengan voucher." },
  { id: "finance-promo", since: "0.1.40", section: "finance", financeSubtab: "promo", title: "Voucher & promosi", body: "Buat kode voucher untuk diskon atau sesi gratis, lalu cetak atau bagikan ke customer." },
  { id: "finance-withdraw", since: "0.1.40", section: "finance", financeSubtab: "withdraw", title: "Saldo & penarikan", body: "Lihat saldo dari pembayaran QRIS dan ajukan penarikan ke rekening kamu. Kebijakan jeda dan batas penarikan tampil di panel ini." },
  { id: "crm", since: "0.1.40", section: "crm", title: "Pelanggan / CRM", body: "Semua customer di satu tempat: hubungi lewat WhatsApp, beri catatan dan label, dan lihat riwayat sesinya." },
  { id: "traffic", since: "0.1.40", section: "traffic", title: "Traffic", body: "Jumlah sesi dan performa booth per hari, supaya kamu tahu jam ramai dan paket yang paling laku." },
  { id: "media", since: "0.1.40", section: "media", title: "Database Foto & Video", body: "Semua foto, GIF, dan video dari setiap sesi. Unduh, cetak ulang, atau kirim ulang ke customer." },
  { id: "frames", since: "0.1.40", section: "monitor", title: "Kelola Frame", body: "Menu “Frame & Stiker” di sidebar adalah tempat mengunggah dan menyusun frame (bingkai foto) yang dipilih customer." },
  { id: "offline-mode", since: "0.1.40", section: "kiosk", kioskSubtab: "access", title: "Internet putus? Sesi tetap jalan", body: "Foto disimpan di komputer booth lalu dikirim otomatis saat internet kembali. Pembayaran tunai saat offline butuh PIN petugas, jadi atur PIN di Perangkat Booth → Operator & Offline. Sesi offline tampil sebagai “Offline (cek manual)” di Transaksi. Saklar Offline mode ada di halaman yang sama." },
  { id: "phone", since: "0.1.40", section: "monitor", title: "Admin di HP", body: "Tombol “Pantau di HP” di menu samping membuat QR sekali pakai. Pindai dengan HP dan Admin langsung terbuka tanpa login, lalu HP itu tetap masuk selama 30 hari." },
  { id: "reprint-preview", since: "0.1.41", section: "media", title: "Pratinjau sebelum cetak ulang", body: "Tombol cetak di Database Foto & Video kini membuka pratinjau berkas yang akan dikirim ke printer. Cek kertas dan orientasinya, lalu pilih Print 1×, 2×, atau jumlah sendiri. Cetak ulang memakai setelan printer booth, sama seperti cetak saat sesi." },
  { id: "ui-builder", since: "0.1.42", section: "control", title: "UI Builder & tema lanjutan", body: "Perancang layar ada di Tampilan Kiosk → Desain layar: atur sendiri letak tombol, teks, gambar, dan video di layar-layar kiosk. “Tema lanjutan” di tab Warna & tombol mengatur warna, bentuk tombol, font, dan latar. Tanpa diubah, tampilan kiosk tetap seperti sebelumnya." },
  { id: "printer-connection", since: "0.1.42", section: "kiosk", kioskSubtab: "printer", title: "Cek sambungan printer & cetak sekali", body: "Pengaturan printer kini menunjukkan printer tersambung lewat kabel USB atau Wi-Fi / jaringan, beserta statusnya. Di layar hasil, satu sesi hanya dicetak sekali walau tombolnya ditekan berkali-kali. Perlu cetak lagi? Pakai Database Foto & Video." },
  { id: "custom-frames", since: "0.1.43", section: "monitor", title: "Frame Pelanggan", body: "Pelanggan ingin pakai desain sendiri? Unggah lewat tombol “Frame Pelanggan” di Frame & Stiker, lalu setelah dibayar tekan “Jual & buat voucher”. Sesi dengan kode itu langsung memakai frame mereka, dan frame itu tidak muncul untuk pelanggan lain." },
  { id: "voucher-slip", since: "0.1.44", section: "monitor", title: "Cetak struk voucher", body: "Setelah menjual di “Frame Pelanggan”, tekan “Cetak struk” untuk memberi pelanggan struk berisi rincian pembayaran dan kode vouchernya. Printer struk bisa dipilih terpisah dari printer foto, dan pilihannya diingat di komputer ini." },
  { id: "cashier", since: "0.1.51", section: "cashier", title: "Menu Kasir", body: "Terima uang cash di sini: jual paket atau buat invoice cash, lalu berikan kode booth ke pelanggan. Tiap booth punya laci kas dan shift sendiri. Buat akun crew di tab “Crew & PIN” supaya staf tidak memakai akun pemilik." },
  { id: "finance-income", since: "0.1.51", section: "finance", financeSubtab: "income", title: "Penghasilan harian", body: "Uang masuk per hari, per booth, dan per kasir, dengan QRIS dan cash dipisah. Di tab Transaksi, klik satu baris untuk melihat detail dan mencocokkannya dengan DOKU." },
  { id: "advance", since: "0.1.55", section: "advance", title: "Menu Advance", body: "Perancang layar ada di Tampilan Kiosk → Desain layar. Pilih salah satu dari sembilan layar kiosk, lalu atur tiap elemennya: posisi, ukuran, warna, tulisan tombol, atau tambah teks, gambar, dan video sendiri. Desain baru dipakai pelanggan setelah kamu menekan Terbitkan." },
  { id: "payment-sound", since: "0.1.55", section: "finance", financeSubtab: "gateway", title: "Bunyi uang masuk", body: "Di Finance → Pembayaran & Saldo → Metode pembayaran ada pengaturan “Bunyi uang masuk”: kiosk berbunyi ting-ting saat QRIS pelanggan berhasil dibayar. Tekan “Tes bunyi” untuk mencoba volumenya." },
  { id: "multicam-switch", since: "0.1.55", section: "kiosk", kioskSubtab: "camera", title: "Ganti kamera saat sesi foto", body: "Dengan kamera Sudut 2 aktif, pilihan kamera muncul di kiri atas layar sesi foto. Ketuk nama kamera untuk memindahkan live view ke kamera itu. Tanda “foto ini” menunjukkan kamera yang akan menjepret." },
  { id: "menu-tidier", since: "0.1.56", section: "monitor", title: "Menu admin lebih ringkas", body: "Menu digabung per topik. Beranda memuat Monitor booth dan Statistik. Tampilan Kiosk memuat Tema, Desain layar, Urutan layar, dan Galeri publik. Finance jadi empat tab: Penghasilan, Paket & Promo, Pembayaran & Saldo, dan Bagi Hasil. Tombol jarang pakai (restart, tur, serahkan ke kasir) ada di “Lainnya” di bawah menu." },
  { id: "printer-borderless", since: "0.1.56", section: "kiosk", kioskSubtab: "printer", title: "Hilangkan garis putih di tepi cetakan", body: "Di tab Cetak ada bagian “Hilangkan garis putih di tepi”. Tekan “Cek setelan driver” untuk melihat kertas, Borderless, dan jenis kertas printer, lalu “Setel 4x6 tanpa border”. Untuk Canon, pilih Amount of Extension (Minimum, Middle, Maximum). Setelah itu isi kertas foto dan coba Test print." },
  { id: "gallery-per-booth", since: "0.1.56", section: "media", title: "Galeri per booth", body: "Di Foto & Video ada kartu ringkasan tiap booth (sesi, pendapatan, jumlah foto/video/GIF). Ketuk kartu untuk melihat hanya hasil booth itu. Filter jenis file dan urutan juga tersedia." },
  { id: "revenue-share", since: "0.1.56", section: "finance", financeSubtab: "share", title: "Bagi hasil dengan mitra", body: "Booth ditaruh di kafe atau tempat orang lain? Buat perjanjian di Finance → Bagi Hasil: pilih booth (atau semua), persen mitra, dan dihitung dari pemasukan kotor atau setelah biaya. Bagian mitra dihitung otomatis dari uang yang tercatat, dan kamu bisa mencatat pembayaran ke mitra. Aplikasi tidak mentransfer uang." },
  { id: "mobile-monitor", since: "0.1.56", section: "monitor", title: "Pantau booth dari HP + notifikasi", body: "Tombol “Pantau di HP” membuat QR. Di HP, halaman Pantau menampilkan pendapatan hari ini, status tiap booth, dan transaksi terakhir. Pasang sebagai aplikasi lalu aktifkan notifikasi untuk dapat kabar saat ada pembayaran, booth offline, atau kamera/printer bermasalah. Di iPhone, tambahkan ke Layar Utama dulu." },
  { id: "video-whole-take", since: "0.1.56", section: "monitor", title: "Video sesi tanpa frame", body: "Paket video tanpa frame kini menghasilkan rekaman utuh sesi dari live view (HD), bukan slideshow foto." },
  { id: "event-vouchers", since: "0.1.57", section: "events", title: "Voucher masuk event", body: "Atur event → Cara tamu masuk → Voucher event. Di dashboard event ada tab Voucher: tempel kode dari tiket penyelenggara, impor file CSV/Excel, atau buat kode otomatis." },
  { id: "event-look", since: "0.1.57", section: "events", title: "Tampilan & mode sesi per event", body: "Di Atur event kamu bisa memilih gaya kiosk, tata letak, hitung mundur, fitur untuk tamu, dan harga tambah cetak khusus event. Setelah event selesai booth kembali ke pengaturan biasa." },
  { id: "design-per-booth", since: "0.1.59", section: "control", title: "Desain per booth", body: "Di Tampilan Kiosk pilih “Booth ini saja” atau “Semua booth” sebelum mengubah desain. Booth ini saja: perubahan tidak ikut ke booth lain." },
  { id: "event-one-price", since: "0.1.59", section: "events", title: "Event satu harga", body: "Atur event → Bayar → Harga per sesi. Tamu langsung bayar atau pakai voucher tanpa memilih paket, dan langkah tambahannya bisa kamu nyalakan atau matikan." },
  { id: "voucher-numbered", since: "0.1.60", section: "events", title: "Kode voucher berurutan", body: "Di dashboard event → Voucher, buat kode mengikuti tiket penyelenggara, mis. PB-001 sampai PB-100. Awalan, rentang nomor, jumlah digit, dan akhiran bisa diatur." },
  { id: "new-styles", since: "0.1.61", section: "control", title: "Gaya baru: Studio Segar & Butik", body: "Dua gaya kiosk baru ada di Tampilan Kiosk. Butik punya tombol geser, panduan kartu map, dan tamu bisa memilih foto favorit kalau jepretan lebih banyak dari kotak frame. Bar langkah di atas layar sekarang bisa ditampilkan atau disembunyikan." },
  { id: "voice-guide", since: "0.1.61", section: "kiosk", kioskSubtab: "camera", title: "Panduan suara", body: "Centang “Panduan suara” supaya booth memandu tamu: Ready, hitung mundur, foto selanjutnya, sampai hasil. Tanpa centang itu, bunyi bip seperti biasa." },
  { id: "event-report", since: "0.1.62", section: "events", title: "Laporan event", body: "Dashboard event → Laporan: bayar QRIS, cash, voucher pengunjung, voucher karyawan, dan cetak tambahan dipisah. Ketuk kode sesi untuk melihat foto tamunya, lalu unduh PDF atau CSV. Bagi hasil per event diatur di Atur event." },
  { id: "cash-code", since: "0.1.62", section: "events", title: "Kode cash & voucher karyawan", body: "Dashboard event → Voucher & kode cash: buat kode yang mudah diketik petugas setelah menerima uang tunai. Bisa dipakai berkali-kali dan tercatat sebagai cash. Voucher karyawan dicatat terpisah dan tidak dihitung pemasukan." },
  { id: "event-public-gallery", since: "0.1.62", section: "events", title: "Link galeri publik", body: "Dashboard event → Galeri & cetak → Buat link publik. Tamu membuka link atau scan QR, mencari fotonya sendiri, lalu mengunduh. Hanya hasil berframe yang tampil, dan link bisa dimatikan kapan saja." },
];

const seenKey = (tenantId: string) => `studiodo-tour-seen:${tenantId || "-"}`;

export function readSeenTourSteps(tenantId: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(seenKey(tenantId)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function markTourSeen(tenantId: string) {
  try { localStorage.setItem(seenKey(tenantId), JSON.stringify(TOUR_STEPS.map((s) => s.id))); } catch { /* the tour just shows again next time */ }
}

/** What to show automatically: everything for a first-timer, only the new steps for someone who finished the tour before, nothing otherwise. */
export function pendingTour(tenantId: string): { mode: "welcome" | "whatsnew"; steps: TourStep[] } | null {
  const seen = readSeenTourSteps(tenantId);
  if (seen.length === 0) return { mode: "welcome", steps: TOUR_STEPS };
  const fresh = TOUR_STEPS.filter((s) => !seen.includes(s.id));
  return fresh.length ? { mode: "whatsnew", steps: fresh } : null;
}
