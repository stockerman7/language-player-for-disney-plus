// Core Chunk Engine — noise filtering, contraction/hyphen-preserving tokenizer,
// chunk-to-token alignment, sliding-window batch planner (2~3 min lookahead),
// Gemini prompt & JSON parser, and forced-English Google Search URL builder.

import { t } from './i18n.js';

const BRACKET_NOISE_RE = /\[[^\]\n]*\]|\([^)\n]*\)/g;
const MUSIC_SYMBOL_RE = /[♪♫♩♬]+/g;

// Preserves contractions (don't, I've, y'all, o'clock) and hyphenated compounds (well-known, mother-in-law)
// Also recognizes bracketed/parenthesized non-dialogue tags as separate 'noise' tokens.
const TOKEN_SCAN_RE =
  /(\r?\n)|(\[[^\]\n]*\]|\([^)\n]*\))|([A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*(?:-[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*)*)|([ \t]+)|([^\sA-Za-z0-9[\]()]+)/g;

export function stripNonDialogueNoise(text) {
  return String(text || '')
    .replace(BRACKET_NOISE_RE, ' ')
    .replace(MUSIC_SYMBOL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isNonDialogueCue(text) {
  const cleaned = stripNonDialogueNoise(text);
  return !/[A-Za-z0-9]/.test(cleaned);
}

/**
 * Check whether the active primary subtitle track is English so Chunk Mode never
 * wastes Gemini API quota sending Korean/Japanese/Spanish/etc. subtitles to the English prompt.
 */
export function isEnglishSubtitleTrack(track, cues = []) {
  const lang = String(track?.language || '').trim().toLowerCase();
  if (lang) {
    return lang === 'en' || lang.startsWith('en-') || lang.startsWith('en_') || lang === 'eng';
  }

  const label = String(track?.label || '').trim();
  if (label) {
    if (/\benglish\b|영어/i.test(label)) return true;
    if (
      /한국어|korean|日本語|japanese|中文|chinese|español|spanish|français|french|deutsch|german|português|italiano|tiếng việt|ไทย/i.test(
        label
      )
    ) {
      return false;
    }
  }

  if (Array.isArray(cues) && cues.length > 0) {
    let latin = 0;
    let nonLatin = 0;
    let sampled = 0;
    for (const c of cues) {
      const clean = stripNonDialogueNoise(c?.text || '');
      if (!clean) continue;
      latin += (clean.match(/[A-Za-z]/g) || []).length;
      nonLatin += (
        clean.match(/[\uAC00-\uD7AF\u3040-\u30FF\u4E00-\u9FFF\u0400-\u04FF\u0600-\u06FF\u0E00-\u0E7F]/g) ||
        []
      ).length;
      sampled += 1;
      if (sampled >= 10) break;
    }
    if (sampled > 0) {
      return latin > 0 && latin >= nonLatin * 4;
    }
  }

  return true;
}

export function normalizeTokenWord(word) {
  return String(word || '')
    .replace(/’/g, "'")
    .toLowerCase()
    .trim();
}

/**
 * Tokenize subtitle text without altering a single displayed character.
 * Contractions ("don't") and hyphenated words ("well-known") stay as one word token.
 */
export function tokenizeSubtitleText(text) {
  const src = String(text || '');
  if (!src) return [];

  const tokens = [];
  let wordIndex = 0;
  let lastIndex = 0;
  TOKEN_SCAN_RE.lastIndex = 0;

  let m;
  while ((m = TOKEN_SCAN_RE.exec(src)) !== null) {
    if (m.index > lastIndex) {
      tokens.push({
        text: src.slice(lastIndex, m.index),
        type: 'punct',
        normalized: '',
        wordIndex: -1,
      });
    }
    const raw = m[0];
    if (m[1]) {
      tokens.push({ text: raw, type: 'newline', normalized: '', wordIndex: -1 });
    } else if (m[2]) {
      tokens.push({ text: raw, type: 'noise', normalized: '', wordIndex: -1 });
    } else if (m[3]) {
      tokens.push({
        text: raw,
        type: 'word',
        normalized: normalizeTokenWord(raw),
        wordIndex: wordIndex++,
      });
    } else if (m[4]) {
      tokens.push({ text: raw, type: 'space', normalized: '', wordIndex: -1 });
    } else {
      tokens.push({ text: raw, type: 'punct', normalized: '', wordIndex: -1 });
    }
    lastIndex = TOKEN_SCAN_RE.lastIndex;
  }

  if (lastIndex < src.length) {
    tokens.push({
      text: src.slice(lastIndex),
      type: 'punct',
      normalized: '',
      wordIndex: -1,
    });
  }

  return tokens;
}

function extractNormalizedWords(phrase) {
  return tokenizeSubtitleText(phrase)
    .filter((t) => t.type === 'word')
    .map((t) => t.normalized)
    .filter(Boolean);
}

const DANGLING_DETERMINERS = new Set([
  'the', 'a', 'an', 'my', 'your', 'his', 'her', 'its', 'our', 'their',
  'this', 'that', 'these', 'those',
]);

/**
 * Trim accidental leading/trailing determiners (e.g. "beats the" when baseForm is "beat",
 * or "the grenade" when baseForm is "grenade") without touching legitimate idioms like
 * "on the house", "worth a shot", or "a piece of cake".
 */
export function sanitizeChunkSurface(surface, baseForm) {
  const cleanSurface = String(surface || '').trim();
  const cleanBase = String(baseForm || '').trim();
  if (!cleanSurface) return '';

  const sTokens = tokenizeSubtitleText(cleanSurface).filter((t) => t.type === 'word');
  const bWords = extractNormalizedWords(cleanBase);
  if (sTokens.length < 2 || bWords.length === 0) return cleanSurface;

  let startIdx = 0;
  let endIdx = sTokens.length - 1;

  while (endIdx > startIdx) {
    const lastWord = sTokens[endIdx].normalized;
    const baseLast = bWords[bWords.length - 1];
    if (DANGLING_DETERMINERS.has(lastWord) && lastWord !== baseLast) {
      endIdx -= 1;
    } else {
      break;
    }
  }

  while (startIdx < endIdx) {
    const firstWord = sTokens[startIdx].normalized;
    const baseFirst = bWords[0];
    if (DANGLING_DETERMINERS.has(firstWord) && firstWord !== baseFirst) {
      startIdx += 1;
    } else {
      break;
    }
  }

  if (startIdx === 0 && endIdx === sTokens.length - 1) {
    return cleanSurface;
  }
  return sTokens
    .slice(startIdx, endIdx + 1)
    .map((t) => t.text)
    .join(' ');
}

/**
 * Map analyzed chunks onto tokenized subtitle text.
 * Supports contiguous multi-word chunks and separable 2-part phrasal verbs (gap <= 2 words).
 * Returns `{ tokens, matchedChunks }` where each token carries `chunkIndex` (-1 if none).
 */
export function mapChunksToTokens(tokens, chunks) {
  const annotated = tokens.map((t) => ({ ...t, chunkIndex: -1 }));
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return { tokens: annotated, matchedChunks: [] };
  }

  const wordPositions = [];
  for (let i = 0; i < annotated.length; i++) {
    if (annotated[i].type === 'word') {
      wordPositions.push(i);
    }
  }
  if (wordPositions.length === 0) {
    return { tokens: annotated, matchedChunks: [] };
  }

  // Sort chunks longest-first so multi-word phrases win over shorter sub-phrases
  const sorted = chunks
    .map((c) => {
      const baseForm = String(c?.baseForm || c?.surface || '').trim();
      const surface = sanitizeChunkSurface(String(c?.surface || '').trim(), baseForm);
      return {
        surface,
        baseForm,
        meaningEn: String(c?.meaningEn || '').trim(),
        subChunks: Array.isArray(c?.subChunks)
          ? c.subChunks.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 2)
          : [],
        source: c?.source || 'ai',
        words: extractNormalizedWords(surface),
      };
    })
    .filter((c) => c.words.length > 0)
    .sort((a, b) => b.words.length - a.words.length || b.surface.length - a.surface.length);

  const usedTokenIndices = new Set();
  const matchedChunks = [];

  for (const chunk of sorted) {
    const wLen = chunk.words.length;
    let foundWordSlotIndices = null;

    // 1) Exact contiguous word-sequence match (do not bridge across newlines or unquoted list commas)
    const surfaceAllowsComma = /[,;]/.test(chunk.surface);
    for (let i = 0; i <= wordPositions.length - wLen; i++) {
      let ok = true;
      for (let j = 0; j < wLen; j++) {
        const tokIdx = wordPositions[i + j];
        if (usedTokenIndices.has(tokIdx) || annotated[tokIdx].normalized !== chunk.words[j]) {
          ok = false;
          break;
        }
        if (j > 0) {
          const prevTokIdx = wordPositions[i + j - 1];
          for (let k = prevTokIdx + 1; k < tokIdx; k++) {
            if (annotated[k].type === 'newline') {
              ok = false;
              break;
            }
            if (!surfaceAllowsComma && annotated[k].type === 'punct' && /[,;]/.test(annotated[k].text)) {
              ok = false;
              break;
            }
          }
          if (!ok) break;
        }
      }
      if (ok) {
        foundWordSlotIndices = [];
        for (let j = 0; j < wLen; j++) {
          foundWordSlotIndices.push(wordPositions[i + j]);
        }
        break;
      }
    }

    // 2) Separable phrasal verb fallback (e.g., "took the tiara off" matching "take off", max gap 3 words, no clause break)
    if (!foundWordSlotIndices && wLen === 2) {
      for (let i = 0; i < wordPositions.length; i++) {
        const firstTokIdx = wordPositions[i];
        if (usedTokenIndices.has(firstTokIdx) || annotated[firstTokIdx].normalized !== chunk.words[0]) {
          continue;
        }
        for (let gap = 1; gap <= 3 && i + 1 + gap < wordPositions.length; gap++) {
          const secondTokIdx = wordPositions[i + 1 + gap];
          if (usedTokenIndices.has(secondTokIdx) || annotated[secondTokIdx].normalized !== chunk.words[1]) {
            continue;
          }
          let blocked = false;
          for (let k = firstTokIdx + 1; k < secondTokIdx; k++) {
            if (annotated[k].type === 'newline') {
              blocked = true;
              break;
            }
            if (annotated[k].type === 'punct' && /[,;.!?]/.test(annotated[k].text)) {
              blocked = true;
              break;
            }
          }
          if (!blocked) {
            foundWordSlotIndices = [firstTokIdx, secondTokIdx];
            break;
          }
        }
        if (foundWordSlotIndices) break;
      }
    }

    if (!foundWordSlotIndices) continue;

    const chunkIdx = matchedChunks.length;
    const isContiguousSpan =
      foundWordSlotIndices.length > 1 &&
      foundWordSlotIndices[foundWordSlotIndices.length - 1] - foundWordSlotIndices[0] <=
        foundWordSlotIndices.length * 2 + 2;

    const coveredTokens = new Set(foundWordSlotIndices);
    if (isContiguousSpan && foundWordSlotIndices.length === wLen) {
      const spanStart = foundWordSlotIndices[0];
      const spanEnd = foundWordSlotIndices[foundWordSlotIndices.length - 1];
      let hasNewlineOrOtherWord = false;
      for (let k = spanStart; k <= spanEnd; k++) {
        if (annotated[k].type === 'newline') {
          hasNewlineOrOtherWord = true;
          break;
        }
        if (annotated[k].type === 'word' && !coveredTokens.has(k)) {
          hasNewlineOrOtherWord = true;
          break;
        }
      }
      if (!hasNewlineOrOtherWord) {
        for (let k = spanStart; k <= spanEnd; k++) {
          coveredTokens.add(k);
        }
      }
    }

    const tokenIndices = Array.from(coveredTokens).sort((a, b) => a - b);
    for (const idx of tokenIndices) {
      usedTokenIndices.add(idx);
      annotated[idx].chunkIndex = chunkIdx;
    }

    matchedChunks.push({
      chunkIndex: chunkIdx,
      tokenIndices,
      surface: chunk.surface,
      baseForm: chunk.baseForm,
      meaningEn: chunk.meaningEn,
      subChunks: chunk.subChunks.filter(
        (sub) => normalizeTokenWord(sub) !== normalizeTokenWord(chunk.baseForm)
      ),
      source: chunk.source,
    });
  }

  return { tokens: annotated, matchedChunks };
}

const IRREGULAR_VERB_BASE = {
  was: 'be', were: 'be', been: 'be', am: 'be', is: 'be', are: 'be',
  beat: 'beat', beaten: 'beat', became: 'become', began: 'begin', begun: 'begin',
  bent: 'bend', bit: 'bite', bitten: 'bite', blew: 'blow', blown: 'blow',
  broke: 'break', broken: 'break', brought: 'bring', built: 'build', burnt: 'burn',
  bought: 'buy', caught: 'catch', chose: 'choose', chosen: 'choose', came: 'come',
  dealt: 'deal', dug: 'dig', did: 'do', done: 'do', drew: 'draw', drawn: 'draw',
  drank: 'drink', drunk: 'drink', drove: 'drive', driven: 'drive', ate: 'eat', eaten: 'eat',
  fell: 'fall', fallen: 'fall', fed: 'feed', felt: 'feel', fought: 'fight', found: 'find',
  flew: 'fly', flown: 'fly', forgot: 'forget', forgotten: 'forget', froze: 'freeze', frozen: 'freeze',
  got: 'get', gotten: 'get', gave: 'give', given: 'give', went: 'go', gone: 'go',
  grew: 'grow', grown: 'grow', hung: 'hang', had: 'have', has: 'have', heard: 'hear',
  hid: 'hide', hidden: 'hide', held: 'hold', kept: 'keep', knew: 'know', known: 'know',
  laid: 'lay', led: 'lead', left: 'leave', lent: 'lend', lit: 'light', lost: 'lose',
  made: 'make', meant: 'mean', met: 'meet', paid: 'pay', ran: 'run',
  rang: 'ring', rung: 'ring', rose: 'rise', risen: 'rise', said: 'say',
  saw: 'see', seen: 'see', sold: 'sell', sent: 'send', shook: 'shake', shaken: 'shake',
  shone: 'shine', shot: 'shoot', showed: 'show', shown: 'show', sang: 'sing', sung: 'sing',
  sank: 'sink', sunk: 'sink', sat: 'sit', slept: 'sleep', slid: 'slide',
  spoke: 'speak', spoken: 'speak', spent: 'spend', spun: 'spin', stood: 'stand',
  stole: 'steal', stolen: 'steal', stuck: 'stick', struck: 'strike', swore: 'swear', sworn: 'swear',
  swept: 'sweep', swam: 'swim', swum: 'swim', swung: 'swing', took: 'take', taken: 'take',
  taught: 'teach', tore: 'tear', torn: 'tear', told: 'tell', thought: 'think',
  threw: 'throw', thrown: 'throw', understood: 'understand', woke: 'wake', woken: 'wake',
  wore: 'wear', worn: 'wear', won: 'win', wrote: 'write', written: 'write',
};

function wordsMatchInflected(surfaceWord, baseWord) {
  const s = normalizeTokenWord(surfaceWord);
  const b = normalizeTokenWord(baseWord);
  if (!s || !b) return false;
  if (s === b) return true;
  if (IRREGULAR_VERB_BASE[s] === b) return true;

  // Regular plural / 3rd-person singular (-s, -es, -ies)
  if (s === `${b}s` || s === `${b}es`) return true;
  if (b.endsWith('y') && b.length > 2 && s === `${b.slice(0, -1)}ies`) return true;

  // Regular past / participle (-d, -ed, -ied, doubled consonant + ed)
  if (s === `${b}ed` || (b.endsWith('e') && s === `${b}d`)) return true;
  if (b.endsWith('y') && b.length > 2 && s === `${b.slice(0, -1)}ied`) return true;
  if (s.endsWith('ed') && s.length === b.length + 3 && s.startsWith(b) && s[b.length] === b[b.length - 1]) {
    return true;
  }

  // Regular progressive (-ing, drop-e + ing, doubled consonant + ing)
  if (s === `${b}ing`) return true;
  if (b.endsWith('e') && b.length > 2 && s === `${b.slice(0, -1)}ing`) return true;
  if (b.endsWith('ie') && b.length > 2 && s === `${b.slice(0, -2)}ying`) return true;
  if (s.endsWith('ing') && s.length === b.length + 4 && s.startsWith(b) && s[b.length] === b[b.length - 1]) {
    return true;
  }

  return false;
}

/**
 * Promote an on-demand Alt/Option+Hover word lookup into a cue's chunk list so it
 * gets the exact same dotted underline & hover-popup behavior as pre-analyzed chunks.
 * - Matches `baseForm` first with inflection & separable phrasal verb support:
 *   e.g. hovering "measures" in "Tape measures?" with baseForm "tape measure" -> "Tape measures";
 *   hovering "took" in "took the tiara off" with baseForm "take off" -> "took the tiara off".
 * - Falls back to the exact hovered `word` (e.g. inflected "running" with baseForm "run").
 * - Never overlaps or breaks an existing chunk (e.g. "bathtub" inside "turn that bathtub into").
 */
export function promoteWordLookupToCueChunks(
  cueText,
  existingChunks = [],
  { word = '', baseForm = '', meaningEn = '', chunkFilter = null } = {}
) {
  const cleanWord = String(word || '').trim();
  const cleanBase = String(baseForm || cleanWord).trim();
  const cleanMeaning = String(meaningEn || '').trim();
  const prev = Array.isArray(existingChunks) ? existingChunks : [];

  if (!cleanWord || !cleanMeaning || !cueText) {
    return { promoted: false, chunks: prev };
  }

  const rawTokens = tokenizeSubtitleText(String(cueText));
  // Only currently VISIBLE chunks should block overlaps; AI chunks hidden by the active
  // display filter (e.g. advanced_vocab OFF in Immersion preset) must still be promotable.
  const visibleExisting = chunkFilter ? filterChunksBySettings(prev, chunkFilter) : prev;
  const { tokens } = mapChunksToTokens(rawTokens, visibleExisting);
  const normHovered = normalizeTokenWord(cleanWord);

  const wordIndices = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type === 'word' && tokens[i].normalized) {
      wordIndices.push(i);
    }
  }

  const hasBlockedBetween = (startIdx, endIdx, allowComma = false) => {
    for (let k = startIdx; k <= endIdx; k++) {
      if (tokens[k].type === 'newline' || tokens[k].chunkIndex >= 0) return true;
      if (!allowComma && tokens[k].type === 'punct' && /[,;.!?]/.test(tokens[k].text)) return true;
    }
    return false;
  };

  const sliceSpan = (startIdx, endIdx) =>
    tokens
      .slice(startIdx, endIdx + 1)
      .map((t) => t.text)
      .join('')
      .trim();

  const findInflectedPhraseSpan = (phrase, requireHoveredAnchor = false) => {
    const phraseWords = tokenizeSubtitleText(String(phrase || ''))
      .filter((t) => t.type === 'word' && t.normalized)
      .map((t) => t.normalized);
    if (phraseWords.length === 0) return '';
    const allowComma = /[,;]/.test(String(phrase || ''));

    // 1) Contiguous inflected match (e.g. "Tape measures" for "tape measure", "Charleston chew" for "Charleston Chew")
    for (let i = 0; i <= wordIndices.length - phraseWords.length; i++) {
      let ok = true;
      let includesHovered = false;
      for (let j = 0; j < phraseWords.length; j++) {
        const tokIdx = wordIndices[i + j];
        if (tokens[tokIdx].chunkIndex >= 0 || !wordsMatchInflected(tokens[tokIdx].normalized, phraseWords[j])) {
          ok = false;
          break;
        }
        if (tokens[tokIdx].normalized === normHovered) {
          includesHovered = true;
        }
      }
      if (!ok || (requireHoveredAnchor && !includesHovered)) continue;

      const startIdx = wordIndices[i];
      const endIdx = wordIndices[i + phraseWords.length - 1];
      if (hasBlockedBetween(startIdx, endIdx, allowComma)) continue;
      return sliceSpan(startIdx, endIdx);
    }

    // 2) Separable 2-part phrasal verb span (e.g. "took the tiara off" for "take off", gap 1..3 words)
    if (phraseWords.length === 2) {
      for (let i = 0; i < wordIndices.length; i++) {
        const firstIdx = wordIndices[i];
        if (tokens[firstIdx].chunkIndex >= 0 || !wordsMatchInflected(tokens[firstIdx].normalized, phraseWords[0])) {
          continue;
        }
        for (let gap = 1; gap <= 3 && i + 1 + gap < wordIndices.length; gap++) {
          const secondIdx = wordIndices[i + 1 + gap];
          if (
            tokens[secondIdx].chunkIndex >= 0 ||
            !wordsMatchInflected(tokens[secondIdx].normalized, phraseWords[1])
          ) {
            continue;
          }
          const includesHovered =
            tokens[firstIdx].normalized === normHovered || tokens[secondIdx].normalized === normHovered;
          if (requireHoveredAnchor && !includesHovered) continue;
          if (hasBlockedBetween(firstIdx, secondIdx, false)) continue;
          return sliceSpan(firstIdx, secondIdx);
        }
      }
    }

    return '';
  };

  let surface = '';
  if (cleanBase && normalizeTokenWord(cleanBase) !== normHovered) {
    surface = findInflectedPhraseSpan(cleanBase, true) || findInflectedPhraseSpan(cleanBase, false);
  }
  if (!surface) {
    surface = findInflectedPhraseSpan(cleanWord, false);
  }
  if (!surface) {
    return { promoted: false, chunks: prev };
  }

  const normSurface = surface.toLowerCase().replace(/\s+/g, ' ');
  const existingIdx = prev.findIndex(
    (c) =>
      c &&
      String(c.surface || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ') === normSurface
  );
  if (existingIdx >= 0) {
    const existing = prev[existingIdx];
    if (existing.source === 'user') {
      return { promoted: false, chunks: prev };
    }
    // Upgrade a hidden (filtered-out) AI/fallback chunk to source: 'user' so it bypasses
    // category filters and gets a dotted underline immediately.
    const upgraded = {
      ...existing,
      surface,
      baseForm: cleanBase || existing.baseForm || surface,
      meaningEn: cleanMeaning || existing.meaningEn || '',
      subChunks: Array.isArray(existing.subChunks) ? existing.subChunks : [],
      source: 'user',
    };
    const next = prev.slice();
    next[existingIdx] = upgraded;
    return {
      promoted: true,
      chunk: upgraded,
      chunks: next,
    };
  }

  const newChunk = {
    surface,
    baseForm: cleanBase || surface,
    meaningEn: cleanMeaning,
    subChunks: [],
    source: 'user',
  };

  return {
    promoted: true,
    chunk: newChunk,
    chunks: [...prev, newChunk],
  };
}

/**
 * Remove a specific chunk from a cue's chunk list (triggered by Shift + Hover).
 * Matches by normalized `surface` (and `baseForm` as fallback).
 */
export function removeChunkFromCueChunks(existingChunks = [], { surface = '', baseForm = '' } = {}) {
  const prev = Array.isArray(existingChunks) ? existingChunks : [];
  const norm = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  const targetSurface = norm(surface);
  const targetBase = norm(baseForm);
  if (!targetSurface && !targetBase) {
    return { removed: false, chunks: prev };
  }

  let removedChunk = null;
  const next = [];
  for (const c of prev) {
    if (!removedChunk && c) {
      const cSurface = norm(c.surface);
      const cBase = norm(c.baseForm);
      const matchesSurface = targetSurface && cSurface === targetSurface;
      const matchesBase = !targetSurface && targetBase && cBase === targetBase;
      if (matchesSurface || matchesBase) {
        removedChunk = c;
        continue;
      }
    }
    next.push(c);
  }

  if (!removedChunk) {
    return { removed: false, chunks: prev };
  }
  return {
    removed: true,
    removedChunk,
    chunks: next,
  };
}

/**
 * Plan a 2~3 minute Sliding Window chunk analysis batch around `currentIndex`.
 * Instead of burning quota on an entire 600-cue episode up front, only analyzes
 * `[currentIndex - backCues, currentIndex + aheadCues]` (~60 cues = 1 request)
 * and refills quietly only when playback approaches within `refillAheadCues` of uncached cues.
 */
export function planSlidingWindowBatch(
  cues,
  currentIndex = 0,
  {
    backCues = 5,
    aheadCues = 55,
    priorityRadius = 5,
    refillAheadCues = 20,
    maxBatchSize = 60,
    cachedCueIds = null,
    forceImmediate = false,
  } = {}
) {
  if (!Array.isArray(cues) || cues.length === 0) {
    return { needsFetch: false, priorityBatch: [], windowBatch: [], totalPending: 0 };
  }

  const safeCenter =
    Number.isFinite(currentIndex) && currentIndex >= 0
      ? Math.min(cues.length - 1, Math.floor(currentIndex))
      : 0;

  const winStart = Math.max(0, safeCenter - backCues);
  const winEnd = Math.min(cues.length - 1, safeCenter + aheadCues);
  const pStart = Math.max(0, safeCenter - priorityRadius);
  const pEnd = Math.min(cues.length - 1, safeCenter + priorityRadius);
  const refillEnd = Math.min(cues.length - 1, safeCenter + refillAheadCues);

  const isCached = (id) => {
    if (!cachedCueIds) return false;
    if (typeof cachedCueIds.has === 'function') return cachedCueIds.has(id);
    return false;
  };

  // Check if any dialogue cue within the immediate refill horizon is still uncached
  let hasUncachedNear = Boolean(forceImmediate);
  if (!hasUncachedNear) {
    for (let i = winStart; i <= refillEnd; i++) {
      const cue = cues[i];
      if (!cue || !cue.id || isNonDialogueCue(cue.text)) continue;
      if (!isCached(cue.id)) {
        hasUncachedNear = true;
        break;
      }
    }
  }

  if (!hasUncachedNear) {
    return { needsFetch: false, priorityBatch: [], windowBatch: [], totalPending: 0 };
  }

  // Check if current cue itself (or immediate ±priorityRadius) needs urgent priority fetch
  const priorityBatch = [];
  const windowBatch = [];
  const cap = Math.max(10, Math.min(70, Number(maxBatchSize) || 60));

  for (let i = winStart; i <= winEnd; i++) {
    const cue = cues[i];
    if (!cue || !cue.id || isNonDialogueCue(cue.text)) continue;
    if (isCached(cue.id)) continue;

    const item = { id: cue.id, text: stripNonDialogueNoise(cue.text) };
    if (i >= pStart && i <= pEnd) {
      priorityBatch.push(item);
    } else if (windowBatch.length < cap) {
      windowBatch.push(item);
    }
  }

  // Only pause for an urgent priority batch when the current cue (or immediate next 2 cues, e.g. right after [music])
  // is still uncached. When playback is already covered and we're simply refilling ahead, use 1 quiet windowBatch!
  let immediateUncached = false;
  const immStart = Math.max(0, safeCenter - 1);
  const immEnd = Math.min(cues.length - 1, safeCenter + 2);
  for (let i = immStart; i <= immEnd; i++) {
    const c = cues[i];
    if (c && c.id && !isNonDialogueCue(c.text) && !isCached(c.id)) {
      immediateUncached = true;
      break;
    }
  }

  if (!immediateUncached && priorityBatch.length > 0) {
    const merged = [...priorityBatch, ...windowBatch].slice(0, cap);
    return {
      needsFetch: merged.length > 0,
      priorityBatch: [],
      windowBatch: merged,
      totalPending: merged.length,
    };
  }

  const totalPending = priorityBatch.length + windowBatch.length;
  return {
    needsFetch: totalPending > 0,
    priorityBatch,
    windowBatch,
    totalPending,
  };
}

export const CHUNK_CATEGORIES = [
  'idiom_phrasal',
  'spoken_expr',
  'cultural_icon',
  'advanced_vocab',
];

const CHUNK_CATEGORY_SET = new Set(CHUNK_CATEGORIES);

export function normalizeChunkCategory(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (CHUNK_CATEGORY_SET.has(val)) return val;
  // Backward/spec aliases
  if (val === 'collocation_pattern' || val === 'a') return 'idiom_phrasal';
  if (val === 'filler_interjection' || val === 'b') return 'spoken_expr';
  if (val === 'slang_culture' || val === 'c') return 'cultural_icon';
  if (val === 'd') return 'advanced_vocab';
  return 'idiom_phrasal';
}

/**
 * 0ms client-side filter for cached chunks.
 * User-promoted chunks (`source === 'user'` via Alt/Option+Hover) are ALWAYS protected.
 */
export function filterChunksBySettings(chunks, chunkFilter) {
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  const cats = chunkFilter && typeof chunkFilter === 'object' ? chunkFilter.categories : null;
  if (!cats || typeof cats !== 'object') return chunks;

  return chunks.filter((chunk) => {
    if (!chunk || typeof chunk !== 'object') return false;
    if (chunk.source === 'user') return true;
    const cat = normalizeChunkCategory(chunk.category);
    return cats[cat] !== false;
  });
}

export const CHUNK_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          cueId: { type: 'string' },
          chunks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                surface: { type: 'string' },
                baseForm: { type: 'string' },
                category: {
                  type: 'string',
                  enum: CHUNK_CATEGORIES,
                },
                meaningEn: { type: 'string' },
                subChunks: {
                  type: 'array',
                  items: { type: 'string' },
                },
              },
              required: ['surface', 'baseForm', 'category', 'meaningEn', 'subChunks'],
            },
          },
        },
        required: ['cueId', 'chunks'],
      },
    },
  },
  required: ['items'],
};

