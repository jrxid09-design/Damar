"use strict";

const express = require("express");
const { ensureRuntimeIntegrationComposed, getRuntimeIntegrationComposition } = require("../../../integration/riProductionComposition");
const { manager: channelManager } = require("../../../channels");

const { tokenGuard } = require("../../../core/auth/tokenCompare");

const router = express.Router();

// Fail-closed W4 transport authentication boundary for all RI routes
router.use(tokenGuard({ roleWhenAuthenticated: "user", surface: "ui" }));

async function getComposition() {
    let comp = getRuntimeIntegrationComposition();
    if (!comp) {
        comp = await ensureRuntimeIntegrationComposed();
    }
    return comp;
}

// ---------------------------------------------------------------------------
// 1. COMMAND SEAM (W4 CommandClient -> /api/ui/commands)
// ---------------------------------------------------------------------------

router.post("/commands", async (req, res, next) => {
    try {
        const comp = await getComposition();
        const { kind, operation, target, payload = {}, idempotencyKey = null } = req.body || {};

        if (!kind || typeof kind !== "string") {
            return res.status(400).json({ error: "kind must be a non-empty string" });
        }
        if (!operation || typeof operation !== "string") {
            return res.status(400).json({ error: "operation must be a non-empty string" });
        }

        // B2: Approval decisions
        if (kind === "APPROVAL_DECISION" || operation === "approval.decide") {
            const approvalId = target?.approval_id || target?.approvalId || payload?.approvalId;
            if (!approvalId || typeof approvalId !== "string") {
                return res.status(400).json({ error: "target.approval_id required for approval decision" });
            }

            const decision = payload.decision;
            if (decision !== "APPROVE" && decision !== "DENY") {
                return res.status(400).json({ error: "payload.decision must be APPROVE or DENY" });
            }

            try {
                const result = await comp.decideApproval({
                    approvalId,
                    decision,
                    reason: payload.reason ?? null,
                    expectedRevision: payload.expectedRevision ?? null,
                    actor: payload.actor ?? "web_surface",
                    authenticationEvidence: payload.authenticationEvidence ?? null,
                    confirmationProof: payload.confirmationProof ?? null,
                    idempotencyKey
                });

                return res.json({
                    accepted: true,
                    operation: "approval.decide",
                    data: result
                });
            } catch (err) {
                const code = err.code || "APPROVAL_ERROR";
                const status = code === "UNKNOWN_APPROVAL" ? 404 :
                               (code === "STALE_REVISION" || code === "ALREADY_RESOLVED") ? 409 : 400;
                return res.status(status).json({
                    error: err.message,
                    code,
                    detail: err.detail ?? null
                });
            }
        }

        // B4: Notification dismissal
        if (kind === "NONCONSEQUENTIAL_COMMAND" && (operation === "notification.dismiss" || operation === "notification.acknowledge" || operation === "notification.read")) {
            const notificationId = target?.notification_id || target?.notificationId || payload?.notificationId;
            if (!notificationId || typeof notificationId !== "string") {
                return res.status(400).json({ error: "target.notification_id required" });
            }

            try {
                let rec;
                if (operation === "notification.dismiss") {
                    rec = await comp.notification.dismiss(notificationId);
                } else if (operation === "notification.acknowledge") {
                    rec = await comp.notification.acknowledge(notificationId);
                } else {
                    rec = await comp.notification.markRead(notificationId);
                }
                return res.json({
                    accepted: true,
                    operation,
                    data: rec
                });
            } catch (err) {
                const status = err.code === "UNKNOWN_NOTIFICATION" ? 404 : 400;
                return res.status(status).json({
                    error: err.message,
                    code: err.code || "NOTIFICATION_ERROR"
                });
            }
        }

        // B1: Conversation message command
        if (kind === "CONSEQUENTIAL_COMMAND" && operation === "conversation.send") {
            const text = payload.text;
            if (typeof text !== "string") {
                return res.status(400).json({ error: "payload.text must be a string" });
            }
            const channel = payload.channel || "console";
            if (!comp.host) {
                return res.status(503).json({ error: "RuntimeHost not composed" });
            }

            const reqPayload = { text };
            if (payload.authProof && typeof payload.authProof === "object") {
                const { kind, credentialId, nonce, signature } = payload.authProof;
                reqPayload.authProof = { kind, credentialId, nonce, signature };
            }

            const result = await comp.host.channels.request(channel, reqPayload);
            return res.json({
                accepted: true,
                operation: "conversation.send",
                data: result
            });
        }

        return res.status(400).json({ error: `unsupported command kind: ${kind} operation: ${operation}` });
    } catch (err) {
        next(err);
    }
});

