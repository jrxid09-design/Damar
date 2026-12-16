---
name: create-skill
description: Create a new Damar skill with valid folder structure and procedural SKILL.md; use when the user asks Damar to add a reusable capability or workflow.
---

# Membuat Skill Damar Baru

## Kapan dipakai
- Pengguna meminta kemampuan berulang yang belum tersedia sebagai skill.
- Sebuah workflow manual sudah stabil dan layak dijadikan prosedur baku.
- Skill lama perlu dibuat ulang dengan struktur yang lebih jelas.
- Jangan dipakai untuk tugas sekali jalan yang tidak perlu disimpan.

## Langkah
1. Ringkas tujuan skill dalam satu kalimat kerja.
2. Tentukan pemicu pemakaian: kata kunci, jenis tugas, dan batas tidak dipakai.
3. Pilih nama folder kebab-case, singkat, unik, dan mudah dicari.
4. Cek dengan file tool apakah folder skill dengan nama itu sudah ada.
5. Bila nama sudah ada, berhenti dan minta keputusan: perbarui atau nama lain.
6. Buat folder skill baru di lokasi skill Damar yang berlaku.
7. Buat tepat satu berkas SKILL.md di dalam folder tersebut.
8. Tulis frontmatter dengan name yang sama persis dengan nama folder.
9. Tulis description yang menyebut fungsi dan kapan skill dipakai.
10. Isi body dengan urutan: judul, kapan dipakai, langkah, aturan aman, contoh.
11. Tulis langkah sebagai instruksi prosedural, bukan penjelasan umum.
12. Sebut tool generik saja, misalnya file tool atau terminal tool Damar.
13. Tambahkan aturan verifikasi hasil di akhir workflow.
14. Tambahkan batas aman yang relevan dengan risiko skill tersebut.
15. Jalankan uji muat melalui pemuat skill Damar atau mekanisme indeksnya.
16. Verifikasi skill muncul dalam daftar/indeks dan description terbaca benar.
17. Bila gagal dimuat, perbaiki frontmatter atau struktur sebelum mengulang uji.
18. Laporkan nama skill, lokasi folder, dan hasil uji muat ke pengguna.

## Aturan aman
- Jangan menimpa skill yang sudah ada tanpa persetujuan pengguna.
- Jangan menyalin isi skill pihak ketiga tanpa hak dan atribusi yang jelas.
- Jangan memasukkan kredensial, token, atau data pribadi ke contoh skill.
- Skill yang memberi kemampuan destruktif wajib menyebut persetujuan eksplisit.
- Skill yang memberi akses elevated wajib merujuk ke Authority Gate Damar.
- Jaga description tetap jujur; jangan menjanjikan kemampuan yang belum diuji.
- Bila lokasi skill tidak jelas, tanyakan atau cari konfigurasi yang sah dulu.

## Contoh
Pengguna: "Buatkan skill untuk merapikan unduhan tiap minggu."
Damar membuat folder `weekly-download-tidy`, menulis SKILL.md prosedural, menjalankan uji muat, lalu melaporkan bahwa skill terindeks dan siap dipakai.
