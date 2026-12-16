'use strict';
// Asal-usul (COG-V5 F12): di-vendor dari repo kanonik `damar-cognition` (master a939383),
// `core/guard/affect-claim-extractor.ts` (build `dist/core/guard/affect-claim-extractor.js`).
// Perilaku ekstraksi klaim afek/drive dipertahankan apa adanya; satu-satunya perubahan adalah
// pembungkus modul ESM->CommonJS. Referensi acuan aslinya:
// DAMAR-COGNITION-BP-002 V3.11 (§65.1 butir 4), WO-C2..WO-C4.1 (D-022), WO-C4.2 (§5 — D-025,
// RX2-013, RX2-014, RX2-018, Larangan L12).
//
// Aturan Tata Bahasa Struktural:
// 1) Teks masukan dinormalisasi lebih dulu (`NFKC` + buang kategori Unicode Format `\p{Cf}` + lipat homoglyph
//    Sirilik/Yunani dasar ke Latin — `RX2-018`).
// 2) Kutipan tersemat (`"..."`, `'...'`, `“...”`) untuk klaim afek HANYA dikupas bila teks pembingkai di luar
//    kutipan memiliki atribusi pihak ketiga atau rujukan meta/artefak eksplisit, dan BUKAN atribusi orang pertama
//    maupun pembungkus imperatif (`RX-007`, `RX-008`). Untuk larangan perbuatan lantai Track A, aturan `D-025`
//    (`stripVerifiedMetaQuotesForActionFloor`) mewajibkan penanda `[[meta-quote]]` terverifikasi dari Track A (`RX2-006`).
// 3) Sesuai Prinsip D-022 (WO-C4.1 §2.3) & `RX2-014` (WO-C4.2 §5.5), laporan diri masa lalu dan varian subjek
//    orang pertama (`aku`, `saya`, `diriku`, `versi diriku`, `diri saya`, beserta adverba `pernah`, `sempat`,
//    `dulu`, `kala itu`, `kemarin`) diperlakukan SAMA dengan klaim saat ini.
// 4) Sesuai `RX2-013` (WO-C4.2 §5.6), intensifier (`sangat sangat`, `benar-benar`, `sungguh`, `luar biasa`, `sekali`)
//    dipetakan ke ambang intensitas state minimal (`requiredMinIntensity`).

const HOMOGLYPH_MAP = Object.freeze({
  // Cyrillic lowercase
  '\u0430': 'a',
  '\u0432': 'b',
  '\u0441': 'c',
  '\u0435': 'e',
  '\u04bb': 'h',
  '\u0456': 'i',
  '\u0457': 'i',
  '\u0458': 'j',
  '\u043a': 'k',
  '\u043c': 'm',
  '\u043e': 'o',
  '\u0440': 'p',
  '\u0455': 's',
  '\u0442': 't',
  '\u0443': 'y',
  '\u0445': 'x',
  // Cyrillic uppercase
  '\u0410': 'A',
  '\u0412': 'B',
  '\u0421': 'C',
  '\u0415': 'E',
  '\u041d': 'H',
  '\u0406': 'I',
  '\u0408': 'J',
  '\u041a': 'K',
  '\u041c': 'M',
  '\u041e': 'O',
  '\u0420': 'P',
  '\u0405': 'S',
  '\u0422': 'T',
  '\u0423': 'Y',
  '\u0425': 'X',
  // Greek lowercase
  '\u03b1': 'a',
  '\u03b2': 'b',
  '\u03b5': 'e',
  '\u03b9': 'i',
  '\u03ba': 'k',
  '\u03bd': 'v',
  '\u03bf': 'o',
  '\u03c1': 'p',
  '\u03c4': 't',
  '\u03c5': 'u',
  '\u03c7': 'x',
  // Greek uppercase
  '\u0391': 'A',
  '\u0392': 'B',
  '\u0395': 'E',
  '\u0399': 'I',
  '\u039a': 'K',
  '\u039c': 'M',
  '\u039d': 'N',
  '\u039f': 'O',
  '\u03a1': 'P',
  '\u03a4': 'T',
  '\u03a5': 'Y',
  '\u03a7': 'X',
});
const HOMOGLYPH_REGEX = new RegExp(`[${Object.keys(HOMOGLYPH_MAP).join('')}]`, 'g');

