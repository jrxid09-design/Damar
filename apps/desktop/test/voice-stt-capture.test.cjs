'use strict';
// Unit tests for OE-19 local STT pipeline, OE-14 TTS/STT trace logging,
// Presence voice capture helpers, host-policy mic gate, and Core bridge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { createVoiceStt, parseWav, logTts } = require('../src/core-host/voice-stt.cjs');
const capture = require('../src/presence/renderer/presence-voice-capture.js');
const hostPolicy = require('../src/presence/host-policy.cjs');
const rendererFiles = require('../src/presence/renderer-files.cjs');
const { createCorePresence } = require('../src/presence/core-presence.cjs');

function makeToneWav(durationMs = 600, sampleRate = 16000) {
  const n = Math.round((sampleRate * durationMs) / 1000);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) samples[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  const wav = capture.encodeWav(samples, sampleRate);
  return { wav: Buffer.from(wav), wavBase64: capture.bytesToBase64(wav) };
}

test('presence-voice-capture: downsample and encodeWav roundtrip through parseWav', () => {
  const src = new Float32Array(48000);
  src.fill(0.5);
  const down = capture.downsample(src, 48000, 16000);
  assert.equal(down.length, 16000);
  assert.ok(Math.abs(down[100] - 0.5) < 0.001);
  assert.throws(() => capture.downsample(src, 8000, 16000), /VOICE_RATE_UNSUPPORTED/);

  const { wav } = makeToneWav(500, 16000);
  const info = parseWav(wav);
  assert.equal(info.format, 1);
  assert.equal(info.channels, 1);
  assert.equal(info.sampleRate, 16000);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.durationMs, 500);
});

test('presence-voice-capture: endpointer detects speech-then-silence and no-speech timeout', () => {
  const ep1 = capture.createEndpointer({ silenceMs: 400, noSpeechMs: 1000, minSpeechMs: 200, threshold: 0.02 });
  assert.equal(ep1.push(0.001, 200), null);
  assert.equal(ep1.push(0.08, 150), null);
  assert.equal(ep1.push(0.08, 150), null);
  assert.equal(ep1.heard, true);
  assert.equal(ep1.push(0.002, 200), null);
  assert.equal(ep1.push(0.002, 200), 'end');

  const ep2 = capture.createEndpointer({ silenceMs: 400, noSpeechMs: 600, minSpeechMs: 200, threshold: 0.02 });
  assert.equal(ep2.push(0.001, 300), null);
  assert.equal(ep2.push(0.001, 300), 'no-speech');
});

test('voice-stt: validates audio, reports missing engine/model honestly, and logs without leaking transcript', async () => {
  const logs = [];
  const log = (kind, fields) => logs.push({ kind, fields });
  const fakeEngines = {
    whisperBin: () => 'C:/fake/whisper-cli.exe',
    resolveWhisperModel: m => (m === 'base' ? 'C:/fake/ggml-base.bin' : null),
    transcribeWav: async () => ({ text: 'rahasia ucapan owner', ms: 142 }),
  };
  const stt = createVoiceStt({ engines: fakeEngines, log });
  assert.deepEqual(stt.status(), { engine: 'whisper.cpp', ready: true, bin: true, model: 'base' });

  await assert.rejects(() => stt.transcribe({ wavBase64: '!!!invalid!!!' }), { code: 'VOICE_AUDIO_INVALID', status: 400 });
  const tooShort = makeToneWav(100);
  await assert.rejects(() => stt.transcribe({ wavBase64: tooShort.wavBase64 }), { code: 'VOICE_AUDIO_TOO_SHORT', status: 400 });

  const okAudio = makeToneWav(600);
  const res = await stt.transcribe({ wavBase64: okAudio.wavBase64, language: 'id' });
  assert.equal(res.text, 'rahasia ucapan owner');
  assert.equal(res.engine, 'whisper.cpp');
  assert.equal(res.model, 'base');
  assert.equal(res.audioMs, 600);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].kind, 'STT');
  assert.equal(logs[0].fields.ok, true);
  assert.equal(logs[0].fields.chars, 'rahasia ucapan owner'.length);
  assert.equal(JSON.stringify(logs[0]).includes('rahasia'), false, 'transcript text must never be logged');

  const noBin = createVoiceStt({
    engines: { whisperBin: () => null, resolveWhisperModel: () => 'm', transcribeWav: async () => ({ text: '' }) },
    log,
  });
  assert.equal(noBin.status().ready, false);
  await assert.rejects(() => noBin.transcribe({ wavBase64: okAudio.wavBase64 }), { code: 'VOICE_STT_ENGINE_MISSING', status: 503 });
});

