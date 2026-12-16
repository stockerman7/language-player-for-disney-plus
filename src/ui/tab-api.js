// [API] Tab — Pinned 2-way sub-tabs:
//   1) [AI 싱크]: Gemini audio auto-sync API key, model, connection test & manual trigger
//   2) [청크]: Independent Chunk LLM API key, lightweight model, auto-preprocess & search tab policy

import {
  CHUNK_CATEGORY_KEYS,
  CHUNK_MODELS,
  DEFAULT_CHUNK_API,
  DEFAULT_CHUNK_FILTER,
  GEMINI_MODELS,
} from '../storage/settings.js';
import { t } from '../core/i18n.js';

const GEMINI_API_KEY_URL = 'https://aistudio.google.com/apikey';

function formatDelta001(n) {
  const rounded = Math.round(Number(n || 0) * 100) / 100;
  const sign = rounded >= 0 ? '+' : '';
  return `${sign}${rounded.toFixed(2)}s`;
}

function createEyeIconSvg(visible) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  if (!visible) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M2.2 12s3.6-6.5 9.8-6.5S21.8 12 21.8 12s-3.6 6.5-9.8 6.5S2.2 12 2.2 12Z');
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '12');
    circle.setAttribute('r', '3');
    svg.append(path, circle);
  } else {
    const p1 = document.createElementNS(ns, 'path');
    p1.setAttribute('d', 'M10.6 5.6A10.7 10.7 0 0 1 12 5.5c6.2 0 9.8 6.5 9.8 6.5a16.8 16.8 0 0 1-3.3 4.1');
    const p2 = document.createElementNS(ns, 'path');
    p2.setAttribute('d', 'M14.1 14.1a3 3 0 0 1-4.2-4.2');
    const p3 = document.createElementNS(ns, 'path');
    p3.setAttribute('d', 'M6.6 6.6A16.4 16.4 0 0 0 2.2 12s3.6 6.5 9.8 6.5a10.4 10.4 0 0 0 4.8-1.2');
    const slash = document.createElementNS(ns, 'line');
    slash.setAttribute('x1', '3');
    slash.setAttribute('y1', '3');
    slash.setAttribute('x2', '21');
    slash.setAttribute('y2', '21');
    svg.append(p1, p2, p3, slash);
  }
  return svg;
}

function createExternalLinkIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const box = document.createElementNS(ns, 'path');
  box.setAttribute('d', 'M14 4h6v6');
  const arrow = document.createElementNS(ns, 'path');
  arrow.setAttribute('d', 'M10 14 20 4');
  const frame = document.createElementNS(ns, 'path');
  frame.setAttribute('d', 'M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5');
  svg.append(frame, box, arrow);
  return svg;
}

function createGetApiKeyLink() {
  const link = document.createElement('a');
  link.className = 'dlp-api-key-link';
  link.href = GEMINI_API_KEY_URL;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.title = t('apiGetKeyTitle', undefined, 'Get a Gemini API key in Google AI Studio');

  const label = document.createElement('span');
  label.textContent = t('apiGetKeyLink', undefined, 'Get API Key');
  link.append(label, createExternalLinkIconSvg());
  return link;
}

function createChevronIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'dlp-filter-chevron');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M4 6l4 4 4-4');
  svg.appendChild(path);
  return svg;
}

export class ApiTab {
  constructor({
    onSaveApiConfig,
    onSaveChunkApiConfig,
    onSaveChunkFilter,
    onContinueChunkAnalysis,
    onReanalyzeEpisode,
    onClearChunkCache,
    onTestConnection,
    onRunAiSync,
  }) {
    this._onSaveApiConfig = onSaveApiConfig;
    this._onSaveChunkApiConfig = onSaveChunkApiConfig;
    this._onSaveChunkFilter = onSaveChunkFilter;
    this._onContinueChunkAnalysis = onContinueChunkAnalysis;
    this._onReanalyzeEpisode = onReanalyzeEpisode;
    this._onClearChunkCache = onClearChunkCache;
    this._onTestConnection = onTestConnection;
    this._onRunAiSync = onRunAiSync;

    this._activeSubTab = 'aiSync'; // 'aiSync' | 'chunk'
    this._filterDetailOpen = false;
    this._filterPresetBtns = {};
    this._filterCheckboxes = {};

    this._lastSavedKey = '';
    this._lastSavedModel = GEMINI_MODELS[0].id;
    this._testing = false;
    this._running = false;

    this._lastSavedChunkKey = '';
    this._lastSavedChunkModel = DEFAULT_CHUNK_API.model;
    this._chunkTesting = false;

    this.el = document.createElement('div');
    this.el.className = 'dlp-panel';
    this.el.setAttribute('role', 'tabpanel');

    // Pinned 2-way sub-tabs bar matching [스타일] tab ([ 주 자막 | 보조 자막 ])
    const subTabsWrap = document.createElement('div');
    subTabsWrap.className = 'dlp-style-subtabs';

    const subTabsBar = document.createElement('div');
    subTabsBar.className = 'dlp-style-seg';
    subTabsBar.setAttribute('role', 'tablist');
    subTabsBar.setAttribute('aria-label', t('apiSubtabAria', undefined, 'Choose API settings section'));

    this._aiSubTabBtn = this._buildSubTabButton('aiSync', t('hdrAiSyncLabel', undefined, 'AI Sync'), true);
    this._chunkSubTabBtn = this._buildSubTabButton('chunk', t('hdrAiChunkLabel', undefined, 'AI Chunk'), false);
    this._aiSubTabDot = this._aiSubTabBtn.querySelector('.dlp-style-subtab-dot');
    this._chunkSubTabDot = this._chunkSubTabBtn.querySelector('.dlp-style-subtab-dot');

    subTabsBar.append(this._aiSubTabBtn, this._chunkSubTabBtn);
    subTabsWrap.appendChild(subTabsBar);

    const scroll = document.createElement('div');
    scroll.className = 'dlp-scroll';

    this._aiView = this._buildAiSyncView();
    this._chunkView = this._buildChunkView();
    this._chunkView.style.display = 'none';

    scroll.append(this._aiView, this._chunkView);
    this.el.append(subTabsWrap, scroll);
  }

