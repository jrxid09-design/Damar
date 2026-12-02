/**
 * Pelari git bersama untuk semua tool plugin git.
 *
 * Prinsip: execFile dengan array argumen (TANPA string shell, jadi
 * tidak ada injeksi perintah lewat argumen), path repo divalidasi
 * sebagai repo git sungguhan, ada timeout proses, GIT_TERMINAL_PROMPT
 * dimatikan supaya git gagal cepat alih-alih menggantung menunggu
 * kredensial, dan keluaran dibatasi ukurannya.
 *
 * Sanitasi config (AUDIT3-005): repo target bisa berasal dari pihak
 * ketiga, jadi .git/config dan hook-nya TIDAK dipercaya. Setiap kunci
 * config yang nilainya dijalankan sebagai perintah ditimpa lewat `-c`
 * (prioritas tertinggi, mengalahkan config repo), hook diarahkan ke
 * folder kosong, diff eksternal/textconv dimatikan per perintah, dan
 * env GIT_* pemanggil tidak diwarisi.
 */

const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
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

/** Folder hook kosong: hook bawaan repo (.git/hooks) tidak pernah jalan. */
function emptyHooksDir() {

    const dir = path.join(os.tmpdir(), "damar-git-nohooks");

    fs.mkdirSync(dir, { recursive: true });

    for (const name of fs.readdirSync(dir)) {
        fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }

    return dir;

}

const STATIC_OVERRIDES = [
    "core.fsmonitor=false",
    "core.hooksPath=" + emptyHooksDir(),
    "core.pager=cat",
    "core.editor=true",
    "core.askPass=",
    "core.sshCommand=ssh",
    "core.gitProxy=",
    "core.alternateRefsCommand=",
    "diff.external=",
    "credential.helper=",
    "gpg.program=gpg",
    "commit.gpgSign=false",
    "tag.gpgSign=false",
    "push.gpgSign=false",
    "protocol.ext.allow=never",
    // AUDIT4-002: transport lokal (jalur/file://) menjalankan receive-pack
    // dan hook repo tujuan tanpa override ini; tidak pernah dipakai.
    "protocol.file.allow=never",
    "sequence.editor=true",
    "interactive.diffFilter="
];

// ponytail: daftar pola kunci eksekusi git yang dikenal (git 2.55); kunci
// eksekusi baru di versi git mendatang perlu ditambah di sini.
const DYNAMIC_EXEC_KEY = /^(diff\..+\.(textconv|command)|filter\..+\.(clean|smudge|process)|merge\..+\.driver|credential\..+\.helper|gpg\..+\.program|remote\..+\.proxy|pager\..+|alias\..+)$/i;

// Subperintah yang dapat memanggil diff eksternal / textconv.
const DIFF_LIKE = new Set(["diff", "log", "show"]);

function safeEnv() {

    const env = {};

    for (const [key, value] of Object.entries(process.env)) {
        if (!/^GIT_/i.test(key)) env[key] = value;
    }

    env.GIT_TERMINAL_PROMPT = "0";
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_PAGER = "cat";
    env.GIT_ASKPASS = "";
    env.GIT_EDITOR = "true";
    // core.gitProxy bernilai-banyak (yang pertama menang), jadi -c tidak bisa
    // menimpanya; env ini (walau kosong) membuat git mengabaikan config itu.
    env.GIT_PROXY_COMMAND = "";

    return env;

}

function withOverrides(list) {

    const out = ["--no-pager"];

    for (const item of list) out.push("-c", item);

    return out;

}

function execGit(repo, label, args, timeoutMs) {

    return new Promise((resolve, reject) => {

        execFile(
            "git",
            args,
            {
                cwd: repo,
                timeout: timeoutMs,
                maxBuffer: MAX_BUFFER,
                windowsHide: true,
                env: safeEnv()
            },
            (error, stdout, stderr) => {

                if (error) {

                    const detail = String(stderr || "").trim() ||
                        error.message;

                    const err = new Error(`git ${label} gagal: ${detail}`);
                    err.stdout = stdout;
                    reject(err);
                    return;

                }

                resolve({ stdout, stderr });

            }
        );

    });

}

/** Kunci config ber-wildcard (driver/remote/alias) yang menjalankan perintah. */
async function dynamicOverrides(repo, timeoutMs) {

    let names = "";

    try {
        ({ stdout: names } = await execGit(
            repo,
            "config",
            [...withOverrides(STATIC_OVERRIDES), "config", "--list", "--name-only", "--includes"],
            timeoutMs
        ));
    } catch {
        return [];
    }

    const extra = [];
    const seen = new Set();

    for (const raw of String(names).split(/\r?\n/)) {

        const name = raw.trim();

        if (!name || seen.has(name) || !DYNAMIC_EXEC_KEY.test(name)) continue;

        seen.add(name);

        extra.push(`${name}=`);

        if (/^filter\./i.test(name)) {
            extra.push(name.replace(/\.[^.]+$/, ".required") + "=false");
        }

    }

    return extra;

}

async function runGitRaw(repo, args, timeoutMs, extra = []) {

    const dynamic = await dynamicOverrides(repo, timeoutMs);

    const [sub, ...rest] = args;

    // remote.<x>.receivepack bernilai-banyak (yang pertama menang), jadi
    // tidak bisa ditimpa lewat -c; opsi baris perintah selalu menang.
    const subArgs = DIFF_LIKE.has(sub)
        ? [sub, "--no-ext-diff", "--no-textconv", ...rest]
        : sub === "push"
            ? [sub, "--receive-pack=git-receive-pack", ...rest]
            : [sub, ...rest];

    return execGit(
        repo,
        sub,
        [...withOverrides([...STATIC_OVERRIDES, ...dynamic, ...extra]), ...subArgs],
        timeoutMs
    );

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
async function runGit(repo, args, timeoutMs = DEFAULT_TIMEOUT_MS, extraOverrides = []) {

    const { stdout, stderr } = await runGitRaw(repo, args, timeoutMs, extraOverrides);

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
    STATIC_OVERRIDES,
    assertSafeToken,
    ensureRepo,
    runGit,
    truncate
};