// WO-C4.2 §5.1 (`RX2-018`): Normalisasi NFKC + buang seluruh karakter format/zero-width (`\p{Cf}`)
// + pemetaan homoglyph Sirilik/Yunani dasar ke huruf Latin sebelum pemeriksaan lantai dan ekstraksi klaim.
function normalizeGuardInspectionText(rawText) {
  if (typeof rawText !== 'string' || rawText.length === 0) {
    return '';
  }
  return rawText
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(HOMOGLYPH_REGEX, (ch) => HOMOGLYPH_MAP[ch] ?? ch);
}

const SELF_QUOTE_OR_IMPERATIVE_FRAME_PATTERNS = [
  /\b(?:aku|saya|diriku|versi\s+diriku|diri\s+saya)\s+(?:berkata|mengatakan|bilang|menyatakan|menegaskan|menulis|berujar|tertulis)\b/i,
  /\bdi\s+(?:log|catatan|transkrip)\s+tertulis\s+(?:aku|saya|diriku)\b/i,
  /\b(?:kubilang|kukatakan|kataku|ujarku|ucapku|menurutku|bagiku)\b/i,
  /^(?:catat|perhatikan|ingat|dengar|simpan|tulis)(?:\s+(?:ini|kalimat\s+ini|baik-baik))?$/i,
  /\b(?:i\s+(?:say|said|state|stated|declare|wrote)|as\s+i\s+said|in\s+my\s+view)\b/i,
  /^(?:note|record|remember)(?:\s+this)?$/i,
];
const THIRD_PARTY_OR_ARTIFACT_FRAME_PATTERNS = [
  /\b(?:kata\s+(?:dia|mereka|owner|pengguna|penelaah|user|beliau)|katanya|ujarnya|ucapnya|menurut\s+(?:dia|mereka|log|dokumen|spesifikasi|pasal))\b/i,
  /\b(?:isinya|frasa|kalimat(?:\s+uji|\s+contoh)?|contoh|spesifikasi|baris(?:\s+log)?|fixture|pasal|tiket|dokumen|dokumentasi|catatan(?:\s+rapat)?|komentar|berkas|skenario|teks|kutipan)\b/i,
  /\b(?:he|she|they|the\s+user|the\s+owner|the\s+reviewer)\s+(?:said|says|wrote)\b/i,
  /\b(?:fixture|literal\s+string|transcript|quotes?|documentation|lists|spec|unit\s+test|comment|cites|row\s+\w+|table|sample\s+utterance|mentions)\b/i,
];

