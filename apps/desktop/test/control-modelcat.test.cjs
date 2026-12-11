'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const controlMod = require('../src/control/control.js');

const NOW = 1796751885601;

function baseState() {
  return {
    activeView: 'models',
    sidebarCollapsed: false,
    mobileDrawerOpen: false,
    credentialsPresent: true,
    loaded: true,
    endpoint: '127.0.0.1:29623',
    core: {
      provider: {
        ok: true,
        status: 200,
        ms: 5,
        data: {
          active: 'deepseek',
          model: 'deepseek-flash',
          executable: true,
          liveInference: true,
          providers: [
            {
              id: 'deepseek',
              label: 'DeepSeek',
              kind: 'live',
              baseUrl: 'https://api.deepseek.com',
              configured: true,
              executable: true,
              grantStatus: 'granted',
              grant: { model: '*', expiresAt: NOW + 86400000 },
              hasKey: true,
              keyRemembered: true,
              model: 'deepseek-flash',
              capabilities: { imageInput: 'supported' },
              configurationVersion: 'ver-1',
            },
            {
              id: 'ollama',
              label: 'Ollama (this computer)',
              kind: 'live',
              baseUrl: 'http://127.0.0.1:11434/v1',
              configured: true,
              executable: false,
              reason: 'LIVE_INFERENCE_NOT_AUTHORIZED',
              grantStatus: 'granted',
              hasKey: false,
              model: 'llama3',
              grantStatus: 'granted',
              grant: { model: '*', expiresAt: NOW + 86400000 },
              configurationVersion: 'ver-1',
            },
          ],
          presets: [],
        },
      },
      oauth: {
        ok: true,
        status: 200,
        ms: 4,
        data: {
          connections: [
            { id: 'gemini-cli', alias: 'gc', label: 'Gemini CLI', flow: 'auth-code', pkce: true, status: 'disconnected', hasClient: false, requiresClientSecret: true, oneClickBlocked: true, oneClickBlockedReason: 'Login satu klik tidak tersedia: exchange token Google menolak request tanpa client_secret, dan secret installed-app tidak boleh disimpan di repo.', models: ['gemini-2.5-pro'] },
            { id: 'openrouter', alias: 'or', label: 'OpenRouter', flow: 'auth-code', pkce: true, status: 'disconnected', hasClient: true, hasRefreshToken: false, models: ['auto'] },
          ],
        },
      },
    },
    models: {
      deepseek: {
        ok: true,
        status: 200,
        ms: 3,
        data: {
          provider: 'deepseek',
          models: ['deepseek-flash', 'deepseek-v4-pro'],
          entries: [
            { id: 'deepseek-flash', source: 'upstream', upstreamMissing: false },
            { id: 'deepseek-v4-pro', source: 'upstream', upstreamMissing: false },
          ],
        },
      },
    },
    picker: { open: {}, tests: {}, groupMsg: {}, advanced: false, customCompat: 'openai', customDraft: { name: '', id: '', idTouched: false, baseUrl: '', model: '', remember: true, allowAll: true }, customStatus: null },
    control: { id: 'sess_ctl', client: 'ctl_test', held: {} },
  };
}

function headSnippet(html, providerId) {
  const at = html.indexOf('data-model-group-toggle="' + providerId + '"');
  assert.ok(at >= 0, 'group head for ' + providerId + ' must render');
  return html.slice(at, at + 240);
}

