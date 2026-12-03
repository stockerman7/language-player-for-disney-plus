// [단축키] Tab — Customizable subtitle seek (3) + subtitle sync nudge (4) hotkeys
// with event.code recording, duplicate conflict prevention across all 7 keys, and reset.

import { DEFAULT_HOTKEYS, formatKeyCode } from '../storage/settings.js';

const ACTION_GROUPS = [
  {
    heading: '자막 탐색',
    items: [
      { key: 'previous', label: '이전 자막' },
      { key: 'repeat', label: '자막 반복' },
      { key: 'next', label: '다음 자막' },
    ],
  },
  {
    heading: '자막 북마크',
    items: [
      { key: 'toggleBookmark', label: '현재 자막 북마크 추가/해제' },
      { key: 'toggleBookmarkFilter', label: '북마크 필터 On/Off' },
    ],
  },
  {
    heading: '자막 가리기',
    items: [
      { key: 'togglePrimaryHide', label: '주 자막 가리기 On/Off' },
      { key: 'toggleSecondaryHide', label: '보조 자막 가리기 On/Off' },
    ],
  },
  {
    heading: '자막 위치 이동',
    items: [
      { key: 'moveSubtitlesUp', label: '자막 위치 위로 (+2%)' },
      { key: 'moveSubtitlesDown', label: '자막 위치 아래로 (-2%)' },
    ],
  },
  {
    heading: '전체 자막 싱크 이동',
    items: [
      { key: 'syncBack01', label: '싱크 -0.1초 (앞당기기)' },
      { key: 'syncForward01', label: '싱크 +0.1초 (늦추기)' },
      { key: 'syncBack001', label: '싱크 -0.01초 (미세 앞당기기)' },
      { key: 'syncForward001', label: '싱크 +0.01초 (미세 늦추기)' },
      { key: 'syncReset', label: '싱크 초기화 (원본 복원)' },
    ],
  },
];

const ALL_ACTIONS = ACTION_GROUPS.flatMap((g) => g.items);

const IGNORED_MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

export class HotkeysTab {
  constructor({ hotkeysManager, onUpdateHotkey, onResetHotkey }) {
    this._hotkeysManager = hotkeysManager;
    this._onUpdateHotkey = onUpdateHotkey;
    this._onResetHotkey = onResetHotkey;

    this._recordingAction = null;
    this._currentHotkeys = DEFAULT_HOTKEYS;
    this._cards = {};
    this._boundRecordKeyDown = this._onRecordKeyDown.bind(this);

    this.el = document.createElement('div');
    this.el.className = 'dlp-panel';
    this.el.setAttribute('role', 'tabpanel');

    const scroll = document.createElement('div');
    scroll.className = 'dlp-scroll';

    const list = document.createElement('div');
    list.className = 'dlp-section-list';

    for (const group of ACTION_GROUPS) {
      const heading = document.createElement('div');
      heading.className = 'dlp-section-heading';
      heading.textContent = group.heading;
      list.appendChild(heading);

      for (const meta of group.items) {
        const card = this._buildCard(meta);
        this._cards[meta.key] = card;
        list.appendChild(card.root);
      }
    }

    const tip = document.createElement('div');
    tip.className = 'dlp-tip-box';
    const strong = document.createElement('strong');
    strong.textContent = 'IME 독립 입력: ';
    const line1 = document.createTextNode('한글/영문 입력 상태와 무관하게 물리 키(');
    const code1 = document.createElement('code');
    code1.textContent = 'event.code';
    const line2 = document.createTextNode(') 기준으로 동작합니다.');
    const br = document.createElement('br');
    const line3 = document.createTextNode('활성화된 지정 단축키만 가로채며, ');
    const codeSpace = document.createElement('code');
    codeSpace.textContent = 'Space';
    const sep1 = document.createTextNode('·');
    const codeArrows = document.createElement('code');
    codeArrows.textContent = '←/→';
    const sep2 = document.createTextNode('·');
    const codeF = document.createElement('code');
    codeF.textContent = 'F';
    const sep3 = document.createTextNode('·');
    const codeM = document.createElement('code');
    codeM.textContent = 'M';
    const line4 = document.createTextNode(' 등 Disney+ 기본 단축키는 그대로 유지됩니다.');
    tip.append(
      strong,
      line1,
      code1,
      line2,
      br,
      line3,
      codeSpace,
      sep1,
      codeArrows,
      sep2,
      codeF,
      sep3,
      codeM,
      line4
    );
    list.appendChild(tip);

    scroll.appendChild(list);
    this.el.appendChild(scroll);
  }

