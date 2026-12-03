// Custom dual subtitle overlay with live style application, vertical drag positioning,
// and automatic non-overlapping vertical collision avoidance between primary & secondary cues.

import { SHADOW_MAP, WEIGHT_MAP } from '../storage/settings.js';

const MIN_SUBTITLE_GAP_PX = 10;
const TOP_SAFE_MARGIN_PX = 12;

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

export class SubtitleOverlay {
  constructor({ root, onChangeVerticalPos }) {
    this._onChangeVerticalPos = onChangeVerticalPos;
    this._dragSlot = null;
    this._isDragging = false;
    this._settings = null;
    this._activeCues = { primary: null, secondary: null };

    this._container = document.createElement('div');
    this._container.className = 'dlp-overlay-container';

    this._layers = {
      primary: this._createLayer('primary', '주 자막'),
      secondary: this._createLayer('secondary', '보조 자막'),
    };

    this._container.appendChild(this._layers.secondary.el);
    this._container.appendChild(this._layers.primary.el);
    root.appendChild(this._container);
  }

  _createLayer(slot, label) {
    const el = document.createElement('div');
    el.className = `dlp-sub-layer dlp-sub-${slot} is-hidden`;

    const badge = document.createElement('div');
    badge.className = 'dlp-drag-badge';
    badge.textContent = `${label} 위치 드래그`;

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
      badge.textContent = `${label} 위치 · ${clamped}%`;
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
    this._renderSlot('primary');
    this._renderSlot('secondary');
    this._resolveVerticalOverlap();
  }

  getDragMode() {
    return this._dragSlot;
  }

  updateSettings(settings) {
    this._settings = settings;
    this._renderSlot('primary');
    this._renderSlot('secondary');
    this._resolveVerticalOverlap();
  }

  updateCues({ primaryCue, secondaryCue }) {
    const pChanged =
      (this._activeCues.primary?.id || null) !== (primaryCue?.id || null) ||
      (this._activeCues.primary?.text || '') !== (primaryCue?.text || '');
    const sChanged =
      (this._activeCues.secondary?.id || null) !== (secondaryCue?.id || null) ||
      (this._activeCues.secondary?.text || '') !== (secondaryCue?.text || '');

    this._activeCues.primary = primaryCue || null;
    this._activeCues.secondary = secondaryCue || null;

    if (pChanged) this._renderSlot('primary');
    if (sChanged) this._renderSlot('secondary');
    if (pChanged || sChanged) this._resolveVerticalOverlap();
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

    // Anchor lower layer to its configured bottom first
    lower.el.style.bottom = `${lowerCfg.verticalPos}%`;

    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const lowerRect = lower.el.getBoundingClientRect();
    const upperRect = upper.el.getBoundingClientRect();
    if (vh <= 0 || lowerRect.height <= 0 || upperRect.height <= 0) {
      upper.el.style.bottom = `${upperCfg.verticalPos}%`;
      return;
    }

    // Compute upper layer's baseline bottom edge analytically without mutating DOM twice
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

  _renderSlot(slot) {
    if (!this._settings) return;
    const cfg = this._settings[slot];
    const layer = this._layers[slot];
    const cue = this._activeCues[slot];
    const isDraggable = this._dragSlot === slot;

    layer.el.classList.toggle('is-draggable', isDraggable);
    layer.badge.textContent = `${layer.label} 위치 · ${cfg.verticalPos}% (위/아래 드래그)`;

    // Respect "자막 가리기" (hidden=true hides overlay while keeping Seek/list 100% active)
    if (cfg.hidden && !isDraggable) {
      layer.el.classList.add('is-hidden');
      return;
    }

    const displayText = cue
      ? cue.text
      : isDraggable
        ? `${layer.label} 위치 미리보기 자막`
        : '';

    if (!displayText) {
      layer.el.classList.add('is-hidden');
      return;
    }

    layer.el.classList.remove('is-hidden');

    const formatted =
      cfg.lineWrap === 'single' ? displayText.replace(/\n+/g, ' ') : displayText;
    layer.textEl.textContent = formatted;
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
}
