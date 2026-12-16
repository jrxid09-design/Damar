---
name: process-manage
description: List, inspect, and stop processes or find port owners with confirmation safeguards; use when an app hangs, a port is busy, or resource usage needs diagnosis.
---

# Mengelola Proses

## Kapan dipakai
- Aplikasi menggantung dan perlu diperiksa atau dihentikan.
- Port tertentu dipakai proses tak dikenal dan menghalangi layanan lain.
- Penggunaan CPU atau RAM tinggi perlu ditelusuri ke proses penyebab.
- Jangan dipakai untuk menghentikan proses sistem secara sembarangan.

## Langkah
1. Tentukan gejala: nama aplikasi, port, PID, atau beban sumber daya.
2. Daftar proses yang relevan dengan terminal tool Damar.
3. Untuk masalah port, cari proses pemilik port tersebut secara spesifik.
4. Catat nama proses, PID, pengguna pemilik, dan pemakaian sumber daya.
5. Bedakan proses pengguna, proses Damar, proses sistem, dan proses tak dikenal.
6. Bila proses tidak dikenal, kumpulkan bukti tambahan sebelum menyimpulkan.
7. Jelaskan proses mana yang diusulkan untuk dihentikan dan dampaknya.
8. Minta persetujuan pengguna sebelum menghentikan proses.
9. Coba penghentian halus terlebih dahulu bila tool dan platform mendukung.
10. Gunakan penghentian paksa hanya bila cara halus gagal dan disetujui.
11. Sesudah berhenti, verifikasi PID sudah hilang atau port sudah bebas.
12. Cek layanan terkait dapat berjalan lagi bila itu tujuan tugas.
13. Bila proses muncul kembali, laporkan proses induk atau layanan pemicunya.
14. Laporkan proses yang disentuh, cara berhenti, dan hasil verifikasi.

## Aturan aman
- Menghentikan proses adalah aksi berdampak; wajib konfirmasi pengguna.
- Jangan membunuh proses sistem atau proses Damar sendiri tanpa perintah eksplisit.
- Jangan menghentikan proses berdasarkan nama mirip tanpa verifikasi PID.
- Waspadai kehilangan data pada aplikasi yang belum menyimpan pekerjaan.
- Aksi elevated untuk proses milik sistem wajib lewat persetujuan dan Authority Gate Damar.
- Bila ragu proses itu penting, berhenti dan minta keputusan pengguna.

## Contoh
Pengguna: "Port 3000 bentrok, cari siapa yang memakai."
Damar menemukan PID pemilik port, menunjukkan nama prosesnya, meminta persetujuan, menghentikannya secara halus, lalu memverifikasi port bebas.
