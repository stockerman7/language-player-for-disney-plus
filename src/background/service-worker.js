// MV3 ephemeral service worker: manages Chrome Side Panel toggling,
// chrome://extensions/shortcuts commands, action badge sync, Gemini API testing,
// and state-locked tabCapture + Offscreen AI Auto-Sync orchestration.

import { computeAiSyncOffsets, selectCandidateCues } from '../core/ai-sync.js';
import { t } from '../core/i18n.js';
import {
  analyzeAudioForSync,
  analyzeChunkBatch,
  lookupWordMeaning,
  testGeminiConnection,
} from './gemini-client.js';

const STORAGE_KEY = 'dlp_settings_v1';
const AI_JOB_LOCK_KEY = 'dlp_ai_sync_job_state';
const CHUNK_SEARCH_TAB_KEY = 'dlp_chunk_search_tab_id';
const COMMAND_TOGGLE = 'toggle-extension';
const COMMAND_TOGGLE_PANEL = 'toggle-side-panel';
const COMMAND_RUN_AI_SYNC = 'run-ai-sync';
const CONTEXT_MENU_IMAGE_SEARCH = 'dlp-google-image-search';
const SIDEPANEL_PATH = 'src/sidepanel/sidepanel.html';
const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';
const CAPTURE_DURATION_MS = 8500;
const offscreenExactStartTimes = new Map(); // tabId -> Promise<number|null>
const chunkAbortControllers = new Map(); // tabId -> Set<AbortController>
let contextMenuRegisterChain = Promise.resolve();
let aiSyncInFlight = false;

function safeSendResponse(sendResponse, payload) {
  try {
    sendResponse(payload);
  } catch {
    // Sender tab/panel closed before async response completed
  }
}

function abortChunkControllersForTab(tabId) {
  const set = chunkAbortControllers.get(tabId);
  if (!set) return;
  for (const ctrl of set) {
    try {
      ctrl.abort();
    } catch {
      // Ignore
    }
  }
  set.clear();
  chunkAbortControllers.delete(tabId);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  abortChunkControllersForTab(tabId);
  offscreenExactStartTimes.delete(tabId);
});

async function openChunkSearchTab({ url, searchTabMode = 'reuse', sourceTab = null }) {
  const safeUrl = typeof url === 'string' && /^https:\/\/www\.google\.com\/search\?/i.test(url)
    ? url
    : '';
  if (!safeUrl) {
    return { ok: false, error: t('errInvalidSearchUrl', null, 'Invalid search URL.') };
  }

  let anchorTab = sourceTab && typeof sourceTab.id === 'number' ? sourceTab : null;
  if (!anchorTab) {
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (activeTab && typeof activeTab.id === 'number') {
        anchorTab = activeTab;
      }
    } catch {
      // Ignore
    }
  }

  if (searchTabMode === 'reuse') {
    try {
      const stored = await chrome.storage.session.get(CHUNK_SEARCH_TAB_KEY);
      const savedTabId = stored ? stored[CHUNK_SEARCH_TAB_KEY] : null;
      if (typeof savedTabId === 'number') {
        try {
          const existing = await chrome.tabs.get(savedTabId);
          if (existing && typeof existing.id === 'number') {
            await chrome.tabs.update(existing.id, { url: safeUrl, active: true });
            if (typeof existing.windowId === 'number') {
              await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
            }
            return { ok: true, reused: true, tabId: existing.id };
          }
        } catch {
          // Previously saved search tab was closed — fall through to create a fresh one
          await chrome.storage.session.remove(CHUNK_SEARCH_TAB_KEY).catch(() => {});
        }
      }
    } catch {
      // Ignore session storage errors and create new tab
    }
  }

  const createProps = { url: safeUrl, active: true };
  if (anchorTab) {
    if (typeof anchorTab.windowId === 'number') {
      createProps.windowId = anchorTab.windowId;
    }
    if (typeof anchorTab.index === 'number' && anchorTab.index >= 0) {
      createProps.index = anchorTab.index + 1;
    }
    if (typeof anchorTab.id === 'number') {
      createProps.openerTabId = anchorTab.id;
    }
  }

  let created = null;
  try {
    created = await chrome.tabs.create(createProps);
  } catch {
    try {
      created = await chrome.tabs.create({ url: safeUrl, active: true });
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  if (searchTabMode === 'reuse' && created && typeof created.id === 'number') {
    await chrome.storage.session.set({ [CHUNK_SEARCH_TAB_KEY]: created.id }).catch(() => {});
  }

  return { ok: true, reused: false, tabId: created?.id ?? null };
}

function isDisneyUrl(url) {
  return typeof url === 'string' && /^https:\/\/([^/]+\.)?disneyplus\.com\//i.test(url);
}

async function syncSidePanelForTab(tabId, url) {
  if (typeof tabId !== 'number' || !chrome.sidePanel || typeof chrome.sidePanel.setOptions !== 'function') {
    return;
  }
  try {
    if (isDisneyUrl(url)) {
      await chrome.sidePanel.setOptions({
        tabId,
        path: SIDEPANEL_PATH,
        enabled: true,
      });
    } else {
      await chrome.sidePanel.setOptions({
        tabId,
        enabled: false,
      });
    }
  } catch {
    // Tab may have closed
  }
}

async function syncAllTabsSidePanel() {
  if (!chrome.sidePanel || typeof chrome.sidePanel.setOptions !== 'function') return;
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.map((t) => syncSidePanelForTab(t.id, t.url)));
  } catch {
    // Ignore transient query errors
  }
}

