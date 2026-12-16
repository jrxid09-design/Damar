---
name: mata-dewa-watchpoint-ops
description: Operate Damar's Mata Dewa watch points end to end — creating named watch points (locations, towers, assets), image baselines, DINOv3 change detection, VLM verification before alerts, and per-point rules with Indonesia-first sources; use for any monitoring point task.
---

# Operasi Titik Pantau Mata Dewa

## Kapan dipakai
- Owner meminta titik pantau baru: lokasi bernama, tower SUTT, atau aset lain.
- Baseline citra sebuah titik perlu dibuat atau diperbarui.
- Ada skor perubahan dari deteksi dan harus diputuskan menjadi alert atau bukan.
- Aturan pantau sebuah titik (jadwal, ambang, sumber) perlu diatur atau dijelaskan.
- Laporan keadaan titik pantau diminta Owner.

## Langkah
1. Daftarkan titik pantau dengan nama yang jelas dan jenisnya: lokasi personal
   atau aset infrastruktur, karena profil aturannya bisa berbeda.
2. Tetapkan sumber citra dan data titik itu dari sumber publik atau resmi
   dengan atribusi; jangan mengarang koordinat atau sumber.
3. Ambil baseline citra pada keadaan normal dan simpan sebagai pembanding;
   tanpa baseline, tidak ada deteksi perubahan yang sah.
4. Jalankan pengambilan berkala sesuai aturan titik: citra terbaru dibandingkan
   dengan baseline memakai DINOv3 sebagai provider persepsi.
5. Baca skor perubahan terhadap ambang titik itu (ambang bawaan 0.18, dapat
   diatur per titik); skor di bawah ambang dicatat tanpa alert.
6. Skor di atas ambang bukan alert: teruskan cuplikan perubahan ke verifikasi
   VLM untuk menilai apa yang sebenarnya berubah di gambar.
7. Nyatakan alert hanya bila verifikasi VLM mengonfirmasi perubahan berarti;
   sertakan bukti gambar pembanding dan ringkasan perubahannya.
8. Terapkan aturan per titik untuk data pendukung: cuaca dan bahaya dari
   BMKG sebagai sumber utama Indonesia, ditambal sumber global dengan
   atribusi, dan FIRMS untuk titik api atau kebakaran di sekitar aset.
9. Catat semua pengambilan, skor, dan vonis verifikasi ke riwayat titik,
   termasuk yang tidak menjadi alert, agar ambang bisa dinilai ulang.
10. Bila sumber data titik gagal diambil, laporkan kegagalan sumbernya secara
    terpisah dari keadaan titik; jangan menyimpulkan "aman" dari data kosong.

## Aturan aman
- Batas keras: Mata Dewa hanya memakai data publik, resmi, atau aset Owner
  sendiri. Tidak ada akses kamera pihak ketiga yang privat.
- Tidak ada identifikasi plat ke identitas: pelat kendaraan tidak pernah
  dihubungkan ke orang atau pemiliknya, untuk siapa pun.
- Koordinat dan data lokasi tidak boleh dikarang; titik tanpa data resmi
  dinyatakan belum bisa dipantau, bukan diisi perkiraan.
- Alert adalah klaim ke Owner dan wajib berbasis bukti terverifikasi;
  perubahan piksel atau skor mentah saja tidak cukup.
- Data citra titik pantau Owner bersifat privat; jangan meneruskannya ke
  pihak lain di luar kebutuhan verifikasi yang disetujui.

## Catatan kerja
- DINOv3 dipilih sebagai satu-satunya provider persepsi deteksi perubahan;
  perannya menemukan "apa yang berubah", bukan mengklasifikasi objek.
- Kualitas alert ditentukan rantai lengkapnya: baseline yang benar, ambang
  per titik yang masuk akal, dan verifikasi VLM yang jujur.
- Titik aset infrastruktur (tower) umumnya butuh aturan lingkungan: petir,
  badai, gempa, dan kebakaran di sekitar aset, bukan hanya perubahan citra.

## Contoh
Owner meminta tower SUTT tertentu dijadikan titik pantau. Damar mendaftarkan
titik dari data resmi yang tersedia, mengambil baseline citra satelit,
menetapkan aturan berkala plus pemantauan badai dan titik api di sekitarnya.
Dua minggu kemudian skor perubahan melewati ambang; verifikasi VLM
mengonfirmasi vegetasi tumbang mendekati jalur, dan Damar mengirim alert
berisi gambar pembanding, bukan sekadar angka skor.
