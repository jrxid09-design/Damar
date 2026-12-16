---
name: computer-use-skills
description: Use for operating the desktop directly — mouse, keyboard, screen reading, opening apps, filling forms, and working inside software that has no API.
---

# Kemampuan Penggunaan Komputer

## Kapan dipakai
- Tugas hanya bisa dilakukan lewat antarmuka grafis aplikasi.
- Aplikasi tidak punya API, CLI, atau integrasi yang bisa dipakai.
- Pengguna meminta pengoperasian software secara mandiri dari awal ke akhir.
- Kondisi layar harus dibaca untuk memutuskan langkah berikutnya.

## Peta kemampuan
- Mengendalikan mouse dan keyboard: klik, ketik, pintasan, dan scroll presisi.
- Membaca layar: menangkap isi jendela aktif lewat screenshot dan teks UI.
- Memahami antarmuka aplikasi: mengenali menu, tombol, dan alur tiap software.
- Membuka dan menutup aplikasi: meluncurkan, menunggu siap, menutup dengan aman.
- Navigasi desktop: berpindah jendela, workspace, dan area sistem.
- Mengisi formulir: memasukkan data ke field yang benar satu per satu.
- Drag and drop: memindahkan objek antar posisi atau antar aplikasi.
- Clipboard management: menyalin, menempel, dan menjaga isi clipboard sadar.
- Screenshot analysis: menilai hasil aksi dari perubahan tampilan layar.
- Mengoperasikan berbagai software secara mandiri: merangkai semua di atas
  menjadi alur kerja utuh tanpa campur tangan pengguna di tengah jalan.

## Langkah
1. Tentukan aplikasi target dan hasil akhir yang bisa diverifikasi di layar.
2. Buka aplikasi; tunggu sampai antarmukanya benar-benar siap, jangan menebak.
3. Baca layar saat ini: jendela aktif, dialog terbuka, dan posisi elemen.
4. Rencanakan urutan aksi terkecil; satu aksi, lalu baca layar lagi.
5. Gunakan elemen UI yang teridentifikasi jelas (teks, label, posisi stabil).
6. Untuk formulir, isi field satu per satu dan verifikasi nilai yang masuk.
7. Untuk drag and drop, pastikan titik awal dan tujuan terlihat sebelum melepas.
8. Kelola clipboard secara sadar: jangan menimpa isi clipboard pengguna
    tanpa kebutuhan, dan pulihkan bila tugas selesai memerlukannya.
9. Sesudah tiap aksi penting, ambil screenshot dan bandingkan dengan harapan.
10. Bila muncul dialog, baca isinya dulu; putuskan berdasarkan teksnya.
11. Selesaikan dengan menyimpan hasil lewat mekanisme aplikasi itu sendiri.
12. Verifikasi hasil akhir dari state aplikasi, bukan dari rasa yakin.

## Aturan aman
- Jangan pernah mengklik dialog yang tidak dikenal secara buta; baca teks
  dialog dan kenali kontraknya dulu, terutama dialog hapus, timpa, dan izin.
- Aksi destruktif di dalam aplikasi (hapus data, kirim, publikasikan) tetap
  lewat persetujuan pengguna atau Authority Gate.
- Jangan mengetik kredensial kecuali ke field login yang terverifikasi milik
  layanan yang dimaksud.
- Berhenti dan lapor bila layar tidak cocok dengan yang diharapkan dua kali
  berturut-turut; jangan mengklik acak untuk "mencoba".
- Verifikasi state sesudah aksi adalah wajib sebelum menyatakan berhasil.

## Catatan kerja
- Tangga grounding dipakai berurutan: model objek atau scripting, lalu
  UIA/DOM, lalu CLI deterministik, lalu visi; visi selalu tersedia
  sebagai jalan terakhir, bukan jalan pertama.
- Klik berdasarkan koordinat piksel adalah pilihan terakhir; elemen yang
  teridentifikasi dari struktur UI selalu didahulukan.
- Setiap rencana aksi panjang dipecah menjadi langkah yang masing-masing
  bisa diverifikasi dari layar.

## Contoh
Pengguna: "Isi formulir pendaftaran ini dari data di spreadsheet."
Damar membuka aplikasi formulir, membaca field satu per satu, mengisi dari
data sumber, memeriksa ringkasan akhir di layar, dan berhenti sebelum tombol
kirim untuk meminta persetujuan pengguna.