async function configureSidePanelBehavior() {
  try {
    if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    }
    if (chrome.sidePanel && typeof chrome.sidePanel.setOptions === 'function') {
      // Disable globally by default; enable per-tab ONLY on https://*.disneyplus.com/*
      await chrome.sidePanel.setOptions({ enabled: false });
    }
    await syncAllTabsSidePanel();
  } catch (err) {
    console.error('[DLP:sw] Failed to set sidePanel behavior:', err);
  }
}

async function readSettings() {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    return data && data[STORAGE_KEY] && typeof data[STORAGE_KEY] === 'object'
      ? data[STORAGE_KEY]
      : {};
  } catch {
    return {};
  }
}

async function readEnabledState() {
  const settings = await readSettings();
  return typeof settings.enabled === 'boolean' ? settings.enabled : true;
}

async function syncActionBadge(enabled) {
  try {
    if (enabled) {
      await chrome.action.setBadgeText({ text: '' });
      await chrome.action.setTitle({
        title: t('actionTitleOn', null, 'Language Player for Disney+: ON (Click to turn off)'),
      });
    } else {
      await chrome.action.setBadgeText({ text: 'OFF' });
      await chrome.action.setBadgeBackgroundColor({ color: '#374151' });
      await chrome.action.setTitle({
        title: t('actionTitleOff', null, 'Language Player for Disney+: OFF (Click to turn on)'),
      });
    }
  } catch {
    // Ignore transient badge update errors
  }
}

async function toggleExtension() {
  try {
    const prev = await readSettings();
    const currentEnabled = typeof prev.enabled === 'boolean' ? prev.enabled : true;
    const nextEnabled = !currentEnabled;

    await chrome.storage.local.set({
      [STORAGE_KEY]: {
        ...prev,
        enabled: nextEnabled,
      },
    });
    await syncActionBadge(nextEnabled);
  } catch (err) {
    console.error('[DLP:sw] Failed to toggle extension state:', err);
  }
}

// NOTE: configureSidePanelBehavior() runs in onInstalled / onStartup ONLY —
// never at top-level on every ephemeral SW wakeup, or setOptions({ enabled: false })
// would race with chrome.sidePanel.open({ tabId }) when the user clicks the trigger button!

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === 'loading' || changeInfo.status === 'complete') {
    syncSidePanelForTab(tabId, changeInfo.url || tab.url);
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    await syncSidePanelForTab(tab.id, tab.url);
  } catch {
    // Ignore closed tab
  }
});

