const {
    DEFAULT_TOP_SYMBOLS,
    fetchPrice,
    fetchTopMarkets
} = require("./sources");

class CryptoSnapshotTool {

    constructor() {

        this.name = "crypto_snapshot";

        // Efek dinyatakan (dibaca gerbang efek ToolRegistry): hanya GET ke API publik.
        this.effectClass = "READ_EXTERNAL_STATE";

        this.description =
            "Ringkasan pasar kripto read-only dari API publik tanpa kunci. " +
            "Tanpa daftar simbol: mengembalikan aset teratas berdasarkan " +
            "kapitalisasi pasar. Dengan daftar simbol: mengembalikan harga " +
            "tiap simbol yang diminta. Tidak bisa bertransaksi.";

        this.parameters = {
            symbols: {
                type: "array",
                description: "Daftar simbol yang diminta, misalnya [\"BTC\", \"ETH\"]. Maksimal 25. Kosongkan untuk aset teratas."
            },
            currency: {
                type: "string",
                description: "Mata uang kuotasi, misalnya \"USD\" atau \"IDR\". Bawaan \"USD\"."
            },
            limit: {
                type: "number",
                description: "Jumlah aset teratas bila tanpa simbol (1-25). Bawaan 10."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            const currency = args.currency || "USD";
            const fetchedAt = new Date().toISOString();

            if (Array.isArray(args.symbols) && args.symbols.length > 0) {

                const symbols = args.symbols.slice(0, 25);
                const assets = [];
                const failures = [];

                for (const symbol of symbols) {

                    try {
                        assets.push(await fetchPrice(symbol, currency));
                    } catch (err) {
                        failures.push({
                            symbol: String(symbol).toUpperCase(),
                            error: err.message
                        });
                    }

                }

                return {
                    success: true,
                    data: {
                        currency: String(currency).toUpperCase(),
                        count: assets.length,
                        assets,
                        failures,
                        fetchedAt
                    }
                };

            }

            const limit = Math.min(
                Math.max(Math.trunc(args.limit ?? 10) || 10, 1),
                25
            );

            try {

                const assets = await fetchTopMarkets(currency, limit);

                return {
                    success: true,
                    data: {
                        currency: String(currency).toUpperCase(),
                        count: assets.length,
                        assets,
                        failures: [],
                        fetchedAt
                    }
                };

            } catch (topErr) {

                // Cadangan: ambil harga per simbol untuk daftar teratas bawaan.
                const assets = [];
                const failures = [];

                for (const symbol of DEFAULT_TOP_SYMBOLS.slice(0, limit)) {

                    try {
                        assets.push(await fetchPrice(symbol, currency));
                    } catch (err) {
                        failures.push({ symbol, error: err.message });
                    }

                }

                if (assets.length === 0) {
                    throw topErr;
                }

                return {
                    success: true,
                    data: {
                        currency: String(currency).toUpperCase(),
                        count: assets.length,
                        assets,
                        failures,
                        note: "Daftar pasar teratas gagal diambil; " +
                            "snapshot disusun dari harga per simbol.",
                        fetchedAt
                    }
                };

            }

        } catch (err) {

            return {
                success: false,
                error: err.message
            };

        }

    }

}

module.exports = CryptoSnapshotTool;
