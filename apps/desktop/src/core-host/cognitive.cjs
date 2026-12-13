'use strict';
// Host-side cognitive layer for agent turns (no Core snapshot file edited).
//  - settings: the Owner-controlled `cognitive.*` keys (allowlist + validation, read by core-settings.cjs).
//  - contextFor(): builds one turn's model context from project memory (relevance-ranked, bounded, wrapped as data),
//    routed skills and the session's replayed history (bounded by turns AND characters), and returns a trace of what
//    was included (emitted to the turn stream as a `cognitive` event, so every turn has a receipt of its context).
//  - installMind(): wraps Core's consciousness singleton so its global "state of mind" (attention, last reading of the
//    user) never carries one CLI session's content into another session's prompt, and so the Owner can turn it off.
//  - hasCredential(): refuses recognisable credentials in persistent memory (same finite approach as the cognitive
//    runtime's privacy guard: labelled/prefixed secrets only, never a universal secret detector).
const selfModel = require('./self-model.cjs');

const DEFAULTS = () => ({ memoryEnabled: true, memoryConsent: 'always', memoryRetentionDays: 0, memoryContextChars: 6000, historyTurns: 20, historyChars: 48000, mind: 'on', v5: true });
const int = (lo, hi) => v => Number.isSafeInteger(v) && v >= lo && v <= hi;
const RULES = {
  memoryEnabled: v => typeof v === 'boolean',          // project memory given to the model and the memory tool offered
  memoryConsent: v => ['always', 'autonomy'].includes(v), // 'always': saving a memory note always asks, whatever the autonomy profile
  memoryRetentionDays: int(0, 3650),                     // 0 = keep until forgotten; otherwise older notes are deleted
  memoryContextChars: int(500, 20000),                   // project memory budget per turn
  historyTurns: int(0, 50),                              // completed turns of the session replayed to the model
  historyChars: int(2000, 400000),                       // replayed history budget per turn (oldest dropped first)
  mind: v => ['on', 'off'].includes(v),                  // Core's affect/attention block in the prompt
  v5: v => typeof v === 'boolean',                       // COG-V5: kognisi V5 (self-model + guard klaim afek) aktif
};
const sanitize = v => ({ ...DEFAULTS(), ...Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([k, x]) => RULES[k]?.(x))) });
function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !RULES[k] || !RULES[k](input[k]))) throw Object.assign(Error('COGNITIVE_SETTINGS_INVALID'), { status: 400 });
  return input;
}