chrome.action.onClicked.addListener(async () => {
  await toggleExtension();
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === COMMAND_TOGGLE) {
    toggleExtension();
    return;
  }
  if (command === COMMAND_TOGGLE_PANEL) {
    if (tab && typeof tab.id === 'number') {
      if (isDisneyUrl(tab.url)) {
        toggleSidePanelForTab(tab.id, tab.url);
      }
    } else {
      (async () => {
        try {
          const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (activeTab && typeof activeTab.id === 'number' && isDisneyUrl(activeTab.url)) {
            await toggleSidePanelForTab(activeTab.id, activeTab.url);
          }
        } catch {
          // Ignore closed tab or transient query errors
        }
      })();
    }
    return;
  }
  if (command === COMMAND_RUN_AI_SYNC) {
    (async () => {
      try {
        const targetTab =
          tab && typeof tab.id === 'number'
            ? tab
            : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        if (targetTab && typeof targetTab.id === 'number' && isDisneyUrl(targetTab.url)) {
          await runAiAutoSync(targetTab.id);
        }
      } catch {
        // Ignore transient tab query errors
      }
    })();
  }
});

// Active Side Panel ports per tabId so triggers and shortcuts can toggle open/close per Disney+ tab.
const sidePanelPorts = new Map(); // tabId -> Set<chrome.runtime.Port>

function registerSidePanelPort(tabId, port) {
  if (typeof tabId !== 'number') return;
  let set = sidePanelPorts.get(tabId);
  if (!set) {
    set = new Set();
    sidePanelPorts.set(tabId, set);
  }
  set.add(port);
}

function notifyRefocusPlayer(tabId) {
  if (typeof tabId !== 'number') return;
  try {
    const p = chrome.tabs.sendMessage(tabId, { type: 'DLP_REFOCUS_PLAYER' });
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  } catch {
    // Ignore closed/non-Disney tabs
  }
}

function unregisterSidePanelPort(port) {
  for (const [tabId, set] of sidePanelPorts.entries()) {
    if (set.delete(port) && set.size === 0) {
      sidePanelPorts.delete(tabId);
      notifyRefocusPlayer(tabId);
    }
  }
}

async function getCommandShortcut(commandName) {
  try {
    if (!chrome.commands || typeof chrome.commands.getAll !== 'function') return '';
    const commands = await chrome.commands.getAll();
    const found = commands.find((c) => c && c.name === commandName);
    return found && typeof found.shortcut === 'string' ? found.shortcut.trim() : '';
  } catch {
    return '';
  }
}

function toggleSidePanelForTab(tabId, url) {
  if (typeof tabId !== 'number' || !chrome.sidePanel || typeof chrome.sidePanel.open !== 'function') {
    return (async () => ({
      ok: false,
      error: 'sidepanel-unavailable',
      shortcut: await getCommandShortcut(COMMAND_TOGGLE_PANEL),
    }))();
  }
  if (typeof url === 'string' && !isDisneyUrl(url)) {
    return Promise.resolve({ ok: false, error: 'not-disney-tab' });
  }

  const openPorts = sidePanelPorts.get(tabId);
  if (openPorts && openPorts.size > 0) {
    for (const port of openPorts) {
      try {
        port.postMessage({ type: 'DLP_CLOSE_SIDE_PANEL' });
      } catch {
        // Ignore dead port
      }
    }
    return Promise.resolve({ ok: true, action: 'closed' });
  }

  // Ensure tabId is enabled and call chrome.sidePanel.open({ tabId }) synchronously (no await!) to preserve user gesture
  try {
    const optPromise = chrome.sidePanel.setOptions({ tabId, path: SIDEPANEL_PATH, enabled: true });
    if (optPromise && typeof optPromise.catch === 'function') {
      optPromise.catch(() => {});
    }
  } catch {
    // Ignore
  }
  const openPromise = chrome.sidePanel.open({ tabId });
  return (async () => {
    try {
      await openPromise;
      // Keep keyboard focus on the video player until the user clicks inside the Side Panel
      setTimeout(() => notifyRefocusPlayer(tabId), 60);
      return { ok: true, action: 'opened' };
    } catch (err) {
      return {
        ok: false,
        error: String(err && err.message ? err.message : err),
        shortcut: await getCommandShortcut(COMMAND_TOGGLE_PANEL),
      };
    }
  })();
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'dlp-sidepanel') return;

  port.onMessage.addListener((msg) => {
    if (msg && msg.type === 'DLP_SIDEPANEL_REGISTER' && typeof msg.tabId === 'number') {
      registerSidePanelPort(msg.tabId, port);
    }
  });

  port.onDisconnect.addListener(() => {
    unregisterSidePanelPort(port);
  });
});