test('voice-stt logTts: emits structured trace for Supertonic preset and error cases', () => {
  const events = [];
  const log = (kind, fields) => events.push({ kind, fields });
  const { wav } = makeToneWav(400, 44100);
  logTts({ requested: 'supertonic-M3', out: { audio: wav, voice: 'supertonic-M3', ms: 310, fxMs: 0 }, text: 'Halo Damar', totalMs: 315 }, log);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'TTS');
  assert.equal(events[0].fields.ok, true);
  assert.equal(events[0].fields.engine, 'supertonic-3');
  assert.equal(events[0].fields.requested, 'supertonic-M3');
  assert.equal(events[0].fields.voice, 'supertonic-M3');
  assert.equal(events[0].fields.sampleRate, 44100);
  assert.equal(events[0].fields.wavBytes, wav.length);
  assert.equal(events[0].fields.wavSha256.length, 16);

  logTts({ requested: 'supertonic-M1', error: 'SUPERTONIC_DOWN' }, log);
  assert.equal(events[1].fields.ok, false);
  assert.equal(events[1].fields.error, 'SUPERTONIC_DOWN');
});

test('host-policy and renderer-files: allowlist voice IPC, mic gate, and serve presence-voice-capture.js', () => {
  assert.ok(hostPolicy.CHANNELS.invoke.includes('damar-voice-transcribe'));
  assert.ok(hostPolicy.CHANNELS.invoke.includes('damar-voice-synthesize'));
  assert.equal(hostPolicy.micAllowed({ voiceEnabled: false, ownWindow: true, permission: 'media', mediaTypes: ['audio'] }), false);
  assert.equal(hostPolicy.micAllowed({ voiceEnabled: true, ownWindow: true, permission: 'media', mediaTypes: ['audio'] }), true);
  assert.equal(hostPolicy.micAllowed({ voiceEnabled: true, ownWindow: true, permission: 'media', mediaTypes: ['video'] }), false);

  const asset = rendererFiles.resolve('damar-presence://app/presence-voice-capture.js');
  assert.equal(asset.status, 200);
  const entry = rendererFiles.resolve('damar-presence://app/idle_present');
  assert.equal(entry.status, 200);
  assert.ok(Buffer.from(entry.body).toString('utf8').includes('/presence-voice-capture.js'));
});

test('core-presence transcribeVoice: sends Owner bearer token to /api/r9/voice/transcribe', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-presence-stt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ address: 'http://127.0.0.1:29623' }));
  fs.writeFileSync(path.join(dir, 'credentials.json'), JSON.stringify({ owner: 'owner-secret-token' }));

  const seen = [];
  const client = createCorePresence({
    sessionDirectory: dir,
    endpoint: 'http://127.0.0.1:29623',
    transport: async (url, opts) => {
      seen.push({ url, method: opts.method, auth: opts.headers.authorization, body: JSON.parse(opts.body) });
      return new Response(JSON.stringify({
        success: true,
        data: { text: 'cek cuaca jakarta', engine: 'whisper.cpp', model: 'base', language: 'id', audioMs: 600, sttMs: 120, totalMs: 130 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });

  const bad = await client.transcribeVoice({ wavBase64: 'not*base64' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'VOICE_AUDIO_INVALID');
  assert.equal(seen.length, 0);

  const { wavBase64 } = makeToneWav(600);
  const ok = await client.transcribeVoice({ wavBase64, language: 'id' });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.text, 'cek cuaca jakarta');
  assert.equal(ok.data.engine, 'whisper.cpp');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'http://127.0.0.1:29623/api/r9/voice/transcribe');
  assert.equal(seen[0].auth, 'Bearer owner-secret-token');
  assert.equal(seen[0].body.language, 'id');
});
