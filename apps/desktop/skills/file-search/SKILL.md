---
name: file-search
description: Search files by name pattern and search text inside files with scoped roots and exact path reporting; use when locating documents, configs, code, logs, or references.
---

# Mencari Berkas dan Isi

## Kapan dipakai
- Pengguna tahu nama sebagian berkas tetapi tidak tahu lokasinya.
- Sebuah kata, error, pengaturan, atau referensi perlu ditemukan di banyak berkas.
- Agent perlu memastikan apakah berkas tertentu ada sebelum membaca atau mengubahnya.
- Jangan dipakai untuk memindai seluruh disk tanpa batas bila akar kecil cukup.

## Langkah
1. Tentukan jenis pencarian: nama berkas, isi teks, atau keduanya.
2. Tentukan akar pencarian paling sempit yang masuk akal.
3. Tulis pola nama atau kata kunci dengan ejaan persis bila diketahui.
4. Saring folder berat seperti node_modules, .git, cache, dan build output.
5. Batasi kedalaman atau jumlah hasil bila folder sangat besar.
6. Jalankan pencarian nama dengan file tool atau terminal tool Damar.
7. Untuk pencarian isi, gunakan grep teks dan tampilkan jalur plus nomor baris.
8. Bedakan hasil utama dari hasil kebisingan seperti berkas hasil generate.
9. Bila hasil kosong, coba variasi huruf besar kecil atau pola yang lebih longgar.
10. Bila hasil terlalu banyak, persempit akar, ekstensi, atau kata kunci.
11. Verifikasi beberapa hasil teratas dengan membaca potongan yang relevan.
12. Jangan mengubah berkas hanya karena ditemukan oleh pencarian.
13. Laporkan jalur persis hasil yang relevan dan alasan relevansinya.
14. Sebut akar dan pola yang dipakai agar pencarian bisa diulang.

## Aturan aman
- Hormati batas folder pribadi; jangan memperluas akar tanpa alasan.
- Hasil pencarian bisa memuat baris rahasia; samarkan token dan password.
- Jangan membuka semua hasil secara membabi buta ke konteks.
- Pencarian di folder sistem harus dibatasi dan hanya untuk diagnosis.
- Bila kata kunci terlalu umum, berhenti dan minta penyempitan.
- Laporkan ketidakpastian bila pencarian dibatasi waktu atau kedalaman.

## Contoh
Pengguna: "Cari di mana setting port 3000 ditulis."
Damar mencari isi "3000" di folder proyek, menyaring node_modules, memverifikasi dua kandidat, lalu melaporkan jalur dan nomor baris yang benar.
