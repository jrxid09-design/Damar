---
name: spatial-data-analysis
description: Analyze geospatial data such as coordinates, maps, distances, and coverage areas; the signature specialty of the Nakula agent for questions where location is the core of the data.
---

# Analisis Data Spasial

## Kapan dipakai
- Data memuat koordinat, alamat, wilayah, atau titik lokasi yang harus dianalisis.
- Jarak, cakupan, kedekatan, atau pola sebaran lokasi menjadi inti pertanyaan.
- Titik pantau, aset, atau lokasi perlu dipetakan dan dinilai risikonya berdasarkan posisi.
- Hasil analisis perlu ditampilkan sebagai peta atau daftar berbasis lokasi.

## Langkah
1. Skill ini adalah keahlian khas agent Nakula; Damar mendelegasikan analisis data dan spasial kepadanya, dan semua skill Damar lain tetap boleh dipakai selama analisis berjalan.
2. Periksa format koordinat yang masuk: sistem referensi, urutan lintang-bujur, dan presisinya.
3. Validasi titik satu per satu: koordinat di luar jangkauan, titik nol, dan duplikat harus ditandai, bukan dibuang diam-diam.
4. Samakan semua data ke satu sistem koordinat sebelum menghitung apa pun.
5. Hitung jarak dengan metode yang sesuai untuk skala wilayahnya; nyatakan metode yang dipakai.
6. Untuk cakupan, tentukan radius atau batas wilayah dari kebutuhan tugas, bukan dari angka bulat sembarangan.
7. Kelompokkan dan agregasikan titik menurut wilayah atau kedekatan bila pertanyaannya tentang pola.
8. Periksa hasil terhadap akal sehat geografis: titik yang jatuh di laut atau negara lain untuk data lokal adalah sinyal kesalahan data.
9. Sajikan hasil dengan konteks peta dan tabel pendukung; sertakan jumlah titik yang valid dan yang ditandai bermasalah.
10. Simpan data hasil olahan terpisah dari data mentah agar analisis bisa diulang.
11. Serahkan temuan beserta metode dan keterbatasan datanya kepada Damar.

## Aturan aman
- Koordinat tidak pernah dikarang atau diperkirakan; lokasi yang tidak diketahui dinyatakan tidak diketahui.
- Data lokasi pribadi pihak ketiga tidak dikumpulkan atau disebar di luar kebutuhan tugas Owner.
- Jangan menukar lintang dan bujur; kesalahan ini harus dicek secara eksplisit pada data baru.
- Hasil analisis risiko lokasi adalah penilaian berbasis data, bukan kepastian kejadian.
- Berkas peta atau data spasial hasil unduhan diperiksa sumber dan lisensinya sebelum dipakai ulang.

## Catatan kerja
- Urutan bujur-lintang yang tertukar adalah kesalahan paling umum; selalu uji satu titik yang dikenal.
- Jarak garis lurus dan jarak tempuh jalan adalah dua hal berbeda; nyatakan yang mana yang dilaporkan.
- Presisi koordinat dari alamat hasil geocoding kasar lebih rendah daripada titik GPS; perlakukan berbeda.
- Batas wilayah administratif bisa berubah; gunakan versi batas yang tanggalnya dicatat.
- Titik yang tampak janggal diperiksa ke sumber datanya, bukan langsung dihapus dari analisis.
- Hasil spasial hampir selalu lebih jelas disampaikan dengan peta plus tabel, bukan salah satu saja.
- Penggabungan data lokasi dari dua sumber memerlukan pemeriksaan pergeseran dan duplikasi.
- Satuan jarak dan luas dinyatakan eksplisit di setiap keluaran.

## Contoh
Pengguna: "Petakan titik-titik ini dan cari yang paling jauh dari pusat layanan."
Nakula memvalidasi koordinat, menghitung jarak tiap titik dengan metode yang dinyatakan, lalu melaporkan titik terjauh beserta daftar titik yang datanya bermasalah.
