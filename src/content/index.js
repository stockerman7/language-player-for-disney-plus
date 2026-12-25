// Main ISOLATED-world orchestrator wiring settings, subtitle adapter,
// content clock, hotkeys, in-page Shadow DOM overlay, and Chrome Side Panel messaging.

import { cueIndexAt } from '../core/subtitles.js';
import { t } from '../core/i18n.js';
import { targetCue } from '../core/playback.js';
import {
  buildChunkHighlightsPayload,
  computeChunkSourceStats,
  filterChunksBySettings,
  isEnglishSubtitleTrack,
  normalizeTokenWord,
  planSlidingWindowBatch,
  promoteWordLookupToCueChunks,
  reconcileShiftedChunkCache,
  removeChunkFromCueChunks,
} from '../core/chunk-engine.js';
import { buildFallbackChunkMap, extractFallbackChunksForText } from '../core/chunk-fallback-dict.js';
import { ContentClock } from '../disney/clock.js';
import { DisneySubtitleAdapter } from '../disney/adapter.js';
import { SettingsStore, formatKeyCode, shouldResetAiSyncForEpisode } from '../storage/settings.js';
import { loadEpisodeAiSync, removeEpisodeAiSync, saveEpisodeAiSync } from '../storage/ai-sync-cache.js';
import {
  clearEpisodeChunkCache,
  loadEpisodeChunkCache,
  saveEpisodeChunkCache,
} from '../storage/chunk-cache.js';
import {
  BOOKMARKS_STORAGE_KEY,
  SUBTITLE_REPLAY_STOP_TAIL_SEC,
  buildBookmarkClips,
  createBookmarkClipTracker,
  cueBookmarkKey,
  loadEpisodeBookmarks,
  resolveBookmarkSeekTarget,
  saveEpisodeBookmarks,
  shouldCancelBookmarkClipOnSeek,
  stepBookmarkClipTracker,
} from '../storage/bookmarks.js';
import { extractEpisodeKey } from '../storage/ai-sync-cache.js';
import { HotkeyManager } from './hotkeys.js';

const PLAYBACK_PATH_RE = /(?:^|\/)(?:play|watch)(?:\/|$)/i;
const CHUNK_PRIORITY_TIMEOUT_MS = 3000;
const CHUNK_WINDOW_BACK_CUES = 5;
const CHUNK_WINDOW_AHEAD_CUES = 55; // ~2.5~3 minutes lookahead (~60 cues = 1 single request)
const CHUNK_WINDOW_REFILL_AHEAD = 20; // Refill quietly ~45s before reaching uncached cues
const CHUNK_MIN_BATCH_INTERVAL_MS = 4300; // <= 13.9 RPM pacing safely under Free Tier 15 RPM
const CHUNK_NOTICE_AUTO_DISMISS_MS = 4500;
const CHUNK_DELAY_NOTICE_COOLDOWN_MS = 120_000; // Avoid nagging more than once per 2 min per episode
const CHUNK_SERVER_COOLDOWN_MS = 60_000; // Pause API calls 60s after consecutive 5xx overload failures
const CHUNK_PROMPT_SETTLE_MS = 400; // Brief settle delay after subtitles become ready before showing rewatch modal
const WORD_LOOKUP_FAIL_COOLDOWN_MS = 15_000; // Negative cache to avoid re-requesting failed words immediately

function isPlaybackRoute() {
  return PLAYBACK_PATH_RE.test(location.pathname);
}

/**
 * Stable track key for persistent chunk caching (independent of Disney+ signed CDN URLs in track.id).
 */
function getStableChunkTrackKey(track) {
  const lang = String(track?.language || '').trim().toLowerCase();
  if (!lang) return 'en';
  if (lang === 'en' || lang.startsWith('en-') || lang.startsWith('en_') || lang === 'eng') {
    return 'en';
  }
  return lang.slice(0, 32);
}

function log(...args) {
  console.info('[DLP]', ...args);
}

function safeRuntimeSend(message) {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      const p = chrome.runtime.sendMessage(message);
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    }
  } catch {
    // Side panel may be closed
  }
}

class DisneyLanguagePlayerApp {
  constructor() {
    this.settings = new SettingsStore();
    this.clock = new ContentClock();
    this.adapter = new DisneySubtitleAdapter({
      clock: this.clock,
      log,
    });
    this.hotkeys = new HotkeyManager({
      getHotkeys: () => this.settings.get().hotkeys,
      isActive: () => this.isPlaybackActive() && this.isEnabled(),
      onAction: (action) => this.handleHotkeyAction(action),
    });

    this.ui = null;
    this._lastEnabled = true;
    this._lastChunkEnabled = false;
    this._lastChunkApiKey = '';
    this._lastChunkModel = '';
    this._lastChunkAutoPreprocess = true;
    this._chunkCache = new Map(); // cueId -> { source, chunks }
    this._chunkRevision = 0;
    this._lastPushedChunkRevision = -1;
    this._lastPushedChunkCueSig = '';
    this._wordMeaningCache = new Map(); // `${cueId}|${normWord}` -> { baseForm, meaningEn }
    this._wordMeaningInFlight = new Map(); // key -> Promise
    this._wordLookupFailedUntil = new Map(); // key -> expiry timestamp
    this._chunkPipelineSeq = 0;
    this._chunkTrackSignature = '';
    this._chunkHydratedKey = '';
    this._chunkHydratedCount = 0;
    this._chunkPromptedKeys = new Set();
    this._chunkPromptActiveKey = '';
    this._chunkReadOnlyKeys = new Set(); // per-episode 'Cached Only' selection for current viewing
    this._chunkContinueKeys = new Set(); // per-episode explicit 'Keep & Continue' selection
    this._pendingForceGenerateKey = '';
    this._chunkWindowInFlight = false;
    this._lastChunkCheckIdx = -1;
    this._chunkAuthFailed = false;
    this._chunkQuotaStopped = false;
    this._chunkConsecutive429 = 0;
    this._chunkConsecutive5xx = 0;
    this._chunkServerCooldownUntil = 0;
    this._chunkLastApiStartedAt = 0;
    this._chunkNotice = null;
    this._chunkNoticeTimer = null;
    this._lastChunkDelayNoticeAt = 0;
    this._chunkProgress = { status: 'idle', done: 0, total: 0, runId: 0, notice: null };
    this._chunkApiKeyNoticeShown = false;
    this._anchoredCueId = null;
    this._anchoredCueStart = 0;
    this._anchoredCueEnd = 0;
    this._anchorSetAt = 0;
    this._anchorExpiry = 0;
    this._anchorSettled = false;
    this._clipPlaySeq = 0;
    this._activeClipStop = null;
    this._lastFinishedBookmarkClip = null;
    this._lastFinishedSubtitleReplay = null;
    this._bookmarkFilterActive = false;
    this._starredKeys = new Set();
    this._lastPushedPrimaryIndex = -2;
    this._lastPushedPaused = null;
    this._lastPushedTimeAt = 0;
    this._lastHydratedGeneration = -1;
    this._rhythmRepeatCue = null;
    this._rhythmRepeatSetAt = 0;
    this._rhythmRepeatLanded = false;
    this._rhythmTrackSig = '';
    this._rhythmPrimaryIsEnglish = true;
    this._lastAiSyncEnabled = false;
    this._lastPrimaryLang = '';
    this._lastSecondaryLang = 'none';
    this._rafId = 0;
    this._lastPathname = location.pathname;
    this._routeTimer = null;
  }

  isEnabled() {
    return this.settings.get().enabled !== false;
  }

  isPlaybackActive() {
    return isPlaybackRoute() && Boolean(this.clock.getVideo());
  }

  async init() {
    await this.settings.load();
    const initialEpisodeKey = isPlaybackRoute() ? extractEpisodeKey(location.pathname) : '';
    if (shouldResetAiSyncForEpisode(this.settings.get().aiSync, initialEpisodeKey)) {
      await this.settings.updateAiSync({ enabled: false, enabledEpisodeKey: '' });
    }
    const initialSettings = this.settings.get();
    this._lastEnabled = this.isEnabled();
    this._lastChunkEnabled = Boolean(initialSettings.chunkEnabled);
    this._lastChunkApiKey = String(initialSettings.chunkApi?.apiKey || '').trim();
    this._lastChunkModel = String(initialSettings.chunkApi?.model || '');
    this._lastChunkAutoPreprocess = initialSettings.chunkApi?.autoPreprocess !== false;
    this._lastChunkFilterSig = JSON.stringify(initialSettings.chunkFilter?.categories || {});
    this._lastAiSyncEnabled = Boolean(initialSettings.aiSync?.enabled);
    this._lastPrimaryLang = String(initialSettings.primary?.language || '');
    this._lastSecondaryLang = String(initialSettings.secondary?.language || 'none');
    this.adapter.setNativeSuppression(this._lastEnabled);
    this.adapter.setAiSyncEnabled(Boolean(this.settings.get().aiSync?.enabled));
    this._syncPreferencesToAdapter();

    this.clock.start();
    this.adapter.start();
    this.hotkeys.attach(window);
    this._bindSidePanelMessages();

    // Clear rapid-step anchor and any active bookmark clip auto-pause when user manually seeks
    // (Ignore delayed timeline landings or minor keyframe snaps right near our own seek target)
    this.clock.onUserSeek((info) => {
      const isOwnTimelineSnap =
        info &&
        info.owner === 'timeline' &&
        Boolean(this._anchoredCueId) &&
        Date.now() - this._anchorSetAt <= 2500 &&
        Number.isFinite(info.targetTime) &&
        info.targetTime >= this._anchoredCueStart - 5.0 &&
        info.targetTime <= this._anchoredCueStart + 1.5;
      if (!isOwnTimelineSnap) {
        this._clearSeekAnchor();
        this._rhythmRepeatCue = null;
        this._rhythmRepeatLanded = false;
      }
      if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
        this.ui.dismissChunkHover({ resume: false });
      }
      if (this._activeClipStop) {
        if (shouldCancelBookmarkClipOnSeek(this._activeClipStop, info)) {
          this._cancelBookmarkClipPlayback();
        }
      } else if (this._lastFinishedBookmarkClip) {
        if (
          shouldCancelBookmarkClipOnSeek(
            {
              start: this._lastFinishedBookmarkClip.start,
              stopAt: this._lastFinishedBookmarkClip.end + 0.08,
            },
            info
          )
        ) {
          this._lastFinishedBookmarkClip = null;
        }
      } else if (this._lastFinishedSubtitleReplay) {
        if (
          shouldCancelBookmarkClipOnSeek(
            {
              start: this._lastFinishedSubtitleReplay.start,
              stopAt: this._lastFinishedSubtitleReplay.end + 0.08,
            },
            info
          )
        ) {
          this._lastFinishedSubtitleReplay = null;
        }
      }
    });

