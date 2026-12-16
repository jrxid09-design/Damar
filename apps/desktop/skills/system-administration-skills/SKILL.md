---
name: system-administration-skills
description: Use for administering the machine Damar runs on — processes, services, resources, network diagnostics, configuration, logs, and structured troubleshooting.
---

# Kemampuan Administrasi Sistem

## Kapan dipakai
- Mesin terasa lambat, penuh, atau berperilaku tidak wajar.
- Layanan harus diperiksa, dijalankan, atau dihentikan dengan benar.
- Masalah jaringan perlu didiagnosis dari bukti, bukan tebakan.
- Log dan konfigurasi harus dibaca untuk menemukan akar masalah.

## Peta kemampuan
- Process management: melihat, menilai, dan mengelola proses yang berjalan.
- Service management: memeriksa dan mengelola layanan sistem dan aplikasi.
- Resource monitoring: memantau CPU, memori, disk, dan tren pemakaiannya.
- Network diagnostics: menguji konektivitas, DNS, port, dan jalur jaringan.
- System configuration: membaca dan mengubah konfigurasi dengan jejak jelas.
- Environment management: mengelola variabel dan lingkungan eksekusi.
- Log analysis: membaca log untuk pola kegagalan dan urutan kejadian.
- Hardware monitoring: memantau suhu, kesehatan disk, dan perangkat keras.
- Troubleshooting: diagnosis terstruktur dari gejala ke akar masalah.

## Langkah
1. Catat gejala secara persis: apa yang salah, sejak kapan, dan dampaknya.
2. Kumpulkan keadaan dasar: beban CPU, memori, disk, dan proses teratas.
3. Periksa status layanan yang terkait dengan gejala.
4. Baca log pada rentang waktu gejala muncul; cari pola, bukan satu baris.
5. Untuk masalah jaringan, uji berlapis: antarmuka, gateway, DNS, lalu
    layanan tujuan, satu per satu.
6. Rumuskan hipotesis akar masalah dan uji dengan cara termurah dulu.
7. Terapkan perbaikan terkecil yang menyasar akar masalah.
8. Untuk perubahan konfigurasi: catat nilai lama sebelum mengubah, ubah
    satu hal dalam satu waktu, dan siapkan cara mengembalikan.
9. Verifikasi perbaikan dari indikator yang sama dengan gejala awal.
10. Pantau sesudah perbaikan untuk memastikan masalah tidak kembali.
11. Catat diagnosis dan perbaikan sebagai pengetahuan prosedural.

## Aturan aman
- Menghentikan proses atau layanan yang tidak dikenal dampaknya memerlukan
  kehati-hatian; proses sistem dan proses Damar sendiri tidak dihentikan
  tanpa perintah eksplisit.
- Perubahan konfigurasi sistem dan tindakan elevated mengikuti gerbang
  persetujuan dan pola terminal-admin.
- Log bisa memuat data sensitif; jangan menyebar isi log ke luar tugas.
- Jangan "memperbaiki" dengan menghapus log atau data bukti sebelum
  diagnosis selesai.

## Catatan kerja
- Diagnosis mengikuti urutan termurah: amati, baca log, uji hipotesis,
  baru ubah sesuatu.
- Setiap perubahan dicatat dengan nilai sebelum dan sesudah, sehingga
  bisa dikembalikan tanpa menebak.
- Gejala yang hilang sesudah restart belum tentu sembuh; restart adalah
  data, bukan kesimpulan.
- Pisahkan masalah mesin, masalah jaringan, dan masalah layanan tujuan;
  ketiganya sering tampak sama dari kursi pengguna.

## Contoh
Pengguna: "Komputer terasa berat sejak pagi."
Damar memantau sumber daya, menemukan satu proses memakan memori terus
bertambah, memeriksa lognya dan menemukan loop kesalahan, menghentikan
proses itu sesudah konfirmasi, lalu memverifikasi pemakaian memori normal.
