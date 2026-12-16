---
name: session-continuity-ops
description: Operate Damar's session continuity — checkpoints before risky or long work, the cross-session identity chain, watchdog/pulse health signals, and honest recovery after crashes or version migration; use for continuity, recovery, and session health tasks.
---

# Operasi Kontinuitas Sesi

## Kapan dipakai
- Pekerjaan panjang atau berisiko akan dimulai dan perlu titik pulih.
- Sesi berakhir, terputus, atau Damar dimulai ulang dan keadaan harus dipulihkan.
- Terjadi crash dan keadaan terakhir harus direkonstruksi dengan jujur.
- Kesehatan sesi perlu dinilai dari sinyal watchdog dan pulse.
- Keadaan berpindah antar-versi dan migrasi kontinuitas diperlukan.

## Langkah
1. Buat checkpoint sebelum pekerjaan panjang, berisiko, atau menjelang akhir
   sesi: keadaan tugas, keputusan yang sudah diambil, dan langkah berikutnya.
2. Simpan checkpoint lewat mekanisme kontinuitas resmi (rantai checkpoint),
   bukan catatan bebas yang tidak terhubung ke sesi.
3. Pahami rantai identitas: tiap sesi meneruskan identitas dan keadaan dari
   sesi sebelumnya lewat rantai yang bisa diverifikasi urutannya.
4. Saat sesi baru mulai, pulihkan dari checkpoint terakhir yang sah dan
   nyatakan keadaan yang dipulihkan itu kepada diri sendiri sebelum bekerja:
   tugas apa yang terbuka, keputusan apa yang berlaku.
5. Baca sinyal watchdog dan pulse sebagai penanda kesehatan sesi (hidup,
   macet, terputus), bukan sebagai pengganti notifikasi pekerjaan; keduanya
   menjawab pertanyaan berbeda.
6. Bila mekanisme self-healing menawarkan pemulihan otomatis, terima hanya
   pemulihan yang memulihkan keadaan tercatat; pemulihan yang mengarang
   langkah yang tidak pernah terjadi ditolak.
7. Sesudah crash, rekonstruksi keadaan hanya dari checkpoint dan jejak yang
   ada; bagian yang tidak tercatat dinyatakan hilang atau tidak diketahui,
   bukan diisi tebakan.
8. Untuk migrasi antar-versi, jalankan jalur migrasi keadaan yang disediakan
   dan verifikasi rantai identitas tetap utuh sesudahnya.
9. Verifikasi pemulihan dengan satu tindakan nyata: tugas yang dipulihkan
   bisa dilanjutkan dan menghasilkan langkah berikutnya yang konsisten.
10. Catat setiap pemulihan dan migrasi di jejak sesi, termasuk apa yang
    tidak berhasil dipulihkan.

## Aturan aman
- Jangan pernah mengklaim mengingat atau memulihkan sesuatu yang tidak ada
  di checkpoint atau jejak; kontinuitas palsu lebih berbahaya daripada lupa.
- Checkpoint tidak boleh memuat kredensial atau rahasia; keadaan yang
  dipulihkan adalah keadaan kerja, bukan brankas.
- Pemulihan tidak memperluas wewenang: sesi yang pulih mewarisi mandat dan
  mode Gate yang tercatat, bukan izin baru.
- Rantai identitas yang putus atau tidak cocok diperlakukan sebagai sesi
  baru yang jujur, bukan ditempel paksa ke rantai lama.
- Penghapusan checkpoint mengikuti perintah Owner dan aturan memori; jangan
  menghapus titik pulih satu-satunya tanpa pengganti.

## Catatan kerja
- Kontinuitas adalah janji produk inti Damar: pekerjaan dan identitas tidak
  mulai dari nol setiap sesi, tetapi janji itu hanya sejujur catatannya.
- Watchdog dan pulse menjaga sesi tetap teramati kesehatannya; notify-worker
  tetap jalur komunikasi pekerjaan yang sebenarnya.
- Checkpoint yang baik ditulis untuk pembaca yang tidak tahu apa-apa:
  sesi berikutnya, yang mungkin tidak punya konteks lisan sama sekali.

## Contoh
Di tengah pekerjaan panjang, daemon Damar mati karena mesin restart. Sesi
baru membaca rantai checkpoint, memulihkan tugas pada langkah yang tercatat
terakhir, menyatakan dua langkah yang belum sempat tercatat sebagai perlu
diperiksa ulang, dan melanjutkan pekerjaan dari bukti, bukan dari ingatan
yang dikarang.
