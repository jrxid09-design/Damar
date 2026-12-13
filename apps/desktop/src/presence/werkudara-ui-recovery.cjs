'use strict';
// Werkudara special access for stuck UI (Owner mandate 2026-12-13): when Core is alive on its port
// but a UI surface stays bound to a dead Core generation ("Menghubungkan" forever), Werkudara
// rebinds the surface to the current session and, only if that still fails, relaunches the surface
// once per cooldown. Every action is journaled; Werkudara never grants permissions here.
const fs = require('node:fs');
const path = require('node:path');

const REBIND_AFTER_MS = 10000;
const RELAUNCH_AFTER_MS = 90000;
const RELAUNCH_COOLDOWN_MS = 10 * 60 * 1000;

function decideRecovery({ unreachableMs, corePortHealthy, lastRelaunchAt = 0, now = Date.now() } = {}) {
  if (!Number.isFinite(unreachableMs) || unreachableMs < REBIND_AFTER_MS) return { action: 'wait' };
  if (!corePortHealthy) return { action: 'ensure-core' };
  if (unreachableMs >= RELAUNCH_AFTER_MS && now - lastRelaunchAt >= RELAUNCH_COOLDOWN_MS) return { action: 'relaunch-ui' };
  return { action: 'rebind' };
}

function journalRecovery(dataRootDir, entry) {
  try {
    fs.mkdirSync(dataRootDir, { recursive: true });
    fs.appendFileSync(path.join(dataRootDir, 'werkudara-recovery.jsonl'),
      JSON.stringify({ t: new Date().toISOString(), actor: 'werkudara', ...entry }) + '\n', 'utf8');
    return true;
  } catch { return false; }
}

// Relaunch args must never re-pin a stale Core session.
function relaunchArgs(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--session') { i++; continue; }
    out.push(argv[i]);
  }
  return out;
}

module.exports = { decideRecovery, journalRecovery, relaunchArgs, REBIND_AFTER_MS, RELAUNCH_AFTER_MS, RELAUNCH_COOLDOWN_MS };
