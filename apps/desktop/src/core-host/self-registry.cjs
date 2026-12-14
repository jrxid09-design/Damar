'use strict';
// Self-registry (Owner 2026-12-15, anti-amnesia): Damar's map of itself is
// BUILT from the real registries in code, never hand-maintained memory.
// Organs come from self-model.json, Mata Dewa coverage from
// mata-dewa/query.cjs (kinds + layer catalog) and mata-dewa/feeds.cjs
// (feed labels, attribution, limits), tools are scanned from
// workspace-tools.cjs source, skills are passed in by the caller when a
// catalog exists. A feature that ships without registering here fails
// test/self-registry.test.cjs instead of becoming invisible to Damar.
// A fresh clone gets the same registry: everything below is in the repo.
const fs = require('node:fs');
const path = require('node:path');

const MODEL = JSON.parse(fs.readFileSync(path.join(__dirname, 'self-model.json'), 'utf8'));
const mataQuery = require('../mata-dewa/query.cjs');
const { FEEDS } = require('../mata-dewa/feeds.cjs');

const RULE = 'Aturan peta diri: sebelum mencari website luar, cek peta ini. '
  + 'Cakupan ada di organ sendiri = WAJIB pakai organ itu (cuaca/petir/gempa/CCTV/satelit/penerbangan/kapal/kebakaran = mata_dewa_query, bukan web/shell, jangan suruh owner buka BMKG). '
  + 'Website luar hanya bila organ gagal/kosong, diakui jujur.';

function organEntries() {
  return MODEL.layer1_map.map(m => {
    const card = MODEL.layer2_cards[m.id] || {};
    return {
      id: m.id, kind: 'organ', name: m.organ,
      capability: m.fungsi, coverage: m.kapan,
      invoke: (card.cara || []).join('; '),
      examples: [], limits: card.batas || '',
      keywords: [m.id, m.organ],
    };
  });
}

function mataDewaEntries() {
  const kinds = Object.entries(mataQuery.KIND_LABEL).map(([kind, label]) => {
    const feedIds = mataQuery.KIND_FEEDS[kind] || [];
    const feeds = feedIds.map(id => FEEDS[id]).filter(Boolean);
    const words = Object.entries(mataQuery.KIND_ALIASES).filter(([, v]) => v === kind).map(([k]) => k);
    return {
      id: 'mata-dewa:' + kind, kind: 'data', organ: 'mata-dewa', name: 'Mata Dewa ' + label,
      capability: label + ' per tempat/kota Indonesia atau koordinat',
      coverage: feeds.length ? feeds.map(f => f.label + ' (' + f.attribution + ')').join('; ')
        : (kind === 'cctv' ? 'Sumber CCTV publik aktif + kamera owner' : 'Resolusi tempat/status Mata Dewa Core'),
      invoke: "mata_dewa_query({kind:'" + kind + "', place:'<kota>'})",
      examples: kind === 'cuaca' ? ['cuaca Semarang'] : kind === 'petir' ? ['kapan terakhir kali ada sambaran petir di bogor'] : [],
      limits: feeds.map(f => f.limits).filter(Boolean).join(' ') || 'Hasil kosong/error dilaporkan jujur dengan sumber dan waktu.',
      keywords: [kind, label.toLowerCase(), ...words],
    };
  });
  const layers = mataQuery.LAYERS.map(l => ({
    id: 'mata-dewa-layer:' + l.id, kind: 'layer', organ: 'mata-dewa', name: 'Lapisan ' + l.label,
    capability: 'Lapisan globe ' + l.label + ' (' + l.shape + '), klik nyala/mati, klik item fokus + detail, pencarian dan segarkan di panel Status Feed',
    coverage: l.endpoint || 'Data lokal titik pantau di globe',
    invoke: 'organ_open({organ:\'mata-dewa\'}) lalu panel Status Feed / lapisan ' + l.id,
    examples: [], limits: l.status === 'static'
      ? 'Snapshot statis, bukan data live; waktu data belum diketahui bila metadata tidak ada.'
      : 'Status segar/basi/mati ditampilkan jujur di kartu feed.',
    keywords: [l.id, l.label.toLowerCase(), ...l.keywords],
  }));
  return [...kinds, ...layers];
}

