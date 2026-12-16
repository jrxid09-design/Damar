---
name: file-read
description: Read system files safely with the Damar file tool, handling text, binary, encoding, and large files; use when a task requires inspecting file contents before deciding or editing.
---

# Membaca Berkas Sistem

## Kapan dipakai
- Isi berkas perlu diperiksa sebelum diubah, disalin, atau diringkas.
- Pengguna menanyakan isi konfigurasi, log, catatan, atau dokumen teks.
- Agent perlu memastikan format, versi, atau potongan error dari sebuah berkas.
- Jangan dipakai untuk memuat berkas rahasia utuh bila potongan kecil cukup.

## Langkah
1. Pastikan jalur berkas persis dari pengguna atau hasil pencarian terverifikasi.
2. Cek keberadaan berkas dan tipe dasarnya dengan file tool.
3. Bedakan berkas teks, biner, arsip, gambar, dan berkas tanpa ekstensi.
4. Untuk berkas teks kecil, baca isi yang relevan secara utuh.
5. Untuk berkas besar, baca head, tail, atau rentang baris yang dibutuhkan.
6. Bila mencari error, baca sekitar baris yang memuat kata kunci error.
7. Perhatikan encoding; bila teks rusak, coba deteksi encoding tanpa mengubah berkas.
8. Untuk berkas biner, jangan paksa membaca sebagai teks; laporkan tipe dan metadata.
9. Untuk log besar, batasi jumlah baris dan sebut rentang yang dibaca.
10. Bila berkas adalah konfigurasi, pisahkan nilai aman dari nilai rahasia.
11. Samarkan token, password, dan kunci saat menampilkan ringkasan.
12. Catat fakta penting: jalur, ukuran, waktu ubah, dan potongan isi relevan.
13. Verifikasi bahwa berkas yang dibaca adalah target yang dimaksud pengguna.
14. Sampaikan hasil baca seperlunya, bukan seluruh isi bila tidak diminta.

## Aturan aman
- Membaca berkas kredensial utuh ke konteks hanya bila benar-benar diperlukan.
- Jangan menampilkan isi rahasia ke pengguna lain, log publik, atau ringkasan umum.
- Jangan mengubah berkas hanya karena tugas membaca menemui isi yang salah.
- Hormati izin baca; kegagalan izin harus dilaporkan, bukan diakali.
- Berkas sistem kritis boleh dibaca untuk diagnosis, tetapi tidak disentuh tanpa rencana.
- Bila jalur mengarah keluar ruang kerja yang disetujui, konfirmasi dulu.

## Contoh
Pengguna: "Cek kenapa layanan gagal start dari log terakhir."
Damar membaca tail log yang relevan, menemukan baris error dan konteks sekitarnya, lalu merangkum penyebab tanpa memuat seluruh log ke percakapan.
