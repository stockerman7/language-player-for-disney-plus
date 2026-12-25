import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildChunkAnalysisPrompt,
  buildChunkHighlightsPayload,
  buildGoogleSearchUrl,
  buildWordLookupPrompt,
  computeChunkSourceStats,
  filterChunksBySettings,
  isEnglishSubtitleTrack,
  isNonDialogueCue,
  mapChunksToTokens,
  normalizeChunkCategory,
  parseChunkBatchResponse,
  parseWordLookupResponse,
  planSlidingWindowBatch,
  promoteWordLookupToCueChunks,
  reconcileShiftedChunkCache,
  removeChunkFromCueChunks,
  sanitizeChunkSurface,
  stripNonDialogueNoise,
  tokenizeSubtitleText,
} from '../src/core/chunk-engine.js';
import {
  buildFallbackChunkMap,
  extractFallbackChunksForText,
} from '../src/core/chunk-fallback-dict.js';
import { normalizeCues } from '../src/core/subtitles.js';
import {
  CHUNK_CACHE_SCHEMA_VERSION,
  CHUNK_CACHE_STORAGE_KEY,
  buildChunkCacheKey,
  clearEpisodeChunkCache,
  encodeCompactEpisodeEntry,
  loadEpisodeChunkCache,
  saveEpisodeChunkCache,
  trimChunkCacheStore,
} from '../src/storage/chunk-cache.js';
import {
  CHUNK_FILTER_PRESETS,
  CHUNK_MODELS,
  DEFAULT_CHUNK_API,
  DEFAULT_CHUNK_FILTER,
  SettingsStore,
  sanitizeSettings,
} from '../src/storage/settings.js';
import {
  SUBTITLE_REPLAY_STOP_TAIL_SEC,
  createBookmarkClipTracker,
  shouldCancelBookmarkClipOnSeek,
  stepBookmarkClipTracker,
} from '../src/storage/bookmarks.js';

test('buildWordLookupPrompt & parseWordLookupResponse handle Alt/Option single-word meanings', () => {
  const prompt = buildWordLookupPrompt('half-empty', "and they said the hotel's been half-empty all week.");
  assert.match(prompt, /half-empty/);
  assert.match(prompt, /hotel's been half-empty all week/);

  const parsed = parseWordLookupResponse(
    '```json\n{"baseForm":"half-empty","meaningEn":"only about half full of people or things"}\n```',
    'half-empty'
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.baseForm, 'half-empty');
  assert.equal(parsed.meaningEn, 'only about half full of people or things');

  assert.equal(parseWordLookupResponse('not json', 'test').ok, false);
});

test('sanitizeChunkSurface trims dangling trailing/leading determiners without touching valid idioms', () => {
  assert.equal(sanitizeChunkSurface('beats the', 'beat'), 'beats');
  assert.equal(sanitizeChunkSurface('the grenade', 'grenade'), 'grenade');
  assert.equal(sanitizeChunkSurface('on the house', 'on the house'), 'on the house');
  assert.equal(sanitizeChunkSurface('worth a shot', 'worth a shot'), 'worth a shot');
  assert.equal(sanitizeChunkSurface('a piece of cake', 'a piece of cake'), 'a piece of cake');

  // Verify mapChunksToTokens also auto-trims already-cached "beats the" -> highlights only "beats"
  const tokens = tokenizeSubtitleText('but it beats the dramatic stage bow.');
  const res = mapChunksToTokens(tokens, [
    { surface: 'beats the', baseForm: 'beat', meaningEn: 'to be better than something else', subChunks: [] },
  ]);
  assert.equal(res.matchedChunks.length, 1);
  assert.equal(
    res.matchedChunks[0].tokenIndices.map((i) => res.tokens[i].text).join(''),
    'beats'
  );
});

test('stripNonDialogueNoise & isNonDialogueCue filter bracketed stage cues and music', () => {
  assert.equal(stripNonDialogueNoise('[music]'), '');
  assert.equal(isNonDialogueCue('[sighs]'), true);
  assert.equal(isNonDialogueCue('(elevator dings)'), true);
  assert.equal(isNonDialogueCue('♪ ♪'), true);
  assert.equal(isNonDialogueCue('[Name]'), true);

  assert.equal(
    stripNonDialogueNoise('[sighs] I cannot put up with this.'),
    'I cannot put up with this.'
  );
  assert.equal(isNonDialogueCue('[sighs] I cannot put up with this.'), false);
});

test('tokenizeSubtitleText preserves contractions, hyphenated compounds, and marks noise', () => {
  const tokens = tokenizeSubtitleText("[sighs] I don't know this well-known guy.");
  const words = tokens.filter((t) => t.type === 'word').map((t) => t.text);
  const noises = tokens.filter((t) => t.type === 'noise').map((t) => t.text);

  assert.deepEqual(words, ['I', "don't", 'know', 'this', 'well-known', 'guy']);
  assert.deepEqual(noises, ['[sighs]']);
  assert.equal(
    tokens.map((t) => t.text).join(''),
    "[sighs] I don't know this well-known guy."
  );
});

test('mapChunksToTokens highlights full contiguous chunk, famous person, and separable phrasal verb', () => {
  const tokens = tokenizeSubtitleText("I can't put up with this anymore.");
  const { tokens: mapped, matchedChunks } = mapChunksToTokens(tokens, [
    {
      surface: 'put up with',
      baseForm: 'put up with',
      meaningEn: 'to tolerate something unpleasant',
      subChunks: ['put up with', 'put up'],
    },
  ]);

  assert.equal(matchedChunks.length, 1);
  assert.equal(matchedChunks[0].baseForm, 'put up with');
  assert.deepEqual(matchedChunks[0].subChunks, ['put up']);
  const highlightedText = matchedChunks[0].tokenIndices.map((idx) => mapped[idx].text).join('');
  assert.equal(highlightedText, 'put up with');

  // Famous person extracted as a single unified chunk
  const famTokens = tokenizeSubtitleText("He's no Albert Einstein.");
  const famRes = mapChunksToTokens(famTokens, [
    {
      surface: 'Albert Einstein',
      baseForm: 'Albert Einstein',
      meaningEn: 'German-born physicist famous for relativity',
      subChunks: [],
    },
  ]);
  assert.equal(famRes.matchedChunks.length, 1);
  assert.equal(
    famRes.matchedChunks[0].tokenIndices.map((i) => famRes.tokens[i].text).join(''),
    'Albert Einstein'
  );

  // Separable phrasal verb: "figure it out" matching "figure out"
  const sepTokens = tokenizeSubtitleText('We will figure it out soon.');
  const sepRes = mapChunksToTokens(sepTokens, [
    {
      surface: 'figure out',
      baseForm: 'figure out',
      meaningEn: 'to understand or solve',
      subChunks: ['figure'],
    },
  ]);
  assert.equal(sepRes.matchedChunks.length, 1);
  const sepWords = sepRes.matchedChunks[0].tokenIndices.map((i) => sepRes.tokens[i].text);
  assert.deepEqual(sepWords, ['figure', 'out']);
});

test('planSlidingWindowBatch fetches only ~60 cues around playback and refills quietly near window edge', () => {
  const cues = [];
  for (let i = 0; i < 300; i++) {
    cues.push({
      id: `c${i}`,
      text: i % 10 === 0 ? '[music]' : `Line ${i} we need to figure out this plan.`,
    });
  }

  // 1) Cold start at index 20 -> urgent priority batch (±5) + 1 window batch (+55), NEVER touches cues 76..299!
  const cold = planSlidingWindowBatch(cues, 20, {
    backCues: 5,
    aheadCues: 55,
    priorityRadius: 5,
    refillAheadCues: 20,
    maxBatchSize: 60,
    cachedCueIds: new Set(),
  });
  assert.equal(cold.needsFetch, true);
  assert.ok(cold.priorityBatch.length > 0 && cold.priorityBatch.length <= 11);
  assert.ok(cold.windowBatch.length > 0 && cold.windowBatch.length <= 60);
  // Ensure far-ahead cues beyond window (e.g. c100) are NOT fetched
  const allColdIds = [...cold.priorityBatch, ...cold.windowBatch].map((c) => c.id);
  assert.ok(!allColdIds.includes('c100'));

  // 2) Once window 15..75 is cached, playback at index 30 needs ZERO fetches!
  const cached = new Set(allColdIds);
  const midWindow = planSlidingWindowBatch(cues, 30, {
    backCues: 5,
    aheadCues: 55,
    priorityRadius: 5,
    refillAheadCues: 20,
    maxBatchSize: 60,
    cachedCueIds: cached,
  });
  assert.equal(midWindow.needsFetch, false);
  assert.equal(midWindow.totalPending, 0);

  // 3) When playback approaches index 60 (within 20 cues of uncached c76), triggers quiet background refill (priorityBatch = [])
  const refill = planSlidingWindowBatch(cues, 60, {
    backCues: 5,
    aheadCues: 55,
    priorityRadius: 5,
    refillAheadCues: 20,
    maxBatchSize: 60,
    cachedCueIds: cached,
  });
  assert.equal(refill.needsFetch, true);
  assert.equal(refill.priorityBatch.length, 0);
  assert.ok(refill.windowBatch.length > 0);
  assert.equal(refill.windowBatch[0].id, 'c76');
});

test('parseChunkBatchResponse validates JSON, strips fences, caps subChunks, and defaults omitted cues to empty', () => {
  const batchCues = [
    { id: 'c1', text: 'He gave up on the race.' },
    { id: 'c2', text: 'Hello there.' },
  ];
  const prompt = buildChunkAnalysisPrompt(batchCues);
  assert.match(prompt, /c1: He gave up on the race\./);
  assert.match(prompt, /OMIT cues completely/);

  const raw =
    '```json\n' +
    JSON.stringify({
      items: [
        {
          cueId: 'c1',
          chunks: [
            {
              surface: 'gave up',
              baseForm: 'give up',
              meaningEn: 'to stop trying',
              subChunks: ['give up', 'give', 'quit', 'extra'],
            },
          ],
        },
        {
          cueId: 'unknown',
          chunks: [{ surface: 'foo', baseForm: 'foo', meaningEn: 'bar', subChunks: [] }],
        },
      ],
    }) +
    '\n```';

  const parsed = parseChunkBatchResponse(raw, batchCues);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.chunksByCueId.c1.chunks.length, 1);
  assert.deepEqual(parsed.chunksByCueId.c1.chunks[0].subChunks, ['give', 'quit']);
  assert.deepEqual(parsed.chunksByCueId.c2.chunks, []);
  assert.equal(parsed.chunksByCueId.unknown, undefined);
});

