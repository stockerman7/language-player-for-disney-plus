import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOKMARKS_STORAGE_KEY,
  cueBookmarkKey,
  computeBookmarkClipRange,
  buildBookmarkClips,
  createBookmarkClipTracker,
  resolveBookmarkSeekTarget,
  shouldCancelBookmarkClipOnSeek,
  stepBookmarkClipTracker,
  trimBookmarkStore,
  loadEpisodeBookmarks,
  saveEpisodeBookmarks,
} from '../src/storage/bookmarks.js';
import { targetCue } from '../src/core/playback.js';

test('cueBookmarkKey stays invariant across manual and AI sync shifts', () => {
  const original = { id: 'a', baseStart: 125.42, start: 125.42, end: 127.8, text: 'Hello world!' };
  const manualShifted = { id: 'b', baseStart: 125.42, start: 126.12, end: 128.5, text: '  Hello world!  ' };
  const aiShifted = { id: 'c', baseStart: 125.42, start: 125.26, end: 127.64, text: 'Hello world!' };
  const differentLine = { id: 'd', baseStart: 125.42, start: 125.42, end: 127.8, text: 'Goodbye world!' };
  const differentTime = { id: 'e', baseStart: 130.0, start: 130.0, end: 132.0, text: 'Hello world!' };
  const fallbackNoBase = { start: 125.42, end: 127.8, text: 'Hello world!' };

  const k0 = cueBookmarkKey(original);
  assert.ok(k0.length === 8);
  assert.equal(cueBookmarkKey(manualShifted), k0);
  assert.equal(cueBookmarkKey(aiShifted), k0);
  assert.equal(cueBookmarkKey(fallbackNoBase), k0);
  assert.notEqual(cueBookmarkKey(differentLine), k0);
  assert.notEqual(cueBookmarkKey(differentTime), k0);
  assert.equal(cueBookmarkKey({ baseStart: 10, text: '   ' }), '');
});

test('trimBookmarkStore enforces LRU maxEntries and cleans empty/invalid entries', () => {
  const trimmed = trimBookmarkStore(
    {
      epOld: { keys: ['k1', 'k1'], updatedAt: 100 },
      epMid: { keys: ['k2'], updatedAt: 200 },
      epNew: { keys: ['k3', 'k4'], updatedAt: 300 },
      epEmpty: { keys: [], updatedAt: 400 },
      epInvalid: null,
    },
    2
  );

  assert.deepEqual(Object.keys(trimmed).sort(), ['epMid', 'epNew']);
  assert.deepEqual(trimmed.epNew.keys, ['k3', 'k4']);
});

test('loadEpisodeBookmarks and saveEpisodeBookmarks persist per episode and delete when empty', async () => {
  const backing = {};
  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return { [key]: backing[key] };
        },
        async set(obj) {
          Object.assign(backing, obj);
        },
      },
    },
  };

  try {
    const playPath = '/ko-kr/play/75c6687c-950b-4f73-a1da-eaa6a6b41886';
    const watchPath = '/watch/75c6687c-950b-4f73-a1da-eaa6a6b41886';

    const empty = await loadEpisodeBookmarks(playPath);
    assert.equal(empty.size, 0);

    await saveEpisodeBookmarks(playPath, new Set(['aaa11111', 'bbb22222']));
    const loadedFromWatch = await loadEpisodeBookmarks(watchPath);
    assert.deepEqual(Array.from(loadedFromWatch).sort(), ['aaa11111', 'bbb22222']);

    // Clearing all stars removes the episode entry from storage cleanly
    await saveEpisodeBookmarks(playPath, new Set());
    const afterClear = await loadEpisodeBookmarks(playPath);
    assert.equal(afterClear.size, 0);
    assert.equal(
      Object.prototype.hasOwnProperty.call(backing[BOOKMARKS_STORAGE_KEY] || {}, '75c6687c-950b-4f73-a1da-eaa6a6b41886'),
      false
    );
  } finally {
    globalThis.chrome = prevChrome;
  }
});

