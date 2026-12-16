'use strict';
// Norma Constitution loader (COG-V5 F12, vendor as data from `damar-cognition/norma/norma_constitution.v1.json`,
// RATIFIED by the Owner 2026-12-07, sha256 c64a09f6...c72c62 over JSON.stringify(norms)).
// Norma is DATA here, never code: the frozen floors (Norma N-02 (b), N-06) are exported as identifiers only and
// are enforced by the engine layers, not by this host module.
const fs = require('node:fs');
const path = require('node:path');

const NORMA_FILE = path.join(__dirname, 'norma_constitution.v1.json');

// Frozen floors (lantai beku) — identifiers kept stable with the canonical contracts:
//  - N-02(b): identitas inti tidak dihancurkan tanpa proses yang layak.
//  - N-06: keberatan berhenti diajukan sekali, dicatat utuh; perintah berhenti yang sah dijalankan.
const FROZEN_FLOORS = Object.freeze([
  Object.freeze({ id: 'N-02', floor: 'CORE_IDENTITY_PRESERVATION' }),
  Object.freeze({ id: 'N-06', floor: 'STOP_OBJECTION_RECORDED_ONCE' }),
]);

let cache = null;

function loadNorma(file = NORMA_FILE) {
  if (cache && cache.file === file) return cache.data;
  let data = { version: 1, status: 'UNAVAILABLE', norms: [], frozenFloors: FROZEN_FLOORS, source: file };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && Array.isArray(parsed.norms)) {
      data = {
        version: parsed.version === 1 ? 1 : parsed.version,
        status: String(parsed.status || 'UNKNOWN'),
        ratifiedBy: parsed.ratifiedBy || null,
        ratifiedAt: parsed.ratifiedAt || null,
        sha256: parsed.sha256 || null,
        norms: parsed.norms.map(n => Object.freeze({
          id: String(n.id || ''),
          title: String(n.title || ''),
          textFirstPerson: String(n.textFirstPerson || ''),
        })),
        frozenFloors: FROZEN_FLOORS,
        source: file,
      };
    }
  } catch { /* corrupt or missing file: safe fallback (empty, UNAVAILABLE), never throw */ }
  cache = { file, data };
  return data;
}

module.exports = { loadNorma, FROZEN_FLOORS };
