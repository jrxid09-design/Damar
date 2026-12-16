'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { ORGANS, organAction, parseOpenOrganCommand } = require('../src/core-host/organ-open.cjs');

describe('Perintah buka organ Damar', () => {
  it('buka cybersec pantauan langsung membuka panel, bukan menjelaskan', () => {
    const a = parseOpenOrganCommand('buka cybersec mau lihat pantauan langsung');
    assert.equal(a.organ, 'cybersec');
    assert.equal(a.action, 'workspace');
    assert.equal(a.workspace, 'dcd');
  });

  it('semua organ terpetakan ke aksi UI yang tepat', () => {
    const cases = {
      'buka presence': ['presence', 'presence', null],
      'masuk ke orb': ['orb', 'orb', null],
      'tampilkan notch': ['notch', 'notch', null],
      'buka cli': ['cli', 'cli', null],
      'buka control': ['control', 'control', null],
      'buka mata dewa': ['mata-dewa', 'workspace', 'matadewa'],
      'buka council': ['council', 'workspace', 'missions'],
      'bukain cybersec sekarang': ['cybersec', 'workspace', 'dcd'],
      'tampilkan otomasi': ['otomasi', 'workspace', 'otomasi'],
      'lihat finance': ['finance', 'workspace', 'money'],
      'open projects': ['projects', 'workspace', 'developer'],
      'damar tolong buka panel cybersec': ['cybersec', 'workspace', 'dcd'],
    };
    for (const [text, [organ, action, workspace]] of Object.entries(cases)) {
      const a = parseOpenOrganCommand(text);
      assert.ok(a, text);
      assert.deepEqual([a.organ, a.action, a.workspace], [organ, action, workspace], text);
    }
    assert.deepEqual(Object.keys(ORGANS).sort(), ['cli', 'control', 'council', 'cybersec', 'finance', 'mata-dewa', 'notch', 'orb', 'otomasi', 'presence', 'projects']);
  });

  it('pertanyaan, penjelasan, negasi, dan tugas bukan perintah buka', () => {
    for (const text of [
      'jelaskan cybersec',
      'apa itu finance',
      'bagaimana council bekerja',
      'jangan buka notch',
      'buka diskusi council tentang energi',
      'buka file finance kemarin',
      'cek status cybersec',
      'halo apa kabar',
      'buka',
      '',
    ]) assert.equal(parseOpenOrganCommand(text), null, text);
  });

  it('organAction menolak organ tak dikenal dan membawa id dedupe', () => {
    assert.equal(organAction('tidak-ada'), null);
    assert.equal(organAction('cybersec', 'ui-1').id, 'ui-1');
  });

  it('Mata Dewa opens monitoring immediately and starts the globe once across renders', async () => {
    const html = fs.readFileSync(path.join(__dirname, '../src/presence/renderer/idle_present.html'), 'utf8');
    const start = html.indexOf("if (key === 'matadewa') {");
    const body = html.slice(start, html.indexOf('const connectedNow', start));
    let starts = 0;
    const stage = {querySelector:()=>null};
    const presenceTruth = {matadewa:{areas:[{name:'Jakarta'}]}};
    const context = {window:{},stage,presenceTruth,currentWorkspace:'matadewa',esc:String,key:'matadewa',
      renderWorkspaceContent:()=>{},canonicalAdapter:{request:(url,method)=>{
        if(method==='POST') starts++;
        return new Promise(()=>{});
      }}};
    const run = () => require('node:vm').runInNewContext('(function(){'+body+'})()',context);
    run();run();
    assert.match(stage.innerHTML,/Jakarta/);
    assert.doesNotMatch(stage.innerHTML,/Jalankan Mata Dewa/);
    assert.equal(starts,1);
    presenceTruth.godsEye={running:true,url:'http://127.0.0.1:5199'};
    run();
    assert.match(stage.innerHTML,/id="godsEyeFrame"/);
  });

  it('jalur aksi UI terpasang di Presence, Core, dan tool Damar', () => {
    const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    const main = read('src/presence/main.cjs');
    assert.ok(main.includes('parseOpenOrganCommand'), 'broker Presence memparse intent buka');
    assert.ok(main.includes('presence-ui-action.json'), 'sinyal aksi UI dari Core dikonsumsi Presence');
    const renderer = read('src/presence/renderer/idle_present.html');
    assert.ok(renderer.includes('executeOrganOpen'), 'renderer mengeksekusi aksi buka organ');
    assert.ok(renderer.includes('damar-ui-action'), 'renderer mendengar aksi UI');
    const tools = read('src/core-host/workspace-tools.cjs');
    assert.ok(tools.includes("name: 'organ_open'"), 'tool organ_open terdaftar');
    const routes = read('src/core-host/r9-routes.cjs');
    assert.ok(routes.includes('/api/r9/presence/open-organ'), 'endpoint aksi UI Core ada');
  });
});
