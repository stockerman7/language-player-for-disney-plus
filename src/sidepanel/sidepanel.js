// Chrome Side Panel controller: connects to the active Disney+ tab's content script
// and renders the [자막], [설정], and [단축키] tabs cleanly beside the video.

import { HOTKEY_ACTIONS, SettingsStore } from '../storage/settings.js';
import { NON_REPEATABLE_ACTIONS, REPEAT_THROTTLE_MS } from '../content/hotkeys.js';
import { extractEpisodeKey } from '../storage/ai-sync-cache.js';
import { clearAllChunkCache } from '../storage/chunk-cache.js';
import {
  BOOKMARKS_STORAGE_KEY,
  loadEpisodeBookmarks,
  saveEpisodeBookmarks,
} from '../storage/bookmarks.js';
import { DEFAULT_CAPTURE_DURATION_MS, recordAudioStreamClip } from '../core/audio-capture.js';
import { applyDocumentI18n, t } from '../core/i18n.js';
import { SubtitlesTab } from '../ui/tab-subtitles.js';
import { SettingsTab } from '../ui/tab-settings.js';
import { HotkeysTab } from '../ui/tab-hotkeys.js';
import { ApiTab } from '../ui/tab-api.js';
import { attachSidePanelPointerAutoBlur } from './focus-guard.js';

const EMPTY_ADAPTER_STATE = {
  generation: 0,
  tracks: [],
  manualSyncOffset: 0,
  aiSync: {
    enabled: false,
    active: false,
    status: 'idle',
    startOffset: 0,
    endOffset: 0,
    matchedCount: 0,
    model: '',
    message: '',
    error: '',
  },
  primary: {
    track: null,
    status: 'idle',
    alignmentSource: 'none',
    alignmentOffset: 0,
    cues: [],
    loadedSegments: 0,
    totalSegments: 0,
    error: null,
  },
  secondary: {
    track: null,
    status: 'idle',
    alignmentSource: 'none',
    alignmentOffset: 0,
    cues: [],
    loadedSegments: 0,
    totalSegments: 0,
    error: null,
  },
};

function isDisneyUrl(url) {
  return typeof url === 'string' && /^https:\/\/([^/]+\.)?disneyplus\.com\//i.test(url);
}

class SidePanelController {
  constructor() {
    this.settings = new SettingsStore();
    this.windowId = null;
    this.boundTabId = null;
    this.activeTabId = null;
    this.activeTabUrl = '';
    this.currentPathname = '';
    this.connected = false;
    this.playbackActive = false;
    this.paused = true;
    this.dragSlot = null;
    this.bookmarkFilterActive = false;
    this.chunkProgress = { status: 'idle', done: 0, total: 0 };
    this.chunkStats = null;
    this.chunkHighlights = {};
    this.chunkRevision = 0;
    this._chunkStatsMode = this._loadChunkStatsMode(); // 'ratio' | 'count'
    this.adapterState = EMPTY_ADAPTER_STATE;
    this.primaryIndex = -1;
    this.activeTabName = 'subtitles';

    this._port = null;
    this._closing = false;
    this._aiRunning = false;
    this._aiNeedsSessionPermission = false;
    this._sessionAudioStream = null;
    this._autoAttemptedEpisodes = new Set();
    this._starredEpisodeKey = '';
    this._starredKeys = new Set();
    this._bookmarksLoadSeq = 0;
    this._lastCurrentTime = 0;
    this._lastSelfHealAt = 0;
    this._retryTimers = [];
    this._healthTimer = null;

    this._bodyEl = document.getElementById('dlp-sp-body');
    this._brandDot = document.getElementById('dlp-brand-dot');
    this._enabledSwitch = document.getElementById('dlp-enabled-switch');
    this._enabledLabel = document.getElementById('dlp-enabled-label');
    this._chunkSwitch = document.getElementById('dlp-chunk-switch');
    this._chunkLabel = document.getElementById('dlp-chunk-label');
    this._aiSwitch = document.getElementById('dlp-ai-switch');
    this._aiLabel = document.getElementById('dlp-ai-label');
    this._connDot = document.getElementById('dlp-conn-dot');
    this._connText = document.getElementById('dlp-conn-text');
    this._chunkStatsBtn = document.getElementById('dlp-chunk-stats-btn');
    this._chunkStatAiEl = document.getElementById('dlp-chunk-stat-ai');
    this._chunkStatAiVal = document.getElementById('dlp-chunk-stat-ai-val');
    this._chunkStatLocalEl = document.getElementById('dlp-chunk-stat-local');
    this._chunkStatLocalVal = document.getElementById('dlp-chunk-stat-local-val');
    this._hiddenBadge = document.getElementById('dlp-hidden-badge');
    this._tabButtons = Array.from(document.querySelectorAll('.dlp-tab-btn'));

    applyDocumentI18n(document);

    if (this._chunkStatsBtn) {
      this._chunkStatsBtn.addEventListener('click', () => {
        this._chunkStatsMode = this._chunkStatsMode === 'ratio' ? 'count' : 'ratio';
        this._saveChunkStatsMode(this._chunkStatsMode);
        this._renderAll();
      });
    }

    this._isRecordingHotkey = false;
    this._lastPanelHotkeyCode = '';
    this._lastPanelHotkeyAt = 0;
    this._detachPointerAutoBlur = null;

    this._hotkeysProxy = {
      setRecording: (recording) => {
        this._isRecordingHotkey = Boolean(recording);
        this._sendToActiveTab({ type: 'DLP_SET_RECORDING', recording: Boolean(recording) });
      },
    };

    this.subtitlesTab = new SubtitlesTab({
      onSeekCue: (cue) => this._sendToActiveTab({ type: 'DLP_SEEK_CUE', cue }),
      onPlayBookmarkClip: (clip) => this._sendToActiveTab({ type: 'DLP_PLAY_BOOKMARK_CLIP', clip }),
      onSyncCue: (cue) => this._sendToActiveTab({ type: 'DLP_SYNC_CUE', cue }),
      onResetSync: () => this._sendToActiveTab({ type: 'DLP_RESET_SYNC' }),
      onRunAiSync: () => this._triggerAiAutoSync(),
      onToggleSecondaryInList: (show) => {
        this.settings.update({ showSecondaryInList: show });
      },
      onChangeListTextSize: (listTextSize) => {
        this.settings.update({ listTextSize });
      },
      onToggleStar: (bookmarkKey) => this._toggleCueBookmark(bookmarkKey),
      onClearAllStars: () => this._clearAllEpisodeBookmarks(),
      onToggleBookmarkFilter: (active) => {
        this.bookmarkFilterActive = Boolean(active);
        this._sendToActiveTab({ type: 'DLP_SET_BOOKMARK_FILTER', active: this.bookmarkFilterActive });
      },
    });

    this.settingsTab = new SettingsTab({
      onUpdateTrack: (slot, patch) => {
        this.settings.updateTrack(slot, patch);
      },
      onUpdateRhythm: (patch) => {
        this.settings.updateRhythm(patch);
      },
      onToggleDragMode: async (slot) => {
        const res = await this._sendToActiveTab({ type: 'DLP_TOGGLE_DRAG', slot });
        if (res && 'dragSlot' in res) {
          this.dragSlot = res.dragSlot;
          this._renderAll();
        }
      },
    });

    this.hotkeysTab = new HotkeysTab({
      hotkeysManager: this._hotkeysProxy,
      onUpdateHotkey: (action, patch) => {
        this.settings.updateHotkey(action, patch);
      },
      onResetHotkey: (action) => {
        this.settings.resetHotkey(action);
      },
    });

    this.apiTab = new ApiTab({
      onSaveApiConfig: async ({ apiKey, model }) => {
        await this.settings.updateAiSync({ apiKey, model, modelExplicitlyChosen: true });
      },
      onSaveChunkApiConfig: async (patch) => {
        await this.settings.updateChunkApi(patch);
      },
      onSaveChunkFilter: async (patch) => {
        await this.settings.updateChunkFilter(patch);
      },
      onContinueChunkAnalysis: async () => {
        return await this._sendToActiveTab({ type: 'DLP_CONTINUE_CHUNK_ANALYSIS' });
      },
      onReanalyzeEpisode: async () => {
        return await this._sendToActiveTab({ type: 'DLP_REANALYZE_CURRENT_EPISODE' });
      },
      onClearChunkCache: async () => {
        await clearAllChunkCache();
        await this._sendToActiveTab({ type: 'DLP_CLEAR_CHUNK_CACHE' });
      },
      onTestConnection: async ({ apiKey, model }) => {
        return chrome.runtime.sendMessage({
          type: 'DLP_TEST_GEMINI_API',
          apiKey,
          model,
        });
      },
      onRunAiSync: () => this._triggerAiAutoSync(),
    });

    this._panels = {
      subtitles: this.subtitlesTab.el,
      settings: this.settingsTab.el,
      hotkeys: this.hotkeysTab.el,
      api: this.apiTab.el,
    };

    this._bodyEl.append(
      this.subtitlesTab.el,
      this.settingsTab.el,
      this.hotkeysTab.el,
      this.apiTab.el
    );
  }