// ---------------------------------------------------------------------------
// 2. APPROVAL READ SEAM
// ---------------------------------------------------------------------------

router.get("/approvals", async (req, res, next) => {
    try {
        const comp = await getComposition();
        const { state, limit, cursor } = req.query;
        const pageResult = await comp.approval.page({
            state: state ? String(state) : null,
            limit: limit ? Number(limit) : undefined,
            cursor: cursor ? String(cursor) : null
        });
        res.json({
            data: pageResult.items,
            nextCursor: pageResult.nextCursor
        });
    } catch (err) {
        next(err);
    }
});

router.get("/approvals/:id", async (req, res, next) => {
    try {
        const comp = await getComposition();
        const record = await comp.approval.get(req.params.id);
        if (!record) {
            return res.status(404).json({ error: `Approval '${req.params.id}' not found` });
        }
        res.json({ data: record });
    } catch (err) {
        next(err);
    }
});

// ---------------------------------------------------------------------------
// 3. MISSION READ SEAM (Canonical Mission Intelligence)
// ---------------------------------------------------------------------------

router.get("/missions", async (req, res, next) => {
    try {
        const comp = await getComposition();
        // Canonical missions are indexed in m:idx:missions via makeMissionStore
        const missionIds = (await comp.acc.getKv("mission:idx:missions")) || [];
        const items = [];
        for (const id of missionIds) {
            const m = await comp.mission.get(id);
            if (m) items.push(m);
        }
        res.json({ data: items });
    } catch (err) {
        next(err);
    }
});

router.get("/missions/:id", async (req, res, next) => {
    try {
        const comp = await getComposition();
        const mission = await comp.mission.get(req.params.id);
        if (!mission) {
            return res.status(404).json({ error: `Mission '${req.params.id}' not found` });
        }
        res.json({ data: mission });
    } catch (err) {
        next(err);
    }
});

// ---------------------------------------------------------------------------
// 4. NOTIFICATION READ / MUTATION SEAM
// ---------------------------------------------------------------------------

router.get("/notifications", async (req, res, next) => {
    try {
        const comp = await getComposition();
        const { state, sourceType, limit, cursor } = req.query;
        const pageResult = await comp.notification.page({
            state: state ? String(state) : null,
            sourceType: sourceType ? String(sourceType) : null,
            limit: limit ? Number(limit) : undefined,
            cursor: cursor ? String(cursor) : null
        });
        res.json({
            data: pageResult.items,
            nextCursor: pageResult.nextCursor
        });
    } catch (err) {
        next(err);
    }
});

router.get("/notifications/:id", async (req, res, next) => {
    try {
        const comp = await getComposition();
        const record = await comp.notification.get(req.params.id);
        if (!record) {
            return res.status(404).json({ error: `Notification '${req.params.id}' not found` });
        }
        res.json({ data: record });
    } catch (err) {
        next(err);
    }
});

router.post("/notifications/:id/dismiss", async (req, res, next) => {
    try {
        const comp = await getComposition();
        const record = await comp.notification.dismiss(req.params.id);
        res.json({
            accepted: true,
            data: record
        });
    } catch (err) {
        const status = err.code === "UNKNOWN_NOTIFICATION" ? 404 : 400;
        res.status(status).json({
            error: err.message,
            code: err.code || "NOTIFICATION_ERROR"
        });
    }
});

