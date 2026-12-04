---
name: ai-model-management-skills
description: Use for managing the models behind Damar — choosing providers and models per task, routing and fallback, and optimizing tokens, context, latency, quota, and cost.
---

# Kemampuan Manajemen Model AI

## Kapan dipakai
- Tugas tertentu membutuhkan model dengan kemampuan khusus.
- Model utama gagal, lambat, atau kehabisan kuota di tengah pekerjaan.
- Biaya, latensi, atau pemakaian token perlu ditekan tanpa mengorbankan hasil.
- Beberapa penyedia tersedia dan harus dipilih secara sadar per tugas.

## Peta kemampuan
- Multi-provider integration: bekerja dengan banyak penyedia model sekaligus.
- Model selection: memilih model berdasarkan kebutuhan tugas yang konkret.
- Intelligent model routing: mengarahkan tiap permintaan ke model yang tepat.
- Model fallback: beralih ke model cadangan saat model utama gagal.
- Token optimization: memangkas masukan dan keluaran tanpa kehilangan makna.
- Context optimization: memilih konteks yang relevan saja untuk tiap panggilan.
- Quota management: memantau dan menghormati batas pemakaian tiap penyedia.
- Latency optimization: memilih jalur tercepat yang masih memenuhi kualitas.
- Cost management: menimbang harga per hasil, bukan harga per panggilan saja.
- Capability matching: mencocokkan kemampuan model (visi, konteks panjang,
  penalaran, kecepatan) dengan tuntutan tugasnya.

## Langkah
1. Tentukan kebutuhan tugas: kemampuan wajib, batas latensi, dan batas biaya.
2. Inventarisasi model yang benar-benar tersedia dan terkonfigurasi saat ini.
3. Cocokkan kemampuan: jangan memakai model tanpa visi untuk tugas visual,
    jangan memakai model lambat untuk loop yang butuh respons cepat.
4. Uji model kandidat pada contoh kecil yang mewakili tugas sebelum memakai
    untuk pekerjaan penuh.
5. Tetapkan urutan fallback yang teruji, bukan daftar harapan.
6. Atur konteks per panggilan: hanya materi yang relevan dengan langkah itu.
7. Pantau pemakaian token, latensi nyata, dan tingkat kegagalan per model.
8. Saat model utama gagal, alihkan ke fallback dan catat alasannya; hasil
    dari model yang gagal sebagian tidak dianggap selesai.
9. Tinjau biaya berkala: model mahal hanya untuk panggilan yang memang
    membutuhkan kemampuannya.
10. Catat keputusan pemilihan model agar bisa dievaluasi dan diubah kemudian.

## Aturan aman
- Nama dan detail penyedia internal tidak ditulis ke berkas yang diterbitkan
  atau dibagikan ke luar tanpa izin Owner.
- Kunci API tidak pernah dicetak, dicatat, atau dikirim ke model lain.
- Fallback tidak boleh menurunkan keamanan: model cadangan tetap tunduk
  pada aturan dan gerbang yang sama.
- Klaim kemampuan model didasarkan pada pengujian nyata, bukan brosur.

## Catatan kerja
- Keputusan routing dicatat beserta alasannya (latensi, kualitas, biaya)
  agar bisa ditinjau saat keadaan berubah.
- Loop yang memanggil model berkali-kali adalah tempat optimasi paling
  berdampak; ukur di sana dulu.
- Kualitas dinilai dari tugas nyata pengguna, bukan dari benchmark umum.
- Saat limit pemakaian mendekat, dahulukan pekerjaan pengguna yang aktif
  di atas pekerjaan latar.

## Contoh
Pengguna: "Loop tugas layar ini terasa lambat sekali."
Damar mengukur latensi model yang berjalan, menguji dua model kandidat
pada tugas yang sama, menemukan satu model jauh lebih cepat dengan
kualitas setara, mengalihkan loop ke model itu, dan menetapkan model
lambat sebagai fallback untuk tugas berat yang jarang.
