// Custom dual subtitle overlay with live style application, vertical drag positioning,
// automatic non-overlapping vertical collision avoidance between primary & secondary cues,
// and Chunk Mode interactive tokenization (250ms Dwell hover popup + left-click 1-shot replay).

import { DEFAULT_RHYTHM, SHADOW_MAP, WEIGHT_MAP } from '../storage/settings.js';
import { filterChunksBySettings, mapChunksToTokens, tokenizeSubtitleText } from '../core/chunk-engine.js';
import { estimateWordTimings, findActiveWordBeatIndex } from '../core/prosody.js';
import { t } from '../core/i18n.js';
import { extractFallbackChunksForText } from '../core/chunk-fallback-dict.js';
import { ChunkHoverPopup } from './chunk-popup.js';

const MIN_SUBTITLE_GAP_PX = 10;
const TOP_SAFE_MARGIN_PX = 12;
const HOVER_ZONE_PAUSE_MS = 160;
const HOVER_DWELL_MS = 250;
const HOVER_SWITCH_MS = 80;
const HOVER_LEAVE_GRACE_MS = 150;

/**
 * Pure helper: given viewport height and measured rects of the lower & upper subtitle
 * layers, returns the required CSS `bottom` (in px) for the upper layer if they overlap
 * or are closer than `minGapPx`, or `null` if no adjustment is needed.
 */
export function computeNonOverlappingUpperBottomPx({
  viewportHeight,
  lowerTop,
  upperBottom,
  upperHeight,
  minGapPx = MIN_SUBTITLE_GAP_PX,
  topMarginPx = TOP_SAFE_MARGIN_PX,
}) {
  if (
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0 ||
    !Number.isFinite(lowerTop) ||
    !Number.isFinite(upperBottom) ||
    !Number.isFinite(upperHeight)
  ) {
    return null;
  }

  const gap = lowerTop - upperBottom;
  if (gap >= minGapPx) {
    return null;
  }

  const neededBottomPx = Math.round(viewportHeight - lowerTop + minGapPx);
  const maxBottomPx = Math.max(0, Math.round(viewportHeight - upperHeight - topMarginPx));
  return Math.max(0, Math.min(maxBottomPx, neededBottomPx));
}

