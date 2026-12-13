// Disney+ subtitle adapter: on-demand downloading (max 4 concurrency),
// 3-stage alignment (Silent Native Anchor -> Master Peer Inheritance -> Zero-Native Fallback),
// automatic promotion to native anchor, and native TextTrack suppression.

import {
  cleanSubtitleText,
  normalizeCues,
  parseMasterManifest,
  parseMediaPlaylist,
  parseSubtitleSegment,
} from '../core/subtitles.js';

const NETWORK_CHANNEL = 'dlp:network-bridge';
const MAX_CONCURRENCY = 4;
const NATIVE_DURATION_TOLERANCE = 0.15;
const NATIVE_OFFSET_SPREAD_TOLERANCE = 0.05;
const MIN_ANCHOR_MATCHES = 2;

function normalizeMatchText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pure helper to compute Stage 1 (Native Anchor) alignment offset from raw media cues
 * and native TextTrack cues (already mapped into content clock seconds).
 *
 * Requires >= 2 unique matched cues with duration error <= 0.15s and offset spread <= 0.05s.
 */
export function computeNativeAlignmentOffset(rawMediaCues, nativeCues) {
  if (!Array.isArray(rawMediaCues) || rawMediaCues.length === 0) return null;
  if (!Array.isArray(nativeCues) || nativeCues.length < MIN_ANCHOR_MATCHES) return null;

  // Build map from normalized text -> array of raw cues (only unique texts for high precision)
  const rawByText = new Map();
  for (const cue of rawMediaCues) {
    const key = normalizeMatchText(cue.text);
    if (!key) continue;
    const list = rawByText.get(key);
    if (list) list.push(cue);
    else rawByText.set(key, [cue]);
  }

  const candidates = [];
  const usedTexts = new Set();

  for (const nc of nativeCues) {
    const key = normalizeMatchText(nc.text);
    if (!key || usedTexts.has(key)) continue;
    const rawList = rawByText.get(key);
    if (!rawList || rawList.length !== 1) continue; // Only unique dialogue lines

    const rc = rawList[0];
    const nativeDur = nc.end - nc.start;
    const rawDur = rc.end - rc.start;
    if (Math.abs(nativeDur - rawDur) > NATIVE_DURATION_TOLERANCE) continue;
    const startOffset = nc.start - rc.start;
    const endOffset = nc.end - rc.end;
    if (Math.abs(startOffset - endOffset) > NATIVE_OFFSET_SPREAD_TOLERANCE) continue;

    usedTexts.add(key);
    candidates.push({
      text: key,
      offset: startOffset,
    });
  }

  if (candidates.length < MIN_ANCHOR_MATCHES) return null;

  candidates.sort((a, b) => a.offset - b.offset);

  // Sliding window to find the largest cluster with spread <= 0.05s
  let bestCluster = [];
  let left = 0;
  for (let right = 0; right < candidates.length; right++) {
    while (candidates[right].offset - candidates[left].offset > NATIVE_OFFSET_SPREAD_TOLERANCE) {
      left += 1;
    }
    const size = right - left + 1;
    if (size > bestCluster.length) {
      bestCluster = candidates.slice(left, right + 1);
    }
  }

  if (bestCluster.length < MIN_ANCHOR_MATCHES) return null;

  const sum = bestCluster.reduce((acc, item) => acc + item.offset, 0);
  return {
    offset: sum / bestCluster.length,
    matches: bestCluster.length,
  };
}

/**
 * Compute Stage 3 (Zero-Native Fallback) offset from segments and first X-TIMESTAMP-MAP.
 */
export function computeZeroNativeAlignment(parsedSegments) {
  let firstMapped = null;
  let firstRawCueStart = null;

  for (const seg of parsedSegments) {
    if (firstRawCueStart === null && seg.cues.length > 0) {
      firstRawCueStart = seg.cues[0].start;
    }
    if (!firstMapped && seg.timestampMap) {
      firstMapped = seg;
    }
  }

  if (!firstMapped) {
    return {
      offset: 0,
      source: 'direct',
    };
  }

  const tsMap = firstMapped.timestampMap;
  // Standard HLS WebVTT mapping: mediaTime = cue.start + (mpegSeconds - localSeconds)
  // First segment starts at timelineStart, corresponding to mpegSeconds.
  let estimatedOffset = -(tsMap.mpegSeconds - firstMapped.timelineStart);

  // Guard: if cue.start is smaller than localSeconds (non-standard local origin),
  // fall back to cancelling only the MPEGTS/LOCAL delta so timestamps stay non-negative.
  if (
    firstRawCueStart !== null &&
    firstRawCueStart + tsMap.offset + estimatedOffset < -1
  ) {
    estimatedOffset = -(tsMap.offset - firstMapped.timelineStart);
  }

  return {
    offset: estimatedOffset,
    source: 'estimated',
  };
}

