---
name: file-create
description: Create new files with the Damar file tool without accidental overwrite; use when a task needs a fresh document, config, script draft, note, or data file.
---

# Membuat Berkas Baru

## Kapan dipakai
- Pengguna meminta berkas baru dengan nama, lokasi, atau isi tertentu.
- Workflow lain membutuhkan berkas pendukung yang belum ada.
- Hasil kerja perlu disimpan sebagai dokumen, catatan, atau konfigurasi.
- Jangan dipakai untuk mengganti berkas lama; itu wilayah file-edit atau persetujuan timpa.

## Langkah
1. Tentukan nama berkas, folder tujuan, format, dan isi awal yang diminta.
2. Normalisasi jalur agar tidak ambigu antara folder kerja dan folder lain.
3. Cek dengan file tool apakah berkas tujuan sudah ada.
4. Bila sudah ada, berhenti dan tanyakan apakah harus memakai nama lain atau mengedit yang lama.
5. Cek apakah folder induk sudah ada dan dapat ditulis.
6. Bila folder induk belum ada, buat folder induk seperlunya.
7. Siapkan isi awal dari template atau instruksi pengguna.
8. Pastikan isi tidak memuat rahasia kecuali pengguna memang memintanya untuk berkas pribadi yang tepat.
9. Buat berkas dengan file tool Damar.
10. Baca kembali berkas yang baru dibuat untuk verifikasi isi awal.
11. Cek ukuran berkas dan nama akhir sesudah pembuatan.
12. Bila formatnya terstruktur, lakukan pemeriksaan sintaks sederhana bila tersedia.
13. Laporkan jalur persis dan ringkasan isi yang dibuat.
14. Bila pembuatan gagal, laporkan alasan gagal dan jangan mengklaim berkas ada.

## Aturan aman
- Jangan menimpa berkas yang sudah ada tanpa persetujuan eksplisit.
- Jangan membuat berkas di folder sistem kritis tanpa konfirmasi dan alasan jelas.
- Hindari nama berkas yang menipu, misalnya ekstensi tidak sesuai isi.
- Jangan menulis kredensial ke berkas biasa bila ada tempat penyimpanan aman.
- Gunakan nama sementara yang jelas bila berkas masih draf.
- Verifikasi hasil selalu dilakukan sebelum menyatakan selesai.

## Contoh
Pengguna: "Buat catatan rapat kosong untuk besok."
Damar mengecek nama belum dipakai, membuat folder catatan bila perlu, membuat berkas dengan template judul dan tanggal, lalu membaca ulang untuk memastikan berkas benar-benar ada.
