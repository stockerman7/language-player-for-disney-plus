// Content clock with delta interpolation, stationaryPause guard,
// 2-slot serialized seek queue, and <video> replacement resilience.

const PLAYER_CHANNEL = 'dlp:player-bridge';
const VIDEO_POLL_MS = 750;
const SETTLE_POLL_MS = 50;
const STABLE_NON_TRANSITION_MS = 100;
const SETTLE_FALLBACK_MS = 3500;
const SEEK_TIMEOUT_MS = 8000;

export class ContentClock {
  constructor(options = {}) {
    this._win = options.windowRef || (typeof window !== 'undefined' ? window : null);
    this._doc = options.documentRef || (typeof document !== 'undefined' ? document : null);
    this._now = options.now || (() => Date.now());
    this._setInterval = options.setInterval || ((fn, ms) => setInterval(fn, ms));
    this._clearInterval = options.clearInterval || ((id) => clearInterval(id));
    this._setTimeout = options.setTimeout || ((fn, ms) => setTimeout(fn, ms));
    this._clearTimeout = options.clearTimeout || ((id) => clearTimeout(id));
    this._getPathname =
      options.getPathname || (() => (this._win && this._win.location ? this._win.location.pathname : ''));
    this._getOrigin =
      options.getOrigin || (() => (this._win && this._win.location ? this._win.location.origin : ''));
    this._postMessage =
      options.postMessage ||
      ((msg) => {
        if (this._win && typeof this._win.postMessage === 'function') {
          this._win.postMessage(msg, this._getOrigin());
        }
      });

    this._video = null;
    this._videoListeners = [];
    this._videoPollTimer = null;

    this._sample = {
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

    // stationaryPause guard against Hive timeline extrapolation while paused
    this._stationaryPauseTime = null;
    this._stationaryPauseRawTime = null;

    // 2-slot serialized seek queue: activeSeek + pendingSeek
    this._activeSeek = null;
    this._pendingSeek = null;
    this._requestSeq = 0;

    this._listeners = new Set();
    this._userSeekListeners = new Set();
    this._videoChangeListeners = new Set();
    this._boundOnMessage = this._onMessage.bind(this);
    this._started = false;
  }

  start() {
    if (this._started) return;
    this._started = true;
    if (this._win && typeof this._win.addEventListener === 'function') {
      this._win.addEventListener('message', this._boundOnMessage);
    }
    this._detectAndBindVideo();
    this._videoPollTimer = this._setInterval(() => this._detectAndBindVideo(), VIDEO_POLL_MS);
    this.requestSync();
  }

  destroy() {
    if (!this._started) return;
    this._started = false;
    if (this._win && typeof this._win.removeEventListener === 'function') {
      this._win.removeEventListener('message', this._boundOnMessage);
    }
    if (this._videoPollTimer) {
      this._clearInterval(this._videoPollTimer);
      this._videoPollTimer = null;
    }
    this._unbindVideo();
    this._cancelAllSeeks('destroyed');
    this._listeners.clear();
    this._userSeekListeners.clear();
    this._videoChangeListeners.clear();
  }

  requestSync() {
    this._postMessage({
      channel: PLAYER_CHANNEL,
      direction: 'to-main',
      type: 'sync',
      pathname: this._getPathname(),
    });
  }

  getVideo() {
    return this._video;
  }

  getSnapshot() {
    return {
      ...this._sample,
      interpolatedTime: this.getTime(),
      activeSeekTarget: this._activeSeek ? this._activeSeek.targetTime : null,
      pendingSeekTarget: this._pendingSeek ? this._pendingSeek.targetTime : null,
    };
  }

  /**
   * Returns content clock time in seconds, applying bounded delta interpolation
   * (!seeking && !paused && 0 <= delta < 2) and stationaryPause drift protection.
   */
  getTime() {
    const sample = this._sample;
    const video = this._video;
    const paused = this.isPaused();
    const seeking = this.isSeeking();

    if (typeof sample.time === 'number' && Number.isFinite(sample.time)) {
      if (paused && !seeking && this._stationaryPauseTime !== null) {
        return this._stationaryPauseTime;
      }

      if (
        !seeking &&
        !paused &&
        video &&
        Number.isFinite(video.currentTime) &&
        typeof sample.rawTime === 'number' &&
        Number.isFinite(sample.rawTime)
      ) {
        const delta = video.currentTime - sample.rawTime;
        if (delta >= 0 && delta < 2) {
          return sample.time + delta;
        }
      }

      return sample.time;
    }

    if (video && Number.isFinite(video.currentTime)) {
      return video.currentTime;
    }
    return 0;
  }

  /**
   * Offset between content clock and raw <video>.currentTime (content - raw).
   */
  getContentToRawOffset() {
    if (
      typeof this._sample.time === 'number' &&
      Number.isFinite(this._sample.time) &&
      typeof this._sample.rawTime === 'number' &&
      Number.isFinite(this._sample.rawTime)
    ) {
      return this._sample.time - this._sample.rawTime;
    }
    return 0;
  }

  isPaused() {
    if (this._video && typeof this._video.paused === 'boolean') {
      return this._video.paused;
    }
    return Boolean(this._sample.paused);
  }

  isSeeking() {
    const stateTransition = /SEEK|BUFFER|LOAD/i.test(String(this._sample.state || ''));
    return Boolean(
      this._sample.seeking ||
        stateTransition ||
        (this._video && this._video.seeking)
    );
  }

  onUpdate(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  onUserSeek(fn) {
    this._userSeekListeners.add(fn);
    return () => this._userSeekListeners.delete(fn);
  }

  onVideoChange(fn) {
    this._videoChangeListeners.add(fn);
    return () => this._videoChangeListeners.delete(fn);
  }

  /**
   * Enqueue a subtitle seek into the 2-slot serialized queue (activeSeek + pendingSeek).
   * Rapid presses supersede any waiting pendingSeek and chain only the latest intent.
   */
  seek(targetTime, options = {}) {
    const safeTarget = Math.max(0, Number(targetTime));
    if (!Number.isFinite(safeTarget)) {
      return Promise.resolve({ status: 'failed', targetTime: 0, reason: 'invalid-time' });
    }

    const resume =
      typeof options.resume === 'boolean' ? options.resume : !this.isPaused();

    return new Promise((resolve) => {
      const job = {
        requestId: `dlp-seek-${++this._requestSeq}`,
        targetTime: safeTarget,
        resume,
        cueId: options.cueId || null,
        startedAt: 0,
        acceptedAt: 0,
        accepted: false,
        initialTime: this.getTime(),
        sawTransition: false,
        stableSince: null,
        settleTimer: null,
        timeoutTimer: null,
        resolve,
      };

      if (this._activeSeek) {
        if (this._pendingSeek) {
          const prev = this._pendingSeek;
          this._pendingSeek = null;
          prev.resolve({
            status: 'superseded',
            targetTime: prev.targetTime,
            landedTime: this.getTime(),
          });
        }
        this._pendingSeek = job;
        return;
      }

      this._startSeekJob(job);
    });
  }

  pause() {
    const requestId = `dlp-pause-${++this._requestSeq}`;
    this._postMessage({
      channel: PLAYER_CHANNEL,
      direction: 'to-main',
      type: 'command',
      command: 'pause',
      requestId,
      pathname: this._getPathname(),
    });
  }

  resume() {
    const requestId = `dlp-resume-${++this._requestSeq}`;
    this._postMessage({
      channel: PLAYER_CHANNEL,
      direction: 'to-main',
      type: 'command',
      command: 'resume',
      requestId,
      pathname: this._getPathname(),
    });
  }

  /**
   * Direct ingestion helper (also useful for deterministic unit testing).
   */
  ingestBridgeMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'clock' && msg.snapshot) {
      this._handleClockSnapshot(msg.snapshot);
    } else if (msg.type === 'command-result') {
      this._handleCommandResult(msg);
    } else if (msg.type === 'user-seek') {
      this._handleUserSeek(msg);
    }
  }