export class DisneySubtitleAdapter {
  constructor(options = {}) {
    this._win = options.windowRef || (typeof window !== 'undefined' ? window : null);
    this._clock = options.clock || null;
    this._getPathname =
      options.getPathname || (() => (this._win && this._win.location ? this._win.location.pathname : ''));
    this._getOrigin =
      options.getOrigin || (() => (this._win && this._win.location ? this._win.location.origin : ''));
    this._postMessage =
      options.postMessage ||
      ((msg) => {
        if (this._win && typeof this._win.postMessage === 'function') {
          this._win.postMessage(msg, this._getOrigin());
        }
      });
    this._customFetch = options.fetchResource || null;
    this._log = options.log || (() => {});

    this._generation = 1;
    this._requestSeq = 0;
    this._pendingFetches = new Map();

    // Discovered tracks & raw payload caches
    this._tracks = [];
    this._trackById = new Map();
    this._playlistCache = new Map();
    this._segmentCache = new Map();

    // Master-level verified native alignment offsets: masterUrl -> number
    this._masterNativeOffsets = new Map();

    // User manual subtitle sync offset (seconds, applied uniformly to primary & secondary cues)
    this._manualSyncOffset = 0;

    // AI Auto-Sync state (independent 0.01s start & end offsets)
    this._aiSync = {
      enabled: false,
      active: false,
      status: 'idle', // 'idle' | 'capturing' | 'analyzing' | 'synced' | 'error'
      startOffset: 0,
      endOffset: 0,
      matchedCount: 0,
      model: '',
      message: '',
      error: '',
    };

    // Per-slot state ('primary' | 'secondary')
    this._slots = {
      primary: this._createEmptySlotState(),
      secondary: this._createEmptySlotState(),
    };
    this._preferredLanguages = {
      primary: '',
      secondary: 'none',
    };

    // Native TextTrack tracking & suppression
    this._activeVideo = null;
    this._originalTrackModes = new WeakMap();
    this._trackedNativeTracks = new Set();
    this._nativeCuesByLang = new Map(); // normalized lang -> Map(key -> {start, end, text})
    this._nativeAllCues = new Map();
    this._suppressNative = true;
    this._onAddTrackBound = this._handleNativeTracksChanged.bind(this);
    this._onCueChangeBound = this._handleNativeCueChange.bind(this);
    this._nativePollTimer = null;

    this._listeners = new Set();
    this._boundOnMessage = this._onMessage.bind(this);
    this._started = false;
  }

  _createEmptySlotState() {
    return {
      track: null,
      status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
      alignmentSource: 'none', // 'none' | 'native' | 'inherited' | 'direct' | 'estimated'
      alignmentOffset: 0,
      rawMediaCues: [],
      parsedSegments: [],
      cues: [],
      loadedSegments: 0,
      totalSegments: 0,
      error: null,
      downloadToken: 0,
    };
  }

  start() {
    if (this._started) return;
    this._started = true;
    if (this._win && typeof this._win.addEventListener === 'function') {
      this._win.addEventListener('message', this._boundOnMessage);
    }
    if (this._clock) {
      this.bindVideo(this._clock.getVideo());
      this._unsubVideo = this._clock.onVideoChange((video) => this.bindVideo(video));
    }
    this._nativePollTimer = setInterval(() => {
      if (this._activeVideo && this._suppressNative) {
        this._applyNativeTrackPolicy();
        this._collectNativeCues();
      }
    }, 1000);
    if (this._nativePollTimer && typeof this._nativePollTimer.unref === 'function') {
      this._nativePollTimer.unref();
    }
    this.requestSync();
  }

  destroy() {
    if (!this._started) return;
    this._started = false;
    if (this._nativePollTimer) {
      clearInterval(this._nativePollTimer);
      this._nativePollTimer = null;
    }
    if (this._win && typeof this._win.removeEventListener === 'function') {
      this._win.removeEventListener('message', this._boundOnMessage);
    }
    if (this._unsubVideo) {
      this._unsubVideo();
      this._unsubVideo = null;
    }
    this._restoreNativeTracks();
    this._rejectAllPendingFetches('destroyed');
    this._listeners.clear();
  }

  setNativeSuppression(enabled) {
    this._suppressNative = Boolean(enabled);
    if (this._suppressNative) {
      this._applyNativeTrackPolicy();
    } else {
      this._restoreNativeTrackModes();
    }
  }

