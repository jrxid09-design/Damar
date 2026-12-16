"use strict";

/**
 * workerHub — Registry sesi worker MCP aktif, kotak masuk notifikasi T5,
 * dan antrean delegasi Damar -> worker MCP (ADDENDUM-14 / OE-22).
 *
 * Prinsip keselamatan:
 *   - Semua pesan masuk dari worker eksternal divalidasi lewat pagar
 *     agentfed (validatePayload + assertNotSelfElevation) dan selalu
 *     berlabel tier "T5" / corroborated: false (tidak pernah menjadi
 *     otoritas).
 *   - Semua payload delegasi keluar dari Damar ke worker eksternal
 *     melewati redactor egress agentfed (makeEgress().send) agar
 *     rahasia/kredensial internal tidak pernah menyeberang.
 *   - Sesi yang diam melewati staleMs dianggap terputus secara jujur.
 */

const crypto = require("node:crypto");
const { validatePayload, assertNotSelfElevation } = require("../agentfed/message");
const { makeEgress } = require("../agentfed/egress");

const ALLOWED_NOTIFICATION_KINDS = Object.freeze(["progress", "done", "needs_decision", "error", "info"]);
const ALLOWED_DELEGATION_STATUSES = Object.freeze(["running", "completed", "failed", "needs_decision"]);
const DEFAULT_STALE_MS = 15 * 60 * 1000;
const DEFAULT_EXPIRE_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 64;
const MAX_NOTIFICATIONS = 100;
const MAX_DELEGATIONS = 100;

function cleanText(value, maxLen = 200) {
    if (typeof value !== "string") return "";
    return value.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim().slice(0, maxLen);
}

function detectHarnessId(clientName) {
    const raw = cleanText(clientName, 80).toLowerCase();
    if (!raw) return "generic";
    if (raw.includes("claude")) return "claude-code";
    if (raw.includes("codex")) return "codex";
    if (raw.includes("antigravity") || raw.includes("agy")) return "antigravity";
    if (raw.includes("opencode") || raw.includes("open-code")) return "opencode";
    if (raw.includes("hermes")) return "hermes";
    if (raw.includes("deepseek")) return "deepseek";
    if (raw.includes("kimi")) return "kimi-code";
    if (raw.includes("zcode") || raw.includes("z-code")) return "zcode";
    if (raw === "dot" || raw.startsWith("dot-") || raw.startsWith("dot ") || raw.includes("dot-cli")) return "dot";
    if (raw === "muse" || raw.startsWith("muse-") || raw.startsWith("muse ") || raw.includes("muse-agent")) return "muse";
    return "generic";
}

