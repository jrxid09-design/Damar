'use strict';
// Turn token burn + final-answer salvage: one demo turn burned 615k input
// tokens (84 tool schemas re-sent every model call, history unbounded) and
// upstream 503 killed the final answer leaving FAILED with empty text.
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectTools } = require('../src/core-host/tool-selection.cjs');
const { maybeCompressBody } = require('../src/core-host/provider-router.cjs');

const mk = (name, description = 'x'.repeat(600)) => ({ name, description, parameters: { type: 'object', properties: { a: { type: 'string', description: 'y'.repeat(400) } } }, execute: async () => name });

test('selectTools caps the offered set and keeps core tools', () => {
  const tools = [mk('workspace_read'), mk('workspace_write'), mk('skill_search'), mk('mata_dewa_cctv', 'cctv kamera mata dewa'), mk('finance_balance', 'saldo finance')];
  for (let i = 0; i < 80; i++) tools.push(mk('plugin_tool_' + i, 'unrelated capability ' + i));
  const picked = selectTools(tools, 'demo mata dewa cctv');
  assert.ok(picked.length <= 16, `picked ${picked.length}`);
  const names = picked.map(t => t.name);
  assert.ok(names.includes('workspace_read') && names.includes('skill_search'));
  assert.ok(names.includes('mata_dewa_cctv'), 'organ-relevant tool offered');
  assert.ok(picked.every(t => t.description.length <= 241), 'descriptions slimmed');
  assert.equal(typeof picked[0].execute, 'function', 'execute preserved');
});

test('maybeCompressBody bounds a bloated tool-loop body, leaves small bodies alone', () => {
  const small = { model: 'm', messages: [{ role: 'user', content: 'halo' }] };
  assert.equal(maybeCompressBody(small), small);
  const messages = [{ role: 'system', content: 'SYS ' + 's'.repeat(3000) }];
  for (let i = 0; i < 40; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: `turn-${i} ` + 'x'.repeat(4000) });
  messages.push({ role: 'user', content: 'PERTANYAAN TERAKHIR' });
  const tools = Array.from({ length: 60 }, (_, i) => ({ type: 'function', function: { name: 't' + i, description: 'd'.repeat(600), parameters: { type: 'object', properties: { a: { description: 'p'.repeat(400) } } } } }));
  const out = maybeCompressBody({ model: 'm', messages, tools });
  assert.equal(out.messages.at(-1).content, 'PERTANYAAN TERAKHIR');
  const total = JSON.stringify(out).length;
  assert.ok(total < 48000, `bounded body ${total}`);
  assert.ok(out.tools[0].function.description.length <= 201);
});