  requestSync() {
    this._postMessage({
      channel: NETWORK_CHANNEL,
      direction: 'to-main',
      type: 'sync',
      pathname: this._getPathname(),
    });
  }

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  getState() {
    return {
      generation: this._generation,
      tracks: this._tracks,
      manualSyncOffset: this._manualSyncOffset,
      aiSync: { ...this._aiSync },
      primary: this._publicSlotState('primary'),
      secondary: this._publicSlotState('secondary'),
    };
  }

  getManualSyncOffset() {
    return this._manualSyncOffset;
  }

  setAiSyncEnabled(enabled) {
    const next = Boolean(enabled);
    if (this._aiSync.enabled === next) return;
    this._aiSync.enabled = next;
    if (!next && this._aiSync.status === 'error') {
      this._aiSync.status = 'idle';
      this._aiSync.error = '';
    }
    this._rebuildCuesWithManualOffset('primary');
    this._rebuildCuesWithManualOffset('secondary');
    this._notify();
  }

  setAiSyncStatus({ status, message = '', error = '' }) {
    this._aiSync.status = status || 'idle';
    this._aiSync.message = message || '';
    this._aiSync.error = error || '';
    this._notify();
  }

  applyAiSyncResult({ startOffset, endOffset, matchedCount = 0, model = '' }, { forceEnable = true } = {}) {
    const sOff = Number.isFinite(Number(startOffset))
      ? Math.round(Number(startOffset) * 100) / 100
      : 0;
    // Uniform parallel shift: preserve original cue durations (also normalizes legacy cached entries)
    const eOff = sOff;

    if (forceEnable) {
      this._manualSyncOffset = 0;
    }
    this._aiSync = {
      ...this._aiSync,
      enabled: forceEnable ? true : this._aiSync.enabled,
      active: true,
      status: 'synced',
      startOffset: sOff,
      endOffset: eOff,
      matchedCount,
      model,
      message: '',
      error: '',
    };
    this._rebuildCuesWithManualOffset('primary');
    this._rebuildCuesWithManualOffset('secondary');
    this._log(forceEnable ? 'AI Auto-Sync applied' : 'AI Auto-Sync restored from cache', {
      startOffset: sOff,
      endOffset: eOff,
      matchedCount,
      model,
      enabled: this._aiSync.enabled,
    });
    this._notify();
  }

  clearAiSync(status = 'idle') {
    const wasActive = this._aiSync.active || this._aiSync.status !== status;
    this._aiSync = {
      ...this._aiSync,
      active: false,
      status,
      startOffset: 0,
      endOffset: 0,
      matchedCount: 0,
      model: '',
      message: '',
      error: '',
    };
    if (wasActive) {
      this._rebuildCuesWithManualOffset('primary');
      this._rebuildCuesWithManualOffset('secondary');
      this._notify();
    }
  }

  /**
   * Reset BOTH manual sync offset and active AI sync back to the original baseline subtitle timing.
   */
  resetAllSync() {
    this._manualSyncOffset = 0;
    this._aiSync = {
      ...this._aiSync,
      active: false,
      status: 'reset',
      startOffset: 0,
      endOffset: 0,
      matchedCount: 0,
      model: '',
      message: '',
      error: '',
    };
    this._rebuildCuesWithManualOffset('primary');
    this._rebuildCuesWithManualOffset('secondary');
    this._log('All manual & AI sync offsets reset to original subtitle timing');
    this._notify();
  }

  getBasePrimaryCues() {
    const slot = this._slots.primary;
    if (!slot || !slot.track || slot.status !== 'ready') return [];
    return this._buildAlignedCues(slot.rawMediaCues, slot.alignmentOffset, 0, 0);
  }

  _getEffectiveSyncDeltas() {
    const aiStart = this._aiSync.enabled && this._aiSync.active ? this._aiSync.startOffset : 0;
    const aiEnd = this._aiSync.enabled && this._aiSync.active ? this._aiSync.endOffset : 0;
    return {
      startDelta: this._manualSyncOffset + aiStart,
      endDelta: this._manualSyncOffset + aiEnd,
    };
  }

  setManualSyncOffset(offsetSec) {
    const safe = Number.isFinite(offsetSec) ? Math.round(offsetSec * 1000) / 1000 : 0;
    if (safe === this._manualSyncOffset) return this._manualSyncOffset;
    this._manualSyncOffset = safe;
    this._rebuildCuesWithManualOffset('primary');
    this._rebuildCuesWithManualOffset('secondary');
    this._log('Manual sync offset updated', `${safe >= 0 ? '+' : ''}${safe.toFixed(2)}s`);
    this._notify();
    return this._manualSyncOffset;
  }

