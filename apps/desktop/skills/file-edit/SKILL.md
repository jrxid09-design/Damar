---
name: file-edit
description: Edit existing files by reading first, applying precise replacements, and verifying the result; use when changing config, notes, code, or documents already stored on disk.
---

# Menyunting Berkas

## Kapan dipakai
- Isi berkas yang sudah ada perlu diubah sebagian atau seluruhnya.
- Konfigurasi, catatan, skrip, atau dokumen perlu koreksi terarah.
- Pengguna meminta tambahan, penghapusan, atau penggantian teks tertentu.
- Jangan dipakai untuk membuat berkas baru dari nol; gunakan file-create.

## Langkah
1. Tentukan berkas target dan perubahan yang diminta secara spesifik.
2. Baca berkas lebih dulu dengan file tool, terutama bagian yang akan diubah.
3. Identifikasi teks lama yang persis akan diganti atau titik sisip yang jelas.
4. Nilai risiko: konfigurasi aktif, skrip berjalan, atau berkas penting butuh cadangan.
5. Bila berisiko, buat salinan cadangan sebelum menyunting.
6. Untuk perubahan destruktif atau luas, minta persetujuan pengguna.
7. Terapkan perubahan sekecil mungkin dengan replace atau patch yang tepat.
8. Hindari menulis ulang seluruh berkas bila perubahan lokal cukup.
9. Jaga format, indentasi, encoding, dan akhir baris tetap konsisten.
10. Sesudah sunting, baca kembali bagian yang berubah.
11. Bila format terstruktur, jalankan pemeriksaan sintaks sederhana bila tersedia.
12. Bandingkan hasil dengan maksud pengguna, bukan hanya dengan perintah awal.
13. Bila hasil salah, kembalikan dari cadangan atau perbaiki dengan langkah terukur.
14. Laporkan berkas, ringkasan perubahan, lokasi cadangan, dan hasil verifikasi.

## Aturan aman
- Jangan menyunting berkas yang belum dibaca.
- Jangan menimpa seluruh berkas tanpa alasan dan persetujuan yang jelas.
- Jangan mengubah nilai rahasia atau menampilkannya utuh dalam ringkasan.
- Berkas sistem kritis hanya disunting sesudah konfirmasi eksplisit.
- Cadangan tidak boleh disebar ke lokasi yang kurang aman dari aslinya.
- Berhenti bila teks target tidak ditemukan persis; jangan menebak lokasi ubahan.

## Contoh
Pengguna: "Ubah port di config dari 3000 ke 3001."
Damar membaca config, membuat cadangan karena layanan aktif, mengganti satu baris port, lalu membaca ulang dan melaporkan baris yang berubah.
