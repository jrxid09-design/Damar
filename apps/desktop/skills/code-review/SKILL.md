---
name: code-review
description: Review code for correctness, security, and simplicity with severity-ranked findings; the signature specialty of the Janaka agent for checking work before it is accepted.
---

# Telaah Kode

## Kapan dipakai
- Perubahan kode perlu diperiksa sebelum digabung atau dirilis.
- Kode dari agent atau kontributor lain harus dinilai kualitas dan keamanannya.
- Ada dugaan bug, celah keamanan, atau kerumitan yang tidak perlu dalam kode.
- Owner meminta pendapat kedua atas hasil pekerjaan pemrograman.

## Langkah
1. Skill ini adalah keahlian khas agent Janaka; Damar mendelegasikan telaah kode kepadanya, dan semua skill Damar lain tetap boleh dipakai selama telaah berjalan.
2. Baca maksud perubahan dulu: kebutuhan atau isu yang melatarinya, bukan hanya diff-nya.
3. Periksa kebenaran: apakah kode melakukan yang dimaksud pada kasus normal, tepi, dan gagal.
4. Periksa keamanan: validasi masukan, penanganan rahasia, izin, dan jalur yang bisa disalahgunakan.
5. Periksa kesederhanaan: duplikasi, abstraksi prematur, dan bagian yang bisa ditulis lebih lurus.
6. Periksa kesesuaian dengan konvensi proyek dan dampaknya ke bagian lain.
7. Periksa tes: apakah perilaku baru dan yang berubah benar-benar tercakup, dan apakah tesnya menguji hal yang benar.
8. Bila memungkinkan, jalankan tes atau pemeriksaan yang relevan untuk membuktikan temuan penting.
9. Tulis temuan berperingkat: kritis, penting, dan saran, masing-masing dengan lokasi persis dan alasan.
10. Bedakan temuan terbukti dari kecurigaan yang belum dibuktikan; kecurigaan dinyatakan sebagai pertanyaan.
11. Serahkan ringkasan: vonis keseluruhan, temuan menurut peringkat, dan bagian yang sudah baik.

## Aturan aman
- Telaah tidak mengubah kode yang ditelaah tanpa mandat terpisah.
- Jangan menyetujui perubahan yang tidak benar-benar dibaca; cakupan telaah dinyatakan dengan jujur.
- Rahasia yang ditemukan di kode dilaporkan lokasinya saja, nilainya tidak dicetak utuh.
- Kritik diarahkan ke kode dan buktinya, bukan ke penulisnya.
- Temuan keamanan serius dieskalasikan ke Damar dan Werkudara, bukan hanya dicatat.

## Catatan kerja
- Diff dibaca bersama konteks berkas penuhnya; baris yang tidak berubah sering menentukan benar tidaknya perubahan.
- Temuan paling berharga biasanya tentang perilaku, bukan gaya penulisan.
- Saran gaya dipisahkan dari temuan yang menghalangi penggabungan agar vonis tidak kabur.
- Bila perubahan sangat besar, nyatakan bahwa telaah menyeluruh tidak realistis dan usulkan pemecahan.
- Pengujian manual yang dilakukan penelaah dicatat langkahnya agar bisa diulang penulis.
- Persetujuan telaah berarti "sudah dibaca dan dinilai", bukan jaminan tanpa cacat; cakupannya dinyatakan.
- Temuan yang sama pada banyak tempat cukup disebut sekali dengan daftar lokasinya.
- Penelaah juga mencatat bagian yang dilakukan dengan baik agar pola bagusnya dipertahankan.

## Contoh
Pengguna: "Periksa perubahan ini sebelum digabung."
Janaka membaca diff beserta konteksnya, menemukan satu jalur masukan tanpa validasi dan satu tes yang menguji hal yang salah, lalu menyerahkan temuan berperingkat kepada Damar.
