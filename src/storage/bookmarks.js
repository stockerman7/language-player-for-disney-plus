// Per-episode subtitle bookmarks (starred cues) stored in chrome.storage.local (LRU max 200 episodes).
// Bookmark keys are derived from sync-invariant (baseStart, text) so manual/AI sync shifts never lose stars.

import { extractEpisodeKey } from './ai-sync-cache.js';
import { targetCue } from '../core/playback.js';

export const BOOKMARKS_STORAGE_KEY = 'dlp_bookmarks_v1';
export const MAX_BOOKMARKED_EPISODES = 200;
export const BOOKMARK_CONTIGUOUS_GAP_SEC = 1.5;
export const BOOKMARK_CLIP_STOP_TAIL_SEC = 0.08;
export const SUBTITLE_REPLAY_STOP_TAIL_SEC = -0.025;
export const BOOKMARK_CLIP_ENTRY_LEAD_SEC = 2.0;
export const BOOKMARK_CLIP_LANDING_TIMEOUT_MS = 12000;

function fnv1a(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Compute a deterministic, sync-invariant bookmark key for a subtitle cue.
 * Uses `cue.baseStart` (falling back to `cue.start`) and trimmed text so shifting
 * `cue.start` via manual sync or AI auto-sync preserves all starred cues.
 */
export function cueBookmarkKey(cue) {
  if (!cue || typeof cue !== 'object') return '';
  const text = typeof cue.text === 'string' ? cue.text.trim() : '';
  if (!text) return '';
  const rawBase = Number.isFinite(Number(cue.baseStart))
    ? Number(cue.baseStart)
    : Number(cue.start);
  const safeBase = Number.isFinite(rawBase) ? Math.max(0, rawBase) : 0;
  return fnv1a(`${safeBase.toFixed(3)}|${text}`);
}

/**
 * Given the full ordered `cues` array, the `clickedIndex` of a bookmarked cue, and `starredKeys`,
 * extends forward through any immediately consecutive cues that are ALSO bookmarked and within
 * `maxGapSec` of the previous cue's end.
 */
export function computeBookmarkClipRange(
  cues,
  clickedIndex,
  starredKeys,
  maxGapSec = BOOKMARK_CONTIGUOUS_GAP_SEC
) {
  if (!Array.isArray(cues) || clickedIndex < 0 || clickedIndex >= cues.length) {
    return null;
  }
  const startCue = cues[clickedIndex];
  if (!startCue || !Number.isFinite(startCue.start) || !Number.isFinite(startCue.end)) {
    return null;
  }

  let endIndex = clickedIndex;
  const hasStars = starredKeys instanceof Set && starredKeys.size > 0;
  if (hasStars) {
    while (endIndex + 1 < cues.length) {
      const prev = cues[endIndex];
      const next = cues[endIndex + 1];
      if (!next || !Number.isFinite(next.start) || !Number.isFinite(next.end)) break;
      const nextKey = cueBookmarkKey(next);
      if (!nextKey || !starredKeys.has(nextKey)) break;
      const gap = next.start - prev.end;
      if (gap > maxGapSec) break;
      endIndex += 1;
    }
  }

  return {
    start: startCue.start,
    end: Math.max(startCue.start + 0.15, cues[endIndex].end),
    cueId: startCue.id || null,
    startIndex: clickedIndex,
    endIndex,
    cueCount: endIndex - clickedIndex + 1,
  };
}

/**
 * Group all bookmarked cues in `cues` into ordered contiguous playback clips
 * directly compatible with `targetCue(clips, time, currentId, direction)`.
 */
export function buildBookmarkClips(
  cues,
  starredKeys,
  maxGapSec = BOOKMARK_CONTIGUOUS_GAP_SEC
) {
  if (!Array.isArray(cues) || cues.length === 0) return [];
  if (!(starredKeys instanceof Set) || starredKeys.size === 0) return [];

  const clips = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const key = cueBookmarkKey(cue);
    if (!key || !starredKeys.has(key)) continue;

    const range = computeBookmarkClipRange(cues, i, starredKeys, maxGapSec);
    if (!range) continue;
    clips.push({
      ...range,
      id: cue.id || key,
      text: cue.text || '',
    });
    i = range.endIndex;
  }
  return clips;
}

