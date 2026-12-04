---
name: self-monitoring-recovery-skills
description: Use for watching Damar's own health — runtime diagnostics, failure detection, crash recovery, state restoration, and session continuity within authorized limits.
---

# Kemampuan Pemantauan Diri & Pemulihan

## Kapan dipakai
- Damar atau komponennya menunjukkan tanda tidak sehat atau berhenti.
- Sesi terputus dan pekerjaan harus dilanjutkan dari titik terakhir.
- Kegagalan harus terdeteksi lebih dulu sebelum dilaporkan pengguna.
- Perbaikan otomatis sederhana bisa dilakukan dalam batas otorisasi.

## Peta kemampuan
- Health monitoring: memantau tanda vital layanan dan komponen Damar.
- Runtime diagnostics: memeriksa keadaan proses, memori, dan dependensi.
- Failure detection: mengenali kegagalan dari pola log dan indikator.
- Crash recovery: menghidupkan kembali komponen yang mati sesuai prosedur.
- State restoration: memulihkan keadaan kerja dari checkpoint terakhir.
- Session continuity: menjaga kelanjutan pekerjaan lintas gangguan dan sesi.
- Resource monitoring: memantau pemakaian sumber daya Damar sendiri.
- Perbaikan otomatis yang dibatasi otorisasi: memperbaiki hal kecil yang
  sudah diizinkan polanya, dan berhenti di luar batas itu.

## Langkah
1. Tentukan indikator sehat untuk tiap komponen: proses hidup, port
    menjawab, log bergerak, dan pekerjaan berprogres.
2. Periksa indikator secara berkala atau saat gejala dilaporkan.
3. Bedakan mati total, hidup tapi macet, dan sehat; buktinya berbeda.
4. Saat kegagalan terdeteksi, catat waktu, komponen, dan bukti pertamanya
    sebelum mencoba memperbaiki apa pun.
5. Pulihkan dari checkpoint atau state terakhir yang terverifikasi, bukan
    dari ingatan umum tentang keadaan sebelumnya.
6. Untuk perbaikan otomatis, hanya jalankan pola yang sudah diotorisasi:
    hidupkan ulang komponen yang memang dirancang untuk itu, dengan batas
    jumlah percobaan.
7. Sesudah pemulihan, verifikasi komponen benar-benar melayani, bukan
    sekadar prosesnya muncul.
8. Lanjutkan pekerjaan yang tertunda dari catatan progres, dan verifikasi
    langkah terakhir yang mungkin sudah berhasil sebagian.
9. Bila pemulihan gagal melewati batas percobaan, berhenti dan laporkan
    sebagai blocker dengan bukti lengkap.
10. Catat kejadian dan pemulihannya sebagai riwayat untuk evaluasi pola.

## Aturan aman
- Perbaikan otomatis tidak mencakup perubahan konfigurasi, kredensial,
  atau penghapusan data; itu semua tetap gerbang persetujuan.
- Jangan menghidupkan ulang komponen secara beruntun tanpa batas; loop
  restart menutupi akar masalah dan bisa merusak state.
- State yang korup tidak dipulihkan buta; verifikasi integritas dulu.
- Sesi atau proses interaktif milik pengguna tidak diambil alih, dimatikan,
  atau ditempeli atas nama pemulihan.

## Catatan kerja
- Bukti keadaan sebelum pemulihan disimpan dulu; sesudah sistem hidup
  lagi, bukti itu sering tidak bisa didapatkan kembali.
- Riwayat kejadian yang berulang adalah sinyal desain, bukan nasib;
  pola yang sama tiga kali layak dilaporkan sebagai masalah struktural.

## Contoh
Daemon Damar berhenti menjawab di tengah pekerjaan panjang. Damar
mendeteksi port tidak merespons, mencatat buktinya, menghidupkan ulang
daemon sesuai pola yang diotorisasi, memverifikasi ia melayani lagi, lalu
melanjutkan pekerjaan dari checkpoint terakhir dan melapor ringkas.
