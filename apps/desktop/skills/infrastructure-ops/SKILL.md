---
name: infrastructure-ops
description: Operate infrastructure such as services, networks, deployments, and server health; the signature specialty of the Werkudara agent for keeping systems running and recoverable.
---

# Operasi Infrastruktur

## Kapan dipakai
- Layanan perlu dipasang, dijalankan, dihentikan, atau diperiksa kesehatannya.
- Deployment baru harus dilakukan dengan langkah yang bisa dibatalkan.
- Jaringan, port, atau konektivitas antar komponen perlu didiagnosis.
- Server menunjukkan gejala tidak sehat: disk penuh, memori habis, proses mati.

## Langkah
1. Skill ini adalah keahlian khas agent Werkudara; Damar mendelegasikan operasi infrastruktur kepadanya, dan semua skill Damar lain tetap boleh dipakai selama operasi berjalan.
2. Petakan dulu keadaan sekarang: layanan yang berjalan, port, versi, dan konfigurasi aktif.
3. Tentukan hasil akhir yang diinginkan dan langkah mundur bila perubahan gagal.
4. Periksa kesehatan dasar sebelum mengubah apa pun: ruang disk, memori, beban, dan log terbaru.
5. Buat cadangan konfigurasi yang akan diubah sebelum menyentuhnya.
6. Terapkan perubahan satu per satu, bukan sekaligus, agar penyebab kegagalan mudah dilacak.
7. Sesudah tiap perubahan, verifikasi layanan benar-benar merespons, bukan hanya prosesnya hidup.
8. Untuk deployment, gunakan jalur rilis yang sudah ada di proyek; jangan menciptakan jalur pintas baru.
9. Pantau log dan metrik sesudah perubahan dalam jendela waktu yang masuk akal.
10. Bila verifikasi gagal, jalankan langkah mundur yang sudah disiapkan dan laporkan keadaan apa adanya.
11. Catat perubahan yang dilakukan: apa, kapan, dan cara membatalkannya.

## Aturan aman
- Menghentikan atau me-restart layanan kritis wajib persetujuan Owner atau Authority Gate.
- Jangan mengubah aturan firewall atau akses jaringan tanpa rencana mundur yang teruji.
- Kredensial infrastruktur tidak pernah dicetak utuh di log atau laporan.
- Perubahan di mesin produksi selalu didahului pemeriksaan baca-saja.
- Jangan menghapus data, snapshot, atau cadangan lama tanpa perintah eksplisit.

## Catatan kerja
- Kesehatan layanan dinilai dari responsnya ke pengguna, bukan hanya status proses.
- Perubahan kecil yang terverifikasi lebih baik daripada perubahan besar sekaligus.
- Jam sibuk dan jam sepi dipertimbangkan saat merencanakan restart atau deployment.
- Log dibaca dari yang terbaru ke belakang untuk gejala, dan dari awal kejadian untuk sebab.
- Kapasitas yang menipis (disk, memori, koneksi) dilaporkan sebelum menjadi insiden.
- Setiap operasi meninggalkan catatan yang cukup bagi orang lain untuk memahami keadaan terakhir.
- Otomatisasi operasi berulang hanya dibuat sesudah langkah manualnya terbukti benar.
- Keadaan darurat didahulukan penanganannya; kerapian administrasi menyusul sesudah layanan pulih.

## Contoh
Pengguna: "Layanan di server sering mati sendiri."
Werkudara memeriksa log dan riwayat restart, menemukan layanan mati karena kehabisan memori, lalu melaporkan bukti dan opsi perbaikannya kepada Damar sebelum tindakan apa pun diambil.
