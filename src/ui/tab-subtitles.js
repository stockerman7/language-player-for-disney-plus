// [자막] Tab — Primary cue list with optional inline secondary text,
// status badge with dynamic (AI) marker, 0.01s AI start/end delta readout,
// per-cue manual sync alignment button, smart auto-scroll, and click-to-seek.

import { cueIndexAt, formatTimestampPrecise } from '../core/subtitles.js';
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
    return { text: `자막 트랙 대기 중${aiSuffix}`, cls: '' };
  }
  const rawLabel = primary.track.label || primary.track.language;
  const label = String(rawLabel).replace(/\s*[\[(]CC[\])]/gi, '').trim() || primary.track.language;

  if (aiSyncEnabled && (aiSyncState?.status === 'capturing' || aiSyncState?.status === 'analyzing')) {
    return { text: `${label} · AI 분석 중 (AI)`, cls: 'is-loading' };
  }
  if (primary.status === 'loading') {
    const progress =
      primary.totalSegments > 0
        ? ` (${primary.loadedSegments}/${primary.totalSegments})`
        : '';
    return { text: `${label} · 로딩 중${progress}${aiSuffix}`, cls: 'is-loading' };
  }
  if (primary.status === 'error') {
    return { text: `${label} · 로드 오류${aiSuffix}`, cls: '' };
  }
  if (primary.alignmentSource === 'native') {
    return { text: `${label} · 정렬 완료${aiSuffix}`, cls: 'is-ok' };
  }
  if (primary.alignmentSource === 'inherited') {
    return { text: `${label} · 상속 정렬${aiSuffix}`, cls: 'is-ok' };
  }
  if (primary.alignmentSource === 'direct') {
    return { text: `${label} · 정렬 완료${aiSuffix}`, cls: 'is-ok' };
  }
  if (primary.alignmentSource === 'estimated') {
    return { text: `${label} · 추정 정렬${aiSuffix}`, cls: 'is-est' };
  }
  return { text: `${label} · 준비됨${aiSuffix}`, cls: 'is-ok' };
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
    this._onToggleStar = onToggleStar;
    this._onClearAllStars = onClearAllStars;
    this._onToggleBookmarkFilter = onToggleBookmarkFilter;

    this._cuesSignature = '';
    this._lastGeneration = -1;
    this._primaryCues = [];
    this._secondaryCues = [];
    this._showSecondary = true;
    this._rowEls = [];
    this._rowTexts = []; // { primaryEl, primaryText, secEl, secText, bookmarkKey, starBtn }
    this._activeIndex = -1;
    this._lastCurrentTime = 0;
    this._manualScrollUntil = 0;

    // Bookmarks & filter state
    this._starredKeys = new Set();
    this._filterStarredOnly = false;
    this._emptyFilterEl = null;

    // Unified stacking status/notification state (progress, info, warn, error)
    this._noticeOrder = new Map(); // key -> arrival sequence
    this._noticeSeq = 0;
    this._dismissedNoticeSigs = new Map(); // key -> dismissed signature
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
    this._findInput.placeholder = '자막 텍스트 검색…';
    this._findInput.autocomplete = 'off';
    this._findInput.spellcheck = false;
    this._findInput.setAttribute('aria-label', '자막 텍스트 검색');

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
    this._findPrevBtn.title = '이전 검색 결과 (Shift+Enter)';
    this._findPrevBtn.setAttribute('aria-label', '이전 검색 결과');
    this._findPrevBtn.addEventListener('click', () => this.stepSearch(-1));

    this._findNextBtn = document.createElement('button');
    this._findNextBtn.type = 'button';
    this._findNextBtn.className = 'dlp-find-btn';
    this._findNextBtn.textContent = '▼';
    this._findNextBtn.title = '다음 검색 결과 (Enter)';
    this._findNextBtn.setAttribute('aria-label', '다음 검색 결과');
    this._findNextBtn.addEventListener('click', () => this.stepSearch(1));

    const findCloseBtn = document.createElement('button');
    findCloseBtn.type = 'button';
    findCloseBtn.className = 'dlp-find-btn dlp-find-close';
    findCloseBtn.textContent = '×';
    findCloseBtn.title = '검색 닫기 (Esc)';
    findCloseBtn.setAttribute('aria-label', '검색 닫기');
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
    this._statusText.textContent = '자막 트랙 대기 중';
    this._statusBadge.append(this._statusDot, this._statusText);

    const rightControls = document.createElement('div');
    rightControls.className = 'dlp-sub-toolbar-right';

    this._aiDeltaBtn = document.createElement('button');
    this._aiDeltaBtn.type = 'button';
    this._aiDeltaBtn.className = 'dlp-ai-delta-badge';
    this._aiDeltaBtn.title = '클릭하여 현재 구간에서 AI 자동 싱크 다시 실행';
    this._aiDeltaBtn.style.display = 'none';
    this._aiDeltaBtn.addEventListener('click', () => {
      if (this._onRunAiSync) this._onRunAiSync();
    });

    this._findToggleBtn = document.createElement('button');
    this._findToggleBtn.type = 'button';
    this._findToggleBtn.className = 'dlp-find-trigger-btn';
    this._findToggleBtn.title = '자막 검색 (⌘F / Ctrl+F)';
    this._findToggleBtn.setAttribute('aria-label', '자막 검색');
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
    this._starFilterBtn.setAttribute('aria-label', '즐겨찾기 자막만 보기');
    this._starFilterBtn.title = '즐겨찾기 자막만 보기 (0개)';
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
            requestAnimationFrame(() => this.scrollToActive('auto', this._lastCurrentTime));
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
        requestAnimationFrame(() => this.scrollToActive('auto', this._lastCurrentTime));
      } else {
        this._scrollEl.scrollTop = 0;
      }
    });

    rightControls.append(this._aiDeltaBtn, this._findToggleBtn, this._starFilterBtn);
    topRow.append(this._statusBadge, rightControls);

    // Secondary inline toggle row (shown only when secondary track is active)
    this._secRow = document.createElement('div');
    this._secRow.className = 'dlp-sub-toolbar-row';
    this._secRow.style.display = 'none';
    const secLabel = document.createElement('span');
    secLabel.className = 'dlp-field-label';
    secLabel.textContent = '리스트 표시 옵션';
    this._secToggleBtn = document.createElement('button');
    this._secToggleBtn.type = 'button';
    this._secToggleBtn.className = 'dlp-mini-toggle is-on';
    this._secToggleBtn.textContent = '보조 자막 병기';
    this._secToggleBtn.addEventListener('click', () => {
      this._onToggleSecondaryInList(!this._showSecondary);
    });
    this._secRow.append(secLabel, this._secToggleBtn);

    toolbar.append(topRow, this._secRow);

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
    this._listEl.className = 'dlp-cue-list';
    this._scrollEl.appendChild(this._listEl);

    // Body wrapper keeps scroll list fixed in place while find bar floats over the top
    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'dlp-sub-body';
    bodyWrap.append(this._findBar, this._scrollEl);

    this.el.append(toolbar, this._noticeStackEl, bodyWrap);
  }

  isFindOpen() {
    return this._findOpen;
  }

  openFind() {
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

  _clearSearchHighlights() {
    for (let i = 0; i < this._rowEls.length; i++) {
      const row = this._rowEls[i];
      const meta = this._rowTexts[i];
      row.classList.remove('is-search-match', 'is-search-current');
      if (meta) {
        meta.primaryEl.textContent = meta.primaryText;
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
        renderHighlightedText(prevMeta.primaryEl, prevMeta.primaryText, qLower, false);
        if (prevMeta.secEl) renderHighlightedText(prevMeta.secEl, prevMeta.secText, qLower, false);
      }
    }

    if (this._rowEls[nextRowIdx]) {
      this._rowEls[nextRowIdx].classList.add('is-search-current');
      const nextMeta = this._rowTexts[nextRowIdx];
      if (nextMeta) {
        renderHighlightedText(nextMeta.primaryEl, nextMeta.primaryText, qLower, true);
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
        if (isMatch) {
          renderHighlightedText(meta.primaryEl, meta.primaryText, qLower, isCurrent);
          if (meta.secEl) {
            renderHighlightedText(meta.secEl, meta.secText, qLower, isCurrent);
          }
        } else {
          meta.primaryEl.textContent = meta.primaryText;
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
  }) {
    const primary = adapterState.primary;
    const secondary = adapterState.secondary;
    const manualOffset = Number(adapterState.manualSyncOffset || 0);
    const aiSyncEnabled = Boolean(settings?.aiSync?.enabled);
    const aiSyncState = adapterState.aiSync || {};
    this._showSecondary = Boolean(settings.showSecondaryInList);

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
        this._aiDeltaBtn.textContent = '오디오 수집 중…';
      } else if (aiSyncState.status === 'analyzing') {
        this._aiDeltaBtn.textContent = 'AI 분석 중…';
      } else if (aiSyncState.status === 'error') {
        this._aiDeltaBtn.textContent = '재시도';
        this._aiDeltaBtn.title = '클릭하여 AI 자동 싱크 다시 시도';
        this._aiDeltaBtn.classList.add('is-error');
      } else if (aiSyncState.active) {
        this._aiDeltaBtn.textContent = `AI 싱크 ${formatDelta001(aiSyncState.startOffset)}`;
        this._aiDeltaBtn.title = '클릭하여 현재 구간에서 AI 자동 싱크 다시 실행';
        this._aiDeltaBtn.classList.add('is-synced');
      } else if (aiNeedsSessionPermission) {
        this._aiDeltaBtn.textContent = '1회 권한 허용 · 실행';
        this._aiDeltaBtn.title = '이번 브라우저 세션에서 1회 오디오 공유를 허용하면 다음 화부터 완전 자동으로 실행됩니다';
      } else {
        this._aiDeltaBtn.textContent = 'AI 싱크 실행';
        this._aiDeltaBtn.title = '클릭하여 현재 구간에서 AI 자동 싱크 실행';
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

    // Secondary inline toggle visibility
    const hasSecondary = Boolean(secondary && secondary.track && secondary.cues.length > 0);
    this._secRow.style.display = hasSecondary ? 'flex' : 'none';
    this._secToggleBtn.classList.toggle('is-on', this._showSecondary);

    const pCues = primary?.cues || [];
    const sCues = hasSecondary && this._showSecondary ? secondary.cues : [];

    const sig = [
      adapterState.generation,
      primary?.track?.id || '',
      primary?.alignmentSource || '',
      manualOffset.toFixed(3),
      aiSyncEnabled ? '1' : '0',
      aiSyncState.active ? `${Number(aiSyncState.startOffset).toFixed(2)}:${Number(aiSyncState.endOffset).toFixed(2)}` : '0',
      pCues.length,
      pCues[0]?.id || '',
      pCues[pCues.length - 1]?.id || '',
      secondary?.track?.id || '',
      sCues.length,
      this._showSecondary ? '1' : '0',
    ].join('|');

    if (sig !== this._cuesSignature) {
      this._cuesSignature = sig;
      this._primaryCues = pCues;
      this._secondaryCues = sCues;
      this._renderCueList(primary);
    } else {
      this._applyStarStatesAndFilter();
      if ((this._filterStarredOnly || filterChangedExternally) && this._findOpen && this._searchQuery) {
        this._applySearchMatches({ scrollToCurrent: false });
      }
      if (filterChangedExternally && !(this._findOpen && this._searchQuery)) {
        if (!this._filterStarredOnly) {
          this._manualScrollUntil = 0;
          requestAnimationFrame(() => this.scrollToActive('auto', this._lastCurrentTime));
        } else {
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
    const clearHint = starredCount > 0 ? ' · ⌥+클릭: 전체 삭제' : '';
    this._starFilterBtn.title = active
      ? `전체 자막 보기 (즐겨찾기 ${starredCount}개 표시 중)${clearHint}`
      : `즐겨찾기 자막만 보기 (${starredCount}개)${clearHint}`;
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
        meta.starBtn.title = isStarred ? '즐겨찾기 해제' : '즐겨찾기 추가';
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
      const empty = document.createElement('div');
      empty.className = 'dlp-empty';
      if (primary?.status === 'loading') {
        empty.textContent = '자막 데이터를 불러오는 중입니다…';
      } else {
        empty.textContent =
          '아직 감지된 주 자막이 없습니다.\n영상 재생이 시작되면 자동으로 자막이 수집됩니다.';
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
        origTimeEl.title = '원본 타임라인';
        timeColEl.appendChild(origTimeEl);
      }

      const textsEl = document.createElement('span');
      textsEl.className = 'dlp-cue-texts';

      const primaryEl = document.createElement('span');
      primaryEl.className = 'dlp-cue-primary';
      primaryEl.textContent = cue.text;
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
      syncBtn.title = '현재 영상 재생 시각에 이 자막을 기준으로 앞/뒤 전체 싱크 맞추기';
      syncBtn.setAttribute('aria-label', '이 자막으로 싱크 맞추기');
      syncBtn.appendChild(createSyncIconSvg());
      syncBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this._onSyncCue) this._onSyncCue(cue);
      });

      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = isStarred ? 'dlp-cue-star-btn is-starred' : 'dlp-cue-star-btn';
      starBtn.title = isStarred ? '즐겨찾기 해제' : '즐겨찾기 추가';
      starBtn.setAttribute('aria-label', isStarred ? '즐겨찾기 해제' : '즐겨찾기 추가');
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
      this._rowTexts.push({ primaryEl, primaryText: cue.text, secEl, secText, bookmarkKey, starBtn });
      frag.appendChild(row);
    }

    const emptyFilter = document.createElement('div');
    emptyFilter.className = 'dlp-empty dlp-empty-filter';
    emptyFilter.textContent =
      '즐겨찾기(별)로 표시한 자막이 없습니다.\n자막 행의 ☆ 아이콘을 눌러 저장해 보세요.';
    emptyFilter.style.display = 'none';
    this._emptyFilterEl = emptyFilter;
    frag.appendChild(emptyFilter);

    this._listEl.appendChild(frag);
    this._applyStarStatesAndFilter();

    if (prevScrollTop > 0) {
      this._scrollEl.scrollTop = prevScrollTop;
    }
    if (this._findOpen && this._searchQuery) {
      this._applySearchMatches({ scrollToCurrent: false });
    }
  }

  setActiveIndex(index, isDrawerOpen, currentTime = null) {
    if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
      this._lastCurrentTime = currentTime;
    }
    if (index === this._activeIndex) return;

    if (this._activeIndex >= 0 && this._rowEls[this._activeIndex]) {
      this._rowEls[this._activeIndex].classList.remove('is-active');
    }
    this._activeIndex = index;

    if (index >= 0 && this._rowEls[index]) {
      const row = this._rowEls[index];
      row.classList.add('is-active');

      const pauseAutoScrollForFind = this._findOpen && this._searchQuery.length > 0;
      const isFilteredOut = row.classList.contains('is-filtered-out');
      if (isDrawerOpen && !pauseAutoScrollForFind && !isFilteredOut && Date.now() > this._manualScrollUntil) {
        this.scrollToActive('smooth');
      }
    }
  }

  scrollToIndex(index, behavior = 'smooth') {
    if (index < 0 || !this._rowEls[index]) return;
    const row = this._rowEls[index];
    if (row.classList.contains('is-filtered-out')) return;
    const containerHeight = this._scrollEl.clientHeight;
    if (containerHeight <= 0) return;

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
      }
    }
    if (typeof targetTop !== 'number') {
      targetTop = Math.max(
        0,
        Math.round(row.offsetTop - containerHeight / 2 + row.offsetHeight / 2)
      );
    }

    const distance = Math.abs(targetTop - this._scrollEl.scrollTop);
    // Avoid dizzying long smooth scrolls across many rows (e.g., after seek or panel reopen)
    const effectiveBehavior =
      behavior === 'smooth' && distance > containerHeight * 2 ? 'auto' : behavior;
    this._scrollEl.scrollTo({ top: targetTop, behavior: effectiveBehavior });
  }

  scrollToActive(behavior = 'smooth', fallbackTime = null) {
    if (this._activeIndex >= 0 && this._rowEls[this._activeIndex]) {
      this.scrollToIndex(this._activeIndex, behavior);
      return;
    }
    if (Number.isFinite(fallbackTime) && this._primaryCues.length > 0) {
      const nearest = findNearestCueIndex(this._primaryCues, fallbackTime);
      if (nearest >= 0) {
        this.scrollToIndex(nearest, behavior);
      }
    }
  }

  _dismissNotice(key, signature) {
    this._dismissedNoticeSigs.set(key, signature);
    this._lastNoticeRenderSig = null;
    if (this._lastSyncSnapshot) {
      this._renderNoticeStack(this._lastSyncSnapshot);
    }
  }

  _renderNoticeStack({
    settings,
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
        text: chunkProgress.status === 'priority' ? '청크 우선 분석 중…' : '현재 구간 청크 분석 중…',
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
            ? aiSyncState.message || 'AI 싱크 오디오 수집 중…'
            : aiSyncState.message || 'AI 싱크 분석 중…',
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
        text: `수동 싱크 보정 ${deltaStr}`,
        action: {
          label: '초기화',
          onClick: () => {
            if (this._onResetSync) this._onResetSync();
          },
        },
      });
    }

    // Clean up resolved notices from order/dismissal maps so future runs re-appear cleanly
    const activeKeys = new Set(candidates.map((c) => c.key));
    for (const k of Array.from(this._noticeOrder.keys())) {
      if (!activeKeys.has(k)) {
        this._noticeOrder.delete(k);
        this._dismissedNoticeSigs.delete(k);
      }
    }

    // Filter dismissed items and assign monotonic arrival sequence for sequential bottom stacking
    const visibleItems = [];
    for (const item of candidates) {
      if (this._dismissedNoticeSigs.get(item.key) === item.signature) {
        continue;
      }
      if (!this._noticeOrder.has(item.key)) {
        this._noticeOrder.set(item.key, ++this._noticeSeq);
      }
      visibleItems.push(item);
    }

    visibleItems.sort(
      (a, b) => (this._noticeOrder.get(a.key) || 0) - (this._noticeOrder.get(b.key) || 0)
    );

    const renderSig = visibleItems
      .map(
        (i) =>
          `${i.key}|${i.signature}|${i.text}|${i.progress ? `${i.progress.done}/${i.progress.total}` : ''}`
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
      dismissBtn.title = '알림 닫기';
      dismissBtn.setAttribute('aria-label', '알림 닫기');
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
