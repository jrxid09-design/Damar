'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  resolvePersistentMemoryDb,
  migrateMemoryDbIfNeeded,
  extractFacts,
  createMemoryConsolidator,
} = require('../src/core-host/memory-consolidator.cjs');
const cognitive = require('../src/core-host/cognitive.cjs');
const { createCoreSettings } = require('../src/core-host/core-settings.cjs');

describe('Continuity WS1: persistent & live memory + owner identity', () => {
  it('resolves persistent memory.db outside per-session directory and never overwrites non-empty DB', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws1-path-'));
    try {
      const settingsFile = path.join(tmp, 'profile', 'core-settings.json');
      const dbPath = resolvePersistentMemoryDb({ dataRoot: tmp, settingsFile, env: {} });
      assert.equal(dbPath, path.join(tmp, 'profile', 'memory.db'));

      // Existing persistent DB must NOT be overwritten by empty/other legacy file
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      fs.writeFileSync(dbPath, Buffer.alloc(8192, 0x41));
      const emptyLegacy = path.join(tmp, 'session-1', 'canonical', 'data', 'memory.db');
      fs.mkdirSync(path.dirname(emptyLegacy), { recursive: true });
      fs.writeFileSync(emptyLegacy, Buffer.alloc(0));
      const res = migrateMemoryDbIfNeeded({ targetFile: dbPath, legacyCandidates: [emptyLegacy] });
      assert.equal(res.migrated, false);
      assert.equal(fs.statSync(dbPath).size, 8192);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('extracts identity, semantic facts, and entities while refusing credentials', () => {
    const f1 = extractFacts('Namaku Maronns dan aku tinggal di Bandung.');
    assert.ok(f1.some(f => f.type === 'identity' && f.content.includes('Maronns')));
    assert.ok(f1.some(f => f.type === 'semantic' && f.content.includes('Bandung')));

    const cred = extractFacts('Ingat bahwa api_key=sk-1234567890abcdefghijklmnop');
    assert.equal(cred.length, 0);
  });

  it('persists conversation facts into SQLite memories/entities and recalls them in a fresh session', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws1-sqlite-'));
    const dbFile = path.join(tmp, 'profile', 'memory.db');
    const settingsFile = path.join(tmp, 'profile', 'core-settings.json');
    const prevEnv = process.env.DAMAR_MEMORY_DB;
    try {
      const settings = createCoreSettings({ file: settingsFile, isProtected: () => false });
      settings.update({ presence: { salutation: 'Maronns', displayName: 'Maronns' } });

      // Session 1: point DAMAR_MEMORY_DB to persistent path and load fresh memory modules
      process.env.DAMAR_MEMORY_DB = dbFile;
      const clearMemoryCache = () => {
        for (const k of Object.keys(require.cache)) {
          if (k.includes(`${path.sep}src${path.sep}memory${path.sep}`)) delete require.cache[k];
        }
      };
      clearMemoryCache();
      const MemoryService1 = require('../../../src/memory/services/MemoryService');
      const MemoryEngine1 = require('../../../src/memory/core/MemoryEngine');
      const { database: db1 } = require('../../../src/memory/db');
      await MemoryService1.start();

      const cons1 = createMemoryConsolidator({ memoryEngine: MemoryEngine1, memoryService: MemoryService1, settings });
      await cons1.syncOwnerProfile();
      const recorded = await cons1.recordTurn({
        session: 'sess-1',
        root: tmp,
        userText: 'Ingat bahwa proyekku bernama Garuda dan aku suka kopi tubruk.',
        assistantText: 'Siap Maronns, aku catat proyek Garuda dan kopimu.',
      });
      assert.ok(recorded.committed.length >= 1, 'at least one fact committed');

      const memRow = await db1.get('SELECT COUNT(*) AS n FROM memories');
      const entRow = await db1.get('SELECT COUNT(*) AS n FROM entities');
      assert.ok(memRow.n >= 2, `memories table should be populated, got ${memRow.n}`);
      assert.ok(entRow.n >= 1, `entities table should be populated, got ${entRow.n}`);
      MemoryService1.stop();
      await db1.close();

      // Session 2 (simulated Core restart into new session, opening the SAME persistent memory.db)
      clearMemoryCache();
      const MemoryService2 = require('../../../src/memory/services/MemoryService');
      const MemoryEngine2 = require('../../../src/memory/core/MemoryEngine');
      const { database: db2 } = require('../../../src/memory/db');
      await MemoryService2.start();
      const cons2 = createMemoryConsolidator({ memoryEngine: MemoryEngine2, memoryService: MemoryService2, settings });

      // (a) Fact from Session 1 is recalled in Session 2
      const recalled = await cons2.recallContext('Apa nama proyekku?');
      assert.ok(recalled.used >= 1);
      assert.match(recalled.text, /Garuda/i);

      // (b) "siapa namaku?" receives owner profile from settings + persistent memory from turn 1
      const ctx = cognitive.contextFor({
        settings,
        projectMemory: null,
        persistentMemory: await cons2.recallContext('siapa namaku?'),
        root: tmp,
        text: 'siapa namaku?',
        history: [],
      });
      assert.equal(ctx.trace.ownerProfile, true);
      const systemJoined = ctx.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
      assert.match(systemJoined, /<owner-profile>/);
      assert.match(systemJoined, /Maronns/);

      MemoryService2.stop();
      await db2.close();
      clearMemoryCache();
    } finally {
      if (prevEnv === undefined) delete process.env.DAMAR_MEMORY_DB;
      else process.env.DAMAR_MEMORY_DB = prevEnv;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
