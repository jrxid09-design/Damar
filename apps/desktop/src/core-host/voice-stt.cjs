'use strict';
// Local speech-to-text for Presence voice input (OE-19, BRIEF-VOICE) and voice trace logging (OE-14).
//
// Presence records the Owner's microphone in its own renderer (Chromium
// getUserMedia, gated by presence.voiceEnabled in host-policy.micAllowed),
// encodes 16 kHz mono PCM16 WAV and sends it over the allowlisted IPC bridge;
// the Presence main process forwards it with the Owner credential to
// POST /api/r9/voice/transcribe. This module validates the WAV and runs
// whisper.cpp transcription locally (preferring a resident warm whisper-server
// process with --no-context --suppress-nst for sub-second wake-word & command
// latency, with automatic fallback to engines.transcribeWav CLI). No network,
// no cloud STT.
//
// Every STT and TTS request writes one structured line to Core stdout
// (captured in %LOCALAPPDATA%\DAMAR\logs\core.log) so voice claims can be
// verified from logs: engine, model or preset, sizes, hash and timings. The
// transcript text itself is never logged (only its length).
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAX_WAV_BYTES = 6 * 1024 * 1024; // ~3 min of 16 kHz mono PCM16
const MIN_DURATION_MS = 250;
const MAX_DURATION_MS = 60000;
const LANGUAGES = Object.freeze(['id', 'en', 'auto']);
const MODEL_PREFERENCE = Object.freeze(['base', 'tiny']);

function voiceError(code, status = 400) { const e = new Error(code); e.code = code; e.status = status; return e; }

// Minimal RIFF/WAVE parser: PCM (format 1) only, walks chunks to find fmt and data.
function parseWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) throw voiceError('VOICE_WAV_INVALID');
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw voiceError('VOICE_WAV_INVALID');
  let off = 12, fmt = null, dataBytes = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4), size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ' && off + 8 + 16 <= buf.length) {
      fmt = { format: buf.readUInt16LE(off + 8), channels: buf.readUInt16LE(off + 10), sampleRate: buf.readUInt32LE(off + 12), bitsPerSample: buf.readUInt16LE(off + 22) };
    } else if (id === 'data') {
      dataBytes = Math.min(size, buf.length - off - 8);
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (!fmt || dataBytes == null) throw voiceError('VOICE_WAV_INVALID');
  if (fmt.format !== 1 || fmt.bitsPerSample !== 16 || fmt.channels < 1 || fmt.channels > 2 || fmt.sampleRate < 8000 || fmt.sampleRate > 48000) throw voiceError('VOICE_WAV_UNSUPPORTED');
  const durationMs = Math.round((dataBytes / (fmt.channels * 2)) / fmt.sampleRate * 1000);
  return { ...fmt, dataBytes, durationMs };
}

function voiceLog(kind, fields, write = line => process.stdout.write(line + '\n')) {
  try { write(`VOICE_${kind} ${JSON.stringify({ at: new Date().toISOString(), ...fields })}`); } catch {}
}

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function allocateFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function resolveServerBinFromCli(cliBin) {
  if (typeof cliBin !== 'string' || !cliBin) return null;
  const exe = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';
  const cand = path.join(path.dirname(cliBin), exe);
  try { return fs.existsSync(cand) && fs.statSync(cand).isFile() ? cand : null; } catch { return null; }
}

