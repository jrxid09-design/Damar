'use strict';
// TDD suite for BRIEF-VOICE2:
// Bagian 1: Mode orb tanpa teks apa pun (tidak ada teks status, transkrip, toast jawaban, atau keterangan di mode orb;
//           jawaban teks tetap di Idle Presence penuh & Control; indikator jujur hanya berupa keadaan visual orb itu sendiri).
// Bagian 2: Orb idle reaktif terhadap level suara nyata (mengikuti level mikrofon saat user bicara & level keluaran TTS saat
//           Damar menjawab, kembali tenang ke standby saat hening, tanpa simulasi gelombang sinus, desain bola gold ember tanpa
//           pendaran luar tetap utuh).
// Bagian 3: Perbaikan sumbatan latensi suara di dalam kendali Damar (endpointer responsif + trim hening, STT hangat untuk semua
//           transkripsi dengan audio_ctx dinamis, pemotongan kalimat/klausa Chunk 0 pendek + steps=3 + streaming paralel tanpa
//           menunggu history IPC).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const htmlPath = path.resolve(__dirname, '../src/presence/renderer/idle_present.html');
const adapterPath = path.resolve(__dirname, '../src/presence/renderer/presence-adapter.js');
const capturePath = path.resolve(__dirname, '../src/presence/renderer/presence-voice-capture.js');
const voiceSttPath = path.resolve(__dirname, '../src/core-host/voice-stt.cjs');
const mainPath = path.resolve(__dirname, '../src/presence/main.cjs');

const capture = require(capturePath);

