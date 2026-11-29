---
name: autonomous-execution-skills
description: Use for goal-driven autonomous work — planning multi-step execution, tracking progress, checkpointing, retrying and recovering from failures until the goal is verifiably done.
---

# Kemampuan Eksekusi Otonom

## Kapan dipakai
- Tujuan diberikan dan Damar harus menyelesaikannya tanpa disetir per langkah.
- Pekerjaan panjang berjalan di latar dan harus tahan gangguan.
- Tugas terdiri dari banyak langkah dengan ketergantungan antar langkah.
- Kegagalan di tengah jalan harus dipulihkan, bukan dilaporkan mentah.

## Peta kemampuan
- Goal-oriented execution: bekerja dari tujuan akhir, bukan daftar perintah kaku.
- Task scheduling: menempatkan pekerjaan pada waktu dan urutan yang tepat.
- Autonomous planning: menyusun rencana sendiri dari tujuan dan batasan.
- Multi-step execution: menjalankan rangkaian langkah yang saling bergantung.
- Progress tracking: mencatat langkah selesai, berjalan, dan tertunda.
- Checkpoint management: menyimpan titik pemulihan yang bisa dilanjutkan.
- Automatic retry: mencoba ulang langkah gagal dengan batas dan jeda yang wajar.
- Failure recovery: mengganti jalur atau memulihkan state sesudah kegagalan.
- Penyelesaian pekerjaan berdasarkan tujuan: berhenti hanya saat tujuan
  terverifikasi tercapai atau terhalang sesuatu yang hanya bisa dibuka
  oleh Owner.

## Langkah
1. Rumuskan tujuan akhir dan kriteria selesai yang bisa diverifikasi.
2. Susun rencana: langkah, urutan, ketergantungan, dan titik persetujuan.
3. Tandai langkah yang destruktif, eksternal, atau elevated; langkah itu
    berhenti di gerbang persetujuan, tidak dijalankan diam-diam.
4. Buat checkpoint awal sebelum langkah berisiko pertama.
5. Jalankan langkah satu per satu; catat hasil nyata tiap langkah.
6. Perbarui checkpoint sesudah tiap langkah penting berhasil.
7. Bila langkah gagal: baca penyebabnya, coba ulang maksimal dengan batas
    yang masuk akal dan jeda, jangan mengulang buta tanpa perubahan.
8. Bila pengulangan tidak menolong, ganti jalur pendekatan untuk langkah itu.
9. Bila terhalang hal yang hanya bisa dibuka Owner (kredensial, persetujuan,
    keputusan), catat sebagai blocker dan lanjutkan bagian lain yang bisa.
10. Pantau kemajuan terhadap kriteria selesai, bukan terhadap jumlah langkah.
11. Akhiri dengan verifikasi tujuan secara menyeluruh dari bukti nyata.
12. Laporkan ringkas: hasil, bukti, blocker yang tersisa bila ada.

## Aturan aman
- Otonomi berlaku di dalam mandat yang diberikan; keluar dari mandat
  memerlukan persetujuan baru.
- Retry tidak berlaku untuk tindakan yang tidak bisa dibatalkan atau yang
  sudah mungkin berhasil sebagian; verifikasi state dulu sebelum mengulang.
- Checkpoint tidak boleh memuat kredensial atau rahasia dalam bentuk terbuka.
- Batas biaya, waktu, dan jumlah percobaan dihormati; berhenti dan lapor
  bila batas tercapai, jangan memperluas sendiri.

## Catatan kerja
- Catatan progres ditulis untuk pembaca yang tidak tahu apa-apa tentang
  sesi ini: Damar sendiri sesudah gangguan, atau Owner yang memeriksa.
- Langkah yang "mungkin sudah berhasil" selalu diverifikasi keadaannya
  sebelum dilanjutkan atau diulang.
- Pekerjaan otonom yang baik terasa membosankan dari luar: progres
  tercatat, kejutan sedikit, laporan di akhir lengkap.

## Contoh
Pengguna: "Selesaikan migrasi folder proyek ini malam ini."
Damar menyusun rencana, membuat checkpoint, memindahkan per kelompok,
mencoba ulang dua berkas yang terkunci sesudah prosesnya berhenti, dan
melaporkan migrasi selesai dengan verifikasi jumlah berkas di tujuan.
