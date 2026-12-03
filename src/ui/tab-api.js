// [API] Tab — Gemini API key input, cost-effective model selector,
// Save & Connection Test buttons, and manual AI Auto-Sync trigger.

import { GEMINI_MODELS } from '../storage/settings.js';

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
    // Eye icon (click to show API key)
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M2.2 12s3.6-6.5 9.8-6.5S21.8 12 21.8 12s-3.6 6.5-9.8 6.5S2.2 12 2.2 12Z');
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '12');
    circle.setAttribute('r', '3');
    svg.append(path, circle);
  } else {
    // Eye-off icon (click to hide API key)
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
  constructor({ onSaveApiConfig, onTestConnection, onRunAiSync }) {
    this._onSaveApiConfig = onSaveApiConfig;
    this._onTestConnection = onTestConnection;
    this._onRunAiSync = onRunAiSync;

    this._lastSavedKey = '';
    this._lastSavedModel = GEMINI_MODELS[0].id;
    this._testing = false;
    this._running = false;

    this.el = document.createElement('div');
    this.el.className = 'dlp-panel';
    this.el.setAttribute('role', 'tabpanel');

    const scroll = document.createElement('div');
    scroll.className = 'dlp-scroll';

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
    titleText.textContent = 'Gemini API 설정';
    const tag = document.createElement('span');
    tag.className = 'dlp-card-tag';
    tag.textContent = 'AI SYNC';
    titleWrap.append(titleText, tag);
    cardHeader.appendChild(titleWrap);

    // API Key field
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
    this._setKeyVisibilityIcon(false);
    this._eyeBtn.addEventListener('click', () => {
      const nextVisible = this._keyInput.type === 'password';
      this._keyInput.type = nextVisible ? 'text' : 'password';
      this._setKeyVisibilityIcon(nextVisible);
    });

    keyInputRow.append(this._keyInput, this._eyeBtn);
    keyField.append(keyLabelRow, keyInputRow);

    // Model selector field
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

    // Save + Test buttons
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

    // Status message box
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

    // Info tip box
    const tip = document.createElement('div');
    tip.className = 'dlp-tip-box';
    const s1 = document.createElement('strong');
    s1.textContent = '동작 방식: ';
    const t1 = document.createTextNode(
      '현재 재생 중인 Disney+ 오디오를 소리 끊김 없이 8.5초간 샘플링하고, Gemini 오디오 분석 + 목소리 대역(300~3400Hz) 10ms 에너지 감지로 자막의 시작/끝 시점을 미세 정렬합니다.'
    );
    const br = document.createElement('br');
    const s2 = document.createElement('strong');
    s2.textContent = '보안: ';
    const t2 = document.createTextNode(
      'API 키는 브라우저 로컬 저장소(chrome.storage.local)에만 보관되며 Gemini 공식 API 호출 외 외부로 전송되지 않습니다.'
    );
    tip.append(s1, t1, br, s2, t2);

    list.append(apiCard, syncCard, tip);
    scroll.appendChild(list);
    this.el.appendChild(scroll);
  }

  _setKeyVisibilityIcon(visible) {
    this._eyeBtn.textContent = '';
    this._eyeBtn.appendChild(createEyeIconSvg(visible));
    const label = visible ? 'API 키 숨기기' : 'API 키 보기';
    this._eyeBtn.title = label;
    this._eyeBtn.setAttribute('aria-label', label);
    this._eyeBtn.setAttribute('aria-pressed', String(Boolean(visible)));
  }

  _updateModelDescription(modelId) {
    const found = GEMINI_MODELS.find((m) => m.id === modelId);
    this._modelDesc.textContent = found ? found.description : '';
  }

  showNotice(message, variant = 'info') {
    this._feedbackEl.textContent = message;
    this._feedbackEl.className = `dlp-api-feedback is-visible is-${variant}`;
  }

  async _handleSave() {
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;
    await this._onSaveApiConfig({ apiKey, model });
    this._lastSavedKey = apiKey;
    this._lastSavedModel = model;
    this.showNotice(
      apiKey ? 'API 키와 모델 설정이 저장되었습니다.' : 'API 키가 비워졌습니다.',
      apiKey ? 'ok' : 'info'
    );
  }

  async _handleTest() {
    if (this._testing) return;
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;
    if (!apiKey) {
      this.showNotice('Gemini API 키를 먼저 입력해 주세요.', 'error');
      return;
    }

    this._testing = true;
    this._testBtn.disabled = true;
    this._testBtn.textContent = '테스트 중…';
    this.showNotice(`${model} 연결 확인 중…`, 'info');

    try {
      const res = await this._onTestConnection({ apiKey, model });
      if (res && res.ok) {
        this.showNotice(`연결 성공 · ${res.model} (${res.latencyMs}ms)`, 'ok');
      } else {
        this.showNotice(res?.error || '연결 테스트에 실패했습니다.', 'error');
      }
    } finally {
      this._testing = false;
      this._testBtn.disabled = false;
      this._testBtn.textContent = '연결 테스트';
    }
  }

  async _handleRunNow() {
    if (this._running) return;
    const apiKey = this._keyInput.value.trim();
    const model = this._modelSelect.value;

    if (!apiKey) {
      this.showNotice('Gemini API 키를 먼저 입력하고 저장해 주세요.', 'error');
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
          'ok'
        );
      } else if (res && res.error) {
        this.showNotice(res.error, 'error');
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

    // Preserve active typing inside API key input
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
