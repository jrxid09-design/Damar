'use strict';
// TDD suite for BRIEF-VOICE3:
// 1. Tidak ada jalur di renderer, adapter, Core, maupun Companion yang boleh berbicara memakai suara Windows
//    (Web Speech API speechSynthesis.speak / SpeechSynthesisUtterance / SAPI) menggantikan Damar.
// 2. Suara jawaban Damar selalu suara Supertonic M1..M5 sesuai pengaturan.
// 3. Bila Supertonic gagal: coba pulihkan jalur Supertonic; bila tetap gagal, ucapan ditahan (0 suara Windows)
//    dan sebabnya tampil jujur sesuai aturan diagnostik yang ada tanpa merusak aturan mode orb tanpa teks (VOICE2).
// 4. Setiap ucapan wajib tercatat sumber sintesisnya di log (mesin dan identitas suara, mis. "Supertonic M2")
//    dan dapat ditelusuri per giliran (turnId).
// 5. WarmSupertonicServer tidak mengalami race condition cold-start ketika this.proc sudah spawn tetapi /health belum siap.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const htmlPath = path.resolve(__dirname, '../src/presence/renderer/idle_present.html');
const adapterPath = path.resolve(__dirname, '../src/presence/renderer/presence-adapter.js');
const islandPath = path.resolve(__dirname, '../src/presence/renderer/damar-island.js');
const onboardingPath = path.resolve(__dirname, '../src/presence/renderer/presence-onboarding.js');
const companionWebPath = path.resolve(__dirname, '../../../src/companion/deviceWeb.js');
const voiceSttPath = path.resolve(__dirname, '../src/core-host/voice-stt.cjs');
const corePresencePath = path.resolve(__dirname, '../src/presence/core-presence.cjs');
const mappersPath = path.resolve(__dirname, '../src/presence/renderer/modules/module-mappers.js');
const enginesPath = path.resolve(__dirname, '../../../src/voice/local/engines.js');

function makeToneWavBase64(durationMs = 240, sampleRate = 44100) {
  const numSamples = Math.round((sampleRate * durationMs) / 1000);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(0.35 * 32767 * Math.sin((2 * Math.PI * 320 * i) / sampleRate));
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf.toString('base64');
}

test('VOICE3 1: Seluruh berkas renderer, adapter, dan Companion dilarang memanggil speechSynthesis.speak atau SpeechSynthesisUtterance', () => {
  for (const file of [htmlPath, adapterPath, islandPath, onboardingPath, companionWebPath]) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(path.resolve(__dirname, '../../..'), file);
    assert.ok(!/SpeechSynthesisUtterance/.test(src), `${rel} must NOT construct SpeechSynthesisUtterance`);
    assert.ok(!/speechSynthesis\.speak\s*\(/.test(src), `${rel} must NOT call speechSynthesis.speak()`);
    assert.ok(!/runFallbackSpeech/.test(src), `${rel} must NOT contain Windows speech fallback runFallbackSpeech`);
  }

  // Base speakWithOrbReactivity in idle_present.html (if invoked before adapter ready) must withhold speech & never touch speechSynthesis.speak
  const html = fs.readFileSync(htmlPath, 'utf8');
  const stopMatch = html.match(/function\s+stopSpeech\s*\(\)\s*\{[\s\S]*?\n    \}/);
  const speakMatch = html.match(/function\s+speakWithOrbReactivity\s*\([\s\S]*?\n    \}/);
  assert.ok(stopMatch && speakMatch, 'expected stopSpeech and speakWithOrbReactivity in idle_present.html');

  let winSpeakCalls = 0;
  let winCancelCalls = 0;
  const sandbox = {
    speechSession: 0,
    speechWatchdog: null,
    damarIsSpeaking: false,
    damarState: 'IDLE',
    targetSiriSpectrumAmp: 0,
    targetVoiceAmp: 0,
    setDamarState(st) { sandbox.damarState = st; },
    resetIdleTimer() {},
    clearInterval,
    setInterval,
    setTimeout,
    clearTimeout,
    Promise,
    String,
    Date,
    window: {
      speechSynthesis: {
        speak() { winSpeakCalls++; },
        cancel() { winCancelCalls++; },
      },
    },
  };
  sandbox.window.window = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(`${stopMatch[0]}\n${speakMatch[0]}`, sandbox);
  const res = sandbox.speakWithOrbReactivity('Halo Bos, ini jawaban Damar.', true);
  assert.equal(winSpeakCalls, 0, 'base speakWithOrbReactivity must NEVER call window.speechSynthesis.speak');
  assert.equal(sandbox.damarIsSpeaking, false, 'damarIsSpeaking must not remain true when Supertonic bridge is not ready');
  assert.ok(res && typeof res.then === 'function', 'base speakWithOrbReactivity should return a Promise');
});