export function buildChunkAnalysisPrompt(batchCues) {
  const lines = batchCues.map((c) => `${c.id}: ${c.text}`).join('\n');
  return [
    'You are an expert English linguistics tutor helping ESL learners watch Disney+ shows.',
    'For each subtitle cue ("<cueId>: <English dialogue>"), extract ONLY high-value learning items and tag each item with its exact "category":',
    '(A) category="idiom_phrasal": Useful multi-word English chunks — phrasal verbs ("put up with", "figure out"), idioms ("worth a shot", "on the house", "give him a pass"), and natural collocations ("make sense", "bad habit").',
    '(B) category="spoken_expr": Short natural spoken expressions/exclamations worth learning as a whole phrase (e.g. "It\'s stuck", "What the hell", "Fair enough", "No wonder", "Beats me") and vivid colloquial hyphenated compounds (e.g. "frowny-face", "half-baked", "mind-blowing", "dead-end").',
    '(C) category="cultural_icon": Genuinely FAMOUS real-world people, historical figures, or major cultural icons (e.g. "Albert Einstein", "Shakespeare", "Taylor Swift"): extract their full name as ONE chunk with a 1-line English identity and empty "subChunks".',
    '(D) category="advanced_vocab": Sparingly (at most 1-2 per cue), uncommon concrete objects or vivid B2+/C1 vocabulary words worth looking up (e.g. "grenade", "splintery", "plank", "maim", "chandelier").',
    'Rules:',
    '1. Strictly skip common/everyday words ("spray", "dad", "hotel", "house", "good", "know", "look", "like"), trivial fillers ("Oh", "Yeah", "Okay", "Um"), basic grammar combos ("I am", "in the", "to be", "that is"), and ordinary/fictional character names ("Ray Eastman", "Haley", "Luke", "Phil").',
    '2. OMIT cues completely from "items" if they have NO high-value items (saves output tokens).',
    '3. "surface" MUST be the exact substring from the cue; "baseForm" is the dictionary lemma (or full name/expression); "category" MUST be one of "idiom_phrasal", "spoken_expr", "cultural_icon", "advanced_vocab"; "meaningEn" is <= 10 English words; "subChunks" has 0-2 smaller expressions not duplicating baseForm (empty for single words or famous people).',
    '4. NEVER merge comma-separated list items into one chunk (e.g. in "intuition, savvy, and cunning", extract each worthy word separately — NEVER combine them into "intuition savvy cunning").',
    'Return valid JSON strictly matching the schema.',
    '',
    'Cues:',
    lines,
  ].join('\n');
}