test('local fallback dictionary matches inflected phrasal verbs and idioms without overlap', () => {
  const chunks = extractFallbackChunksForText(
    "She's been putting up with it, and out of nowhere he figured out why."
  );
  const bases = chunks.map((c) => c.baseForm);
  assert.ok(bases.includes('put up with'));
  assert.ok(bases.includes('out of nowhere'));
  assert.ok(bases.includes('figure out'));

  const fbMap = buildFallbackChunkMap([
    { id: 'c1', text: 'They have a bad habit of leaving.' },
  ]);
  assert.equal(fbMap.c1.source, 'fallback');
  assert.equal(fbMap.c1.chunks[0].baseForm, 'have a bad habit of');
});

test('chunk cache uses compact format, model-agnostic key, 7.5MB byte-budget LRU, and single-episode clear', async () => {
  const key = buildChunkCacheKey('/ko-kr/play/abc-123-def', 'en|English|');
  assert.equal(key, `v${CHUNK_CACHE_SCHEMA_VERSION}|abc-123-def|en|English|`);
  // Passing a 3rd model arg produces the exact same model-agnostic key
  assert.equal(buildChunkCacheKey('/ko-kr/play/abc-123-def', 'en|English|', 'gemini-3.6-flash'), key);

  const k2 = `v${CHUNK_CACHE_SCHEMA_VERSION}|ep2|en`;
  const k3 = `v${CHUNK_CACHE_SCHEMA_VERSION}|ep3|en`;
  const trimmedByCount = trimChunkCacheStore(
    {
      [key]: { updatedAt: 300, c: { c1: [['put down', '', 'stop']] } },
      [k2]: { updatedAt: 100, e: ['x1'] },
      [k3]: { updatedAt: 200, e: ['y1'] },
      'v1|legacy|en|gemini': { updatedAt: 999, cues: {} },
    },
    2
  );
  assert.deepEqual(Object.keys(trimmedByCount), [key, k3]);

  // Byte-budget LRU keeps newest entry and drops older entries exceeding maxBytes
  const bigCues = {};
  for (let i = 0; i < 40; i++) {
    bigCues[`c${i}`] = { chunks: [{ surface: `phrase ${i}`, baseForm: `base ${i}`, meaningEn: 'a reasonably long english definition text' }] };
  }
  const compactEp = encodeCompactEpisodeEntry(bigCues, 500);
  const compactEpOld = encodeCompactEpisodeEntry(bigCues, 100);
  const singleBytes = JSON.stringify(compactEp).length;
  const trimmedByBytes = trimChunkCacheStore(
    {
      [key]: compactEp,
      [k2]: compactEpOld,
    },
    { maxEntries: 200, maxBytes: singleBytes + 120 }
  );
  assert.deepEqual(Object.keys(trimmedByBytes), [key]);

  // Verify legacy URL-hashed & model-scoped entries load seamlessly, save in compact format, preserve user source,
  // and clearEpisodeChunkCache removes ONLY the targeted episode
  const canonicalEnKey = buildChunkCacheKey('/ko-kr/play/abc-123-def', 'en');
  const legacyUrlHashKey = `v${CHUNK_CACHE_SCHEMA_VERSION}|abc-123-def|9f8e7d6c|gemini-3.5-flash-lite`;
  const otherEpKey = buildChunkCacheKey('/ko-kr/play/other-ep-999', 'en');
  const store = {
    [CHUNK_CACHE_STORAGE_KEY]: {
      [legacyUrlHashKey]: {
        updatedAt: 100,
        cues: {
          c1: { chunks: [{ surface: 'show business', baseForm: 'show business', meaningEn: 'entertainment industry' }] },
        },
      },
      [otherEpKey]: {
        updatedAt: 50,
        e: ['z1'],
      },
    },
  };
  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      local: {
        async get(k) {
          return { [k]: store[k] };
        },
        async set(patch) {
          Object.assign(store, patch);
        },
      },
    },
  };
  try {
    const loaded = await loadEpisodeChunkCache('/ko-kr/play/abc-123-def', 'en');
    assert.equal(loaded.size, 1);
    assert.equal(loaded.get('c1').chunks[0].surface, 'show business');

    loaded.set('c2', {
      source: 'ai',
      chunks: [{ surface: 'nerves of my own', baseForm: "nerves of one's own", meaningEn: 'anxiety', source: 'user' }],
    });
    loaded.set('c3', { source: 'ai', chunks: [] });
    await saveEpisodeChunkCache('/ko-kr/play/abc-123-def', 'en', loaded);

    const savedStore = store[CHUNK_CACHE_STORAGE_KEY];
    assert.equal(Object.hasOwn(savedStore, legacyUrlHashKey), false, 'Legacy URL-hashed key should be consolidated');
    assert.ok(savedStore[canonicalEnKey]?.c?.c1, 'Chunked cues stored in compact .c map');
    assert.deepEqual(savedStore[canonicalEnKey]?.e, ['c3'], 'Empty analyzed cues stored in compact .e array');

    // Round-trip decode restores user source and identical baseForm
    const reloaded = await loadEpisodeChunkCache('/ko-kr/play/abc-123-def', 'en');
    assert.equal(reloaded.size, 3);
    assert.equal(reloaded.get('c1').chunks[0].baseForm, 'show business');
    assert.equal(reloaded.get('c2').chunks[0].source, 'user');
    assert.deepEqual(reloaded.get('c3').chunks, []);

    // Clear ONLY abc-123-def; other-ep-999 stays intact
    await clearEpisodeChunkCache('/ko-kr/play/abc-123-def', 'en');
    assert.equal(Object.hasOwn(store[CHUNK_CACHE_STORAGE_KEY], canonicalEnKey), false);
    assert.equal(Object.hasOwn(store[CHUNK_CACHE_STORAGE_KEY], otherEpKey), true);
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('buildGoogleSearchUrl produces forced-English means and image URLs', () => {
  assert.equal(
    buildGoogleSearchUrl('put up with', 'means'),
    'https://www.google.com/search?q=put%20up%20with%20means&hl=en&gl=us&lr=lang_en'
  );
  assert.equal(
    buildGoogleSearchUrl('put up with', 'image'),
    'https://www.google.com/search?udm=2&q=put%20up%20with&hl=en&gl=us'
  );
  assert.equal(buildGoogleSearchUrl('   ', 'means'), '');
});

test('settings sanitizer keeps aiSync and chunkApi strictly independent', () => {
  const clean = sanitizeSettings({
    chunkEnabled: true,
    aiSync: { apiKey: 'AI_KEY', model: 'gemini-3.6-flash' },
    chunkApi: {
      apiKey: 'CHUNK_KEY',
      model: 'gemini-3.6-flash',
      autoPreprocess: false,
      promptOnCachedEpisode: false,
      searchTabMode: 'new',
    },
  });

  assert.equal(clean.chunkEnabled, true);
  assert.equal(clean.aiSync.apiKey, 'AI_KEY');
  assert.equal(clean.chunkApi.apiKey, 'CHUNK_KEY');
  assert.equal(clean.chunkApi.model, 'gemini-3.6-flash');
  assert.equal(clean.chunkApi.autoPreprocess, false);
  assert.equal(clean.chunkApi.promptOnCachedEpisode, false);
  assert.equal(clean.chunkApi.searchTabMode, 'new');

  // Deprecated gemini-2.5-flash-lite and unknown models fall back cleanly to default model
  const fallback = sanitizeSettings({
    chunkApi: { model: 'gemini-2.5-flash-lite', searchTabMode: 'invalid' },
  });
  assert.equal(fallback.chunkApi.model, DEFAULT_CHUNK_API.model);
  assert.equal(fallback.chunkApi.promptOnCachedEpisode, true);
  assert.equal(fallback.chunkApi.searchTabMode, 'reuse');
  assert.equal(CHUNK_MODELS[0].id, 'gemini-3.5-flash-lite');
  assert.equal(CHUNK_MODELS.some((m) => m.id === 'gemini-2.5-flash-lite'), false);
});

test('isEnglishSubtitleTrack blocks non-English primary tracks from calling English chunk API', () => {
  assert.equal(isEnglishSubtitleTrack({ language: 'en' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: 'en-US' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: 'en-CC' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: 'ko' }), false);
  assert.equal(isEnglishSubtitleTrack({ language: 'ja' }), false);
  assert.equal(isEnglishSubtitleTrack({ language: 'es-419' }), false);
  assert.equal(isEnglishSubtitleTrack({ language: '', label: 'English [CC]' }), true);
  assert.equal(isEnglishSubtitleTrack({ language: '', label: '한국어' }), false);
  assert.equal(
    isEnglishSubtitleTrack(null, [{ text: '안녕하세요, 반갑습니다.' }]),
    false
  );
  assert.equal(
    isEnglishSubtitleTrack(null, [{ text: 'We should figure this out.' }]),
    true
  );
});

test('subtitle click 1-shot replay tracker stops at cue.end - 0.025s and cancels on user seek', () => {
  const tracker = createBookmarkClipTracker(
    { id: 'cue-42', start: 10.0, end: 12.5 },
    1,
    1000,
    { stopTailSec: SUBTITLE_REPLAY_STOP_TAIL_SEC, isSubtitleReplay: true }
  );
  assert.ok(tracker);
  assert.equal(tracker.isSubtitleReplay, true);
  assert.equal(tracker.stopAt, 12.475);

  tracker.armed = true;
  tracker.armedAt = 1050;

  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 10.05, paused: false, seeking: false, nowMs: 1100 }),
    'wait'
  );
  assert.equal(tracker.enteredClip, true);

  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 12.45, paused: false, seeking: false, nowMs: 3500 }),
    'wait'
  );

  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 12.48, paused: false, seeking: false, nowMs: 3530 }),
    'pause'
  );

  assert.equal(
    shouldCancelBookmarkClipOnSeek(tracker, { owner: 'user', targetTime: 11.0 }),
    true
  );
});

