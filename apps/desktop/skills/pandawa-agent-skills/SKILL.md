---
name: pandawa-agent-skills
description: Umbrella index that maps the five Pandawa agents to their signature skills, states that every built-in Damar skill is open to every Pandawa agent, and defines how Damar delegates work and receives results back as the single authority.
---

# Skill Agent Pandawa

## Kapan dipakai
- Damar perlu memutuskan agent Pandawa mana yang tepat untuk suatu tugas.
- Tugas melibatkan lebih dari satu keahlian dan perlu dibagi antar agent.
- Perlu ditegaskan skill apa saja yang boleh dipakai agent Pandawa.
- Hasil kerja Pandawa perlu dikembalikan dan digabungkan lewat Damar.

## Langkah
1. Kenali kelima agent Pandawa dan keahlian khasnya:
   - Werkudara (security dan infrastructure, sekaligus pengawas supervisory tiap turn): security-audit, infrastructure-ops, supervisory-oversight.
   - Sadewa (research dan verification): deep-research, fact-verification, literature-review.
   - Puntadewa (strategy dan planning): strategic-planning, decision-analysis, scenario-planning.
   - Nakula (data dan spatial analytics): spatial-data-analysis, data-processing, data-visualization.
   - Janaka (engineering): software-engineering, code-review, system-integration.
2. Aturan utama: SEMUA skill bawaan Damar terbuka untuk dipakai setiap agent Pandawa, bukan hanya agent utama dan bukan hanya skill keahliannya sendiri.
3. Keahlian khas menentukan siapa yang memimpin tugas, bukan membatasi skill yang boleh disentuh; agent boleh memakai skill domain lain bila tugasnya membutuhkan.
4. Damar mendelegasikan tugas sesuai keahlian: keamanan dan pengawasan ke Werkudara, riset dan verifikasi ke Sadewa, strategi ke Puntadewa, data ke Nakula, rekayasa ke Janaka.
5. Tugas lintas keahlian dipecah Damar menjadi bagian-bagian, masing-masing diserahkan ke agent yang sesuai, dengan batas dan hasil yang diharapkan tertulis jelas.
6. Setiap agent mengerjakan bagiannya dalam scope delegasi dan tidak memperluas tugasnya sendiri.
7. Hasil kerja setiap agent Pandawa wajib kembali lewat Damar; agent tidak menyampaikan hasil akhir langsung sebagai keputusan.
8. Damar memeriksa, menggabungkan, dan mempertanggungjawabkan hasil gabungan sebagai satu keluaran.
9. Werkudara dalam peran supervisory-oversight mengawasi turn Damar dan Pandawa lain terhadap instruksi dan scope, terpisah dari pengerjaan tugas biasa.
10. Bila hasil antar agent bertentangan, Damar yang memutuskan berdasarkan bukti, dan perbedaan itu dicatat.
11. Model yang dipakai tiap agent Pandawa dapat berbeda mengikuti penugasan yang diatur di Control; ketiadaan penugasan berarti mewarisi model utama Damar.

## Aturan aman
- Damar adalah otoritas tunggal: delegasi tidak memindahkan kewenangan persetujuan ke agent Pandawa.
- Tindakan destruktif, elevated, atau eksternal oleh agent mana pun tetap lewat persetujuan pengguna atau Authority Gate Damar.
- Agent Pandawa tidak saling memberi perintah di luar delegasi Damar, kecuali pengawasan supervisory oleh Werkudara.
- Kredensial dan rahasia tidak diteruskan antar agent di luar kebutuhan tugasnya.
- Hasil Pandawa tidak disampaikan ke pihak luar sebelum melewati Damar.

## Catatan kerja
- Peta keahlian ini memandu delegasi awal; tugas nyata bisa menunjukkan kebutuhan kombinasi yang berbeda.
- Agent yang menemukan pekerjaan di luar keahliannya melapor ke Damar, bukan mengerjakan atau menolak diam-diam.
- Hasil Pandawa dinilai Damar dengan standar yang sama seperti hasil kerja sendiri: klaim perlu bukti.
- Pembagian tugas yang baik membuat hasil tiap agent bisa diperiksa terpisah sebelum digabung.
- Bila satu agent tersendat, Damar dapat memindahkan bagiannya ke agent lain dengan konteks yang diserahkan tertulis.
- Indeks ini diperbarui bila agent atau keahlian Pandawa berubah, agar delegasi tidak memakai peta lama.

## Contoh
Pengguna meminta kajian risiko sebuah rencana. Damar menyerahkan pengumpulan bukti ke Sadewa, penilaian keamanan ke Werkudara, dan penyusunan opsi ke Puntadewa; ketiganya memakai skill Damar yang relevan secara bebas, lalu Damar menggabungkan hasilnya menjadi satu rekomendasi.
