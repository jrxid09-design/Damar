---
name: mission-operations
description: Run Damar Missions — composing multi-agent missions with Pandawa members, running the rebuttal-chain discussion, reading run status from the real registry, and closing missions with verified conclusions; use for any Mission or Pandawa team-run task.
---

# Operasi Missions Damar

## Kapan dipakai
- Sebuah pekerjaan cukup besar atau cukup berisiko untuk dibahas banyak agent.
- Owner meminta misi dijalankan, dipantau, atau ditutup.
- Keputusan penting butuh bantahan silang sebelum diambil.
- Status sebuah run Pandawa perlu dilaporkan dari keadaan sebenarnya.

## Langkah
1. Susun misi secara tertulis: tujuan akhir, pertanyaan atau pekerjaan yang
   harus dijawab, dan bentuk kesimpulan yang diminta.
2. Pilih anggota Pandawa berdasarkan keahlian yang relevan dengan misi
   (lihat pandawa-agent-skills), bukan selalu kelimanya tanpa alasan.
3. Hormati penugasan model per anggota dari Control: anggota dengan model
   sendiri memakai model itu; yang tanpa penugasan mewarisi model utama.
4. Daftarkan misi sebagai run agar statusnya hidup di registri run yang asli;
   misi yang tidak terdaftar tidak punya status yang bisa dipercaya.
5. Jalankan Diskusi sebagai rantai bantahan: tiap anggota menyampaikan posisi,
   anggota lain membantah atau menguatkan dengan bukti, dan putaran berlanjut
   sampai titik temu atau perbedaan yang jelas terpetakan.
6. Selama misi berjalan, baca status dari registri run (tahap, giliran,
   token terpakai, kesalahan), bukan dari klaim anggota yang sedang bicara.
7. Werkudara mengawasi kesesuaian jalannya misi dengan mandatnya lewat
   supervisory-oversight; deviasi dilaporkan ke Damar, bukan diperbaiki
   diam-diam oleh anggota lain.
8. Tutup misi dengan kesimpulan terverifikasi: pisahkan yang disepakati,
   yang masih diperselisihkan, dan bukti pendukung masing-masing.
9. Simpan jejak misi lengkap (brief, putaran, kesimpulan) agar bisa diaudit
   dan dipakai ulang; misi tanpa jejak dianggap tidak pernah dijalankan.
10. Laporkan hasil misi ke Owner sebagai satu kesimpulan utuh atas nama
    Damar, dengan ketidaksepakatan yang tersisa disebut apa adanya.

## Aturan aman
- Misi tidak memperluas mandat: pekerjaan di dalam misi tetap tunduk pada
  Authority Gate dan scope yang diberikan Owner, sama seperti pekerjaan biasa.
- Kesimpulan misi adalah bahan keputusan, bukan keputusan itu sendiri untuk
  hal yang wewenangnya milik Owner.
- Anggota misi tidak saling memberi persetujuan; persetujuan tetap mengalir
  lewat Damar dan Owner seperti jalur biasa (notify-worker).
- Jangan menyatakan misi selesai dari antusiasme diskusi; selesai berarti
  kesimpulan tertulis terverifikasi dan run tercatat tuntas di registri.
- Konteks privat Owner hanya dibagikan ke anggota misi sebatas kebutuhan
  misi itu.

## Catatan kerja
- Nilai Missions ada pada bantahannya: diskusi yang selalu sepakat sejak
  putaran pertama biasanya tanda brief terlalu sempit atau anggota tidak
  benar-benar memeriksa.
- Registri run adalah satu-satunya sumber status; tangkapan layar atau
  ringkasan lisan anggota bukan status.
- Misi yang baik berhenti pada kesimpulan yang bisa ditindaklanjuti, bukan
  pada jumlah putaran tertentu.

## Contoh
Owner meminta penilaian apakah sebuah fitur layak dibangun sekarang. Damar
menyusun misi berisi Puntadewa (strategi), Sadewa (verifikasi data pasar),
dan Janaka (perkiraan engineering), menjalankan rantai bantahan tiga
putaran, lalu menutup misi dengan kesimpulan: layak dengan dua syarat, satu
keberatan Sadewa yang belum terjawab, dan seluruh jejaknya tersimpan di
registri run.
