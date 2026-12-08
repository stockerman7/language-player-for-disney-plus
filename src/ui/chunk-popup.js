// Modular Shadow DOM Chunk Hover Popup with invisible Hover Bridge
// and multi-tier forced-English Google Lookup ('means' & 'image').
// Designed to be UI-independent so it can also be reused in the [자막] tab later.

import { buildGoogleSearchUrl } from '../core/chunk-engine.js';
import { t } from '../core/i18n.js';

const ISOLATED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'wheel', 'contextmenu'];
const VIEWPORT_MARGIN_PX = 12;
const BRIDGE_HEIGHT_PX = 14;

function createMeansIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const circle = document.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '12');
  circle.setAttribute('r', '9');
  const q = document.createElementNS(ns, 'path');
  q.setAttribute('d', 'M9.2 9.3a3 3 0 0 1 5.6 1.2c0 1.8-2.8 2.4-2.8 4');
  const dot = document.createElementNS(ns, 'circle');
  dot.setAttribute('cx', '12');
  dot.setAttribute('cy', '17.4');
  dot.setAttribute('r', '0.7');
  dot.setAttribute('fill', 'currentColor');
  svg.append(circle, q, dot);
  return svg;
}

function createImageIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '3');
  rect.setAttribute('y', '4');
  rect.setAttribute('width', '18');
  rect.setAttribute('height', '16');
  rect.setAttribute('rx', '2.5');
  const sun = document.createElementNS(ns, 'circle');
  sun.setAttribute('cx', '8.5');
  sun.setAttribute('cy', '9.5');
  sun.setAttribute('r', '1.5');
  const mtn = document.createElementNS(ns, 'path');
  mtn.setAttribute('d', 'M21 15.5l-4.5-4.5-6.5 6.5');
  const mtn2 = document.createElementNS(ns, 'path');
  mtn2.setAttribute('d', 'M14 14.5l-2.5-2.5L5 18.5');
  svg.append(rect, sun, mtn, mtn2);
  return svg;
}

function createSpeechTailSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 18 10');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '10');
  svg.setAttribute('aria-hidden', 'true');

  // Fill covers the card's 1px border cleanly at the seam so card + tail read as one bubble
  const fillPath = document.createElementNS(ns, 'path');
  fillPath.setAttribute('d', 'M1 0 L9 8.5 L17 0 Z');
  fillPath.setAttribute('fill', 'rgba(17, 20, 24, 0.96)');

  // Mint chevron outline matching card border
  const strokePath = document.createElementNS(ns, 'path');
  strokePath.setAttribute('d', 'M1.2 0.4 L9 8.5 L16.8 0.4');
  strokePath.setAttribute('fill', 'none');
  strokePath.setAttribute('stroke', 'rgba(45, 212, 191, 0.58)');
  strokePath.setAttribute('stroke-width', '1.25');
  strokePath.setAttribute('stroke-linecap', 'round');
  strokePath.setAttribute('stroke-linejoin', 'round');

  svg.append(fillPath, strokePath);
  return svg;
}

export class ChunkHoverPopup {
  constructor({ root, onPointerEnter, onPointerLeave, onSearch }) {
    this._onPointerEnter = onPointerEnter;
    this._onPointerLeave = onPointerLeave;
    this._onSearch = onSearch;
    this._visible = false;
    this._pointerInside = false;

    this._el = document.createElement('div');
    this._el.className = 'dlp-chunk-popup';
    this._el.setAttribute('role', 'dialog');
    this._el.setAttribute('aria-label', t('chunkPopupAria', undefined, 'Chunk meaning and lookup popup'));

    this._bridge = document.createElement('div');
    this._bridge.className = 'dlp-chunk-popup-bridge';
    this._bridge.setAttribute('aria-hidden', 'true');

    this._card = document.createElement('div');
    this._card.className = 'dlp-chunk-popup-card';

    this._tail = document.createElement('div');
    this._tail.className = 'dlp-chunk-popup-tail';
    this._tail.setAttribute('aria-hidden', 'true');
    this._tail.appendChild(createSpeechTailSvg());

    this._el.append(this._card, this._tail, this._bridge);

    for (const ev of ISOLATED_EVENTS) {
      this._el.addEventListener(ev, (e) => {
        e.stopPropagation();
      });
    }

    this._el.addEventListener('pointerenter', () => {
      this._pointerInside = true;
      if (this._onPointerEnter) this._onPointerEnter();
    });

    this._el.addEventListener('pointerleave', () => {
      this._pointerInside = false;
      if (this._onPointerLeave) this._onPointerLeave();
    });

    root.appendChild(this._el);
  }

  isVisible() {
    return this._visible;
  }

  isPointerInside() {
    return this._pointerInside;
  }

