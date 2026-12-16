---
name: terminal-admin
description: Use elevated terminal access with sudo or UAC only when strictly required, with explicit approval and one command per elevation; use for system changes that normal permissions cannot perform.
---

# Akses Terminal Admin

## Kapan dipakai
- Tugas benar-benar memerlukan izin administrator atau root.
- Instalasi sistem, layanan, driver, atau izin berkas terkunci harus diubah.
- Diagnosis biasa sudah membuktikan bahwa akses normal tidak cukup.
- Jangan dipakai hanya karena terminal biasa terasa lebih lambat atau ribet.

## Langkah
1. Buktikan dulu bahwa perintah tidak bisa dijalankan dengan izin biasa.
2. Tulis alasan kebutuhan elevasi dalam bahasa yang dipahami pengguna.
3. Sebut perintah persis yang akan dijalankan sebagai admin.
4. Sebut dampak yang diharapkan dan risiko yang mungkin terjadi.
5. Minta persetujuan eksplisit pengguna atau persetujuan Authority Gate Damar.
6. Bila persetujuan tidak diberikan, berhenti dan tawarkan alternatif non-elevated.
7. Jalankan satu perintah per proses elevasi agar cakupannya jelas.
8. Hindari membuka shell admin interaktif yang terbuka tanpa batas.
9. Tangkap stdout, stderr, dan exit code dari perintah elevated.
10. Catat perintah, waktu, alasan, dan hasil untuk keperluan audit.
11. Sesudah selesai, verifikasi perubahan sistem yang dimaksud benar-benar terjadi.
12. Pastikan tidak ada sesi admin yang tertinggal aktif tanpa kebutuhan.
13. Bila perintah gagal, jangan mengulang dengan variasi liar tanpa persetujuan baru.
14. Laporkan hasil, perubahan yang terverifikasi, dan sisa risiko ke pengguna.

## Aturan aman
- Tindakan elevated wajib lewat persetujuan eksplisit pengguna atau Authority Gate Damar.
- Jangan menjalankan skrip asing sebagai admin.
- Jangan memakai elevasi untuk membaca atau menyebar berkas rahasia.
- Jangan mengubah kebijakan keamanan sistem tanpa perintah yang sangat jelas.
- Satu persetujuan hanya berlaku untuk perintah yang disebutkan, bukan perintah tambahan.
- Bila targetnya berkas sistem kritis, konfirmasi ulang jalur dan dampaknya.
- Utamakan cara yang bisa dibatalkan sebelum cara permanen.

## Contoh
Pengguna: "Pasang layanan ini agar jalan otomatis."
Damar menjelaskan layanan butuh izin admin, menyebut satu perintah pemasangan secara persis, meminta persetujuan, menjalankannya sekali, lalu memverifikasi layanan terdaftar.
