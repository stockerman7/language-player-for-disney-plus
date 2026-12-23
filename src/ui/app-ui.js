// In-page Shadow DOM UI: custom dual subtitle overlay, minimal top-right trigger
// (opens Chrome Side Panel), and transient sync/status toast.

import { ShadowHost } from './host.js';
import { SubtitleOverlay } from './overlay.js';
import { FloatingTrigger } from './drawer.js';
import { ChunkCachePrompt } from './chunk-cache-prompt.js';

export function createAppUI({
  settings,
  onOpenSidePanel,
  onToggleChunk,
  getCueChunks,
  getCachedWordMeaning,
  onLookupWord,
  onRemoveChunk,
  onClearChunkCacheItem,
  onHoverPause,
  onHoverResume,
  onSearchLookup,
  onReplayCue,
  onRestorePlayerFocus,
}) {
  const host = new ShadowHost();
  const root = host.mount();

  let latestSyncPayload = null;
  let toastTimer = null;

  const toastEl = document.createElement('div');
  toastEl.className = 'dlp-toast';
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  root.appendChild(toastEl);

  const showToast = (message, durationMs = null) => {
    const text = String(message || '');
    toastEl.textContent = text;
    toastEl.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    // Scale display duration by message length: snappy for short feedback, readable for longer notices
    const autoMs = Math.min(5200, Math.max(1800, 1800 + Math.max(0, text.length - 18) * 65));
    const finalMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : autoMs;
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('is-visible');
      toastTimer = null;
    }, finalMs);
  };

  const overlay = new SubtitleOverlay({
    root,
    onChangeVerticalPos: (slot, verticalPos) => {
      settings.updateTrack(slot, { verticalPos });
    },
    getCueChunks,
    getCachedWordMeaning,
    onLookupWord,
    onRemoveChunk,
    onClearChunkCacheItem,
    onHoverPause,
    onHoverResume,
    onSearchLookup,
    onReplayCue,
  });

  const trigger = new FloatingTrigger({
    root,
    onClick: () => {
      if (onOpenSidePanel) onOpenSidePanel();
    },
    onToggleChunk: (next) => {
      if (onToggleChunk) {
        onToggleChunk(next);
      } else {
        settings.update({ chunkEnabled: next });
      }
    },
    onRestorePlayerFocus,
  });

  const cachePrompt = new ChunkCachePrompt({ root });

  const onLayoutChange = () => {
    host.ensureAttached();
    trigger.updateTriggerPosition({ force: true });
    overlay.updateSettings(settings.get(), { forceLayout: true });
  };
  window.addEventListener('resize', onLayoutChange, { passive: true });
  document.addEventListener('fullscreenchange', onLayoutChange);
  document.addEventListener('webkitfullscreenchange', onLayoutChange);

  const alignTimer = setInterval(() => {
    if (latestSyncPayload && latestSyncPayload.playbackActive) {
      trigger.updateTriggerPosition();
    }
  }, 200);

  return {
    sync(payload) {
      latestSyncPayload = payload;
      const enabled = payload.settings ? payload.settings.enabled !== false : true;
      host.setVisible(payload.playbackActive);
      root.classList.toggle('is-disabled', !enabled);

      if ((!payload.playbackActive || !enabled) && overlay.getDragMode()) {
        overlay.setDragMode(null);
      }
      if (!enabled || !(payload.settings && payload.settings.chunkEnabled)) {
        cachePrompt.dismiss();
      }

      if (payload.playbackActive && enabled) {
        trigger.updateTriggerPosition();
      }
      trigger.setChunkEnabled(Boolean(payload.settings && payload.settings.chunkEnabled));

      overlay.updateSettings(payload.settings);
    },

    renderTime({ currentTime, primaryCue, secondaryCue, primaryIsEnglish, isRepeatReplay, isReplayActive }) {
      overlay.updateCues({ primaryCue, secondaryCue, primaryIsEnglish });
      overlay.updateRhythmTime(currentTime, { isRepeatReplay, isReplayActive });
    },

    toggleDragMode(slot) {
      if (slot === null) {
        overlay.setDragMode(null);
      } else {
        const next = overlay.getDragMode() === slot ? null : slot;
        overlay.setDragMode(next);
      }
      return overlay.getDragMode();
    },

    getDragMode() {
      return overlay.getDragMode();
    },

    showToast,

    refreshChunks(options) {
      overlay.refreshChunks(options);
    },

    dismissChunkHover(options) {
      overlay.dismissHover(options);
    },

    handleRemoteHoverModifier(payload) {
      overlay.handleHoverModifier(payload);
    },

    showChunkCachePrompt(options) {
      host.setVisible(true);
      overlay.dismissHover({ resume: false });
      return cachePrompt.show(options);
    },

    dismissChunkCachePrompt() {
      cachePrompt.dismiss();
    },

    destroy() {
      clearInterval(alignTimer);
      if (toastTimer) clearTimeout(toastTimer);
      cachePrompt.destroy();
      trigger.destroy();
      overlay.destroy();
      window.removeEventListener('resize', onLayoutChange);
      document.removeEventListener('fullscreenchange', onLayoutChange);
      document.removeEventListener('webkitfullscreenchange', onLayoutChange);
      host.destroy();
    },
  };
}
