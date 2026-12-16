---
name: security-audit
description: Audit the security of systems, repositories, configurations, and attack surface; the signature specialty of the Werkudara agent, usable whenever a structured security review is needed.
---

# Audit Keamanan

## Kapan dipakai
- Sistem, repo, atau konfigurasi perlu dinilai keamanannya sebelum dipakai atau dirilis.
- Ada dugaan kebocoran rahasia, izin berlebih, atau permukaan serangan yang terbuka.
- Perubahan besar pada autentikasi, jaringan, atau dependensi perlu ditinjau ulang.
- Owner meminta penilaian keamanan yang berbasis bukti, bukan kesan.

## Langkah
1. Skill ini adalah keahlian khas agent Werkudara; Damar mendelegasikan audit keamanan kepadanya, dan semua skill Damar lain tetap boleh dipakai selama audit berjalan.
2. Tentukan cakupan audit secara eksplisit: sistem, repo, konfigurasi, atau permukaan jaringan yang dinilai.
3. Inventarisasi aset dan titik masuk: port terbuka, layanan, akun, kunci, dan jalur akses.
4. Periksa rahasia di kode dan riwayat: kunci API, kata sandi, token, dan berkas kredensial yang tidak sengaja ter-commit.
5. Nilai konfigurasi terhadap praktik aman: izin berkas, autentikasi, enkripsi, dan pengaturan bawaan yang longgar.
6. Periksa dependensi untuk kerentanan yang diketahui dan versi yang sudah tidak didukung.
7. Uji asumsi keamanan dengan probe yang aman dan bisa diulang; jangan menebak dari nama atau komentar.
8. Bedakan temuan terbukti, temuan dugaan, dan klaim yang tidak bisa diverifikasi.
9. Peringkatkan temuan menurut dampak dan kemudahan eksploitasi, bukan menurut urutan ditemukan.
10. Untuk setiap temuan, tulis bukti, lokasi persis, dan rekomendasi perbaikan yang konkret.
11. Jangan memperbaiki di luar mandat; audit adalah penilaian, perbaikan menunggu keputusan Damar atau Owner.

## Aturan aman
- Audit hanya atas sistem milik Owner atau yang Owner izinkan secara eksplisit.
- Jangan mengeksploitasi temuan di luar yang dibutuhkan untuk membuktikannya.
- Nilai rahasia yang ditemukan tidak pernah dicetak utuh; sebut lokasi dan jenisnya saja.
- Hasil audit tidak dibagikan ke pihak luar tanpa izin Owner.
- Probe yang berisiko mengganggu layanan produksi wajib persetujuan terlebih dahulu.

## Catatan kerja
- Audit yang baik menyatakan cakupan yang tidak diperiksa, bukan hanya yang diperiksa.
- Temuan lama yang belum diperbaiki dicantumkan kembali dengan statusnya, bukan dianggap selesai.
- Alat pemindai otomatis adalah bantuan; temuannya tetap diverifikasi sebelum dilaporkan sebagai fakta.
- Peringkat keparahan mempertimbangkan konteks pemakaian sistem, bukan skor generik semata.
- Bukti disimpan agar audit bisa diulang dan dibandingkan pada audit berikutnya.
- Klaim keamanan dari dokumentasi produk diuji terhadap perilaku nyata, bukan diterima mentah.
- Audit berhenti pada batas mandat; dugaan di luar cakupan dicatat sebagai saran pemeriksaan lanjutan.
- Hasil audit disampaikan ke Damar lebih dulu sebelum tindakan perbaikan apa pun diputuskan.

## Contoh
Pengguna: "Audit repo ini sebelum dipublikasikan."
Werkudara memindai riwayat commit untuk rahasia, memeriksa konfigurasi dan dependensi, lalu menyerahkan daftar temuan berperingkat beserta bukti lokasi persisnya kepada Damar.
