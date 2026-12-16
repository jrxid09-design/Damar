---
name: computer-use-operations
description: Operate Damar's own computer-use subsystem (core-host computer-use, cu-plan, broker, UIA helper) with its grounding ladder, real post-conditions, and Core-verified outcomes; use whenever Damar drives the desktop through its product computer-use path.
---

# Operasi Computer-Use Damar

## Kapan dipakai
- Tugas dijalankan lewat jalur computer-use produk Damar, bukan tool eksternal.
- Rencana multi-langkah di desktop perlu disusun sebagai plan computer-use.
- Hasil aksi desktop harus dinyatakan terverifikasi, bukan sekadar terkirim.
- Muncul dialog, modal, atau jendela simpan/ekspor di tengah rencana.

## Langkah
1. Tentukan hasil akhir yang bisa dibuktikan dari state nyata aplikasi atau berkas.
2. Pilih rung grounding dari yang paling kuat: object-model/scripting lebih dulu,
   lalu UIA/DOM, lalu CLI deterministik, dan vision hanya sebagai fallback.
   Vision selalu tersedia, tetapi tidak pernah jadi jalan pertama.
3. Susun plan sebagai langkah-langkah kecil yang masing-masing bisa diperiksa.
4. Setiap langkah wajib punya post-condition nyata yang dibaca dari state:
   nilai sel, teks elemen, keberadaan berkas, atau isi jendela sesudah aksi.
5. Langkah tanpa post-condition yang bisa gagal pada no-op tidak boleh lulus.
6. Jalankan langkah lewat bridge Core; hanya outcome EXECUTED_VERIFIED dari
   bridge Core yang boleh dilaporkan sebagai terverifikasi.
7. Bedakan selalu tiga keadaan: tidak terkirim (not dispatched), terkirim
   tapi belum terbukti (dispatched-unverified), dan terverifikasi.
8. Bila langkah gagal, repair hanya boleh menutup langkah itu bila
   post-condition aslinya benar-benar terpenuhi sesudah perbaikan.
9. Untuk dialog: kenali kontraknya dari teks dan struktur, dan pastikan dialog
   itu memang diantisipasi langkah yang berjalan sebelum berinteraksi dengannya.
10. Dialog yang tidak dikenal dilaporkan apa adanya tanpa aksi klik apa pun.
11. Hormati timeout plan dan sinyal abort: sesudah abort atau timeout, tidak ada
    input desktop, panggilan tool, atau panggilan model lagi dari rencana itu.
12. Di akhir plan, periksa tidak ada modal atau dialog yang tertinggal terbuka.
13. Laporkan hasil per langkah dengan status jujurnya, termasuk langkah yang
    hanya dispatched-unverified, tanpa menghaluskan menjadi "berhasil".

## Aturan aman
- Jangan pernah mengklik dialog tak dikenal secara buta; invoke atau set tanpa
  target jendela hanya boleh menyentuh dialog yang dikenali kontraknya.
- Langkah semantik (set, invoke, goto, save, export) tidak lulus hanya karena
  piksel berubah di layar; perubahan piksel bukan bukti efek.
- Aksi destruktif di dalam aplikasi tetap lewat persetujuan pengguna atau
  Authority Gate, termasuk klik pada dialog konfirmasi hapus atau timpa.
- Jangan menyatakan EXECUTED_VERIFIED dari jalur mana pun selain bridge Core;
  outcome yang disintesis sendiri oleh plan adalah PASS palsu.
- Berhenti dan lapor bila state layar menyimpang dari harapan dua kali
  berturut-turut; jangan mengklik acak untuk mencoba-coba.

## Catatan kerja
- Rung vision untuk langkah semantik menghasilkan dispatched-unverified dan
  wajib ditindaklanjuti post-condition nyata sebelum dianggap selesai.
- Rung appmodel hanya sah bila jembatannya bagian dari pohon terkirim dan
  verifikasinya membaca balik state dokumen, bukan laporan jembatan itu sendiri.
- Plan yang hanya berisi langkah tunggu (wait) bukan pekerjaan; rencana tanpa
  aksi nyata ditolak sejak awal.
- Post-condition "absent" hanya sah untuk sesuatu yang terbukti ada sebelum
  aksi dijalankan.

## Contoh
Pengguna: "Isi spreadsheet ini dan ekspor ke PDF."
Damar menyusun plan dengan post per langkah (sel terisi terbaca balik, berkas
PDF ada dan baru), menjalankan lewat bridge Core, menangani dialog Save As
yang dikenali kontraknya, dan melaporkan ekspor sebagai EXECUTED_VERIFIED
hanya sesudah berkas hasil terbaca dari disk.
