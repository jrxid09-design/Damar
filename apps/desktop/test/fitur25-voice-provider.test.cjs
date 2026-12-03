'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createVoiceRouter } = require('../src/core-host/voice-provider.cjs');
const { createCoreSettings } = require('../src/core-host/core-settings.cjs');

function makeFakeWav() {
  const buf = Buffer.alloc(44 + 3200);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + 3200, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(3200, 40);
  return buf;
}

function makeFakeRegistry(providers = []) {
  return {
    list: () => ({ active: providers[0]?.id || null, providers }),
    target: (id) => {
      const p = providers.find(x => x.id === id);
      return p ? { id: p.id, baseUrl: p.baseUrl, apiKey: p.apiKey || 'sk-test-voice' } : null;
    },
  };
}

test('WS3: mode selection (local, provider, auto) and automatic fallback to local', async () => {
  const fakeWav = makeFakeWav();
  let localTtsCalls = 0;
  let localSttCalls = 0;
  const localTts = {
    async synthesize(text) {
      localTtsCalls++;
      return { wavBase64: fakeWav.toString('base64'), voice: 'supertonic-M2', synthMs: 10, text };
    },
  };
  const localStt = {
    status: () => ({ engine: 'whisper.cpp', ready: true, bin: true, model: 'base' }),
    async transcribe() {
      localSttCalls++;
      return { text: 'halo dari whisper lokal', engine: 'whisper.cpp', model: 'base' };
    },
  };

  const requests = [];
  let failProvider = false;
  const fakeFetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
    if (failProvider) return { ok: false, status: 500, text: async () => 'upstream error' };
    if (String(url).endsWith('/audio/speech')) {
      return { ok: true, status: 200, arrayBuffer: async () => fakeWav.buffer.slice(fakeWav.byteOffset, fakeWav.byteOffset + fakeWav.byteLength) };
    }
    if (String(url).endsWith('/audio/transcriptions')) {
      return { ok: true, status: 200, json: async () => ({ text: 'halo dari provider stt' }) };
    }
    return { ok: false, status: 404, text: async () => 'not found' };
  };

  const cfg = { mode: 'local', providerId: 'openai', providerTtsModel: 'tts-1', providerTtsVoice: 'nova', providerSttModel: 'whisper-1' };
  const registry = makeFakeRegistry([{ id: 'openai', kind: 'live', virtual: false, configured: true, baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-voice-test' }]);
  const router = createVoiceRouter({ localTts, localStt, registry, getSettings: () => cfg, fetchImpl: fakeFetch });

  // 1. Local mode -> uses local Supertonic & Whisper, zero provider requests
  const t1 = await router.tts.synthesize('Tes lokal');
  assert.equal(t1.source, 'local');
  assert.equal(t1.voice, 'supertonic-M2');
  assert.equal(localTtsCalls, 1);
  assert.equal(requests.length, 0);

  // 2. Provider mode -> calls /audio/speech and /audio/transcriptions with verified format
  cfg.mode = 'provider';
  const t2 = await router.tts.synthesize('Tes provider');
  assert.equal(t2.source, 'provider');
  assert.equal(t2.engine, 'provider:openai');
  assert.equal(requests[0].url, 'https://api.openai.com/v1/audio/speech');
  assert.equal(requests[0].headers.authorization, 'Bearer sk-voice-test');
  const sentBody = JSON.parse(requests[0].body);
  assert.equal(sentBody.model, 'tts-1');
  assert.equal(sentBody.voice, 'nova');
  assert.equal(sentBody.input, 'Tes provider');
  assert.equal(sentBody.response_format, 'wav');

  const s2 = await router.stt.transcribe({ wavBase64: fakeWav.toString('base64'), language: 'id' });
  assert.equal(s2.source, 'provider');
  assert.equal(s2.text, 'halo dari provider stt');
  assert.equal(requests[1].url, 'https://api.openai.com/v1/audio/transcriptions');

  // 3. Auto mode with failing provider -> seamless fallback to local Supertonic & Whisper
  cfg.mode = 'auto';
  failProvider = true;
  const t3 = await router.tts.synthesize('Tes fallback');
  assert.equal(t3.source, 'local');
  assert.equal(t3.mode, 'auto');
  assert.equal(t3.fallbackFrom, 'provider');
  assert.equal(localTtsCalls, 2);

  const s3 = await router.stt.transcribe({ wavBase64: fakeWav.toString('base64'), language: 'id' });
  assert.equal(s3.source, 'local');
  assert.equal(s3.mode, 'auto');
  assert.equal(s3.fallbackFrom, 'provider');
  assert.equal(s3.text, 'halo dari whisper lokal');
  assert.equal(localSttCalls, 1);
});

test('WS3: core-settings validates voice mode & provider fields while preserving Supertonic presets', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws3-set-'));
  const settings = createCoreSettings({ file: path.join(tmp, 'core-settings.json') });
  assert.equal(settings.voice().voice.mode, 'local');
  assert.equal(settings.voice().voice.preset, 'supertonic-M2');

  settings.update({
    voice: {
      mode: 'auto',
      providerId: 'openai',
      providerTtsModel: 'gpt-4o-mini-tts',
      providerTtsVoice: 'coral',
      providerSttModel: 'whisper-1',
      preset: 'supertonic-M3',
    },
  });
  const v = settings.voice().voice;
  assert.equal(v.mode, 'auto');
  assert.equal(v.providerId, 'openai');
  assert.equal(v.providerTtsModel, 'gpt-4o-mini-tts');
  assert.equal(v.providerTtsVoice, 'coral');
  assert.equal(v.preset, 'supertonic-M3');

  assert.throws(() => settings.update({ voice: { mode: 'invalid-mode' } }));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('WS3 / Temuan 12: Standby Orb wake-word uses VAD + Core transcribeVoice instead of Chromium SpeechRecognition', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
  assert.ok(html.includes('encodeWakePcm16WavBase64'), 'expected VAD WAV encoder');
  assert.ok(html.includes('stopWakeWordRecognition'), 'expected clean stopWakeWordRecognition');
  assert.ok(!html.includes('webkitSpeechRecognition'), 'legacy Chromium webkitSpeechRecognition must be removed from wake-word');
});