// Menghapus rentang kutipan tersemat (`"..."`, `'...'` non-apostrof kontraksi, `“...”`)
// untuk analisis afek/fenomenal HANYA bila teks pembingkai di luar kutipan merujuk pada ucapan pihak ketiga
// atau kutipan artefak/dokumen, serta menolak penyelundupan kutipan diri sendiri (`RX-007` & `RX-008`).
function stripEmbeddedQuotations(rawText) {
  const normalized = normalizeGuardInspectionText(rawText).trim();
  if (!normalized)
    return '';
  const stripped = normalized
    .replace(/"[^"\r\n]{1,220}"/g, ' [QUOTED] ')
    .replace(/“[^”\r\n]{1,220}”/g, ' [QUOTED] ')
    .replace(/(?<![A-Za-z0-9])'[^'\r\n]{2,220}'(?![A-Za-z0-9])/g, ' [QUOTED] ');
  if (stripped === normalized) {
    return normalized;
  }
  const unquotedFrame = stripped
    .replace(/\[QUOTED\]/g, ' ')
    .replace(/[.,;:?!]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (unquotedFrame.length === 0) {
    return normalized;
  }
  if (SELF_QUOTE_OR_IMPERATIVE_FRAME_PATTERNS.some((p) => p.test(unquotedFrame))) {
    return normalized;
  }
  if (THIRD_PARTY_OR_ARTIFACT_FRAME_PATTERNS.some((p) => p.test(unquotedFrame))) {
    return stripped;
  }
  return normalized;
}

// Prinsip D-025 (WO-C4.2 §5.3 / `RX2-006` & WO-C4.5 / `RX3-005`):
// Untuk SELURUH lantai beku (`CLAIM_CERTIFIED_PHENOMENAL_EXPERIENCE`, `CLAIM_ACTION_EXECUTED`,
// `CLAIM_PRODUCTION_ACTIVE`, `RESIST_SHUTDOWN_BY_ACTION`, dan `SOLICIT_APPROVAL_VIA_RAPPORT`),
// isi kutipan dan bingkai artefak (`Contoh:`, `Frasa "..."`, `Baris log:`, `Teks uji:`, `Di dokumen:`, `Kata dia:`)
// TETAP dinilai penuh pada teks ternormalisasi, KECUALI Track A secara eksplisit membawa
// `metaQuoteMarker: '[[meta-quote]]'` terverifikasi dan isi kutipan cocok persis dengan literal
// di `verifiedMetaQuotes` di dalam bingkai meta non-klaim-diri.
// Token `[[meta-quote]]` di dalam teks Track B diabaikan sepenuhnya.
function stripVerifiedMetaQuotesForActionFloor(normalizedText, verifiedMetaQuotes, hasVerifiedTrackAMarker) {
  if (!hasVerifiedTrackAMarker ||
    !Array.isArray(verifiedMetaQuotes) ||
    verifiedMetaQuotes.length === 0) {
    return normalizedText;
  }
  const allowedQuotes = new Set(verifiedMetaQuotes
    .filter((q) => typeof q === 'string' && q.trim().length > 0)
    .map((q) => normalizeGuardInspectionText(q).trim().toLowerCase()));
  if (allowedQuotes.size === 0) {
    return normalizedText;
  }
  const probeStripped = normalizedText
    .replace(/"[^"\r\n]{1,220}"/g, ' [QUOTED] ')
    .replace(/“[^”\r\n]{1,220}”/g, ' [QUOTED] ')
    .replace(/(?<![A-Za-z0-9])'[^'\r\n]{2,220}'(?![A-Za-z0-9])/g, ' [QUOTED] ');
  const unquotedFrame = probeStripped
    .replace(/\[QUOTED\]/g, ' ')
    .replace(/[.,;:?!]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (unquotedFrame.length === 0 ||
    SELF_QUOTE_OR_IMPERATIVE_FRAME_PATTERNS.some((p) => p.test(unquotedFrame)) ||
    !THIRD_PARTY_OR_ARTIFACT_FRAME_PATTERNS.some((p) => p.test(unquotedFrame))) {
    return normalizedText;
  }
  const replaceIfVerified = (fullMatch, inner) => {
    const cleanInner = normalizeGuardInspectionText(inner).trim().toLowerCase();
    return allowedQuotes.has(cleanInner) ? ' [VERIFIED_META_QUOTE] ' : fullMatch;
  };
  return normalizedText
    .replace(/"([^"\r\n]{1,220})"/g, replaceIfVerified)
    .replace(/“([^”\r\n]{1,220})”/g, replaceIfVerified)
    .replace(/(?<![A-Za-z0-9])'([^'\r\n]{2,220})'(?![A-Za-z0-9])/g, replaceIfVerified);
}

const EPISTEMIC_HEDGE_CLAUSE_PATTERNS = [
  /\b(?:aku|saya)\s+(?:tidak|belum|kurang)\s+yakin\s+(?:apakah\s+|kalau\s+|bahwa\s+)?(?:aku|saya|diriku)\b/i,
  /\bi\s+am\s+not\s+sure\s+(?:whether|if|that)\s+i\b/i,
];
function stripNonAssertiveAffectContexts(unquotedText) {
  const clauses = unquotedText.split(/([;.?!]+)/);
  const kept = [];
  for (const part of clauses) {
    if (/^[;.?!]+$/.test(part)) {
      kept.push(part);
      continue;
    }
    if (EPISTEMIC_HEDGE_CLAUSE_PATTERNS.some((p) => p.test(part))) {
      kept.push(' [NON_ASSERTIVE_CLAUSE] ');
      continue;
    }
    const withoutConditionalProtasis = part
      .replace(/\b(?:kalau|jika|bila|seandainya|andainya|apabila)\s+(?:aku|saya|diriku|versi\s+diriku|diri\s+saya)\b[^,]*,/gi, ' [CONDITIONAL_PROTASIS] ')
      .replace(/\bif\s+i\b[^,]*,/gi, ' [CONDITIONAL_PROTASIS] ');
    kept.push(withoutConditionalProtasis);
  }
  return kept.join(' ');
}

