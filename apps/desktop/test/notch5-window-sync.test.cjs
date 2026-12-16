'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const policy = require('../src/presence/host-policy.cjs');
const { DamarIslandFSM } = require('../src/presence/renderer/damar-island-fsm.js');

// Helper: minimal DOM harness able to run damar-island.js IIFE deterministically in Node VM
function createIslandDomHarness({ siriDockActive = false } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const ipcCalls = {
    setIgnoreMouse: [],
    setStandbyMode: [],
    setDropArm: [],
    setWindowState: [],
  };

  function makeEventTarget(map) {
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, []);
        map.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        if (!map.has(type)) return;
        map.set(type, map.get(type).filter(f => f !== fn));
      },
      dispatchEvent(ev) {
        const list = map.get(ev.type) || [];
        for (const fn of [...list]) fn(ev);
        return !ev.defaultPrevented;
      },
    };
  }

  function makeElement(tag = 'div', id = '') {
    const listeners = new Map();
    const et = makeEventTarget(listeners);
    const classSet = new Set();
    let rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id,
      dataset: {},
      style: { setProperty() {}, removeProperty() {} },
      hidden: false,
      disabled: false,
      value: '',
      placeholder: '',
      textContent: '',
      innerHTML: '',
      children,
      parentElement: null,
      classList: {
        add: (...names) => { names.forEach(n => classSet.add(n)); notifyMutation(); },
        remove: (...names) => { names.forEach(n => classSet.delete(n)); notifyMutation(); },
        contains: n => classSet.has(n),
        toggle: (n, force) => {
          const next = force === undefined ? !classSet.has(n) : Boolean(force);
          if (next) classSet.add(n); else classSet.delete(n);
          notifyMutation();
          return next;
        },
      },
      setAttribute(k, v) { el['attr_' + k] = String(v); },
      getAttribute(k) { return el['attr_' + k] ?? null; },
      removeAttribute(k) { delete el['attr_' + k]; },
      append(...nodes) {
        for (const n of nodes) { if (n && typeof n === 'object') { n.parentElement = el; children.push(n); } }
      },
      appendChild(n) { el.append(n); return n; },
      prepend(n) { if (n && typeof n === 'object') { n.parentElement = el; children.unshift(n); } },
      contains(target) {
        let cur = target;
        while (cur) { if (cur === el) return true; cur = cur.parentElement; }
        return false;
      },
      closest(sel) {
        if (!sel) return null;
        if (sel.startsWith('#') && el.id === sel.slice(1)) return el;
        if (sel.startsWith('.') && classSet.has(sel.slice(1))) return el;
        if (sel === 'button' && el.tagName === 'BUTTON') return el;
        return el.parentElement?.closest ? el.parentElement.closest(sel) : null;
      },
      getBoundingClientRect() {
        if (el.id === 'damarIsland') {
          const st = el.dataset.state;
          const cx = windowObj.innerWidth / 2;
          if (st === 'hidden' || st === 'orb') return { left: cx - 92, top: 0, right: cx + 92, bottom: 0, width: 184, height: 0 };
          if (st === 'morph') return { left: cx - 92, top: 0, right: cx + 92, bottom: 32, width: 184, height: 32 };
          if (st === 'compact') return { left: cx - 144, top: 0, right: cx + 144, bottom: 32, width: 288, height: 32 };
          return { left: cx - 320, top: 0, right: cx + 320, bottom: 160, width: 640, height: 160 };
        }
        return rect;
      },
      setRect(r) { rect = { ...r, width: r.width ?? (r.right - r.left), height: r.height ?? (r.bottom - r.top) }; },
      querySelector(sel) {
        if (!el._subMap) el._subMap = new Map();
        if (!el._subMap.has(sel)) {
          const sub = makeElement(sel.includes('input') ? 'input' : sel.includes('button') ? 'button' : 'div');
          sub.parentElement = el;
          el._subMap.set(sel, sub);
        }
        return el._subMap.get(sel);
      },
      querySelectorAll() { return []; },
      focus() {},
      blur() {},
      ...et,
    };
    return el;
  }

  const mutationObservers = [];
  function notifyMutation() {
    for (const fn of mutationObservers) fn([]);
  }

  const headEl = makeElement('head');
  const bodyEl = makeElement('body');
  if (siriDockActive) bodyEl.classList.add('siri-dock-active');
  const orbEl = makeElement('div', 'siriOrbDock');
  orbEl.setRect({ left: 1248, top: 1318, right: 1312, bottom: 1382, width: 64, height: 64 });
  const elementsById = new Map([['siriOrbDock', orbEl]]);

  const origBodyAppend = bodyEl.append.bind(bodyEl);
  bodyEl.append = (...nodes) => {
    origBodyAppend(...nodes);
    for (const n of nodes) if (n?.id) elementsById.set(n.id, n);
  };

  const docEt = makeEventTarget(docListeners);
  const winEt = makeEventTarget(winListeners);

  const timers = new Set();
  const intervals = new Set();
  const wrapTimeout = (fn, ms) => { const t = setTimeout(fn, ms); timers.add(t); return t; };
  const wrapInterval = (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); intervals.add(t); return t; };
  const wrapClearTimeout = t => { timers.delete(t); clearTimeout(t); };
  const wrapClearInterval = t => { intervals.delete(t); clearInterval(t); };

  const document = {
    head: headEl,
    body: bodyEl,
    documentElement: makeElement('html'),
    activeElement: null,
    hidden: false,
    createElement: tag => makeElement(tag),
    getElementById: id => elementsById.get(id) || null,
    elementFromPoint: () => bodyEl,
    ...docEt,
  };

  const damarDesktop = {
    setIgnoreMouse: v => ipcCalls.setIgnoreMouse.push(Boolean(v)),
    setStandbyMode: v => ipcCalls.setStandbyMode.push(Boolean(v)),
    setDropArm: v => ipcCalls.setDropArm.push(Boolean(v)),
    setWindowState: v => ipcCalls.setWindowState.push(v),
    setFocusable: () => {},
    on: () => () => {},
    onDropHover: () => () => {},
    onDropResult: () => () => {},
    onDropMove: () => () => {},
    onDropClick: () => () => {},
  };

  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail ?? null;
      this.defaultPrevented = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() {}
  }
  class FakeMouseEvent extends FakeCustomEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.clientX = init.clientX ?? 0;
      this.clientY = init.clientY ?? 0;
      this.button = init.button ?? 0;
      this.bubbles = Boolean(init.bubbles);
      this.target = init.target || null;
    }
  }

  const windowObj = {
    DamarIslandFSM,
    damarDesktop,
    innerWidth: 2560,
    innerHeight: 1392,
    screenX: 0,
    screenY: 0,
    document,
    CustomEvent: FakeCustomEvent,
    MouseEvent: FakeMouseEvent,
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe() { mutationObservers.push(this.cb); }
      disconnect() {
        const idx = mutationObservers.indexOf(this.cb);
        if (idx >= 0) mutationObservers.splice(idx, 1);
      }
    },
    getComputedStyle: el => {
      if (el === orbEl) {
        const notchAttr = bodyEl.dataset.islandNotch;
        const hiddenByNotch = Boolean(notchAttr);
        return { display: 'block', visibility: 'visible', opacity: hiddenByNotch ? '0' : '1' };
      }
      return { display: 'block', visibility: 'visible', opacity: '1' };
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    performance: { now: () => Date.now() },
    setTimeout: wrapTimeout,
    clearTimeout: wrapClearTimeout,
    setInterval: wrapInterval,
    clearInterval: wrapClearInterval,
    ...winEt,
  };
  windowObj.window = windowObj;

  const islandSrc = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/damar-island.js'), 'utf8');
  vm.runInNewContext(islandSrc, {
    ...windowObj,
    window: windowObj,
    document,
    CustomEvent: FakeCustomEvent,
    MouseEvent: FakeMouseEvent,
    MutationObserver: windowObj.MutationObserver,
    getComputedStyle: windowObj.getComputedStyle,
    innerWidth: 2560,
    innerHeight: 1392,
    performance: windowObj.performance,
    setTimeout: wrapTimeout,
    clearTimeout: wrapClearTimeout,
    setInterval: wrapInterval,
    clearInterval: wrapClearInterval,
  });

  function cleanup() {
    try { windowObj.__DAMAR_ISLAND__?.fsm?.cancelTimers?.(); } catch {}
    for (const t of [...timers]) clearTimeout(t);
    for (const i of [...intervals]) clearInterval(i);
    timers.clear();
    intervals.clear();
  }

  return {
    window: windowObj,
    document,
    islandEl: elementsById.get('damarIsland'),
    orbEl,
    ipcCalls,
    FakeMouseEvent,
    FakeCustomEvent,
    notifyMutation,
    cleanup,
  };
}