    this.settings.subscribe((nextSettings) => {
      const nextEnabled = nextSettings.enabled !== false;
      const enabledChanged = nextEnabled !== this._lastEnabled;
      if (enabledChanged) {
        this._lastEnabled = nextEnabled;
        this.adapter.setNativeSuppression(nextEnabled);
        if (!nextEnabled) {
          this._abortChunkPreprocessing({ clearCache: false });
          if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
            this.ui.dismissChunkHover({ resume: false });
          }
        }
        if (this.ui && this.isPlaybackActive() && typeof this.ui.showToast === 'function') {
          this.ui.showToast(nextEnabled ? 'Language Player ON' : 'Language Player OFF');
        }
        log(`Extension toggled ${nextEnabled ? 'ON' : 'OFF'}`);
      }

      const nextChunkEnabled = Boolean(nextSettings.chunkEnabled);
      const nextChunkApiKey = String(nextSettings.chunkApi?.apiKey || '').trim();
      const nextChunkModel = String(nextSettings.chunkApi?.model || '');
      const nextAutoPreprocess = nextSettings.chunkApi?.autoPreprocess !== false;
      const nextChunkFilterSig = JSON.stringify(nextSettings.chunkFilter?.categories || {});
      const chunkToggled = nextChunkEnabled !== this._lastChunkEnabled;
      const apiKeyChanged = nextChunkApiKey !== this._lastChunkApiKey;
      const modelChanged = nextChunkModel !== this._lastChunkModel;
      const autoPreprocessChanged = nextAutoPreprocess !== this._lastChunkAutoPreprocess;
      const chunkFilterChanged = nextChunkFilterSig !== this._lastChunkFilterSig;

      this._lastChunkEnabled = nextChunkEnabled;
      this._lastChunkApiKey = nextChunkApiKey;
      this._lastChunkModel = nextChunkModel;
      this._lastChunkAutoPreprocess = nextAutoPreprocess;
      this._lastChunkFilterSig = nextChunkFilterSig;

      if (chunkToggled) {
        if (!nextChunkEnabled) {
          this._abortChunkPreprocessing({ clearCache: true });
          if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
            this.ui.dismissChunkHover({ resume: false });
          }
          if (this.ui && this.isPlaybackActive() && typeof this.ui.showToast === 'function') {
            this.ui.showToast(t('toastChunkOff', null, 'AI Chunk Mode OFF'));
          }
        } else if (this.isPlaybackActive() && nextEnabled) {
          if (this.ui && typeof this.ui.showToast === 'function') {
            if (!nextChunkApiKey && nextAutoPreprocess && !this._chunkApiKeyNoticeShown) {
              this._chunkApiKeyNoticeShown = true;
              this.ui.showToast(
                t(
                  'toastChunkOnNoKey',
                  null,
                  'AI Chunk Mode ON · Add a Chunk API key for AI analysis (using built-in dictionary)'
                )
              );
            } else {
              this.ui.showToast(t('toastChunkOn', null, 'AI Chunk Mode ON'));
            }
          }
          this._maybeStartChunkPreprocessing({ force: true });
        }
      } else if (nextChunkEnabled && nextEnabled && this.isPlaybackActive()) {
        if (autoPreprocessChanged) {
          if (!nextAutoPreprocess) {
            // Stop any in-flight generation immediately, preserving already-cached chunks (read-only cache mode)
            this._chunkContinueKeys.clear();
            this._abortChunkPreprocessing({ clearCache: false });
          } else {
            this._chunkReadOnlyKeys.clear();
            this._maybeStartChunkPreprocessing({ force: true });
          }
        }
        if (apiKeyChanged) {
          // Reset auth/quota breakers and drop only fallback entries so existing AI cache is preserved
          this._abortChunkPreprocessing({ clearCache: false });
          this._chunkAuthFailed = false;
          this._chunkQuotaStopped = false;
          this._chunkConsecutive429 = 0;
          this._chunkConsecutive5xx = 0;
          this._chunkServerCooldownUntil = 0;
          this._wordLookupFailedUntil.clear();
          let droppedFallback = false;
          for (const [cid, entry] of this._chunkCache.entries()) {
            if (entry && entry.source === 'fallback') {
              this._chunkCache.delete(cid);
              droppedFallback = true;
            }
          }
          if (droppedFallback) this._chunkRevision += 1;
          this._maybeStartChunkPreprocessing({ force: true });
        } else if (modelChanged) {
          // Model-agnostic cache: keep all existing AI chunks intact; new uncached cues will use the new model
          this._abortChunkPreprocessing({ clearCache: false });
          if (nextAutoPreprocess) {
            this._maybeStartChunkPreprocessing({ force: true });
          }
        }
      }

      if (chunkFilterChanged) {
        // 0ms client-side filter update — zero API calls, instant overlay + Side Panel refresh
        this._chunkRevision += 1;
        if (this.ui && typeof this.ui.refreshChunks === 'function') {
          this.ui.refreshChunks({ force: true });
        }
      }

      const nextAiSyncEnabled = Boolean(nextSettings.aiSync?.enabled);
      const nextPrimaryLang = String(nextSettings.primary?.language || '');
      const nextSecondaryLang = String(nextSettings.secondary?.language || 'none');
      const aiSyncChanged = nextAiSyncEnabled !== this._lastAiSyncEnabled;
      const trackLangChanged =
        nextPrimaryLang !== this._lastPrimaryLang ||
        nextSecondaryLang !== this._lastSecondaryLang;

      this._lastAiSyncEnabled = nextAiSyncEnabled;
      this._lastPrimaryLang = nextPrimaryLang;
      this._lastSecondaryLang = nextSecondaryLang;

      if (aiSyncChanged) {
        this.adapter.setAiSyncEnabled(nextAiSyncEnabled);
      }
      if (trackLangChanged) {
        this._syncPreferencesToAdapter();
      }
      this._syncUi();

