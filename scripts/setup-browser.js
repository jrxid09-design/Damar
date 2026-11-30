#!/usr/bin/env node

/**
 * Pasang biner Chromium untuk plugin browser bawaan Damar
 * (src/plugins/browser). Dipakai oleh alur install
 * (scripts/setup-cli.js) dan berdiri sendiri:
 *
 *   node scripts/setup-browser.js     unduh + verifikasi + ekstrak
 *   npm run setup:browser             alias perintah di atas
 *
 * Sumber resmi: Chrome for Testing di bucket Google
 * (storage.googleapis.com/chrome-for-testing-public), versi yang sama
 * dengan revisi Chromium milik playwright-core yang dipin di
 * package.json (playwright-core 1.65.1 -> 159.0.8154.6). Ukuran dan
 * SHA-256 dipin di bawah; MD5 unduhan pin dicocokkan dengan header
 * x-goog-hash resmi bucket saat dipin. Mekanisme unduh = setup-voice
 * (lanjut dari .part, watchdog macet, berkas gagal hash dihapus).
 * Hasil: data/browser/chrome/chrome.exe (gitignored), dipakai otomatis
 * oleh plugin browser. Gagalnya TIDAK menggagalkan install Damar.
 */

const path = require("node:path");
const { ensureAsset, extractArchive } = require("./setup-voice.js");

const BASE = path.join(__dirname, "..", "data", "browser");

const CHROME = {
    url: "https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.6/win64/chrome-win64.zip",
    dest: "dl/chrome-win64.zip",
    size: 217364368,
    sha256: "3e2514fddb71f6727e2079369e03a6a4e105adcb28f05a6bfd875b782bddc431",
    extractTo: "chrome",
    marker: "chrome/chrome.exe"
};

async function main() {
    if (process.platform !== "win32") {
        console.error("setup-browser: biner yang dipin hanya untuk Windows x64; arahkan DAMAR_BROWSER_EXECUTABLE ke Chromium lokal.");
        process.exit(1);
    }
    console.log(`setup-browser: Chromium (Chrome for Testing 159.0.8154.6) -> ${BASE}`);
    if (!(await ensureAsset(CHROME, BASE)) || !extractArchive(CHROME, BASE)) {
        console.error("setup-browser: belum lengkap. Ulangi: npm run setup:browser");
        process.exit(1);
    }
    console.log("setup-browser: selesai — Chromium siap untuk plugin browser.");
}

main().catch(e => { console.error(`setup-browser: ${e.message}`); process.exit(1); });
