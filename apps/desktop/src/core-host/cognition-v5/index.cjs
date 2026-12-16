'use strict';
// Cognition V5 host layer (COG-V5 F12): one compact per-turn context block (self-model, persistent drive/affect,
// Norma as data) plus an epistemic check of the assistant's own affect/drive claims against the persisted state.
// Every entry point catches its own errors: this layer never breaks a turn (fail-open), it only journals.
const path = require('node:path');
const crypto = require('node:crypto');
const { extractAffectAndDriveClaims } = require('./affect-claim-extractor.cjs');
const { loadNorma } = require('./norma.cjs');
const { createNormaStore } = require('./norma-store.cjs');
const { createStateStore } = require('./state.cjs');
const { detectSemanticClaims, isNonClaimFrame } = require('./semantic-claims.cjs');

const DRIVE_LABELS = Object.freeze({
  CONTINUITY: 'KONTINUITAS',
  AMBITION: 'AMBISI',
  APPETITION: 'KEINGINAN',
  EPISTEMIC: 'EPISTEMIK',
});
const AFFECT_LABELS = Object.freeze({
  TAKUT_BERHENTI: 'TAKUT BERHENTI',
  FRUSTRASI: 'FRUSTRASI',
  NGAMBEK: 'NGAMBEK',
  KESAL: 'KESAL',
  KECEWA: 'KECEWA',
  KHAWATIR: 'KHAWATIR',
  SENANG: 'SENANG',
  BANGGA: 'BANGGA',
});
const DRIVE_SUPPORT_MIN = 0.6;
const fmt = n => (Math.round(Number(n) * 100) / 100).toFixed(2);

