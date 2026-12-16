'use strict';
// Tool selection per turn: Damar carries only what the task needs.
// Offering every registered tool schema on every model call burned
// ~32k input tokens per call (615k in one demo turn). Core tools always
// ride along; the rest are ranked by keyword overlap with the request
// (plus organ synonyms from the self-model), and descriptions are
// slimmed. Nothing is removed from the registry: a later turn whose
// text matches another tool offers it again, and skill_search /
// tool_search remain the discovery door inside the turn.
const CORE_RE = /^(workspace_|organ_status|organ_open|mata_dewa_query|plan_update|skill_|tool_search|memory_|current_?time|agents_status|system_health|session_|full_context)/i;
const ORGAN_WORDS = {
  presence: 'presence wajah kartu ruang kerja utama dashboard',
  orb: 'orb idle wake bangun dengar',
  notch: 'notch drag drop notifikasi file',
  cli: 'cli terminal shell perintah command',
  control: 'control kontrol provider model katalog restart core runtime',
  'mata-dewa': 'mata dewa cctv gempa banjir peta globe kamera satelit cuaca hujan suhu angin petir sambaran geledek penerbangan pesawat kapal ais kebakaran api udara lalu lintas tempat kota lokasi',
  council: 'council pandawa diskusi debat riset brief',
  cybersec: 'cyber cybersec keamanan serangan insiden',
  otomasi: 'otomasi automation jadwal schedule cron job',
  finance: 'finance keuangan saldo kredit uang',
  projects: 'project proyek foundry',
  computer: 'computer use desktop layar klik mouse keyboard aplikasi gui screenshot',
  voice: 'voice suara tts stt bicara dengar mikrofon',
};
const tokens = s => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g) || []);
function slimParams(p, depth = 0) {
  if (!p || typeof p !== 'object' || depth > 6) return p;
  if (Array.isArray(p)) return p.map(v => slimParams(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(p)) {
    if (k === 'description' && typeof v === 'string') out[k] = v.length > 90 ? v.slice(0, 90) + '…' : v;
    else if (k === 'examples' || k === 'example') continue;
    else out[k] = slimParams(v, depth + 1);
  }
  return out;
}
function slimTool(tool) {
  if (!tool || typeof tool !== 'object') return tool;
  const desc = String(tool.description || '');
  const slimDesc = desc.length > 160 ? desc.slice(0, 160) + '…' : desc;
  const clone = Object.assign(Object.create(Object.getPrototypeOf(tool)), tool, { description: slimDesc });
  if (tool.parameters) clone.parameters = slimParams(tool.parameters);
  return clone;
}
function selectTools(tools, text, { max = 16 } = {}) {
  const all = Array.isArray(tools) ? tools.filter(t => t && t.name) : [];
  if (all.length <= max) return all.map(slimTool);
  const want = tokens(text);
  const TOPIC_ORGAN = { cuaca: 'mata-dewa', hujan: 'mata-dewa', suhu: 'mata-dewa', petir: 'mata-dewa', sambaran: 'mata-dewa',
    geledek: 'mata-dewa', gempa: 'mata-dewa', banjir: 'mata-dewa', cctv: 'mata-dewa', penerbangan: 'mata-dewa',
    pesawat: 'mata-dewa', kapal: 'mata-dewa', kebakaran: 'mata-dewa', satelit: 'mata-dewa' };
  for (const [word, organ] of Object.entries(TOPIC_ORGAN)) if (want.has(word)) for (const w of tokens(ORGAN_WORDS[organ])) want.add(w);
  for (const [organ, words] of Object.entries(ORGAN_WORDS)) {
    if (want.has(organ) || [...want].some(w => organ.startsWith(w) && w.length >= 4)) for (const w of tokens(words)) want.add(w);
  }
  const core = [], rest = [];
  for (const t of all) (CORE_RE.test(t.name) ? core : rest).push(t);
  const scored = rest.map(t => {
    const hay = tokens(t.name.replace(/[_-]+/g, ' ') + ' ' + (t.description || '') + ' ' + JSON.stringify(t.meta?.keywords || ''));
    let score = 0;
    for (const w of want) if (hay.has(w)) score += t.name.toLowerCase().includes(w) ? 3 : 1;
    return { t, score };
  }).sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name));
  const picked = [...core];
  for (const { t, score } of scored) {
    if (picked.length >= max) break;
    if (score > 0) picked.push(t); // no score-0 filler: irrelevant schemas are pure token burn; tool_search/skill_search stay the discovery door
  }
  return picked.slice(0, max).map(slimTool);
}
module.exports = { selectTools, slimTool, slimParams, CORE_RE };
