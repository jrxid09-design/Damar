---
name: create-plugin
description: Create a new Damar plugin with manifest, entry point, and least-privilege permissions; use when a capability needs code, lifecycle hooks, or integration beyond a plain skill.
---

# Membuat Plugin Damar Baru

## Kapan dipakai
- Kemampuan baru butuh kode yang berjalan, bukan hanya instruksi prosedural.
- Integrasi memerlukan entry point, konfigurasi, atau lifecycle aktif/nonaktif.
- Fitur perlu izin khusus yang harus dinyatakan secara eksplisit.
- Jangan dipakai bila workflow cukup ditulis sebagai skill biasa.

## Langkah
1. Tulis tujuan plugin dan batas tanggung jawabnya dalam bahasa sederhana.
2. Putuskan apakah plugin membaca data, menulis data, atau menjalankan aksi.
3. Pilih nama plugin kebab-case yang unik dan tidak meniru plugin lain.
4. Cek dengan file tool apakah folder plugin sudah ada.
5. Buat folder plugin baru di lokasi plugin Damar yang berlaku.
6. Buat manifest dengan nama, versi awal, deskripsi, dan entry point.
7. Nyatakan izin yang diminta secara minimal dan spesifik.
8. Pisahkan izin baca, tulis, jaringan, terminal, dan elevated bila relevan.
9. Buat entry point yang gagal aman saat konfigurasi belum lengkap.
10. Tambahkan cara registrasi plugin ke daftar plugin Damar.
11. Tambahkan konfigurasi contoh tanpa nilai rahasia asli.
12. Dokumentasikan cara mengaktifkan dan menonaktifkan plugin.
13. Jalankan uji registrasi dan pastikan manifest terbaca tanpa error.
14. Uji keadaan nonaktif: plugin tidak boleh bekerja saat dimatikan.
15. Uji keadaan aktif pada tugas kecil yang tidak destruktif.
16. Uji kegagalan: input buruk harus menghasilkan error yang jelas, bukan crash liar.
17. Verifikasi log tidak memuat kredensial atau isi berkas rahasia.
18. Laporkan nama, versi, izin yang diminta, dan hasil uji ke pengguna.

## Aturan aman
- Terapkan prinsip izin minimal; jangan meminta akses luas tanpa alasan.
- Aktivasi plugin baru yang berisiko wajib lewat persetujuan pengguna.
- Plugin tidak boleh diam-diam mengubah pengaturan keamanan Damar.
- Jangan menjalankan kode plugin dari sumber tak tepercaya sebagai admin.
- Sediakan jalur nonaktif dan penghapusan yang jelas sejak awal.
- Bila izin yang dibutuhkan berubah, manifest harus diperbarui dan ditinjau lagi.
- Gagal aman berarti berhenti, mencatat error, dan tidak melakukan aksi parsial diam-diam.

## Contoh
Pengguna: "Buat plugin untuk membaca kalender lokal dan memberi ringkasan pagi."
Damar membuat manifest dengan izin baca kalender saja, entry point yang aman, uji aktif/nonaktif, lalu meminta persetujuan sebelum aktivasi pertama.
