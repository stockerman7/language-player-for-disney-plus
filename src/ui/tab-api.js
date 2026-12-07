// [API] Tab — Pinned 2-way sub-tabs:
//   1) [AI 싱크]: Gemini audio auto-sync API key, model, connection test & manual trigger
//   2) [청크]: Independent Chunk LLM API key, lightweight model, auto-preprocess & search tab policy

import { CHUNK_MODELS, DEFAULT_CHUNK_API, GEMINI_MODELS } from '../storage/settings.js';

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

export class ApiTab {
  constructor({
    onSaveApiConfig,
    onSaveChunkApiConfig,
    onClearChunkCache,
    onTestConnection,
    onRunAiSync,
  }) {
    this._onSaveApiConfig = onSaveApiConfig;
    this._onSaveChunkApiConfig = onSaveChunkApiConfig;
    this._onClearChunkCache = onClearChunkCache;
    this._onTestConnection = onTestConnection;
    this._onRunAiSync = onRunAiSync;

    this._activeSubTab = 'aiSync'; // 'aiSync' | 'chunk'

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
    subTabsBar.setAttribute('aria-label', 'API 설정 대상 선택');

    this._aiSubTabBtn = this._buildSubTabButton('aiSync', 'AI 싱크', true);
    this._chunkSubTabBtn = this._buildSubTabButton('chunk', '청크', false);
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
    titleText.textContent = 'AI 싱크 API 설정';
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
    keyLabel.textContent = 'Gemini API 키';
    this._keyStateVal = document.createElement('span');
    this._keyStateVal.className = 'dlp-field-val';
    this._keyStateVal.textContent = '미입력';
    keyLabelRow.append(keyLabel, this._keyStateVal);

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
    modelLabel.textContent = 'AI 모델 선택 (가성비 옵션)';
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
    this._saveBtn.textContent = '저장';
    this._saveBtn.addEventListener('click', () => this._handleSave());

    this._testBtn = document.createElement('button');
    this._testBtn.type = 'button';
    this._testBtn.className = 'dlp-btn';
    this._testBtn.textContent = '연결 테스트';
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
    syncTitle.textContent = 'AI 자동 싱크 상태';
    syncHeader.appendChild(syncTitle);

    this._aiStatusSummary = document.createElement('div');
    this._aiStatusSummary.className = 'dlp-api-status-box';
    this._aiStatusSummary.textContent = '대기 중 · 상단 AI 스위치를 켜거나 아래 버튼으로 실행하세요.';

    this._runNowBtn = document.createElement('button');
    this._runNowBtn.type = 'button';
    this._runNowBtn.className = 'dlp-btn dlp-btn-primary';
    this._runNowBtn.textContent = '지금 AI 자동 싱크 실행 (0.01초 정밀)';
    this._runNowBtn.addEventListener('click', () => this._handleRunNow());

    syncCard.append(syncHeader, this._aiStatusSummary, this._runNowBtn);

    const tip = document.createElement('div');
    tip.className = 'dlp-tip-box';
    const p1 = document.createElement('p');
    p1.className = 'dlp-tip-p';
    const s1 = document.createElement('strong');
    s1.textContent = '동작 방식: ';
    const t1 = document.createTextNode(
      '현재 재생 중인 Disney+ 오디오를 소리 끊김 없이 8.5초간 샘플링하고, Gemini 오디오 분석 + 목소리 대역(300~3400Hz) 10ms 에너지 감지로 자막의 시작/끝 시점을 미세 정렬합니다.'
    );
    p1.append(s1, t1);

    const p2 = document.createElement('p');
    p2.className = 'dlp-tip-p';
    const s2 = document.createElement('strong');
    s2.textContent = '보안: ';
    const t2 = document.createTextNode(
      'API 키는 브라우저 로컬 저장소(chrome.storage.local)에만 보관되며 Gemini 공식 API 호출 외 외부로 전송되지 않습니다.'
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
    titleText.textContent = '청크 분석 API 설정';
    const tag = document.createElement('span');
    tag.className = 'dlp-card-tag';
    tag.textContent = 'CHUNK';
    titleWrap.append(titleText, tag);
    cardHeader.appendChild(titleWrap);

    // Chunk API Key
    const keyField = document.createElement('div');
    keyField.className = 'dlp-field';
    const keyLabelRow = document.createElement('div');
    keyLabelRow.className = 'dlp-field-row dlp-api-label-row';
    const keyLabel = document.createElement('span');
    keyLabel.className = 'dlp-field-label';
    keyLabel.textContent = 'Gemini API 키';
    this._chunkKeyStateVal = document.createElement('span');
    this._chunkKeyStateVal.className = 'dlp-field-val';
    this._chunkKeyStateVal.textContent = '미입력';
    keyLabelRow.append(keyLabel, this._chunkKeyStateVal);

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
    modelLabel.textContent = '청크 분석 모델 (Gemini 경량)';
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
    this._chunkSaveBtn.textContent = '저장';
    this._chunkSaveBtn.addEventListener('click', () => this._handleSaveChunk());

    this._chunkTestBtn = document.createElement('button');
    this._chunkTestBtn.type = 'button';
    this._chunkTestBtn.className = 'dlp-btn';
    this._chunkTestBtn.textContent = '연결 테스트';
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
    optTitle.textContent = '사전 분석 & 검색 탭 옵션';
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
    autoTitle.textContent = '재생 구간 청크 자동 사전 분석 (2~3분 단위)';
    autoWrap.append(this._chunkAutoCheckbox, autoTitle);

    // Search tab mode segmented toggle
    const tabField = document.createElement('div');
    tabField.className = 'dlp-field';
    const tabLabelRow = document.createElement('div');
    tabLabelRow.className = 'dlp-field-row';
    const tabLabel = document.createElement('span');
    tabLabel.className = 'dlp-field-label';
    tabLabel.textContent = '검색 탭 열기 방식';
    tabLabelRow.appendChild(tabLabel);

    const seg = document.createElement('div');
    seg.className = 'dlp-segmented';
    this._tabReuseBtn = document.createElement('button');
    this._tabReuseBtn.type = 'button';
    this._tabReuseBtn.className = 'dlp-seg-btn is-active';
    this._tabReuseBtn.textContent = '전용 검색 탭 1개 재사용';
    this._tabReuseBtn.addEventListener('click', () => {
      if (this._onSaveChunkApiConfig) {
        this._onSaveChunkApiConfig({ searchTabMode: 'reuse' });
      }
    });

    this._tabNewBtn = document.createElement('button');
    this._tabNewBtn.type = 'button';
    this._tabNewBtn.className = 'dlp-seg-btn';
    this._tabNewBtn.textContent = '매번 새 탭 열기';
    this._tabNewBtn.addEventListener('click', () => {
      if (this._onSaveChunkApiConfig) {
        this._onSaveChunkApiConfig({ searchTabMode: 'new' });
      }
    });

    seg.append(this._tabReuseBtn, this._tabNewBtn);
    tabField.append(tabLabelRow, seg);

    this._clearChunkCacheBtn = document.createElement('button');
    this._clearChunkCacheBtn.type = 'button';
    this._clearChunkCacheBtn.className = 'dlp-btn';
    this._clearChunkCacheBtn.textContent = '청크 캐시 초기화';
    this._clearChunkCacheBtn.addEventListener('click', () => this._handleClearChunkCache());

    optCard.append(optHeader, autoWrap, tabField, this._clearChunkCacheBtn);

    // Tip box
    const tip = document.createElement('div');
    tip.className = 'dlp-tip-box';
    const p0 = document.createElement('p');
    p0.className = 'dlp-tip-p';
    const s0 = document.createElement('strong');
    s0.textContent = '동작 방식: ';
    const t0 = document.createTextNode(
      '현재 재생 위치 기준 앞으로 약 2~3분(60줄)씩 슬라이딩 윈도우로 분석해 API 사용량을 최소화합니다. 분석된 에피소드는 로컬 캐시에 영구 보관되어 재시청·새로고침 시 API를 다시 호출하지 않습니다.'
    );
    p0.append(s0, t0);

    const p1 = document.createElement('p');
    p1.className = 'dlp-tip-p';
    const s1 = document.createElement('strong');
    s1.textContent = '호버 조회 팁: ';
    const t1 = document.createTextNode(
      '기본 호버는 밑줄 표시된 핵심 청크(구동사·관용구·유명인)에 반응하며, 개별 단어가 궁금할 때는 Alt(Option) 키를 누른 채 마우스를 올리면 바로 검색할 수 있습니다.'
    );
    p1.append(s1, t1);

    const p2 = document.createElement('p');
    p2.className = 'dlp-tip-p';
    const s2 = document.createElement('strong');
    s2.textContent = '독립 저장 · 폴백 지원: ';
    const t2 = document.createTextNode(
      '청크 API 키는 AI 싱크 설정과 분리되어 로컬 저장소에만 보관되며, 키가 없거나 한도 초과 시 내장 구동사·관용구 사전으로 중단 없이 동작합니다.'
    );
    p2.append(s2, t2);

    const p3 = document.createElement('p');
    p3.className = 'dlp-tip-p dlp-tip-warn';
    const s3 = document.createElement('strong');
    s3.textContent = '캐시 초기화 주의: ';
    const t3 = document.createTextNode(
      '청크 캐시를 초기화하면 저장된 분석 결과가 삭제되어, 해당 에피소드를 다시 시청할 때 청크 API가 재호출되며 분당/일일 요청 한도가 추가로 소모됩니다.'
    );
    p3.append(s3, t3);
    tip.append(p0, p1, p2, p3);

    list.append(chunkCard, optCard, tip);
    return list;
  }

  _setKeyVisibilityIcon(btn, visible) {
    btn.textContent = '';
    btn.appendChild(createEyeIconSvg(visible));
    const label = visible ? 'API 키 숨기기' : 'API 키 보기';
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
      apiKey ? 'API 키와 모델 설정이 저장되었습니다.' : 'API 키가 비워졌습니다.',
      apiKey ? 'ok' : 'info',
      'aiSync'
    );
  }