// ============ Offscreen Document & AI Auto-Sync Pipeline ============

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  if (typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl],
    });
    if (contexts.length > 0) return;
  }

  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['USER_MEDIA'],
      justification: 'Capture Disney+ tab audio clip for 0.01s AI subtitle-audio sync alignment.',
    });
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (!msg.includes('Only a single offscreen document')) {
      throw err;
    }
  }
}

async function closeOffscreenDocument() {
  try {
    if (chrome.offscreen && typeof chrome.offscreen.closeDocument === 'function') {
      await chrome.offscreen.closeDocument();
    }
  } catch {
    // Ignore if already closed
  }
}

async function notifyTabAiStatus(tabId, statusPayload) {
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'DLP_AI_SYNC_STATUS',
      ...statusPayload,
    });
  } catch {
    // Tab may have navigated away
  }
}

async function analyzeCapturedClipAndApply({
  tabId,
  captureStartContentTime,
  captureEndContentTime,
  durationSec,
  wavBase64,
  mimeType,
  envelope,
  baseCues,
}) {
  const settings = await readSettings();
  const aiCfg = settings.aiSync || {};
  const apiKey = String(aiCfg.apiKey || '').trim();
  const explicit = Boolean(aiCfg.modelExplicitlyChosen);
  const rawModel = aiCfg.model || 'gemini-3.5-transcribe';
  const model = !explicit && rawModel === 'gemini-3.5-flash-lite' ? 'gemini-3.5-transcribe' : rawModel;

  if (!apiKey) {
    const errMsg = t('errAiNeedKeyFirst', null, 'Please enter and save your Gemini API key in the API tab first.');
    await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  }

  const contentElapsed = captureEndContentTime - captureStartContentTime;
  if (contentElapsed < durationSec * 0.5 || Math.abs(contentElapsed - durationSec) > 1.8) {
    const errMsg = t(
      'errAiPausedDuringCapture',
      null,
      'Pause or seek detected during capture. Please retry during playback.'
    );
    await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  }

  const candidates = selectCandidateCues(
    baseCues,
    captureStartContentTime,
    captureEndContentTime,
    15
  );
  if (candidates.length === 0) {
    const errMsg = t(
      'errAiNoNearbyCues',
      null,
      'No dialogue subtitles near the current time. Try again during speech.'
    );
    await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  }

  await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'analyzing' });
  await notifyTabAiStatus(tabId, {
    status: 'analyzing',
    message: t('statusAiAnalyzingModel', [model], 'Analyzing with $1…'),
  });

  const analysis = await analyzeAudioForSync({
    apiKey,
    model,
    wavBase64,
    mimeType: mimeType || 'audio/wav',
    clipDurationSec: durationSec,
    candidates,
  });

  if (!analysis.ok) {
    await notifyTabAiStatus(tabId, { status: 'error', error: analysis.error });
    return { ok: false, error: analysis.error };
  }

  const offsets = computeAiSyncOffsets({
    candidates,
    matches: analysis.matches,
    captureStartContentTime,
    envelope,
    clipDurationSec: durationSec,
    source: analysis.source || 'multimodal',
  });

  if (!offsets) {
    const errMsg = t(
      'errAiNoSpeechMatch',
      null,
      'No matching dialogue found in audio. Try again during clear speech.'
    );
    await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  }

  const appliedModel = analysis.usedModel || model;

  await chrome.tabs.sendMessage(tabId, {
    type: 'DLP_APPLY_AI_SYNC',
    startOffset: offsets.startOffset,
    endOffset: offsets.endOffset,
    matchedCount: offsets.matchedCount,
    model: appliedModel,
  });

  return {
    ok: true,
    startOffset: offsets.startOffset,
    endOffset: offsets.endOffset,
    matchedCount: offsets.matchedCount,
    model: appliedModel,
  };
}

