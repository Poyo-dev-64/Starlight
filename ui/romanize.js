// Offline, zero-dependency multi-script romanizer for lyrics
// Supports Hindi/Indic (Devanagari, Bengali, Gurmukhi, Gujarati, Tamil),
// Japanese (Hiragana, Katakana, lyric Kanji), Korean (Hangul + liaison),
// Chinese (Mandarin Pinyin via ICU collation anchors + lyric polyphones),
// Cyrillic, Greek, Arabic/Persian/Urdu, and Thai.

const NON_LATIN_RE = /[^\u0000-\u024F\u1E00-\u1EFF\u2000-\u206F]/;
const KANA_RE = /[\u3040-\u30FF]/;
const CJK_RE = /[\u4E00-\u9FFF]/;
const HIRA_PARTICLES_STRICT = new Set(['を', 'の']);
const HIRA_PARTICLES_LONG = new Set(['は', 'が', 'に', 'で', 'へ', 'も']);
const DIGRAPH_STARTS = new Set(['sh', 'ch', 'th', 'kh', 'gh', 'ph', 'bh', 'dh', 'zh', 'ng', 'ny', 'ky', 'gy', 'ry', 'my', 'hy', 'by', 'py', 'ts']);

function splitLongRomanizedToken(token) {
  if (!token || token.length <= 14) return [token];
  const out = [];
  let start = 0;
  const len = token.length;
  while (len - start > 14) {
    let splitAt = -1;
    const targetMin = start + 5;
    const targetMax = Math.min(len - 4, start + 10);
    for (let j = targetMax; j >= targetMin; j--) {
      const prev = token[j - 1].toLowerCase();
      const cur = token[j].toLowerCase();
      if ('aeiou'.includes(prev) && !'aeiou'.includes(cur)) {
        const twoBack = token.slice(j - 2, j).toLowerCase();
        if (DIGRAPH_STARTS.has(twoBack)) continue;
        splitAt = j;
        break;
      }
    }
    if (splitAt === -1) {
      splitAt = Math.min(len - 4, start + 8);
    }
    out.push(token.slice(start, splitAt));
    start = splitAt;
  }
  if (start < len) out.push(token.slice(start));
  return out.filter(Boolean);
}

// --- 1. Indic Abugidas (Devanagari / Hindi, Bengali, Punjabi, Gujarati, Tamil) ---

