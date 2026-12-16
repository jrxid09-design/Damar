'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const policy = require('../src/presence/host-policy.cjs');
const capture = require('../src/presence/renderer/presence-voice-capture.js');
const { createCorePresence } = require('../src/presence/core-presence.cjs');
const { DamarIslandFSM } = require('../src/presence/renderer/damar-island-fsm.js');

function createIslandHarness({ siriDockActive = false } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const ipcCalls = {
    setIgnoreMouse: [],
    setStandbyMode: [],
    setDropArm: [],
    setWindowState: [],
    logModeTransition: [],
  };
  const consoleLogs = [];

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

  const onMap = new Map();
  const damarDesktop = {
    setIgnoreMouse: v => ipcCalls.setIgnoreMouse.push(Boolean(v)),
    setStandbyMode: v => ipcCalls.setStandbyMode.push(Boolean(v)),
    setDropArm: v => ipcCalls.setDropArm.push(Boolean(v)),
    setWindowState: v => ipcCalls.setWindowState.push(v),
    logModeTransition: entry => ipcCalls.logModeTransition.push(entry),
    setFocusable: () => {},
    on: (evName, cb) => {
      if (!onMap.has(evName)) onMap.set(evName, []);
      onMap.get(evName).push(cb);
      return () => {};
    },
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

  const fakeConsole = {
    log: (...a) => consoleLogs.push({ level: 'log', args: a }),
    warn: (...a) => consoleLogs.push({ level: 'warn', args: a }),
    error: (...a) => consoleLogs.push({ level: 'error', args: a }),
  };

  const windowObj = {
    DamarIslandFSM,
    damarDesktop,
    console: fakeConsole,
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
    console: fakeConsole,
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
    consoleLogs,
    desktopOnMap: onMap,
    FakeMouseEvent,
    FakeCustomEvent,
    cleanup,
  };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('MODES 1: Siklus penuh berulang Presence -> Orb -> Notch (otomatis & reveal) -> Presence bekerja tanpa reset timer palsu oleh configure() dan mengekspos getDiagnostics()', async () => {
  const h = createIslandHarness();
  try {
    const I = h.window.__DAMAR_ISLAND__;
    assert.equal(typeof I.getDiagnostics, 'function', '__DAMAR_ISLAND__ wajib menyediakan getDiagnostics() untuk inspeksi FSM lengkap');

    // Konfigurasi durasi pendek untuk uji deterministik: orbMorphAfterMs = 90ms, morphMs = 40ms
    I.configure({ idleToNotchMs: 90, morphMs: 40, notchHideSec: 1800, notchEnabled: true, characterSoundVolume: 30 });

    // 1. Masuk dari Presence ke Orb
    h.document.body.classList.add('orb-shell-collapsed', 'siri-dock-active');
    let diag = I.getDiagnostics();
    assert.equal(diag.state, 'orb');
    assert.equal(diag.voiceActive, false);
    assert.equal(diag.notchEnabled, true);
    assert.equal(diag.orbPhaseDone, false);
    assert.ok(diag.timers.includes('orbMorph'), 'Saat masuk Orb dengan notchEnabled=true & voiceActive=false, timer orbMorph wajib terjadwal');

    // 2. Pemanggilan configure() di tengah jalan dengan perubahan field non-orbToNotchSec (mis. volume suara) TIDAK BOLEH mereset timer orbMorph!
    await sleep(55);
    I.configure({ idleToNotchMs: 90, morphMs: 40, notchHideSec: 1800, notchEnabled: true, characterSoundVolume: 45 });
    await sleep(50);
    // Total waktu sejak masuk Orb = ~105ms (> 90ms, < 55+90=145ms): harus sudah melewati orb ke morph/expanded!
    assert.notEqual(I.getState(), 'orb', 'Pembaruan konfigurasi non-orbToNotchSec tidak boleh mereset hitung mundur orbMorph kembali dari nol');
    await sleep(60);
    assert.ok(['expanded', 'compact'].includes(I.getState()), `Seharusnya sudah di Notch (expanded/compact), dapat: ${I.getState()}`);
    assert.equal(I.getDiagnostics().orbPhaseDone, true);

    // 3. Bangun dari Notch kembali ke Presence
    I.hide();
    h.document.body.classList.remove('siri-dock-active', 'orb-shell-collapsed');
    diag = I.getDiagnostics();
    assert.equal(diag.state, 'hidden');
    assert.equal(diag.orbPhaseDone, false, 'Bangun ke Presence wajib mereset orbPhaseDone=false untuk siklus berikutnya');

    // 4. Siklus ke-2: Presence -> Orb -> Notch lewat reveal (klik kanan 2x): LANGSUNG ke expanded intro dulu, baru mengecil ke compact!
    I.configure({ orbToNotchSec: 120, orbIntroMs: 70, notchEnabled: true });
    h.document.body.classList.add('orb-shell-collapsed', 'siri-dock-active');
    assert.equal(I.getState(), 'orb', 'Siklus ke-2 Presence -> Orb harus kembali masuk ke state orb terlebih dahulu');
    const rev = I.reveal({ source: 'orb-double-right-click' });
    assert.equal(rev?.ok, true, 'reveal eksplisit dari state orb harus berhasil');
    assert.equal(I.getState(), 'expanded', 'Klik kanan 2x dari Orb wajib transisi LANGSUNG ke expanded intro (bukan ke notch kecil dulu)');
    assert.equal(h.islandEl.dataset.view, 'greeting', 'Saat baru masuk expanded dari Orb, view wajib greeting intro');
    await sleep(95);
    assert.equal(I.getState(), 'compact', 'Sesudah intro expand selesai, barulah mengecil ke notch kecil (compact)');

    // 5. Tidak ada listener duplikat toggle-standby-orb di damar-island.js yang bentrok dengan idle_present.html
    assert.equal((h.desktopOnMap.get('toggle-standby-orb') || []).length, 0,
      'damar-island.js tidak boleh mendaftarkan listener toggle-standby-orb kedua yang menimpa enterStandbyMiniOrb/wakeFromMiniOrb milik idle_present.html');
  } finally {
    h.cleanup();
  }
});

test('MODES 2: Interaksi suara aktif menahan morph otomatis lalu melanjutkannya sesudah selesai, sedangkan mendengar pasif wake word menolak halusinasi dengung/repetisi Whisper dan tidak menarik Notch kembali ke Orb', async () => {
  // Bagian A: FSM menahan morph saat interaksi suara aktif dan melanjutkan sesudahnya
  const h = createIslandHarness();
  try {
    const I = h.window.__DAMAR_ISLAND__;
    I.configure({ idleToNotchMs: 80, morphMs: 35, notchEnabled: true });
    h.document.body.classList.add('orb-shell-collapsed', 'siri-dock-active');
    assert.equal(I.getState(), 'orb');

    await sleep(30);
    I.voiceStart({ source: 'wake-command-record' });
    assert.equal(I.isVoiceActive(), true);
    assert.deepEqual(Array.from(I.getDiagnostics().timers), [], 'Saat interaksi suara aktif, timer orbMorph wajib ditahan');

    // Lewati 110ms (> 80ms): harus tetap berada di Orb selama interaksi suara berjalan
    await sleep(110);
    assert.equal(I.getState(), 'orb', 'Morph otomatis wajib tertahan selama interaksi suara aktif berjalan');

    // Interaksi suara selesai -> morph otomatis wajib berlanjut!
    I.voiceEnd({ source: 'turn-complete' });
    assert.equal(I.isVoiceActive(), false);
    assert.ok(I.getDiagnostics().timers.includes('orbMorph'), 'Sesudah voiceEnd(), timer orbMorph wajib dijadwalkan kembali');
    await sleep(140);
    assert.ok(['morph', 'expanded', 'compact'].includes(I.getState()), `Morph otomatis wajib berlanjut ke Notch sesudah voiceEnd(), dapat: ${I.getState()}`);
  } finally {
    h.cleanup();
  }

  // Bagian B: createWakeSegmenter menolak dengung ruangan datar (tanpa kontur puncak ucapan) agar tidak merekam 4,2 dtk derau untuk Whisper
  const segHum = capture.createWakeSegmenter({ sampleRate: 16000, preRollMs: 250, silenceMs: 400, minSpeechMs: 120, maxMs: 1200, threshold: 0.0075 });
  const flatFrame = (ms, amp) => {
    const n = Math.round((16000 * ms) / 1000);
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = amp * Math.sin((2 * Math.PI * 120 * i) / 16000);
    return f;
  };
  // Lantai awal sedikit rendah lalu naik sedikit ke dengung kipas datar 0.0082 selama > maxMs
  segHum.push(flatFrame(100, 0.0025));
  let humEmitted = null;
  for (let k = 0; k < 16; k++) {
    const r = segHum.push(flatFrame(100, 0.0082));
    if (r) humEmitted = r;
  }
  assert.equal(humEmitted, null, 'Dengung ruangan datar tanpa puncak ucapan nyata tidak boleh dikirim sebagai segmen wake word ke Whisper');

  // Bagian C: matchWakePhrase menolak halusinasi loop repetisi & gema WAKE_PROMPT Whisper, tetapi tetap menerima panggilan nyata
  for (const hallucination of [
    'Maksa, Damar, Damar, Damar, Damar, Damar, Damar,',
    'Damar, Damar, Damar.',
    'Mar, Dam, Damar, Halo Damar.',
    'Mar, Dam, Damar, Halo Damar. Mar, Dam, Damar, Halo Damar.',
    'Halo Damar, Halo Damar, Halo Damar.',
  ]) {
    const m = capture.matchWakePhrase(hallucination);
    assert.equal(m.detected, false, `Halusinasi repetisi/prompt Whisper tidak boleh dianggap wake word nyata: "${hallucination}"`);
  }
  // Panggilan wake word sungguhan wajib tetap lulus 100%
  assert.equal(capture.matchWakePhrase('Damar').detected, true);
  assert.equal(capture.matchWakePhrase('Halo Damar').detected, true);
  assert.equal(capture.matchWakePhrase('Dam').detected, true);
  assert.equal(capture.matchWakePhrase('Mar').detected, true);
  assert.equal(capture.matchWakePhrase('Halo Damar, sebutkan jam sekarang').inlineCommand, 'sebutkan jam sekarang');
});

test('MODES 3: Bebas kebocoran voiceActive=true di seluruh jalur keluar/gagal suara, bebas pencabutan prematur saat sintesis Chunk 0, dan isIdleOrbWakeEligible mati saat sudah di Notch', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  const adapter = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/presence-adapter.js'), 'utf8');

  // 1. isIdleOrbWakeEligible wajib mengecek bahwa STANDBY_ORB belum berpindah ke Notch (state === 'orb' / tidak punya islandNotch)
  const eligMatch = html.match(/function\s+isIdleOrbWakeEligible\s*\(\)\s*\{[\s\S]*?\n    \}/);
  assert.ok(eligMatch, 'isIdleOrbWakeEligible harus ada di idle_present.html');
  assert.ok(
    eligMatch[0].includes('islandNotch') || eligMatch[0].includes("getState") || eligMatch[0].includes("=== 'orb'"),
    'isIdleOrbWakeEligible tidak boleh membiarkan wake word mode orb tetap hidup ketika FSM sudah berada di mode Notch'
  );

  // 2. Jendela klik kanan ganda #siriOrbDock >= 420ms agar klik kanan 2x manusia tidak salah memicu wakeFromMiniOrb
  const ctxMatch = html.match(/siriOrbDock\.addEventListener\('contextmenu'[\s\S]*?\n    \}\);/);
  assert.ok(ctxMatch, 'Handler contextmenu #siriOrbDock harus ada');
  const delayMatch = ctxMatch[0].match(/,\s*(\d+)\s*\)/);
  assert.ok(delayMatch && Number(delayMatch[1]) >= 420, `Jendela disambiguasi klik kanan 2x orb minimal 420ms, dapat: ${delayMatch?.[1]}`);

  // 3. presence-adapter.js poller & stopCoreSpeech / sendCanonicalConversation wajib menjaga voiceActive selama activeSession TTS (sintesis Chunk 0) dan melepas voiceEnd() di finally / stopCoreSpeech
  assert.ok(
    adapter.includes('activeSession') && /const\s+busy\s*=[\s\S]*?(activeSession|__DAMAR_TTS_SESSION_ACTIVE__)/.test(adapter),
    'Poller interaksi suara wajib menghitung activeSession TTS sebagai sibuk agar voiceEnd() tidak terpanggil prematur saat sintesis Chunk 0'
  );
  const stopSpeechMatch = adapter.match(/function\s+stopCoreSpeech\s*\(\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(stopSpeechMatch && stopSpeechMatch[0].includes('voiceEnd'), 'stopCoreSpeech() wajib melepas voiceEnd() bila tidak ada perekaman mikrofon aktif');
  const sendConvMatch = adapter.match(/window\.sendCanonicalConversation\s*=\s*async\s*function[\s\S]*?\n    \};/);
  assert.ok(sendConvMatch && sendConvMatch[0].includes('voiceEnd'), 'sendCanonicalConversation wrapper finally wajib menjamin pelepasan voiceEnd() saat giliran gagal/batal/tanpa TTS');
});

