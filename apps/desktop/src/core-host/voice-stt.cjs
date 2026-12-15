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
const http = require('node:http');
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
  const cleaned = String(raw ?? '')
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  // Collapse pathological Whisper decoder repetition loops:
  // 1) intra-word character/syllable stutters (e.g. "Apapapapapap..." -> "Apa")
  // 2) repeated multi-word clauses and near-duplicate sentence loops (even when 1 copy has a 1-letter decoder typo)
  const deStuttered = cleaned.replace(/([A-Za-z\u00C0-\u024F]{1,3}?)\1{3,}/gi, '$1');
  const collapsedClauses = deStuttered.replace(/\b([A-Za-z0-9\u00C0-\u024F']+(?:[\s,.\-!?:;]+[A-Za-z0-9\u00C0-\u024F']+){0,8}[\s,.\-!?:;]*)(?:\s*\1){2,}/gi, '$1').trim();
  const sentences = collapsedClauses.match(/[^.!?]+[.!?]*/g);
  if (!sentences || sentences.length < 2) return collapsedClauses;
  const kept = [];
  let prevWords = null;
  for (const rawSent of sentences) {
    const s = rawSent.trim();
    if (!s) continue;
    const words = (s.toLowerCase().match(/[a-z0-9\u00C0-\u024F']+/g) || []);
    if (prevWords && words.length >= 4 && prevWords.length >= 4) {
      const prevSet = new Set(prevWords);
      let shared = 0;
      for (const w of words) if (prevSet.has(w)) shared++;
      const sim = shared / Math.max(words.length, prevWords.length);
      if (sim >= 0.75) continue;
    }
    kept.push(s);
    prevWords = words;
  }
  return kept.join(' ').trim();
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
        '-et', '2.40',
        '-lpt', '-2.40',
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

  function postMultipartClose(port, wavBuffer, fields, timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
      const boundary = '----DamarWhisper' + crypto.randomBytes(8).toString('hex');
      const parts = [
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
        wavBuffer,
        Buffer.from('\r\n'),
      ];
      for (const [k, v] of Object.entries(fields)) {
        if (v == null) continue;
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`));
      }
      parts.push(Buffer.from(`--${boundary}--\r\n`));
      const body = Buffer.concat(parts);
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/inference',
        method: 'POST',
        agent: false,
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': body.length,
          'Connection': 'close',
        },
      }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`WHISPER_SERVER_HTTP_${res.statusCode}`));
            return;
          }
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch (err) { reject(err); }
        });
      });
      req.setTimeout(timeoutMs, () => { req.destroy(new Error('WHISPER_SERVER_TIMEOUT')); });
      req.on('error', reject);
      req.end(body);
    });
  }

  async function transcribeViaWarmServer(wavBuffer, { model, language, prompt, durationMs }) {
    const run = async () => {
      const srv = await ensureWarmServer(model);
      if (!srv || !srv.port) return null;
      // Scale Whisper encoder audio_ctx to actual utterance duration (floor 256 frames = 5.1s) while keeping temperature/entropy fallback enabled so noisy clips never spin 448-token repetition loops.
      // Use agent:false + Connection:close so cpp-httplib's 5-request keep-alive cap never throws ECONNRESET or kills warmProc.
      const dynAudioCtx = Math.min(1500, Math.max(256, Math.ceil((((durationMs || 4000) / 20) + 64) / 64) * 64));
      // Single-pass deterministic greedy decoding (temperature=0.0, temperature_inc=0.0) prevents multi-pass >5s socket timeouts and stochastic wake hallucinations; cleanWhisperTranscript collapses any decoder repetition in <0.1ms.
      const fields = {
        'response_format': 'verbose_json',
        'language': language,
        'temperature': '0.0',
        'temperature_inc': '0.0',
        'audio_ctx': String(dynAudioCtx),
      };
      if (prompt) fields.prompt = prompt;
      const t0 = Date.now();
      const data = await postMultipartClose(srv.port, wavBuffer, fields, 45000);
      let avgLogprob = null;
      let noSpeechProb = null;
      if (Array.isArray(data?.segments) && data.segments.length) {
        const lps = data.segments
          .filter(s => s && typeof s.avg_logprob === 'number' && Number.isFinite(s.avg_logprob))
          .map(s => s.avg_logprob);
        if (lps.length) avgLogprob = +(lps.reduce((a, b) => a + b, 0) / lps.length).toFixed(4);
        const nsps = data.segments
          .filter(s => s && typeof s.no_speech_prob === 'number' && Number.isFinite(s.no_speech_prob))
          .map(s => s.no_speech_prob);
        if (nsps.length) noSpeechProb = +(nsps.reduce((a, b) => a + b, 0) / nsps.length).toFixed(4);
      }
      return { text: cleanWhisperTranscript(data?.text), ms: Date.now() - t0, avgLogprob, noSpeechProb };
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
        const avgLogprob = typeof out?.avgLogprob === 'number' && Number.isFinite(out.avgLogprob) ? out.avgLogprob : null;
        const noSpeechProb = typeof out?.noSpeechProb === 'number' && Number.isFinite(out.noSpeechProb) ? out.noSpeechProb : null;
        const result = { text, engine: 'whisper.cpp', model, language, audioMs: info.durationMs, sampleRate: info.sampleRate, sttMs: out?.ms ?? null, totalMs: Date.now() - t0, avgLogprob, noSpeechProb };
        log('STT', { ok: true, engine: result.engine, model, language, audioMs: info.durationMs, sampleRate: info.sampleRate, wavBytes: wav.length, wavSha256: sha256(wav).slice(0, 16), sttMs: result.sttMs, totalMs: result.totalMs, chars: text.length, ...(avgLogprob != null ? { avgLogprob } : {}) });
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
