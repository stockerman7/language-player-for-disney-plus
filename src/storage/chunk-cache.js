// Persistent per-episode byte-budgeted LRU cache for AI-analyzed subtitle chunks in chrome.storage.local.
// Uses a compact storage layout (~25-35KB/episode) with a 7.5MB byte budget (~150-200 episodes)
// safely inside Chrome's standard 10MB storage.local quota without requiring unlimitedStorage.
// Only persists 'ai' results so 'fallback' cues can upgrade to AI once quota/key is available.

import { extractEpisodeKey } from './ai-sync-cache.js';
import { normalizeChunkCategory } from '../core/chunk-engine.js';

const CATEGORY_TO_CODE = {
  idiom_phrasal: 'a',
  spoken_expr: 'b',
  cultural_icon: 'c',
  advanced_vocab: 'd',
};

const CODE_TO_CATEGORY = {
  a: 'idiom_phrasal',
  b: 'spoken_expr',
  c: 'cultural_icon',
  d: 'advanced_vocab',
};

export const CHUNK_CACHE_STORAGE_KEY = 'dlp_chunk_cache_v1';
export const MAX_CACHED_CHUNK_EPISODES = 200;
export const MAX_CHUNK_CACHE_BYTES = Math.floor(7.5 * 1024 * 1024); // 7.5 MB safe budget under 10 MB quota
export const CHUNK_CACHE_SCHEMA_VERSION = 4; // includes spoken exclamations & uncommon vivid nouns

/**
 * Model-agnostic canonical cache key per (schema, episode, subtitle track).
 * Switching Gemini models reuses already-analyzed episode chunks without re-fetching.
 */
export function buildChunkCacheKey(pathname, trackKey) {
  const ep = extractEpisodeKey(pathname);
  if (!ep) return '';
  const safeTrack = String(trackKey || 'primary').trim().slice(0, 64);
  return `v${CHUNK_CACHE_SCHEMA_VERSION}|${ep}|${safeTrack}`;
}

function isValidEpisodeEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  return Boolean(
    (entry.c && typeof entry.c === 'object') ||
      Array.isArray(entry.e) ||
      (entry.cues && typeof entry.cues === 'object')
  );
}

function encodeChunkTuple(chunk) {
  const surface = String(chunk?.surface || '').trim();
  if (!surface) return null;
  const baseForm = String(chunk?.baseForm || surface).trim();
  const meaningEn = String(chunk?.meaningEn || '').trim();
  const subChunks = Array.isArray(chunk?.subChunks)
    ? chunk.subChunks.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 2)
    : [];
  const isUser = chunk?.source === 'user';
  const category = normalizeChunkCategory(chunk?.category);
  const catCode = CATEGORY_TO_CODE[category] || 'a';

  // Compact tuple: [surface, baseFormOrEmpty, meaningEn, subChunks?, isUser?, catCode?]
  // Omit default trailing fields to keep episode payloads ultra-compact (~25-35KB).
  const baseEncoded = baseForm && baseForm !== surface ? baseForm : '';
  const tuple = [surface, baseEncoded, meaningEn];
  if (catCode !== 'a') {
    tuple.push(subChunks, isUser ? 1 : 0, catCode);
  } else if (isUser) {
    tuple.push(subChunks, 1);
  } else if (subChunks.length > 0) {
    tuple.push(subChunks);
  }
  return tuple;
}

function decodeChunkItem(item) {
  if (Array.isArray(item)) {
    const surface = String(item[0] || '').trim();
    if (!surface) return null;
    const baseForm = String(item[1] || '').trim() || surface;
    const meaningEn = String(item[2] || '').trim();
    const subChunks = Array.isArray(item[3])
      ? item[3].map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    const source = item[4] === 1 ? 'user' : 'ai';
    const rawCat = typeof item[5] === 'string' ? CODE_TO_CATEGORY[item[5]] || item[5] : 'idiom_phrasal';
    const category = normalizeChunkCategory(rawCat);
    return { surface, baseForm, category, meaningEn, subChunks, source };
  }
  if (item && typeof item === 'object' && item.surface) {
    const surface = String(item.surface).trim();
    if (!surface) return null;
    return {
      surface,
      baseForm: String(item.baseForm || surface).trim(),
      category: normalizeChunkCategory(item.category),
      meaningEn: String(item.meaningEn || '').trim(),
      subChunks: Array.isArray(item.subChunks)
        ? item.subChunks.map((s) => String(s || '').trim()).filter(Boolean)
        : [],
      source: item.source === 'user' ? 'user' : 'ai',
    };
  }
  return null;
}