/**
 * Create a state tracker for one-shot bookmark clip playback (play once & auto-pause).
 * Requires `currentTime` to genuinely enter the target clip window after seek before
 * arming stop-at-end detection, preventing stale pre-seek timestamps (e.g. jumping
 * backward from 22:00 to a top bookmark at 05:00 on fresh reload) from cancelling or
 * prematurely pausing before the seek lands.
 */
export function createBookmarkClipTracker(
  clip,
  token = 1,
  nowMs = Date.now(),
  { stopTailSec = BOOKMARK_CLIP_STOP_TAIL_SEC, isSubtitleReplay = false } = {}
) {
  if (!clip || !Number.isFinite(clip.start) || !Number.isFinite(clip.end)) {
    return null;
  }
  const start = Math.max(0, Number(clip.start));
  const end = Math.max(start + 0.15, Number(clip.end));
  const tail = Number.isFinite(Number(stopTailSec)) ? Number(stopTailSec) : BOOKMARK_CLIP_STOP_TAIL_SEC;
  return {
    token,
    clipId: clip.id || clip.cueId || null,
    startIndex: Number.isFinite(clip.startIndex) ? clip.startIndex : null,
    endIndex: Number.isFinite(clip.endIndex) ? clip.endIndex : null,
    isSubtitleReplay: Boolean(isSubtitleReplay),
    start,
    end,
    stopAt: Math.max(start + 0.08, end + tail),
    createdAt: nowMs,
    armed: false,
    armedAt: 0,
    enteredClip: false,
    sawPlaying: false,
    resumeRetried: false,
  };
}

function findMatchingBookmarkClipIndex(clips, ref) {
  if (!Array.isArray(clips) || clips.length === 0 || !ref) return -1;
  if (ref.id) {
    const byId = clips.findIndex((c) => c.id === ref.id || c.cueId === ref.id);
    if (byId >= 0) return byId;
  }
  if (Number.isFinite(ref.startIndex)) {
    const byIdx = clips.findIndex(
      (c) =>
        Number.isFinite(c.startIndex) &&
        Number.isFinite(c.endIndex) &&
        ref.startIndex >= c.startIndex &&
        ref.startIndex <= c.endIndex
    );
    if (byIdx >= 0) return byIdx;
  }
  if (Number.isFinite(ref.start)) {
    const byTime = clips.findIndex(
      (c) => ref.start >= c.start - 0.05 && ref.start <= c.end + 0.05
    );
    if (byTime >= 0) return byTime;
  }
  return -1;
}

/**
 * Resolve the target clip for previous/repeat/next navigation while Bookmark Filter is ON.
 * When a bookmark clip has just finished and auto-paused (`finishedClip`), pressing
 * 'previous' or 'repeat' once replays that finished clip; pressing 'previous' again
 * (now anchored on that clip with `finishedClip` cleared) steps to the preceding clip.
 * Pressing 'next' advances directly to the next clip.
 */
export function resolveBookmarkSeekTarget(
  clips,
  { time, activeAnchor = null, finishedClip = null, direction }
) {
  if (!Array.isArray(clips) || clips.length === 0) return null;

  if (finishedClip) {
    const idx = findMatchingBookmarkClipIndex(clips, finishedClip);
    if (idx >= 0) {
      if (direction === 'previous' || direction === 'repeat') {
        return clips[idx];
      }
      if (direction === 'next') {
        return clips[Math.min(clips.length - 1, idx + 1)];
      }
    }
  }

  return targetCue(clips, time, activeAnchor, direction);
}

/**
 * Decide whether an `onUserSeek` event should cancel an active bookmark clip tracker.
 * Genuine user seeks (`owner === 'user'`) always cancel. Implicit timeline jumps
 * (`owner === 'timeline'`) that land inside the active clip's expected window are
 * delayed landings or MSE keyframe adjustments from our own seek and must NOT cancel.
 */