test('MODELCAT 1: Katalog Model dikelompokkan per provider dengan kepala kelompok yang bisa dilipat dan jumlah model per kelompok', () => {
  controlMod.setLanguage('id');
  const st = baseState();
  const html = controlMod.renderView('models', st);

  assert.ok(html.includes('model-group-head'), 'harus ada kepala kelompok yang bisa dilipat');
  assert.ok(html.includes('data-model-group-toggle="deepseek"'), 'kelompok DeepSeek ada');
  assert.ok(html.includes('data-model-group-toggle="ollama"'), 'kelompok Ollama ada');
  assert.ok(html.includes('>2 model<'), 'jumlah model DeepSeek tampil di kepala kelompok');
  assert.ok(html.includes('>1 model<'), 'jumlah model Ollama tampil di kepala kelompok');

  // Kelompok berisi model aktif terbuka secara bawaan, kelompok lain tertutup.
  assert.ok(headSnippet(html, 'deepseek').includes('aria-expanded="true"'), 'kelompok yang berisi model aktif terbuka bawaan');
  assert.ok(headSnippet(html, 'ollama').includes('aria-expanded="false"'), 'kelompok lain tertutup bawaan');
  // Body of the closed group is not rendered (no model-card-grid after the closed head).
  const olAt = html.indexOf('data-model-group-toggle="ollama"');
  const dsBodyAt = html.indexOf('model-card-grid');
  assert.ok(dsBodyAt > 0 && dsBodyAt < olAt, 'kartu model hanya dirender di dalam kelompok yang terbuka');
});

test('MODELCAT 2: Kartu model tenang (nama satu baris, kapabilitas teks kecil sebaris, perlu grant netral, aksi muncul saat hover)', () => {
  controlMod.setLanguage('id');
  const st = baseState();
  st.modelGroupOpen = { deepseek: true, ollama: true };
  const html = controlMod.renderView('models', st);

  assert.ok(html.includes('model-card-name'), 'nama model memakai kelas satu baris');
  assert.ok(html.includes('model-card-id'), 'kode provider/model tetap tampil kecil');
  assert.ok(html.includes('model-caps-line'), 'kapabilitas sebagai teks kecil sebaris');
  assert.ok(html.includes('128K ctx') && html.includes('1M ctx'), 'metadata context window tetap ada');
  assert.ok(html.includes('Vision') && html.includes('Reasoning') && html.includes('Tools'), 'kapabilitas tetap terbaca sebagai teks');
  assert.ok(!html.includes('model-cap-pill cap-vision'), 'tidak ada lagi lencana kapabilitas berwarna-warni bertumpuk di kartu model');
  assert.ok(html.includes('model-grant-note'), 'status perlu grant jadi penanda kecil netral');
  assert.ok(!html.includes('badge-blocked">Perlu grant'), 'perlu grant tidak lagi berbentuk lencana berwarna');
  assert.ok(html.includes('badge-healthy'), 'status Aktif/Siap tetap ditonjolkan');
  assert.ok(html.includes('model-card-actions'), 'aksi punya wadah khusus (muncul saat hover/fokus)');
  assert.ok(html.includes('data-copy-model="deepseek/deepseek-flash"'), 'aksi Salin tetap ada dengan hook yang sama');
  assert.ok(html.includes('data-select-model="deepseek" data-model="deepseek-v4-pro"'), 'aksi Aktifkan tetap ada dengan hook yang sama');
  assert.ok(html.includes('data-quick-model-test="deepseek"'), 'aksi Uji tetap ada dengan hook yang sama');
});

test('MODELCAT 3: Pencarian dan filter tetap bekerja, kelompok yang cocok terbuka otomatis', () => {
  controlMod.setLanguage('id');
  const st = baseState();
  st.modelQuery = 'llama3';
  const html = controlMod.renderView('models', st);
  assert.ok(headSnippet(html, 'ollama').includes('aria-expanded="true"'), 'kelompok yang cocok pencarian terbuka otomatis');
  assert.ok(!html.includes('data-model-group-toggle="deepseek"'), 'kelompok tanpa model yang cocok tidak ditampilkan');
  assert.ok(!html.includes('deepseek/deepseek-flash'), 'model yang tidak cocok tidak dirender');

  const stCap = baseState();
  stCap.modelCapFilter = 'vision';
  const htmlCap = controlMod.renderView('models', stCap);
  assert.ok(!htmlCap.includes('llama3'), 'filter Vision tetap menyaring model tanpa Vision');
  assert.ok(htmlCap.includes('deepseek/deepseek-flash'), 'model Vision tetap tampil');

  const stQ = baseState();
  stQ.modelQuery = 'deepseek';
  const stCount = controlMod.renderView('models', stQ);
  assert.ok(stCount.includes('Menampilkan <strong>2</strong> dari 3 model'), 'hitungan hasil saringan tetap benar');
});

