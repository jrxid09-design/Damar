---
name: directory-list
description: List directory contents with sizes, sorting, and hidden-item awareness without unbounded recursion; use when exploring folders, auditing storage, or choosing targets for file operations.
---

# Menjelajah Folder

## Kapan dipakai
- Pengguna ingin tahu isi sebuah folder.
- Agent perlu memilih target berkas sebelum membaca, menyalin, atau memindah.
- Ukuran folder atau berkas terbesar perlu dilihat untuk pembersihan.
- Jangan dipakai untuk rekursi seluruh disk tanpa batas yang jelas.

## Langkah
1. Tentukan folder akar yang akan dijelajahi.
2. Cek folder ada dan dapat dibaca dengan file tool.
3. Daftar isi satu tingkat lebih dulu sebelum memutuskan rekursi.
4. Bedakan berkas, folder, tautan, dan item tersembunyi.
5. Sertakan ukuran berkas dan waktu ubah bila membantu keputusan.
6. Urutkan hasil menurut kebutuhan: nama, ukuran, atau waktu terbaru.
7. Tandai folder besar yang belum dihitung isinya secara penuh.
8. Bila rekursi diminta, tetapkan batas kedalaman dan folder yang disaring.
9. Saring .git, node_modules, cache, dan folder sistem yang tidak relevan.
10. Untuk ringkasan penyimpanan, jumlahkan ukuran dengan hati-hati dan sebut metodenya.
11. Jangan membuka isi berkas hanya dari tahap penjelajahan.
12. Verifikasi jalur folder yang dilaporkan sama dengan yang diminta.
13. Laporkan daftar terstruktur dan sorot item yang relevan dengan tugas.
14. Tawarkan langkah lanjutan hanya bila memang dibutuhkan pengguna.

## Aturan aman
- Jangan menampilkan nama berkas rahasia secara berlebihan ke pihak yang tidak berhak.
- Penjelajahan folder pribadi harus seperlunya untuk tugas yang disetujui.
- Rekursi tanpa batas dilarang karena bisa membebani sistem dan konteks.
- Jangan menghapus atau memindahkan apa pun dari tahap listing.
- Bila izin baca gagal, laporkan folder yang terkunci tanpa mengakali akses.
- Item tersembunyi boleh ditampilkan, tetapi jangan diubah tanpa instruksi khusus.

## Contoh
Pengguna: "Folder proyek ini isinya apa saja dan mana yang paling besar?"
Damar mendaftar isi satu tingkat, mengurutkan berdasarkan ukuran, menyaring .git, lalu melaporkan folder dan berkas terbesar tanpa membuka isi berkas.