const INDIC_SCRIPTS = {
  devanagari: {
    start: 0x0900,
    end: 0x097f,
    virama: '\u094d',
    nukta: '\u093c',
    dropFinalSchwa: true,
    labials: 'पफबभम',
    vowels: {
      'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo',
      'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o', 'ऍ': 'e',
    },
    matras: {
      'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
      'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e', 'ू': 'oo',
    },
    consonants: {
      'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
      'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny',
      'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
      'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
      'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
      'य': 'y', 'र': 'r', 'ल': 'l', 'ळ': 'l', 'व': 'v',
      'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
      'क़': 'q', 'ख़': 'kh', 'ग़': 'gh', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f', 'य़': 'y',
    },
    nuktaMap: {
      'क': 'q', 'ख': 'kh', 'ग': 'gh', 'ज': 'z', 'ड': 'r', 'ढ': 'rh', 'फ': 'f', 'य': 'y',
    },
    signs: { 'ं': 'n', 'ँ': 'n', 'ः': 'h', 'ऽ': "'" },
    digits: '०१२३४५६७८९',
    conjuncts: { 'क्ष': 'ksh', 'त्र': 'tr', 'ज्ञ': 'gy', 'श्र': 'shr' },
  },
  bengali: {
    start: 0x0980,
    end: 0x09ff,
    virama: '\u09cd',
    nukta: '\u09bc',
    dropFinalSchwa: true,
    labials: 'পফবভম',
    vowels: {
      'অ': 'o', 'আ': 'a', 'ই': 'i', 'ঈ': 'ee', 'উ': 'u', 'ঊ': 'oo',
      'ঋ': 'ri', 'এ': 'e', 'ঐ': 'oi', 'ও': 'o', 'ঔ': 'ou',
    },
    matras: {
      'া': 'a', 'ি': 'i', 'ী': 'ee', 'ু': 'u', 'ূ': 'oo', 'ৃ': 'ri',
      'ে': 'e', 'ৈ': 'oi', 'ো': 'o', 'ৌ': 'ou',
    },
    consonants: {
      'ক': 'k', 'খ': 'kh', 'গ': 'g', 'ঘ': 'gh', 'ঙ': 'ng',
      'চ': 'ch', 'ছ': 'chh', 'জ': 'j', 'ঝ': 'jh', 'ঞ': 'n',
      'ট': 't', 'ঠ': 'th', 'ড': 'd', 'ঢ': 'dh', 'ণ': 'n',
      'ত': 't', 'থ': 'th', 'দ': 'd', 'ধ': 'dh', 'ন': 'n',
      'প': 'p', 'ফ': 'ph', 'ব': 'b', 'ভ': 'bh', 'ম': 'm',
      'য': 'j', 'র': 'r', 'ল': 'l', 'শ': 'sh', 'ষ': 'sh', 'স': 's', 'হ': 'h',
      'ড়': 'r', 'ঢ়': 'rh', 'য়': 'y',
    },
    nuktaMap: { 'ড': 'r', 'ঢ': 'rh', 'য': 'y' },
    signs: { 'ং': 'ng', 'ঁ': 'n', 'ঃ': 'h', 'ৎ': 't' },
    digits: '০১২৩৪৫৬৭৮৯',
    conjuncts: { 'ক্ষ': 'kkh' },
  },
  gurmukhi: {
    start: 0x0a00,
    end: 0x0a7f,
    virama: '\u0a4d',
    nukta: '\u0a3c',
    dropFinalSchwa: true,
    labials: 'ਪਫਬਭਮ',
    vowels: {
      'ਅ': 'a', 'ਆ': 'aa', 'ਇ': 'i', 'ਈ': 'ee', 'ਉ': 'u', 'ਊ': 'oo',
      'ਏ': 'e', 'ਐ': 'ai', 'ਓ': 'o', 'ਔ': 'au',
    },
    matras: {
      'ਾ': 'aa', 'ਿ': 'i', 'ੀ': 'ee', 'ੁ': 'u', 'ੂ': 'oo',
      'ੇ': 'e', 'ੈ': 'ai', 'ੋ': 'o', 'ੌ': 'au',
    },
    consonants: {
      'ਕ': 'k', 'ਖ': 'kh', 'ਗ': 'g', 'ਘ': 'gh', 'ਙ': 'ng',
      'ਚ': 'ch', 'ਛ': 'chh', 'ਜ': 'j', 'ਝ': 'jh', 'ਞ': 'ny',
      'ਟ': 't', 'ਠ': 'th', 'ਡ': 'd', 'ਢ': 'dh', 'ਣ': 'n',
      'ਤ': 't', 'ਥ': 'th', 'ਦ': 'd', 'ਧ': 'dh', 'ਨ': 'n',
      'ਪ': 'p', 'ਫ': 'ph', 'ਬ': 'b', 'ਭ': 'bh', 'ਮ': 'm',
      'ਯ': 'y', 'ਰ': 'r', 'ਲ': 'l', 'ਵ': 'v', 'ੜ': 'r',
      'ਸ਼': 'sh', 'ਖ਼': 'kh', 'ਗ਼': 'gh', 'ਜ਼': 'z', 'ਫ਼': 'f', 'ਲ਼': 'l',
      'ਸ': 's', 'ਹ': 'h',
    },
    nuktaMap: { 'ਸ': 'sh', 'ਖ': 'kh', 'ਗ': 'gh', 'ਜ': 'z', 'ਫ': 'f', 'ਲ': 'l' },
    signs: { 'ਂ': 'n', 'ੰ': 'n', 'ੱ': '' },
    digits: '੦੧੨੩੪੫੬੭੮੯',
    conjuncts: {},
  },
  gujarati: {
    start: 0x0a80,
    end: 0x0aff,
    virama: '\u0acd',
    nukta: '\u0abc',
    dropFinalSchwa: true,
    labials: 'પફબભમ',
    vowels: {
      'અ': 'a', 'આ': 'aa', 'ઇ': 'i', 'ઈ': 'ee', 'ઉ': 'u', 'ઊ': 'oo',
      'ઋ': 'ri', 'એ': 'e', 'ઐ': 'ai', 'ઓ': 'o', 'ઔ': 'au', 'ઑ': 'o', 'ઍ': 'e',
    },
    matras: {
      'ા': 'aa', 'િ': 'i', 'ી': 'ee', 'ુ': 'u', 'ૂ': 'oo', 'ૃ': 'ri',
      'ે': 'e', 'ૈ': 'ai', 'ો': 'o', 'ૌ': 'au', 'ૉ': 'o', 'ૅ': 'e',
    },
    consonants: {
      'ક': 'k', 'ખ': 'kh', 'ગ': 'g', 'ઘ': 'gh', 'ઙ': 'ng',
      'ચ': 'ch', 'છ': 'chh', 'જ': 'j', 'ઝ': 'jh', 'ઞ': 'ny',
      'ટ': 't', 'ઠ': 'th', 'ડ': 'd', 'ઢ': 'dh', 'ણ': 'n',
      'ત': 't', 'થ': 'th', 'દ': 'd', 'ધ': 'dh', 'ન': 'n',
      'પ': 'p', 'ફ': 'ph', 'બ': 'b', 'ભ': 'bh', 'મ': 'm',
      'ય': 'y', 'ર': 'r', 'લ': 'l', 'ળ': 'l', 'વ': 'v',
      'શ': 'sh', 'ષ': 'sh', 'સ': 's', 'હ': 'h',
    },
    nuktaMap: {},
    signs: { 'ં': 'n', 'ઃ': 'h' },
    digits: '૦૧૨૩૪૫૬૭૮૯',
    conjuncts: { 'ક્ષ': 'ksh', 'જ્ઞ': 'gy' },
  },
  tamil: {
    start: 0x0b80,
    end: 0x0bff,
    virama: '\u0bcd',
    nukta: '',
    dropFinalSchwa: false,
    labials: 'பம',
    vowels: {
      'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ee', 'உ': 'u', 'ஊ': 'oo',
      'எ': 'e', 'ஏ': 'ae', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'oo', 'ஔ': 'au',
    },
    matras: {
      'ா': 'aa', 'ி': 'i', 'ீ': 'ee', 'ு': 'u', 'ூ': 'oo',
      'ெ': 'e', 'ே': 'ae', 'ை': 'ai', 'ொ': 'o', 'ோ': 'oo', 'ௌ': 'au',
    },
    consonants: {
      'க': 'k', 'ங': 'ng', 'ச': 'ch', 'ஞ': 'nj', 'ட': 't', 'ண': 'n',
      'த': 'th', 'ந': 'n', 'ன': 'n', 'ப': 'p', 'ம': 'm',
      'ய': 'y', 'ர': 'r', 'ற': 'r', 'ல': 'l', 'ள': 'l', 'ழ': 'zh', 'வ': 'v',
      'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h',
    },
    nuktaMap: {},
    signs: { 'ஃ': 'h' },
    digits: '௦௧௨௩௪௫௬௭௮௯',
    conjuncts: {},
  },
};

function romanizeIndicWord(word, spec) {
  const tokens = [];
  let i = 0;
  const n = word.length;
  const inherent = spec === INDIC_SCRIPTS.bengali ? 'o' : 'a';

  while (i < n) {
    // Check 3-char conjuncts like क्ष / त्र / ज्ञ
    if (i + 2 < n && word[i + 1] === spec.virama) {
      const tri = word.slice(i, i + 3);
      if (spec.conjuncts[tri]) {
        const nextCh = word[i + 3] || '';
        if (spec.matras[nextCh]) {
          tokens.push({ kind: 'c', text: spec.conjuncts[tri] + spec.matras[nextCh], bare: false });
          i += 4;
          continue;
        }
        if (nextCh === spec.virama) {
          tokens.push({ kind: 'c', text: spec.conjuncts[tri], bare: false });
          i += 4;
          continue;
        }
        tokens.push({ kind: 'c', text: spec.conjuncts[tri], schwa: inherent, bare: true, conjunctEnd: true });
        i += 3;
        continue;
      }
    }

    const ch = word[i];
    const digIdx = spec.digits.indexOf(ch);
    if (digIdx >= 0) {
      tokens.push({ kind: 'v', text: String(digIdx) });
      i += 1;
      continue;
    }

    if (spec.vowels[ch]) {
      tokens.push({ kind: 'v', text: spec.vowels[ch] });
      i += 1;
      continue;
    }

    if (spec.consonants[ch]) {
      let base = spec.consonants[ch];
      let j = i + 1;
      if (spec.nukta && word[j] === spec.nukta) {
        if (spec.nuktaMap[ch]) base = spec.nuktaMap[ch];
        j += 1;
      }
      // Gurmukhi addak doubles the following consonant
      if (spec === INDIC_SCRIPTS.gurmukhi && tokens.length > 0 && tokens[tokens.length - 1].addak) {
        tokens[tokens.length - 1].text = base[0];
      }

      const next = word[j] || '';
      if (next === spec.virama) {
        tokens.push({ kind: 'c', text: base, bare: false, virama: true });
        i = j + 1;
        continue;
      }
      if (spec.matras[next]) {
        tokens.push({ kind: 'c', text: base + spec.matras[next], bare: false });
        i = j + 1;
        continue;
      }
      tokens.push({
        kind: 'c',
        text: base,
        schwa: inherent,
        bare: true,
        afterVirama: tokens.length > 0 && Boolean(tokens[tokens.length - 1].virama),
      });
      i = j;
      continue;
    }

    if (ch in spec.signs) {
      let signOut = spec.signs[ch];
      if ((ch === 'ं' || ch === 'ং') && i + 1 < n && spec.labials.includes(word[i + 1])) {
        signOut = 'm';
      }
      tokens.push({ kind: 's', text: signOut, addak: ch === 'ੱ' });
      i += 1;
      continue;
    }

    if (spec.matras[ch]) {
      tokens.push({ kind: 'v', text: spec.matras[ch] });
      i += 1;
      continue;
    }

    i += 1;
  }

  // Hindi/Indic schwa deletion on multi-akshara words & medial vowel-followed consonants
  let out = '';
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    out += t.text;
    if (t.bare) {
      const isLast = k === tokens.length - 1;
      const isBeforeSignAtEnd = k === tokens.length - 2 && tokens[k + 1].kind === 's';
      if (spec.dropFinalSchwa && tokens.length > 1 && (isLast || isBeforeSignAtEnd)) {
        if (t.afterVirama || t.conjunctEnd) {
          out += t.schwa;
        }
      } else {
        out += t.schwa;
      }
    }
  }
  return out;
}