  async _handleTest() {
    if (this._testing) return;
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;
    if (!apiKey) {
      this.showNotice('Gemini API 키를 먼저 입력해 주세요.', 'error', 'aiSync');
      return;
    }

    this._testing = true;
    this._testBtn.disabled = true;
    this._testBtn.textContent = '테스트 중…';
    this.showNotice(`${model} 연결 확인 중…`, 'info', 'aiSync');

    try {
      const res = await this._onTestConnection({ apiKey, model });
      if (res && res.ok) {
        this.showNotice(`연결 성공 · ${res.model} (${res.latencyMs}ms)`, 'ok', 'aiSync');
      } else {
        this.showNotice(res?.error || '연결 테스트에 실패했습니다.', 'error', 'aiSync');
      }
    } finally {
      this._testing = false;
      this._testBtn.disabled = false;
      this._testBtn.textContent = '연결 테스트';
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
      apiKey ? '청크 API 키와 모델 설정이 저장되었습니다.' : '청크 API 키가 비워졌습니다 (로컬 사전 폴백 사용).',
      apiKey ? 'ok' : 'info',
      'chunk'
    );
  }

  async _handleTestChunk() {
    if (this._chunkTesting) return;
    const apiKey = this._chunkKeyInput.value.trim();
    const model = this._chunkModelSelect.value;
    if (!apiKey) {
      this.showNotice('청크용 Gemini API 키를 먼저 입력해 주세요.', 'error', 'chunk');
      return;
    }

    this._chunkTesting = true;
    this._chunkTestBtn.disabled = true;
    this._chunkTestBtn.textContent = '테스트 중…';
    this.showNotice(`${model} 연결 확인 중…`, 'info', 'chunk');

    try {
      const res = await this._onTestConnection({ apiKey, model });
      if (res && res.ok) {
        this.showNotice(`연결 성공 · ${res.model} (${res.latencyMs}ms)`, 'ok', 'chunk');
      } else {
        this.showNotice(res?.error || '연결 테스트에 실패했습니다.', 'error', 'chunk');
      }
    } finally {
      this._chunkTesting = false;
      this._chunkTestBtn.disabled = false;
      this._chunkTestBtn.textContent = '연결 테스트';
    }
  }

