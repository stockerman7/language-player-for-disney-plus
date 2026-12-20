import test from 'node:test';
import assert from 'node:assert/strict';
import { ContentClock } from '../src/disney/clock.js';

function createHarness() {
  let fakeNow = 1000;
  const posted = [];
  const intervals = new Map();
  let nextTimerId = 1;
  const video = {
    currentTime: 10.0,
    paused: false,
    seeking: false,
    readyState: 4,
    addEventListener() {},
    removeEventListener() {},
  };

  const clock = new ContentClock({
    windowRef: { addEventListener() {}, removeEventListener() {} },
    documentRef: { querySelectorAll: () => [video] },
    now: () => fakeNow,
    setInterval: (fn) => {
      const id = nextTimerId++;
      intervals.set(id, fn);
      return id;
    },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: () => nextTimerId++,
    clearTimeout: () => {},
    getPathname: () => '/play/test-id',
    getOrigin: () => 'https://www.disneyplus.com',
    postMessage: (msg) => posted.push(msg),
  });

  clock.start();

  return {
    clock,
    video,
    posted,
    advance(ms) {
      fakeNow += ms;
      for (const fn of Array.from(intervals.values())) fn();
    },
  };
}

test('ContentClock interpolates delta only when 0 <= delta < 2 and guards stationaryPause', () => {
  const { clock, video } = createHarness();

  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 100.0, rawTime: 10.0, paused: false, seeking: false, state: 'PLAYING' },
  });

  video.currentTime = 10.75;
  assert.ok(Math.abs(clock.getTime() - 100.75) < 1e-6);

  // Delta >= 2s should NOT interpolate
  video.currentTime = 13.0;
  assert.equal(clock.getTime(), 100.0);

  // stationaryPause guard: Hive extrapolates time while paused and rawTime unchanged
  video.paused = true;
  video.currentTime = 10.0;
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 100.5, rawTime: 10.0, paused: true, seeking: false, state: 'PAUSED' },
  });
  assert.equal(clock.getTime(), 100.5);

  // Extrapolated drift from Hive while paused must be ignored
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 101.2, rawTime: 10.0, paused: true, seeking: false, state: 'PAUSED' },
  });
  assert.equal(clock.getTime(), 100.5);
});

test('ContentClock 2-slot seek queue supersedes middle requests and settles after 100ms stability', async () => {
  const { clock, video, posted, advance } = createHarness();

  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 10.0, rawTime: 10.0, paused: false, seeking: false, state: 'PLAYING' },
  });

  const p1 = clock.seek(20.0);
  const p2 = clock.seek(30.0);
  const p3 = clock.seek(40.0);

  // p2 must be immediately superseded by p3
  const r2 = await p2;
  assert.equal(r2.status, 'superseded');
  assert.equal(r2.targetTime, 30.0);

  // Only p1 command should have been sent so far
  const seekCmds = posted.filter((m) => m.type === 'command' && m.command === 'seek');
  assert.equal(seekCmds.length, 1);
  assert.equal(seekCmds[0].time, 20.0);

  // Bridge accepts p1 and lands at 20.0
  video.currentTime = 20.0;
  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: seekCmds[0].requestId,
    ok: true,
    snapshot: { time: 20.0, rawTime: 20.0, paused: false, seeking: false, state: 'PLAYING' },
  });

  // Needs 100ms non-transition stability
  advance(60);
  advance(60);

  const r1 = await p1;
  assert.equal(r1.status, 'settled');
  assert.equal(r1.targetTime, 20.0);

  // Now p3 (40.0) should automatically fire next
  const allSeekCmds = posted.filter((m) => m.type === 'command' && m.command === 'seek');
  assert.equal(allSeekCmds.length, 2);
  assert.equal(allSeekCmds[1].time, 40.0);

  // User manually seeks while p3 is active -> cancels p3 immediately
  clock.ingestBridgeMessage({ type: 'user-seek', owner: 'user', targetTime: 55.0 });
  const r3 = await p3;
  assert.equal(r3.status, 'cancelled');
  assert.equal(r3.reason, 'user-seek');
});

test('ContentClock ignores out-of-range MSE video.currentTime jumps and detects implicit timeline seeks', () => {
  const { clock, video } = createHarness();
  let timelineJump = null;
  clock.onUserSeek((ev) => {
    timelineJump = ev;
  });

  video.currentTime = 20.0;
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 600.0, rawTime: 20.0, paused: false, seeking: false, state: 'PLAYING', sampledAt: 1000 },
  });
  assert.equal(clock.getTime(), 600.0);

  // MSE buffer resets video.currentTime to 0 -> delta is negative, must keep content time 600.0
  video.currentTime = 0.0;
  assert.equal(clock.getTime(), 600.0);

  // User drags Disney+ scrubber from 600s -> 900s (implicit timeline discontinuity)
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 900.0, rawTime: 10.0, paused: false, seeking: false, state: 'PLAYING', sampledAt: 1200 },
  });
  assert.equal(clock.getTime(), 900.0);
  assert.ok(timelineJump);
  assert.equal(timelineJump.owner, 'timeline');
  assert.equal(timelineJump.targetTime, 900.0);
});