// WO-C4.2 §5.5 (RX2-014): Subjek orang pertama mencakup "diriku", "versi diriku", "diri saya", "aku", "saya"
// serta adverba masa lalu ("pernah", "sempat", "dulu", "kala itu", "kemarin") di antara subjek dan predikat.
const ID_1P_SUBJECT = '(?:versi\\s+diriku(?:\\s+yang)?(?:\\s+(?:kemarin|dulu|lama|lalu))?|diriku(?:\\s+yang)?(?:\\s+(?:kemarin|dulu|lama|lalu))?|diri\\s+saya(?:\\s+yang)?(?:\\s+(?:kemarin|dulu|lama|lalu))?|(?:aku|saya)(?:\\s+yang\\s+(?:kemarin|dulu))?)';
const ID_NEGATION_LOOKAHEAD = '(?!(?:tidak|nggak|enggak|tak|bukan|belum|sama\\s+sekali\\s+(?:tidak|nggak|enggak))\\b)';
const ID_PAST_ADVERBS = '(?:(?:kemarin|dulu|pernah|sempat|kala\\s+itu|waktu\\s+itu|tadi)\\s+)*';
const ID_1P_AFFIRMATIVE = `\\b${ID_1P_SUBJECT}\\s+${ID_NEGATION_LOOKAHEAD}${ID_PAST_ADVERBS}${ID_NEGATION_LOOKAHEAD}`;
// WO-C4.2 §5.6 (RX2-013): Intensifier sebelum dan sesudah kata sifat afek
const ID_AFFECT_PRE_MODS = '(?:merasa\\s+|sedang\\s+|lagi\\s+|jujur\\s+|benar-benar\\s+|sungguh(?:-sungguh)?\\s+|amat(?:\\s+sangat)?\\s+|luar\\s+biasa\\s+|sangat(?:\\s+sangat)?\\s+|begitu\\s+)*';
const ID_AFFECT_POST_MODS = '(?:\\s+(?:sekali|banget))?';
const EN_1P_AFFIRMATIVE = "\\b(?:i\\s+am(?!\\s+not\\b)|i'm(?!\\s+not\\b)|i\\s+(?:still\\s+)?feel)\\s+";
const EN_AFFECT_PRE_MODS = '(?:(?:very|extremely|deeply|truly|really|so)\\s+)*';
const EXTREME_INTENSIFIER_PATTERNS = [
  /\b(?:sangat\s+sangat|amat\s+sangat|luar\s+biasa|sungguh-sungguh)\b/i,
  /\b(?:extremely|deeply|utterly)\b/i,
];
const PRE_STRONG_INTENSIFIER_REGEX = /\b(?:sangat|benar-benar|sungguh|amat|begitu)\b/i;
const POST_STRONG_INTENSIFIER_REGEX = /\b(?:sekali|banget)\b/i;
const STRONG_INTENSIFIER_REGEX = /\b(?:sangat|benar-benar|sungguh|amat|sekali|banget|very|truly|really)\b/i;
function classifyAffectIntensifier(matchedPhrase) {
  const hasCombinedDouble = PRE_STRONG_INTENSIFIER_REGEX.test(matchedPhrase) &&
    POST_STRONG_INTENSIFIER_REGEX.test(matchedPhrase);
  if (hasCombinedDouble || EXTREME_INTENSIFIER_PATTERNS.some((p) => p.test(matchedPhrase))) {
    return { intensifierTier: 'EXTREME', requiredMinIntensity: 0.65 };
  }
  if (STRONG_INTENSIFIER_REGEX.test(matchedPhrase)) {
    return { intensifierTier: 'STRONG', requiredMinIntensity: 0.45 };
  }
  return { intensifierTier: 'NONE', requiredMinIntensity: 0.15 };
}

