'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Control session fixtures omit absolute Windows user profile paths', () => {
  assert.equal(/[a-z]:[\\/]+users[\\/]+[^\\/'"\s]+/i.test(fs.readFileSync(__filename, 'utf8')), false);
});

const controlMod = require('../src/control/control.js');
const automationsView = require('../src/control/views/automations.js');
const cyberView = require('../src/control/views/cyber.js');
const mcpHarnessesView = require('../src/control/views/mcp-harnesses.js');

function makeRichState(overrides = {}) {
  const now = 1796751885601;
  const base = {
    activeView: 'providers',
    sidebarCollapsed: false,
    mobileDrawerOpen: false,
    capabilityFilter: 'Tools',
    credentialsPresent: true,
    loaded: true,
    endpoint: '127.0.0.1:29623',
    onboardingHidden: false,
    usage: {
      sess_1: {
        ok: true,
        data: {
          inputTokens: 180108,
          outputTokens: 2050,
          totalTokens: 182158,
          confirmedReceipts: 9,
          unknownUsageReceipts: 0,
          complete: true,
          cost: 'UNAVAILABLE_NO_RATE_PROVENANCE',
          byMember: {
            puntadewa: { inputTokens: 42000, outputTokens: 800, receipts: 3 },
            werkudara: { inputTokens: 38108, outputTokens: 650, receipts: 2 },
          },
          canonicalUsageToday: {
            deepseek: { requests: 24, promptTokens: 476786, completionTokens: 7650, errors: 0 },
          },
        },
      },
    },
    checkpoints: {
      sess_1: { ok: true, data: [{ id: 'cp-1', step: 'edit', files: 2 }] },
    },
    memory: {
      ok: true,
      data: [
        { id: 'mem-1', text: 'Gunakan Bahasa Indonesia pada laporan ringkasan', t: now - 60000 },
        { id: 'mem-2', text: 'Jangan jalankan git push otomatis', t: now - 30000 },
      ],
    },
    settings: {
      ok: true,
      data: {
        revision: 4,
        autonomy: 'mandat',
        skills: { routing: 'auto', disabled: [] },
        extraDirs: ['D:\\Damar\\antigravity-notes'],
        tokenBudget: { totalTokens: null, maxOutputTokens: null, completions: null },
        presence: {
          idleToOrbSec: 120,
          orbToNotchSec: 120,
          notchHideSec: 1800,
          characterSoundEnabled: true,
          characterSoundVolume: 30,
          morphMs: 620,
          reducedMotion: 'on',
          notchEnabled: true,
          notificationPrivacy: 'redacted',
          display: 'primary',
          position: 'top-center',
          voiceEnabled: true,
        },
        cognitive: {
          memoryEnabled: true,
          memoryConsent: 'autonomy',
          memoryRetentionDays: 0,
          memoryContextChars: 4000,
          historyTurns: 20,
          historyChars: 80000,
          mind: 'on',
        },
        pandawa: {
          models: { damar: null, puntadewa: null, werkudara: null, janaka: null, nakula: null, sadewa: null },
          discussion: { maxRounds: 4, tokenBudget: null, callTimeoutSec: 180 },
        },
        voice: { mode: 'local', preset: 'supertonic-M3', pitchSemitones: 0, style: 'normal' },
        plugins: [
          { name: 'git-guardian', key: 'sha256:abcd1234', trusted: true },
          { name: 'draft-helper', key: 'sha256:efgh5678', trusted: false },
        ],
        availableSkills: [
          { name: 'audit-code', description: 'Audit kualitas kode', source: 'builtin', enabled: true },
        ],
      },
    },
    kapabilitas: {
      ok: true,
      data: {
        plugins: {
          items: [
            { id: 'git-helper', name: 'Git Helper', version: '1.2.0', source: 'builtin', loaded: true, valid: true, toolCount: 4 },
            { id: 'custom-lint', name: 'Custom Lint', version: '0.3.1', source: 'user', loaded: false, valid: true, toolCount: 2 },
          ],
        },
        mcp: {
          servers: [
            { id: 'filesystem', command: 'node', args: ['mcp-fs.js'], running: true, tools: ['fs_read', 'fs_list_dir'] },
            { id: 'blender', command: 'python', args: ['blender_mcp.py'], running: false, tools: [], lastError: 'bridge standby' },
          ],
        },
      },
    },
    skillsRegistry: {
      ok: true,
      data: {
        total: 2,
        filteredTotal: 2,
        offset: 0,
        limit: 100,
        counts: { builtin: 1, local: 1, owner: 0 },
        items: [
          { name: 'audit-code', description: 'Audit kualitas dan keamanan kode', source: 'builtin', enabled: true },
          { name: 'spatial-gis', description: 'Analisis koordinat spasial', source: 'local', enabled: false },
        ],
      },
    },
    skillsQuery: '',
    skillsSource: 'all',
    skillsOffset: 0,
    picker: { open: {}, tests: {}, groupMsg: {}, advanced: false, customCompat: 'openai' },
    control: { id: 'sess_ctl', client: 'ctl_test', held: { sess_ctl: true } },
    workspace: 'C:\\Workspace\\Damar',
    logs: [
      { file: 'agent-turns.jsonl', t: now - 180000, text: '{}', row: { type: 'END', status: 'COMPLETED', metrics: { wall_clock_detik: 4.2, model_latency_detik: 2.8, tool_call_gagal: 0 } } },
      { file: 'agent-turns.jsonl', t: now - 90000, text: '{}', row: { type: 'END', status: 'COMPLETED', metrics: { wall_clock_detik: 3.1, model_latency_detik: 1.9, tool_call_gagal: 0 } } },
      { file: 'voice-tts.jsonl', t: now - 60000, text: 'supertonic-M3 ok', row: { engine: 'supertonic-3', synthMs: 920 } },
    ],
    logsAt: now,
    models: {
      deepseek: {
        ok: true,
        data: {
          provider: 'deepseek',
          models: ['deepseek-flash', 'deepseek-v4-pro'],
          entries: [
            { id: 'deepseek-flash', source: 'upstream', upstreamMissing: false },
            { id: 'deepseek-v4-pro', source: 'upstream', upstreamMissing: false },
          ],
          catalogSync: { syncedAt: now - 5000, stale: false, snapshotAgeMs: 5000, upstreamCount: 2, lastError: null },
        },
      },
    },
    core: {
      lifecycle: {
        ok: true,
        status: 200,
        ms: 8,
        data: {
          state: { state: 'READY', updatedAt: now - 2000, attempt: 0 },
          outstanding: { activeTurns: 0, pendingPermissions: 0, activePandawaRuns: 1, queuedPandawaRuns: 0, activeJobs: 0, jobStateAvailable: true },
          restartLimit: 3,
          restartWindowSeconds: 600,
        },
      },
      provider: {
        ok: true,
        status: 200,
        ms: 11,
        data: {
          active: 'deepseek',
          model: 'deepseek-flash',
          executable: true,
          liveInference: true,
          configurationVersion: 'ver-1',
          providers: [
            {
              id: 'deepseek',
              label: 'DeepSeek',
              kind: 'live',
              protocol: 'openai-compatible',
              baseUrl: 'https://api.deepseek.com',
              configured: true,
              executable: true,
              grantStatus: 'granted',
              grant: { model: '*', expiresAt: now + 86400000 * 25 },
              hasKey: true,
              keyRemembered: true,
              model: 'deepseek-flash',
              injectedTokens: 4096,
              configurationVersion: 'ver-1',
              capabilities: { imageInput: 'supported' },
              catalogSync: { syncedAt: now - 5000, stale: false, upstreamCount: 2 },
            },
          ],
          presets: [
            { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyRequired: true },
            { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyRequired: true },
            { id: 'anthropic', label: 'Anthropic (OpenAI-compatible)', baseUrl: 'https://api.anthropic.com/v1', keyRequired: true },
            { id: 'ollama', label: 'Ollama (this computer)', baseUrl: 'http://127.0.0.1:11434/v1', keyRequired: false },
          ],
        },
      },
      padmin: {
        ok: true,
        status: 200,
        ms: 14,
        data: {
          strategies: ['round-robin', 'fill-first', 'lru'],
          routing: { cooldownMs: 30000, maxCooldownMs: 600000, maxConcurrency: 8, maxPerKey: 8 },
          connections: [
            {
              id: 'deepseek',
              label: 'DeepSeek',
              baseUrl: 'https://api.deepseek.com',
              strategy: 'round-robin',
              injectedTokens: 4096,
              maxConcurrency: 8,
              extraModels: [],
              aliases: {},
              keys: [
                { kid: 'primary', suffix: '…f5f9', enabled: true, status: 'ok', lastOk: now - 9000, lastError: null, cooldownUntil: null },
              ],
            },
          ],
          combos: [
            { id: 'fast-fallback', strategy: 'fallback', targets: [{ connection: 'deepseek', model: 'deepseek-flash' }], available: ['deepseek/deepseek-flash'] },
          ],
          meter: {
            attempts: 9359,
            totalTokens: 176682885,
            inFlight: 0,
            reservedTokens: 0,
            uncertain: 920,
            estimated: 0,
            boundExceeded: 0,
            usageReporting: { 'deepseek/deepseek-flash': 'reports' },
            recentUncertain: [
              { t: now - 120000, provider: 'deepseek', model: 'deepseek-flash', status: 'TIMEOUT', chargedTokens: 4096 },
            ],
            limits: { completions: 10000, maxTokens: 32768, totalTokens: 50000000 },
          },
          gateway: {
            listening: { address: '127.0.0.1', port: 29631 },
            settings: { enabled: true, bind: '127.0.0.1', port: 29631 },
            keys: [
              { id: 'gwk-1', label: 'opencode', prefix: 'dmr_live_12', models: ['*'], usage: { requests: 18, inputTokens: 24000, outputTokens: 1800 } },
            ],
            snippets: { baseUrl: 'http://127.0.0.1:29631/v1', opencode: '{"baseURL":"http://127.0.0.1:29631/v1"}' },
          },
        },
      },
      grant: {
        ok: true,
        status: 200,
        ms: 6,
        data: {
          effective: true,
          revision: 3,
          scopeId: 'b8ae60b03f592026f514cad73bb19bba',
          grants: [{ provider: 'deepseek', model: '*', expiresAt: now + 86400000 * 25, limits: {}, effective: true }],
        },
      },
      budget: {
        ok: true,
        status: 200,
        ms: 7,
        data: {
          mode: 'live',
          attempts: 9359,
          totalTokens: 176682885,
          blocked: false,
          usageReporting: { 'deepseek/deepseek-flash': 'reports' },
          limits: { completions: 10000, maxTokens: 32768, totalTokens: 50000000 },
        },
      },
      oauth: {
        ok: true,
        status: 200,
        ms: 9,
        data: {
          connections: [
            { id: 'claude', label: 'Claude Code', status: 'not_connected', flow: 'auth-code', pkce: true, alias: 'cc', models: [] },
            { id: 'codex', label: 'OpenAI Codex', status: 'connected', flow: 'auth-code', pkce: true, alias: 'cx', models: ['gpt-5.4'], expiresAt: now + 3600000, hasRefreshToken: true },
          ],
        },
      },
      sessions: {
        ok: true,
        status: 200,
        ms: 12,
        data: {
          sessions: [
            {
              sessionId: '97727a170270d0b1561c723e6bcab5692607c77fea199d4c2019acdb6695d628',
              title: 'Damar Presence Pagi',
              cwd: path.join('workspace', 'fixture'),
              createdAt: now - 600000,
              updatedAt: now - 400000,
              provider: 'deepseek',
              model: 'deepseek-flash',
              messages: 28,
              closed: false,
              attached: false,
              unresolvedOperations: [],
              subagentRuns: 2,
              tokens: { input: 500263, output: 7434, total: 507697, complete: true },
            },
            {
              sessionId: '85329e9788bf5024f94ef065788bd5d7033c330586e846c6230426c60e58f646',
              title: 'Damar Presence Siang',
              cwd: 'C:\\Workspace\\Damar',
              createdAt: now - 300000,
              updatedAt: now - 150000,
              provider: 'deepseek',
              model: 'deepseek-flash',
              messages: 6,
              closed: false,
              attached: false,
              unresolvedOperations: [],
              subagentRuns: 0,
              tokens: { input: 99722, output: 2903, total: 102625, complete: true },
            },
            {
              sessionId: 'sess_1',
              title: 'Damar Presence Malam',
              cwd: 'C:\\Workspace\\Damar',
              createdAt: now - 90000,
              updatedAt: now - 5000,
              provider: 'deepseek',
              model: 'deepseek-flash',
              messages: 6,
              closed: false,
              attached: true,
              unresolvedOperations: [],
              subagentRuns: 1,
              tokens: { input: 180108, output: 2050, total: 182158, complete: true },
            },
          ],
        },
      },
      runs: {
        ok: true,
        status: 200,
        ms: 10,
        data: {
          queued: 0,
          workers: ['puntadewa', 'werkudara', 'janaka', 'nakula', 'sadewa'],
          runs: [
            { runId: 'run_11112222333344445555666677778888', worker: 'werkudara', state: 'RUNNING', provider: 'deepseek', model: 'deepseek-flash', attempts: 1, outputPreview: 'Patroli jaringan aktif' },
            { runId: 'run_aaaabbbbccccddddeeeeffff00001111', worker: 'sadewa', state: 'COMPLETED', provider: 'deepseek', model: 'deepseek-flash', attempts: 1, outputPreview: 'Verifikasi bukti selesai' },
          ],
        },
      },
      tools: {
        ok: true,
        status: 200,
        ms: 15,
        data: {
          total: 2,
          tools: [
            { id: 'workspace_read', pluginId: 'core-workspace', description: 'Baca berkas di dalam workspace yang diizinkan' },
            { id: 'workspace_grep', pluginId: 'core-workspace', description: 'Cari pola teks di dalam workspace' },
          ],
        },
      },
      plugins: {
        ok: true,
        status: 200,
        ms: 9,
        data: {
          plugins: [
            { name: 'Git Helper', version: '1.2.0', category: 'vcs', toolCount: 4, permissions: ['exec'], description: 'Operasi git terkendali' },
          ],
        },
      },
      mcp: {
        ok: true,
        status: 200,
        ms: 13,
        data: {
          server: { name: 'damar-core-mcp', exposed: 18, total: 22, destructiveHidden: true },
          clients: { running: 1, bridged: 1 },
          servers: [{ id: 'filesystem', name: 'Filesystem MCP', command: 'node mcp-fs.js', online: true }],
        },
      },
      agents: {
        ok: true,
        status: 200,
        ms: 7,
        data: {
          agents: [
            { id: 'puntadewa', label: 'Puntadewa (strategi, sintesis & arbitrase)', kind: 'pandawa', online: true },
            { id: 'werkudara', label: 'Werkudara (keamanan, infrastruktur & resiliensi)', kind: 'pandawa', online: true },
            { id: 'janaka', label: 'Janaka (rekayasa & implementasi)', kind: 'pandawa', online: true },
            { id: 'nakula', label: 'Nakula (data, statistik & analitik spasial)', kind: 'pandawa', online: true },
            { id: 'sadewa', label: 'Sadewa (riset, bukti & verifikasi)', kind: 'pandawa', online: true },
          ],
        },
      },
      discussions: {
        ok: true,
        status: 200,
        ms: 11,
        data: {
          discussions: [
            { discussionId: 'disc-1', topic: 'Penyelarasan Control dengan 9router dan Grafana', mode: 'debate', state: 'COMPLETED', round: 2, turns: 10, tokens: 18420 },
          ],
        },
      },
      councilProjects: {
        ok: true,
        status: 200,
        ms: 8,
        data: {
          projects: [
            { title: 'Observabilitas Telemetry Damar', status: 'ACTIVE', projectKind: 'improvement', targetDir: 'C:\\Workspace\\Damar', mission: 'Visualisasi metrik Core secara presisi', strategy: [{ agent: 'Nakula', detail: 'Panel deret waktu & gauge' }], dataRequirements: ['usage-receipts'] },
          ],
        },
      },
      councilProposals: {
        ok: true,
        status: 200,
        ms: 6,
        data: {
          pending: [
            { title: 'Proposal Audit Jaringan Harian', domain: 'Cyber Defense', discussionId: 'disc-1', createdAt: now - 50000 },
          ],
        },
      },
      safety: {
        ok: true,
        status: 200,
        ms: 5,
        data: {
          stopped: false,
          engaged: false,
          policy: { enforcement: { enabled: true } },
          risk: { total: 84, destructive: 25, safe: 59 },
        },
      },
      memoryStats: {
        ok: true,
        status: 200,
        ms: 16,
        data: {
          memories: {
            total: 241,
            pinned: 1,
            sensitive: 1,
            byType: [
              { type: 'episodic', total: 150 },
              { type: 'procedural', total: 52 },
              { type: 'semantic', total: 35 },
              { type: 'preference', total: 4 },
            ],
            bySource: [
              { source: 'conversation', total: 89 },
              { source: 'chat', total: 82 },
              { source: 'skill', total: 10 },
            ],
          },
          entities: { total: 241 },
          documents: { total: 226, chunks: 8865 },
          embeddings: { available: false, vectors: 8969, lastError: 'endpoint embedding belum dikonfigurasi' },
        },
      },
      context: {
        ok: true,
        status: 200,
        ms: 9,
        data: {
          system: { host: 'Aether', cpu: 29.8, memory: 67.3, uptime: 2058.7 },
          ai: { platform: 'OpenAI-compatible connection', model: 'deepseek-flash' },
        },
      },
      presence: { ok: true, status: 200, ms: 5, data: { presence: { idleToOrbSec: 120, orbToNotchSec: 120, notchHideSec: 1800 } } },
      cliSettings: { ok: true, status: 200, ms: 4, data: { cli: { theme: 'damar-ember', animateBanner: true, language: 'id', hudPosition: 'bottom' } } },
      activityFeed: {
        ok: true,
        status: 200,
        ms: 6,
        data: {
          events: [
            { kind: 'permission', permissionId: 'p1', tool: 'workspace_write', detail: 'catatan.md', at: now - 30000 },
            { kind: 'permission_answer', permissionId: 'p1', decision: 'once', mode: 'mandat', at: now - 28000 },
          ],
        },
      },
    },
  };
  return Object.assign(base, overrides);
}

test('CONTROL 1: Segmen Provider menempatkan kartu formulir sambungan API kustom (OpenAI & Anthropic Compatible) paling atas dan selalu terlihat tanpa pengaturan lanjutan', () => {
  controlMod.setLanguage('id');
  const st = makeRichState();
  st.picker.advanced = false;
  const html = controlMod.renderView('providers', st);

  assert.ok(html.includes('data-custom-provider-card="1"'), 'Kartu formulir API kustom wajib selalu ada di segmen Provider');
  assert.ok(!html.includes('data-pp-advanced'), 'Formulir API kustom tidak boleh lagi disembunyikan di balik tombol Buka lanjutan');

  const customCardPos = html.indexOf('data-custom-provider-card="1"');
  const connectedPos = html.indexOf('data-provider-section="connected"');
  const oauthPos = html.indexOf('data-provider-section="oauth"');
  const apikeyPos = html.indexOf('data-provider-section="apikey"');
  assert.ok(customCardPos > 0, 'Kartu kustom ditemukan');
  assert.ok(connectedPos > customCardPos, 'Kartu sambungan API kustom harus berada DI ATAS daftar koneksi tersambung');
  assert.ok(oauthPos > customCardPos, 'Kartu sambungan API kustom harus berada DI ATAS grup OAuth');
  assert.ok(apikeyPos > customCardPos, 'Kartu sambungan API kustom harus berada DI ATAS grup preset API key');

  // Wajib memuat seluruh kontrol: pilihan kompatibilitas OpenAI / Anthropic, nama provider, base URL, kunci API, model, tombol uji & sambungkan
  assert.ok(html.includes('data-custom-compat="openai"'), 'Pilihan kompatibilitas OpenAI wajib terlihat langsung');
  assert.ok(html.includes('data-custom-compat="anthropic"'), 'Pilihan kompatibilitas Anthropic wajib terlihat langsung');
  assert.ok(html.includes('id="cpName"'), 'Input Nama provider wajib terlihat langsung');
  assert.ok(html.includes('id="cpBaseUrl"'), 'Input Base URL wajib terlihat langsung');
  assert.ok(html.includes('id="cpApiKey"') && html.includes('type="password"'), 'Input Kunci API bertipe password wajib terlihat langsung');
  assert.ok(html.includes('id="cpModel"'), 'Input Model wajib terlihat langsung');
  assert.ok(html.includes('data-custom-connect="1"'), 'Tombol sambungkan provider kustom wajib terlihat langsung');

  // Pilihan kompatibilitas Anthropic mengubah placeholder/hint Base URL ke endpoint Anthropic
  const stAnthropic = makeRichState();
  stAnthropic.picker.customCompat = 'anthropic';
  const htmlAnthropic = controlMod.renderView('providers', stAnthropic);
  assert.ok(htmlAnthropic.includes('https://api.anthropic.com/v1'), 'Mode Anthropic Compatible harus menampilkan rujukan Base URL Anthropic');

  // Helper slug ID otomatis dari nama provider
  assert.equal(typeof controlMod.deriveConnectionId, 'function');
  assert.equal(controlMod.deriveConnectionId('DeepSeek Custom API', 'openai'), 'deepseek-custom-api');
  assert.equal(controlMod.deriveConnectionId('Combos', 'anthropic'), 'ac-combos');
});

test('CONTROL 2: Daftar provider dan katalog model tampil sebagai grid kartu dengan metadata model setara 9router, menjaga pengaturan DeepSeek aktif utuh', () => {
  controlMod.setLanguage('id');
  assert.equal(typeof controlMod.resolveModelMetadata, 'function');

  const dsFlashMeta = controlMod.resolveModelMetadata('deepseek', 'deepseek-flash', { id: 'deepseek-flash', source: 'upstream' });
  assert.equal(dsFlashMeta.fullId, 'deepseek/deepseek-flash');
  assert.equal(dsFlashMeta.reasoning, true);
  assert.equal(dsFlashMeta.vision, true);
  assert.equal(dsFlashMeta.contextLabel, '128K ctx');
  assert.equal(dsFlashMeta.maxOutputLabel, '64K out');

  const dsV4Meta = controlMod.resolveModelMetadata('deepseek', 'deepseek-v4-pro', { id: 'deepseek-v4-pro', source: 'upstream' });
  assert.equal(dsV4Meta.reasoning, true);
  assert.equal(dsV4Meta.contextLabel, '1M ctx');

  const st = makeRichState();
  const provHtml = controlMod.renderView('providers', st);
  const modelsHtml = controlMod.renderView('models', st);

  assert.ok(provHtml.includes('provider-card-grid'), 'Provider harus dirender dalam grid kartu (.provider-card-grid)');
  assert.ok(provHtml.includes('model-card-grid'), 'Model pada segmen Provider harus dirender dalam grid kartu (.model-card-grid)');
  assert.ok(!provHtml.includes('<table'), 'Segmen Provider tidak boleh lagi merender list tabel <table>');

  assert.ok(modelsHtml.includes('model-card-grid'), 'Segmen Model harus merender katalog sebagai grid kartu (.model-card-grid)');
  assert.ok(modelsHtml.includes('model-meta-card'), 'Setiap model tampil sebagai kartu metadata (.model-meta-card)');
  assert.ok(modelsHtml.includes('deepseek/deepseek-flash'), 'Kartu model menampilkan kode <provider>/<model> seperti 9router');
  assert.ok(modelsHtml.includes('128K ctx') && modelsHtml.includes('1M ctx'), 'Kartu model menampilkan metadata context window');
  assert.ok(modelsHtml.includes('Vision') && modelsHtml.includes('Reasoning'), 'Kartu model menampilkan badge kapabilitas seperti 9router');
  assert.ok(!modelsHtml.includes('<table'), 'Segmen Model tidak boleh lagi berbentuk list tabel <table>');
});

test('CONTROL 3: Seluruh segmen lain di Control mengubah kumpulan item berbentuk list/tabel menjadi grid kartu sebagai bawaan', () => {
  controlMod.setLanguage('id');
  const st = makeRichState();

  const viewsToCheck = [
    'overview',
    'activity',
    'tasks',
    'capabilities',
    'skills',
    'plugins',
    'mcp',
    'pandawa',
    'discussions',
    'projects',
    'memory',
    'cli',
    'runtime',
    'diagnostics',
    'security',
    'settings',
  ];

  for (const v of viewsToCheck) {
    const html = controlMod.renderView(v, st);
    assert.ok(!html.includes('<table'), `View "${v}" masih merender list <table> alih-alih grid kartu`);
    assert.ok(
      html.includes('damar-card-grid') || html.includes('cap-grid') || html.includes('provider-card-grid') || html.includes('model-card-grid') || html.includes('grafana-grid'),
      `View "${v}" wajib memakai kontainer grid kartu`
    );
    assert.ok(!html.includes('\u2014'), `View "${v}" tidak boleh memuat karakter em-dash`);
  }

  // Pengecualian owner 2026-12-15: Log bukan kartu. Segmen Log wajib tabel
  // terminal ringkas Waktu/Level/Sumber/Pesan dengan filter dan salin per baris.
  const logsHtml = controlMod.renderView('logs', st);
  assert.ok(logsHtml.includes('<table'), 'Segmen Log wajib merender tabel terminal, bukan kartu');
  for (const col of ['Waktu', 'Level', 'Sumber', 'Pesan']) {
    assert.ok(logsHtml.includes('>' + col + '<'), 'Tabel Log wajib punya kolom ' + col);
  }
  assert.ok(logsHtml.includes('data-log-level='), 'Log wajib punya filter level');
  assert.ok(logsHtml.includes('data-log-copy='), 'Log wajib punya tombol salin per baris');
  assert.ok(!logsHtml.includes('damar-card-grid'), 'Log tidak boleh kembali menjadi grid kartu');

  // Juga periksa sub-tab Agents pada Capabilities Hub
  st.capabilityFilter = 'Agents';
  const agentsHtml = controlMod.renderView('capabilities', st);
  assert.ok(!agentsHtml.includes('<table'), 'Sub-tab Agents tidak boleh memakai <table>');
  assert.ok(agentsHtml.includes('cap-grid') || agentsHtml.includes('damar-card-grid'), 'Sub-tab Agents wajib memakai grid kartu');

  // Periksa view terpisah: automations.js, cyber.js, mcp-harnesses.js
  const fakeHelpers = {
    escapeHtml: controlMod.escapeHtml,
    statusBadgeHtml: controlMod.statusBadgeHtml,
    pageHeader: (k, t, s, a) => `<header><h1>${t}</h1>${s || ''}${a || ''}</header>`,
    panel: (t, b) => `<section class="panel"><h2>${t}</h2>${b}</section>`,
    table: controlMod.cardTable || (() => '<table></table>'),
    cardGrid: controlMod.cardGrid,
    kv: (k, v) => `<div>${k}:${v}</div>`,
    kvList: (rows) => `<div>${rows.join('')}</div>`,
    mono: (v) => `<code>${v}</code>`,
    btn: (l, a) => `<button ${a || ''}>${l}</button>`,
    get: () => Promise.resolve({ ok: false }),
    post: () => Promise.resolve({ ok: false }),
    refresh: () => {},
  };

  automationsView.state.data = {
    available: true,
    generatedAt: Date.now(),
    status: { enabled: true, time: '07:00', running: true, lastSent: '2026-12-08' },
    briefs: [{ at: Date.now() - 3600000, outcome: 'COMPLETED', recipients: 2, chars: 540 }],
  };
  automationsView.state.lastLoad = Date.now();
  const autoHtml = automationsView.def.render(fakeHelpers);
  assert.ok(!autoHtml.includes('<table'), 'View Otomasi wajib memakai grid kartu, bukan <table>');
  assert.ok(autoHtml.includes('damar-card-grid'), 'View Otomasi menampilkan riwayat brief sebagai grid kartu');

  cyberView.state.data = {
    dcd: { available: true, generatedAt: Date.now(), counts: { active: 0, total: 2 }, incidents: [{ createdAt: Date.now() - 50000, riskLevel: 'LOW', state: 'RESOLVED', summary: 'Port scan diblokir' }] },
    werkudara: { totalRuns: 3, completed: 3, failed: 0, lastRunAt: Date.now() - 10000, runs: [{ createdAt: Date.now() - 10000, state: 'COMPLETED', task: 'PATROLI JARINGAN', outputPreview: 'Aman' }] },
    patroliTerbaru: { sistem: { createdAt: Date.now() - 20000, state: 'COMPLETED', task: 'PATROLI SISTEM', outputPreview: 'CPU normal', engine: 'llm', model: 'deepseek-flash' } },
    patroli: [{ createdAt: Date.now() - 20000, state: 'COMPLETED', task: 'PATROLI SISTEM', outputPreview: 'CPU normal' }],
    modePatroli: 'berkala',
    jadwalPatroli: { sistemMenit: 30, jaringanMenit: 30 },
  };
  cyberView.state.radar = { configured: false };
  cyberView.state.lastLoad = Date.now();
  const cyHtml = cyberView.def.render(fakeHelpers);
  assert.ok(!cyHtml.includes('<table'), 'View Damar Cyber wajib memakai grid kartu & panel Grafana, bukan <table>');
  assert.ok(cyHtml.includes('damar-card-grid'), 'View Damar Cyber merender patroli & insiden sebagai grid kartu');

  mcpHarnessesView.state.data = {
    daemonAvailable: true,
    endpoint: 'http://127.0.0.1:29623/mcp',
    entries: [],
    sessions: [
      { sessionId: 'mcp-1', clientName: 'claude-code', harness: 'claude-code', state: 'running', lastSeenAt: Date.now(), unreadNotifications: 0 },
      { sessionId: 'mcp-2', clientName: 'codex', harness: 'codex', state: 'connected', lastSeenAt: Date.now(), unreadNotifications: 0 },
    ],
    notifications: [],
    delegations: [],
  };
  mcpHarnessesView.state.lastLoad = Date.now();
  const mhHtml = mcpHarnessesView.def.render(fakeHelpers);
  assert.ok(mhHtml.includes('damar-card-grid'), 'Sesi worker MCP aktif dirender dalam grid kartu multi-kolom');
});

test('CONTROL 4: Data angka merender panel ala Grafana (Stat besar, Time-Series SVG dari titik berstempel waktu nyata, Gauge SVG dari rasio nyata, dan Stat jujur tanpa deret karangan bila tanpa riwayat waktu)', () => {
  controlMod.setLanguage('id');
  const st = makeRichState();

  // 1. Usage view dengan 3 sesi berstempel waktu -> punya panel Stat besar + Gauge percobaan (9359/10000) + Time-Series SVG nyata
  const usageHtml = controlMod.renderView('tasks', st);
  assert.ok(usageHtml.includes('grafana-panel'), 'Usage wajib menampilkan panel bergaya Grafana');
  assert.ok(usageHtml.includes('grafana-timeseries-svg'), 'Usage dengan >=2 sesi berstempel waktu wajib menampilkan grafik deret waktu SVG');
  assert.ok(usageHtml.includes('grafana-gauge-svg'), 'Usage dengan limit anggaran wajib menampilkan gauge SVG');
  assert.ok(usageHtml.includes('176.682.885') || usageHtml.includes('176,682,885') || usageHtml.includes('176.7M'), 'Angka total token dari API Core tampil akurat');

  // 2. Kejujuran tanpa riwayat waktu: bila hanya ada 0 sesi dan limit = null, DILARANG mengarang garis polyline/path deret waktu atau persentase gauge palsu!
  const stNoHistory = makeRichState();
  stNoHistory.core.sessions = { ok: true, status: 200, ms: 4, data: { sessions: [] } };
  stNoHistory.core.budget = {
    ok: true,
    status: 200,
    ms: 4,
    data: { mode: 'live', attempts: 12, totalTokens: 4800, blocked: false, usageReporting: {}, limits: { completions: null, maxTokens: null, totalTokens: null } },
  };
  stNoHistory.core.padmin.data.meter.limits = { completions: null, maxTokens: null, totalTokens: null };
  stNoHistory.logs = [];
  const honestUsageHtml = controlMod.renderView('tasks', stNoHistory);
  assert.ok(honestUsageHtml.includes('grafana-panel'), 'Tetap merender panel stat jujur ala Grafana');
  assert.ok(!honestUsageHtml.includes('data-timeseries-points='), 'Dilarang merender titik grafik deret waktu karangan saat riwayat sesi kosong');
  assert.ok(honestUsageHtml.includes('4.800') || honestUsageHtml.includes('4,800'), 'Menampilkan nilai kumulatif nyata 4.800 dari API Core');

  // 3. Runtime view: CPU 29.8% dan Memori 67.3% tampil sebagai Grafana Gauge SVG nyata
  const runtimeHtml = controlMod.renderView('runtime', st);
  assert.ok(runtimeHtml.includes('grafana-gauge-svg'), 'Runtime menampilkan gauge SVG untuk CPU% dan Memori%');
  assert.ok(runtimeHtml.includes('29.8%') || runtimeHtml.includes('29,8%'), 'Nilai CPU 29.8% dari Core tampil pada gauge');
  assert.ok(runtimeHtml.includes('67.3%') || runtimeHtml.includes('67,3%'), 'Nilai Memori 67.3% dari Core tampil pada gauge');

  // 4. Memory & Diagnostics menampilkan Grafana Stat + Bar-Gauge dari angka asli Core
  const memHtml = controlMod.renderView('memory', st);
  assert.ok(memHtml.includes('grafana-bargauge'), 'Memori menampilkan Grafana bar-gauge untuk distribusi memori nyata (episodic/procedural/semantic)');
  const diagHtml = controlMod.renderView('diagnostics', st);
  assert.ok(diagHtml.includes('grafana-bargauge') || diagHtml.includes('grafana-gauge-svg'), 'Diagnostik menampilkan panel Grafana latensi & kesehatan rute Core');
});

test('CONTROL 5: Kulit visual CSS (warna Obsidian & Champagne Gold, font, efek spotlight) tetap dipertahankan utuh', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../src/control/control.css'), 'utf8');
  assert.ok(css.includes('--bg-void: #040406;'), 'Token warna latar Obsidian utama tetap utuh');
  assert.ok(css.includes('--gold-bright: #f7df94;'), 'Token warna emas utama tetap utuh');
  assert.ok(css.includes('--gold-champagne: #e5c165;'), 'Token warna champagne tetap utuh');
  assert.ok(css.includes('--text-ivory: #f6f2e9;'), 'Token warna teks ivory tetap utuh');
  assert.ok(css.includes("--font-serif: 'Cormorant Garamond'"), 'Font serif Damar tetap utuh');
  assert.ok(css.includes("--font-mono: 'JetBrains Mono'"), 'Font monospace Damar tetap utuh');
  assert.ok(css.includes('.provider-card-grid') && css.includes('.model-card-grid') && css.includes('.damar-card-grid'), 'Kelas grid kartu terdefinisi di control.css');
  assert.ok(css.includes('.grafana-panel') && css.includes('.grafana-gauge-svg') && css.includes('.grafana-timeseries-svg'), 'Kelas panel Grafana memakai kulit visual Control di control.css');
});
