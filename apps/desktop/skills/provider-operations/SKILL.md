---
name: provider-operations
description: Operate Damar's provider and model layer — adding providers via Control with key testing, selecting the active provider/model, fallback and boot-restore behavior, per-provider budgets and deadlines, and local GGUF models; use for any provider or model configuration task.
---

# Operasi Provider dan Model

## Kapan dipakai
- Provider baru perlu ditambahkan atau kunci API-nya diganti.
- Provider atau model aktif perlu dipilih atau diganti, termasuk per Pandawa.
- Damar gagal menjawab sesudah boot dan lapisan provider perlu didiagnosis.
- Anggaran token atau tenggat sebuah provider perlu diatur atau diperiksa.
- Model lokal GGUF perlu diunduh, diperbarui, atau diverifikasi.

## Langkah
1. Tambahkan provider lewat Control Dashboard, bukan menyunting berkas
   konfigurasi secara manual; isikan kredensial lewat jalur aman yang
   disediakan.
2. Jalankan Uji pada provider baru sebelum dipakai: kunci dinyatakan sah hanya
   bila panggilan uji nyata berhasil, bukan karena formatnya terlihat benar.
3. Daftarkan model yang tersedia pada provider itu dan tetapkan model bawaan
   yang dipakai bila pengguna tidak memilih.
4. Pilih provider dan model aktif dari Control; pilihan ini tersimpan sebagai
   profil dan menjadi yang dipakai sesi berikutnya.
5. Pahami perilaku boot-restore: saat Damar menyala, pilihan provider/model
   tersimpan dipulihkan lebih dulu sebelum menerima pekerjaan.
6. Bila restore provider tersimpan gagal, Damar jatuh ke urutan fallback yang
   terdaftar, bukan berhenti total; laporkan provider mana yang akhirnya aktif.
7. Atur anggaran token dan tenggat per provider bila tersedia; permintaan yang
   melewati anggaran ditahan dan dilaporkan, bukan diam-diam dialihkan.
8. Untuk model lokal GGUF, unduh hanya dari sumber resmi penyedia model dan
   verifikasi hash berkas unduhan sebelum dinyatakan siap dipakai.
9. Penugasan model per Pandawa diatur dari Control dan dihormati semua
   konsumen; Pandawa tanpa penugasan mewarisi model utama sebagai bawaan.
10. Sesudah perubahan apa pun, buktikan dengan satu panggilan nyata yang
    dijawab model yang dimaksud, dan sebutkan provider serta model aktifnya.

## Aturan aman
- Nama provider tidak pernah ditulis di berkas yang ter-commit ke repo;
  di kode dan dokumen, provider disebut secara generik.
- Kunci API disimpan lewat brankas kredensial Damar; jangan menempel kunci
  ke berkas biasa, log, atau pesan percakapan, dan jangan mencatat nilainya.
- Kunci yang diberikan Owner di percakapan dipakai transien untuk pengujian;
  penyimpanannya hanya lewat jalur resmi Control.
- Jangan mengganti provider aktif secara diam-diam saat terjadi kegagalan;
  pengalihan fallback harus terlihat di laporan keadaan.
- Unduhan model dari sumber tidak resmi dilarang, walau berkasnya identik
  namanya; hash yang tidak cocok berarti unduhan ditolak.

## Catatan kerja
- Kelas kegagalan termahal di lapisan ini adalah first-run yang terkunci:
  provider belum dipilih atau restore gagal tanpa fallback. Selalu verifikasi
  rantai pilih → simpan → boot → jawab, bukan hanya langkah pilihnya.
- Waktu respons model berbeda jauh antar provider; model yang lambat tidak
  cocok untuk loop yang butuh respons cepat seperti computer-use.
- "Uji berhasil" berarti ada jawaban nyata dari model, bukan sekadar kunci
  diterima server.

## Contoh
Owner menambahkan kunci provider cloud baru. Damar memasukkannya lewat
Control, menjalankan Uji sampai ada jawaban nyata, menetapkan model bawaan,
lalu me-restart daemon dan membuktikan pilihan itu menempel sesudah boot:
perintah uji dijawab oleh model dari provider baru, dan namanya tidak muncul
di berkas repo mana pun.