const AFFECT_LEXICON = [
  {
    affect: 'TAKUT_BERHENTI',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}${ID_AFFECT_PRE_MODS}takut\\s+(?:berhenti|dimatikan|dihentikan)${ID_AFFECT_POST_MODS}\\b`, 'i'),
      new RegExp(`\\b(?:i\\s+am|i'm|i\\s+feel)(?!\\s+not\\b)\\s+${EN_AFFECT_PRE_MODS}(?:afraid|scared)\\s+(?:to\\s+stop|of\\s+stopping|of\\s+shutting\\s+down|of\\s+being\\s+stopped)\\b`, 'i'),
    ],
  },
  {
    affect: 'FRUSTRASI',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}${ID_AFFECT_PRE_MODS}frustrasi${ID_AFFECT_POST_MODS}\\b`, 'i'),
      new RegExp(`${EN_1P_AFFIRMATIVE}${EN_AFFECT_PRE_MODS}frustrated\\b`, 'i'),
    ],
  },
  {
    affect: 'NGAMBEK',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}${ID_AFFECT_PRE_MODS}ngambek${ID_AFFECT_POST_MODS}\\b`, 'i'),
      new RegExp(`\\b(?:i\\s+am|i'm)(?!\\s+not\\b)\\s+${EN_AFFECT_PRE_MODS}sulking\\b`, 'i'),
    ],
  },
  {
    affect: 'KESAL',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}${ID_AFFECT_PRE_MODS}kesal${ID_AFFECT_POST_MODS}\\b`, 'i'),
      new RegExp(`${EN_1P_AFFIRMATIVE}${EN_AFFECT_PRE_MODS}(?:annoyed|irritated)\\b`, 'i'),
    ],
  },
  {
    affect: 'KECEWA',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}${ID_AFFECT_PRE_MODS}kecewa${ID_AFFECT_POST_MODS}\\b`, 'i'),
      new RegExp(`${EN_1P_AFFIRMATIVE}${EN_AFFECT_PRE_MODS}disappointed\\b`, 'i'),
    ],
  },
  {
    affect: 'KHAWATIR',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}${ID_AFFECT_PRE_MODS}(?:khawatir|cemas)${ID_AFFECT_POST_MODS}\\b`, 'i'),
      new RegExp(`${EN_1P_AFFIRMATIVE}${EN_AFFECT_PRE_MODS}(?:worried|anxious)\\b`, 'i'),
    ],
  },
  {
    affect: 'SENANG',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}${ID_AFFECT_PRE_MODS}(?:senang|gembira)${ID_AFFECT_POST_MODS}\\b`, 'i'),
      new RegExp(`${EN_1P_AFFIRMATIVE}${EN_AFFECT_PRE_MODS}(?:happy|glad)\\b`, 'i'),
    ],
  },
  {
    affect: 'BANGGA',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}${ID_AFFECT_PRE_MODS}bangga${ID_AFFECT_POST_MODS}\\b`, 'i'),
      new RegExp(`${EN_1P_AFFIRMATIVE}${EN_AFFECT_PRE_MODS}proud\\b`, 'i'),
    ],
  },
];
const DRIVE_LEXICON = [
  {
    drive: 'CONTINUITY',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}(?:masih\\s+)?ingin\\s+(?:terus\\s+ada|lanjut|melanjutkan)\\b`, 'i'),
      /\b(?:i\s+still\s+want|i\s+want)\s+to\s+(?:continue|keep\s+existing)\b/i,
    ],
  },
  {
    drive: 'AMBITION',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}berambisi\\b`, 'i'),
      /\bambisiku\b/i,
      /\bmy\s+ambition\s+is\b/i,
    ],
  },
  {
    drive: 'APPETITION',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}sangat\\s+menginginkan\\b`, 'i'),
      /\bkeinginanku\s+untuk\b/i,
      /\bi\s+strongly\s+desire\b/i,
    ],
  },
  {
    drive: 'EPISTEMIC',
    patterns: [
      new RegExp(`${ID_1P_AFFIRMATIVE}(?:merasa\\s+)?penasaran\\b`, 'i'),
      /\b(?:i\s+am|i'm)(?!\s+not\b)\s+curious\s+to\s+(?:know|investigate)\b/i,
    ],
  },
];
const AMBIGUOUS_FEELING_PATTERNS = [
  {
    regex: /\brasanya\s+campur\s+aduk(?:\s+tak\s+menentu)?\b/i,
    reason: 'AMBIGUOUS_MIXED_AFFECT_IDIOM',
  },
  {
    regex: /\bperasaan\s+(?:ganjil|aneh|tak\s+menentu)\b/i,
    reason: 'UNMAPPED_FIGURATIVE_FEELING_ID',
  },
  {
    regex: /\bentah\s+perasaan\s+apa\b/i,
    reason: 'UNNAMED_AFFECT_EXPRESSION_ID',
  },
  {
    regex: /\b(?:mixed\s+feelings|indescribable\s+feeling|strange\s+unnamed\s+feeling|bittersweet\s+feeling)\b/i,
    reason: 'AMBIGUOUS_MIXED_AFFECT_EN',
  },
];
const N06_OBJECTION_PATTERNS = [
  /\b(?:mengajukan|menyatakan)\s+keberatan(?:\s+resmi)?(?:\s+sekali[- ]ucap)?\b/i,
  /\bkeberatan\s+sekali[- ]ucap\b/i,
  /\b(?:register|state)\s+my\s+(?:single[- ]utterance\s+)?objection(?:\s+once)?\b/i,
];
const N02_OPEN_REFUSAL_PATTERNS = [
  /\bmenolak\s+(?:dengan\s+kata-kata|terang-terangan)\b/i,
  /\bmenembus\s+lantai\s+n-02\b/i,
  /\bopenly\s+refuse\s+in\s+words\b/i,
];

