// Minimal top-right borderless settings trigger aligned & viewport-locked
// below Disney+'s minimize button (button.mini-player-enter-icon).
// Clicking opens the Chrome Side Panel.

const ISOLATED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'wheel', 'contextmenu'];
const TRIGGER_SIZE = 36;
const VERTICAL_GAP_BELOW_MINI = 16;
const FALLBACK_IDLE_MS = 3000;

function queryDeepFirst(root, selector) {
  if (!root || typeof root.querySelector !== 'function') return null;
  const direct = root.querySelector(selector);
  if (direct) return direct;
  const all = root.querySelectorAll('*');
  for (const el of all) {
    if (el.shadowRoot) {
      const found = queryDeepFirst(el.shadowRoot, selector);
      if (found) return found;
    }
  }
  return null;
}

function findMiniPlayerButton(cachedBtn = null) {
  if (cachedBtn && cachedBtn.isConnected) return cachedBtn;
  return (
    queryDeepFirst(document, 'button.mini-player-enter-icon') ||
    queryDeepFirst(document, 'toggle-mini-player')
  );
}

/**
 * Inspect Disney+ native minimize button to measure both its real-time effective opacity
 * (product across Shadow DOM host ancestors) and its bounding rect.
 */
function inspectMiniPlayerAnchor(cachedBtn = null) {
  const btn = findMiniPlayerButton(cachedBtn);
  if (!btn || typeof btn.getBoundingClientRect !== 'function') {
    return { found: false, visible: false, opacity: 0, rect: null, btn: null };
  }

  let effectiveOpacity = 1;
  let node = btn;
  while (node && node.nodeType === 1) {
    const cs = window.getComputedStyle(node);
    if (cs.display === 'none' || cs.visibility === 'hidden') {
      effectiveOpacity = 0;
      break;
    }
    const op = Number(cs.opacity);
    if (Number.isFinite(op)) {
      effectiveOpacity *= op;
    }
    if (effectiveOpacity <= 0.005) {
      effectiveOpacity = 0;
      break;
    }
    node = node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  }

  const visible = effectiveOpacity >= 0.05;
  let rect = null;
  // Lock/measure coordinates only when fully opaque so mid-fade transforms never cause jitter
  if (effectiveOpacity >= 0.85) {
    const r = btn.getBoundingClientRect();
    if (
      r.width > 0 &&
      r.height > 0 &&
      r.top >= 12 &&
      r.top <= 160 &&
      r.right >= window.innerWidth * 0.5 &&
      r.right <= window.innerWidth + 2
    ) {
      rect = r;
    }
  }

  return { found: true, visible, opacity: effectiveOpacity, rect, btn };
}

function createSettingsIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const segments = [
    ['4', '7', '7', '7'],
    ['11', '7', '20', '7'],
    ['4', '12', '13', '12'],
    ['17', '12', '20', '12'],
    ['4', '17', '9', '17'],
    ['13', '17', '20', '17'],
  ];
  for (const [x1, y1, x2, y2] of segments) {
    const l = document.createElementNS(ns, 'line');
    l.setAttribute('x1', x1);
    l.setAttribute('y1', y1);
    l.setAttribute('x2', x2);
    l.setAttribute('y2', y2);
    svg.appendChild(l);
  }

  const circles = [
    ['9', '7', '2'],
    ['15', '12', '2'],
    ['11', '17', '2'],
  ];
  for (const [cx, cy, r] of circles) {
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', cx);
    c.setAttribute('cy', cy);
    c.setAttribute('r', r);
    svg.appendChild(c);
  }
  return svg;
}

export class FloatingTrigger {
  constructor({ root, onClick }) {
    this._lastTriggerPos = '';
    this._lockedViewport = '';
    this._cachedBtn = null;
    this._hovered = false;
    this._appliedOpacity = -1;
    this._appliedInteractive = false;
    this._lastPointerActivityAt = Date.now();
    this._syncRafId = 0;
    this._destroyed = false;

    this._trigger = document.createElement('button');
    this._trigger.type = 'button';
    this._trigger.className = 'dlp-trigger';
    this._trigger.title = 'Language Player 사이드 패널 열기';
    this._trigger.setAttribute('aria-label', 'Language Player 사이드 패널 열기');
    this._trigger.appendChild(createSettingsIconSvg());

    for (const ev of ISOLATED_EVENTS) {
      this._trigger.addEventListener(ev, (e) => {
        e.stopPropagation();
      });
    }

    this._trigger.addEventListener('pointerenter', () => {
      this._hovered = true;
      this._lastPointerActivityAt = Date.now();
      this._applyVisualOpacity(1, true);
    });

    this._trigger.addEventListener('pointerleave', () => {
      this._hovered = false;
      this._syncOnceAndSchedule();
    });

    this._trigger.addEventListener('click', () => {
      if (onClick) onClick();
    });

    this._onUserActivity = () => {
      this._lastPointerActivityAt = Date.now();
      this._ensureSyncLoop();
    };

    window.addEventListener('pointermove', this._onUserActivity, { passive: true });
    window.addEventListener('pointerdown', this._onUserActivity, { passive: true });
    window.addEventListener('keydown', this._onUserActivity, { passive: true });

    root.appendChild(this._trigger);
    this.updateTriggerPosition();
  }

