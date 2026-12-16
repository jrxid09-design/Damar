const crypto = require("node:crypto");
const path = require("node:path");

const DamarError = require("./DamarError");

/**
 * Deteksi kebuntuan V2 (§140) — SESSION-SCOPED + STICKY.
 *
 * V1 punya dua cacat yang ditemukan audit merah:
 *   H11 — Map global lintas sesi: pengguna A bisa menghakimi B, dan
 *         reset() tiap giliran menghapus jejak SEMUA orang.
 *   H12 — pelanggaran menghapus counter sebelum melempar: begitu
 *         terpicu, langsung boleh mencoba pola yang sama lagi.
 *
 * V2:
 *   - kunci = scope::tool:hash(args); scope = identitas eksekusi
 *     (sessionId/principal). Sesi lain tak saling menyentuh.
 *   - reset(scope) hanya membersihkan scope itu.
 *   - pelanggaran STICKY: pemicuan mencatat blockedUntil = now +
 *     COOLDOWN_MS untuk kunci itu; selama cooldown panggilan serupa
 *     ditolak tanpa menghapus apa pun. Cooldown berlalu → bersih.
 *   - deteksi siklus dipindah ke TurnController (berbasis urutan
 *     giliran; A→B→A→B dsb.) — modul ini tetap pemilik rem hammering
 *     identik lintas giliran dalam window.
 */

const WINDOW_MS = 60_000;
const SAME_CALL_LIMIT = 4;
const SAME_ERROR_LIMIT = 5;
const MAX_TRACKED = 400;          // naik: kini per-scope
const COOLDOWN_MS = Number(process.env.DAMAR_LOOP_COOLDOWN_MS) || 30_000;

/** @type {Map<string, number[]>} scope::kunci → stempel waktu */
const calls = new Map();
const errors = new Map();
/** @type {Map<string, number>} kunci → blockedUntil */
const blocked = new Map();

function hash(value) {
    try {
        return crypto
            .createHash("sha1")
            .update(JSON.stringify(value ?? null))
            .digest("hex")
            .slice(0, 12);
    }
    catch {
        return "unhashable";
    }
}

function prune(map, key, now) {

    const list = (map.get(key) ?? []).filter(t => now - t < WINDOW_MS);

    if (list.length) map.set(key, list);
    else map.delete(key);

    if (map.size > MAX_TRACKED) {
        const oldest = [...map.entries()]
            .sort((a, b) => Math.max(...a[1]) - Math.max(...b[1]))
            .slice(0, map.size - MAX_TRACKED);
        for (const [k] of oldest) map.delete(k);
    }

    return list;

}

function throwLoop(toolId, kind, count, recovery) {

    // STICKY (H12): catat blokir AKTIF; jangan hapus jejak pemicunya.
    blocked.set(`${kind}:${toolId}`, Date.now() + COOLDOWN_MS);

    throw new DamarError({
        code: kind === "call" ? "LOOP_DETECTED" : "REPEATED_FAILURE",
        message:
            `Tool "${toolId}" ${kind === "call"
                ? `dipanggil ${count}× dengan argumen yang sama`
                : `gagal ${count}× dengan penyebab yang sama`} dalam window. ` +
            `Ditahan ${Math.round(COOLDOWN_MS / 1000)} detik — ulangi pola sama tidak akan berhasil.`,
        severity: "info",
        retryable: false,
        cause: kind === "call" ? "Pengulangan identik terdeteksi" : "Kegagalan berulang terdeteksi",
        recovery: recovery ??
            "Ubah pendekatan: periksa asumsi, ganti argumen, pakai tool lain, atau tanyakan pengguna.",
        details: { tool: toolId, repeats: count }
    });

}

function formatScope(scopeOrExec = "global") {
    if (typeof scopeOrExec === "string") {
        const s = scopeOrExec.trim();
        return s || "global";
    }
    if (!scopeOrExec || typeof scopeOrExec !== "object") return "global";
    const base = String(scopeOrExec.sessionId ?? scopeOrExec.principalId ?? "global").trim() || "global";
    const rawWs = scopeOrExec.workspace ?? scopeOrExec.root ?? scopeOrExec.cwd ?? null;
    if (typeof rawWs === "string" && rawWs.trim()) {
        const norm = path.resolve(rawWs.trim()).toLowerCase();
        const wsHash = crypto.createHash("sha1").update(norm).digest("hex").slice(0, 12);
        return `${base}|ws:${wsHash}`;
    }
    return base;
}

