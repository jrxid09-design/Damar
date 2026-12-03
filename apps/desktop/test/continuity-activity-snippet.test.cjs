'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeElement(id = '') {
  const attrs = new Map();
  return {
    id,
    textContent: '',
    innerHTML: '&nbsp;',
    hidden: false,
    dataset: {},
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
  };
}

describe('Continuity WS4: activity snippet visible while turn running and hidden when idle', () => {
  it('renders latest activity step in #greetingSub while turn is running and clears it on idle', async () => {
    const greetingTitle = makeElement('greetingTitle');
    const greetingSub = makeElement('greetingSub');
    greetingSub.setAttribute('aria-hidden', 'true');
    const elements = { greetingTitle, greetingSub };

    const listeners = new Map();
    const turnRunningEvents = [];
    let onStateCb = null;

    const sandbox = {
      console,
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Map,
      Set,
      Promise,
      JSON,
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      performance: { now: () => 0 },
      CustomEvent: class CustomEvent {
        constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
      },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      document: {
        head: { appendChild() {} },
        body: { dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, appendChild() {} },
        documentElement: { style: { setProperty() {} } },
        createElement: () => makeElement(),
        getElementById: id => elements[id] || null,
        querySelector: () => null,
        querySelectorAll: () => [],
      },
      window: null,
      damarDesktop: {
        getPresence: async () => ({ status: 'CONNECTED', lifecycle: 'READY', activity: { activeTurns: 0, events: [] } }),
        getPresenceConfig: async () => ({ salutation: 'Maronns', displayName: 'Maronns', reducedMotion: 'off' }),
        onPresence: cb => { onStateCb = view => cb({ view }); },
      },
      DAMAR_I18N: {
        lang: () => 'id',
        setLang: () => {},
        t: (k, ...a) => {
          if (k === 'greeting') return `Selamat pagi, ${a[1] || ''}`.trim();
          if (k === 'read') return a[0] ? `Membaca ${a[0]}` : 'Membaca berkas';
          if (k === 'edit') return a[0] ? `Mengedit ${a[0]}` : 'Mengedit berkas';
          if (k === 'done') return 'Selesai';
          return k;
        },
        PAGE_EN: {},
      },
    };
    sandbox.window = sandbox;
    sandbox.addEventListener = (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    };
    sandbox.dispatchEvent = ev => {
      if (ev.type === 'damar-presence-turn-running') turnRunningEvents.push(ev.detail);
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    };

    const src = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/presence-adapter.js'), 'utf8');
    vm.runInNewContext(src, sandbox, { filename: 'presence-adapter.js' });
    await new Promise(r => setImmediate(r));

    assert.equal(typeof onStateCb, 'function', 'onPresenceState listener registered');

    // 1. Turn running with READ activity
    onStateCb({
      status: 'CONNECTED',
      lifecycle: 'READY',
      activity: {
        activeTurns: 1,
        activePandawaRuns: 0,
        events: [{ seq: 1, kind: 'read', file: 'core-host.cjs' }],
      },
    });
    assert.equal(greetingSub.textContent, 'Membaca core-host.cjs');
    assert.equal(greetingSub.hasAttribute('aria-hidden'), false);
    assert.equal(greetingSub.dataset.activitySnippet, 'running');
    assert.equal(turnRunningEvents[turnRunningEvents.length - 1].running, true);
    assert.equal(turnRunningEvents[turnRunningEvents.length - 1].step, 'Membaca core-host.cjs');

    // 2. Next step while still running
    onStateCb({
      status: 'CONNECTED',
      lifecycle: 'READY',
      activity: {
        activeTurns: 1,
        activePandawaRuns: 0,
        events: [{ seq: 2, kind: 'edit', file: 'store.js', added: 5, removed: 1 }],
      },
    });
    assert.equal(greetingSub.textContent, 'Mengedit store.js');

    // 3. Idle after turn finishes
    onStateCb({
      status: 'CONNECTED',
      lifecycle: 'READY',
      activity: {
        activeTurns: 0,
        activePandawaRuns: 0,
        events: [{ seq: 3, kind: 'final', status: 'COMPLETED' }],
      },
    });
    assert.equal(greetingSub.innerHTML, '&nbsp;');
    assert.equal(greetingSub.getAttribute('aria-hidden'), 'true');
    assert.equal(greetingSub.dataset.activitySnippet, undefined);
    assert.equal(turnRunningEvents[turnRunningEvents.length - 1].running, false);
    assert.equal(turnRunningEvents[turnRunningEvents.length - 1].step, '');
  });

  it('wires .di-compact-step in damar-island.js to damar-presence-turn-running', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/damar-island.js'), 'utf8');
    assert.match(src, /class="di-compact-step"/);
    assert.match(src, /damar-presence-turn-running/);
    assert.match(src, /function renderCompactStep\(\)/);
    assert.match(src, /#damarIsland\[data-state="compact"\] \.di-compact-step:not\(\[hidden\]\)/);
  });
});