  async init() {
    // Activate [자막] panel immediately at t=0ms so flex layout height is ready before IPC completes
    this._selectTab('subtitles');
    this._detachPointerAutoBlur = attachSidePanelPointerAutoBlur(document, window);

    // Header Extension ON/OFF toggle
    this._enabledSwitch.addEventListener('click', async () => {
      const next = this._enabledSwitch.getAttribute('aria-checked') !== 'true';
      await this.settings.update({ enabled: next });
    });

    // Header Chunk Mode ON/OFF toggle
    if (this._chunkSwitch) {
      this._chunkSwitch.addEventListener('click', async () => {
        const next = this._chunkSwitch.getAttribute('aria-checked') !== 'true';
        await this.settings.update({ chunkEnabled: next });
      });
    }

    // Header AI Auto-Sync ON/OFF toggle
    // IMPORTANT: Call _triggerAiAutoSync() synchronously before any await so getDisplayMedia keeps the click gesture!
    this._aiSwitch.addEventListener('click', () => {
      const next = this._aiSwitch.getAttribute('aria-checked') !== 'true';
      if (next) {
        const hasSavedForEpisode = Boolean(this.adapterState?.aiSync?.active);
        if (hasSavedForEpisode) {
          // Reuse already-saved per-episode AI sync offsets immediately (zero API call, zero popup!)
          this.settings.updateAiSync({ enabled: true });
          return;
        }
        const apiKey = String(this.settings.get().aiSync?.apiKey || '').trim();
        if (!apiKey) {
          this._selectTab('api');
          this.apiTab.showNotice(
            t('errAiNeedKeyToUse', undefined, 'Enter and save a Gemini API key first to use AI Auto-Sync.'),
            'error'
          );
          return;
        }
        this.settings.updateAiSync({ enabled: true });
        if (this.connected && this.playbackActive) {
          this._triggerAiAutoSync();
        }
      } else {
        this._stopSessionAudioStream();
        this.settings.updateAiSync({ enabled: false });
      }
    });

    // Tab switching
    for (const btn of this._tabButtons) {
      btn.addEventListener('click', () => {
        const id = btn.dataset.tab;
        if (id) this._selectTab(id);
      });
    }

    const isTextInputTarget = (target) => {
      if (!target || typeof target !== 'object') return false;
      const tag = String(target.tagName || '').toUpperCase();
      if (tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return true;
      if (tag === 'INPUT') {
        const inputType = String(target.type || 'text').toLowerCase();
        if (!['range', 'checkbox', 'radio', 'button', 'color'].includes(inputType)) {
          return true;
        }
      }
      return false;
    };

    // Cmd+F / Ctrl+F inside Side Panel opens the subtitle search popup right below the [자막] tab;
    // also forward Space (play/pause), hover modifiers (Alt/Shift/Control), and playback hotkeys
    // (, / . etc.) when Side Panel controls hold focus.
    window.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.code === 'KeyF' || e.key.toLowerCase() === 'f')) {
        e.preventDefault();
        if (this.activeTabName !== 'subtitles') {
          this._selectTab('subtitles');
        }
        this.subtitlesTab.openFind();
        return;
      }
      if (e.key === 'Escape' && this.activeTabName === 'subtitles' && this.subtitlesTab.isFindOpen()) {
        e.preventDefault();
        this.subtitlesTab.closeFind();
        return;
      }

      if (this._isRecordingHotkey) return;
      if (!this.connected || !this.playbackActive || this.settings.get().enabled === false) return;

      const inTextInput = isTextInputTarget(e.target);

