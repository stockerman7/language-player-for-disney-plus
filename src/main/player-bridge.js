(() => {
  'use strict';

  if (window.__DLP_PLAYER_BRIDGE_INSTALLED__) return;
  window.__DLP_PLAYER_BRIDGE_INSTALLED__ = true;

  const CHANNEL = 'dlp:player-bridge';
  const SNAPSHOT_INTERVAL_MS = 200;
  const HOOK_POLL_MS = 200;
  const EXTENSION_SEEK_GRACE_MS = 3500;
  const PLAYBACK_PATH_RE = /(?:^|\/)(?:play|watch)(?:\/|$)/i;

  const hookedPrototypes = new WeakSet();
  let activeSession = null;
  let preservedSession = null;
  let preservedPathname = '';
  let lastVideo = null;
  let extensionSeekDepth = 0;
  let activeExtensionCommandId = null;
  let lastExtensionSeek = null; // { targetTime, at }
  let currentPathname = location.pathname;
  let loggedFirstProgress = false;

  const latest = {
    time: null,
    duration: null,
    rawTime: null,
    videoId: null,
    paused: true,
    seeking: false,
    state: 'UNKNOWN',
    sampledAt: 0,
    hasSession: false,
  };

  function resetState() {
    activeExtensionCommandId = null;
    lastExtensionSeek = null;
    latest.time = null;
    latest.duration = null;
    latest.rawTime = null;
    latest.videoId = null;
    latest.paused = true;
    latest.seeking = false;
    latest.state = 'UNKNOWN';
    latest.sampledAt = 0;
    loggedFirstProgress = false;
  }

  function routeCacheKey(pathname) {
    const m = String(pathname || '').match(/(?:^|\/)(?:play|watch)\/([^/?#]+)/i);
    return m && m[1] ? m[1] : String(pathname || '');
  }

  function resetOnRouteChange() {
    const nextPathname = location.pathname;
    if (nextPathname === currentPathname) return;

    const prevPathname = currentPathname;
    const wasPlayback = PLAYBACK_PATH_RE.test(prevPathname);
    const nowPlayback = PLAYBACK_PATH_RE.test(nextPathname);

    if (wasPlayback && !nowPlayback && activeSession) {
      // Leaving playback route into Mini-Player / browse: keep session reference for instant return
      preservedSession = activeSession;
      preservedPathname = routeCacheKey(prevPathname);
    }

    currentPathname = nextPathname;
    activeSession = null;
    lastVideo = null;
    resetState();

    if (nowPlayback) {
      if (preservedSession && routeCacheKey(nextPathname) === preservedPathname) {
        const liveVideo = videoFor(preservedSession);
        if (liveVideo && (liveVideo.readyState > 0 || liveVideo.currentSrc || liveVideo.src)) {
          activeSession = preservedSession;
          latest.hasSession = true;
          if (activeSession.timeline) {
            extractTimeline(activeSession.timeline, activeSession);
          }
        }
      } else {
        // Navigated to a different episode: discard old preserved session
        preservedSession = null;
        preservedPathname = '';
      }
    }
  }

  function collectVideosDeep(root, out = []) {
    if (!root || typeof root.querySelectorAll !== 'function') return out;
    const direct = root.querySelectorAll('video');
    for (const v of direct) out.push(v);
    const all = root.querySelectorAll('*');
    for (const el of all) {
      if (el.shadowRoot) {
        collectVideosDeep(el.shadowRoot, out);
      }
    }
    return out;
  }

  function pickBestVideo(videos) {
    let best = null;
    for (const v of videos) {
      const hasSrc = Boolean(v.currentSrc || v.src);
      const visible = (v.clientWidth || 0) > 0;
      if (hasSrc && visible && v.id) return v;
      if (hasSrc && visible && !best) best = v;
    }
    if (best) return best;
    for (const v of videos) {
      if (v.readyState > 0 || v.currentSrc || v.src) {
        if (!v.paused) return v;
        if (!best) best = v;
      }
    }
    return best || videos[0] || null;
  }

  function videoFor(session) {
    if (session && session.videoContainer) {
      const scoped = collectVideosDeep(session.videoContainer);
      const found = pickBestVideo(scoped);
      if (found) return found;
    }
    return pickBestVideo(collectVideosDeep(document));
  }

  const POS_KEYS = [
    'playheadPositionMs',
    'currentTimeMs',
    'positionMs',
    'contentTimeMs',
    'mediaTimeMs',
    'playheadPosition',
    'currentTime',
    'contentTime',
    'position',
    'currentPosition',
    'playhead',
    'mediaTime',
    'streamTime',
    'time',
  ];

  const DUR_KEYS = [
    'durationMs',
    'contentDurationMs',
    'streamDurationMs',
    'mediaDurationMs',
    'totalDurationMs',
    'endTimeMs',
    'duration',
    'contentDuration',
    'mediaDuration',
    'totalDuration',
  ];

  function isMillisecondUnit(rawValue, durationHint, videoDuration, videoCurrentTime, keyName) {
    if (keyName && /(?:ms|millis|milliseconds)$/i.test(keyName)) {
      return true;
    }

    if (
      typeof durationHint === 'number' &&
      Number.isFinite(durationHint) &&
      durationHint > 0 &&
      typeof videoDuration === 'number' &&
      Number.isFinite(videoDuration) &&
      videoDuration > 10
    ) {
      const ratio = durationHint / videoDuration;
      if (ratio > 100) return true;
      if (ratio >= 0.2 && ratio <= 5) return false;
    }

    if (typeof durationHint === 'number' && Number.isFinite(durationHint) && durationHint > 36_000) {
      return true;
    }

    if (
      typeof videoDuration === 'number' &&
      Number.isFinite(videoDuration) &&
      videoDuration > 10 &&
      rawValue > videoDuration * 2
    ) {
      return true;
    }

    if (
      typeof videoCurrentTime === 'number' &&
      Number.isFinite(videoCurrentTime) &&
      videoCurrentTime > 1
    ) {
      const distSec = Math.abs(rawValue - videoCurrentTime);
      const distMs = Math.abs(rawValue / 1000 - videoCurrentTime);
      if (distMs < distSec * 0.25) return true;
      if (distSec < distMs * 0.25) return false;
    }

    return rawValue > 36_000;
  }

  function toSeconds(value, durationHint, videoDuration, videoCurrentTime, keyName) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    return isMillisecondUnit(value, durationHint, videoDuration, videoCurrentTime, keyName)
      ? value / 1000
      : value;
  }

  function pickNumericField(obj, keys) {
    if (!obj || typeof obj !== 'object') return null;
    for (const k of keys) {
      if (typeof obj[k] === 'number' && Number.isFinite(obj[k])) {
        return { key: k, value: obj[k] };
      }
    }
    return null;
  }

  function extractTimeline(timelineSource, session) {
    const video = videoFor(session);
    if (video !== lastVideo) {
      lastVideo = video;
      activeExtensionCommandId = null;
    }

    const rawTime = video && Number.isFinite(video.currentTime) ? video.currentTime : null;
    const videoDuration = video && Number.isFinite(video.duration) ? video.duration : null;

    let posHit = null;
    let durHit = null;
    let srcObj = null;

    if (typeof timelineSource === 'number' && Number.isFinite(timelineSource)) {
      posHit = { key: 'value', value: timelineSource };
    } else {
      const candidates = [
        timelineSource && timelineSource.timeline,
        timelineSource,
        timelineSource && timelineSource.detail && timelineSource.detail.timeline,
        timelineSource && timelineSource.detail,
        timelineSource && timelineSource.payload && timelineSource.payload.timeline,
        timelineSource && timelineSource.payload,
        timelineSource && timelineSource.data,
        session && session.timeline,
      ];

      for (const obj of candidates) {
        if (!obj || typeof obj !== 'object') continue;
        if (!posHit) {
          const p = pickNumericField(obj, POS_KEYS);
          if (p) {
            posHit = p;
            srcObj = obj;
          }
        }
        if (!durHit) {
          const d = pickNumericField(obj, DUR_KEYS);
          if (d) durHit = d;
        }
      }
    }

    const durRawVal = durHit ? durHit.value : null;
    if (durHit) {
      const durSec = toSeconds(durHit.value, durHit.value, videoDuration, rawTime, durHit.key);
      if (durSec !== null && durSec >= 0) latest.duration = durSec;
    }

    if (posHit) {
      const timeSec = toSeconds(posHit.value, durRawVal, videoDuration, rawTime, posHit.key);
      if (timeSec !== null && timeSec >= 0) {
        latest.time = timeSec;
        latest.rawTime = rawTime;
        latest.sampledAt = performance.now();

        if (!loggedFirstProgress) {
          loggedFirstProgress = true;
          console.info('[DLP:bridge] Timeline synced', {
            key: posHit.key,
            rawVal: posHit.value,
            contentSec: Number(timeSec.toFixed(3)),
            videoCurrentTime: rawTime !== null ? Number(rawTime.toFixed(3)) : null,
            durationSec: latest.duration !== null ? Number(latest.duration.toFixed(3)) : null,
          });
        }
      }
    }

    const vid =
      (video && video.id) ||
      (srcObj && (srcObj.videoId || srcObj.mediaId || srcObj.contentId)) ||
      (session && (session.videoId || session.mediaId || session.contentId)) ||
      null;
    if (vid) latest.videoId = String(vid);

    if (video) {
      latest.paused = Boolean(video.paused);
      if (latest.duration === null && Number.isFinite(video.duration) && video.duration > 0) {
        latest.duration = video.duration;
      }
    }

    const sessionState =
      session && (session.playbackState || session.state || session._state);
    if (typeof sessionState === 'string' && sessionState) {
      applyStateString(sessionState);
    }
  }

  function applyStateString(stateStr) {
    const upper = String(stateStr).toUpperCase();
    latest.state = upper;
    if (upper.includes('SEEK') || upper.includes('REBUFFER') || upper.includes('BUFFER') || upper.includes('LOAD')) {
      latest.seeking = true;
    } else if (upper.includes('PAUSE') || upper === 'IDLE' || upper === 'ENDED') {
      latest.paused = true;
      latest.seeking = false;
    } else if (upper.includes('PLAY')) {
      latest.paused = false;
      latest.seeking = false;
    }
  }

  function extractPlaybackState(payload, session) {
    const video = videoFor(session);
    let stateStr = null;

    if (typeof payload === 'string') {
      stateStr = payload;
    } else if (payload && typeof payload === 'object') {
      stateStr =
        payload.state ||
        payload.playbackState ||
        payload.newState ||
        payload.status ||
        null;
    }

    if (stateStr) {
      applyStateString(stateStr);
    } else if (video) {
      latest.paused = Boolean(video.paused);
      latest.seeking = Boolean(video.seeking);
    }
  }

  function postToIsolated(payload) {
    window.postMessage(
      {
        channel: CHANNEL,
        direction: 'to-isolated',
        pathname: location.pathname,
        ...payload,
      },
      location.origin
    );
  }

  function buildSnapshot() {
    if (activeSession && activeSession.timeline) {
      extractTimeline(activeSession.timeline, activeSession);
    }

    const video = videoFor(activeSession);
    const rawTime = video && Number.isFinite(video.currentTime) ? video.currentTime : latest.rawTime;
    const paused = video ? Boolean(video.paused) : latest.paused;
    const stateTransition = /SEEK|REBUFFER|BUFFER|LOAD/i.test(String(latest.state || ''));
    const seeking = video ? Boolean(video.seeking || stateTransition) : Boolean(latest.seeking || stateTransition);

    return {
      time: latest.time,
      duration: latest.duration ?? (video && Number.isFinite(video.duration) ? video.duration : null),
      rawTime,
      videoId: (video && video.id) || latest.videoId,
      paused,
      seeking,
      state: latest.state,
      sampledAt: latest.sampledAt || performance.now(),
      hasSession: Boolean(activeSession),
    };
  }

  function emitSnapshot() {
    resetOnRouteChange();
    if (!activeSession && !videoFor(null)) return;
    postToIsolated({
      type: 'clock',
      snapshot: buildSnapshot(),
    });
  }

  function hookPrototype(proto) {
    if (!proto || typeof proto !== 'object' || hookedPrototypes.has(proto)) return false;
    hookedPrototypes.add(proto);

    if (typeof proto.emit === 'function') {
      const origEmit = proto.emit;
      proto.emit = function dlpEmit(eventName, payload) {
        if (activeSession !== this) {
          activeSession = this;
          activeExtensionCommandId = null;
        }
        latest.hasSession = true;

        try {
          const name =
            typeof eventName === 'string'
              ? eventName
              : eventName && typeof eventName.type === 'string'
                ? eventName.type
                : '';
          const data = typeof eventName === 'string' ? payload : eventName;
          const upperName = String(name || '').toUpperCase();

          if (upperName === 'TIMELINE_PROGRESS' || upperName.includes('TIMELINE_PROGRESS')) {
            extractTimeline(data && data.timeline ? data.timeline : data, this);
            emitSnapshot();
          } else if (upperName === 'PLAYBACK_STATE_CHANGED' || upperName.includes('PLAYBACK_STATE_CHANGED')) {
            extractPlaybackState(data, this);
            emitSnapshot();
          }
        } catch {
          // Never interfere with Hive event emission
        }

        return origEmit.apply(this, arguments);
      };
    }

    if (typeof proto.seek === 'function') {
      const origSeek = proto.seek;
      proto.seek = function dlpSeek(positionMs) {
        if (activeSession !== this) {
          activeSession = this;
        }
        latest.hasSession = true;

        const owner = extensionSeekDepth > 0 ? 'extension' : 'user';
        if (owner === 'user') {
          const targetSec =
            typeof positionMs === 'number' && Number.isFinite(positionMs)
              ? positionMs / 1000
              : null;
          const nowMs = performance.now();
          const isInternalTwoStageSeek =
            lastExtensionSeek &&
            nowMs - lastExtensionSeek.at <= EXTENSION_SEEK_GRACE_MS &&
            targetSec !== null &&
            Math.abs(targetSec - lastExtensionSeek.targetTime) <= 2.0;

          if (isInternalTwoStageSeek) {
            postToIsolated({
              type: 'user-seek',
              owner: 'timeline',
              targetTime: targetSec,
              sampledAt: nowMs,
            });
          } else {
            activeExtensionCommandId = null;
            lastExtensionSeek = null;
            postToIsolated({
              type: 'user-seek',
              owner: 'user',
              targetTime: targetSec,
              sampledAt: nowMs,
            });
          }
        }

        return origSeek.apply(this, arguments);
      };
    }

    return true;
  }

  function tryHookPlaybackSession() {
    resetOnRouteChange();
    try {
      const container = window['playback-session'];
      const ctor = container && container.PlaybackSession;
      if (ctor && ctor.prototype) {
        hookPrototype(ctor.prototype);
      }
    } catch {
      // Ignore transient access errors
    }
  }

  // Multi-path hooking: immediate + load (capture) + 200ms interval
  tryHookPlaybackSession();
  document.addEventListener('load', tryHookPlaybackSession, true);
  window.addEventListener('load', tryHookPlaybackSession, { once: true });
  setInterval(() => {
    tryHookPlaybackSession();
    emitSnapshot();
  }, Math.min(HOOK_POLL_MS, SNAPSHOT_INTERVAL_MS));

  async function handleCommand(msg) {
    const { requestId, command } = msg;
    const reply = (ok, extra = {}) => {
      postToIsolated({
        type: 'command-result',
        requestId,
        command,
        ok,
        ...extra,
      });
    };

    if (!activeSession) {
      reply(false, { error: 'no-active-session' });
      return;
    }

    try {
      if (command === 'seek') {
        if (typeof activeSession.seek !== 'function') {
          reply(false, { error: 'seek-unavailable' });
          return;
        }
        const timeSec = Number(msg.time);
        if (!Number.isFinite(timeSec) || timeSec < 0) {
          reply(false, { error: 'invalid-time' });
          return;
        }
        const resume = Boolean(msg.resume);
        activeExtensionCommandId = requestId;
        lastExtensionSeek = { targetTime: timeSec, at: performance.now() };
        extensionSeekDepth += 1;
        let result;
        try {
          result = activeSession.seek(timeSec * 1000, 'SCRUB', resume);
        } finally {
          extensionSeekDepth = Math.max(0, extensionSeekDepth - 1);
        }

        if (result && typeof result.then === 'function') {
          result = await result;
        }

        if (result === 'BLOCKED' || result === 'NOT_READY') {
          reply(false, { error: String(result).toLowerCase() });
          return;
        }

        if (activeExtensionCommandId !== requestId) {
          reply(false, { error: 'superseded-by-user' });
          return;
        }
        reply(true, { snapshot: buildSnapshot() });
      } else if (command === 'pause') {
        let handled = false;
        if (typeof activeSession.pause === 'function') {
          let result = activeSession.pause('USER');
          if (result && typeof result.then === 'function') result = await result;
          handled = result !== 'BLOCKED' && result !== 'NOT_READY';
        }
        if (!handled) {
          const video = videoFor(activeSession);
          if (video && typeof video.pause === 'function') {
            video.pause();
            handled = true;
          }
        }
        if (!handled) {
          reply(false, { error: 'pause-unavailable' });
          return;
        }
        reply(true, { snapshot: buildSnapshot() });
      } else if (command === 'resume') {
        let handled = false;
        if (typeof activeSession.resume === 'function') {
          let result = activeSession.resume('USER');
          if (result && typeof result.then === 'function') result = await result;
          handled = result !== 'BLOCKED' && result !== 'NOT_READY';
        }
        if (!handled) {
          const video = videoFor(activeSession);
          if (video && typeof video.play === 'function') {
            try {
              await video.play();
              handled = true;
            } catch {
              // Ignore autoplay rejection
            }
          }
        }
        if (!handled) {
          reply(false, { error: 'resume-unavailable' });
          return;
        }
        reply(true, { snapshot: buildSnapshot() });
      } else {
        reply(false, { error: 'unknown-command' });
      }
    } catch (err) {
      reply(false, { error: String(err && err.message ? err.message : err) });
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.origin !== location.origin) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.channel !== CHANNEL || msg.direction !== 'to-main') return;
    if (msg.pathname !== location.pathname) return;

    if (msg.type === 'sync') {
      emitSnapshot();
    } else if (msg.type === 'command') {
      handleCommand(msg);
    }
  });
})();
