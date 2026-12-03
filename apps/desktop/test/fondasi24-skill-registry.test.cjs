'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSkillCatalog, BUILTIN_DIR, localLibraryDir } = require('../src/core-host/skill-catalog.cjs');
const { createR9Routes } = require('../src/core-host/r9-routes.cjs');

test('Fondasi24 WS2: registry skill Core mengindeks bundle builtin + library lokal secara idempoten, GET /api/r9/skills & skill_load bekerja', async (t) => {
  // 1. Uji isolasi pada folder sementara (builtin + local) untuk verifikasi deterministik
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'damar-ws2-skills-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const bDir = path.join(tmp, 'builtin');
  const lDir = path.join(tmp, 'local');
  fs.mkdirSync(path.join(bDir, 'alpha-skill'), { recursive: true });
  fs.writeFileSync(path.join(bDir, 'alpha-skill', 'SKILL.md'), '---\nname: alpha-skill\ndescription: Skill bawaan alpha\n---\nInstruksi alpha penuh.\n');
  fs.mkdirSync(path.join(lDir, 'beta-skill'), { recursive: true });
  fs.writeFileSync(path.join(lDir, 'beta-skill', 'SKILL.md'), '---\nname: beta-skill\ndescription: Skill library lokal beta\n---\nInstruksi beta penuh.\n');

  const catalog = createSkillCatalog({ dirs: [bDir], localDirs: [lDir] });
  const w1 = catalog.warmIndex();
  const w2 = catalog.warmIndex();
  assert.deepEqual(w1, { builtin: 1, local: 1, total: 2 });
  assert.deepEqual(w2, w1);

  // Verifikasi skill_load tetap memuat isi penuh SKILL.md
  const loadedA = catalog.load(null, 'alpha-skill');
  assert.ok(loadedA && loadedA.body.includes('Instruksi alpha penuh'));
  const loadedB = catalog.load(null, 'beta-skill');
  assert.ok(loadedB && loadedB.body.includes('Instruksi beta penuh'));

  // 2. Uji rute GET /api/r9/skills pada createR9Routes
  const r9Dir = path.join(tmp, 'r9');
  fs.mkdirSync(r9Dir, { recursive: true });
  const ownerToken = 'owner-ws2-token-1234567890abcdef';
  const r9 = createR9Routes({
    directory: r9Dir,
    credentials: { owner: ownerToken, requester: 'req-token-1234567890abcdef' },
    hub: { run: async () => ({}) },
    registry: { view: () => ({ providers: [] }) },
    canonicalUsageToday: () => null,
    skillCatalog: catalog,
  });

  async function callR9(reqUrl) {
    let status = 0;
    let bodyText = '';
    const req = {
      method: 'GET',
      url: reqUrl,
      headers: { authorization: 'Bearer ' + ownerToken },
      socket: { localAddress: '127.0.0.1', localPort: 29623 },
    };
    const res = {
      writeHead: (s) => { status = s; },
      end: (b) => { bodyText = b ? String(b) : ''; },
    };
    await r9(req, res, new URL('http://127.0.0.1:29623' + reqUrl));
    return { status, json: JSON.parse(bodyText) };
  }

  const allRes = await callR9('/api/r9/skills?limit=50&offset=0');
  assert.equal(allRes.status, 200);
  assert.equal(allRes.json.success, true);
  assert.equal(allRes.json.data.total, 2);
  assert.equal(allRes.json.data.counts.builtin, 1);
  assert.equal(allRes.json.data.counts.local, 1);
  assert.equal(allRes.json.data.items.length, 2);
  // Tidak menggandakan isi berkas (body tidak ikut di daftar registry)
  assert.equal(allRes.json.data.items[0].body, undefined);

  const qRes = await callR9('/api/r9/skills?q=beta&source=local');
  assert.equal(qRes.status, 200);
  assert.equal(qRes.json.data.filteredTotal, 1);
  assert.equal(qRes.json.data.items[0].name, 'beta-skill');
  assert.equal(qRes.json.data.items[0].origin, 'local');
});

test('Fondasi24 WS2: bundle builtin nyata (apps/desktop/skills) + library user terindeks > 0', () => {
  const realCatalog = createSkillCatalog({ dirs: [BUILTIN_DIR], localDirs: [localLibraryDir()] });
  const list = realCatalog.registryList(null, { limit: 10, offset: 0 });
  assert.ok(list.counts.builtin > 0, 'Bundle builtin harus terindeks > 0');
  assert.ok(list.total >= list.counts.builtin, 'Total harus >= builtin');
  assert.ok(list.items.length > 0 && list.items.length <= 10);
  const firstSkill = list.items[0];
  const loaded = realCatalog.load(null, firstSkill.name);
  assert.ok(loaded && loaded.body && loaded.body.length > 0, 'skill_load harus tetap memuat skill pertama');
});
