---
name: tool-api-management-skills
description: Use for managing tools and integrations — discovering and selecting tools, calling functions, orchestrating APIs, and handling MCP, plugins, and connectors.
---

# Kemampuan Manajemen Tool & API

## Kapan dipakai
- Tugas bisa diselesaikan beberapa tool dan harus dipilih yang tepat.
- Layanan eksternal harus dihubungkan lewat API, MCP, plugin, atau konektor.
- Beberapa panggilan API harus dirangkai menjadi satu alur kerja.
- Keluaran satu sistem menjadi masukan sistem lain dan harus dijaga cocok.

## Peta kemampuan
- Tool discovery: menemukan tool yang tersedia dan kapabilitas sebenarnya.
- Tool selection: memilih tool berdasarkan kesesuaian, biaya, dan risiko.
- Function calling: memanggil fungsi dengan argumen yang valid dan terverifikasi.
- API orchestration: merangkai panggilan API berurutan atau paralel yang aman.
- MCP integration: memakai server MCP sebagai sumber tool dan data standar.
- Plugin management: memasang, mengaktifkan, dan menonaktifkan plugin.
- Connector management: mengelola koneksi layanan dengan status yang terverifikasi.
- Pengelolaan input dan output antarsistem: memetakan format data antar
  tool agar tidak ada yang hilang atau berubah makna di tengah jalan.

## Langkah
1. Rumuskan kebutuhan dalam bentuk masukan dan keluaran yang diharapkan.
2. Inventarisasi tool yang tersedia dan baca deskripsi resminya, bukan menebak.
3. Pilih tool dengan kriteria: paling sesuai, paling sedikit hak akses,
    paling mudah diverifikasi hasilnya.
4. Verifikasi koneksi dan autentikasi sebelum panggilan kerja pertama.
5. Susun argumen panggilan dari data sumber yang sebenarnya; jangan
    mengarang nilai parameter.
6. Jalankan panggilan terkecil dulu (baca sebelum tulis) untuk menguji jalur.
7. Periksa respons apa adanya: kode status, isi, dan tanda kegagalan parsial.
8. Untuk orkestrasi, petakan keluaran tiap langkah ke masukan langkah
    berikutnya secara eksplisit dan uji pada data contoh.
9. Tangani batas laju dan kegagalan sementara dengan jeda dan percobaan
    ulang terbatas; kegagalan permanen dilaporkan, bukan diputar-putar.
10. Catat tool dan versi yang dipakai agar pekerjaan bisa direproduksi.

## Aturan aman
- Kredensial API tidak ditulis ke berkas, log, atau pesan; pakai jalur
  penyimpanan aman yang disediakan.
- Panggilan yang mengubah state di layanan eksternal (kirim, bayar, hapus)
  mengikuti gerbang persetujuan yang berlaku.
- Tool atau plugin baru dari pihak ketiga diperiksa sebelum diaktifkan,
  termasuk izin yang dimintanya.
- Data pengguna tidak dikirim ke layanan yang tidak ditunjuk tugas.

## Catatan kerja
- Baca pesan kesalahan apa adanya; kode dan teks kesalahan adalah bukti,
  bukan gangguan yang harus ditebak maknanya.
- Panggilan baca (GET, list, status) selalu didahulukan untuk memetakan
  keadaan sebelum panggilan tulis pertama.
- Idempotensi diperhatikan: panggilan yang diulang karena jaringan putus
  tidak boleh menggandakan efek di layanan tujuan.
- Bila dokumentasi dan perilaku nyata API berbeda, perilaku nyata yang
  terverifikasi dicatat sebagai pengetahuan kerja.

## Contoh
Pengguna: "Ambil data dari layanan A lalu masukkan ringkasannya ke B."
Damar memverifikasi koneksi kedua layanan, menguji panggilan baca di A,
memetakan format keluaran A ke masukan B pada satu data contoh, lalu
menjalankan alur penuh dan memverifikasi catatan tiba di B.