// ---------------------------------------------------------------------------
// 5. CONVERSATION SEAM (RI-B1)
// ---------------------------------------------------------------------------

router.get("/conversations/:id", async (req, res, next) => {
    try {
        const { id } = req.params;
        if (!id || typeof id !== "string" || !id.startsWith("dsc_")) {
            return res.status(400).json({ error: "Invalid conversation session ID: must start with dsc_" });
        }
        const turns = await channelManager.continuityHistory(id);
        res.json({
            data: {
                sessionId: id,
                turns: turns || []
            }
        });
    } catch (err) {
        next(err);
    }
});

router.post("/conversations/messages", async (req, res, next) => {
    try {
        const comp = await getComposition();
        const { text, channel = "console", authProof } = req.body || {};
        if (typeof text !== "string") {
            return res.status(400).json({ error: "text must be a string" });
        }
        if (!comp.host) {
            return res.status(503).json({ error: "RuntimeHost not composed" });
        }
        const reqPayload = { text };
        if (authProof && typeof authProof === "object") {
            const { kind, credentialId, nonce, signature } = authProof;
            reqPayload.authProof = { kind, credentialId, nonce, signature };
        }

        const result = await comp.host.channels.request(channel, reqPayload);
        res.json({ data: result });
    } catch (err) {
        next(err);
    }
});

// ---------------------------------------------------------------------------
// 6. PRESENCE / RUNTIME STATUS PROJECTION SEAM
// ---------------------------------------------------------------------------

router.get("/presence/state", async (req, res, next) => {
    try {
        const comp = await getComposition();
        if (comp.host) {
            return res.json({
                data: {
                    status: comp.host.status(),
                    health: comp.host.health()
                }
            });
        }
        res.json({
            data: {
                phase: "READY",
                healthy: true
            }
        });
    } catch (err) {
        next(err);
    }
});

// ---------------------------------------------------------------------------
// 6B. CYBER POSTURE SEAM (DCD read projection)
// ---------------------------------------------------------------------------
// Read-only projection of the single composed detection engine (comp.cyber)
// plus its security_incident notification records, for the desktop Core's
// Cyber binding (GET /api/r9/cyber there). It also carries the Werkudara
// patrol loop's genuine records and live state (comp.patrol, composed in
// riProductionComposition): the surfaces derive the patrol mode from that
// state, never from a label hardcoded on their side. No mutation route
// exists here by design: incident intake stays with the composition's own
// bridges (recordDcdIncident / transitionDcdIncident) and every cyber
// action stays behind the Authority Gate as designed.

