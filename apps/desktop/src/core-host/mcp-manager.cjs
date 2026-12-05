'use strict';
// MCP Manager adapter (Owner request 2026-12-05): an authenticated MCP client
// (holder of the persistent owner token) may assign real work to Damar.
// The assignment runs as a genuine Damar turn (turns.start) on a dedicated CLI
// session that the Core itself leases, so the work inherits Damar's authority
// profile, permission gates, completion guarantee, Werkudara supervision and
// journaling. This module never executes tools directly; it only starts turns
// and reads their final event.
const crypto = require('node:crypto');

const CLIENT = 'mcp-manager';
const RENEW_MS = 5000;

function createMcpManager({ sessions = null, getSessions = null, turns, workRoot, activityJournal = null } = {}) {
  // Sessions are late-bound: in core-host the r9 handle (owner of the session
  // store) is assigned after the MCP server is created, so the store must be
  // resolved at call time, never at factory time.
  const resolveSessions = typeof getSessions === 'function' ? getSessions : () => sessions;
  if ((!sessions && !getSessions) || !turns || !workRoot) throw Error('MCP_MANAGER_DEPS_REQUIRED');
  // No filesystem writes here: the Core process may only write inside its
  // scratch area (R7R3 guard), and turns.start validates the workspace
  // itself (must already exist and not be a protected root).
  let sessionId = null;
  const assignments = new Map();
  const renewTimers = new Map();

  function journal(row) { try { if (activityJournal) activityJournal.record(row); } catch {} }

  function ensureSession() {
    const sessions = resolveSessions();
    if (!sessions) throw Object.assign(Error('MANAGER_SESSIONS_UNAVAILABLE'), { status: 503 });
    if (sessionId) {
      try { sessions.attach(sessionId, { client: CLIENT }); return sessionId; }
      catch { sessionId = null; }
    }
    const created = sessions.create({ client: CLIENT, cwd: workRoot, title: 'MCP Manager' });
    sessionId = created && created.sessionId ? created.sessionId : null;
    if (!sessionId) throw Object.assign(Error('MANAGER_SESSION_FAILED'), { status: 500 });
    return sessionId;
  }

  function stopRenew(turnId) {
    const t = renewTimers.get(turnId);
    if (t) { clearInterval(t); renewTimers.delete(turnId); }
  }
  function renew(turnId) {
    try { const sessions = resolveSessions(); if (sessionId && sessions) sessions.requireAttached(sessionId, CLIENT); } catch {}
    const turn = turns.get(turnId);
    if (!turn || turn.status !== 'RUNNING') stopRenew(turnId);
  }
  function startRenew(turnId) {
    stopRenew(turnId);
    const t = setInterval(() => renew(turnId), RENEW_MS);
    t.unref?.();
    renewTimers.set(turnId, t);
  }

  function assignTask({ task, cwd = null, context = null, requestedBy = null } = {}) {
    if (typeof task !== 'string' || !task.trim()) throw Object.assign(Error('TASK_REQUIRED'), { status: 400 });
    const text = (context && typeof context === 'string' && context.trim())
      ? task.trim() + '\n\nKonteks tambahan dari pemberi tugas:\n' + context.trim()
      : task.trim();
    if (text.length > 8000) throw Object.assign(Error('TASK_TOO_LONG'), { status: 400 });
    const sid = ensureSession();
    let started;
    try {
      started = turns.start({ cliSession: sid, client: CLIENT, text, cwd: (typeof cwd === 'string' && cwd.trim()) ? cwd.trim() : workRoot, owner: false });
    } catch (e) {
      if (e && e.message === 'TURN_ALREADY_RUNNING') throw Object.assign(Error('MANAGER_BUSY: satu tugas manager masih berjalan; tunggu selesai sebelum menugaskan lagi.'), { status: 409 });
      throw e;
    }
    const taskId = 'mtask-' + crypto.randomUUID().slice(0, 8);
    assignments.set(taskId, { taskId, turnId: started.turnId, startedAt: Date.now(), requestedBy: requestedBy || null });
    if (assignments.size > 100) assignments.delete(assignments.keys().next().value);
    startRenew(started.turnId);
    journal({ source: 'mcp', actor: requestedBy || null, kind: 'assign_task', turnId: started.turnId, detail: text.slice(0, 200) });
    return { taskId, turnId: started.turnId, status: 'RUNNING', workspace: started.workspace };
  }

  function taskResult({ taskId } = {}) {
    const a = assignments.get(taskId);
    if (!a) throw Object.assign(Error('TASK_NOT_FOUND'), { status: 404 });
    const turn = turns.get(a.turnId);
    if (!turn) return { taskId, turnId: a.turnId, status: 'UNKNOWN', answer: null, error: 'TURN_NOT_IN_MEMORY' };
    const fin = [...turn.events].reverse().find(e => e.type === 'final');
    if (!fin) { renew(a.turnId); return { taskId, turnId: a.turnId, status: 'RUNNING', answer: null, error: null }; }
    stopRenew(a.turnId);
    return { taskId, turnId: a.turnId, status: fin.status, answer: typeof fin.text === 'string' ? fin.text.slice(0, 16000) : null, error: fin.error ? String(fin.error).slice(0, 300) : null };
  }

  return { assignTask, taskResult, sessionId: () => sessionId };
}

module.exports = { createMcpManager };