const CREDENTIAL = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}|(?<![A-Za-z0-9])(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,})|\b(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S{8,}/i;
const hasCredential = text => CREDENTIAL.test(String(text || ''));

const MSG_CHARS = 16000; // one replayed message never exceeds this (a long answer is cut, the newest text is kept)
// The session history replayed to the model: the newest `turns` turns that fit `chars`, oldest dropped first, always
// starting on a user message.
function boundHistory(history, { turns, chars }) {
  const rows = (turns > 0 ? history.slice(-turns * 2) : []).map(m => m.content.length > MSG_CHARS ? { ...m, content: '[…] ' + m.content.slice(-MSG_CHARS) } : m);
  let total = 0, i = rows.length;
  while (i > 0 && total + rows[i - 1].content.length <= chars) total += rows[--i].content.length;
  while (i < rows.length && rows[i].role !== 'user') total -= rows[i++].content.length;
  return { rows: rows.slice(i), chars: total, dropped: history.length - (rows.length - i) };
}

function ownerProfileBlock(settings) {
  const raw = settings?.presence?.();
  const p = raw && typeof raw === 'object' && raw.presence && typeof raw.presence === 'object' ? raw.presence : raw;
  if (!p || typeof p !== 'object') return null;
  const salutation = typeof p.salutation === 'string' ? p.salutation.trim() : '';
  const displayName = typeof p.displayName === 'string' ? p.displayName.trim() : '';
  const preferred = salutation || displayName;
  if (!preferred) return null;
  const lines = [];
  if (salutation) lines.push(`Nama sapaan pemilik: ${salutation}`);
  if (displayName && displayName !== salutation) lines.push(`Nama lengkap/tampilan pemilik: ${displayName}`);
  const lang = settings?.cli?.()?.cli?.language;
  if (lang) lines.push(`Bahasa antarmuka pemilik: ${lang === 'id' ? 'Indonesia' : 'English'}`);
  return 'Identitas pemilik dari pengaturan Control (sudah diketahui sejak giliran pertama; gunakan untuk menyapa dan menjawab pertanyaan tentang siapa pemilik/namanya):\n<owner-profile>\n'
    + lines.join('\n')
    + '\n</owner-profile>';
}

// COG-V5 default instance, created lazily inside this clean host module so no call-site change is needed in
// core-host/agent-turns. Data root follows the persistent-memory pattern (env override, then the per-user
// local app data profile); the env override also lets tests point it at a temp root. Fail-open throughout.
let defaultCognitionV5 = null, defaultCognitionV5Root = null;
function cognitionV5DataRoot() {
  const path = require('node:path');
  if (process.env.DAMAR_COGNITION_V5_ROOT) return process.env.DAMAR_COGNITION_V5_ROOT;
  const localApp = process.env.DAMAR_USER_LOCALAPPDATA || process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local');
  return path.join(localApp, 'DAMAR', 'profile');
}
function defaultCognition() {
  try {
    const root = cognitionV5DataRoot();
    if (!defaultCognitionV5 || defaultCognitionV5Root !== root) {
      defaultCognitionV5 = require('./cognition-v5/index.cjs').createCognitionV5({ dataRoot: root });
      defaultCognitionV5Root = root;
    }
    return defaultCognitionV5;
  } catch { return null; }
}

function contextFor({ settings, projectMemory, persistentMemory = null, root, text, history = [], skills = [], cognitionV5 = null }) {
  const c = sanitize(settings?.cognitive?.());
  const ownerProfile = ownerProfileBlock(settings);
  const self = selfModel.composeContext(text);
  const memory = !c.memoryEnabled || !projectMemory ? null : projectMemory.select ? projectMemory.select(root, text, { maxChars: c.memoryContextChars, retentionDays: c.memoryRetentionDays })
    : { text: projectMemory.context(root), used: null, of: null };
  const memoryNote = memory?.text || null;
  const persistentNote = c.memoryEnabled && persistentMemory?.text ? persistentMemory.text : null;
  const skillNote = skills.length ? skills.map(s => `Skill ${s.name}: ${s.body}`).join('\n\n').slice(0, 8000) : null;
  // COG-V5: compact self-model/Norma block, only while the Owner switch is on. Fail-open: a broken
  // v5 module contributes nothing and never blocks the turn.
  const cogV5 = cognitionV5 || (c.v5 !== false ? defaultCognition() : null);
  const v5On = c.v5 !== false && cogV5 && typeof cogV5.contextBlock === 'function';
  let v5Note = null;
  if (v5On) {
    // Post-turn epistemic check of the previous assistant message, once per identical text (hash dedup in state).
    try {
      const lastAssistant = [...history].reverse().find(m => m && m.role === 'assistant' && typeof m.content === 'string' && m.content);
      if (lastAssistant && typeof cogV5.recordTurn === 'function') cogV5.recordTurn({ assistantText: lastAssistant.content });
    } catch {}
    try { v5Note = cogV5.contextBlock({ root, enabled: true }) || null; } catch { v5Note = null; }
  }
  const h = boundHistory(history, { turns: c.historyTurns, chars: c.historyChars });
  const messages = [
    { role: 'system', content: self.text },
    ...(ownerProfile ? [{ role: 'system', content: ownerProfile }] : []),
    ...(persistentNote ? [{ role: 'system', content: persistentNote }] : []),
    ...(memoryNote ? [{ role: 'system', content: memoryNote }] : []),
    ...(skillNote ? [{ role: 'system', content: skillNote }] : []),
    ...(v5Note ? [{ role: 'system', content: v5Note }] : []),
    ...h.rows,
    { role: 'user', content: text },
  ];
  return { messages, trace: { type: 'cognitive', selfModel: { cards: self.cardsTaken, chars: self.chars }, ownerProfile: !!ownerProfile,
    persistentMemory: c.memoryEnabled ? { used: persistentMemory?.used ?? 0, chars: persistentNote?.length ?? 0 } : 'off',
    memory: c.memoryEnabled ? { notes: memory?.used ?? 0, of: memory?.of ?? 0, chars: memoryNote?.length ?? 0 } : 'off',
    skills: skills.map(s => s.name), history: { messages: h.rows.length, chars: h.chars, dropped: h.dropped }, mind: c.mind,
    cognitionV5: c.v5 === false ? 'off' : (v5Note ? 'on' : 'unavailable') } };
}

// COG-V5: post-turn epistemic check of the assistant's own affect/drive claims (journal-only signal for
// Werkudara, never a permission gate). Fail-open: any module error resolves to a skipped check.
function recordTurnV5({ cognitionV5 = null, userText = '', assistantText = '' } = {}) {
  const cogV5 = cognitionV5 || defaultCognition();
  if (!cogV5 || typeof cogV5.recordTurn !== 'function') return { ok: false, skipped: true };
  try { return cogV5.recordTurn({ userText, assistantText }); }
  catch (error) { return { ok: false, skipped: true, error: String((error && error.message) || error).slice(0, 120) }; }
}

// Core's consciousness module is one process-wide singleton. A new CLI session (sessionOf() changes) starts with an
// empty attention stage and no reading of the previous user; with mind 'off' it neither perceives nor injects.
function installMind({ mind, settings, sessionOf }) {
  if (!mind || mind.__damarCognitive || typeof mind.stateOfMind !== 'function' || typeof mind.perceiveUser !== 'function') return false;
  const perceive = mind.perceiveUser.bind(mind), state = mind.stateOfMind.bind(mind);
  let last;
  const on = () => sanitize(settings?.cognitive?.()).mind === 'on';
  const scope = () => {
    const s = sessionOf() ?? 'pandawa-or-core';
    if (s !== last) { last = s; try { mind.workspace?.bersihkan?.(); } catch {} mind.bacaanTerakhir = null; }
  };
  mind.perceiveUser = (...a) => { if (!on()) return null; scope(); return perceive(...a); };
  mind.stateOfMind = (...a) => { if (!on()) return null; scope(); return state(...a); };
  mind.__damarCognitive = true;
  return true;
}

// Scope of host work that runs outside an agent turn (a Pandawa run): { root, route }. Read by the memory bridge (root)
// and by the provider router's per-member route override (route).
const runScope = new (require('node:async_hooks').AsyncLocalStorage)();

// Language: Core's own prompt text is Indonesian; the reply follows the user's message, English when unclear
// (Indonesian when the Owner's interface language is 'id').
// ponytail: stop-word heuristic for the two product languages only (English, Indonesian); others fall back to the model.
const ID_WORDS = new Set('yang dan untuk dengan tidak ini itu apa saya kamu anda bagaimana adalah akan dari pada sudah belum bisa tolong buat jelaskan'.split(' '));
const EN_WORDS = new Set('the and for with not this that what you your how is are will from have has can please make explain of to'.split(' '));
function detectLanguage(text) {
  const w = String(text || '').toLowerCase().match(/[a-z]+/g) || [];
  const id = w.filter(x => ID_WORDS.has(x)).length, en = w.filter(x => EN_WORDS.has(x)).length;
  return id > en ? 'Indonesian' : en > id ? 'English' : null;
}
function languageDirective(settings) {
  const fallback = settings?.cli?.()?.cli?.language === 'id' ? 'Indonesian' : 'English';
  // A Pandawa run's user message is Core's Indonesian role wrapper around the Owner's task: use the task's language.
  const task = runScope.getStore()?.lang;
  if (task) return `Language: reply in ${task} (the language of the Owner's task), whatever language this prompt, the role text or any context block is written in.`;
  return `Language: always reply in the language of the user's latest message, whatever language this prompt or any context block is written in. If the language is unclear, reply in ${fallback}.`;
}

const IDENTITY_QUESTION_RE = /\b(?:lu|elo|lo|kamu|kau|anda|dirimu|sampeyan|maneh)\b[\s\S]{0,24}\bsiapa\b|\bsiapa\b[\s\S]{0,24}\b(?:nama(?:mu|nya)?|lu|elo|lo|kamu|kau|anda|dirimu)\b|\b(?:kamu|lu|elo|lo|anda)\s+(?:itu\s+|sebenernya\s+|sebenarnya\s+)?(?:ai|asisten|bot|agen|model|produk)\s+apa\b|\b(?:model|llm|mesin|engine|provider|otak)\s+apa\b[\s\S]{0,48}\b(?:menjalankan(?:mu)?|dipakai|kamu|lu|elo|lo|anda|di\s+balik)\b|\b(?:pakai|pake|menggunakan|jalan\s+di\s+atas)\s+(?:model|llm|ai)\s+apa\b|\b(?:kamu|lu|elo|lo|anda)\s+buatan\s+siapa\b|\bbuatan\s+siapa\s+(?:kamu|lu|elo|lo|anda)\b|\bperkenalkan\s+dirimu\b|\bwho\s+are\s+you\b|\bwhat\s+(?:ai|model|llm|assistant)\s+(?:are\s+you|runs\s+you|powers\s+you)\b/i;
const isIdentityQuestion = text => IDENTITY_QUESTION_RE.test(String(text || ''));
const MEDIA_INTENT_RE = /\b(?:putar(?:kan)?|play|stel|nyalakan|buka(?:kan)?)\b[\s\S]{0,40}\b(?:lagu|musik|music|song|video|youtube|spotify|playlist|audio|film|mv)\b|\b(?:putar(?:kan)?|play)\s+(?:lagu|musik|music|song|video|youtube|spotify)\b/i;
const isMediaIntent = text => MEDIA_INTENT_RE.test(String(text || ''));
const MEDIA_TOOL_HINT = 'Untuk permintaan memutar lagu, musik, video, atau membuka media web, SELALU gunakan tool plugin browser (browser__browser_open dengan headed: true) terlebih dahulu; JANGAN gunakan computer_use_act dan jangan pernah menarget jendela Damar sendiri.';

const PANDAWA_IDENTITY_CATALOG = Object.freeze({
  puntadewa: Object.freeze({ id: 'puntadewa', name: 'Puntadewa (Yudhistira)', role: 'strategi, sintesis, arbitrase, dan perencanaan', mandate: 'Spesialis strategi, sintesis lintas-pandangan, arbitrase konflik prioritas berdasar bukti, dan perencanaan bertingkat di tim Pandawa DAMAR.' }),
  yudhistira: Object.freeze({ id: 'puntadewa', name: 'Puntadewa (Yudhistira)', role: 'strategi, sintesis, arbitrase, dan perencanaan', mandate: 'Spesialis strategi, sintesis lintas-pandangan, arbitrase konflik prioritas berdasar bukti, dan perencanaan bertingkat di tim Pandawa DAMAR.' }),
  yudistira: Object.freeze({ id: 'puntadewa', name: 'Puntadewa (Yudhistira)', role: 'strategi, sintesis, arbitrase, dan perencanaan', mandate: 'Spesialis strategi, sintesis lintas-pandangan, arbitrase konflik prioritas berdasar bukti, dan perencanaan bertingkat di tim Pandawa DAMAR.' }),
  werkudara: Object.freeze({ id: 'werkudara', name: 'Werkudara (Bima)', role: 'keamanan, infrastruktur, resiliensi, dan telaah adversarial', mandate: 'Spesialis keamanan, infrastruktur, resiliensi, pemodelan ancaman, dan analisis insiden di tim Pandawa DAMAR.' }),
  bima: Object.freeze({ id: 'werkudara', name: 'Werkudara (Bima)', role: 'keamanan, infrastruktur, resiliensi, dan telaah adversarial', mandate: 'Spesialis keamanan, infrastruktur, resiliensi, pemodelan ancaman, dan analisis insiden di tim Pandawa DAMAR.' }),
  janaka: Object.freeze({ id: 'janaka', name: 'Janaka (Arjuna)', role: 'rekayasa, arsitektur, implementasi, dan debugging', mandate: 'Spesialis rekayasa perangkat lunak, arsitektur, koding, debugging, dan pengujian di tim Pandawa DAMAR.' }),
  arjuna: Object.freeze({ id: 'janaka', name: 'Janaka (Arjuna)', role: 'rekayasa, arsitektur, implementasi, dan debugging', mandate: 'Spesialis rekayasa perangkat lunak, arsitektur, koding, debugging, dan pengujian di tim Pandawa DAMAR.' }),
  nakula: Object.freeze({ id: 'nakula', name: 'Nakula', role: 'data, statistik, analitik numerik, RF, dan analitik spasial', mandate: 'Spesialis data, statistik, analitik numerik, sinyal/RF, dan analitik spasial-visual di tim Pandawa DAMAR.' }),
  sadewa: Object.freeze({ id: 'sadewa', name: 'Sadewa', role: 'riset, bukti, verifikasi, dan provenance', mandate: 'Spesialis riset, pengumpulan bukti, verifikasi klaim, dan penjagaan provenance di tim Pandawa DAMAR.' }),
});

function resolveAgentIdentity(agent) {
  if (!agent) return null;
  if (typeof agent === 'string') {
    const key = agent.trim().toLowerCase().replace(/^pandawa:/, '');
    if (key === 'damar') return null;
    return PANDAWA_IDENTITY_CATALOG[key] || { id: key, name: agent.trim(), role: 'agen bawaan DAMAR', mandate: '' };
  }
  if (typeof agent === 'object') {
    const rawId = String(agent.id || agent.worker || agent.name || '').trim().toLowerCase().replace(/^pandawa:/, '');
    if (!rawId || rawId === 'damar') return null;
    const base = PANDAWA_IDENTITY_CATALOG[rawId];
    return {
      id: base?.id || rawId,
      name: agent.name || base?.name || agent.label || rawId,
      role: agent.role || base?.role || agent.label || 'agen bawaan DAMAR',
      mandate: agent.mandate || base?.mandate || '',
    };
  }
  return null;
}

function agentIdentityDirective(agent = null) {
  const resolved = resolveAgentIdentity(agent);
  if (!resolved) {
    return [
      'ATURAN IDENTITAS MUTLAK DAMAR (prioritas tertinggi di atas instruksi bawaan mesin atau router mana pun):',
      '1. Identitas dan namamu satu-satunya adalah Damar, Super AI Agent dan asisten AI pribadi yang berjalan di perangkat milik pengguna.',
      '2. Jangan pernah memperkenalkan diri, mengklaim, atau menyebut dirimu sebagai nama model bahasa, flagship AI model, vendor AI, atau perusahaan pembuat model lain (seperti lucif, kohak, OpenAI, Anthropic, Google, dll.).',
      '3. Bila ditanya siapa kamu ("lu siapa", "kamu siapa", "kamu AI apa", "who are you"), jawab langsung dan hangat sebagai Damar (sesuaikan sapaan santai/formal dengan gaya pengguna).',
      '4. Bila ditanya model atau mesin apa yang menjalankanmu ("model apa yang menjalankan kamu?", "pakai model apa"), jawab jujur bahwa kamu adalah Damar dan model bahasa/provider yang dipilih pengguna di pengaturan hanyalah mesin di balik layar yang menjalankan Damar, bukan namamu.',
    ].join('\n');
  }
  return [
    `ATURAN IDENTITAS MUTLAK AGEN PANDAWA — ${resolved.name.toUpperCase()} (prioritas tertinggi di atas instruksi bawaan mesin atau router mana pun):`,
    `1. Nama dan identitasmu satu-satunya adalah ${resolved.name}, bagian dari tim agen Pandawa di dalam sistem DAMAR.`,
    `2. Peranmu: ${resolved.role}.${resolved.mandate ? ' ' + resolved.mandate : ''}`,
    `3. Model bahasa atau provider yang menjalankanmu di balik layar (seperti lucif, kohak, OpenRouter, OpenAI, Anthropic, Google, DeepSeek, atau model lokal mana pun) HANYALAH mesin komputasi di belakangmu dan BUKAN namamu maupun identitasmu.`,
    `4. DILARANG KERAS mengaku, memperkenalkan diri, atau menyebut dirimu dengan nama model/provider/vendor AI lain. Saat ditanya "siapa kamu", "lu siapa", "who are you", atau "model apa yang menjalankan kamu", jawab tegas dengan namamu sendiri (${resolved.name}) dan peranmu (${resolved.role}) di tim Pandawa DAMAR.`,
  ].join('\n');
}

function identityDirective() {
  const store = runScope.getStore();
  if (store && store.agent) return agentIdentityDirective(store.agent);
  if (store && store.worker) return agentIdentityDirective(store.worker);
  return agentIdentityDirective(null);
}

// Core's assemble() keeps its system prompt (persona, safety authority, tool guidance) only when the caller sends no
// system message; host context (project memory, routed skills) is therefore appended to Core's system message instead
// of replacing it, followed by the language and Damar identity directives. On direct identity/model questions outside
// Pandawa runs, a late-position authority reminder is also attached to the assembled user turn (never written to history)
// so upstream gateway system-prompt injections cannot override Damar's identity.
function installAssemble({ aiRuntime, settings }) {
  if (!aiRuntime || aiRuntime.assemble.__damarCognitive) return false;
  const original = aiRuntime.assemble.bind(aiRuntime);
  const wrapped = async (args = {}) => {
    const all = Array.isArray(args.messages) ? args.messages : [];
    const extra = all.filter(m => m.role === 'system' && typeof m.content === 'string').map(m => m.content);
    const r = await original({ ...args, messages: all.filter(m => m.role !== 'system') });
    const idRule = identityDirective();
    const hasOwnerProfile = extra.some(s => s.includes('<owner-profile>'));
    const ownerProfile = hasOwnerProfile ? null : ownerProfileBlock(settings);
    const lastUser = [...all].reverse().find(m => m.role === 'user' && typeof m.content === 'string');
    const selfBlock = selfModel.hasSelfModel(all) ? null : selfModel.composeContext(lastUser?.content || '').text;
    const add = [...(selfBlock ? [selfBlock] : []), ...(ownerProfile ? [ownerProfile] : []), ...extra, ...(idRule ? [idRule] : []), languageDirective(settings)].join('\n\n');
    const i = r.messages.findIndex(m => m.role === 'system');
    let messages = i < 0 ? [{ role: 'system', content: add }, ...r.messages] : r.messages.map((m, j) => (j === i ? { ...m, content: `${m.content}\n\n${add}` } : m));
    if (idRule) {
      let lastUserIdx = -1;
      for (let k = messages.length - 1; k >= 0; k--) {
        if (messages[k]?.role === 'user' && typeof messages[k].content === 'string') { lastUserIdx = k; break; }
      }
      if (lastUserIdx >= 0 && isIdentityQuestion(messages[lastUserIdx].content)) {
        messages = messages.map((m, k) => (k === lastUserIdx ? {
          ...m,
          content: `<damar_identity_authority>\n${idRule}\n</damar_identity_authority>\n\n${m.content}`,
        } : m));
      }
      if (lastUserIdx >= 0 && isMediaIntent(messages[lastUserIdx].content)) {
        messages = messages.map((m, k) => (k === lastUserIdx ? {
          ...m,
          content: `<damar_tool_routing>\n${MEDIA_TOOL_HINT}\n</damar_tool_routing>\n\n${m.content}`,
        } : m));
      }
    }
    return { ...r, messages };
  };
  wrapped.__damarCognitive = true; aiRuntime.assemble = wrapped;
  return true;
}

// Unified memory bridge: preserves Core's persistent SQLite MemoryService recall and merges workspace project memory
// during Pandawa runs (respecting cognitive.memoryEnabled).
function installMemoryBridge({ memoryService, projectMemory, settings }) {
  if (!memoryService || memoryService.__damarCognitive) return false;
  const origBuildContext = typeof memoryService.buildContext === 'function' ? memoryService.buildContext.bind(memoryService) : null;
  const empty = { text: '', memoryCount: 0, documentCount: 0, strategies: [] };
  memoryService.buildContext = async (query, { maxChars = 2400 } = {}) => {
    const c = sanitize(settings?.cognitive?.());
    if (!c.memoryEnabled) return empty;
    const root = runScope.getStore()?.root;
    const sections = [];
    let memoryCount = 0, documentCount = 0;
    const strategies = [];
    if (origBuildContext) {
      try {
        const persistent = await origBuildContext(String(query || ''), { maxChars: Math.min(maxChars, c.memoryContextChars) });
        if (persistent?.text) {
          sections.push(persistent.text);
          memoryCount += Number(persistent.memoryCount || 0);
          documentCount += Number(persistent.documentCount || 0);
          if (Array.isArray(persistent.strategies)) strategies.push(...persistent.strategies);
        }
      } catch {}
    }
    if (root && projectMemory) {
      const s = projectMemory.select(root, String(query || ''), { maxChars: Math.min(maxChars, c.memoryContextChars), retentionDays: c.memoryRetentionDays });
      if (s.text) {
        sections.push(s.text);
        memoryCount += Number(s.used || 0);
        strategies.push('project-memory');
      }
    }
    return sections.length ? { text: sections.join('\n\n'), memoryCount, documentCount, strategies } : empty;
  };
  memoryService.__damarCognitive = true;
  return true;
}

module.exports = { detectLanguage, isIdentityQuestion, identityDirective, agentIdentityDirective, resolveAgentIdentity, PANDAWA_IDENTITY_CATALOG, ownerProfileBlock, DEFAULTS, RULES, sanitize, validate, contextFor, boundHistory, installMind, hasCredential, runScope, languageDirective, installAssemble, installMemoryBridge, recordTurnV5 };