// --- 2. Korean Hangul (Revised Romanization + Natural Phonetic Liaison) ---

const KO_CHO = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const KO_JUNG = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const KO_JONG = ['', 'k', 'k', 'ks', 'n', 'nj', 'nh', 't', 'l', 'lk', 'lm', 'lb', 'ls', 'lt', 'lp', 'lh', 'm', 'p', 'ps', 's', 'ss', 'ng', 't', 't', 'k', 't', 'p', 'h'];
const KO_JONG_LIAISON_ONSET = {
  1: 'g', 2: 'kk', 4: 'n', 7: 'd', 8: 'r', 16: 'm', 17: 'b',
  19: 's', 20: 'ss', 22: 'j', 23: 'ch', 24: 'k', 25: 't', 26: 'p', 27: '',
};
const KO_COMPAT_JAMO = {
  'ㄱ': 'g', 'ㄲ': 'kk', 'ㄴ': 'n', 'ㄷ': 'd', 'ㄸ': 'tt', 'ㄹ': 'r',
  'ㅁ': 'm', 'ㅂ': 'b', 'ㅃ': 'pp', 'ㅅ': 's', 'ㅆ': 'ss', 'ㅇ': 'ng',
  'ㅈ': 'j', 'ㅉ': 'jj', 'ㅊ': 'ch', 'ㅋ': 'k', 'ㅌ': 't', 'ㅍ': 'p', 'ㅎ': 'h',
  'ㅏ': 'a', 'ㅐ': 'ae', 'ㅑ': 'ya', 'ㅓ': 'eo', 'ㅔ': 'e', 'ㅕ': 'yeo',
  'ㅗ': 'o', 'ㅛ': 'yo', 'ㅜ': 'u', 'ㅠ': 'yu', 'ㅡ': 'eu', 'ㅣ': 'i',
};

function romanizeHangulRun(run) {
  const sylls = [];
  for (let i = 0; i < run.length; i++) {
    const code = run.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const s = code - 0xac00;
      const cho = Math.floor(s / 588);
      const jung = Math.floor((s % 588) / 28);
      const jong = s % 28;
      sylls.push({ cho, jung, jong });
    } else {
      sylls.push({ raw: KO_COMPAT_JAMO[run[i]] ?? run[i] });
    }
  }

  let out = '';
  for (let i = 0; i < sylls.length; i++) {
    const cur = sylls[i];
    if (cur.raw !== undefined) {
      out += cur.raw;
      continue;
    }

    let onset = i > 0 && cur.overrideOnset !== undefined ? cur.overrideOnset : KO_CHO[cur.cho];
    const vowel = KO_JUNG[cur.jung];
    let coda = KO_JONG[cur.jong];

    const next = i + 1 < sylls.length && sylls[i + 1].raw === undefined ? sylls[i + 1] : null;
    if (next && cur.jong > 0) {
      if (next.cho === 11 && cur.jong !== 21) {
        // Resyllabify final consonant onto silent ㅇ onset (e.g. 별빛이 -> byeolbichi)
        if (KO_JONG_LIAISON_ONSET[cur.jong] !== undefined) {
          coda = '';
          next.overrideOnset = KO_JONG_LIAISON_ONSET[cur.jong];
        }
      } else if (cur.jong === 4 && next.cho === 5) {
        coda = 'l';
        next.overrideOnset = 'l';
      } else if (cur.jong === 8 && next.cho === 2) {
        coda = 'l';
        next.overrideOnset = 'l';
      } else if (cur.jong === 8 && next.cho === 5) {
        coda = 'l';
        next.overrideOnset = 'l';
      } else if (cur.jong === 1 && (next.cho === 2 || next.cho === 6)) {
        coda = 'ng';
      } else if (cur.jong === 17 && (next.cho === 2 || next.cho === 6)) {
        coda = 'm';
      } else if ((cur.jong === 7 || cur.jong === 19 || cur.jong === 22) && (next.cho === 2 || next.cho === 6)) {
        coda = 'n';
      } else if (cur.jong === 27 && (next.cho === 0 || next.cho === 3 || next.cho === 7 || next.cho === 12)) {
        coda = '';
        const asp = { 0: 'k', 3: 't', 7: 'p', 12: 'ch' };
        next.overrideOnset = asp[next.cho];
      }
    }

    out += onset + vowel + coda;
  }
  return out;
}

// --- 3. Japanese Kana (Modified Hepburn) + Curated Lyric Kanji Dictionary ---

const HIRA_DIGRAPHS = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
  てぃ: 'ti', でぃ: 'di', ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo',
  うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
  しぇ: 'she', じぇ: 'je', ちぇ: 'che',
  つぁ: 'tsa', つぃ: 'tsi', つぇ: 'tse', つぉ: 'tso',
  ゔぁ: 'va', ゔぃ: 'vi', ゔぇ: 've', ゔぉ: 'vo',
  ふゅ: 'fyu', でゅ: 'dyu', てゅ: 'tyu',
};