      // Forward pure hover modifier keys (Opt/Alt, Shift, Control) so manual chunk hover,
      // chunk removal, and item cache clearing work seamlessly even while Side Panel has focus.
      if (!inTextInput && !e.repeat) {
        const isAlt = e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight';
        const isShift = e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight';
        const isCtrl = e.key === 'Control' || e.code === 'ControlLeft' || e.code === 'ControlRight';
        if (isAlt && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
          this._sendToActiveTab({ type: 'DLP_HOVER_MODIFIER', phase: 'down', modifier: 'Alt' });
          return;
        }
        if (isShift && !e.altKey && !e.ctrlKey && !e.metaKey) {
          this._sendToActiveTab({ type: 'DLP_HOVER_MODIFIER', phase: 'down', modifier: 'Shift' });
          return;
        }
        if (isCtrl && !e.altKey && !e.metaKey && !e.shiftKey) {
          this._sendToActiveTab({ type: 'DLP_HOVER_MODIFIER', phase: 'down', modifier: 'Control' });
          return;
        }
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (inTextInput) return;

      // Forward Space to toggle Disney+ video play/pause instead of clicking a focused Side Panel button
      if (e.code === 'Space' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          this._sendToActiveTab({ type: 'DLP_TOGGLE_PLAY' });
        }
        return;
      }

      const hotkeys = this.settings.get().hotkeys;
      const code = e.code;
      if (!hotkeys || !code) return;

      let matchedAction = null;
      for (const action of HOTKEY_ACTIONS) {
        const entry = hotkeys[action];
        if (entry && entry.enabled && entry.code === code) {
          matchedAction = action;
          break;
        }
      }
      if (!matchedAction) return;

      e.preventDefault();
      e.stopPropagation();

