'use strict';
// Werkudara unified activity journal (Owner mandate 2026-12-05).
//
// One append-only, profile-scoped record of everything Damar's agents do:
// Damar's own turns, Pandawa Council discussions, and MCP worker traffic.
// The per-session journals stay where they are; this journal mirrors their
// decisive rows and adds the MCP worker stream, which previously had no
// journal at all. Werkudara (and only the Owner, through the Core route)
// reads this single record to supervise every agent.
//
// record() never throws: a journaling failure must never break a turn, a
// discussion, or an MCP call. Text fields are bounded so one row stays a
// compact supervision signal, not a transcript copy.

const MAX_TEXT = 500;
const TEXT_FIELDS = ['detail', 'error'];
const KEEP_FIELDS = [
  'turnId', 'discussionId', 'sessionId', 'tool', 'status', 'verdict',
  'detail', 'summary', 'member', 'memberName', 'memberRole', 'turnKind', 'targetMember', 'round', 'error',
  // Policy-denial rows (PRE-01) and harness test-hook rows (PRE-04).
  'category', 'rule', 'mode', 'args', 'effect', 'vector',
];

function createActivityJournal({ file, appendDurable, readJsonl } = {}) {
  if (!file || typeof appendDurable !== 'function' || typeof readJsonl !== 'function') {
    throw Error('ACTIVITY_JOURNAL_DEPS_REQUIRED');
  }
  // Session-only monitor. Never append command lines or stdout to the durable journal.
  const terminal = [];
  function terminalEvent(event) {
    try {
      if (!['run','tool','diff','tool_step'].includes(event?.type)) return;
      const actor = event.actor || 'damar';
      if (!['damar','puntadewa','werkudara','janaka','nakula','sadewa'].includes(actor)) return;
      const clean = value => {
        const text = String(value || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
          .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
        if (/(?:password|passwd|secret|credential|api[-_ ]?key|authorization|bearer|token|private key|cookie|\.env\b|https?:\/\/\S+@|[a-z0-9+_=-]{36,}|(?=[a-z0-9+/]{0,80}[0-9])[a-z0-9+/]{40,}={0,2})/i.test(text)) return '[disamarkan]';
        return text.slice(0,180);
      };
      const run = event.type === 'run';
      const command = clean(event.target || event.path || event.detail);
      if (!command && !run) return;
      const output = run && command !== '[disamarkan]' ? String(event.output || '').slice(-4000)
        .split(/\r?\n/).filter(line => line.trim()).slice(-5).map(clean) : [];
      const badge = run ? 'shell' : clean(event.badge || event.tool || event.type);
      terminal.push({ t: Date.now(), actor, badge, command, output,
        exitCode: run && Number.isInteger(event.exitCode) ? event.exitCode : null });
      if (terminal.length > 40) terminal.shift();
    } catch { /* monitor failures cannot affect command execution */ }
  }
  let cachedSize = -1;
  let cachedTail = [];
  let carry = '';
  // COREFIX: incremental tail read. The journal is append-only and was fully re-parsed on every
  // mtime change (readJsonl(file).slice(-1000)); on a multi-MB file that blocked the Core event
  // loop. Read only the bytes appended since the last poll; reset on truncation/rotation. A
  // partial trailing line is carried to the next read so a row is never parsed half-written.
  function refreshCache() {
    let st = null;
    try { st = require('node:fs').statSync(file); } catch { cachedSize = 0; cachedTail = []; carry = ''; return; }
    if (st.size === cachedSize) return;
    if (st.size < cachedSize) { cachedSize = 0; cachedTail = []; carry = ''; }
    let fd;
    try {
      fd = require('node:fs').openSync(file, 'r');
      const want = st.size - cachedSize;
      const buf = Buffer.alloc(want);
      let off = 0;
      while (off < want) { const n = require('node:fs').readSync(fd, buf, off, want - off, cachedSize + off); if (!n) break; off += n; }
      cachedSize += off;
      const text = carry + buf.toString('utf8', 0, off);
      const nl = text.lastIndexOf('\n');
      if (nl < 0) { carry = text; return; }
      carry = text.slice(nl + 1);
      for (const line of text.slice(0, nl).split('\n')) {
        if (!line) continue;
        try { cachedTail.push(JSON.parse(line)); } catch { /* torn or corrupt line: skipped */ }
      }
      if (cachedTail.length > 2000) cachedTail = cachedTail.slice(-1000);
    } catch { /* transient read error: keep last good snapshot */ }
    finally { if (fd !== undefined) try { require('node:fs').closeSync(fd); } catch {} }
  }
  function record(row) {
    try {
      if (!row || typeof row !== 'object') return;
      const out = {
        t: Date.now(),
        source: typeof row.source === 'string' ? row.source : 'core',
        actor: typeof row.actor === 'string' ? row.actor : null,
        kind: typeof row.kind === 'string' ? row.kind : 'event',
      };
      for (const k of KEEP_FIELDS) {
        const v = row[k];
        if (v === undefined || v === null) continue;
        out[k] = typeof v === 'string' && TEXT_FIELDS.includes(k) ? v.slice(0, MAX_TEXT) : v;
      }
      if (out.source === 'pandawa' && out.kind === 'tool_step') terminalEvent({ ...out, type: 'tool_step' });
      appendDurable(file, out);
      // The next recent() picks this row up through the incremental read; do not mutate the
      // cache here or the row would be counted twice.
    } catch {}
  }
  function recent(limit = 100) {
    try {
      const n = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 100;
      refreshCache();
      return cachedTail.slice(-n);
    } catch { return []; }
  }
  return { record, recent, file, terminalEvent, terminalTail: () => terminal.filter(e => Date.now() - e.t < 900000).slice(-16) };
}

module.exports = { createActivityJournal };