const HIRA_SINGLE = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', ゐ: 'wi', ゑ: 'we', を: 'wo',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o',
  ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa', ゔ: 'vu',
};

const JP_KANJI_DICT = {
  '大丈夫': 'daijoubu', 'ありがとう': 'arigatou', '愛してる': 'aishiteru', 'さよなら': 'sayonara',
  '本当': 'hontou', '世界': 'sekai', '未来': 'mirai', '明日': 'ashita', '今日': 'kyou',
  '昨日': 'kinou', '時間': 'jikan', '永遠': 'eien', '運命': 'unmei', '奇跡': 'kiseki',
  '記憶': 'kioku', '約束': 'yakusoku', '孤独': 'kodoku', '自由': 'jiyuu', '希望': 'kibou',
  '太陽': 'taiyou', '宇宙': 'uchuu', '星空': 'hoshizora', '夜空': 'yozora', '笑顔': 'egao',
  '言葉': 'kotoba', '気持': 'kimo', '気持ち': 'kimochi', '一人': 'hitori', '二人': 'futari',
  'みんな': 'minna', '季節': 'kisetsu', '心の中': 'kokoro no naka', '青春': 'seishun',
  '魔法': 'mahou', '秘密': 'himitsu', '約束の': 'yakusoku no', '宝石': 'houseki',
  '天使': 'tenshi', '悪魔': 'akuma', '流星': 'ryuusei', '流れ星': 'nagareboshi',
  '名前': 'namae', '全部': 'zenbu', '一緒': 'issho', '大切': 'taisetsu', '特別': 'tokubetsu',
  '好き': 'suki', '大好き': 'daisuki', '信じ': 'shinji', '信じて': 'shinjite', '忘れ': 'wasure',
  '忘れて': 'wasurete', '思い出': 'omoide', '想い': 'omoi', '愛し': 'aishi', '恋し': 'koishi',
  '探して': 'sagashite', '見つけ': 'mitsuke', '走れ': 'hashire', '届け': 'todoke', '響け': 'hibike',
  '愛': 'ai', '恋': 'koi', '心': 'kokoro', '君': 'kimi', '僕': 'boku', '私': 'watashi',
  '俺': 'ore', '今': 'ima', '時': 'toki', '夜': 'yoru', '朝': 'asa', '昼': 'hiru',
  '空': 'sora', '星': 'hoshi', '月': 'tsuki', '光': 'hikari', '闇': 'yami', '影': 'kage',
  '夢': 'yume', '涙': 'namida', '声': 'koe', '歌': 'uta', '音': 'oto', '風': 'kaze',
  '雨': 'ame', '雪': 'yuki', '雲': 'kumo', '雷': 'kaminari', '虹': 'niji', '花': 'hana',
  '桜': 'sakura', '海': 'umi', '波': 'nami', '山': 'yama', '川': 'kawa', '森': 'mori',
  '木': 'ki', '火': 'hi', '水': 'mizu', '炎': 'honoo', '氷': 'koori', '羽': 'hane',
  '翼': 'tsubasa', '手': 'te', '足': 'ashi', '目': 'me', '瞳': 'hitomi', '顔': 'kao',
  '唇': 'kuchibiru', '胸': 'mune', '息': 'iki', '命': 'inochi', '誰': 'dare', '何': 'nani',
  '道': 'michi', '街': 'machi', '場所': 'basho', '扉': 'tobira', '鍵': 'kagi', '窓': 'mado',
  '色': 'iro', '赤': 'aka', '青': 'ao', '白': 'shiro', '黒': 'kuro', '金': 'kin', '銀': 'gin',
  '夏': 'natsu', '冬': 'fuyu', '春': 'haru', '秋': 'aki', '神': 'kami', '人': 'hito',
  '男': 'otoko', '女': 'onna', '子': 'ko', '友': 'tomo', '王': 'ou', '一': 'ichi',
  '二': 'ni', '三': 'san', '四': 'yon', '五': 'go', '六': 'roku', '七': 'nana',
  '八': 'hachi', '九': 'kyuu', '十': 'juu', '百': 'hyaku', '千': 'sen', '万': 'man',
  '名': 'na', '言葉': 'kotoba', '嘘': 'uso', '痛': 'ita', '悲': 'kana', '嬉': 'ure',
  '笑': 'wara', '泣': 'na', '叫': 'sake', '願': 'nega', '祈': 'ino', '守': 'mamo',
  '抱': 'da', '触': 'fu', '知': 'shi', '見': 'mi', '聞': 'ki', '言': 'i', '思': 'omo',
  '待': 'ma', '行': 'i', '来': 'ku', '帰': 'kae', '消': 'ki', '輝': 'kagaya',
  '生': 'i', '死': 'shi', '終': 'o', '始': 'haji', '変': 'ka', '届': 'todo',
};
const JP_KANJI_KEYS = Object.keys(JP_KANJI_DICT).sort((a, b) => b.length - a.length);

function toHiragana(ch) {
  const code = ch.charCodeAt(0);
  if (code >= 0x30a1 && code <= 0x30f6) {
    return String.fromCharCode(code - 0x60);
  }
  return ch;
}

function isHiraganaChar(ch) {
  const c = ch.charCodeAt(0);
  return c >= 0x3041 && c <= 0x309f;
}

function isKatakanaChar(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 0x30a1 && c <= 0x30ff) || ch === 'ー';
}

function isKanaChar(ch) {
  const c = ch.charCodeAt(0);
  return (c >= 0x3041 && c <= 0x309f) || (c >= 0x30a1 && c <= 0x30ff);
}

function kanaRomajiAt(str, idx) {
  if (idx >= str.length) return { roma: '', len: 0 };
  const h1 = toHiragana(str[idx]);
  if (idx + 1 < str.length) {
    const h2 = toHiragana(str[idx + 1]);
    const pair = h1 + h2;
    if (HIRA_DIGRAPHS[pair]) {
      return { roma: HIRA_DIGRAPHS[pair], len: 2 };
    }
  }
  if (HIRA_SINGLE[h1]) {
    return { roma: HIRA_SINGLE[h1], len: 1 };
  }
  return { roma: '', len: 0 };
}

// --- 4. Mandarin Chinese Pinyin (ICU Collation Anchors + Common Lyric Polyphones) ---

