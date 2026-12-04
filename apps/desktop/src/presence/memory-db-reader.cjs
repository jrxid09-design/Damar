'use strict';
// Read-only SQLite snapshot reader for DAMAR persistent memory.db.
// Runs in Node 24 directly via node:sqlite, or via bundled inherited-v53/node.exe
// when invoked from Electron 30 (Node 20), avoiding native ABI dependencies.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const QUERY_SCRIPT = `
const { DatabaseSync } = require('node:sqlite');
const dbPath = process.argv[1];
const db = new DatabaseSync(dbPath, { readOnly: true });
const safeAll = (sql) => { try { return db.prepare(sql).all(); } catch { return []; } };
const memories = safeAll(\`
  SELECT id, type, content, summary, source, importance, confidence,
         occurred_at, created_at, last_recalled_at, recall_count,
         valid_until, superseded_by, pinned
  FROM memories
  WHERE COALESCE(sensitive, 0) = 0
  ORDER BY COALESCE(occurred_at, created_at) DESC
  LIMIT 120
\`);
const entities = safeAll(\`
  SELECT id, kind, name, importance, confidence,
         first_seen_at, last_seen_at, created_at, merged_into
  FROM entities
  ORDER BY importance DESC, COALESCE(last_seen_at, created_at) DESC
  LIMIT 80
\`);
const relations = safeAll(\`
  SELECT r.id, r.from_id, r.to_id, r.relation, r.confidence, r.created_at,
         e1.name AS from_name, e2.name AS to_name
  FROM entity_relations r
  LEFT JOIN entities e1 ON e1.id = r.from_id
  LEFT JOIN entities e2 ON e2.id = r.to_id
  ORDER BY r.created_at DESC
  LIMIT 120
\`);
const edges = safeAll(\`
  SELECT id, subject, predicate, object, confidence, source,
         valid_from, valid_to, recorded_at, superseded_at
  FROM memory_edges
  ORDER BY COALESCE(recorded_at, valid_from) DESC
  LIMIT 120
\`);
const memoryEntities = safeAll(\`
  SELECT memory_id, entity_id, role
  FROM memory_entities
  LIMIT 240
\`);
db.close();
process.stdout.write(JSON.stringify({ memories, entities, relations, edges, memoryEntities }));
`;

function findNode24() {
  const bundled = path.join(__dirname, '..', '..', 'inherited-v53', 'node.exe');
  if (fs.existsSync(bundled)) return bundled;
  return process.env.DAMAR_NODE || 'node';
}

function readMemoryDbSync(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) {
    return { available: false, reason: 'DB_NOT_FOUND', dbPath: dbPath || null, fetchedAt: Date.now() };
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const safeAll = (sql) => { try { return db.prepare(sql).all(); } catch { return []; } };
    return {
      available: true,
      dbPath,
      fetchedAt: Date.now(),
      memories: safeAll(`
        SELECT id, type, content, summary, source, importance, confidence,
               occurred_at, created_at, last_recalled_at, recall_count,
               valid_until, superseded_by, pinned
        FROM memories
        WHERE COALESCE(sensitive, 0) = 0
        ORDER BY COALESCE(occurred_at, created_at) DESC
        LIMIT 120
      `),
      entities: safeAll(`
        SELECT id, kind, name, importance, confidence,
               first_seen_at, last_seen_at, created_at, merged_into
        FROM entities
        ORDER BY importance DESC, COALESCE(last_seen_at, created_at) DESC
        LIMIT 80
      `),
      relations: safeAll(`
        SELECT r.id, r.from_id, r.to_id, r.relation, r.confidence, r.created_at,
               e1.name AS from_name, e2.name AS to_name
        FROM entity_relations r
        LEFT JOIN entities e1 ON e1.id = r.from_id
        LEFT JOIN entities e2 ON e2.id = r.to_id
        ORDER BY r.created_at DESC
        LIMIT 120
      `),
      edges: safeAll(`
        SELECT id, subject, predicate, object, confidence, source,
               valid_from, valid_to, recorded_at, superseded_at
        FROM memory_edges
        ORDER BY COALESCE(recorded_at, valid_from) DESC
        LIMIT 120
      `),
      memoryEntities: safeAll(`
        SELECT memory_id, entity_id, role
        FROM memory_entities
        LIMIT 240
      `),
    };
  } finally {
    try { db.close(); } catch {}
  }
}

function readMemoryDbSnapshot(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) {
    return Promise.resolve({ available: false, reason: 'DB_NOT_FOUND', dbPath: dbPath || null, fetchedAt: Date.now() });
  }
  try {
    require.resolve('node:sqlite');
    return Promise.resolve(readMemoryDbSync(dbPath));
  } catch {
    // Electron 30 (Node 20): delegate read-only query to bundled Node 24
    return new Promise((resolve) => {
      const nodeExe = findNode24();
      execFile(nodeExe, ['-e', QUERY_SCRIPT, dbPath], { windowsHide: true, timeout: 4000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err || !stdout) {
          resolve({ available: false, reason: 'READ_FAILED', dbPath, fetchedAt: Date.now() });
          return;
        }
        try {
          const parsed = JSON.parse(stdout);
          resolve({ available: true, dbPath, fetchedAt: Date.now(), ...parsed });
        } catch {
          resolve({ available: false, reason: 'PARSE_FAILED', dbPath, fetchedAt: Date.now() });
        }
      });
    });
  }
}

module.exports = { readMemoryDbSnapshot, readMemoryDbSync };