function extractJsonObject(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    try {
      return JSON.parse(fenced);
    } catch {
      const start = fenced.indexOf('{');
      const end = fenced.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try {
          return JSON.parse(fenced.slice(start, end + 1));
        } catch {
          return null;
        }
      }
      return null;
    }
  }
}

/**
 * Parse and sanitize Gemini's structured JSON chunk batch response.
 * Omitted cues are automatically marked as analyzed with `chunks: []`.
 */
export function parseChunkBatchResponse(rawText, batchCues) {
  const parsed = extractJsonObject(rawText);
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: t('errChunkParse', undefined, 'Failed to parse chunk JSON response.') };
  }

  const cueMap = new Map();
  for (const c of batchCues || []) {
    if (c && c.id) cueMap.set(c.id, String(c.text || ''));
  }

  const chunksByCueId = {};
  for (const id of cueMap.keys()) {
    chunksByCueId[id] = { source: 'ai', chunks: [] };
  }

  const items = Array.isArray(parsed.items) ? parsed.items : [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const cueId = String(item.cueId || '').trim();
    if (!cueMap.has(cueId)) continue;

    const rawChunks = Array.isArray(item.chunks) ? item.chunks : [];
    const cleaned = [];
    const seenSurfaces = new Set();

    for (const c of rawChunks) {
      if (!c || typeof c !== 'object') continue;
      const baseForm = String(c.baseForm || c.surface || '').trim();
      const surface = sanitizeChunkSurface(String(c.surface || '').trim(), baseForm);
      const meaningEn = String(c.meaningEn || '').trim();
      if (!surface || !baseForm) continue;

      const normSurface = normalizeTokenWord(surface);
      if (!normSurface || seenSurfaces.has(normSurface)) continue;
      seenSurfaces.add(normSurface);

      const normBase = normalizeTokenWord(baseForm);
      const subChunks = [];
      if (Array.isArray(c.subChunks)) {
        for (const sub of c.subChunks) {
          const s = String(sub || '').trim();
          const normSub = normalizeTokenWord(s);
          if (!s || !normSub || normSub === normBase) continue;
          if (!subChunks.some((existing) => normalizeTokenWord(existing) === normSub)) {
            subChunks.push(s);
          }
          if (subChunks.length >= 2) break;
        }
      }

      cleaned.push({
        surface,
        baseForm,
        category: normalizeChunkCategory(c.category),
        meaningEn,
        subChunks,
        source: 'ai',
      });
    }

    chunksByCueId[cueId] = { source: 'ai', chunks: cleaned };
  }

  return { ok: true, chunksByCueId };
}

