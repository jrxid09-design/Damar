'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cu = require('../src/core-host/computer-use.cjs');

function makeFixture() {
  cu.rearmDesktop();
  const contexts = new Map();
  const broker = { context: sid => contexts.get(sid) || null };
  const authority = {
    evaluate: async () => ({ allowed: true }),
    grant: async () => {},
    consume: async () => {},
    execute: async ({ driver }) => { await driver(); return { ok: true, outcome: 'EXECUTED_VERIFIED', checks: [] }; },
  };
  class FakeAITool { constructor(o) { Object.assign(this, o); } }
  const tools = new Map(cu.createComputerUseTools({ AITool: FakeAITool, broker, authority, settings: { autonomy: () => 'nonaktif' } }).map(t => [t.name, t]));
  const addSession = (sid, cliSession) => {
    const ac = new AbortController();
    contexts.set(sid, {
      cliSession,
      root: process.cwd(),
      signal: ac.signal,
      sessionEndsAt: Date.now() + 60000,
      emit: () => {},
      requestPermission: async () => 'once',
    });
    return { ingress: { sessionId: sid } };
  };
  return { tools, addSession };
}

test('RE-07: computer_use_stop disables only the calling session and does not leak DESKTOP_STOPPED to fresh sessions', async () => {
  const { tools, addSession } = makeFixture();
  const execA = addSession('sid-A', 'cli-session-A');
  const execB = addSession('sid-B', 'cli-session-B');

  const stopRes = JSON.parse(await tools.get('computer_use_stop').execute({}, execA));
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.stopped, true);
  assert.equal(stopRes.scope, 'session');

  // Session A stays permanently stopped (stop means stop inside the session)
  const obsA = JSON.parse(await tools.get('computer_use_observe').execute({ target: 'screen', capture: false }, execA));
  assert.equal(obsA.ok, false);
  assert.equal(obsA.error, 'DESKTOP_STOPPED');

  const actA = JSON.parse(await tools.get('computer_use_act').execute({ title: 'Inventaris', action: 'click', x: 10, y: 10 }, execA));
  assert.equal(actA.ok, false);
  assert.equal(actA.error, 'DESKTOP_STOPPED');

  // Session B (fresh run) is NOT blocked by DESKTOP_STOPPED
  assert.equal(cu.isDesktopStopped('cli-session-A'), true);
  assert.equal(cu.isDesktopStopped('cli-session-B'), false);
  const domB = JSON.parse(await tools.get('computer_use_dom').execute({ expression: '1+1' }, execB));
  assert.notEqual(domB.error, 'DESKTOP_STOPPED');
  assert.equal(domB.error, 'DOM_NOT_CONFIGURED');

  cu.rearmDesktop();
});

test('RE-07: global host stop halts all sessions until rearmDesktop is explicitly called', async () => {
  cu.rearmDesktop();
  cu.state.stopped = true;
  assert.equal(cu.isDesktopStopped('cli-any'), true);
  assert.equal(cu.isDesktopStopped(null), true);

  cu.rearmDesktop();
  assert.equal(cu.isDesktopStopped('cli-any'), false);
  assert.equal(cu.isDesktopStopped(null), false);
});
