// Minimal top-right borderless settings trigger aligned & viewport-locked
// below Disney+'s minimize button (button.mini-player-enter-icon).
// Clicking opens the Chrome Side Panel.

import { t } from '../core/i18n.js';

const ISOLATED_EVENTS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'wheel', 'contextmenu'];
const TRIGGER_SIZE = 36;
const VERTICAL_GAP_BELOW_MINI = 16;
const FALLBACK_IDLE_MS = 3000;
const RESIZE_SETTLE_MS = 500;
const STABLE_FRAMES_TO_LOCK = 2;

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

function createChunkIconSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  // Bold, legible speech-bubble with phrase-chunk highlight bars inside
  const bubble = document.createElementNS(ns, 'path');
  bubble.setAttribute(
    'd',
    'M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4 3.5V16H6.5A2.5 2.5 0 0 1 4 13.5v-8Z'
  );
  const line1 = document.createElementNS(ns, 'line');
  line1.setAttribute('x1', '8');
  line1.setAttribute('y1', '8.2');
  line1.setAttribute('x2', '16');
  line1.setAttribute('y2', '8.2');

  const line2 = document.createElementNS(ns, 'line');
  line2.setAttribute('x1', '8');
  line2.setAttribute('y1', '11.8');
  line2.setAttribute('x2', '13');
  line2.setAttribute('y2', '11.8');

  svg.append(bubble, line1, line2);
  return svg;
}

export class FloatingTrigger {
  constructor({ root, onClick, onToggleChunk, onRestorePlayerFocus = null }) {
    this._onRestorePlayerFocus = onRestorePlayerFocus;
    this._lastTriggerPos = '';
    this._lastSeenViewport = '';
    this._lockedViewport = '';
    this._stablePosKey = '';
    this._stablePosFrames = 0;
    this._settleUntil = Date.now() + RESIZE_SETTLE_MS;
    this._cachedBtn = null;
    this._hovered = false;
    this._chunkEnabled = false;
    this._appliedOpacity = -1;
    this._appliedInteractive = false;
    this._lastPointerActivityAt = Date.now();
    this._syncRafId = 0;
    this._resizeObserver = null;
    this._destroyed = false;

    this._stack = document.createElement('div');
    this._stack.className = 'dlp-trigger-stack';

    this._trigger = document.createElement('button');
    this._trigger.type = 'button';
    this._trigger.className = 'dlp-trigger';
    const openPanelLabel = t('drawerOpenSidePanel', undefined, 'Open Language Player Side Panel');
    this._trigger.title = openPanelLabel;
    this._trigger.setAttribute('aria-label', openPanelLabel);
    this._trigger.appendChild(createSettingsIconSvg());

    this._chunkTrigger = document.createElement('button');
    this._chunkTrigger.type = 'button';
    this._chunkTrigger.className = 'dlp-trigger dlp-chunk-trigger';
    this._chunkTrigger.title = t('drawerChunkOffTitle', undefined, 'AI Chunk Mode OFF (Click to turn on)');
    this._chunkTrigger.setAttribute('aria-label', t('drawerChunkToggleAria', undefined, 'Toggle AI Chunk Mode'));
    this._chunkTrigger.setAttribute('aria-pressed', 'false');
    this._chunkTrigger.appendChild(createChunkIconSvg());

    const chunkDot = document.createElement('span');
    chunkDot.className = 'dlp-chunk-trigger-dot';
    chunkDot.setAttribute('aria-hidden', 'true');
    this._chunkTrigger.appendChild(chunkDot);

    this._stack.append(this._trigger, this._chunkTrigger);

    for (const ev of ISOLATED_EVENTS) {
      this._stack.addEventListener(ev, (e) => {
        e.stopPropagation();
      });
    }

    this._stack.addEventListener('pointerenter', () => {
      this._hovered = true;
      this._lastPointerActivityAt = Date.now();
      this._applyVisualOpacity(1, true);
    });

    this._stack.addEventListener('pointerleave', () => {
      this._hovered = false;
      this._syncOnceAndSchedule();
    });

    // Prevent mouse click from leaving keyboard focus on Shadow DOM buttons (so Spacebar plays/pauses video)
    const preventFocus = (e) => {
      e.preventDefault();
    };
    this._trigger.addEventListener('mousedown', preventFocus);
    this._chunkTrigger.addEventListener('mousedown', preventFocus);

    this._trigger.addEventListener('click', () => {
      this._trigger.blur();
      if (onClick) onClick();
      if (this._onRestorePlayerFocus) this._onRestorePlayerFocus();
    });

    this._chunkTrigger.addEventListener('click', () => {
      this._chunkTrigger.blur();
      if (onToggleChunk) onToggleChunk(!this._chunkEnabled);
      if (this._onRestorePlayerFocus) this._onRestorePlayerFocus();
    });

    this._onUserActivity = () => {
      this._lastPointerActivityAt = Date.now();
      this._ensureSyncLoop();
    };

    window.addEventListener('pointermove', this._onUserActivity, { passive: true });
    window.addEventListener('pointerdown', this._onUserActivity, { passive: true });
    window.addEventListener('keydown', this._onUserActivity, { passive: true });

    if (typeof ResizeObserver === 'function' && document.documentElement) {
      this._resizeObserver = new ResizeObserver(() => {
        if (!this._destroyed) {
          this.updateTriggerPosition({ force: true });
        }
      });
      this._resizeObserver.observe(document.documentElement);
    }

    root.appendChild(this._stack);
    this.updateTriggerPosition({ force: true });
  }

  setChunkEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === this._chunkEnabled) return;
    this._chunkEnabled = next;
    this._chunkTrigger.classList.toggle('is-active', next);
    this._chunkTrigger.setAttribute('aria-pressed', String(next));
    this._chunkTrigger.title = next
      ? t('drawerChunkOnTitle', undefined, 'AI Chunk Mode ON (Click to turn off)')
      : t('drawerChunkOffTitle', undefined, 'AI Chunk Mode OFF (Click to turn on)');
  }

  _applyVisualOpacity(opacity, interactive) {
    const clamped = Math.max(0, Math.min(1, Math.round(opacity * 1000) / 1000));
    if (Math.abs(clamped - this._appliedOpacity) >= 0.005) {
      this._appliedOpacity = clamped;
      this._stack.style.opacity = String(clamped);
    }
    const nextInteractive = Boolean(interactive);
    if (nextInteractive !== this._appliedInteractive) {
      this._appliedInteractive = nextInteractive;
      this._stack.style.pointerEvents = nextInteractive ? 'auto' : 'none';
      this._trigger.style.pointerEvents = nextInteractive ? 'auto' : 'none';
      this._chunkTrigger.style.pointerEvents = nextInteractive ? 'auto' : 'none';
      this._trigger.classList.toggle('is-controls-visible', nextInteractive);
      this._chunkTrigger.classList.toggle('is-controls-visible', nextInteractive);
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

  _syncPosition(anchor) {
    const now = Date.now();
    const vpKey = `${window.innerWidth}x${window.innerHeight}`;

    if (vpKey !== this._lastSeenViewport) {
      this._lastSeenViewport = vpKey;
      this._lockedViewport = '';
      this._stablePosKey = '';
      this._stablePosFrames = 0;
      this._settleUntil = now + RESIZE_SETTLE_MS;
    }

    if (this._lockedViewport === vpKey) {
      return false;
    }

    const rect = anchor.rect;
    if (!rect) {
      if (!this._lastTriggerPos) {
        const defaultTop = 76;
        const defaultRight = 28;
        this._lastTriggerPos = `${defaultTop}:${defaultRight}`;
        this._stack.style.top = `${defaultTop}px`;
        this._stack.style.right = `${defaultRight}px`;
      }
      this._stablePosKey = '';
      this._stablePosFrames = 0;
      return now < this._settleUntil;
    }

    const centerX = rect.left + rect.width / 2;
    const topPx = Math.round(rect.bottom + VERTICAL_GAP_BELOW_MINI);
    const rightPx = Math.max(8, Math.round(window.innerWidth - centerX - TRIGGER_SIZE / 2));

    const posKey = `${topPx}:${rightPx}`;
    if (posKey !== this._lastTriggerPos) {
      this._lastTriggerPos = posKey;
      this._stack.style.top = `${topPx}px`;
      this._stack.style.right = `${rightPx}px`;
    }

    // Only lock after the post-resize settle window AND 2 consecutive fully-opaque identical frames
    if (anchor.opacity >= 0.95 && now >= this._settleUntil) {
      if (posKey === this._stablePosKey) {
        this._stablePosFrames += 1;
      } else {
        this._stablePosKey = posKey;
        this._stablePosFrames = 1;
      }
      if (this._stablePosFrames >= STABLE_FRAMES_TO_LOCK) {
        this._lockedViewport = vpKey;
        return false;
      }
    } else {
      this._stablePosKey = '';
      this._stablePosFrames = 0;
    }

    return now < this._settleUntil || anchor.opacity > 0;
  }

  _syncOnce(precomputedAnchor = null) {
    const anchor = precomputedAnchor || inspectMiniPlayerAnchor(this._cachedBtn);
    if (anchor.btn) this._cachedBtn = anchor.btn;

    // Align position on the exact same frame as opacity (0ms lag, never flashes at stale pre-resize position)
    const posSettling = this._syncPosition(anchor);

    if (this._hovered) {
      this._applyVisualOpacity(1, true);
      return true;
    }

    if (anchor.found) {
      // Frame-exact 1:1 opacity mirroring with Disney+ native controls (0ms lag)
      const targetOp = anchor.opacity <= 0.005 ? 0 : anchor.opacity * 0.85;
      this._applyVisualOpacity(targetOp, anchor.opacity >= 0.15);
      // Keep 60fps loop active while settling after resize, while controls are visible/fading,
      // or within 1s of user activity; stop cleanly when idle (0% idle CPU!)
      return posSettling || anchor.opacity > 0 || Date.now() - this._lastPointerActivityAt < 1000;
    }

    // Fallback when Disney+ controls DOM isn't mounted yet
    const recentlyMoved = Date.now() - this._lastPointerActivityAt < FALLBACK_IDLE_MS;
    this._applyVisualOpacity(recentlyMoved ? 0.85 : 0, recentlyMoved);
    return posSettling || recentlyMoved;
  }

  updateTriggerPosition({ force = false } = {}) {
    if (force) {
      this._cachedBtn = null;
      this._lockedViewport = '';
      this._stablePosKey = '';
      this._stablePosFrames = 0;
      this._settleUntil = Date.now() + RESIZE_SETTLE_MS;
    }
    this._syncOnceAndSchedule();
  }

  destroy() {
    this._destroyed = true;
    if (this._syncRafId) {
      cancelAnimationFrame(this._syncRafId);
      this._syncRafId = 0;
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    window.removeEventListener('pointermove', this._onUserActivity);
    window.removeEventListener('pointerdown', this._onUserActivity);
    window.removeEventListener('keydown', this._onUserActivity);
  }
}