  _buildSubTabButton(id, label, active) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = active ? 'dlp-style-subtab is-active' : 'dlp-style-subtab';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(active));

    const dot = document.createElement('span');
    dot.className = 'dlp-style-subtab-dot';
    dot.setAttribute('aria-hidden', 'true');

    const text = document.createElement('span');
    text.textContent = label;

    btn.append(dot, text);
    btn.addEventListener('click', () => this.selectSubTab(id));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const next = id === 'aiSync' ? 'chunk' : 'aiSync';
        this.selectSubTab(next);
        (next === 'aiSync' ? this._aiSubTabBtn : this._chunkSubTabBtn).focus();
      }
    });
    return btn;
  }

  selectSubTab(subTab) {
    const next = subTab === 'chunk' ? 'chunk' : 'aiSync';
    this._activeSubTab = next;
    const isAi = next === 'aiSync';

    this._aiSubTabBtn.classList.toggle('is-active', isAi);
    this._aiSubTabBtn.setAttribute('aria-selected', String(isAi));
    this._chunkSubTabBtn.classList.toggle('is-active', !isAi);
    this._chunkSubTabBtn.setAttribute('aria-selected', String(!isAi));

    this._aiView.style.display = isAi ? 'flex' : 'none';
    this._chunkView.style.display = isAi ? 'none' : 'flex';
  }

  _buildAiSyncView() {
    const list = document.createElement('div');
    list.className = 'dlp-section-list';

    // Card 1: Gemini API Key + Model + Save / Test
    const apiCard = document.createElement('section');
    apiCard.className = 'dlp-card';

    const cardHeader = document.createElement('div');
    cardHeader.className = 'dlp-card-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'dlp-card-title';
    const titleText = document.createElement('span');
    titleText.textContent = t('apiAiSyncCardTitle', undefined, 'AI Sync API Settings');
    const tag = document.createElement('span');
    tag.className = 'dlp-card-tag';
    tag.textContent = 'AI SYNC';
    titleWrap.append(titleText, tag);
    cardHeader.appendChild(titleWrap);

    const keyField = document.createElement('div');
    keyField.className = 'dlp-field';
    const keyLabelRow = document.createElement('div');
    keyLabelRow.className = 'dlp-field-row dlp-api-label-row';
    const keyLabel = document.createElement('span');
    keyLabel.className = 'dlp-field-label';
    keyLabel.textContent = t('apiKeyLabel', undefined, 'Gemini API Key');
    this._keyStateVal = document.createElement('span');
    this._keyStateVal.className = 'dlp-field-val';
    this._keyStateVal.textContent = t('apiKeyUnset', undefined, 'Not set');
    keyLabelRow.append(keyLabel, this._keyStateVal, createGetApiKeyLink());

    const keyInputRow = document.createElement('div');
    keyInputRow.className = 'dlp-api-input-row';
    this._keyInput = document.createElement('input');
    this._keyInput.type = 'password';
    this._keyInput.className = 'dlp-hex-input';
    this._keyInput.placeholder = 'AIzaSy...';
    this._keyInput.autocomplete = 'off';
    this._keyInput.spellcheck = false;

    this._eyeBtn = document.createElement('button');
    this._eyeBtn.type = 'button';
    this._eyeBtn.className = 'dlp-btn dlp-api-eye-btn';
    this._setKeyVisibilityIcon(this._eyeBtn, false);
    this._eyeBtn.addEventListener('click', () => {
      const nextVisible = this._keyInput.type === 'password';
      this._keyInput.type = nextVisible ? 'text' : 'password';
      this._setKeyVisibilityIcon(this._eyeBtn, nextVisible);
    });

    keyInputRow.append(this._keyInput, this._eyeBtn);
    keyField.append(keyLabelRow, keyInputRow);

    const modelField = document.createElement('div');
    modelField.className = 'dlp-field';
    const modelLabelRow = document.createElement('div');
    modelLabelRow.className = 'dlp-field-row';
    const modelLabel = document.createElement('span');
    modelLabel.className = 'dlp-field-label';
    modelLabel.textContent = t('apiModelLabel', undefined, 'Model');
    modelLabelRow.appendChild(modelLabel);

    this._modelSelect = document.createElement('select');
    this._modelSelect.className = 'dlp-select';
    for (const m of GEMINI_MODELS) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      this._modelSelect.appendChild(opt);
    }

    this._modelDesc = document.createElement('div');
    this._modelDesc.className = 'dlp-api-desc';
    this._modelDesc.textContent = GEMINI_MODELS[0].description;

    this._modelSelect.addEventListener('change', () => {
      this._updateModelDescription(this._modelSelect.value);
    });

    modelField.append(modelLabelRow, this._modelSelect, this._modelDesc);

    const btnRow = document.createElement('div');
    btnRow.className = 'dlp-hotkey-actions';

    this._saveBtn = document.createElement('button');
    this._saveBtn.type = 'button';
    this._saveBtn.className = 'dlp-btn dlp-btn-primary';
    this._saveBtn.textContent = t('apiBtnSave', undefined, 'Save');
    this._saveBtn.addEventListener('click', () => this._handleSave());

    this._testBtn = document.createElement('button');
    this._testBtn.type = 'button';
    this._testBtn.className = 'dlp-btn';
    this._testBtn.textContent = t('apiBtnTest', undefined, 'Test Connection');
    this._testBtn.addEventListener('click', () => this._handleTest());

    btnRow.append(this._saveBtn, this._testBtn);

    this._feedbackEl = document.createElement('div');
    this._feedbackEl.className = 'dlp-api-feedback';

    apiCard.append(cardHeader, keyField, modelField, btnRow, this._feedbackEl);

    // Card 2: AI Auto-Sync Execution & Status
    const syncCard = document.createElement('section');
    syncCard.className = 'dlp-card';

    const syncHeader = document.createElement('div');
    syncHeader.className = 'dlp-card-header';
    const syncTitle = document.createElement('div');
    syncTitle.className = 'dlp-card-title';
    syncTitle.textContent = t('apiAiStatusCardTitle', undefined, 'AI Auto-Sync Status');
    syncHeader.appendChild(syncTitle);

    this._aiStatusSummary = document.createElement('div');
    this._aiStatusSummary.className = 'dlp-api-status-box';
    this._aiStatusSummary.textContent = t(
      'apiAiStatusIdle',
      undefined,
      'Idle · Turn on the top AI Sync switch or click below to run.'
    );

    this._runNowBtn = document.createElement('button');
    this._runNowBtn.type = 'button';
    this._runNowBtn.className = 'dlp-btn dlp-btn-primary';
    this._runNowBtn.textContent = t('apiRunAiSyncBtn', undefined, 'Run AI Auto-Sync Now (0.01s)');
    this._runNowBtn.addEventListener('click', () => this._handleRunNow());

    syncCard.append(syncHeader, this._aiStatusSummary, this._runNowBtn);

    const tip = document.createElement('div');
    tip.className = 'dlp-tip-box';
    const p1 = document.createElement('p');
    p1.className = 'dlp-tip-p';
    const s1 = document.createElement('strong');
    s1.textContent = t('apiAiTipHowTitle', undefined, 'How it works: ');
    const t1 = document.createTextNode(
      t(
        'apiAiTipHowBody',
        undefined,
        'Samples 8.5 seconds of Disney+ tab audio without interruption and combines Gemini audio analysis with 300–3400Hz voice energy onset detection (10ms) to align subtitle timing.'
      )
    );
    p1.append(s1, t1);

    const p2 = document.createElement('p');
    p2.className = 'dlp-tip-p';
    const s2 = document.createElement('strong');
    s2.textContent = t('apiAiTipSecTitle', undefined, 'Privacy: ');
    const t2 = document.createTextNode(
      t(
        'apiAiTipSecBody',
        undefined,
        "Your API key stays strictly in local browser storage (chrome.storage.local) and is sent only to Google's official Gemini API."
      )
    );
    p2.append(s2, t2);
    tip.append(p1, p2);

    list.append(apiCard, syncCard, tip);
    return list;
  }

  _buildChunkView() {
    const list = document.createElement('div');
    list.className = 'dlp-section-list';

    // Card 1: Independent Chunk LLM API settings
    const chunkCard = document.createElement('section');
    chunkCard.className = 'dlp-card';

    const cardHeader = document.createElement('div');
    cardHeader.className = 'dlp-card-header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'dlp-card-title';
    const titleText = document.createElement('span');
    titleText.textContent = t('apiChunkCardTitle', undefined, 'AI Chunk API Settings');
    const tag = document.createElement('span');
    tag.className = 'dlp-card-tag';
    tag.textContent = 'AI CHUNK';
    titleWrap.append(titleText, tag);
    cardHeader.appendChild(titleWrap);

    // Chunk API Key
    const keyField = document.createElement('div');
    keyField.className = 'dlp-field';
    const keyLabelRow = document.createElement('div');
    keyLabelRow.className = 'dlp-field-row dlp-api-label-row';
    const keyLabel = document.createElement('span');
    keyLabel.className = 'dlp-field-label';
    keyLabel.textContent = t('apiKeyLabel', undefined, 'Gemini API Key');
    this._chunkKeyStateVal = document.createElement('span');
    this._chunkKeyStateVal.className = 'dlp-field-val';
    this._chunkKeyStateVal.textContent = t('apiKeyUnset', undefined, 'Not set');
    keyLabelRow.append(keyLabel, this._chunkKeyStateVal, createGetApiKeyLink());

    const keyInputRow = document.createElement('div');
    keyInputRow.className = 'dlp-api-input-row';
    this._chunkKeyInput = document.createElement('input');
    this._chunkKeyInput.type = 'password';
    this._chunkKeyInput.className = 'dlp-hex-input';
    this._chunkKeyInput.placeholder = 'AIzaSy...';
    this._chunkKeyInput.autocomplete = 'off';
    this._chunkKeyInput.spellcheck = false;

    this._chunkEyeBtn = document.createElement('button');
    this._chunkEyeBtn.type = 'button';
    this._chunkEyeBtn.className = 'dlp-btn dlp-api-eye-btn';
    this._setKeyVisibilityIcon(this._chunkEyeBtn, false);
    this._chunkEyeBtn.addEventListener('click', () => {
      const nextVisible = this._chunkKeyInput.type === 'password';
      this._chunkKeyInput.type = nextVisible ? 'text' : 'password';
      this._setKeyVisibilityIcon(this._chunkEyeBtn, nextVisible);
    });

    keyInputRow.append(this._chunkKeyInput, this._chunkEyeBtn);
    keyField.append(keyLabelRow, keyInputRow);

    // Chunk Model selector
    const modelField = document.createElement('div');
    modelField.className = 'dlp-field';
    const modelLabelRow = document.createElement('div');
    modelLabelRow.className = 'dlp-field-row';
    const modelLabel = document.createElement('span');
    modelLabel.className = 'dlp-field-label';
    modelLabel.textContent = t('apiModelLabel', undefined, 'Model');
    modelLabelRow.appendChild(modelLabel);

    this._chunkModelSelect = document.createElement('select');
    this._chunkModelSelect.className = 'dlp-select';
    for (const m of CHUNK_MODELS) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label;
      this._chunkModelSelect.appendChild(opt);
    }

    this._chunkModelDesc = document.createElement('div');
    this._chunkModelDesc.className = 'dlp-api-desc';
    this._chunkModelDesc.textContent = CHUNK_MODELS[0].description;

    this._chunkModelSelect.addEventListener('change', () => {
      this._updateChunkModelDescription(this._chunkModelSelect.value);
    });

    modelField.append(modelLabelRow, this._chunkModelSelect, this._chunkModelDesc);

    // Save + Test buttons
    const btnRow = document.createElement('div');
    btnRow.className = 'dlp-hotkey-actions';

    this._chunkSaveBtn = document.createElement('button');
    this._chunkSaveBtn.type = 'button';
    this._chunkSaveBtn.className = 'dlp-btn dlp-btn-primary';
    this._chunkSaveBtn.textContent = t('apiBtnSave', undefined, 'Save');
    this._chunkSaveBtn.addEventListener('click', () => this._handleSaveChunk());

    this._chunkTestBtn = document.createElement('button');
    this._chunkTestBtn.type = 'button';
    this._chunkTestBtn.className = 'dlp-btn';
    this._chunkTestBtn.textContent = t('apiBtnTest', undefined, 'Test Connection');
    this._chunkTestBtn.addEventListener('click', () => this._handleTestChunk());

    btnRow.append(this._chunkSaveBtn, this._chunkTestBtn);

    this._chunkFeedbackEl = document.createElement('div');
    this._chunkFeedbackEl.className = 'dlp-api-feedback';

    chunkCard.append(cardHeader, keyField, modelField, btnRow, this._chunkFeedbackEl);

    // Card 2: Chunk Preprocessing & Search Tab Options
    const optCard = document.createElement('section');
    optCard.className = 'dlp-card';

    const optHeader = document.createElement('div');
    optHeader.className = 'dlp-card-header';
    const optTitle = document.createElement('div');
    optTitle.className = 'dlp-card-title';
    optTitle.textContent = t('apiChunkOptCardTitle', undefined, 'Pre-Analysis & Search Tab Options');
    optHeader.appendChild(optTitle);

    // Auto-preprocess checkbox
    const autoWrap = document.createElement('label');
    autoWrap.className = 'dlp-checkbox-row';
    this._chunkAutoCheckbox = document.createElement('input');
    this._chunkAutoCheckbox.type = 'checkbox';
    this._chunkAutoCheckbox.className = 'dlp-checkbox';
    this._chunkAutoCheckbox.checked = true;
    this._chunkAutoCheckbox.addEventListener('change', () => {
      if (this._onSaveChunkApiConfig) {
        this._onSaveChunkApiConfig({ autoPreprocess: Boolean(this._chunkAutoCheckbox.checked) });
      }
    });

    const autoTitle = document.createElement('span');
    autoTitle.className = 'dlp-checkbox-title';
    autoTitle.textContent = t('apiChunkAutoLabel', undefined, 'Auto-analyze new chunks (off: cached chunks only)');
    autoWrap.append(this._chunkAutoCheckbox, autoTitle);

    // Rewatch prompt checkbox
    const promptWrap = document.createElement('label');
    promptWrap.className = 'dlp-checkbox-row';
    this._chunkPromptCheckbox = document.createElement('input');
    this._chunkPromptCheckbox.type = 'checkbox';
    this._chunkPromptCheckbox.className = 'dlp-checkbox';
    this._chunkPromptCheckbox.checked = true;
    this._chunkPromptCheckbox.addEventListener('change', () => {
      if (this._onSaveChunkApiConfig) {
        this._onSaveChunkApiConfig({
          promptOnCachedEpisode: Boolean(this._chunkPromptCheckbox.checked),
        });
      }
    });

    const promptTitle = document.createElement('span');
    promptTitle.className = 'dlp-checkbox-title';
    promptTitle.textContent = t(
      'apiChunkPromptLabel',
      undefined,
      'Ask before reusing cached chunks on rewatch'
    );
    promptWrap.append(this._chunkPromptCheckbox, promptTitle);

    // Search tab mode segmented toggle
    const tabField = document.createElement('div');
    tabField.className = 'dlp-field';
    const tabLabelRow = document.createElement('div');
    tabLabelRow.className = 'dlp-field-row';
    const tabLabel = document.createElement('span');
    tabLabel.className = 'dlp-field-label';
    tabLabel.textContent = t('apiSearchTabLabel', undefined, 'Search tab behavior');
    tabLabelRow.appendChild(tabLabel);

    const seg = document.createElement('div');
    seg.className = 'dlp-segmented';
    this._tabReuseBtn = document.createElement('button');
    this._tabReuseBtn.type = 'button';
    this._tabReuseBtn.className = 'dlp-seg-btn is-active';
    this._tabReuseBtn.textContent = t('apiSearchTabReuse', undefined, 'Reuse 1 Search Tab');
    this._tabReuseBtn.addEventListener('click', () => {
      if (this._onSaveChunkApiConfig) {
        this._onSaveChunkApiConfig({ searchTabMode: 'reuse' });
      }
    });

    this._tabNewBtn = document.createElement('button');
    this._tabNewBtn.type = 'button';
    this._tabNewBtn.className = 'dlp-seg-btn';
    this._tabNewBtn.textContent = t('apiSearchTabNew', undefined, 'Open New Tab');
    this._tabNewBtn.addEventListener('click', () => {
      if (this._onSaveChunkApiConfig) {
        this._onSaveChunkApiConfig({ searchTabMode: 'new' });
      }
    });

    seg.append(this._tabReuseBtn, this._tabNewBtn);
    tabField.append(tabLabelRow, seg);

    this._continueChunkBtn = document.createElement('button');
    this._continueChunkBtn.type = 'button';
    this._continueChunkBtn.className = 'dlp-btn dlp-btn-primary';
    this._continueChunkBtn.textContent = t('apiContinueChunkBtn', undefined, 'Continue Chunk Analysis');
    this._continueChunkBtn.addEventListener('click', () => this._handleContinueChunkAnalysis());

    const cacheBtnRow = document.createElement('div');
    cacheBtnRow.className = 'dlp-hotkey-actions';

    this._reanalyzeEpBtn = document.createElement('button');
    this._reanalyzeEpBtn.type = 'button';
    this._reanalyzeEpBtn.className = 'dlp-btn';
    this._reanalyzeEpBtn.textContent = t('apiReanalyzeEpBtn', undefined, 'Re-analyze Chunks');
    this._reanalyzeEpBtn.addEventListener('click', () => this._handleReanalyzeEpisode());

    this._clearChunkCacheBtn = document.createElement('button');
    this._clearChunkCacheBtn.type = 'button';
    this._clearChunkCacheBtn.className = 'dlp-btn';
    this._clearChunkCacheBtn.textContent = t('apiClearCacheBtn', undefined, 'Reset All Cache');
    this._clearChunkCacheBtn.addEventListener('click', () => this._handleClearChunkCache());

    cacheBtnRow.append(this._reanalyzeEpBtn, this._clearChunkCacheBtn);

    optCard.append(optHeader, autoWrap, promptWrap, this._continueChunkBtn, cacheBtnRow, tabField);

    // Card 3: Chunk Display Filter (placed directly above Tip box)
    const filterCard = document.createElement('section');
    filterCard.className = 'dlp-card';

    const filterHeader = document.createElement('div');
    filterHeader.className = 'dlp-card-header';
    const filterTitle = document.createElement('div');
    filterTitle.className = 'dlp-card-title';
    filterTitle.textContent = t('apiChunkFilterCardTitle', undefined, 'Chunk Display Filter');
    this._filterPresetBadge = document.createElement('span');
    this._filterPresetBadge.className = 'dlp-card-badge dlp-filter-badge';
    this._filterPresetBadge.textContent = t('apiChunkFilterPresetImmersion', undefined, 'Immersion');
    filterHeader.append(filterTitle, this._filterPresetBadge);

    const presetSeg = document.createElement('div');
    presetSeg.className = 'dlp-segmented dlp-segmented-3';
    presetSeg.setAttribute('role', 'group');
    presetSeg.setAttribute(
      'aria-label',
      t('apiChunkFilterCardTitle', undefined, 'Chunk Display Filter')
    );

    const presetDefs = [
      { id: 'all', label: t('apiChunkFilterPresetAll', undefined, 'All') },
      { id: 'immersion', label: t('apiChunkFilterPresetImmersion', undefined, 'Immersion') },
      { id: 'minimal', label: t('apiChunkFilterPresetMinimal', undefined, 'Core Only') },
    ];
    for (const presetDef of presetDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        presetDef.id === DEFAULT_CHUNK_FILTER.preset ? 'dlp-seg-btn is-active' : 'dlp-seg-btn';
      btn.textContent = presetDef.label;
      btn.addEventListener('click', () => {
        if (this._onSaveChunkFilter) {
          this._onSaveChunkFilter({ preset: presetDef.id });
        }
      });
      this._filterPresetBtns[presetDef.id] = btn;
      presetSeg.appendChild(btn);
    }

    this._filterAccordionBtn = document.createElement('button');
    this._filterAccordionBtn.type = 'button';
    this._filterAccordionBtn.className = 'dlp-filter-accordion-btn';
    this._filterAccordionBtn.setAttribute('aria-expanded', 'false');

    const accLabel = document.createElement('span');
    accLabel.className = 'dlp-filter-accordion-label';
    accLabel.textContent = t('apiChunkFilterDetailToggle', undefined, 'Filter Categories');

    const accRight = document.createElement('span');
    accRight.className = 'dlp-filter-accordion-right';
    this._filterCountBadge = document.createElement('span');
    this._filterCountBadge.className = 'dlp-filter-count';
    this._filterCountBadge.textContent = '3/4';
    accRight.append(this._filterCountBadge, createChevronIconSvg());

    this._filterAccordionBtn.append(accLabel, accRight);
    this._filterAccordionBtn.addEventListener('click', () => {
      this._filterDetailOpen = !this._filterDetailOpen;
      this._filterAccordionBtn.classList.toggle('is-open', this._filterDetailOpen);
      this._filterAccordionBtn.setAttribute('aria-expanded', String(this._filterDetailOpen));
      this._filterAccordionBody.classList.toggle('is-open', this._filterDetailOpen);
    });

    this._filterAccordionBody = document.createElement('div');
    this._filterAccordionBody.className = 'dlp-filter-accordion-body';

    const categoryDefs = [
      {
        key: 'idiom_phrasal',
        title: t(
          'apiChunkFilterCatIdiomTitle',
          undefined,
          'Phrasal Verbs · Idioms · Collocations'
        ),
        desc: t(
          'apiChunkFilterCatIdiomDesc',
          undefined,
          'e.g. put up with, worth a shot, make sense'
        ),
      },
      {
        key: 'spoken_expr',
        title: t(
          'apiChunkFilterCatSpokenTitle',
          undefined,
          'Spoken Expressions · Exclamations'
        ),
        desc: t(
          'apiChunkFilterCatSpokenDesc',
          undefined,
          'e.g. What the hell, Fair enough, Beats me'
        ),
      },
      {
        key: 'cultural_icon',
        title: t(
          'apiChunkFilterCatCulturalTitle',
          undefined,
          'Famous People · Cultural Icons'
        ),
        desc: t(
          'apiChunkFilterCatCulturalDesc',
          undefined,
          'e.g. Albert Einstein, Shakespeare, Taylor Swift'
        ),
      },
      {
        key: 'advanced_vocab',
        title: t(
          'apiChunkFilterCatVocabTitle',
          undefined,
          'Advanced Vocab · Uncommon Words'
        ),
        desc: t(
          'apiChunkFilterCatVocabDesc',
          undefined,
          'e.g. grenade, splintery, chandelier'
        ),
      },
    ];

    for (const def of categoryDefs) {
      const row = document.createElement('label');
      row.className = 'dlp-checkbox-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'dlp-checkbox';
      cb.checked = Boolean(DEFAULT_CHUNK_FILTER.categories[def.key]);
      cb.addEventListener('change', () => {
        if (this._onSaveChunkFilter) {
          this._onSaveChunkFilter({
            categories: { [def.key]: Boolean(cb.checked) },
          });
        }
      });

      const textCol = document.createElement('span');
      textCol.className = 'dlp-checkbox-text';
      const titleEl = document.createElement('span');
      titleEl.className = 'dlp-checkbox-title';
      titleEl.textContent = def.title;
      const descEl = document.createElement('span');
      descEl.className = 'dlp-checkbox-desc';
      descEl.textContent = def.desc;
      textCol.append(titleEl, descEl);

      row.append(cb, textCol);
      this._filterCheckboxes[def.key] = cb;
      this._filterAccordionBody.appendChild(row);
    }

    const filterHint = document.createElement('div');
    filterHint.className = 'dlp-api-desc';
    filterHint.textContent = t(
      'apiChunkFilterHint',
      undefined,
      'Filter changes apply instantly with 0 API calls. Chunks added via Alt(Option)+Hover are always shown.'
    );

    filterCard.append(
      filterHeader,
      presetSeg,
      this._filterAccordionBtn,
      this._filterAccordionBody,
      filterHint
    );

    // Tip box
    const tip = document.createElement('div');
    tip.className = 'dlp-tip-box';
    const p0 = document.createElement('p');
    p0.className = 'dlp-tip-p';
    const s0 = document.createElement('strong');
    s0.textContent = t('apiChunkTipHowTitle', undefined, 'How it works: ');
    const t0 = document.createTextNode(
      t(
        'apiChunkTipHowBody',
        undefined,
        'Analyzes ~60 cues (2–3 min) ahead using a sliding window to minimize API usage. Analyzed episodes are cached locally so reloads and rewatches use 0 API calls.'
      )
    );
    p0.append(s0, t0);

    const p1 = document.createElement('p');
    p1.className = 'dlp-tip-p';
    const s1 = document.createElement('strong');
    s1.textContent = t('apiChunkTipHoverTitle', undefined, 'Hover tips: ');
    const t1 = document.createTextNode(
      t(
        'apiChunkTipHoverBody',
        undefined,
        'Hover underlined chunks (phrasal verbs, idioms, cultural icons) for instant definitions. Hold Alt(Option)+Hover to look up & add any word as a chunk, or Shift+Hover to remove an unwanted chunk.'
      )
    );
    p1.append(s1, t1);

    const p2 = document.createElement('p');
    p2.className = 'dlp-tip-p';
    const s2 = document.createElement('strong');
    s2.textContent = t('apiChunkTipFallbackTitle', undefined, 'Independent & offline fallback: ');
    const t2 = document.createTextNode(
      t(
        'apiChunkTipFallbackBody',
        undefined,
        'The Chunk API key is stored separately from AI Sync. Without a key or when quota is reached, a built-in phrasal verb & idiom dictionary keeps Chunk Mode working.'
      )
    );
    p2.append(s2, t2);

    const p3 = document.createElement('p');
    p3.className = 'dlp-tip-p dlp-tip-warn';
    const s3 = document.createElement('strong');
    s3.textContent = t('apiChunkTipCacheWarnTitle', undefined, 'Cache reset warning: ');
    const t3 = document.createTextNode(
      t(
        'apiChunkTipCacheWarnBody',
        undefined,
        'Resetting the chunk cache deletes saved episode analyses, causing API calls (and RPM/RPD quota) to be consumed again when rewatching those episodes.'
      )
    );
    p3.append(s3, t3);
    tip.append(p0, p1, p2, p3);

    list.append(chunkCard, optCard, filterCard, tip);
    return list;
  }

  _setKeyVisibilityIcon(btn, visible) {
    btn.textContent = '';
    btn.appendChild(createEyeIconSvg(visible));
    const label = visible
      ? t('apiKeyHide', undefined, 'Hide API key')
      : t('apiKeyShow', undefined, 'Show API key');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(Boolean(visible)));
  }

  _updateModelDescription(modelId) {
    const found = GEMINI_MODELS.find((m) => m.id === modelId);
    this._modelDesc.textContent = found ? found.description : '';
  }

  _updateChunkModelDescription(modelId) {
    const found = CHUNK_MODELS.find((m) => m.id === modelId);
    this._chunkModelDesc.textContent = found ? found.description : '';
  }

  showNotice(message, variant = 'info', target = 'aiSync') {
    const el = target === 'chunk' ? this._chunkFeedbackEl : this._feedbackEl;
    el.textContent = message;
    el.className = `dlp-api-feedback is-visible is-${variant}`;
  }

  async _handleSave() {
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;
    await this._onSaveApiConfig({ apiKey, model });
    this._lastSavedKey = apiKey;
    this._lastSavedModel = model;
    this.showNotice(
      apiKey
        ? t('apiFeedbackSaved', undefined, 'API key and model settings saved.')
        : t('apiFeedbackCleared', undefined, 'API key cleared.'),
      apiKey ? 'ok' : 'info',
      'aiSync'
    );
  }

  async _handleTest() {
    if (this._testing) return;
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;
    if (!apiKey) {
      this.showNotice(t('apiFeedbackEnterKey', undefined, 'Please enter your Gemini API key first.'), 'error', 'aiSync');
      return;
    }

    this._testing = true;
    this._testBtn.disabled = true;
    this._testBtn.textContent = t('apiBtnTesting', undefined, 'Testing…');
    this.showNotice(t('apiFeedbackTesting', [model], 'Checking connection to $1…'), 'info', 'aiSync');

    try {
      const res = await this._onTestConnection({ apiKey, model });
      if (res && res.ok) {
        this.showNotice(t('apiFeedbackTestOk', [res.model, res.latencyMs], 'Connected · $1 ($2ms)'), 'ok', 'aiSync');
      } else {
        this.showNotice(
          res?.error || t('apiFeedbackTestFail', undefined, 'Connection test failed.'),
          'error',
          'aiSync'
        );
      }
    } finally {
      this._testing = false;
      this._testBtn.disabled = false;
      this._testBtn.textContent = t('apiBtnTest', undefined, 'Test Connection');
    }
  }

  async _handleSaveChunk() {
    const apiKey = this._chunkKeyInput.value.trim();
    const model = this._chunkModelSelect.value;
    if (this._onSaveChunkApiConfig) {
      await this._onSaveChunkApiConfig({ apiKey, model });
    }
    this._lastSavedChunkKey = apiKey;
    this._lastSavedChunkModel = model;
    this.showNotice(
      apiKey
        ? t('apiFeedbackChunkSaved', undefined, 'Chunk API key and model settings saved.')
        : t('apiFeedbackChunkCleared', undefined, 'Chunk API key cleared (using built-in dictionary fallback).'),
      apiKey ? 'ok' : 'info',
      'chunk'
    );
  }

  async _handleTestChunk() {
    if (this._chunkTesting) return;
    const apiKey = this._chunkKeyInput.value.trim();
    const model = this._chunkModelSelect.value;
    if (!apiKey) {
      this.showNotice(
        t('apiFeedbackEnterChunkKey', undefined, 'Please enter your Chunk Gemini API key first.'),
        'error',
        'chunk'
      );
      return;
    }

    this._chunkTesting = true;
    this._chunkTestBtn.disabled = true;
    this._chunkTestBtn.textContent = t('apiBtnTesting', undefined, 'Testing…');
    this.showNotice(t('apiFeedbackTesting', [model], 'Checking connection to $1…'), 'info', 'chunk');

    try {
      const res = await this._onTestConnection({ apiKey, model });
      if (res && res.ok) {
        this.showNotice(t('apiFeedbackTestOk', [res.model, res.latencyMs], 'Connected · $1 ($2ms)'), 'ok', 'chunk');
      } else {
        this.showNotice(
          res?.error || t('apiFeedbackTestFail', undefined, 'Connection test failed.'),
          'error',
          'chunk'
        );
      }
    } finally {
      this._chunkTesting = false;
      this._chunkTestBtn.disabled = false;
      this._chunkTestBtn.textContent = t('apiBtnTest', undefined, 'Test Connection');
    }
  }

  async _handleContinueChunkAnalysis() {
    if (!this._onContinueChunkAnalysis) return;
    this._continueChunkBtn.disabled = true;
    this._continueChunkBtn.textContent = t('apiContinueChunkBusy', undefined, 'Continuing…');
    try {
      const selectedModel = this._chunkModelSelect.value;
      const enteredKey = this._chunkKeyInput.value.trim();
      if (
        this._onSaveChunkApiConfig &&
        (selectedModel !== this._lastSavedChunkModel || enteredKey !== this._lastSavedChunkKey)
      ) {
        await this._onSaveChunkApiConfig({ apiKey: enteredKey, model: selectedModel });
        this._lastSavedChunkModel = selectedModel;
        this._lastSavedChunkKey = enteredKey;
      }
      const res = await this._onContinueChunkAnalysis();
      if (res && res.ok) {
        this.showNotice(
          t(
            'apiFeedbackContinueStarted',
            undefined,
            'Keeping saved chunks and continuing analysis for remaining lines.'
          ),
          'ok',
          'chunk'
        );
      } else {
        this.showNotice(
          res?.error ||
            t(
              'apiFeedbackReanalyzeNeedPlayback',
              undefined,
              'Play a Disney+ episode with AI Chunk ON to re-analyze.'
            ),
          'error',
          'chunk'
        );
      }
    } finally {
      this._continueChunkBtn.disabled = false;
      this._continueChunkBtn.textContent = t('apiContinueChunkBtn', undefined, 'Continue Chunk Analysis');
    }
  }

  async _handleReanalyzeEpisode() {
    if (!this._onReanalyzeEpisode) return;
    this._reanalyzeEpBtn.disabled = true;
    this._reanalyzeEpBtn.textContent = t('apiReanalyzeEpBusy', undefined, 'Re-analyzing…');
    try {
      const selectedModel = this._chunkModelSelect.value;
      const enteredKey = this._chunkKeyInput.value.trim();
      if (
        this._onSaveChunkApiConfig &&
        (selectedModel !== this._lastSavedChunkModel || enteredKey !== this._lastSavedChunkKey)
      ) {
        await this._onSaveChunkApiConfig({ apiKey: enteredKey, model: selectedModel });
        this._lastSavedChunkModel = selectedModel;
        this._lastSavedChunkKey = enteredKey;
      }
      const res = await this._onReanalyzeEpisode();
      if (res && res.ok) {
        this.showNotice(
          t(
            'apiFeedbackReanalyzeStarted',
            undefined,
            "Cleared this episode's cache and started re-analysis."
          ),
          'ok',
          'chunk'
        );
      } else {
        this.showNotice(
          res?.error ||
            t(
              'apiFeedbackReanalyzeNeedPlayback',
              undefined,
              'Play a Disney+ episode with AI Chunk ON to re-analyze.'
            ),
          'error',
          'chunk'
        );
      }
    } finally {
      this._reanalyzeEpBtn.disabled = false;
      this._reanalyzeEpBtn.textContent = t('apiReanalyzeEpBtn', undefined, 'Re-analyze Chunks');
    }
  }

  async _handleClearChunkCache() {
    if (!this._onClearChunkCache) return;
    this._clearChunkCacheBtn.disabled = true;
    this._clearChunkCacheBtn.textContent = t('apiClearCacheBusy', undefined, 'Resetting…');
    try {
      await this._onClearChunkCache();
      this.showNotice(t('apiFeedbackCacheCleared', undefined, 'Saved chunk cache has been reset.'), 'ok', 'chunk');
    } finally {
      this._clearChunkCacheBtn.disabled = false;
      this._clearChunkCacheBtn.textContent = t('apiClearCacheBtn', undefined, 'Reset All Cache');
    }
  }

  async _handleRunNow() {
    if (this._running) return;
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;

    if (!apiKey) {
      this.showNotice(
        t('apiFeedbackEnterAndSaveKey', undefined, 'Please enter and save your Gemini API key first.'),
        'error',
        'aiSync'
      );
      return;
    }

    // Fire-and-forget save BEFORE calling _onRunAiSync synchronously so getDisplayMedia keeps user gesture
    if (apiKey !== this._lastSavedKey || model !== this._lastSavedModel) {
      this._onSaveApiConfig({ apiKey, model });
      this._lastSavedKey = apiKey;
      this._lastSavedModel = model;
    }

    this._running = true;
    this._runNowBtn.disabled = true;
    this._runNowBtn.textContent = t('apiRunAiSyncBusy', undefined, 'Analyzing AI Sync…');
    try {
      const res = await this._onRunAiSync();
      if (res && res.ok) {
        this.showNotice(
          t('apiFeedbackAiDone', [formatDelta001(res.startOffset), res.matchedCount], 'Synced · AI Sync $1 ($2 lines matched)'),
          'ok',
          'aiSync'
        );
      } else if (res && res.error) {
        this.showNotice(res.error, 'error', 'aiSync');
      }
    } finally {
      this._running = false;
      this._runNowBtn.disabled = false;
      this._runNowBtn.textContent = t('apiRunAiSyncBtn', undefined, 'Run AI Auto-Sync Now (0.01s)');
    }
  }

  sync({ settings, adapterState }) {
    const aiCfg = settings.aiSync || {};
    const savedKey = aiCfg.apiKey || '';
    const savedModel = aiCfg.model || GEMINI_MODELS[0].id;

    if (document.activeElement !== this._keyInput && savedKey !== this._lastSavedKey) {
      this._keyInput.value = savedKey;
      this._lastSavedKey = savedKey;
    }
    if (document.activeElement !== this._modelSelect && savedModel !== this._lastSavedModel) {
      this._modelSelect.value = savedModel;
      this._lastSavedModel = savedModel;
      this._updateModelDescription(savedModel);
    }

    this._keyStateVal.textContent = savedKey
      ? t('apiKeySaved', undefined, 'Saved')
      : t('apiKeyUnset', undefined, 'Not set');

    const chunkCfg = settings.chunkApi || DEFAULT_CHUNK_API;
    const savedChunkKey = chunkCfg.apiKey || '';
    const savedChunkModel = chunkCfg.model || DEFAULT_CHUNK_API.model;

    if (document.activeElement !== this._chunkKeyInput && savedChunkKey !== this._lastSavedChunkKey) {
      this._chunkKeyInput.value = savedChunkKey;
      this._lastSavedChunkKey = savedChunkKey;
    }
    if (
      document.activeElement !== this._chunkModelSelect &&
      savedChunkModel !== this._lastSavedChunkModel
    ) {
      this._chunkModelSelect.value = savedChunkModel;
      this._lastSavedChunkModel = savedChunkModel;
      this._updateChunkModelDescription(savedChunkModel);
    }

    this._chunkKeyStateVal.textContent = savedChunkKey
      ? t('apiKeySaved', undefined, 'Saved')
      : t('apiKeyUnset', undefined, 'Not set');
    this._chunkAutoCheckbox.checked = chunkCfg.autoPreprocess !== false;
    if (this._chunkPromptCheckbox) {
      this._chunkPromptCheckbox.checked = chunkCfg.promptOnCachedEpisode !== false;
    }

    const isReuse = chunkCfg.searchTabMode !== 'new';
    this._tabReuseBtn.classList.toggle('is-active', isReuse);
    this._tabNewBtn.classList.toggle('is-active', !isReuse);

    // Chunk display filter sync
    const filterCfg = settings.chunkFilter || DEFAULT_CHUNK_FILTER;
    const filterCats = filterCfg.categories || DEFAULT_CHUNK_FILTER.categories;
    const activePreset = filterCfg.preset || DEFAULT_CHUNK_FILTER.preset;
    let enabledCount = 0;
    for (const key of CHUNK_CATEGORY_KEYS) {
      const checked = Boolean(filterCats[key]);
      if (checked) enabledCount += 1;
      if (this._filterCheckboxes[key]) {
        this._filterCheckboxes[key].checked = checked;
      }
    }
    for (const [presetId, btn] of Object.entries(this._filterPresetBtns)) {
      btn.classList.toggle('is-active', activePreset === presetId);
    }
    if (this._filterCountBadge) {
      this._filterCountBadge.textContent = `${enabledCount}/${CHUNK_CATEGORY_KEYS.length}`;
    }
    if (this._filterPresetBadge) {
      const badgeLabels = {
        all: t('apiChunkFilterPresetAll', undefined, 'All'),
        immersion: t('apiChunkFilterPresetImmersion', undefined, 'Immersion'),
        minimal: t('apiChunkFilterPresetMinimal', undefined, 'Core Only'),
        custom: t('apiChunkFilterPresetCustom', undefined, 'Custom'),
      };
      this._filterPresetBadge.textContent = badgeLabels[activePreset] || badgeLabels.custom;
      this._filterPresetBadge.classList.toggle('is-custom', activePreset === 'custom');
    }

    // Sub-tab status dots reflect live header ON/OFF toggle state (1:1 with AI Sync / AI Chunk switches)
    this._aiSubTabDot.classList.toggle('is-on', Boolean(aiCfg.enabled));
    this._chunkSubTabDot.classList.toggle('is-on', Boolean(settings.chunkEnabled));

    const aiState = adapterState?.aiSync || {};
    if (aiState.status === 'capturing') {
      this._aiStatusSummary.textContent =
        aiState.message || t('apiAiStatusCapturing', undefined, 'Capturing audio sample (8.5s)…');
    } else if (aiState.status === 'analyzing') {
      this._aiStatusSummary.textContent =
        aiState.message || t('apiAiStatusAnalyzing', undefined, 'Analyzing audio with Gemini…');
    } else if (aiState.status === 'error' && aiState.error) {
      this._aiStatusSummary.textContent = t('apiAiStatusError', [aiState.error], 'Error: $1');
    } else if (aiState.active && aiCfg.enabled) {
      this._aiStatusSummary.textContent = t(
        'apiAiStatusApplied',
        [aiState.model || savedModel, formatDelta001(aiState.startOffset)],
        'Active ($1) · AI Sync $2'
      );
    } else if (aiState.active && !aiCfg.enabled) {
      this._aiStatusSummary.textContent = t(
        'apiAiStatusOff',
        undefined,
        'AI Auto-Sync is off (turn on the top AI Sync switch to re-apply)'
      );
    } else {
      this._aiStatusSummary.textContent = t(
        'apiAiStatusIdle',
        undefined,
        'Idle · Turn on the top AI Sync switch or click below to run.'
      );
    }
  }
}