test('VOICE2 Bagian 1: Mode orb tidak menampilkan teks apa pun (toast, status, transkrip, jawaban), teks tetap ada di Idle Presence penuh, dan indikator jujur hanya berupa keadaan visual orb', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleMatch, 'expected <style> block in idle_present.html');
  const css = styleMatch[1];

  // 1) CSS must forcefully hide all text overlays (#siriOrbToast, #idleVoiceIndicator, .toast-banner) when in orb mode (body.siri-dock-active)
  assert.match(css, /body\.siri-dock-active\s+\.siri-orb-toast[\s\S]*?display\s*:\s*none\s*!important/i,
    'orb mode must hide .siri-orb-toast completely via display: none !important');
  assert.match(css, /body\.siri-dock-active\s+\.idle-voice-indicator[\s\S]*?display\s*:\s*none\s*!important/i,
    'orb mode must hide .idle-voice-indicator text pill completely via display: none !important');
  assert.match(css, /body\.siri-dock-active\s+\.toast-banner[\s\S]*?display\s*:\s*none\s*!important/i,
    'orb mode must hide .toast-banner completely via display: none !important');

  // 2) showOrbVoiceToast must NOT populate or show #siriOrbToast text in STANDBY_ORB mode
  const toastFnMatch = html.match(/function\s+showOrbVoiceToast\s*\([\s\S]*?\n    \}/);
  assert.ok(toastFnMatch, 'showOrbVoiceToast function must exist');
  const fakeToastEl = {
    textContent: 'residual',
    classes: new Set(['visible']),
    classList: {
      add(c) { fakeToastEl.classes.add(c); },
      remove(c) { fakeToastEl.classes.delete(c); },
    },
  };
  const toastSandbox = {
    uiSurfaceMode: 'STANDBY_ORB',
    orbToastTimer: null,
    clearTimeout,
    setTimeout,
    document: {
      body: { classList: { contains: (c) => c === 'siri-dock-active' } },
      getElementById: (id) => (id === 'siriOrbToast' ? fakeToastEl : null),
    },
  };
  vm.createContext(toastSandbox);
  vm.runInContext(toastFnMatch[0], toastSandbox);
  toastSandbox.showOrbVoiceToast('Jawaban teks tidak boleh muncul di mode orb', 7500);
  assert.equal(fakeToastEl.textContent, '', 'showOrbVoiceToast must keep #siriOrbToast empty in orb mode');
  assert.equal(fakeToastEl.classes.has('visible'), false, 'showOrbVoiceToast must never add .visible in orb mode');

  // 3) setWakeVoiceIndicator must keep #idleVoiceIndicatorText empty while updating visual state on #siriOrbDock AND keeping #dashboardVoiceIndicatorText populated for full Idle Presence
  const setIndMatch = html.match(/function\s+setWakeVoiceIndicator\s*\([\s\S]*?\n    \}/);
  const mapReasonMatch = html.match(/function\s+mapWakeUnavailableReason\s*\([\s\S]*?\n    \}/);
  assert.ok(setIndMatch && mapReasonMatch, 'setWakeVoiceIndicator and mapWakeUnavailableReason must exist');

  const idleEl = { dataset: {} };
  const idleTxt = { textContent: 'harus kosong' };
  const dashEl = { dataset: {} };
  const dashTxt = { textContent: '' };
  const orbDockEl = { dataset: {} };
  const indSandbox = {
    uiSurfaceMode: 'STANDBY_ORB',
    voiceEnabledConfig: true,
    lastWakeUnavailableCode: null,
    wakeVadState: { closed: false },
    Date,
    window: {},
    document: {
      body: { dataset: {} },
      getElementById(id) {
        if (id === 'idleVoiceIndicator') return idleEl;
        if (id === 'idleVoiceIndicatorText') return idleTxt;
        if (id === 'dashboardVoiceIndicator') return dashEl;
        if (id === 'dashboardVoiceIndicatorText') return dashTxt;
        if (id === 'siriOrbDock') return orbDockEl;
        return null;
      },
    },
  };
  vm.createContext(indSandbox);
  vm.runInContext(mapReasonMatch[0] + '\n' + setIndMatch[0], indSandbox);

  for (const [st, code] of [['wake-listening', null], ['recording', null], ['processing', null], ['unavailable', 'VOICE_DISABLED']]) {
    indSandbox.setWakeVoiceIndicator(st, '', code);
    assert.equal(idleTxt.textContent, '', `#idleVoiceIndicatorText must remain completely empty in state "${st}"`);
    assert.equal(orbDockEl.dataset.voiceState, st, `#siriOrbDock must carry honest visual state "${st}"`);
    assert.ok(dashTxt.textContent.length > 0, `#dashboardVoiceIndicatorText in full Idle Presence must still display status for "${st}"`);
  }

  // 4) sendCanonicalConversation must NOT push displayAns to showOrbVoiceToast in STANDBY_ORB, while still writing #aiStreamText for full Idle Presence
  const sendConvMatch = html.match(/async\s+function\s+sendCanonicalConversation\s*\([\s\S]*?\n    \}/);
  assert.ok(sendConvMatch, 'sendCanonicalConversation must exist');
  assert.ok(!/uiSurfaceMode\s*===\s*'STANDBY_ORB'\s*&&\s*displayAns[\s\S]{0,160}showOrbVoiceToast/.test(sendConvMatch[0]),
    'sendCanonicalConversation must not display answer toast in STANDBY_ORB mode');
  assert.ok(sendConvMatch[0].includes("document.getElementById('aiStreamText').textContent = capsuleDisplayText(answer)"),
    'sendCanonicalConversation must still populate #aiStreamText for full Idle Presence');
});

