const { createMcpHandler } = require("./mcpHandler");
const { ToolRegistry } = require("../core/tools");
const { riskOf } = require("../core/safety/riskCatalog");
const { clampExternalRole } = require("../core/auth/tokenCompare");
const { McpClient } = require("./mcpClient");
const { rejectLegacyActionRoute } = require("../manager/legacyBoundary");
const { getDefaultWorkerHub, ALLOWED_NOTIFICATION_KINDS, ALLOWED_DELEGATION_STATUSES } = require("./workerHub");

const WORKER_TOOL_DESCRIPTORS = Object.freeze([
    {
        id: "damar.worker_notify",
        description: "Kirim notifikasi status worker MCP (progress, done, needs_decision, error, info) ke Damar Notch sebagai sinyal T5 advisory.",
        parameters: {
            type: "object",
            properties: {
                kind: { type: "string", enum: ALLOWED_NOTIFICATION_KINDS },
                title: { type: "string" },
                message: { type: "string" },
                detail: { type: "string" },
            },
            required: ["kind", "message"],
        },
    },
    {
        id: "damar.worker_poll_delegations",
        description: "Ambil antrean tugas delegasi dari Damar yang ditujukan ke sesi worker MCP ini.",
        parameters: {
            type: "object",
            properties: {
                limit: { type: "integer", minimum: 1, maximum: 20 },
            },
        },
    },
    {
        id: "damar.worker_report_delegation",
        description: "Laporkan progres atau hasil delegasi tugas dari Damar (status: running, completed, failed, needs_decision).",
        parameters: {
            type: "object",
            properties: {
                delegationId: { type: "string" },
                status: { type: "string", enum: ALLOWED_DELEGATION_STATUSES },
                summary: { type: "string" },
                output: { type: "string" },
                error: { type: "string" },
            },
            required: ["delegationId", "status"],
        },
    },
]);
const WORKER_TOOL_IDS = new Set(WORKER_TOOL_DESCRIPTORS.map((t) => t.id));

/**
 * Pasang endpoint MCP Damar pada aplikasi Express.
 *
 *   POST /mcp         — JSON-RPC 2.0 (initialize / tools/list / tools/call)
 *   GET  /mcp/health  — cek + jumlah tool yang terekspos
 *
 * Klien MCP (Claude Desktop, agen lain, penghuni koloni) memakai 140+
 * tool Damar lewat sini. Tool destruktif disembunyikan kecuali
 * DAMAR_MCP_ALLOW_DESTRUCTIVE=1; eksekusi tetap lewat toolGuard.
 *
 * Damar juga bisa jadi KLIEN MCP (memakai server eksternal sebagai
 * tool) — lihat mcpClientManager; dimulai otomatis oleh
 * aiRuntimeService saat daemon boot.
 */