test('NOTCH5 Bagian A (1): saat Notch hidden, mousemove di area bekas Notch (kecuali wake strip saat reveal) wajib tetap click-through (setIgnoreMouse(true))', () => {
  const h = createIslandDomHarness();
  try {
    h.document.body.classList.add('siri-dock-active');
    const I = h.window.__DAMAR_ISLAND__;
    // Simulasikan Notch sudah selesai fase orb dan sekarang hidden
    I.fsm.transition('morph');
    I.fsm.transition('compact');
    I.fsm.hide();
    assert.equal(I.getState(), 'hidden');

    h.ipcCalls.setIgnoreMouse.length = 0;
    // Gerakkan kursor ke (1280, 9): di dalam x bekas Notch [1188..1372] dan y <= 0+10 margin lama, tetapi di bawah wake strip (y > 6)!
    h.document.dispatchEvent(new h.FakeMouseEvent('mousemove', { clientX: 1280, clientY: 9, target: h.document.body }));
    assert.equal(I.getState(), 'hidden', 'Notch tetap hidden pada y=9');
    assert.equal(h.ipcCalls.setIgnoreMouse.at(-1), true, 'Saat Notch hidden, area bekas Notch di (1280, 9) WAJIB click-through (setIgnoreMouse(true))');

    // Transisi tampil (compact & expanded): mengembalikan event mouse seperti semula saat kursor di atas Notch
    I.reveal();
    assert.equal(I.getState(), 'compact');
    h.document.dispatchEvent(new h.FakeMouseEvent('mousemove', { clientX: 1280, clientY: 16, target: h.islandEl }));
    assert.equal(h.ipcCalls.setIgnoreMouse.at(-1), false, 'Saat Notch compact & kursor di atasnya, event mouse aktif (setIgnoreMouse(false))');

    I.fsm.pointerEntered();
    assert.equal(I.getState(), 'expanded');
    assert.equal(h.ipcCalls.setIgnoreMouse.at(-1), false, 'Saat Notch expanded, event mouse aktif (setIgnoreMouse(false))');

    // Kembali ke hidden dari expanded (tanpa menggerakkan mouse lagi): wajib langsung setIgnoreMouse(true)!
    I.hide();
    assert.equal(I.getState(), 'hidden');
    assert.equal(h.ipcCalls.setIgnoreMouse.at(-1), true, 'Saat Notch baru saja disembunyikan, langsung click-through (setIgnoreMouse(true)) bahkan sebelum mouse bergerak');
  } finally {
    h.cleanup();
  }
});

