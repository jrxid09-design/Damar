#!/usr/bin/env node
/**
 * Unduh bobot model lokal (GGUF) untuk otak in-process Damar.
 *
 *   node scripts/pull-model.js                 # model bawaan (Qwen2.5-7B Q4_K_M)
 *   node scripts/pull-model.js <url-gguf>      # model lain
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

const DEFAULT_URL =
    "https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf";

// Batas percobaan ulang otomatis. Satu percobaan biasanya sanggup
// mengunduh selama masa berlaku tautan CDN (±1 jam); 24 percobaan
// memberi ruang jauh di atas kebutuhan unduhan 4,7 GB di koneksi
// lambat sekalipun, tanpa mengulang selamanya bila sumbernya rusak.
const MAX_ATTEMPTS = 24;
const RETRY_DELAY_MS = 5000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {

    const url = process.argv[2] || DEFAULT_URL;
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

main().catch(err => {
    console.error("Gagal mengunduh model:", err.message);
    process.exit(1);
});
