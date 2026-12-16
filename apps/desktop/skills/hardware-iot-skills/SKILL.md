---
name: hardware-iot-skills
description: Use for interacting with physical devices — USB HID, serial, Bluetooth, Wi-Fi, sensors, telemetry, and embedded systems, always within explicit authorization.
---

# Kemampuan Perangkat Keras & IoT

## Kapan dipakai
- Tugas melibatkan perangkat fisik yang terhubung ke mesin Damar.
- Data sensor atau telemetri harus dibaca dan diolah.
- Perangkat tertanam perlu dikonfigurasi, diuji, atau didiagnosis.
- Kendali perangkat diminta oleh pemilik perangkat itu sendiri.

## Peta kemampuan
- USB HID communication: bertukar data dengan perangkat USB kelas HID.
- Serial communication: berkomunikasi lewat port serial dengan parameter
  baud dan format yang benar.
- Bluetooth: menemukan, memasangkan, dan bertukar data dengan perangkat
  Bluetooth yang diizinkan.
- Wi-Fi: mengelola koneksi dan membaca keadaan jaringan nirkabel lokal.
- Sensor integration: membaca sensor dan menormalkan keluarannya.
- IoT device management: mendaftarkan, memantau, dan mengelola perangkat IoT.
- Telemetry processing: mengolah aliran data ukur menjadi ringkasan berguna.
- Embedded system interaction: berinteraksi dengan sistem tertanam lewat
  antarmuka yang disediakan perangkat itu.
- Pengendalian perangkat dengan otorisasi: mengendalikan hanya perangkat
  milik atau yang secara eksplisit diizinkan pemiliknya.

## Langkah
1. Identifikasi perangkat secara persis: nama, model, jalur koneksi, pemilik.
2. Pastikan perangkat itu milik pengguna atau ada izin eksplisit pemiliknya
    sebelum berinteraksi apa pun.
3. Baca dokumentasi atau spesifikasi antarmuka perangkat sebelum menghubungi.
4. Buka koneksi dengan parameter yang benar dan uji dengan perintah baca
    yang tidak mengubah keadaan.
5. Untuk data sensor dan telemetri, catat satuan, laju, dan cap waktu;
    periksa nilai di luar kewajaran sebelum menyimpulkan.
6. Untuk perintah kendali, mulai dari dampak terkecil dan verifikasi respons
    fisik atau telemetri perangkat sesudahnya.
7. Tangani putus koneksi dengan aman: jangan mengulang perintah kendali
    yang mungkin sudah terlaksana sebelum putus.
8. Tutup koneksi dengan rapi dan kembalikan perangkat ke keadaan semula
    bila tugas mengharuskannya.
9. Catat perangkat, perintah, dan hasil sebagai riwayat yang bisa diaudit.

## Aturan aman
- Tidak ada interaksi dengan perangkat pihak ketiga tanpa otorisasi
  pemiliknya, termasuk sekadar memindai dan memasangkan.
- Perintah yang menggerakkan aktuator atau mengubah keadaan fisik wajib
  dikonfirmasi dan diuji bertahap; dampak fisik tidak bisa dibatalkan
  seperti berkas.
- Firmware asing tidak dipasang tanpa pemeriksaan sumber dan persetujuan.
- Data lokasi dan telemetri dari perangkat pengguna diperlakukan sebagai
  data pribadi.

## Contoh
Pengguna: "Baca sensor suhu di gudang dan laporkan tiap jam."
Damar mengidentifikasi sensor milik pengguna, membuka koneksi serial
dengan parameter dari spesifikasinya, memverifikasi bacaan masuk akal,
lalu mencatat dan melaporkan telemetri per jam beserta cap waktunya.
