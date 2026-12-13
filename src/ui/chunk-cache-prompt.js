// Shadow DOM mini confirmation modal shown once per tab session when rewatching
// an episode that already has cached AI chunks. Pure DOM (Trusted Types safe).

import { t } from '../core/i18n.js';

function createSparkleIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'dlp-cache-prompt-icon');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute(
    'd',
    'M8 1.2 9.55 5.45 13.8 7 9.55 8.55 8 12.8 6.45 8.55 2.2 7 6.45 5.45 8 1.2Zm4.4 9.1.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7.7-1.9Z'
  );
  svg.appendChild(path);
  return svg;
}

export class ChunkCachePrompt {
  constructor({ root }) {
    this._root = root;
    this._resolver = null;
    this._keyHandler = null;

    this._backdrop = document.createElement('div');
    this._backdrop.className = 'dlp-cache-prompt-backdrop';
    this._backdrop.setAttribute('role', 'dialog');
    this._backdrop.setAttribute('aria-modal', 'true');

    const card = document.createElement('div');
    card.className = 'dlp-cache-prompt-card';

    const header = document.createElement('div');
    header.className = 'dlp-cache-prompt-header';
    const title = document.createElement('span');
    title.className = 'dlp-cache-prompt-title';
    title.textContent = t('chunkPromptTitle', undefined, 'Saved Chunk Cache Found');
    header.append(createSparkleIconSvg(), title);

    this._bodyEl = document.createElement('p');
    this._bodyEl.className = 'dlp-cache-prompt-body';

    const actions = document.createElement('div');
    actions.className = 'dlp-cache-prompt-actions';

    this._continueBtn = document.createElement('button');
    this._continueBtn.type = 'button';
    this._continueBtn.className = 'dlp-cache-prompt-btn is-primary is-full';
    this._continueBtn.textContent = t(
      'chunkPromptContinue',
      undefined,
      'Continue Chunk Analysis'
    );
    this._continueBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._finish('continue');
    });

    const secondaryRow = document.createElement('div');
    secondaryRow.className = 'dlp-cache-prompt-sub-actions';

    this._cacheOnlyBtn = document.createElement('button');
    this._cacheOnlyBtn.type = 'button';
    this._cacheOnlyBtn.className = 'dlp-cache-prompt-btn';
    this._cacheOnlyBtn.textContent = t('chunkPromptCacheOnly', undefined, 'Use Existing Chunks');
    this._cacheOnlyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._finish('cacheOnly');
    });

    this._reanalyzeBtn = document.createElement('button');
    this._reanalyzeBtn.type = 'button';
    this._reanalyzeBtn.className = 'dlp-cache-prompt-btn';
    this._reanalyzeBtn.textContent = t('chunkPromptReanalyze', undefined, 'Re-analyze Chunks');
    this._reanalyzeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._finish('reanalyze');
    });

    secondaryRow.append(this._cacheOnlyBtn, this._reanalyzeBtn);
    actions.append(this._continueBtn, secondaryRow);

    const checkRow = document.createElement('label');
    checkRow.className = 'dlp-cache-prompt-check';
    this._dontAskCheckbox = document.createElement('input');
    this._dontAskCheckbox.type = 'checkbox';
    this._dontAskCheckbox.className = 'dlp-cache-prompt-checkbox';
    const checkText = document.createElement('span');
    checkText.textContent = t(
      'chunkPromptDontAsk',
      undefined,
      "Don't ask again — always reuse saved chunks"
    );
    checkRow.append(this._dontAskCheckbox, checkText);
    checkRow.addEventListener('click', (e) => e.stopPropagation());

    const hintEl = document.createElement('p');
    hintEl.className = 'dlp-cache-prompt-hint';
    hintEl.textContent = t(
      'chunkPromptHint',
      undefined,
      'You can also re-analyze or switch models anytime in API > AI Chunk.'
    );

    card.append(header, this._bodyEl, actions, checkRow, hintEl);
    card.addEventListener('click', (e) => e.stopPropagation());
    this._backdrop.appendChild(card);

    // Prevent clicks on backdrop from toggling Disney+ video play/pause
    this._backdrop.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    this._root.appendChild(this._backdrop);
  }

  isOpen() {
    return this._backdrop.classList.contains('is-visible');
  }

  show({ cachedCount = 0, totalCount = 0 } = {}) {
    if (this._resolver) {
      this._finish('dismissed');
    }

    const safeTotal = Math.max(Number(cachedCount) || 0, Number(totalCount) || 0);
    this._dontAskCheckbox.checked = false;
    this._bodyEl.textContent = t(
      'chunkPromptBody',
      [String(cachedCount), String(safeTotal)],
      'Found cached AI chunks for this episode ($1 / $2). How would you like to proceed?'
    );
    this._backdrop.classList.add('is-visible');

    this._keyHandler = (e) => {
      if (!this.isOpen()) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this._finish('cacheOnly');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        this._finish('continue');
      }
    };
    window.addEventListener('keydown', this._keyHandler, true);

    return new Promise((resolve) => {
      this._resolver = resolve;
    });
  }

  dismiss() {
    if (!this._resolver && !this.isOpen()) return;
    this._finish('dismissed');
  }

  _finish(action) {
    const dontAskAgain = Boolean(this._dontAskCheckbox.checked);
    this._backdrop.classList.remove('is-visible');
    try {
      const rootNode = this._root && typeof this._root.getRootNode === 'function' ? this._root.getRootNode() : null;
      if (rootNode && rootNode.activeElement && typeof rootNode.activeElement.blur === 'function') {
        rootNode.activeElement.blur();
      }
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
    } catch {
      // Ignore blur errors
    }
    if (this._keyHandler) {
      window.removeEventListener('keydown', this._keyHandler, true);
      this._keyHandler = null;
    }
    const resolve = this._resolver;
    this._resolver = null;
    if (resolve) {
      resolve({ action, dontAskAgain });
    }
  }

  destroy() {
    this.dismiss();
    this._backdrop.remove();
  }
}
