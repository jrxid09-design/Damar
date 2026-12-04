/**
 * Pengelola sesi browser untuk plugin browser Damar.
 *
 * Prinsip:
 * - Playwright dimuat LAZY (require di dalam fungsi, pola yang sama
 *   dengan pemuatan JSZip di plugin archive): bila modul belum
 *   terpasang, tool mengembalikan error berisi langkah setup, bukan
 *   crash. Chromium TIDAK diunduh oleh plugin ini; provisioninya
 *   urusan setup Damar.
 * - Profil browser SELALU profil khusus Damar di bawah folder data
 *   Damar — terpisah mutlak dari profil browser pribadi pengguna.
 *   Path profil di luar folder data Damar (atau di dalam folder
 *   profil browser pribadi yang dikenal) DITOLAK.
 * - URL yang boleh dikunjungi hanya http/https ke host publik: loopback,
 *   jaringan privat, link-local/metadata, dan nama host lokal ditolak di
 *   validateUrl, di resolusi DNS, di setiap permintaan http(s) halaman
 *   (route konteks) dan WebSocket (routeWebSocket), dan pada URL akhir
 *   halaman (redirect) sebelum isi dibaca. WebRTC dihapus dari halaman
 *   dan UDP-nya dimatikan, preconnect/prefetch DNS dimatikan.
 * - Cookie/storage tidak pernah dibaca atau diekspor ke hasil tool.
 */

const dns = require("dns");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const ssrf = require("../../../core/safety/ssrfGuard.js");

const DEFAULT_NAV_TIMEOUT_MS = 30000;
const MAX_EXTRACT_CHARS = 50000;

const SETUP_ERROR =
    "Modul 'playwright-core' belum terpasang, jadi browser Damar belum " +
    "bisa dijalankan. Setup Damar memasangnya: jalankan 'npm install' " +
    "lalu 'npm run setup:browser' (Chromium resmi Chrome for Testing, " +
    "diverifikasi SHA-256) di folder produk Damar, lalu mulai ulang " +
    "Damar. Plugin tidak mengunduh apa pun sendiri.";

/** name -> { context, profileDir, headless, activeIndex, createdAt } */
const sessions = new Map();

/**
 * Muat Playwright secara lazy. Jalur produk memakai 'playwright-core'
 * (dipasang npm install; Chromium dari setup-browser); paket 'playwright'
 * penuh tetap diterima bila kebetulan terpasang.
 */
function loadPlaywright() {

    try {

        return require("playwright");

    } catch (errPlaywright) {

        try {

            return require("playwright-core");

        } catch (errCore) {

            throw new Error(SETUP_ERROR);

        }

    }

}

/**
 * Chromium yang dipasang setup Damar (scripts/setup-browser.js,
 * diverifikasi SHA-256) di data/browser/chrome/chrome.exe folder
 * produk. null bila belum dipasang (Playwright lalu memakai biner
 * miliknya sendiri bila ada).
 */
function setupChromium() {

    const exe = path.join(__dirname, "..", "..", "..", "..",
        "data", "browser", "chrome", "chrome.exe");

    return fs.existsSync(exe) ? exe : null;

}

/** Folder data Damar: env DAMAR_DATA_DIR > context > ~/.damar. */
function resolveDataDir(context) {

    const fromContext = context
        ? (context.dataDir || context.damarDataDir)
        : null;

    const raw = process.env.DAMAR_DATA_DIR
        || fromContext
        || path.join(os.homedir(), ".damar");

    return path.resolve(raw);

}

function isInsidePath(candidate, parent) {

    const rel = path.relative(parent, candidate);

    return rel === ""
        || (!rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));

}

/** Folder profil browser pribadi yang dikenal — tidak boleh disentuh. */
const PERSONAL_PROFILE_PARTS = [
    ".config/google-chrome",
    ".config/chromium",
    ".config/BraveSoftware",
    ".mozilla",
    "snap/chromium",
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/Chromium",
    "Library/Application Support/Firefox",
    "AppData/Local/Google/Chrome/User Data",
    "AppData/Local/Chromium/User Data",
    "AppData/Local/Microsoft/Edge/User Data",
    "AppData/Roaming/Mozilla/Firefox"
];

function assertNotPersonalProfile(candidate) {

    const home = os.homedir();

    for (const rel of PERSONAL_PROFILE_PARTS) {

        const personal = path.resolve(home, ...rel.split("/"));

        if (isInsidePath(candidate, personal)) {

            throw new Error(
                "Path profil berada di dalam folder profil browser " +
                `pribadi pengguna (${personal}). Plugin browser hanya ` +
                "boleh memakai profil khusus Damar di bawah folder " +
                "data Damar."
            );

        }

    }

}

