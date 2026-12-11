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
  'detail', 'summary', 'member', 'round', 'error',
  // Policy-denial rows (PRE-01) and harness test-hook rows (PRE-04).
  'category', 'rule', 'mode', 'args', 'effect', 'vector',
];

function createActivityJournal({ file, appendDurable, readJsonl } = {}) {
  if (!file || typeof appendDurable !== 'function' || typeof readJsonl !== 'function') {
    throw Error('ACTIVITY_JOURNAL_DEPS_REQUIRED');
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
      appendDurable(file, out);
    } catch {}
  }
  function recent(limit = 100) {
    try {
      const n = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 100;
      return readJsonl(file).slice(-n);
    } catch { return []; }
  }
  return { record, recent, file };
}

module.exports = { createActivityJournal };
