// Persistent per-episode LRU cache for AI-analyzed subtitle chunks in chrome.storage.local.
// Dramatically cuts Gemini API usage (0 API calls on page reload, Chunk toggle, or rewatch).
// Only persists 'ai' results so 'fallback' cues can upgrade to AI once quota/key is available.

import { extractEpisodeKey } from './ai-sync-cache.js';

export const CHUNK_CACHE_STORAGE_KEY = 'dlp_chunk_cache_v1';
export const MAX_CACHED_CHUNK_EPISODES = 25;
export const CHUNK_CACHE_SCHEMA_VERSION = 4; // includes spoken exclamations & uncommon vivid nouns

export function buildChunkCacheKey(pathname, trackKey, model) {
  const ep = extractEpisodeKey(pathname);
  if (!ep) return '';
  const safeTrack = String(trackKey || 'primary').trim().slice(0, 64);
  const safeModel = String(model || 'default').trim().slice(0, 64);
  return `v${CHUNK_CACHE_SCHEMA_VERSION}|${ep}|${safeTrack}|${safeModel}`;
}

export function trimChunkCacheStore(store, maxEntries = MAX_CACHED_CHUNK_EPISODES) {
  if (!store || typeof store !== 'object') return {};
  const entries = Object.entries(store).filter(
    ([k, v]) =>
      typeof k === 'string' &&
      k.startsWith(`v${CHUNK_CACHE_SCHEMA_VERSION}|`) &&
      v &&
      typeof v === 'object' &&
      v.cues &&
      typeof v.cues === 'object'
  );
  entries.sort((a, b) => (Number(b[1].updatedAt) || 0) - (Number(a[1].updatedAt) || 0));
  const kept = entries.slice(0, Math.max(1, maxEntries));
  return Object.fromEntries(kept);
}

/**
 * Load cached AI chunk entries for `(pathname, trackKey, model)` as a Map<cueId, ChunkData>.
 */
export async function loadEpisodeChunkCache(pathname, trackKey, model) {
  const map = new Map();
  const key = buildChunkCacheKey(pathname, trackKey, model);
  if (!key) return map;

  try {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return map;
    }
    const result = await chrome.storage.local.get(CHUNK_CACHE_STORAGE_KEY);
    const store = result && result[CHUNK_CACHE_STORAGE_KEY];
    const entry = store && typeof store === 'object' ? store[key] : null;
    if (!entry || !entry.cues || typeof entry.cues !== 'object') {
      return map;
    }
    for (const [cueId, data] of Object.entries(entry.cues)) {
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
 * Persist all 'ai'-sourced entries from `chunkMap` into the per-episode LRU cache.
 */
export async function saveEpisodeChunkCache(pathname, trackKey, model, chunkMap) {
  const key = buildChunkCacheKey(pathname, trackKey, model);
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

    const existingCues =
      current[key] && current[key].cues && typeof current[key].cues === 'object'
        ? current[key].cues
        : {};

    current[key] = {
      updatedAt: Date.now(),
      cues: { ...existingCues, ...aiCues },
    };

    const trimmed = trimChunkCacheStore(current, MAX_CACHED_CHUNK_EPISODES);
    await chrome.storage.local.set({ [CHUNK_CACHE_STORAGE_KEY]: trimmed });
  } catch {
    // Ignore quota or transient storage write errors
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