function sanitizeSessionName(name) {

    const clean = String(name || "default")
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .slice(0, 64);

    return clean || "default";

}

/**
 * Tentukan folder profil persisten untuk satu sesi dan validasi
 * penjaganya. DAMAR_BROWSER_PROFILE boleh mengarahkan profil, tetapi
 * tetap harus berada di bawah folder data Damar.
 */
function resolveProfileDir(context, sessionName) {

    const dataDir = resolveDataDir(context);

    let candidate;

    if (process.env.DAMAR_BROWSER_PROFILE) {

        candidate = path.resolve(process.env.DAMAR_BROWSER_PROFILE);

    } else {

        candidate = path.join(
            dataDir,
            "browser-profiles",
            sanitizeSessionName(sessionName)
        );

    }

    if (!isInsidePath(candidate, dataDir)) {

        throw new Error(
            `Path profil browser (${candidate}) berada di luar folder ` +
            `data Damar (${dataDir}). Profil browser Damar wajib ` +
            "tinggal di bawah folder data Damar; atur lewat env " +
            "DAMAR_DATA_DIR / DAMAR_BROWSER_PROFILE yang menunjuk ke " +
            "dalam folder data Damar."
        );

    }

    assertNotPersonalProfile(candidate);

    return candidate;

}

/** Hanya http/https yang boleh dikunjungi. */
function validateUrl(rawUrl) {

    let parsed;

    try {

        parsed = new URL(String(rawUrl));

    } catch (err) {

        throw new Error(`URL tidak sah: "${rawUrl}".`);

    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {

        throw new Error(
            `Skema URL "${parsed.protocol}" ditolak. Browser Damar ` +
            "hanya membuka http:// dan https:// (file:, javascript:, " +
            "data:, dan skema lain dilarang)."
        );

    }

    // AUDIT3-008: parser URL sudah menormalisasi bentuk numerik/obfuscated
    // (2130706433, 0x7f.1, 0177.0.0.1 -> 127.0.0.1), lalu kelas alamat
    // dinilai dengan ssrfGuard produk.
    const reason = allowListed(parsed) ? null : forbiddenHostReason(hostOf(parsed));

    if (reason) {
        throw new Error(refusal(hostOf(parsed), reason));
    }

    return parsed.href;

}

function hostOf(parsed) {

    return parsed.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");

}

/**
 * Pengecualian eksplisit Owner: env DAMAR_BROWSER_ALLOW_HOSTS (daftar
 * "host" atau "host:port" dipisah koma; bawaan kosong = tidak ada).
 * Konvensi env yang sama dengan DAMAR_BROWSER_PROFILE/_EXECUTABLE.
 */
function allowListed(parsed) {

    const allowed = String(process.env.DAMAR_BROWSER_ALLOW_HOSTS || "")
        .split(",").map(s => s.trim().toLowerCase().replace(/^\[|\]$/g, "")).filter(Boolean);

    if (allowed.length === 0) return false;

    const host = hostOf(parsed);
    const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");

    return allowed.includes(host) || allowed.includes(`${host}:${port}`);

}

/** null bila host boleh; selain itu alasan penolakan. */
function forbiddenHostReason(host) {

    if (net.isIP(host)) {
        const klass = ssrf.addressClass(host);
        return klass === "public" ? null : `alamat ${klass}`;
    }

    if (ssrf.forbiddenPublicHostname(host)) {
        return "nama host lokal/metadata";
    }

    return null;

}

function refusal(host, reason) {

    return `Host "${host}" ditolak (${reason}). Browser Damar tidak membuka ` +
        "loopback, jaringan privat, link-local/metadata, atau nama host " +
        "lokal. Pengecualian hanya lewat DAMAR_BROWSER_ALLOW_HOSTS yang " +
        "diatur Owner.";

}

/** validateUrl + resolusi DNS: SEMUA alamat hasil resolve wajib publik. */
async function assertUrlAllowed(rawUrl) {

    const href = validateUrl(rawUrl);
    const parsed = new URL(href);
    const host = hostOf(parsed);

    if (allowListed(parsed) || net.isIP(host)) return href;

    let resolved;

    try {
        resolved = await dns.promises.lookup(host, { all: true, verbatim: true });
    } catch {
        return href;   // tidak ter-resolve: navigasi akan gagal sendiri
    }

    for (const entry of resolved) {
        const klass = ssrf.addressClass(entry.address);
        if (klass !== "public") {
            throw new Error(refusal(host, `me-resolve ke ${entry.address}, kelas ${klass}`));
        }
    }

    return href;

}

/**
 * Halaman yang sudah terbuka (mis. hasil redirect atau navigasi dari
 * isi halaman) tidak boleh berada di host terlarang. Bila ya: tab
 * dikosongkan ke about:blank dan galat dilempar, sehingga isinya tidak
 * pernah dibaca extract/screenshot.
 */
async function assertPageAllowed(page) {

    const current = page.url();

    if (!/^https?:/i.test(current)) return;

    try {
        await assertUrlAllowed(current);
    } catch (err) {
        await page.goto("about:blank").catch(() => {});
        throw err;
    }

}

/**
 * AUDIT4-005: kanal non-HTTP halaman tidak lewat route http(s). Flag
 * peluncuran mematikan UDP WebRTC tanpa proxy, prediksi/preconnect
 * jaringan, dan prefetch DNS; ditaruh SESUDAH argumen pemanggil supaya
 * selalu menang. Argumen pemanggil yang menyentuh jaringan, resolver,
 * WebRTC, fitur, atau keamanan web ditolak.
 */
const NETWORK_HARDENING_ARGS = [
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--disable-features=NetworkPrediction,WebRtcHideLocalIpsWithMdns",
    "--dns-prefetch-disable"
];

const FORBIDDEN_LAUNCH_ARG = /^--?(proxy|no-proxy|host-resolver|host-rules|webrtc|force-webrtc|enforce-webrtc|disable-features|enable-features|dns-prefetch|disable-web-security|remote-debugging|user-data-dir|ignore-certificate|allow-running-insecure|unsafely|load-extension|disable-extensions-except|enable-blink-features|disable-blink-features)/i;

/**
 * Preferensi profil Damar: prediksi jaringan "never" (2), sehingga
 * <link rel=preconnect> halaman tidak membuka koneksi di luar route.
 */
function disableNetworkPrediction(profileDir) {

    const file = path.join(profileDir, "Default", "Preferences");
    let prefs = {};

    try { prefs = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch {}

    prefs.net = { ...(prefs.net || {}), network_prediction_options: 2 };

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(prefs));

}

function launchArgsFor(callerArgs) {

    const own = (callerArgs || []).map(String);
    const bad = own.filter(a => FORBIDDEN_LAUNCH_ARG.test(a.trim()));

    if (bad.length) {
        throw new Error(
            `launchArgs ditolak: ${bad.join(" ")}. Argumen jaringan/resolver/WebRTC/fitur/keamanan ` +
            "browser dikunci oleh penjaga SSRF Damar."
        );
    }

    return [...own, ...NETWORK_HARDENING_ARGS];

}

/**
 * Penjaga jaringan konteks: setiap permintaan http(s) halaman dinilai
 * lewat route; WebSocket (ws/wss) dinilai lewat routeWebSocket dan
 * ditutup bila tujuannya terlarang; RTCPeerConnection dihapus dari
 * halaman. Batas yang tersisa (ditulis jujur): penilaian memakai
 * resolusi DNS Node lalu Chromium/Playwright menyambung dengan resolusi
 * sendiri, jadi DNS rebinding di antara keduanya tidak tertutup penuh.
 */
async function guardRequests(browserContext) {

    if (typeof browserContext.routeWebSocket === "function") {
        await browserContext.routeWebSocket(/.*/, async ws => {
            try {
                await assertUrlAllowed(ws.url().replace(/^ws(s?):/i, "http$1:"));
            } catch {
                return ws.close({ code: 1008, reason: "blocked by Damar SSRF guard" });
            }
            ws.connectToServer();
        });
    }

    await browserContext.addInitScript(() => {
        for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "RTCIceCandidate"]) {
            try { Object.defineProperty(window, k, { value: undefined, configurable: false, writable: false }); } catch {}
        }
    });

    await browserContext.route("**/*", async route => {

        const url = route.request().url();

        if (!/^https?:/i.test(url)) return route.continue();

        try {
            await assertUrlAllowed(url);
        } catch {
            return route.abort("blockedbyclient");
        }

        // Target redirect TIDAK melewati route lagi di Playwright, jadi
        // respons diambil tanpa mengikuti redirect; Location dinilai dulu
        // dan baru diserahkan ke browser (yang lalu meminta hop berikutnya
        // lewat route ini juga).
        let response;

        try {
            response = await route.fetch({ maxRedirects: 0 });
        } catch {
            return route.abort("failed").catch(() => {});
        }

        const location = response.headers()["location"];

        if (response.status() >= 300 && response.status() < 400 && location) {
            try {
                await assertUrlAllowed(new URL(location, url).href);
            } catch {
                return route.abort("blockedbyclient");
            }
        }

        return route.fulfill({ response });

    });

}

