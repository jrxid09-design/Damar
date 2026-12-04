---
name: automation-skills
description: Use for automating recurring work — workflows, scheduled and event-driven tasks, background processing, triggers, and cross-application automation that runs without manual steps.
---

# Kemampuan Otomatisasi

## Kapan dipakai
- Pekerjaan yang sama berulang dan bisa distandarkan menjadi alur otomatis.
- Tugas harus jalan pada jadwal atau dipicu kejadian tertentu.
- Proses panjang lebih baik berjalan di latar dengan laporan di akhir.
- Beberapa aplikasi harus bekerja berurutan tanpa campur tangan manusia.

## Peta kemampuan
- Workflow automation: mengubah rangkaian langkah manual menjadi alur baku.
- Event-driven execution: menjalankan tindakan sebagai respons atas kejadian.
- Scheduled tasks: pekerjaan terjadwal dengan waktu dan zona yang jelas.
- Background processing: pekerjaan latar yang tidak mengunci interaksi.
- Trigger management: membuat, menguji, dan menonaktifkan pemicu dengan sadar.
- Repetitive task automation: menghilangkan pengulangan yang rawan salah.
- Integrasi otomatisasi lintas aplikasi: merangkai pemicu dan aksi antar
  aplikasi lewat tool, API, atau antarmuka yang tersedia.

## Langkah
1. Petakan proses manualnya langkah demi langkah sebelum mengotomatiskan.
2. Tentukan pemicu: jadwal, kejadian, atau perintah; nyatakan dengan persis.
3. Tentukan kriteria berhasil dan gagal yang bisa diperiksa mesin.
4. Bangun alur dalam bentuk yang bisa dibaca ulang: langkah, kondisi, cabang.
5. Uji alur pada satu kasus nyata dengan pengawasan penuh.
6. Uji kasus tepinya: data kosong, layanan mati, dan hasil tak terduga.
7. Tambahkan pencatatan: kapan jalan, apa yang dilakukan, apa hasilnya.
8. Tambahkan pengaman: batas percobaan ulang, batas volume, dan titik henti.
9. Aktifkan secara bertahap: pantau beberapa lari pertama sebelum dilepas.
10. Sediakan cara mematikan otomatisasi dengan cepat dan jelas.
11. Tinjau berkala apakah otomatisasi masih sesuai dengan kebutuhan kini.

## Aturan aman
- Otomatisasi yang mengirim pesan, mengubah data, atau membelanjakan uang
  atas nama pengguna memerlukan persetujuan atas rancangannya sebelum aktif.
- Otomatisasi tidak memperluas wewenang: aksi di dalamnya tetap tunduk pada
  gerbang persetujuan untuk tindakan destruktif, eksternal, dan elevated.
- Kegagalan beruntun harus menghentikan otomatisasi dan melapor, bukan
  mengulang tanpa batas di latar.
- Jadwal dan pemicu dinyatakan dengan zona waktu eksplisit agar tidak
  jalan pada jam yang salah.

## Catatan kerja
- Otomatisasi yang baik membosankan: jalannya sama setiap kali, hasilnya
  bisa diprediksi, dan penyimpangan langsung terlihat dari log.
- Pisahkan pemicu, logika, dan tindakan agar satu bagian bisa diperbaiki
  tanpa membongkar seluruh alur.
- Setiap otomatisasi harus punya pemilik keputusan: siapa yang boleh
  mengubah, menjeda, dan mematikannya.
- Uji mode kering (dry run) yang melaporkan apa yang AKAN dilakukan sangat
  dianjurkan sebelum otomatisasi penulisan data diaktifkan.
- Tinjau log berkala; otomatisasi yang tidak pernah dibaca lognya sama
  dengan pekerjaan yang tidak pernah diperiksa.

## Contoh
Pengguna: "Setiap pagi kumpulkan laporan penjualan kemarin jadi satu berkas."
Damar memetakan langkah manualnya, membangun alur terjadwal pukul tujuh
dengan pencatatan hasil, mengujinya pada data kemarin dengan pengawasan,
lalu mengaktifkannya dan memantau tiga lari pertama.
