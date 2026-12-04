'use strict';
// Local speech-to-text for Presence voice input (OE-19) and voice trace logging (OE-14).
//
// Presence records the Owner's microphone in its own renderer (Chromium
// getUserMedia, gated by presence.voiceEnabled in host-policy.micAllowed),
// encodes 16 kHz mono PCM16 WAV and sends it over the allowlisted IPC bridge;
// the Presence main process forwards it with the Owner credential to
// POST /api/r9/voice/transcribe. This module validates the WAV and runs the
// canonical voice engine's whisper.cpp transcription (engines.transcribeWav,
// binary + ggml model under DAMAR_VOICE_LOCAL_DIR). No network, no cloud STT.
//
// Every STT and TTS request writes one structured line to Core stdout
// (captured in %LOCALAPPDATA%\DAMAR\logs\core.log) so voice claims can be
// verified from logs: engine, model or preset, sizes, hash and timings. The
// transcript text itself is never logged (only its length).
const crypto = require('node:crypto');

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

function createVoiceStt({ engines, log = voiceLog } = {}) {
  if (!engines || typeof engines.transcribeWav !== 'function') throw Error('VOICE_STT_ENGINE_REQUIRED');
  const pickModel = () => {
    for (const m of MODEL_PREFERENCE) { try { if (engines.resolveWhisperModel?.(m)) return m; } catch {} }
    return null;
  };
  return {
    status() {
      let bin = null; try { bin = engines.whisperBin?.() || null; } catch {}
      return { engine: 'whisper.cpp', ready: Boolean(bin && pickModel()), bin: Boolean(bin), model: pickModel() };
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
      let bin = null; try { bin = engines.whisperBin?.() || null; } catch {}
      if (!bin) { log('STT', { ok: false, error: 'VOICE_STT_ENGINE_MISSING' }); throw voiceError('VOICE_STT_ENGINE_MISSING', 503); }
      const model = pickModel();
      if (!model) { log('STT', { ok: false, error: 'VOICE_STT_MODEL_MISSING' }); throw voiceError('VOICE_STT_MODEL_MISSING', 503); }
      try {
        const out = await engines.transcribeWav(wav, { model, language, timeoutMs: 60000 });
        const text = String(out?.text || '').trim();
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

// One trace line per TTS synthesis: preset requested vs preset produced, engine, WAV facts.
function logTts({ requested, out, text, totalMs, error }, log = voiceLog) {
  if (error) { log('TTS', { ok: false, requested, error: String(error).slice(0, 160) }); return; }
  let sampleRate = null; try { sampleRate = parseWav(out.audio).sampleRate; } catch {}
  log('TTS', { ok: true, engine: /^supertonic-/i.test(out.voice || '') ? 'supertonic-3' : 'piper', requested, voice: out.voice, chars: String(text || '').length,
    wavBytes: out.audio?.length ?? null, wavSha256: out.audio ? sha256(out.audio).slice(0, 16) : null, sampleRate, synthMs: out.ms ?? null, fxMs: out.fxMs || 0, totalMs });
}

module.exports = { createVoiceStt, parseWav, logTts, voiceLog, MAX_WAV_BYTES, MIN_DURATION_MS, MAX_DURATION_MS };
