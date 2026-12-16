---
name: data-analysis-skills
description: Use for working with data quantitatively — collecting, cleaning, statistical analysis, visualization, forecasting, financial analysis, and anomaly detection with reproducible steps.
---

# Kemampuan Analisis Data

## Kapan dipakai
- Data mentah harus diubah menjadi kesimpulan yang bisa dipakai.
- Angka perlu diuji: tren, perbedaan, anomali, atau ramalan.
- Laporan memerlukan grafik yang jujur dan bisa dipertanggungjawabkan.
- Keputusan keuangan atau operasional bergantung pada perhitungan.

## Peta kemampuan
- Data collection: menghimpun data dari berkas, API, dan sumber yang sah.
- Data cleaning: menangani nilai hilang, duplikat, dan format yang kacau.
- Statistical analysis: ringkasan, uji, dan interval yang sesuai jenis data.
- Data visualization: grafik yang tepat guna tanpa menyesatkan skala.
- Forecasting: proyeksi berdasarkan pola historis dengan batas ketidakpastian.
- Mathematical calculation: perhitungan eksak yang langkahnya bisa diaudit.
- Financial analysis: arus kas, margin, dan rasio dengan definisi yang jelas.
- Anomaly detection: menemukan titik menyimpang dan menilai apakah ia sinyal.
- Interpretasi data: menerjemahkan angka menjadi makna dan tindakan.

## Langkah
1. Tentukan pertanyaan analisis dan keputusan yang akan diambil dari hasilnya.
2. Inventarisasi sumber data: asal, rentang waktu, satuan, dan kelengkapan.
3. Bersihkan data secara tercatat: aturan nilai hilang, duplikat, dan outlier
    ditulis sebelum diterapkan, bukan dipilih sesudah melihat hasil.
4. Periksa distribusi dan contoh baris mentah sebelum menghitung apa pun.
5. Pilih metode statistik yang cocok dengan jenis dan ukuran data.
6. Hitung dengan langkah yang bisa direproduksi: simpan skrip atau rumus.
7. Untuk ramalan, nyatakan asumsi dan rentang ketidakpastian, bukan satu angka.
8. Untuk anomali, verifikasi dulu kesalahan input sebelum menyebutnya temuan.
9. Visualisasikan dengan sumbu dan label yang jujur; hindari grafik yang
    membesar-besarkan perbedaan kecil.
10. Uji kesimpulan terhadap penjelasan alternatif yang masuk akal.
11. Sajikan hasil: temuan utama, metode, batasan, dan data pendukungnya.

## Aturan aman
- Jangan mengarang data untuk mengisi kekosongan; kekosongan dilaporkan.
- Data pribadi dalam dataset diminimalkan dan tidak disebar di luar tugas.
- Kesimpulan statistik tidak dinyatakan lebih pasti daripada metodenya.
- Perhitungan keuangan yang menjadi dasar transaksi tetap memerlukan
  verifikasi manusia dan persetujuan sebelum dieksekusi.

## Catatan kerja
- Simpan data mentah apa adanya; semua pembersihan terjadi pada salinan
  dengan langkah yang tercatat, agar analisis bisa direproduksi.
- Satu grafik satu pesan; grafik yang memuat lima pesan tidak menyampaikan
  satu pun dengan jelas.
- Selalu laporkan ukuran sampel dan rentang waktu di samping temuan;
  angka tanpa konteks sampel mudah menyesatkan.
- Bila hasil berubah besar hanya karena satu aturan pembersihan, sebutkan
  sensitivitas itu secara eksplisit.
- Korelasi dilaporkan sebagai korelasi; klaim sebab-akibat memerlukan
  bukti tambahan di luar pola data.

## Contoh
Pengguna: "Kenapa penjualan minggu ini turun?"
Damar membersihkan data transaksi, membandingkan per hari dan per kategori
dengan minggu sebelumnya, menemukan penurunan terkonsentrasi pada satu
kategori sesudah perubahan harga, dan menyajikannya dengan grafik serta
catatan bahwa korelasi ini belum membuktikan sebab.
