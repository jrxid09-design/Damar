'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const control = fs.readFileSync(path.join(__dirname, '..', 'src', 'control', 'control.js'), 'utf8');
const block = control.match(/var NAV_GROUPS = \[([\s\S]*?)\n  \];/)[1];
const groups = [...block.matchAll(/\{ group: '([^']+)', items: \[([\s\S]*?)\] \}/g)]
  .map((m) => ({ group: m[1], ids: [...m[2].matchAll(/\{ id: '([a-z-]+)'/g)].map((x) => x[1]) }));

test('sidebar groups are plain and ordered from daily use to technical', () => {
  assert.deepEqual(groups.map((g) => g.group),
    ['Summary', 'Damar Mind', 'Damar Organs', 'Models & Providers', 'Tools & Capabilities', 'System', 'Security']);
  for (const name of ['Ringkasan', 'Pikiran Damar', 'Organ Damar', 'Model dan Provider', 'Kemampuan', 'Sistem', 'Keamanan']) {
    assert.ok(control.includes(`'${name}'`), name);
  }
});

test('every sidebar item appears exactly once, none lost', () => {
  const ids = groups.flatMap((g) => g.ids);
  assert.equal(ids.length, 27);
  assert.equal(new Set(ids).size, 27);
  assert.deepEqual([...ids].sort(), [
    'activity', 'automations', 'capabilities', 'cli', 'cyber', 'damar-notch', 'diagnostics',
    'discussions', 'finance', 'logs', 'matadewa', 'mcp', 'mcp-harnesses', 'mcp-productivity',
    'memory', 'models', 'norma', 'overview', 'pandawa', 'plugins', 'projects', 'providers',
    'runtime', 'security', 'settings', 'skills', 'tasks'
  ]);
});

test('mind and organ items sit in their own groups', () => {
  const byGroup = Object.fromEntries(groups.map((g) => [g.group, g.ids]));
  assert.deepEqual(byGroup['Damar Mind'], ['norma', 'memory', 'discussions', 'pandawa']);
  assert.deepEqual(byGroup['Damar Organs'], ['projects', 'automations', 'damar-notch', 'matadewa', 'cyber', 'finance']);
  assert.deepEqual(byGroup['Models & Providers'], ['providers', 'models']);
});