// Tools are scanned from the real tool source so a new tool registers
// itself; the description's first sentence is its capability.
function scanTools(files = ['workspace-tools.cjs', 'computer-use.cjs', 'skill-catalog.cjs'].map(f => path.join(__dirname, f))) {
  let src = '';
  for (const file of [].concat(files)) { try { src += fs.readFileSync(file, 'utf8') + '\n'; } catch {} }
  if (!src) return [];
  const out = [], seen = new Set();
  const re = /name:\s*'([a-z][a-z0-9_]*)',\s*description:\s*'((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(src))) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    const desc = m[2].replace(/\\'/g, "'");
    out.push({
      id: 'tool:' + m[1], kind: 'tool', name: m[1],
      capability: desc.split('. ')[0].slice(0, 220),
      coverage: desc.slice(0, 300), invoke: m[1] + '({...})',
      examples: [], limits: '',
      keywords: [m[1], ...m[1].split('_')],
    });
  }
  return out;
}

function skillEntries(skills = []) {
  return (skills || []).filter(s => s && s.name).map(s => ({
    id: 'skill:' + s.name, kind: 'skill', name: s.name,
    capability: String(s.description || '').slice(0, 220),
    coverage: String(s.source || 'skill catalog'),
    invoke: "skill_load({name:'" + s.name + "'})",
    examples: [], limits: '', keywords: [s.name],
  }));
}

// Built-in skills register themselves from the real skill catalog folders
// (apps/desktop/skills/<name>/SKILL.md) so a clone user gets them too and a
// new skill is never invisible. Local/owner skills join via buildRegistry
// {skills} from the caller that owns the catalog instance.
function builtinSkills() {
  try {
    const { indexDir, BUILTIN_DIR } = require('./skill-catalog.cjs');
    return indexDir(BUILTIN_DIR, () => 'Damar (asli)', { enforceLicenseGate: true }).skills;
  } catch { return []; }
}

function buildRegistry({ tools = null, skills = null } = {}) {
  if (skills === null) skills = builtinSkills();
  const toolEntries = tools
    ? tools.filter(t => t && t.name).map(t => ({
        id: 'tool:' + t.name, kind: 'tool', name: t.name,
        capability: String(t.description || '').split('. ')[0].slice(0, 220),
        coverage: String(t.description || '').slice(0, 300),
        invoke: t.name + '({...})', examples: [], limits: '',
        keywords: [t.name, ...String(t.name).split('_')],
      }))
    : scanTools();
  const entries = [...organEntries(), ...mataDewaEntries(), ...toolEntries, ...skillEntries(skills)];
  return { entries, byId: new Map(entries.map(e => [e.id, e])), builtAt: new Date().toISOString() };
}

let cached = null;
function defaultRegistry() {
  if (!cached) cached = buildRegistry();
  return cached;
}

// Compact map: always in context. One line per organ plus the Mata Dewa
// coverage line; detail cards are taken only when a task touches them.
function mapText(registry = defaultRegistry()) {
  const lines = [MODEL.identity, RULE];
  for (const e of registry.entries.filter(x => x.kind === 'organ'))
    lines.push(e.id + ': ' + e.capability.slice(0, 86) + '.');
  const mata = registry.entries.filter(x => x.kind === 'data').map(x => x.id.slice('mata-dewa:'.length));
  const layers = registry.entries.filter(x => x.kind === 'layer')
    .map(x => x.name.replace('Lapisan ', '').replace(' Langsung', '').replace(' Aktif FIRMS', ' FIRMS').replace(' (24 jam)', ''));
  lines.push('mata-dewa data (mata_dewa_query kind): ' + mata.join(', ') + '.');
  lines.push('mata-dewa lapisan (' + layers.length + '): ' + layers.join(', ') + '.');
  const tools = registry.entries.filter(x => x.kind === 'tool').map(x => x.name);
  const grouped = tools.filter(n => !/^(workspace_|computer_use_)/.test(n));
  const skillCount = registry.entries.filter(x => x.kind === 'skill').length;
  if (skillCount) lines.push('skill terdaftar (' + skillCount + '): cari dengan skill_search, muat dengan skill_load sebelum memakai.');
  lines.push('tool terdaftar (' + tools.length + '): ' + grouped.join(', ')
    + ', workspace_* (' + tools.filter(n => n.startsWith('workspace_')).length + ')'
    + ', computer_use_* (' + tools.filter(n => n.startsWith('computer_use_')).length + ').');
  return lines.join('\n');
}

