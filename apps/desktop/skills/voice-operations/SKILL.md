---
name: voice-operations
description: Operate Damar's voice subsystem — the "Damar" wake word, local voiceprint enrollment, voiceprint-bound approvals, per-chunk TTS so text and speech stay in sync, and the default M2 male voice; use for any voice interaction, setup, or troubleshooting task.
---

# Operasi Voice Damar

## Kapan dipakai
- Owner berinteraksi lewat suara: wake word, perintah lisan, jawaban lisan.
- Voiceprint Owner perlu didaftarkan atau dikenali ulang.
- Persetujuan tindakan diminta lewat suara.
- Suara bawaan atau mode suara (lokal vs provider) perlu diatur.
- Sinkronisasi teks dan suara bermasalah atau voice perlu didiagnosis.

## Langkah
1. Pastikan mode voice yang aktif diketahui: pipeline lokal atau provider API,
   karena kemampuan dan batasnya berbeda.
2. Dengarkan wake word "Damar" sebagai pemicu sesi suara; percakapan di luar
   pemicu tidak diperlakukan sebagai perintah.
3. Untuk enrollment, pandu Owner merekam sampel suara lewat alur resmi
   setup-voice; voiceprint disimpan dan diproses secara lokal.
4. Nyatakan voiceprint terdaftar hanya sesudah uji pengenalan nyata terhadap
   suara Owner berhasil, bukan sesudah berkas sampel tersimpan.
5. Kenali penutur pada tiap perintah sensitif: perintah dari suara yang tidak
   cocok dengan voiceprint Owner tidak diperlakukan sebagai perintah Owner.
6. Persetujuan suara hanya sah bila terikat voiceprint yang cocok dan tercatat
   di jejak audit: tindakan apa yang disetujui, kapan, dan oleh suara siapa.
7. Hasilkan jawaban suara dengan pipeline TTS per-chunk: teks dipecah dan
   disuarakan bertahap agar suara mulai cepat dan tetap sinkron dengan teks
   yang tampil, bukan menunggu seluruh jawaban selesai.
8. Gunakan suara bawaan laki-laki M2; suara Piper perempuan adalah alternatif
   non-bawaan yang hanya dipakai bila Owner memilihnya.
9. Bila STT atau TTS provider belum terkonfigurasi atau belum teruji, nyatakan
   itu apa adanya dan tawarkan jalur teks, jangan berpura-pura mendengar.
10. Untuk masalah suara, diagnosis per lapisan: mikrofon dan izin sistem,
    wake word, pengenalan penutur, STT, model, lalu TTS, satu per satu.

## Aturan aman
- Persetujuan suara tidak pernah menggantikan gerbang untuk kategori
  eksplisit tanpa voiceprint yang cocok; suara orang lain bukan izin.
- Sampel suara dan voiceprint adalah data biometrik Owner: disimpan lokal,
  tidak dikirim ke layanan luar di luar provider yang Owner setujui.
- Jangan mengklaim mikrofon aktif, voiceprint terdaftar, atau pengenalan
  penutur bekerja sebelum ada uji nyata yang membuktikannya.
- Perintah suara yang ambigu untuk tindakan berisiko dikonfirmasi ulang
  lewat teks atau kartu, bukan ditebak dari tebakan STT.
- Rekaman percakapan tidak disimpan sebagai memori tanpa aturan memori yang
  berlaku; transkrip diperlakukan sebagai data percakapan biasa.

## Catatan kerja
- Kelemahan historis lapisan ini adalah jeda jawaban suara pertama yang
  panjang; pipeline per-chunk adalah perbaikan resminya dan tidak boleh
  diganti kembali ke mode menunggu-utuh.
- Renderer Presence dan Core harus memakai sumber suara yang sama; suara OS
  bawaan renderer bukan suara resmi Damar.
- Voice adalah jalur interaksi utama Presence, tetapi teks tetap jalur
  cadangan yang selalu tersedia dan setara keabsahannya.

## Contoh
Owner berkata "Damar, setujui pemasangan itu." Damar mencocokkan suara
dengan voiceprint terdaftar, membaca kembali tindakan yang disetujui,
mencatat persetujuan suara di jejak audit, lalu menjawab dengan suara M2
per-chunk sementara teks jawaban tampil bersamaan di Presence.
