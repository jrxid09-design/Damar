"use strict";

/**
 * harnessCatalog — Loader data-driven untuk katalog harness siap-connect
 * (ADDENDUM-15). Semua definisi harness disimpan di harnessCatalog.json
 * (bukan hardcode di UI), lalu diproyeksikan dengan endpoint MCP Damar
 * yang nyata dan status sesi worker aktif dari workerHub.
 */

const fs = require("node:fs");
const path = require("node:path");

const CATALOG_PATH = path.join(__dirname, "harnessCatalog.json");

function loadHarnessCatalog(catalogPath = CATALOG_PATH) {
    const raw = fs.readFileSync(catalogPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.entries)) {
        throw new Error("HARNESS_CATALOG_INVALID: berkas katalog harus memiliki array entries.");
    }
    return parsed;
}

function interpolate(str, endpoint, token) {
    if (typeof str !== "string") return str;
    let out = str.replace(/\{\{ENDPOINT\}\}/g, endpoint);
    if (typeof token === "string" && token.trim()) {
        out = out.replace(/<DAMAR_TOKEN>/g, token.trim());
    }
    return out;
}

function resolveHarnessCatalog({
    endpoint = null,
    token = null,
    sessions = [],
    catalogPath = CATALOG_PATH,
    iconBaseUrl = "/control/assets/harnesses/",
} = {}) {
    const catalog = loadHarnessCatalog(catalogPath);
    const resolvedEndpoint = (typeof endpoint === "string" && endpoint.trim())
        ? endpoint.trim()
        : (catalog.defaultEndpoint || "http://127.0.0.1:29623/mcp");

    const activeSessions = Array.isArray(sessions) ? sessions : [];

    const entries = catalog.entries.map((entry) => {
        const matched = activeSessions.filter((s) => s && s.harness === entry.id);
        const live = matched.filter((s) => s.state && s.state !== "disconnected");
        const connectionStatus = live.length > 0 ? live[0].state : (matched.length > 0 ? "disconnected" : "not_connected");

        return {
            id: entry.id,
            name: entry.name,
            vendor: entry.vendor,
            iconUrl: iconBaseUrl + entry.iconFile,
            iconFile: entry.iconFile,
            iconTone: entry.iconTone || "color",
            iconSource: entry.iconSource || null,
            transport: entry.transport || "streamable-http",
            endpoint: resolvedEndpoint,
            supportsMcpClient: entry.supportsMcpClient || "yes",
            configPath: entry.configPath || null,
            cliCommand: interpolate(entry.cliCommand || null, resolvedEndpoint, token),
            configFormat: entry.configFormat || "json",
            configSnippet: interpolate(entry.configSnippet || "", resolvedEndpoint, token),
            steps: Array.isArray(entry.steps) ? entry.steps.map((s) => interpolate(s, resolvedEndpoint, token)) : [],
            docSource: entry.docSource || null,
            verificationStatus: entry.verificationStatus === "verified" ? "verified" : "unverified",
            verificationNote: entry.verificationNote || null,
            connectionStatus,
            connectedSessions: live.length,
            sessions: matched.map((s) => ({
                sessionId: s.sessionId,
                clientName: s.clientName,
                state: s.state,
                detail: s.detail || null,
                lastSeenAt: s.lastSeenAt || null,
                unreadNotifications: s.unreadNotifications || 0,
                pendingDelegations: s.pendingDelegations || 0,
            })),
        };
    });

    return {
        schemaVersion: catalog.schemaVersion || "damar.harness-catalog.v1",
        endpoint: resolvedEndpoint,
        totalEntries: entries.length,
        entries,
    };
}

module.exports = {
    CATALOG_PATH,
    loadHarnessCatalog,
    resolveHarnessCatalog,
};
