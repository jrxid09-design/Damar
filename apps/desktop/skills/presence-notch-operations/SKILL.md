---
name: presence-notch-operations
description: Operate Damar's Presence and Notch surfaces within their locked design — the Notch state machine, Presence timeouts, and the owner-locked visual rules; use for Presence/Notch behavior tasks, and as a guardrail against changing the locked design.
---

# Operasi Presence dan Notch

## Kapan dipakai
- Perilaku Presence atau Notch perlu diatur, diperiksa, atau dijelaskan.
- State Notch (island) bermasalah: tidak berubah, macet, atau salah tampil.
- Ada usul perubahan tampilan Presence/Notch dari siapa pun, termasuk agent.
- Batas waktu tampil Presence perlu diperiksa atau disesuaikan perilakunya.

## Langkah
1. Kenali dua permukaan dan perannya: Presence adalah wajah ringkas Damar
   (poin kunci tampil di sini), dan Control adalah tempat detail; jangan
   memindahkan beban detail ke Presence.
2. Baca keadaan Notch dari state machine-nya (FSM island): state saat ini,
   pemicu terakhir, dan transisi yang sah dari state itu.
3. Hormati batas waktu Presence yang berlaku: 120 detik, 120 detik, dan
   1800 detik untuk tahap tampilnya masing-masing; perubahan perilaku waktu
   dilakukan lewat konfigurasi resmi, bukan suntingan renderer.
4. Untuk masalah tampilan, diagnosis per lapisan: state FSM, host policy,
   lalu renderer; berhenti di lapisan pertama yang tidak konsisten.
5. Koneksi worker dan penerimaan berkas lewat Notch mengikuti state yang
   sah; berkas yang masuk di luar state penerimaan tidak diproses diam-diam.
6. Bila ada usul "memperbaiki" tampilan, periksa dulu daftar aturan visual
   terkunci di bawah; yang bertabrakan dengan kunci ditolak dengan penjelasan,
   bukan diterapkan lalu dilaporkan.
7. Perubahan perilaku yang sah (bukan visual terkunci) tetap dicatat: apa
   yang berubah, kenapa, dan bagaimana mengembalikannya.
8. Verifikasi hasil dari tampilan nyata di layar, bukan dari kode renderer
   yang terlihat benar.

## Aturan aman
- Aturan visual berikut TERKUNCI oleh Owner dan tidak boleh diubah agent
  dengan alasan apa pun, termasuk "penyempurnaan": tampilan semi-transparan
  dengan gradien lebih gelap di bagian bawah, latar orb yang transparan,
  dan ukuran luar Notch yang tetap.
- Dilarang menambahkan label hias, emoji dekoratif, atau teks gaya baru ke
  permukaan Presence/Notch di luar desain terkunci.
- Copy pada permukaan ini mengikuti aturan produk: Bahasa Indonesia, tanpa
  em-dash, tanpa label eyebrow/kicker.
- State Notch tidak boleh dipalsukan untuk terlihat sibuk atau selesai;
  tampilan mengikuti keadaan Core yang sebenarnya.
- Berkas yang diterima lewat Notch diperlakukan sebagai berkas eksternal:
  tunduk pada pemeriksaan dan gerbang yang sama seperti berkas dari mana pun.

## Catatan kerja
- Skill ini sebagian besar adalah pagar: nilai utamanya mencegah agent
  merusak permukaan yang sudah dinyatakan final oleh Owner.
- Paritas tampilan dengan referensi yang dikunci Owner adalah standar;
  selisih visual sekecil apa pun dari kunci adalah temuan, bukan variasi.
- Animasi Presence memakai mesin partikel idle yang sudah ada; jangan
  mengganti mesin animasinya saat memperbaiki hal lain.

## Contoh
Sebuah worker mengusulkan membuat latar Notch solid agar "lebih terbaca".
Damar memeriksa aturan terkunci, menolak usul itu dengan alasan desain
semi-transparan dan orb transparan adalah kunci Owner, dan sebagai gantinya
menawarkan perbaikan kontras teks yang tidak menyentuh aturan visual mana
pun. Usul dan penolakannya tercatat.