test('SubtitlesTab notice stack renders sequentially and dismisses last remaining notice cleanly', async () => {
  const makeEl = (tag) => {
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      children: [],
      style: {},
      dataset: {},
      _text: '',
      get textContent() {
        return this._text;
      },
      set textContent(v) {
        this._text = String(v ?? '');
        if (this._text === '') this.children = [];
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
        contains: (c) => classes.has(c),
      },
      setAttribute() {},
      appendChild(child) {
        if (child && child._isFrag) {
          this.children.push(...child.children);
        } else if (child) {
          this.children.push(child);
        }
        return child;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      addEventListener(ev, fn) {
        listeners.set(ev, fn);
      },
      click() {
        const fn = listeners.get('click');
        if (fn) fn({ preventDefault() {}, stopPropagation() {} });
      },
    };
    return el;
  };

  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: (t) => ({ textContent: String(t) }),
    createDocumentFragment: () => ({
      _isFrag: true,
      children: [],
      appendChild(c) {
        this.children.push(c);
      },
    }),
  };

  try {
    const { SubtitlesTab } = await import('../src/ui/tab-subtitles.js');
    const tab = new SubtitlesTab({});

    // Toolbar right controls keep dynamic AI Sync button on the left and pin [Aa slider] next to [Search] & [Star]
    const toolbar = tab.el.children.find((c) => c.className === 'dlp-sub-toolbar');
    const topRow = toolbar.children[0];
    const rightControls = topRow.children.find((c) => c.className === 'dlp-sub-toolbar-right');
    assert.deepEqual(rightControls.children, [
      tab._aiDeltaBtn,
      tab._sizeWrap,
      tab._findToggleBtn,
      tab._starFilterBtn,
    ]);

    const baseArgs = {
      adapterState: {
        generation: 1,
        manualSyncOffset: 0,
        aiSync: { enabled: false, status: 'idle', error: '' },
        primary: { track: null, status: 'ready', cues: [] },
        secondary: { track: null, status: 'idle', cues: [] },
      },
      settings: { chunkEnabled: true, showSecondaryInList: false, aiSync: { enabled: false } },
      chunkProgress: {
        status: 'done',
        done: 50,
        total: 50,
        runId: 1,
        notice: {
          id: 'chunk-fb-1',
          level: 'warn',
          message: '청크 일부 구간 API 지연 · 로컬 사전 보완 적용',
        },
      },
    };

    tab.sync(baseArgs);
    assert.equal(tab._noticeStackEl.classList.contains('is-visible'), true);
    assert.equal(tab._noticeStackEl.children.length, 1);

    const dismissBtn = tab._noticeStackEl.children[0].children[1].children.at(-1);
    dismissBtn.click();

    assert.equal(tab._noticeStackEl.classList.contains('is-visible'), false);
    assert.equal(tab._noticeStackEl.children.length, 0);

    tab.sync(baseArgs);
    assert.equal(tab._noticeStackEl.classList.contains('is-visible'), false);
    assert.equal(tab._noticeStackEl.children.length, 0);

    tab.sync({
      ...baseArgs,
      adapterState: {
        ...baseArgs.adapterState,
        manualSyncOffset: 0.25,
        aiSync: { enabled: true, status: 'error', error: 'AI 테스트 오류' },
      },
      settings: { ...baseArgs.settings, aiSync: { enabled: true } },
    });
    assert.equal(tab._noticeStackEl.classList.contains('is-visible'), true);
    assert.equal(tab._noticeStackEl.children.length, 2);

    tab._noticeStackEl.children[0].children[1].children.at(-1).click();
    assert.equal(tab._noticeStackEl.children.length, 1);
    tab._noticeStackEl.children[0].children[1].children.at(-1).click();
    assert.equal(tab._noticeStackEl.children.length, 0);
    assert.equal(tab._noticeStackEl.classList.contains('is-visible'), false);

    // Transient chunk notice with autoDismissMs disappears automatically after duration
    tab.sync({
      ...baseArgs,
      chunkProgress: {
        status: 'done',
        done: 50,
        total: 50,
        runId: 2,
        notice: {
          id: 'chunk-fb-auto-2',
          level: 'warn',
          message: '청크 일부 구간 API 지연 · 로컬 사전 보완 적용',
          transient: true,
          autoDismissMs: 30,
        },
      },
    });
    assert.equal(tab._noticeStackEl.classList.contains('is-visible'), true);
    assert.equal(tab._noticeStackEl.children.length, 1);

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(tab._noticeStackEl.classList.contains('is-visible'), false);
    assert.equal(tab._noticeStackEl.children.length, 0);

    // Secondary list display option renders inside notice stack below toolbar divider until dismissed via ×
    let toggledSecondaryTo = null;
    const tabWithSec = new SubtitlesTab({
      onToggleSecondaryInList: (next) => {
        toggledSecondaryTo = next;
      },
    });
    const secArgs = {
      ...baseArgs,
      chunkProgress: { status: 'idle', done: 0, total: 0, runId: 0, notice: null },
      adapterState: {
        ...baseArgs.adapterState,
        secondary: {
          track: { id: 'ko-1', language: 'ko', label: '한국어' },
          status: 'ready',
          cues: [{ id: 's1', start: 1, end: 2, text: '안녕' }],
        },
      },
      settings: { ...baseArgs.settings, showSecondaryInList: true },
    };

    tabWithSec.sync(secArgs);
    assert.equal(tabWithSec._noticeStackEl.classList.contains('is-visible'), true);
    assert.equal(tabWithSec._noticeStackEl.children.length, 1);

    const secRight = tabWithSec._noticeStackEl.children[0].children[1];
    const toggleBtn = secRight.children[0];
    const secDismissBtn = secRight.children[1];
    assert.equal(toggleBtn.className, 'dlp-mini-toggle is-on');

    toggleBtn.click();
    assert.equal(toggledSecondaryTo, false);

    // Updating showSecondaryInList keeps the bar open and updates button state
    tabWithSec.sync({ ...secArgs, settings: { ...secArgs.settings, showSecondaryInList: false } });
    assert.equal(tabWithSec._noticeStackEl.children.length, 1);
    assert.equal(tabWithSec._noticeStackEl.children[0].children[1].children[0].className, 'dlp-mini-toggle');

    // Clicking × hides it until secondary track is turned off & back on
    secDismissBtn.click();
    assert.equal(tabWithSec._noticeStackEl.classList.contains('is-visible'), false);
    assert.equal(tabWithSec._noticeStackEl.children.length, 0);

    // Turning secondary off then back on re-shows the bar cleanly
    tabWithSec.sync({
      ...secArgs,
      adapterState: { ...secArgs.adapterState, secondary: { track: null, status: 'idle', cues: [] } },
    });
    tabWithSec.sync(secArgs);
    assert.equal(tabWithSec._noticeStackEl.classList.contains('is-visible'), true);
    assert.equal(tabWithSec._noticeStackEl.children.length, 1);
  } finally {
    globalThis.document = prevDocument;
  }
});