async function runAiAutoSync(tabId, { silentOnAuthError = false } = {}) {
  if (aiSyncInFlight) {
    return { ok: false, error: t('errAiAlreadyRunning', null, 'AI Auto-Sync is already running.') };
  }
  aiSyncInFlight = true;
  let acquiredLock = false;
  try {
    const { [AI_JOB_LOCK_KEY]: jobState = 'idle' } = await chrome.storage.session.get(AI_JOB_LOCK_KEY);
    if (jobState === 'capturing' || jobState === 'analyzing') {
      return { ok: false, error: t('errAiAlreadyRunning', null, 'AI Auto-Sync is already running.') };
    }

    const settings = await readSettings();
    const aiCfg = settings.aiSync || {};
    const apiKey = String(aiCfg.apiKey || '').trim();

    if (!apiKey) {
      const errMsg = t('errAiNeedKeyFirst', null, 'Please enter and save your Gemini API key in the API tab first.');
      if (!silentOnAuthError) await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }

    await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'capturing' });
    acquiredLock = true;

    const preCheck = await chrome.tabs.sendMessage(tabId, { type: 'DLP_GET_AI_CONTEXT' });
    if (!preCheck || !preCheck.ok) {
      const errMsg = t('errAiNotConnected', null, 'Not connected to a Disney+ playback screen.');
      if (!silentOnAuthError) await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
    if (!preCheck.playbackActive || !preCheck.baseCues || preCheck.baseCues.length === 0) {
      const errMsg = t('errAiWaitSubtitles', null, 'Please wait for subtitles to load before running AI Auto-Sync.');
      if (!silentOnAuthError) await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
    if (preCheck.paused) {
      const errMsg = t('errAiMustBePlaying', null, 'AI Auto-Sync can only run while the video is playing.');
      if (!silentOnAuthError) await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }

    let streamId;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch (err) {
      const rawErr = String(err && err.message ? err.message : err);
      if (silentOnAuthError) {
        return { ok: false, needsGesture: true, error: rawErr };
      }
      const errMsg = t('errAudioCaptureFail', [rawErr], 'Audio capture failed: $1');
      await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }

    await ensureOffscreenDocument();
    const durationSecLabel = (CAPTURE_DURATION_MS / 1000).toFixed(1);
    await notifyTabAiStatus(tabId, {
      status: 'capturing',
      message: t('statusAiCapturingSec', [durationSecLabel], 'Capturing audio sample ($1s)…'),
    });

    const startCtx = await chrome.tabs.sendMessage(tabId, { type: 'DLP_GET_AI_CONTEXT' });
    if (!startCtx || !startCtx.ok || startCtx.paused) {
      const errMsg = t('errAiMustBePlaying', null, 'AI Auto-Sync can only run while the video is playing.');
      await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }

    offscreenExactStartTimes.delete(tabId);
    const captureRes = await chrome.runtime.sendMessage({
      type: 'DLP_OFFSCREEN_CAPTURE_AUDIO',
      streamId,
      durationMs: CAPTURE_DURATION_MS,
      tabId,
    });

    await closeOffscreenDocument();

    if (!captureRes || !captureRes.ok) {
      offscreenExactStartTimes.delete(tabId);
      const errMsg = t('errAudioRecordFail', [captureRes?.error || 'unknown'], 'Audio recording failed: $1');
      await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }

    const exactPromise = offscreenExactStartTimes.get(tabId);
    offscreenExactStartTimes.delete(tabId);
    const exactStartTime = exactPromise ? await exactPromise : null;
    const captureStartContentTime = Number.isFinite(exactStartTime)
      ? exactStartTime
      : startCtx.currentTime + (captureRes.startupLagSec || 0);

    const postCtx = await chrome.tabs.sendMessage(tabId, { type: 'DLP_GET_AI_CONTEXT' });
    const captureEndContentTime =
      postCtx && postCtx.ok ? postCtx.currentTime : captureStartContentTime + captureRes.durationSec;

    return await analyzeCapturedClipAndApply({
      tabId,
      captureStartContentTime,
      captureEndContentTime,
      durationSec: captureRes.durationSec,
      wavBase64: captureRes.wavBase64,
      mimeType: captureRes.mimeType,
      envelope: captureRes.envelope,
      baseCues: startCtx.baseCues,
    });
  } catch (err) {
    const errMsg = t('errAiSyncGeneric', [String(err && err.message ? err.message : err)], 'AI Sync error: $1');
    await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  } finally {
    aiSyncInFlight = false;
    await closeOffscreenDocument();
    if (acquiredLock) {
      await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'idle' }).catch(() => {});
    }
  }
}