  _buildLookupRow(term, isPrimary = false) {
    const row = document.createElement('div');
    row.className = isPrimary ? 'dlp-chunk-row is-primary' : 'dlp-chunk-row';

    const termEl = document.createElement('span');
    termEl.className = 'dlp-chunk-row-term';
    termEl.textContent = term;

    const actions = document.createElement('div');
    actions.className = 'dlp-chunk-row-actions';

    const meansBtn = document.createElement('button');
    meansBtn.type = 'button';
    meansBtn.className = 'dlp-chunk-action-btn';
    meansBtn.title = t('chunkMeansTitle', [term], 'Google English meaning search: "$1 means"');
    meansBtn.setAttribute('aria-label', t('chunkMeansAria', [term], 'Search English meaning for $1'));
    meansBtn.appendChild(createMeansIconSvg());
    const meansLbl = document.createElement('span');
    meansLbl.textContent = 'means';
    meansBtn.appendChild(meansLbl);
    meansBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const url = buildGoogleSearchUrl(term, 'means');
      if (url && this._onSearch) {
        this._onSearch({ term, mode: 'means', url });
      }
    });

    const imgBtn = document.createElement('button');
    imgBtn.type = 'button';
    imgBtn.className = 'dlp-chunk-action-btn dlp-chunk-action-icon-only';
    imgBtn.title = t('chunkImageTitle', [term], 'Google Image search: "$1"');
    imgBtn.setAttribute('aria-label', t('chunkImageAria', [term], 'Search Google Images for $1'));
    imgBtn.appendChild(createImageIconSvg());
    imgBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const url = buildGoogleSearchUrl(term, 'image');
      if (url && this._onSearch) {
        this._onSearch({ term, mode: 'image', url });
      }
    });

    actions.append(meansBtn, imgBtn);
    row.append(termEl, actions);
    return row;
  }

  /**
   * Show the popup anchored to `anchorRect` (DOMRect of the hovered chunk or word).
   * `data`:
   *   - `{ kind: 'chunk', baseForm, meaningEn, subChunks, surface }`
   *   - `{ kind: 'word', word }`
   */
  show({ anchorRect, data }) {
    if (!anchorRect || !data) return;

    this._card.textContent = '';

    if (data.kind === 'chunk') {
      const header = document.createElement('div');
      header.className = 'dlp-chunk-header';

      const baseEl = document.createElement('div');
      baseEl.className = 'dlp-chunk-base';
      baseEl.textContent = data.baseForm || data.surface;
      header.appendChild(baseEl);

      if (data.meaningEn) {
        const meaningEl = document.createElement('div');
        meaningEl.className = 'dlp-chunk-meaning';
        meaningEl.textContent = data.meaningEn;
        header.appendChild(meaningEl);
      }

      this._card.appendChild(header);

      const list = document.createElement('div');
      list.className = 'dlp-chunk-rows';

      const terms = [data.baseForm || data.surface];
      if (Array.isArray(data.subChunks)) {
        for (const sub of data.subChunks) {
          if (sub && !terms.includes(sub)) terms.push(sub);
          if (terms.length >= 3) break;
        }
      }

      terms.forEach((term, idx) => {
        list.appendChild(this._buildLookupRow(term, idx === 0));
      });
      this._card.appendChild(list);
    } else {
      const word = String(data.word || '').trim();
      if (!word) return;
      const displayTerm = String(data.baseForm || word).trim() || word;

      if (data.meaningEn || data.loading) {
        const header = document.createElement('div');
        header.className = 'dlp-chunk-header';

        const baseEl = document.createElement('div');
        baseEl.className = 'dlp-chunk-base';
        baseEl.textContent = displayTerm;
        header.appendChild(baseEl);

        const meaningEl = document.createElement('div');
        meaningEl.className = data.loading
          ? 'dlp-chunk-meaning is-loading'
          : 'dlp-chunk-meaning';
        meaningEl.textContent = data.loading ? 'Looking up meaning…' : data.meaningEn;
        header.appendChild(meaningEl);

        this._card.appendChild(header);
      }

      const list = document.createElement('div');
      list.className = 'dlp-chunk-rows';
      list.appendChild(this._buildLookupRow(displayTerm, true));
      this._card.appendChild(list);
    }

    // Measure popup size invisibly first to compute exact viewport-safe placement
    this._el.classList.remove('is-below');
    this._el.style.visibility = 'hidden';
    this._el.classList.add('is-visible');

    const popupRect = this._card.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 720;

    const popupW = Math.max(180, popupRect.width || 240);
    const popupH = Math.max(44, popupRect.height || 80);

    const anchorCenterX = anchorRect.left + anchorRect.width / 2;
    let left = Math.round(anchorCenterX - popupW / 2);
    left = Math.max(VIEWPORT_MARGIN_PX, Math.min(vw - popupW - VIEWPORT_MARGIN_PX, left));

    // Align the speech-bubble tail precisely to the hovered chunk's horizontal center
    const caretX = Math.max(20, Math.min(popupW - 20, Math.round(anchorCenterX - left)));
    this._el.style.setProperty('--dlp-caret-x', `${caretX}px`);

    const spaceAbove = anchorRect.top;
    const placeBelow = spaceAbove < popupH + BRIDGE_HEIGHT_PX + VIEWPORT_MARGIN_PX;

    let top;
    if (placeBelow) {
      this._el.classList.add('is-below');
      top = Math.min(vh - popupH - BRIDGE_HEIGHT_PX - VIEWPORT_MARGIN_PX, Math.round(anchorRect.bottom));
    } else {
      top = Math.max(VIEWPORT_MARGIN_PX, Math.round(anchorRect.top - popupH - BRIDGE_HEIGHT_PX));
    }

    this._el.style.left = `${left}px`;
    this._el.style.top = `${top}px`;
    this._el.style.visibility = 'visible';
    this._visible = true;
  }

  hide() {
    this._visible = false;
    this._pointerInside = false;
    this._el.classList.remove('is-visible', 'is-below');
    this._el.style.visibility = '';
  }

  destroy() {
    this.hide();
    if (this._el.parentNode) {
      this._el.parentNode.removeChild(this._el);
    }
  }
}
