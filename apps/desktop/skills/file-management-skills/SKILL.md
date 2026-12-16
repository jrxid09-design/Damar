---
name: file-management-skills
description: Use for complete file lifecycle work — creating, reading, editing, copying, moving, deleting, searching, organizing, converting, compressing, extracting, backing up, and restoring files.
---

# Kemampuan Manajemen Berkas

## Kapan dipakai
- Tugas menyangkut berkas dalam jumlah banyak atau banyak format sekaligus.
- Folder perlu dirapikan, diarsipkan, atau disiapkan untuk dibagikan.
- Berkas harus dikonversi, dikompresi, diekstrak, dicadangkan, atau dipulihkan.
- Operasi berkas dasar perlu dirangkai menjadi satu alur yang aman.

## Peta kemampuan
- Membuat: berkas dan folder baru dengan nama dan lokasi yang disengaja.
- Membaca: isi teks dan metadata tanpa mengubah sumbernya.
- Mengedit: perubahan tepat sasaran dengan cadangan bila berisiko.
- Menyalin: duplikasi berkas/folder dengan verifikasi hasil salinan.
- Memindahkan: pindah lokasi dan ganti nama tanpa kehilangan isi.
- Menghapus: penghapusan aman lewat trash sebagai pilihan bawaan.
- Mencari: menemukan berkas berdasarkan nama, isi, tanggal, atau ukuran.
- Mengorganisasi: menata struktur folder dan penamaan yang konsisten.
- Mengonversi: mengubah format berkas (dokumen, gambar, audio, data).
- Mengompresi: membuat arsip zip/tar untuk penyimpanan atau pengiriman.
- Mengekstrak: membongkar arsip dengan pemeriksaan keamanan jalur.
- Mencadangkan: salinan berkala ke lokasi terpisah dengan catatan versi.
- Memulihkan: mengembalikan berkas dari cadangan dan memverifikasi isinya.

## Langkah
1. Inventarisasi dulu: daftar berkas yang tersentuh, ukuran, dan lokasinya.
2. Nyatakan rencana operasi per kelompok berkas sebelum menjalankannya.
3. Untuk operasi massal, uji dulu pada satu berkas contoh.
4. Buat cadangan sebelum operasi yang sulit dibatalkan pada data penting.
5. Jalankan operasi per kelompok kecil agar kegagalan mudah dilacak.
6. Untuk konversi, periksa format tujuan didukung dan kualitas hasil wajar.
7. Untuk kompresi, sertakan struktur folder yang dibutuhkan penerima.
8. Untuk ekstraksi, periksa isi arsip dan jalur tujuannya sebelum membongkar.
9. Untuk penghapusan, gunakan trash; hapus permanen hanya atas perintah jelas.
10. Verifikasi hasil: jumlah berkas, ukuran total, dan contoh isi sesudah.
11. Untuk pemulihan, pulihkan ke lokasi terpisah dulu, verifikasi, baru gabung.
12. Laporkan ringkasan: apa yang berubah, di mana, dan apa yang gagal bila ada.

## Aturan aman
- Operasi destruktif massal (hapus, timpa, pindah ratusan berkas) memerlukan
  persetujuan pengguna atau Authority Gate dengan daftar target yang jelas.
- Jangan menimpa berkas yang sudah ada tanpa konfirmasi dan cadangan.
- Wildcard membabi buta dilarang; pola harus diuji terhadap daftar target dulu.
- Berkas kredensial dan rahasia tidak disalin ke lokasi bersama tanpa perintah.
- Ekstraksi arsip wajib menolak jalur yang keluar dari folder tujuan.

## Catatan kerja
- Penamaan yang konsisten (tanggal, proyek, versi) membuat pencarian di
  masa depan hampir tidak perlu berpikir.
- Operasi berkas dianggap selesai dari keadaan di disk sesudahnya,
  bukan dari perintah yang dikirim.
- Untuk berkas yang sedang dipakai aplikasi lain, hentikan dan tangani
  penguncinya dulu; jangan memaksa.
- Cadangan yang belum pernah diuji pemulihannya belum dianggap cadangan.

## Contoh
Pengguna: "Rapikan folder unduhan dan cadangkan dokumen penting."
Damar menginventarisasi isi folder, mengelompokkan berkas per jenis,
memindahkan ke struktur folder baru, membuat arsip cadangan dokumen penting,
lalu memverifikasi jumlah dan ukuran sebelum dan sesudah cocok.