test('VOICE2 Bagian 2: Orb idle bergerak dan berskala mengikuti level audio nyata (mikrofon & keluaran TTS), tanpa simulasi gelombang sinus, dan kembali tenang ke standby saat hening', () => {
  const html = fs.readFileSync(htmlPath, 'utf8');

  // 1) renderSiriGlLoop must NOT contain hardcoded sine-wave speech simulation
  const loopMatch = html.match(/function\s+renderSiriGlLoop\s*\(\)\s*\{[\s\S]*?\n    \}/);
  assert.ok(loopMatch, 'renderSiriGlLoop must exist');
  const loopSrc = loopMatch[0];
  assert.ok(!/Math\.sin\(\s*now\s*\*\s*1\.9\s*\)/.test(loopSrc),
    'renderSiriGlLoop must not simulate speech bands with Math.sin(now * 1.9)');
  assert.ok(!/targetSiriSpectrumAmp\s*=\s*0\.78/.test(loopSrc),
    'renderSiriGlLoop must not force constant 0.78 amplitude during damarIsSpeaking/EXECUTING');

  // 2) Execute renderSiriGlLoop across 4 real states:
  //    (a) EXECUTING / waiting for LLM with 0 audio -> calm standby (amp ~ 0, scale ~ 1.0)
  //    (b) User speaking into mic -> amp, bands, swirl speed & orb scale rise with real mic level
  //    (c) User silent while recording -> orb returns smoothly back to calm standby (amp < 0.01, scale ~ 1.0)
  //    (d) Damar speaking via TTS -> amp, bands, swirl speed & orb scale follow real TTS AnalyserNode output, then settle on silence
  let nowClock = 1000;
  const uniforms = {};
  const canvasStyleProps = new Map();
  const fakeSiriCanvas = {
    width: 200,
    height: 200,
    style: {
      setProperty(k, v) { canvasStyleProps.set(k, v); },
      getPropertyValue(k) { return canvasStyleProps.get(k) || ''; },
    },
  };
  const fakeOrbDock = { dataset: { voiceState: 'wake-listening' }, style: { setProperty() {} } };
  const fakeGl = {
    COLOR_BUFFER_BIT: 1,
    TRIANGLES: 4,
    viewport() {},
    clearColor() {},
    clear() {},
    uniform1f(loc, v) { uniforms[loc] = v; },
    uniform4f(loc, x, y, z, w) { uniforms[loc] = [x, y, z, w]; },
    drawArrays() {},
  };

  const sandbox = {
    Math, Number, Array, Object, Boolean,
    performance: { now: () => nowClock },
    uiSurfaceMode: 'STANDBY_ORB',
    siriGl: fakeGl,
    siriProg: {},
    siriCanvas: fakeSiriCanvas,
    sTimeLoc: 'u_t',
    sSpecPhaseLoc: 'u_specPhase',
    sVoiceLoc: 'u_v',
    sBandsLoc: 'u_bands',
    sStateLoc: 'u_state',
    siriTime: 0,
    lastSiriFrameMs: 0,
    sBands: [0, 0, 0, 0],
    siriSpectrumAmp: 0,
    targetSiriSpectrumAmp: 0,
    siriSpecPhase: 0,
    siriVoiceScale: 1,
    damarIsSpeaking: false,
    damarState: 'EXECUTING', // Thinking before audio starts!
    liveMicActive: false,
    window: {
      __DAMAR_MIC_INPUT_LEVEL__: { active: false, amp: 0, bands: [0, 0, 0, 0], at: 0 },
      __DAMAR_VOICE_OUTPUT_LEVEL__: { active: false, amp: 0, bands: [0, 0, 0, 0], at: 0 },
    },
    document: {
      body: { dataset: { wakeVoiceState: 'wake-listening' } },
      getElementById: (id) => (id === 'siriOrbDock' ? fakeOrbDock : id === 'siriGlCanvas' ? fakeSiriCanvas : null),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(loopSrc, sandbox);

  const stepFrames = (n) => {
    for (let i = 0; i < n; i++) {
      nowClock += 16.67;
      sandbox.renderSiriGlLoop();
    }
  };

  // (a) Thinking (damarState='EXECUTING') with NO audio playing -> must remain calm standby, NOT fake-animating!
  const t0 = sandbox.siriTime;
  stepFrames(30); // ~0.5s
  const standbyDt = sandbox.siriTime - t0;
  assert.ok(uniforms.u_v < 0.01, `expected u_v < 0.01 when silent during EXECUTING, got ${uniforms.u_v}`);
  assert.ok(Math.abs(Number(canvasStyleProps.get('--siri-voice-scale') || '1') - 1) < 0.005,
    'expected orb scale ~1.0 when silent');

  // (b) User speaking on microphone (liveMicActive = true, real mic level = 0.72)
  sandbox.damarState = 'LISTENING';
  sandbox.liveMicActive = true;
  sandbox.window.__DAMAR_MIC_INPUT_LEVEL__ = { active: true, amp: 0.72, bands: [0.68, 0.54, 0.41, 0.25], at: nowClock };
  const tMic0 = sandbox.siriTime;
  stepFrames(30); // ~0.5s
  const micDt = sandbox.siriTime - tMic0;
  const micScale = Number(canvasStyleProps.get('--siri-voice-scale') || '1');
  assert.ok(uniforms.u_v > 0.55, `expected u_v to track real mic level (>0.55), got ${uniforms.u_v}`);
  assert.ok(micScale > 1.10, `expected orb scale to expand (>1.10) with real mic level, got ${micScale}`);
  assert.ok(micDt > standbyDt * 1.6, `expected orb swirl velocity (${micDt}) to accelerate above standby (${standbyDt}) during user speech`);

  // (c) User pauses / silent while recording -> must return to calm standby (no stuck 0.22 floor!)
  sandbox.window.__DAMAR_MIC_INPUT_LEVEL__ = { active: true, amp: 0.0, bands: [0, 0, 0, 0], at: nowClock };
  stepFrames(45);
  const quietMicScale = Number(canvasStyleProps.get('--siri-voice-scale') || '1');
  assert.ok(uniforms.u_v < 0.015, `expected u_v to settle back to <0.015 during mic silence, got ${uniforms.u_v}`);
  assert.ok(Math.abs(quietMicScale - 1) < 0.01, `expected orb scale to return to ~1.0 during mic silence, got ${quietMicScale}`);

  // (d) Damar answering via TTS output -> follows real output level & bands, then returns to calm standby when TTS finishes
  sandbox.liveMicActive = false;
  sandbox.window.__DAMAR_MIC_INPUT_LEVEL__ = { active: false, amp: 0, bands: [0, 0, 0, 0], at: nowClock };
  sandbox.damarIsSpeaking = true;
  sandbox.window.__DAMAR_VOICE_OUTPUT_LEVEL__ = { active: true, amp: 0.80, bands: [0.75, 0.62, 0.48, 0.30], at: nowClock };
  const tTts0 = sandbox.siriTime;
  stepFrames(30);
  const ttsDt = sandbox.siriTime - tTts0;
  const ttsScale = Number(canvasStyleProps.get('--siri-voice-scale') || '1');
  assert.ok(uniforms.u_v > 0.60, `expected u_v to track real TTS output level (>0.60), got ${uniforms.u_v}`);
  assert.ok(ttsScale > 1.10, `expected orb scale to expand (>1.10) with real TTS output, got ${ttsScale}`);
  assert.ok(ttsDt > standbyDt * 1.6, `expected orb swirl velocity (${ttsDt}) to accelerate during Damar speech`);

  // Silence after TTS ends -> back to calm standby
  sandbox.damarIsSpeaking = false;
  sandbox.window.__DAMAR_VOICE_OUTPUT_LEVEL__ = { active: false, amp: 0, bands: [0, 0, 0, 0], at: nowClock };
  stepFrames(45);
  const postTtsScale = Number(canvasStyleProps.get('--siri-voice-scale') || '1');
  assert.ok(uniforms.u_v < 0.015, `expected u_v < 0.015 after TTS ends, got ${uniforms.u_v}`);
  assert.ok(Math.abs(postTtsScale - 1) < 0.01, `expected orb scale ~1.0 after TTS ends, got ${postTtsScale}`);
});

test('VOICE2 Bagian 3a: Endpointer responsif terhadap akhir ucapan tanpa tersangkut derau latar pasca-ucapan, serta trimSpeechPcm memangkas ruang hening berlebih', () => {
  // 1) Default interactive endpointer finishes promptly (~500-600ms) after speech ends and does NOT hang when ambient hum sits slightly above base threshold after loud speech
  const ep = capture.createEndpointer();
  assert.equal(ep.push(0.002, 120), null); // initial quiet floor
  assert.equal(ep.push(0.16, 150), null);  // user speaking loudly
  assert.equal(ep.push(0.18, 150), null);  // user speaking loudly (heard = true)
  assert.equal(ep.heard, true);

  // Post-speech room/fan hum at 0.011 (which used to exceed threshold=0.0075 & 3*floor=0.006 and hang for 8-15s!)
  let endedAtMs = null;
  for (let ms = 100; ms <= 800; ms += 100) {
    const v = ep.push(0.011, 100);
    if (v === 'end') { endedAtMs = ms; break; }
  }
  assert.ok(endedAtMs !== null && endedAtMs <= 650, `expected endpointer to finish within <=650ms after loud speech ends despite 0.011 ambient tail, got ${endedAtMs}ms`);

  // 2) trimSpeechPcm trims long leading & trailing silence while preserving speech + natural margins
  assert.equal(typeof capture.trimSpeechPcm, 'function', 'trimSpeechPcm must be exported by presence-voice-capture.js');
  const sr = 16000;
  // 1.5s silence + 1.0s speech + 1.2s silence = 3.7s total -> should trim down to ~1.35-1.55s!
  const raw = new Float32Array(Math.round(sr * 3.7));
  for (let i = 0; i < raw.length; i++) raw[i] = 0.001 * Math.sin(i * 0.1);
  const sStart = Math.round(sr * 1.5), sEnd = Math.round(sr * 2.5);
  for (let i = sStart; i < sEnd; i++) raw[i] = 0.22 * Math.sin((2 * Math.PI * 300 * i) / sr);
  const trimmed = capture.trimSpeechPcm(raw, sr);
  const trimmedMs = Math.round((trimmed.length / sr) * 1000);
  assert.ok(trimmedMs >= 1150 && trimmedMs <= 1650, `expected trimmed speech duration ~1150..1650ms, got ${trimmedMs}ms`);
});

test('VOICE2 Bagian 3b: Pipeline TTS mengalir memotong Chunk 0 pendek (steps=3), mendukung streaming kalimat awal pendek, dan STT hangat melayani seluruh transkripsi dengan audio_ctx dinamis', () => {
  const adapterSrc = fs.readFileSync(adapterPath, 'utf8');
  const voiceSttSrc = fs.readFileSync(voiceSttPath, 'utf8');
  const mainSrc = fs.readFileSync(mainPath, 'utf8');
  const html = fs.readFileSync(htmlPath, 'utf8');

  // 1) Extract and run real splitFinalChunks & takeReadyStreamingSlices from presence-adapter.js
  const splitMatch = adapterSrc.match(/function\s+splitFinalChunks\s*\([\s\S]*?\n  \}/);
  const streamMatch = adapterSrc.match(/function\s+takeReadyStreamingSlices\s*\([\s\S]*?\n  \}/);
  assert.ok(splitMatch && streamMatch, 'expected splitFinalChunks and takeReadyStreamingSlices in presence-adapter.js');

  const ttsSandbox = { String, Array, Number, Math, RegExp };
  vm.createContext(ttsSandbox);
  vm.runInContext(`${splitMatch[0]}\n${streamMatch[0]}`, ttsSandbox);

  // Sample A: 2-sentence natural reply ("Siap Bos! Hari ini hari Selasa...") -> Chunk 0 must be "Siap Bos!" (short!) instead of 89-char single chunk
  const chunksA = ttsSandbox.splitFinalChunks('Siap Bos! Hari ini hari Selasa, dan seluruh layanan lokal berjalan lancar di perangkatmu.', false);
  assert.ok(chunksA.length >= 2, `expected multi-chunk split for fast first audio, got ${JSON.stringify(chunksA)}`);
  assert.ok(chunksA[0].length <= 42, `expected Chunk 0 <= 42 chars for sub-second synthesis, got ${chunksA[0].length}: "${chunksA[0]}"`);

  // Sample B: Diagnostic/colon message ("Sebab: NO_UPSTREAM_AVAILABLE Rincian lengkap ada di Control, menu Diagnostik.") -> Chunk 0 must NOT merge all 77 chars
  const chunksB = ttsSandbox.splitFinalChunks('Sebab: NO_UPSTREAM_AVAILABLE Rincian lengkap ada di Control, menu Diagnostik.', false);
  assert.ok(chunksB.length >= 2, `expected diagnostic notice to split into >=2 chunks, got ${JSON.stringify(chunksB)}`);
  assert.ok(chunksB[0].length <= 45, `expected diagnostic Chunk 0 <= 45 chars, got ${chunksB[0].length}: "${chunksB[0]}"`);

  // Sample C: Streaming delta with short opening sentence + lowercase after colon
  const s1 = ttsSandbox.takeReadyStreamingSlices('Siap Bos! Aku cek dulu: semua layanan aman dan berjalan lancar.', 0, false);
  assert.ok(s1.slices.length >= 1, `expected streaming slicer to emit short opening sentence immediately, got ${JSON.stringify(s1)}`);
  assert.equal(s1.slices[0], 'Siap Bos!');

  // 2) Chunk 0 must default to steps=3 even when chunks.length === 1
  assert.ok(!/chunks\.length\s*>\s*1\s*&&\s*i\s*===\s*0\s*\?\s*3\s*:\s*5/.test(adapterSrc),
    'single-chunk replies must also use fast steps=3 on Chunk 0 instead of falling back to steps=5');

  // 3) Warm whisper-server in voice-stt.cjs must pass dynamic audio_ctx & greedy flash-attn flags
  assert.ok(voiceSttSrc.includes("'audio_ctx'"), 'voice-stt.cjs must send dynamic audio_ctx to warm whisper-server');
  assert.ok(voiceSttSrc.includes("'-fa'"), 'voice-stt.cjs must enable flash attention (-fa) on warm whisper-server');

  // 4) main.cjs must use warm local STT for ALL transcriptions when Core is pre-restart (!coreHasModernVoiceStatus), not only prompt-bearing wake checks
  const ipcTranscribeMatch = mainSrc.match(/ipcMain\.handle\('damar-voice-transcribe'[\s\S]*?\n\}\);/);
  assert.ok(ipcTranscribeMatch, 'expected damar-voice-transcribe handler in main.cjs');
  assert.ok(!/!coreHasModernVoiceStatus\s*&&\s*config\.voiceEnabled\s*&&\s*typeof\s+request\?\.prompt/.test(ipcTranscribeMatch[0]),
    'main.cjs must not restrict warm local STT fallback only to requests with request.prompt');

  // 5) sendCanonicalConversation in idle_present.html must not block voice TTS start behind canonicalAdapter.history() when answer is already in result
  const sendConvMatch = html.match(/async\s+function\s+sendCanonicalConversation\s*\([\s\S]*?\n    \}/);
  assert.ok(sendConvMatch);
  const idxHistory = sendConvMatch[0].indexOf('canonicalAdapter.history(');
  const idxSpeak = sendConvMatch[0].indexOf('speakWithOrbReactivity(');
  assert.ok(idxHistory === -1 || idxSpeak < idxHistory || /if\s*\(\s*!answer/.test(sendConvMatch[0]),
    'voice synthesis in sendCanonicalConversation must not wait unconditionally on canonicalAdapter.history IPC roundtrip');
});