test('MODES 4: core-presence.cjs mempertahankan pengaturan Core terakhir yang valid saat terjadi timeout/503 sesaat agar tidak memicu flapping defaults-unavailable', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-modes-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
  fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify({ owner: 'owner-tok', requester: 'req-tok' }));

  let mode = 'fail';
  const client = createCorePresence({
    sessionDirectory: dir,
    endpoint: 'http://127.0.0.1:29623',
    transport: async () => {
      if (mode === 'fail') throw new Error('TimeoutError: The operation was aborted due to timeout');
      return new Response(JSON.stringify({
        success: true,
        data: {
          presence: {
            idleToOrbSec: 90,
            orbToNotchSec: 45,
            notchHideSec: 1200,
            notchEnabled: true,
            voiceEnabled: true,
            reducedMotion: 'on',
          },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  // 1) Sebelum pernah terhubung ke Core: tetap mengembalikan defaults-unavailable sesuai kontrak awal
  const firstFail = await client.settings();
  assert.equal(firstFail.source, 'defaults-unavailable');
  assert.equal(firstFail.voiceEnabled, false);

  // 2) Core merespons pengaturan owner yang valid
  mode = 'ok';
  const liveOk = await client.settings();
  assert.equal(liveOk.source, 'core');
  assert.equal(liveOk.voiceEnabled, true);
  assert.equal(liveOk.orbToNotchSec, 45);
  assert.equal(liveOk.reducedMotion, 'on');

  // 3) Timeout sesaat berikutnya TIDAK BOLEH membalik pengaturan ke DEFAULTS (voiceEnabled:false / orbToNotchSec:120)!
  mode = 'fail';
  const transientTimeout = await client.settings();
  assert.equal(transientTimeout.source, 'core', 'Timeout transien sesudah sukses wajib mempertahankan pengaturan Core terakhir yang valid');
  assert.equal(transientTimeout.voiceEnabled, true, 'voiceEnabled tidak boleh flap ke false akibat timeout poll 4 detik');
  assert.equal(transientTimeout.orbToNotchSec, 45, 'orbToNotchSec tidak boleh flap ke 120 akibat timeout poll 4 detik');
});

test('MODES 5: Kegagalan transisi mode tercatat di log dengan sebab eksplisit (tidak ada lagi rantai opsional bisu pada transisi mode)', () => {
  // 1. Kanal allowlist IPC & main.cjs mencatat kegagalan transisi mode ke log disk
  assert.ok(policy.CHANNELS.send.includes('log-mode-transition'), 'host-policy CHANNELS.send wajib mengizinkan log-mode-transition');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '../src/presence/preload.cjs'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(__dirname, '../src/presence/main.cjs'), 'utf8');
  assert.ok(preloadSrc.includes('logModeTransition'), 'preload.cjs wajib mengekspos logModeTransition');
  assert.ok(mainSrc.includes('log-mode-transition') && mainSrc.includes('MODE_TRANSITION_FAILED'), 'main.cjs wajib mencatat MODE_TRANSITION_FAILED ke log');

  // 2. idle_present.html tidak boleh lagi memakai rantai opsional bisu untuk transisi mode island
  const html = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  assert.ok(!html.includes('window.__DAMAR_ISLAND__?.reveal('), 'Transisi reveal tidak boleh lagi memakai optional chaining bisu');
  assert.ok(!html.includes('window.__DAMAR_ISLAND__?.hide?.('), 'Transisi hide tidak boleh lagi memakai optional chaining bisu');
  assert.ok(!html.includes('window.__DAMAR_ISLAND__?.voiceStart?.('), 'Transisi voiceStart tidak boleh lagi memakai optional chaining bisu');
  assert.ok(!html.includes('window.__DAMAR_ISLAND__?.voiceEnd?.('), 'Transisi voiceEnd tidak boleh lagi memakai optional chaining bisu');

  // 3. Bukti perilaku runtime di damar-island.js: ketika transisi ke Notch ditolak karena notchEnabled=false atau voiceActive=true atau state tidak valid, sebabnya tercatat lengkap!
  const h = createIslandHarness();
  try {
    const I = h.window.__DAMAR_ISLAND__;
    h.document.body.classList.add('orb-shell-collapsed', 'siri-dock-active');
    assert.equal(I.getState(), 'orb');

    // Kasus A: Transisi ke Notch ditolak karena voiceActive = true
    I.voiceStart({ source: 'test-voice' });
    h.ipcCalls.logModeTransition.length = 0;
    const blockedVoice = I.reveal({ source: 'orb-double-right-click' });
    assert.equal(blockedVoice?.ok, false);
    assert.equal(blockedVoice?.reason, 'VOICE_INTERACTION_ACTIVE');
    assert.ok(h.ipcCalls.logModeTransition.some(e => e.ok === false && e.reason === 'VOICE_INTERACTION_ACTIVE'),
      'Penolakan transisi karena voiceActive wajib dikirim ke logModeTransition dengan reason=VOICE_INTERACTION_ACTIVE');
    assert.ok((h.window.__DAMAR_MODE_TRANSITION_LOG__ || []).some(e => e.ok === false && e.reason === 'VOICE_INTERACTION_ACTIVE'),
      'Penolakan transisi wajib tercatat di __DAMAR_MODE_TRANSITION_LOG__');

    I.voiceEnd({ source: 'test-voice' });

    // Kasus B: Transisi ke Notch ditolak karena notchEnabled = false
    I.configure({ notchEnabled: false });
    assert.equal(I.getState(), 'orb');
    h.ipcCalls.logModeTransition.length = 0;
    const blockedDisabled = I.reveal({ source: 'orb-double-right-click' });
    assert.equal(blockedDisabled?.ok, false);
    assert.equal(blockedDisabled?.reason, 'NOTCH_DISABLED');
    assert.ok(h.ipcCalls.logModeTransition.some(e => e.ok === false && e.reason === 'NOTCH_DISABLED'),
      'Penolakan transisi karena notchEnabled=false wajib tercatat dengan reason=NOTCH_DISABLED');

    // Kasus C: wakeFromOrb dari state bukan orb (mis. hidden saat notchEnabled=true)
    I.configure({ notchEnabled: true });
    I.hide();
    assert.equal(I.getState(), 'hidden');
    h.ipcCalls.logModeTransition.length = 0;
    const blockedInvalidState = I.wakeFromOrb({ source: 'manual-test' });
    assert.equal(blockedInvalidState?.ok, false);
    assert.equal(blockedInvalidState?.reason, 'INVALID_SOURCE_STATE');
    assert.ok(h.ipcCalls.logModeTransition.some(e => e.ok === false && e.reason === 'INVALID_SOURCE_STATE'),
      'Kegagalan wakeFromOrb karena state bukan orb wajib tercatat dengan reason=INVALID_SOURCE_STATE');
  } finally {
    h.cleanup();
  }
});

test('MODES 6 (Arahan Owner #3): Urutan keadaan FSM Orb -> Notch langsung orb -> expanded (intro) -> compact (notch kecil), tanpa pernah mampir ke morph/compact lebih dulu', async () => {
  // 1. Verifikasi murni pada DamarIslandFSM
  const fsm = new DamarIslandFSM({ orbMorphAfterMs: 45, orbIntroMs: 60 });
  const transitions = [];
  fsm.onTransition = (from, to) => transitions.push(`${from}->${to}`);
  try {
    fsm.enterOrb();
    assert.deepEqual(transitions, ['hidden->orb']);
    await sleep(65);
    assert.deepEqual(transitions, ['hidden->orb', 'orb->expanded'],
      'FSM wajib berpindah LANGSUNG dari orb ke expanded tanpa melewati morph atau compact lebih dulu');
    assert.equal(fsm.state, 'expanded');
    assert.ok(fsm.timers.has('orbIntro'), 'Selama fase intro expanded dari orb, timer orbIntro wajib aktif di FSM');
    await sleep(80);
    assert.deepEqual(transitions, ['hidden->orb', 'orb->expanded', 'expanded->compact'],
      'Sesudah timer orbIntro selesai, FSM mengecil dari expanded ke compact (notch kecil)');
    assert.equal(fsm.state, 'compact');
  } finally {
    fsm.cancelTimers();
  }

  // 2. Verifikasi terintegrasi di damar-island.js (view greeting selama intro expand, lalu compact)
  const h = createIslandHarness();
  try {
    const I = h.window.__DAMAR_ISLAND__;
    const islandTransitions = [];
    h.window.addEventListener('damar-island-state', e => islandTransitions.push(`${e.detail.from}->${e.detail.to}`));
    I.configure({ idleToNotchMs: 50, orbIntroMs: 70, notchEnabled: true });
    h.document.body.classList.add('orb-shell-collapsed', 'siri-dock-active');
    assert.equal(I.getState(), 'orb');
    await sleep(70);
    assert.equal(I.getState(), 'expanded');
    assert.equal(h.islandEl.dataset.view, 'greeting', 'Fase intro expand wajib merender view greeting');
    assert.equal(I.getDiagnostics().orbPhaseDone, true);
    assert.deepEqual(islandTransitions, ['hidden->orb', 'orb->expanded'],
      'damar-island.js tidak boleh pernah merender state morph/compact sebelum expanded saat keluar dari orb');
    await sleep(90);
    assert.equal(I.getState(), 'compact', 'Sesudah intro expand selesai dan kursor di luar, Notch mengecil ke compact');
    assert.deepEqual(islandTransitions, ['hidden->orb', 'orb->expanded', 'expanded->compact']);
  } finally {
    h.cleanup();
  }
});

test('MODES 7 (Arahan Owner #1): Intro sebelum Idle Presence mempertahankan jendela full selama koreografi, memicu lonjakan skala ignition pada 20fps, dan membuka 12 kartu 3D sesudah startup-pending dilepas', () => {
  const h = createIslandHarness();
  try {
    // 1. Selama startup-pending / INTRO_ORB / DASHBOARD_REVEAL / presenceTransition=active, jendela TIDAK boleh dipotong ke collapsed-orb (640x420)
    h.ipcCalls.setWindowState.length = 0;
    h.document.body.dataset.startupState = 'INTRO_ORB';
    h.document.body.classList.add('startup-pending', 'orb-shell-collapsed');
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'full',
      'Selama INTRO_ORB (startup-pending), jendela wajib tetap full agar ignition orb & ruang kerja tidak terpotong ke 640x420');

    h.document.body.dataset.startupState = 'DASHBOARD';
    h.document.body.classList.remove('startup-pending');
    h.document.body.dataset.presenceTransition = 'active';
    h.window.__DAMAR_ISLAND__.syncWindowState();
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'full',
      'Selama presenceTransition=active (wakeFromMiniOrb / enterStandbyMiniOrb), jendela wajib tetap full tanpa resize patah di tengah animasi');

    // Saat tidak ada transisi aktif, orb-shell-collapsed tanpa standby tetap collapsed-orb (kompatibilitas NOTCH5 Bagian C)
    delete h.document.body.dataset.presenceTransition;
    h.window.__DAMAR_ISLAND__.syncWindowState();
    assert.equal(h.ipcCalls.setWindowState.at(-1)?.mode, 'collapsed-orb');
  } finally {
    h.cleanup();
  }

  // 2. Verifikasi matematika lonjakan skala ignition pada anggaran 20fps (11 frame dalam 560ms harus melampaui 1.12, bukan merayap di 0.80)
  const html = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  const revealFnMatch = html.match(/async function revealStartupDashboard\(signal\)\s*\{[\s\S]*?\n    \}/);
  assert.ok(revealFnMatch, 'revealStartupDashboard harus ada di idle_present.html');
  const revealBody = revealFnMatch[0];
  const removePendingIdx = revealBody.indexOf("classList.remove('startup-pending')");
  const removeCollapsedIdx = revealBody.indexOf("classList.remove('orb-shell-collapsed')");
  assert.ok(removePendingIdx !== -1 && removeCollapsedIdx !== -1 && removePendingIdx < removeCollapsedIdx,
    'revealStartupDashboard wajib melepas startup-pending (transition:none) SEBELUM melepas orb-shell-collapsed agar 12 kartu 3D mekar dari orb');

  assert.ok(/orbScale\s*\+=\s*\(targetOrbScale\s*-\s*orbScale\)\s*\*\s*orbScaleLerp/.test(html),
    'animateOrb wajib memakai laju interpolasi terkompensasi 20fps (orbScaleLerp) agar ignition orb melonjak penuh ke >1.15 dalam 560ms');
});

test('MODES 8 (Arahan Owner #2): Transisi keluar Idle Presence -> idle orb menjalankan collapse outro bertahap di jendela full sebelum menyusutkan ukuran jendela ke standby-orb', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  const enterFnMatch = html.match(/function enterStandbyMiniOrb\([^)]*\)\s*\{[\s\S]*?\n    \}/);
  assert.ok(enterFnMatch, 'enterStandbyMiniOrb harus ada di idle_present.html');
  const enterBody = enterFnMatch[0];

  // Tidak boleh lagi langsung memumpuk ketiga class + memotong ukuran jendela ke 480x180 di frame 0 pada jalur transisi keluar dari DASHBOARD!
  const afterBranch = enterBody.slice(enterBody.indexOf("uiSurfaceMode = 'STANDBY_ORB'"));
  assert.ok(!afterBranch.includes("classList.add('orb-shell-collapsed', 'orb-launching-to-dock', 'siri-dock-active')"),
    'Transisi keluar dari DASHBOARD ke STANDBY_ORB tidak boleh menumpuk ketiga class sekaligus di frame 0 yang memangkas collapse outro');
  assert.ok(afterBranch.includes("presenceTransition = 'active'"),
    'enterStandbyMiniOrb wajib menahan presenceTransition=active agar jendela tetap full selama animasi lipat 12 kartu & peluncuran orb');
  assert.ok(afterBranch.includes("orb-shell-collapsed") && afterBranch.includes("orb-launching-to-dock") && afterBranch.includes("siri-dock-active"),
    'enterStandbyMiniOrb wajib menjalankan tahapan orb-shell-collapsed -> orb-launching-to-dock -> siri-dock-active -> syncWindowState');
});