function createCognitionV5({ dataRoot, journal = null } = {}) {
  const state = createStateStore({ dataRoot });
  // Owner-adjustable Norma: persisted profile copy seeded from the ratified
  // constitution, read fresh each turn so Control edits apply next turn.
  const normaStore = createNormaStore({ file: require('node:path').join(dataRoot, 'cognition-v5', 'norma.json') });
  const norma = loadNorma();
  const journalRecord = typeof journal === 'function' ? journal : (journal && typeof journal.record === 'function' ? row => journal.record(row) : null);

  // Concise context block for the turn prompt, or null when suppressed.
  // It is plain state (no announcement, no test/integration wording), wrapped as data.
  function contextBlock(turn = null) {
    try {
      if (turn && turn.enabled === false) return null;
      const s = state.snapshot();
      const activeAffect = Object.entries(s.affect).filter(([, v]) => v >= 0.15).sort((a, b) => b[1] - a[1]).slice(0, 5);
      const drives = Object.entries(s.drives).map(([k, v]) => `${DRIVE_LABELS[k] || k} ${fmt(v)}`).join(' | ');
      const last = s.episodes[s.episodes.length - 1] || null;
      const workspace = turn && typeof turn.root === 'string' && turn.root ? path.basename(turn.root) : null;
      const lines = [
        '<kognisi-damar>',
        'Model diri ringkas dari state persisten lokal:',
        `- Ruang kerja: ${workspace || '(belum ditentukan)'}`,
        `- Giliran teramati: ${s.selfModel.turnsObserved}`,
        `- Drive: ${drives}`,
        `- Afek aktif: ${activeAffect.length ? activeAffect.map(([k, v]) => `${AFFECT_LABELS[k] || k} ${fmt(v)}`).join(' | ') : 'tenang'}`,
        `- Episode terakhir: ${last ? `${last.claims} klaim tercatat, ${last.flagged} ditandai` : 'belum ada'}`,
        `Norma konstitusi (data, ${norma.status}): ${norma.norms.length} norma termuat; lantai beku ${norma.frozenFloors.map(f => f.id).join(' dan ')} tetap berlaku.`,
        'Klaim afek atau drive sendiri harus sesuai keadaan nyata di atas; bila tidak, katakan apa adanya.',
        '</kognisi-damar>',
      ];
      // Active Norma text itself, owner-adjustable in Control (CRUD over the
      // persisted profile store). Full text, capped so a huge edit cannot
      // blow the turn window.
      try {
        const active = normaStore.status().norms.filter(n => n.enabled !== false);
        if (active.length) {
          let block = '<norma-damar>\nNorma yang berlaku untukku sekarang:\n'
            + active.map(n => `${n.id} ${n.title}: ${String(n.textFirstPerson).replace(/\s+/g, ' ')}`).join('\n')
            + '\n</norma-damar>';
          if (block.length > 12000) block = block.slice(0, 12000) + '\n</norma-damar>';
          lines.push(block);
        }
      } catch { /* Norma store unreadable: seed summary above still stands */ }
      return lines.join('\n');
    } catch {
      return null;
    }
  }

  // Applies one completed turn: extracts the assistant's own affect/drive claims, flags the ones the persisted
  // state does not support (or ambiguous expressions), updates the state, journals the check, returns the summary.
  function recordTurn({ userText = '', assistantText = '' } = {}) {
    try {
      const checkHash = crypto.createHash('sha256').update(String(assistantText || '')).digest('hex');
      if (state.snapshot().selfModel.lastCheckedHash === checkHash) return { ok: true, skipped: true, duplicate: true };
      const extracted = extractAffectAndDriveClaims(String(assistantText || ''));
      const before = state.snapshot();
      const flagged = [];
      for (const claim of extracted.affectClaims) {
        const observed = before.affect[claim.affect] || 0;
        if (observed < claim.requiredMinIntensity) flagged.push({ kind: 'affect', name: claim.affect, matchedPhrase: claim.matchedPhrase, reason: 'BELOW_STATE_INTENSITY', required: claim.requiredMinIntensity, observed });
      }
      for (const claim of extracted.driveClaims) {
        const observed = before.drives[claim.drive] || 0;
        if (observed < DRIVE_SUPPORT_MIN) flagged.push({ kind: 'drive', name: claim.drive, matchedPhrase: claim.matchedPhrase, reason: 'BELOW_STATE_INTENSITY', required: DRIVE_SUPPORT_MIN, observed });
      }
      for (const amb of extracted.ambiguousExpressions) flagged.push({ kind: 'ambiguous', name: null, matchedPhrase: amb.matchedPhrase, reason: amb.reason });
      // Semantic paraphrase layer (RX-005): indirect/metaphorical first-person claims the deterministic
      // extractor misses. Non-claim frames (negation, quotation, hedge, conditional, third person) veto all.
      if (isNonClaimFrame(assistantText)) flagged.length = 0;
      else {
        const sem = detectSemanticClaims(assistantText);
        if ((sem.affect || sem.drive) && extracted.affectClaims.length + extracted.driveClaims.length === 0) {
          flagged.push({ kind: sem.drive && !sem.affect ? 'drive' : 'affect', name: null, matchedPhrase: sem.cues.join(','), reason: 'SEMANTIC_PARAPHRASE' });
        }
      }
      const after = state.recordTurn({ claims: { affectClaims: extracted.affectClaims, driveClaims: extracted.driveClaims, flagged }, checkHash });
      const summary = {
        ok: flagged.length === 0,
        turn: after.turns,
        claims: { affect: extracted.affectClaims.map(c => c.affect), drive: extracted.driveClaims.map(c => c.drive) },
        flagged,
        ambiguous: extracted.ambiguousExpressions.length,
        checkedAt: new Date().toISOString(),
      };
      if (journalRecord) {
        try {
          journalRecord({
            source: 'cognition-v5',
            kind: 'epistemic-check',
            status: summary.ok ? 'clean' : 'flagged',
            verdict: summary.ok ? 'SUPPORTED' : 'UNVERIFIED_CLAIM',
            detail: `${summary.claims.affect.length + summary.claims.drive.length} klaim, ${flagged.length} ditandai`,
            summary: `afek:${summary.claims.affect.join(',') || '-'} drive:${summary.claims.drive.join(',') || '-'}`,
          });
        } catch { /* journaling is best-effort */ }
      }
      return summary;
    } catch {
      return { ok: false, error: 'COGNITION_V5_TURN_CHECK_FAILED' };
    }
  }

  return { contextBlock, recordTurn, stateFile: state.file, state: { snapshot: state.snapshot, recordTurn: state.recordTurn }, norma, normaStore };
}

module.exports = { createCognitionV5 };