  _applyVisualOpacity(opacity, interactive) {
    const clamped = Math.max(0, Math.min(1, Math.round(opacity * 1000) / 1000));
    if (Math.abs(clamped - this._appliedOpacity) >= 0.005) {
      this._appliedOpacity = clamped;
      this._trigger.style.opacity = String(clamped);
    }
    const nextInteractive = Boolean(interactive);
    if (nextInteractive !== this._appliedInteractive) {
      this._appliedInteractive = nextInteractive;
      this._trigger.style.pointerEvents = nextInteractive ? 'auto' : 'none';
      this._trigger.classList.toggle('is-controls-visible', nextInteractive);
    }
  }

  _ensureSyncLoop() {
    if (this._destroyed || this._syncRafId) return;
    const step = () => {
      this._syncRafId = 0;
      if (this._destroyed) return;
      const keepGoing = this._syncOnce();
      if (keepGoing) {
        this._syncRafId = requestAnimationFrame(step);
      }
    };
    this._syncRafId = requestAnimationFrame(step);
  }

  _syncOnceAndSchedule() {
    if (this._syncOnce()) {
      this._ensureSyncLoop();
    }
  }

  _syncOnce(precomputedAnchor = null) {
    const anchor = precomputedAnchor || inspectMiniPlayerAnchor(this._cachedBtn);
    if (anchor.btn) this._cachedBtn = anchor.btn;

    if (this._hovered) {
      this._applyVisualOpacity(1, true);
      return true;
    }

    if (anchor.found) {
      // Frame-exact 1:1 opacity mirroring with Disney+ native controls (0ms lag)
      const targetOp = anchor.opacity <= 0.005 ? 0 : anchor.opacity * 0.85;
      this._applyVisualOpacity(targetOp, anchor.opacity >= 0.15);
      // Keep 60fps loop active while controls are visible/fading or within 1s of user activity;
      // stop loop cleanly when fully faded out (0% idle CPU!)
      return anchor.opacity > 0 || Date.now() - this._lastPointerActivityAt < 1000;
    }

    // Fallback when Disney+ controls DOM isn't mounted yet
    const recentlyMoved = Date.now() - this._lastPointerActivityAt < FALLBACK_IDLE_MS;
    this._applyVisualOpacity(recentlyMoved ? 0.85 : 0, recentlyMoved);
    return recentlyMoved;
  }

  updateTriggerPosition({ force = false } = {}) {
    const anchor = inspectMiniPlayerAnchor(this._cachedBtn);
    if (anchor.btn) this._cachedBtn = anchor.btn;
    if (this._syncOnce(anchor)) {
      this._ensureSyncLoop();
    }

    const vpKey = `${window.innerWidth}x${window.innerHeight}`;
    if (force) {
      this._lockedViewport = '';
    }
    if (this._lockedViewport === vpKey) {
      return;
    }

    const rect = anchor.rect;
    if (!rect) {
      if (!this._lastTriggerPos) {
        const defaultTop = 76;
        const defaultRight = 28;
        this._lastTriggerPos = `${defaultTop}:${defaultRight}`;
        this._trigger.style.top = `${defaultTop}px`;
        this._trigger.style.right = `${defaultRight}px`;
      }
      return;
    }

    const centerX = rect.left + rect.width / 2;
    const topPx = Math.round(rect.bottom + VERTICAL_GAP_BELOW_MINI);
    const rightPx = Math.max(8, Math.round(window.innerWidth - centerX - TRIGGER_SIZE / 2));

    this._lockedViewport = vpKey;
    const posKey = `${topPx}:${rightPx}`;
    if (posKey === this._lastTriggerPos) return;
    this._lastTriggerPos = posKey;
    this._trigger.style.top = `${topPx}px`;
    this._trigger.style.right = `${rightPx}px`;
  }

  destroy() {
    this._destroyed = true;
    if (this._syncRafId) {
      cancelAnimationFrame(this._syncRafId);
      this._syncRafId = 0;
    }
    window.removeEventListener('pointermove', this._onUserActivity);
    window.removeEventListener('pointerdown', this._onUserActivity);
    window.removeEventListener('keydown', this._onUserActivity);
  }
}
