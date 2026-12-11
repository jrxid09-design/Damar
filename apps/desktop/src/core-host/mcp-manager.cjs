'use strict';
// MCP Manager adapter (Owner request 2026-12-05): an authenticated MCP client
// (holder of the persistent owner token) may assign real work to Damar.
// The assignment runs as a genuine Damar turn (turns.start) on a CLI session
// that the Core itself leases, so the work inherits Damar's authority
// profile, permission gates, completion guarantee, Werkudara supervision and
// journaling. This module never executes tools directly; it only starts turns
// and reads their final event.
//
// Sessions: by default one shared manager session is reused. With
// fresh=true each assignment gets a brand-new CLI session (test isolation:
// no history bleed between assignments).
// Late binding: in core-host the r9 handle (owner of the session store) is
// assigned after the MCP server is created, so the store is resolved at
// call time via getSessions, never at factory time.
// No filesystem writes in this module: the Core process may only write
// inside its scratch area (R7R3 guard); turns.start validates the workspace
// itself (must already exist and not be a protected root).
const crypto = require('node:crypto');

const CLIENT = 'mcp-manager';
const RENEW_MS = 5000;

function createMcpManager({ sessions = null, getSessions = null, turns, workRoot, activityJournal = null } = {}) {
  const resolveSessions = typeof getSessions === 'function' ? getSessions : () => sessions;
  if ((!sessions && !getSessions) || !turns || !workRoot) throw Error('MCP_MANAGER_DEPS_REQUIRED');
  let sharedSessionId = null;
  const assignments = new Map();
  const renewTimers = new Map();
  const knownSessions = new Set();

  function journal(row) { try { if (activityJournal) activityJournal.record(row); } catch {} }

  function store() {
    const s = resolveSessions();
    if (!s) throw Object.assign(Error('MANAGER_SESSIONS_UNAVAILABLE'), { status: 503 });
    return s;
  }

  function ensureSharedSession() {
    const sessions = store();
    if (sharedSessionId) {
      try { sessions.attach(sharedSessionId, { client: CLIENT }); return sharedSessionId; }
      catch { sharedSessionId = null; }
    }
    const created = sessions.create({ client: CLIENT, cwd: workRoot, title: 'MCP Manager' });
    sharedSessionId = created && created.sessionId ? created.sessionId : null;
    if (!sharedSessionId) throw Object.assign(Error('MANAGER_SESSION_FAILED'), { status: 500 });
    knownSessions.add(sharedSessionId);
    return sharedSessionId;
  }

  function createFreshSession() {
    const sessions = store();
    const created = sessions.create({ client: CLIENT, cwd: workRoot, title: 'MCP Manager (fresh)' });
    if (!created || !created.sessionId) throw Object.assign(Error('MANAGER_SESSION_FAILED'), { status: 500 });
    knownSessions.add(created.sessionId);
    return created.sessionId;
  }

  function stopRenew(turnId) {
    const t = renewTimers.get(turnId);
    if (t) { clearInterval(t); renewTimers.delete(turnId); }
  }
  function renew(turnId, sessionId) {
    try { const sessions = resolveSessions(); if (sessions) sessions.requireAttached(sessionId, CLIENT); } catch {}
    const turn = turns.get(turnId);
    if (!turn || turn.status !== 'RUNNING') stopRenew(turnId);
  }
  function startRenew(turnId, sessionId) {
    stopRenew(turnId);
    const t = setInterval(() => renew(turnId, sessionId), RENEW_MS);
    t.unref?.();
    renewTimers.set(turnId, t);
  }

  function assignTask({ task, cwd = null, context = null, requestedBy = null, fresh = false, session = null, expectArtifacts = undefined } = {}) {
    if (typeof task !== 'string' || !task.trim()) throw Object.assign(Error('TASK_REQUIRED'), { status: 400 });
    const text = (context && typeof context === 'string' && context.trim())
      ? task.trim() + '\n\nKonteks tambahan dari pemberi tugas:\n' + context.trim()
      : task.trim();
    if (text.length > 8000) throw Object.assign(Error('TASK_TOO_LONG'), { status: 400 });
    // The Manager adapter authenticates with the Owner's persistent token, so
    // its turns are Owner turns (role superadmin) — the same trust level as
    // the Owner's own chat. At role 'user' the work tools are PERMISSION_DENIED
    // and the adapter cannot make Damar do real work at all.
    let sid;
    if (session && knownSessions.has(session)) {
      try { store().attach(session, { client: CLIENT }); } catch {}
      sid = session;
    } else {
      sid = fresh ? createFreshSession() : ensureSharedSession();
    }
    let started;
    try {
      started = turns.start({ cliSession: sid, client: CLIENT, text, cwd: (typeof cwd === 'string' && cwd.trim()) ? cwd.trim() : workRoot, owner: true, ...(expectArtifacts !== undefined ? { expectArtifacts } : {}) });
    } catch (e) {
      if (e && e.message === 'TURN_ALREADY_RUNNING') throw Object.assign(Error('MANAGER_BUSY: satu tugas pada sesi yang sama masih berjalan; tunggu selesai atau pakai fresh=true.'), { status: 409 });
      throw e;
    }
    const taskId = 'mtask-' + crypto.randomUUID().slice(0, 8);
    assignments.set(taskId, { taskId, turnId: started.turnId, sessionId: sid, startedAt: Date.now(), requestedBy: requestedBy || null });
    if (assignments.size > 200) assignments.delete(assignments.keys().next().value);
    startRenew(started.turnId, sid);
    journal({ source: 'mcp', actor: requestedBy || null, kind: 'assign_task', turnId: started.turnId, detail: text.slice(0, 200) });
    return { taskId, turnId: started.turnId, sessionId: sid, status: 'RUNNING', workspace: started.workspace, ...(started.expectArtifacts ? { expectArtifacts: started.expectArtifacts, artifactSource: started.artifactSource } : {}) };
  }

  function taskResult({ taskId } = {}) {
    const a = assignments.get(taskId);
    if (!a) throw Object.assign(Error('TASK_NOT_FOUND'), { status: 404 });
    const turn = turns.get(a.turnId);
    if (!turn) {
      try {
        const st = typeof turns.status === 'function' ? turns.status(a.turnId) : null;
        if (st && st.final) {
          stopRenew(a.turnId);
          return { taskId, turnId: a.turnId, status: st.final.status, answer: typeof st.final.text === 'string' ? st.final.text.slice(0, 16000) : null,
            error: st.final.error ? String(st.final.error).slice(0, 300) : null, usage: st.final.usage || null, metrics: st.final.metrics || null,
            artifacts: st.final.artifacts || null, deniedCategory: st.final.deniedCategory || null, elapsedMs: Date.now() - a.startedAt };
        }
      } catch {}
      return { taskId, turnId: a.turnId, status: 'UNKNOWN', answer: null, error: 'TURN_NOT_IN_MEMORY', usage: null, metrics: null, artifacts: null, elapsedMs: Date.now() - a.startedAt };
    }
    const fin = [...turn.events].reverse().find(e => e.type === 'final');
    if (!fin) { renew(a.turnId, a.sessionId); return { taskId, turnId: a.turnId, status: 'RUNNING', answer: null, error: null, usage: null, metrics: typeof turns.metrics === 'function' ? turns.metrics(a.turnId) : null, artifacts: null, elapsedMs: Date.now() - a.startedAt }; }
    stopRenew(a.turnId);
    return { taskId, turnId: a.turnId, status: fin.status, answer: typeof fin.text === 'string' ? fin.text.slice(0, 16000) : null, error: fin.error ? String(fin.error).slice(0, 300) : null,
      usage: fin.usage || null, metrics: fin.metrics || null, artifacts: fin.artifacts || null, deniedCategory: fin.deniedCategory || null, elapsedMs: Date.now() - a.startedAt };
  }

  return { assignTask, taskResult, sessionId: () => sharedSessionId };
}

module.exports = { createMcpManager };