function sessionNameOf(args) {

    return sanitizeSessionName(args && args.session);

}

function getSession(name) {

    const session = sessions.get(name);

    if (!session) {

        throw new Error(
            `Sesi browser "${name}" belum dibuka. Panggil ` +
            "browser_open terlebih dahulu."
        );

    }

    return session;

}

/** Daftar tab hidup dibaca langsung dari konteks (tidak basi). */
function livePages(session) {

    return session.context.pages();

}

function activePage(session) {

    const pages = livePages(session);

    if (pages.length === 0) {

        throw new Error("Sesi browser tidak memiliki tab terbuka.");

    }

    if (session.activeIndex >= pages.length) {

        session.activeIndex = pages.length - 1;

    }

    if (session.activeIndex < 0) {

        session.activeIndex = 0;

    }

    return pages[session.activeIndex];

}

function pageAt(session, index) {

    const pages = livePages(session);

    if (index === undefined || index === null) {

        return activePage(session);

    }

    const idx = Number(index);

    if (!Number.isInteger(idx) || idx < 0 || idx >= pages.length) {

        throw new Error(
            `Indeks tab ${index} di luar jangkauan (ada ${pages.length} tab).`
        );

    }

    return pages[idx];

}

/**
 * Buka sesi baru (konteks persisten). Bila sesi dengan nama yang
 * sama sudah ada, kembalikan sesi itu apa adanya.
 */