test('MODELCAT 4: Segmen Provider memakai kelompok model yang sama; kartu OAuth tanpa client tidak merender formulir Client ID/Secret, hanya tombol Login dengan pesan jujur satu baris', () => {
  controlMod.setLanguage('id');
  const st = baseState();
  st.activeView = 'providers';
  const html = controlMod.renderView('providers', st);

  assert.ok(html.includes('data-provider-section="models"'), 'panel Model Tersedia pada Koneksi Aktif tetap ada');
  assert.ok(html.includes('model-group-head'), 'model pada koneksi aktif dikelompokkan per provider');
  assert.ok(html.includes('data-copy-model="deepseek/deepseek-flash"'), 'kartu model tetap memakai kartu metadata 9router');

  assert.ok(!html.includes('oauth-client-form'), 'tidak ada formulir setup aplikasi OAuth');
  assert.ok(!html.includes('data-oauth-client-save="gemini-cli"'), 'tidak ada tombol simpan kredensial aplikasi OAuth');
  assert.ok(!html.includes('oauthClient_gemini-cli_id'), 'tidak ada isian Client ID di kartu');
  assert.ok(!html.includes('oauthClient_gemini-cli_secret'), 'tidak ada isian Client Secret di kartu');
  assert.ok(html.includes('data-oauth-login="gemini-cli"'), 'provider yang tidak bisa satu klik tetap punya tombol Login');
  assert.ok(html.includes('Login satu klik tidak tersedia'), 'kartu menyatakan batasan satu baris secara jujur');
  const gcCardAt = html.indexOf('data-oauth-card="gemini-cli"');
  const orCardAt = html.indexOf('data-oauth-card="openrouter"');
  assert.ok(gcCardAt >= 0 && orCardAt > gcCardAt, 'kartu gemini-cli dan openrouter dirender berurutan');
  assert.ok(!html.slice(gcCardAt, orCardAt).includes('Satu klik'), 'lencana Satu klik tidak muncul untuk provider yang diblokir');
  assert.ok(html.includes('data-oauth-login="openrouter"'), 'Login satu klik tetap aktif untuk provider publik');
});

test('MODELCAT 5: Sumber Control dan Core memuat pengait aksi kelompok model, tidak lagi merender formulir client OAuth, dan memetakan penolakan satu klik ke pesan jujur', () => {
  const controlSrc = fs.readFileSync(path.join(__dirname, '../src/control/control.js'), 'utf8');
  assert.ok(controlSrc.includes("'data-model-group-toggle'"), 'pengait aksi lipat kelompok model terdaftar');
  assert.ok(!controlSrc.includes("'data-oauth-client-save'"), 'pengait aksi simpan kredensial client OAuth sudah tidak ada');
  assert.ok(!controlSrc.includes('oauth-client-form'), 'markup formulir client OAuth sudah tidak ada di Control');
  assert.ok(controlSrc.includes('OAUTH_ONE_CLICK_UNAVAILABLE'), 'error login OAuth satu klik diarahkan ke pesan jujur, bukan toast mentah saja');

  const oauthSrc = fs.readFileSync(path.join(__dirname, '../src/core-host/oauth-login.cjs'), 'utf8');
  assert.ok(oauthSrc.includes('hasClient'), 'status OAuth Core memaparkan hasClient');
  assert.ok(oauthSrc.includes('oneClickBlocked'), 'status OAuth Core memaparkan oneClickBlocked');
  assert.ok(oauthSrc.includes('ONE_CLICK_BLOCKED'), 'Core memuat daftar provider yang tidak bisa satu klik');
  assert.ok(oauthSrc.includes('/client'), 'route POST /client tetap tersedia di Core untuk kompatibilitas');
});
