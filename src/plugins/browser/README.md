# Browser (plugin bawaan Damar)

Browser agentik milik Damar sendiri, bermesin **Playwright** (Node):
sesi persisten dengan profil khusus Damar, navigasi, klik, isi
formulir, ekstrak isi halaman, screenshot, dan pengelolaan tab.

## Tool

- `browser_open` — buka sesi + tab pertama ke URL. Bawaan headless;
  `headed=true` menampilkan jendela agar pengguna bisa menonton atau
  mengambil alih sesi.
- `browser_navigate` — arahkan tab ke URL baru.
- `browser_click` — klik elemen berdasarkan selector CSS atau teks.
- `browser_type` — isi field formulir. `sensitive=true` menandai
  isian data pribadi (lihat Aturan Gate).
- `browser_extract` — judul + teks terbaca + daftar tautan halaman
  aktif, dibatasi 50.000 karakter (flag `truncated`). Tidak membaca
  cookie/storage.
- `browser_screenshot` — simpan screenshot PNG, kembalikan path-nya.
- `browser_tabs` — `list` / `new` / `switch` / `close` tab.
- `browser_close` — tutup sesi (atau semua sesi dengan `all=true`).

## Profil dan penjaga

- Profil persisten selalu profil **khusus Damar** di bawah folder
  data Damar (`<data Damar>/browser-profiles/<nama sesi>`), terpisah
  mutlak dari profil browser pribadi pengguna. Env
  `DAMAR_BROWSER_PROFILE` boleh mengarahkan profil, tetapi path di
  luar folder data Damar — atau di dalam folder profil browser
  pribadi yang dikenal — **ditolak**.
- Folder data Damar ditentukan oleh env `DAMAR_DATA_DIR` (bawaan
  `~/.damar`).
- URL hanya `http://` dan `https://`; skema `file:`, `javascript:`,
  `data:`, dsb. ditolak. Timeout navigasi bawaan 30 detik. Unduhan
  (download) tidak diaktifkan. Cookie/storage tidak pernah dibaca
  atau diekspor ke hasil tool.

## Aturan Gate

Tindakan berdampak di web — **login, pembelian, posting, mengirim
formulir berisi data pribadi, dan tindakan sejenis** — wajib
persetujuan Owner lewat jalur aksi kanonis Damar. Plugin ini tidak
menyediakan jalan pintas: `browser_type` dengan `sensitive=true`
dan klik yang memicu submit/login hanya boleh dijalankan sesudah
persetujuan itu ada.

## Prasyarat (urusan setup Damar, bukan plugin)

Playwright dimuat secara lazy saat tool pertama dipanggil. Bila
modulnya belum terpasang, tool mengembalikan error berisi langkah
setup — bukan crash — dan **plugin tidak mengunduh apa pun
sendiri**. Setup Damar yang memasang:

1. Dependensi `playwright-core` (paket Node, versi dipin di
   `package.json` + integritas `package-lock.json`) lewat `npm install`.
2. Biner Chromium resmi (Chrome for Testing, revisi yang sama dengan
   versi Playwright terpasang) lewat `npm run setup:browser`
   (`scripts/setup-browser.js`, juga dijalankan `setup.ps1`): unduhan
   dari bucket resmi Google, ukuran + SHA-256 dipin, berkas gagal hash
   dihapus — pola yang sama dengan pemasangan model suara. Hasilnya di
   `data/browser/chrome/` (gitignored) dan dipakai otomatis.

Path biner Chromium alternatif bisa diarahkan lewat env
`DAMAR_BROWSER_EXECUTABLE` atau parameter `executablePath` pada
`browser_open`.

Izin: `network`, `filesystem` (profil + screenshot di bawah folder
data Damar).