test('computeBookmarkClipRange chains immediately contiguous bookmarked cues and stops at gaps or unstarred cues', () => {
  const cues = [
    { id: 'c0', baseStart: 10.0, start: 10.0, end: 12.0, text: 'Line zero' },
    { id: 'c1', baseStart: 12.2, start: 12.2, end: 14.5, text: 'Line one' }, // contiguous (+0.2s) & starred
    { id: 'c2', baseStart: 14.6, start: 14.6, end: 16.0, text: 'Line two' }, // contiguous (+0.1s) & starred
    { id: 'c3', baseStart: 20.0, start: 20.0, end: 22.0, text: 'Line three' }, // far gap (+4.0s) even though starred
    { id: 'c4', baseStart: 22.1, start: 22.1, end: 24.0, text: 'Line four' }, // NOT starred
    { id: 'c5', baseStart: 24.2, start: 24.2, end: 26.0, text: 'Line five' }, // starred
  ];

  const starred = new Set([
    cueBookmarkKey(cues[0]),
    cueBookmarkKey(cues[1]),
    cueBookmarkKey(cues[2]),
    cueBookmarkKey(cues[3]),
    cueBookmarkKey(cues[5]),
  ]);

  // Clicking c0 plays c0 -> c1 -> c2 continuously, stops before c3 because gap is 4.0s (> 1.5s)
  const r0 = computeBookmarkClipRange(cues, 0, starred);
  assert.deepEqual(r0, {
    start: 10.0,
    end: 16.0,
    cueId: 'c0',
    startIndex: 0,
    endIndex: 2,
    cueCount: 3,
  });

  // Clicking c1 plays c1 -> c2 only
  const r1 = computeBookmarkClipRange(cues, 1, starred);
  assert.equal(r1.start, 12.2);
  assert.equal(r1.end, 16.0);
  assert.equal(r1.cueCount, 2);

  // Clicking c3 stops at c3 because c4 is not bookmarked
  const r3 = computeBookmarkClipRange(cues, 3, starred);
  assert.equal(r3.start, 20.0);
  assert.equal(r3.end, 22.0);
  assert.equal(r3.cueCount, 1);

  // Clicking c5 plays c5 alone
  const r5 = computeBookmarkClipRange(cues, 5, starred);
  assert.equal(r5.start, 24.2);
  assert.equal(r5.end, 26.0);
  assert.equal(r5.cueCount, 1);

  // buildBookmarkClips produces 3 merged groups compatible with targetCue navigation
  const clips = buildBookmarkClips(cues, starred);
  assert.equal(clips.length, 3);
  assert.equal(clips[0].start, 10.0);
  assert.equal(clips[0].end, 16.0);
  assert.equal(clips[1].start, 20.0);
  assert.equal(clips[2].start, 24.2);

  // Next from inside clip[0] jumps directly to clip[1] (20.0s), skipping unstarred c4 and merged c1/c2
  const nextFrom0 = targetCue(clips, 11.0, clips[0].id, 'next');
  assert.equal(nextFrom0.start, 20.0);
  const nextFrom1 = targetCue(clips, 20.5, clips[1].id, 'next');
  assert.equal(nextFrom1.start, 24.2);
  const prevFrom2 = targetCue(clips, 25.0, clips[2].id, 'previous');
  assert.equal(prevFrom2.start, 20.0);
});

test('bookmark clip tracker waits for clip entry on backward cold seeks and ignores own delayed landing', () => {
  // User is at 22:00 (1320s) after reload and clicks top bookmark at 05:00 -> 05:03 (300s -> 303s)
  const tracker = createBookmarkClipTracker({ start: 300.0, end: 303.0 }, 1, 1000);
  tracker.armed = true;
  tracker.armedAt = 1200;

  // Stale pre-seek timestamp 1320s (> stopAt 303.08s) must NOT pause or cancel before landing
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 1320.2, paused: false, seeking: false, nowMs: 1250 }),
    'wait'
  );
  assert.equal(tracker.enteredClip, false);
  assert.equal(tracker.sawPlaying, false);

  // Delayed cold-seek landing emits timeline jump to 300.0s -> must NOT cancel tracker
  assert.equal(
    shouldCancelBookmarkClipOnSeek(tracker, { owner: 'timeline', targetTime: 300.0 }),
    false
  );
  // Genuine user scrub or far-away timeline jump MUST cancel tracker
  assert.equal(
    shouldCancelBookmarkClipOnSeek(tracker, { owner: 'user', targetTime: 300.0 }),
    true
  );
  assert.equal(
    shouldCancelBookmarkClipOnSeek(tracker, { owner: 'timeline', targetTime: 900.0 }),
    true
  );

  // Buffering / seeking while landing does nothing
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 300.0, paused: true, seeking: true, nowMs: 1400 }),
    'wait'
  );

  // Lands at 300.0s still paused after cold seek -> triggers single resume retry
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 300.0, paused: true, seeking: false, nowMs: 1500 }),
    'resume'
  );
  assert.equal(tracker.enteredClip, true);

  // Playing through clip
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 301.5, paused: false, seeking: false, nowMs: 3000 }),
    'wait'
  );
  assert.equal(tracker.sawPlaying, true);

  // Reaches stopAt (303.08s) -> pauses cleanly
  assert.equal(
    stepBookmarkClipTracker(tracker, { currentTime: 303.1, paused: false, seeking: false, nowMs: 4600 }),
    'pause'
  );

  // Manual user pause mid-clip cancels auto-pause so resuming later plays normally
  const tracker2 = createBookmarkClipTracker({ start: 100.0, end: 104.0 }, 2, 5000);
  tracker2.armed = true;
  tracker2.armedAt = 5100;
  assert.equal(
    stepBookmarkClipTracker(tracker2, { currentTime: 101.0, paused: false, seeking: false, nowMs: 5200 }),
    'wait'
  );
  assert.equal(
    stepBookmarkClipTracker(tracker2, { currentTime: 101.5, paused: true, seeking: false, nowMs: 5700 }),
    'cancel'
  );
});