const CJK_PINYIN_OVERRIDES = {
  的: 'de', 了: 'le', 着: 'zhe', 地: 'de', 得: 'de', 不: 'bu', 一: 'yi',
  我: 'wo', 你: 'ni', 您: 'nin', 他: 'ta', 她: 'ta', 它: 'ta', 们: 'men',
  是: 'shi', 在: 'zai', 有: 'you', 和: 'he', 这: 'zhe', 那: 'na', 为: 'wei',
  会: 'hui', 说: 'shuo', 爱: 'ai', 心: 'xin', 星: 'xing', 梦: 'meng', 光: 'guang',
  长: 'chang', 重: 'chong', 乐: 'le', 行: 'xing', 还: 'hai', 都: 'dou', 没: 'mei',
  嗯: 'en', 佛: 'fo', 啊: 'a', 呀: 'ya', 吧: 'ba', 吗: 'ma', 呢: 'ne', 哦: 'o',
  好: 'hao', 只: 'zhi', 看: 'kan', 听: 'ting', 走: 'zou', 来: 'lai', 去: 'qu',
  上: 'shang', 下: 'xia', 中: 'zhong', 大: 'da', 小: 'xiao', 天: 'tian', 谁: 'shei',
  什: 'shen', 么: 'me', 怎: 'zen', 样: 'yang', 喜: 'xi', 欢: 'huan', 永: 'yong',
  远: 'yuan', 明: 'ming', 昨: 'zuo', 今: 'jin', 年: 'nian', 时: 'shi', 分: 'fen',
  秒: 'miao', 世: 'shi', 界: 'jie', 宇: 'yu', 宙: 'zhou', 风: 'feng', 雨: 'yu',
  雪: 'xue', 花: 'hua', 海: 'hai', 空: 'kong', 夜: 'ye', 月: 'yue', 云: 'yun',
  泪: 'lei', 笑: 'xiao', 哭: 'ku', 真: 'zhen', 想: 'xiang', 念: 'nian', 忘: 'wang',
  记: 'ji', 过: 'guo', 给: 'gei', 把: 'ba', 被: 'bei', 让: 'rang', 从: 'cong',
  向: 'xiang', 到: 'dao', 能: 'neng', 要: 'yao', 可: 'ke', 以: 'yi', 很: 'hen',
  最: 'zui', 也: 'ye', 就: 'jiu', 才: 'cai', 再: 'zai', 又: 'you', 更: 'geng',
  太: 'tai', 多: 'duo', 少: 'shao', 人: 'ren', 手: 'shou', 眼: 'yan', 身: 'shen',
  声: 'sheng', 名: 'ming', 字: 'zi', 路: 'lu', 家: 'jia', 城: 'cheng', 亮: 'liang',
  福: 'fu', 离: 'li', 孤: 'gu', 独: 'du', 寂: 'ji', 寞: 'mo',
};

const RAW_PINYIN_ANCHORS =
  '吖a 哎ai 安an 肮ang 凹ao 八ba 白bai 班ban 帮bang 包bao 悲bei 奔ben 崩beng 比bi 边bian 标biao 憋bie 宾bin 冰bing 波bo 哺bu ' +
  '擦ca 猜cai 参can 仓cang 操cao 测ce 岑cen 曾ceng 叉cha 拆chai 搀chan 昌chang 抄chao 车che 臣chen 成cheng 吃chi 充chong 抽chou 初chu 揣chuai 川chuan 窗chuang 吹chui 春chun 戳chuo 雌ci 聪cong 凑cou 粗cu 窜cuan 催cui 村cun 搓cuo ' +
  '搭da 呆dai 丹dan 当dang 刀dao 德de 扥den 灯deng 低di 掂dian 刁diao 爹die 丁ding 丢diu 东dong 兜dou 督du 端duan 堆dui 蹲dun 多duo ' +
  '额e 诶ei 恩en 鞥eng 儿er 发fa 帆fan 方fang 飞fei 分fen 风feng 否fou 夫fu ' +
  '旮ga 该gai 干gan 刚gang 高gao 哥ge 给gei 根gen 耕geng 工gong 勾gou 姑gu 瓜gua 乖guai 关guan 光guang 归gui 滚gun 锅guo ' +
  '哈ha 孩hai 酣han 夯hang 豪hao 呵he 黑hei 痕hen 亨heng 哄hong 侯hou 乎hu 花hua 怀huai 欢huan 荒huang 灰hui 昏hun 豁huo ' +
  '几ji 家jia 尖jian 江jiang 交jiao 接jie 今jin 睛jing 窘jiong 纠jiu 居ju 捐juan 决jue 军jun ' +
  '咔ka 开kai 刊kan 康kang 考kao 科ke 肯ken 坑keng 空kong 抠kou 枯ku 夸kua 块kuai 宽kuan 框kuang 亏kui 坤kun 扩kuo ' +
  '拉la 来lai 兰lan 郎lang 捞lao 勒le 雷lei 棱leng 哩li 俩lia 连lian 良liang 撩liao 列lie 林lin 拎ling 溜liu 龙long 楼lou 撸lu 驴lv 乱luan 略lue 抡lun 罗luo ' +
  '妈ma 埋mai 蛮man 忙mang 猫mao 么me 没mei 门men 萌meng 咪mi 棉mian 喵miao 灭mie 民min 名ming 谬miu 摸mo 谋mou 母mu ' +
  '拿na 奶nai 男nan 囊nang 挠nao 呢ne 内nei 嫩nen 能neng 妮ni 拈nian 娘niang 鸟niao 捏nie 您nin 宁ning 牛niu 农nong 奴nu 女nv 暖nuan 虐nue 挪nuo ' +
  '喔o 欧ou 趴pa 拍pai 潘pan 旁pang 抛pao 胚pei 喷pen 烹peng 批pi 偏pian 飘piao 撇pie 拼pin 平ping 坡po 剖pou 扑pu ' +
  '七qi 掐qia 前qian 枪qiang 悄qiao 切qie 亲qin 青qing 穷qiong 丘qiu 区qu 圈quan 缺que 群qun ' +
  '然ran 让rang 绕rao 热re 人ren 扔reng 日ri 容rong 揉rou 如ru 软ruan 蕊rui 润run 若ruo ' +
  '撒sa 腮sai 三san 桑sang 骚sao 色se 森sen 僧seng 杀sha 晒shai 山shan 伤shang 少shao 奢she 申shen 升sheng 尸shi 收shou 书shu 刷shua 衰shuai 拴shuan 双shuang 谁shui 吮shun 说shuo 丝si 松song 搜sou 苏su 酸suan 虽sui 孙sun 梭suo ' +
  '他ta 胎tai 坍tan 汤tang 涛tao 特te 藤teng 剔ti 天tian 挑tiao 贴tie 厅ting 通tong 偷tou 突tu 湍tuan 推tui 吞tun 托tuo ' +
  '哇wa 歪wai 弯wan 汪wang 危wei 温wen 翁weng 窝wo 乌wu 夕xi 瞎xia 仙xian 乡xiang 消xiao 些xie 心xin 星xing 凶xiong 休xiu 虚xu 宣xuan 薛xue 勋xun ' +
  '压ya 烟yan 央yang 腰yao 耶ye 一yi 因yin 英ying 哟yo 拥yong 优you 迂yu 冤yuan 月yue 晕yun ' +
  '匝za 灾zai 赞zan 脏zang 遭zao 则ze 贼zei 怎zen 增zeng 扎zha 斋zhai 沾zhan 张zhang 招zhao 遮zhe 真zhen 争zheng 之zhi 中zhong 周zhou 朱zhu 抓zhua 拽zhuai 转zhuan 装zhuang 追zhui 谆zhun 桌zhuo 资zi 宗zong 邹zou 租zu 钻zuan 嘴zui 尊zun 昨zuo';

