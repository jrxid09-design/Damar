/**
 * Pelari git bersama untuk semua tool plugin git.
 *
 * Prinsip: execFile dengan array argumen (TANPA string shell, jadi
 * tidak ada injeksi perintah lewat argumen), path repo divalidasi
 * sebagai repo git sungguhan, ada timeout proses, GIT_TERMINAL_PROMPT
 * dimatikan supaya git gagal cepat alih-alih menggantung menunggu
 * kredensial, dan keluaran dibatasi ukurannya.
 */

const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const DEFAULT_TIMEOUT_MS = 30000;
const PUSH_TIMEOUT_MS = 120000;
const MAX_BUFFER = 16 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 100000;

/** Token bebas (nama remote/branch/ref/path) tidak boleh jadi opsi git. */
function assertSafeToken(value, label) {

    const text = String(value);

    if (
        text.trim() === "" ||
        text.startsWith("-") ||
        /[\s;|&$`"'<>\\]/.test(text) ||
        text.includes("..")
    ) {
        throw new Error(
            `Nilai ${label} tidak sah: "${value}". ` +
            "Tidak boleh kosong, diawali '-', atau mengandung pemisah shell/rentang."
        );
    }

    return text;

}

function truncate(text) {

    const str = String(text ?? "");

    if (str.length <= MAX_OUTPUT_CHARS) {
        return { text: str, truncated: false };
    }

    return {
        text: str.slice(0, MAX_OUTPUT_CHARS),
        truncated: true
    };

}

function runGitRaw(repo, args, timeoutMs) {

    return new Promise((resolve, reject) => {

        execFile(
            "git",
            args,
            {
                cwd: repo,
                timeout: timeoutMs,
                maxBuffer: MAX_BUFFER,
                env: {
                    ...process.env,
                    GIT_TERMINAL_PROMPT: "0"
                }
            },
            (error, stdout, stderr) => {

                if (error) {

                    const detail = String(stderr || "").trim() ||
                        error.message;

                    const err = new Error(`git ${args[0]} gagal: ${detail}`);
                    err.stdout = stdout;
                    reject(err);
                    return;

                }

                resolve({ stdout, stderr });

            }
        );

    });

}

/** Validasi path adalah folder repo git; kembalikan path absolutnya. */
async function ensureRepo(repoPath) {

    if (!repoPath) {
        throw new Error("Parameter 'repo' wajib diisi.");
    }

    const repo = path.resolve(String(repoPath));

    let stat;

    try {
        stat = fs.statSync(repo);
    } catch {
        throw new Error(`Folder repo tidak ditemukan: ${repoPath}`);
    }

    if (!stat.isDirectory()) {
        throw new Error(`Path repo bukan folder: ${repoPath}`);
    }

    const { stdout } = await runGitRaw(
        repo,
        ["rev-parse", "--is-inside-work-tree"],
        DEFAULT_TIMEOUT_MS
    );

    if (stdout.trim() !== "true") {
        throw new Error(`Bukan repo git: ${repoPath}`);
    }

    return repo;

}

/** Jalankan git di repo yang sudah tervalidasi, keluaran dibatasi. */
async function runGit(repo, args, timeoutMs = DEFAULT_TIMEOUT_MS) {

    const { stdout, stderr } = await runGitRaw(repo, args, timeoutMs);

    const out = truncate(stdout);
    const err = truncate(stderr);

    return {
        stdout: out.text,
        stdoutTruncated: out.truncated,
        stderr: err.text
    };

}

module.exports = {
    DEFAULT_TIMEOUT_MS,
    PUSH_TIMEOUT_MS,
    assertSafeToken,
    ensureRepo,
    runGit,
    truncate
};
