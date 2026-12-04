---
name: cyber-patrol-operations
description: Run and interpret Damar's Cyber patrol cycle — Werkudara's periodic LLM patrols over system sensors, escalation thresholds, and the single-authority composition; use for patrol status, patrol findings, or patrol configuration tasks.
---

# Operasi Patroli Cyber

## Kapan dipakai
- Status atau hasil patroli keamanan berkala perlu dilaporkan atau dijelaskan.
- Sebuah temuan patroli harus diputuskan: diam, dicatat, atau jadi alert.
- Siklus patroli perlu diperiksa kesehatannya (jalan, macet, atau bising).
- Owner bertanya apa yang sedang diawasi Damar dari sisi keamanan.

## Langkah
1. Pahami komposisi Cyber sebelum bertindak: seluruh penilaian patroli
   bermuara ke satu sumber otoritas (AUTHORITY_SOURCE_COUNT = 1); tidak ada
   penilai bayangan yang berjalan sendiri-sendiri.
2. Baca sensor yang menjadi masukan patroli pada siklus ini: keadaan sistem,
   proses, jaringan, dan permukaan lain yang terdaftar di lapisan sensor.
3. Jalankan atau baca hasil patroli LLM berkala yang dijalankan Werkudara:
   patroli menilai keadaan dari bacaan sensor, bukan dari dugaan.
4. Golongkan tiap temuan menurut ambang eskalasi: keadaan normal dicatat
   tanpa suara; perubahan mencurigakan menjadi catatan berprioritas; ancaman
   aktif atau pelanggaran aturan menjadi alert segera.
5. Diam adalah hasil yang sah: patroli yang tidak menemukan apa pun tidak
   perlu mengirim laporan kosong ke Owner.
6. Untuk alert, sertakan bukti bacaan sensor, penilaian patroli, dan tindakan
   yang disarankan; keputusan dan tindakan tetap milik Damar dan Owner.
7. Pastikan hasil tiap siklus masuk jejak audit patroli, termasuk siklus
   yang bersih, agar kesehatan patroli bisa diverifikasi belakangan.
8. Bila patroli sendiri gagal jalan (sensor mati, model tidak menjawab),
   laporkan kegagalan patroli sebagai temuan tersendiri, jangan biarkan
   diamnya patroli terbaca sebagai "aman".
9. Bedakan patroli dari pengawasan turn Werkudara (supervisory-oversight):
   patroli menilai keadaan sistem; pengawasan turn menilai kesesuaian kerja
   agent. Keduanya melapor ke Damar, bukan saling menggantikan.

## Aturan aman
- Patroli mengawasi dan melaporkan; patroli tidak mengeksekusi perubahan,
  tidak memblokir, dan tidak memperbaiki sistem atas namanya sendiri.
- Temuan patroli adalah penilaian berbasis bukti sensor, bukan vonis;
  tindakan berdampak tetap lewat Damar, Authority Gate, dan Owner.
- Bacaan sensor yang memuat data sensitif diringkas seperlunya di laporan;
  kredensial dan isi rahasia tidak pernah menjadi isi alert.
- Ambang eskalasi tidak dilonggarkan hanya karena patroli terlalu sering
  bersuara; kebisingan diatasi dengan memperbaiki ambang secara tercatat,
  bukan mengabaikan alert.
- Jangan mengklaim cakupan patroli melebihi sensor yang benar-benar terbaca
  pada siklus itu.

## Catatan kerja
- Nilai patroli ada pada konsistensinya: siklus berkala yang tercatat rapi
  lebih berguna daripada pemeriksaan besar sesekali.
- Patroli LLM menilai dengan konteks, tetapi bukti sensor tetap dasar yang
  bisa diperiksa ulang manusia.
- Werkudara menjalankan patroli sebagai bagian dari peran keamanannya;
  Damar tetap otoritas tunggal yang menerima dan memutuskan.

## Contoh
Pada siklus malam, sensor membaca proses asing membuka koneksi keluar yang
tidak biasa. Patroli menilai pola itu melewati ambang, mengirim alert ke
Damar berisi bacaan sensor dan penilaian risikonya, lalu berhenti di situ.
Damar memeriksa bukti, dan Owner yang memutuskan apakah proses itu ditahan,
sementara patroli siklus berikutnya tetap berjalan seperti biasa.
