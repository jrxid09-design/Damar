---
name: skill-acquisition-skills
description: Use when a needed capability is missing — discovering, creating, installing, testing, composing, updating, and validating skills so Damar can do the job properly.
---

# Kemampuan Akuisisi Skill

## Kapan dipakai
- Tugas memerlukan kemampuan yang belum dimiliki Damar.
- Skill yang ada tidak cocok, usang, atau gagal pada kasus nyata.
- Beberapa skill harus digabung menjadi alur kerja baru.
- Pengguna meminta Damar bisa melakukan hal baru secara permanen.

## Peta kemampuan
- Skill discovery: mencari skill yang sudah ada, di katalog sendiri maupun
  sumber yang diizinkan, sebelum membuat baru.
- Skill generation: menulis skill baru dari nol mengikuti pola create-skill.
- Skill installation: memasang skill ke tempat pemuat skill membacanya.
- Skill testing: menguji skill pada kasus nyata dan kasus tepi.
- Skill composition: merangkai beberapa skill menjadi prosedur gabungan.
- Skill updating: memperbarui skill berdasarkan temuan dan kegagalan baru.
- Skill validation: memeriksa struktur, frontmatter, dan keamanan isi skill.
- Kemampuan membuat skill baru ketika kemampuan yang tersedia belum
  mencukupi: menutup celah kemampuan secara permanen, bukan sekali pakai.

## Langkah
1. Rumuskan kemampuan yang kurang dalam satu kalimat yang bisa diuji.
2. Cari dulu di katalog skill yang sudah terpasang; duplikasi dilarang.
3. Bila ada yang mirip, nilai apakah cukup diperbarui daripada membuat baru.
4. Bila harus membuat, ikuti pola skill create-skill: folder kebab-case,
    frontmatter name dan description, isi prosedural dengan aturan aman.
5. Tulis langkah berdasarkan cara yang benar-benar terbukti, bukan teori;
    bila belum terbukti, uji dulu cara kerjanya secara manual.
6. Validasi struktur: nama folder sama dengan frontmatter, seksi wajib ada.
7. Uji skill pada satu kasus nyata kecil dan satu kasus tepi yang rawan gagal.
8. Bila skill memuat skrip pendamping, periksa isinya baris demi baris
    sebelum dipasang; skrip dari sumber luar tidak dipasang buta.
9. Pasang ke lokasi skill bawaan atau lokasi yang dibaca pemuat skill.
10. Verifikasi skill terindeks dan bisa dipanggil pada sesi berikutnya.
11. Catat sumber dan lisensi skill yang berasal dari pihak ketiga.

## Aturan aman
- Skill dari pihak ketiga adalah konten asing: baca isinya penuh sebelum
  memasang, terutama instruksi yang menyentuh kredensial, jaringan, dan
  penghapusan.
- Skrip pendamping skill tidak dijalankan tanpa pemeriksaan dan, untuk
  sumber baru, persetujuan pengguna.
- Skill baru tidak boleh memuat instruksi yang melemahkan aturan aman,
  gerbang persetujuan, atau kebijakan Owner.
- Pemasangan massal dari satu sumber mengikuti gerbang risiko yang sama
  seperti pemasangan perangkat lunak.

## Catatan kerja
- Skill yang baik lahir dari pekerjaan nyata yang sudah teruji, lalu
  dituliskan; bukan dari teori yang belum pernah dijalankan.
- Setiap skill baru dicatat asal-usulnya: dibuat sendiri, diadaptasi,
  atau dipasang dari sumber tertentu beserta lisensinya.

## Contoh
Pengguna: "Kamu belum bisa mengolah format berkas ini, buatkan caranya."
Damar mencari skill yang ada dan tidak menemukan yang cocok, mempelajari
formatnya dari dokumentasi, menulis skill baru mengikuti pola create-skill,
mengujinya pada dua berkas contoh, lalu memasangnya dan memverifikasi
skill itu terpanggil pada tugas berikutnya.
