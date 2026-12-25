// [자막] Tab — Primary cue list with optional inline secondary text,
// status badge with dynamic (AI) marker, 0.01s AI start/end delta readout,
// per-cue manual sync alignment button, smart auto-scroll, and click-to-seek.

import { cueIndexAt, formatTimestampPrecise } from '../core/subtitles.js';
import { mapChunksToTokens, tokenizeSubtitleText } from '../core/chunk-engine.js';
import { t } from '../core/i18n.js';
import { computeBookmarkClipRange, cueBookmarkKey } from '../storage/bookmarks.js';

const MANUAL_SCROLL_COOLDOWN_MS = 4500;

function formatDelta001(offset) {
  const rounded = Math.round((Number(offset) || 0) * 100) / 100;
  const sign = rounded >= 0 ? '+' : '';
  return `${sign}${rounded.toFixed(2)}s`;
}

function formatAlignmentBadge(primary, aiSyncEnabled, aiSyncState) {
  const isAiApplied = Boolean(aiSyncEnabled && aiSyncState?.active);
  const aiSuffix = isAiApplied ? ' (AI)' : '';

  if (!primary || !primary.track) {
    return { text: t('subStatusWaiting', [aiSuffix], 'Waiting for subtitles$1'), cls: '' };
  }
  const rawLabel = primary.track.label || primary.track.language;
  const label = String(rawLabel).replace(/\s*[\[(]CC[\])]/gi, '').trim() || primary.track.language;

  if (aiSyncEnabled && (aiSyncState?.status === 'capturing' || aiSyncState?.status === 'analyzing')) {
    return { text: t('subStatusAiAnalyzing', [label], '$1 · AI Analyzing (AI)'), cls: 'is-loading' };
  }
  if (primary.status === 'loading') {
    const progress =
      primary.totalSegments > 0
        ? ` (${primary.loadedSegments}/${primary.totalSegments})`
        : '';
    return {
      text: t('subStatusLoading', [label, `${progress}${aiSuffix}`], '$1 · Loading$2'),
      cls: 'is-loading',
    };
  }
  if (primary.status === 'error') {
    return { text: t('subStatusError', [label, aiSuffix], '$1 · Load error$2'), cls: '' };
  }
  if (primary.alignmentSource === 'native') {
    return { text: t('subStatusAligned', [label, aiSuffix], '$1 · Aligned$2'), cls: 'is-ok' };
  }
  if (primary.alignmentSource === 'inherited') {
    return { text: t('subStatusInherited', [label, aiSuffix], '$1 · Inherited sync$2'), cls: 'is-ok' };
  }
  if (primary.alignmentSource === 'direct') {
    return { text: t('subStatusAligned', [label, aiSuffix], '$1 · Aligned$2'), cls: 'is-ok' };
  }
  if (primary.alignmentSource === 'estimated') {
    return { text: t('subStatusEstimated', [label, aiSuffix], '$1 · Estimated sync$2'), cls: 'is-est' };
  }
  return { text: t('subStatusReady', [label, aiSuffix], '$1 · Ready$2'), cls: 'is-ok' };
}

function findNearestCueIndex(cues, time) {
  if (!Array.isArray(cues) || cues.length === 0) return -1;
  if (!Number.isFinite(time) || time <= cues[0].start) return 0;

  let lo = 0;
  let hi = cues.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= time) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function findMatchingSecondaryText(secondaryCues, primaryCue) {
  if (!secondaryCues || secondaryCues.length === 0) return '';
  const mid = (primaryCue.start + primaryCue.end) / 2;
  let idx = cueIndexAt(secondaryCues, mid);
  if (idx === -1) {
    idx = cueIndexAt(secondaryCues, primaryCue.start + 0.05);
  }
  return idx >= 0 ? secondaryCues[idx].text : '';
}

function createSearchIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const circle = document.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '11');
  circle.setAttribute('cy', '11');
  circle.setAttribute('r', '7');
  const line = document.createElementNS(ns, 'line');
  line.setAttribute('x1', '16.65');
  line.setAttribute('y1', '16.65');
  line.setAttribute('x2', '21');
  line.setAttribute('y2', '21');
  svg.append(circle, line);
  return svg;
}

function createSyncIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const p1 = document.createElementNS(ns, 'path');
  p1.setAttribute('d', 'M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8');
  const p2 = document.createElementNS(ns, 'path');
  p2.setAttribute('d', 'M3 3v5h5');
  const p3 = document.createElementNS(ns, 'path');
  p3.setAttribute('d', 'M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16');
  const p4 = document.createElementNS(ns, 'path');
  p4.setAttribute('d', 'M16 16h5v5');
  svg.append(p1, p2, p3, p4);
  return svg;
}

function createStarIconSvg(filled = false) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', filled ? 'currentColor' : 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const poly = document.createElementNS(ns, 'polygon');
  poly.setAttribute(
    'points',
    '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2'
  );
  svg.appendChild(poly);
  return svg;
}

/**
 * Pure DOM (Trusted Types safe) renderer for primary cue text supporting
 * display-only chunk underlines and case-insensitive search <mark> highlights together.
 */
function renderCuePrimaryText(el, text, chunks, queryLower, isCurrentRow) {
  const src = String(text || '');
  const hasChunks = Array.isArray(chunks) && chunks.length > 0;
  const hasQuery = Boolean(queryLower);

  el.textContent = '';
  if (!hasChunks && !hasQuery) {
    el.textContent = src;
    return;
  }

  const len = src.length;
  if (len === 0) return;

  let chunkMask = null;
  if (hasChunks) {
    const tokens = tokenizeSubtitleText(src);
    const { tokens: mapped } = mapChunksToTokens(tokens, chunks);
    const spans = [];
    let offset = 0;
    let anyMarked = false;
    for (let i = 0; i < mapped.length; i++) {
      const tok = mapped[i];
      const start = offset;
      const end = offset + tok.text.length;
      spans.push({ tok, start, end });
      offset = end;
    }
    chunkMask = new Uint8Array(len);
    for (let i = 0; i < spans.length; i++) {
      const { tok, start, end } = spans[i];
      if (tok.chunkIndex >= 0) {
        chunkMask.fill(1, start, Math.min(len, end));
        anyMarked = true;
      } else if (tok.type === 'space' && i > 0 && i + 1 < spans.length) {
        const prevIdx = spans[i - 1].tok.chunkIndex;
        const nextIdx = spans[i + 1].tok.chunkIndex;
        if (prevIdx >= 0 && prevIdx === nextIdx) {
          chunkMask.fill(1, start, Math.min(len, end));
        }
      }
    }
    if (!anyMarked) chunkMask = null;
  }

  let searchMask = null;
  if (hasQuery) {
    const lower = src.toLowerCase();
    const qLen = queryLower.length;
    let pos = lower.indexOf(queryLower, 0);
    if (pos !== -1) {
      searchMask = new Uint8Array(len);
      while (pos !== -1) {
        searchMask.fill(1, pos, Math.min(len, pos + qLen));
        pos = lower.indexOf(queryLower, pos + qLen);
      }
    }
  }

  if (!chunkMask && !searchMask) {
    el.textContent = src;
    return;
  }

  const frag = document.createDocumentFragment();
  let runStart = 0;
  let prevChunk = chunkMask ? chunkMask[0] : 0;
  let prevSearch = searchMask ? searchMask[0] : 0;

  const flushRun = (start, end, isChunk, isSearch) => {
    const slice = src.slice(start, end);
    if (!isChunk && !isSearch) {
      frag.appendChild(document.createTextNode(slice));
    } else if (isSearch) {
      const mark = document.createElement('mark');
      mark.className = isCurrentRow ? 'dlp-search-mark is-current' : 'dlp-search-mark';
      if (isChunk) mark.classList.add('dlp-cue-chunk');
      mark.textContent = slice;
      frag.appendChild(mark);
    } else {
      const span = document.createElement('span');
      span.className = 'dlp-cue-chunk';
      span.textContent = slice;
      frag.appendChild(span);
    }
  };

  for (let i = 1; i < len; i++) {
    const curChunk = chunkMask ? chunkMask[i] : 0;
    const curSearch = searchMask ? searchMask[i] : 0;
    if (curChunk !== prevChunk || curSearch !== prevSearch) {
      flushRun(runStart, i, prevChunk === 1, prevSearch === 1);
      runStart = i;
      prevChunk = curChunk;
      prevSearch = curSearch;
    }
  }
  flushRun(runStart, len, prevChunk === 1, prevSearch === 1);
  el.appendChild(frag);
}