export const WORD_LOOKUP_SCHEMA = {
  type: 'object',
  properties: {
    baseForm: { type: 'string' },
    meaningEn: { type: 'string' },
  },
  required: ['baseForm', 'meaningEn'],
};

export function buildWordLookupPrompt(word, sentence = '') {
  const cleanWord = String(word || '').trim();
  const cleanSentence = stripNonDialogueNoise(sentence);
  return [
    'You are a concise English dictionary for ESL learners.',
    `Define "${cleanWord}" as used in this subtitle sentence: "${cleanSentence || cleanWord}".`,
    'Rules:',
    '1. "baseForm": dictionary lemma form of the word — if it clearly forms a compound noun (e.g. "tape measure" in "Tape measures?") or phrasal verb (e.g. "take off" in "took the tiara off") in the sentence, return that full compound/phrasal verb; preserve hyphenated compounds like "half-empty".',
    '2. "meaningEn": one crisp English definition (<= 12 words, no Korean, no example sentence).',
    'Return valid JSON matching the schema.',
  ].join('\n');
}

export function parseWordLookupResponse(rawText, fallbackWord = '') {
  const parsed = extractJsonObject(rawText);
  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: t('errWordParse', undefined, 'Failed to parse word meaning JSON response.') };
  }
  const baseForm = String(parsed.baseForm || fallbackWord || '').trim();
  const meaningEn = String(parsed.meaningEn || '').trim();
  if (!meaningEn) {
    return { ok: false, error: t('errWordEmptyResp', undefined, 'Word meaning response was empty.') };
  }
  return {
    ok: true,
    baseForm: baseForm || String(fallbackWord || '').trim(),
    meaningEn,
  };
}

