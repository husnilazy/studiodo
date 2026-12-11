# STUDIODO Uji Kamera (tahap 0A)

Aplikasi Android terpisah untuk menjawab: **bisakah tablet mengontrol Canon EOS 1300D lewat kabel USB?**
Tidak terhubung ke server dan tidak menyentuh aplikasi kiosk.

Status: kode belum pernah di-build maupun dijalankan di perangkat.

## Build di Android Studio

1. Pasang Android Studio dengan pilihan standar (https://developer.android.com/studio).
2. **Open** folder `android-camera-test` ini (bukan folder induknya). Tunggu Gradle sync; butuh internet.
   Kalau Android Studio menawarkan upgrade plugin, boleh dilewati.
3. Tes unit: klik kanan `app/src/test` > **Run tests**.
4. APK: menu **Build > Build App Bundle(s) / APK(s) > Build APK(s)**.
   Hasilnya `app/build/outputs/apk/debug/app-debug.apk`.
5. Salin APK ke tablet dan pasang (izinkan "instal dari sumber ini"). Bisa juga Run lewat debugging nirkabel.

## Persiapan kamera

- Kartu SD terpasang dan masih ada ruang.
- Kualitas gambar **JPEG** (Large). RAW saja tidak akan terunduh.
- Mode **M**, lensa **MF** untuk tes pertama (supaya jepret tidak gagal karena fokus).
- Matikan auto power off di menu kamera.
- Sambungan: kabel USB kamera (mini-B) > adaptor OTG atau hub USB-C > tablet.

## Langkah tes

| # | Tes | Lulus kalau |
|---|-----|-------------|
| 1 | Colok kamera, buka aplikasi, izinkan USB | Status "Tersambung" |
| 2 | Live view on, biarkan 1 menit | Gambar bergerak lancar; catat fps |
| 3 | Jepret | Log menampilkan ukuran sekitar 5184x3456 (rasio 3:2) dan waktunya |
| 4 | Tes 20x jepret (live view tetap menyala) | 20 berhasil, 0 gagal |
| 5 | Cabut kabel saat live view, pasang lagi | Tersambung lagi dan live view bisa dinyalakan |
| 6 | Ulangi tes 4 dengan lensa AF | Tidak ada penolakan fokus |
| 7 | Live view 15 menit | Tidak putus; cek panas kamera dan tablet |
| 8 | Pakai hub yang mengecas, ulangi tes 2 dan 4 | Tablet mengecas sambil kamera tersambung |

Ukuran foto mengikuti pengaturan rasio dan kualitas di kamera.

Setelah selesai, tekan **Kirim laporan** (juga kalau ada yang gagal) dan kirim teksnya.

Foto uji tersimpan di `Android/data/id.studiodo.camtest/files/` di tablet.

## Belum termasuk

Pengaturan ISO/shutter/aperture, simpan langsung ke tablet tanpa kartu SD, kamera selain Canon, dan integrasi ke kiosk.

## Sumber protokol

- https://github.com/michaelzoech/remoteyourcam-usb (Apache-2.0): format event, live view, set properti, jepret.
- https://github.com/gphoto/libgphoto2 (LGPL): nilai opcode dan urutan pembukaan sesi.

Hanya fakta protokol yang dipakai; tidak ada kode yang disalin. Perintah unduh (GetObjectInfo/GetObject) memakai
operasi PTP standar dan **tidak diverifikasi dari kedua sumber itu**, jadi ini bagian yang paling perlu diperhatikan saat tes.