let _pinyinCollator = null;
let _pinyinAnchors = null;

function ensurePinyinAnchors() {
  if (_pinyinAnchors) return true;
  if (typeof Intl === 'undefined' || typeof Intl.Collator !== 'function') return false;
  try {
    const coll = new Intl.Collator('zh-CN-u-co-pinyin');
    const resolved = coll.resolvedOptions();
    if (!resolved.locale || !resolved.locale.startsWith('zh')) return false;
    const list = RAW_PINYIN_ANCHORS.split(' ').map((item) => [item[0], item.slice(1)]);
    list.sort((a, b) => coll.compare(a[0], b[0]));
    _pinyinCollator = coll;
    _pinyinAnchors = list;
    return true;
  } catch {
    return false;
  }
}

export function getPinyinAnchorsForTest() {
  ensurePinyinAnchors();
  return { collator: _pinyinCollator, anchors: _pinyinAnchors };
}

function hanziToPinyin(ch) {
  if (CJK_PINYIN_OVERRIDES[ch]) return CJK_PINYIN_OVERRIDES[ch];
  if (!ensurePinyinAnchors()) return ch;
  const coll = _pinyinCollator;
  const arr = _pinyinAnchors;
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (coll.compare(arr[mid][0], ch) <= 0) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? arr[ans][1] : ch;
}

// --- 5. Cyrillic, Greek, Arabic, Thai ---

const CYRILLIC_MAP = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  і: 'i', ї: 'yi', є: 'ye', ґ: 'g', ў: 'u', ђ: 'dj', ј: 'j', љ: 'lj', њ: 'nj', ћ: 'c', џ: 'dz',
};

const GREEK_MAP = {
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i',
  κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r', σ: 's',
  ς: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
  ά: 'a', έ: 'e', ή: 'i', ί: 'i', ό: 'o', ύ: 'y', ώ: 'o', ϊ: 'i', ϋ: 'y', ΐ: 'i', ΰ: 'y',
};

const ARABIC_MAP = {
  ا: 'a', أ: 'a', إ: 'i', آ: 'aa', ء: "'", ب: 'b', ت: 't', ث: 'th', ج: 'j',
  ح: 'h', خ: 'kh', د: 'd', ذ: 'dh', ر: 'r', ز: 'z', س: 's', ش: 'sh',
  ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'gh', ف: 'f', ق: 'q', ك: 'k',
  ل: 'l', م: 'm', ن: 'n', ه: 'h', ة: 'a', و: 'w', ؤ: 'u', ي: 'y', ى: 'a', ئ: 'y',
  پ: 'p', چ: 'ch', ژ: 'zh', گ: 'g', ک: 'k', ی: 'y', ے: 'e', ٹ: 't', ڈ: 'd', ڑ: 'r', ں: 'n',
  '\u064e': 'a', '\u064f': 'u', '\u0650': 'i', '\u064b': 'an', '\u064c': 'un', '\u064d': 'in',
  '\u0651': '', '\u0652': '', '\u0640': '',
};

const THAI_CONS = {
  ก: 'k', ข: 'kh', ฃ: 'kh', ค: 'kh', ฅ: 'kh', ฆ: 'kh', ง: 'ng', จ: 'ch', ฉ: 'ch',
  ช: 'ch', ซ: 's', ฌ: 'ch', ญ: 'y', ฎ: 'd', ฏ: 't', ฐ: 'th', ฑ: 'th', ฒ: 'th',
  ณ: 'n', ด: 'd', ต: 't', ถ: 'th', ท: 'th', ธ: 'th', น: 'n', บ: 'b', ป: 'p',
  ผ: 'ph', ฝ: 'f', พ: 'ph', ฟ: 'f', ภ: 'ph', ม: 'm', ย: 'y', ร: 'r', ล: 'l',
  ว: 'w', ศ: 's', ษ: 's', ส: 's', ห: 'h', ฬ: 'l', อ: '', ฮ: 'h',
};
const THAI_LEAD_VOWELS = { เ: 'e', แ: 'ae', โ: 'o', ไ: 'ai', ใ: 'ai' };
const THAI_TRAIL_VOWELS = {
  ะ: 'a', า: 'a', ำ: 'am', 'ั': 'a', 'ิ': 'i', 'ี': 'i', 'ึ': 'ue', 'ื': 'ue', 'ุ': 'u', 'ู': 'u',
  '็': '', '่': '', '้': '', '๊': '', '๋': '', '์': '', 'ๆ': '', 'ฯ': '', 'ๅ': 'u',
};

function applyCaseLike(srcChar, roma) {
  if (!roma) return roma;
  const lower = srcChar.toLowerCase();
  if (srcChar !== lower && srcChar === srcChar.toUpperCase()) {
    return roma[0].toUpperCase() + roma.slice(1);
  }
  return roma;
}

// --- 6. Full Unified Romanizer ---

function detectScriptHint(text, explicitHint) {
  if (explicitHint === 'ja' || explicitHint === 'zh') return explicitHint;
  if (KANA_RE.test(text)) return 'ja';
  return 'zh';
}

