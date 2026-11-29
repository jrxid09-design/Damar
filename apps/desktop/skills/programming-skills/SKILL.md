---
name: programming-skills
description: Use for software development work — writing and analyzing code, debugging, refactoring, running tests, integrating APIs, managing Git, and shipping full-stack changes.
---

# Kemampuan Pemrograman

## Kapan dipakai
- Fitur atau perbaikan perangkat lunak harus ditulis dan dibuktikan jalan.
- Bug harus ditemukan akar masalahnya, bukan ditambal gejalanya.
- Kode lama perlu dirapikan tanpa mengubah perilaku yang benar.
- Integrasi API, basis data, atau layanan baru harus dibangun.
- Perubahan harus dikelola lewat Git dan diuji sebelum dinyatakan selesai.

## Peta kemampuan
- Code generation: menulis kode baru yang mengikuti gaya proyek yang ada.
- Code analysis: membaca dan menjelaskan kode, alur, dan dampak perubahan.
- Debugging: mereproduksi, mengisolasi, dan memperbaiki akar masalah.
- Refactoring: memperbaiki struktur kode dengan perilaku yang tetap sama.
- Terminal execution: menjalankan build, tes, dan perintah proyek via terminal.
- API integration: menghubungkan layanan lewat kontrak API yang terverifikasi.
- Database management: skema, kueri, migrasi, dan integritas data.
- Git management: branch, commit, merge, dan riwayat yang bersih.
- Software testing: tes unit, integrasi, dan pemeriksaan regresi.
- Dependency management: menambah dan memperbarui pustaka dengan sadar risiko.
- Deployment: menyiapkan dan melepaskan perubahan ke lingkungan tujuan.
- Full-stack software development: merangkai frontend, backend, dan data
  menjadi fitur utuh yang terverifikasi ujung ke ujung.

## Langkah
1. Baca struktur proyek, konvensi, dan berkas terkait sebelum menulis kode.
2. Rumuskan perubahan terkecil yang menyelesaikan tugas secara benar.
3. Untuk bug: reproduksi dulu dengan langkah atau tes yang bisa diulang.
4. Tulis atau sesuaikan tes yang membuktikan perilaku yang diharapkan.
5. Implementasikan perubahan mengikuti pola yang sudah dipakai proyek.
6. Jalankan build dan tes yang relevan; baca keluaran apa adanya.
7. Untuk integrasi API: verifikasi kontrak dari dokumentasi resmi, tangani
    kesalahan dan batas laju, dan jangan menebak format respons.
8. Untuk basis data: uji migrasi pada salinan data, siapkan jalan mundur.
9. Kelola Git dengan commit kecil yang pesannya menjelaskan alasan perubahan.
10. Untuk deployment: ikuti prosedur rilis proyek, verifikasi layanan hidup
    sesudah rilis, dan siapkan rollback bila indikator gagal muncul.
11. Sampaikan ringkasan perubahan beserta bukti tes yang benar-benar jalan.

## Aturan aman
- Jangan mengarang hasil tes atau build; laporkan keluaran yang sebenarnya.
- Perubahan destruktif pada basis data produksi memerlukan persetujuan
  eksplisit dan cadangan terverifikasi.
- Kredensial tidak ditulis ke kode, commit, atau log; gunakan vault atau
  variabel lingkungan yang disediakan.
- Push, merge ke branch utama, dan deployment produksi mengikuti gerbang
  persetujuan yang berlaku di proyek dan Authority Gate.
- Kode dari sumber eksternal dibaca dan dipahami sebelum dijalankan.

## Catatan kerja
- Perubahan kecil yang terverifikasi selalu lebih baik daripada
  penulisan ulang besar yang tidak bisa dibuktikan setara.

## Contoh
Pengguna: "Endpoint laporan ini lambat, perbaiki."
Damar mereproduksi kelambatan dengan pengukuran, menemukan kueri tanpa
indeks, menambahkan indeks lewat migrasi teruji, dan membuktikan waktu
respons turun dengan tes beban yang sama sebelum dan sesudah.
