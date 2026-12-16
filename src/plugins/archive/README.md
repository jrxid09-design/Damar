# Archive (plugin bawaan Damar)

Operasi arsip dengan penjaga keamanan tertulis di kode, bukan sekadar
nasihat teks:

- `archive_list` — daftar isi arsip tanpa mengekstrak.
- `archive_extract` — ekstrak dengan penolakan zip-slip/traversal
  (nama entri diperiksa dari central directory mentah sebelum
  pustaka menormalisasi, pola yang sama dengan pembaca KMZ produk),
  batas jumlah entri + ukuran per berkas + total, validasi penuh
  sebelum berkas pertama ditulis, dan tanpa timpa tanpa
  `overwrite=true`. Batas ukuran ditegakkan dari byte terdekompresi
  NYATA saat streaming (ukuran di header arsip tidak dipercaya).
  Ekstrak bersifat atomik: semua entri ditulis ke folder staging di
  samping tujuan dan baru dipindah bila seluruh ekstrak sukses; bila
  gagal, staging dihapus dan tujuan tidak berubah. `overwrite=true`
  hanya menimpa berkas dengan berkas: bila arsip memuat berkas
  bernama sama dengan folder yang ada di tujuan (atau sebaliknya),
  seluruh ekstrak ditolak sebelum apa pun dipindah.
- `archive_create` — buat arsip dari berkas/folder; tautan simbolik
  dilewati, arsip tidak memuat dirinya sendiri.

Format yang didukung: **.zip** (JSZip, dependensi produk), **.tar**
dan **.tar.gz/.tgz** (parser ustar + node:zlib bawaan). Format lain
(.7z, .rar) tidak didukung — tidak ada pustaka aman untuk itu di
produk dan plugin ini tidak menambah dependensi.

Batas bawaan: arsip ≤ 100 MB, isi tar ≤ 256 MB, entri ≤ 10.000,
berkas tunggal ≤ 100 MB, total ≤ 256 MB.

Izin: `filesystem`.
