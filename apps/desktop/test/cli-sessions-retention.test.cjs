'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionStore } = require('../src/core-host/cli-sessions.cjs');

function makeStore(file, nowRef) {
  const appendDurable = (_file, row) => fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  return createSessionStore({ file, appendDurable, runsFor: () => [], usageFor: () => ({ inputTokens: 0, outputTokens: 0, totalTokens: 0, complete: true }), now: () => nowRef.value });
}

describe('CLI session in-memory retention', () => {
  it('creates past the cap by evicting closed sessions while preserving ledger history', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-sessions-retention-'));
    const file = path.join(dir, 'sessions.jsonl'), now = { value: 1000 };
    try {
      const store = makeStore(file, now);
      const closedIds = [];
      for (let i = 0; i < 512; i++) {
        const s = store.create({ client: `cli_client_${i}`, cwd: dir });
        closedIds.push(s.sessionId);
        store.close(s.sessionId, { client: `cli_client_${i}` });
        now.value++;
      }

      const created = store.create({ client: 'cli_new_client', cwd: dir });
      assert.ok(created.sessionId);
      assert.equal(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 1025);
      const reopened = makeStore(file, now);
      assert.equal(reopened.get(closedIds[0]).closed, true);
      assert.equal(reopened.get(closedIds[511]).closed, true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('never evicts active sessions and retains 429 when all 512 are active', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-sessions-active-'));
    const file = path.join(dir, 'sessions.jsonl'), now = { value: 1000 };
    try {
      const store = makeStore(file, now);
      const ids = [];
      for (let i = 0; i < 512; i++) ids.push(store.create({ client: `cli_client_${i}`, cwd: dir }).sessionId);
      assert.throws(() => store.create({ client: 'cli_overflow', cwd: dir }), error => error.status === 429 && error.message === 'SESSION_LIMIT');
      for (const id of ids) assert.equal(store.get(id).closed, false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