async function openSession(context, name, options = {}) {

    if (sessions.has(name)) {

        return { session: sessions.get(name), reused: true };

    }

    const playwright = loadPlaywright();

    const profileDir = resolveProfileDir(context, name);

    fs.mkdirSync(profileDir, { recursive: true });

    disableNetworkPrediction(profileDir);

    const headless = options.headless !== undefined
        ? options.headless === true
        : !(context && context.headless === false);

    const executablePath = options.executablePath
        || process.env.DAMAR_BROWSER_EXECUTABLE
        || setupChromium()
        || undefined;

    const launchArgs = launchArgsFor(
        Array.isArray(options.launchArgs) ? options.launchArgs : []
    );

    const browserContext = await playwright.chromium
        .launchPersistentContext(profileDir, {
            headless,
            executablePath,
            args: launchArgs,
            acceptDownloads: false
        });

    await guardRequests(browserContext);

    browserContext.setDefaultNavigationTimeout(DEFAULT_NAV_TIMEOUT_MS);
    browserContext.setDefaultTimeout(DEFAULT_NAV_TIMEOUT_MS);

    const session = {
        context: browserContext,
        profileDir,
        headless,
        activeIndex: 0,
        createdAt: new Date().toISOString()
    };

    sessions.set(name, session);

    browserContext.on("close", () => {

        if (sessions.get(name) === session) {

            sessions.delete(name);

        }

    });

    return { session, reused: false };

}

async function closeSession(name) {

    const session = sessions.get(name);

    if (!session) {

        return false;

    }

    sessions.delete(name);

    await session.context.close();

    return true;

}

async function closeAllSessions() {

    const names = [...sessions.keys()];

    for (const name of names) {

        await closeSession(name);

    }

    return names.length;

}

/** Ringkasan tab untuk hasil tool (tanpa data sensitif apa pun). */
async function describeTabs(session) {

    const pages = livePages(session);
    const tabs = [];

    for (let i = 0; i < pages.length; i++) {

        tabs.push({
            index: i,
            url: pages[i].url(),
            title: await pages[i].title().catch(() => ""),
            active: i === session.activeIndex
        });

    }

    return tabs;

}

module.exports = {
    DEFAULT_NAV_TIMEOUT_MS,
    MAX_EXTRACT_CHARS,
    loadPlaywright,
    resolveDataDir,
    resolveProfileDir,
    validateUrl,
    assertUrlAllowed,
    assertPageAllowed,
    sessionNameOf,
    getSession,
    openSession,
    closeSession,
    closeAllSessions,
    livePages,
    activePage,
    pageAt,
    describeTabs
};
