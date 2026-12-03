import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DisneySubtitleAdapter,
  computeNativeAlignmentOffset,
  computeZeroNativeAlignment,
} from '../src/disney/adapter.js';

test('computeNativeAlignmentOffset locks when >=2 unique cues match within tolerance', () => {
  const raw = [
    { start: 102.0, end: 104.0, text: 'Good morning!' },
    { start: 108.0, end: 110.5, text: 'Where is the ship?' },
    { start: 120.0, end: 121.0, text: 'Hello' },
    { start: 130.0, end: 131.0, text: 'Hello' }, // duplicate text -> excluded from unique anchor
  ];

  const native = [
    { start: 2.02, end: 4.05, text: 'Good morning!' },
    { start: 8.0, end: 10.48, text: 'Where is the ship?' },
  ];

  const result = computeNativeAlignmentOffset(raw, native);
  assert.ok(result);
  assert.equal(result.matches, 2);
  assert.ok(Math.abs(result.offset - -99.99) < 0.03);
});

test('computeZeroNativeAlignment handles direct and X-TIMESTAMP-MAP estimated alignment', () => {
  const direct = computeZeroNativeAlignment([
    { index: 0, timelineStart: 0, timestampMap: null, cues: [{ start: 1.5, end: 3.0, text: 'Hi' }] },
  ]);
  assert.equal(direct.source, 'direct');
  assert.equal(direct.offset, 0);

  const estimated = computeZeroNativeAlignment([
    {
      index: 0,
      timelineStart: 0,
      timestampMap: { localSeconds: 0, mpegts: 900_000, mpegSeconds: 10, offset: 10 },
      cues: [{ start: 2.0, end: 4.0, text: 'Hi' }],
    },
  ]);
  assert.equal(estimated.source, 'estimated');
  assert.equal(estimated.offset, -10);
});

test('DisneySubtitleAdapter works with Zero-Native Fallback (Disney subtitles OFF) and auto-promotes to native + peer inheritance', async () => {
  const masterUrl = 'https://cdn.disneyplus.com/title/master.m3u8';
  const enPlaylistUrl = 'https://cdn.disneyplus.com/title/en.m3u8';
  const koPlaylistUrl = 'https://cdn.disneyplus.com/title/ko.m3u8';
  const enSegUrl = 'https://cdn.disneyplus.com/title/en_0.vtt';
  const koSegUrl = 'https://cdn.disneyplus.com/title/ko_0.vtt';

  const masterText = [
    '#EXTM3U',
    `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",URI="${enPlaylistUrl}"`,
    `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="한국어",LANGUAGE="ko",URI="${koPlaylistUrl}"`,
  ].join('\n');

  const resources = {
    [enPlaylistUrl]: `#EXTM3U\n#EXTINF:6.0,\n${enSegUrl}`,
    [koPlaylistUrl]: `#EXTM3U\n#EXTINF:6.0,\n${koSegUrl}`,
    [enSegUrl]: [
      'WEBVTT',
      'X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000',
      '',
      '00:00:02.000 --> 00:00:04.000',
      'First line',
      '',
      '00:00:05.000 --> 00:00:07.000',
      'Second line',
    ].join('\n'),
    [koSegUrl]: [
      'WEBVTT',
      'X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000',
      '',
      '00:00:02.000 --> 00:00:04.000',
      '첫 번째 대사',
    ].join('\n'),
  };

  // Fake video with ZERO native textTracks (Disney+ subtitles completely OFF)
  const trackListeners = {};
  const nativeTracks = [];
  nativeTracks.addEventListener = (ev, fn) => {
    trackListeners[ev] = fn;
  };
  nativeTracks.removeEventListener = () => {};

  const fakeVideo = { textTracks: nativeTracks };

  const adapter = new DisneySubtitleAdapter({
    windowRef: { addEventListener() {}, removeEventListener() {} },
    getPathname: () => '/play/123',
    getOrigin: () => 'https://www.disneyplus.com',
    postMessage: () => {},
    fetchResource: async (url) => resources[url],
  });

  adapter.setPreferences({ primary: 'en', secondary: 'ko' });
  adapter.bindVideo(fakeVideo);
  adapter.start();

  adapter.ingestNetworkMessage({
    type: 'capture',
    generation: 1,
    kind: 'master',
    url: masterUrl,
    text: masterText,
  });

  // Wait for async download pool to complete
  await new Promise((r) => setTimeout(r, 30));

  let state = adapter.getState();
  assert.equal(state.primary.status, 'ready');
  assert.equal(state.primary.alignmentSource, 'estimated');
  assert.equal(state.primary.cues.length, 2);
  assert.equal(state.primary.cues[0].start, 2.0);
  assert.equal(state.primary.cues[0].text, 'First line');

  assert.equal(state.secondary.status, 'ready');
  assert.equal(state.secondary.alignmentSource, 'estimated');
  assert.equal(state.secondary.cues.length, 1);

  // Now simulate native TextTrack appearing later with a precise +0.5s true offset (2.5s & 5.5s)
  let cueChangeFn = null;
  const nativeTrack = {
    kind: 'subtitles',
    language: 'en',
    mode: 'showing',
    cues: [
      { startTime: 2.5, endTime: 4.5, text: 'First line' },
      { startTime: 5.5, endTime: 7.5, text: 'Second line' },
    ],
    addEventListener(ev, fn) {
      if (ev === 'cuechange') cueChangeFn = fn;
    },
    removeEventListener() {},
  };
  nativeTracks.push(nativeTrack);
  trackListeners.addtrack();

  // Native track must be forced to 'hidden' (never left 'showing')
  assert.equal(nativeTrack.mode, 'hidden');

  state = adapter.getState();
  assert.equal(state.primary.alignmentSource, 'native');
  assert.ok(Math.abs(state.primary.cues[0].start - 2.5) < 1e-6);

  // Secondary track from the same master must inherit the verified native offset
  assert.equal(state.secondary.alignmentSource, 'inherited');
  assert.ok(Math.abs(state.secondary.cues[0].start - 2.5) < 1e-6);

  // Manual per-cue sync: align cue[1] (currently at 5.5s) to current playback time 10.5s (+5.0s shift)
  adapter.syncCueToTime(state.primary.cues[1], 10.5);
  state = adapter.getState();
  assert.equal(state.manualSyncOffset, 5.0);
  assert.ok(Math.abs(state.primary.cues[0].start - 7.5) < 1e-6);
  assert.ok(Math.abs(state.primary.cues[1].start - 10.5) < 1e-6);
  assert.ok(Math.abs(state.secondary.cues[0].start - 7.5) < 1e-6);

  // Fine nudges: -0.1s and +0.01s
  adapter.nudgeManualSync(-0.1);
  adapter.nudgeManualSync(0.01);
  state = adapter.getState();
  assert.equal(state.manualSyncOffset, 4.91);
  assert.ok(Math.abs(state.primary.cues[1].start - 10.41) < 1e-6);

  // Reset on new route clears manualSyncOffset
  adapter.ingestNetworkMessage({ type: 'reset', generation: 2 });
  assert.equal(adapter.getManualSyncOffset(), 0);
});
