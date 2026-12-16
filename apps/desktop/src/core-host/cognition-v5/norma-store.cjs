'use strict';
// Norma store (Owner admin CRUD): the ratified constitution shipped in the repo
// (norma_constitution.v1.json) is the seed; the Owner's live copy persists in
// the profile data root (cognition-v5/norma.json) so a clone starts with the
// ratified Norma and every Control edit survives Core restarts and updates.
// Full CRUD, nothing locked (Control admin principle): create, edit, toggle
// enabled, delete, and reset back to the ratified seed. The cognition layer
// reads this store fresh each turn, so edits take effect on the next turn
// without a Core restart.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadNorma, FROZEN_FLOORS } = require('./norma.cjs');

const MAX_NORMS = 64;
const MAX_TITLE = 160;
const MAX_TEXT = 8000;

function fail(status, error) { return Object.assign(Error(error), { status }); }
const clean = (v, n) => String(v ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').trim().slice(0, n);

// Mirrors cognitive.cjs cognitionV5DataRoot so the API store and the turn
// context always read the same file.
function cognitionV5DataRoot() {
  if (process.env.DAMAR_COGNITION_V5_ROOT) return process.env.DAMAR_COGNITION_V5_ROOT;
  const localApp = process.env.DAMAR_USER_LOCALAPPDATA || process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local');
  return path.join(localApp, 'DAMAR', 'profile');
}
function defaultNormaFile() {
  return path.join(cognitionV5DataRoot(), 'cognition-v5', 'norma.json');
}

function seedNorms() {
  return loadNorma().norms.map(n => ({ id: n.id, title: n.title, textFirstPerson: n.textFirstPerson, enabled: true, origin: 'ratified' }));
}

function normalize(input, existing = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'NORMA_INVALID');
  const title = clean(input.title !== undefined ? input.title : (existing?.title || ''), MAX_TITLE);
  if (!title) throw fail(400, 'NORMA_TITLE_REQUIRED');
  const textFirstPerson = clean(input.textFirstPerson !== undefined ? input.textFirstPerson
    : (input.text !== undefined ? input.text : (existing?.textFirstPerson || '')), MAX_TEXT);
  if (!textFirstPerson) throw fail(400, 'NORMA_TEXT_REQUIRED');
  const enabled = input.enabled !== undefined ? input.enabled === true : (existing ? existing.enabled !== false : true);
  return { title, textFirstPerson, enabled };
}

function createNormaStore({ file } = {}) {
  const storeFile = file || defaultNormaFile();
  if (!path.isAbsolute(storeFile)) throw Error('NORMA_FILE_REQUIRED');

  function read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      if (Array.isArray(parsed?.norms)) {
        return parsed.norms
          .filter(n => n && typeof n.id === 'string' && n.id)
          .map(n => ({
            id: n.id,
            title: clean(n.title, MAX_TITLE),
            textFirstPerson: clean(n.textFirstPerson, MAX_TEXT),
            enabled: n.enabled !== false,
            origin: n.origin === 'ratified' ? 'ratified' : 'owner',
            updatedAt: typeof n.updatedAt === 'string' ? n.updatedAt : null,
          }));
      }
    } catch { /* missing or corrupt override: fall back to the ratified seed */ }
    return null;
  }
  function write(norms) {
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    const tmp = storeFile + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), norms }, null, 1), 'utf8');
    fs.renameSync(tmp, storeFile);
  }
  function current() { return read() || seedNorms(); }

  function status() {
    const norms = current();
    const seed = loadNorma();
    return {
      norms,
      count: norms.length,
      enabledCount: norms.filter(n => n.enabled).length,
      customized: read() !== null,
      seedStatus: seed.status,
      ratifiedBy: seed.ratifiedBy,
      ratifiedAt: seed.ratifiedAt,
      frozenFloors: FROZEN_FLOORS.map(f => f.id),
      generatedAt: Date.now(),
    };
  }
  function create(input) {
    const norms = current();
    if (norms.length >= MAX_NORMS) throw fail(409, 'NORMA_LIMIT_REACHED');
    let id = clean(input?.id, 32);
    if (id) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(id)) throw fail(400, 'NORMA_ID_INVALID');
      if (norms.some(n => n.id === id)) throw fail(409, 'NORMA_ID_EXISTS');
    } else {
      const nums = norms.map(n => /^N-(\d+)$/.exec(n.id)).filter(Boolean).map(m => Number(m[1]));
      id = 'N-' + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(2, '0');
      if (norms.some(n => n.id === id)) id = 'N-' + crypto.randomUUID().replace(/-/g, '').slice(0, 8);
    }
    const norma = { id, ...normalize(input), origin: 'owner', updatedAt: new Date().toISOString() };
    norms.push(norma); write(norms);
    return norma;
  }
  function update(id, input) {
    const norms = current();
    const i = norms.findIndex(n => n.id === id);
    if (i < 0) throw fail(404, 'NORMA_NOT_FOUND');
    const norma = { ...norms[i], ...normalize(input, norms[i]), id: norms[i].id, origin: norms[i].origin, updatedAt: new Date().toISOString() };
    norms[i] = norma; write(norms);
    return norma;
  }
  function remove(id) {
    const norms = current();
    const next = norms.filter(n => n.id !== id);
    if (next.length === norms.length) throw fail(404, 'NORMA_NOT_FOUND');
    write(next);
    return { removed: id, count: next.length };
  }
  function reset() {
    const norms = seedNorms();
    write(norms);
    return { reset: true, count: norms.length };
  }
  return { status, create, update, remove, reset, file: storeFile };
}

module.exports = { cognitionV5DataRoot, createNormaStore, defaultNormaFile, seedNorms, normalize };
