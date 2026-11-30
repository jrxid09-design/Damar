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
  `data:`, dsb. ditolak. Host juga dinilai: loopback (127.0.0.0/8,
  `localhost`, `[::1]`), jaringan privat (RFC1918, ULA, CGNAT),
  link-local termasuk metadata cloud `169.254.169.254`, dan nama host
  lokal (`*.local`, `*.internal`, `*.localhost`) ditolak, termasuk
  bentuk numerik/obfuscated (`2130706433`, `0x7f.1`) karena URL
  dinormalisasi dulu. Penjagaan berlaku di `browser_open`,
  `browser_navigate`, `browser_tabs new`, pada resolusi DNS (semua
  alamat hasil resolve wajib publik), pada setiap permintaan http(s)
  halaman (route konteks: klik, formulir, skrip, sumber daya), pada
  setiap WebSocket (`routeWebSocket`; tujuan terlarang ditutup), dan
  pada URL akhir halaman sesudah redirect sebelum isi dibaca. Kanal
  non-HTTP lain dimatikan: WebRTC dihapus dari halaman dan UDP-nya
  tanpa proxy dimatikan, preconnect/prediksi jaringan dan prefetch DNS
  dimatikan (flag peluncuran + preferensi profil). `launchArgs` yang
  menyentuh proxy, resolver, WebRTC, fitur, atau keamanan web ditolak.
  Batas yang tersisa: penilaian memakai resolusi DNS Node, lalu
  Chromium menyambung dengan resolusinya sendiri, jadi DNS rebinding
  di antara keduanya tidak tertutup penuh (bukan proxy egress). Pengecualian
  hanya lewat env `DAMAR_BROWSER_ALLOW_HOSTS` (`host` atau
  `host:port` dipisah koma; bawaan kosong) yang diatur Owner.
- `browser_extract` berjalan tanpa kartu, dengan batas tertulis:
  hanya membaca sesi yang dibuka `browser_open` berkartu, dan tidak
  dapat menjangkau host terlarang karena navigasi ke sana ditolak di
  atas. Timeout navigasi bawaan 30 detik. Unduhan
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