test('VOICE3 2: Adapter mencoba pemulihan Supertonic saat gagal, menahan ucapan tanpa suara Windows bila tetap gagal, dan melaporkan diagnostik jujur tanpa merusak mode orb tanpa teks', async () => {
  const adapterSrc = fs.readFileSync(adapterPath, 'utf8');
  const mappers = require(mappersPath);

  function createAdapterHarness(synthHandler) {
    let winSpeakCalls = 0;
    const dispatched = [];
    const listeners = new Map();
    const synthCalls = [];

    class FakeAudioBufferSourceNode {
      constructor() { this.buffer = null; this.onended = null; }
      connect() {}
      disconnect() {}
      start() {
        setTimeout(() => { if (typeof this.onended === 'function') this.onended(); }, 10);
      }
      stop() {}
    }

    const fakeAudioCtx = {
      state: 'running',
      destination: {},
      resume: async () => {},
      createAnalyser: () => ({
        context: null,
        fftSize: 256,
        frequencyBinCount: 128,
        smoothingTimeConstant: 0.62,
        connect() {},
        getByteTimeDomainData(arr) { arr.fill(148); },
        getByteFrequencyData(arr) { arr.fill(90); },
      }),
      createBufferSource: () => new FakeAudioBufferSourceNode(),
      decodeAudioData: async () => ({ duration: 0.24, sampleRate: 44100 }),
    };

    const windowObj = {
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      requestAnimationFrame: (cb) => { const h = setTimeout(() => cb(Date.now()), 8); h.unref?.(); return h; },
      cancelAnimationFrame: (id) => clearTimeout(id),
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); }
      },
      dispatchEvent(ev) {
        dispatched.push(ev);
        for (const fn of (listeners.get(ev.type) || [])) fn(ev);
        return true;
      },
      speechSynthesis: {
        speak() { winSpeakCalls++; },
        cancel() {},
      },
      speakWithOrbReactivity() { winSpeakCalls++; },
      damarDesktop: {
        getPresence: async () => ({ config: { voiceEnabled: true }, view: { status: 'CONNECTED', lifecycle: 'READY' } }),
        onPresence: () => () => {},
        synthesizeVoice: async (req) => {
          synthCalls.push(req);
          return synthHandler(req, synthCalls.length);
        },
      },
    };

    const sandbox = {
      window: windowObj,
      document: {
        hidden: false,
        head: { appendChild() {} },
        body: { dataset: {}, classList: { toggle() {}, contains: () => false } },
        documentElement: { classList: { toggle() {} } },
        createElement: () => ({ textContent: '', style: {} }),
        getElementById: () => null,
      },
      CustomEvent: class CustomEvent {
        constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
      },
      performance: { now: () => Date.now() },
      ensureAudioCtx: () => fakeAudioCtx,
      atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
      Uint8Array, ArrayBuffer, Promise, Map, Set, Math, Number, String, Boolean, Object, Array, Date, RegExp, Error,
      setTimeout: (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h; },
      clearTimeout,
      setInterval: (fn, ms) => { const h = setInterval(fn, ms); h.unref?.(); return h; },
      clearInterval,
      damarIsSpeaking: false,
      damarState: 'IDLE',
      targetVoiceAmp: 0,
      targetSiriSpectrumAmp: 0,
      pulseWave: 0,
      voiceAmp: 0,
      sBands: [0, 0, 0, 0],
      setDamarState(s) { sandbox.damarState = s; },
      resetIdleTimer() {},
    };
    windowObj.CustomEvent = sandbox.CustomEvent;
    vm.createContext(sandbox);
    vm.runInContext(adapterSrc, sandbox);
    return {
      windowObj,
      synthCalls,
      dispatched,
      getWinSpeakCalls: () => winSpeakCalls,
    };
  }

  // Case A: First call fails transiently -> adapter attempts recovery ({ recover: true }) -> Supertonic M4 succeeds!
  const wavB64 = makeToneWavBase64(200, 44100);
  const harnessRecover = createAdapterHarness(async (req, n) => {
    if (n === 1) return { ok: false, status: 502, error: 'SUPERTONIC_CONN_LOST' };
    return {
      ok: true,
      status: 200,
      data: {
        wavBase64: wavB64,
        engine: 'supertonic-3',
        voice: 'supertonic-M4',
        synthesisSource: 'Supertonic M4',
        pitchSemitones: 0,
        style: 'normal',
        synthMs: 412,
        fxMs: 0,
        durationMs: 200,
      },
    };
  });

  const snapOk = await harnessRecover.windowObj.speakWithOrbReactivity('Siap Bos, layanan pulih.', true, { turnId: 'turn-recover-001' });
  assert.equal(harnessRecover.getWinSpeakCalls(), 0, 'Windows speechSynthesis must NEVER be called during recovery');
  assert.equal(harnessRecover.synthCalls.length, 2, 'adapter must retry once with recover:true when initial Supertonic call fails');
  assert.equal(harnessRecover.synthCalls[0].turnId, 'turn-recover-001');
  assert.equal(harnessRecover.synthCalls[1].recover, true, 'recovery retry must pass recover: true');
  assert.equal(harnessRecover.synthCalls[1].turnId, 'turn-recover-001');
  assert.equal(snapOk.speechHeld, false);
  assert.equal(snapOk.fallbackUsed, false);
  assert.equal(snapOk.voice, 'supertonic-M4');
  assert.equal(snapOk.synthesisSource, 'Supertonic M4');

  // Case B: Supertonic fails both initial & recovery -> speech MUST BE HELD, 0 Windows speech, honest diagnostic event emitted!
  const harnessFail = createAdapterHarness(async () => ({
    ok: false,
    status: 503,
    error: 'SUPERTONIC_MODEL_UNAVAILABLE',
  }));

  const snapHeld = await harnessFail.windowObj.speakWithOrbReactivity('Jawaban teks tetap ada tetapi suara ditahan.', true, { turnId: 'turn-held-002' });
  assert.equal(harnessFail.getWinSpeakCalls(), 0, 'Windows speechSynthesis must NEVER be called even when Supertonic recovery fails');
  assert.ok(harnessFail.synthCalls.length >= 2, 'must attempt Supertonic recovery before holding speech');
  assert.equal(harnessFail.synthCalls[1].recover, true);
  assert.equal(snapHeld.speechHeld, true, 'telemetry must record speechHeld: true');
  assert.equal(snapHeld.fallbackUsed, false, 'fallbackUsed must be false (no Windows voice substitution)');
  assert.equal(snapHeld.error, 'SUPERTONIC_MODEL_UNAVAILABLE');

  const heldEvent = harnessFail.dispatched.find(e => e.type === 'damar-tts-held');
  assert.ok(heldEvent, 'must dispatch damar-tts-held diagnostic event when speech is held');
  assert.equal(heldEvent.detail.turnId, 'turn-held-002');
  assert.equal(heldEvent.detail.error, 'SUPERTONIC_MODEL_UNAVAILABLE');
  assert.equal(heldEvent.detail.recoveryAttempted, true);

  const voiceEv = harnessFail.dispatched.find(e => e.type === 'damar-voice-event' && e.detail?.kind === 'tts');
  assert.ok(voiceEv, 'must dispatch damar-voice-event for Voice diagnostics module');
  assert.equal(voiceEv.detail.speechHeld, true);
  assert.equal(voiceEv.detail.fallbackUsed, false);
  assert.notEqual(voiceEv.detail.engine, 'speechSynthesis', 'engine must NEVER be speechSynthesis');

  // Voice module mapper surfaces held speech honestly as alert
  const now = Date.now();
  const mapped = mappers.mapVoice({
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 500).toISOString() },
    voiceEnabled: true,
    extras: { settings: { voice: { mode: 'local', preset: 'supertonic-M3', pitchSemitones: 0, style: 'normal' } } },
    voiceEvents: [voiceEv.detail],
  }, now);
  assert.equal(mapped.activeSpeechHeld, true, 'mapVoice must surface activeSpeechHeld: true');
  const card = mappers.cardSummaryVoice({
    status: 'CONNECTED',
    presence: { asOf: new Date(now - 500).toISOString() },
    voiceEnabled: true,
    extras: { settings: { voice: { mode: 'local', preset: 'supertonic-M3', pitchSemitones: 0, style: 'normal' } } },
    voiceEvents: [voiceEv.detail],
  }, now);
  assert.equal(card.tone, 'alert');
  assert.match(card.status, /ditahan/i);
});