  _onMessage(event) {
    if (this._win && event.source !== this._win) return;
    if (this._getOrigin() && event.origin !== this._getOrigin()) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.channel !== PLAYER_CHANNEL || msg.direction !== 'to-isolated') return;
    if (msg.pathname !== this._getPathname()) return;
    this.ingestBridgeMessage(msg);
  }

  _handleClockSnapshot(snapshot) {
    // Discard regressed out-of-order samples
    if (
      typeof snapshot.sampledAt === 'number' &&
      this._sample.sampledAt > 0 &&
      snapshot.sampledAt < this._sample.sampledAt &&
      snapshot.videoId === this._sample.videoId
    ) {
      return;
    }

    const prevSample = this._sample;
    const prevPaused = prevSample.paused;
    const nextPaused =
      this._video && typeof this._video.paused === 'boolean'
        ? this._video.paused
        : Boolean(snapshot.paused);
    const nextSeeking = Boolean(
      snapshot.seeking ||
        /SEEK|REBUFFER|BUFFER|LOAD/i.test(String(snapshot.state || '')) ||
        (this._video && this._video.seeking)
    );

    let incomingTime =
      typeof snapshot.time === 'number' && Number.isFinite(snapshot.time)
        ? snapshot.time
        : prevSample.time;
    const incomingRaw =
      typeof snapshot.rawTime === 'number' && Number.isFinite(snapshot.rawTime)
        ? snapshot.rawTime
        : this._video && Number.isFinite(this._video.currentTime)
          ? this._video.currentTime
          : prevSample.rawTime;

    // Exact stationaryPause guard against Hive timeline extrapolation while paused
    const isStationaryPauseDrift =
      !this._activeSeek &&
      !this._pendingSeek &&
      prevPaused &&
      nextPaused &&
      !nextSeeking &&
      typeof incomingTime === 'number' &&
      typeof prevSample.time === 'number' &&
      incomingRaw === prevSample.rawTime &&
      incomingTime > prevSample.time;

    if (isStationaryPauseDrift) {
      incomingTime = prevSample.time;
    }

    if (nextPaused && !nextSeeking) {
      if (!prevPaused || this._stationaryPauseTime === null) {
        this._stationaryPauseTime = incomingTime;
        this._stationaryPauseRawTime = incomingRaw;
      } else if (
        typeof incomingRaw === 'number' &&
        typeof this._stationaryPauseRawTime === 'number' &&
        Math.abs(incomingRaw - this._stationaryPauseRawTime) > 0.1
      ) {
        this._stationaryPauseTime = incomingTime;
        this._stationaryPauseRawTime = incomingRaw;
      } else if (
        this._activeSeek &&
        this._activeSeek.accepted &&
        typeof incomingTime === 'number' &&
        Math.abs(incomingTime - this._activeSeek.targetTime) < 0.35
      ) {
        this._stationaryPauseTime = incomingTime;
        this._stationaryPauseRawTime = incomingRaw;
      }
    } else {
      this._stationaryPauseTime = null;
      this._stationaryPauseRawTime = null;
    }

    // Implicit timeline jump detection when no extension seek is active
    if (
      !this._activeSeek &&
      !this._pendingSeek &&
      typeof prevSample.time === 'number' &&
      typeof incomingTime === 'number' &&
      prevSample.sampledAt > 0
    ) {
      const elapsedSec = Math.max(0, ((snapshot.sampledAt || this._now()) - prevSample.sampledAt) / 1000);
      const rate = this._video && Number.isFinite(this._video.playbackRate) ? Math.abs(this._video.playbackRate) : 1;
      const change = incomingTime - prevSample.time;
      if (change < -0.05 || change > elapsedSec * rate + 0.5) {
        for (const fn of this._userSeekListeners) {
          try {
            fn({ owner: 'timeline', targetTime: incomingTime });
          } catch {
            // Isolate subscriber errors
          }
        }
      }
    }

    this._sample = {
      time: incomingTime,
      duration:
        typeof snapshot.duration === 'number' && Number.isFinite(snapshot.duration)
          ? snapshot.duration
          : prevSample.duration,
      rawTime: incomingRaw,
      videoId: snapshot.videoId || prevSample.videoId,
      paused: nextPaused,
      seeking: nextSeeking,
      state: snapshot.state || prevSample.state,
      sampledAt: snapshot.sampledAt || this._now(),
      hasSession: Boolean(snapshot.hasSession || prevSample.hasSession),
    };

    if (this._activeSeek && this._activeSeek.accepted) {
      this._evaluateSettlement();
    }

    this._emitUpdate();
  }

  _startSeekJob(job) {
    this._activeSeek = job;
    job.startedAt = this._now();
    job.initialTime = this.getTime();
    job.initialRawTime =
      this._video && Number.isFinite(this._video.currentTime)
        ? this._video.currentTime
        : this._sample.rawTime;

    job.timeoutTimer = this._setTimeout(() => {
      if (this._activeSeek !== job) return;
      this._finishActiveSeek({
        status: 'timeout',
        targetTime: job.targetTime,
        landedTime: this.getTime(),
      });
    }, SEEK_TIMEOUT_MS);

    this._postMessage({
      channel: PLAYER_CHANNEL,
      direction: 'to-main',
      type: 'command',
      command: 'seek',
      requestId: job.requestId,
      time: job.targetTime,
      resume: job.resume,
      pathname: this._getPathname(),
    });
  }

  _handleCommandResult(msg) {
    const job = this._activeSeek;
    if (!job || msg.requestId !== job.requestId) return;

    if (!msg.ok) {
      const status = msg.error === 'superseded-by-user' ? 'cancelled' : 'failed';
      this._finishActiveSeek({
        status,
        targetTime: job.targetTime,
        landedTime: this.getTime(),
        reason: msg.error || 'command-rejected',
      });
      return;
    }

    job.accepted = true;
    job.acceptedAt = this._now();

    if (msg.snapshot) {
      this._handleClockSnapshot(msg.snapshot);
    }

    if (this._activeSeek === job) {
      job.settleTimer = this._setInterval(() => this._evaluateSettlement(), SETTLE_POLL_MS);
      this._evaluateSettlement();
    }
  }

  _evaluateSettlement() {
    const job = this._activeSeek;
    if (!job || !job.accepted) return;

    const now = this._now();
    const transitioning = this.isSeeking();

    if (transitioning) {
      job.sawTransition = true;
      job.stableSince = null;
      return;
    }

    if (job.stableSince === null) {
      job.stableSince = now;
      return;
    }

    if (now - job.stableSince < STABLE_NON_TRANSITION_MS) {
      return;
    }

    const currentTime = this.getTime();
    const currentRaw =
      this._video && Number.isFinite(this._video.currentTime)
        ? this._video.currentTime
        : this._sample.rawTime;
    const nearTarget = Math.abs(currentTime - job.targetTime) < 0.3;
    const closeToTarget =
      currentTime >= job.targetTime - 5.0 && currentTime <= job.targetTime + 2.0;
    const targetDelta = job.targetTime - job.initialTime;
    const isLongJump = Math.abs(targetDelta) > 2.0;
    const actualDelta = currentTime - job.initialTime;
    const movedTowardTarget =
      Math.abs(targetDelta) <= 0.1
        ? Math.abs(actualDelta) > 0.05
        : (targetDelta < 0 && actualDelta < -0.05) ||
          (targetDelta > 0 &&
            actualDelta > 0.25 &&
            Math.abs(currentTime - job.targetTime) < Math.abs(targetDelta) - 0.05);
    const movedRawWhilePaused =
      this.isPaused() &&
      typeof currentRaw === 'number' &&
      typeof job.initialRawTime === 'number' &&
      Math.abs(currentRaw - job.initialRawTime) > 0.05;
    const moved = isLongJump
      ? closeToTarget && (movedTowardTarget || movedRawWhilePaused)
      : movedTowardTarget || movedRawWhilePaused;
    const settledTransition = job.sawTransition && (closeToTarget || !isLongJump);
    const fallbackElapsed = now - job.acceptedAt >= SETTLE_FALLBACK_MS;

    if (nearTarget || moved || settledTransition || fallbackElapsed) {
      if (this.isPaused()) {
        this._stationaryPauseTime = currentTime;
        this._stationaryPauseRawTime =
          this._video && Number.isFinite(this._video.currentTime)
            ? this._video.currentTime
            : this._sample.rawTime;
      }
      this._finishActiveSeek({
        status: 'settled',
        targetTime: job.targetTime,
        landedTime: currentTime,
      });
    }
  }

  _finishActiveSeek(result) {
    const job = this._activeSeek;
    if (!job) return;
    this._activeSeek = null;

    if (job.settleTimer) {
      this._clearInterval(job.settleTimer);
      job.settleTimer = null;
    }
    if (job.timeoutTimer) {
      this._clearTimeout(job.timeoutTimer);
      job.timeoutTimer = null;
    }

    job.resolve(result);

    // Chain the single latest pending seek (never issue corrective seeks)
    if (this._pendingSeek && result.status !== 'cancelled') {
      const nextJob = this._pendingSeek;
      this._pendingSeek = null;
      this._startSeekJob(nextJob);
    }
  }

  _handleUserSeek(msg) {
    if (msg && msg.owner === 'timeline' && this._activeSeek) {
      // Internal 2-stage player adjustment while an extension seek is active: do not cancel active seek
      this._activeSeek.sawTransition = true;
      this._activeSeek.stableSince = null;
      return;
    }
    this._stationaryPauseTime = null;
    this._stationaryPauseRawTime = null;
    this._cancelAllSeeks('user-seek');
    for (const fn of this._userSeekListeners) {
      try {
        fn(msg);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  _cancelAllSeeks(reason) {
    if (this._pendingSeek) {
      const pending = this._pendingSeek;
      this._pendingSeek = null;
      pending.resolve({
        status: 'cancelled',
        targetTime: pending.targetTime,
        landedTime: this.getTime(),
        reason,
      });
    }
    if (this._activeSeek) {
      const active = this._activeSeek;
      this._activeSeek = null;
      if (active.settleTimer) this._clearInterval(active.settleTimer);
      if (active.timeoutTimer) this._clearTimeout(active.timeoutTimer);
      active.resolve({
        status: 'cancelled',
        targetTime: active.targetTime,
        landedTime: this.getTime(),
        reason,
      });
    }
  }

  _collectVideosDeep(root, out = []) {
    if (!root || typeof root.querySelectorAll !== 'function') return out;
    const direct = root.querySelectorAll('video');
    for (const v of direct) out.push(v);
    const all = root.querySelectorAll('*');
    for (const el of all) {
      if (el.shadowRoot) {
        this._collectVideosDeep(el.shadowRoot, out);
      }
    }
    return out;
  }

  _findBestVideo() {
    if (!this._doc || typeof this._doc.querySelectorAll !== 'function') return null;
    const videos = this._collectVideosDeep(this._doc);
    let best = null;
    for (const video of videos) {
      if (video.readyState > 0 || video.currentSrc || video.src) {
        best = video;
        if (!video.paused) return video;
      }
    }
    return best || videos[0] || null;
  }

  _detectAndBindVideo() {
    const nextVideo = this._findBestVideo();
    if (nextVideo === this._video) return;

    this._unbindVideo();
    this._video = nextVideo;

    if (nextVideo && typeof nextVideo.addEventListener === 'function') {
      const onPause = () => {
        if (!this.isSeeking()) {
          this._stationaryPauseTime = this.getTime();
          this._stationaryPauseRawTime = Number.isFinite(nextVideo.currentTime)
            ? nextVideo.currentTime
            : null;
        }
        this._sample.paused = true;
        this._emitUpdate();
      };
      const onPlay = () => {
        this._stationaryPauseTime = null;
        this._stationaryPauseRawTime = null;
        this._sample.paused = false;
        this._emitUpdate();
      };
      const onSeeking = () => {
        if (this._activeSeek && this._activeSeek.accepted) {
          this._activeSeek.sawTransition = true;
          this._activeSeek.stableSince = null;
        }
      };
      const onSeeked = () => {
        if (this._activeSeek && this._activeSeek.accepted) {
          this._evaluateSettlement();
        }
      };

      const bindings = [
        ['pause', onPause],
        ['play', onPlay],
        ['seeking', onSeeking],
        ['seeked', onSeeked],
      ];
      for (const [ev, handler] of bindings) {
        nextVideo.addEventListener(ev, handler);
        this._videoListeners.push([ev, handler]);
      }
    }

    for (const fn of this._videoChangeListeners) {
      try {
        fn(this._video);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  _unbindVideo() {
    if (this._video && typeof this._video.removeEventListener === 'function') {
      for (const [ev, handler] of this._videoListeners) {
        this._video.removeEventListener(ev, handler);
      }
    }
    this._videoListeners = [];
    this._video = null;
  }

  _emitUpdate() {
    const snap = this.getSnapshot();
    for (const fn of this._listeners) {
      try {
        fn(snap);
      } catch {
        // Isolate subscriber errors
      }
    }
  }
}
