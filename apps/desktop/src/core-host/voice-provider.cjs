'use strict';
// Provider-backed TTS & STT (Workstream 3):
// Supports OpenAI-compatible /audio/speech (TTS) and /audio/transcriptions (STT)
// through connected providers in provider-registry.cjs, with 3 modes:
//   - 'local'    : local Supertonic TTS + local whisper.cpp STT (run 13 default)
//   - 'provider' : connected provider TTS/STT only
//   - 'auto'     : provider first, automatic fallback to local on failure or no provider

const crypto = require('node:crypto');

const VOICE_MODES = Object.freeze(['local', 'provider', 'auto']);

function voiceProviderError(code, status = 502, detail = null) {
  const e = new Error(detail ? `${code}: ${detail}` : code);
  e.code = code;
  e.status = status;
  return e;
}

function resolveVoiceProviderTarget(registry, cfg = {}) {
  if (!registry || typeof registry.list !== 'function') return null;
  const list = registry.list();
  const live = (list?.providers || []).filter((p) => p.kind === 'live' && !p.virtual && p.configured && p.baseUrl);
  if (!live.length) return null;

  const preferredId = typeof cfg.providerId === 'string' && cfg.providerId.trim() ? cfg.providerId.trim() : null;
  let chosen = preferredId ? live.find((p) => p.id === preferredId) : null;
  if (!chosen && list.active) chosen = live.find((p) => p.id === list.active) || null;
  if (!chosen) chosen = live[0];
  if (!chosen) return null;

  let apiKey = null;
  try {
    const t = typeof registry.target === 'function' ? registry.target(chosen.id, chosen.model || 'tts-1') : null;
    apiKey = t?.apiKey || (typeof registry.keySecret === 'function' ? registry.keySecret(chosen.id, 'primary') : null);
  } catch {}
  return { id: chosen.id, baseUrl: String(chosen.baseUrl).replace(/\/+$/, ''), apiKey };
}

async function synthesizeViaProvider({ target, text, model = 'tts-1', voice = 'alloy', fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  if (!target || !target.baseUrl) throw voiceProviderError('VOICE_PROVIDER_UNAVAILABLE', 503);
  const t0 = Date.now();
  const url = target.baseUrl.replace(/\/+$/, '') + '/audio/speech';
  const headers = {
    'content-type': 'application/json',
    accept: 'audio/wav, audio/mpeg, application/octet-stream',
    ...(target.apiKey ? { authorization: 'Bearer ' + target.apiKey } : {}),
  };
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: model || 'tts-1',
        input: String(text || ''),
        voice: voice || 'alloy',
        response_format: 'wav',
      }),
    });
  } catch (err) {
    throw voiceProviderError('VOICE_PROVIDER_UNREACHABLE', 502, err?.message);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw voiceProviderError('VOICE_PROVIDER_TTS_HTTP_' + res.status, 502, detail.slice(0, 140));
  }
  const ab = await res.arrayBuffer();
  const audio = Buffer.from(ab);
  if (!audio.length) throw voiceProviderError('VOICE_PROVIDER_EMPTY_AUDIO', 502);
  return {
    audio,
    engine: 'provider:' + target.id,
    providerId: target.id,
    model: model || 'tts-1',
    voice: voice || 'alloy',
    ms: Date.now() - t0,
    fxMs: 0,
  };
}

