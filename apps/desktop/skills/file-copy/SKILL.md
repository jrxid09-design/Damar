---
name: file-copy
description: Copy files and folders with conflict checks, recursive copy control, and size verification; use when duplicating data, making backups, or staging files for another workflow.
---

# Menyalin Berkas dan Folder

## Kapan dipakai
- Pengguna meminta salinan berkas atau folder ke lokasi lain.
- Cadangan perlu dibuat sebelum penyuntingan berisiko.
- Berkas perlu disiapkan untuk dibagikan, diarsipkan, atau diproses workflow lain.
- Jangan dipakai untuk menggandakan data rahasia ke lokasi yang kurang aman.

## Langkah
1. Tentukan sumber dan tujuan secara persis, termasuk nama akhir di tujuan.
2. Cek sumber ada dan baca metadata dasarnya dengan file tool.
3. Untuk folder, hitung perkiraan jumlah berkas dan total ukuran.
4. Cek ruang kosong tujuan cukup untuk salinan yang direncanakan.
5. Cek apakah tujuan sudah ada dan akan menimbulkan konflik nama.
6. Bila konflik ada, pilih strategi yang disetujui: lewati, ganti nama, atau timpa.
7. Penimpaan tujuan lama wajib mendapat persetujuan pengguna.
8. Salin berkas tunggal dengan file tool Damar.
9. Untuk folder, salin secara rekursif dengan batas akar yang jelas.
10. Pertahankan atribut dasar yang relevan seperti waktu ubah bila tool mendukung.
11. Jangan mengikuti tautan simbolik keluar akar tanpa konfirmasi.
12. Sesudah salin, bandingkan jumlah berkas dan total ukuran sumber dan tujuan.
13. Untuk berkas penting, baca potongan awal atau checksum bila tersedia.
14. Laporkan jalur tujuan, jumlah item, ukuran, dan konflik yang ditangani.

## Aturan aman
- Jangan menimpa berkas tujuan tanpa persetujuan eksplisit.
- Jangan menyalin kredensial ke folder publik atau folder berbagi tanpa peringatan.
- Berhenti bila ruang tidak cukup daripada menghasilkan salinan setengah jadi.
- Salinan cadangan harus diberi nama atau lokasi yang mudah dibedakan.
- Verifikasi hasil salinan sebelum sumber diubah atau dihapus.
- Bila sumber berubah selama penyalinan, laporkan salinan mungkin tidak konsisten.

## Contoh
Pengguna: "Salin folder laporan ke folder arsip 2026."
Damar mengecek ukuran dan ruang, menemukan satu konflik nama, meminta keputusan ganti nama, menyalin rekursif, lalu memverifikasi jumlah berkas dan total ukuran sama.