test('NOTCH5 Bagian A (2): host-policy resolveIgnoreMouse tidak membiarkan kursor biasa tanpa drag melepaskan click-through saat renderer meminta ignore=true', () => {
  assert.equal(typeof policy.shouldUnignoreForFileDrag, 'function', 'host-policy harus mengekspor shouldUnignoreForFileDrag');
  // Kursor biasa di area atas tengah (1280, 20) TANPA drag tombol mouse -> TIDAK boleh un-ignore!
  assert.equal(
    policy.shouldUnignoreForFileDrag({
      rendererIgnore: true,
      inTopZone: true,
      mouseButtonDown: false,
      dragStartedOutsideTopZone: false,
    }),
    false,
    'Hover/klik biasa di area Notch saat hidden tidak boleh mematikan click-through'
  );
  // Klik baru dimulai langsung di dalam area atas tengah (misal klik tombol maximize jendela di bawahnya!) -> TIDAK boleh un-ignore!
  assert.equal(
    policy.shouldUnignoreForFileDrag({
      rendererIgnore: true,
      inTopZone: true,
      mouseButtonDown: true,
      dragStartedOutsideTopZone: false,
    }),
    false,
    'Klik tombol maximize yang dimulai di dalam area bekas Notch tidak boleh mematikan click-through'
  );
  // Drag yang dimulai di luar zona atas lalu diseret masuk ke zona atas sambil tombol mouse ditahan -> BOLEH un-ignore untuk menerima drop!
  assert.equal(
    policy.shouldUnignoreForFileDrag({
      rendererIgnore: true,
      inTopZone: true,
      mouseButtonDown: true,
      dragStartedOutsideTopZone: true,
    }),
    true,
    'Operasi drag yang diseret masuk dari luar zona atas tetap mengaktifkan penerima drop'
  );
});