function buildMultipartWav({ wavBuffer, model, language }) {
  const boundary = '----DamarVoiceBoundary' + crypto.randomBytes(8).toString('hex');
  const parts = [];
  const pushField = (name, value) => {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8'));
  };
  pushField('model', model || 'whisper-1');
  if (language && language !== 'auto') pushField('language', language);
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n`, 'utf8'));
  parts.push(wavBuffer);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return { boundary, body: Buffer.concat(parts) };
}

async function transcribeViaProvider({ target, wavBuffer, model = 'whisper-1', language = 'id', fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  if (!target || !target.baseUrl) throw voiceProviderError('VOICE_PROVIDER_UNAVAILABLE', 503);
  const t0 = Date.now();
  const url = target.baseUrl.replace(/\/+$/, '') + '/audio/transcriptions';
  const { boundary, body } = buildMultipartWav({ wavBuffer, model, language });
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'multipart/form-data; boundary=' + boundary,
        accept: 'application/json',
        ...(target.apiKey ? { authorization: 'Bearer ' + target.apiKey } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
      body,
    });
  } catch (err) {
    throw voiceProviderError('VOICE_PROVIDER_UNREACHABLE', 502, err?.message);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw voiceProviderError('VOICE_PROVIDER_STT_HTTP_' + res.status, 502, detail.slice(0, 140));
  }
  const data = await res.json().catch(() => null);
  const text = String(data?.text ?? '').trim();
  return {
    text,
    engine: 'provider:' + target.id,
    providerId: target.id,
    model: model || 'whisper-1',
    language,
    sttMs: Date.now() - t0,
    totalMs: Date.now() - t0,
  };
}

function createVoiceRouter({ localTts, localStt, registry, getSettings, fetchImpl = globalThis.fetch, computeEnvelope = null } = {}) {
  const readCfg = () => (typeof getSettings === 'function' ? (getSettings() || {}) : {});
  const modeOf = (opts, cfg) => {
    const m = opts?.mode || cfg.mode || 'local';
    return VOICE_MODES.includes(m) ? m : 'local';
  };

  const tts = {
    async synthesize(text, opts = {}) {
      const cfg = readCfg();
      const mode = modeOf(opts, cfg);
      if (mode === 'local') {
        const r = await localTts.synthesize(text, opts);
        return { ...r, mode: 'local', source: 'local' };
      }
      const target = resolveVoiceProviderTarget(registry, { ...cfg, ...(opts.providerId ? { providerId: opts.providerId } : {}) });
      if (!target) {
        if (mode === 'auto') {
          const r = await localTts.synthesize(text, opts);
          return { ...r, mode: 'auto', source: 'local', fallbackFrom: 'provider', fallbackReason: 'VOICE_PROVIDER_UNAVAILABLE' };
        }
        throw voiceProviderError('VOICE_PROVIDER_UNAVAILABLE', 503);
      }
      try {
        const out = await synthesizeViaProvider({
          target,
          text,
          model: opts.providerTtsModel || cfg.providerTtsModel || 'tts-1',
          voice: opts.providerTtsVoice || cfg.providerTtsVoice || 'alloy',
          fetchImpl,
        });
        let env = null;
        if (typeof computeEnvelope === 'function') { try { env = computeEnvelope(out.audio, { frameMs: 40 }); } catch {} }
        return {
          wavBase64: out.audio.toString('base64'),
          voice: out.voice,
          model: out.model,
          engine: out.engine,
          providerId: out.providerId,
          mode,
          source: 'provider',
          synthMs: out.ms,
          fxMs: 0,
          durationMs: env ? Math.round(env.durationMs) : null,
          envelope: env ? { frameMs: env.frameMs, frames: env.frames } : null,
        };
      } catch (err) {
        if (mode === 'auto') {
          const r = await localTts.synthesize(text, opts);
          return { ...r, mode: 'auto', source: 'local', fallbackFrom: 'provider', fallbackReason: err.code || err.message };
        }
        throw err;
      }
    },
  };

  const stt = {
    status() {
      const cfg = readCfg();
      const mode = modeOf({}, cfg);
      const local = localStt?.status ? localStt.status() : { engine: 'whisper.cpp', ready: false };
      const target = resolveVoiceProviderTarget(registry, cfg);
      return {
        ...local,
        mode,
        providerReady: !!target,
        providerId: target?.id || null,
        ready: mode === 'provider' ? !!target : mode === 'auto' ? (!!target || local.ready) : local.ready,
      };
    },
    async transcribe(input = {}) {
      const cfg = readCfg();
      const mode = modeOf(input, cfg);
      if (mode === 'local') {
        const r = await localStt.transcribe(input);
        return { ...r, mode: 'local', source: 'local' };
      }
      const target = resolveVoiceProviderTarget(registry, { ...cfg, ...(input.providerId ? { providerId: input.providerId } : {}) });
      if (!target) {
        if (mode === 'auto') {
          const r = await localStt.transcribe(input);
          return { ...r, mode: 'auto', source: 'local', fallbackFrom: 'provider', fallbackReason: 'VOICE_PROVIDER_UNAVAILABLE' };
        }
        throw voiceProviderError('VOICE_PROVIDER_UNAVAILABLE', 503);
      }
      const b64 = typeof input.wavBase64 === 'string' ? input.wavBase64 : '';
      if (!b64) throw voiceProviderError('VOICE_AUDIO_INVALID', 400);
      const wavBuffer = Buffer.from(b64, 'base64');
      try {
        const out = await transcribeViaProvider({
          target,
          wavBuffer,
          model: input.providerSttModel || cfg.providerSttModel || 'whisper-1',
          language: input.language || 'id',
          fetchImpl,
        });
        return { ...out, mode, source: 'provider' };
      } catch (err) {
        if (mode === 'auto') {
          const r = await localStt.transcribe(input);
          return { ...r, mode: 'auto', source: 'local', fallbackFrom: 'provider', fallbackReason: err.code || err.message };
        }
        throw err;
      }
    },
  };

  return { tts, stt };
}

module.exports = {
  VOICE_MODES,
  resolveVoiceProviderTarget,
  synthesizeViaProvider,
  transcribeViaProvider,
  createVoiceRouter,
};