/**
 * Pure DOM (Trusted Types safe) case-insensitive text highlighter using <mark> nodes.
 */
function renderHighlightedText(el, text, queryLower, isCurrentRow) {
  el.textContent = '';
  if (!queryLower) {
    el.textContent = text;
    return;
  }
  const lower = text.toLowerCase();
  const qLen = queryLower.length;
  let cursor = 0;
  let pos = lower.indexOf(queryLower, cursor);
  if (pos === -1) {
    el.textContent = text;
    return;
  }
  const frag = document.createDocumentFragment();
  while (pos !== -1) {
    if (pos > cursor) {
      frag.appendChild(document.createTextNode(text.slice(cursor, pos)));
    }
    const mark = document.createElement('mark');
    mark.className = isCurrentRow ? 'dlp-search-mark is-current' : 'dlp-search-mark';
    mark.textContent = text.slice(pos, pos + qLen);
    frag.appendChild(mark);
    cursor = pos + qLen;
    pos = lower.indexOf(queryLower, cursor);
  }
  if (cursor < text.length) {
    frag.appendChild(document.createTextNode(text.slice(cursor)));
  }
  el.appendChild(frag);
}

export class SubtitlesTab {
  constructor({
    onSeekCue,
    onPlayBookmarkClip,
    onSyncCue,
    onResetSync,
    onRunAiSync,
    onToggleSecondaryInList,
    onChangeListTextSize,
    onToggleStar,
    onClearAllStars,
    onToggleBookmarkFilter,
  }) {
    this._onSeekCue = onSeekCue;
    this._onPlayBookmarkClip = onPlayBookmarkClip;
    this._onSyncCue = onSyncCue;
    this._onResetSync = onResetSync;
    this._onRunAiSync = onRunAiSync;
    this._onToggleSecondaryInList = onToggleSecondaryInList;
    this._onChangeListTextSize = onChangeListTextSize;
    this._onToggleStar = onToggleStar;
    this._onClearAllStars = onClearAllStars;
    this._onToggleBookmarkFilter = onToggleBookmarkFilter;
    this._listTextSize = 2;

    this._cuesSignature = '';
    this._lastGeneration = -1;
    this._primaryCues = [];
    this._primaryStatus = 'idle';
    this._secondaryCues = [];
    this._showSecondary = true;
    this._rowEls = [];
    this._rowTexts = []; // { cueId, primaryEl, primaryText, secEl, secText, bookmarkKey, starBtn, renderedChunkKey }
    this._activeIndex = -1;
    this._lastCurrentTime = 0;
    this._manualScrollUntil = 0;
    this._needsInitialScroll = true;
    this._justRebuiltCueList = false;
    this._pendingScroll = null; // { behavior: 'auto' | 'smooth', fallbackTime: number | null }
    this._pendingScrollRafId = 0;
    this._pendingScrollFrames = 0;
    this._initialRevealTimer = null;
    this._lastObservedScrollHeight = 0;
    this._lastInitialSnapAt = 0;
    this._resizeObserver = null;

    // Display-only chunk underline state
    this._chunkEnabled = false;
    this._chunkHighlights = {};
    this._chunkRevision = -1;

    // Bookmarks & filter state
    this._starredKeys = new Set();
    this._filterStarredOnly = false;
    this._emptyFilterEl = null;

    // Unified stacking status/notification state (progress, info, warn, error)
    this._noticeOrder = new Map(); // key -> arrival sequence
    this._noticeSeq = 0;
    this._dismissedNoticeSigs = new Map(); // key -> dismissed signature
    this._noticeAutoDismissTimers = new Map(); // key -> { signature, timerId }
    this._lastNoticeRenderSig = null;
    this._lastSyncSnapshot = null;

    // Subtitle find popup state (Cmd+F / Ctrl+F)
    this._findOpen = false;
    this._searchQuery = '';
    this._matchIndices = [];
    this._currentMatchPos = -1;

    this.el = document.createElement('div');
    this.el.className = 'dlp-panel is-active';
    this.el.setAttribute('role', 'tabpanel');

    // Find popup bar directly under the [자막] tab
    this._findBar = document.createElement('div');
    this._findBar.className = 'dlp-find-bar';
    this._findBar.setAttribute('role', 'search');

    const findInputWrap = document.createElement('div');
    findInputWrap.className = 'dlp-find-input-wrap';

    this._findInput = document.createElement('input');
    this._findInput.type = 'text';
    this._findInput.className = 'dlp-find-input';
    this._findInput.placeholder = t('subFindPlaceholder', undefined, 'Search subtitles…');
    this._findInput.autocomplete = 'off';
    this._findInput.spellcheck = false;
    this._findInput.setAttribute('aria-label', t('subFindAria', undefined, 'Search subtitle text'));

    this._findCountEl = document.createElement('span');
    this._findCountEl.className = 'dlp-find-count';
    this._findCountEl.textContent = '';

    findInputWrap.append(this._findInput, this._findCountEl);

    const findActions = document.createElement('div');
    findActions.className = 'dlp-find-actions';

    this._findPrevBtn = document.createElement('button');
    this._findPrevBtn.type = 'button';
    this._findPrevBtn.className = 'dlp-find-btn';
    this._findPrevBtn.textContent = '▲';
    this._findPrevBtn.title = t('subFindPrevTitle', undefined, 'Previous match (Shift+Enter)');
    this._findPrevBtn.setAttribute('aria-label', t('subFindPrevAria', undefined, 'Previous match'));
    this._findPrevBtn.addEventListener('click', () => this.stepSearch(-1));

    this._findNextBtn = document.createElement('button');
    this._findNextBtn.type = 'button';
    this._findNextBtn.className = 'dlp-find-btn';
    this._findNextBtn.textContent = '▼';
    this._findNextBtn.title = t('subFindNextTitle', undefined, 'Next match (Enter)');
    this._findNextBtn.setAttribute('aria-label', t('subFindNextAria', undefined, 'Next match'));
    this._findNextBtn.addEventListener('click', () => this.stepSearch(1));

    const findCloseBtn = document.createElement('button');
    findCloseBtn.type = 'button';
    findCloseBtn.className = 'dlp-find-btn dlp-find-close';
    findCloseBtn.textContent = '×';
    findCloseBtn.title = t('subFindCloseTitle', undefined, 'Close search (Esc)');
    findCloseBtn.setAttribute('aria-label', t('subFindCloseAria', undefined, 'Close search'));
    findCloseBtn.addEventListener('click', () => this.closeFind());

    findActions.append(this._findPrevBtn, this._findNextBtn, findCloseBtn);
    this._findBar.append(findInputWrap, findActions);

    this._findInput.addEventListener('input', () => {
      this._setSearchQuery(this._findInput.value, { scrollToFirst: true });
    });

    this._findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeFind();
      } else if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        this.stepSearch(e.shiftKey ? -1 : 1);
      }
    });

    // Toolbar
    const toolbar = document.createElement('div');
    toolbar.className = 'dlp-sub-toolbar';

    // Top row: left status badge (+ (AI)) | right controls (AI badge + subtle Find trigger)
    const topRow = document.createElement('div');
    topRow.className = 'dlp-sub-toolbar-row';

    this._statusBadge = document.createElement('div');
    this._statusBadge.className = 'dlp-status-badge';
    this._statusDot = document.createElement('span');
    this._statusDot.className = 'dlp-status-dot';
    this._statusText = document.createElement('span');
    this._statusText.textContent = t('subStatusWaiting', [''], 'Waiting for subtitles');
    this._statusBadge.append(this._statusDot, this._statusText);

    const rightControls = document.createElement('div');
    rightControls.className = 'dlp-sub-toolbar-right';

    this._aiDeltaBtn = document.createElement('button');
    this._aiDeltaBtn.type = 'button';
    this._aiDeltaBtn.className = 'dlp-ai-delta-badge';
    this._aiDeltaBtn.title = t('subAiBtnResyncTitle', undefined, 'Click to re-run AI Auto-Sync at current time');
    this._aiDeltaBtn.style.display = 'none';
    this._aiDeltaBtn.addEventListener('click', () => {
      if (this._onRunAiSync) this._onRunAiSync();
    });

    this._findToggleBtn = document.createElement('button');
    this._findToggleBtn.type = 'button';
    this._findToggleBtn.className = 'dlp-find-trigger-btn';
    this._findToggleBtn.title = t('subFindToggleTitle', undefined, 'Search subtitles (⌘F / Ctrl+F)');
    this._findToggleBtn.setAttribute('aria-label', t('subFindToggleAria', undefined, 'Search subtitles'));
    this._findToggleBtn.appendChild(createSearchIconSvg());
    this._findToggleBtn.addEventListener('click', () => {
      if (this._findOpen) {
        this.closeFind();
      } else {
        this.openFind();
      }
    });

    this._starFilterBtn = document.createElement('button');
    this._starFilterBtn.type = 'button';
    this._starFilterBtn.className = 'dlp-find-trigger-btn dlp-star-filter-btn';
    this._starFilterBtn.setAttribute('aria-pressed', 'false');
    this._starFilterBtn.setAttribute('aria-label', t('subStarFilterAria', undefined, 'Show bookmarked subtitles only'));
    this._starFilterBtn.title = t('subStarFilterTitleOff', ['0', ''], 'Show bookmarks only (0)');
    this._starFilterBtn.appendChild(createStarIconSvg(false));
    this._starFilterBtn.addEventListener('click', (e) => {
      if (e.altKey) {
        e.preventDefault();
        if (this._starredKeys.size > 0) {
          const wasFiltered = this._filterStarredOnly;
          this._filterStarredOnly = false;
          if (this._onToggleBookmarkFilter) this._onToggleBookmarkFilter(false);
          if (this._onClearAllStars) this._onClearAllStars();
          if (wasFiltered && !(this._findOpen && this._searchQuery)) {
            this._manualScrollUntil = 0;
            this.scrollToActive('auto', this._lastCurrentTime);
          }
        }
        return;
      }
      this._filterStarredOnly = !this._filterStarredOnly;
      if (this._onToggleBookmarkFilter) {
        this._onToggleBookmarkFilter(this._filterStarredOnly);
      }
      this._applyStarStatesAndFilter();
      if (this._findOpen && this._searchQuery) {
        this._applySearchMatches({ scrollToCurrent: true, resetPos: true });
      } else if (!this._filterStarredOnly) {
        // Returning from starred-only filter to full list: snap immediately back to current playback cue
        this._manualScrollUntil = 0;
        this.scrollToActive('auto', this._lastCurrentTime);
      } else {
        this._revealAfterInitialScroll();
        this._scrollEl.scrollTop = 0;
      }
    });

    // Compact 3-step subtitle list text size slider (1: small, 2: default, 3: large)
    this._sizeWrap = document.createElement('label');
    this._sizeWrap.className = 'dlp-list-size-wrap';
    const sizeIcon = document.createElement('span');
    sizeIcon.className = 'dlp-list-size-icon';
    sizeIcon.textContent = 'Aa';
    sizeIcon.setAttribute('aria-hidden', 'true');

    this._sizeRange = document.createElement('input');
    this._sizeRange.type = 'range';
    this._sizeRange.className = 'dlp-list-size-range';
    this._sizeRange.min = '1';
    this._sizeRange.max = '3';
    this._sizeRange.step = '1';
    this._sizeRange.value = '2';
    this._sizeRange.setAttribute('aria-label', t('subListSizeAria', undefined, 'Subtitle list text size'));
    this._sizeRange.addEventListener('input', () => {
      const nextSize = Math.min(3, Math.max(1, Math.round(Number(this._sizeRange.value) || 2)));
      this._applyListTextSize(nextSize);
      if (this._onChangeListTextSize) {
        this._onChangeListTextSize(nextSize);
      }
    });
    this._sizeWrap.append(sizeIcon, this._sizeRange);

    rightControls.append(this._aiDeltaBtn, this._sizeWrap, this._findToggleBtn, this._starFilterBtn);
    topRow.append(this._statusBadge, rightControls);

    toolbar.append(topRow);

    // Unified sequential notification/status stack directly below the toolbar divider
    // Houses active progress (Chunk / AI Sync) + dismissible alerts, warnings, errors & manual sync notices
    this._noticeStackEl = document.createElement('div');
    this._noticeStackEl.className = 'dlp-notice-stack';
    this._noticeStackEl.setAttribute('aria-live', 'polite');

    // Scrollable list container
    this._scrollEl = document.createElement('div');
    this._scrollEl.className = 'dlp-scroll';

    const markManualScroll = () => {
      this._manualScrollUntil = Date.now() + MANUAL_SCROLL_COOLDOWN_MS;
    };
    this._scrollEl.addEventListener('wheel', markManualScroll, { passive: true });
    this._scrollEl.addEventListener('touchstart', markManualScroll, { passive: true });
    this._scrollEl.addEventListener('pointerdown', markManualScroll, { passive: true });

    this._listEl = document.createElement('div');
    this._listEl.className = 'dlp-cue-list dlp-list-size-2';
    this._scrollEl.appendChild(this._listEl);
    this._applyListTextSize(2);

    // Body wrapper keeps scroll list fixed in place while find bar floats over the top
    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'dlp-sub-body';
    bodyWrap.append(this._findBar, this._scrollEl);

    this.el.append(toolbar, this._noticeStackEl, bodyWrap);

    if (typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver(() => {
        this._handleScrollViewportResize();
      });
      this._resizeObserver.observe(this._scrollEl);
    }
  }

  hasPendingInitialScroll() {
    return Boolean(this._needsInitialScroll || this._pendingScroll);
  }

  destroy() {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    this._cancelPendingScrollRetry();
    this._revealAfterInitialScroll();
    for (const key of Array.from(this._noticeAutoDismissTimers.keys())) {
      this._clearNoticeAutoDismissTimer(key);
    }
  }

  isFindOpen() {
    return this._findOpen;
  }

  _applyListTextSize(level) {
    const clamped = Math.min(3, Math.max(1, Math.round(Number(level) || 2)));
    this._listTextSize = clamped;
    if (this._sizeRange && String(this._sizeRange.value) !== String(clamped)) {
      this._sizeRange.value = String(clamped);
    }
    if (this._listEl) {
      this._listEl.classList.toggle('dlp-list-size-1', clamped === 1);
      this._listEl.classList.toggle('dlp-list-size-2', clamped === 2);
      this._listEl.classList.toggle('dlp-list-size-3', clamped === 3);
    }
    if (this._sizeWrap) {
      const sizeLabels = {
        1: t('subListSizeSmall', undefined, 'Small'),
        2: t('subListSizeDefault', undefined, 'Default'),
        3: t('subListSizeLarge', undefined, 'Large'),
      };
      this._sizeWrap.title = t(
        'subListSizeTitle',
        [sizeLabels[clamped] || sizeLabels[2]],
        'Subtitle list text size: $1'
      );
    }
  }

  openFind() {
    this._revealAfterInitialScroll();
    this._findOpen = true;
    this._findBar.classList.add('is-open');
    this._findToggleBtn.classList.add('is-active');

    // If the user highlighted a word/phrase in the subtitle list before pressing Cmd+F, pre-fill it!
    const selText =
      typeof window !== 'undefined' && window.getSelection
        ? window.getSelection().toString().trim()
        : '';
    if (selText && selText.length <= 60 && !selText.includes('\n')) {
      this._findInput.value = selText;
      this._setSearchQuery(selText, { scrollToFirst: true });
    } else if (this._searchQuery) {
      this._applySearchMatches({ scrollToCurrent: false });
    } else {
      this._updateFindCounter();
    }

    requestAnimationFrame(() => {
      this._findInput.focus();
      this._findInput.select();
    });
  }

  closeFind() {
    if (!this._findOpen) return;
    this._findOpen = false;
    this._findBar.classList.remove('is-open');
    this._findToggleBtn.classList.remove('is-active');
    this._clearSearchHighlights();
    this._matchIndices = [];
    this._currentMatchPos = -1;
    this._updateFindCounter();
  }

  _setSearchQuery(rawQuery, { scrollToFirst = true } = {}) {
    this._searchQuery = String(rawQuery || '').trim();
    this._applySearchMatches({ scrollToCurrent: scrollToFirst, resetPos: true });
  }

  stepSearch(delta) {
    if (!this._findOpen || this._matchIndices.length === 0) return;
    const len = this._matchIndices.length;
    const nextPos =
      this._currentMatchPos < 0
        ? delta >= 0
          ? 0
          : len - 1
        : (this._currentMatchPos + delta + len) % len;
    this._setCurrentMatchPos(nextPos, true);
  }

  _getActiveChunksForCue(cueId) {
    if (!this._chunkEnabled || !cueId || !this._chunkHighlights) return null;
    const list = this._chunkHighlights[cueId];
    return Array.isArray(list) && list.length > 0 ? list : null;
  }

  _serializeChunksKey(chunks) {
    if (!Array.isArray(chunks) || chunks.length === 0) return '';
    return chunks.map((c) => c?.surface || '').join('\x1f');
  }

  _applyChunkUnderlines() {
    const qLower = this._findOpen && this._searchQuery ? this._searchQuery.toLowerCase() : '';
    const matchSet = qLower ? new Set(this._matchIndices) : null;
    const currentRowIdx =
      qLower && this._currentMatchPos >= 0 ? this._matchIndices[this._currentMatchPos] : -1;

    for (let i = 0; i < this._rowTexts.length; i++) {
      const meta = this._rowTexts[i];
      if (!meta) continue;
      const chunks = this._getActiveChunksForCue(meta.cueId);
      const nextKey = this._serializeChunksKey(chunks);
      if (nextKey === meta.renderedChunkKey) continue;
      meta.renderedChunkKey = nextKey;
      const rowQuery = matchSet && matchSet.has(i) ? qLower : '';
      renderCuePrimaryText(meta.primaryEl, meta.primaryText, chunks, rowQuery, i === currentRowIdx);
    }
  }

  _clearSearchHighlights() {
    for (let i = 0; i < this._rowEls.length; i++) {
      const row = this._rowEls[i];
      const meta = this._rowTexts[i];
      row.classList.remove('is-search-match', 'is-search-current');
      if (meta) {
        const chunks = this._getActiveChunksForCue(meta.cueId);
        meta.renderedChunkKey = this._serializeChunksKey(chunks);
        renderCuePrimaryText(meta.primaryEl, meta.primaryText, chunks, '', false);
        if (meta.secEl) meta.secEl.textContent = meta.secText;
      }
    }
  }

  _applySearchMatches({ scrollToCurrent = false, resetPos = false } = {}) {
    const qLower = this._findOpen ? this._searchQuery.toLowerCase() : '';
    if (!qLower) {
      this._clearSearchHighlights();
      this._matchIndices = [];
      this._currentMatchPos = -1;
      this._updateFindCounter();
      return;
    }

    const matches = [];
    for (let i = 0; i < this._rowTexts.length; i++) {
      if (this._rowEls[i]?.classList.contains('is-filtered-out')) continue;
      const meta = this._rowTexts[i];
      const hitPrimary = meta.primaryText.toLowerCase().includes(qLower);
      const hitSec = Boolean(meta.secText && meta.secText.toLowerCase().includes(qLower));
      if (hitPrimary || hitSec) {
        matches.push(i);
      }
    }

    this._matchIndices = matches;
    if (matches.length === 0) {
      this._currentMatchPos = -1;
      this._clearSearchHighlights();
      this._updateFindCounter();
      return;
    }

    if (resetPos || this._currentMatchPos < 0 || this._currentMatchPos >= matches.length) {
      // Start at the first match at or after the currently active cue (wraps to 0 if none after)
      const nearIdx = matches.findIndex((rowIdx) => rowIdx >= Math.max(0, this._activeIndex));
      this._currentMatchPos = nearIdx >= 0 ? nearIdx : 0;
    }

    this._renderSearchHighlights(qLower);
    this._updateFindCounter();

    if (scrollToCurrent && this._currentMatchPos >= 0) {
      this.scrollToIndex(this._matchIndices[this._currentMatchPos], 'smooth');
    }
  }

  _setCurrentMatchPos(pos, shouldScroll) {
    if (pos < 0 || pos >= this._matchIndices.length) return;
    const prevRowIdx =
      this._currentMatchPos >= 0 ? this._matchIndices[this._currentMatchPos] : -1;
    this._currentMatchPos = pos;
    const nextRowIdx = this._matchIndices[pos];
    const qLower = this._searchQuery.toLowerCase();

    if (prevRowIdx >= 0 && prevRowIdx !== nextRowIdx && this._rowEls[prevRowIdx]) {
      this._rowEls[prevRowIdx].classList.remove('is-search-current');
      const prevMeta = this._rowTexts[prevRowIdx];
      if (prevMeta) {
        const prevChunks = this._getActiveChunksForCue(prevMeta.cueId);
        renderCuePrimaryText(prevMeta.primaryEl, prevMeta.primaryText, prevChunks, qLower, false);
        if (prevMeta.secEl) renderHighlightedText(prevMeta.secEl, prevMeta.secText, qLower, false);
      }
    }

    if (this._rowEls[nextRowIdx]) {
      this._rowEls[nextRowIdx].classList.add('is-search-current');
      const nextMeta = this._rowTexts[nextRowIdx];
      if (nextMeta) {
        const nextChunks = this._getActiveChunksForCue(nextMeta.cueId);
        renderCuePrimaryText(nextMeta.primaryEl, nextMeta.primaryText, nextChunks, qLower, true);
        if (nextMeta.secEl) renderHighlightedText(nextMeta.secEl, nextMeta.secText, qLower, true);
      }
    }

    this._updateFindCounter();
    if (shouldScroll) {
      this.scrollToIndex(nextRowIdx, 'smooth');
    }
  }

  _renderSearchHighlights(qLower) {
    const matchSet = new Set(this._matchIndices);
    const currentRowIdx =
      this._currentMatchPos >= 0 ? this._matchIndices[this._currentMatchPos] : -1;

    for (let i = 0; i < this._rowEls.length; i++) {
      const row = this._rowEls[i];
      const meta = this._rowTexts[i];
      const isMatch = matchSet.has(i);
      const isCurrent = i === currentRowIdx;

      row.classList.toggle('is-search-match', isMatch);
      row.classList.toggle('is-search-current', isCurrent);

      if (meta) {
        const chunks = this._getActiveChunksForCue(meta.cueId);
        meta.renderedChunkKey = this._serializeChunksKey(chunks);
        if (isMatch) {
          renderCuePrimaryText(meta.primaryEl, meta.primaryText, chunks, qLower, isCurrent);
          if (meta.secEl) {
            renderHighlightedText(meta.secEl, meta.secText, qLower, isCurrent);
          }
        } else {
          renderCuePrimaryText(meta.primaryEl, meta.primaryText, chunks, '', false);
          if (meta.secEl) meta.secEl.textContent = meta.secText;
        }
      }
    }
  }

  _updateFindCounter() {
    if (!this._findOpen || !this._searchQuery) {
      this._findCountEl.textContent = '';
      this._findCountEl.classList.remove('is-empty');
      this._findPrevBtn.disabled = true;
      this._findNextBtn.disabled = true;
      return;
    }
    const total = this._matchIndices.length;
    if (total === 0) {
      this._findCountEl.textContent = '0 / 0';
      this._findCountEl.classList.add('is-empty');
      this._findPrevBtn.disabled = true;
      this._findNextBtn.disabled = true;
    } else {
      this._findCountEl.textContent = `${this._currentMatchPos + 1} / ${total}`;
      this._findCountEl.classList.remove('is-empty');
      this._findPrevBtn.disabled = false;
      this._findNextBtn.disabled = false;
    }
  }

  sync({
    adapterState,
    settings,
    aiNeedsSessionPermission = false,
    starredKeys = null,
    currentTime = null,
    bookmarkFilterActive = null,
    chunkProgress = null,
    chunkHighlights = null,
    chunkRevision = null,
  }) {
    const primary = adapterState.primary;
    const secondary = adapterState.secondary;
    const manualOffset = Number(adapterState.manualSyncOffset || 0);
    const aiSyncEnabled = Boolean(settings?.aiSync?.enabled);
    const aiSyncState = adapterState.aiSync || {};
    this._showSecondary = Boolean(settings.showSecondaryInList);
    const nextListSize = Math.min(3, Math.max(1, Math.round(Number(settings?.listTextSize) || 2)));
    this._applyListTextSize(nextListSize);

    const nextChunkEnabled = Boolean(settings?.chunkEnabled);
    const hasNewChunkHighlightsObj = Boolean(
      chunkHighlights &&
        typeof chunkHighlights === 'object' &&
        chunkHighlights !== this._chunkHighlights
    );
    const chunkHighlightsChanged =
      nextChunkEnabled !== this._chunkEnabled ||
      hasNewChunkHighlightsObj ||
      (typeof chunkRevision === 'number' && chunkRevision !== this._chunkRevision);
    this._chunkEnabled = nextChunkEnabled;
    if (chunkHighlights && typeof chunkHighlights === 'object') {
      this._chunkHighlights = chunkHighlights;
    }
    if (typeof chunkRevision === 'number') {
      this._chunkRevision = chunkRevision;
    }

    if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
      this._lastCurrentTime = currentTime;
    }

    if (starredKeys instanceof Set) {
      this._starredKeys = starredKeys;
    } else if (Array.isArray(starredKeys)) {
      this._starredKeys = new Set(starredKeys);
    }

    // Reset starred-only filter on episode/generation change so next episode never appears unexpectedly blank
    const gen = Number(adapterState.generation || 0);
    if (this._lastGeneration !== -1 && gen !== this._lastGeneration) {
      this._filterStarredOnly = false;
    }
    if (gen !== this._lastGeneration) {
      this._needsInitialScroll = true;
    }
    this._lastGeneration = gen;

    // Sync filter state toggled via in-page hotkey (KeyV) from content script
    let filterChangedExternally = false;
    if (typeof bookmarkFilterActive === 'boolean' && bookmarkFilterActive !== this._filterStarredOnly) {
      this._filterStarredOnly = bookmarkFilterActive;
      filterChangedExternally = true;
    }

    // Left status badge (+ dynamic "(AI)" suffix) — borderless dot + text for clean visual consistency
    const badge = formatAlignmentBadge(primary, aiSyncEnabled, aiSyncState);
    this._statusText.textContent = badge.text;
    this._statusDot.className = `dlp-status-dot ${badge.cls}`.trim();

    // Right 0.01s AI start/end delta readout / action button (height matches adjacent icon buttons)
    if (aiSyncEnabled) {
      this._aiDeltaBtn.style.display = 'inline-flex';
      this._aiDeltaBtn.classList.remove('is-synced', 'is-error');
      if (aiSyncState.status === 'capturing') {
        this._aiDeltaBtn.textContent = t('subAiBtnCapturing', undefined, 'Capturing…');
      } else if (aiSyncState.status === 'analyzing') {
        this._aiDeltaBtn.textContent = t('subAiBtnAnalyzing', undefined, 'Analyzing…');
      } else if (aiSyncState.status === 'error') {
        this._aiDeltaBtn.textContent = t('subAiBtnRetry', undefined, 'Retry');
        this._aiDeltaBtn.title = t('subAiBtnRetryTitle', undefined, 'Click to retry AI Auto-Sync');
        this._aiDeltaBtn.classList.add('is-error');
      } else if (aiSyncState.active) {
        this._aiDeltaBtn.textContent = t(
          'subAiBtnSynced',
          [formatDelta001(aiSyncState.startOffset)],
          'AI Sync $1'
        );
        this._aiDeltaBtn.title = t('subAiBtnResyncTitle', undefined, 'Click to re-run AI Auto-Sync at current time');
        this._aiDeltaBtn.classList.add('is-synced');
      } else if (aiNeedsSessionPermission) {
        this._aiDeltaBtn.textContent = t('subAiBtnAllowAudio', undefined, 'Allow Audio');
        this._aiDeltaBtn.title = t(
          'subAiBtnAllowAudioTitle',
          undefined,
          'Grant 1-time tab audio access in this browser session to run automatically on future episodes'
        );
      } else {
        this._aiDeltaBtn.textContent = t('subAiBtnRun', undefined, 'Run AI Sync');
        this._aiDeltaBtn.title = t('subAiBtnRunTitle', undefined, 'Click to run AI Auto-Sync at current time');
      }
    } else {
      this._aiDeltaBtn.style.display = 'none';
    }

    // Build and render unified sequential status/alert stack below the divider
    this._lastSyncSnapshot = {
      settings,
      adapterState,
      chunkProgress,
      manualOffset,
      aiSyncEnabled,
      aiSyncState,
    };
    this._renderNoticeStack(this._lastSyncSnapshot);

    // Secondary inline toggle is rendered as a persistent dismissible bar inside _noticeStackEl
    const hasSecondary = Boolean(secondary && secondary.track && secondary.cues.length > 0);

    const pCues = primary?.cues || [];
    const sCues = hasSecondary && this._showSecondary ? secondary.cues : [];

    const firstCue = pCues[0];
    const lastCue = pCues[pCues.length - 1];
    const sig = [
      adapterState.generation,
      primary?.track?.id || '',
      primary?.alignmentSource || '',
      manualOffset.toFixed(3),
      aiSyncEnabled ? '1' : '0',
      aiSyncState.enabled ? '1' : '0',
      aiSyncState.active ? `${Number(aiSyncState.startOffset).toFixed(2)}:${Number(aiSyncState.endOffset).toFixed(2)}` : '0',
      pCues.length,
      firstCue?.id || '',
      Number.isFinite(firstCue?.start) ? firstCue.start.toFixed(3) : '',
      lastCue?.id || '',
      Number.isFinite(lastCue?.start) ? lastCue.start.toFixed(3) : '',
      secondary?.track?.id || '',
      sCues.length,
      this._showSecondary ? '1' : '0',
    ].join('|');

    this._primaryStatus = primary?.status || 'idle';

    if (sig !== this._cuesSignature) {
      if (this._primaryCues.length === 0 && pCues.length > 0) {
        this._needsInitialScroll = true;
      }
      this._cuesSignature = sig;
      this._primaryCues = pCues;
      this._secondaryCues = sCues;
      this._renderCueList(primary);
    } else {
      if (chunkHighlightsChanged) {
        this._applyChunkUnderlines();
      }
      this._applyStarStatesAndFilter();
      if ((this._filterStarredOnly || filterChangedExternally) && this._findOpen && this._searchQuery) {
        this._applySearchMatches({ scrollToCurrent: false });
      }
      if (filterChangedExternally && !(this._findOpen && this._searchQuery)) {
        if (!this._filterStarredOnly) {
          this._manualScrollUntil = 0;
          this.scrollToActive('auto', this._lastCurrentTime);
        } else {
          this._revealAfterInitialScroll();
          this._scrollEl.scrollTop = 0;
        }
      }
    }
  }

  _updateStarFilterButton(starredCount) {
    const active = this._filterStarredOnly;
    this._starFilterBtn.classList.toggle('is-active', active);
    this._starFilterBtn.classList.toggle('has-stars', starredCount > 0);
    this._starFilterBtn.setAttribute('aria-pressed', String(active));
    const clearHint = starredCount > 0 ? t('subStarClearHint', undefined, ' · Alt/Opt+Click: Clear all') : '';
    this._starFilterBtn.title = active
      ? t('subStarFilterTitleOn', [starredCount, clearHint], 'Show all subtitles ($1 bookmarks)$2')
      : t('subStarFilterTitleOff', [starredCount, clearHint], 'Show bookmarks only ($1)$2');
    this._starFilterBtn.textContent = '';
    this._starFilterBtn.appendChild(createStarIconSvg(active));
  }

  _applyStarStatesAndFilter() {
    let starredInListCount = 0;

    for (let i = 0; i < this._rowEls.length; i++) {
      const row = this._rowEls[i];
      const meta = this._rowTexts[i];
      if (!row || !meta) continue;
      const isStarred = Boolean(meta.bookmarkKey && this._starredKeys.has(meta.bookmarkKey));
      if (isStarred) starredInListCount += 1;

      const wasStarred = meta.starBtn.classList.contains('is-starred');
      if (isStarred !== wasStarred) {
        meta.starBtn.classList.toggle('is-starred', isStarred);
        meta.starBtn.setAttribute('aria-pressed', String(isStarred));
        meta.starBtn.title = isStarred
          ? t('subStarRemove', undefined, 'Remove bookmark')
          : t('subStarAdd', undefined, 'Add bookmark');
        meta.starBtn.textContent = '';
        meta.starBtn.appendChild(createStarIconSvg(isStarred));
      }

      const filteredOut = this._filterStarredOnly && !isStarred;
      row.classList.toggle('is-filtered-out', filteredOut);
    }

    const displayCount = this._rowEls.length > 0 ? starredInListCount : this._starredKeys.size;
    this._updateStarFilterButton(displayCount);

    if (this._emptyFilterEl) {
      const showEmptyFilter =
        this._filterStarredOnly && this._primaryCues.length > 0 && starredInListCount === 0;
      this._emptyFilterEl.style.display = showEmptyFilter ? 'block' : 'none';
    }
  }

  _renderCueList(primary) {
    const prevScrollTop = this._scrollEl.scrollTop;
    this._listEl.textContent = '';
    this._rowEls = [];
    this._rowTexts = [];
    this._emptyFilterEl = null;
    this._activeIndex = -1;

    if (!this._primaryCues.length) {
      this._revealAfterInitialScroll();
      const empty = document.createElement('div');
      empty.className = 'dlp-empty';
      if (primary?.status === 'loading') {
        empty.textContent = t('subEmptyLoading', undefined, 'Loading subtitles…');
      } else {
        empty.textContent = t(
          'subEmptyNone',
          undefined,
          'No primary subtitles detected yet.\nSubtitles will load automatically once playback starts.'
        );
      }
      this._listEl.appendChild(empty);
      this._updateStarFilterButton(this._starredKeys.size);
      if (this._findOpen && this._searchQuery) {
        this._applySearchMatches({ scrollToCurrent: false });
      }
      return;
    }

    const frag = document.createDocumentFragment();
    for (let i = 0; i < this._primaryCues.length; i++) {
      const cue = this._primaryCues[i];
      const bookmarkKey = cueBookmarkKey(cue);
      const isStarred = Boolean(bookmarkKey && this._starredKeys.has(bookmarkKey));

      const row = document.createElement('div');
      row.className = 'dlp-cue-row';
      row.dataset.index = String(i);

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'dlp-cue-main';

      const timeColEl = document.createElement('span');
      timeColEl.className = 'dlp-cue-time-col';

      const timeEl = document.createElement('span');
      timeEl.className = 'dlp-cue-time';
      timeEl.textContent = formatTimestampPrecise(cue.start);
      timeColEl.appendChild(timeEl);

      const baseStart = Number.isFinite(cue.baseStart) ? cue.baseStart : cue.start;
      if (Math.abs(cue.start - baseStart) >= 0.005) {
        const origTimeEl = document.createElement('span');
        origTimeEl.className = 'dlp-cue-time-orig';
        origTimeEl.textContent = formatTimestampPrecise(baseStart);
        origTimeEl.title = t('subOrigTimeTitle', undefined, 'Original timeline');
        timeColEl.appendChild(origTimeEl);
      }

      const textsEl = document.createElement('span');
      textsEl.className = 'dlp-cue-texts';

      const primaryEl = document.createElement('span');
      primaryEl.className = 'dlp-cue-primary';
      const chunks = this._getActiveChunksForCue(cue.id);
      const renderedChunkKey = this._serializeChunksKey(chunks);
      renderCuePrimaryText(primaryEl, cue.text, chunks, '', false);
      textsEl.appendChild(primaryEl);

      let secEl = null;
      let secText = '';
      if (this._secondaryCues.length > 0) {
        secText = findMatchingSecondaryText(this._secondaryCues, cue);
        if (secText) {
          secEl = document.createElement('span');
          secEl.className = 'dlp-cue-secondary';
          secEl.textContent = secText;
          textsEl.appendChild(secEl);
        }
      }

      mainBtn.append(timeColEl, textsEl);
      mainBtn.addEventListener('click', () => {
        const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
        if (sel && sel.toString().trim().length > 0) return;
        this._manualScrollUntil = 0;
        this.setActiveIndex(i, true, cue.start);
        if (this._filterStarredOnly && this._onPlayBookmarkClip) {
          const clip = computeBookmarkClipRange(this._primaryCues, i, this._starredKeys);
          if (clip) {
            this._onPlayBookmarkClip(clip);
            return;
          }
        }
        this._onSeekCue(cue);
      });

      const actionsEl = document.createElement('div');
      actionsEl.className = 'dlp-cue-actions';

      const syncBtn = document.createElement('button');
      syncBtn.type = 'button';
      syncBtn.className = 'dlp-cue-sync-btn';
      syncBtn.title = t('subCueSyncTitle', undefined, 'Align all subtitles to current video time using this line');
      syncBtn.setAttribute('aria-label', t('subCueSyncAria', undefined, 'Sync subtitles to this line'));
      syncBtn.appendChild(createSyncIconSvg());
      syncBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this._onSyncCue) this._onSyncCue(cue);
      });

      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = isStarred ? 'dlp-cue-star-btn is-starred' : 'dlp-cue-star-btn';
      const starLabel = isStarred
        ? t('subStarRemove', undefined, 'Remove bookmark')
        : t('subStarAdd', undefined, 'Add bookmark');
      starBtn.title = starLabel;
      starBtn.setAttribute('aria-label', starLabel);
      starBtn.setAttribute('aria-pressed', String(isStarred));
      starBtn.appendChild(createStarIconSvg(isStarred));
      starBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this._onToggleStar && bookmarkKey) {
          this._onToggleStar(bookmarkKey);
        }
      });

      actionsEl.append(syncBtn, starBtn);
      row.append(mainBtn, actionsEl);
      this._rowEls.push(row);
      this._rowTexts.push({
        cueId: cue.id,
        primaryEl,
        primaryText: cue.text,
        secEl,
        secText,
        bookmarkKey,
        starBtn,
        renderedChunkKey,
      });
      frag.appendChild(row);
    }

    const emptyFilter = document.createElement('div');
    emptyFilter.className = 'dlp-empty dlp-empty-filter';
    emptyFilter.textContent = t(
      'subEmptyBookmarks',
      undefined,
      'No bookmarked subtitles yet.\nClick the ☆ icon on any line to save it.'
    );
    emptyFilter.style.display = 'none';
    this._emptyFilterEl = emptyFilter;
    frag.appendChild(emptyFilter);

    this._listEl.appendChild(frag);
    this._applyStarStatesAndFilter();
    this._justRebuiltCueList = true;

    if (prevScrollTop > 0 && !this._needsInitialScroll) {
      this._scrollEl.scrollTop = prevScrollTop;
    }
    if (this._findOpen && this._searchQuery) {
      this._applySearchMatches({ scrollToCurrent: false });
    }
  }

  _hideForInitialPositioning() {
    if (typeof requestAnimationFrame !== 'function') return;
    if (!this._listEl.classList.contains('is-initial-positioning')) {
      this._listEl.classList.add('is-initial-positioning');
    }
    if (!this._initialRevealTimer) {
      this._initialRevealTimer = setTimeout(() => {
        this._initialRevealTimer = null;
        this._listEl.classList.remove('is-initial-positioning');
      }, 120);
    }
  }

  _revealAfterInitialScroll() {
    if (this._initialRevealTimer) {
      clearTimeout(this._initialRevealTimer);
      this._initialRevealTimer = null;
    }
    this._listEl.classList.remove('is-initial-positioning');
  }

  _cancelPendingScrollRetry() {
    if (this._pendingScrollRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this._pendingScrollRafId);
    }
    this._pendingScrollRafId = 0;
    this._pendingScrollFrames = 0;
  }

  _schedulePendingScroll(behavior = 'auto', fallbackTime = null) {
    const resolvedTime = Number.isFinite(fallbackTime) ? fallbackTime : this._lastCurrentTime;
    const nextBehavior =
      this._pendingScroll?.behavior === 'auto' || this._needsInitialScroll ? 'auto' : behavior;
    this._pendingScroll = {
      behavior: nextBehavior,
      fallbackTime: resolvedTime,
    };

    if (
      typeof requestAnimationFrame !== 'function' ||
      this._pendingScrollRafId ||
      this._pendingScrollFrames >= 30
    ) {
      return;
    }

    const tick = () => {
      this._pendingScrollRafId = 0;
      if (!this._pendingScroll) return;
      this._pendingScrollFrames += 1;
      const pending = this._pendingScroll;
      const ok = this.scrollToActive(pending.behavior, pending.fallbackTime);
      if (!ok && this._pendingScrollFrames >= 30) {
        this._revealAfterInitialScroll();
      }
    };
    this._pendingScrollRafId = requestAnimationFrame(tick);
  }

  _isActiveOrNearestRowNearViewport(viewportHeight) {
    const idx =
      this._activeIndex >= 0
        ? this._activeIndex
        : findNearestCueIndex(this._primaryCues, this._lastCurrentTime);
    const row = idx >= 0 ? this._rowEls[idx] : null;
    if (!row) return false;
    if (
      typeof this._scrollEl.getBoundingClientRect === 'function' &&
      typeof row.getBoundingClientRect === 'function'
    ) {
      const sRect = this._scrollEl.getBoundingClientRect();
      const rRect = row.getBoundingClientRect();
      if (sRect.height > 0 && rRect.height > 0) {
        const margin = Math.max(80, viewportHeight * 0.35);
        return rRect.bottom >= sRect.top - margin && rRect.top <= sRect.bottom + margin;
      }
    }
    return true;
  }

  _handleScrollViewportResize() {
    const h = this._scrollEl.clientHeight;
    if (!(h > 0)) return;
    const prevH = this._lastObservedScrollHeight;
    this._lastObservedScrollHeight = h;

    if (this._pendingScroll || this._needsInitialScroll) {
      if (
        this._primaryCues.length > 0 &&
        !this._filterStarredOnly &&
        !(this._findOpen && this._searchQuery.length > 0)
      ) {
        const pendingTime = this._pendingScroll?.fallbackTime ?? this._lastCurrentTime;
        this.scrollToActive('auto', pendingTime);
      } else {
        this._revealAfterInitialScroll();
      }
      return;
    }

    // Re-center cleanly when viewport height shifts (e.g. notice bar added/dismissed or panel resized)
    if (
      prevH > 0 &&
      Math.abs(h - prevH) >= 8 &&
      this._primaryCues.length > 0 &&
      !this._filterStarredOnly &&
      !(this._findOpen && this._searchQuery.length > 0) &&
      Date.now() > this._manualScrollUntil &&
      (Date.now() - this._lastInitialSnapAt < 1500 || this._isActiveOrNearestRowNearViewport(prevH))
    ) {
      this.scrollToActive('auto', this._lastCurrentTime);
    }
  }

  setActiveIndex(index, isDrawerOpen, currentTime = null) {
    if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
      this._lastCurrentTime = currentTime;
    }
    const pauseAutoScrollForFind = this._findOpen && this._searchQuery.length > 0;
    const forceAutoSnap = Boolean(
      this._needsInitialScroll || this._pendingScroll || this._justRebuiltCueList
    );

    if (index === this._activeIndex) {
      if (
        forceAutoSnap &&
        isDrawerOpen &&
        this._primaryCues.length > 0 &&
        !pauseAutoScrollForFind &&
        !this._filterStarredOnly &&
        Date.now() > this._manualScrollUntil
      ) {
        this._justRebuiltCueList = false;
        this.scrollToActive('auto', this._lastCurrentTime);
      }
      return;
    }

    if (this._activeIndex >= 0 && this._rowEls[this._activeIndex]) {
      this._rowEls[this._activeIndex].classList.remove('is-active');
    }
    this._activeIndex = index;

    if (index >= 0 && this._rowEls[index]) {
      const row = this._rowEls[index];
      row.classList.add('is-active');

      const isFilteredOut = row.classList.contains('is-filtered-out');
      if (isDrawerOpen && !pauseAutoScrollForFind && !isFilteredOut && Date.now() > this._manualScrollUntil) {
        this._justRebuiltCueList = false;
        this.scrollToActive(forceAutoSnap ? 'auto' : 'smooth', this._lastCurrentTime);
      }
    } else if (
      forceAutoSnap &&
      isDrawerOpen &&
      this._primaryCues.length > 0 &&
      !pauseAutoScrollForFind &&
      !this._filterStarredOnly &&
      Date.now() > this._manualScrollUntil
    ) {
      // Dialogue gap (index === -1) on initial open or rebuild: snap immediately to nearest cue at currentTime
      this._justRebuiltCueList = false;
      this.scrollToActive('auto', this._lastCurrentTime);
    }
  }

  scrollToIndex(index, behavior = 'smooth') {
    if (index < 0 || !this._rowEls[index]) return false;
    const row = this._rowEls[index];
    if (row.classList.contains('is-filtered-out')) return false;
    const containerHeight = this._scrollEl.clientHeight;
    if (!(containerHeight > 0)) {
      if ((this._needsInitialScroll || behavior === 'auto') && index > 0 && this.el.classList.contains('is-active')) {
        this._hideForInitialPositioning();
      }
      this._schedulePendingScroll(behavior, this._lastCurrentTime);
      return false;
    }

    // Measure directly relative to the scroll viewport (immune to offsetParent / header / notice height)
    // so the active subtitle card aligns dead-center in the visible subtitle list box.
    let targetTop;
    if (
      typeof this._scrollEl.getBoundingClientRect === 'function' &&
      typeof row.getBoundingClientRect === 'function'
    ) {
      const scrollRect = this._scrollEl.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      if (scrollRect.height > 0 && rowRect.height > 0) {
        const rowCenterInScroll =
          rowRect.top - scrollRect.top + this._scrollEl.scrollTop + rowRect.height / 2;
        targetTop = Math.max(0, Math.round(rowCenterInScroll - scrollRect.height / 2));
      } else {
        if ((this._needsInitialScroll || behavior === 'auto') && index > 0 && this.el.classList.contains('is-active')) {
          this._hideForInitialPositioning();
        }
        this._schedulePendingScroll(behavior, this._lastCurrentTime);
        return false;
      }
    }
    if (typeof targetTop !== 'number') {
      targetTop = Math.max(
        0,
        Math.round(row.offsetTop - containerHeight / 2 + row.offsetHeight / 2)
      );
    }

    const wasInitial = this._needsInitialScroll;
    this._pendingScroll = null;
    this._justRebuiltCueList = false;
    this._cancelPendingScrollRetry();

    const lastCue = this._primaryCues[this._primaryCues.length - 1];
    const stillLoadingBeforeTarget =
      this._primaryStatus === 'loading' &&
      Number.isFinite(this._lastCurrentTime) &&
      lastCue &&
      Number.isFinite(lastCue.end) &&
      lastCue.end + 1.0 < this._lastCurrentTime;
    if (!stillLoadingBeforeTarget) {
      this._needsInitialScroll = false;
    }
    if (wasInitial) {
      this._lastInitialSnapAt = Date.now();
    }
    this._revealAfterInitialScroll();

    const distance = Math.abs(targetTop - this._scrollEl.scrollTop);
    // Avoid dizzying long smooth scrolls across many rows (e.g., after seek or panel reopen)
    const effectiveBehavior =
      behavior === 'smooth' && distance > containerHeight * 2 ? 'auto' : behavior;
    if (effectiveBehavior === 'auto') {
      this._scrollEl.scrollTop = targetTop;
    } else if (typeof this._scrollEl.scrollTo === 'function') {
      this._scrollEl.scrollTo({ top: targetTop, behavior: effectiveBehavior });
    } else {
      this._scrollEl.scrollTop = targetTop;
    }
    return true;
  }

  scrollToActive(behavior = 'smooth', fallbackTime = null) {
    const timeToUse = Number.isFinite(fallbackTime) ? fallbackTime : this._lastCurrentTime;
    if (this._activeIndex >= 0 && this._rowEls[this._activeIndex]) {
      const row = this._rowEls[this._activeIndex];
      if (!row.classList.contains('is-filtered-out')) {
        return this.scrollToIndex(this._activeIndex, behavior);
      }
    }
    if (Number.isFinite(timeToUse) && this._primaryCues.length > 0) {
      const nearest = findNearestCueIndex(this._primaryCues, timeToUse);
      if (nearest >= 0) {
        return this.scrollToIndex(nearest, behavior);
      }
    }
    return false;
  }

  _clearNoticeAutoDismissTimer(key) {
    const entry = this._noticeAutoDismissTimers.get(key);
    if (entry && entry.timerId) {
      clearTimeout(entry.timerId);
    }
    this._noticeAutoDismissTimers.delete(key);
  }

  _dismissNotice(key, signature) {
    this._clearNoticeAutoDismissTimer(key);
    this._dismissedNoticeSigs.set(key, signature);
    this._lastNoticeRenderSig = null;
    if (this._lastSyncSnapshot) {
      this._renderNoticeStack(this._lastSyncSnapshot);
    }
  }

  _renderNoticeStack({
    settings,
    adapterState,
    chunkProgress,
    manualOffset,
    aiSyncEnabled,
    aiSyncState,
  }) {
    const candidates = [];
    const chunkEnabled = Boolean(settings && settings.chunkEnabled);

    // 1. Chunk preprocessing progress
    if (
      chunkEnabled &&
      chunkProgress &&
      (chunkProgress.status === 'priority' || chunkProgress.status === 'background') &&
      chunkProgress.total > 0
    ) {
      const done = Math.min(chunkProgress.total, Math.max(0, Number(chunkProgress.done) || 0));
      const pct = Math.min(100, Math.max(4, Math.round((done / chunkProgress.total) * 100)));
      candidates.push({
        key: 'chunk-progress',
        signature: `run:${chunkProgress.runId || 0}`,
        level: 'progress',
        dotCls: 'is-loading',
        text:
          chunkProgress.status === 'priority'
            ? t('noticeChunkPriority', undefined, 'Analyzing current chunks…')
            : t('noticeChunkBackground', undefined, 'Analyzing upcoming chunks…'),
        progress: { done, total: chunkProgress.total, pct },
      });
    }

    // 2. AI Auto-Sync progress
    if (aiSyncEnabled && (aiSyncState.status === 'capturing' || aiSyncState.status === 'analyzing')) {
      candidates.push({
        key: 'ai-progress',
        signature: 'ai-run',
        level: 'progress',
        dotCls: 'is-loading',
        text:
          aiSyncState.status === 'capturing'
            ? aiSyncState.message || t('noticeAiCapturing', undefined, 'Capturing audio for AI Sync…')
            : aiSyncState.message || t('noticeAiAnalyzing', undefined, 'Analyzing AI Sync…'),
      });
    }

    // 3. AI Auto-Sync error (retry button lives in the top toolbar button — no duplicate button here)
    if (aiSyncEnabled && aiSyncState.status === 'error' && aiSyncState.error) {
      candidates.push({
        key: 'ai-error',
        signature: `ai-err:${aiSyncState.error}`,
        level: 'error',
        dotCls: 'is-error',
        text: aiSyncState.error,
      });
    }

    // 4. Chunk warning / error notice (e.g. API key unset fallback or auth error)
    if (chunkEnabled && chunkProgress && chunkProgress.notice && chunkProgress.notice.message) {
      const n = chunkProgress.notice;
      const lvl = n.level === 'error' ? 'error' : n.level === 'warn' ? 'warn' : 'info';
      candidates.push({
        key: 'chunk-notice',
        signature: String(n.id || n.message),
        level: lvl,
        dotCls: lvl === 'error' ? 'is-error' : lvl === 'warn' ? 'is-est' : 'is-ok',
        text: n.message,
        autoDismissMs: Number(n.autoDismissMs) > 0 ? Number(n.autoDismissMs) : 0,
      });
    }

    // 5. Manual sync offset active notice
    if (Math.abs(manualOffset) >= 0.005) {
      const deltaStr = formatDelta001(manualOffset);
      candidates.push({
        key: 'manual-sync',
        signature: `manual:${deltaStr}`,
        level: 'info',
        dotCls: 'is-ok',
        text: t('noticeManualSync', [deltaStr], 'Manual sync offset $1'),
        action: {
          label: t('btnReset', undefined, 'Reset'),
          onClick: () => {
            if (this._onResetSync) this._onResetSync();
          },
        },
      });
    }

    // 6. Secondary subtitle inline display option (stays visible below toolbar divider until user clicks ×)
    const secondary = adapterState?.secondary;
    const hasSecondary = Boolean(
      secondary && secondary.track && Array.isArray(secondary.cues) && secondary.cues.length > 0
    );
    if (hasSecondary) {
      const secSig = `sec:${secondary.track.language || secondary.track.label || 'active'}`;
      candidates.push({
        key: 'secondary-list-option',
        signature: secSig,
        level: 'option',
        dotCls: this._showSecondary ? 'is-ok' : '',
        text: t('subListOptions', undefined, 'List options'),
        toggleAction: {
          label: t('subShowSecondary', undefined, 'Show secondary'),
          active: this._showSecondary,
          onClick: () => {
            if (this._onToggleSecondaryInList) {
              this._onToggleSecondaryInList(!this._showSecondary);
            }
          },
        },
      });
    }

    // Clean up resolved notices from order/dismissal/timer maps so future runs re-appear cleanly
    const activeKeys = new Set(candidates.map((c) => c.key));
    for (const k of Array.from(this._noticeOrder.keys())) {
      if (!activeKeys.has(k)) {
        this._noticeOrder.delete(k);
        this._dismissedNoticeSigs.delete(k);
        this._clearNoticeAutoDismissTimer(k);
      }
    }

    // Filter dismissed items and assign monotonic arrival sequence for sequential bottom stacking
    const visibleItems = [];
    for (const item of candidates) {
      if (this._dismissedNoticeSigs.get(item.key) === item.signature) {
        this._clearNoticeAutoDismissTimer(item.key);
        continue;
      }
      if (!this._noticeOrder.has(item.key)) {
        this._noticeOrder.set(item.key, ++this._noticeSeq);
      }
      visibleItems.push(item);
    }

    // Sync client-side auto-dismiss timers for transient notices
    const visibleByKey = new Map(visibleItems.map((i) => [i.key, i]));
    for (const key of Array.from(this._noticeAutoDismissTimers.keys())) {
      const item = visibleByKey.get(key);
      const existing = this._noticeAutoDismissTimers.get(key);
      if (!item || !item.autoDismissMs || (existing && existing.signature !== item.signature)) {
        this._clearNoticeAutoDismissTimer(key);
      }
    }
    for (const item of visibleItems) {
      if (item.autoDismissMs > 0 && !this._noticeAutoDismissTimers.has(item.key)) {
        const timerId = setTimeout(() => {
          this._dismissNotice(item.key, item.signature);
        }, item.autoDismissMs);
        this._noticeAutoDismissTimers.set(item.key, {
          signature: item.signature,
          timerId,
        });
      }
    }

    visibleItems.sort(
      (a, b) => (this._noticeOrder.get(a.key) || 0) - (this._noticeOrder.get(b.key) || 0)
    );

    const renderSig = visibleItems
      .map(
        (i) =>
          `${i.key}|${i.signature}|${i.text}|${i.progress ? `${i.progress.done}/${i.progress.total}` : ''}|${
            i.toggleAction ? (i.toggleAction.active ? '1' : '0') : ''
          }`
      )
      .join(';;');

    if (renderSig === this._lastNoticeRenderSig) {
      return;
    }
    this._lastNoticeRenderSig = renderSig;

    this._noticeStackEl.textContent = '';
    if (visibleItems.length === 0) {
      this._noticeStackEl.classList.remove('is-visible');
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of visibleItems) {
      const row = document.createElement('div');
      row.className = `dlp-notice-row is-${item.level}`;
      row.setAttribute('role', item.level === 'error' ? 'alert' : 'status');

      const left = document.createElement('div');
      left.className = 'dlp-notice-left';

      const dot = document.createElement('span');
      dot.className = `dlp-status-dot ${item.dotCls || ''}`.trim();

      const textEl = document.createElement('span');
      textEl.className = 'dlp-notice-text';
      textEl.textContent = item.text;
      textEl.title = item.text;

      left.append(dot, textEl);

      const right = document.createElement('div');
      right.className = 'dlp-notice-right';

      if (item.progress) {
        const track = document.createElement('div');
        track.className = 'dlp-chunk-progress-track';
        const fill = document.createElement('div');
        fill.className = 'dlp-chunk-progress-fill';
        fill.style.width = `${item.progress.pct}%`;
        track.appendChild(fill);

        const count = document.createElement('span');
        count.className = 'dlp-chunk-progress-count';
        count.textContent = `${item.progress.done}/${item.progress.total}`;
        right.append(track, count);
      }

      if (item.toggleAction) {
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = item.toggleAction.active ? 'dlp-mini-toggle is-on' : 'dlp-mini-toggle';
        toggleBtn.setAttribute('aria-pressed', String(Boolean(item.toggleAction.active)));
        toggleBtn.textContent = item.toggleAction.label;
        toggleBtn.addEventListener('click', item.toggleAction.onClick);
        right.appendChild(toggleBtn);
      }

      if (item.action) {
        const actBtn = document.createElement('button');
        actBtn.type = 'button';
        actBtn.className = 'dlp-sync-reset-btn';
        actBtn.textContent = item.action.label;
        actBtn.addEventListener('click', item.action.onClick);
        right.appendChild(actBtn);
      }

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'dlp-notice-dismiss';
      dismissBtn.textContent = '×';
      const dismissLabel = t('noticeDismissAria', undefined, 'Dismiss notification');
      dismissBtn.title = dismissLabel;
      dismissBtn.setAttribute('aria-label', dismissLabel);
      dismissBtn.addEventListener('click', () => {
        this._dismissNotice(item.key, item.signature);
      });
      right.appendChild(dismissBtn);

      row.append(left, right);
      frag.appendChild(row);
    }

    this._noticeStackEl.appendChild(frag);
    this._noticeStackEl.classList.add('is-visible');
  }
}