test('promoteWordLookupToCueChunks promotes standalone & multi-word lookups without breaking existing chunks', () => {
  // 1) Multi-word proper noun matched via baseForm ("Charleston Chew" -> underlines "Charleston chew")
  const multi = promoteWordLookupToCueChunks('in the lobby... A Charleston chew.', [], {
    word: 'Charleston',
    baseForm: 'Charleston Chew',
    meaningEn: 'A popular chocolate-coated nougat candy bar.',
  });
  assert.equal(multi.promoted, true);
  assert.equal(multi.chunk.surface, 'Charleston chew');
  assert.equal(multi.chunk.baseForm, 'Charleston Chew');
  assert.equal(multi.chunk.source, 'user');

  // Duplicate lookup does not re-add
  const dup = promoteWordLookupToCueChunks('in the lobby... A Charleston chew.', multi.chunks, {
    word: 'Charleston',
    baseForm: 'Charleston Chew',
    meaningEn: 'A popular chocolate-coated nougat candy bar.',
  });
  assert.equal(dup.promoted, false);
  assert.equal(dup.chunks.length, 1);

  // 2) Single hyphenated or inflected word falls back to hovered word surface
  const single = promoteWordLookupToCueChunks("the hotel's been half-empty all week.", [], {
    word: 'half-empty',
    baseForm: 'half-empty',
    meaningEn: 'partially empty; about half full',
  });
  assert.equal(single.promoted, true);
  assert.equal(single.chunk.surface, 'half-empty');

  const inflected = promoteWordLookupToCueChunks('She kept squinting at the map.', [], {
    word: 'squinting',
    baseForm: 'squint',
    meaningEn: 'look with eyes partly closed',
  });
  assert.equal(inflected.promoted, true);
  assert.equal(inflected.chunk.surface, 'squinting');
  assert.equal(inflected.chunk.baseForm, 'squint');

  // 3) Word inside an existing chunk ("bathtub" inside "turn that bathtub into") is NOT overwritten
  const existing = [
    {
      surface: 'turn that bathtub into',
      baseForm: 'turn into',
      meaningEn: 'transform or change into something else',
      subChunks: [],
      source: 'ai',
    },
  ];
  const inside = promoteWordLookupToCueChunks('turn that bathtub into a swim-up bar.', existing, {
    word: 'bathtub',
    baseForm: 'bathtub',
    meaningEn: 'a large tub filled with water for bathing',
  });
  assert.equal(inside.promoted, false);
  assert.equal(inside.chunks.length, 1);
  assert.equal(inside.chunks[0].surface, 'turn that bathtub into');
});

test('removeChunkFromCueChunks removes only the targeted chunk cleanly for Shift + Hover', () => {
  const list = [
    { surface: 'Turn your back on', baseForm: 'turn your back on', meaningEn: 'reject or abandon', source: 'ai' },
    { surface: 'spare me', baseForm: 'spare me', meaningEn: 'do not make me listen to that', source: 'ai' },
  ];

  const r1 = removeChunkFromCueChunks(list, { surface: 'Turn your back on', baseForm: 'turn your back on' });
  assert.equal(r1.removed, true);
  assert.equal(r1.chunks.length, 1);
  assert.equal(r1.chunks[0].surface, 'spare me');

  const r2 = removeChunkFromCueChunks(r1.chunks, { surface: 'not present' });
  assert.equal(r2.removed, false);
  assert.equal(r2.chunks.length, 1);

  const r3 = removeChunkFromCueChunks(r1.chunks, { surface: 'spare me' });
  assert.equal(r3.removed, true);
  assert.equal(r3.chunks.length, 0);
});

test('computeChunkSourceStats & buildChunkHighlightsPayload compute AI/Local ratio and compact highlight map', () => {
  const cues = [
    { id: 'c1', text: 'I put my foot down.' },
    { id: 'c2', text: 'Yeah.' },
    { id: 'c3', text: 'We ran out of time.' },
    { id: 'c4', text: 'Not analyzed yet.' },
  ];
  const cache = new Map([
    [
      'c1',
      {
        source: 'ai',
        chunks: [
          {
            surface: 'put my foot down',
            baseForm: "put one's foot down",
            meaningEn: 'firmly stop something',
            subChunks: ['put down'],
          },
        ],
      },
    ],
    ['c2', { source: 'ai', chunks: [] }],
    [
      'c3',
      {
        source: 'fallback',
        chunks: [{ surface: 'ran out of', baseForm: 'run out of', meaningEn: 'have none left' }],
      },
    ],
  ]);

  const stats = computeChunkSourceStats(cues, cache);
  assert.deepEqual(stats, {
    aiCount: 2,
    localCount: 1,
    analyzedCount: 3,
    totalCues: 4,
    aiPct: 67,
    localPct: 33,
  });

  const highlights = buildChunkHighlightsPayload(cues, cache);
  assert.deepEqual(highlights, {
    c1: [{ surface: 'put my foot down', baseForm: "put one's foot down" }],
    c3: [{ surface: 'ran out of', baseForm: 'run out of' }],
  });

  // Empty cache returns 0/0 cleanly
  const emptyStats = computeChunkSourceStats(cues, new Map());
  assert.equal(emptyStats.analyzedCount, 0);
  assert.equal(emptyStats.aiPct, 0);
  assert.equal(emptyStats.localPct, 0);
});

