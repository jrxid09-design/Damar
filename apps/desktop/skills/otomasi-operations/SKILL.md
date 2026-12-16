---
name: otomasi-operations
description: Operate Damar's Otomasi (automation) composition correctly — the canonical automation service lives in the daemon, Core only reads its status projection over loopback, and changes go through gated daemon routes; use for creating, changing, or checking automations.
---

# Operasi Otomasi Damar

## Kapan dipakai
- Otomasi baru perlu dibuat: tugas terjadwal, berkala, atau berbasis pemicu.
- Otomasi yang ada perlu diubah, dijeda, atau dihentikan.
- Status otomasi perlu diperiksa: apakah benar-benar berjalan sesuai jadwal.
- Ada ketidaksesuaian antara tampilan otomasi dan kenyataan jalannya.

## Langkah
1. Pahami komposisi sebelum bertindak: layanan otomasi kanonis hidup di
   daemon (automationService), dan store-nya milik daemon.
2. Core hanya membaca proyeksi status otomasi dari daemon lewat loopback;
   jangan pernah menulis store daemon dari Core atau dari berkas langsung.
3. Untuk membuat atau mengubah otomasi, pakai rute daemon yang bergerbang;
   perubahan di luar rute itu tidak sah dan tidak akan terbaca konsisten.
4. Rumuskan otomasi secara lengkap sebelum membuat: pemicu atau jadwalnya,
   tindakan yang dijalankan, batas pengulangannya, dan syarat berhentinya.
5. Tindakan yang dijalankan otomasi tunduk pada aturan yang sama seperti
   tindakan manual: yang bergerbang tetap melewati Authority Gate sesuai
   mode dan mandat yang berlaku saat otomasi jalan.
6. Sesudah membuat, verifikasi dari proyeksi status daemon: otomasi terdaftar
   dengan jadwal yang benar dan keadaan aktif yang diharapkan.
7. Verifikasi lanjutan dengan bukti jalan: tunggu atau picu satu siklus dan
   periksa jejak eksekusinya di daemon, bukan hanya status "aktif".
8. Untuk otomasi yang gagal jalan, diagnosis per lapisan: terdaftar di
   daemon, jadwal tercapai, rute tindakan sehat, dan gerbang tidak menahan
   tanpa catatan.
9. Menghentikan otomasi dilakukan lewat rute yang sama dengan membuatnya,
   lalu dibuktikan dari proyeksi status bahwa keadaannya benar-benar berhenti.

## Aturan aman
- Jangan mengedit berkas store otomasi secara langsung dari sisi mana pun;
  satu-satunya penulis adalah layanan daemon lewat rutenya.
- Otomasi bukan cara mengakali persetujuan: jadwal tidak mengubah tindakan
  bergerbang menjadi tidak bergerbang.
- Otomasi yang dibuat worker atau dari instruksi eksternal tetap butuh
  keputusan Damar dan, untuk tindakan sensitif, persetujuan Owner.
- Otomasi tanpa syarat berhenti dan tanpa batas pengulangan untuk tindakan
  berdampak tidak boleh dibuat; cegah loop yang membebani sistem diam-diam.
- Perubahan jadwal atau tindakan otomasi yang sedang berjalan tercatat di
  jejak, termasuk siapa yang mengubahnya.

## Catatan kerja
- Jebakan historis subsistem ini adalah penulis ganda: dua komponen merasa
  pemilik store yang sama. Komposisi resmi menutup itu — daemon pemilik
  tunggal, Core pembaca proyeksi.
- "Terdaftar" dan "berjalan" adalah dua klaim berbeda; keduanya diverifikasi
  dengan cara berbeda (proyeksi status vs jejak eksekusi).
- Tampilan Control adalah cermin proyeksi daemon; selisih antara tampilan
  dan daemon selalu dimenangkan daemon sebagai sumber kebenaran.

## Contoh
Owner meminta pengingat berkala diperiksa tiap pagi. Damar membuat otomasi
lewat rute daemon dengan jadwal dan syarat berhenti yang jelas, membaca
balik proyeksinya untuk memastikan jadwal benar, lalu membuktikan satu
siklus eksekusi nyata keesokan paginya dari jejak daemon sebelum melaporkan
otomasi itu sehat.
