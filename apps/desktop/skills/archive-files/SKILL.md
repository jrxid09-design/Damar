---
name: archive-files
description: Create, inspect, and extract zip or tar archives with path traversal checks and content verification; use for packaging files, backups, transfers, and safe unpacking.
---

# Mengelola Arsip

## Kapan dipakai
- Beberapa berkas perlu digabung menjadi satu paket zip atau tar.
- Arsip perlu dibuka isinya sebelum diekstrak.
- Berkas hasil unduhan atau kiriman perlu diekstrak dengan aman.
- Jangan dipakai untuk membungkus data rahasia ke arsip tanpa perlindungan yang diminta.

## Langkah
1. Tentukan mode kerja: membuat arsip, melihat isi, atau mengekstrak.
2. Untuk membuat arsip, daftar item sumber secara persis.
3. Cek total ukuran sumber dan ruang kosong tujuan.
4. Tentukan nama arsip dan format yang diminta pengguna.
5. Cek apakah berkas arsip tujuan sudah ada; hindari timpa tanpa persetujuan.
6. Buat arsip dengan terminal tool atau archive tool Damar.
7. Untuk melihat isi, daftar entri arsip tanpa mengekstrak lebih dulu.
8. Periksa entri mencurigakan: jalur absolut, `..`, atau tautan keluar tujuan.
9. Untuk ekstrak, tentukan folder tujuan yang kosong atau jelas isinya.
10. Ekstrak hanya sesudah cek path traversal lulus.
11. Bila ada konflik nama saat ekstrak, minta keputusan sebelum menimpa.
12. Sesudah membuat arsip, verifikasi ukuran dan daftar isi terbaca.
13. Sesudah ekstrak, verifikasi jumlah berkas dan beberapa berkas kunci.
14. Laporkan nama arsip, format, ukuran, jumlah entri, dan hasil verifikasi.

## Aturan aman
- Ekstrak arsip dari sumber tak tepercaya harus diawali pemeriksaan isi.
- Tolak atau karantina entri yang keluar dari folder tujuan.
- Jangan menimpa berkas saat ekstrak tanpa persetujuan eksplisit.
- Jangan memasukkan kredensial ke arsip biasa tanpa peringatan jelas.
- Arsip cadangan harus diverifikasi sebelum sumber dihapus atau dipindah.
- Kata sandi arsip tidak boleh dicatat di log atau ringkasan umum.

## Contoh
Pengguna: "Bungkus folder laporan jadi zip dan cek isinya."
Damar membuat zip dengan nama baru, mendaftar isi arsip untuk verifikasi, lalu melaporkan ukuran dan jumlah berkas yang terbungkus.