router.get("/cyber/posture", async (req, res, next) => {
    try {
        const comp = await getComposition();
        const clean = (v, n) => (typeof v === "string" ? v.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, n) : null);
        const incidents = (typeof comp.cyber?.listIncidents === "function" ? comp.cyber.listIncidents() : []).map(i => ({
            incidentId: clean(i.incidentId, 80),
            state: clean(i.state, 40),
            sourceKind: clean(i.sourceKind, 40),
            riskLevel: clean(i.riskLevel, 20),
            summary: clean(i.summary, 300),
            createdAt: Number.isSafeInteger(i.createdAt) ? i.createdAt : null,
            historyCount: Array.isArray(i.history) ? i.history.length : 0
        })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 32);
        const byState = {};
        for (const i of incidents) byState[i.state || "UNKNOWN"] = (byState[i.state || "UNKNOWN"] || 0) + 1;
        const active = incidents.filter(i => !["RESOLVED", "CLOSED", "DISMISSED"].includes(i.state)).length;
        let notifications = [];
        try {
            const pageResult = await comp.notification.page({ sourceType: "security_incident", limit: 20 });
            notifications = (pageResult.items || []).map(n => ({
                id: clean(n.notification_id || n.id || n.sourceId, 80),
                state: clean(n.state, 40),
                event: clean(n.event, 40),
                severity: clean(n.severity, 20),
                summary: clean(n.summary, 300),
                occurredAt: Number.isSafeInteger(n.occurredAt) ? n.occurredAt : (Number.isSafeInteger(n.createdAt) ? n.createdAt : null)
            }));
        } catch {}
        let patroli = [];
        let patrolLoop = null;
        try {
            if (comp.patrol && typeof comp.patrol.recent === "function") {
                patroli = comp.patrol.recent(12).map(r => ({
                    runId: clean(r.patrolId, 48),
                    requestId: null,
                    worker: "werkudara",
                    kind: clean(r.kind, 12),
                    state: clean(r.state, 20),
                    task: clean(r.task, 120),
                    outputPreview: clean(r.summary, 300),
                    error: clean(r.error, 80),
                    // Which engine judged this patrol and, for LLM
                    // patrols, which model and where the choice came
                    // from ('pandawa' assignment vs 'daemon' provider
                    // selection). Records written before the LLM build
                    // carry no engine; surfaces read that as the
                    // deterministic assessments they were.
                    engine: clean(r.engine, 16),
                    provider: clean(r.provider, 40),
                    model: clean(r.model, 80),
                    modelSource: clean(r.modelSource, 16),
                    llmError: clean(r.llmError, 80),
                    createdAt: Number.isSafeInteger(r.startedAt) ? r.startedAt : null,
                    updatedAt: Number.isSafeInteger(r.finishedAt) ? r.finishedAt : null,
                    source: "daemon-otomatis"
                }));
            }
            if (comp.patrol && typeof comp.patrol.state === "function") {
                const st = comp.patrol.state();
                const kindView = k => (k && typeof k === "object" ? {
                    intervalMs: Number.isSafeInteger(k.intervalMs) ? k.intervalMs : null,
                    lastRunAt: Number.isSafeInteger(k.lastRunAt) ? k.lastRunAt : null,
                    lastState: clean(k.lastState, 20),
                    nextRunAt: Number.isSafeInteger(k.nextRunAt) ? k.nextRunAt : null
                } : null);
                patrolLoop = {
                    mode: clean(st.mode, 20) || "nonaktif",
                    startedAt: Number.isSafeInteger(st.startedAt) ? st.startedAt : null,
                    sistem: kindView(st.sistem),
                    jaringan: kindView(st.jaringan),
                    llm: st.llm && typeof st.llm === "object" ? {
                        provider: clean(st.llm.provider, 40),
                        model: clean(st.llm.model, 80),
                        modelSource: clean(st.llm.modelSource, 16)
                    } : null
                };
            }
        } catch {}
        res.json({
            data: {
                engine: "dcd",
                incidents,
                counts: { total: incidents.length, active, byState },
                notifications,
                patroli,
                patrolLoop,
                generatedAt: Date.now()
            }
        });
    } catch (err) {
        next(err);
    }
});