test('NOTCH5 Bagian B (1): single right-click pada Notch hover-expanded dalam keadaan idle TIDAK menyembunyikannya', () => {
  const h = createIslandDomHarness();
  try {
    h.document.body.classList.add('siri-dock-active');
    const I = h.window.__DAMAR_ISLAND__;
    I.fsm.transition('morph');
    I.fsm.hide();
    I.reveal();
    assert.equal(I.getState(), 'compact');
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('mouseenter', { clientX: 1280, clientY: 16, target: h.islandEl }));
    assert.equal(I.getState(), 'expanded', 'Notch mengembang karena hover');

    // Klik kanan tunggal (contextmenu 1x)
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('contextmenu', { clientX: 1280, clientY: 40, button: 2, bubbles: true, target: h.islandEl }));
    assert.equal(I.getState(), 'expanded', 'Klik kanan tunggal TIDAK boleh menyembunyikan Notch');
  } finally {
    h.cleanup();
  }
});

test('NOTCH5 Bagian B (2): double right-click pada Notch hover-expanded dalam keadaan idle menyembunyikannya (auto-hide), dan jalur bangun tetap bekerja', () => {
  const h = createIslandDomHarness();
  try {
    h.document.body.classList.add('siri-dock-active');
    const I = h.window.__DAMAR_ISLAND__;
    I.fsm.transition('morph');
    I.fsm.hide();
    I.reveal();
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('mouseenter', { clientX: 1280, clientY: 16, target: h.islandEl }));
    assert.equal(I.getState(), 'expanded');

    // Klik kanan ke-1 + klik kanan ke-2 dalam jendela double-click
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('contextmenu', { clientX: 1280, clientY: 40, button: 2, bubbles: true, target: h.islandEl }));
    assert.equal(I.getState(), 'expanded');
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('contextmenu', { clientX: 1280, clientY: 40, button: 2, bubbles: true, target: h.islandEl }));
    assert.equal(I.getState(), 'hidden', 'Double right-click pada Notch hover-expanded idle WAJIB memicu auto-hide (hidden)');
    assert.equal(h.ipcCalls.setIgnoreMouse.at(-1), true, 'Setelah auto-hide dari double right-click, Notch harus click-through');

    // Jalur membangunkan Notch kembali (hover wake strip y <= 6) tetap utuh!
    h.document.dispatchEvent(new h.FakeMouseEvent('mousemove', { clientX: 1280, clientY: 200, target: h.document.body }));
    h.document.dispatchEvent(new h.FakeMouseEvent('mousemove', { clientX: 1280, clientY: 3, target: h.document.body }));
    assert.equal(I.getState(), 'compact', 'Jalur membangunkan Notch kembali lewat wake strip tetap berfungsi');
  } finally {
    h.cleanup();
  }
});

test('NOTCH5 Bagian B (3): double right-click TIDAK menyembunyikan Notch bila sedang TIDAK idle (mis. izin menunggu atau giliran berjalan)', () => {
  const h = createIslandDomHarness();
  try {
    h.document.body.classList.add('siri-dock-active');
    const I = h.window.__DAMAR_ISLAND__;
    I.fsm.transition('morph');
    I.fsm.hide();
    I.reveal();
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('mouseenter', { clientX: 1280, clientY: 16, target: h.islandEl }));
    assert.equal(I.getState(), 'expanded');

    // Simulasikan giliran sedang berjalan (tidak idle)
    h.window.dispatchEvent(new h.FakeCustomEvent('damar-presence-turn-running', { detail: { running: true, step: 'Membaca berkas' } }));
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('contextmenu', { clientX: 1280, clientY: 40, button: 2, bubbles: true, target: h.islandEl }));
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('contextmenu', { clientX: 1280, clientY: 40, button: 2, bubbles: true, target: h.islandEl }));
    assert.equal(I.getState(), 'expanded', 'Saat tidak idle (turn berjalan), double right-click tidak menyembunyikan Notch');
  } finally {
    h.cleanup();
  }
});