  nudgeManualSync(deltaSec) {
    return this.setManualSyncOffset(this._manualSyncOffset + deltaSec);
  }

  /**
   * Align the entire subtitle timeline so that the chosen cue starts at currentTime.
   */
  syncCueToTime(cue, currentTime) {
    if (!cue || !Number.isFinite(cue.start) || !Number.isFinite(currentTime)) {
      return this._manualSyncOffset;
    }
    const delta = currentTime - cue.start;
    return this.nudgeManualSync(delta);
  }

  _rebuildCuesWithManualOffset(slotName) {
    const slot = this._slots[slotName];
    if (!slot || !slot.track || slot.status !== 'ready') return;
    const { startDelta, endDelta } = this._getEffectiveSyncDeltas();
    slot.cues = this._buildAlignedCues(
      slot.rawMediaCues,
      slot.alignmentOffset,
      startDelta,
      endDelta
    );
  }

  _publicSlotState(slotName) {
    const s = this._slots[slotName];
    return {
      track: s.track,
      status: s.status,
      alignmentSource: s.alignmentSource,
      alignmentOffset: s.alignmentOffset,
      cues: s.cues,
      loadedSegments: s.loadedSegments,
      totalSegments: s.totalSegments,
      error: s.error,
    };
  }

  /**
   * Update user language preferences for primary and/or secondary slots.
   * Preference can be:
   *  - 'none' (disabled)
   *  - '' (auto: English preferred, else first non-forced track)
   *  - track.id (exact track match)
   *  - language code (e.g. 'en', 'ko', 'ja')
   */
  setPreferences({ primary, secondary }) {
    let primaryChanged = false;
    let secondaryChanged = false;

    if (typeof primary === 'string' && primary !== this._preferredLanguages.primary) {
      this._preferredLanguages.primary = primary;
      primaryChanged = true;
    }
    if (typeof secondary === 'string' && secondary !== this._preferredLanguages.secondary) {
      this._preferredLanguages.secondary = secondary;
      secondaryChanged = true;
    }

    if (primaryChanged) this._selectAndLoadSlot('primary');
    if (secondaryChanged) this._selectAndLoadSlot('secondary');
  }

  bindVideo(video) {
    if (video === this._activeVideo) return;
    this._detachVideoTracks();
    this._activeVideo = video || null;
    if (!this._activeVideo || !this._activeVideo.textTracks) return;

    const list = this._activeVideo.textTracks;
    if (typeof list.addEventListener === 'function') {
      list.addEventListener('addtrack', this._onAddTrackBound);
      list.addEventListener('change', this._onAddTrackBound);
    }
    this._applyNativeTrackPolicy();
    this._collectNativeCues();
  }

  _detachVideoTracks() {
    if (this._activeVideo && this._activeVideo.textTracks) {
      const list = this._activeVideo.textTracks;
      if (typeof list.removeEventListener === 'function') {
        list.removeEventListener('addtrack', this._onAddTrackBound);
        list.removeEventListener('change', this._onAddTrackBound);
      }
    }
    for (const track of this._trackedNativeTracks) {
      if (typeof track.removeEventListener === 'function') {
        track.removeEventListener('cuechange', this._onCueChangeBound);
      }
    }
    this._trackedNativeTracks.clear();
  }

  _restoreNativeTrackModes() {
    if (!this._activeVideo || !this._activeVideo.textTracks) return;
    const list = this._activeVideo.textTracks;
    for (let i = 0; i < list.length; i++) {
      const track = list[i];
      if (this._originalTrackModes.has(track)) {
        try {
          track.mode = this._originalTrackModes.get(track);
        } catch {
          // Ignore readonly mode errors
        }
      }
    }
  }

  _restoreNativeTracks() {
    this._restoreNativeTrackModes();
    this._detachVideoTracks();
  }

