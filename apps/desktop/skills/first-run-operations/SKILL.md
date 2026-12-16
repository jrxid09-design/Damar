---
name: first-run-operations
description: Operate and troubleshoot Damar's first-run path — the one-command setup after clone, automatic token seeding, the global damar command, verified voice-model downloads, idempotent installer behavior, and layer-by-layer diagnosis when damar does not answer; use for install, setup, and first-run failure tasks.
---

# Operasi First-Run Damar

## Kapan dipakai
- Pengguna baru memasang Damar dari clone dan setup perlu dipandu atau diperiksa.
- Perintah damar tidak menjawab, ditolak, atau berperilaku aneh sesudah pasang.
- Onboarding pertama perlu dijalankan atau diulang.
- Kegagalan setup harus didiagnosis sampai lapisan penyebabnya, bukan ditebak.

## Langkah
1. Jalankan urutan resmi: sesudah clone, satu perintah setup menyiapkan
   semuanya; jangan merangkai langkah manual di luar urutan itu.
2. Setup melakukan audit mesin, provision runtime portabel, pemasangan
   perintah global damar, dan seed token Damar secara otomatis; pengguna
   tidak perlu membuat berkas konfigurasi atau token sendiri.
3. Unduhan model suara hanya dari sumber resmi dengan verifikasi hash;
   unduhan yang hash-nya tidak cocok ditolak dan diulang dari sumber resmi.
4. Perlakukan installer sebagai idempotent: menjalankan setup dua kali aman,
   dan tautan (link) yang sudah ada dan benar adalah keberhasilan, bukan
   kegagalan yang menghentikan setup.
5. Bila konfigurasi belum ada, arahkan pengguna ke setup; jangan menyuruh
   menjalankan perintah layanan yang pasti ditolak karena Core belum hidup.
6. Sesudah setup, buktikan rantai penuh, bukan sebagian: ketik damar, daemon
   menerima, Core menjawab, dan balasan model benar-benar kembali.
7. Untuk diagnosis "damar tidak menjawab", periksa berurutan per lapisan dan
   berhenti di lapisan pertama yang rusak: perintah global terpasang,
   daemon hidup, Core hidup dan menerima, provider terpilih dan restore
   berhasil, lalu model menjawab.
8. Bedakan pesan kegagalan yang jujur dari yang menyesatkan: laporkan lapisan
   dan penyebab yang ditemukan, bukan pesan galat mentah tanpa konteks.
9. Onboarding first-run berjalan bercabang mengikuti keadaan pengguna
   (punya kunci provider atau mulai dari model lokal); ikuti cabang yang
   dipilih pengguna sampai tuntas, jangan lompat ke cabang lain di tengah.
10. Catat hasil verifikasi first-run: versi terpasang, provider aktif, dan
    bukti jawaban model, sebagai keadaan awal yang bisa dirujuk belakangan.

## Aturan aman
- Token Damar dibuat dan disimpan oleh setup di tempatnya; jangan mencetak,
  menyalin ke percakapan, atau memindahkan token secara manual.
- Jangan menyarankan menonaktifkan gerbang keamanan hanya agar first-run
  "lolos"; penolakan Authority pada Core yang belum hidup adalah perilaku
  benar yang harus dijelaskan, bukan diakali.
- Berkas unduhan (runtime, model) hanya dari sumber resmi dengan hash
  terverifikasi; pintasan dari mirror tidak dikenal dilarang.
- Perbaikan installer tidak boleh menghapus data pengguna yang sudah ada;
  setup ulang mempertahankan konfigurasi dan ingatan yang sah.
- Kredensial provider yang dimasukkan saat onboarding masuk brankas
  kredensial, bukan berkas teks biasa.

## Catatan kerja
- Pelajaran termahal first-run Damar: gerbang clone segar harus menguji alur
  penuh sampai jawaban model, karena kegagalan historically bersembunyi di
  langkah sesudah "instalasi berhasil" (token belum ada, link yatim, Core
  belum hidup).
- Pesan galat CLI adalah bagian dari produk: pesan yang menyalahkan pengguna
  untuk keadaan yang belum disetup adalah bug yang dilaporkan, bukan nasib.
- Keadaan mesin pengguna berbeda-beda; diagnosis per lapisan selalu menang
  atas saran umum "coba pasang ulang".

## Contoh
Pengguna baru melaporkan damar menolak perintah pertamanya. Damar memeriksa
per lapisan dan menemukan daemon belum pernah hidup karena setup belum
pernah dijalankan di mesin itu; bukan token yang salah. Damar mengarahkan
setup satu perintah, membiarkannya men-seed token dan memasang link, lalu
membuktikan perintah yang sama kini dijawab model sebelum menyatakan
pemasangan selesai.