  _buildCard({ key, label }) {
    const root = document.createElement('section');
    root.className = 'dlp-hotkey-card';

    const top = document.createElement('div');
    top.className = 'dlp-hotkey-top';

    const info = document.createElement('div');
    info.className = 'dlp-hotkey-info';

    const badge = document.createElement('div');
    badge.className = 'dlp-key-badge';

    const textCol = document.createElement('div');
    const nameEl = document.createElement('div');
    nameEl.className = 'dlp-hotkey-name';
    nameEl.textContent = label;
    const codeEl = document.createElement('div');
    codeEl.className = 'dlp-hotkey-code';
    textCol.append(nameEl, codeEl);

    info.append(badge, textCol);

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'dlp-switch';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', `${label} 단축키 활성화`);
    toggle.addEventListener('click', () => {
      const next = toggle.getAttribute('aria-checked') !== 'true';
      this._onUpdateHotkey(key, { enabled: next });
    });

    top.append(info, toggle);

    const errorEl = document.createElement('div');
    errorEl.className = 'dlp-hotkey-error';

    const actions = document.createElement('div');
    actions.className = 'dlp-hotkey-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'dlp-btn';
    editBtn.textContent = '수정';
    editBtn.addEventListener('click', () => {
      if (this._recordingAction === key) {
        this.cancelRecording();
      } else {
        this._startRecording(key);
      }
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'dlp-btn';
    resetBtn.textContent = '초기화';
    resetBtn.addEventListener('click', () => {
      this.cancelRecording();
      const defaultCode = DEFAULT_HOTKEYS[key].code;
      const conflict = this._findConflict(key, defaultCode);
      if (conflict) {
        this._showError(
          key,
          `기본 키(${formatKeyCode(defaultCode)})가 이미 '${conflict}'에 할당되어 있습니다.`
        );
        return;
      }
      this._clearErrors();
      this._onResetHotkey(key);
    });

    actions.append(editBtn, resetBtn);
    root.append(top, errorEl, actions);

    return { root, badge, codeEl, toggle, errorEl, editBtn, resetBtn, label };
  }

  _findConflict(targetAction, code) {
    for (const meta of ALL_ACTIONS) {
      if (meta.key === targetAction) continue;
      const entry = this._currentHotkeys[meta.key];
      if (entry && entry.code === code) {
        return meta.label;
      }
    }
    return null;
  }

  _showError(action, message) {
    this._clearErrors();
    const card = this._cards[action];
    if (!card) return;
    card.errorEl.textContent = message;
    card.errorEl.classList.add('is-visible');
  }

  _clearErrors() {
    for (const meta of ALL_ACTIONS) {
      const card = this._cards[meta.key];
      card.errorEl.textContent = '';
      card.errorEl.classList.remove('is-visible');
    }
  }

  _startRecording(action) {
    this.cancelRecording();
    this._clearErrors();
    this._recordingAction = action;
    this._hotkeysManager.setRecording(true);
    window.addEventListener('keydown', this._boundRecordKeyDown, { capture: true });
    this._renderRecordingState();
  }

  cancelRecording() {
    if (!this._recordingAction) return;
    this._recordingAction = null;
    this._hotkeysManager.setRecording(false);
    window.removeEventListener('keydown', this._boundRecordKeyDown, { capture: true });
    this._renderRecordingState();
  }

  _onRecordKeyDown(event) {
    if (!this._recordingAction) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    const code = event.code;
    if (!code) return;

    if (code === 'Escape') {
      this.cancelRecording();
      return;
    }

    if (IGNORED_MODIFIER_CODES.has(code)) {
      return;
    }

    const action = this._recordingAction;
    const conflict = this._findConflict(action, code);
    if (conflict) {
      this._showError(
        action,
        `중복 할당 불가: '${formatKeyCode(code)}' (${code}) 키는 이미 '${conflict}'에 사용 중입니다.`
      );
      return;
    }

    this.cancelRecording();
    this._clearErrors();
    this._onUpdateHotkey(action, { code });
  }

  _renderRecordingState() {
    for (const meta of ALL_ACTIONS) {
      const card = this._cards[meta.key];
      const isRec = this._recordingAction === meta.key;
      card.root.classList.toggle('is-recording', isRec);
      card.editBtn.classList.toggle('is-active', isRec);
      card.editBtn.textContent = isRec ? '키 입력 대기… (ESC 취소)' : '수정';
    }
  }

  sync({ settings }) {
    this._currentHotkeys = settings.hotkeys;
    for (const meta of ALL_ACTIONS) {
      const entry = settings.hotkeys[meta.key] || DEFAULT_HOTKEYS[meta.key];
      const card = this._cards[meta.key];
      card.badge.textContent = formatKeyCode(entry.code);
      card.codeEl.textContent = entry.code;
      card.toggle.setAttribute('aria-checked', String(Boolean(entry.enabled)));
    }
    this._renderRecordingState();
  }

  destroy() {
    this.cancelRecording();
  }
}