  _applyNativeTrackPolicy() {
    if (!this._activeVideo || !this._activeVideo.textTracks) return;
    const list = this._activeVideo.textTracks;
    let hasHiddenAnchorTrack = false;

    for (let i = 0; i < list.length; i++) {
      const track = list[i];
      if (track.kind !== 'subtitles' && track.kind !== 'captions') continue;

      if (!this._originalTrackModes.has(track)) {
        this._originalTrackModes.set(track, track.mode);
      }

      if (!this._trackedNativeTracks.has(track)) {
        this._trackedNativeTracks.add(track);
        if (typeof track.addEventListener === 'function') {
          track.addEventListener('cuechange', this._onCueChangeBound);
        }
      }

      // Suppress visible native subtitles so they never overlap custom overlay
      if (this._suppressNative && track.mode === 'showing') {
        try {
          track.mode = 'hidden';
        } catch {
          // Ignore
        }
      }

      if (track.mode === 'hidden') {
        hasHiddenAnchorTrack = true;
      }
    }

    // Stage 1 (Silent Native Anchor): if at least one native subtitle track exists
    // in 'disabled' state, silently switch a matching/first track to 'hidden' (never 'showing')
    // to passively harvest native cues when Disney+ populates them.
    if (this._suppressNative && !hasHiddenAnchorTrack && list.length > 0) {
      const primaryLang = (this._slots.primary.track?.language || '').toLowerCase().split('-')[0];
      let candidate = null;
      for (let i = 0; i < list.length; i++) {
        const track = list[i];
        if (track.kind !== 'subtitles' && track.kind !== 'captions') continue;
        const lang = String(track.language || '').toLowerCase().split('-')[0];
        if (primaryLang && lang === primaryLang) {
          candidate = track;
          break;
        }
        if (!candidate) candidate = track;
      }
      if (candidate && candidate.mode === 'disabled') {
        try {
          candidate.mode = 'hidden';
        } catch {
          // Ignore
        }
      }
    }
  }

  _handleNativeTracksChanged() {
    this._applyNativeTrackPolicy();
    this._collectNativeCues();
  }

  _handleNativeCueChange() {
    this._collectNativeCues();
  }

  _collectNativeCues() {
    if (!this._activeVideo || !this._activeVideo.textTracks) return;
    const list = this._activeVideo.textTracks;
    const clockOffset = this._clock ? this._clock.getContentToRawOffset() : 0;
    let addedAny = false;

    for (let i = 0; i < list.length; i++) {
      const track = list[i];
      if (track.kind !== 'subtitles' && track.kind !== 'captions') continue;
      const cues = track.cues;
      if (!cues || cues.length === 0) continue;

      const langKey = String(track.language || 'und').toLowerCase().split('-')[0];
      let langMap = this._nativeCuesByLang.get(langKey);
      if (!langMap) {
        langMap = new Map();
        this._nativeCuesByLang.set(langKey, langMap);
      }

      for (let j = 0; j < cues.length; j++) {
        const c = cues[j];
        const text = cleanSubtitleText(c.text || '');
        if (!text || !Number.isFinite(c.startTime) || !Number.isFinite(c.endTime)) continue;
        const start = c.startTime + clockOffset;
        const end = c.endTime + clockOffset;
        const dedupeKey = `${start.toFixed(2)}|${end.toFixed(2)}|${normalizeMatchText(text)}`;
        if (!langMap.has(dedupeKey)) {
          const entry = { start, end, text };
          langMap.set(dedupeKey, entry);
          this._nativeAllCues.set(dedupeKey, entry);
          addedAny = true;
        }
      }
    }

    if (addedAny) {
      this._tryPromoteAlignment('primary');
      this._tryPromoteAlignment('secondary');
    }
  }