      // Avoid serializing all cues back to Side Panel on pure style/rhythm slider drags
      if (
        enabledChanged ||
        chunkToggled ||
        chunkFilterChanged ||
        aiSyncChanged ||
        trackLangChanged ||
        apiKeyChanged ||
        modelChanged ||
        autoPreprocessChanged
      ) {
        this._pushStateToSidePanel();
      }
    });

    this.adapter.subscribe((state) => {
      this._clearSeekAnchor();
      // Sync pathname immediately so the 500ms _routeTimer doesn't retroactively abort a newly-started episode
      if (isPlaybackRoute() && location.pathname !== this._lastPathname) {
        if (extractEpisodeKey(location.pathname) !== extractEpisodeKey(this._lastPathname)) {
          this._chunkPromptedKeys.clear();
          this._chunkReadOnlyKeys.clear();
          this._chunkContinueKeys.clear();
          this._pendingForceGenerateKey = '';
          this._resetAiSyncOnEpisodeChange();
        }
        this._lastPathname = location.pathname;
      }
      // If adapter reset for a new episode/generation, re-hydrate cached AI sync if available
      if (state.generation !== this._lastHydratedGeneration && isPlaybackRoute()) {
        this._lastHydratedGeneration = state.generation;
        this._cancelBookmarkClipPlayback();
        this._rhythmRepeatCue = null;
        this._rhythmRepeatLanded = false;
        this._rhythmTrackSig = '';
        const samePromptEpisode =
          Boolean(this._chunkPromptActiveKey) &&
          this._chunkPromptActiveKey.startsWith(`${location.pathname}|`);
        if (!samePromptEpisode) {
          this._abortChunkPreprocessing({ clearCache: true });
          this._chunkTrackSignature = '';
        }
        this._bookmarkFilterActive = false;
        this._loadBookmarksForCurrentRoute();
        this._restoreCachedAiSyncForCurrentRoute();
      }
      if (state.primary?.cues?.length > 0 && this._chunkCache.size > 0) {
        const migrated = reconcileShiftedChunkCache(state.primary.cues, this._chunkCache);
        if (migrated > 0) {
          this._chunkRevision += 1;
          const tk = getStableChunkTrackKey(state.primary.track);
          saveEpisodeChunkCache(location.pathname, tk, this._chunkCache);
          if (this.ui && typeof this.ui.refreshChunks === 'function') {
            this.ui.refreshChunks({ force: true });
          }
        }
      }
      this._syncUi();
      this._maybeStartChunkPreprocessing({ force: false });
      this._pushStateToSidePanel();
    });

    this.clock.onVideoChange(() => {
      this._syncUi();
      this._maybeStartChunkPreprocessing({ force: false });
      this._pushStateToSidePanel();
    });

    await this._mountUiIfAvailable();
    this._syncUi();
    await this._loadBookmarksForCurrentRoute();
    await this._restoreCachedAiSyncForCurrentRoute();
    this._maybeStartChunkPreprocessing({ force: false });

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local' || !changes[BOOKMARKS_STORAGE_KEY]) return;
        const epKey = extractEpisodeKey(location.pathname);
        if (!epKey) return;
        const map = changes[BOOKMARKS_STORAGE_KEY].newValue;
        const entry = map && typeof map === 'object' ? map[epKey] : null;
        this._starredKeys = new Set(
          entry && Array.isArray(entry.keys)
            ? entry.keys.filter((k) => typeof k === 'string' && k.length > 0)
            : []
        );
        if (this._starredKeys.size === 0 && this._bookmarkFilterActive) {
          this._bookmarkFilterActive = false;
          this._pushStateToSidePanel();
        }
      });
    }

    this._routeTimer = setInterval(() => this._checkRoute(), 500);
    this._startTickLoop();

    // Push current state whenever returning to this Disney+ tab after sleep/tab switch
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this._maybeStartChunkPreprocessing({ force: false });
        this._pushStateToSidePanel();
      }
    });

    this._pushStateToSidePanel();
    log('Language Player for Disney+ initialized');
  }

  _buildSidePanelSnapshot({ includeChunkHighlights = true, adapterState = null } = {}) {
    const resolvedAdapterState = adapterState || this.adapter.getState();
    const currentTime = this.clock.getTime();
    const primaryCues = resolvedAdapterState.primary.cues || [];
    const primaryIndex = cueIndexAt(primaryCues, currentTime);
    const chunkStats = computeChunkSourceStats(primaryCues, this._chunkCache);

    const snapshot = {
      ok: true,
      pathname: location.pathname,
      playbackActive: this.isPlaybackActive(),
      paused: this.clock.isPaused(),
      currentTime,
      primaryIndex,
      dragSlot: this.ui ? this.ui.getDragMode() : null,
      bookmarkFilterActive: this._bookmarkFilterActive,
      chunkProgress: { ...this._chunkProgress },
      chunkStats,
      chunkRevision: this._chunkRevision,
      adapterState: resolvedAdapterState,
    };

    if (includeChunkHighlights) {
      snapshot.chunkHighlights = buildChunkHighlightsPayload(
        primaryCues,
        this._chunkCache,
        this.settings.get().chunkFilter
      );
    }

    return snapshot;
  }

  _pushStateToSidePanel({ forceChunkHighlights = false } = {}) {
    const adapterState = this.adapter.getState();
    const primary = adapterState.primary;
    const primaryCues = primary?.cues || [];
    const cueSig = `${adapterState.generation}|${primary?.track?.id || ''}|${primaryCues.length}|${primaryCues[0]?.id || ''}|${primaryCues[primaryCues.length - 1]?.id || ''}`;
    // If cached chunks hydrated before all HLS subtitle segments arrived, re-emit chunkHighlights
    // immediately whenever primaryCues grows/changes so Side Panel underlines appear with zero delay.
    const cuesChangedWithCache =
      this._chunkCache.size > 0 &&
      primaryCues.length > 0 &&
      cueSig !== this._lastPushedChunkCueSig;
    if (cuesChangedWithCache && this._chunkRevision === this._lastPushedChunkRevision) {
      this._chunkRevision += 1;
    }
    const includeChunkHighlights =
      forceChunkHighlights ||
      cuesChangedWithCache ||
      this._chunkRevision !== this._lastPushedChunkRevision;
    if (includeChunkHighlights) {
      this._lastPushedChunkRevision = this._chunkRevision;
      this._lastPushedChunkCueSig = cueSig;
    }
    safeRuntimeSend({
      type: 'DLP_STATE_UPDATE',
      ...this._buildSidePanelSnapshot({ includeChunkHighlights, adapterState }),
    });
  }

  _bindSidePanelMessages() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return;

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== 'object') return;

      if (message.type === 'DLP_GET_STATE') {
        sendResponse(this._buildSidePanelSnapshot());
        return;
      }

      if (message.type === 'DLP_SEEK_CUE' && message.cue) {
        this.seekToCue(message.cue);
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_PLAY_BOOKMARK_CLIP' && message.clip) {
        this.playBookmarkClip(message.clip);
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_HOTKEY_ACTION' && typeof message.action === 'string') {
        if (this.isPlaybackActive() && this.isEnabled()) {
          this.handleHotkeyAction(message.action);
        }
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_TOGGLE_PLAY') {
        if (this.isPlaybackActive()) {
          this._togglePlayPause();
        }
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_HOVER_MODIFIER' && typeof message.modifier === 'string') {
        if (
          this.isPlaybackActive() &&
          this.isEnabled() &&
          this.ui &&
          typeof this.ui.handleRemoteHoverModifier === 'function'
        ) {
          this.ui.handleRemoteHoverModifier({
            phase: message.phase === 'up' ? 'up' : 'down',
            modifier: message.modifier,
          });
        }
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_SET_BOOKMARK_FILTER') {
        const next = Boolean(message.active);
        if (next !== this._bookmarkFilterActive) {
          this._bookmarkFilterActive = next;
          this._clearSeekAnchor();
          if (!next) {
            this._cancelBookmarkClipPlayback();
          }
          this._pushStateToSidePanel();
        }
        sendResponse({ ok: true, bookmarkFilterActive: this._bookmarkFilterActive });
        return;
      }

      if (message.type === 'DLP_SYNC_CUE' && message.cue) {
        this.syncToCue(message.cue);
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_RESET_SYNC') {
        this.resetSync();
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_CONTINUE_CHUNK_ANALYSIS') {
        const s = this.settings.get();
        const primaryCues = this.adapter.getState().primary?.cues || [];
        if (!this.isPlaybackActive() || !this.isEnabled() || !s.chunkEnabled || primaryCues.length === 0) {
          sendResponse({
            ok: false,
            error: t(
              'apiFeedbackReanalyzeNeedPlayback',
              null,
              'Play a Disney+ episode with AI Chunk ON to re-analyze.'
            ),
          });
          return;
        }
        this._continueChunkAnalysis();
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_REANALYZE_CURRENT_EPISODE') {
        const s = this.settings.get();
        const primaryCues = this.adapter.getState().primary?.cues || [];
        if (!this.isPlaybackActive() || !this.isEnabled() || !s.chunkEnabled || primaryCues.length === 0) {
          sendResponse({
            ok: false,
            error: t(
              'apiFeedbackReanalyzeNeedPlayback',
              null,
              'Play a Disney+ episode with AI Chunk ON to re-analyze.'
            ),
          });
          return;
        }
        (async () => {
          try {
            await this._reanalyzeCurrentEpisode();
            sendResponse({ ok: true });
          } catch (err) {
            try {
              sendResponse({
                ok: false,
                error: String(err && err.message ? err.message : err),
              });
            } catch {
              // Ignore closed message channel
            }
          }
        })();
        return true;
      }

      if (message.type === 'DLP_CLEAR_CHUNK_CACHE') {
        this._chunkPromptedKeys.clear();
        this._chunkReadOnlyKeys.clear();
        this._chunkContinueKeys.clear();
        this._abortChunkPreprocessing({ clearCache: true });
        if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
          this.ui.dismissChunkHover({ resume: false });
        }
        if (this.ui && typeof this.ui.dismissChunkCachePrompt === 'function') {
          this.ui.dismissChunkCachePrompt();
        }
        if (this.ui && this.isPlaybackActive() && typeof this.ui.showToast === 'function') {
          this.ui.showToast(t('toastChunkCacheCleared', null, 'Chunk cache cleared'));
        }
        const s = this.settings.get();
        if (
          s.chunkEnabled &&
          s.chunkApi?.autoPreprocess !== false &&
          this.isEnabled() &&
          this.isPlaybackActive()
        ) {
          this._maybeStartChunkPreprocessing({ force: true });
        }
        this._pushStateToSidePanel();
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_SHOW_TOAST' && typeof message.message === 'string') {
        if (this.ui && typeof this.ui.showToast === 'function') {
          this.ui.showToast(message.message);
        }
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_TOGGLE_DRAG') {
        const slot = message.slot;
        if ((slot === 'primary' || slot === 'secondary') && this.settings.get()[slot]?.hidden) {
          const label =
            slot === 'primary'
              ? t('slotPrimary', null, 'Primary')
              : t('slotSecondary', null, 'Secondary');
          if (this.ui && typeof this.ui.showToast === 'function') {
            this.ui.showToast(
              t(
                'toastHiddenCannotMoveSlot',
                [label],
                '$1 subtitles are hidden. Unhide them to adjust position.'
              )
            );
          }
          const dragSlot = this.ui ? this.ui.getDragMode() : null;
          sendResponse({ ok: true, dragSlot });
          return;
        }
        const dragSlot = this.ui ? this.ui.toggleDragMode(slot) : null;
        this._pushStateToSidePanel();
        sendResponse({ ok: true, dragSlot });
        return;
      }

      if (message.type === 'DLP_REFOCUS_PLAYER') {
        try {
          window.focus();
        } catch {
          // Ignore
        }
        this._focusVideoPlayer();
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_SET_RECORDING') {
        this.hotkeys.setRecording(Boolean(message.recording));
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_GET_AI_CONTEXT') {
        sendResponse({
          ok: true,
          playbackActive: this.isPlaybackActive(),
          paused: this.clock.isPaused(),
          currentTime: this.clock.getTime(),
          baseCues: this.adapter.getBasePrimaryCues(),
        });
        return;
      }

      if (message.type === 'DLP_AI_SYNC_STATUS') {
        this.adapter.setAiSyncStatus({
          status: message.status,
          message: message.message || '',
          error: message.error || '',
        });
        if (message.status === 'error' && message.error && this.ui) {
          this.ui.showToast(t('toastAiSyncFailed', [message.error], 'AI Sync failed: $1'));
        }
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'DLP_APPLY_AI_SYNC') {
        const result = {
          startOffset: message.startOffset,
          endOffset: message.endOffset,
          matchedCount: message.matchedCount,
          model: message.model,
        };
        this.adapter.applyAiSyncResult(result, { forceEnable: true });
        saveEpisodeAiSync(location.pathname, result);
        const epKey = isPlaybackRoute() ? extractEpisodeKey(location.pathname) : '';
        const aiCfg = this.settings.get().aiSync;
        if (!aiCfg?.enabled || aiCfg.enabledEpisodeKey !== epKey) {
          this._lastAiSyncEnabled = true;
          this.settings.updateAiSync({ enabled: true, enabledEpisodeKey: epKey });
        }
        const sStr = this._formatOffset(message.startOffset || 0);
        if (this.ui) {
          this.ui.showToast(
            t('toastAiSyncDone', [sStr], 'AI Auto-Sync complete · Saved ($1)')
          );
        }
        sendResponse({ ok: true });
      }
    });
  }

  async _openSidePanel() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'DLP_TOGGLE_SIDE_PANEL' });
      if (!res || !res.ok) {
        log('Side panel toggle rejected:', res?.error || 'unknown');
        if (this.ui) {
          const shortcut = typeof res?.shortcut === 'string' ? res.shortcut.trim() : '';
          this.ui.showToast(
            shortcut
              ? t('toastOpenPanelShortcut', [shortcut], 'Press $1 to open the Side Panel')
              : t(
                  'toastOpenPanelMenu',
                  null,
                  "Open the Side Panel via Chrome's menu or chrome://extensions/shortcuts"
                )
          );
        }
      }
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      log('Side panel toggle error:', msg);
      if (this.ui) {
        const isInvalidated = /context invalidated/i.test(msg);
        this.ui.showToast(
          isInvalidated
            ? t('toastExtReloaded', null, 'Extension updated. Please refresh this page.')
            : t(
                'toastOpenPanelGeneric',
                null,
                "Open the Side Panel via Chrome's menu or extension shortcut"
              )
        );
      }
    }
  }

  async _mountUiIfAvailable() {
    try {
      const uiMod = await import('../ui/app-ui.js');
      if (uiMod && typeof uiMod.createAppUI === 'function') {
        this.ui = uiMod.createAppUI({
          settings: this.settings,
          onOpenSidePanel: () => this._openSidePanel(),
          onToggleChunk: (next) => {
            this.settings.update({ chunkEnabled: Boolean(next) });
          },
          getCueChunks: (cue) => {
            if (!cue || !cue.id) return null;
            const hit = this._chunkCache.get(cue.id);
            if (hit) {
              return {
                source: hit.source,
                chunks: filterChunksBySettings(hit.chunks, this.settings.get().chunkFilter),
              };
            }
            const primary = this.adapter.getState().primary;
            const trackKey = getStableChunkTrackKey(primary?.track);
            const hydrateKey = `${location.pathname}|${trackKey}`;
            const isReadOnly =
              this._chunkHydratedKey !== hydrateKey ||
              this._chunkPromptActiveKey === hydrateKey ||
              this._chunkReadOnlyKeys.has(hydrateKey) ||
              (this.settings.get().chunkApi?.autoPreprocess === false &&
                !this._chunkContinueKeys.has(hydrateKey));
            if (isReadOnly) {
              return { source: 'none', chunks: [] };
            }
            return null;
          },
          getCachedWordMeaning: ({ word, cue }) => {
            const norm = normalizeTokenWord(word);
            if (!norm) return null;
            return (
              this._wordMeaningCache.get(`${cue?.id || ''}|${norm}`) ||
              this._wordMeaningCache.get(`*|${norm}`) ||
              null
            );
          },
          onLookupWord: ({ word, cue, isInsideChunk }) =>
            this._lookupSingleWordMeaning({ word, cue, isInsideChunk }),
          onRemoveChunk: ({ cue, chunk }) => this._removeChunkFromCue({ cue, chunk }),
          onClearChunkCacheItem: ({ cue, word, chunk }) =>
            this._clearChunkCacheItem({ cue, word, chunk }),
          onRestorePlayerFocus: () => this._focusVideoPlayer(),
          onHoverPause: () => {
            if (this._activeClipStop) {
              return false;
            }
            const wasPlaying = !this.clock.isPaused();
            if (wasPlaying) {
              this.clock.pause();
            }
            return wasPlaying;
          },
          onHoverResume: () => {
            if (this.clock.isPaused()) {
              this.clock.resume();
            }
          },
          onSearchLookup: ({ url }) => {
            if (!url) return;
            const searchTabMode = this.settings.get().chunkApi?.searchTabMode || 'reuse';
            safeRuntimeSend({
              type: 'DLP_CHUNK_OPEN_SEARCH_TAB',
              url,
              searchTabMode,
            });
          },
          onReplayCue: (cue) => {
            this.playSubtitleCueOnce(cue);
          },
        });
        this._syncUi();
        log('Shadow DOM overlay mounted');
      }
    } catch (err) {
      console.error('[DLP] UI mount failed:', err);
    }
  }

  _syncPreferencesToAdapter() {
    const s = this.settings.get();
    this.adapter.setPreferences({
      primary: s.primary.language,
      secondary: s.secondary.language,
    });
  }

  _syncUi() {
    if (!this.ui) return;
    this.ui.sync({
      playbackActive: this.isPlaybackActive(),
      settings: this.settings.get(),
      adapterState: this.adapter.getState(),
      currentTime: this.clock.getTime(),
    });
  }

  async _loadBookmarksForCurrentRoute() {
    const pathname = location.pathname;
    if (!isPlaybackRoute()) {
      this._starredKeys = new Set();
      return;
    }
    const loaded = await loadEpisodeBookmarks(pathname);
    if (location.pathname !== pathname) return;
    this._starredKeys = loaded;
  }

  async _restoreCachedAiSyncForCurrentRoute() {
    const pathname = location.pathname;
    if (!isPlaybackRoute()) return;
    const cached = await loadEpisodeAiSync(pathname);
    if (!cached || location.pathname !== pathname) return;
    const current = this.adapter.getState().aiSync;
    if (
      current &&
      current.active &&
      current.startOffset === cached.startOffset &&
      current.endOffset === cached.endOffset
    ) {
      return;
    }
    this.adapter.applyAiSyncResult(cached, { forceEnable: false });
  }

  _resetAiSyncOnEpisodeChange() {
    if (!this.settings.get().aiSync?.enabled) return;
    this._lastAiSyncEnabled = false;
    this.adapter.setAiSyncEnabled(false);
    this.settings.updateAiSync({ enabled: false, enabledEpisodeKey: '' });
  }

  _checkRoute() {
    if (location.pathname !== this._lastPathname) {
      const prevEp = extractEpisodeKey(this._lastPathname);
      const nextEp = extractEpisodeKey(location.pathname);
      this._lastPathname = location.pathname;
      if (prevEp !== nextEp) {
        this._chunkPromptedKeys.clear();
        this._chunkPromptActiveKey = '';
        this._chunkReadOnlyKeys.clear();
        this._chunkContinueKeys.clear();
        this._pendingForceGenerateKey = '';
        this._resetAiSyncOnEpisodeChange();
      } else if (!isPlaybackRoute()) {
        this._resetAiSyncOnEpisodeChange();
      }
      this._clearSeekAnchor();
      this._rhythmRepeatCue = null;
      this._rhythmRepeatLanded = false;
      this._rhythmTrackSig = '';
      this._cancelBookmarkClipPlayback();
      this._abortChunkPreprocessing({ clearCache: true });
      this._chunkTrackSignature = '';
      if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
        this.ui.dismissChunkHover({ resume: false });
      }
      this._bookmarkFilterActive = false;
      this._starredKeys = new Set();
      this._lastPushedPrimaryIndex = -2;
      this._lastPushedPaused = null;
      this._lastPushedTimeAt = 0;
      if (isPlaybackRoute()) {
        this.clock.requestSync();
        if (this.adapter.getState().tracks.length === 0) {
          this.adapter.requestSync();
        }
      }
      this._syncUi();
      this._loadBookmarksForCurrentRoute();
      this._restoreCachedAiSyncForCurrentRoute();
      if (isPlaybackRoute()) {
        this._maybeStartChunkPreprocessing({ force: false });
      }
      this._pushStateToSidePanel();
    }
  }

  _clearSeekAnchor() {
    this._anchoredCueId = null;
    this._anchoredCueStart = 0;
    this._anchoredCueEnd = 0;
    this._anchorSetAt = 0;
    this._anchorExpiry = 0;
    this._anchorSettled = false;
  }

  _setSeekAnchor(cue, now = Date.now()) {
    if (!cue || !cue.id) {
      this._clearSeekAnchor();
      return;
    }
    this._anchoredCueId = cue.id;
    this._anchoredCueStart = Number(cue.start) || 0;
    this._anchoredCueEnd = Number.isFinite(cue.end) ? Number(cue.end) : this._anchoredCueStart;
    this._anchorSetAt = now;
    this._anchorExpiry = now + 2500;
    this._anchorSettled = false;
  }

  _resolveActiveSeekAnchor(primaryCues, time, now = Date.now()) {
    if (!this._anchoredCueId) return null;
    if (now > this._anchorExpiry) {
      this._clearSeekAnchor();
      return null;
    }
    if (this._anchorSettled && !this.clock.isSeeking()) {
      const curIdx = cueIndexAt(primaryCues, time);
      const curCue = curIdx >= 0 ? primaryCues[curIdx] : null;
      if (
        (curCue && curCue.id !== this._anchoredCueId) ||
        time > this._anchoredCueEnd + 0.12 ||
        time < this._anchoredCueStart - 0.5
      ) {
        this._clearSeekAnchor();
        return null;
      }
    }
    return this._anchoredCueId;
  }

  _isPrimaryTrackEnglish(state) {
    const track = state.primary?.track || null;
    const cues = state.primary?.cues || [];
    const sig = `${state.generation}|${track?.id || ''}|${track?.language || ''}|${track?.label || ''}|${cues.length > 0 ? 1 : 0}`;
    if (sig !== this._rhythmTrackSig) {
      this._rhythmTrackSig = sig;
      this._rhythmPrimaryIsEnglish = isEnglishSubtitleTrack(track, cues);
    }
    return this._rhythmPrimaryIsEnglish;
  }

  _isRhythmRepeatReplayActive(currentTime, primaryCue) {
    if (this._activeClipStop) {
      if (this._activeClipStop.isSubtitleReplay && this._activeClipStop.clipId) {
        return Boolean(primaryCue && primaryCue.id === this._activeClipStop.clipId);
      }
      return true;
    }
    if (!this._rhythmRepeatCue) return false;
    const { id, start, end } = this._rhythmRepeatCue;
    if (primaryCue && primaryCue.id === id) {
      this._rhythmRepeatLanded = true;
      return true;
    }
    const seekingToTarget =
      !this._rhythmRepeatLanded &&
      (this.clock.isSeeking() || Date.now() <= (this._rhythmRepeatSetAt || 0) + 1600);
    if (seekingToTarget) {
      // Wait quietly until seek lands on the target cue — do NOT flash pulse on the outgoing cue
      return false;
    }
    if (
      this._rhythmRepeatLanded &&
      !primaryCue &&
      currentTime >= start - 0.15 &&
      currentTime <= end + 0.12
    ) {
      return true;
    }
    this._rhythmRepeatCue = null;
    this._rhythmRepeatLanded = false;
    return false;
  }

  _startTickLoop() {
    const tick = () => {
      if (this.ui && this.isPlaybackActive() && this.isEnabled()) {
        const currentTime = this.clock.getTime();
        const state = this.adapter.getState();
        const primaryCues = state.primary.cues;
        const secondaryCues = state.secondary.cues;
        const pIdx = cueIndexAt(primaryCues, currentTime);
        const sIdx = cueIndexAt(secondaryCues, currentTime);
        const primaryCue = pIdx >= 0 ? primaryCues[pIdx] : null;
        const secondaryCue = sIdx >= 0 ? secondaryCues[sIdx] : null;

        if (this._anchoredCueId) {
          const nowCheck = Date.now();
          if (nowCheck > this._anchorExpiry) {
            this._clearSeekAnchor();
          } else if (!this.clock.isSeeking()) {
            if (primaryCue && primaryCue.id === this._anchoredCueId) {
              this._anchorSettled = true;
            } else if (
              this._anchorSettled &&
              ((primaryCue && primaryCue.id !== this._anchoredCueId) ||
                currentTime > this._anchoredCueEnd + 0.12 ||
                currentTime < this._anchoredCueStart - 0.5)
            ) {
              this._clearSeekAnchor();
            }
          }
        }

        const primaryIsEnglish = this._isPrimaryTrackEnglish(state);
        const isRepeatReplay = this._isRhythmRepeatReplayActive(currentTime, primaryCue);

        this.ui.renderTime({
          currentTime,
          primaryCue,
          secondaryCue,
          primaryIndex: pIdx,
          primaryIsEnglish,
          isRepeatReplay,
          isReplayActive: Boolean(this._activeClipStop),
        });

        // Playback-driven sliding window check (runs only when active cue index changes — 0 idle cost)
        if (pIdx >= 0 && pIdx !== this._lastChunkCheckIdx) {
          this._lastChunkCheckIdx = pIdx;
          this._maybeStartChunkPreprocessing({ force: false, currentIdx: pIdx });
        }

        const paused = this.clock.isPaused();
        const nowMs = Date.now();
        if (this._activeClipStop && this._activeClipStop.armed) {
          const tracker = this._activeClipStop;
          const action = stepBookmarkClipTracker(tracker, {
            currentTime,
            paused,
            seeking: this.clock.isSeeking(),
            nowMs,
          });
          if (action === 'pause') {
            this._activeClipStop = null;
            this._clearSeekAnchor();
            if (tracker.isSubtitleReplay) {
              this._lastFinishedSubtitleReplay = {
                id: tracker.clipId,
                start: tracker.start,
                end: tracker.end,
                finishedAt: nowMs,
                sawPaused: paused,
              };
            } else {
              this._lastFinishedBookmarkClip = {
                id: tracker.clipId,
                start: tracker.start,
                end: tracker.end,
                startIndex: tracker.startIndex,
                endIndex: tracker.endIndex,
                finishedAt: nowMs,
                sawPaused: paused,
              };
            }
            this.clock.pause();
          } else if (action === 'resume') {
            this.clock.resume();
          } else if (action === 'cancel') {
            this._activeClipStop = null;
          }
        } else if (this._lastFinishedBookmarkClip) {
          if (paused) {
            this._lastFinishedBookmarkClip.sawPaused = true;
          } else if (
            this._lastFinishedBookmarkClip.sawPaused ||
            nowMs - this._lastFinishedBookmarkClip.finishedAt > 1500
          ) {
            // User manually resumed normal playback after clip auto-paused
            this._lastFinishedBookmarkClip = null;
          }
        } else if (this._lastFinishedSubtitleReplay) {
          if (paused) {
            this._lastFinishedSubtitleReplay.sawPaused = true;
          } else if (
            this._lastFinishedSubtitleReplay.sawPaused ||
            nowMs - this._lastFinishedSubtitleReplay.finishedAt > 1500
          ) {
            // User manually resumed normal playback after 1-shot repeat auto-paused
            this._lastFinishedSubtitleReplay = null;
          }
        }

        const shouldPushTime =
          pIdx !== this._lastPushedPrimaryIndex ||
          paused !== this._lastPushedPaused ||
          (!paused && nowMs - this._lastPushedTimeAt >= 2000);

        if (shouldPushTime) {
          this._lastPushedPrimaryIndex = pIdx;
          this._lastPushedPaused = paused;
          this._lastPushedTimeAt = nowMs;
          safeRuntimeSend({
            type: 'DLP_TIME_UPDATE',
            pathname: location.pathname,
            paused,
            currentTime,
            primaryIndex: pIdx,
            hasCues: primaryCues.length > 0,
          });
        }
      }
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  _focusVideoPlayer() {
    try {
      const host = document.getElementById('dlp-shadow-host');
      const shadowActive = host && host.shadowRoot ? host.shadowRoot.activeElement : null;
      if (shadowActive && typeof shadowActive.blur === 'function') {
        shadowActive.blur();
      }
      if (
        document.activeElement &&
        document.activeElement !== document.body &&
        typeof document.activeElement.blur === 'function'
      ) {
        document.activeElement.blur();
      }
      const video = this.clock ? this.clock.getVideo() : null;
      const focusTarget =
        (video && typeof video.closest === 'function' && video.closest('[tabindex]')) ||
        video ||
        document.body;
      if (focusTarget && typeof focusTarget.focus === 'function') {
        focusTarget.focus({ preventScroll: true });
      }
    } catch {
      // Ignore focus restriction errors
    }
  }

  _togglePlayPause() {
    if (!this.clock) return;
    if (this.clock.isPaused()) {
      if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
        this.ui.dismissChunkHover({ resume: false });
      }
      this.clock.resume();
    } else {
      if (this._activeClipStop) {
        this._cancelBookmarkClipPlayback();
      }
      this.clock.pause();
    }
  }

  handleHotkeyAction(action) {
    if (action === 'previous' || action === 'repeat' || action === 'next') {
      this.handleSeekAction(action);
    } else if (action === 'toggleBookmark') {
      this.handleToggleCurrentBookmark();
    } else if (action === 'toggleBookmarkFilter') {
      this.handleToggleBookmarkFilter();
    } else if (action === 'toggleChunk') {
      const next = !this.settings.get().chunkEnabled;
      this.settings.update({ chunkEnabled: next });
    } else if (action === 'toggleRhythm') {
      const s = this.settings.get();
      const next = !s.rhythm?.enabled;
      this.settings.updateRhythm({ enabled: next });
      if (this.ui && typeof this.ui.showToast === 'function') {
        const primaryVisible = s.primary?.language !== 'none' && !s.primary?.hidden;
        this.ui.showToast(
          next
            ? primaryVisible
              ? t('toastRhythmOn', null, 'Rhythm Mode ON')
              : t(
                  'toastRhythmOnWaiting',
                  null,
                  'Rhythm Mode ON (activates when primary subtitle is visible)'
                )
            : t('toastRhythmOff', null, 'Rhythm Mode OFF')
        );
      }
    } else if (action === 'togglePrimaryHide') {
      this.handleToggleSubtitleHide('primary');
    } else if (action === 'toggleSecondaryHide') {
      this.handleToggleSubtitleHide('secondary');
    } else if (action === 'moveSubtitlesUp') {
      this.handleSubtitleVerticalNudge(2);
    } else if (action === 'moveSubtitlesDown') {
      this.handleSubtitleVerticalNudge(-2);
    } else if (action === 'syncBack01') {
      this.handleSyncNudge(-0.1);
    } else if (action === 'syncForward01') {
      this.handleSyncNudge(0.1);
    } else if (action === 'syncBack001') {
      this.handleSyncNudge(-0.01);
    } else if (action === 'syncForward001') {
      this.handleSyncNudge(0.01);
    } else if (action === 'syncReset') {
      this.resetSync();
    }
  }

  async handleToggleCurrentBookmark() {
    const primaryCues = this.adapter.getState().primary.cues;
    if (!primaryCues || primaryCues.length === 0) {
      if (this.ui && typeof this.ui.showToast === 'function') {
        this.ui.showToast(t('toastBookmarkNoCues', null, 'No subtitles loaded to bookmark'));
      }
      return;
    }

    const time = this.clock.getTime();
    let idx = cueIndexAt(primaryCues, time);
    let cue = idx >= 0 ? primaryCues[idx] : null;

    // If pressed during a brief pause right after a line finishes, bookmark that just-spoken line
    if (!cue) {
      const recent = targetCue(primaryCues, time, null, 'repeat');
      if (recent && time >= recent.start && time - recent.end <= 4.0) {
        cue = recent;
      }
    }

    if (!cue) {
      if (this.ui && typeof this.ui.showToast === 'function') {
        this.ui.showToast(
          t('toastBookmarkNoCurrent', null, 'No active subtitle at the current time to bookmark')
        );
      }
      return;
    }

    const bookmarkKey = cueBookmarkKey(cue);
    if (!bookmarkKey) return;

    const pathname = location.pathname;
    const current = await loadEpisodeBookmarks(pathname);
    const next = new Set(current);
    let added = false;
    if (next.has(bookmarkKey)) {
      next.delete(bookmarkKey);
    } else {
      next.add(bookmarkKey);
      added = true;
    }

    await saveEpisodeBookmarks(pathname, next);
    this._starredKeys = next;
    if (next.size === 0 && this._bookmarkFilterActive) {
      this._bookmarkFilterActive = false;
      this._pushStateToSidePanel();
    }

    if (this.ui && typeof this.ui.showToast === 'function') {
      const compact = cue.text.replace(/\s+/g, ' ').trim();
      const snippet = compact.length > 26 ? `${compact.slice(0, 26)}…` : compact;
      this.ui.showToast(
        added
          ? t('toastBookmarkAdded', [snippet], '★ Bookmarked: "$1"')
          : t('toastBookmarkRemoved', [snippet], '☆ Removed bookmark: "$1"')
      );
    }
  }

  async handleToggleBookmarkFilter() {
    if (this._bookmarkFilterActive) {
      this._bookmarkFilterActive = false;
      this._clearSeekAnchor();
      this._rhythmRepeatCue = null;
      this._rhythmRepeatLanded = false;
      this._rhythmTrackSig = '';
      this._cancelBookmarkClipPlayback();
      this._pushStateToSidePanel();
      if (this.ui && typeof this.ui.showToast === 'function') {
        this.ui.showToast(t('toastBookmarkFilterOff', null, 'Bookmark filter OFF (all subtitles)'));
      }
      return;
    }

    // Refresh bookmarks from storage before enabling filter
    await this._loadBookmarksForCurrentRoute();
    const primaryCues = this.adapter.getState().primary.cues || [];
    const clips = buildBookmarkClips(primaryCues, this._starredKeys);
    if (clips.length === 0) {
      if (this.ui && typeof this.ui.showToast === 'function') {
        const hk = this.settings.get().hotkeys?.toggleBookmark;
        const hint = hk && hk.enabled && hk.code
          ? t('toastBookmarkAddHint', [formatKeyCode(hk.code)], ' (Press $1 to bookmark)')
          : '';
        this.ui.showToast(t('toastBookmarkNone', [hint], 'No saved bookmarks$1'));
      }
      return;
    }

    this._bookmarkFilterActive = true;
    this._clearSeekAnchor();
    this._pushStateToSidePanel();
    if (this.ui && typeof this.ui.showToast === 'function') {
      const starredCount = primaryCues.reduce(
        (acc, c) => (this._starredKeys.has(cueBookmarkKey(c)) ? acc + 1 : acc),
        0
      );
      this.ui.showToast(
        t('toastBookmarkFilterOn', [String(starredCount)], '★ Bookmark filter ON ($1 saved)')
      );
    }
  }

  async handleToggleSubtitleHide(slot) {
    const current = Boolean(this.settings.get()[slot]?.hidden);
    const next = !current;
    await this.settings.updateTrack(slot, { hidden: next });
    const label =
      slot === 'primary'
        ? t('slotPrimary', null, 'Primary')
        : t('slotSecondary', null, 'Secondary');
    if (slot === 'primary' && next && this.ui) {
      if (typeof this.ui.dismissChunkHover === 'function') {
        this.ui.dismissChunkHover({ resume: true });
      }
      this._focusVideoPlayer();
    }
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(t('toastHideToggle', [label, next ? 'ON' : 'OFF'], 'Hide $1 subtitles $2'));
    }
  }

  async handleSubtitleVerticalNudge(deltaPct) {
    const s = this.settings.get();
    const primaryVisible = !s.primary?.hidden;
    const hasSecondary = Boolean(s.secondary && s.secondary.language !== 'none');
    const secondaryVisible = hasSecondary && !s.secondary?.hidden;

    if (!primaryVisible && !secondaryVisible) {
      if (this.ui && typeof this.ui.showToast === 'function') {
        const hk = s.hotkeys?.togglePrimaryHide;
        const hint = hk && hk.enabled && hk.code
          ? t('toastUnhideKeyHint', [formatKeyCode(hk.code)], ' (Press $1 to unhide)')
          : t('toastUnhideGenericHint', null, '. Please unhide subtitles first.');
        this.ui.showToast(
          t('toastHiddenCannotMove', [hint], 'Subtitles are hidden and cannot be moved$1')
        );
      }
      return;
    }

    const patch = {};
    let nextPrimary = null;
    let nextSecondary = null;

    if (primaryVisible && secondaryVisible) {
      const prevPrimary = Number(s.primary?.verticalPos ?? 10);
      nextPrimary = Math.max(0, Math.min(90, Math.round(prevPrimary + deltaPct)));
      const appliedDelta = nextPrimary - prevPrimary;
      const prevSecondary = Number(s.secondary.verticalPos ?? 22);
      nextSecondary = Math.max(0, Math.min(90, Math.round(prevSecondary + appliedDelta)));
      patch.primary = { ...s.primary, verticalPos: nextPrimary };
      patch.secondary = { ...s.secondary, verticalPos: nextSecondary };
    } else if (primaryVisible) {
      const prevPrimary = Number(s.primary?.verticalPos ?? 10);
      nextPrimary = Math.max(0, Math.min(90, Math.round(prevPrimary + deltaPct)));
      patch.primary = { ...s.primary, verticalPos: nextPrimary };
    } else {
      const prevSecondary = Number(s.secondary?.verticalPos ?? 22);
      nextSecondary = Math.max(0, Math.min(90, Math.round(prevSecondary + deltaPct)));
      patch.secondary = { ...s.secondary, verticalPos: nextSecondary };
    }

    await this.settings.update(patch);

    if (this.ui && typeof this.ui.showToast === 'function') {
      const dir = deltaPct > 0 ? t('dirUp', null, 'up') : t('dirDown', null, 'down');
      let msg;
      if (nextPrimary !== null && nextSecondary !== null) {
        msg = t(
          'toastPosBoth',
          [dir, String(nextPrimary), String(nextSecondary)],
          'Moved subtitles $1 (Primary $2% · Secondary $3%)'
        );
      } else if (nextPrimary !== null) {
        msg = t(
          'toastPosPrimary',
          [dir, String(nextPrimary)],
          'Moved primary subtitle $1 (Bottom $2%)'
        );
      } else {
        msg = t(
          'toastPosSecondary',
          [dir, String(nextSecondary)],
          'Moved secondary subtitle $1 (Bottom $2%)'
        );
      }
      this.ui.showToast(msg);
    }
  }

  _formatOffset(sec) {
    const rounded = Math.round(sec * 100) / 100;
    return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(2)}s`;
  }

  handleSyncNudge(deltaSec) {
    const next = this.adapter.nudgeManualSync(deltaSec);
    const stepStr = this._formatOffset(deltaSec);
    const totalStr = this._formatOffset(next);
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t('toastSyncStep', [stepStr, totalStr], 'Subtitle sync $1 (Total $2)')
      );
    }
  }

  syncToCue(cue) {
    const nowTime = this.clock.getTime();
    const next = this.adapter.syncCueToTime(cue, nowTime);
    const totalStr = this._formatOffset(next);
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t('toastSyncAlignedHere', [totalStr], 'Aligned subtitle to current time ($1)')
      );
    }
  }

  resetSync() {
    this.adapter.resetAllSync();
    removeEpisodeAiSync(location.pathname);
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(t('toastSyncReset', null, 'Subtitle sync reset to original'));
    }
  }

  _cancelBookmarkClipPlayback() {
    this._clipPlaySeq += 1;
    this._activeClipStop = null;
    this._lastFinishedBookmarkClip = null;
    this._lastFinishedSubtitleReplay = null;
  }

  _resolveSeekTimeForCue(cue, { resume = null } = {}) {
    const start = Number(cue?.start) || 0;
    const willBePaused = typeof resume === 'boolean' ? !resume : this.clock.isPaused();
    if (!willBePaused) return start;
    // While paused, video frame PTS rounding (e.g. 23.976fps = 41.7ms/frame) can land
    // 1-40ms before cue.start, leaving cueIndexAt() === -1 (blank subtitle & no highlight).
    // Nudge slightly inside the cue so the paused frame & list highlight always match.
    const span = Number.isFinite(cue?.end) ? Math.max(0, Number(cue.end) - start) : 0;
    const nudge = span > 0 ? Math.min(0.06, span * 0.25) : 0.04;
    return start + nudge;
  }

  async seekToCue(cue) {
    if (!cue || !Number.isFinite(cue.start)) return;
    this._cancelBookmarkClipPlayback();
    this._rhythmRepeatCue = null;
    this._rhythmRepeatLanded = false;
    if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
      this.ui.dismissChunkHover({ resume: false });
    }
    this._setSeekAnchor(cue);
    const targetTime = this._resolveSeekTimeForCue(cue);
    const res = await this.clock.seek(targetTime, { cueId: cue.id });
    log(`Seek cue -> ${targetTime.toFixed(2)}s (${res.status})`, cue.text.slice(0, 40));
  }

  /**
   * Play a single subtitle cue once from cue.start and automatically pause
   * at cue.end - 0.025s (Repeat hotkey `/` and Chunk Mode left-click 1-shot replay).
   */
  async playSubtitleCueOnce(cue) {
    if (!cue || !Number.isFinite(cue.start) || !Number.isFinite(cue.end)) return;
    if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
      this.ui.dismissChunkHover({ resume: false });
    }
    const clip = {
      id: cue.id || null,
      cueId: cue.id || null,
      start: cue.start,
      end: cue.end,
      cueCount: 1,
    };
    const token = ++this._clipPlaySeq;
    const tracker = createBookmarkClipTracker(clip, token, Date.now(), {
      stopTailSec: SUBTITLE_REPLAY_STOP_TAIL_SEC,
      isSubtitleReplay: true,
    });
    if (!tracker) return;

    this._activeClipStop = tracker;
    this._lastFinishedBookmarkClip = null;
    this._lastFinishedSubtitleReplay = null;
    this._rhythmRepeatCue = null;
    this._rhythmRepeatLanded = false;
    this._setSeekAnchor(cue);

    const res = await this.clock.seek(cue.start, {
      cueId: cue.id || null,
      resume: true,
    });

    if (!this._activeClipStop || this._activeClipStop.token !== token) return;
    if (res.status === 'cancelled' || res.status === 'superseded' || res.status === 'failed') {
      this._activeClipStop = null;
      return;
    }

    if (this.clock.isPaused()) {
      this.clock.resume();
    }

    if (this._activeClipStop && this._activeClipStop.token === token) {
      this._activeClipStop.armed = true;
      this._activeClipStop.armedAt = Date.now();
    }
    log(
      `Chunk subtitle 1-shot replay ${cue.start.toFixed(2)}s -> ${tracker.stopAt.toFixed(3)}s (${res.status})`
    );
  }

  _setChunkNotice(notice) {
    if (this._chunkNoticeTimer) {
      clearTimeout(this._chunkNoticeTimer);
      this._chunkNoticeTimer = null;
    }
    this._chunkNotice = notice || null;
    if (this._chunkProgress) {
      this._chunkProgress = { ...this._chunkProgress, notice: this._chunkNotice };
    }
    const autoMs = Number(notice && notice.autoDismissMs) || 0;
    if (notice && autoMs > 0) {
      const targetId = notice.id;
      this._chunkNoticeTimer = setTimeout(() => {
        this._chunkNoticeTimer = null;
        if (this._chunkNotice && this._chunkNotice.id === targetId) {
          this._chunkNotice = null;
          if (this._chunkProgress) {
            this._chunkProgress = { ...this._chunkProgress, notice: null };
          }
          this._pushStateToSidePanel();
        }
      }, autoMs);
    }
  }

  _abortChunkPreprocessing({ clearCache = false, dismissPrompt = true } = {}) {
    this._chunkPipelineSeq += 1;
    this._chunkWindowInFlight = false;
    this._lastChunkCheckIdx = -1;
    if (clearCache || (this._chunkNotice && this._chunkNotice.transient)) {
      this._setChunkNotice(null);
    }
    this._chunkProgress = {
      status: 'idle',
      done: 0,
      total: 0,
      runId: this._chunkPipelineSeq,
      notice: this._chunkNotice,
    };
    if (clearCache) {
      this._chunkCache.clear();
      this._chunkRevision += 1;
      this._lastPushedChunkCueSig = '';
      this._wordMeaningCache.clear();
      this._wordMeaningInFlight.clear();
      this._wordLookupFailedUntil.clear();
      this._chunkTrackSignature = '';
      this._chunkHydratedKey = '';
      this._chunkHydratedCount = 0;
      this._chunkAuthFailed = false;
      this._chunkQuotaStopped = false;
      this._chunkConsecutive429 = 0;
      this._chunkConsecutive5xx = 0;
      this._chunkServerCooldownUntil = 0;
      this._lastChunkDelayNoticeAt = 0;
    }
    safeRuntimeSend({ type: 'DLP_CHUNK_ABORT_ALL' });
    if (dismissPrompt && this.ui && typeof this.ui.dismissChunkCachePrompt === 'function') {
      this._chunkPromptActiveKey = '';
      this.ui.dismissChunkCachePrompt();
    }
    if (this.ui && typeof this.ui.refreshChunks === 'function') {
      this.ui.refreshChunks();
    }
  }

  _continueChunkAnalysis() {
    const pathname = location.pathname;
    const primary = this.adapter.getState().primary;
    const trackKey = getStableChunkTrackKey(primary?.track);
    const hydrateKey = `${pathname}|${trackKey}`;

    this._chunkPromptedKeys.add(hydrateKey);
    this._chunkReadOnlyKeys.delete(hydrateKey);
    this._chunkContinueKeys.add(hydrateKey);
    if (this.ui && typeof this.ui.dismissChunkCachePrompt === 'function') {
      this._chunkPromptActiveKey = '';
      this.ui.dismissChunkCachePrompt();
    }

    // Preserve 100% of existing AI cache; only drop fallback entries if retrying with API
    this._chunkAuthFailed = false;
    this._chunkQuotaStopped = false;
    this._chunkConsecutive429 = 0;
    this._chunkConsecutive5xx = 0;
    this._chunkServerCooldownUntil = 0;
    let droppedFallback = false;
    for (const [cid, entry] of this._chunkCache.entries()) {
      if (entry && entry.source === 'fallback') {
        this._chunkCache.delete(cid);
        droppedFallback = true;
      }
    }
    if (droppedFallback) this._chunkRevision += 1;

    if (this.ui && this.isPlaybackActive() && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t('toastChunkContinuing', null, 'Keeping saved chunks and analyzing remaining lines…')
      );
    }

    this._maybeStartChunkPreprocessing({ force: true, forceGenerate: true });
    this._pushStateToSidePanel();
  }

  async _reanalyzeCurrentEpisode() {
    const pathname = location.pathname;
    const primary = this.adapter.getState().primary;
    const trackKey = getStableChunkTrackKey(primary?.track);
    const hydrateKey = `${pathname}|${trackKey}`;

    this._chunkPromptedKeys.add(hydrateKey);
    this._chunkReadOnlyKeys.delete(hydrateKey);
    this._chunkContinueKeys.add(hydrateKey);
    if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
      this.ui.dismissChunkHover({ resume: false });
    }
    if (this.ui && typeof this.ui.dismissChunkCachePrompt === 'function') {
      this.ui.dismissChunkCachePrompt();
    }

    await clearEpisodeChunkCache(pathname, trackKey);
    this._abortChunkPreprocessing({ clearCache: true });

    if (this.ui && this.isPlaybackActive() && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t('toastChunkReanalyzing', null, 'Re-analyzing current episode with selected model…')
      );
    }

    this._maybeStartChunkPreprocessing({ force: true, forceGenerate: true });
    this._pushStateToSidePanel();
  }

  _mergeChunkResults(chunksByCueId) {
    if (!chunksByCueId || typeof chunksByCueId !== 'object') return;
    let changed = false;
    for (const [cueId, data] of Object.entries(chunksByCueId)) {
      if (!cueId || !data) continue;
      const incoming = Array.isArray(data.chunks) ? data.chunks : [];
      const existing = this._chunkCache.get(cueId);
      const userChunks =
        existing && Array.isArray(existing.chunks)
          ? existing.chunks.filter((c) => c && c.source === 'user')
          : [];
      let merged = incoming;
      if (userChunks.length > 0) {
        const userBySurface = new Map();
        for (const uc of userChunks) {
          const key = String(uc.surface || '')
            .trim()
            .toLowerCase()
            .replace(/\s+/g, ' ');
          if (key) userBySurface.set(key, uc);
        }
        const seen = new Set();
        merged = incoming.map((c) => {
          const key = String(c?.surface || '')
            .trim()
            .toLowerCase()
            .replace(/\s+/g, ' ');
          if (key) seen.add(key);
          if (key && userBySurface.has(key)) {
            const uc = userBySurface.get(key);
            return {
              ...c,
              baseForm: c.baseForm || uc.baseForm,
              meaningEn: c.meaningEn || uc.meaningEn,
              source: 'user',
            };
          }
          return c;
        });
        for (const [key, uc] of userBySurface.entries()) {
          if (!seen.has(key)) {
            seen.add(key);
            merged.push(uc);
          }
        }
      }
      this._chunkCache.set(cueId, {
        source: data.source || 'ai',
        chunks: merged,
      });
      changed = true;
    }
    if (changed) {
      this._chunkRevision += 1;
    }
  }

  _sleepForChunkPipeline(ms, seq) {
    if (ms <= 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const started = Date.now();
      const step = () => {
        if (seq !== this._chunkPipelineSeq || !this.settings.get().chunkEnabled || !this.isEnabled()) {
          resolve(false);
          return;
        }
        const remaining = ms - (Date.now() - started);
        if (remaining <= 0) {
          resolve(true);
          return;
        }
        setTimeout(step, Math.min(250, remaining));
      };
      setTimeout(step, Math.min(250, ms));
    });
  }

  _promoteWordLookupToChunkCache(cue, { word, baseForm, meaningEn, isInsideChunk = false } = {}) {
    if (isInsideChunk || !cue || !cue.id || !cue.text || !meaningEn) {
      return false;
    }
    const existingEntry = this._chunkCache.get(cue.id);
    const allowLocalFallback = this.settings.get().chunkApi?.autoPreprocess !== false;
    const baseChunks =
      existingEntry && Array.isArray(existingEntry.chunks)
        ? existingEntry.chunks
        : allowLocalFallback
          ? extractFallbackChunksForText(cue.text)
          : [];

    const res = promoteWordLookupToCueChunks(cue.text, baseChunks, {
      word,
      baseForm,
      meaningEn,
      chunkFilter: this.settings.get().chunkFilter,
    });
    if (!res.promoted) {
      return false;
    }

    this._chunkCache.set(cue.id, {
      source: existingEntry?.source || 'ai',
      chunks: res.chunks,
    });
    this._chunkRevision += 1;

    // Persist immediately into the per-episode model-agnostic chunk cache so the underline survives reloads
    const primary = this.adapter.getState().primary;
    const trackKey = getStableChunkTrackKey(primary?.track);
    saveEpisodeChunkCache(location.pathname, trackKey, this._chunkCache);
    this._pushStateToSidePanel();
    return true;
  }

  _removeChunkFromCue({ cue, chunk } = {}) {
    if (!cue || !cue.id || !chunk) return false;
    const existingEntry = this._chunkCache.get(cue.id);
    const allowLocalFallback = this.settings.get().chunkApi?.autoPreprocess !== false;
    const baseChunks =
      existingEntry && Array.isArray(existingEntry.chunks)
        ? existingEntry.chunks
        : allowLocalFallback
          ? extractFallbackChunksForText(cue.text || '')
          : [];

    const res = removeChunkFromCueChunks(baseChunks, {
      surface: chunk.surface,
      baseForm: chunk.baseForm,
    });
    if (!res.removed) return false;

    this._chunkCache.set(cue.id, {
      source: 'ai',
      chunks: res.chunks,
    });
    this._chunkRevision += 1;

    const primary = this.adapter.getState().primary;
    const trackKey = getStableChunkTrackKey(primary?.track);
    saveEpisodeChunkCache(location.pathname, trackKey, this._chunkCache);
    this._pushStateToSidePanel();
    return true;
  }

  _clearChunkCacheItem({ cue, word = '', chunk = null } = {}) {
    if (!cue || !cue.id) return false;
    let clearedAnything = false;

    if (chunk && (chunk.surface || chunk.baseForm)) {
      if (this._removeChunkFromCue({ cue, chunk })) {
        clearedAnything = true;
      }
    }

    const wordsToClear = new Set();
    const collectWords = (str) => {
      const normFull = normalizeTokenWord(str);
      if (normFull) wordsToClear.add(normFull);
      for (const piece of String(str || '').split(/[^A-Za-z0-9'’-]+/)) {
        const n = normalizeTokenWord(piece);
        if (n) wordsToClear.add(n);
      }
    };
    collectWords(word);
    if (chunk) {
      collectWords(chunk.surface);
      collectWords(chunk.baseForm);
    }

    for (const norm of wordsToClear) {
      const exactKey = `${cue.id}|${norm}`;
      const wildKey = `*|${norm}`;
      if (this._wordMeaningCache.delete(exactKey)) clearedAnything = true;
      if (this._wordMeaningCache.delete(wildKey)) clearedAnything = true;
      if (this._wordLookupFailedUntil.delete(exactKey)) clearedAnything = true;
    }

    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(
        t(
          'toastChunkItemCacheCleared',
          null,
          'Cleared chunk cache · Hold Alt(Option)+Hover to re-analyze'
        )
      );
    }
    return true;
  }

  async _lookupSingleWordMeaning({ word, cue, isInsideChunk = false }) {
    const cleanWord = String(word || '').trim();
    const norm = normalizeTokenWord(cleanWord);
    if (!norm) return { ok: false };

    const exactKey = `${cue?.id || ''}|${norm}`;
    const existing =
      this._wordMeaningCache.get(exactKey) || this._wordMeaningCache.get(`*|${norm}`);
    if (existing) {
      if (!this._wordMeaningCache.has(exactKey)) {
        this._wordMeaningCache.set(exactKey, existing);
      }
      const promoted = this._promoteWordLookupToChunkCache(cue, {
        word: cleanWord,
        baseForm: existing.baseForm,
        meaningEn: existing.meaningEn,
        isInsideChunk,
      });
      return { ok: true, ...existing, promoted };
    }

    const pending = this._wordMeaningInFlight.get(exactKey);
    if (pending) return pending;

    if (
      this._chunkAuthFailed ||
      this._chunkQuotaStopped ||
      Date.now() < this._chunkServerCooldownUntil
    ) {
      return { ok: false };
    }
    const failedUntil = this._wordLookupFailedUntil.get(exactKey) || 0;
    if (Date.now() < failedUntil) {
      return { ok: false };
    }
    const primaryState = this.adapter.getState().primary;
    if (!isEnglishSubtitleTrack(primaryState?.track, primaryState?.cues)) {
      return { ok: false };
    }

    const promise = (async () => {
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
          return { ok: false };
        }
        const res = await chrome.runtime.sendMessage({
          type: 'DLP_CHUNK_LOOKUP_WORD',
          word: cleanWord,
          sentence: cue?.text || '',
        });
        if (res && res.ok && res.meaningEn) {
          this._wordLookupFailedUntil.delete(exactKey);
          const entry = {
            baseForm: res.baseForm || cleanWord,
            meaningEn: res.meaningEn,
          };
          this._wordMeaningCache.set(exactKey, entry);
          this._wordMeaningCache.set(`*|${norm}`, entry);
          const promoted = this._promoteWordLookupToChunkCache(cue, {
            word: cleanWord,
            baseForm: entry.baseForm,
            meaningEn: entry.meaningEn,
            isInsideChunk,
          });
          return { ok: true, ...entry, promoted };
        }
        if (res && (res.status === 401 || res.status === 403)) {
          this._chunkAuthFailed = true;
        } else if (res && res.status === 429) {
          this._chunkConsecutive429 += 1;
          if (this._chunkConsecutive429 >= 2) this._chunkQuotaStopped = true;
        }
        if (!res || !res.aborted) {
          this._wordLookupFailedUntil.set(exactKey, Date.now() + WORD_LOOKUP_FAIL_COOLDOWN_MS);
        }
        return { ok: false };
      } catch {
        this._wordLookupFailedUntil.set(exactKey, Date.now() + WORD_LOOKUP_FAIL_COOLDOWN_MS);
        return { ok: false };
      } finally {
        this._wordMeaningInFlight.delete(exactKey);
      }
    })();

    this._wordMeaningInFlight.set(exactKey, promise);
    return promise;
  }

  async _requestChunkBatchFromSw(batchCues) {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        return { ok: false, error: 'runtime unavailable' };
      }
      return await chrome.runtime.sendMessage({
        type: 'DLP_CHUNK_ANALYZE_BATCH',
        cues: batchCues,
      });
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  _maybeStartChunkPreprocessing({ force = false, forceGenerate = false, currentIdx = null } = {}) {
    const s = this.settings.get();
    if (!this.isPlaybackActive() || !this.isEnabled() || !s.chunkEnabled) return;
    const autoPreprocess = s.chunkApi?.autoPreprocess !== false;
    if (!force && document.hidden) return;
    if (this._chunkWindowInFlight && !force) return;

    const state = this.adapter.getState();
    const primary = state.primary;
    const cues = primary?.cues || [];
    if (!primary?.track) return;
    if (!isEnglishSubtitleTrack(primary.track, cues)) return;

    const trackKey = getStableChunkTrackKey(primary.track);
    const trackIdentity = `${state.generation}:${trackKey}`;
    if (this._chunkTrackSignature && this._chunkTrackSignature !== trackIdentity) {
      this._chunkCache.clear();
      this._chunkRevision += 1;
      this._lastPushedChunkCueSig = '';
      this._wordLookupFailedUntil.clear();
      this._chunkHydratedKey = '';
      this._chunkHydratedCount = 0;
      this._chunkAuthFailed = false;
      this._chunkQuotaStopped = false;
      this._chunkConsecutive429 = 0;
      this._chunkConsecutive5xx = 0;
      this._chunkServerCooldownUntil = 0;
      this._lastChunkDelayNoticeAt = 0;
      this._setChunkNotice(null);
    }
    this._chunkTrackSignature = trackIdentity;

    const hydrateKey = `${location.pathname}|${trackKey}`;
    const hasPendingForceGenerate = this._pendingForceGenerateKey === hydrateKey;
    const effectiveForceGenerate = forceGenerate || hasPendingForceGenerate;
    const effectiveAutoGenerate =
      !this._chunkReadOnlyKeys.has(hydrateKey) &&
      (autoPreprocess || this._chunkContinueKeys.has(hydrateKey));

    // Hydrate local cache early, then wait until subtitles are fully ready before showing the rewatch prompt
    // or starting any new API generation.
    const needsInitialHydration = this._chunkHydratedKey !== hydrateKey;
    const readyForPrompt = cues.length > 0 && primary.status === 'ready';
    const needsRewatchPrompt =
      !needsInitialHydration &&
      readyForPrompt &&
      this._chunkHydratedCount > 0 &&
      !effectiveForceGenerate &&
      s.chunkApi?.promptOnCachedEpisode !== false &&
      !this._chunkPromptedKeys.has(hydrateKey) &&
      this._chunkPromptActiveKey !== hydrateKey &&
      Boolean(this.ui && typeof this.ui.showChunkCachePrompt === 'function');

    if (!needsInitialHydration && !needsRewatchPrompt) {
      if (!force && this.clock.isSeeking()) return;
      if (cues.length === 0) return;
      if (!force && !effectiveForceGenerate && primary.status === 'loading') return;
      if (!effectiveAutoGenerate && !effectiveForceGenerate) return;
    }

    const idx =
      typeof currentIdx === 'number' && currentIdx >= 0
        ? currentIdx
        : Math.max(0, cueIndexAt(cues, this.clock.getTime()));

    this._runSlidingWindowChunkFetch(cues, idx, trackKey, {
      forceImmediate: force || hasPendingForceGenerate,
      forceGenerate: effectiveForceGenerate,
    });
  }

  async _runSlidingWindowChunkFetch(
    cues,
    currentIdx,
    trackKey = 'primary',
    { forceImmediate = false, forceGenerate = false } = {}
  ) {
    if (this._chunkWindowInFlight && !forceImmediate) return;

    const seq = forceImmediate ? ++this._chunkPipelineSeq : this._chunkPipelineSeq || ++this._chunkPipelineSeq;
    this._chunkWindowInFlight = true;

    const pathname = location.pathname;
    const s = this.settings.get();
    const apiKey = String(s.chunkApi?.apiKey || '').trim();
    const model = String(s.chunkApi?.model || 'gemini-3.5-flash-lite');
    const autoPreprocess = s.chunkApi?.autoPreprocess !== false;

    try {
      // 1) ALWAYS hydrate from persistent per-episode model-agnostic LRU cache (even while cues are loading,
      //    autoPreprocess is OFF, or no API key)
      const hydrateKey = `${pathname}|${trackKey}`;
      if (this._chunkHydratedKey !== hydrateKey) {
        const persisted = await loadEpisodeChunkCache(pathname, trackKey);
        if (seq !== this._chunkPipelineSeq || !this.settings.get().chunkEnabled || !this.isEnabled()) {
          return;
        }
        this._chunkHydratedKey = hydrateKey;
        this._chunkHydratedCount = persisted.size;
        if (persisted.size > 0) {
          let hydratedAny = false;
          for (const [cueId, data] of persisted.entries()) {
            if (!this._chunkCache.has(cueId) || this._chunkCache.get(cueId)?.source !== 'ai') {
              this._chunkCache.set(cueId, data);
              hydratedAny = true;
            }
          }
          if (hydratedAny) {
            this._chunkRevision += 1;
          }
          const latestCues = this.adapter.getState().primary?.cues || cues;
          const migrated = reconcileShiftedChunkCache(latestCues, this._chunkCache);
          if (migrated > 0) {
            this._chunkRevision += 1;
            saveEpisodeChunkCache(pathname, trackKey, this._chunkCache);
          }
          if (this.ui && typeof this.ui.refreshChunks === 'function') {
            this.ui.refreshChunks();
          }
          this._pushStateToSidePanel();
        }
      }

      // 1.5) Option A Rewatch Confirmation: wait until subtitles are ready + brief 400ms settle delay
      let justResolvedPrompt = false;
      const prePromptPrimary = this.adapter.getState().primary;
      const prePromptCues = prePromptPrimary?.cues || cues;
      if (
        this._chunkHydratedCount > 0 &&
        !forceGenerate &&
        prePromptPrimary?.status === 'ready' &&
        prePromptCues.length > 0 &&
        s.chunkApi?.promptOnCachedEpisode !== false &&
        !this._chunkPromptedKeys.has(hydrateKey) &&
        this._chunkPromptActiveKey !== hydrateKey &&
        this.ui &&
        typeof this.ui.showChunkCachePrompt === 'function'
      ) {
        const settled = await this._sleepForChunkPipeline(CHUNK_PROMPT_SETTLE_MS, seq);
        if (!settled || this._chunkPromptedKeys.has(hydrateKey) || this._chunkPromptActiveKey === hydrateKey) {
          return;
        }
        const settledPrimary = this.adapter.getState().primary;
        const settledCues = settledPrimary?.cues || prePromptCues;
        const statsForPrompt = computeChunkSourceStats(settledCues, this._chunkCache);
        const promptCachedCount = statsForPrompt.aiCount || this._chunkHydratedCount;
        const promptTotalCount = settledCues.length || promptCachedCount;

        this._chunkPromptActiveKey = hydrateKey;
        let shouldResumeAfterPrompt = !this.clock.isPaused();
        if (shouldResumeAfterPrompt) {
          this.clock.pause();
        }
        // Keep Disney+ startup autoplay paused (even across <video> element swaps) while waiting for user choice
        const onAutoPlayWhilePrompt = (ev) => {
          if (this._chunkPromptActiveKey !== hydrateKey) return;
          const target = ev && ev.target;
          if (target && target.tagName === 'VIDEO') {
            shouldResumeAfterPrompt = true;
            this.clock.pause();
          }
        };
        document.addEventListener('play', onAutoPlayWhilePrompt, true);

        let choice;
        try {
          choice = await this.ui.showChunkCachePrompt({
            cachedCount: promptCachedCount,
            totalCount: promptTotalCount,
          });
        } finally {
          document.removeEventListener('play', onAutoPlayWhilePrompt, true);
          if (this._chunkPromptActiveKey === hydrateKey) {
            this._chunkPromptActiveKey = '';
          }
        }

        const resumeAfterPromptSafely = () => {
          this._focusVideoPlayer();
          if (!shouldResumeAfterPrompt) return;
          this.clock.resume();
          // Guard against delayed Hive pause snapshot landing right after modal close
          setTimeout(() => {
            if (
              seq === this._chunkPipelineSeq &&
              !this._chunkPromptActiveKey &&
              this.clock.isPaused()
            ) {
              this.clock.resume();
            }
          }, 220);
        };

        // Only mark episode as prompted once the user explicitly chooses (not if externally dismissed during load)
        if (
          choice?.action === 'continue' ||
          choice?.action === 'cacheOnly' ||
          choice?.action === 'reanalyze'
        ) {
          this._chunkPromptedKeys.add(hydrateKey);
          justResolvedPrompt = true;
        }

        if (choice?.dontAskAgain) {
          this.settings.updateChunkApi({ promptOnCachedEpisode: false });
        }
        if (seq !== this._chunkPipelineSeq || !this.settings.get().chunkEnabled || !this.isEnabled()) {
          if (choice?.action === 'continue' || choice?.action === 'cacheOnly') {
            resumeAfterPromptSafely();
          }
          return;
        }
        if (choice?.action === 'reanalyze') {
          this._chunkReadOnlyKeys.delete(hydrateKey);
          this._chunkContinueKeys.add(hydrateKey);
          await clearEpisodeChunkCache(pathname, trackKey);
          this._chunkCache.clear();
          this._chunkRevision += 1;
          this._chunkAuthFailed = false;
          this._chunkQuotaStopped = false;
          this._chunkConsecutive429 = 0;
          this._chunkConsecutive5xx = 0;
          this._chunkServerCooldownUntil = 0;
          if (this.ui && typeof this.ui.refreshChunks === 'function') {
            this.ui.refreshChunks({ force: true });
          }
          this._pushStateToSidePanel();
          resumeAfterPromptSafely();
          forceGenerate = true;
          forceImmediate = true;
        } else if (choice?.action === 'continue') {
          this._chunkReadOnlyKeys.delete(hydrateKey);
          this._chunkContinueKeys.add(hydrateKey);
          resumeAfterPromptSafely();
          forceGenerate = true;
        } else if (choice?.action === 'cacheOnly') {
          this._chunkContinueKeys.delete(hydrateKey);
          this._chunkReadOnlyKeys.add(hydrateKey);
          resumeAfterPromptSafely();
          return;
        }
      }

      // Read-only cache mode: stop here after hydration — do NOT generate any new AI or local chunks
      const allowGeneration =
        !this._chunkReadOnlyKeys.has(hydrateKey) &&
        (autoPreprocess || this._chunkContinueKeys.has(hydrateKey) || forceGenerate);
      if (!allowGeneration) {
        return;
      }

      // Refresh cues from adapter (segments may have finished downloading while prompt was open)
      const latestPrimary = this.adapter.getState().primary;
      const activeCues = latestPrimary?.cues && latestPrimary.cues.length > 0 ? latestPrimary.cues : cues;
      if (
        (!forceImmediate && this.clock.isSeeking()) ||
        activeCues.length === 0 ||
        (!forceImmediate && latestPrimary?.status === 'loading')
      ) {
        if (forceGenerate) {
          this._pendingForceGenerateKey = hydrateKey;
        }
        return;
      }
      if (this._pendingForceGenerateKey === hydrateKey) {
        this._pendingForceGenerateKey = '';
      }

      const activeIdx = Math.max(0, cueIndexAt(activeCues, this.clock.getTime()));

      // 2) Plan ONLY the 2~3 min sliding window around current playback position (~60 cues)
      const plan = planSlidingWindowBatch(activeCues, activeIdx, {
        backCues: CHUNK_WINDOW_BACK_CUES,
        aheadCues: CHUNK_WINDOW_AHEAD_CUES,
        priorityRadius: 5,
        refillAheadCues: CHUNK_WINDOW_REFILL_AHEAD,
        maxBatchSize: CHUNK_WINDOW_BACK_CUES + CHUNK_WINDOW_AHEAD_CUES,
        cachedCueIds: this._chunkCache,
        forceImmediate,
      });

      if (!plan.needsFetch) {
        return;
      }

      // 3) No API key, circuit breaker, or 5xx server cooldown active -> hydrate with local fallback dict instantly
      const serverInCooldown = Date.now() < this._chunkServerCooldownUntil;
      if (!apiKey || this._chunkAuthFailed || this._chunkQuotaStopped || serverInCooldown) {
        const allPending = [...plan.priorityBatch, ...plan.windowBatch];
        this._mergeChunkResults(buildFallbackChunkMap(allPending));
        if (!apiKey && !this._chunkNotice && !this._chunkApiKeyNoticeShown) {
          this._chunkApiKeyNoticeShown = true;
          this._setChunkNotice({
            id: `chunk-nokey-${seq}`,
            level: 'warn',
            message: t('chunkNoticeNoKey', null, 'Chunk API key not set · Using built-in dictionary'),
            transient: true,
            autoDismissMs: CHUNK_NOTICE_AUTO_DISMISS_MS,
          });
        }
        this._chunkProgress = {
          status: 'done',
          done: allPending.length,
          total: allPending.length,
          runId: seq,
          notice: this._chunkNotice,
        };
        if (this.ui && typeof this.ui.refreshChunks === 'function') {
          this.ui.refreshChunks();
        }
        this._pushStateToSidePanel();
        return;
      }

      const runId = ++this._chunkProgress.runId || seq;
      const total = plan.totalPending;
      let doneCount = 0;

      // 4) Urgent Priority Batch (only when current cue itself is uncached, e.g. cold start or fresh seek)
      // Do NOT re-pause right after the user explicitly dismissed the rewatch prompt modal!
      if (plan.priorityBatch.length > 0) {
        const wasPlaying = !justResolvedPrompt && !this.clock.isPaused();
        let resumedByGuard = false;
        let guardTimer = null;

        if (wasPlaying) {
          this.clock.pause();
          guardTimer = setTimeout(() => {
            guardTimer = null;
            resumedByGuard = true;
            if (this._chunkPipelineSeq === seq && this.clock.isPaused()) {
              this.clock.resume();
            }
          }, CHUNK_PRIORITY_TIMEOUT_MS);
        }

        this._chunkProgress = {
          status: 'priority',
          done: 0,
          total,
          runId,
          notice: this._chunkNotice,
        };
        this._pushStateToSidePanel();

        this._chunkLastApiStartedAt = Date.now();
        const priorityRes = await this._requestChunkBatchFromSw(plan.priorityBatch);

        if (guardTimer) {
          clearTimeout(guardTimer);
          guardTimer = null;
        }

        if (seq !== this._chunkPipelineSeq || !this.settings.get().chunkEnabled || !this.isEnabled()) {
          if (wasPlaying && !resumedByGuard && this.clock.isPaused()) {
            this.clock.resume();
          }
          return;
        }
        if (priorityRes && priorityRes.aborted) {
          if (wasPlaying && !resumedByGuard && this.clock.isPaused()) {
            this.clock.resume();
          }
          return;
        }

        this._handleChunkBatchResponse(priorityRes, plan.priorityBatch, {
          pathname,
          trackKey,
          model,
          seq,
        });

        doneCount += plan.priorityBatch.length;
        if (this.ui && typeof this.ui.refreshChunks === 'function') {
          this.ui.refreshChunks();
        }

        if (wasPlaying && !resumedByGuard && this.clock.isPaused()) {
          this.clock.resume();
        }
      }

      // 5) Single Quiet Lookahead Window Batch (~2.5~3 min ahead)
      if (plan.windowBatch.length > 0) {
        if (seq !== this._chunkPipelineSeq || !this.settings.get().chunkEnabled || !this.isEnabled()) {
          return;
        }

        if (
          this._chunkAuthFailed ||
          this._chunkQuotaStopped ||
          Date.now() < this._chunkServerCooldownUntil
        ) {
          this._mergeChunkResults(buildFallbackChunkMap(plan.windowBatch));
        } else {
          this._chunkProgress = {
            status: 'background',
            done: doneCount,
            total,
            runId,
            notice: this._chunkNotice,
          };
          this._pushStateToSidePanel();

          if (this._chunkLastApiStartedAt > 0) {
            const waitMs = Math.max(
              0,
              CHUNK_MIN_BATCH_INTERVAL_MS - (Date.now() - this._chunkLastApiStartedAt)
            );
            if (waitMs > 0) {
              const alive = await this._sleepForChunkPipeline(waitMs, seq);
              if (!alive) return;
            }
          }

          this._chunkLastApiStartedAt = Date.now();
          const winRes = await this._requestChunkBatchFromSw(plan.windowBatch);
          if (seq !== this._chunkPipelineSeq || !this.settings.get().chunkEnabled || !this.isEnabled()) {
            return;
          }
          if (winRes && winRes.aborted) {
            return;
          }

          this._handleChunkBatchResponse(winRes, plan.windowBatch, {
            pathname,
            trackKey,
            model,
            seq,
          });
        }

        doneCount += plan.windowBatch.length;
      }

      if (seq !== this._chunkPipelineSeq) return;
      this._chunkProgress = {
        status: 'done',
        done: doneCount,
        total,
        runId,
        notice: this._chunkNotice,
      };
      if (this.ui && typeof this.ui.refreshChunks === 'function') {
        this.ui.refreshChunks();
      }
      this._pushStateToSidePanel();
      log(`Chunk sliding window ready (+${doneCount} cues around #${currentIdx})`);
    } finally {
      if (seq === this._chunkPipelineSeq) {
        this._chunkWindowInFlight = false;
      }
    }
  }

  _handleChunkBatchResponse(res, batch, { pathname, trackKey, model, seq }) {
    if (res && res.aborted) {
      return;
    }
    if (res && res.ok && res.chunksByCueId) {
      this._chunkConsecutive429 = 0;
      this._chunkConsecutive5xx = 0;
      this._chunkServerCooldownUntil = 0;
      if (this._chunkNotice && this._chunkNotice.transient) {
        this._setChunkNotice(null);
      }
      this._mergeChunkResults(res.chunksByCueId);
      saveEpisodeChunkCache(pathname, trackKey, this._chunkCache);
      return;
    }

    if (res?.status === 401 || res?.status === 403) {
      this._chunkAuthFailed = true;
      this._setChunkNotice({
        id: `chunk-auth-${seq}`,
        level: 'error',
        message: t('chunkNoticeAuthFail', null, 'Chunk API key invalid · Switched to built-in dictionary'),
      });
    } else if (res?.status === 429 || res?.rateLimited) {
      this._chunkConsecutive429 += 1;
      if (this._chunkConsecutive429 >= 2) {
        this._chunkQuotaStopped = true;
        this._setChunkNotice({
          id: `chunk-429-stop-${seq}-${Date.now()}`,
          level: 'warn',
          message: t('chunkNotice429Stop', null, 'Chunk API quota reached (429) · Using built-in dictionary'),
          transient: true,
          autoDismissMs: 5500,
        });
      } else {
        this._setChunkNotice({
          id: `chunk-429-${seq}-${Date.now()}`,
          level: 'warn',
          message: t('chunkNotice429', null, 'Chunk API rate limit (429) · Supplemented with local dict'),
          transient: true,
          autoDismissMs: 5000,
        });
      }
    } else {
      if ((Number(res?.status) || 0) >= 500 || res?.serverOverloaded) {
        this._chunkConsecutive5xx += 1;
        if (this._chunkConsecutive5xx >= 2) {
          this._chunkServerCooldownUntil = Date.now() + CHUNK_SERVER_COOLDOWN_MS;
          this._chunkConsecutive5xx = 0;
        }
      }
      const now = Date.now();
      if (now - this._lastChunkDelayNoticeAt >= CHUNK_DELAY_NOTICE_COOLDOWN_MS) {
        this._lastChunkDelayNoticeAt = now;
        this._setChunkNotice({
          id: `chunk-fb-${seq}-${now}`,
          level: 'warn',
          message: t('chunkNoticeDelay', null, 'Chunk API delayed · Supplemented with local dict'),
          transient: true,
          autoDismissMs: CHUNK_NOTICE_AUTO_DISMISS_MS,
        });
      }
    }
    this._mergeChunkResults(buildFallbackChunkMap(batch));
  }

  /**
   * Play a bookmarked cue (or contiguous chain of bookmarked cues) once regardless of
   * whether the video was paused or playing, then automatically pause at clip end.
   */
  async playBookmarkClip(clip) {
    if (!clip || !Number.isFinite(clip.start) || !Number.isFinite(clip.end)) return;
    const token = ++this._clipPlaySeq;
    const tracker = createBookmarkClipTracker(clip, token, Date.now());
    if (!tracker) return;
    this._activeClipStop = tracker;
    this._lastFinishedBookmarkClip = null;
    this._rhythmRepeatCue = null;
    this._rhythmRepeatLanded = false;
    this._setSeekAnchor({
      id: clip.id || clip.cueId || null,
      start: clip.start,
      end: clip.end,
    });

    const res = await this.clock.seek(clip.start, {
      cueId: clip.cueId || null,
      resume: true,
    });

    if (!this._activeClipStop || this._activeClipStop.token !== token) return;
    if (res.status === 'cancelled' || res.status === 'superseded' || res.status === 'failed') {
      this._activeClipStop = null;
      return;
    }

    // Ensure playback actually starts even if player remained paused after seek
    if (this.clock.isPaused()) {
      this.clock.resume();
    }

    if (this._activeClipStop && this._activeClipStop.token === token) {
      this._activeClipStop.armed = true;
      this._activeClipStop.armedAt = Date.now();
    }
    log(
      `Bookmark clip play ${clip.start.toFixed(2)}s -> ${clip.end.toFixed(2)}s (${clip.cueCount || 1} cue(s), ${res.status})`
    );
  }

  async handleSeekAction(direction) {
    const primaryCues = this.adapter.getState().primary.cues;
    if (!primaryCues || primaryCues.length === 0) {
      log(`Hotkey [${direction}] ignored: no primary cues loaded yet`);
      return;
    }

    const now = Date.now();
    const time = this.clock.getTime();
    const activeAnchor = this._resolveActiveSeekAnchor(primaryCues, time, now);

    // When Bookmark Filter is ON, navigate strictly within bookmarked cues (playing each clip once & pausing)
    if (this._bookmarkFilterActive) {
      const bookmarkClips = buildBookmarkClips(primaryCues, this._starredKeys);
      if (bookmarkClips.length === 0) {
        if (this.ui && typeof this.ui.showToast === 'function') {
          this.ui.showToast(t('toastBookmarkNoTarget', null, 'No bookmarked subtitles to jump to'));
        }
        return;
      }
      const clip = resolveBookmarkSeekTarget(bookmarkClips, {
        time,
        activeAnchor,
        finishedClip: this._lastFinishedBookmarkClip,
        direction,
      });
      if (!clip) return;
      await this.playBookmarkClip(clip);
      return;
    }

    const finishedSubtitleReplay = this._lastFinishedSubtitleReplay;
    const effectiveAnchor = activeAnchor || (finishedSubtitleReplay ? finishedSubtitleReplay.id : null);
    const resumedFromAutoPause = Boolean(finishedSubtitleReplay);

    this._cancelBookmarkClipPlayback();
    if (this.ui && typeof this.ui.dismissChunkHover === 'function') {
      this.ui.dismissChunkHover({ resume: false });
    }

    const cue = targetCue(primaryCues, time, effectiveAnchor, direction);
    if (!cue) return;

    // '/' (repeat): play target cue once from its start and auto-pause at cue end
    if (direction === 'repeat') {
      await this.playSubtitleCueOnce(cue);
      return;
    }

    this._setSeekAnchor(cue, now);
    if (direction === 'previous' || direction === 'next') {
      this._rhythmRepeatCue = { id: cue.id, start: cue.start, end: cue.end };
      this._rhythmRepeatSetAt = now;
      this._rhythmRepeatLanded = false;
    } else {
      this._rhythmRepeatCue = null;
      this._rhythmRepeatLanded = false;
    }

    const seekOptions = { cueId: cue.id };
    if (resumedFromAutoPause) {
      seekOptions.resume = true;
    }
    const targetTime = this._resolveSeekTimeForCue(cue, {
      resume: typeof seekOptions.resume === 'boolean' ? seekOptions.resume : null,
    });
    const res = await this.clock.seek(targetTime, seekOptions);
    log(
      `Hotkey [${direction}] ${time.toFixed(2)}s -> ${targetTime.toFixed(2)}s (${res.status}, landed=${Number(res.landedTime ?? 0).toFixed(2)}s)`,
      cue.text.slice(0, 40)
    );
  }
}

const app = new DisneyLanguagePlayerApp();
app.init();