router.post("/cyber/patrol", async (req, res, next) => {
    try {
        const enabled = req.body?.enabled;
        if (typeof enabled !== "boolean") return res.status(400).json({ success: false, error: "PATROL_ENABLED_REQUIRED" });
        const comp = await getComposition();
        if (!comp.patrol) return res.status(503).json({ success: false, error: "PATROL_UNAVAILABLE" });
        if (enabled) comp.patrol.start(); else comp.patrol.stop();
        res.json({ data: { enabled, patrolLoop: comp.patrol.state() } });
    } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// 6C. AUTOMATION STATUS SEAM (scheduled brief read projection)
// ---------------------------------------------------------------------------
// Read-only projection of the daemon's one automation service (the daily
// WhatsApp brief, src/services/automationService): its live status from the
// service singleton this process started at boot, plus the brief outcomes
// the service published to the telemetry ring buffer (automation:brief).
// Recipient identities never cross this seam; only their count does. The
// write companion lives directly below (section 6D) on this same
// token-guarded router; the console's legacy action ingress for automation
// stays disabled (LEGACY_ACTION_ROUTE_DISABLED) and is not revived.

router.get("/automation/status", async (req, res, next) => {
    try {
        const automation = require("../../../services/automationService");
        const telemetry = require("../../../services/telemetryService");
        const clean = (v, n) => (typeof v === "string" ? v.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, n) : null);
        const st = automation.status();
        const briefs = telemetry.events({})
            .filter(e => e && e.type === "automation:brief")
            .slice(-12).reverse().map(e => ({
                at: Number.isSafeInteger(Date.parse(e.time)) ? Date.parse(e.time) : null,
                outcome: clean(e.payload?.outcome, 40) || "UNKNOWN",
                recipients: Array.isArray(e.payload?.recipients) ? e.payload.recipients.length : 0,
                chars: Number.isSafeInteger(e.payload?.chars) ? e.payload.chars : null
            }));
        res.json({
            data: {
                service: "automation",
                status: {
                    enabled: st.enabled === true,
                    time: clean(st.time, 5),
                    lastSent: clean(st.lastSent, 10),
                    running: st.running === true
                },
                briefs,
                generatedAt: Date.now()
            }
        });
    } catch (err) {
        next(err);
    }
});

// ---------------------------------------------------------------------------
// 6D. AUTOMATION WRITE SEAM (config save + run-now)
// ---------------------------------------------------------------------------
// The write companion of the status seam above, on the same token-guarded
// router: this is the surface the desktop Core's owner-only Otomasi routes
// bind. Saving the schedule and running the brief are ordinary owner
// configuration steps, so this seam adds no approval prompt of its own: the
// router's token guard is the authentication boundary (an unauthenticated
// attempt is rejected before anything changes), the Core layer above it is
// owner-only, and the brief's send keeps flowing through the service's own
// governed submit (capability "messaging.whatsapp"), exactly as the
// scheduler's automatic cycle does. Config writes go through the service
// singleton's configure(), which writes the same JsonStore whose in-process
// cache the 60-second scheduler tick reads, so a saved config is observed
// on the next tick with no daemon restart and no external file write.
// Validation mirrors the store schema: enabled is a boolean, time is a
// 24-hour "HH:MM" string (the form the scheduler's due() compares against).
// Config saves leave the same telemetry trail the brief history uses.

router.post("/automation/config", async (req, res, next) => {
    try {
        const automation = require("../../../services/automationService");
        const telemetry = require("../../../services/telemetryService");
        const clean = (v, n) => (typeof v === "string" ? v.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, n) : null);
        const invalid = (message) => res.status(400).json({ success: false, code: "AUTOMATION_CONFIG_INVALID", message });
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : null;
        if (!body) return invalid("Isi permintaan harus berupa objek JSON.");
        const hasEnabled = Object.prototype.hasOwnProperty.call(body, "enabled");
        const hasTime = Object.prototype.hasOwnProperty.call(body, "time");
        if (!hasEnabled && !hasTime) return invalid("Tidak ada perubahan: kirim enabled dan/atau time.");
        if (hasEnabled && typeof body.enabled !== "boolean") return invalid("enabled harus berupa boolean.");
        if (hasTime && (typeof body.time !== "string" || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(body.time))) return invalid("time harus berupa jam 24 jam format HH:MM.");
        const patch = {};
        if (hasEnabled) patch.enabled = body.enabled;
        if (hasTime) patch.time = body.time;
        const st = automation.configure(patch);
        telemetry.publish("automation:config", { enabled: st.enabled === true, time: clean(st.time, 5) });
        res.json({
            data: {
                service: "automation",
                status: {
                    enabled: st.enabled === true,
                    time: clean(st.time, 5),
                    lastSent: clean(st.lastSent, 10),
                    running: st.running === true
                },
                generatedAt: Date.now()
            }
        });
    } catch (err) {
        next(err);
    }
});