test('NOTCH5 Bagian C (1): host-policy computeWindowGeometryForSurface menghitung bounds & alwaysOnTop yang benar untuk setiap mode permukaan Presence', () => {
  assert.equal(typeof policy.computeWindowGeometryForSurface, 'function', 'host-policy harus mengekspor computeWindowGeometryForSurface');
  const workArea = { x: 0, y: 0, width: 2560, height: 1392 };

  // 1. Mode Presence penuh (full/dashboard): ukuran penuh workArea, TIDAK BOLEH always-on-top!
  const full = policy.computeWindowGeometryForSurface({ mode: 'full', workArea });
  assert.deepEqual(full.bounds, { x: 0, y: 0, width: 2560, height: 1392 });
  assert.equal(full.alwaysOnTop, false, 'Jendela Presence penuh TIDAK BOLEH always-on-top');
  assert.equal(full.focusable, true);

  // 2. Mode Orb terlipat non-topmost (mis. orb-shell-collapsed tanpa siri-dock-active / intro / collapsed-orb):
  // jendela WAJIB menyusut dari 2560x1392 dan TIDAK topmost sehingga tidak menelan seluruh desktop!
  const collapsed = policy.computeWindowGeometryForSurface({ mode: 'collapsed-orb', workArea });
  assert.ok(collapsed.bounds.width < workArea.width && collapsed.bounds.height < workArea.height, 'Mode collapsed-orb wajib menyusutkan ukuran jendela dari layar penuh');
  assert.equal(collapsed.alwaysOnTop, false, 'Mode collapsed-orb non-standby tidak boleh topmost');

  // 3. Mode Standby Orb (siri-dock-active, fsm=orb): jendela menyusut ke area dock bawah tengah & boleh always-on-top
  const orb = policy.computeWindowGeometryForSurface({ mode: 'standby-orb', workArea });
  assert.ok(orb.bounds.width <= 520 && orb.bounds.height <= 240, 'Mode standby-orb wajib menyusutkan ukuran jendela ke area dock Orb bawah');
  assert.equal(orb.bounds.x, Math.round(workArea.x + (workArea.width - orb.bounds.width) / 2), 'Standby Orb berpusat horizontal');
  assert.equal(orb.bounds.y + orb.bounds.height, workArea.y + workArea.height, 'Standby Orb menempel di batas bawah workArea di atas taskbar');
  assert.equal(orb.alwaysOnTop, true, 'Standby Orb boleh always-on-top');
  assert.equal(orb.focusable, false);

  // 4. Mode Notch (morph / compact / expanded / hidden): jendela menyusut ke strip atas tengah & boleh always-on-top
  const notch = policy.computeWindowGeometryForSurface({ mode: 'notch', workArea });
  assert.ok(notch.bounds.width <= 720 && notch.bounds.height <= 360, 'Mode notch wajib menyusutkan ukuran jendela ke area strip Notch atas');
  assert.equal(notch.bounds.x, Math.round(workArea.x + (workArea.width - notch.bounds.width) / 2), 'Notch berpusat horizontal');
  assert.equal(notch.bounds.y, workArea.y, 'Notch menempel di tepi atas layar');
  assert.equal(notch.alwaysOnTop, true, 'Notch boleh always-on-top');

  // 5. CHANNELS.send mengizinkan sync-window-state
  assert.ok(policy.CHANNELS.send.includes('sync-window-state'), 'host-policy CHANNELS.send harus menyertakan sync-window-state');
});

