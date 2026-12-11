'use strict';
// Persistent memory path resolution, safe migration, live conversation fact consolidation,
// and persistent recall for DAMAR Core host. Plain Node, zero new dependencies.
const fs = require('node:fs');
const path = require('node:path');
const { hasCredential } = require('./cognitive.cjs');

const STOP_ENTITIES = new Set([
  'Aku', 'Saya', 'Gue', 'Gua', 'Kamu', 'Anda', 'Damar', 'Tolong', 'Ingat', 'Jangan',
  'Lupa', 'Halo', 'Hai', 'Hei', 'Selamat', 'Pagi', 'Siang', 'Sore', 'Malam', 'Terima',
  'Kasih', 'Siapa', 'Apa', 'Bagaimana', 'Kenapa', 'Dimana', 'Kapan', 'Yang', 'Dan',
  'Untuk', 'Dengan', 'Tidak', 'Bisa', 'Sudah', 'Belum', 'Akan', 'Dari', 'Pada', 'Ini',
  'Itu', 'Nama', 'Namaku', 'The', 'This', 'That', 'Please', 'Remember', 'Hello', 'Hey',
  'What', 'Who', 'Where', 'When', 'Why', 'How', 'My', 'Your', 'Our', 'Their',
]);

const TRIVIAL_RE = /^(?:halo|hai|hei|hi|hello|yo|ok|oke|sip|siap|makasih|terima\s+kasih|thanks|thank\s+you|tes|test|ping|siapa\s+namaku\??|who\s+am\s+i\??|lu\s+siapa\??|kamu\s+siapa\??)\s*[!.?]*$/i;

function resolvePersistentMemoryDb({ dataRoot = null, scratch = null, settingsFile = null, env = process.env } = {}) {
  const isTest = env.DAMAR_CORE_TEST_FIXTURES === '1' || env.NODE_ENV === 'test';
  const localApp = env.DAMAR_USER_LOCALAPPDATA || env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local');
  const prodProfileDb = path.resolve(localApp, 'DAMAR', 'profile', 'memory.db').toLowerCase();
  const safePath = (p) => {
    const resolved = path.resolve(p);
    if (isTest && resolved.toLowerCase() === prodProfileDb) return null;
    return resolved;
  };
  if (env.DAMAR_MEMORY_DB && path.isAbsolute(env.DAMAR_MEMORY_DB)) {
    const ok = safePath(env.DAMAR_MEMORY_DB);
    if (ok) return ok;
  }
  if (settingsFile && path.isAbsolute(settingsFile)) {
    const ok = safePath(path.join(path.dirname(path.resolve(settingsFile)), 'memory.db'));
    if (ok) return ok;
  }
  const base = (dataRoot && path.isAbsolute(dataRoot)) ? path.resolve(dataRoot)
    : (scratch && path.isAbsolute(scratch)) ? path.resolve(scratch)
    : (isTest ? require('node:os').tmpdir() : path.join(process.cwd(), 'data'));
  return path.join(base, 'memory', 'memory.db');
}

function migrateMemoryDbIfNeeded({ targetFile, legacyCandidates = [] } = {}) {
  if (!targetFile || !path.isAbsolute(targetFile)) return { migrated: false, reason: 'NO_TARGET' };
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  if (fs.existsSync(targetFile)) {
    try {
      if (fs.statSync(targetFile).size > 0) return { migrated: false, reason: 'ALREADY_EXISTS' };
    } catch {}
  }
  for (const cand of legacyCandidates) {
    if (!cand || !path.isAbsolute(cand)) continue;
    if (path.resolve(cand).toLowerCase() === path.resolve(targetFile).toLowerCase()) continue;
    try {
      const st = fs.statSync(cand);
      if (!st.isFile() || st.size <= 4096) continue; // skip empty/unpopulated SQLite stub
      fs.copyFileSync(cand, targetFile);
      return { migrated: true, from: cand, to: targetFile, bytes: st.size };
    } catch {}
  }
  return { migrated: false, reason: 'NO_NONEMPTY_LEGACY' };
}