/**
 * Build forced-English Google Search URL for either 'means' or 'image' lookup.
 */
export function buildGoogleSearchUrl(term, mode = 'means') {
  const clean = String(term || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (mode === 'image') {
    return `https://www.google.com/search?udm=2&q=${encodeURIComponent(clean)}&hl=en&gl=us`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(`${clean} means`)}&hl=en&gl=us&lr=lang_en`;
}

/**
 * Transparently migrate any legacy chunk cache entries that were saved under
 * shifted (AI-sync / manual-sync) `cue.legacyId` keys onto the permanent
 * sync-invariant `cue.id` key so pre-existing synced caches are never lost.
 * Returns the number of migrated entries.
 */
export function reconcileShiftedChunkCache(cues, chunkCache) {
  if (!Array.isArray(cues) || cues.length === 0 || !(chunkCache instanceof Map) || chunkCache.size === 0) {
    return 0;
  }
  let migrated = 0;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (!cue || !cue.id || !cue.legacyId || cue.legacyId === cue.id) continue;
    if (!chunkCache.has(cue.legacyId)) continue;
    const legacyEntry = chunkCache.get(cue.legacyId);
    const existing = chunkCache.get(cue.id);
    if (!existing || (existing.source !== 'ai' && legacyEntry?.source === 'ai')) {
      chunkCache.set(cue.id, legacyEntry);
      migrated += 1;
    }
    chunkCache.delete(cue.legacyId);
  }
  return migrated;
}

/**
 * Compute AI vs local-fallback source breakdown across the current primary cues.
 * Percentages reflect the AI / Local share of analyzed cues (summing to 100% when analyzedCount > 0).
 */
export function computeChunkSourceStats(cues, chunkCache) {
  const list = Array.isArray(cues) ? cues : [];
  const totalCues = list.length;
  if (totalCues === 0 || !chunkCache || typeof chunkCache.get !== 'function') {
    return {
      aiCount: 0,
      localCount: 0,
      analyzedCount: 0,
      totalCues,
      aiPct: 0,
      localPct: 0,
    };
  }

  let aiCount = 0;
  let localCount = 0;
  for (let i = 0; i < totalCues; i++) {
    const cue = list[i];
    if (!cue || !cue.id) continue;
    const entry = chunkCache.get(cue.id);
    if (!entry) continue;
    if (entry.source === 'fallback') {
      localCount += 1;
    } else {
      aiCount += 1;
    }
  }

  const analyzedCount = aiCount + localCount;
  if (analyzedCount === 0) {
    return {
      aiCount: 0,
      localCount: 0,
      analyzedCount: 0,
      totalCues,
      aiPct: 0,
      localPct: 0,
    };
  }

  const aiPct = Math.round((aiCount / analyzedCount) * 100);
  const localPct = 100 - aiPct;
  return {
    aiCount,
    localCount,
    analyzedCount,
    totalCues,
    aiPct,
    localPct,
  };
}

/**
 * Build a compact cueId -> [{ surface, baseForm }] map for display-only underlines
 * in the Side Panel subtitle list (omits cues with no chunks to keep IPC payloads tiny).
 */
export function buildChunkHighlightsPayload(cues, chunkCache, chunkFilter = null) {
  const out = {};
  if (!Array.isArray(cues) || !chunkCache || typeof chunkCache.get !== 'function') {
    return out;
  }
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (!cue || !cue.id) continue;
    const entry = chunkCache.get(cue.id);
    if (!entry || !Array.isArray(entry.chunks) || entry.chunks.length === 0) continue;
    const visibleChunks = chunkFilter
      ? filterChunksBySettings(entry.chunks, chunkFilter)
      : entry.chunks;
    if (visibleChunks.length === 0) continue;
    const compact = [];
    for (const c of visibleChunks) {
      if (!c || !c.surface) continue;
      compact.push({
        surface: c.surface,
        baseForm: c.baseForm || c.surface,
      });
    }
    if (compact.length > 0) {
      out[cue.id] = compact;
    }
  }
  return out;
}
