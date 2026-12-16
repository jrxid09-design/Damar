---
name: software-engineering
description: Build software features end to end through design, implementation, testing, and documentation; the signature specialty of the Janaka agent for engineering work delegated by Damar.
---

# Rekayasa Perangkat Lunak

## Kapan dipakai
- Fitur baru perlu dibangun di dalam proyek yang sudah ada.
- Perilaku perangkat lunak perlu diubah dan perubahan itu harus teruji.
- Komponen baru perlu dirancang agar menyatu dengan arsitektur yang berjalan.
- Tugas pemrograman terlalu besar untuk diserahkan sebagai satu perintah lepas.

## Langkah
1. Skill ini adalah keahlian khas agent Janaka; Damar mendelegasikan pekerjaan rekayasa kepadanya, dan semua skill Damar lain tetap boleh dipakai selama pembangunan berjalan.
2. Baca dulu kode dan konvensi proyek yang ada sebelum menulis apa pun; ikuti pola yang sudah berjalan.
3. Rumuskan kebutuhan dalam perilaku yang bisa diuji: masukan, keluaran, dan keadaan gagalnya.
4. Rancang perubahan seminimal mungkin yang memenuhi kebutuhan; hindari menulis ulang bagian yang tidak terkait.
5. Pecah pekerjaan menjadi langkah kecil yang masing-masing bisa diverifikasi.
6. Tulis kode mengikuti gaya proyek: penamaan, struktur, dan penanganan kesalahan yang sama.
7. Tambahkan atau perbarui tes untuk perilaku baru dan perilaku yang berubah.
8. Jalankan tes terkait dan pemeriksaan dasar proyek; kegagalan dilaporkan apa adanya, bukan disembunyikan.
9. Periksa diff akhir terhadap kebutuhan: tidak ada perubahan di luar scope dan tidak ada sisa berkas percobaan.
10. Perbarui dokumentasi yang terdampak perubahan perilaku.
11. Serahkan hasil beserta ringkasan perubahan, hasil tes, dan keterbatasan yang diketahui kepada Damar.

## Aturan aman
- Jangan mengubah layanan, skema data, atau konfigurasi produksi tanpa persetujuan sesuai gerbang.
- Rahasia tidak pernah ditulis ke kode atau berkas contoh; gunakan mekanisme konfigurasi proyek.
- Dependensi baru hanya ditambahkan bila benar-benar perlu dan dinyatakan dalam laporan.
- Kode yang destruktif terhadap data pengguna harus punya jalur mundur dan persetujuan eksplisit.
- Klaim "selesai" hanya sesudah tes yang relevan benar-benar dijalankan dan hasilnya ditunjukkan.

## Catatan kerja
- Membaca kode yang akan disentuh selalu lebih murah daripada memperbaiki tebakan yang salah.
- Perubahan kecil yang teruji mengalahkan penulisan ulang yang ambisius.
- Bug yang ditemukan di luar scope dicatat dan dilaporkan, tidak diperbaiki diam-diam dalam perubahan yang sama.
- Nama dan struktur mengikuti proyek, bukan selera pribadi penulis.
- Setiap perilaku yang disengaja tetapi tampak aneh diberi komentar alasan, bukan komentar isi.
- Hasil pekerjaan menyertakan cara menjalankan dan memeriksa fitur, bukan hanya kodenya.
- Bila kebutuhan ternyata ambigu di tengah jalan, tanyakan atau nyatakan asumsi yang dipakai.
- Pekerjaan yang belum selesai dinyatakan belum selesai beserta sisa langkahnya.

## Contoh
Pengguna: "Tambahkan fitur ekspor pada modul ini."
Janaka membaca modul dan tes yang ada, menambahkan ekspor mengikuti pola proyek, menulis tes untuknya, lalu menyerahkan hasil beserta bukti tes yang lolos kepada Damar.