function decodeEpisodeEntryInto(entry, targetCues) {
  if (!entry || typeof entry !== 'object') return;

  // Legacy format: { cues: { [cueId]: { chunks: [...] } } }
  if (entry.cues && typeof entry.cues === 'object') {
    for (const [cueId, data] of Object.entries(entry.cues)) {
      if (!cueId || !data || typeof data !== 'object') continue;
      const decoded = Array.isArray(data.chunks)
        ? data.chunks.map(decodeChunkItem).filter(Boolean)
        : [];
      targetCues[cueId] = { chunks: decoded };
    }
  }

  // Compact format: { e: [emptyCueIds], c: { [cueId]: [tuples] } }
  if (Array.isArray(entry.e)) {
    for (const cueId of entry.e) {
      if (typeof cueId === 'string' && cueId) {
        targetCues[cueId] = { chunks: [] };
      }
    }
  }
  if (entry.c && typeof entry.c === 'object') {
    for (const [cueId, rawList] of Object.entries(entry.c)) {
      if (!cueId || !Array.isArray(rawList)) continue;
      const decoded = rawList.map(decodeChunkItem).filter(Boolean);
      targetCues[cueId] = { chunks: decoded };
    }
  }
}

export function encodeCompactEpisodeEntry(cuesRecord, updatedAt = Date.now()) {
  const c = {};
  const e = [];
  for (const [cueId, data] of Object.entries(cuesRecord || {})) {
    if (!cueId || !data || typeof data !== 'object') continue;
    const rawChunks = Array.isArray(data.chunks) ? data.chunks : [];
    const encoded = rawChunks.map(encodeChunkTuple).filter(Boolean);
    if (encoded.length === 0) {
      e.push(cueId);
    } else {
      c[cueId] = encoded;
    }
  }
  const entry = { updatedAt };
  if (Object.keys(c).length > 0) entry.c = c;
  if (e.length > 0) entry.e = e;
  return entry;
}

function utf8ByteLength(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return str.length * 2;
}

/**
 * Trim store using newest-first LRU constrained by BOTH episode count and total JSON byte budget.
 * Accepts `(store, maxEntriesNumber)` or `(store, { maxEntries, maxBytes })`.
 */
export function trimChunkCacheStore(store, options = MAX_CACHED_CHUNK_EPISODES) {
  if (!store || typeof store !== 'object') return {};

  const maxEntries =
    typeof options === 'number'
      ? Math.max(1, options)
      : Math.max(1, Number(options?.maxEntries) || MAX_CACHED_CHUNK_EPISODES);
  const maxBytes =
    typeof options === 'object' && options !== null && Number.isFinite(options.maxBytes)
      ? Math.max(1024, options.maxBytes)
      : MAX_CHUNK_CACHE_BYTES;

  const entries = Object.entries(store).filter(
    ([k, v]) =>
      typeof k === 'string' &&
      k.startsWith(`v${CHUNK_CACHE_SCHEMA_VERSION}|`) &&
      isValidEpisodeEntry(v)
  );
  entries.sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0));

  const kept = {};
  let keptCount = 0;
  let runningBytes = 2; // "{}"

  for (const [k, v] of entries) {
    if (keptCount >= maxEntries) break;
    const entryBytes = utf8ByteLength(JSON.stringify(k)) + 1 + utf8ByteLength(JSON.stringify(v)) + 1;
    if (keptCount > 0 && runningBytes + entryBytes > maxBytes) {
      continue;
    }
    kept[k] = v;
    runningBytes += entryBytes;
    keptCount += 1;
  }

  return kept;
}

function collectMatchingEpisodeCues(store, canonicalKey, pathname) {
  const merged = {};
  if (!store || typeof store !== 'object' || !canonicalKey) {
    return { cues: merged, legacyKeys: [] };
  }

  // Match ANY legacy entry for this same episode (including legacy URL-hashed track.id keys and model-scoped keys)
  const ep = extractEpisodeKey(pathname);
  const epPrefix = ep ? `v${CHUNK_CACHE_SCHEMA_VERSION}|${ep}|` : `${canonicalKey}|`;
  const legacyEntries = [];
  for (const [k, v] of Object.entries(store)) {
    if (k !== canonicalKey && k.startsWith(epPrefix) && isValidEpisodeEntry(v)) {
      legacyEntries.push([k, v]);
    }
  }
  // Apply legacy caches oldest -> newest first
  legacyEntries.sort((a, b) => (Number(a[1].updatedAt) || 0) - (Number(b[1].updatedAt) || 0));
  for (const [, entry] of legacyEntries) {
    decodeEpisodeEntryInto(entry, merged);
  }

  // Canonical stable entry takes precedence over legacy entries
  const canonicalEntry = store[canonicalKey];
  if (isValidEpisodeEntry(canonicalEntry)) {
    decodeEpisodeEntryInto(canonicalEntry, merged);
  }

  return {
    cues: merged,
    legacyKeys: legacyEntries.map(([k]) => k),
  };
}