test('resolveBookmarkSeekTarget replays just-finished clip on first previous/repeat press and steps on double press', () => {
  const cues = [
    { id: 'c0', baseStart: 61.35, start: 61.35, end: 64.0, text: 'MABEL: My dad loved puzzles.' },
    { id: 'c1', baseStart: 84.79, start: 84.79, end: 86.3, text: 'Well, your mom comes to get you at 3:00,' },
    { id: 'c2', baseStart: 86.54, start: 86.54, end: 88.8, text: "so we're gonna have to do better than that." },
    { id: 'c3', baseStart: 271.23, start: 271.23, end: 273.1, text: 'I called all the hospitals. The only Mabel I found,' },
    { id: 'c4', baseStart: 273.31, start: 273.31, end: 275.4, text: 'was 99 and had just died.' },
  ];
  const starred = new Set(cues.map((c) => cueBookmarkKey(c)));
  const clips = buildBookmarkClips(cues, starred);
  assert.equal(clips.length, 3);

  // Lower box (clips[2]) just finished & paused (even if clock snapped slightly inside clip.end)
  const finishedLower = {
    id: clips[2].id,
    start: clips[2].start,
    end: clips[2].end,
    startIndex: clips[2].startIndex,
    endIndex: clips[2].endIndex,
  };
  // 1st 'previous' press replays lower box itself instead of jumping to upper box
  const firstPrevLower = resolveBookmarkSeekTarget(clips, {
    time: 275.35,
    activeAnchor: null,
    finishedClip: finishedLower,
    direction: 'previous',
  });
  assert.equal(firstPrevLower.id, clips[2].id);

  // 2nd rapid 'previous' press (finishedClip consumed, activeAnchor = clips[2].id) moves to upper box
  const secondPrevLower = resolveBookmarkSeekTarget(clips, {
    time: 271.3,
    activeAnchor: clips[2].id,
    finishedClip: null,
    direction: 'previous',
  });
  assert.equal(secondPrevLower.id, clips[1].id);

  // Middle/upper box (clips[1]) just finished (even if started from its 2nd line c2)
  const finishedUpperFromLine2 = {
    id: 'c2',
    start: 86.54,
    end: 88.8,
    startIndex: 2,
    endIndex: 2,
  };
  // 'previous' or 'repeat' stays inside upper box; 'next' jumps to lower box
  assert.equal(
    resolveBookmarkSeekTarget(clips, {
      time: 88.88,
      activeAnchor: null,
      finishedClip: finishedUpperFromLine2,
      direction: 'previous',
    }).id,
    clips[1].id
  );
  assert.equal(
    resolveBookmarkSeekTarget(clips, {
      time: 88.88,
      activeAnchor: null,
      finishedClip: finishedUpperFromLine2,
      direction: 'repeat',
    }).id,
    clips[1].id
  );
  assert.equal(
    resolveBookmarkSeekTarget(clips, {
      time: 88.88,
      activeAnchor: null,
      finishedClip: finishedUpperFromLine2,
      direction: 'next',
    }).id,
    clips[2].id
  );
  // 2nd rapid 'previous' press from upper box moves completely to clips[0]
  assert.equal(
    resolveBookmarkSeekTarget(clips, {
      time: 84.9,
      activeAnchor: clips[1].id,
      finishedClip: null,
      direction: 'previous',
    }).id,
    clips[0].id
  );
});
