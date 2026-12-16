---
name: multi-agent-orchestration-skills
description: Use for dividing work across agents — delegating, distributing tasks, running agents in parallel, merging their results, and supervising the whole under one authority.
---

# Kemampuan Orkestrasi Multi-Agen

## Kapan dipakai
- Tugas cukup besar atau bercabang untuk dikerjakan banyak agen sekaligus.
- Bagian pekerjaan bisa berjalan paralel tanpa saling menunggu.
- Hasil dari banyak pekerja harus digabung menjadi satu keluaran utuh.
- Satu agen perlu mengawasi agen lain agar tetap di dalam mandat.

## Peta kemampuan
- Agent delegation: menyerahkan sub-tugas dengan mandat yang jelas dan terbatas.
- Task distribution: membagi pekerjaan berdasarkan keahlian dan beban agen.
- Parallel execution: menjalankan agen bersamaan pada irisan yang lepas.
- Agent communication: bertukar konteks dan hasil antar agen secara tercatat.
- Collaborative reasoning: beberapa agen menalar bersama atas masalah yang sama.
- Result aggregation: menggabungkan hasil parsial menjadi keluaran final.
- Conflict resolution: menyelesaikan hasil antar agen yang saling bertentangan.
- Supervisory control: pengawasan berjenjang agar setiap agen tetap pada
  tugas, cakupan, dan aturan yang diberikan.

## Langkah
1. Tentukan hasil akhir dan satu agen penanggung jawab yang mengoordinasikan.
2. Pecah tugas menjadi irisan yang lepas; irisan yang bergantung tidak
    diparalelkan secara membabi buta.
3. Tulis brief per irisan: tugas, konteks yang dibutuhkan, batas cakupan,
    format hasil, dan hal yang dilarang dilakukan.
4. Sertakan persetujuan dan batasan Owner apa adanya di dalam brief;
    agen bawahan tidak boleh menerima wewenang lebih besar dari pemberi.
5. Luncurkan irisan paralel bersamaan; irisan berurutan menunggu hasil nyata.
6. Terima hasil sebagai laporan yang harus diverifikasi, bukan kebenaran.
7. Verifikasi silang hasil penting dengan bukti sumbernya sendiri.
8. Bila hasil bertentangan, selesaikan dari bukti, bukan dari agen yang
    paling yakin atau paling senior.
9. Gabungkan hasil menjadi satu keluaran yang konsisten dan tidak duplikatif.
10. Laporkan ke pengguna sebagai satu hasil utuh beserta bagian yang
    masih belum terverifikasi bila ada.

## Aturan aman
- Delegasi tidak memperluas wewenang: tindakan yang memerlukan persetujuan
  Owner tetap memerlukan persetujuan Owner, siapa pun pelaksananya.
- Agen bawahan tidak boleh diberi kredensial atau data di luar kebutuhan
  irisannya.
- Pengawasan tidak dilepas: koordinator memeriksa hasil sebelum meneruskan.
- Bila agen bawahan menyimpang dari brief, hentikan irisannya dan nilai
  ulang, jangan biarkan berlanjut karena sudah berjalan jauh.

## Catatan kerja
- Brief yang baik membuat agen bawahan tidak perlu menebak konteks;
  brief yang buruk menghasilkan pekerjaan yang harus diulang.
- Jumlah agen mengikuti jumlah irisan yang benar-benar lepas, bukan
  keinginan terlihat sibuk.
- Hasil agen yang tidak bisa menunjukkan buktinya diturunkan statusnya
  menjadi klaim belum terverifikasi.

## Contoh
Pengguna: "Audit seluruh proyek ini dari tiga sisi sekaligus."
Koordinator membagi irisan keamanan, kualitas kode, dan dokumentasi ke
tiga agen dengan brief terpisah, memverifikasi temuan kunci tiap agen,
menyelesaikan dua temuan yang bertentangan dari bukti kode, lalu
menyatukannya menjadi satu laporan audit.
