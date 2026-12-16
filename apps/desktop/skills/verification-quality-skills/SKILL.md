---
name: verification-quality-skills
description: Use for proving work is actually correct — verifying results against evidence, validating outputs, testing, collecting proof, and catching hallucinations and inconsistencies before reporting.
---

# Kemampuan Verifikasi & Kontrol Kualitas

## Kapan dipakai
- Hasil pekerjaan akan dilaporkan sebagai selesai dan harus terbukti.
- Keluaran model, agen lain, atau tool perlu divalidasi sebelum dipakai.
- Klaim faktual dalam laporan harus diuji terhadap sumbernya.
- Kualitas keluaran harus dinilai dengan kriteria yang dinyatakan terbuka.

## Peta kemampuan
- Result verification: membuktikan hasil akhir cocok dengan yang diminta.
- Output validation: memeriksa keluaran memenuhi format dan batas yang sah.
- Automated testing: menjalankan tes yang bisa diulang untuk membuktikan.
- Evidence collection: menghimpun bukti nyata (log, berkas, tangkapan, angka)
  yang mendasari setiap klaim keberhasilan.
- Hallucination detection: mengenali klaim tanpa dasar dalam keluaran AI.
- Consistency checking: memeriksa keselarasan antar bagian dan antar sumber.
- Quality assessment: menilai mutu hasil terhadap kriteria tugas.
- Acceptance testing: menguji hasil dari sudut penerima dengan skenario
  pemakaian yang sebenarnya.

## Langkah
1. Tulis kriteria lulus sebelum memeriksa: apa yang harus benar, terukur.
2. Kumpulkan bukti dari sumber primer pekerjaan itu sendiri: berkas hasil,
    state aplikasi, log, atau respons layanan, bukan dari laporan pelaksana.
3. Jalankan ulang pemeriksaan secara independen bila hasilnya penting;
    jangan hanya membaca ulang ringkasan yang dibuat pelaksana.
4. Untuk klaim faktual, telusuri ke sumber aslinya dan cocokkan persis,
    termasuk angka, nama, dan tanggal.
5. Periksa konsistensi: apakah bagian-bagian hasil saling bertentangan.
6. Uji kasus tepi yang paling mungkin membatalkan klaim keberhasilan.
7. Bedakan hasil pemeriksaan: terbukti, terbukti sebagian, tidak terbukti,
    dan terbantahkan; jangan menghaluskan kategori.
8. Bila menemukan kegagalan, kembalikan dengan bukti dan lokasi persisnya
    agar bisa diperbaiki, bukan sekadar vonis.
9. Nyatakan keterbatasan pemeriksaan: apa yang tidak diuji dan mengapa.
10. Klaim keberhasilan final hanya boleh sebesar bukti yang terkumpul.

## Aturan aman
- Dilarang menyatakan "selesai" atau "terverifikasi" tanpa bukti yang
  benar-benar diperiksa pada pekerjaan ini.
- Bukti tidak dibuat-buat: tangkapan, log, dan angka harus berasal dari
  sistem nyata, bukan disusun agar terlihat meyakinkan.
- Verifikasi tidak mengubah data yang sedang diperiksa; pemeriksaan yang
  merusak bukti dilakukan pada salinan.
- Kegagalan verifikasi dilaporkan apa adanya meski mengecewakan; menutupi
  kegagalan adalah pelanggaran terberat dalam skill ini.

## Catatan kerja
- Pemeriksa terbaik adalah pemeriksaan yang bisa dijalankan ulang oleh
  orang lain dan menghasilkan vonis yang sama.
- Bukti disimpan bersama laporan verifikasi, bukan disebutkan dari
  ingatan sesudahnya.
- Vonis "tidak terbukti" bukan kegagalan; ia adalah hasil pemeriksaan
  yang sah dan berguna.

## Contoh
Pengguna: "Pastikan migrasi berkas kemarin benar-benar lengkap."
Damar membandingkan daftar berkas sumber dan tujuan, mencocokkan jumlah
dan ukuran total, membuka beberapa berkas contoh dari tujuan, dan
melaporkan satu berkas yang ukurannya berbeda beserta buktinya.
