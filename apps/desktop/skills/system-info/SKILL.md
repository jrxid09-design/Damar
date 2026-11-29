---
name: system-info
description: Collect basic system information such as OS, CPU, RAM, disk, runtime versions, and non-secret environment facts; use for diagnosis, compatibility checks, and support reports.
---

# Info Sistem

## Kapan dipakai
- Tugas memerlukan fakta dasar tentang perangkat atau sistem operasi.
- Masalah kompatibilitas perlu dicek terhadap versi runtime atau ruang disk.
- Pengguna meminta ringkasan kondisi komputer saat ini.
- Jangan dipakai untuk mengumpulkan data pribadi yang tidak relevan dengan tugas.

## Langkah
1. Tentukan fakta yang benar-benar dibutuhkan: OS, CPU, RAM, disk, atau runtime.
2. Gunakan terminal tool Damar atau system tool yang tersedia secara read-only.
3. Catat nama dan versi sistem operasi.
4. Catat arsitektur dan model CPU secara ringkas bila tersedia.
5. Catat total RAM dan, bila relevan, RAM yang sedang bebas.
6. Catat kapasitas disk dan ruang kosong pada volume yang relevan.
7. Cek versi runtime yang terkait tugas, misalnya bahasa atau tool utama.
8. Cek zona waktu dan waktu sistem bila tugas menyangkut jadwal.
9. Baca variabel lingkungan hanya yang non-rahasia dan relevan.
10. Samarkan nama pengguna, jalur rumah, atau identifier bila laporan akan dibagikan.
11. Bedakan fakta terukur dari perkiraan atau data yang tidak tersedia.
12. Verifikasi angka penting dengan perintah kedua bila hasilnya meragukan.
13. Susun laporan ringkas sesuai kebutuhan diagnosis.
14. Sebut data yang gagal dibaca dan alasannya tanpa mengakali izin.

## Aturan aman
- Jangan menampilkan nilai rahasia dari environment seperti token atau kunci API.
- Info sistem untuk dibagikan harus diminimalkan seperlunya.
- Jangan mengubah pengaturan sistem hanya untuk melengkapi laporan.
- Akses admin tidak dipakai untuk info dasar kecuali data memang terkunci dan disetujui.
- Hati-hati dengan nomor seri atau identifier perangkat; samarkan secara bawaan.
- Laporkan waktu pengambilan data karena kondisi sistem bisa berubah.

## Contoh
Pengguna: "Kenapa build gagal, cek spek dan versi tool-nya."
Damar mengumpulkan OS, ruang disk, versi runtime, dan RAM, lalu menyimpulkan build gagal karena ruang disk hampir habis tanpa menampilkan data pribadi lain.
