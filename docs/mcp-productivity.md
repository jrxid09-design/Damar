# MCP Produktivitas — Katalog & Status

> **Status saat ini: baca-saja.** Kode suite MCP produktivitas ikut
> terkirim, tetapi **belum bisa dihubungkan dari Control**. Semua jalur
> tulis di `/api/v1/console/mcp/productivity/*` (simpan/lupakan client
> OAuth, connect, disconnect, toggle layanan, folder izin Filesystem,
> target Blender, dan "daftarkan server") ditolak daemon dengan
> **503 `LEGACY_ACTION_ROUTE_DISABLED`** (`mcpManagerOnly` di
> `src/routes/api/v1/console.js`), dan rute tulis Core yang bergerbang
> belum ada. Panel **Produktivitas (MCP)** di Control karena itu hanya
> menampilkan katalog, status koneksi yang tersimpan, dan cek kesehatan
> Blender; tombol tulisnya dinonaktifkan dengan penjelasan. Server MCP
> umum tetap bisa ditambahkan dari **Pusat Kapabilitas** di Control.
> Halaman ini akan diperbarui bila rute tulis bergerbang tersedia.

Suite ini dirancang sebagai server MCP stdio yang di-bridge oleh
`McpClientManager` Damar, sehingga setiap panggilan tool melewati jalur
kanonis yang sama seperti tool MCP lain: **Manager → Authority Gate**.

- Kode: `src/mcp/productivity/` (registry, OAuth, vault token store,
  connect service, 10 implementasi server)
- Proses server: `scripts/mcp-productivity-server.js <serverId>`
- Addon Blender: `tools/blender-mcp/damar_blender_addon.py`
- Panel Control: view **Produktivitas (MCP)**
  (`apps/desktop/src/control/views/mcp-productivity.js`), baca lewat
  `GET /api/v1/console/mcp/productivity` dan
  `GET /api/v1/console/mcp/productivity/health/:serverId`
- Contoh konfigurasi non-rahasia: `configs/mcp-productivity.json.example`

## Yang bisa dan belum bisa dilakukan sekarang

| Aksi | Status |
| --- | --- |
| Melihat katalog server dan tool | Bisa (Control, baca-saja) |
| Melihat status koneksi yang tersimpan (metadata, tanpa token) | Bisa |
| Cek kesehatan bridge Blender | Bisa |
| Menyimpan/menghapus client OAuth, connect, disconnect | **Belum** — 503 |
| Menyalakan/mematikan layanan per server | **Belum** — 503 |
| Mengatur folder izin Filesystem, target Blender | **Belum** — 503 |
| Mendaftarkan server suite ke `configs/mcp.json` dari Control | **Belum** — 503 |

## Prinsip keamanan (desain suite)

- **Token hanya di Secret Vault.** Access/refresh token dan client
  secret disimpan sebagai secret terenkripsi (AES-256-GCM) lewat
  `src/runtime/vault`. File status hanya menyimpan *reference string*
  (`secretref:v1:…`); status API hanya menampilkan metadata (label
  akun, masa berlaku) — tidak pernah nilai token.
- **Tier tool → Authority Gate.** Setiap tool dideklarasikan `read`
  atau `write` di registry. Semua tool `write` (kirim/upload/hapus/
  putar/ubah) terdaftar eksplisit sebagai destruktif di
  `riskCatalog`, jadi diperlakukan sebagai tier approval oleh gerbang —
  sama seperti tool destruktif lain di Damar.
- **Lane 2 tidak berubah.** Grant-proof MCP (ownerGrant/managerAdapter)
  tetap apa adanya; suite ini adalah *klien* MCP biasa di Lane 1.

## Catatan OAuth (untuk saat rute tulis tersedia)

Damar adalah aplikasi **lokal dan open source tanpa backend cloud**.
Konsekuensinya: tidak ada "client OAuth Damar" pusat yang bisa dipakai
semua pengguna. Desain suite mengandalkan client OAuth milik pengguna
sendiri yang dibuat di konsol penyedia, dengan redirect URI loopback
`http://127.0.0.1:<port-core>/api/v1/console/mcp/oauth/<provider>/callback`.
Langkah menempel client id/secret dan connect **belum tersedia** (lihat
status di atas).

## Katalog server

| ID | Nama | Auth | Tool | Kedalaman |
| --- | --- | --- | --- | --- |
| `google-workspace` | Google Workspace (Gmail · Drive · Calendar) | OAuth 2.0 | 13 | Penuh — satu consent untuk 3 layanan; tiap layanan bisa dimatikan (scope & tool ikut hilang) |
| `microsoft-365` | Microsoft 365 (Outlook · OneDrive · Calendar) | OAuth 2.0 | 8 | Connect penuh + baca inti + tulis utama (kirim email, upload, buat event). Microsoft tidak punya endpoint revoke publik — disconnect menghapus token lokal |
| `notion` | Notion | OAuth 2.0 | 6 | Penuh — search, baca page, query database, buat page, append teks |
| `slack` | Slack | OAuth 2.0 | 3 | Connect penuh — list channel, riwayat, kirim pesan (approval) |
| `github` | GitHub | OAuth 2.0 | 7 | Penuh — repo, issue, PR; buat issue & komentar (approval) |
| `spotify` | Spotify | OAuth 2.0 | 7 | Connect penuh — status playback, playlist, kontrol putar (approval) |
| `todoist` | Todoist | OAuth 2.0 | 4 | Connect penuh — list/buat/selesaikan/hapus tugas |
| `blender` | Blender (lokal) | Lokal | 5 | Bridge socket ke addon di Blender lokal; perintah bertipe saja (tanpa eksekusi kode arbitrer) |
| `filesystem` | Filesystem (folder izin) | Lokal | 5 | Baca/tulis hanya di dalam folder yang diberikan pengguna; lolos symlink & traversal ditolak |
| `web` | Web (fetch & search) | Tanpa login | 2 | Fetch URL publik → teks terbaca; pencarian web. Penjaga SSRF: skema non-http(s), host lokal, dan IP privat/loopback ditolak (termasuk hasil DNS) |

Kolom "Kedalaman" menggambarkan cakupan implementasi server di kode,
bukan ketersediaan connect dari Control (lihat status di atas).
Daftar tool persis per server ada di `src/mcp/productivity/registry.js`
(sumber kebenaran tunggal — registry yang sama dipakai server runtime,
seeding `configs/mcp.json`, panel Dashboard, dan pemetaan risiko).

## Titik ekstensi (server masa depan)

Menambah server baru cukup:

1. Tambah entri di `registry.js` (id, nama, auth, provider OAuth bila
   ada, daftar tool + tier).
2. Tulis `servers/<id>.js` yang mengekspor `createServer(ctx)` →
   `{ id, tools: { <nama>: { definition, handler } } }`, memakai
   `ctx.tokenProvider` untuk API ber-OAuth atau `ctx.state` untuk
   konfigurasi lokal.
3. Bila tool-nya `write`, namanya otomatis wajib masuk daftar
   destruktif `riskCatalog` (tes registry menegakkan pemetaan ini).
4. Framework OAuth generik (PKCE, consent, refresh, revoke, vault)
   dipakai ulang apa adanya — provider baru hanya butuh URL
   authorize/token/revoke + scope di registry.