// ============ Runtime Message Router ============

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (message.type === 'DLP_OPEN_SIDE_PANEL' || message.type === 'DLP_TOGGLE_SIDE_PANEL') {
    const tabId = sender && sender.tab ? sender.tab.id : undefined;
    const tabUrl = sender && sender.tab ? sender.tab.url : undefined;
    const togglePromise = toggleSidePanelForTab(tabId, tabUrl);
    (async () => {
      try {
        const res = await togglePromise;
        safeSendResponse(sendResponse, res);
      } catch (err) {
        safeSendResponse(sendResponse, {
          ok: false,
          error: String(err && err.message ? err.message : err),
        });
      }
    })();
    return true;
  }

  if (message.type === 'DLP_TEST_GEMINI_API') {
    (async () => {
      try {
        const res = await testGeminiConnection({
          apiKey: message.apiKey,
          model: message.model,
        });
        safeSendResponse(sendResponse, res);
      } catch (err) {
        safeSendResponse(sendResponse, {
          ok: false,
          error: String(err && err.message ? err.message : err),
        });
      }
    })();
    return true;
  }

  if (message.type === 'DLP_RUN_AI_SYNC') {
    const tabId = typeof message.tabId === 'number'
      ? message.tabId
      : sender && sender.tab
        ? sender.tab.id
        : null;
    if (typeof tabId !== 'number') {
      safeSendResponse(sendResponse, { ok: false, error: t('errAiNoActiveDisneyTab', null, 'No active Disney+ tab found.') });
      return;
    }
    (async () => {
      try {
        const res = await runAiAutoSync(tabId, {
          silentOnAuthError: Boolean(message.silentOnAuthError),
        });
        safeSendResponse(sendResponse, res);
      } catch (err) {
        safeSendResponse(sendResponse, {
          ok: false,
          error: String(err && err.message ? err.message : err),
        });
      }
    })();
    return true;
  }

  if (message.type === 'DLP_OFFSCREEN_CAPTURE_STARTED' && typeof message.tabId === 'number') {
    const targetTabId = message.tabId;
    const chunkLeadSec = Number(message.chunkLeadSec) || 0;
    const tReq = Date.now();
    offscreenExactStartTimes.set(
      targetTabId,
      (async () => {
        try {
          const ctx = await chrome.tabs.sendMessage(targetTabId, { type: 'DLP_GET_AI_CONTEXT' });
          if (!ctx || !ctx.ok || !Number.isFinite(ctx.currentTime)) return null;
          const halfRttSec = Math.min(0.1, (Date.now() - tReq) / 2000);
          return Math.max(0, ctx.currentTime - chunkLeadSec - halfRttSec);
        } catch {
          return null;
        }
      })()
    );
    return;
  }

  if (message.type === 'DLP_ANALYZE_AI_SYNC_CLIP') {
    const tabId = message.tabId;
    if (typeof tabId !== 'number') {
      safeSendResponse(sendResponse, { ok: false, error: t('errAiNoActiveDisneyTab', null, 'No active Disney+ tab found.') });
      return;
    }
    if (aiSyncInFlight) {
      safeSendResponse(sendResponse, { ok: false, error: t('errAiAlreadyRunning', null, 'AI Auto-Sync is already running.') });
      return;
    }
    aiSyncInFlight = true;
    (async () => {
      let acquiredLock = false;
      try {
        const { [AI_JOB_LOCK_KEY]: jobState = 'idle' } = await chrome.storage.session.get(AI_JOB_LOCK_KEY);
        if (jobState === 'analyzing') {
          safeSendResponse(sendResponse, { ok: false, error: t('errAiAlreadyRunning', null, 'AI Auto-Sync is already running.') });
          return;
        }
        acquiredLock = true;
        const res = await analyzeCapturedClipAndApply(message);
        safeSendResponse(sendResponse, res);
      } catch (err) {
        const errMsg = t('errAiSyncGeneric', [String(err && err.message ? err.message : err)], 'AI Sync error: $1');
        await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
        safeSendResponse(sendResponse, { ok: false, error: errMsg });
      } finally {
        aiSyncInFlight = false;
        if (acquiredLock) {
          await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'idle' }).catch(() => {});
        }
      }
    })();
    return true;
  }

  if (message.type === 'DLP_CHUNK_ABORT_ALL') {
    const tabId = sender && sender.tab ? sender.tab.id : message.tabId;
    if (typeof tabId === 'number') {
      abortChunkControllersForTab(tabId);
    }
    safeSendResponse(sendResponse, { ok: true });
    return;
  }

  if (message.type === 'DLP_CHUNK_ANALYZE_BATCH') {
    const tabId = sender && sender.tab ? sender.tab.id : message.tabId;
    const cues = Array.isArray(message.cues) ? message.cues : [];
    const controller = new AbortController();

    if (typeof tabId === 'number') {
      let set = chunkAbortControllers.get(tabId);
      if (!set) {
        set = new Set();
        chunkAbortControllers.set(tabId, set);
      }
      set.add(controller);
    }

    (async () => {
      try {
        const settings = await readSettings();
        const chunkCfg = settings.chunkApi || {};
        const apiKey = String(chunkCfg.apiKey || '').trim();
        const model = String(chunkCfg.model || 'gemini-3.5-flash-lite');

        if (!apiKey) {
          safeSendResponse(sendResponse, {
            ok: false,
            noApiKey: true,
            error: t('errChunkKeyUnset', null, 'Chunk API key is not configured.'),
          });
          return;
        }

        const res = await analyzeChunkBatch({
          apiKey,
          model,
          cues,
          signal: controller.signal,
        });
        safeSendResponse(sendResponse, res);
      } catch (err) {
        safeSendResponse(sendResponse, {
          ok: false,
          error: t(
            'errChunkBatchGeneric',
            [String(err && err.message ? err.message : err)],
            'Chunk batch error: $1'
          ),
        });
      } finally {
        if (typeof tabId === 'number') {
          const set = chunkAbortControllers.get(tabId);
          if (set) {
            set.delete(controller);
            if (set.size === 0) chunkAbortControllers.delete(tabId);
          }
        }
      }
    })();
    return true;
  }

  if (message.type === 'DLP_CHUNK_LOOKUP_WORD') {
    const tabId = sender && sender.tab ? sender.tab.id : message.tabId;
    const controller = new AbortController();
    if (typeof tabId === 'number') {
      let set = chunkAbortControllers.get(tabId);
      if (!set) {
        set = new Set();
        chunkAbortControllers.set(tabId, set);
      }
      set.add(controller);
    }

    (async () => {
      try {
        const settings = await readSettings();
        const chunkCfg = settings.chunkApi || {};
        const apiKey = String(chunkCfg.apiKey || '').trim();
        const model = String(chunkCfg.model || 'gemini-3.5-flash-lite');
        if (!apiKey) {
          safeSendResponse(sendResponse, { ok: false, noApiKey: true });
          return;
        }
        const res = await lookupWordMeaning({
          apiKey,
          model,
          word: message.word,
          sentence: message.sentence || '',
          signal: controller.signal,
        });
        safeSendResponse(sendResponse, res);
      } catch (err) {
        safeSendResponse(sendResponse, {
          ok: false,
          error: String(err && err.message ? err.message : err),
        });
      } finally {
        if (typeof tabId === 'number') {
          const set = chunkAbortControllers.get(tabId);
          if (set) {
            set.delete(controller);
            if (set.size === 0) chunkAbortControllers.delete(tabId);
          }
        }
      }
    })();
    return true;
  }

  if (message.type === 'DLP_CHUNK_OPEN_SEARCH_TAB') {
    (async () => {
      try {
        const settings = await readSettings();
        const mode = message.searchTabMode || settings.chunkApi?.searchTabMode || 'reuse';
        const res = await openChunkSearchTab({
          url: message.url,
          searchTabMode: mode,
          sourceTab: sender && sender.tab ? sender.tab : null,
        });
        safeSendResponse(sendResponse, res);
      } catch (err) {
        safeSendResponse(sendResponse, {
          ok: false,
          error: String(err && err.message ? err.message : err),
        });
      }
    })();
    return true;
  }
});

