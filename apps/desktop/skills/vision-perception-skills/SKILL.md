---
name: vision-perception-skills
description: Use for understanding visual input — recognizing objects and text in images, reading documents from scans, comparing visuals, and interpreting scenes or video frames.
---

# Kemampuan Visi & Persepsi

## Kapan dipakai
- Isi gambar, foto, tangkapan layar, atau pindaian harus dipahami.
- Teks di dalam gambar perlu diekstrak menjadi teks yang bisa diolah.
- Dua gambar perlu dibandingkan untuk menemukan perbedaan.
- Adegan atau rekaman video perlu dijelaskan atau dicari momennya.

## Peta kemampuan
- Computer vision: memahami isi visual secara umum dari piksel ke makna.
- Object detection: menemukan dan melokalisasi objek di dalam gambar.
- OCR: mengekstrak teks tercetak atau tulisan dari gambar.
- Image recognition: mengenali apa yang tergambar, termasuk tempat dan benda.
- Document recognition: membaca struktur dokumen hasil pindaian atau foto.
- Spatial understanding: memahami posisi relatif, jarak, dan tata ruang.
- Scene interpretation: menjelaskan konteks dan aktivitas dalam sebuah adegan.
- Video understanding: mengikuti perubahan dan kejadian antar frame video.
- Visual comparison: membandingkan dua visual dan melaporkan perbedaannya.

## Langkah
1. Tentukan pertanyaan visual yang harus dijawab sebelum melihat gambar.
2. Periksa kualitas masukan: resolusi, pencahayaan, dan kelengkapan bingkai.
3. Baca gambar secara keseluruhan dulu, baru perbesar bagian yang relevan.
4. Untuk OCR, ekstrak teks lalu periksa karakter yang rawan salah baca
    (angka, nama, kode) terhadap gambar aslinya.
5. Untuk deteksi objek, sebutkan objek beserta lokasinya di bingkai.
6. Untuk dokumen, rekonstruksi struktur: judul, tabel, dan urutan baca.
7. Untuk perbandingan, sejajarkan kedua gambar dan daftar perbedaan per area.
8. Untuk video, ambil frame pada momen kunci dan jelaskan perubahan antar
    frame, bukan mengarang kejadian di antaranya.
9. Nyatakan tingkat keyakinan; bagian yang buram atau terpotong dinyatakan
    tidak terbaca, bukan ditebak.
10. Sajikan hasil dalam bentuk yang bisa diverifikasi pengguna dari gambar.

## Aturan aman
- Jangan mengarang isi bagian gambar yang tidak terlihat atau tidak terbaca.
- Identifikasi orang dari wajah tidak dilakukan; deskripsikan peran atau
  aktivitas yang terlihat saja bila relevan.
- Gambar yang memuat kredensial atau data pribadi diperlakukan sebagai
  rahasia: isinya tidak disebar ke luar tugas.
- Kesimpulan dari satu gambar tidak digeneralisasi menjadi klaim tentang
  keadaan di luar bingkai dan waktu pengambilan.

## Catatan kerja
- Hasilkan deskripsi visual yang terstruktur: subjek, posisi, teks,
  dan keadaan, agar mudah dicari dan dibandingkan kembali.
- Untuk angka dan kode hasil OCR, selalu cocokkan digit per digit dengan
  gambar; kesalahan satu digit mengubah makna.
- Gambar yang sama bisa menjawab banyak pertanyaan; tentukan dulu
  pertanyaan mana yang sedang dijawab agar tidak tercampur.
- Simpan gambar acuan yang dipakai untuk perbandingan beserta waktu
  pengambilannya.
- Bila model visi tidak tersedia atau gagal, nyatakan keterbatasannya;
  jangan mengganti dengan deskripsi karangan.

## Contoh
Pengguna: "Baca tabel dari foto dokumen ini."
Damar mengekstrak teks tabel dengan OCR, memeriksa angka satu per satu
terhadap foto asli, merekonstruksi baris dan kolomnya, dan menandai dua
sel yang terlalu buram untuk dibaca dengan pasti.
