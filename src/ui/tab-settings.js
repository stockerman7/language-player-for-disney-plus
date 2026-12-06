// [설정] Tab — Primary & Secondary subtitle configuration cards
// with real-time overlay sync and chrome.storage.local persistence.

import { WEIGHT_MAP } from '../storage/settings.js';

function stripCcTag(label) {
  return String(label || '')
    .replace(/\s*[\[(]CC[\])]/gi, '')
    .trim();
}

function trackOptionLabel(track) {
  const cleanLabel = stripCcTag(track.label) || track.language;
  const parts = [cleanLabel];
  if (track.language && cleanLabel && !cleanLabel.toLowerCase().includes(track.language.toLowerCase())) {
    parts.push(`(${track.language})`);
  }
  if (track.forced) parts.push('[강제]');
  return parts.join(' ');
}

function isForcedTrack(track) {
  if (!track) return false;
  return Boolean(track.forced) || /--forced--/i.test(String(track.label || ''));
}

function trackPreferenceKey(track) {
  return `${track.language}|${track.label}|${track.forced ? 'F' : ''}`;
}

export class SettingsTab {
  constructor({ onUpdateTrack, onToggleDragMode }) {
    this._onUpdateTrack = onUpdateTrack;
    this._onToggleDragMode = onToggleDragMode;

    this._tracksSignature = '';
    this._activeSlot = 'primary';
    this._lastDragSlot = null;
    this._cards = {};
    this._subtabBtns = {};
    this._subtabDots = {};

    this.el = document.createElement('div');
    this.el.className = 'dlp-panel';
    this.el.setAttribute('role', 'tabpanel');

    // Top 2-way sub-tabs: [ 주 자막 | 보조 자막 ]
    const subtabsWrap = document.createElement('div');
    subtabsWrap.className = 'dlp-style-subtabs';

    const subtabBar = document.createElement('div');
    subtabBar.className = 'dlp-style-seg';
    subtabBar.setAttribute('role', 'tablist');
    subtabBar.setAttribute('aria-label', '자막 종류 선택');

    const slotDefs = [
      { slot: 'primary', label: '주 자막' },
      { slot: 'secondary', label: '보조 자막' },
    ];
    for (const def of slotDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dlp-style-subtab';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(def.slot === this._activeSlot));
      btn.dataset.slot = def.slot;

      const dot = document.createElement('span');
      dot.className = 'dlp-style-subtab-dot';
      dot.setAttribute('aria-hidden', 'true');

      const label = document.createElement('span');
      label.textContent = def.label;

      btn.append(dot, label);
      btn.addEventListener('click', () => this._selectSlot(def.slot));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const next = def.slot === 'primary' ? 'secondary' : 'primary';
          this._selectSlot(next);
          this._subtabBtns[next].focus();
        }
      });

      this._subtabBtns[def.slot] = btn;
      this._subtabDots[def.slot] = dot;
      subtabBar.appendChild(btn);
    }

    subtabsWrap.appendChild(subtabBar);

    this._scrollEl = document.createElement('div');
    this._scrollEl.className = 'dlp-scroll';

    const list = document.createElement('div');
    list.className = 'dlp-section-list';

    this._cards.primary = this._buildCard('primary', '주 자막', 'PRIMARY');
    this._cards.secondary = this._buildCard('secondary', '보조 자막', 'SECONDARY');

    list.append(this._cards.primary.root, this._cards.secondary.root);
    this._scrollEl.appendChild(list);
    this.el.append(subtabsWrap, this._scrollEl);

    this._selectSlot('primary');
  }

  _selectSlot(slot) {
    const target = slot === 'secondary' ? 'secondary' : 'primary';
    this._activeSlot = target;

    for (const key of ['primary', 'secondary']) {
      const isActive = key === target;
      const btn = this._subtabBtns[key];
      const card = this._cards[key];
      if (btn) {
        btn.classList.toggle('is-active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
      }
      if (card) {
        card.root.style.display = isActive ? '' : 'none';
      }
    }

    if (this._scrollEl) {
      this._scrollEl.scrollTop = 0;
    }
  }

  _buildCard(slot, title, tag) {
    const root = document.createElement('section');
    root.className = 'dlp-card dlp-style-card';

    // Header: Title + "자막 가리기" On/Off Switch
    const header = document.createElement('div');
    header.className = 'dlp-card-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'dlp-card-title';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = title;
    const tagSpan = document.createElement('span');
    tagSpan.className = 'dlp-card-tag';
    tagSpan.textContent = tag;
    titleWrap.append(titleSpan, tagSpan);

    const switchWrap = document.createElement('label');
    switchWrap.className = 'dlp-switch-wrap';
    const switchLabel = document.createElement('span');
    switchLabel.className = 'dlp-switch-label';
    switchLabel.textContent = '자막 가리기';
    const hideSwitch = document.createElement('button');
    hideSwitch.type = 'button';
    hideSwitch.className = 'dlp-switch';
    hideSwitch.setAttribute('role', 'switch');
    hideSwitch.setAttribute('aria-checked', 'false');
    hideSwitch.setAttribute('aria-label', `${title} 가리기`);
    hideSwitch.title = '화면 오버레이만 숨김 · 자막 리스트 및 Seek 정상 동작';
    hideSwitch.addEventListener('click', () => {
      const next = hideSwitch.getAttribute('aria-checked') !== 'true';
      this._onUpdateTrack(slot, { hidden: next });
    });
    switchWrap.append(switchLabel, hideSwitch);
    header.append(titleWrap, switchWrap);

    // 1. Language selector
    const langField = this._createField('학습 언어 지정');
    const langSelect = document.createElement('select');
    langSelect.className = 'dlp-select';
    langSelect.addEventListener('change', () => {
      this._onUpdateTrack(slot, { language: langSelect.value });
    });
    langField.wrap.appendChild(langSelect);

    // 2. Vertical position slider + "화면에서 위치 조절" toggle
    const posField = this._createField('위치 (세로 위치)', '10%');
    const posSlider = this._createRange(0, 90, 1);
    posSlider.addEventListener('input', () => {
      const val = Number(posSlider.value);
      posField.val.textContent = `${val}%`;
      this._onUpdateTrack(slot, { verticalPos: val });
    });
    const dragBtn = document.createElement('button');
    dragBtn.type = 'button';
    dragBtn.className = 'dlp-btn';
    dragBtn.textContent = '화면에서 위치 조절';
    dragBtn.addEventListener('click', () => {
      this._onToggleDragMode(slot);
    });
    posField.wrap.append(posSlider, dragBtn);

    // 3. Scale slider (0.5x ~ 2.5x)
    const scaleField = this._createField('자막 크기', '1.00×');
    const scaleSlider = this._createRange(0.5, 2.5, 0.05);
    scaleSlider.addEventListener('input', () => {
      const val = Number(scaleSlider.value);
      scaleField.val.textContent = `${val.toFixed(2)}×`;
      this._onUpdateTrack(slot, { scale: val });
    });
    scaleField.wrap.appendChild(scaleSlider);

    // 4. Color picker + HEX input
    const colorField = this._createField('자막 색상');
    const colorRow = document.createElement('div');
    colorRow.className = 'dlp-color-row';
    const colorPicker = document.createElement('input');
    colorPicker.type = 'color';
    colorPicker.className = 'dlp-color-picker';
    const hexInput = document.createElement('input');
    hexInput.type = 'text';
    hexInput.className = 'dlp-hex-input';
    hexInput.maxLength = 7;
    hexInput.placeholder = '#ffffff';
    colorPicker.addEventListener('input', () => {
      hexInput.value = colorPicker.value.toLowerCase();
      this._onUpdateTrack(slot, { color: colorPicker.value });
    });
    hexInput.addEventListener('input', () => {
      const v = hexInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) {
        colorPicker.value = v.toLowerCase();
        this._onUpdateTrack(slot, { color: v });
      }
    });
    hexInput.addEventListener('blur', () => {
      const v = hexInput.value.trim();
      if (!/^#[0-9a-fA-F]{6}$/.test(v)) {
        hexInput.value = colorPicker.value;
      }
    });
    colorRow.append(colorPicker, hexInput);
    colorField.wrap.appendChild(colorRow);

    // 5. Font weight slider (1 ~ 5 -> 300..700)
    const weightField = this._createField('글씨 굵기', '3 (500)');
    const weightSlider = this._createRange(1, 5, 1);
    weightSlider.addEventListener('input', () => {
      const lvl = Number(weightSlider.value);
      weightField.val.textContent = `${lvl} (${WEIGHT_MAP[lvl] || 500})`;
      this._onUpdateTrack(slot, { weightLevel: lvl });
    });
    weightField.wrap.appendChild(weightSlider);

    // 6. Shadow intensity slider (0 ~ 5)
    const shadowField = this._createField('그림자 강도', '2');
    const shadowSlider = this._createRange(0, 5, 1);
    shadowSlider.addEventListener('input', () => {
      const lvl = Number(shadowSlider.value);
      shadowField.val.textContent = lvl === 0 ? '끄기 (0)' : `${lvl}단계`;
      this._onUpdateTrack(slot, { shadowLevel: lvl });
    });
    shadowField.wrap.appendChild(shadowSlider);

    // 7. Background opacity slider (0% ~ 100%)
    const bgField = this._createField('배경 불투명도', '0%');
    const bgSlider = this._createRange(0, 100, 1);
    bgSlider.addEventListener('input', () => {
      const val = Number(bgSlider.value);
      bgField.val.textContent = `${val}%`;
      this._onUpdateTrack(slot, { bgOpacity: val });
    });
    bgField.wrap.appendChild(bgSlider);

    // 8. Line wrap segmented toggle ("한 줄" / "여러 줄")
    const wrapField = this._createField('줄바꿈');
    const seg = document.createElement('div');
    seg.className = 'dlp-segmented';
    const singleBtn = document.createElement('button');
    singleBtn.type = 'button';
    singleBtn.className = 'dlp-seg-btn';
    singleBtn.textContent = '한 줄';
    const multiBtn = document.createElement('button');
    multiBtn.type = 'button';
    multiBtn.className = 'dlp-seg-btn';
    multiBtn.textContent = '여러 줄';

    singleBtn.addEventListener('click', () => this._onUpdateTrack(slot, { lineWrap: 'single' }));
    multiBtn.addEventListener('click', () => this._onUpdateTrack(slot, { lineWrap: 'multi' }));
    seg.append(singleBtn, multiBtn);
    wrapField.wrap.appendChild(seg);

    root.append(
      header,
      langField.wrap,
      posField.wrap,
      scaleField.wrap,
      colorField.wrap,
      weightField.wrap,
      shadowField.wrap,
      bgField.wrap,
      wrapField.wrap
    );

    return {
      root,
      hideSwitch,
      langSelect,
      posSlider,
      posVal: posField.val,
      dragBtn,
      scaleSlider,
      scaleVal: scaleField.val,
      colorPicker,
      hexInput,
      weightSlider,
      weightVal: weightField.val,
      shadowSlider,
      shadowVal: shadowField.val,
      bgSlider,
      bgVal: bgField.val,
      singleBtn,
      multiBtn,
    };
  }

  _createField(labelText, initialVal = '') {
    const wrap = document.createElement('div');
    wrap.className = 'dlp-field';
    const row = document.createElement('div');
    row.className = 'dlp-field-row';
    const label = document.createElement('span');
    label.className = 'dlp-field-label';
    label.textContent = labelText;
    const val = document.createElement('span');
    val.className = 'dlp-field-val';
    val.textContent = initialVal;
    row.append(label, val);
    wrap.appendChild(row);
    return { wrap, val };
  }

  _createRange(min, max, step) {
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'dlp-range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    return input;
  }

  sync({ settings, adapterState, dragSlot }) {
    const tracks = adapterState.tracks || [];
    const tracksSig = tracks.map((t) => `${t.id}:${t.language}:${t.label}`).join(',');

    if (tracksSig !== this._tracksSignature) {
      this._tracksSignature = tracksSig;
      this._populateLanguageOptions('primary', tracks);
      this._populateLanguageOptions('secondary', tracks);
    }

    if ((dragSlot === 'primary' || dragSlot === 'secondary') && dragSlot !== this._lastDragSlot) {
      this._selectSlot(dragSlot);
    }
    this._lastDragSlot = dragSlot || null;

    this._syncCard('primary', settings.primary, adapterState.primary, dragSlot === 'primary');
    this._syncCard('secondary', settings.secondary, adapterState.secondary, dragSlot === 'secondary');
    this._syncSubtabDot('primary', settings.primary);
    this._syncSubtabDot('secondary', settings.secondary);
  }

  _syncSubtabDot(slot, cfg) {
    const dot = this._subtabDots[slot];
    const btn = this._subtabBtns[slot];
    if (!dot || !btn || !cfg) return;
    const isEnabled = cfg.language !== 'none';
    const isHidden = Boolean(cfg.hidden);
    dot.classList.toggle('is-on', isEnabled && !isHidden);
    dot.classList.toggle('is-hidden', isEnabled && isHidden);
    const label = slot === 'primary' ? '주 자막' : '보조 자막';
    if (!isEnabled) {
      btn.title = `${label} · 사용 안 함`;
    } else if (isHidden) {
      btn.title = `${label} · 가려짐`;
    } else {
      btn.title = `${label} · 표시 중`;
    }
  }

  _populateLanguageOptions(slot, tracks) {
    const select = this._cards[slot].langSelect;
    select.textContent = '';

    const noneOpt = document.createElement('option');
    noneOpt.value = 'none';
    noneOpt.textContent = '사용 안 함';
    select.appendChild(noneOpt);

    if (tracks.length === 0) {
      const waitOpt = document.createElement('option');
      waitOpt.value = '';
      waitOpt.textContent = '감지된 자막 트랙 없음 (대기 중)';
      select.appendChild(waitOpt);
      return;
    }

    const nonForced = tracks.filter((t) => !isForcedTrack(t));
    const displayTracks = nonForced.length > 0 ? nonForced : tracks;

    const seenKeys = new Set();
    for (const track of displayTracks) {
      const key = trackPreferenceKey(track);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = trackOptionLabel(track);
      select.appendChild(opt);
    }
  }

  _syncCard(slot, cfg, adapterSlot, isDragging) {
    const c = this._cards[slot];

    c.hideSwitch.setAttribute('aria-checked', String(Boolean(cfg.hidden)));

    // Select matching option
    if (cfg.language === 'none') {
      c.langSelect.value = 'none';
    } else if (adapterSlot && adapterSlot.track) {
      const activeKey = trackPreferenceKey(adapterSlot.track);
      if (Array.from(c.langSelect.options).some((o) => o.value === activeKey)) {
        c.langSelect.value = activeKey;
      }
    } else if (Array.from(c.langSelect.options).some((o) => o.value === cfg.language)) {
      c.langSelect.value = cfg.language;
    }

    c.posSlider.value = String(cfg.verticalPos);
    c.posVal.textContent = `${cfg.verticalPos}%`;
    c.dragBtn.classList.toggle('is-active', isDragging);
    c.dragBtn.textContent = isDragging ? '위치 조절 완료' : '화면에서 위치 조절';

    c.scaleSlider.value = String(cfg.scale);
    c.scaleVal.textContent = `${cfg.scale.toFixed(2)}×`;

    c.colorPicker.value = cfg.color;
    const rootNode = typeof c.hexInput.getRootNode === 'function' ? c.hexInput.getRootNode() : null;
    const activeEl = rootNode && 'activeElement' in rootNode ? rootNode.activeElement : document.activeElement;
    if (activeEl !== c.hexInput) {
      c.hexInput.value = cfg.color;
    }

    c.weightSlider.value = String(cfg.weightLevel);
    c.weightVal.textContent = `${cfg.weightLevel} (${WEIGHT_MAP[cfg.weightLevel] || 500})`;

    c.shadowSlider.value = String(cfg.shadowLevel);
    c.shadowVal.textContent = cfg.shadowLevel === 0 ? '끄기 (0)' : `${cfg.shadowLevel}단계`;

    c.bgSlider.value = String(cfg.bgOpacity);
    c.bgVal.textContent = `${cfg.bgOpacity}%`;

    c.singleBtn.classList.toggle('is-active', cfg.lineWrap === 'single');
    c.multiBtn.classList.toggle('is-active', cfg.lineWrap !== 'single');
  }
}
