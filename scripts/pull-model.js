#!/usr/bin/env node
/**
 * Unduh bobot model lokal (GGUF) untuk otak in-process Damar.
 *
 *   node scripts/pull-model.js                 # model bawaan (Qwen2.5-7B Q4_K_M)
 *   node scripts/pull-model.js <url-gguf>      # model lain
 *
 * Bawaan dipilih untuk mesin CPU: pintar merespons + tool-calling kuat
 * di kelasnya, ~4,7 GB. Unduhan bisa dilanjut (resume) bila terputus.
 */
const path = require("node:path");
const fs = require("node:fs");

const DEFAULT_URL =
    "https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf";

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

    console.log(`Mengunduh model ke ${dir} …\n${url}\n`);

    const downloader = await createModelDownloader({
        modelUrl: url,
        dirPath: dir,
        showCliProgress: true
    });

    const file = await downloader.download();

    console.log(`\nSelesai: ${file}`);
    console.log("Tidak perlu kunci API atau setelan tambahan: selama belum ada provider lain yang dikonfigurasi, Damar memakai model lokal ini secara otomatis.");
    console.log("Jalankan daemon (`npm run damar` dari folder repo), lalu panggil `damar` dari folder proyekmu.");
}

main().catch(err => {
    console.error("Gagal mengunduh model:", err.message);
    process.exit(1);
});
