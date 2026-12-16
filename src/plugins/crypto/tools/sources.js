/**
 * Sumber data pasar kripto publik (tanpa kunci API, read-only).
 *
 * Tiga sumber dicoba berurutan: CoinGecko (utama), Coinbase, lalu
 * Binance. Tidak ada satu pun jalur di sini yang bisa menandatangani
 * atau mengirim transaksi — hanya GET harga publik.
 */

const TIMEOUT_MS = 8000;

/** Peta simbol -> id CoinGecko untuk aset-aset utama. */
const COINGECKO_IDS = {
    BTC: "bitcoin",
    ETH: "ethereum",
    USDT: "tether",
    BNB: "binancecoin",
    SOL: "solana",
    XRP: "ripple",
    USDC: "usd-coin",
    ADA: "cardano",
    DOGE: "dogecoin",
    TRX: "tron",
    TON: "the-open-network",
    DOT: "polkadot",
    LINK: "chainlink",
    POL: "polygon-ecosystem-token",
    LTC: "litecoin",
    BCH: "bitcoin-cash",
    NEAR: "near",
    UNI: "uniswap",
    XLM: "stellar",
    ATOM: "cosmos",
    AVAX: "avalanche-2",
    ETC: "ethereum-classic",
    FIL: "filecoin",
    ARB: "arbitrum"
};

/** Simbol cadangan bila snapshot pasar teratas tidak bisa diambil. */
const DEFAULT_TOP_SYMBOLS = [
    "BTC", "ETH", "BNB", "SOL", "XRP",
    "DOGE", "ADA", "TRX", "LINK", "LTC"
];

async function fetchJson(url) {

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {

        const res = await fetch(url, {
            signal: controller.signal,
            headers: {
                "User-Agent": "Damar-Crypto-Plugin/1.0",
                "Accept": "application/json"
            }
        });

        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }

        return await res.json();

    } finally {
        clearTimeout(timer);
    }

}

function toNumber(value) {

    const n = typeof value === "string"
        ? Number.parseFloat(value)
        : value;

    return Number.isFinite(n) ? n : null;

}

async function fromCoinGecko(symbol, currency) {

    const id = COINGECKO_IDS[symbol];

    if (!id) {
        throw new Error(`simbol ${symbol} tidak ada di peta CoinGecko`);
    }

    const url =
        "https://api.coingecko.com/api/v3/simple/price" +
        `?ids=${encodeURIComponent(id)}` +
        `&vs_currencies=${encodeURIComponent(currency.toLowerCase())}` +
        "&include_24hr_change=true";

    const json = await fetchJson(url);
    const row = json?.[id];
    const price = toNumber(row?.[currency.toLowerCase()]);

    if (price === null) {
        throw new Error("CoinGecko tidak mengembalikan harga");
    }

    return {
        price,
        change24hPercent: toNumber(row?.[`${currency.toLowerCase()}_24h_change`]),
        quoteCurrency: currency.toUpperCase()
    };

}

async function fromCoinbase(symbol, currency) {

    const pair = `${symbol}-${currency.toUpperCase()}`;
    const url = `https://api.coinbase.com/v2/prices/${encodeURIComponent(pair)}/spot`;

    const json = await fetchJson(url);
    const price = toNumber(json?.data?.amount);

    if (price === null) {
        throw new Error("Coinbase tidak mengembalikan harga");
    }

    return {
        price,
        change24hPercent: null,
        quoteCurrency: currency.toUpperCase()
    };

}

async function fromBinance(symbol, currency) {

    const cur = currency.toUpperCase();

    if (cur !== "USD" && cur !== "USDT") {
        throw new Error("Binance hanya dipakai untuk kuotasi USD/USDT");
    }

    const pair = `${symbol}USDT`;
    const url =
        "https://api.binance.com/api/v3/ticker/24hr" +
        `?symbol=${encodeURIComponent(pair)}`;

    const json = await fetchJson(url);
    const price = toNumber(json?.lastPrice);

    if (price === null) {
        throw new Error("Binance tidak mengembalikan harga");
    }

    return {
        price,
        change24hPercent: toNumber(json?.priceChangePercent),
        // Harga Binance selalu dalam USDT, walau yang diminta USD.
        quoteCurrency: "USDT"
    };

}

const SOURCES = [
    { name: "CoinGecko", fetch: fromCoinGecko },
    { name: "Coinbase", fetch: fromCoinbase },
    { name: "Binance", fetch: fromBinance }
];

/**
 * Ambil harga spot satu simbol dari sumber pertama yang menjawab.
 * @returns {Promise<{symbol:string, currency:string, price:number,
 *   change24hPercent:(number|null), source:string, fetchedAt:string}>}
 */
async function fetchPrice(symbol, currency = "USD") {

    const sym = String(symbol).toUpperCase().trim();
    const cur = String(currency).toUpperCase().trim() || "USD";

    if (!/^[A-Z0-9]{2,15}$/.test(sym)) {
        throw new Error(`Simbol tidak sah: "${symbol}".`);
    }

    const errors = [];

    for (const source of SOURCES) {

        try {

            const result = await source.fetch(sym, cur);

            return {
                symbol: sym,
                currency: result.quoteCurrency,
                requestedCurrency: cur,
                price: result.price,
                change24hPercent: result.change24hPercent,
                source: source.name,
                fetchedAt: new Date().toISOString()
            };

        } catch (err) {
            errors.push(`${source.name}: ${err.message}`);
        }

    }

    throw new Error(
        `Semua sumber harga gagal untuk ${sym}/${cur} — ${errors.join("; ")}`
    );

}

/**
 * Snapshot pasar teratas dari CoinGecko /coins/markets.
 * @returns {Promise<Array>} daftar aset terurut kapitalisasi pasar.
 */
async function fetchTopMarkets(currency = "USD", limit = 10) {

    const cur = String(currency).toLowerCase();

    const url =
        "https://api.coingecko.com/api/v3/coins/markets" +
        `?vs_currency=${encodeURIComponent(cur)}` +
        "&order=market_cap_desc" +
        `&per_page=${limit}&page=1` +
        "&price_change_percentage=24h";

    const json = await fetchJson(url);

    if (!Array.isArray(json) || json.length === 0) {
        throw new Error("CoinGecko tidak mengembalikan daftar pasar");
    }

    return json.map(coin => ({
        symbol: String(coin.symbol ?? "").toUpperCase(),
        name: coin.name ?? null,
        currency: String(currency).toUpperCase(),
        price: toNumber(coin.current_price),
        marketCap: toNumber(coin.market_cap),
        change24hPercent: toNumber(coin.price_change_percentage_24h),
        source: "CoinGecko",
        fetchedAt: new Date().toISOString()
    }));

}

module.exports = {
    COINGECKO_IDS,
    DEFAULT_TOP_SYMBOLS,
    fetchPrice,
    fetchTopMarkets
};