  async _handleClearChunkCache() {
    if (!this._onClearChunkCache) return;
    this._clearChunkCacheBtn.disabled = true;
    this._clearChunkCacheBtn.textContent = '초기화 중…';
    try {
      await this._onClearChunkCache();
      this.showNotice('저장된 청크 캐시가 초기화되었습니다.', 'ok', 'chunk');
    } finally {
      this._clearChunkCacheBtn.disabled = false;
      this._clearChunkCacheBtn.textContent = '청크 캐시 초기화';
    }
  }

  async _handleRunNow() {
    if (this._running) return;
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;

    if (!apiKey) {
      this.showNotice('Gemini API 키를 먼저 입력하고 저장해 주세요.', 'error', 'aiSync');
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
    this._runNowBtn.textContent = 'AI 싱크 분석 중…';
    try {
      const res = await this._onRunAiSync();
      if (res && res.ok) {
        this.showNotice(
          `싱크 완료 · AI 싱크 ${formatDelta001(res.startOffset)} (${res.matchedCount}문장 일치)`,
          'ok',
          'aiSync'
        );
      } else if (res && res.error) {
        this.showNotice(res.error, 'error', 'aiSync');
      }
    } finally {
      this._running = false;
      this._runNowBtn.disabled = false;
      this._runNowBtn.textContent = '지금 AI 자동 싱크 실행 (0.01초 정밀)';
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

    this._keyStateVal.textContent = savedKey ? '저장됨' : '미입력';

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

    this._chunkKeyStateVal.textContent = savedChunkKey ? '저장됨' : '미입력';
    this._chunkAutoCheckbox.checked = chunkCfg.autoPreprocess !== false;

    const isReuse = chunkCfg.searchTabMode !== 'new';
    this._tabReuseBtn.classList.toggle('is-active', isReuse);
    this._tabNewBtn.classList.toggle('is-active', !isReuse);

    // Sub-tab status dots
    this._aiSubTabDot.classList.toggle('is-on', Boolean(savedKey));
    this._chunkSubTabDot.classList.toggle('is-on', Boolean(savedChunkKey || settings.chunkEnabled));

    const aiState = adapterState?.aiSync || {};
    if (aiState.status === 'capturing') {
      this._aiStatusSummary.textContent = aiState.message || '오디오 샘플 수집 중 (8.5초)…';
    } else if (aiState.status === 'analyzing') {
      this._aiStatusSummary.textContent = aiState.message || 'Gemini 오디오 정밀 분석 중…';
    } else if (aiState.status === 'error' && aiState.error) {
      this._aiStatusSummary.textContent = `오류: ${aiState.error}`;
    } else if (aiState.active && aiCfg.enabled) {
      this._aiStatusSummary.textContent =
        `적용됨 (${aiState.model || savedModel}) · AI 싱크 ${formatDelta001(aiState.startOffset)}`;
    } else if (aiState.active && !aiCfg.enabled) {
      this._aiStatusSummary.textContent = 'AI 자동 싱크 꺼짐 (상단 AI 스위치를 켜면 즉시 다시 적용됩니다)';
    } else {
      this._aiStatusSummary.textContent = '대기 중 · 상단 AI 스위치를 켜거나 아래 버튼으로 실행하세요.';
    }
  }
}
