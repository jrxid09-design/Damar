const { fetchPrice } = require("./sources");

class CryptoPriceTool {

    constructor() {

        this.name = "crypto_price";

        // Efek dinyatakan (dibaca gerbang efek ToolRegistry): hanya GET ke API publik.
        this.effectClass = "READ_EXTERNAL_STATE";

        this.description =
            "Harga spot satu aset kripto dari API publik tanpa kunci " +
            "(CoinGecko, cadangan Coinbase lalu Binance). Read-only: " +
            "hanya membaca harga, tidak bisa bertransaksi. Hasil selalu " +
            "menyertakan sumber data dan stempel waktu pengambilan.";

        this.parameters = {
            symbol: {
                type: "string",
                description: "Simbol aset, misalnya \"BTC\", \"ETH\", \"SOL\"."
            },
            currency: {
                type: "string",
                description: "Mata uang kuotasi, misalnya \"USD\" atau \"IDR\". Bawaan \"USD\"."
            }
        };

    }

    async execute(context, args = {}) {

        try {

            if (!args.symbol) {
                return {
                    success: false,
                    error: "Parameter 'symbol' wajib diisi."
                };
            }

            const data = await fetchPrice(
                args.symbol,
                args.currency || "USD"
            );

            return {
                success: true,
                data
            };

        } catch (err) {

            return {
                success: false,
                error: err.message
            };

        }

    }

}

module.exports = CryptoPriceTool;