function createWorkerHub({
    now = () => Date.now(),
    staleMs = DEFAULT_STALE_MS,
    expireMs = DEFAULT_EXPIRE_MS,
} = {}) {
    const sessions = new Map();
    const notifications = [];
    const delegations = [];
    const egress = makeEgress();

    function prune(ts = now()) {
        for (const [sid, s] of sessions.entries()) {
            const age = ts - s.lastSeenAt;
            if (s.disconnectedAt !== null && ts - s.disconnectedAt > expireMs) {
                sessions.delete(sid);
                continue;
            }
            if (s.disconnectedAt === null && age > staleMs) {
                s.state = "disconnected";
                s.disconnectedAt = ts;
            }
        }
        while (sessions.size > MAX_SESSIONS) {
            const oldestKey = sessions.keys().next().value;
            if (!oldestKey) break;
            sessions.delete(oldestKey);
        }
    }

    function countUnreadFor(sessionId) {
        let count = 0;
        for (const n of notifications) {
            if (n.sessionId === sessionId && !n.read) count++;
        }
        return count;
    }

    function countPendingDelegationsFor(sessionId) {
        let count = 0;
        for (const d of delegations) {
            if (d.sessionId === sessionId && (d.state === "queued" || d.state === "delivered" || d.state === "running")) {
                count++;
            }
        }
        return count;
    }

    function serializeSession(s) {
        return {
            sessionId: s.sessionId,
            workerId: s.workerId,
            clientName: s.clientName,
            clientVersion: s.clientVersion,
            harness: s.harness,
            protocolVersion: s.protocolVersion,
            authRole: s.authRole,
            agentId: s.agentId,
            state: s.state,
            detail: s.detail,
            connectedAt: s.connectedAt,
            lastSeenAt: s.lastSeenAt,
            disconnectedAt: s.disconnectedAt,
            unreadNotifications: countUnreadFor(s.sessionId),
            pendingDelegations: countPendingDelegationsFor(s.sessionId),
        };
    }

    function registerSession({
        sessionId = null,
        clientInfo = null,
        protocolVersion = "2024-11-05",
        authRole = "user",
        agentId = null,
    } = {}) {
        const ts = now();
        prune(ts);
        const sid = cleanText(sessionId, 80) || ("mcp-" + crypto.randomUUID());
        const clientName = cleanText(clientInfo?.name, 80) || "MCP Client";
        const clientVersion = cleanText(clientInfo?.version, 40) || null;
        const harness = detectHarnessId(clientName);
        const prev = sessions.get(sid);
        const rec = {
            sessionId: sid,
            workerId: prev?.workerId || (harness + ":" + sid.slice(0, 12)),
            clientName,
            clientVersion,
            harness,
            protocolVersion: cleanText(protocolVersion, 32) || "2024-11-05",
            authRole: cleanText(authRole, 24) || "user",
            agentId: cleanText(agentId, 80) || prev?.agentId || null,
            state: "connected",
            detail: prev?.detail || null,
            connectedAt: prev?.connectedAt || ts,
            lastSeenAt: ts,
            disconnectedAt: null,
        };
        sessions.set(sid, rec);
        return serializeSession(rec);
    }

    function touchSession(sessionId) {
        if (typeof sessionId !== "string" || !sessionId) return null;
        const s = sessions.get(sessionId);
        if (!s) return null;
        s.lastSeenAt = now();
        if (s.state === "disconnected") {
            s.state = "connected";
            s.disconnectedAt = null;
        }
        return serializeSession(s);
    }

    function disconnectSession(sessionId) {
        if (typeof sessionId !== "string" || !sessionId) return false;
        const s = sessions.get(sessionId);
        if (!s) return false;
        const ts = now();
        s.state = "disconnected";
        s.disconnectedAt = ts;
        s.lastSeenAt = ts;
        return true;
    }

    function recordNotification({ sessionId, kind = "info", title = "", message = "", detail = null, meta = null } = {}) {
        const ts = now();
        prune(ts);
        const s = typeof sessionId === "string" ? sessions.get(sessionId) : null;
        if (!s || s.state === "disconnected") {
            const err = new Error("WORKER_SESSION_NOT_FOUND: sesi MCP belum terdaftar atau sudah terputus.");
            err.code = "WORKER_SESSION_NOT_FOUND";
            throw err;
        }
        const safeKind = ALLOWED_NOTIFICATION_KINDS.includes(kind) ? kind : null;
        if (!safeKind) {
            const err = new Error("NOTIFICATION_KIND_INVALID: kind harus salah satu dari " + ALLOWED_NOTIFICATION_KINDS.join(", "));
            err.code = "NOTIFICATION_KIND_INVALID";
            throw err;
        }
        const cleanTitle = cleanText(title, 120);
        const cleanMsg = cleanText(message, 400);
        if (!cleanTitle && !cleanMsg) {
            const err = new Error("NOTIFICATION_EMPTY: title atau message wajib diisi.");
            err.code = "NOTIFICATION_EMPTY";
            throw err;
        }
        const rawPayload = {
            kind: safeKind,
            title: cleanTitle,
            message: cleanMsg,
            detail: detail != null ? cleanText(String(detail), 600) : null,
            ...(meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {}),
        };
        // W9-L2 agentfed guard: payload size + forbid owner-state mutation keys
        validatePayload(rawPayload);
        assertNotSelfElevation(rawPayload);

        const entry = {
            id: "wnotif-" + crypto.randomUUID(),
            sessionId: s.sessionId,
            workerId: s.workerId,
            clientName: s.clientName,
            harness: s.harness,
            kind: safeKind,
            title: cleanTitle || s.clientName,
            message: cleanMsg || cleanTitle,
            detail: rawPayload.detail,
            tier: "T5",
            corroborated: false,
            at: ts,
            read: false,
        };
        notifications.push(entry);
        while (notifications.length > MAX_NOTIFICATIONS) notifications.shift();

        s.lastSeenAt = ts;
        s.detail = (cleanTitle || cleanMsg).slice(0, 120);
        if (safeKind === "progress") s.state = "running";
        else if (safeKind === "needs_decision") s.state = "waiting";
        else if (safeKind === "done") s.state = "done";
        else if (safeKind === "error") s.state = "failed";
        else if (s.state === "disconnected") s.state = "connected";

        return entry;
    }

    function ackNotifications({ ids = null, sessionId = null } = {}) {
        let updated = 0;
        const idSet = Array.isArray(ids) ? new Set(ids.filter((x) => typeof x === "string")) : null;
        for (const n of notifications) {
            if (n.read) continue;
            if (idSet && !idSet.has(n.id)) continue;
            if (sessionId && n.sessionId !== sessionId) continue;
            n.read = true;
            updated++;
        }
        return { updated };
    }

    function createDelegation({ sessionId, task, context = null, priority = "normal", requestedBy = "owner" } = {}) {
        const ts = now();
        prune(ts);
        const s = typeof sessionId === "string" ? sessions.get(sessionId) : null;
        if (!s || s.state === "disconnected") {
            const err = new Error("WORKER_SESSION_NOT_CONNECTED: target sesi MCP tidak aktif.");
            err.code = "WORKER_SESSION_NOT_CONNECTED";
            throw err;
        }
        const cleanTask = cleanText(task, 1000);
        if (!cleanTask) {
            const err = new Error("DELEGATION_TASK_REQUIRED: task delegasi wajib diisi.");
            err.code = "DELEGATION_TASK_REQUIRED";
            throw err;
        }
        const safePriority = ["low", "normal", "high"].includes(priority) ? priority : "normal";
        const rawContext = context && typeof context === "object" && !Array.isArray(context)
            ? egress.send(s.workerId, context)
            : (typeof context === "string" ? cleanText(context, 1000) : null);
        // B4 agentfed egress redaction: internal secrets never cross to external workers.
        const safeOutbound = egress.send(s.workerId, { task: cleanTask, context: rawContext });

        const item = {
            id: "wdel-" + crypto.randomUUID(),
            sessionId: s.sessionId,
            workerId: s.workerId,
            clientName: s.clientName,
            harness: s.harness,
            task: safeOutbound.task,
            context: safeOutbound.context,
            priority: safePriority,
            requestedBy: cleanText(requestedBy, 40) || "owner",
            state: "queued",
            createdAt: ts,
            updatedAt: ts,
            deliveredAt: null,
            result: null,
            error: null,
        };
        delegations.push(item);
        while (delegations.length > MAX_DELEGATIONS) delegations.shift();
        return { ...item };
    }

    function pollDelegations(sessionId, { limit = 5 } = {}) {
        const ts = now();
        prune(ts);
        const s = typeof sessionId === "string" ? sessions.get(sessionId) : null;
        if (!s || s.state === "disconnected") {
            const err = new Error("WORKER_SESSION_NOT_FOUND: sesi MCP belum terdaftar atau sudah terputus.");
            err.code = "WORKER_SESSION_NOT_FOUND";
            throw err;
        }
        s.lastSeenAt = ts;
        const max = Math.max(1, Math.min(20, Number.isSafeInteger(limit) ? limit : 5));
        const picked = [];
        for (const d of delegations) {
            if (d.sessionId === s.sessionId && d.state === "queued") {
                d.state = "delivered";
                d.deliveredAt = ts;
                d.updatedAt = ts;
                picked.push({
                    id: d.id,
                    task: d.task,
                    context: d.context,
                    priority: d.priority,
                    createdAt: d.createdAt,
                });
                if (picked.length >= max) break;
            }
        }
        if (picked.length > 0) {
            s.state = "running";
            s.detail = picked[0].task.slice(0, 120);
        }
        return { sessionId: s.sessionId, delegations: picked };
    }

    function reportDelegation({ sessionId, delegationId, status = "completed", summary = "", output = null, error = null } = {}) {
        const ts = now();
        prune(ts);
        const s = typeof sessionId === "string" ? sessions.get(sessionId) : null;
        if (!s || s.state === "disconnected") {
            const err = new Error("WORKER_SESSION_NOT_FOUND: sesi MCP belum terdaftar atau sudah terputus.");
            err.code = "WORKER_SESSION_NOT_FOUND";
            throw err;
        }
        if (!ALLOWED_DELEGATION_STATUSES.includes(status)) {
            const err = new Error("DELEGATION_STATUS_INVALID: status harus " + ALLOWED_DELEGATION_STATUSES.join(", "));
            err.code = "DELEGATION_STATUS_INVALID";
            throw err;
        }
        const d = delegations.find((x) => x.id === delegationId && x.sessionId === s.sessionId);
        if (!d) {
            const err = new Error("DELEGATION_NOT_FOUND: delegasi tidak ditemukan untuk sesi ini.");
            err.code = "DELEGATION_NOT_FOUND";
            throw err;
        }
        const reportPayload = {
            delegationId: d.id,
            status,
            summary: cleanText(summary, 400),
            output: output != null ? (typeof output === "string" ? cleanText(output, 2000) : output) : null,
            error: error != null ? cleanText(String(error), 400) : null,
        };
        validatePayload(reportPayload);
        assertNotSelfElevation(reportPayload);

        d.state = status;
        d.updatedAt = ts;
        d.result = reportPayload.summary || reportPayload.output || null;
        d.error = reportPayload.error;
        s.lastSeenAt = ts;

        const notifKind = status === "completed" ? "done"
            : status === "failed" ? "error"
            : status === "needs_decision" ? "needs_decision"
            : "progress";
        const notif = recordNotification({
            sessionId: s.sessionId,
            kind: notifKind,
            title: "Delegasi " + (status === "completed" ? "selesai" : status === "failed" ? "gagal" : status === "needs_decision" ? "butuh keputusan" : "berjalan"),
            message: reportPayload.summary || d.task.slice(0, 140),
            detail: reportPayload.error || (typeof reportPayload.output === "string" ? reportPayload.output.slice(0, 300) : null),
        });

        return { delegation: { ...d }, notification: notif };
    }

    function snapshot({ nowMs = now() } = {}) {
        prune(nowMs);
        const list = [...sessions.values()]
            .map(serializeSession)
            .sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
        const connected = list.filter((s) => s.state !== "disconnected").length;
        const unreadNotifications = notifications.filter((n) => !n.read).length;
        const pendingDelegations = delegations.filter((d) => d.state === "queued" || d.state === "delivered" || d.state === "running").length;
        return {
            sessions: list,
            notifications: notifications.slice(-30).reverse(),
            delegations: delegations.slice(-30).reverse(),
            counts: {
                connected,
                totalSessions: list.length,
                unreadNotifications,
                pendingDelegations,
            },
            generatedAt: nowMs,
        };
    }

    return Object.freeze({
        registerSession,
        touchSession,
        disconnectSession,
        recordNotification,
        ackNotifications,
        createDelegation,
        pollDelegations,
        reportDelegation,
        snapshot,
    });
}

let defaultHub = null;
function getDefaultWorkerHub() {
    if (!defaultHub) defaultHub = createWorkerHub();
    return defaultHub;
}

module.exports = {
    createWorkerHub,
    getDefaultWorkerHub,
    detectHarnessId,
    ALLOWED_NOTIFICATION_KINDS,
    ALLOWED_DELEGATION_STATUSES,
};
