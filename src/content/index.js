// Main ISOLATED-world orchestrator wiring settings, subtitle adapter,
// content clock, hotkeys, in-page Shadow DOM overlay, and Chrome Side Panel messaging.

import { cueIndexAt } from '../core/subtitles.js';
import { targetCue } from '../core/playback.js';
import { ContentClock } from '../disney/clock.js';
import { DisneySubtitleAdapter } from '../disney/adapter.js';
import { SettingsStore, formatKeyCode } from '../storage/settings.js';
import { loadEpisodeAiSync, removeEpisodeAiSync, saveEpisodeAiSync } from '../storage/ai-sync-cache.js';
import {
  BOOKMARKS_STORAGE_KEY,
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

function isPlaybackRoute() {
  return PLAYBACK_PATH_RE.test(location.pathname);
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
    this._anchoredCueId = null;
    this._anchorExpiry = 0;
    this._clipPlaySeq = 0;
    this._activeClipStop = null;
    this._lastFinishedBookmarkClip = null;
    this._bookmarkFilterActive = false;
    this._starredKeys = new Set();
    this._lastPushedPrimaryIndex = -2;
    this._lastPushedPaused = null;
    this._lastPushedTimeAt = 0;
    this._lastHydratedGeneration = -1;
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
    this._lastEnabled = this.isEnabled();
    this.adapter.setNativeSuppression(this._lastEnabled);
    this.adapter.setAiSyncEnabled(Boolean(this.settings.get().aiSync?.enabled));
    this._syncPreferencesToAdapter();

    this.clock.start();
    this.adapter.start();
    this.hotkeys.attach(window);
    this._bindSidePanelMessages();

    // Clear rapid-step anchor and any active bookmark clip auto-pause when user manually seeks
    // (Ignore delayed timeline landings or minor pause snaps inside the active/finished clip's window)
    this.clock.onUserSeek((info) => {
      this._anchoredCueId = null;
      this._anchorExpiry = 0;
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
      }
    });

    this.settings.subscribe((nextSettings) => {
      const nextEnabled = nextSettings.enabled !== false;
      if (nextEnabled !== this._lastEnabled) {
        this._lastEnabled = nextEnabled;
        this.adapter.setNativeSuppression(nextEnabled);
        if (this.ui && this.isPlaybackActive() && typeof this.ui.showToast === 'function') {
          this.ui.showToast(nextEnabled ? 'Language Player ON' : 'Language Player OFF');
        }
        log(`Extension toggled ${nextEnabled ? 'ON' : 'OFF'}`);
      }
      this.adapter.setAiSyncEnabled(Boolean(nextSettings.aiSync?.enabled));
      this._syncPreferencesToAdapter();
      this._syncUi();
      this._pushStateToSidePanel();
    });

    this.adapter.subscribe((state) => {
      this._anchoredCueId = null;
      // If adapter reset for a new episode/generation, re-hydrate cached AI sync if available
      if (state.generation !== this._lastHydratedGeneration && isPlaybackRoute()) {
        this._lastHydratedGeneration = state.generation;
        this._cancelBookmarkClipPlayback();
        this._bookmarkFilterActive = false;
        this._loadBookmarksForCurrentRoute();
        this._restoreCachedAiSyncForCurrentRoute();
      }
      this._syncUi();
      this._pushStateToSidePanel();
    });

    this.clock.onVideoChange(() => {
      this._syncUi();
      this._pushStateToSidePanel();
    });

    await this._mountUiIfAvailable();
    await this._loadBookmarksForCurrentRoute();
    await this._restoreCachedAiSyncForCurrentRoute();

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
        this._pushStateToSidePanel();
      }
    });

    this._pushStateToSidePanel();
    log('My Disney+ Language Player initialized');
  }

  _buildSidePanelSnapshot() {
    const adapterState = this.adapter.getState();
    const currentTime = this.clock.getTime();
    const primaryCues = adapterState.primary.cues || [];
    const primaryIndex = cueIndexAt(primaryCues, currentTime);

    return {
      ok: true,
      pathname: location.pathname,
      playbackActive: this.isPlaybackActive(),
      paused: this.clock.isPaused(),
      currentTime,
      primaryIndex,
      dragSlot: this.ui ? this.ui.getDragMode() : null,
      bookmarkFilterActive: this._bookmarkFilterActive,
      adapterState,
    };
  }

  _pushStateToSidePanel() {
    safeRuntimeSend({
      type: 'DLP_STATE_UPDATE',
      ...this._buildSidePanelSnapshot(),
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

      if (message.type === 'DLP_SET_BOOKMARK_FILTER') {
        const next = Boolean(message.active);
        if (next !== this._bookmarkFilterActive) {
          this._bookmarkFilterActive = next;
          this._anchoredCueId = null;
          this._anchorExpiry = 0;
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
          const label = slot === 'primary' ? '주 자막' : '보조 자막';
          if (this.ui && typeof this.ui.showToast === 'function') {
            this.ui.showToast(`${label}이 가려져 있어 위치를 이동할 수 없습니다. 자막 가리기를 해제해 주세요`);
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
          this.ui.showToast(`AI 싱크 실패: ${message.error}`);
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
        const sStr = this._formatOffset(message.startOffset || 0);
        if (this.ui) {
          this.ui.showToast(`AI 자동 싱크 완료 · 저장됨 (${sStr})`);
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
              ? `단축키(${shortcut})로 사이드 패널을 열어주세요`
              : '크롬 사이드 패널 메뉴 또는 chrome://extensions/shortcuts 단축키로 패널을 열어주세요'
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
            ? '확장이 새로고침되었습니다. 페이지를 새로고침해 주세요'
            : '크롬 사이드 패널 메뉴 또는 확장 단축키로 패널을 열어주세요'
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

  _checkRoute() {
    if (location.pathname !== this._lastPathname) {
      this._lastPathname = location.pathname;
      this._anchoredCueId = null;
      this._anchorExpiry = 0;
      this._cancelBookmarkClipPlayback();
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
      this._pushStateToSidePanel();
    }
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

        this.ui.renderTime({
          currentTime,
          primaryCue: pIdx >= 0 ? primaryCues[pIdx] : null,
          secondaryCue: sIdx >= 0 ? secondaryCues[sIdx] : null,
          primaryIndex: pIdx,
        });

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
            this._anchoredCueId = null;
            this._anchorExpiry = 0;
            this._lastFinishedBookmarkClip = {
              id: tracker.clipId,
              start: tracker.start,
              end: tracker.end,
              startIndex: tracker.startIndex,
              endIndex: tracker.endIndex,
              finishedAt: nowMs,
              sawPaused: paused,
            };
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

  handleHotkeyAction(action) {
    if (action === 'previous' || action === 'repeat' || action === 'next') {
      this.handleSeekAction(action);
    } else if (action === 'toggleBookmark') {
      this.handleToggleCurrentBookmark();
    } else if (action === 'toggleBookmarkFilter') {
      this.handleToggleBookmarkFilter();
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
        this.ui.showToast('로드된 자막이 없어 북마크할 수 없습니다');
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
        this.ui.showToast('현재 재생 구간에 북마크할 자막이 없습니다');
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
        added ? `★ 북마크 추가: "${snippet}"` : `☆ 북마크 해제: "${snippet}"`
      );
    }
  }

  async handleToggleBookmarkFilter() {
    if (this._bookmarkFilterActive) {
      this._bookmarkFilterActive = false;
      this._anchoredCueId = null;
      this._anchorExpiry = 0;
      this._cancelBookmarkClipPlayback();
      this._pushStateToSidePanel();
      if (this.ui && typeof this.ui.showToast === 'function') {
        this.ui.showToast('북마크 필터 OFF (전체 자막 이동)');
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
          ? ` (${formatKeyCode(hk.code)} 키로 북마크 추가)`
          : '';
        this.ui.showToast(`저장된 북마크가 없습니다${hint}`);
      }
      return;
    }

    this._bookmarkFilterActive = true;
    this._anchoredCueId = null;
    this._anchorExpiry = 0;
    this._pushStateToSidePanel();
    if (this.ui && typeof this.ui.showToast === 'function') {
      const starredCount = primaryCues.reduce(
        (acc, c) => (this._starredKeys.has(cueBookmarkKey(c)) ? acc + 1 : acc),
        0
      );
      this.ui.showToast(`★ 북마크 필터 ON (${starredCount}개 · 북마크 구간 내 이동)`);
    }
  }

  async handleToggleSubtitleHide(slot) {
    const current = Boolean(this.settings.get()[slot]?.hidden);
    const next = !current;
    await this.settings.updateTrack(slot, { hidden: next });
    const label = slot === 'primary' ? '주 자막' : '보조 자막';
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(`${label} 가리기 ${next ? 'ON' : 'OFF'}`);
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
          ? ` (${formatKeyCode(hk.code)} 키로 가리기 해제)`
          : '. 자막 가리기를 해제해 주세요';
        this.ui.showToast(`자막이 가려져 있어 위치를 이동할 수 없습니다${hint}`);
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
      const dir = deltaPct > 0 ? '위로' : '아래로';
      let msg;
      if (nextPrimary !== null && nextSecondary !== null) {
        msg = `자막 위치 ${dir} (주 ${nextPrimary}% · 보조 ${nextSecondary}%)`;
      } else if (nextPrimary !== null) {
        msg = `주 자막 위치 ${dir} (하단 ${nextPrimary}%)`;
      } else {
        msg = `보조 자막 위치 ${dir} (하단 ${nextSecondary}%)`;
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
      this.ui.showToast(`자막 싱크 ${stepStr} (누적 ${totalStr})`);
    }
  }

  syncToCue(cue) {
    const nowTime = this.clock.getTime();
    const next = this.adapter.syncCueToTime(cue, nowTime);
    const totalStr = this._formatOffset(next);
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast(`현재 위치로 자막 싱크 맞춤 (${totalStr})`);
    }
  }

  resetSync() {
    this.adapter.resetAllSync();
    removeEpisodeAiSync(location.pathname);
    if (this.ui && typeof this.ui.showToast === 'function') {
      this.ui.showToast('원본 자막 싱크로 초기화되었습니다');
    }
  }

  _cancelBookmarkClipPlayback() {
    this._clipPlaySeq += 1;
    this._activeClipStop = null;
    this._lastFinishedBookmarkClip = null;
  }

  async seekToCue(cue) {
    if (!cue || !Number.isFinite(cue.start)) return;
    this._cancelBookmarkClipPlayback();
    this._anchoredCueId = cue.id;
    this._anchorExpiry = Date.now() + 2500;
    const res = await this.clock.seek(cue.start, { cueId: cue.id });
    log(`Seek cue -> ${cue.start.toFixed(2)}s (${res.status})`, cue.text.slice(0, 40));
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
    this._anchoredCueId = clip.id || clip.cueId || null;
    this._anchorExpiry = Date.now() + 2500;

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
    const activeAnchor = now <= this._anchorExpiry ? this._anchoredCueId : null;

    // When Bookmark Filter is ON, navigate strictly within bookmarked cues (playing each clip once & pausing)
    if (this._bookmarkFilterActive) {
      const bookmarkClips = buildBookmarkClips(primaryCues, this._starredKeys);
      if (bookmarkClips.length === 0) {
        if (this.ui && typeof this.ui.showToast === 'function') {
          this.ui.showToast('이동할 북마크 자막이 없습니다');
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

    this._cancelBookmarkClipPlayback();

    const cue = targetCue(primaryCues, time, activeAnchor, direction);
    if (!cue) return;

    this._anchoredCueId = cue.id;
    this._anchorExpiry = now + 2500;

    const res = await this.clock.seek(cue.start, { cueId: cue.id });
    log(
      `Hotkey [${direction}] ${time.toFixed(2)}s -> ${cue.start.toFixed(2)}s (${res.status}, landed=${Number(res.landedTime ?? 0).toFixed(2)}s)`,
      cue.text.slice(0, 40)
    );
  }
}

const app = new DisneyLanguagePlayerApp();
app.init();