function extractEntities(text) {
  const found = new Map();
  const matches = String(text || '').match(/\b[A-Z][A-Za-z0-9_-]{2,28}(?:\s+[A-Z][A-Za-z0-9_-]{2,28})?\b/g) || [];
  for (const raw of matches) {
    const clean = raw.trim();
    if (!clean || STOP_ENTITIES.has(clean)) continue;
    const key = clean.toLowerCase();
    if (!found.has(key)) found.set(key, { name: clean, kind: 'concept', role: 'mentions' });
    if (found.size >= 6) break;
  }
  return [...found.values()];
}

function cleanSnippet(text, max = 360) {
  return String(text || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function extractFacts(userText) {
  const clean = cleanSnippet(userText, 500);
  if (!clean || hasCredential(clean)) return [];
  const facts = [];

  // 1. Explicit owner name / identity
  const namePatterns = [
    /\b(?:nama\s*(?:ku|saya|gue|gua)|namaku)\s+(?:adalah\s+)?([A-Za-z][A-Za-z0-9' -]{1,35})/i,
    /\b(?:panggil\s+(?:aku|saya|gue|gua))\s+([A-Za-z][A-Za-z0-9' -]{1,35})/i,
    /\b(?:my\s+name\s+is|call\s+me)\s+([A-Za-z][A-Za-z0-9' -]{1,35})/i,
  ];
  for (const re of namePatterns) {
    const m = re.exec(clean);
    if (m && m[1]) {
      const name = m[1].split(/[.,;!?]|(?:\s+(?:dan|and|ya|yah|aja|saja)\b)/i)[0].trim().slice(0, 40);
      if (name && name.length >= 2 && !STOP_ENTITIES.has(name)) {
        facts.push({
          type: 'identity',
          importance: 0.95,
          content: `Nama pemilik adalah ${name}.`,
          entities: [{ name, kind: 'person', role: 'owner' }],
        });
        break;
      }
    }
  }

  // 2. Explicit remember / personal / preference / project facts
  const factPatterns = [
    /\b(?:ingat(?:\s+bahwa)?|tolong\s+ingat|jangan\s+lupa|catat(?:\s+bahwa)?|remember\s+that|don'?t\s+forget)\b/i,
    /\b(?:aku|saya|gue|gua|i)\s+(?:tinggal\s+di|berdomisili\s+di|bekerja\s+(?:sebagai|di)|kerja\s+(?:sebagai|di)|suka|lebih\s+suka|punya|sedang\s+mengerjakan|live\s+in|work\s+(?:as|at)|prefer|like|am\s+working\s+on)\b/i,
    /\b(?:proyek(?:ku|\s+saya)?|perusahaan(?:ku|\s+saya)?|tim(?:ku|\s+saya)?|hobi(?:ku|\s+saya)?|pekerjaan(?:ku|\s+saya)?|target(?:ku|\s+saya)?)\s+(?:adalah|itu|di|namanya)\b/i,
  ];
  if (factPatterns.some(re => re.test(clean))) {
    const ents = extractEntities(clean);
    facts.push({
      type: 'semantic',
      importance: 0.82,
      content: `Fakta dari pemilik: ${clean.slice(0, 320)}`,
      entities: ents,
    });
  }

  // 3. Substantive conversation fallback (episodic) so real turns populate persistent memory
  if (!facts.length && clean.length >= 24 && !TRIVIAL_RE.test(clean) && !/\?\s*$/.test(clean)) {
    facts.push({
      type: 'episodic',
      importance: 0.55,
      content: `Percakapan pemilik: ${clean.slice(0, 280)}`,
      entities: extractEntities(clean),
    });
  }

  return facts;
}

function createMemoryConsolidator({ memoryEngine, memoryService = null, settings = null } = {}) {
  async function syncOwnerProfile() {
    if (!memoryEngine || !settings?.presence) return null;
    try {
      const raw = settings.presence() || {};
      const p = raw.presence && typeof raw.presence === 'object' ? raw.presence : raw;
      const salutation = typeof p.salutation === 'string' ? p.salutation.trim() : '';
      const displayName = typeof p.displayName === 'string' ? p.displayName.trim() : '';
      const name = salutation || displayName;
      if (!name || hasCredential(name)) return null;
      const content = displayName && salutation && displayName !== salutation
        ? `Pemilik bernama ${displayName} dan disapa ${salutation}.`
        : `Nama sapaan pemilik adalah ${name}.`;
      return await memoryEngine.remember(
        content,
        {
          type: 'identity',
          importance: 0.98,
          entities: [{ name, kind: 'person', role: 'owner' }],
          metadata: { kind: 'owner_profile', source: 'presence_settings' },
        },
        memoryEngine.context({ writer: 'settings', role: 'system', scope: 'owner' })
      );
    } catch {
      return null;
    }
  }

  async function recordTurn({ session = 'default', root = null, userText = '', assistantText = '' } = {}) {
    if (!memoryEngine) return { committed: [] };
    if (settings?.cognitive?.()?.memoryEnabled === false) return { committed: [] };
    const uClean = cleanSnippet(userText, 500);
    const aClean = cleanSnippet(assistantText, 500);
    if (!uClean || hasCredential(uClean)) return { committed: [] };

    const scope = `turn:${String(session || 'default').slice(0, 24)}`;
    try {
      memoryEngine.observe(scope, { role: 'user', text: uClean });
      if (aClean && !hasCredential(aClean)) {
        memoryEngine.observe(scope, { role: 'assistant', text: aClean });
      }
    } catch {}

    const facts = extractFacts(uClean);
    const committed = [];
    for (const f of facts) {
      try {
        const saved = await memoryEngine.remember(
          f.content,
          {
            type: f.type,
            importance: f.importance,
            entities: f.entities,
            metadata: { session: String(session || '').slice(0, 32), root: root || null },
          },
          memoryEngine.context({ writer: 'conversation', role: 'runtime', scope })
        );
        committed.push(saved);
      } catch {}
    }
    return { committed };
  }

  async function recallContext(query, { maxChars = 2200, limit = 8 } = {}) {
    if (!memoryEngine && !memoryService) return { text: null, used: 0 };
    if (settings?.cognitive?.()?.memoryEnabled === false) return { text: null, used: 0 };
    const seen = new Map();
    try {
      if (memoryService?.recall && String(query || '').trim()) {
        const res = await memoryService.recall(String(query), { limit, includeDocuments: false });
        for (const item of res?.items || []) {
          if (item?.id && item.metadata?.kind !== 'build' && !seen.has(item.id)) seen.set(item.id, item);
        }
      }
    } catch {}
    try {
      if (memoryEngine?.ltmList) {
        const recent = await memoryEngine.ltmList({ limit });
        const list = Array.isArray(recent) ? recent : (recent?.items || []);
        for (const item of list) {
          if (item?.id && item.metadata?.kind !== 'build' && !seen.has(item.id)) seen.set(item.id, item);
        }
      }
    } catch {}

    if (!seen.size) return { text: null, used: 0, ids: [] };
    const items = [...seen.values()].sort((a, b) => (b.importance || 0) - (a.importance || 0));
    const lines = [];
    const usedIds = [];
    let chars = 0;
    for (const item of items) {
      const content = cleanSnippet(item.content, 300).replace(/<\/?persistent-memory>/gi, '');
      if (!content) continue;
      const line = `- ${content}`;
      if (chars + line.length + 1 > maxChars) break;
      lines.push(line);
      const numId = Number(item.id);
      if (Number.isSafeInteger(numId)) usedIds.push(numId);
      chars += line.length + 1;
    }
    if (!lines.length) return { text: null, used: 0, ids: [] };
    return {
      used: lines.length,
      ids: usedIds,
      text: 'Memori persisten Damar dari percakapan sebelumnya (fakta dan konteks pemilik lintas sesi; gunakan untuk menjawab pertanyaan tentang pemilik atau hal yang pernah disampaikan):\n<persistent-memory>\n'
        + lines.join('\n')
        + '\n</persistent-memory>',
    };
  }

  return { syncOwnerProfile, recordTurn, recallContext };
}

module.exports = {
  resolvePersistentMemoryDb,
  migrateMemoryDbIfNeeded,
  extractFacts,
  extractEntities,
  createMemoryConsolidator,
};