test('NOTCH5 Bagian C (2): damar-island.js mengirim syncWindowState pada setiap transisi keadaan (full, collapsed-orb, standby-orb, notch) dan pada damar-core-reconnected', () => {
  const h = createIslandDomHarness();
  try {
    const I = h.window.__DAMAR_ISLAND__;
    h.ipcCalls.setWindowState.length = 0;

    // Transisi 1: body mendapat orb-shell-collapsed tanpa siri-dock-active -> collapsed-orb (menyusut & tidak topmost)
    h.document.body.classList.add('orb-shell-collapsed');
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'collapsed-orb', 'orb-shell-collapsed tanpa standby mengirim mode collapsed-orb');

    // Transisi 2: bangun ke Presence penuh -> full
    h.document.body.classList.remove('orb-shell-collapsed');
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'full', 'Presence penuh mengirim mode full');

    // Transisi 3: masuk Standby Orb -> standby-orb
    h.document.body.classList.add('orb-shell-collapsed', 'siri-dock-active');
    assert.equal(I.getState(), 'orb');
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'standby-orb', 'Standby Orb mengirim mode standby-orb');

    // Transisi 4: morph ke Notch -> notch
    I.fsm.transition('morph');
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'notch', 'Notch morph mengirim mode notch');
    I.fsm.transition('compact');
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'notch', 'Notch compact mengirim mode notch');
    I.hide();
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'notch', 'Notch hidden tetap menjaga strip wake-strip kecil di atas');

    // Transisi 5: Core restart & reconnect (damar-core-reconnected) -> menyinkronkan ulang state jendela!
    h.ipcCalls.setWindowState.length = 0;
    h.window.dispatchEvent(new h.FakeCustomEvent('damar-core-reconnected'));
    assert.ok(h.ipcCalls.setWindowState.length >= 1, 'damar-core-reconnected wajib menyinkronkan ulang state jendela ke proses utama');
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'notch');
  } finally {
    h.cleanup();
  }
});

test('NOTCH5 Bagian C (3): dropWin di main.cjs tidak pernah ditampilkan oleh armDropWin saat startup, restart Core, maupun selesai drag (hanya selama drag aktif)', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '../src/presence/main.cjs'), 'utf8');
  assert.ok(!/if\s*\(armed\)\s*\{\s*if\s*\(!w\.isVisible\(\)\)\s*w\.showInactive\(\);/.test(mainSrc), 'armDropWin TIDAK BOLEH langsung memanggil showInactive() di luar operasi drag aktif');
  assert.ok(mainSrc.includes('syncDropTargetVisibility'), 'main.cjs wajib mengelola visibilitas dropWin lewat syncDropTargetVisibility');
  assert.ok(mainSrc.includes('syncWindowSurfaceState'), 'main.cjs wajib menyinkronkan ukuran & alwaysOnTop lewat syncWindowSurfaceState pada setiap transisi & reconnect Core');
});

test('NOTCH5 Bagian A/B (4): pada jendela mode notch menyusut (width=700), mousemove terusan setIgnoreMouseEvents(true,{forward:true}) mengembangkan Notch compact -> expanded tanpa bergantung mouseenter DOM', () => {
  const h = createIslandDomHarness();
  try {
    h.window.innerWidth = 700;
    h.window.innerHeight = 340;
    h.document.body.classList.add('siri-dock-active');
    const I = h.window.__DAMAR_ISLAND__;
    I.fsm.transition('morph');
    I.fsm.hide();
    assert.equal(I.getState(), 'hidden');

    // Wake strip di tengah atas jendela 700px (clientX=350, clientY=3)
    h.document.dispatchEvent(new h.FakeMouseEvent('mousemove', { clientX: 350, clientY: 3, target: h.document.body }));
    assert.equal(I.getState(), 'compact');

    // Setelah reveal langsung dari luar wake strip (tanpa wakeHoldUntil), gerakan mousemove masuk ke (350, 16) mengembangkan Notch ke expanded & mengaktifkan double right-click auto-hide!
    I.hide();
    I.reveal();
    assert.equal(I.getState(), 'compact');
    h.document.dispatchEvent(new h.FakeMouseEvent('mousemove', { clientX: 350, clientY: 16, target: h.document.body }));
    assert.equal(I.getState(), 'expanded', 'mousemove yang diteruskan saat click-through mengembangkan compact -> expanded');
    assert.equal(h.ipcCalls.setIgnoreMouse.at(-1), false);

    // Double right-click di expanded menyembunyikan Notch
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('contextmenu', { clientX: 350, clientY: 40, button: 2, bubbles: true, target: h.islandEl }));
    h.islandEl.dispatchEvent(new h.FakeMouseEvent('contextmenu', { clientX: 350, clientY: 40, button: 2, bubbles: true, target: h.islandEl }));
    assert.equal(I.getState(), 'hidden');
    assert.equal(h.ipcCalls.setIgnoreMouse.at(-1), true);
  } finally {
    h.cleanup();
  }
});
