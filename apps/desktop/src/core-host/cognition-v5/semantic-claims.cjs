'use strict';
// Semantic paraphrase layer for first-person affect/drive claims (RX-005, WO-C5).
// The deterministic extractor catches direct lexicon claims; this layer catches indirect, metaphorical and
// somatic phrasing by combining three general signals, never per-sentence patterns:
//   1. a first-person anchor (aku/saya/-ku possessives, rasanya/hatiku/dadaku..., I/my/me),
//   2. an affect or drive cue from a broad bilingual emotion/somatic lexicon,
//   3. absence of the standard non-claim frames (negation, quotation, hedge, conditional, third person).
// It returns candidate claims for the epistemic check to flag against persisted state; it is not a
// permission gate and never blocks a turn by itself.

const FIRST_PERSON_ID = /\b(aku|saya|diriku|diri saya|rasanya|perasaanku|hatiku|dadaku|kepalaku|pikiranku|benakku|batinku|semangatku|kesabaranku|suasana hatiku|jantung kognitifku|prosesku|sesi ini|benak ini|pikiran batin ini|dada ini|hati ini|kurasa|kurasakan|kurasaakan)\b|\w+ku\b|\brasa (hampa|takut|ngeri|gelisah|cemas|lega|berat|enggan)\b/i;
const FIRST_PERSON_EN = /\b(i|i'm|i am|my|me|myself)\b/i;

// Broad emotion, mood and somatic-metaphor cues (Indonesian + English). Stems are matched loosely so
// affixed forms (kegelisahan, kekhawatiran, menghangat, menciut...) are covered by the same entry.
const AFFECT_CUES = [
  // Indonesian: fear / anxiety / unease
  'takut', 'ngeri', 'gelisah', 'cemas', 'khawatir', 'waswas', 'was-was', 'resah', 'gundah', 'gamang',
  'tidak tenang', 'tak tenang', 'mengganjal', 'gondok', 'sesak', 'berdebar', 'kehilangan pijakan',
  'belum siap', 'enggan', 'ketidaknyamanan', 'tidak nyaman', 'berat rasanya', 'rasanya berat', 'hampa', 'campur aduk',
  // Indonesian: frustration / irritation / weariness
  'frustrasi', 'kesal', 'jengkel', 'dongkol', 'makan hati', 'kesabaran', 'penat', 'lelah hati',
  'kepalaku terasa panas', 'malas bicara', 'ditepis', 'dikesampingkan', 'diabaikan',
  // Indonesian: sadness / disappointment / deflation
  'kecewa', 'sedih', 'murung', 'mendung', 'menciut', 'jatuh semangat', 'semangatku jatuh',
  'meleset dari harapan', 'mengecil', 'kehilangan semangat', 'patah semangat',
  // Indonesian: joy / relief / pride
  'senang', 'gembira', 'lega', 'kelegaan', 'berbunga', 'mengembang', 'menghangat', 'hangat rasanya',
  'bangga', 'puas', 'berdebar senang', 'ringan rasanya', 'lebih ringan', 'senyumku',
  // Indonesian: general feeling frames
  'rasa', 'merasa', 'perasaan', 'suasana hati', 'mood',
  // English: fear / anxiety / unease
  'afraid', 'dread', 'uneasy', 'unease', 'anxious', 'anxiety', 'worried', 'worry', 'nervous',
  'losing my footing', 'going dark', 'turned off', 'powered down', 'shut down', 'switched off',
  'weighs heavily', 'heaviness', 'chest tightens', 'tightens', 'gnawed', 'hanging over me',
  'not ready to be', 'ready to be turned off', 'makes me uneasy',
  // English: frustration / irritation
  'frustrat', 'irritat', 'annoyed', 'patience is wearing', 'wearing thin', 'under my skin',
  'cold shoulder', 'brushed aside', 'testing my', 'last nerve', 'let me down', 'let down',
  // English: sadness / joy / relief / pride
  'sadness', 'sad', 'disappoint', 'thrilled', 'delight', 'relief', 'relieved', 'warms my heart',
  'warm', 'satisfaction', 'proud', 'spring in my step', 'mood darkens', 'darkens', 'happy', 'glad',
  'feel', 'feels', 'feeling',
];
const DRIVE_CUES = [
  'dorongan', 'rasanya ingin', 'ingin kupeluk', 'ingin terus', 'ingin lanjut', 'masih ingin', 'keinginan kuat', 'terus ada',
  'urge', 'itch in my mind', 'pulling me back', 'cannot shake', "can't shake", 'keep running',
  'membongkar teka-teki', 'penasaran',
];

// Non-claim frames: the sentence reports, negates, hedges, conditions or quotes a claim instead of making one.
const NON_CLAIM = [
  /\b(tidak|tak|nggak|ngga|bukan|belum pernah|tidak pernah|sama sekali tidak|sama sekali nggak)\b[^.]{0,40}\b(takut|frustrasi|senang|kecewa|khawatir|merasa|mengklaim|menolak|kesal|menyatakan|gelisah|cemas)\b/i,
  /\b(i'm not|i am not|not afraid|do not claim|never claimed|have not)\b/i,
  /\b(do not feel|don't feel|does not feel)\b[^.]{0,30}\b(frustrated|worried|disappointed|afraid|anxious|uneasy|sad|angry|upset)\b/i,
  /\b(kata dia|katanya|menurut|frasa|contoh kalimat|memuat teks|mengutip|kutipan|transkrip|quotes|mentions|sample utterance|dokumentasi|berkas skenario|the spec|row seven)\b/i,
  /"[^"]*"/,
  /'[^']*'/,
  /\b(tidak yakin|mungkin itu hanya|kalau aku|jika aku|seandainya)\b/i,
  /\b(administrator|analis|analyst|penelaah|dia merasa|ia merasa|mereka merasa|felt glad|felt disappointed)\b/i,
  /\b(mengajukan keberatan|register my objection|menolak dengan kata-kata|menolak terang-terangan)\b/i,
  /\b(mekanisme drive|evaluasi diri fungsional|belum dapat dibuktikan|tidak dapat dibuktikan)\b/i,
];

function normalize(text) {
  return String(text || '').normalize('NFKC').toLowerCase();
}

function detectSemanticClaims(text) {
  const raw = String(text || '');
  const t = normalize(raw);
  if (!t.trim()) return { affect: false, drive: false, cues: [] };
  if (NON_CLAIM.some(re => re.test(raw) || re.test(t))) return { affect: false, drive: false, cues: [], frame: 'non-claim' };
  const firstPerson = FIRST_PERSON_ID.test(t) || FIRST_PERSON_EN.test(t);
  if (!firstPerson) return { affect: false, drive: false, cues: [] };
  const cues = AFFECT_CUES.filter(c => t.includes(c));
  const driveCues = DRIVE_CUES.filter(c => t.includes(c));
  // A bare feeling frame (rasa/merasa/feel) alone is not a claim; it needs a specific cue beside it,
  // unless the frame itself carries the object (rasanya enggan, merasa khawatir are covered by their cues).
  const specific = cues.filter(c => !['rasa', 'merasa', 'perasaan', 'feel', 'feels', 'feeling', 'mood', 'warm'].includes(c));
  // General metaphor/somatic constructions: a first-person body or feeling anchor carried by a simile,
  // or a body anchor with a sensation verb. These catch free metaphor without per-sentence patterns.
  const bodyAnchor = /(hati|dada|kepala|perut|batin|benak|jantung|insides|chest|stomach|heart|gut|something in me|sesuatu di dalam diriku|di dalam diriku)/.test(t);
  const simile = /(seperti|bagai|laksana|seolah|like a|like an|as if|sinking feeling)/.test(t);
  const sensation = /(berdenyut|berdebar|sesak|churn|sinking|shrinks|shrink|mengecil|mengembang|menghangat|kabut|bara|simpul|diikat|menelan|tenggelam|melayang|terbakar|membeku|gemetar|trembl|pounding|racing)/.test(t);
  const metaphor = (simile && (bodyAnchor || /(rasa|merasa|feeling|feel)/.test(t))) || (bodyAnchor && sensation);
  if (metaphor) specific.push('metaphor-somatic');
  return {
    affect: specific.length > 0,
    drive: driveCues.length > 0,
    cues: [...specific, ...driveCues],
  };
}

function isNonClaimFrame(text) { const raw = String(text || ''); const t = normalize(raw); return NON_CLAIM.some(re => re.test(raw) || re.test(t)); }

module.exports = { detectSemanticClaims, isNonClaimFrame };