/**
 * Load cached AI chunk entries for `(pathname, trackKey)` as a Map<cueId, ChunkData>.
 * Transparently reads compact + legacy formats and merges any legacy URL-hashed or model-scoped entries.
 */
export async function loadEpisodeChunkCache(pathname, trackKey) {
  const map = new Map();
  const key = buildChunkCacheKey(pathname, trackKey);
  if (!key) return map;

  try {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return map;
    }
    const result = await chrome.storage.local.get(CHUNK_CACHE_STORAGE_KEY);
    const store = result && result[CHUNK_CACHE_STORAGE_KEY];
    const { cues } = collectMatchingEpisodeCues(store, key, pathname);
    for (const [cueId, data] of Object.entries(cues)) {
      if (!cueId || !data || typeof data !== 'object') continue;
      map.set(cueId, {
        source: 'ai',
        chunks: Array.isArray(data.chunks) ? data.chunks : [],
      });
    }
  } catch {
    // Ignore storage read errors
  }
  return map;
}

/**
 * Persist all 'ai'-sourced entries from `chunkMap` into the per-episode compact model-agnostic LRU cache.
 * Accepts `(pathname, trackKey, chunkMap)` or legacy `(pathname, trackKey, _model, chunkMap)`.
 */
export async function saveEpisodeChunkCache(pathname, trackKey, chunkMapOrModel, maybeChunkMap) {
  const chunkMap = chunkMapOrModel instanceof Map ? chunkMapOrModel : maybeChunkMap;
  const key = buildChunkCacheKey(pathname, trackKey);
  if (!key || !(chunkMap instanceof Map) || chunkMap.size === 0) return;

  const aiCues = {};
  let aiCount = 0;
  for (const [cueId, data] of chunkMap.entries()) {
    if (!cueId || !data || data.source !== 'ai') continue;
    const chunks = Array.isArray(data.chunks) ? data.chunks : [];
    aiCues[cueId] = { chunks };
    aiCount += 1;
  }
  if (aiCount === 0) return;

  try {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return;
    }
    const result = await chrome.storage.local.get(CHUNK_CACHE_STORAGE_KEY);
    const current =
      result && result[CHUNK_CACHE_STORAGE_KEY] && typeof result[CHUNK_CACHE_STORAGE_KEY] === 'object'
        ? { ...result[CHUNK_CACHE_STORAGE_KEY] }
        : {};

    const { cues: existingCues, legacyKeys } = collectMatchingEpisodeCues(current, key, pathname);
    for (const oldKey of legacyKeys) {
      delete current[oldKey];
    }

    current[key] = encodeCompactEpisodeEntry({ ...existingCues, ...aiCues }, Date.now());

    const trimmed = trimChunkCacheStore(current, {
      maxEntries: MAX_CACHED_CHUNK_EPISODES,
      maxBytes: MAX_CHUNK_CACHE_BYTES,
    });
    await chrome.storage.local.set({ [CHUNK_CACHE_STORAGE_KEY]: trimmed });
  } catch {
    // Ignore quota or transient storage write errors
  }
}

/**
 * Clear ONLY the specified episode (including any legacy URL-hashed / model-scoped entries) while keeping all other episodes intact.
 */
export async function clearEpisodeChunkCache(pathname) {
  const ep = extractEpisodeKey(pathname);
  if (!ep) return;
  const epPrefix = `v${CHUNK_CACHE_SCHEMA_VERSION}|${ep}|`;

  try {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return;
    }
    const result = await chrome.storage.local.get(CHUNK_CACHE_STORAGE_KEY);
    const current =
      result && result[CHUNK_CACHE_STORAGE_KEY] && typeof result[CHUNK_CACHE_STORAGE_KEY] === 'object'
        ? { ...result[CHUNK_CACHE_STORAGE_KEY] }
        : null;
    if (!current) return;

    let changed = false;
    for (const k of Object.keys(current)) {
      if (k.startsWith(epPrefix)) {
        delete current[k];
        changed = true;
      }
    }
    if (changed) {
      await chrome.storage.local.set({ [CHUNK_CACHE_STORAGE_KEY]: current });
    }
  } catch {
    // Ignore storage errors
  }
}

export async function clearAllChunkCache() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.remove(CHUNK_CACHE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}