      const nowMs = Date.now();
      if (e.repeat) {
        if (NON_REPEATABLE_ACTIONS.has(matchedAction)) return;
        if (this._lastPanelHotkeyCode === code && nowMs - this._lastPanelHotkeyAt < REPEAT_THROTTLE_MS) {
          return;
        }
      }
      this._lastPanelHotkeyCode = code;
      this._lastPanelHotkeyAt = nowMs;
      this._sendToActiveTab({ type: 'DLP_HOTKEY_ACTION', action: matchedAction });
    });

    window.addEventListener('keyup', (e) => {
      if (this._isRecordingHotkey) return;
      if (!this.connected || !this.playbackActive || this.settings.get().enabled === false) return;
      const inTextInput = isTextInputTarget(e.target);
      if (!inTextInput && e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const isAlt = e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight';
      if (isAlt) {
        this._sendToActiveTab({ type: 'DLP_HOVER_MODIFIER', phase: 'up', modifier: 'Alt' });
      }
    });

    // Settings updates (from either this Side Panel or shortcut/content script)
    this.settings.subscribe(() => {
      this._renderAll();
    });

    // Live sync bookmark changes made via in-page hotkey (e.g. KeyB) directly into Side Panel
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      this._bookmarkStorageListener = (changes, areaName) => {
        if (areaName !== 'local' || !changes[BOOKMARKS_STORAGE_KEY]) return;
        const epKey = this._currentEpisodeKey();
        if (!epKey) return;
        const map = changes[BOOKMARKS_STORAGE_KEY].newValue;
        const entry = map && typeof map === 'object' ? map[epKey] : null;
        this._starredEpisodeKey = epKey;
        this._starredKeys = new Set(
          entry && Array.isArray(entry.keys)
            ? entry.keys.filter((k) => typeof k === 'string' && k.length > 0)
            : []
        );
        this._renderAll();
      };
      chrome.storage.onChanged.addListener(this._bookmarkStorageListener);
    }

    // Receive live pushes from active Disney+ tab
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (!message || typeof message !== 'object') return;
      const senderTabId = sender && sender.tab ? sender.tab.id : null;
      if (senderTabId === null || senderTabId !== this.activeTabId) return;

      if (message.type === 'DLP_STATE_UPDATE') {
        const prevCueCount = this.adapterState?.primary?.cues?.length || 0;
        this.connected = true;
        this.playbackActive = Boolean(message.playbackActive);
        if (typeof message.paused === 'boolean') {
          this.paused = message.paused;
        }
        this.dragSlot = message.dragSlot || null;
        if (typeof message.bookmarkFilterActive === 'boolean') {
          this.bookmarkFilterActive = message.bookmarkFilterActive;
        }
        if (message.chunkProgress && typeof message.chunkProgress === 'object') {
          this.chunkProgress = message.chunkProgress;
        }
        if (message.chunkStats && typeof message.chunkStats === 'object') {
          this.chunkStats = message.chunkStats;
        }
        if (message.chunkHighlights && typeof message.chunkHighlights === 'object') {
          this.chunkHighlights = message.chunkHighlights;
        }
        if (typeof message.chunkRevision === 'number') {
          this.chunkRevision = message.chunkRevision;
        }
        if (typeof message.pathname === 'string' && message.pathname) {
          this.currentPathname = message.pathname;
        }
        if (typeof message.currentTime === 'number') {
          this._lastCurrentTime = message.currentTime;
        }
        if (message.adapterState) {
          this.adapterState = message.adapterState;
        }
        if (typeof message.primaryIndex === 'number') {
          this.primaryIndex = message.primaryIndex;
        }
        this._renderAll();
        const nextCueCount = this.adapterState?.primary?.cues?.length || 0;
        if (
          prevCueCount === 0 &&
          nextCueCount > 0 &&
          this.activeTabName === 'subtitles' &&
          !this.subtitlesTab.isFindOpen()
        ) {
          this.subtitlesTab.scrollToActive('auto', this._lastCurrentTime);
        }
        this._maybeAutoRunAiSync(this._lastCurrentTime);
      } else if (message.type === 'DLP_TIME_UPDATE') {
        if (typeof message.pathname === 'string' && message.pathname) {
          this.currentPathname = message.pathname;
        }
        if (typeof message.paused === 'boolean') {
          this.paused = message.paused;
        }
        if (typeof message.currentTime === 'number') {
          this._lastCurrentTime = message.currentTime;
        }
        // Self-heal if content script is actively playing cues but Side Panel state is missing
        const localCues = this.adapterState?.primary?.cues?.length || 0;
        if ((!this.connected || (message.hasCues && localCues === 0)) && Date.now() - this._lastSelfHealAt > 1000) {
          this._lastSelfHealAt = Date.now();
          this._refreshFromActiveTab({ keepOnTransientFailure: true });
          return;
        }
        if (typeof message.primaryIndex === 'number') {
          this.primaryIndex = message.primaryIndex;
          this.subtitlesTab.setActiveIndex(
            this.primaryIndex,
            this.activeTabName === 'subtitles',
            this._lastCurrentTime
          );
        }
        this._maybeAutoRunAiSync(this._lastCurrentTime);
      }
    });

    // Follow active tab changes ONLY for our bound Disney+ tab (tab-scoped Side Panel)
    chrome.tabs.onActivated.addListener(async (activeInfo) => {
      if (this.windowId !== null && activeInfo.windowId !== this.windowId) {
        return;
      }
      if (this.boundTabId !== null) {
        if (activeInfo.tabId === this.boundTabId) {
          await this._refreshFromActiveTab({ keepOnTransientFailure: true });
        }
        return;
      }
      await this._attachToTab(activeInfo.tabId);
    });

    chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
      if (tabId !== this.activeTabId) return;
      if (changeInfo.url || changeInfo.status === 'complete') {
        this.activeTabUrl = tab.url || this.activeTabUrl;
        await this._refreshFromActiveTab({ keepOnTransientFailure: !changeInfo.url });
      }
    });

    // Re-sync when returning to this window or waking from sleep/tab switch
    if (chrome.windows && chrome.windows.onFocusChanged) {
      chrome.windows.onFocusChanged.addListener(async (focusedWindowId) => {
        if (this.windowId !== null && focusedWindowId === this.windowId) {
          await this._syncCurrentActiveTab({ keepOnTransientFailure: true });
        }
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this._syncCurrentActiveTab({ keepOnTransientFailure: true });
      }
    });

    // Lightweight self-healing check + periodic auto-sync eligibility check
    this._healthTimer = setInterval(() => {
      if (this._closing || document.hidden) return;
      if (!isDisneyUrl(this.activeTabUrl)) return;
      const hasLocalCues = (this.adapterState?.primary?.cues?.length || 0) > 0;
      if (!this.connected || !hasLocalCues) {
        this._refreshFromActiveTab({ keepOnTransientFailure: true });
      } else {
        this._maybeAutoRunAiSync(this._lastCurrentTime);
      }
    }, 2500);

    // Clean up drag mode / hotkey recording / session audio stream when Side Panel closes
    window.addEventListener('pagehide', () => {
      this._closing = true;
      if (this._detachPointerAutoBlur) {
        this._detachPointerAutoBlur();
        this._detachPointerAutoBlur = null;
      }
      this._stopSessionAudioStream();
      this._clearRetryTimers();
      if (this._healthTimer) {
        clearInterval(this._healthTimer);
        this._healthTimer = null;
      }
      if (this._bookmarkStorageListener && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.removeListener(this._bookmarkStorageListener);
        this._bookmarkStorageListener = null;
      }
      this.subtitlesTab.destroy?.();
      this.hotkeysTab.cancelRecording();
      if (this.dragSlot) {
        this._sendToActiveTab({ type: 'DLP_TOGGLE_DRAG', slot: null });
      }
      if (this._port) {
        try {
          this._port.disconnect();
        } catch {
          // Ignore
        }
        this._port = null;
      }
    });

    // Parallelize initial window, active tab, and storage queries to eliminate 3 serial IPC hops
    const [win, queriedTabs] = await Promise.all([
      chrome.windows.getCurrent().catch(() => null),
      chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []),
      this.settings.load(),
    ]);
    if (win && typeof win.id === 'number') {
      this.windowId = win.id;
    }
    const initialTab = Array.isArray(queriedTabs) ? queriedTabs[0] : null;
    const matchedInitialTab =
      initialTab &&
      typeof initialTab.id === 'number' &&
      (this.windowId === null || initialTab.windowId === this.windowId);
    if (matchedInitialTab) {
      this.activeTabId = initialTab.id;
      this.activeTabUrl = initialTab.url || '';
      if (this.boundTabId === null && isDisneyUrl(initialTab.url)) {
        this.boundTabId = initialTab.id;
      }
    }

    this._connectLifecyclePort();
    if (matchedInitialTab) {
      await this._refreshFromActiveTab();
    } else {
      await this._syncCurrentActiveTab();
    }
  }

  async _connectLifecyclePort() {
    if (this._closing) return;
    try {
      const port = chrome.runtime.connect({ name: 'dlp-sidepanel' });
      this._port = port;

      port.onMessage.addListener((msg) => {
        if (msg && msg.type === 'DLP_CLOSE_SIDE_PANEL') {
          this._closing = true;
          this._stopSessionAudioStream();
          this.hotkeysTab.cancelRecording();
          if (this.dragSlot) {
            this._sendToActiveTab({ type: 'DLP_TOGGLE_DRAG', slot: null });
          }
          window.close();
        }
      });

      port.onDisconnect.addListener(() => {
        if (this._port === port) this._port = null;
        if (!this._closing) {
          setTimeout(() => this._connectLifecyclePort(), 150);
        }
      });

      let winId = this.windowId;
      if (typeof winId !== 'number') {
        const win = await chrome.windows.getCurrent().catch(() => null);
        if (win && typeof win.id === 'number') {
          winId = win.id;
          this.windowId = win.id;
        }
      }
      let registerTabId = this.boundTabId ?? this.activeTabId;
      if (typeof registerTabId !== 'number') {
        const query =
          typeof winId === 'number'
            ? { active: true, windowId: winId }
            : { active: true, currentWindow: true };
        const [tab] = await chrome.tabs.query(query);
        if (tab && typeof tab.id === 'number') {
          registerTabId = tab.id;
          if (isDisneyUrl(tab.url)) {
            this.boundTabId = tab.id;
          }
        }
      }
      if (typeof registerTabId === 'number' && this._port === port) {
        port.postMessage({
          type: 'DLP_SIDEPANEL_REGISTER',
          windowId: winId ?? undefined,
          tabId: registerTabId,
        });
      }
    } catch {
      // Ignore transient reconnect error
    }
  }

  _selectTab(tabId) {
    this.activeTabName = tabId;
    if (tabId !== 'hotkeys') {
      this.hotkeysTab.cancelRecording();
    }

    for (const btn of this._tabButtons) {
      const active = btn.dataset.tab === tabId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    for (const [id, el] of Object.entries(this._panels)) {
      el.classList.toggle('is-active', id === tabId);
    }

    if (tabId === 'subtitles' && !this.subtitlesTab.isFindOpen()) {
      this.subtitlesTab.scrollToActive('auto', this._lastCurrentTime);
    }
  }

  _clearRetryTimers() {
    for (const id of this._retryTimers) clearTimeout(id);
    this._retryTimers = [];
  }

  _scheduleRefreshRetries(tabId) {
    this._clearRetryTimers();
    for (const delay of [400, 1200, 2500]) {
      const id = setTimeout(() => {
        if (this._closing || this.activeTabId !== tabId || this.connected) return;
        this._refreshFromActiveTab({ keepOnTransientFailure: true, isRetry: true });
      }, delay);
      this._retryTimers.push(id);
    }
  }

  async _syncCurrentActiveTab(options = {}) {
    try {
      if (this.boundTabId !== null) {
        const tab = await chrome.tabs.get(this.boundTabId);
        if (tab && typeof tab.id === 'number') {
          this.activeTabId = tab.id;
          this.activeTabUrl = tab.url || '';
          await this._refreshFromActiveTab({ keepOnTransientFailure: true });
          return;
        }
      }
      const query =
        this.windowId !== null
          ? { active: true, windowId: this.windowId }
          : { active: true, currentWindow: true };
      const [tab] = await chrome.tabs.query(query);
      if (tab && typeof tab.id === 'number') {
        const changedTab = tab.id !== this.activeTabId;
        this.activeTabId = tab.id;
        this.activeTabUrl = tab.url || '';
        if (this.boundTabId === null && isDisneyUrl(tab.url)) {
          this.boundTabId = tab.id;
          if (this._port) {
            try {
              this._port.postMessage({
                type: 'DLP_SIDEPANEL_REGISTER',
                windowId: this.windowId,
                tabId: tab.id,
              });
            } catch {
              // Ignore
            }
          }
        }
        await this._refreshFromActiveTab({
          keepOnTransientFailure: Boolean(options.keepOnTransientFailure && !changedTab),
        });
      } else {
        this._resetConnection();
      }
    } catch {
      if (!options.keepOnTransientFailure) this._resetConnection();
    }
  }

  async _attachToTab(tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (this.windowId !== null && tab.windowId !== this.windowId) {
        return;
      }
      const changedTab = tab.id !== this.activeTabId;
      this.activeTabId = tab.id;
      this.activeTabUrl = tab.url || '';
      await this._refreshFromActiveTab({ keepOnTransientFailure: !changedTab });
    } catch {
      this._resetConnection();
    }
  }

  _resetConnection() {
    this._clearRetryTimers();
    this.connected = false;
    this.playbackActive = false;
    this.currentPathname = '';
    this.dragSlot = null;
    this.bookmarkFilterActive = false;
    this.chunkProgress = { status: 'idle', done: 0, total: 0 };
    this.chunkStats = null;
    this.chunkHighlights = {};
    this.chunkRevision = 0;
    this._chunkStatsMode = this._loadChunkStatsMode(); // 'ratio' | 'count'
    this.adapterState = EMPTY_ADAPTER_STATE;
    this.primaryIndex = -1;
    this._renderAll();
  }

  async _refreshFromActiveTab({ keepOnTransientFailure = false, isRetry = false } = {}) {
    const targetTabId = this.activeTabId;
    if (!targetTabId || !isDisneyUrl(this.activeTabUrl)) {
      this._resetConnection();
      return;
    }

    const res = await this._sendToActiveTab({ type: 'DLP_GET_STATE' });
    if (this.activeTabId !== targetTabId) return;

    if (!res || !res.ok) {
      if (!isRetry) {
        this._scheduleRefreshRetries(targetTabId);
      }
      if (!keepOnTransientFailure) {
        this.connected = false;
        this.playbackActive = false;
        this.dragSlot = null;
        this.adapterState = EMPTY_ADAPTER_STATE;
        this.primaryIndex = -1;
        this._renderAll();
      }
      return;
    }

    const prevCueCount = this.adapterState?.primary?.cues?.length || 0;
    const prevGen = this.adapterState?.generation || 0;
    this._clearRetryTimers();
    this.connected = true;
    this.playbackActive = Boolean(res.playbackActive);
    if (typeof res.paused === 'boolean') {
      this.paused = res.paused;
    }
    this.dragSlot = res.dragSlot || null;
    if (typeof res.bookmarkFilterActive === 'boolean') {
      this.bookmarkFilterActive = res.bookmarkFilterActive;
    }
    if (res.chunkProgress && typeof res.chunkProgress === 'object') {
      this.chunkProgress = res.chunkProgress;
    }
    if (res.chunkStats && typeof res.chunkStats === 'object') {
      this.chunkStats = res.chunkStats;
    }
    if (res.chunkHighlights && typeof res.chunkHighlights === 'object') {
      this.chunkHighlights = res.chunkHighlights;
    }
    if (typeof res.chunkRevision === 'number') {
      this.chunkRevision = res.chunkRevision;
    }
    if (typeof res.pathname === 'string' && res.pathname) {
      this.currentPathname = res.pathname;
    }
    if (typeof res.currentTime === 'number') {
      this._lastCurrentTime = res.currentTime;
    }
    this.adapterState = res.adapterState || EMPTY_ADAPTER_STATE;
    this.primaryIndex = typeof res.primaryIndex === 'number' ? res.primaryIndex : -1;
    this._renderAll();
    this._maybeAutoRunAiSync(this._lastCurrentTime);
    const nextCueCount = this.adapterState?.primary?.cues?.length || 0;
    const nextGen = this.adapterState?.generation || 0;
    if (
      this.activeTabName === 'subtitles' &&
      !this.subtitlesTab.isFindOpen() &&
      nextCueCount > 0 &&
      (prevCueCount === 0 || prevGen !== nextGen || this.subtitlesTab.hasPendingInitialScroll())
    ) {
      this.subtitlesTab.scrollToActive('auto', this._lastCurrentTime);
    }
  }

  async _sendToActiveTab(message) {
    if (typeof this.activeTabId !== 'number') return null;
    try {
      return await chrome.tabs.sendMessage(this.activeTabId, message);
    } catch {
      return null;
    }
  }

  _hasLiveSessionAudio() {
    if (!this._sessionAudioStream) return false;
    return this._sessionAudioStream
      .getAudioTracks()
      .some((t) => t.readyState === 'live');
  }

  _storeSessionAudioStream(stream) {
    this._stopSessionAudioStream();
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) return;

    // IMPORTANT: Keep the original getDisplayMedia stream (including its tiny 16x16@1fps video track)
    // intact — in Chrome, stopping the video track immediately kills the tab audio track too!
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (this._sessionAudioStream === stream && !this._hasLiveSessionAudio()) {
          this._sessionAudioStream = null;
        }
      });
    }
    this._sessionAudioStream = stream;
  }

  _stopSessionAudioStream() {
    if (!this._sessionAudioStream) return;
    for (const track of this._sessionAudioStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore
      }
    }
    this._sessionAudioStream = null;
  }

  _currentEpisodeKey() {
    if (this.currentPathname) {
      const key = extractEpisodeKey(this.currentPathname);
      if (key) return key;
    }
    try {
      const url = new URL(this.activeTabUrl);
      return extractEpisodeKey(url.pathname);
    } catch {
      return '';
    }
  }

  /**
   * Automatically triggers AI sync when a new episode starts playing and enters dialogue
   * (hands-free across series episodes whenever a live session stream or tabCapture grant exists).
   */
  _maybeAutoRunAiSync(currentTime) {
    if (this._closing || this._aiRunning) return;
    const s = this.settings.get();
    if (s.enabled === false || !s.aiSync?.enabled) return;
    if (!String(s.aiSync?.apiKey || '').trim()) return;
    if (!this.connected || !this.playbackActive || this.paused) return;

    const aiState = this.adapterState?.aiSync;
    if (
      aiState?.active ||
      aiState?.status === 'capturing' ||
      aiState?.status === 'analyzing' ||
      aiState?.status === 'reset'
    ) {
      return;
    }

    const primary = this.adapterState?.primary;
    if (!primary || primary.status !== 'ready' || !primary.cues?.length) return;

    const episodeKey = this._currentEpisodeKey();
    if (!episodeKey || this._autoAttemptedEpisodes.has(episodeKey)) return;

    // Wait until playback reaches a real dialogue region (avoid silent rating card / intro music)
    const t = Number.isFinite(currentTime) ? currentTime : 0;
    const upcomingDialogue = primary.cues.filter(
      (c) => c.end >= t - 0.5 && c.start <= t + DEFAULT_CAPTURE_DURATION_MS / 1000
    );
    if (upcomingDialogue.length === 0) return;

    this._autoAttemptedEpisodes.add(episodeKey);

    setTimeout(() => {
      if (this._closing || this._aiRunning) return;
      if (this._currentEpisodeKey() !== episodeKey) return;
      if (this.adapterState?.aiSync?.active) return;

      if (this.paused) {
        // Episode hadn't actually started playing yet; allow retrying once playback starts
        this._autoAttemptedEpisodes.delete(episodeKey);
        return;
      }

      if (this._hasLiveSessionAudio()) {
        console.info('[DLP:sp] Auto AI Sync starting via live session audio stream for', episodeKey);
        this._aiNeedsSessionPermission = false;
        this._runAiSyncWithStream(this._sessionAudioStream, {
          keepStreamAlive: true,
          isAuto: true,
        });
        return;
      }

      console.info('[DLP:sp] Auto AI Sync trying silent tabCapture for', episodeKey);
      this._runSilentTabCaptureAutoSync(episodeKey);
    }, 600);
  }

  async _runSilentTabCaptureAutoSync(episodeKey) {
    if (this._aiRunning || typeof this.activeTabId !== 'number') return;
    this._aiRunning = true;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'DLP_RUN_AI_SYNC',
        tabId: this.activeTabId,
        silentOnAuthError: true,
      });
      if (res && res.ok) {
        this._aiNeedsSessionPermission = false;
        await this._refreshFromActiveTab({ keepOnTransientFailure: true });
      } else if (res && res.needsGesture) {
        console.info('[DLP:sp] Auto AI Sync requires 1-time audio permission in this session');
        this._aiNeedsSessionPermission = true;
        this._renderAll();
      }
    } catch {
      // Ignore silent auto-sync failures
    } finally {
      this._aiRunning = false;
    }
  }

  async _triggerAiAutoSync() {
    if (this._aiRunning) {
      return { ok: false, error: t('errAiAlreadyRunning', undefined, 'AI Auto-Sync is already running.') };
    }

    const apiKey = String(this.settings.get().aiSync?.apiKey || '').trim();
    if (!apiKey) {
      this._selectTab('api');
      this.apiTab.showNotice(
        t('apiFeedbackEnterAndSaveKey', undefined, 'Please enter and save your Gemini API key first.'),
        'error'
      );
      return { ok: false, error: t('apiFeedbackEnterAndSaveKey', undefined, 'Please enter and save your Gemini API key first.') };
    }
    if (typeof this.activeTabId !== 'number' || !isDisneyUrl(this.activeTabUrl)) {
      return { ok: false, error: t('errAiNeedDisneyTab', undefined, 'Please run from an active Disney+ playback tab.') };
    }

    if (!this.settings.get().aiSync?.enabled) {
      this.settings.updateAiSync({ enabled: true });
    }

    // Reuse live session audio stream immediately if already granted (zero popup!)
    if (this._hasLiveSessionAudio()) {
      return this._runAiSyncWithStream(this._sessionAudioStream, { keepStreamAlive: true });
    }

    // Call getDisplayMedia IMMEDIATELY (synchronously before any await!) to preserve the click user gesture.
    let streamPromise;
    try {
      streamPromise = navigator.mediaDevices.getDisplayMedia({
        audio: true,
        video: { width: 16, height: 16, frameRate: 1 },
        selfBrowserSurface: 'exclude',
      });
    } catch (err) {
      const errMsg = t(
        'errAudioCaptureStartFail',
        [String(err && err.message ? err.message : err)],
        'Failed to start audio capture: $1'
      );
      await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }

    try {
      const rawStream = await streamPromise;
      if (rawStream.getAudioTracks().length === 0) {
        for (const tr of rawStream.getTracks()) tr.stop();
        const errMsg = t(
          'errAudioNoTabTrack',
          undefined,
          "Tab audio was not shared. Please enable 'Share tab audio' in the prompt."
        );
        await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
        return { ok: false, error: errMsg };
      }
      // Keep original stream alive while AI Auto-Sync is ON so next episodes sync hands-free!
      this._aiNeedsSessionPermission = false;
      this._storeSessionAudioStream(rawStream);
      return await this._runAiSyncWithStream(this._sessionAudioStream, { keepStreamAlive: true });
    } catch (err) {
      const isCancelled = err && (err.name === 'NotAllowedError' || err.name === 'AbortError');
      const errMsg = isCancelled
        ? t('errAudioShareCancelled', undefined, 'Tab audio sharing was cancelled.')
        : t(
            'errAudioCaptureFail',
            [String(err && err.message ? err.message : err)],
            'Audio capture failed: $1'
          );
      await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
  }

  async _runAiSyncWithStream(stream, { keepStreamAlive = true, isAuto = false } = {}) {
    if (!stream || this._aiRunning) {
      return { ok: false, error: t('errAiAlreadyRunning', undefined, 'AI Auto-Sync is already running.') };
    }

    this._aiRunning = true;
    const targetTabId = this.activeTabId;
    const episodeKey = this._currentEpisodeKey();
    if (episodeKey) this._autoAttemptedEpisodes.add(episodeKey);

    try {
      const startCtx = await this._sendToActiveTab({ type: 'DLP_GET_AI_CONTEXT' });
      if (!startCtx || !startCtx.ok || !startCtx.playbackActive || !startCtx.baseCues?.length) {
        if (isAuto && episodeKey) this._autoAttemptedEpisodes.delete(episodeKey);
        const errMsg = t(
          'errAiWaitSubtitles',
          undefined,
          'Please wait for subtitles to load before running AI Auto-Sync.'
        );
        if (!isAuto) await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
        return { ok: false, error: errMsg };
      }
      if (startCtx.paused) {
        if (isAuto && episodeKey) this._autoAttemptedEpisodes.delete(episodeKey);
        const errMsg = t(
          'errAiMustBePlaying',
          undefined,
          'AI Auto-Sync can only run while the video is playing.'
        );
        if (!isAuto) await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
        return { ok: false, error: errMsg };
      }

      const durationSecLabel = (DEFAULT_CAPTURE_DURATION_MS / 1000).toFixed(1);
      await this._sendToActiveTab({
        type: 'DLP_AI_SYNC_STATUS',
        status: 'capturing',
        message: t('statusAiCapturingSec', [durationSecLabel], 'Capturing audio sample ($1s)…'),
      });

      // Synchronize contentTime on the EXACT instant the first AudioWorklet PCM chunk arrives
      // (eliminates AudioContext + audioWorklet.addModule startup bias of ~0.1–0.25s!)
      let exactStartTimePromise = null;
      const captureRes = await recordAudioStreamClip(stream, DEFAULT_CAPTURE_DURATION_MS, {
        routeToSpeakers: false,
        stopTracks: !keepStreamAlive,
        onRecordingStart: ({ chunkLeadSec }) => {
          exactStartTimePromise = (async () => {
            const tReq = performance.now();
            const ctx = await this._sendToActiveTab({ type: 'DLP_GET_AI_CONTEXT' });
            if (!ctx || !ctx.ok || !Number.isFinite(ctx.currentTime)) return null;
            const halfRttSec = Math.min(0.1, (performance.now() - tReq) / 2000);
            return Math.max(0, ctx.currentTime - chunkLeadSec - halfRttSec);
          })();
        },
      });

      if (!captureRes || !captureRes.ok) {
        const errMsg = captureRes?.error || t('errAudioRecordGeneric', undefined, 'Audio recording failed.');
        await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
        return { ok: false, error: errMsg };
      }

      const postCtx = await this._sendToActiveTab({ type: 'DLP_GET_AI_CONTEXT' });
      const exactStartTime = exactStartTimePromise ? await exactStartTimePromise : null;
      const captureStartContentTime =
        Number.isFinite(exactStartTime)
          ? exactStartTime
          : startCtx.currentTime + (captureRes.startupLagSec || 0);
      const captureEndContentTime =
        postCtx && postCtx.ok ? postCtx.currentTime : captureStartContentTime + captureRes.durationSec;

      const res = await chrome.runtime.sendMessage({
        type: 'DLP_ANALYZE_AI_SYNC_CLIP',
        tabId: targetTabId,
        captureStartContentTime,
        captureEndContentTime,
        durationSec: captureRes.durationSec,
        wavBase64: captureRes.wavBase64,
        mimeType: captureRes.mimeType,
        envelope: captureRes.envelope,
        baseCues: startCtx.baseCues,
      });

      await this._refreshFromActiveTab({ keepOnTransientFailure: true });
      return res;
    } catch (err) {
      const errMsg = t(
        'errAudioCaptureFail',
        [String(err && err.message ? err.message : err)],
        'Audio capture failed: $1'
      );
      await this._sendToActiveTab({ type: 'DLP_AI_SYNC_STATUS', status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    } finally {
      this._aiRunning = false;
    }
  }

  _ensureEpisodeBookmarksLoaded() {
    const episodeKey = this._currentEpisodeKey();
    if (episodeKey === this._starredEpisodeKey) return;
    this._starredEpisodeKey = episodeKey;
    this._starredKeys = new Set();
    if (!episodeKey) return;

    const seq = ++this._bookmarksLoadSeq;
    (async () => {
      const loaded = await loadEpisodeBookmarks(episodeKey);
      if (this._closing || seq !== this._bookmarksLoadSeq || this._starredEpisodeKey !== episodeKey) {
        return;
      }
      this._starredKeys = loaded;
      this._renderAll();
    })();
  }

  _toggleCueBookmark(bookmarkKey) {
    const episodeKey = this._currentEpisodeKey();
    if (!episodeKey || !bookmarkKey) return;

    const next = new Set(this._starredKeys);
    if (next.has(bookmarkKey)) {
      next.delete(bookmarkKey);
    } else {
      next.add(bookmarkKey);
    }
    this._starredEpisodeKey = episodeKey;
    this._starredKeys = next;
    // Optimistic 0ms UI reflection, then persist to chrome.storage.local
    this._renderAll();
    saveEpisodeBookmarks(episodeKey, next);
  }

  _clearAllEpisodeBookmarks() {
    const episodeKey = this._currentEpisodeKey();
    const prevCount = this._starredKeys.size;
    if (!episodeKey || prevCount === 0) return;

    this._starredEpisodeKey = episodeKey;
    this._starredKeys = new Set();
    this._renderAll();
    saveEpisodeBookmarks(episodeKey, this._starredKeys);
    this._sendToActiveTab({
      type: 'DLP_SHOW_TOAST',
      message: t('toastBookmarksClearedAll', [prevCount], 'Cleared all $1 bookmarks'),
    });
  }

  _loadChunkStatsMode() {
    try {
      const saved = window.localStorage?.getItem('dlp_footer_chunk_mode');
      return saved === 'count' ? 'count' : 'ratio';
    } catch {
      return 'ratio';
    }
  }

  _saveChunkStatsMode(mode) {
    try {
      window.localStorage?.setItem('dlp_footer_chunk_mode', mode);
    } catch {
      // Ignore storage errors
    }
  }

  _renderAll() {
    this._ensureEpisodeBookmarksLoaded();

    const s = this.settings.get();
    const enabled = s.enabled !== false;
    const chunkEnabled = Boolean(s.chunkEnabled);
    const aiEnabled = Boolean(s.aiSync && s.aiSync.enabled);

    this._enabledSwitch.setAttribute('aria-checked', String(enabled));
    this._enabledLabel.textContent = enabled ? 'ON' : 'OFF';
    this._brandDot.classList.toggle('is-off', !enabled);

    if (this._chunkSwitch && this._chunkLabel) {
      this._chunkSwitch.setAttribute('aria-checked', String(chunkEnabled));
      this._chunkLabel.style.color = chunkEnabled ? 'var(--accent-bright)' : '';
    }

    this._aiSwitch.setAttribute('aria-checked', String(aiEnabled));
    this._aiLabel.style.color = aiEnabled ? 'var(--accent-bright)' : '';

    // Footer status indicator
    if (!isDisneyUrl(this.activeTabUrl)) {
      this._connDot.className = 'dlp-status-dot';
      this._connText.textContent = t('connNotDisney', undefined, 'Not a Disney+ page');
    } else if (!this.connected) {
      this._connDot.className = 'dlp-status-dot is-loading';
      this._connText.textContent = t('connWaiting', undefined, 'Waiting for Disney+ (try refreshing)');
    } else if (!this.playbackActive) {
      this._connDot.className = 'dlp-status-dot is-est';
      this._connText.textContent = t('connIdle', undefined, 'Disney+ connected · Waiting for playback');
    } else if (!enabled) {
      this._connDot.className = 'dlp-status-dot';
      this._connText.textContent = t('connPausedExt', undefined, 'Disney+ connected · Paused (OFF)');
    } else {
      this._connDot.className = 'dlp-status-dot is-ok';
      this._connText.textContent = t('connLive', undefined, 'Playing · Connected');
    }
    this._connText.title = this._connText.textContent;

    if (this._chunkStatsBtn && this._chunkStatAiVal && this._chunkStatLocalVal) {
      const stats = this.chunkStats;
      if (
        enabled &&
        chunkEnabled &&
        this.playbackActive &&
        stats &&
        Number(stats.analyzedCount) > 0
      ) {
        const aiCount = Number(stats.aiCount) || 0;
        const localCount = Number(stats.localCount) || 0;
        const aiPct = Number(stats.aiPct) || 0;
        const localPct = Number(stats.localPct) || 0;
        const isCountMode = this._chunkStatsMode === 'count';

        this._chunkStatAiVal.textContent = isCountMode ? String(aiCount) : `${aiPct}%`;
        this._chunkStatLocalVal.textContent = isCountMode ? String(localCount) : `${localPct}%`;
        this._chunkStatAiEl?.classList.toggle('is-zero', aiCount === 0);
        this._chunkStatLocalEl?.classList.toggle('is-zero', localCount === 0);
        this._chunkStatsBtn.title = t(
          'footerChunkStatTitle',
          [
            aiCount,
            aiPct,
            localCount,
            localPct,
            Number(stats.analyzedCount) || 0,
            Number(stats.totalCues) || 0,
          ],
          'Chunk stats · AI $1 ($2%) · Local dict $3 ($4%) · $5/$6 cues (Click: % ↔ count)'
        );
        this._chunkStatsBtn.style.display = 'inline-flex';
      } else {
        this._chunkStatAiVal.textContent = '';
        this._chunkStatLocalVal.textContent = '';
        this._chunkStatsBtn.title = '';
        this._chunkStatsBtn.style.display = 'none';
      }
    }

    if (this._hiddenBadge) {
      const pHidden = Boolean(s.primary?.hidden && s.primary?.language !== 'none');
      const sHidden = Boolean(s.secondary?.hidden && s.secondary?.language !== 'none');
      if (pHidden && sHidden) {
        this._hiddenBadge.textContent = t('footerHiddenBoth', undefined, 'Both Hidden');
        this._hiddenBadge.style.display = 'inline-flex';
      } else if (pHidden) {
        this._hiddenBadge.textContent = t('footerHiddenPrimary', undefined, 'Primary Hidden');
        this._hiddenBadge.style.display = 'inline-flex';
      } else if (sHidden) {
        this._hiddenBadge.textContent = t('footerHiddenSecondary', undefined, 'Secondary Hidden');
        this._hiddenBadge.style.display = 'inline-flex';
      } else {
        this._hiddenBadge.textContent = '';
        this._hiddenBadge.style.display = 'none';
      }
    }

    this.subtitlesTab.sync({
      adapterState: this.adapterState,
      settings: s,
      aiNeedsSessionPermission: this._aiNeedsSessionPermission && !this._hasLiveSessionAudio(),
      starredKeys: this._starredKeys,
      currentTime: this._lastCurrentTime,
      bookmarkFilterActive: this.bookmarkFilterActive,
      chunkProgress: this.chunkProgress,
      chunkHighlights: this.chunkHighlights,
      chunkRevision: this.chunkRevision,
    });
    this.subtitlesTab.setActiveIndex(
      this.primaryIndex,
      this.activeTabName === 'subtitles',
      this._lastCurrentTime
    );

    this.settingsTab.sync({
      settings: s,
      adapterState: this.adapterState,
      dragSlot: this.dragSlot,
    });

    this.hotkeysTab.sync({ settings: s });
    this.apiTab.sync({ settings: s, adapterState: this.adapterState });
  }
}

const controller = new SidePanelController();
controller.init();