function unionRects(elements) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const el of elements) {
    if (!el || typeof el.getBoundingClientRect !== 'function') continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) continue;
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export class SubtitleOverlay {
  constructor({
    root,
    onChangeVerticalPos,
    getCueChunks = null,
    getCachedWordMeaning = null,
    onLookupWord = null,
    onRemoveChunk = null,
    onClearChunkCacheItem = null,
    onHoverPause = null,
    onHoverResume = null,
    onSearchLookup = null,
    onReplayCue = null,
  }) {
    this._onChangeVerticalPos = onChangeVerticalPos;
    this._getCueChunks = getCueChunks;
    this._getCachedWordMeaning = getCachedWordMeaning;
    this._onLookupWord = onLookupWord;
    this._onRemoveChunk = onRemoveChunk;
    this._onClearChunkCacheItem = onClearChunkCacheItem;
    this._onHoverPause = onHoverPause;
    this._onHoverResume = onHoverResume;
    this._onSearchLookup = onSearchLookup;
    this._onReplayCue = onReplayCue;
    this._wordLookupSeq = 0;
    this._pendingChunkRefresh = false;

    this._dragSlot = null;
    this._isDragging = false;
    this._settings = null;
    this._activeCues = { primary: null, secondary: null };

    // Chunk token & hover state (primary layer)
    this._renderedTokens = [];
    this._renderedTokenEls = [];
    this._matchedChunks = [];
    this._renderedPrimarySignature = '';
    this._zonePauseTimer = null;
    this._dwellTimer = null;
    this._leaveTimer = null;
    this._pendingTargetKey = '';
    this._activeHoverKey = '';
    this._activeHoverTokenEls = [];
    this._lastHoveredTokenEl = null;
    this._hoverSessionActive = false;
    this._syncRhythmHoverPauseClass();
    this._wasPlayingBeforeHover = false;
    this._searchClickedInSession = false;
    this._replayTriggeredInSession = false;
    this._suppressHoverDuringReplay = false;
    this._replayClickAt = 0;
    this._wasReplayActive = false;
    this._pointerOverPrimaryZone = false;

    // Rhythm & prosody state (primary layer)
    this._primaryIsEnglish = true;
    this._isRepeatReplay = false;
    this._lastPlaybackTime = 0;
    this._rhythmTimings = [];
    this._activeBeatTimingIdx = -1;
    this._activeBeatEl = null;
    this._rhythmVarsSig = '';
    this._nonRhythmSettingsSig = '';

    this._container = document.createElement('div');
    this._container.className = 'dlp-overlay-container';

    this._layers = {
      primary: this._createLayer('primary', t('slotPrimary', undefined, 'Primary')),
      secondary: this._createLayer('secondary', t('slotSecondary', undefined, 'Secondary')),
    };

    this._container.appendChild(this._layers.secondary.el);
    this._container.appendChild(this._layers.primary.el);
    root.appendChild(this._container);

    this._popup = new ChunkHoverPopup({
      root,
      onPointerEnter: () => {
        this._clearLeaveTimer();
        this._clearDwellTimer();
        this._pendingTargetKey = '';
      },
      onPointerLeave: () => {
        this._scheduleHoverLeave();
      },
      onSearch: (payload) => {
        this._searchClickedInSession = true;
        if (this._onSearchLookup) {
          this._onSearchLookup(payload);
        }
      },
    });

    this._bindPrimaryChunkEvents();
  }

  _isChunkInteractive() {
    return Boolean(
      this._settings &&
        this._settings.enabled !== false &&
        this._settings.chunkEnabled &&
        !this._dragSlot &&
        !this._settings.primary?.hidden &&
        this._activeCues.primary
    );
  }

  _getRhythmSettings() {
    return this._settings?.rhythm || DEFAULT_RHYTHM;
  }

  _isRhythmEnabled() {
    return Boolean(
      this._settings &&
        this._settings.enabled !== false &&
        this._getRhythmSettings().enabled &&
        !this._dragSlot &&
        this._settings.primary?.language !== 'none' &&
        !this._settings.primary?.hidden &&
        this._primaryIsEnglish
    );
  }

  _isRhythmVisualActive() {
    if (!this._isRhythmEnabled()) return false;
    const mode = this._getRhythmSettings().mode;
    return mode !== 'repeat_only' || this._isRepeatReplay;
  }

  _isRhythmPulseActive() {
    if (!this._isRhythmVisualActive()) return false;
    const mode = this._getRhythmSettings().mode;
    return mode === 'always' || this._isRepeatReplay;
  }

  _isReplayClickable() {
    return Boolean(
      this._isChunkInteractive() ||
        (this._isRhythmVisualActive() && this._activeCues.primary && !this._dragSlot)
    );
  }

  _syncRhythmHoverPauseClass() {
    const layer = this._layers?.primary;
    if (!layer) return;
    layer.el.classList.toggle(
      'is-rhythm-hover-paused',
      Boolean(!this._suppressHoverDuringReplay && (this._pointerOverPrimaryZone || this._hoverSessionActive))
    );
  }

  _clearActiveBeat() {
    if (this._activeBeatEl) {
      this._activeBeatEl.classList.remove('is-active-beat');
      this._activeBeatEl = null;
    }
    this._activeBeatTimingIdx = -1;
  }

  _applyRhythmCssVars(layer) {
    const r = this._getRhythmSettings();
    const scale = Number(r.pulseScale ?? DEFAULT_RHYTHM.pulseScale);
    const unstressedPct = Number(r.unstressedOpacity ?? 62);
    const boxPct = Number(r.boxOpacity ?? 26);
    const sig = `${scale}|${unstressedPct}|${boxPct}`;
    if (sig === this._rhythmVarsSig) return;
    this._rhythmVarsSig = sig;

    const scaleSecondary = 1 + (scale - 1) * 0.55;
    const unstressedOpacity = Math.max(0.5, Math.min(1, unstressedPct / 100));
    const boxAlpha = Math.max(0.1, Math.min(0.5, boxPct / 100));
    const boxAlphaSecondary = Math.max(0.08, boxAlpha * 0.62);

    layer.el.style.setProperty('--dlp-rhythm-scale', scale.toFixed(3));
    layer.el.style.setProperty('--dlp-rhythm-scale-secondary', scaleSecondary.toFixed(4));
    layer.el.style.setProperty('--dlp-rhythm-unstressed-opacity', unstressedOpacity.toFixed(2));
    layer.el.style.setProperty('--dlp-rhythm-box-alpha', boxAlpha.toFixed(2));
    layer.el.style.setProperty('--dlp-rhythm-box-alpha-secondary', boxAlphaSecondary.toFixed(2));
  }

  _syncRhythmLayerState() {
    const layer = this._layers?.primary;
    if (!layer || !this._settings) return;
    const visualActive = this._isRhythmVisualActive();
    const pulseActive = this._isRhythmPulseActive();
    const chunkInteractive = this._isChunkInteractive();

    layer.el.classList.toggle('is-rhythm-active', visualActive);
    layer.el.classList.toggle('is-rhythm-pulse', pulseActive);
    layer.el.classList.toggle('is-rhythm-clickable', !chunkInteractive && this._isReplayClickable());
    this._applyRhythmCssVars(layer);
    this._syncRhythmHoverPauseClass();
    if (!visualActive) {
      this._clearActiveBeat();
    }
  }

  _bindPrimaryChunkEvents() {
    const layerEl = this._layers.primary.el;
    const textEl = this._layers.primary.textEl;

    // Prevent Disney+ player from toggling play/pause anywhere inside the active subtitle
    // hitbox (including the expanded ::after hover cushion). Also cancel pending hover/dwell
    // timers on pointerdown so DOM/state updates never race between mousedown and mouseup.
    for (const ev of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick']) {
      layerEl.addEventListener(ev, (e) => {
        if (!this._isReplayClickable()) return;
        e.stopPropagation();
        if (ev === 'pointerdown' && e.button === 0 && !e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
          this._clearZonePauseTimer();
          this._clearDwellTimer();
          this._pendingTargetKey = '';
        }
      });
    }

    // Expanded hover zone (layerEl + invisible ::after cushion) pauses playback smoothly
    // so the current subtitle stays on screen while moving the cursor toward any phrase.
    layerEl.addEventListener('pointerenter', () => {
      if (!this._isChunkInteractive()) return;
      this._pointerOverPrimaryZone = true;
      this._syncRhythmHoverPauseClass();
      this._clearLeaveTimer();
      if (!this._suppressHoverDuringReplay) {
        this._scheduleZonePause();
      }
    });

    layerEl.addEventListener('pointerleave', () => {
      this._pointerOverPrimaryZone = false;
      this._suppressHoverDuringReplay = false;
      this._syncRhythmHoverPauseClass();
      this._lastHoveredTokenEl = null;
      this._clearZonePauseTimer();
      this._clearDwellTimer();
      this._pendingTargetKey = '';
      this._scheduleHoverLeave();
    });

    textEl.addEventListener('pointerover', (e) => {
      if (!this._isChunkInteractive()) return;
      if (!this._pointerOverPrimaryZone) {
        this._pointerOverPrimaryZone = true;
        this._syncRhythmHoverPauseClass();
        this._clearLeaveTimer();
        if (!this._suppressHoverDuringReplay) {
          this._scheduleZonePause();
        }
      }
      const target = e.target && e.target.closest ? e.target.closest('.dlp-sub-token') : null;
      if (!target || !textEl.contains(target)) {
        this._lastHoveredTokenEl = null;
        return;
      }
      this._lastHoveredTokenEl = target;
      if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        if (this._clearHoveredCacheFromTokenEl(target)) {
          return;
        }
      }
      if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
        if (this._removeHoveredChunkFromTokenEl(target)) {
          return;
        }
      }
      if (this._suppressHoverDuringReplay && !e.altKey) {
        return;
      }
      this._handleTokenPointerOver(target, { forceSingleWord: Boolean(e.altKey) });
    });

    // Pressing Alt/Option while hovering ANY word peeks & promotes that word as a chunk;
    // pressing Shift while hovering an existing chunk immediately removes it;
    // pressing Control while hovering clears that word/chunk's cache for fresh Alt+Hover re-analysis.
    this._onAltKeyDown = (e) => {
      if (e.repeat) return;
      const isCtrl = e.key === 'Control' || e.code === 'ControlLeft' || e.code === 'ControlRight';
      const isShift = e.key === 'Shift' || e.code === 'ShiftLeft' || e.code === 'ShiftRight';
      const isAlt = e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight';

      if (isCtrl && !e.altKey && !e.metaKey && !e.shiftKey) {
        this.handleHoverModifier({ phase: 'down', modifier: 'Control' });
        return;
      }
      if (isShift && !e.altKey && !e.ctrlKey && !e.metaKey) {
        this.handleHoverModifier({ phase: 'down', modifier: 'Shift' });
        return;
      }
      if (isAlt && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        this.handleHoverModifier({ phase: 'down', modifier: 'Alt' });
      }
    };

    this._onAltKeyUp = (e) => {
      const isAlt = e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight';
      if (!isAlt) return;
      this.handleHoverModifier({ phase: 'up', modifier: 'Alt' });
    };

    window.addEventListener('keydown', this._onAltKeyDown, { passive: true });
    window.addEventListener('keyup', this._onAltKeyUp, { passive: true });

    layerEl.addEventListener('click', (e) => {
      if (!this._isReplayClickable()) return;
      if (e.button !== 0 || e.altKey || e.shiftKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();

      const cue = this._activeCues.primary;
      if (!cue) return;
      this._replayTriggeredInSession = true;
      this._suppressHoverDuringReplay = true;
      this._replayClickAt = Date.now();
      this.dismissHover({ resume: false });
      this._syncRhythmHoverPauseClass();
      if (this._onReplayCue) {
        this._onReplayCue(cue);
      }
    });
  }

  /**
   * Handle Alt/Option, Shift, or Control hover modifiers from either the Disney+ page
   * window or forwarded from the Chrome Side Panel when Side Panel holds keyboard focus.
   */
  handleHoverModifier({ phase = 'down', modifier = '' } = {}) {
    const textEl = this._layers?.primary?.textEl;
    if (!textEl) return;
    if (!this._isChunkInteractive() || !this._pointerOverPrimaryZone || !this._lastHoveredTokenEl) {
      return;
    }
    if (!textEl.contains(this._lastHoveredTokenEl)) return;

    if (phase === 'down') {
      if (modifier === 'Control') {
        this._clearHoveredCacheFromTokenEl(this._lastHoveredTokenEl);
        return;
      }
      if (modifier === 'Shift') {
        this._removeHoveredChunkFromTokenEl(this._lastHoveredTokenEl);
        return;
      }
      if (modifier === 'Alt') {
        const resolved = this._resolveTargetFromTokenEl(this._lastHoveredTokenEl, {
          forceSingleWord: true,
        });
        if (resolved && resolved.key !== this._activeHoverKey) {
          this._clearDwellTimer();
          this._pendingTargetKey = '';
          this._activateHoverTarget(resolved);
        }
      }
      return;
    }

    if (phase === 'up' && modifier === 'Alt') {
      // Keep an active single-word Alt/Option peek open after releasing Alt so the user can
      // read the definition or move the pointer into the popup without holding Alt down.
      // Moving to another token or leaving the subtitle restores normal chunk hover naturally.
      if (this._activeHoverKey.startsWith('word:') && this._popup.isVisible()) {
        return;
      }
      if (this._popup.isPointerInside()) return;
      const parentChunk = this._resolveTargetFromTokenEl(this._lastHoveredTokenEl, {
        forceSingleWord: false,
      });
      if (parentChunk && parentChunk.key !== this._activeHoverKey) {
        this._clearDwellTimer();
        this._pendingTargetKey = '';
        this._activateHoverTarget(parentChunk);
      }
    }
  }

  _clearZonePauseTimer() {
    if (this._zonePauseTimer) {
      clearTimeout(this._zonePauseTimer);
      this._zonePauseTimer = null;
    }
  }

  _scheduleZonePause() {
    if (this._hoverSessionActive || this._zonePauseTimer || this._suppressHoverDuringReplay) return;
    this._zonePauseTimer = setTimeout(() => {
      this._zonePauseTimer = null;
      if (!this._isChunkInteractive() || !this._pointerOverPrimaryZone || this._suppressHoverDuringReplay) return;
      this._ensureHoverSessionPaused();
    }, HOVER_ZONE_PAUSE_MS);
  }

  _ensureHoverSessionPaused() {
    if (this._hoverSessionActive) return;
    this._hoverSessionActive = true;
    this._syncRhythmHoverPauseClass();
    this._searchClickedInSession = false;
    this._replayTriggeredInSession = false;
    this._wasPlayingBeforeHover = this._onHoverPause ? Boolean(this._onHoverPause()) : false;
  }

  _clearDwellTimer() {
    if (this._dwellTimer) {
      clearTimeout(this._dwellTimer);
      this._dwellTimer = null;
    }
  }

  _clearLeaveTimer() {
    if (this._leaveTimer) {
      clearTimeout(this._leaveTimer);
      this._leaveTimer = null;
    }
  }

  _clearActiveHighlights() {
    for (const el of this._activeHoverTokenEls) {
      el.classList.remove('is-hover-active');
    }
    this._activeHoverTokenEls = [];
  }

  _resolveTargetFromTokenEl(tokenEl, { forceSingleWord = false } = {}) {
    const tokIdx = Number(tokenEl.dataset.tokenIdx);
    const chunkIdx = Number(tokenEl.dataset.chunkIdx);
    if (!Number.isFinite(tokIdx) || tokIdx < 0 || tokIdx >= this._renderedTokens.length) {
      return null;
    }

    const tok = this._renderedTokens[tokIdx];

    // When Alt/Option is held, inspect the exact single word under the cursor even if it is inside a chunk.
    // If the pointer happens to rest on a space/punctuation span inside a multi-word chunk,
    // snap cleanly to the nearest adjacent word token in the same chunk.
    if (forceSingleWord && tok) {
      let wordTokIdx = tok.type === 'word' ? tokIdx : -1;
      if (wordTokIdx < 0 && Number.isFinite(chunkIdx) && chunkIdx >= 0) {
        for (const delta of [-1, 1, -2, 2]) {
          const candIdx = tokIdx + delta;
          const cand =
            candIdx >= 0 && candIdx < this._renderedTokens.length
              ? this._renderedTokens[candIdx]
              : null;
          if (cand && cand.type === 'word' && cand.chunkIndex === chunkIdx) {
            wordTokIdx = candIdx;
            break;
          }
        }
      }
      if (wordTokIdx >= 0) {
        const wordTok = this._renderedTokens[wordTokIdx];
        const wordEl = this._renderedTokenEls[wordTokIdx] || tokenEl;
        return {
          key: `word:${wordTokIdx}`,
          tokenIdx: wordTokIdx,
          isInsideChunk: Number.isFinite(chunkIdx) && chunkIdx >= 0,
          elements: [wordEl],
          data: {
            kind: 'word',
            word: wordTok.text,
          },
        };
      }
    }

    if (Number.isFinite(chunkIdx) && chunkIdx >= 0 && chunkIdx < this._matchedChunks.length) {
      const chunk = this._matchedChunks[chunkIdx];
      const els = chunk.tokenIndices
        .map((idx) => this._renderedTokenEls[idx])
        .filter(Boolean);
      return {
        key: `chunk:${chunkIdx}`,
        elements: els.length > 0 ? els : [tokenEl],
        data: {
          kind: 'chunk',
          surface: chunk.surface,
          baseForm: chunk.baseForm,
          meaningEn: chunk.meaningEn,
          subChunks: chunk.subChunks,
        },
      };
    }

    return null;
  }

  _removeHoveredChunkFromTokenEl(tokenEl) {
    if (!tokenEl || !this._onRemoveChunk) return false;
    const tokIdx = Number(tokenEl.dataset.tokenIdx);
    const chunkIdx = Number(tokenEl.dataset.chunkIdx);
    if (!Number.isFinite(chunkIdx) || chunkIdx < 0 || chunkIdx >= this._matchedChunks.length) {
      return false;
    }
    const cue = this._activeCues.primary;
    const chunk = this._matchedChunks[chunkIdx];
    if (!cue || !chunk) return false;

    const removed = this._onRemoveChunk({
      cue,
      chunk: { surface: chunk.surface, baseForm: chunk.baseForm },
    });
    if (!removed) return false;

    this._wordLookupSeq += 1;
    this._clearDwellTimer();
    this._pendingTargetKey = '';
    this._activeHoverKey = '';
    this._clearActiveHighlights();
    this._popup.hide();
    this.refreshChunks({ force: true });

    if (
      this._pointerOverPrimaryZone &&
      Number.isFinite(tokIdx) &&
      tokIdx >= 0 &&
      this._renderedTokenEls[tokIdx]
    ) {
      this._lastHoveredTokenEl = this._renderedTokenEls[tokIdx];
    }
    return true;
  }

  _clearHoveredCacheFromTokenEl(tokenEl) {
    if (!tokenEl || !this._onClearChunkCacheItem) return false;
    const tokIdx = Number(tokenEl.dataset.tokenIdx);
    const chunkIdx = Number(tokenEl.dataset.chunkIdx);
    const cue = this._activeCues.primary;
    if (!cue) return false;

    const tok =
      Number.isFinite(tokIdx) && tokIdx >= 0 && tokIdx < this._renderedTokens.length
        ? this._renderedTokens[tokIdx]
        : null;
    const chunk =
      Number.isFinite(chunkIdx) && chunkIdx >= 0 && chunkIdx < this._matchedChunks.length
        ? this._matchedChunks[chunkIdx]
        : null;

    if (!chunk && (!tok || tok.type !== 'word')) return false;

    const cleared = this._onClearChunkCacheItem({
      cue,
      word: tok && tok.type === 'word' ? tok.text : '',
      chunk: chunk ? { surface: chunk.surface, baseForm: chunk.baseForm } : null,
    });
    if (!cleared) return false;

    this._wordLookupSeq += 1;
    this._clearDwellTimer();
    this._pendingTargetKey = '';
    this._activeHoverKey = '';
    this._clearActiveHighlights();
    this._popup.hide();
    this.refreshChunks({ force: true });

    if (
      this._pointerOverPrimaryZone &&
      Number.isFinite(tokIdx) &&
      tokIdx >= 0 &&
      this._renderedTokenEls[tokIdx]
    ) {
      this._lastHoveredTokenEl = this._renderedTokenEls[tokIdx];
    }
    return true;
  }

  _handleTokenPointerOver(tokenEl, { forceSingleWord = false } = {}) {
    this._clearLeaveTimer();
    const resolved = this._resolveTargetFromTokenEl(tokenEl, { forceSingleWord });
    if (!resolved) return;

    if (resolved.key === this._activeHoverKey && this._popup.isVisible()) {
      this._clearDwellTimer();
      this._pendingTargetKey = '';
      return;
    }

    if (resolved.key === this._pendingTargetKey && this._dwellTimer) {
      return;
    }

    this._clearDwellTimer();
    this._pendingTargetKey = resolved.key;

    // 250ms Dwell Timer on fresh entry; quick 80ms transition once hover session is already paused
    const delayMs = this._hoverSessionActive ? HOVER_SWITCH_MS : HOVER_DWELL_MS;
    this._dwellTimer = setTimeout(() => {
      this._dwellTimer = null;
      this._pendingTargetKey = '';
      if (!this._isChunkInteractive() || !this._pointerOverPrimaryZone) return;
      this._activateHoverTarget(resolved);
    }, delayMs);
  }

  _activateHoverTarget(resolved) {
    this._clearZonePauseTimer();
    this._ensureHoverSessionPaused();

    this._clearActiveHighlights();
    for (const el of resolved.elements) {
      el.classList.add('is-hover-active');
    }
    this._activeHoverTokenEls = resolved.elements;
    this._activeHoverKey = resolved.key;

    const anchorRect = unionRects(resolved.elements);
    if (!anchorRect) return;

    if (resolved.data.kind === 'word') {
      const cue = this._activeCues.primary;
      const word = resolved.data.word;
      const isInsideChunk = Boolean(resolved.isInsideChunk);
      const tokenIdx = Number(resolved.tokenIdx);

      const applyPromotedChunkIfStillHovered = (lookupSeq, hoverKey) => {
        if (this._activeCues.primary?.id === cue?.id) {
          this.refreshChunks({ force: true });
        }
        if (
          lookupSeq !== this._wordLookupSeq ||
          hoverKey !== this._activeHoverKey ||
          !this._popup.isVisible() ||
          this._activeCues.primary?.id !== cue?.id
        ) {
          return false;
        }
        const freshTokEl =
          Number.isFinite(tokenIdx) && tokenIdx >= 0 ? this._renderedTokenEls[tokenIdx] : null;
        if (!freshTokEl) return false;
        if (this._pointerOverPrimaryZone) {
          this._lastHoveredTokenEl = freshTokEl;
        }
        const promotedTarget = this._resolveTargetFromTokenEl(freshTokEl, {
          forceSingleWord: false,
        });
        if (!promotedTarget || promotedTarget.data.kind !== 'chunk') {
          return false;
        }
        this._clearActiveHighlights();
        for (const el of promotedTarget.elements) {
          el.classList.add('is-hover-active');
        }
        this._activeHoverTokenEls = promotedTarget.elements;
        this._activeHoverKey = promotedTarget.key;
        const promotedRect = unionRects(promotedTarget.elements) || anchorRect;
        this._popup.show({
          anchorRect: promotedRect,
          data: promotedTarget.data,
        });
        return true;
      };

      const cached = this._getCachedWordMeaning
        ? this._getCachedWordMeaning({ word, cue })
        : null;

      if (cached && cached.meaningEn) {
        this._popup.show({
          anchorRect,
          data: {
            kind: 'word',
            word,
            baseForm: cached.baseForm || word,
            meaningEn: cached.meaningEn,
            loading: false,
          },
        });
        if (!isInsideChunk && this._onLookupWord) {
          const lookupSeq = ++this._wordLookupSeq;
          const hoverKey = resolved.key;
          Promise.resolve(this._onLookupWord({ word, cue, isInsideChunk: false })).then((res) => {
            if (res && res.ok && res.promoted) {
              applyPromotedChunkIfStillHovered(lookupSeq, hoverKey);
            }
          });
        }
        return;
      }

      const hasApiKey = Boolean(String(this._settings?.chunkApi?.apiKey || '').trim());
      if (hasApiKey && this._onLookupWord) {
        this._popup.show({
          anchorRect,
          data: { kind: 'word', word, loading: true },
        });
        const lookupSeq = ++this._wordLookupSeq;
        const hoverKey = resolved.key;
        (async () => {
          const res = await this._onLookupWord({ word, cue, isInsideChunk });
          if (res && res.ok && res.promoted) {
            if (applyPromotedChunkIfStillHovered(lookupSeq, hoverKey)) {
              return;
            }
          }
          if (
            lookupSeq !== this._wordLookupSeq ||
            hoverKey !== this._activeHoverKey ||
            !this._popup.isVisible()
          ) {
            return;
          }
          const latestRect = unionRects(resolved.elements) || anchorRect;
          if (res && res.ok && res.meaningEn) {
            this._popup.show({
              anchorRect: latestRect,
              data: {
                kind: 'word',
                word,
                baseForm: res.baseForm || word,
                meaningEn: res.meaningEn,
                loading: false,
              },
            });
          } else {
            this._popup.show({
              anchorRect: latestRect,
              data: { kind: 'word', word, loading: false },
            });
          }
        })();
        return;
      }
    }

    this._popup.show({
      anchorRect,
      data: resolved.data,
    });
  }

  _scheduleHoverLeave() {
    this._clearLeaveTimer();
    if (!this._hoverSessionActive && !this._popup.isVisible()) return;

    this._leaveTimer = setTimeout(() => {
      this._leaveTimer = null;
      if (this._pointerOverPrimaryZone || this._popup.isPointerInside()) return;
      const shouldResume =
        this._wasPlayingBeforeHover &&
        !this._searchClickedInSession &&
        !this._replayTriggeredInSession;
      this.dismissHover({ resume: shouldResume });
    }, HOVER_LEAVE_GRACE_MS);
  }

  dismissHover({ resume = false } = {}) {
    this._clearZonePauseTimer();
    this._clearDwellTimer();
    this._clearLeaveTimer();
    this._pendingTargetKey = '';
    this._activeHoverKey = '';
    this._clearActiveHighlights();
    this._popup.hide();

    const wasActive = this._hoverSessionActive;
    const canResume =
      resume &&
      wasActive &&
      this._wasPlayingBeforeHover &&
      !this._searchClickedInSession &&
      !this._replayTriggeredInSession;

    this._hoverSessionActive = false;
    this._syncRhythmHoverPauseClass();
    this._wasPlayingBeforeHover = false;
    this._searchClickedInSession = false;
    this._replayTriggeredInSession = false;

    if (this._pendingChunkRefresh) {
      this._pendingChunkRefresh = false;
      this._renderedPrimarySignature = '';
      this._renderSlot('primary');
    }

    if (canResume && this._onHoverResume) {
      this._onHoverResume();
    }
  }

  _createLayer(slot, label) {
    const el = document.createElement('div');
    el.className = `dlp-sub-layer dlp-sub-${slot} is-hidden`;

    const badge = document.createElement('div');
    badge.className = 'dlp-drag-badge';
    badge.textContent = t('overlayDragBadgeInit', [label], 'Drag $1 position');

    const textEl = document.createElement('div');
    textEl.className = 'dlp-sub-text is-multi';

    el.appendChild(badge);
    el.appendChild(textEl);

    let dragging = false;
    let grabOffsetPx = 0;

    const updateFromClientY = (clientY) => {
      const h = window.innerHeight || document.documentElement.clientHeight || 1;
      const targetBottomY = clientY + grabOffsetPx;
      const pct = Math.round(((h - targetBottomY) / h) * 100);
      const clamped = Math.min(90, Math.max(0, pct));
      el.style.bottom = `${clamped}%`;
      badge.textContent = t('overlayDragBadgeLive', [label, clamped], '$1 position · $2%');
      this._onChangeVerticalPos(slot, clamped);
    };

    el.addEventListener('pointerdown', (e) => {
      if (this._dragSlot !== slot) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      this._isDragging = true;
      const rect = el.getBoundingClientRect();
      // Preserve exact vertical grab point relative to subtitle bottom edge so box never jumps on click/release
      grabOffsetPx = rect.bottom - e.clientY;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture unsupported
      }
      updateFromClientY(e.clientY);
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging || this._dragSlot !== slot) return;
      e.preventDefault();
      e.stopPropagation();
      updateFromClientY(e.clientY);
    });

    const endDrag = (e) => {
      if (!dragging) return;
      e.stopPropagation();
      dragging = false;
      this._isDragging = false;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      this._resolveVerticalOverlap();
    };

    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
    el.addEventListener('click', (e) => {
      if (this._dragSlot === slot) {
        e.preventDefault();
        e.stopPropagation();
      }
    });

    return { el, badge, textEl, label };
  }

  setDragMode(slot) {
    this._dragSlot = slot === 'primary' || slot === 'secondary' ? slot : null;
    if (this._dragSlot !== null) {
      this._suppressHoverDuringReplay = false;
      this.dismissHover({ resume: false });
    }
    this._renderSlot('primary');
    this._renderSlot('secondary');
    this._resolveVerticalOverlap();
  }

  getDragMode() {
    return this._dragSlot;
  }

  _computeNonRhythmSettingsSig(s) {
    if (!s) return '';
    const p = s.primary || {};
    const sec = s.secondary || {};
    const cf = s.chunkFilter?.categories || {};
    return [
      s.enabled !== false ? 1 : 0,
      s.chunkEnabled ? 1 : 0,
      s.rhythm?.enabled ? 1 : 0,
      p.hidden ? 1 : 0,
      p.language || '',
      p.verticalPos,
      p.scale,
      p.color,
      p.weightLevel,
      p.shadowLevel,
      p.bgOpacity,
      p.lineWrap,
      sec.hidden ? 1 : 0,
      sec.language || '',
      sec.verticalPos,
      sec.scale,
      sec.color,
      sec.weightLevel,
      sec.shadowLevel,
      sec.bgOpacity,
      sec.lineWrap,
      cf.idiom_phrasal ? 1 : 0,
      cf.spoken_expr ? 1 : 0,
      cf.cultural_icon ? 1 : 0,
      cf.advanced_vocab ? 1 : 0,
    ].join('|');
  }

  updateSettings(settings, { forceLayout = false } = {}) {
    this._settings = settings;
    if (!this._isChunkInteractive()) {
      this.dismissHover({ resume: false });
    }
    const nextSig = this._computeNonRhythmSettingsSig(settings);
    if (!forceLayout && this._nonRhythmSettingsSig && nextSig === this._nonRhythmSettingsSig) {
      // Fast path: only rhythm slider/mode changed — zero DOM rebuild, zero secondary render, zero getBoundingClientRect
      this._syncRhythmLayerState();
      this._updateActiveBeatAtTime(this._lastPlaybackTime);
      return;
    }
    this._nonRhythmSettingsSig = nextSig;
    this._renderSlot('primary');
    this._renderSlot('secondary');
    this._resolveVerticalOverlap();
  }

  refreshChunks({ force = false } = {}) {
    // Avoid disrupting DOM mid-hover unless explicitly forced (e.g. Opt+Hover word promotion);
    // defer background batch refreshes and flush immediately when hover ends.
    if (this._hoverSessionActive && !force) {
      this._pendingChunkRefresh = true;
      return;
    }
    this._pendingChunkRefresh = false;
    this._renderedPrimarySignature = '';
    this._renderSlot('primary');
  }

  updateCues({ primaryCue, secondaryCue, primaryIsEnglish }) {
    const prevPrimary = this._activeCues.primary;
    const prevEnglish = this._primaryIsEnglish;
    if (typeof primaryIsEnglish === 'boolean') {
      this._primaryIsEnglish = primaryIsEnglish;
    }

    const pTextChanged =
      (prevPrimary?.id || null) !== (primaryCue?.id || null) ||
      (prevPrimary?.text || '') !== (primaryCue?.text || '') ||
      prevEnglish !== this._primaryIsEnglish;
    const pTimingChanged =
      !pTextChanged &&
      Boolean(prevPrimary) &&
      Boolean(primaryCue) &&
      (Math.abs(Number(prevPrimary.start) - Number(primaryCue.start)) > 0.005 ||
        Math.abs(Number(prevPrimary.end) - Number(primaryCue.end)) > 0.005);
    const sChanged =
      (this._activeCues.secondary?.id || null) !== (secondaryCue?.id || null) ||
      (this._activeCues.secondary?.text || '') !== (secondaryCue?.text || '');

    this._activeCues.primary = primaryCue || null;
    this._activeCues.secondary = secondaryCue || null;

    if (pTextChanged) {
      this._suppressHoverDuringReplay = false;
      if (this._hoverSessionActive || this._popup.isVisible()) {
        this.dismissHover({ resume: false });
      }
      this._renderSlot('primary');
    } else if (pTimingChanged && this._isRhythmEnabled() && this._renderedTokens.length > 0) {
      this._rhythmTimings = estimateWordTimings(primaryCue, this._renderedTokens, {
        useChunkPromotion: Boolean(this._settings?.chunkEnabled),
      });
      this._clearActiveBeat();
      this._updateActiveBeatAtTime(this._lastPlaybackTime);
    }
    if (sChanged) this._renderSlot('secondary');
    if (pTextChanged || sChanged) this._resolveVerticalOverlap();
  }

  _updateActiveBeatAtTime(currentTime) {
    if (!this._isRhythmVisualActive() || this._rhythmTimings.length === 0) {
      this._clearActiveBeat();
      return;
    }
    // Negative timingOffset shifts beats earlier (matching subtitle sync conventions),
    // which is equivalent to evaluating word timestamps at (currentTime - offset).
    const offset = Number(this._getRhythmSettings().timingOffset) || 0;
    const nextIdx = findActiveWordBeatIndex(
      this._rhythmTimings,
      currentTime - offset,
      this._activeBeatTimingIdx
    );
    if (nextIdx === this._activeBeatTimingIdx) {
      return;
    }
    if (this._activeBeatEl) {
      this._activeBeatEl.classList.remove('is-active-beat');
      this._activeBeatEl = null;
    }
    this._activeBeatTimingIdx = nextIdx;
    if (nextIdx >= 0) {
      const entry = this._rhythmTimings[nextIdx];
      if (entry && entry.stress !== 'unstressed') {
        const el = this._renderedTokenEls[entry.tokenIndex] || null;
        if (el) {
          el.classList.add('is-active-beat');
          this._activeBeatEl = el;
        }
      }
    }
  }

  updateRhythmTime(currentTime, { isRepeatReplay = false, isReplayActive = false } = {}) {
    this._lastPlaybackTime = Number(currentTime) || 0;
    const replayNow = Boolean(isReplayActive);
    if (this._suppressHoverDuringReplay) {
      if (
        (this._wasReplayActive && !replayNow) ||
        (!replayNow && Date.now() - this._replayClickAt > 250)
      ) {
        this._suppressHoverDuringReplay = false;
        this._syncRhythmHoverPauseClass();
      }
    }
    this._wasReplayActive = replayNow;
    const nextRepeat = Boolean(isRepeatReplay);
    if (nextRepeat !== this._isRepeatReplay) {
      this._isRepeatReplay = nextRepeat;
      this._syncRhythmLayerState();
    }
    this._updateActiveBeatAtTime(this._lastPlaybackTime);
  }

  /**
   * Ensure primary and secondary subtitle layers never overlap vertically when both are visible:
   * whichever layer is configured higher (or secondary when equal) is positioned above the lower
   * layer with a clean gap in a single layout pass (no bounce/slide animation).
   */
  _resolveVerticalOverlap() {
    if (!this._settings || this._isDragging) return;

    const pLayer = this._layers.primary;
    const sLayer = this._layers.secondary;
    const pCfg = this._settings.primary;
    const sCfg = this._settings.secondary;

    const pVisible = !pLayer.el.classList.contains('is-hidden');
    const sVisible = !sLayer.el.classList.contains('is-hidden');

    if (!pVisible || !sVisible) {
      pLayer.el.style.bottom = `${pCfg.verticalPos}%`;
      sLayer.el.style.bottom = `${sCfg.verticalPos}%`;
      return;
    }

    const primaryIsLower = Number(pCfg.verticalPos) <= Number(sCfg.verticalPos);
    const lower = primaryIsLower ? pLayer : sLayer;
    const upper = primaryIsLower ? sLayer : pLayer;
    const lowerCfg = primaryIsLower ? pCfg : sCfg;
    const upperCfg = primaryIsLower ? sCfg : pCfg;

    lower.el.style.bottom = `${lowerCfg.verticalPos}%`;

    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const lowerRect = lower.el.getBoundingClientRect();
    const upperRect = upper.el.getBoundingClientRect();
    if (vh <= 0 || lowerRect.height <= 0 || upperRect.height <= 0) {
      upper.el.style.bottom = `${upperCfg.verticalPos}%`;
      return;
    }

    const baselineUpperBottom = vh * (1 - Number(upperCfg.verticalPos) / 100);
    const adjustedBottomPx = computeNonOverlappingUpperBottomPx({
      viewportHeight: vh,
      lowerTop: lowerRect.top,
      upperBottom: baselineUpperBottom,
      upperHeight: upperRect.height,
    });

    if (adjustedBottomPx !== null) {
      upper.el.style.bottom = `${adjustedBottomPx}px`;
    } else {
      upper.el.style.bottom = `${upperCfg.verticalPos}%`;
    }
  }

  _renderPrimaryTokenized(layer, cue, formatted, { chunkEnabled = false, rhythmEnabled = false } = {}) {
    const cached = chunkEnabled && this._getCueChunks ? this._getCueChunks(cue) : null;
    const chunks = chunkEnabled
      ? cached && Array.isArray(cached.chunks)
        ? cached.chunks
        : filterChunksBySettings(
            extractFallbackChunksForText(formatted),
            this._settings?.chunkFilter
          )
      : [];

    const chunkKey = chunks.map((c) => `${c.surface}:${c.baseForm || ''}`).join('\x1f');
    const cueStartKey = Number.isFinite(cue?.start) ? Number(cue.start).toFixed(3) : '';
    const cueEndKey = Number.isFinite(cue?.end) ? Number(cue.end).toFixed(3) : '';
    const sig = `${cue.id || ''}|${formatted}|${chunkEnabled ? 1 : 0}|${rhythmEnabled ? 1 : 0}|${cached?.source || 'fb'}|${chunkKey}|${rhythmEnabled ? `${cueStartKey}:${cueEndKey}` : ''}`;
    if (sig === this._renderedPrimarySignature) {
      return;
    }
    this._renderedPrimarySignature = sig;
    this._clearActiveBeat();

    const rawTokens = tokenizeSubtitleText(formatted);
    const { tokens, matchedChunks } = chunkEnabled
      ? mapChunksToTokens(rawTokens, chunks)
      : { tokens: rawTokens.map((tok) => ({ ...tok, chunkIndex: -1 })), matchedChunks: [] };

    const timings = rhythmEnabled
      ? estimateWordTimings(cue, tokens, { useChunkPromotion: chunkEnabled })
      : [];
    const stressByTokenIdx = new Map();
    for (const item of timings) {
      stressByTokenIdx.set(item.tokenIndex, item.stress);
    }

    this._renderedTokens = tokens;
    this._matchedChunks = matchedChunks;
    this._renderedTokenEls = new Array(tokens.length).fill(null);
    this._rhythmTimings = timings;

    layer.textEl.textContent = '';
    const frag = document.createDocumentFragment();

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.type === 'newline') {
        frag.appendChild(document.createTextNode(tok.text));
      } else if (tok.type === 'noise') {
        const span = document.createElement('span');
        span.className = 'dlp-sub-noise';
        span.textContent = tok.text;
        frag.appendChild(span);
      } else if (tok.chunkIndex >= 0 || tok.type === 'word') {
        const span = document.createElement('span');
        const classes = ['dlp-sub-token'];
        if (tok.chunkIndex >= 0) {
          classes.push('is-chunk-member');
          const samePrev =
            i > 0 && tokens[i - 1].chunkIndex === tok.chunkIndex && tokens[i - 1].type !== 'newline';
          const sameNext =
            i + 1 < tokens.length &&
            tokens[i + 1].chunkIndex === tok.chunkIndex &&
            tokens[i + 1].type !== 'newline';
          if (samePrev) classes.push('is-chunk-join-left');
          if (sameNext) classes.push('is-chunk-join-right');
        }
        if (rhythmEnabled && tok.type === 'word') {
          classes.push('is-rhythm-word');
          const stress = stressByTokenIdx.get(i) || 'secondary';
          classes.push(`is-stress-${stress}`);
        }
        span.className = classes.join(' ');
        span.dataset.tokenIdx = String(i);
        if (tok.chunkIndex >= 0) {
          span.dataset.chunkIdx = String(tok.chunkIndex);
        }
        span.textContent = tok.text;
        this._renderedTokenEls[i] = span;
        frag.appendChild(span);
      } else {
        frag.appendChild(document.createTextNode(tok.text));
      }
    }

    layer.textEl.appendChild(frag);
    if (rhythmEnabled) {
      this._updateActiveBeatAtTime(this._lastPlaybackTime);
    }
  }

  _renderSlot(slot) {
    if (!this._settings) return;
    const cfg = this._settings[slot];
    const layer = this._layers[slot];
    const cue = this._activeCues[slot];
    const isDraggable = this._dragSlot === slot;

    layer.el.classList.toggle('is-draggable', isDraggable);
    layer.badge.textContent = t(
      'overlayDragBadgeFull',
      [layer.label, cfg.verticalPos],
      '$1 position · $2% (Drag up/down)'
    );

    // Respect "자막 가리기" (hidden=true hides overlay while keeping Seek/list/chunk cache 100% active)
    if (cfg.hidden && !isDraggable) {
      layer.el.classList.add('is-hidden');
      layer.el.classList.remove(
        'is-chunk-interactive',
        'is-rhythm-clickable',
        'is-rhythm-active',
        'is-rhythm-pulse'
      );
      if (slot === 'primary') {
        this._renderedPrimarySignature = '';
        this._rhythmTimings = [];
        this._clearActiveBeat();
        if (this._hoverSessionActive || this._popup.isVisible() || this._pointerOverPrimaryZone) {
          this._pointerOverPrimaryZone = false;
          this._lastHoveredTokenEl = null;
          this.dismissHover({ resume: true });
        }
      }
      return;
    }

    const displayText = cue
      ? cue.text
      : isDraggable
        ? t('overlayPreviewText', [layer.label], '$1 position preview subtitle')
        : '';

    if (!displayText) {
      layer.el.classList.add('is-hidden');
      layer.el.classList.remove(
        'is-chunk-interactive',
        'is-rhythm-clickable',
        'is-rhythm-active',
        'is-rhythm-pulse'
      );
      if (slot === 'primary') {
        this._renderedPrimarySignature = '';
        this._rhythmTimings = [];
        this._clearActiveBeat();
      }
      return;
    }

    layer.el.classList.remove('is-hidden');

    const formatted =
      cfg.lineWrap === 'single' ? displayText.replace(/\n+/g, ' ') : displayText;

    const chunkEnabled = Boolean(this._settings.chunkEnabled);
    const rhythmEnabled = slot === 'primary' && this._isRhythmEnabled() && Boolean(cue);
    const useChunkInteractive =
      slot === 'primary' &&
      chunkEnabled &&
      !this._dragSlot &&
      Boolean(cue);
    const useTokenized =
      slot === 'primary' &&
      !this._dragSlot &&
      Boolean(cue) &&
      (chunkEnabled || rhythmEnabled);

    layer.el.classList.toggle('is-chunk-interactive', useChunkInteractive);
    if (slot === 'primary') {
      this._syncRhythmLayerState();
    }

    if (useTokenized) {
      this._renderPrimaryTokenized(layer, cue, formatted, { chunkEnabled, rhythmEnabled });
    } else {
      if (slot === 'primary') {
        this._renderedPrimarySignature = '';
        this._renderedTokens = [];
        this._renderedTokenEls = [];
        this._matchedChunks = [];
        this._rhythmTimings = [];
        this._clearActiveBeat();
      }
      layer.textEl.textContent = formatted;
    }

    layer.textEl.classList.toggle('is-single', cfg.lineWrap === 'single');
    layer.textEl.classList.toggle('is-multi', cfg.lineWrap !== 'single');

    const basePx = Math.max(18, Math.min(34, Math.round(window.innerWidth * 0.022)));
    const fontPx = Math.round(basePx * cfg.scale * 10) / 10;
    const weight = WEIGHT_MAP[cfg.weightLevel] || 500;
    const shadow = SHADOW_MAP[cfg.shadowLevel] ?? SHADOW_MAP[2];
    const alpha = Math.max(0, Math.min(1, cfg.bgOpacity / 100));

    layer.textEl.style.fontSize = `${fontPx}px`;
    layer.textEl.style.color = cfg.color;
    layer.textEl.style.fontWeight = String(weight);
    layer.textEl.style.textShadow = shadow;
    layer.textEl.style.backgroundColor = alpha > 0 ? `rgba(10, 12, 14, ${alpha})` : 'transparent';
    layer.textEl.style.padding = alpha > 0 ? '4px 12px' : '0 4px';
  }

  destroy() {
    this.dismissHover({ resume: false });
    if (this._onAltKeyDown) {
      window.removeEventListener('keydown', this._onAltKeyDown);
      this._onAltKeyDown = null;
    }
    if (this._onAltKeyUp) {
      window.removeEventListener('keyup', this._onAltKeyUp);
      this._onAltKeyUp = null;
    }
    this._popup.destroy();
  }
}