/**
 * Dipanggil SEBELUM eksekusi.
 * @param {string} toolId
 * @param {object} args
 * @param {string|object} [scope] identitas sesi/principal (atau objek { sessionId, workspace });
 *                         default "global" hanya untuk pemanggil non-interaktif.
 */
function assertNotLooping(toolId, args, scope = "global") {

    const now = Date.now();
    const resolvedScope = formatScope(scope);
    const key = `${resolvedScope}::${toolId}:${hash(args)}`;

    // Sticky block aktif? → tolak tanpa mencatat ulang.
    const until = blocked.get(`call:${key}`) ?? 0;

    if (now < until) {
        throw new DamarError({
            code: "LOOP_DETECTED",
            message:
                `Tool "${toolId}" masih ditahan ${Math.ceil((until - now) / 1000)}s ` +
                "oleh rem kebuntuan yang baru saja terpicu.",
            severity: "info",
            retryable: false,
            recovery: "Ganti pendekatan atau tunggu masa tenggang berlalu."
        });
    }

    const recent = prune(calls, key, now);

    if (recent.length >= SAME_CALL_LIMIT) {
        throwLoop(key, "call", recent.length);
    }

    calls.set(key, [...recent, now]);

}

/**
 * Dipanggil SESUDAH eksekusi gagal. Melempar bila error identik
 * menumpuk dalam window — DAN hasilnya sticky.
 */
function recordFailure(toolId, error, scope = "global") {

    const now = Date.now();
    const code = error?.code ?? error?.message?.slice(0, 60) ?? "unknown";
    const resolvedScope = formatScope(scope);
    const key = `${resolvedScope}::${toolId}:${hash(code)}`;

    const until = blocked.get(`error:${key}`) ?? 0;

    if (now < until) {
        return;   // sudah ditahan; jangan tumpuk error kedua
    }

    const recent = prune(errors, key, now);

    if (recent.length >= SAME_ERROR_LIMIT) {
        throwLoop(key, "error", recent.length,
            "Diagnosis akar masalah dulu, ganti tool, atau laporkan ke pengguna.");
    }

    errors.set(key, [...recent, now]);

}

/**
 * Kosongkan jejak SATU scope saja (H11).
 *
 * Scope wajib eksplisit: reset() tanpa scope TIDAK membersihkan apa pun
 * (dulu default-nya global reset — bug H4 yang bisa menghapus rem
 * kebuntuan sesi lain secara tidak sengaja). Pembersihan global yang
 * memang disengaja harus lewat resetAll().
 */
function reset(scope) {

    if (typeof scope !== "string" || !scope.trim()) {
        throw new DamarError({
            code: "INVALID_LOOPGUARD_SCOPE",
            message:
                "loopGuard.reset() butuh scope eksplisit (sessionId/principalId). " +
                "Gunakan resetAll() bila memang ingin membersihkan semua sesi.",
            severity: "warn",
            retryable: false,
            recovery: "Sertakan scope, atau panggil resetAll() secara sadar."
        });
    }

    const resolved = scope.trim();
    const prefix = `${resolved}::`;
    const wsPrefix = `${resolved}|ws:`;
    const matchesScope = key => key.startsWith(prefix) || key.startsWith(wsPrefix);

    for (const map of [calls, errors]) {
        for (const key of [...map.keys()]) {
            if (matchesScope(key)) map.delete(key);
        }
    }

    // Kunci blocked berbentuk `${kind}:${scope}::tool:hash` (atau `${kind}:${session}|ws:${hash}::tool:hash`) —
    // cocokkan TERSTRUKTUR per kind & batas delimiter agar tidak pernah menyentuh sesi lain.
    for (const key of [...blocked.keys()]) {
        if (
            key.startsWith(`call:${prefix}`) ||
            key.startsWith(`error:${prefix}`) ||
            key.startsWith(`call:${wsPrefix}`) ||
            key.startsWith(`error:${wsPrefix}`)
        ) {
            blocked.delete(key);
        }
    }

}

/** Pembersihan global yang EKSPLISIT — hanya untuk shutdown/test/admin. */
function resetAll() {
    calls.clear();
    errors.clear();
    blocked.clear();
}

function state() {
    return {
        trackedCalls: calls.size,
        trackedErrors: errors.size,
        activeBlocks: blocked.size,
        windowSeconds: WINDOW_MS / 1000,
        sameCallLimit: SAME_CALL_LIMIT,
        sameErrorLimit: SAME_ERROR_LIMIT,
        cooldownMs: COOLDOWN_MS
    };
}

module.exports = { assertNotLooping, recordFailure, reset, resetAll, state, formatScope };