test('ContentClock backward seek does not settle prematurely on normal forward playback tick', async () => {
  const { clock, video, posted, advance } = createHarness();

  video.currentTime = 1320.0;
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 1320.0, rawTime: 1320.0, paused: false, seeking: false, state: 'PLAYING', sampledAt: 1000 },
  });

  let settled = false;
  const p = clock.seek(300.0, { resume: true }).then((res) => {
    settled = true;
    return res;
  });

  const seekCmd = posted.find((m) => m.type === 'command' && m.command === 'seek');
  assert.ok(seekCmd);

  // Bridge accepts command while Hive has not yet jumped away from 1320.0
  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: seekCmd.requestId,
    ok: true,
    snapshot: { time: 1320.0, rawTime: 1320.0, paused: false, seeking: false, state: 'PLAYING', sampledAt: 1020 },
  });

  // Normal forward playback advances +0.12s before seek actually lands -> must NOT settle early!
  video.currentTime = 1320.12;
  advance(60);
  advance(60);
  await Promise.resolve();
  assert.equal(settled, false);

  // Now Hive actually lands at 300.0s -> settles after 100ms stability
  video.currentTime = 300.0;
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 300.0, rawTime: 300.0, paused: false, seeking: false, state: 'PLAYING', sampledAt: 1300 },
  });
  advance(60);
  advance(60);

  const res = await p;
  assert.equal(res.status, 'settled');
  assert.equal(res.landedTime, 300.0);
});

test('ContentClock long backward seek ignores premature transition far from target until landing near target', async () => {
  const { clock, video, posted, advance } = createHarness();

  // Start at 20:42 (1242s), jump far backward to 16:48 (1008s)
  video.currentTime = 1242.0;
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 1242.0, rawTime: 1242.0, paused: false, seeking: false, state: 'PLAYING', sampledAt: 1000 },
  });

  let settled = false;
  const p = clock.seek(1008.0, { resume: true }).then((res) => {
    settled = true;
    return res;
  });

  const seekCmd = posted.find((m) => m.type === 'command' && m.command === 'seek');
  assert.ok(seekCmd);

  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: seekCmd.requestId,
    ok: true,
    snapshot: { time: 1242.0, rawTime: 1242.0, paused: false, seeking: true, state: 'SEEKING', sampledAt: 1020 },
  });

  // Brief transition clears while still far from target (intermediate keyframe 1150s) -> must NOT settle early!
  video.currentTime = 1150.0;
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 1150.0, rawTime: 1150.0, paused: false, seeking: false, state: 'PLAYING', sampledAt: 1100 },
  });
  advance(60);
  advance(60);
  await Promise.resolve();
  assert.equal(settled, false);

  // Even after 1200ms (past old 1000ms fallback), still waits up to 3500ms for real landing
  advance(1200);
  await Promise.resolve();
  assert.equal(settled, false);

  // Internal 2-stage player timeline adjustment during active seek must NOT cancel the seek
  clock.ingestBridgeMessage({ type: 'user-seek', owner: 'timeline', targetTime: 1008.2 });
  await Promise.resolve();
  assert.equal(settled, false);

  // Lands near target (1008.4s, within 2.0s) -> settles cleanly after 100ms stability
  video.currentTime = 1008.4;
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 1008.4, rawTime: 1008.4, paused: false, seeking: false, state: 'PLAYING', sampledAt: 2400 },
  });
  advance(60);
  advance(60);

  const res = await p;
  assert.equal(res.status, 'settled');
  assert.equal(res.landedTime, 1008.4);
});

test('ContentClock settles cleanly even when HLS GOP keyframe lands up to 4.5s early', async () => {
  const { clock, video, posted, advance } = createHarness();

  video.currentTime = 360.53;
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 360.53, rawTime: 360.53, paused: false, seeking: false, state: 'PLAYING', sampledAt: 1000 },
  });

  const p = clock.seek(350.0, { resume: true });
  const seekCmd = posted.find((m) => m.type === 'command' && m.command === 'seek');
  assert.ok(seekCmd);

  // Suppose a cold unbuffered seek lands 2.25s early at an HLS 4s segment keyframe (347.75s)
  video.currentTime = 347.75;
  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: seekCmd.requestId,
    ok: true,
    snapshot: { time: 347.75, rawTime: 347.75, paused: false, seeking: false, state: 'PLAYING', sampledAt: 1120 },
  });

  advance(60);
  advance(60);

  const res = await p;
  assert.equal(res.status, 'settled');
  assert.equal(res.landedTime, 347.75);
});

test('ContentClock updates stationaryPauseTime cleanly across consecutive paused subtitle clicks', async () => {
  const { clock, video, posted, advance } = createHarness();

  video.paused = true;
  video.currentTime = 353.4;
  clock.ingestBridgeMessage({
    type: 'clock',
    snapshot: { time: 353.4, rawTime: 353.4, paused: true, seeking: false, state: 'PAUSED', sampledAt: 1000 },
  });
  assert.equal(clock.getTime(), 353.4);

  // 1st paused click -> 358.25s
  const p1 = clock.seek(358.25, { resume: false });
  const cmd1 = posted.filter((m) => m.type === 'command' && m.command === 'seek')[0];
  video.currentTime = 358.25;
  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: cmd1.requestId,
    ok: true,
    snapshot: { time: 358.25, rawTime: 358.25, paused: true, seeking: false, state: 'PAUSED', sampledAt: 1050 },
  });
  advance(60);
  advance(60);
  const r1 = await p1;
  assert.equal(r1.status, 'settled');
  assert.equal(clock.getTime(), 358.25);

  // 2nd paused click -> 364.09s
  const p2 = clock.seek(364.09, { resume: false });
  const cmd2 = posted.filter((m) => m.type === 'command' && m.command === 'seek')[1];
  video.currentTime = 364.09;
  clock.ingestBridgeMessage({
    type: 'command-result',
    requestId: cmd2.requestId,
    ok: true,
    snapshot: { time: 364.09, rawTime: 364.09, paused: true, seeking: false, state: 'PAUSED', sampledAt: 1200 },
  });
  advance(60);
  advance(60);
  const r2 = await p2;
  assert.equal(r2.status, 'settled');
  assert.equal(clock.getTime(), 364.09);
});
