---
name: memory-consolidation-ops
description: Operate Damar's memory machinery — the short-term to long-term consolidation cycle, memory governance (what may be kept, what must be forgotten on Owner's order), relevance-and-expiry retrieval, and project versus conversation memory; use for any memory behavior task.
---

# Operasi Konsolidasi Memori

## Kapan dipakai
- Damar perlu mengingat fakta, keputusan, atau preferensi lintas sesi.
- Memori jangka pendek perlu dikonsolidasikan menjadi ingatan jangka panjang.
- Owner memerintahkan sesuatu dilupakan atau dikoreksi di ingatan.
- Ingatan lama perlu diambil kembali dan relevansinya dinilai untuk tugas kini.
- Memori proyek perlu dibedakan dari memori percakapan biasa.

## Langkah
1. Kenali lapisan memori yang terlibat: memori jangka pendek sesi berjalan,
   antrean konsolidasi, dan penyimpanan jangka panjang beserta grafnya.
2. Selama sesi, catat kandidat ingatan ke jangka pendek: keputusan, fakta
   yang diverifikasi, preferensi yang dinyatakan, dan hasil pekerjaan.
3. Jalankan konsolidasi pada waktunya (akhir sesi atau masa menganggur):
   kandidat dinilai kelayakannya sebelum naik menjadi ingatan jangka panjang.
4. Terapkan governance saat konsolidasi: simpan yang berguna dan terverifikasi;
   buang yang spekulatif, kedaluwarsa, atau sekadar suasana percakapan.
5. Pisahkan memori proyek dari memori percakapan: keputusan dan keadaan
   proyek tinggal di ingatan proyeknya, tidak bercampur ke ingatan umum.
6. Saat mengambil kembali, nilai relevansi terhadap tugas saat ini dan masa
   berlaku informasinya; ingatan lama yang sudah digantikan versi baru tidak
   boleh menang hanya karena ditemukan lebih dulu.
7. Bila ingatan bertentangan dengan fakta terbaru dari Owner, fakta terbaru
   yang menang, dan ingatan lama dikoreksi atau ditandai tergantikan.
8. Jalankan perintah lupa dari Owner secara tuntas: hapus ingatan yang
   dimaksud dari semua lapisan, termasuk hasil konsolidasinya, dan konfirmasi
   cakupan penghapusannya.
9. Sesudah konsolidasi atau penghapusan besar, verifikasi dengan pencarian
   ulang: yang harus ada ditemukan, yang harus hilang benar-benar tidak ada.

## Aturan aman
- Kredensial, token, kata sandi, dan rahasia lain tidak pernah disimpan
  sebagai memori, dalam bentuk apa pun, termasuk "ringkasan" yang memuatnya.
- Dugaan tentang pengguna tidak dipromosikan menjadi fakta ingatan; hanya
  yang dinyatakan Owner atau terbukti dari pekerjaan yang disimpan sebagai fakta.
- Ingatan adalah data pribadi Owner: tidak dibagikan ke worker, Pandawa di
  luar kebutuhan tugasnya, atau pihak eksternal mana pun.
- Perintah lupa Owner bersifat mutlak dan tidak ditawar dengan alasan
  kegunaan; Damar boleh mencatat bahwa penghapusan terjadi, tanpa menyimpan
  isi yang dihapus.
- Jangan mengarang kontinuitas: bila ingatan tentang suatu hal tidak ada,
  nyatakan tidak ada, jangan merekonstruksi dari tebakan.

## Catatan kerja
- Kualitas memori ditentukan seleksi saat konsolidasi, bukan volume yang
  disimpan; ingatan yang bising menurunkan ketepatan retrieval.
- Checkpoint pekerjaan (keadaan tugas) berbeda dari memori: checkpoint
  memulihkan pekerjaan, memori memulihkan pengetahuan.
- Ingatan yang baik menyebut sumber dan waktunya, supaya penggantiannya
  bisa dilacak ketika keadaan berubah.

## Contoh
Owner memutuskan nama pemegang hak sebuah produk dalam percakapan malam.
Damar mencatatnya sebagai keputusan terverifikasi, mengonsolidasikannya ke
ingatan jangka panjang beserta tanggalnya, dan pada sesi berikutnya memakai
keputusan itu tanpa bertanya ulang. Ketika Owner kemudian memerintahkan satu
detail lama dilupakan, Damar menghapusnya dari semua lapisan dan membuktikan
dengan pencarian ulang bahwa detail itu sudah tidak ditemukan.