function cleanWhisperTranscript(raw) {
  return String(raw ?? '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function createVoiceStt({ engines, log = voiceLog, useWarmServer = process.env.DAMAR_CORE_TEST_FIXTURES !== '1' } = {}) {
  if (!engines || typeof engines.transcribeWav !== 'function') throw Error('VOICE_STT_ENGINE_REQUIRED');
  const pickModel = () => {
    for (const m of MODEL_PREFERENCE) { try { if (engines.resolveWhisperModel?.(m)) return m; } catch {} }
    return null;
  };

  let warmProc = null;
  let warmPort = 0;
  let warmReady = false;
  let warmModel = null;
  let warmStarting = null;
  let closed = false;
  let inferQueue = Promise.resolve();

  function stopWarmServer() {
    warmReady = false;
    warmPort = 0;
    warmStarting = null;
    if (warmProc) {
      const p = warmProc;
      warmProc = null;
      try { p.kill(); } catch {}
    }
  }

  async function ensureWarmServer(model) {
    if (!useWarmServer || closed) return null;
    let cliBin = null;
    try { cliBin = engines.whisperBin?.() || null; } catch {}
    const srvBin = resolveServerBinFromCli(cliBin);
    if (!srvBin) return null;
    let modelFile = null;
    try { modelFile = engines.resolveWhisperModel?.(model) || null; } catch {}
    if (!modelFile || !fs.existsSync(modelFile)) return null;

    if (warmProc && warmReady && warmPort > 0 && warmModel === model) return { port: warmPort };
    if (warmStarting) return warmStarting;

    stopWarmServer();
    warmStarting = (async () => {
      const port = await allocateFreeLoopbackPort();
      if (!port || closed) return null;
      // 4 P-core threads + Flash Attention + greedy decoding avoids E-core contention & redundant beam/temp fallback passes.
      const threads = String(Math.min(4, Math.max(2, os.cpus().length)));
      const child = spawn(srvBin, [
        '-m', modelFile,
        '--host', '127.0.0.1',
        '--port', String(port),
        '-t', threads,
        '-l', 'id',
        '-nc',
        '-sns',
        '-fa',
        '-bo', '1',
        '-bs', '1',
        '-nf',
        '-nt',
      ], { windowsHide: true, stdio: 'ignore' });
      warmProc = child;
      warmModel = model;
      child.on('exit', () => {
        if (warmProc === child) {
          warmProc = null;
          warmReady = false;
          warmPort = 0;
        }
      });
      child.on('error', () => {
        if (warmProc === child) {
          warmProc = null;
          warmReady = false;
          warmPort = 0;
        }
      });
      const deadline = Date.now() + 25000;
      while (!closed && warmProc === child) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1200) });
          if (res.status > 0) {
            warmPort = port;
            warmReady = true;
            return { port };
          }
        } catch {}
        if (Date.now() > deadline) {
          stopWarmServer();
          return null;
        }
        await new Promise(r => setTimeout(r, 120));
      }
      return null;
    })().finally(() => { warmStarting = null; });

    return warmStarting;
  }

  async function transcribeViaWarmServer(wavBuffer, { model, language, prompt, durationMs }) {
    const run = async () => {
      const srv = await ensureWarmServer(model);
      if (!srv || !srv.port) return null;
      // Scale Whisper encoder audio_ctx to actual utterance duration instead of fixed 30s (1500 frames) O(N^2) attention.
      const dynAudioCtx = Math.min(1500, Math.max(192, Math.ceil((((durationMs || 4000) / 20) + 64) / 64) * 64));
      const form = new FormData();
      form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'audio.wav');
      form.append('response_format', 'json');
      form.append('language', language);
      form.append('temperature', '0.0');
      form.append('temperature_inc', '0.0');
      form.append('audio_ctx', String(dynAudioCtx));
      if (prompt) form.append('prompt', prompt);
      const t0 = Date.now();
      const res = await fetch(`http://127.0.0.1:${srv.port}/inference`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) throw new Error(`WHISPER_SERVER_HTTP_${res.status}`);
      const data = await res.json().catch(() => null);
      return { text: cleanWhisperTranscript(data?.text), ms: Date.now() - t0 };
    };
    const p = inferQueue.then(run, run);
    inferQueue = p.catch(() => {});
    return p;
  }

  return {
    status() {
      let bin = null; try { bin = engines.whisperBin?.() || null; } catch {}
      return { engine: 'whisper.cpp', ready: Boolean(bin && pickModel()), bin: Boolean(bin), model: pickModel() };
    },
    async warm() {
      const m = pickModel();
      if (!m) return false;
      const s = await ensureWarmServer(m).catch(() => null);
      return Boolean(s && s.port);
    },
    close() {
      closed = true;
      stopWarmServer();
    },
    async transcribe(input = {}) {
      const t0 = Date.now();
      const b64 = typeof input.wavBase64 === 'string' ? input.wavBase64 : '';
      if (!b64 || b64.length > Math.ceil(MAX_WAV_BYTES / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw voiceError('VOICE_AUDIO_INVALID');
      const wav = Buffer.from(b64, 'base64');
      if (wav.length > MAX_WAV_BYTES) throw voiceError('VOICE_AUDIO_TOO_LARGE', 413);
      const info = parseWav(wav);
      if (info.durationMs < MIN_DURATION_MS) throw voiceError('VOICE_AUDIO_TOO_SHORT');
      if (info.durationMs > MAX_DURATION_MS) throw voiceError('VOICE_AUDIO_TOO_LONG', 413);
      const language = LANGUAGES.includes(input.language) ? input.language : 'id';
      const prompt = typeof input.prompt === 'string' && input.prompt.trim() ? input.prompt.trim().slice(0, 240) : undefined;
      let bin = null; try { bin = engines.whisperBin?.() || null; } catch {}
      if (!bin) { log('STT', { ok: false, error: 'VOICE_STT_ENGINE_MISSING' }); throw voiceError('VOICE_STT_ENGINE_MISSING', 503); }
      const model = pickModel();
      if (!model) { log('STT', { ok: false, error: 'VOICE_STT_MODEL_MISSING' }); throw voiceError('VOICE_STT_MODEL_MISSING', 503); }
      try {
        let out = null;
        if (useWarmServer && !closed) {
          try { out = await transcribeViaWarmServer(wav, { model, language, prompt, durationMs: info.durationMs }); } catch { stopWarmServer(); out = null; }
        }
        if (!out) {
          const cliOpts = { model, language, timeoutMs: 60000 };
          if (prompt) cliOpts.prompt = prompt;
          out = await engines.transcribeWav(wav, cliOpts);
        }
        const text = cleanWhisperTranscript(out?.text || '');
        const result = { text, engine: 'whisper.cpp', model, language, audioMs: info.durationMs, sampleRate: info.sampleRate, sttMs: out?.ms ?? null, totalMs: Date.now() - t0 };
        log('STT', { ok: true, engine: result.engine, model, language, audioMs: info.durationMs, sampleRate: info.sampleRate, wavBytes: wav.length, wavSha256: sha256(wav).slice(0, 16), sttMs: result.sttMs, totalMs: result.totalMs, chars: text.length });
        return result;
      } catch (e) {
        log('STT', { ok: false, engine: 'whisper.cpp', model, error: String(e?.message || e).slice(0, 160) });
        throw voiceError('VOICE_TRANSCRIBE_FAILED', 502);
      }
    },
  };
}

// BRIEF-VOICE3: Damar's spoken reply voice is strictly Supertonic M1..M5 (matching settings, default M2).
const DAMAR_M_PRESET_RE = /^(?:supertonic-)?(M[1-5])$/i;

function normalizeDamarM(raw) {
  if (typeof raw !== 'string') return null;
  const m = DAMAR_M_PRESET_RE.exec(raw.trim());
  return m ? ('supertonic-' + m[1].toUpperCase()) : null;
}

function resolveDamarSupertonicVoice(requestedVoice, configuredPreset, fallbackPreset = 'supertonic-M2') {
  return normalizeDamarM(requestedVoice)
    || normalizeDamarM(configuredPreset)
    || normalizeDamarM(fallbackPreset)
    || 'supertonic-M2';
}

function supertonicPresetShort(voice) {
  const m = DAMAR_M_PRESET_RE.exec(String(voice || '').trim());
  return m ? m[1].toUpperCase() : 'M2';
}

function formatSupertonicIdentity(voice) {
  return 'Supertonic ' + supertonicPresetShort(resolveDamarSupertonicVoice(voice));
}

// One trace line per TTS synthesis: preset requested vs preset produced, engine, identity ("Supertonic M1..M5"), turnId, WAV facts, and held-speech status on failure.
function logTts({ turnId = null, chunkIndex = null, surface = null, requested, out, text, totalMs, speechHeld = false, recoveryAttempted = false, recovered = false, traceOrigin = null, error }, log = voiceLog) {
  const cleanTurnId = typeof turnId === 'string' && turnId.trim() ? turnId.trim().slice(0, 80) : null;
  const cleanChunk = Number.isInteger(chunkIndex) && chunkIndex >= 0 ? chunkIndex : null;
  const cleanSurface = typeof surface === 'string' && surface.trim() ? surface.trim().slice(0, 32) : null;
  const effectiveVoice = resolveDamarSupertonicVoice(out?.voice || requested, requested);
  const preset = supertonicPresetShort(effectiveVoice);
  const synthesisSource = formatSupertonicIdentity(effectiveVoice);
  const meta = {
    ...(cleanTurnId ? { turnId: cleanTurnId } : {}),
    ...(cleanChunk !== null ? { chunkIndex: cleanChunk } : {}),
    ...(cleanSurface ? { surface: cleanSurface } : {}),
    ...(traceOrigin ? { traceOrigin } : {}),
  };
  if (error) {
    log('TTS', {
      ok: false,
      ...meta,
      engine: 'supertonic-3',
      synthesisSource,
      preset,
      requested,
      speechHeld: Boolean(speechHeld),
      ...(recoveryAttempted ? { recoveryAttempted: true } : {}),
      error: String(error).slice(0, 200),
    });
    return;
  }
  let sampleRate = null; try { sampleRate = parseWav(out.audio).sampleRate; } catch {}
  log('TTS', {
    ok: true,
    ...meta,
    engine: /^supertonic-/i.test(out.voice || '') ? 'supertonic-3' : 'piper',
    synthesisSource,
    preset,
    requested,
    voice: out.voice,
    ...(recovered ? { recovered: true } : {}),
    chars: String(text || '').length,
    wavBytes: out.audio?.length ?? null,
    wavSha256: out.audio ? sha256(out.audio).slice(0, 16) : null,
    sampleRate,
    synthMs: out.ms ?? null,
    fxMs: out.fxMs || 0,
    totalMs,
  });
}

module.exports = {
  createVoiceStt,
  parseWav,
  logTts,
  voiceLog,
  resolveDamarSupertonicVoice,
  supertonicPresetShort,
  formatSupertonicIdentity,
  MAX_WAV_BYTES,
  MIN_DURATION_MS,
  MAX_DURATION_MS,
};
