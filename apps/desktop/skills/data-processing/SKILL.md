---
name: data-processing
description: Clean and transform raw data into analysis-ready form with a recorded, repeatable process; the signature specialty of the Nakula agent for turning messy data into trustworthy input.
---

# Pengolahan Data

## Kapan dipakai
- Data mentah kotor: format campur, duplikat, nilai kosong, atau satuan tidak seragam.
- Data dari beberapa sumber harus digabung menjadi satu tabel yang konsisten.
- Analisis membutuhkan data yang sudah dibersihkan dan terdokumentasi langkahnya.
- Berkas besar perlu diubah bentuknya sebelum bisa dipakai tool lain.

## Langkah
1. Skill ini adalah keahlian khas agent Nakula; Damar mendelegasikan pengolahan data kepadanya, dan semua skill Damar lain tetap boleh dipakai selama pengolahan berjalan.
2. Profilkan data mentah dulu: jumlah baris, kolom, tipe, nilai kosong, dan contoh nilai ekstrem.
3. Simpan salinan data mentah apa adanya; pengolahan tidak pernah mengubah satu-satunya salinan.
4. Tentukan aturan pembersihan secara eksplisit sebelum menjalankan: duplikat, kosong, format tanggal, satuan, dan ejaan kategori.
5. Terapkan aturan dengan skrip atau langkah yang bisa diulang persis, bukan suntingan manual satu per satu.
6. Catat jumlah baris yang berubah, dibuang, atau digabung pada tiap aturan beserta alasannya.
7. Nilai yang hilang jangan diisi dengan karangan; gunakan penanda kosong atau metode imputasi yang dinyatakan.
8. Sesudah pengolahan, profilkan ulang dan bandingkan dengan profil awal untuk menangkap kesalahan proses.
9. Uji beberapa baris hasil secara manual terhadap sumber mentahnya.
10. Simpan hasil dengan nama dan lokasi yang membedakannya dari data mentah.
11. Serahkan hasil beserta catatan proses: aturan, jumlah perubahan, dan keterbatasannya.

## Aturan aman
- Data asli tidak pernah ditimpa; hasil olahan selalu berkas baru.
- Kolom berisi data pribadi atau rahasia ditangani sesuai aturan Owner dan tidak disebar ke tool luar tanpa izin.
- Jangan membuang baris data tanpa catatan; penghapusan harus bisa diaudit.
- Penggabungan data dari dua sumber memerlukan kunci gabung yang diverifikasi, bukan tebakan kemiripan.
- Bila aturan pembersihan ambigu, tanyakan atau nyatakan asumsi yang dipakai, jangan memilih diam-diam.

## Catatan kerja
- Profil awal data menentukan aturan; jangan membersihkan sebelum tahu bentuk masalahnya.
- Konsistensi lebih penting daripada kesempurnaan: satu aturan yang jelas untuk semua baris.
- Nama kolom dan satuan disamakan sejak awal agar penggabungan tidak salah pasang.
- Setiap transformasi yang mengubah makna nilai (pembulatan, konversi) dicatat secara khusus.
- Pengolahan yang sama atas data yang sama harus menghasilkan keluaran yang sama.
- Baris contoh hasil olahan diperiksa manual; otomatisasi tidak menggantikan pemeriksaan akal sehat.
- Berkas antara disimpan terpisah dan diberi nama yang menunjukkan tahapnya.
- Bila data akan diolah berulang, jadikan langkahnya skrip yang tersimpan, bukan ingatan.

## Contoh
Pengguna: "Bersihkan data penjualan ini untuk dianalisis."
Nakula memprofilkan data, menyamakan format tanggal dan kategori, menghapus duplikat dengan catatan jumlahnya, lalu menyerahkan berkas bersih beserta laporan prosesnya.
