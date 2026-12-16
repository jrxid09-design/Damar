---
name: env-vars
description: Read and set environment variables for a session or persistently while protecting secret values; use when configuring tools, checking runtime context, or fixing missing variables.
---

# Variabel Lingkungan

## Kapan dipakai
- Tool gagal berjalan karena variabel tertentu belum terpasang.
- Pengguna perlu mengecek konteks runtime seperti PATH atau mode aplikasi.
- Nilai non-rahasia perlu diatur untuk satu sesi terminal atau secara persisten.
- Jangan dipakai untuk memanen atau menampilkan daftar rahasia dari environment.

## Langkah
1. Tentukan nama variabel yang relevan dan alasan kebutuhan tugasnya.
2. Klasifikasikan variabel sebagai aman, sensitif, atau rahasia.
3. Untuk variabel aman, baca nilai saat ini melalui terminal tool Damar.
4. Untuk variabel sensitif, laporkan hanya status ada atau tidak ada.
5. Untuk variabel rahasia, jangan tampilkan nilai utuh dalam kondisi apa pun.
6. Bedakan kebutuhan sesi sementara dari kebutuhan persisten.
7. Untuk perubahan sesi, atur variabel hanya pada proses atau terminal terkait.
8. Untuk perubahan persisten, jelaskan lokasi penyimpanan dan dampaknya.
9. Perubahan persisten wajib mendapat persetujuan pengguna.
10. Jangan menulis nilai rahasia ke berkas biasa, log, atau riwayat perintah.
11. Bila nilai diberikan pengguna, arahkan ke penyimpanan aman bila tersedia.
12. Sesudah mengatur, verifikasi dengan proses baru bahwa variabel terbaca.
13. Uji tool terkait secara minimal untuk memastikan perubahan bekerja.
14. Laporkan nama variabel, cakupan perubahan, dan hasil verifikasi tanpa nilai rahasia.

## Aturan aman
- Jangan pernah mencetak token, password, atau kunci API secara utuh.
- Jangan mengubah PATH atau variabel sistem kritis tanpa rencana dan persetujuan.
- Perubahan persisten harus bisa dibatalkan dan dicatat lokasinya.
- Jangan meneruskan nilai environment ke layanan luar tanpa perintah eksplisit.
- Samarkan nilai yang sebagian terlihat dalam output error.
- Bila ragu sebuah variabel rahasia atau bukan, perlakukan sebagai rahasia.

## Contoh
Pengguna: "Tool ini bilang variabel APP_MODE belum ada."
Damar mengecek status variabel tanpa menampilkan isi environment lain, mengaturnya untuk sesi berjalan sesudah persetujuan, lalu memverifikasi tool membaca mode yang benar.
