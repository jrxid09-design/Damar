'use strict';
// Per-member persistent memory for the Pandawa (Owner order 2026-12-05):
// every Pandawa member gets a memory of its own, like DAMAR's, so it can
// keep learning and growing across discussions instead of starting blank
// each time. Three kinds of entries:
//   - statement: what the member actually said in a discussion (episodic).
//   - outcome:   the closing decision of a discussion the member joined.
//   - lesson:    a durable lesson the member distilled from its own
//                participation (distillation runs in pandawa-team.cjs).
// The store is one profile-scoped append-only JSONL next to the Owner
// settings, so it survives Core restarts and session rotation, exactly
// like the unified activity journal. Recall is deterministic: lessons
// outrank outcomes, outcomes outrank statements; topic overlap and
// recency break ties. record() and recall() never throw into the
// discussion flow.

const KIND_W = { lesson: 3, outcome: 2, statement: 1 };
const TEXT_MAX = { lesson: 300, outcome: 1200, statement: 1200 };

function words(s) {
  return new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4));
}

function createPandawaMemory({ file, appendDurable, readJsonl } = {}) {
  if (!file || typeof appendDurable !== 'function' || typeof readJsonl !== 'function') throw Error('PANDAWA_MEMORY_DEPS_REQUIRED');
  let rows = [];
  try { rows = readJsonl(file).filter(r => r && typeof r.member === 'string' && KIND_W[r.kind] && typeof r.text === 'string'); } catch { rows = []; }

  function record({ member, kind, discussionId = null, topic = null, text } = {}) {
    try {
      if (typeof member !== 'string' || !member || !KIND_W[kind]) return false;
      const body = String(text || '').trim().slice(0, TEXT_MAX[kind]);
      if (!body) return false;
      const row = { t: Date.now(), member, kind, discussionId, topic: topic ? String(topic).slice(0, 300) : null, text: body };
      appendDurable(file, row);
      rows.push(row);
      return true;
    } catch { return false; }
  }

  function recall(member, topic, { maxEntries = 4, perChars = 600 } = {}) {
    try {
      const mine = rows.map((r, i) => ({ r, i })).filter(x => x.r.member === member);
      if (!mine.length) return [];
      const tw = words(topic);
      const now = Date.now();
      for (const x of mine) {
        const ew = words((x.r.topic || '') + ' ' + x.r.text);
        let overlap = 0;
        for (const w of tw) if (ew.has(w)) overlap++;
        const recency = Math.max(0, 1 - (now - x.r.t) / (30 * 24 * 3600 * 1000));
        x.score = KIND_W[x.r.kind] * 10 + overlap * 4 + recency * 2;
      }
      mine.sort((a, b) => b.score - a.score || b.i - a.i);
      return mine.slice(0, Math.max(1, maxEntries)).map(x => x.r.text.slice(0, perChars));
    } catch { return []; }
  }

  function counts() {
    const c = {};
    for (const r of rows) { const m = c[r.member] ||= { statement: 0, outcome: 0, lesson: 0, total: 0 }; m[r.kind]++; m.total++; }
    return c;
  }

  return { record, recall, counts };
}

module.exports = { createPandawaMemory };
