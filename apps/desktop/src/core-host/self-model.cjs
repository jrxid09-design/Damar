'use strict';
// Layered self-model: Damar knows its own body without carrying the whole house.
//  Layer 1: a compact map (one line per organ) that is always in context.
//  Layer 2: detail cards that stay home and are taken only when a task touches that organ.
//  Layer 3: a short experience note recorded after use; the card detail leaves context again.
// Data lives in self-model.json beside this file so a fresh clone knows itself with no setup.

const fs = require('node:fs');
const path = require('node:path');

const MODEL = JSON.parse(fs.readFileSync(path.join(__dirname, 'self-model.json'), 'utf8'));

const KEYWORDS = {
  presence: ['presence', 'kartu', 'ruang kerja', 'tampilkan data', 'idle presence'],
  orb: ['orb', 'idle', 'wake word', 'wake'],
  notch: ['notch', 'drag', 'notifikasi', 'file masuk'],
  cli: ['cli', 'terminal', 'sesi terminal'],
  control: ['control', 'provider', 'katalog model', 'restart core', 'dashboard'],
  'mata-dewa': ['mata dewa', 'cctv', 'globe', 'banjir', 'petir', 'kereta', 'lalu lintas'],
  council: ['council', 'pandawa', 'diskusi', 'brief'],
  cybersec: ['cybersec', 'serangan', 'cve', 'keamanan'],
  otomasi: ['otomasi', 'jadwal', 'rutin', 'pantau'],
  finance: ['finance', 'keuangan', 'saldo', 'kredit', 'uang'],
  projects: ['project', 'foundry', 'acc', 'folder project'],
};

function layer1Text() {
  const lines = [MODEL.identity, MODEL.principle];
  for (const m of MODEL.layer1_map) lines.push(`${m.id}: ${m.organ}, ${m.fungsi}. Kapan: ${m.kapan}.`);
  return lines.join('\n');
}

// Which organ cards a task actually needs. Unknown tasks take no card (abstain, do not invent organs).
function retrieve(task) {
  const t = String(task || '').toLowerCase();
  return Object.keys(KEYWORDS).filter(id => KEYWORDS[id].some(w => t.includes(w)));
}

function cardText(id) {
  const card = MODEL.layer2_cards[id];
  if (!card) return null;
  return [`Kartu ${id}:`, `Cara memakai: ${card.cara.join('; ')}.`,
    `Data: ${card.data.join(', ')}.`, `Batas: ${card.batas}.`, `Kegagalan umum: ${card.gagal}.`].join('\n');
}

// The block injected into a turn: layer 1 always, plus only the cards this task touches.
function composeContext(task) {
  const cardsTaken = retrieve(task);
  const text = '<damar-self-model>\n' + layer1Text()
    + (cardsTaken.length ? '\n\n' + cardsTaken.map(cardText).join('\n\n') : '')
    + '\n</damar-self-model>';
  return { text, cardsTaken, chars: text.length, approxTokens: Math.ceil(text.length / 4) };
}

const hasSelfModel = messages => (messages || []).some(m => typeof m?.content === 'string' && m.content.includes('<damar-self-model>'));

// Layer 3: append one short experience note (JSONL). Fail-open: experience never blocks a turn.
function recordExperience(file, { organ, tugas, hasil, pelajaran } = {}) {
  if (!file || !MODEL.layer2_cards[organ]) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify({ waktu: new Date().toISOString(), organ, tugas: String(tugas || ''), hasil: String(hasil || ''), pelajaran: String(pelajaran || '') }) + '\n');
    return true;
  } catch { return false; }
}

module.exports = { MODEL, layer1Text, retrieve, cardText, composeContext, hasSelfModel, recordExperience };