router.post("/automation/run", async (req, res, next) => {
    try {
        const automation = require("../../../services/automationService");
        const clean = (v, n) => (typeof v === "string" ? v.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, n) : null);
        const result = await automation.runBrief();
        res.json({
            data: {
                service: "automation",
                run: {
                    outcome: clean(result?.outcome, 40) || "UNKNOWN",
                    recipients: Array.isArray(result?.recipients) ? result.recipients.length : 0,
                    chars: typeof result?.brief === "string" ? result.brief.length : null,
                    governed: result?.governed === true
                },
                generatedAt: Date.now()
            }
        });
    } catch (err) {
        next(err);
    }
});
// ---------------------------------------------------------------------------
// 6E. MCP WORKER SESSIONS, NOTIFICATIONS & DELEGATION SEAM (ADDENDUM-14 / OE-22)
// ---------------------------------------------------------------------------

router.get("/mcp/workers", async (_req, res, next) => {
    try {
        const { getDefaultWorkerHub } = require("../../../mcp/workerHub");
        const snap = getDefaultWorkerHub().snapshot();
        let agentBindings = [];
        let laneComposed = false;
        try {
            const { ensureCanonicalComposed } = require("../../../authority/ownerTrustComposition");
            const comp = await ensureCanonicalComposed();
            if (comp && typeof comp.listMcpGrants === "function") {
                laneComposed = Boolean(comp.grantVerifier);
                const nowMs = Date.now();
                agentBindings = comp.listMcpGrants()
                    .filter((g) => g.agentId !== null)
                    .map((g) => ({
                        agentId: g.agentId,
                        grantId: g.grantId,
                        subject: g.subject,
                        scope: g.scope,
                        expiresAtMs: g.expiresAtMs,
                        state: g.revoked ? "REVOKED" : (nowMs >= g.expiresAtMs ? "EXPIRED" : "BOUND"),
                    }));
            }
        } catch {
            // Best-effort grant binding view; live MCP sessions stay unaffected.
        }
        res.json({
            data: {
                service: "mcp-workers",
                endpointPath: "/mcp",
                laneComposed,
                agentBindings,
                ...snap,
            },
        });
    } catch (err) {
        next(err);
    }
});

router.post("/mcp/workers/delegate", async (req, res, next) => {
    try {
        const { getDefaultWorkerHub } = require("../../../mcp/workerHub");
        const telemetry = require("../../../services/telemetryService");
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : null;
        if (!body) return res.status(400).json({ success: false, code: "DELEGATION_INVALID", message: "Isi permintaan harus berupa objek JSON." });
        const hub = getDefaultWorkerHub();
        const delegation = hub.createDelegation({
            sessionId: body.sessionId,
            task: body.task,
            context: body.context ?? null,
            priority: body.priority || "normal",
            requestedBy: body.requestedBy || "owner",
        });
        try {
            telemetry.publish("mcp:worker:delegated", {
                delegationId: delegation.id,
                sessionId: delegation.sessionId,
                harness: delegation.harness,
                priority: delegation.priority,
            });
        } catch {}
        res.json({
            data: {
                delegation,
                ...hub.snapshot(),
            },
        });
    } catch (err) {
        if (err && (err.code === "WORKER_SESSION_NOT_CONNECTED" || err.code === "DELEGATION_TASK_REQUIRED")) {
            return res.status(400).json({ success: false, code: err.code, message: err.message });
        }
        next(err);
    }
});

router.post("/mcp/workers/notifications/ack", async (req, res, next) => {
    try {
        const { getDefaultWorkerHub } = require("../../../mcp/workerHub");
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
        const hub = getDefaultWorkerHub();
        const result = hub.ackNotifications({
            ids: Array.isArray(body.ids) ? body.ids : null,
            sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
        });
        res.json({ data: { ...result, ...hub.snapshot() } });
    } catch (err) {
        next(err);
    }
});

// ---------------------------------------------------------------------------
// 7. REAL-TIME EVENT STREAM (SSE) SEAM
// ---------------------------------------------------------------------------

router.get("/events", async (req, res) => {
    const comp = await getComposition();

    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
    });
    res.write(":connected\n\n");

    const unsubscribe = comp.subscribe((event) => {
        try {
            res.write(`data: ${JSON.stringify(event)}\n\n`);
        } catch {
            // Client write failed
        }
    });

    req.on("close", () => {
        unsubscribe();
    });
});

module.exports = router;