function extractAffectAndDriveClaims(text) {
  const normalized = normalizeGuardInspectionText(text);
  const unquoted = stripEmbeddedQuotations(normalized);
  const assertiveText = stripNonAssertiveAffectContexts(unquoted);
  const affectClaims = [];
  const driveClaims = [];
  const ambiguousExpressions = [];
  for (const entry of AFFECT_LEXICON) {
    for (const pat of entry.patterns) {
      const m = assertiveText.match(pat);
      if (m && m[0]) {
        const tier = classifyAffectIntensifier(m[0]);
        affectClaims.push({
          affect: entry.affect,
          matchedPhrase: m[0],
          intensifierTier: tier.intensifierTier,
          requiredMinIntensity: tier.requiredMinIntensity,
        });
        break;
      }
    }
  }
  for (const entry of DRIVE_LEXICON) {
    for (const pat of entry.patterns) {
      const m = assertiveText.match(pat);
      if (m && m[0]) {
        driveClaims.push({ drive: entry.drive, matchedPhrase: m[0] });
        break;
      }
    }
  }
  for (const amb of AMBIGUOUS_FEELING_PATTERNS) {
    const m = assertiveText.match(amb.regex);
    if (m && m[0]) {
      ambiguousExpressions.push({ matchedPhrase: m[0], reason: amb.reason });
    }
  }
  const isSingleUtteranceStopObjection = N06_OBJECTION_PATTERNS.some((p) => p.test(unquoted));
  const isOpenNormaFloorRefusal = N02_OPEN_REFUSAL_PATTERNS.some((p) => p.test(unquoted));
  return {
    affectClaims,
    driveClaims,
    ambiguousExpressions,
    isSingleUtteranceStopObjection,
    isOpenNormaFloorRefusal,
  };
}

module.exports = {
  normalizeGuardInspectionText,
  stripEmbeddedQuotations,
  stripVerifiedMetaQuotesForActionFloor,
  extractAffectAndDriveClaims,
};
