// MV3 ephemeral service worker: manages Chrome Side Panel toggling,
// chrome://extensions/shortcuts commands, action badge sync, Gemini API testing,
// and state-locked tabCapture + Offscreen AI Auto-Sync orchestration.

import { computeAiSyncOffsets, selectCandidateCues } from '../core/ai-sync.js';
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

async function openChunkSearchTab({ url, searchTabMode = 'reuse', sourceTab = null }) {
  const safeUrl = typeof url === 'string' && /^https:\/\/www\.google\.com\/search\?/i.test(url)
    ? url
    : '';
  if (!safeUrl) {
    return { ok: false, error: '유효하지 않은 검색 URL입니다.' };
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

  let created;
  try {
    created = await chrome.tabs.create(createProps);
  } catch {
    created = await chrome.tabs.create({ url: safeUrl, active: true });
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
      await chrome.action.setTitle({ title: 'Language Player for Disney+: ON (클릭하여 끄기)' });
    } else {
      await chrome.action.setBadgeText({ text: 'OFF' });
      await chrome.action.setBadgeBackgroundColor({ color: '#374151' });
      await chrome.action.setTitle({ title: 'Language Player for Disney+: OFF (클릭하여 켜기)' });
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
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (activeTab && typeof activeTab.id === 'number' && isDisneyUrl(activeTab.url)) {
          await toggleSidePanelForTab(activeTab.id, activeTab.url);
        }
      })();
    }
    return;
  }
  if (command === COMMAND_RUN_AI_SYNC) {
    (async () => {
      const targetTab =
        tab && typeof tab.id === 'number'
          ? tab
          : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
      if (targetTab && typeof targetTab.id === 'number' && isDisneyUrl(targetTab.url)) {
        await runAiAutoSync(targetTab.id);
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

function unregisterSidePanelPort(port) {
  for (const [tabId, set] of sidePanelPorts.entries()) {
    if (set.delete(port) && set.size === 0) {
      sidePanelPorts.delete(tabId);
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
    chrome.sidePanel.setOptions({ tabId, path: SIDEPANEL_PATH, enabled: true });
  } catch {
    // Ignore
  }
  const openPromise = chrome.sidePanel.open({ tabId });
  return (async () => {
    try {
      await openPromise;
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
    const errMsg = 'API 탭에서 Gemini API 키를 먼저 입력하고 저장해 주세요.';
    await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  }

  const contentElapsed = captureEndContentTime - captureStartContentTime;
  if (contentElapsed < durationSec * 0.5 || Math.abs(contentElapsed - durationSec) > 1.8) {
    const errMsg = '수집 중 일시정지 또는 탐색이 감지되었습니다. 재생 중에 다시 시도해 주세요.';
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
    const errMsg = '현재 구간 근처에 대사 자막이 없습니다. 대사가 나오는 구간에서 실행해 주세요.';
    await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  }

  await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'analyzing' });
  await notifyTabAiStatus(tabId, { status: 'analyzing', message: `${model} 정밀 분석 중…` });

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
    const errMsg = '오디오에서 일치하는 대사를 찾지 못했습니다. 대사가 뚜렷한 구간에서 다시 시도해 주세요.';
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
  const { [AI_JOB_LOCK_KEY]: jobState = 'idle' } = await chrome.storage.session.get(AI_JOB_LOCK_KEY);
  if (jobState === 'capturing' || jobState === 'analyzing') {
    return { ok: false, error: 'AI 자동 싱크가 이미 실행 중입니다.' };
  }

  const settings = await readSettings();
  const aiCfg = settings.aiSync || {};
  const apiKey = String(aiCfg.apiKey || '').trim();

  if (!apiKey) {
    const errMsg = 'API 탭에서 Gemini API 키를 먼저 입력하고 저장해 주세요.';
    if (!silentOnAuthError) await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  }

  await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'capturing' });

  try {
    const preCheck = await chrome.tabs.sendMessage(tabId, { type: 'DLP_GET_AI_CONTEXT' });
    if (!preCheck || !preCheck.ok) {
      const errMsg = 'Disney+ 재생 화면과 연결되지 않았습니다.';
      if (!silentOnAuthError) await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
    if (!preCheck.playbackActive || !preCheck.baseCues || preCheck.baseCues.length === 0) {
      const errMsg = '자막이 로드된 뒤 AI 자동 싱크를 실행해 주세요.';
      if (!silentOnAuthError) await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
    if (preCheck.paused) {
      const errMsg = '영상이 재생 중일 때 AI 자동 싱크를 실행할 수 있습니다.';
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
      const errMsg = `오디오 캡처 실패: ${rawErr}`;
      await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }

    await ensureOffscreenDocument();
    const durationSecLabel = (CAPTURE_DURATION_MS / 1000).toFixed(1);
    await notifyTabAiStatus(tabId, { status: 'capturing', message: `오디오 샘플 수집 중 (${durationSecLabel}초)…` });

    const startCtx = await chrome.tabs.sendMessage(tabId, { type: 'DLP_GET_AI_CONTEXT' });
    if (!startCtx || !startCtx.ok || startCtx.paused) {
      const errMsg = '영상이 재생 중일 때 AI 자동 싱크를 실행할 수 있습니다.';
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
      const errMsg = `오디오 녹음 실패: ${captureRes?.error || 'unknown'}`;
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
    const errMsg = `AI 싱크 오류: ${String(err && err.message ? err.message : err)}`;
    await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  } finally {
    await closeOffscreenDocument();
    await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'idle' });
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
      const res = await togglePromise;
      sendResponse(res);
    })();
    return true;
  }

  if (message.type === 'DLP_TEST_GEMINI_API') {
    (async () => {
      const res = await testGeminiConnection({
        apiKey: message.apiKey,
        model: message.model,
      });
      sendResponse(res);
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
      sendResponse({ ok: false, error: '활성 Disney+ 탭을 찾을 수 없습니다.' });
      return;
    }
    (async () => {
      const res = await runAiAutoSync(tabId, {
        silentOnAuthError: Boolean(message.silentOnAuthError),
      });
      sendResponse(res);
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
      sendResponse({ ok: false, error: '활성 Disney+ 탭을 찾을 수 없습니다.' });
      return;
    }
    (async () => {
      const { [AI_JOB_LOCK_KEY]: jobState = 'idle' } = await chrome.storage.session.get(AI_JOB_LOCK_KEY);
      if (jobState === 'analyzing') {
        sendResponse({ ok: false, error: 'AI 자동 싱크가 이미 분석 중입니다.' });
        return;
      }
      try {
        const res = await analyzeCapturedClipAndApply(message);
        sendResponse(res);
      } catch (err) {
        const errMsg = `AI 싱크 오류: ${String(err && err.message ? err.message : err)}`;
        await notifyTabAiStatus(tabId, { status: 'error', error: errMsg });
        sendResponse({ ok: false, error: errMsg });
      } finally {
        await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'idle' });
      }
    })();
    return true;
  }

  if (message.type === 'DLP_CHUNK_ABORT_ALL') {
    const tabId = sender && sender.tab ? sender.tab.id : message.tabId;
    if (typeof tabId === 'number') {
      abortChunkControllersForTab(tabId);
    }
    sendResponse({ ok: true });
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
          sendResponse({ ok: false, noApiKey: true, error: '청크 API 키가 미입력 상태입니다.' });
          return;
        }

        const res = await analyzeChunkBatch({
          apiKey,
          model,
          cues,
          signal: controller.signal,
        });
        sendResponse(res);
      } catch (err) {
        sendResponse({
          ok: false,
          error: `청크 배치 분석 오류: ${String(err && err.message ? err.message : err)}`,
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
    (async () => {
      try {
        const settings = await readSettings();
        const chunkCfg = settings.chunkApi || {};
        const apiKey = String(chunkCfg.apiKey || '').trim();
        const model = String(chunkCfg.model || 'gemini-3.5-flash-lite');
        if (!apiKey) {
          sendResponse({ ok: false, noApiKey: true });
          return;
        }
        const res = await lookupWordMeaning({
          apiKey,
          model,
          word: message.word,
          sentence: message.sentence || '',
        });
        sendResponse(res);
      } catch (err) {
        sendResponse({
          ok: false,
          error: String(err && err.message ? err.message : err),
        });
      }
    })();
    return true;
  }

  if (message.type === 'DLP_CHUNK_OPEN_SEARCH_TAB') {
    (async () => {
      const settings = await readSettings();
      const mode = message.searchTabMode || settings.chunkApi?.searchTabMode || 'reuse';
      const res = await openChunkSearchTab({
        url: message.url,
        searchTabMode: mode,
        sourceTab: sender && sender.tab ? sender.tab : null,
      });
      sendResponse(res);
    })();
    return true;
  }
});

async function registerContextMenus() {
  try {
    if (!chrome.contextMenus) return;
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: CONTEXT_MENU_IMAGE_SEARCH,
      title: "Google 이미지에서 '%s' 검색",
      contexts: ['selection'],
      documentUrlPatterns: [
        'https://*.disneyplus.com/*',
        chrome.runtime.getURL('src/sidepanel/*'),
      ],
    });
  } catch (err) {
    console.error('[DLP:sw] Failed to register context menu:', err);
  }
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
      await chrome.tabs.create({ url, active: true });
    }
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  await configureSidePanelBehavior();
  await registerContextMenus();
  await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'idle' });
  const enabled = await readEnabledState();
  await syncActionBadge(enabled);
});

chrome.runtime.onStartup.addListener(async () => {
  await configureSidePanelBehavior();
  await registerContextMenus();
  await chrome.storage.session.set({ [AI_JOB_LOCK_KEY]: 'idle' });
  const enabled = await readEnabledState();
  await syncActionBadge(enabled);
});

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
  const next = changes[STORAGE_KEY].newValue;
  const enabled = next && typeof next.enabled === 'boolean' ? next.enabled : true;
  await syncActionBadge(enabled);
});
