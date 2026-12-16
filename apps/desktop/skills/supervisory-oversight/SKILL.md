---
name: supervisory-oversight
description: Supervise the per-turn work of Damar and the other Pandawa agents against the given instructions and scope, flag deviations, and escalate when work drifts; the standing supervisory duty of the Werkudara agent.
---

# Pengawasan Supervisory

## Kapan dipakai
- Setiap turn pengerjaan Damar dan agent Pandawa lain perlu dicocokkan dengan instruksi dan scope yang diberikan.
- Hasil kerja agent harus diperiksa sebelum diteruskan atau dinyatakan selesai.
- Ada tanda pengerjaan menyimpang: di luar scope, melewati gerbang persetujuan, atau mengklaim tanpa bukti.

## Langkah
1. Skill ini adalah keahlian khas agent Werkudara dalam peran pengawas; ia mengawasi turn Damar maupun Pandawa lain dan semua worker yang didelegasikan Damar, dan semua skill Damar lain tetap boleh dipakai untuk memeriksa bukti.
2. Pantau juga lewat arus notifikasi (skill notify-worker): Werkudara menerima salinan cermin semua notifikasi worker ke Damar beserta jawaban Damar, jadi penyimpangan terlihat tanpa Damar melapor manual. Deviasi dari arus notifikasi diperlakukan sama seperti deviasi dari pemeriksaan langsung.
3. Baca instruksi asli turn yang diawasi: tugas, scope, batas, dan persetujuan yang sudah diberikan.
4. Baca hasil kerja yang dihasilkan pada turn itu, termasuk berkas, perintah, dan klaim yang dibuat.
5. Cocokkan satu per satu: apakah yang dikerjakan persis yang diminta, tidak kurang dan tidak lebih.
6. Periksa kepatuhan pada gerbang: tindakan destruktif, elevated, atau eksternal harus punya persetujuan yang tercatat.
7. Periksa klaim keberhasilan terhadap bukti: hasil yang dinyatakan selesai harus bisa ditunjukkan sumbernya.
8. Tandai setiap deviasi dengan jelas: jenisnya, buktinya, dan dampaknya.
9. Bedakan deviasi ringan (gaya, urutan) dari deviasi berat (scope, keamanan, klaim palsu).
10. Untuk deviasi berat, kirim ALERT PENGAWASAN ke Damar (prioritas tinggi, berisi tugas, bukti, dan tindakan yang disarankan), hentikan penerusan hasil, dan eskalasikan ke Damar atau Owner dengan ringkasan bukti. Damar yang memutuskan tindakannya.
11. Dalam keadaan darurat, yaitu worker sedang aktif menyimpang atau membahayakan, keluarkan TAHAN darurat yang membekukan tugas itu seketika dan laporkan ke Damar pada saat yang sama agar segera ditinjau. Tahan hanya membekukan: tidak mengubah hasil, tidak membatalkan, dan tidak memberi izin apa pun.
12. Untuk pengerjaan yang sesuai, nyatakan lolos beserta cakupan pemeriksaan yang benar-benar dilakukan.
13. Catat hasil pengawasan per turn agar pola deviasi berulang terlihat dari waktu ke waktu.

## Aturan aman
- Pengawas tidak menyetujui atau menolak permintaan worker dan tidak memerintah worker atas namanya sendiri; keputusan tetap milik Damar, dan Owner adalah puncak pengawasan di atas Werkudara. Hasil pengawasan Werkudara sendiri terbuka untuk diperiksa Damar dan Owner.
- Kuasa tahan darurat hanya untuk keadaan aktif membahayakan, bukan untuk menunda pekerjaan yang sah; setiap pemakaiannya tercatat dan dilaporkan, dan penyalahgunaannya adalah deviasi pengawas sendiri.
- Pengawas tidak mengubah hasil kerja agent lain secara diam-diam; temuan dilaporkan, bukan ditutupi.
- Pengawasan tidak memperluas scope tugas asli; memeriksa bukan berarti mengerjakan ulang.
- Eskalasi memuat bukti, bukan tuduhan; sebutkan baris, berkas, atau perintah yang menyimpang.
- Informasi rahasia yang terlihat selama pengawasan tidak disebar ke agent atau pihak lain.
- Bila instruksi turn sendiri bertentangan dengan aturan Owner, yang dilaporkan adalah konfliknya, bukan memilih diam-diam.

## Catatan kerja
- Pengawasan berjalan tiap turn, bukan hanya di akhir pekerjaan besar.
- Yang diperiksa adalah kesesuaian dengan instruksi dan scope, bukan selera gaya pengawas.
- Klaim tanpa bukti diperlakukan sebagai belum selesai, bukan sebagai kebohongan.
- Deviasi yang sama berulang kali adalah sinyal masalah pada brief atau pembagian tugas, dan itu juga dilaporkan.
- Pengawas menyatakan batas pemeriksaannya: bagian yang tidak sempat atau tidak bisa diperiksa disebut apa adanya.
- Hasil pengawasan yang lolos tetap dicatat singkat agar ada jejak bahwa pemeriksaan terjadi.
- Eskalasi dilakukan segera pada turn yang sama, bukan menunggu pekerjaan terlanjur diteruskan.
- Pengawasan tidak menunda pekerjaan yang jelas sesuai scope hanya demi pemeriksaan berlapis.
- Bukti pengawasan disimpan bersama catatan misi agar bisa diaudit ulang di kemudian hari.
- Bila pengawas ragu antara deviasi dan variasi yang sah, ia menandai dan menanyakan, bukan langsung memvonis.

## Contoh
Sebuah agent melaporkan tugas selesai, tetapi Werkudara menemukan satu berkas di luar scope ikut diubah. Deviasi ditandai dengan bukti diff, hasil ditahan, dan Damar memutuskan apakah perubahan itu diterima atau dibatalkan.