function matchCoverage(registry, text) {
  const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  return registry.entries.filter(e => (e.keywords || []).some(k => {
    const kw = String(k).toLowerCase();
    return kw.length >= 3 && t.includes(' ' + kw.replace(/[^a-z0-9]+/g, ' ').trim() + ' ');
  }));
}

function cardText(entry) {
  if (!entry) return null;
  const lines = ['Kartu ' + entry.id + ' (' + entry.name + '):',
    'Kemampuan: ' + entry.capability + '.',
    'Cakupan data: ' + entry.coverage + '.',
    'Cara memanggil: ' + entry.invoke + '.'];
  if (entry.examples && entry.examples.length) lines.push('Contoh perintah: ' + entry.examples.join('; ') + '.');
  if (entry.limits) lines.push('Batas: ' + entry.limits);
  return lines.join('\n');
}

// Registration gate: every name a feature claims must exist in the
// registry, or the build/test fails loudly instead of amnesia later.
function assertRegistered(registry, ids) {
  const missing = (ids || []).filter(id => !registry.byId.has(id));
  if (missing.length) throw Object.assign(Error('SELF_REGISTRY_MISSING:' + missing.join(',')), { code: 'SELF_REGISTRY_MISSING', missing });
  return true;
}

function experienceFile() {
  if (process.env.DAMAR_SELF_EXPERIENCE_FILE) return process.env.DAMAR_SELF_EXPERIENCE_FILE;
  const local = process.env.DAMAR_USER_LOCALAPPDATA || process.env.LOCALAPPDATA;
  return local ? path.join(local, 'DAMAR', 'profile', 'self-experience.jsonl') : null;
}

// Experience is recorded after use (fail-open: never blocks a turn).
function recordUse({ organ, tugas, hasil, pelajaran } = {}, file = experienceFile()) {
  if (!file || !organ) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({
      waktu: new Date().toISOString(), organ,
      tugas: String(tugas || '').slice(0, 300),
      hasil: String(hasil || '').slice(0, 300),
      pelajaran: String(pelajaran || '').slice(0, 300),
    }) + '\n');
    return true;
  } catch { return false; }
}

// Discovery: every layer/feed/tool id that exists in the real code must be
// in the registry. A new feature that forgets to register fails here.
function discoverIds() {
  const ids = [];
  for (const l of mataQuery.LAYERS) ids.push('mata-dewa-layer:' + l.id);
  for (const k of Object.keys(mataQuery.KIND_LABEL)) ids.push('mata-dewa:' + k);
  try {
    const bridge = fs.readFileSync(path.join(__dirname, '..', 'presence', 'gods-eye-bridge.cjs'), 'utf8');
    const m = /var LAYER_ORDER=\[([^\]]+)\]/.exec(bridge);
    if (m) for (const raw of m[1].split(',')) {
      const id = raw.trim().replace(/^'|'$/g, '');
      if (id && id !== 'damar-feed-status') ids.push('mata-dewa-layer:' + id);
    }
  } catch {}
  for (const e of scanTools()) ids.push(e.id);
  for (const s of builtinSkills()) ids.push('skill:' + s.name);
  return [...new Set(ids)];
}

module.exports = {
  RULE, buildRegistry, defaultRegistry, mapText, matchCoverage,
  cardText, assertRegistered, recordUse, experienceFile, scanTools,
  builtinSkills, discoverIds,
};
