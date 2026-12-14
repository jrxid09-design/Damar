'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const control = fs.readFileSync(path.join(__dirname, '..', 'src', 'control', 'control.js'), 'utf8');
const registry = fs.readFileSync(path.join(__dirname, '..', 'src', 'core-host', 'provider-registry.cjs'), 'utf8');
const logsView = control.slice(control.indexOf('function renderLogsView()'), control.indexOf('function renderUnavailableView'));

test('Log segment is dense terminal rows, not cards', () => {
  assert.ok(logsView.includes('<table'), 'terminal table');
  assert.ok(!logsView.includes('gridCard'), 'no cards');
  assert.ok(!logsView.includes('cardGrid'), 'no card grid');
  for (const label of ['Waktu', 'Level', 'Sumber', 'Pesan', 'Salin']) assert.ok(logsView.includes(label), label);
  assert.ok(logsView.includes('data-log-level'), 'level filter');
  assert.ok(logsView.includes('logSearchInput'), 'search');
  assert.ok(logsView.includes('data-log-copy'), 'copy line');
  assert.ok(logsView.includes('overflow:auto'), 'scroll area');
  assert.ok(logsView.includes('var(--status-critical)'), 'theme level color');
});

test('provider key rejection surfaces the upstream verdict', () => {
  assert.ok(registry.includes('PROVIDER_KEY_REJECTED'));
  assert.ok(registry.includes('detail'));
  assert.ok(control.includes('PROVIDER_KEY_REJECTED'));
  assert.ok(control.includes('res.detail'));
});