test('VOICE3 3: Penegakan identitas suara M1..M5, pelacakan log VOICE_TTS per giliran (turnId + Supertonic M1..M5), dan penerusan turnId di core-presence', async t => {
  const voiceStt = require(voiceSttPath);
  const { createCorePresence } = require(corePresencePath);

  assert.equal(typeof voiceStt.resolveDamarSupertonicVoice, 'function', 'resolveDamarSupertonicVoice must be exported');
  assert.equal(typeof voiceStt.formatSupertonicIdentity, 'function', 'formatSupertonicIdentity must be exported');

  // M1..M5 valid presets preserved; non-M voices (F1..F5, alloy, empty) coerced to configured M1..M5 (or supertonic-M2)
  assert.equal(voiceStt.resolveDamarSupertonicVoice('supertonic-M1', 'supertonic-M3'), 'supertonic-M1');
  assert.equal(voiceStt.resolveDamarSupertonicVoice('M5', 'supertonic-M3'), 'supertonic-M5');
  assert.equal(voiceStt.resolveDamarSupertonicVoice(undefined, 'supertonic-M4'), 'supertonic-M4');
  assert.equal(voiceStt.resolveDamarSupertonicVoice('supertonic-F2', 'supertonic-M3'), 'supertonic-M3');
  assert.equal(voiceStt.resolveDamarSupertonicVoice('alloy', 'supertonic-F1'), 'supertonic-M2');
  assert.equal(voiceStt.formatSupertonicIdentity('supertonic-M2'), 'Supertonic M2');
  assert.equal(voiceStt.formatSupertonicIdentity('supertonic-M5'), 'Supertonic M5');

  // logTts records synthesisSource ("Supertonic M2"), engine ("supertonic-3"), voice ("supertonic-M2"), turnId, chunkIndex, and speechHeld on error
  const logs = [];
  const logFn = (kind, fields) => logs.push({ kind, fields });
  const wav = Buffer.from(makeToneWavBase64(120, 44100), 'base64');
  voiceStt.logTts({
    turnId: 'turn-11112222-3333-4444-5555-666677778888',
    chunkIndex: 0,
    requested: 'supertonic-M2',
    out: { audio: wav, voice: 'supertonic-M2', ms: 280, fxMs: 0 },
    text: 'Siap Bos!',
    totalMs: 285,
  }, logFn);

  assert.equal(logs.length, 1);
  assert.equal(logs[0].kind, 'TTS');
  assert.equal(logs[0].fields.ok, true);
  assert.equal(logs[0].fields.turnId, 'turn-11112222-3333-4444-5555-666677778888');
  assert.equal(logs[0].fields.chunkIndex, 0);
  assert.equal(logs[0].fields.synthesisSource, 'Supertonic M2');
  assert.equal(logs[0].fields.engine, 'supertonic-3');
  assert.equal(logs[0].fields.voice, 'supertonic-M2');
  assert.equal(logs[0].fields.preset, 'M2');

  voiceStt.logTts({
    turnId: 'turn-99990000-aaaa-bbbb-cccc-ddddeeeeffff',
    chunkIndex: 0,
    requested: 'supertonic-M3',
    speechHeld: true,
    recoveryAttempted: true,
    error: 'SUPERTONIC_SERVICE_UNREACHABLE',
  }, logFn);

  assert.equal(logs.length, 2);
  assert.equal(logs[1].fields.ok, false);
  assert.equal(logs[1].fields.turnId, 'turn-99990000-aaaa-bbbb-cccc-ddddeeeeffff');
  assert.equal(logs[1].fields.synthesisSource, 'Supertonic M3');
  assert.equal(logs[1].fields.speechHeld, true);
  assert.equal(logs[1].fields.recoveryAttempted, true);
  assert.equal(logs[1].fields.error, 'SUPERTONIC_SERVICE_UNREACHABLE');

  // core-presence synthesizeVoice forwards turnId, chunkIndex, and recover to /api/r9/voice/synthesize
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-voice3-cp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
  fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify({ owner: 'owner-tok' }));

  const sentBodies = [];
  const cp = createCorePresence({
    sessionDirectory: dir,
    endpoint: 'http://127.0.0.1:29623',
    transport: async (_url, opts) => {
      sentBodies.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({
        success: true,
        data: { wavBase64: makeToneWavBase64(80), engine: 'supertonic-3', voice: 'supertonic-M3', synthesisSource: 'Supertonic M3', turnId: 'turn-abc-123' },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const synthRes = await cp.synthesizeVoice({
    text: 'Halo dari Damar.',
    voice: 'supertonic-M3',
    steps: 3,
    turnId: 'turn-abc-123',
    chunkIndex: 0,
    recover: true,
  });
  assert.equal(synthRes.ok, true);
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].turnId, 'turn-abc-123');
  assert.equal(sentBodies[0].chunkIndex, 0);
  assert.equal(sentBodies[0].recover, true);
});

test('VOICE3 4: WarmSupertonicServer tidak lolos prematur saat cold-start masih memuat (this.proc sudah ada tetapi this.ok masih false)', async () => {
  const { WarmSupertonicServer } = require(enginesPath);
  const srv = new WarmSupertonicServer({ port: 18997, autoRestart: false });

  let releaseLoad;
  const loadGate = new Promise(res => { releaseLoad = res; });

  // Simulate what real start() does: sets _starting and spawns this.proc BEFORE /health becomes ready (ok = false)
  let spawnCount = 0;
  const origStart = srv.start.bind(srv);
  assert.equal(typeof origStart, 'function');

  // Inspect actual WarmSupertonicServer.prototype.start source to verify _starting is checked BEFORE (this.proc && this.ok)
  const startSrc = WarmSupertonicServer.prototype.start.toString();
  const idxStarting = startSrc.indexOf('this._starting');
  const idxProc = startSrc.indexOf('this.proc');
  assert.ok(idxStarting >= 0 && idxStarting < idxProc,
    'WarmSupertonicServer.start() must check if (this._starting) BEFORE checking this.proc, and require this.ok when returning early');

  // Verify runtime behavior when _starting is in-flight while this.proc is already assigned and this.ok === false
  const fakeProc = new EventEmitter();
  fakeProc.kill = () => {};
  srv._starting = (async () => {
    spawnCount++;
    srv.proc = fakeProc;
    srv.ok = false;
    await loadGate;
    srv.ok = true;
    return srv;
  })();
  srv.proc = fakeProc;
  srv.ok = false;

  let caller2ResolvedEarly = false;
  const caller2 = srv.start().then(r => {
    caller2ResolvedEarly = !srv.ok;
    return r;
  });

  await new Promise(r => setTimeout(r, 40));
  assert.equal(srv.ok, false, 'server is still loading ONNX');
  assert.equal(caller2ResolvedEarly, false, 'concurrent start() caller must wait for _starting, not return early while ok=false');

  releaseLoad();
  await caller2;
  assert.equal(srv.ok, true);
  assert.equal(spawnCount, 1);
  srv.stop();
});

test('VOICE3 5: Diagnostik damar-tts-held di idle_present.html mencatat sebab jujur di kapsul/dashboard tanpa menampilkan teks apa pun di mode STANDBY_ORB (VOICE2 tetap utuh)', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const fmtMatch = html.match(/function\s+formatTtsHeldDiagnosticReason\s*\([\s\S]*?\n    \}/);
  const heldBlockMatch = html.match(/window\.addEventListener\('damar-tts-held',\s*\(e\)\s*=>\s*\{[\s\S]*?\n    \}\);/);
  assert.ok(fmtMatch && heldBlockMatch, 'expected formatTtsHeldDiagnosticReason and damar-tts-held listener in idle_present.html');

  const stepChildren = [];
  const fakeStepsEl = {
    replaceChildren(...nodes) { stepChildren.length = 0; stepChildren.push(...nodes); },
  };
  const fakeCapsule = { classes: new Set(), classList: { add(c) { fakeCapsule.classes.add(c); } } };
  const fakeDashEl = { dataset: {} };
  const fakeDashTxt = { textContent: '' };
  const fakeIdleTxt = { textContent: 'residual-harus-kosong' };
  const fakeOrbToast = { textContent: '' };

  const listeners = new Map();
  const sandbox = {
    Date,
    String,
    window: {
      addEventListener(type, fn) { listeners.set(type, fn); },
    },
    document: {
      createElement: () => ({ className: '', textContent: '' }),
      getElementById(id) {
        if (id === 'aiStreamSteps') return fakeStepsEl;
        if (id === 'aiDialogueCapsule') return fakeCapsule;
        if (id === 'dashboardVoiceIndicator') return fakeDashEl;
        if (id === 'dashboardVoiceIndicatorText') return fakeDashTxt;
        if (id === 'idleVoiceIndicatorText') return fakeIdleTxt;
        if (id === 'siriOrbToast') return fakeOrbToast;
        return null;
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${fmtMatch[0]}\n${heldBlockMatch[0]}`, sandbox);

  const handler = listeners.get('damar-tts-held');
  assert.equal(typeof handler, 'function');
  handler({
    detail: {
      turnId: 'turn-forced-fail-01',
      synthesisSource: 'Supertonic M3',
      error: 'model Supertonic 3 tidak ada di data/voice/supertonic3',
      recoveryAttempted: true,
      at: 1796727000000,
    },
  });

  // Full Idle Presence capsule & dashboard indicator report honest diagnostic cause
  assert.equal(stepChildren.length, 2);
  assert.match(stepChildren[0].textContent, /Ucapan ditahan.*Supertonic M3/i);
  assert.match(stepChildren[1].textContent, /Sebab:.*Supertonic 3.*Control, menu Diagnostik/i);
  assert.equal(fakeDashEl.dataset.state, 'unavailable');
  assert.match(fakeDashTxt.textContent, /Ucapan ditahan/i);

  // Standby orb text MUST remain completely empty (VOICE2 invariant)
  assert.equal(fakeIdleTxt.textContent, '');
  assert.equal(fakeOrbToast.textContent, '');
});

