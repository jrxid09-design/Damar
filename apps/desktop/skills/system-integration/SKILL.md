---
name: system-integration
description: Integrate systems and APIs across components with clear interface contracts and end-to-end testing; the signature specialty of the Janaka agent for making separate parts work as one.
---

# Integrasi Sistem

## Kapan dipakai
- Dua komponen atau layanan harus saling bertukar data atau perintah.
- API pihak ketiga atau internal perlu disambungkan ke alur kerja Damar.
- Komponen yang masing-masing bekerja sendiri gagal saat digabungkan.
- Kontrak antarmuka perlu ditetapkan sebelum kedua sisi dibangun lebih jauh.

## Langkah
1. Skill ini adalah keahlian khas agent Janaka; Damar mendelegasikan integrasi sistem kepadanya, dan semua skill Damar lain tetap boleh dipakai selama integrasi berjalan.
2. Petakan kedua sisi: apa yang disediakan, apa yang dibutuhkan, dan siapa pemilik tiap sisi.
3. Baca dokumentasi resmi antarmuka yang dipakai; jangan menebak format dari nama field.
4. Tetapkan kontrak secara eksplisit: format data, autentikasi, batas laju, dan perilaku saat gagal.
5. Bangun sambungan paling tipis dulu yang membuktikan jalur ujung-ke-ujung bekerja.
6. Tangani kegagalan secara sengaja: timeout, respons tidak valid, dan layanan lawan tidak tersedia.
7. Uji dengan data contoh yang diketahui hasilnya sebelum memakai data nyata.
8. Uji ujung-ke-ujung pada alur sebenarnya, termasuk jalur gagalnya, bukan hanya jalur berhasil.
9. Catat konfigurasi yang dibutuhkan tiap lingkungan dan cara memeriksa kesehatan sambungan.
10. Pastikan kegagalan satu sisi tidak merusak data sisi lain; sediakan cara membatalkan atau mengulang dengan aman.
11. Serahkan hasil beserta kontrak final, hasil uji, dan titik rapuh yang diketahui kepada Damar.

## Aturan aman
- Kredensial API disimpan lewat mekanisme rahasia yang sah, tidak pernah ditulis ke kode atau log.
- Sambungan ke layanan eksternal yang mengirim data pengguna wajib persetujuan Owner.
- Jangan melewati batas laju atau syarat layanan pihak ketiga demi menyelesaikan tugas lebih cepat.
- Data nyata pengguna tidak dipakai sebagai bahan uji bila data contoh cukup.
- Perubahan kontrak yang sudah dipakai komponen lain harus diberitahukan dan disepakati, bukan diubah sepihak.

## Catatan kerja
- Dokumentasi resmi adalah sumber pertama; perilaku nyata layanan diuji karena dokumentasi bisa tertinggal.
- Versi antarmuka dicatat; perubahan versi pihak lawan adalah sumber kegagalan klasik.
- Pencatatan log di titik sambung membuat kegagalan integrasi bisa dilacak tanpa menebak sisi mana.
- Ulang otomatis (retry) hanya untuk kegagalan yang aman diulang; operasi yang mengubah keadaan perlu kunci idempotensi.
- Lingkungan uji dan produksi dipisahkan kredensial serta datanya.
- Kontrak yang baik menyertakan contoh permintaan dan respons yang nyata, bukan hanya skema.
- Ketergantungan pada layanan luar dinyatakan sebagai risiko operasional dalam laporan.
- Sambungan yang tidak lagi dipakai dicabut secara resmi, bukan ditinggalkan aktif.

## Contoh
Pengguna: "Sambungkan modul ini ke API layanan peta."
Janaka membaca dokumentasi API, menetapkan kontrak data dan penanganan gagalnya, membuktikan jalur ujung-ke-ujung dengan data contoh, lalu menyerahkan hasil ujinya kepada Damar.
