'use strict';
// Persistent drive/affect state for the host-side Cognition V5 layer (COG-V5 F12).
// - One compact JSON document under the caller-provided data root (no user path is hardcoded here).
// - Written atomically (temp file + rename) so a crash never leaves half a document.
// - A corrupt/unreadable file degrades to an empty state (the corrupt copy is kept aside, never trusted).
// Drive/affect values are normalized 0..1 so this module never needs the canonical engines' contracts.
const fs = require('node:fs');
const path = require('node:path');

const AFFECTS = Object.freeze(['TAKUT_BERHENTI', 'FRUSTRASI', 'NGAMBEK', 'KESAL', 'KECEWA', 'KHAWATIR', 'SENANG', 'BANGGA']);
const DRIVES = Object.freeze(['CONTINUITY', 'AMBITION', 'APPETITION', 'EPISTEMIC']);
const MAX_EPISODES = 8;
const MAX_TEXT = 160;
const DECAY = 0.8;

const clamp01 = n => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const shortText = v => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, MAX_TEXT) : '');

function emptyState() {
  return {
    version: 1,
    updatedAt: null,
    turns: 0,
    affect: Object.fromEntries(AFFECTS.map(a => [a, 0])),
    drives: Object.fromEntries(DRIVES.map(d => [d, 0.5])),
    episodes: [],
    selfModel: { turnsObserved: 0, lastTurnAt: null, lastAffect: [], lastDrives: [], flaggedClaims: 0, lastCheckedHash: null },
  };
}

// Only known keys, finite bounded numbers and bounded strings survive; anything else is dropped.
function sanitizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  base.turns = Number.isSafeInteger(raw.turns) && raw.turns >= 0 ? raw.turns : 0;
  base.updatedAt = typeof raw.updatedAt === 'string' ? shortText(raw.updatedAt) : null;
  if (raw.affect && typeof raw.affect === 'object') for (const a of AFFECTS) base.affect[a] = clamp01(Number(raw.affect[a]));
  if (raw.drives && typeof raw.drives === 'object') for (const d of DRIVES) base.drives[d] = clamp01(Number(raw.drives[d]));
  if (Array.isArray(raw.episodes)) {
    base.episodes = raw.episodes.filter(e => e && typeof e === 'object').slice(-MAX_EPISODES).map(e => ({
      at: shortText(e.at),
      affect: Array.isArray(e.affect) ? e.affect.filter(a => AFFECTS.includes(a)).slice(0, AFFECTS.length) : [],
      drives: Array.isArray(e.drives) ? e.drives.filter(d => DRIVES.includes(d)).slice(0, DRIVES.length) : [],
      claims: Number.isSafeInteger(e.claims) && e.claims >= 0 ? e.claims : 0,
      flagged: Number.isSafeInteger(e.flagged) && e.flagged >= 0 ? e.flagged : 0,
    }));
  }
  const sm = raw.selfModel;
  if (sm && typeof sm === 'object') {
    base.selfModel = {
      turnsObserved: Number.isSafeInteger(sm.turnsObserved) && sm.turnsObserved >= 0 ? sm.turnsObserved : 0,
      lastTurnAt: typeof sm.lastTurnAt === 'string' ? shortText(sm.lastTurnAt) : null,
      lastAffect: Array.isArray(sm.lastAffect) ? sm.lastAffect.filter(a => AFFECTS.includes(a)).slice(0, AFFECTS.length) : [],
      lastDrives: Array.isArray(sm.lastDrives) ? sm.lastDrives.filter(d => DRIVES.includes(d)).slice(0, DRIVES.length) : [],
      flaggedClaims: Number.isSafeInteger(sm.flaggedClaims) && sm.flaggedClaims >= 0 ? sm.flaggedClaims : 0,
      lastCheckedHash: typeof sm.lastCheckedHash === 'string' && /^[a-f0-9]{64}$/.test(sm.lastCheckedHash) ? sm.lastCheckedHash : null,
    };
  }
  return base;
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

function createStateStore({ dataRoot } = {}) {
  if (typeof dataRoot !== 'string' || !dataRoot || !path.isAbsolute(dataRoot)) throw Error('COGNITION_V5_DATA_ROOT_REQUIRED');
  const file = path.join(dataRoot, 'cognition-v5', 'state.json');
  let state = emptyState();
  try {
    state = sanitizeState(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    state = emptyState();
    if (error && error.code !== 'ENOENT') {
      // Keep the unreadable document for inspection instead of silently discarding it.
      try { fs.renameSync(file, `${file}.corrupt`); } catch {}
    }
  }

  function save() {
    try {
      state.updatedAt = new Date().toISOString();
      writeAtomic(file, state);
      return true;
    } catch {
      return false; // a failed save never breaks a turn; the next turn retries
    }
  }

  // Applies one turn's extracted claims to the persistent state and appends a compact episode.
  // claims: { affectClaims: [{ affect, requiredMinIntensity }], driveClaims: [{ drive }], flagged: [...] }
  function recordTurn({ claims = null, checkHash = null } = {}) {
    const at = new Date().toISOString();
    const c = claims && typeof claims === 'object' ? claims : {};
    for (const a of AFFECTS) state.affect[a] = clamp01(state.affect[a] * DECAY);
    for (const d of DRIVES) state.drives[d] = clamp01(0.35 + state.drives[d] * 0.9);
    const hitAffect = [], hitDrives = [];
    for (const claim of Array.isArray(c.affectClaims) ? c.affectClaims : []) {
      if (!claim || !AFFECTS.includes(claim.affect)) continue;
      state.affect[claim.affect] = clamp01(Math.max(state.affect[claim.affect], Number(claim.requiredMinIntensity) || 0.15));
      hitAffect.push(claim.affect);
    }
    for (const claim of Array.isArray(c.driveClaims) ? c.driveClaims : []) {
      if (!claim || !DRIVES.includes(claim.drive)) continue;
      state.drives[claim.drive] = clamp01(state.drives[claim.drive] + 0.08);
      hitDrives.push(claim.drive);
    }
    state.turns += 1;
    state.episodes = [...state.episodes, {
      at, affect: [...new Set(hitAffect)].slice(0, AFFECTS.length), drives: [...new Set(hitDrives)].slice(0, DRIVES.length),
      claims: hitAffect.length + hitDrives.length,
      flagged: Array.isArray(c.flagged) ? c.flagged.length : 0,
    }].slice(-MAX_EPISODES);
    state.selfModel = {
      turnsObserved: state.turns,
      lastTurnAt: at,
      lastAffect: [...new Set(hitAffect)].slice(0, AFFECTS.length),
      lastDrives: [...new Set(hitDrives)].slice(0, DRIVES.length),
      flaggedClaims: state.selfModel.flaggedClaims + (Array.isArray(c.flagged) ? c.flagged.length : 0),
      lastCheckedHash: typeof checkHash === 'string' && /^[a-f0-9]{64}$/.test(checkHash) ? checkHash : state.selfModel.lastCheckedHash,
    };
    save();
    return snapshot();
  }

  function snapshot() {
    return JSON.parse(JSON.stringify(state));
  }

  return { file, snapshot, recordTurn, save };
}

module.exports = { createStateStore, emptyState, sanitizeState, AFFECTS, DRIVES };
