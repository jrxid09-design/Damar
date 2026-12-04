const express = require("express");
const path = require("path");

const pluginLoader = require("./plugins/pluginLoader");

// Load semua plugin
pluginLoader.load(
    path.join(__dirname, "plugins")
);

// Tampilkan plugin/tool yang berhasil di-load
require("./bootstrap/tools")();

const routes = require("./routes");

const app = express();

const errorHandler = require("./errors/errorHandler");

app.use(require("./middleware/cors"));

// Batas dinaikkan karena frame kamera dikirim sebagai base64
// untuk keperluan vision.
app.use(express.json({ limit: "25mb" }));

// R5 Lifecycle Admission Gate: reject incoming requests once terminal teardown begins
const { isAdmissionAllowed, getLifecycleState } = require("./serverLifecycle");
app.use((req, res, next) => {
    if (!isAdmissionAllowed()) {
        res.setHeader("Connection", "close");
        return res.status(503).json({
            error: "Server is shutting down",
            code: "SERVER_SHUTTING_DOWN",
            phase: getLifecycleState()
        });
    }
    next();
});

// Permukaan Console: token = kredensial pemilik → peran superadmin
// HANYA setelah autentikasi sukses (identitas berprovenance dari
// tokenGuard; tanpa token permukaan terkunci — fail-closed C2).
const { tokenGuard } = require("./core/auth/tokenCompare");
// Owner Trust (Wave 5 Lane 4): mint per-request console provenance so the
// trust domain can authenticate the console surface from transport-owned
// evidence minted at real ingress (never from caller payloads).
const { ensureCanonicalComposed } = require("./authority/ownerTrustComposition");
const ownerTrustProvenance = (async () => {
    try {
        const comp = await ensureCanonicalComposed();
        return comp.ingress.consoleProvenanceMiddleware();
    } catch { return null; }
})();
app.use("/api/v1/console",
    (req, res, next) => {
        Promise.resolve(ownerTrustProvenance).then((mw) => {
            if (typeof mw === "function") return mw(req, res, next);
            next();
        }).catch(next);
    });
app.use("/api/v1/console",
    tokenGuard({ roleWhenAuthenticated: "superadmin", surface: "console" }));

require("./presence-ui/serve").attachPresence(app);
app.use("/", routes);

// Endpoint MCP (Fondasi24 WS1): sumber kebenaran tunggal MCP adalah desktop Core
// pada 127.0.0.1:29623 (/mcp). Daemon port 3000 meneruskan permintaan /mcp ke Core
// agar klien lama tetap tersambung ke satu server MCP tunggal.
app.use("/mcp", async (req, res) => {
    const corePort = Number(process.env.DAMAR_CORE_PORT || 29623);
    const target = `http://127.0.0.1:${corePort}${req.originalUrl}`;
    try {
        const headers = {};
        if (req.headers.authorization) headers.authorization = req.headers.authorization;
        if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"];
        if (req.headers["mcp-session-id"]) headers["mcp-session-id"] = req.headers["mcp-session-id"];
        if (req.headers.accept) headers.accept = req.headers.accept;
        const init = { method: req.method, headers, signal: AbortSignal.timeout(15000) };
        if (req.method !== "GET" && req.method !== "HEAD" && req.body !== undefined) {
            init.body = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
        }
        const upstream = await fetch(target, init);
        const sid = upstream.headers.get("mcp-session-id");
        if (sid) res.setHeader("Mcp-Session-Id", sid);
        const ct = upstream.headers.get("content-type");
        if (ct) res.setHeader("Content-Type", ct);
        const www = upstream.headers.get("www-authenticate");
        if (www) res.setHeader("WWW-Authenticate", www);
        const text = await upstream.text();
        res.status(upstream.status).send(text);
    } catch {
        res.status(503).json({ ok: false, error: "CORE_MCP_UNAVAILABLE", target });
    }
});

// Endpoint OpenAI-compatible (/v1/chat/completions) — jembatan otak
// Damar untuk klien OpenAI, terutama penghuni koloni AetherGenesis
// (Nyx, Viel, NODEK-01) lewat aether-entities/lib/mind.js. Otak penuh:
// system prompt, memori, keadaan batin, tool-calling loop.
app.use("/v1", require("./routes/v1openai"));

const response = require("./utils/response");

app.use((req, res) => {
    response.error(res, "Route not found", 404);
});

app.use(errorHandler);

module.exports = app;