  /**
   * Direct ingestion helper (also used by unit tests).
   */
  ingestNetworkMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'reset') {
      this._handleReset(msg);
    } else if (msg.type === 'capture') {
      this._handleCapture(msg);
    } else if (msg.type === 'fetch-result') {
      this._handleFetchResult(msg);
    }
  }

  _onMessage(event) {
    if (this._win && event.source !== this._win) return;
    if (this._getOrigin() && event.origin !== this._getOrigin()) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.channel !== NETWORK_CHANNEL || msg.direction !== 'to-isolated') return;
    if (msg.pathname !== this._getPathname()) return;
    this.ingestNetworkMessage(msg);
  }

  _handleReset(msg) {
    this._generation = typeof msg.generation === 'number' ? msg.generation : this._generation + 1;
    this._tracks = [];
    this._trackById.clear();
    this._playlistCache.clear();
    this._segmentCache.clear();
    this._masterNativeOffsets.clear();
    this._manualSyncOffset = 0;
    this._aiSync = {
      ...this._aiSync,
      active: false,
      status: 'idle',
      startOffset: 0,
      endOffset: 0,
      matchedCount: 0,
      model: '',
      message: '',
      error: '',
    };
    this._nativeCuesByLang.clear();
    this._nativeAllCues.clear();
    this._rejectAllPendingFetches('reset');
    this._slots.primary = this._createEmptySlotState();
    this._slots.secondary = this._createEmptySlotState();
    this._log('Adapter reset for new route generation', this._generation);
    this._notify();
  }

  _handleCapture(msg) {
    if (typeof msg.generation === 'number' && msg.generation !== this._generation) {
      if (msg.generation > this._generation) {
        this._handleReset({ generation: msg.generation });
      } else {
        return;
      }
    }

    const { kind, url, text } = msg;
    if (!url || !text) return;

    if (kind === 'master') {
      const discovered = parseMasterManifest(text, url);
      let addedCount = 0;
      for (const track of discovered) {
        if (!this._trackById.has(track.id)) {
          const enriched = { ...track, masterUrl: url };
          this._tracks.push(enriched);
          this._trackById.set(enriched.id, enriched);
          addedCount += 1;
        }
      }
      if (addedCount > 0) {
        this._log(`Discovered ${addedCount} subtitle tracks from master`, {
          firstPlaybackEntry: Boolean(msg.firstPlaybackEntry),
          total: this._tracks.length,
        });
        this._selectAndLoadSlot('primary');
        this._selectAndLoadSlot('secondary');
        this._notify();
      }
    } else if (kind === 'playlist') {
      this._playlistCache.set(url, text);
    } else if (kind === 'segment') {
      this._segmentCache.set(url, text);
    }
  }

  _resolveTrackForPreference(pref, slotName = 'primary') {
    if (!this._tracks.length) return null;
    if (pref === 'none') return null;

    if (pref) {
      // 1. Exact track ID match
      if (this._trackById.has(pref)) {
        return this._trackById.get(pref);
      }

      // 2. Composite preference key: "language|label|forcedFlag"
      if (pref.includes('|')) {
        const [prefLang = '', prefLabel = '', prefForced = ''] = pref.split('|');
        const exactComposite = this._tracks.find(
          (t) =>
            t.language.toLowerCase() === prefLang.toLowerCase() &&
            t.label === prefLabel &&
            (t.forced ? 'F' : '') === prefForced
        );
        if (exactComposite) return exactComposite;

        // Fallback across episodes: match same language & forced flag
        const langForcedPool = this._tracks.filter(
          (t) =>
            t.language.toLowerCase().split('-')[0] === prefLang.toLowerCase().split('-')[0] &&
            (t.forced ? 'F' : '') === prefForced
        );
        if (langForcedPool.length > 0) {
          return langForcedPool.find((t) => !t.isSDH) || langForcedPool[0];
        }
      }

      // 3. Language match (prefer non-forced, non-SDH)
      const prefLower = pref.split('|')[0].toLowerCase();
      const baseLang = prefLower.split('-')[0];

      const exactMatches = this._tracks.filter((t) => t.language.toLowerCase() === prefLower);
      const baseMatches = this._tracks.filter(
        (t) => t.language.toLowerCase().split('-')[0] === baseLang
      );
      const pool = exactMatches.length > 0 ? exactMatches : baseMatches;
      if (pool.length > 0) {
        return (
          pool.find((t) => !t.forced && !t.isSDH) ||
          pool.find((t) => !t.forced) ||
          pool[0]
        );
      }

      // If secondary language is not available on this title, keep secondary off
      if (slotName === 'secondary') return null;
    }

    // Default auto-selection: English preferred, else first non-forced
    const enTracks = this._tracks.filter((t) => t.language.toLowerCase().split('-')[0] === 'en');
    if (enTracks.length > 0) {
      return (
        enTracks.find((t) => !t.forced && !t.isSDH) ||
        enTracks.find((t) => !t.forced) ||
        enTracks[0]
      );
    }

    return this._tracks.find((t) => !t.forced) || this._tracks[0];
  }

  _selectAndLoadSlot(slotName) {
    const pref = this._preferredLanguages[slotName];
    const resolved = this._resolveTrackForPreference(pref, slotName);
    const slot = this._slots[slotName];

    if (!resolved) {
      if (slot.track !== null || slot.cues.length > 0) {
        this._slots[slotName] = this._createEmptySlotState();
        this._notify();
      }
      return;
    }

    if (slot.track && slot.track.id === resolved.id && (slot.status === 'loading' || slot.status === 'ready')) {
      return;
    }

    const nextToken = slot.downloadToken + 1;
    this._slots[slotName] = {
      ...this._createEmptySlotState(),
      track: resolved,
      status: 'loading',
      downloadToken: nextToken,
    };
    this._notify();
    this._applyNativeTrackPolicy();
    this._downloadTrack(slotName, resolved, this._generation, nextToken);
  }

  async _fetchResource(url, expectedGen) {
    if (this._customFetch) {
      return this._customFetch(url, expectedGen);
    }

    const requestId = `dlp-fetch-${++this._requestSeq}`;
    return new Promise((resolve, reject) => {
      this._pendingFetches.set(requestId, { resolve, reject, generation: expectedGen });
      this._postMessage({
        channel: NETWORK_CHANNEL,
        direction: 'to-main',
        type: 'fetch',
        requestId,
        url,
        generation: expectedGen,
        pathname: this._getPathname(),
      });
    });
  }

  _handleFetchResult(msg) {
    const entry = this._pendingFetches.get(msg.requestId);
    if (!entry) return;
    this._pendingFetches.delete(msg.requestId);

    if (!msg.ok) {
      entry.reject(new Error(msg.error || 'fetch-failed'));
      return;
    }

    if (msg.kind === 'playlist' && msg.url && msg.text) {
      this._playlistCache.set(msg.url, msg.text);
    } else if (msg.kind === 'segment' && msg.url && msg.text) {
      this._segmentCache.set(msg.url, msg.text);
    }

    entry.resolve(msg.text);
  }

  _rejectAllPendingFetches(reason) {
    for (const [, entry] of this._pendingFetches) {
      entry.reject(new Error(reason));
    }
    this._pendingFetches.clear();
  }

  _isOwnerValid(slotName, trackId, expectedGen, expectedToken) {
    if (this._generation !== expectedGen) return false;
    const slot = this._slots[slotName];
    return Boolean(slot && slot.track && slot.track.id === trackId && slot.downloadToken === expectedToken);
  }

  async _downloadTrack(slotName, track, expectedGen, expectedToken) {
    try {
      let playlistText = this._playlistCache.get(track.url);
      if (!playlistText) {
        playlistText = await this._fetchResource(track.url, expectedGen);
      }
      if (!this._isOwnerValid(slotName, track.id, expectedGen, expectedToken)) return;

      const parsedPlaylist = parseMediaPlaylist(playlistText, track.url);
      const segments = parsedPlaylist.segments;

      const slot = this._slots[slotName];
      slot.totalSegments = segments.length;

      if (segments.length === 0) {
        slot.status = 'ready';
        slot.cues = [];
        this._notify();
        return;
      }

      const parsedSegments = new Array(segments.length);
      let cursor = 0;

      const worker = async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= segments.length) break;
          if (!this._isOwnerValid(slotName, track.id, expectedGen, expectedToken)) return;

          const seg = segments[idx];
          let segText = this._segmentCache.get(seg.url);
          if (!segText) {
            try {
              segText = await this._fetchResource(seg.url, expectedGen);
            } catch {
              segText = '';
            }
          }

          if (!this._isOwnerValid(slotName, track.id, expectedGen, expectedToken)) return;

          const parsed = segText ? parseSubtitleSegment(segText) : { timestampMap: null, cues: [] };
          parsedSegments[idx] = {
            index: seg.index,
            timelineStart: seg.timelineStart,
            duration: seg.duration,
            timestampMap: parsed.timestampMap,
            cues: parsed.cues,
          };

          slot.loadedSegments += 1;
        }
      };

      const workers = [];
      const workerCount = Math.min(MAX_CONCURRENCY, segments.length);
      for (let i = 0; i < workerCount; i++) {
        workers.push(worker());
      }
      await Promise.all(workers);

      if (!this._isOwnerValid(slotName, track.id, expectedGen, expectedToken)) return;

      const validSegments = parsedSegments.filter(Boolean);
      const rawMediaCues = [];
      for (const seg of validSegments) {
        const segOffset = seg.timestampMap ? seg.timestampMap.offset : 0;
        for (const c of seg.cues) {
          rawMediaCues.push({
            start: c.start + segOffset,
            end: c.end + segOffset,
            text: c.text,
          });
        }
      }

      slot.parsedSegments = validSegments;
      slot.rawMediaCues = rawMediaCues;
      slot.status = 'ready';

      this._applyAlignmentForSlot(slotName);
      this._log(`Track ready [${slotName}] ${track.label} (${track.language})`, {
        cues: slot.cues.length,
        alignmentSource: slot.alignmentSource,
        alignmentOffset: Number(slot.alignmentOffset.toFixed(3)),
      });
      this._notify();
    } catch (err) {
      if (!this._isOwnerValid(slotName, track.id, expectedGen, expectedToken)) return;
      const slot = this._slots[slotName];
      slot.status = 'error';
      slot.error = String(err && err.message ? err.message : err);
      this._log(`Track download failed [${slotName}]`, slot.error);
      this._notify();
    }
  }

  _getNativeCuesForTrack(track) {
    const langKey = String(track.language || 'und').toLowerCase().split('-')[0];
    const langMap = this._nativeCuesByLang.get(langKey);
    if (langMap && langMap.size >= MIN_ANCHOR_MATCHES) {
      return Array.from(langMap.values());
    }
    return Array.from(this._nativeAllCues.values());
  }

  _applyAlignmentForSlot(slotName) {
    const slot = this._slots[slotName];
    if (!slot.track || slot.status !== 'ready') return;

    // Stage 1: Silent Native Anchor
    const { startDelta, endDelta } = this._getEffectiveSyncDeltas();
    const nativeCandidates = this._getNativeCuesForTrack(slot.track);
    const nativeMatch = computeNativeAlignmentOffset(slot.rawMediaCues, nativeCandidates);
    if (nativeMatch) {
      slot.alignmentOffset = nativeMatch.offset;
      slot.alignmentSource = 'native';
      if (slot.track.masterUrl) {
        this._masterNativeOffsets.set(slot.track.masterUrl, nativeMatch.offset);
      }
      slot.cues = this._buildAlignedCues(slot.rawMediaCues, slot.alignmentOffset, startDelta, endDelta);
      // Propagate verified native offset to peer slot if same master
      const peerSlot = slotName === 'primary' ? 'secondary' : 'primary';
      this._tryInheritPeerAlignment(peerSlot);
      return;
    }

    // Stage 2: Master Peer Inheritance
    if (slot.track.masterUrl && this._masterNativeOffsets.has(slot.track.masterUrl)) {
      slot.alignmentOffset = this._masterNativeOffsets.get(slot.track.masterUrl);
      slot.alignmentSource = 'inherited';
      slot.cues = this._buildAlignedCues(slot.rawMediaCues, slot.alignmentOffset, startDelta, endDelta);
      return;
    }

    // Stage 3: Zero-Native Fallback (never leave cues empty!)
    const zeroNative = computeZeroNativeAlignment(slot.parsedSegments);
    slot.alignmentOffset = zeroNative.offset;
    slot.alignmentSource = zeroNative.source; // 'direct' or 'estimated'
    slot.cues = this._buildAlignedCues(slot.rawMediaCues, slot.alignmentOffset, startDelta, endDelta);
  }

  _tryInheritPeerAlignment(slotName) {
    const slot = this._slots[slotName];
    if (!slot.track || slot.status !== 'ready') return;
    if (slot.alignmentSource === 'native') return;
    if (!slot.track.masterUrl || !this._masterNativeOffsets.has(slot.track.masterUrl)) return;

    const { startDelta, endDelta } = this._getEffectiveSyncDeltas();
    const inheritedOffset = this._masterNativeOffsets.get(slot.track.masterUrl);
    slot.alignmentOffset = inheritedOffset;
    slot.alignmentSource = 'inherited';
    slot.cues = this._buildAlignedCues(slot.rawMediaCues, inheritedOffset, startDelta, endDelta);
  }

  _tryPromoteAlignment(slotName) {
    const slot = this._slots[slotName];
    if (!slot.track || slot.status !== 'ready') return;
    if (slot.alignmentSource === 'native') return;

    const nativeCandidates = this._getNativeCuesForTrack(slot.track);
    const nativeMatch = computeNativeAlignmentOffset(slot.rawMediaCues, nativeCandidates);
    if (!nativeMatch) return;

    const { startDelta, endDelta } = this._getEffectiveSyncDeltas();
    slot.alignmentOffset = nativeMatch.offset;
    slot.alignmentSource = 'native';
    if (slot.track.masterUrl) {
      this._masterNativeOffsets.set(slot.track.masterUrl, nativeMatch.offset);
    }
    slot.cues = this._buildAlignedCues(slot.rawMediaCues, nativeMatch.offset, startDelta, endDelta);

    const peerSlot = slotName === 'primary' ? 'secondary' : 'primary';
    this._tryInheritPeerAlignment(peerSlot);

    this._log(`Promoted [${slotName}] alignment to native`, {
      offset: Number(nativeMatch.offset.toFixed(3)),
      matches: nativeMatch.matches,
    });
    this._notify();
  }

  _buildAlignedCues(rawMediaCues, baseOffset, startDelta = 0, endDelta = 0) {
    const shifted = [];
    for (const c of rawMediaCues) {
      const baseStart = Math.max(0, c.start + baseOffset);
      const baseEnd = Math.max(baseStart + 0.15, c.end + baseOffset);
      const rawStart = c.start + baseOffset + startDelta;
      const rawEnd = c.end + baseOffset + endDelta;
      if (rawEnd <= 0) continue;
      const start = Math.max(0, rawStart);
      const end = Math.max(start + 0.15, rawEnd);
      shifted.push({
        start,
        end,
        baseStart,
        baseEnd,
        text: c.text,
      });
    }
    return normalizeCues(shifted);
  }

  _notify() {
    const state = this.getState();
    for (const fn of this._listeners) {
      try {
        fn(state);
      } catch {
        // Isolate subscriber errors
      }
    }
  }
}