function registerContextMenus() {
  // Serialize removeAll -> create so concurrent onInstalled + onStartup events never race on duplicate IDs,
  // and consume chrome.runtime.lastError inside callbacks to prevent Unchecked runtime.lastError logs.
  contextMenuRegisterChain = contextMenuRegisterChain.then(async () => {
    try {
      if (!chrome.contextMenus) return;
      await new Promise((resolve) => {
        chrome.contextMenus.removeAll(() => {
          void chrome.runtime.lastError;
          resolve();
        });
      });
      await new Promise((resolve) => {
        chrome.contextMenus.create(
          {
            id: CONTEXT_MENU_IMAGE_SEARCH,
            title: t('ctxSearchGoogleImages', null, "Search Google Images for '%s'"),
            contexts: ['selection'],
            documentUrlPatterns: [
              'https://*.disneyplus.com/*',
              chrome.runtime.getURL('src/sidepanel/*'),
            ],
          },
          () => {
            void chrome.runtime.lastError;
            resolve();
          }
        );
      });
    } catch (err) {
      console.error('[DLP:sw] Failed to register context menu:', err);
    }
  });
  return contextMenuRegisterChain;
}

if (chrome.contextMenus && chrome.contextMenus.onClicked) {
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== CONTEXT_MENU_IMAGE_SEARCH) return;
    const query = String(info.selectionText || '').trim();
    if (!query) return;

    const url = `https://www.google.com/search?udm=2&q=${encodeURIComponent(query)}`;
    try {
      // When right-clicking inside the Chrome Side Panel, Chrome passes `tab` as undefined (or index -1).
      // Resolve the active Disney+ tab in the last-focused window so the new tab opens right next to it!
      let sourceTab = tab && typeof tab.id === 'number' && typeof tab.index === 'number' && tab.index >= 0
        ? tab
        : null;
      if (!sourceTab) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (activeTab && typeof activeTab.id === 'number') {
          sourceTab = activeTab;
        }
      }

      const createProps = { url, active: true };
      if (sourceTab) {
        if (typeof sourceTab.windowId === 'number') {
          createProps.windowId = sourceTab.windowId;
        }
        if (typeof sourceTab.index === 'number' && sourceTab.index >= 0) {
          createProps.index = sourceTab.index + 1;
        }
        if (typeof sourceTab.id === 'number') {
          createProps.openerTabId = sourceTab.id;
        }
      }
      await chrome.tabs.create(createProps);
    } catch {
      try {
        await chrome.tabs.create({ url, active: true });
      } catch {
        // Ignore if browser window is unavailable
      }
    }
  });
}

async function initializeServiceWorker() {
  try {
    await configureSidePanelBehavior();
    await registerContextMenus();
    await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'idle' }).catch(() => {});
    const enabled = await readEnabledState();
    await syncActionBadge(enabled);
  } catch (err) {
    console.error('[DLP:sw] Failed to initialize service worker:', err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  initializeServiceWorker();
});

chrome.runtime.onStartup.addListener(() => {
  initializeServiceWorker();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
  const next = changes[STORAGE_KEY].newValue;
  const enabled = next && typeof next.enabled === 'boolean' ? next.enabled : true;
  syncActionBadge(enabled);
});
