# Crypto (plugin bawaan Damar)

Harga & snapshot aset kripto, **read-only**: tanpa kunci API, tanpa
order/transaksi/transfer, tanpa tanda tangan apa pun.

- `crypto_price` — harga spot satu simbol. Sumber dicoba berurutan:
  CoinGecko (utama), Coinbase, Binance. Hasil menyertakan nama sumber
  dan stempel waktu pengambilan.
- `crypto_snapshot` — aset teratas berdasarkan kapitalisasi pasar,
  atau harga untuk daftar simbol yang diberikan.

Izin: `network` saja.
