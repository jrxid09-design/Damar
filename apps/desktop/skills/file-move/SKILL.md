---
name: file-move
description: Move or rename files and folders with cross-volume awareness and post-move verification; use when reorganizing folders, renaming outputs, or relocating data.
---

# Memindah dan Mengganti Nama Berkas

## Kapan dipakai
- Pengguna meminta berkas dipindahkan ke folder lain.
- Nama berkas atau folder perlu diganti agar lebih jelas.
- Hasil kerja perlu dirapikan dari folder sementara ke folder tujuan.
- Jangan dipakai untuk memindahkan berkas sistem yang sedang dipakai tanpa rencana.

## Langkah
1. Tentukan jalur asal dan jalur tujuan akhir secara persis.
2. Cek asal ada dan tujuan belum menimbulkan konflik.
3. Bedakan ganti nama sefolder, pindah sevolume, dan pindah beda volume.
4. Untuk pindah sevolume, rename atau move langsung biasanya cukup.
5. Untuk pindah beda volume, perlakukan sebagai salin lalu verifikasi lalu hapus asal.
6. Bila tujuan sudah ada, minta keputusan: lewati, ganti nama, atau timpa.
7. Penimpaan wajib mendapat persetujuan pengguna atau Authority Gate Damar.
8. Untuk folder, pastikan tidak memindahkan folder ke dalam dirinya sendiri.
9. Cek apakah berkas sedang dibuka proses lain bila gejalanya terlihat.
10. Lakukan pemindahan dengan file tool Damar.
11. Verifikasi tujuan ada dengan nama, ukuran, dan jumlah item yang benar.
12. Verifikasi asal sudah tidak ada sesudah pemindahan berhasil.
13. Pada pindah beda volume, jangan hapus asal sebelum verifikasi tujuan lulus.
14. Laporkan jalur lama, jalur baru, dan hasil verifikasi.

## Aturan aman
- Jangan memindahkan berkas sistem kritis tanpa konfirmasi eksplisit.
- Jangan menghapus asal pada operasi beda volume sebelum salinan terverifikasi.
- Hindari menimpa file tujuan yang berbeda isi tanpa peringatan jelas.
- Berhenti bila target berada di luar ruang yang disetujui pengguna.
- Perhatikan berkas yang dirujuk aplikasi lain; pemindahan bisa memutus jalur.
- Gunakan trash untuk asal yang gagal dipindah bila pembersihan memang disetujui.

## Contoh
Pengguna: "Pindahkan video final dari Downloads ke folder proyek."
Damar mengecek konflik nama, memindahkan berkas, lalu memastikan berkas ada di folder proyek dan tidak lagi ada di Downloads.