test('SubtitlesTab renders display-only chunk underlines incrementally and clears them when Chunk Mode turns OFF', async () => {
  const makeEl = (tag) => {
    const classes = new Set();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      _className: '',
      get className() {
        return [...classes].join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      children: [],
      style: {},
      dataset: {},
      scrollTop: 0,
      _text: '',
      get textContent() {
        if (this.children.length > 0) {
          return this.children.map((c) => c.textContent).join('');
        }
        return this._text;
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
        contains: (c) => classes.has(c),
      },
      setAttribute() {},
      appendChild(child) {
        if (child && child._isFrag) {
          this.children.push(...child.children);
        } else if (child) {
          this.children.push(child);
        }
        return child;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      addEventListener() {},
    };
    return el;
  };

  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    createDocumentFragment: () => ({
      _isFrag: true,
      children: [],
      appendChild(c) {
        this.children.push(c);
        return c;
      },
    }),
  };

  try {
    const { SubtitlesTab } = await import('../src/ui/tab-subtitles.js');
    const tab = new SubtitlesTab({
      onSeekCue() {},
      onPlayBookmarkClip() {},
      onSyncCue() {},
      onResetSync() {},
      onRunAiSync() {},
      onToggleSecondaryInList() {},
      onToggleStar() {},
      onClearAllStars() {},
      onToggleBookmarkFilter() {},
    });

    const adapterState = {
      generation: 1,
      manualSyncOffset: 0,
      aiSync: { enabled: false, active: false, status: 'idle' },
      primary: {
        track: { id: 'en', label: 'English', language: 'en' },
        status: 'ready',
        alignmentSource: 'native',
        cues: [
          { id: 'c1', start: 1, end: 3, text: 'I will put my foot down.' },
          { id: 'c2', start: 4, end: 6, text: 'Just wait a second.' },
        ],
      },
      secondary: { track: null, cues: [] },
    };

    // 1) Initial render with Chunk Mode ON and 1 chunked cue
    tab.sync({
      adapterState,
      settings: { chunkEnabled: true, showSecondaryInList: false, aiSync: { enabled: false } },
      chunkHighlights: {
        c1: [{ surface: 'put my foot down', baseForm: "put one's foot down" }],
      },
      chunkRevision: 1,
    });

    const row1Primary = tab._rowTexts[0].primaryEl;
    assert.equal(row1Primary.textContent, 'I will put my foot down.');
    const chunkSpans1 = row1Primary.children.filter((n) => n.tagName === 'SPAN' && n.classList.contains('dlp-cue-chunk'));
    assert.equal(chunkSpans1.length, 1);
    assert.equal(chunkSpans1[0].textContent, 'put my foot down');

    // 2) Incremental update via chunkRevision adds chunk on cue 2 without rebuilding row elements
    const origRow1El = tab._rowEls[0];
    tab.sync({
      adapterState,
      settings: { chunkEnabled: true, showSecondaryInList: false, aiSync: { enabled: false } },
      chunkHighlights: {
        c1: [{ surface: 'put my foot down', baseForm: "put one's foot down" }],
        c2: [{ surface: 'wait a second', baseForm: 'wait a second' }],
      },
      chunkRevision: 2,
    });
    assert.equal(tab._rowEls[0], origRow1El, 'Incremental chunk update must not rebuild cue rows');
    const chunkSpans2 = tab._rowTexts[1].primaryEl.children.filter(
      (n) => n.tagName === 'SPAN' && n.classList.contains('dlp-cue-chunk')
    );
    assert.equal(chunkSpans2.length, 1);
    assert.equal(chunkSpans2[0].textContent, 'wait a second');

    // 3) Turning Chunk Mode OFF strips underlines cleanly
    tab.sync({
      adapterState,
      settings: { chunkEnabled: false, showSecondaryInList: false, aiSync: { enabled: false } },
      chunkHighlights: {
        c1: [{ surface: 'put my foot down', baseForm: "put one's foot down" }],
      },
      chunkRevision: 2,
    });
    assert.equal(tab._rowTexts[0].primaryEl.children.length, 0);
    assert.equal(tab._rowTexts[0].primaryEl.textContent, 'I will put my foot down.');
  } finally {
    globalThis.document = prevDocument;
  }
});

test('chunkFilter defaults to immersion preset and resolves presets <-> custom accurately', async () => {
  const fresh = sanitizeSettings({});
  assert.equal(fresh.chunkFilter.preset, 'immersion');
  assert.deepEqual(fresh.chunkFilter.categories, {
    idiom_phrasal: true,
    spoken_expr: true,
    cultural_icon: true,
    advanced_vocab: false,
  });

  // Preset-only input expands categories automatically
  const minimal = sanitizeSettings({ chunkFilter: { preset: 'minimal' } });
  assert.equal(minimal.chunkFilter.preset, 'minimal');
  assert.deepEqual(minimal.chunkFilter.categories, CHUNK_FILTER_PRESETS.minimal);

  // Manual combination resolves to custom, and matching back resolves to preset name
  const store = new SettingsStore();
  assert.equal(store.get().chunkFilter.preset, DEFAULT_CHUNK_FILTER.preset);
  await store.updateChunkFilter({ categories: { cultural_icon: false } });
  assert.equal(store.get().chunkFilter.preset, 'custom');
  assert.equal(store.get().chunkFilter.categories.cultural_icon, false);

  await store.updateChunkFilter({ preset: 'all' });
  assert.equal(store.get().chunkFilter.preset, 'all');
  assert.equal(store.get().chunkFilter.categories.advanced_vocab, true);
});