export function shouldCancelBookmarkClipOnSeek(tracker, seekEvent) {
  if (!tracker) return false;
  if (!seekEvent || typeof seekEvent !== 'object') return true;
  if (seekEvent.owner === 'user') return true;
  if (seekEvent.owner === 'timeline') {
    const t = Number(seekEvent.targetTime);
    if (Number.isFinite(t)) {
      const windowStart = Math.max(0, tracker.start - Math.max(5.0, BOOKMARK_CLIP_ENTRY_LEAD_SEC + 0.5));
      const windowEnd = tracker.stopAt + 0.5;
      if (t >= windowStart && t <= windowEnd) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Advance the bookmark clip tracker by one tick.
 * Returns: 'wait' | 'resume' | 'pause' | 'cancel'
 */
export function stepBookmarkClipTracker(
  tracker,
  { currentTime, paused, seeking = false, nowMs = Date.now() }
) {
  if (!tracker || !tracker.armed) return 'wait';
  if (!Number.isFinite(currentTime)) return 'wait';

  if (!tracker.enteredClip && nowMs - tracker.createdAt > BOOKMARK_CLIP_LANDING_TIMEOUT_MS) {
    return 'cancel';
  }

  // Wait out seeking / MSE rebuffering without falsely cancelling or triggering early stop
  if (seeking) {
    return 'wait';
  }

  const windowStart = Math.max(0, tracker.start - BOOKMARK_CLIP_ENTRY_LEAD_SEC);
  const windowEnd = tracker.stopAt + 0.5;

  if (!tracker.enteredClip) {
    if (currentTime < windowStart || currentTime > windowEnd) {
      return 'wait';
    }
    tracker.enteredClip = true;
  }

  if (!paused) {
    tracker.sawPlaying = true;
    if (currentTime >= tracker.stopAt) {
      return 'pause';
    }
    return 'wait';
  }

  // Player is paused while inside the clip and not seeking
  if (tracker.sawPlaying) {
    // User manually paused mid-clip; release auto-pause so resuming later plays normally
    return 'cancel';
  }

  // Cold seek landed cleanly inside the clip but remained paused; retry resume once
  if (currentTime < tracker.stopAt && !tracker.resumeRetried) {
    tracker.resumeRetried = true;
    return 'resume';
  }

  if (tracker.armedAt > 0 && nowMs - tracker.armedAt > 3500) {
    return 'cancel';
  }

  return 'wait';
}

export function trimBookmarkStore(storeObj, maxEntries = MAX_BOOKMARKED_EPISODES) {
  if (!storeObj || typeof storeObj !== 'object') return {};
  const entries = [];
  for (const [epKey, val] of Object.entries(storeObj)) {
    if (!epKey || !val || typeof val !== 'object' || !Array.isArray(val.keys)) continue;
    const deduped = Array.from(
      new Set(val.keys.filter((k) => typeof k === 'string' && k.length > 0))
    );
    if (deduped.length === 0) continue;
    entries.push([
      epKey,
      {
        keys: deduped,
        updatedAt: Number.isFinite(Number(val.updatedAt)) ? Number(val.updatedAt) : 0,
      },
    ]);
  }
  if (entries.length <= maxEntries) {
    return Object.fromEntries(entries);
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  return Object.fromEntries(entries.slice(0, maxEntries));
}

async function readBookmarkStore() {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const res = await chrome.storage.local.get(BOOKMARKS_STORAGE_KEY);
      if (res && res[BOOKMARKS_STORAGE_KEY] && typeof res[BOOKMARKS_STORAGE_KEY] === 'object') {
        return res[BOOKMARKS_STORAGE_KEY];
      }
    }
  } catch {
    // Ignore storage read failures
  }
  return {};
}

async function writeBookmarkStore(storeObj) {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ [BOOKMARKS_STORAGE_KEY]: storeObj });
    }
  } catch {
    // Ignore storage write failures
  }
}

export async function loadEpisodeBookmarks(pathnameOrKey) {
  const key = extractEpisodeKey(pathnameOrKey);
  if (!key) return new Set();
  const store = await readBookmarkStore();
  const entry = store[key];
  if (!entry || !Array.isArray(entry.keys)) return new Set();
  return new Set(entry.keys.filter((k) => typeof k === 'string' && k.length > 0));
}

export async function saveEpisodeBookmarks(pathnameOrKey, keysIterable) {
  const key = extractEpisodeKey(pathnameOrKey);
  if (!key) return new Set();

  const deduped = Array.from(
    new Set(
      Array.from(keysIterable || []).filter((k) => typeof k === 'string' && k.length > 0)
    )
  );

  const store = await readBookmarkStore();
  if (deduped.length === 0) {
    if (Object.prototype.hasOwnProperty.call(store, key)) {
      delete store[key];
      await writeBookmarkStore(store);
    }
    return new Set();
  }

  store[key] = {
    keys: deduped,
    updatedAt: Date.now(),
  };
  const trimmed = trimBookmarkStore(store, MAX_BOOKMARKED_EPISODES);
  await writeBookmarkStore(trimmed);
  return new Set(deduped);
}
