import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildChunkAnalysisPrompt,
  buildGoogleSearchUrl,
  buildWordLookupPrompt,
  isEnglishSubtitleTrack,
  isNonDialogueCue,
  mapChunksToTokens,
  parseChunkBatchResponse,
  parseWordLookupResponse,
  planSlidingWindowBatch,
  promoteWordLookupToCueChunks,
  removeChunkFromCueChunks,
  sanitizeChunkSurface,
  stripNonDialogueNoise,
  tokenizeSubtitleText,
} from '../src/core/chunk-engine.js';
import {
  buildFallbackChunkMap,
  extractFallbackChunksForText,
} from '../src/core/chunk-fallback-dict.js';
import {
  CHUNK_CACHE_SCHEMA_VERSION,
  buildChunkCacheKey,
  trimChunkCacheStore,
} from '../src/storage/chunk-cache.js';
import {
  CHUNK_MODELS,
  DEFAULT_CHUNK_API,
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

test('chunk cache key and LRU trimmer enforce schema version and episode cap', () => {
  const key = buildChunkCacheKey('/ko-kr/play/abc-123-def', 'en|English|', 'gemini-3.5-flash-lite');
  assert.equal(key, `v${CHUNK_CACHE_SCHEMA_VERSION}|abc-123-def|en|English||gemini-3.5-flash-lite`);

  const k2 = `v${CHUNK_CACHE_SCHEMA_VERSION}|ep2|en|gemini-3.5-flash-lite`;
  const k3 = `v${CHUNK_CACHE_SCHEMA_VERSION}|ep3|en|gemini-3.5-flash-lite`;
  const trimmed = trimChunkCacheStore(
    {
      [key]: { updatedAt: 300, cues: { c1: { chunks: [] } } },
      [k2]: { updatedAt: 100, cues: {} },
      [k3]: { updatedAt: 200, cues: {} },
      'v1|legacy|en|gemini': { updatedAt: 999, cues: {} },
    },
    2
  );
  assert.deepEqual(Object.keys(trimmed), [key, k3]);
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
      searchTabMode: 'new',
    },
  });

  assert.equal(clean.chunkEnabled, true);
  assert.equal(clean.aiSync.apiKey, 'AI_KEY');
  assert.equal(clean.chunkApi.apiKey, 'CHUNK_KEY');
  assert.equal(clean.chunkApi.model, 'gemini-3.6-flash');
  assert.equal(clean.chunkApi.autoPreprocess, false);
  assert.equal(clean.chunkApi.searchTabMode, 'new');

  // Deprecated gemini-2.5-flash-lite and unknown models fall back cleanly to default model
  const fallback = sanitizeSettings({
    chunkApi: { model: 'gemini-2.5-flash-lite', searchTabMode: 'invalid' },
  });
  assert.equal(fallback.chunkApi.model, DEFAULT_CHUNK_API.model);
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