test('chunk category parsing, 0ms filtering, user chunk protection, and compact cache round-trip', async () => {
  const batchCues = [
    { id: 'c1', text: 'What the hell, Einstein threw a grenade and got kicked off!' },
  ];
  const rawResp = JSON.stringify({
    items: [
      {
        cueId: 'c1',
        chunks: [
          {
            surface: 'got kicked off',
            baseForm: 'get kicked off',
            category: 'idiom_phrasal',
            meaningEn: 'be forced to leave',
            subChunks: ['kick off'],
          },
          {
            surface: 'What the hell',
            baseForm: 'what the hell',
            category: 'spoken_expr',
            meaningEn: 'exclamation of shock',
            subChunks: [],
          },
          {
            surface: 'Einstein',
            baseForm: 'Albert Einstein',
            category: 'cultural_icon',
            meaningEn: 'famous physicist',
            subChunks: [],
          },
          {
            surface: 'grenade',
            baseForm: 'grenade',
            category: 'advanced_vocab',
            meaningEn: 'small hand-thrown explosive',
            subChunks: [],
          },
          {
            surface: 'threw',
            baseForm: 'throw',
            category: 'unknown_future_type',
            meaningEn: 'send through air',
            subChunks: [],
          },
        ],
      },
    ],
  });

  const parsed = parseChunkBatchResponse(rawResp, batchCues);
  assert.equal(parsed.ok, true);
  const chunks = parsed.chunksByCueId.c1.chunks;
  assert.equal(chunks[0].category, 'idiom_phrasal');
  assert.equal(chunks[1].category, 'spoken_expr');
  assert.equal(chunks[2].category, 'cultural_icon');
  assert.equal(chunks[3].category, 'advanced_vocab');
  assert.equal(chunks[4].category, 'idiom_phrasal');
  assert.equal(normalizeChunkCategory('d'), 'advanced_vocab');

  // Add a user-promoted chunk (Alt+Hover) — must ALWAYS survive even when all categories are OFF
  const withUser = [
    ...chunks,
    {
      surface: 'threw a',
      baseForm: 'throw a',
      category: 'advanced_vocab',
      meaningEn: 'user looked up',
      subChunks: [],
      source: 'user',
    },
  ];

  const immersionFiltered = filterChunksBySettings(withUser, {
    preset: 'immersion',
    categories: CHUNK_FILTER_PRESETS.immersion,
  });
  assert.deepEqual(
    immersionFiltered.map((c) => c.surface),
    ['got kicked off', 'What the hell', 'Einstein', 'threw', 'threw a']
  );

  const allOffFiltered = filterChunksBySettings(withUser, {
    preset: 'custom',
    categories: {
      idiom_phrasal: false,
      spoken_expr: false,
      cultural_icon: false,
      advanced_vocab: false,
    },
  });
  assert.deepEqual(
    allOffFiltered.map((c) => c.surface),
    ['threw a'],
    'User-promoted chunks must always remain visible regardless of filter toggles'
  );

  // Side Panel highlights payload respects chunkFilter
  const cacheMap = new Map([['c1', { source: 'ai', chunks: withUser }]]);
  const highlightsMinimal = buildChunkHighlightsPayload(batchCues, cacheMap, {
    preset: 'minimal',
    categories: CHUNK_FILTER_PRESETS.minimal,
  });
  assert.deepEqual(
    highlightsMinimal.c1.map((c) => c.surface),
    ['got kicked off', 'threw', 'threw a']
  );

  // Compact cache round-trip preserves all 4 categories + backward-compatible legacy tuples
  const mem = {};
  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      local: {
        get: async (key) => ({ [key]: mem[key] }),
        set: async (obj) => Object.assign(mem, obj),
      },
    },
  };
  try {
    await saveEpisodeChunkCache('/play/ep-cat-test', 'en', cacheMap);
    const loaded = await loadEpisodeChunkCache('/play/ep-cat-test', 'en');
    const loadedChunks = loaded.get('c1').chunks;
    assert.deepEqual(
      loadedChunks.map((c) => [c.surface, c.category, c.source]),
      [
        ['got kicked off', 'idiom_phrasal', 'ai'],
        ['What the hell', 'spoken_expr', 'ai'],
        ['Einstein', 'cultural_icon', 'ai'],
        ['grenade', 'advanced_vocab', 'ai'],
        ['threw', 'idiom_phrasal', 'ai'],
        ['threw a', 'advanced_vocab', 'user'],
      ]
    );

    // Legacy v4 tuple without item[5] decodes cleanly as idiom_phrasal
    const legacyKey = buildChunkCacheKey('/play/ep-legacy-cat', 'en');
    mem[CHUNK_CACHE_STORAGE_KEY][legacyKey] = {
      updatedAt: Date.now(),
      c: { c9: [['put up with', '', 'tolerate']] },
      e: [],
    };
    const loadedLegacy = await loadEpisodeChunkCache('/play/ep-legacy-cat', 'en');
    assert.equal(loadedLegacy.get('c9').chunks[0].category, 'idiom_phrasal');
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('comma-list non-merging, inflected compound promotion, separable phrasal promotion, and new settings defaults', () => {
  // 1) Comma-separated list must NOT bridge into a single chunk when surface lacks comma
  const listTokens = tokenizeSubtitleText('He used intuition, savvy, and cunning.');
  const badMerged = mapChunksToTokens(listTokens, [
    { surface: 'intuition savvy', baseForm: 'intuition savvy', meaningEn: 'bad merge', subChunks: [] },
  ]);
  assert.equal(badMerged.matchedChunks.length, 0);

  // Valid comma idiom with explicit comma in surface still matches cleanly
  const commaIdiomTokens = tokenizeSubtitleText('Oh, my God.');
  const goodComma = mapChunksToTokens(commaIdiomTokens, [
    { surface: 'Oh, my God', baseForm: 'oh my god', meaningEn: 'exclamation', subChunks: [] },
  ]);
  assert.equal(goodComma.matchedChunks.length, 1);

  // 2) Inflected compound promotion: hovering "measures" in "Tape measures?" with baseForm "tape measure"
  const tapeRes = promoteWordLookupToCueChunks('-[Mabel] Oh, my God. -[Charles] Tape measures?', [], {
    word: 'measures',
    baseForm: 'tape measure',
    meaningEn: 'A flexible ruler used for measuring length.',
  });
  assert.equal(tapeRes.promoted, true);
  assert.equal(tapeRes.chunks[0].surface, 'Tape measures');
  assert.equal(tapeRes.chunks[0].baseForm, 'tape measure');

  // 3) Separable phrasal verb promotion: hovering "took" in "Because Tippy never took the tiara off willingly."
  const takeOffRes = promoteWordLookupToCueChunks(
    'Because Tippy never took the tiara off willingly.',
    [],
    {
      word: 'took',
      baseForm: 'take off',
      meaningEn: 'To remove a piece of clothing or an accessory.',
    }
  );
  assert.equal(takeOffRes.promoted, true);
  assert.equal(takeOffRes.chunks[0].surface, 'took the tiara off');
  assert.equal(takeOffRes.chunks[0].baseForm, 'take off');

  // 4) KeyC toggleChunk default & listTextSize clamping (1..3)
  const s = sanitizeSettings({ listTextSize: 99 });
  assert.equal(s.hotkeys.toggleChunk.code, 'KeyC');
  assert.equal(s.hotkeys.toggleChunk.enabled, true);
  assert.equal(s.listTextSize, 3);
  assert.equal(sanitizeSettings({}).listTextSize, 2);
  assert.equal(sanitizeSettings({ listTextSize: 0 }).listTextSize, 1);
});

test('cue.id remains sync-invariant across AI/manual sync shifts and reconciles legacy shifted chunk caches', () => {
  const baseCues = normalizeCues([
    { start: 10.0, end: 12.5, baseStart: 10.0, baseEnd: 12.5, text: 'I got kicked off.' },
    { start: 15.0, end: 17.0, baseStart: 15.0, baseEnd: 17.0, text: 'Fair enough.' },
  ]);
  const aiSyncedCues = normalizeCues([
    { start: 9.65, end: 12.15, baseStart: 10.0, baseEnd: 12.5, text: 'I got kicked off.' },
    { start: 14.65, end: 16.65, baseStart: 15.0, baseEnd: 17.0, text: 'Fair enough.' },
  ]);

  // 1) Canonical cue.id is identical before and after AI Sync / manual sync shift
  assert.equal(aiSyncedCues[0].id, baseCues[0].id);
  assert.equal(aiSyncedCues[1].id, baseCues[1].id);
  assert.ok(aiSyncedCues[0].legacyId && aiSyncedCues[0].legacyId !== aiSyncedCues[0].id);
  assert.equal(baseCues[0].legacyId, undefined);

  // 2) Legacy cache saved previously under shifted IDs migrates cleanly onto canonical cue.id
  const legacyChunkEntry = {
    source: 'ai',
    chunks: [{ surface: 'got kicked off', baseForm: 'get kicked off', category: 'idiom_phrasal', meaningEn: 'forced to leave', subChunks: [], source: 'ai' }],
  };
  const cache = new Map([[aiSyncedCues[0].legacyId, legacyChunkEntry]]);
  const migrated = reconcileShiftedChunkCache(aiSyncedCues, cache);

  assert.equal(migrated, 1);
  assert.equal(cache.has(aiSyncedCues[0].legacyId), false);
  assert.deepEqual(cache.get(baseCues[0].id), legacyChunkEntry);
});

test('SubtitlesTab applies chunk underlines immediately when a fresh chunkHighlights object arrives', async () => {
  const makeEl = (tag) => {
    const classes = new Set();
    const listeners = new Map();
    return {
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      children: [],
      style: {},
      dataset: {},
      _text: '',
      get textContent() {
        return this._text;
      },
      set textContent(v) {
        this._text = String(v ?? '');
        if (this._text === '') this.children = [];
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
        contains: (c) => classes.has(c),
      },
      setAttribute() {},
      appendChild(child) {
        if (child && child._isFrag) this.children.push(...child.children);
        else if (child) this.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      addEventListener(ev, fn) {
        listeners.set(ev, fn);
      },
    };
  };

  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: (t) => ({ textContent: String(t) }),
    createDocumentFragment: () => ({
      _isFrag: true,
      children: [],
      appendChild(c) {
        this.children.push(c);
      },
    }),
  };

  try {
    const { SubtitlesTab } = await import('../src/ui/tab-subtitles.js');
    const tab = new SubtitlesTab({});
    const cues = normalizeCues([
      { start: 10.0, end: 12.5, baseStart: 10.0, baseEnd: 12.5, text: 'I got kicked off.' },
    ]);
    const adapterState = {
      generation: 1,
      manualSyncOffset: 0,
      aiSync: { enabled: false, status: 'idle', error: '' },
      primary: { track: { id: 'en', language: 'en' }, status: 'ready', cues },
      secondary: { track: null, status: 'idle', cues: [] },
    };
    const settings = { chunkEnabled: true, showSecondaryInList: false, aiSync: { enabled: false } };

    // 1) Initial cue list arrives before chunkHighlights are populated (revision = 1)
    tab.sync({ adapterState, settings, chunkHighlights: {}, chunkRevision: 1 });
    assert.equal(tab._rowTexts.length, 1);
    assert.equal(tab._rowTexts[0].renderedChunkKey, '');

    // 2) Fresh chunkHighlights object arrives even with same revision = 1 → underlines apply immediately
    const nextHighlights = { [cues[0].id]: [{ surface: 'got kicked off' }] };
    tab.sync({ adapterState, settings, chunkHighlights: nextHighlights, chunkRevision: 1 });
    assert.equal(tab._rowTexts[0].renderedChunkKey, 'got kicked off');

    // 3) AI Sync ON/OFF 2-tick race with sync-invariant cue.id:
    // Tick A: Side Panel settings flips aiSync.enabled=true BEFORE content script pushes shifted cues
    const shiftedCues = normalizeCues([
      { start: 9.65, end: 12.15, baseStart: 10.0, baseEnd: 12.5, text: 'I got kicked off.' },
    ]);
    assert.equal(shiftedCues[0].id, cues[0].id);

    const hasOrigTimeEl = () => {
      const row = tab._rowEls[0];
      const mainBtn = row.children[0];
      const timeCol = mainBtn.children[0];
      return timeCol.children.some((c) => c.className === 'dlp-cue-time-orig');
    };

    const cachedAiOffState = {
      ...adapterState,
      aiSync: { enabled: false, active: true, status: 'synced', startOffset: -0.35, endOffset: -0.35 },
    };
    const aiOnSettings = { ...settings, aiSync: { enabled: true } };

    // Tick A: settings turned ON, cues still unshifted
    tab.sync({ adapterState: cachedAiOffState, settings: aiOnSettings, chunkHighlights: nextHighlights, chunkRevision: 1 });
    assert.equal(hasOrigTimeEl(), false);

    // Tick B: content script pushes shifted cues (same cue.id!) → red original timeline MUST appear immediately
    const cachedAiOnState = {
      ...adapterState,
      primary: { ...adapterState.primary, cues: shiftedCues },
      aiSync: { enabled: true, active: true, status: 'synced', startOffset: -0.35, endOffset: -0.35 },
    };
    tab.sync({ adapterState: cachedAiOnState, settings: aiOnSettings, chunkHighlights: nextHighlights, chunkRevision: 1 });
    assert.equal(hasOrigTimeEl(), true);
    assert.equal(tab._rowTexts[0].renderedChunkKey, 'got kicked off');

    // Tick C: settings turned OFF, cues still shifted
    tab.sync({ adapterState: cachedAiOnState, settings, chunkHighlights: nextHighlights, chunkRevision: 1 });
    // Tick D: content script pushes reverted unshifted cues → red original timeline MUST disappear immediately
    tab.sync({ adapterState: cachedAiOffState, settings, chunkHighlights: nextHighlights, chunkRevision: 1 });
    assert.equal(hasOrigTimeEl(), false);
    assert.equal(tab._rowTexts[0].renderedChunkKey, 'got kicked off');
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test('SubtitlesTab recovers pending initial scroll via ResizeObserver, dialogue gaps, and progressive HLS loading without 00:00 flash', async () => {
  let resizeCallback = null;
  const rafQueue = [];

  const makeEl = (tag) => {
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      _className: '',
      get className() {
        return [...classes].join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      children: [],
      style: {},
      dataset: {},
      scrollTop: 0,
      clientHeight: 0,
      offsetTop: 0,
      offsetHeight: 40,
      _text: '',
      get textContent() {
        return this._text;
      },
      set textContent(v) {
        this._text = String(v ?? '');
        if (this._text === '') this.children = [];
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
        contains: (c) => classes.has(c),
      },
      setAttribute() {},
      appendChild(child) {
        if (child && child._isFrag) this.children.push(...child.children);
        else if (child) this.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      addEventListener(ev, fn) {
        listeners.set(ev, fn);
      },
    };
    return el;
  };

  const prevDocument = globalThis.document;
  const prevRO = globalThis.ResizeObserver;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;

  globalThis.document = {
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: (t) => ({ textContent: String(t) }),
    createDocumentFragment: () => ({
      _isFrag: true,
      children: [],
      appendChild(c) {
        this.children.push(c);
      },
    }),
  };
  globalThis.ResizeObserver = class {
    constructor(cb) {
      resizeCallback = cb;
    }
    observe() {}
    disconnect() {}
  };
  let nextRafId = 1;
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.push({ id, cb });
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    const idx = rafQueue.findIndex((item) => item.id === id);
    if (idx >= 0) rafQueue.splice(idx, 1);
  };

  try {
    const { SubtitlesTab } = await import('../src/ui/tab-subtitles.js');
    const tab = new SubtitlesTab({});

    const cues = normalizeCues(
      Array.from({ length: 30 }, (_, i) => ({
        start: i * 5,
        end: i * 5 + 3,
        baseStart: i * 5,
        baseEnd: i * 5 + 3,
        text: `Line ${i}`,
      }))
    );
    const settings = { chunkEnabled: false, showSecondaryInList: false, aiSync: { enabled: false } };
    const readyState = {
      generation: 1,
      manualSyncOffset: 0,
      aiSync: { enabled: false, status: 'idle', error: '' },
      primary: { track: { id: 'en', language: 'en' }, status: 'ready', cues },
      secondary: { track: null, status: 'idle', cues: [] },
    };

    // 1) Panel opens while clientHeight is still 0 at cue #20 (100s)
    tab.sync({ adapterState: readyState, settings, currentTime: 101 });
    tab._rowEls.forEach((row, idx) => {
      row.offsetTop = idx * 44;
      row.offsetHeight = 40;
    });
    tab.setActiveIndex(20, true, 101);

    // Must hide list to prevent 00:00 flash and retain pending scroll even on repeated same-index time update
    assert.equal(tab.hasPendingInitialScroll(), true);
    assert.equal(tab._listEl.classList.contains('is-initial-positioning'), true);
    tab.setActiveIndex(20, true, 101.2); // same index = 20 must NOT drop pending scroll
    assert.equal(tab.hasPendingInitialScroll(), true);

    // Layout completes (clientHeight = 400) -> ResizeObserver immediately snaps dead-center & reveals list
    tab._scrollEl.clientHeight = 400;
    assert.ok(resizeCallback);
    resizeCallback();

    const expectedTop20 = Math.round(20 * 44 - 400 / 2 + 40 / 2); // 880 - 200 + 20 = 700
    assert.equal(tab._scrollEl.scrollTop, expectedTop20);
    assert.equal(tab.hasPendingInitialScroll(), false);
    assert.equal(tab._listEl.classList.contains('is-initial-positioning'), false);

    // 2) New episode generation opened during a dialogue gap (primaryIndex === -1 at 74.0s, right after cue #14 [70..73s])
    const gapState = { ...readyState, generation: 2 };
    tab._scrollEl.scrollTop = 0;
    tab.sync({ adapterState: gapState, settings, currentTime: 74.0 });
    tab._rowEls.forEach((row, idx) => {
      row.offsetTop = idx * 44;
      row.offsetHeight = 40;
    });
    tab.setActiveIndex(-1, true, 74.0);

    const expectedTop14 = Math.round(14 * 44 - 400 / 2 + 40 / 2); // 616 - 200 + 20 = 436
    assert.equal(tab._scrollEl.scrollTop, expectedTop14);
    assert.equal(tab.hasPendingInitialScroll(), false);

    // 3) Progressive HLS loading: batch 1 only covers 0..23s while playback is at 125s -> keeps pending until batch 2 arrives
    const partialCues = cues.slice(0, 5); // ends at 23s
    const loadingState = {
      ...readyState,
      generation: 3,
      primary: { track: { id: 'en', language: 'en' }, status: 'loading', cues: partialCues },
    };
    tab._scrollEl.scrollTop = 0;
    tab.sync({ adapterState: loadingState, settings, currentTime: 125.0 });
    tab._rowEls.forEach((row, idx) => {
      row.offsetTop = idx * 44;
      row.offsetHeight = 40;
    });
    tab.setActiveIndex(-1, true, 125.0);
    assert.equal(tab.hasPendingInitialScroll(), true);

    const fullReadyGen3 = { ...readyState, generation: 3 };
    tab.sync({ adapterState: fullReadyGen3, settings, currentTime: 125.0 });
    tab._rowEls.forEach((row, idx) => {
      row.offsetTop = idx * 44;
      row.offsetHeight = 40;
    });
    tab.setActiveIndex(25, true, 125.0);
    const expectedTop25 = Math.round(25 * 44 - 400 / 2 + 40 / 2);
    assert.equal(tab._scrollEl.scrollTop, expectedTop25);
    assert.equal(tab.hasPendingInitialScroll(), false);

    tab.destroy();
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevRO === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = prevRO;
    if (prevRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = prevRaf;
    if (prevCaf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = prevCaf;
  }
});

test('promoteWordLookupToCueChunks upgrades hidden filtered-out AI chunk to source=user so underline appears immediately', () => {
  const cueText = 'Everything these days gettin so disconnected.';
  const immersionFilter = {
    preset: 'immersion',
    categories: {
      idiom_phrasal: true,
      spoken_expr: true,
      cultural_icon: true,
      advanced_vocab: false,
    },
  };
  const existingAiChunks = [
    {
      surface: 'disconnected',
      baseForm: 'disconnected',
      category: 'advanced_vocab',
      meaningEn: 'Lacking emotional connection or community.',
      subChunks: [],
      source: 'ai',
    },
  ];

  // Hidden by Immersion preset before Opt+Hover
  assert.equal(filterChunksBySettings(existingAiChunks, immersionFilter).length, 0);

  // Manual Opt+Hover promotes the hidden AI chunk in-place to source: 'user'
  const res = promoteWordLookupToCueChunks(cueText, existingAiChunks, {
    word: 'disconnected',
    baseForm: 'disconnected',
    meaningEn: 'Lacking emotional connection with others.',
    chunkFilter: immersionFilter,
  });

  assert.equal(res.promoted, true);
  assert.equal(res.chunks.length, 1);
  assert.equal(res.chunks[0].source, 'user');
  assert.equal(res.chunks[0].category, 'advanced_vocab');

  // Now protected from category filter -> dotted underline renders!
  const visible = filterChunksBySettings(res.chunks, immersionFilter);
  assert.equal(visible.length, 1);
  assert.equal(visible[0].surface, 'disconnected');

  // Calling again on an already-user-promoted chunk is a clean no-op
  const res2 = promoteWordLookupToCueChunks(cueText, res.chunks, {
    word: 'disconnected',
    baseForm: 'disconnected',
    meaningEn: 'Lacking emotional connection with others.',
    chunkFilter: immersionFilter,
  });
  assert.equal(res2.promoted, false);
});

test('SubtitleOverlay handleHoverModifier supports remote Side Panel Opt/Alt, space-span snapping, and keeps word peek open on Alt release', async () => {
  const makeEl = (tag) => {
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      children: [],
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
      },
      dataset: {},
      _text: '',
      get className() {
        return [...classes].join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      get textContent() {
        return this._text;
      },
      set textContent(v) {
        this._text = String(v ?? '');
        if (this._text === '') this.children = [];
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        },
        contains: (c) => classes.has(c),
      },
      setAttribute() {},
      getBoundingClientRect: () => ({ left: 200, top: 400, right: 260, bottom: 430, width: 60, height: 30 }),
      contains(target) {
        if (target === el) return true;
        return this.children.some((c) => c && typeof c.contains === 'function' && c.contains(target));
      },
      closest(selector) {
        if (selector === '.dlp-sub-token' && classes.has('dlp-sub-token')) return el;
        return null;
      },
      appendChild(child) {
        if (child && child._isFrag) this.children.push(...child.children);
        else if (child) this.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatch(ev, eventObj = {}) {
        for (const fn of listeners.get(ev) || []) fn(eventObj);
      },
    };
    return el;
  };

  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const winListeners = new Map();

  globalThis.document = {
    documentElement: { clientWidth: 1280, clientHeight: 720 },
    createElement: (tag) => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: (t) => ({ textContent: String(t) }),
    createDocumentFragment: () => ({
      _isFrag: true,
      children: [],
      appendChild(c) {
        this.children.push(c);
      },
    }),
  };
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const list = winListeners.get(ev);
      if (list) {
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      }
    },
  };

  try {
    const { SubtitleOverlay } = await import('../src/ui/overlay.js');
    const root = makeEl('div');
    let pauseCalls = 0;
    const lookedUpWords = [];

    const overlay = new SubtitleOverlay({
      root,
      onChangeVerticalPos: () => {},
      getCueChunks: () => ({
        source: 'ai',
        chunks: [
          {
            surface: 'hot flash',
            baseForm: 'hot flash',
            meaningEn: 'A sudden feeling of warmth.',
            subChunks: [],
            source: 'ai',
          },
        ],
      }),
      getCachedWordMeaning: ({ word }) => ({
        baseForm: word,
        meaningEn: `Meaning of ${word}`,
      }),
      onLookupWord: async ({ word }) => {
        lookedUpWords.push(word);
        return { ok: true, baseForm: word, meaningEn: `Meaning of ${word}`, promoted: false };
      },
      onHoverPause: () => {
        pauseCalls += 1;
        return true;
      },
    });

    const settings = {
      enabled: true,
      chunkEnabled: true,
      chunkApi: { apiKey: 'test-key' },
      chunkFilter: { categories: { idiom_phrasal: true, spoken_expr: true, cultural_icon: true, advanced_vocab: true } },
      rhythm: { enabled: false },
      primary: { hidden: false, language: 'en', verticalPos: 10, scale: 1, color: '#fff', weightLevel: 3, shadowLevel: 2, bgOpacity: 40, lineWrap: 'multi' },
      secondary: { hidden: true, language: 'none', verticalPos: 22, scale: 1, color: '#fff', weightLevel: 3, shadowLevel: 2, bgOpacity: 40, lineWrap: 'multi' },
    };

    overlay.updateSettings(settings);
    overlay.updateCues({
      primaryCue: { id: 'cue-1', start: 1, end: 4, text: 'Having a hot flash.' },
      secondaryCue: null,
      primaryIsEnglish: true,
    });

    // Find the space token inside multi-word chunk "hot flash" (between "hot" and "flash")
    const spaceIdx = overlay._renderedTokens.findIndex(
      (t) => t.type === 'space' && t.chunkIndex === 0
    );
    assert.ok(spaceIdx >= 0);
    const spaceEl = overlay._renderedTokenEls[spaceIdx];
    assert.ok(spaceEl);

    // 1) pointerover WITHOUT prior pointerenter still marks _pointerOverPrimaryZone = true
    overlay._layers.primary.textEl.dispatch('pointerover', { target: spaceEl, altKey: false });
    assert.equal(overlay._pointerOverPrimaryZone, true);

    // 2) Remote Alt down from Side Panel while cursor sits on the space span snaps to adjacent word "hot"
    overlay.handleHoverModifier({ phase: 'down', modifier: 'Alt' });
    assert.ok(overlay._activeHoverKey.startsWith('word:'));
    assert.equal(overlay._popup.isVisible(), true);
    assert.equal(pauseCalls, 1);

    // 3) Releasing Alt does NOT overwrite the single-word peek back to parent chunk
    const activeWordKey = overlay._activeHoverKey;
    overlay.handleHoverModifier({ phase: 'up', modifier: 'Alt' });
    assert.equal(overlay._activeHoverKey, activeWordKey);
    assert.equal(overlay._popup.isVisible(), true);

    overlay.destroy();
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