export function romanizeText(text, langHint = 'auto') {
  if (!text || typeof text !== 'string') return '';
  if (!NON_LATIN_RE.test(text)) return text;

  const cjkMode = detectScriptHint(text, langHint);
  let out = '';
  let i = 0;
  const len = text.length;
  let lastTokenType = 'sep'; // 'sep' | 'cjk' | 'kana' | 'word'
  let lastKanaKind = ''; // 'hira' | 'kata'
  let hiraRunLen = 0;
  let lastVowel = '';

  const pushSpaceIfNeeded = (nextType) => {
    if (!out) return;
    const prev = out[out.length - 1];
    if (prev === ' ' || prev === '\n' || prev === '\t' || prev === '(' || prev === '[' || prev === '"' || prev === '“') {
      return;
    }
    if (lastTokenType === 'cjk' || (lastTokenType === 'kana' && nextType === 'cjk')) {
      out += ' ';
      hiraRunLen = 0;
    } else if (lastTokenType === 'word' && nextType === 'cjk') {
      out += ' ';
      hiraRunLen = 0;
    }
  };

  while (i < len) {
    const ch = text[i];
    const code = ch.charCodeAt(0);

    // Preserve ASCII whitespace & punctuation
    if (code <= 0x007f) {
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        out += ch;
        lastTokenType = 'sep';
        lastKanaKind = '';
        hiraRunLen = 0;
        lastVowel = '';
      } else if (/[.,!?;:'")\]}]/.test(ch)) {
        out += ch;
        lastTokenType = 'sep';
        lastKanaKind = '';
        hiraRunLen = 0;
        lastVowel = '';
      } else {
        if (lastTokenType === 'cjk' && /[A-Za-z0-9]/.test(ch)) {
          out += ' ';
        }
        out += ch;
        lastTokenType = /[A-Za-z0-9]/.test(ch) ? 'word' : 'sep';
        lastKanaKind = '';
        hiraRunLen = 0;
        lastVowel = '';
      }
      i += 1;
      continue;
    }

    // CJK fullwidth punctuation normalization
    if (ch === '、' || ch === '，') { out += ', '; lastTokenType = 'sep'; lastKanaKind = ''; hiraRunLen = 0; i += 1; continue; }
    if (ch === '。') { out += '. '; lastTokenType = 'sep'; lastKanaKind = ''; hiraRunLen = 0; i += 1; continue; }
    if (ch === '！') { out += '! '; lastTokenType = 'sep'; lastKanaKind = ''; hiraRunLen = 0; i += 1; continue; }
    if (ch === '？') { out += '? '; lastTokenType = 'sep'; lastKanaKind = ''; hiraRunLen = 0; i += 1; continue; }
    if (ch === '　') { out += ' '; lastTokenType = 'sep'; lastKanaKind = ''; hiraRunLen = 0; i += 1; continue; }
    if (ch === '・' || ch === '·') { out += ' '; lastTokenType = 'sep'; lastKanaKind = ''; hiraRunLen = 0; i += 1; continue; }

    // Japanese / Chinese Kanji & Kana
    if (isKanaChar(ch) || ch === 'ー' || ch === 'っ' || ch === 'ッ' || ch === 'ん' || ch === 'ン') {
      const curKanaKind = isKatakanaChar(ch) ? 'kata' : 'hira';
      if (lastTokenType === 'kana' && lastKanaKind && lastKanaKind !== curKanaKind && ch !== 'ー') {
        out += ' ';
        hiraRunLen = 0;
      }

      const h = toHiragana(ch);
      if (h === 'っ') {
        const nextK = kanaRomajiAt(text, i + 1);
        if (nextK.roma) {
          const c0 = nextK.roma[0];
          const gem = nextK.roma.startsWith('ch') ? 't' : 'aeiou'.includes(c0) ? '' : c0;
          out += gem + nextK.roma;
          lastVowel = nextK.roma[nextK.roma.length - 1];
          lastTokenType = 'kana';
          lastKanaKind = curKanaKind;
          hiraRunLen = curKanaKind === 'hira' ? hiraRunLen + 1 + nextK.len : 0;
          i += 1 + nextK.len;
          continue;
        }
        i += 1;
        continue;
      }
      if (h === 'ん') {
        const nextK = kanaRomajiAt(text, i + 1);
        const needApos = nextK.roma && 'aeiouy'.includes(nextK.roma[0]);
        out += needApos ? "n'" : 'n';
        lastVowel = '';
        lastTokenType = 'kana';
        lastKanaKind = curKanaKind;
        hiraRunLen = curKanaKind === 'hira' ? hiraRunLen + 1 : 0;
        i += 1;
        continue;
      }
      if (ch === 'ー') {
        if (lastVowel && 'aeiou'.includes(lastVowel)) {
          out += lastVowel;
        }
        i += 1;
        continue;
      }
      const k = kanaRomajiAt(text, i);
      if (k.len > 0) {
        if (lastTokenType === 'cjk') {
          out += ' ';
          hiraRunLen = 0;
        }
        const canSplitParticle =
          curKanaKind === 'hira' &&
          k.len === 1 &&
          i + 2 < len &&
          isHiraganaChar(text[i + 1]) &&
          isHiraganaChar(text[i + 2]) &&
          ((HIRA_PARTICLES_STRICT.has(ch) && hiraRunLen >= 2) ||
            (HIRA_PARTICLES_LONG.has(ch) && hiraRunLen >= 4));
        if (canSplitParticle) {
          if (out && out[out.length - 1] !== ' ') out += ' ';
          out += k.roma + ' ';
          lastTokenType = 'sep';
          lastKanaKind = '';
          hiraRunLen = 0;
          lastVowel = '';
          i += 1;
          continue;
        }
        out += k.roma;
        lastVowel = k.roma[k.roma.length - 1];
        lastTokenType = 'kana';
        lastKanaKind = curKanaKind;
        hiraRunLen = curKanaKind === 'hira' ? hiraRunLen + k.len : 0;
        i += k.len;
        continue;
      }
    }

    if (code >= 0x4e00 && code <= 0x9fff) {
      if (cjkMode === 'ja') {
        let matched = null;
        for (let k = 0; k < JP_KANJI_KEYS.length; k++) {
          const key = JP_KANJI_KEYS[k];
          if (text.startsWith(key, i)) {
            matched = key;
            break;
          }
        }
        if (matched) {
          pushSpaceIfNeeded('cjk');
          out += JP_KANJI_DICT[matched];
          lastVowel = JP_KANJI_DICT[matched].slice(-1);
          lastTokenType = 'cjk';
          i += matched.length;
          continue;
        }
      }
      pushSpaceIfNeeded('cjk');
      const py = hanziToPinyin(ch);
      out += py;
      lastVowel = py[py.length - 1] || '';
      lastTokenType = 'cjk';
      i += 1;
      continue;
    }

    // Korean Hangul run
    if ((code >= 0xac00 && code <= 0xd7a3) || (code >= 0x3131 && code <= 0x318e)) {
      let end = i + 1;
      while (end < len) {
        const c2 = text.charCodeAt(end);
        if ((c2 >= 0xac00 && c2 <= 0xd7a3) || (c2 >= 0x3131 && c2 <= 0x318e)) end++;
        else break;
      }
      pushSpaceIfNeeded('word');
      out += romanizeHangulRun(text.slice(i, end));
      lastTokenType = 'word';
      lastVowel = '';
      i = end;
      continue;
    }

    // Indic Abugida runs
    let indicSpec = null;
    for (const spec of Object.values(INDIC_SCRIPTS)) {
      if (code >= spec.start && code <= spec.end) {
        indicSpec = spec;
        break;
      }
    }
    if (indicSpec) {
      let end = i + 1;
      while (end < len) {
        const c2 = text.charCodeAt(end);
        if (c2 >= indicSpec.start && c2 <= indicSpec.end) end++;
        else break;
      }
      pushSpaceIfNeeded('word');
      out += romanizeIndicWord(text.slice(i, end), indicSpec);
      lastTokenType = 'word';
      lastVowel = '';
      i = end;
      continue;
    }

    // Cyrillic
    const low = ch.toLowerCase();
    if (low in CYRILLIC_MAP) {
      pushSpaceIfNeeded('word');
      out += applyCaseLike(ch, CYRILLIC_MAP[low]);
      lastTokenType = 'word';
      i += 1;
      continue;
    }

    // Greek (with modern digraphs ου/αι/ει/οι)
    if (low in GREEK_MAP) {
      pushSpaceIfNeeded('word');
      const nextLow = i + 1 < len ? text[i + 1].toLowerCase() : '';
      const pair = low + nextLow;
      const digraphs = { ου: 'ou', αι: 'e', ει: 'i', οι: 'i', αύ: 'av', εύ: 'ev' };
      if (digraphs[pair]) {
        out += applyCaseLike(ch, digraphs[pair]);
        i += 2;
      } else {
        out += applyCaseLike(ch, GREEK_MAP[low]);
        i += 1;
      }
      lastTokenType = 'word';
      continue;
    }

    // Arabic / Persian / Urdu
    if (ch in ARABIC_MAP) {
      pushSpaceIfNeeded('word');
      out += ARABIC_MAP[ch];
      lastTokenType = 'word';
      i += 1;
      continue;
    }

    // Thai (leading vowels come before the consonant in Unicode order)
    if (code >= 0x0e00 && code <= 0x0e7f) {
      if (ch in THAI_LEAD_VOWELS && i + 1 < len && text[i + 1] in THAI_CONS) {
        pushSpaceIfNeeded('word');
        out += THAI_CONS[text[i + 1]] + THAI_LEAD_VOWELS[ch];
        lastTokenType = 'word';
        i += 2;
        continue;
      }
      if (ch in THAI_CONS) {
        pushSpaceIfNeeded('word');
        const prevC = i > 0 ? text[i - 1] : '';
        const nextC = text[i + 1];
        const nextNextC = text[i + 2];
        if (prevC === '\u0e31' && nextC in THAI_CONS) {
          out += ch === 'ส' || ch === 'ด' || ch === 'ต' || ch === 'ท' ? 't' : THAI_CONS[ch];
        } else if (nextC in THAI_CONS && nextNextC && nextNextC in THAI_TRAIL_VOWELS) {
          out += THAI_CONS[ch] + 'a';
        } else {
          out += THAI_CONS[ch];
          if (!(nextC in THAI_TRAIL_VOWELS) && !(nextC in THAI_CONS)) {
            out += 'a';
          }
        }
        lastTokenType = 'word';
        i += 1;
        continue;
      }
      if (ch in THAI_TRAIL_VOWELS) {
        out += THAI_TRAIL_VOWELS[ch];
        i += 1;
        continue;
      }
    }

    out += ch;
    lastTokenType = 'word';
    i += 1;
  }

  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

export function romanizeLyricsPayload(payload) {
  if (!payload || typeof payload !== 'object' || !payload.found) {
    return payload;
  }

  const lines = Array.isArray(payload.lines) ? payload.lines : [];
  let hasKana = false;
  let hasNonLatin = Boolean(payload.plainText && NON_LATIN_RE.test(payload.plainText));

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]?.text || '';
    if (KANA_RE.test(t)) hasKana = true;
    if (!hasNonLatin && NON_LATIN_RE.test(t)) hasNonLatin = true;
    if (hasKana && hasNonLatin) break;
  }

  if (!hasNonLatin) return payload;
  const langHint = hasKana ? 'ja' : (CJK_RE.test(lines.map((l) => l.text).join('')) ? 'zh' : 'auto');

  const expandTokens = (str) => {
    const rawParts = String(str || '').trim().split(/\s+/).filter(Boolean);
    const expanded = [];
    for (let i = 0; i < rawParts.length; i++) {
      const sub = splitLongRomanizedToken(rawParts[i]);
      for (let j = 0; j < sub.length; j++) expanded.push(sub[j]);
    }
    return expanded;
  };

  const distributeTimedParts = (parts, startRatio, totalDur) => {
    const out = [];
    if (parts.length === 0) return out;
    if (parts.length === 1) {
      out.push({ text: parts[0], offsetRatio: startRatio, durationRatio: totalDur });
      return out;
    }
    const weights = new Array(parts.length);
    let totalW = 0;
    for (let i = 0; i < parts.length; i++) {
      const w = 1.2 + Math.max(1, parts[i].replace(/[^a-z0-9]/gi, '').length) * 0.65;
      weights[i] = w;
      totalW += w;
    }
    totalW = totalW || 1;
    let cursor = startRatio;
    for (let i = 0; i < parts.length; i++) {
      const dur = totalDur * (weights[i] / totalW);
      out.push({ text: parts[i], offsetRatio: cursor, durationRatio: dur });
      cursor += dur;
    }
    return out;
  };

  const outLines = lines.map((line) => {
    const romLineText = romanizeText(line.text || '', langHint);
    const words = Array.isArray(line.words) ? line.words : [];
    let romWords = [];

    if (words.length > 0) {
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const rom = romanizeText(w.text || '', langHint) || w.text || '';
        const parts = expandTokens(rom);
        if (parts.length <= 1) {
          romWords.push({
            text: parts[0] || rom || w.text,
            offsetRatio: w.offsetRatio,
            durationRatio: w.durationRatio,
          });
        } else {
          const split = distributeTimedParts(parts, w.offsetRatio, w.durationRatio);
          for (let j = 0; j < split.length; j++) romWords.push(split[j]);
        }
      }
    } else if (romLineText) {
      romWords = distributeTimedParts(expandTokens(romLineText), 0, 0.92);
    }

    return {
      timeSec: line.timeSec,
      endSec: line.endSec,
      text: romLineText || line.text,
      words: romWords,
    };
  });

  return {
    ...payload,
    lines: outLines,
    plainText: payload.plainText ? romanizeText(payload.plainText, langHint) : payload.plainText,
  };
}