function attachMcp(app, { grantLane = null, workerHub = null } = {}) {
    const hub = workerHub || getDefaultWorkerHub();
    // Lane 2 (ratified): when the composition supplies a grant lane
    // ({ managerHandle, grantVerifier }), the four intent tools plus the
    // challenge tool are projected through the Manager adapter. Without a
    // grant lane, behavior is exactly as before (discovery open, execution
    // fail-closed at the legacy boundary).
    const adapter = grantLane ? require("./managerAdapter").createManagerAdapter(grantLane) : null;
    const extraDescriptors = [...(adapter ? adapter.descriptors : []), ...WORKER_TOOL_DESCRIPTORS];

    const handler = createMcpHandler({
        // Disclosure: registry tools pass the canonical permission-before-
        // disclosure filter unchanged. The Lane 2 intent tools and worker
        // channel tools (T5 advisory) are disclosed to authenticated MCP clients.
        disclosureFilter: (tools, exec) => {
            const base = require("../ai/tools/Authorization").disclosureFilter(tools, exec);
            const keep = new Set(base.map(t => t.name));
            for (const t of tools) {
                const tid = t.name ?? t.id;
                if ((adapter && adapter.isAdapterTool(tid)) || WORKER_TOOL_IDS.has(tid)) keep.add(tid);
            }
            return tools.filter(t => keep.has(t.name ?? t.id));
        },
        registry: {
            describe: () => [...ToolRegistry.describe(), ...extraDescriptors],
            has: (id) => ToolRegistry.has(id) || (adapter ? adapter.isAdapterTool(id) : false) || WORKER_TOOL_IDS.has(id),
            execute: (id, args, ctx) => {
                if (WORKER_TOOL_IDS.has(id)) {
                    const sid = ctx?.exec?.mcpSessionId || ctx?.exec?.sessionId || null;
                    if (!sid) {
                        const err = new Error("WORKER_SESSION_HEADER_REQUIRED: jalankan initialize dan kirim header Mcp-Session-Id.");
                        err.code = "WORKER_SESSION_HEADER_REQUIRED";
                        throw err;
                    }
                    if (id === "damar.worker_notify") {
                        return hub.recordNotification({
                            sessionId: sid,
                            kind: args?.kind,
                            title: args?.title,
                            message: args?.message,
                            detail: args?.detail ?? null,
                        });
                    }
                    if (id === "damar.worker_poll_delegations") {
                        return hub.pollDelegations(sid, { limit: args?.limit });
                    }
                    if (id === "damar.worker_report_delegation") {
                        return hub.reportDelegation({
                            sessionId: sid,
                            delegationId: args?.delegationId,
                            status: args?.status,
                            summary: args?.summary,
                            output: args?.output ?? null,
                            error: args?.error ?? null,
                        });
                    }
                }
                if (adapter && adapter.isAdapterTool(id)) return adapter.execute(id, args, ctx);
                // The legacy MCP tools/call contract accepts an arbitrary
                // registry id and bypasses Manager → Lane 2 → Lane 3.
                // Keep discovery available, but fail before authorization or
                // registry execution until a trusted Manager adapter exists.
                rejectLegacyActionRoute("MCP tool");
            }
        },
        isDestructive: (id) => !!riskOf(id),
        allowDestructive: process.env.DAMAR_MCP_ALLOW_DESTRUCTIVE === "1",
        onInitialize: (params, ctx) => {
            const registered = hub.registerSession({
                sessionId: ctx?.exec?.mcpSessionId || null,
                clientInfo: params?.clientInfo || null,
                protocolVersion: params?.protocolVersion || "2024-11-05",
                authRole: ctx?.exec?.role || "user",
            });
            if (ctx?.exec) ctx.exec.mcpSessionId = registered.sessionId;
            return registered;
        },
        onActivity: (_method, ctx) => {
            if (ctx?.exec?.mcpSessionId) hub.touchSession(ctx.exec.mcpSessionId);
        },
    });

    // Guard fail-closed + identitas berprovenance (C2); permukaan MCP
    // eksternal = hak minimum ('user') kecuali ditinggikan eksplisit.
    // G-FINAL: DAMAR_MCP_ROLE dikunci enum eksternal — tidak bisa
    // mencetak "system" di permukaan token.
    const guard = require("../core/auth/tokenCompare")
        .tokenGuard({
            roleWhenAuthenticated:
                clampExternalRole(process.env.DAMAR_MCP_ROLE, "user"),
            surface: "mcp"
        });

    // Teruskan identitas auth ke handler (ctx.exec untuk execute).
    app.use("/mcp", guard, (req, _res, next) => {
        const headerSessionId = typeof req.get === "function" ? req.get("mcp-session-id") : null;
        req.mcpExec = {
            role: req.authIdentity.role,
            principal: "mcp",
            channel: "mcp",
            sessionId: req.authIdentity.sessionId,
            mcpSessionId: typeof headerSessionId === "string" && headerSessionId.trim() ? headerSessionId.trim().slice(0, 80) : null,
            source: req.authIdentity.source
        };
        next();
    });

    app.post("/mcp", async (req, res, next) => {
        try {
            const out = await handler.handle(req.body, { exec: req.mcpExec });
            if (req.mcpExec?.mcpSessionId) {
                res.setHeader("Mcp-Session-Id", req.mcpExec.mcpSessionId);
            }
            if (out === null) return res.status(202).end();
            res.json(out);
        } catch (e) { next(e); }
    });

    app.delete("/mcp", (req, res) => {
        const sid = req.mcpExec?.mcpSessionId;
        if (!sid) return res.status(400).json({ ok: false, error: "MCP_SESSION_ID_REQUIRED" });
        const disconnected = hub.disconnectSession(sid);
        return res.json({ ok: true, sessionId: sid, disconnected });
    });

    app.get("/mcp/health", (req, res) => {
        // H9: jumlah tool kini identitas-spesifik (paritas disklosur).
        const snap = hub.snapshot();
        res.json({
            ok: true,
            server: "damar-mcp",
            tools: handler.visibleTools(req.mcpExec).length,
            destructive: process.env.DAMAR_MCP_ALLOW_DESTRUCTIVE === "1",
            workersConnected: snap.counts.connected,
        });
    });

    return handler;
}

module.exports = { attachMcp, McpClient };
