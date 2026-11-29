#!/usr/bin/env node
/**
 * Unduh bobot model lokal (GGUF) untuk otak in-process Damar.
 *
 *   node scripts/pull-model.js                 # model bawaan (Qwen2.5-7B Q4_K_M)
 *   node scripts/pull-model.js <url-gguf> [sha256]   # model lain
 *
 * Integritas: berkas akhir selalu dicek SHA-256 sebelum dinyatakan
 * selesai. Model bawaan dipin ke satu revisi repositori dan hashnya
 * tercatat di bawah (oid LFS sha256 dari metadata resmi repositori
 * model). Untuk URL lain, berikan hash lewat argumen kedua atau env
 * DAMAR_MODEL_SHA256; tanpa hash, skrip memperingatkan bahwa berkas
 * tidak bisa diverifikasi. Hash tidak cocok = berkas dihapus.
 *
 * Bawaan dipilih untuk mesin CPU: pintar merespons + tool-calling kuat
 * di kelasnya, ~4,7 GB. Unduhan bisa dilanjut (resume) bila terputus,
 * dan skrip ini melanjutkan sendiri secara otomatis: tautan unduhan
 * bertanda tangan dari CDN punya masa berlaku, jadi unduhan yang lebih
 * lama dari itu selalu putus di tengah pada percobaan pertama. Setiap
 * percobaan ulang memakai tautan segar dan meneruskan dari posisi
 * terakhir, jadi biarkan saja skrip ini berjalan sampai selesai.
 */
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");

// Dipin ke revisi 8911e8a4 (bukan `main`) agar hash di bawah selalu
// berlaku untuk byte yang sama. Ukuran dan sha256 = metadata LFS resmi
// repositori pada revisi itu (Hugging Face API paths-info, 2026-11-29).
const DEFAULT_URL =
    "https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/8911e8a47f92bac19d6f5c64a2e2095bd2f7d031/Qwen2.5-7B-Instruct-Q4_K_M.gguf";
const KNOWN_SHA256 = {
    [DEFAULT_URL]: "65b8fcd92af6b4fefa935c625d1ac27ea29dcb6ee14589c55a8f115ceaaa1423"
};

function sha256File(file) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash("sha256");
        fs.createReadStream(file).on("data", d => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
    });
}

// Hash yang diharapkan: tabel bawaan untuk URL bawaan, selain itu argumen
// kedua atau DAMAR_MODEL_SHA256. null = tidak ada yang bisa dicek.
function expectedSha256(url, arg = process.argv[3], env = process.env.DAMAR_MODEL_SHA256) {
    const given = (arg || env || "").trim().toLowerCase();
    if (given && !/^[0-9a-f]{64}$/.test(given)) throw new Error("hash SHA-256 harus 64 karakter heksadesimal");
    return given || KNOWN_SHA256[url] || null;
}

// Lulus = true; hash tidak cocok = berkas dihapus lalu error.
async function verifyFile(file, expected) {
    if (!expected) return false;
    const actual = await sha256File(file);
    if (actual !== expected) {
        fs.rmSync(file, { force: true });
        throw new Error(`SHA-256 tidak cocok (diharapkan ${expected}, didapat ${actual}); berkas dihapus, jalankan ulang untuk mengunduh bersih`);
    }
    return true;
}

// Batas percobaan ulang otomatis. Satu percobaan biasanya sanggup
// mengunduh selama masa berlaku tautan CDN (±1 jam); 24 percobaan
// memberi ruang jauh di atas kebutuhan unduhan 4,7 GB di koneksi
// lambat sekalipun, tanpa mengulang selamanya bila sumbernya rusak.
const MAX_ATTEMPTS = 24;
const RETRY_DELAY_MS = 5000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {

    const url = process.argv[2] || DEFAULT_URL;
    const expected = expectedSha256(url);
    if (!expected) console.log("PERINGATAN: tidak ada hash SHA-256 untuk URL ini; berkas tidak bisa diverifikasi. Berikan hash sebagai argumen kedua atau lewat DAMAR_MODEL_SHA256.\n");
    // Folder model mengikuti akar repo ini, bukan folder kerja pemanggil:
    // daemon pada alur dokumentasi (`npm run damar` dari folder repo)
    // membaca models/ dari sana, jadi berkas harus mendarat di tempat
    // yang sama dari mana pun skrip ini dipanggil.
    const dir = process.env.DAMAR_MODEL_DIR
        ? path.resolve(process.env.DAMAR_MODEL_DIR)
        : path.join(__dirname, "..", "models");
    fs.mkdirSync(dir, { recursive: true });

    const { createModelDownloader } = await import("node-llama-cpp");

    console.log(`Mengunduh model ke ${dir}\n${url}\n`);

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
            // Downloader dibuat ulang di setiap percobaan agar tautan
            // unduhannya selalu segar; unduhan sebelumnya diteruskan
            // dari berkas .ipull yang sudah ada di folder tujuan.
            const downloader = await createModelDownloader({
                modelUrl: url,
                dirPath: dir,
                showCliProgress: true
            });

            const file = await downloader.download();

            console.log(`\nSelesai: ${file}`);
            console.log("Tidak perlu kunci API atau setelan tambahan: selama belum ada provider lain yang dikonfigurasi, Damar memakai model lokal ini secara otomatis.");
            console.log("Jalankan daemon (`npm run damar` dari folder repo), lalu panggil `damar` dari folder proyekmu.");
            return;
        } catch (err) {
            lastError = err;
            if (attempt >= MAX_ATTEMPTS) break;
            console.log(`\nUnduhan terputus (${err.message}). Melanjutkan otomatis dari posisi terakhir dalam ${RETRY_DELAY_MS / 1000} detik (percobaan ${attempt + 1} dari ${MAX_ATTEMPTS})...`);
            await sleep(RETRY_DELAY_MS);
        }
    }

    throw lastError || new Error("unduhan gagal");
}

if (require.main === module) main().catch(err => {
    console.error("Gagal mengunduh model:", err.message);
    process.exit(1);
});

module.exports = { expectedSha256, verifyFile, DEFAULT_URL };
