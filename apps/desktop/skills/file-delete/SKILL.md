---
name: file-delete
description: Delete files safely through trash-first workflow and explicit confirmation; use when the user asks to remove files, clean folders, or discard obsolete outputs.
---

# Menghapus Berkas

## Kapan dipakai
- Pengguna meminta berkas atau folder tertentu dihapus.
- Hasil sementara sudah tidak dibutuhkan dan pengguna menyetujui pembersihan.
- Duplikat atau berkas rusak perlu dibuang sesudah diverifikasi.
- Jangan dipakai untuk menebak berkas mana yang boleh hilang.

## Langkah
1. Minta atau tentukan target persis: jalur lengkap, nama, dan jenis target.
2. Tampilkan daftar target yang akan dihapus sebelum aksi dilakukan.
3. Cek tiap target dengan file tool: ada, ukuran, dan apakah berkas atau folder.
4. Pisahkan target biasa dari target sensitif seperti konfigurasi, arsip pribadi, atau berkas sistem.
5. Minta persetujuan pengguna atau persetujuan Authority Gate Damar untuk penghapusan.
6. Gunakan trash sebagai cara bawaan agar aksi masih bisa dibatalkan.
7. Untuk folder, sebut apakah isinya ikut terhapus secara rekursif.
8. Hapus satu kelompok target yang sudah disetujui saja.
9. Bila pengguna meminta hapus permanen, ulangi peringatan bahwa aksi tidak bisa dibatalkan.
10. Hapus permanen hanya sesudah perintah eksplisit yang menyebut targetnya.
11. Verifikasi sesudah aksi: target tidak lagi ada di lokasi asal atau sudah masuk trash.
12. Cek tidak ada berkas tetangga yang ikut hilang.
13. Laporkan jumlah berkas, lokasi trash bila diketahui, dan hasil verifikasi.
14. Bila sebagian gagal, laporkan yang berhasil dan yang gagal secara terpisah.

## Aturan aman
- Tindakan destruktif wajib lewat persetujuan pengguna atau Authority Gate Damar.
- Utamakan trash daripada hapus permanen.
- Dilarang memakai wildcard membabi buta untuk target yang belum didaftar.
- Jangan menghapus berkas sistem kritis tanpa konfirmasi eksplisit dan alasan kuat.
- Jangan menghapus satu-satunya salinan berkas penting tanpa peringatan jelas.
- Berhenti bila jalur target berbeda dari yang dimaksud pengguna.

## Contoh
Pengguna: "Hapus file export lama di folder output."
Damar mendaftar tiga berkas export, meminta persetujuan, memindahkannya ke trash, lalu memverifikasi folder output bersih tanpa menyentuh berkas lain.
