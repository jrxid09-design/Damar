'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const { resolvePersistentMemoryDb } = require('../src/core-host/memory-consolidator.cjs');

test('Fondasi24 WS5: mode tes/fixture menolak resolusi ke profile/memory.db produksi (konsisten AUDIT5-001)', () => {
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const prodDb = path.join(localApp, 'DAMAR', 'profile', 'memory.db');
  const prodSettings = path.join(localApp, 'DAMAR', 'profile', 'core-settings.json');

  const resolved = resolvePersistentMemoryDb({
    settingsFile: prodSettings,
    env: {
      LOCALAPPDATA: localApp,
      DAMAR_CORE_TEST_FIXTURES: '1',
      NODE_ENV: 'test',
      DAMAR_MEMORY_DB: prodDb,
    },
  });

  assert.notEqual(
    path.resolve(resolved).toLowerCase(),
    path.resolve(prodDb).toLowerCase(),
    'Mode tes/fixture tidak boleh pernah menunjuk ke profile/memory.db produksi'
  );
  assert.ok(
    path.resolve(resolved).toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase()),
    'Fallback mode tes harus jatuh ke direktori sementara os.tmpdir()'
  );
});
