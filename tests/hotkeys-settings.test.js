import test from 'node:test';
import assert from 'node:assert/strict';
import { HotkeyManager } from '../src/content/hotkeys.js';
import {
  DEFAULT_HOTKEYS,
  DEFAULT_SETTINGS,
  formatKeyCode,
  sanitizeSettings,
} from '../src/storage/settings.js';
import { DisneySubtitleAdapter } from '../src/disney/adapter.js';
import { computeNonOverlappingUpperBottomPx } from '../src/ui/overlay.js';
import { attachSidePanelPointerAutoBlur } from '../src/sidepanel/focus-guard.js';

function createFakeTarget() {
  let listener = null;
  return {
    addEventListener(type, fn, opts) {
      if (type === 'keydown') {
        assert.equal(opts.capture, true);
        listener = fn;
      }
    },
    removeEventListener() {
      listener = null;
    },
    dispatch(event) {
      if (listener) listener(event);
    },
  };
}

function makeKeyEvent(code, overrides = {}) {
  let prevented = false;
  let stopped = false;
  return {
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: 'DIV', isContentEditable: false },
    composedPath: () => [{ tagName: 'DIV', isContentEditable: false }],
    preventDefault() {
      prevented = true;
    },
    stopImmediatePropagation() {
      stopped = true;
    },
    get prevented() {
      return prevented;
    },
    get stopped() {
      return stopped;
    },
    ...overrides,
  };
}

test('HotkeyManager intercepts ONLY the 3 enabled hotkeys by event.code and never blocks Disney+ defaults', () => {
  const actions = [];
  const target = createFakeTarget();
  const mgr = new HotkeyManager({
    getHotkeys: () => DEFAULT_HOTKEYS,
    isActive: () => true,
    onAction: (action) => actions.push(action),
  });
  mgr.attach(target);

  // Match all 14 default hotkeys (3 seek + 2 bookmark + 2 hide toggle + 2 vertical pos + 5 sync) regardless of IME key value
  const eComma = makeKeyEvent('Comma', { key: 'Process' });
  const eSlash = makeKeyEvent('Slash', { key: '/' });
  const ePeriod = makeKeyEvent('Period', { key: '.' });
  const eBookmark = makeKeyEvent('KeyB', { key: 'ㅠ' });
  const eBookmarkFilter = makeKeyEvent('KeyV', { key: 'ㅍ' });
  const eSemi = makeKeyEvent('Semicolon', { key: ';' });
  const eQuote = makeKeyEvent('Quote', { key: "'" });
  const eUp = makeKeyEvent('KeyO', { key: 'ㅐ' });
  const eDown = makeKeyEvent('KeyL', { key: 'ㅣ' });
  const eBLeft = makeKeyEvent('BracketLeft', { key: '[' });
  const eBRight = makeKeyEvent('BracketRight', { key: ']' });
  const eMinus = makeKeyEvent('Minus', { key: '-' });
  const eEqual = makeKeyEvent('Equal', { key: '=' });
  const eReset = makeKeyEvent('Backslash', { key: '\\' });
  for (const ev of [eComma, eSlash, ePeriod, eBookmark, eBookmarkFilter, eSemi, eQuote, eUp, eDown, eBLeft, eBRight, eMinus, eEqual, eReset]) {
    target.dispatch(ev);
    assert.equal(ev.prevented, true);
    assert.equal(ev.stopped, true);
  }

  assert.deepEqual(actions, [
    'previous',
    'repeat',
    'next',
    'toggleBookmark',
    'toggleBookmarkFilter',
    'togglePrimaryHide',
    'toggleSecondaryHide',
    'moveSubtitlesUp',
    'moveSubtitlesDown',
    'syncBack01',
    'syncForward01',
    'syncBack001',
    'syncForward001',
    'syncReset',
  ]);

  // Must NEVER block Space, ArrowLeft, ArrowRight, KeyF, KeyM
  for (const disneyKey of ['Space', 'ArrowLeft', 'ArrowRight', 'KeyF', 'KeyM']) {
    const ev = makeKeyEvent(disneyKey);
    target.dispatch(ev);
    assert.equal(ev.prevented, false, `Must not preventDefault on ${disneyKey}`);
    assert.equal(ev.stopped, false, `Must not stopImmediatePropagation on ${disneyKey}`);
  }
  assert.equal(actions.length, 14);

  // Ignore Shadow DOM <input> inside composedPath
  const shadowInputEvent = makeKeyEvent('Comma', {
    target: { tagName: 'DIV', isContentEditable: false },
    composedPath: () => [{ tagName: 'INPUT', isContentEditable: false }],
  });
  target.dispatch(shadowInputEvent);
  assert.equal(shadowInputEvent.prevented, false);
  assert.equal(actions.length, 14);

  // Ignore while recording mode is active
  mgr.setRecording(true);
  const recEvent = makeKeyEvent('BracketLeft');
  target.dispatch(recEvent);
  assert.equal(recEvent.prevented, false);
  assert.equal(actions.length, 14);
});

test('HotkeyManager blocks event.repeat on toggles and throttles rapid OS repeat on seek keys to prevent 2-cue skips', () => {
  let fakeNow = 1000;
  const actions = [];
  const target = createFakeTarget();
  const mgr = new HotkeyManager({
    getHotkeys: () => DEFAULT_HOTKEYS,
    isActive: () => true,
    onAction: (action) => actions.push(action),
    now: () => fakeNow,
  });
  mgr.attach(target);

  // Initial press on Period (next) fires immediately
  target.dispatch(makeKeyEvent('Period', { repeat: false }));
  assert.equal(actions.length, 1);

  // Queued OS repeat within 220ms (e.g. during a video decode frame hitch) is intercepted but suppressed
  fakeNow += 80;
  const burstRepeat = makeKeyEvent('Period', { repeat: true });
  target.dispatch(burstRepeat);
  assert.equal(burstRepeat.prevented, true);
  assert.equal(actions.length, 1);

  // Deliberate key hold past 220ms steps cleanly
  fakeNow += 160;
  target.dispatch(makeKeyEvent('Period', { repeat: true }));
  assert.equal(actions.length, 2);

  // Distinct non-repeat taps always fire immediately with zero throttle delay
  fakeNow += 40;
  target.dispatch(makeKeyEvent('Period', { repeat: false }));
  assert.equal(actions.length, 3);

  // Toggle hotkeys never re-fire on event.repeat regardless of hold duration
  target.dispatch(makeKeyEvent('Semicolon', { repeat: false }));
  fakeNow += 500;
  const repeatToggle = makeKeyEvent('Semicolon', { repeat: true });
  target.dispatch(repeatToggle);
  assert.equal(repeatToggle.prevented, true);

  // Rhythm On/Off default hotkey (KeyN) triggers once and ignores key-hold repeat
  target.dispatch(makeKeyEvent('KeyN', { repeat: false }));
  fakeNow += 500;
  const repeatRhythm = makeKeyEvent('KeyN', { repeat: true });
  target.dispatch(repeatRhythm);
  assert.equal(repeatRhythm.prevented, true);
  assert.deepEqual(actions, ['next', 'next', 'next', 'togglePrimaryHide', 'toggleRhythm']);
});

test('Settings sanitization clamps ranges, normalizes HEX, and formats key codes', () => {
  const sanitized = sanitizeSettings({
    primary: {
      hidden: true,
      verticalPos: 150,
      scale: 9.9,
      color: '#abc',
      weightLevel: 99,
      shadowLevel: -5,
      bgOpacity: 120,
      lineWrap: 'single',
    },
  });

  assert.equal(sanitized.enabled, true);
  assert.equal(sanitizeSettings({ enabled: false }).enabled, false);
  assert.equal(sanitized.primary.hidden, true);
  assert.equal(sanitized.primary.verticalPos, 90);
  assert.equal(sanitized.primary.scale, 2.5);
  assert.equal(sanitized.primary.color, '#aabbcc');
  assert.equal(sanitized.primary.weightLevel, 5);
  assert.equal(sanitized.primary.shadowLevel, 0);
  assert.equal(sanitized.primary.bgOpacity, 100);
  assert.equal(sanitized.primary.lineWrap, 'single');
  assert.equal(sanitized.secondary.scale, DEFAULT_SETTINGS.secondary.scale);
  assert.equal(formatKeyCode('Comma'), ',');
  assert.equal(formatKeyCode('KeyJ'), 'J');
  assert.equal(formatKeyCode('Digit3'), '3');
});

test('DisneySubtitleAdapter resolves composite language|label|forced preference keys accurately', async () => {
  const masterUrl = 'https://cdn.disneyplus.com/t/master.m3u8';
  const enNormalUrl = 'https://cdn.disneyplus.com/t/en.m3u8';
  const enCcUrl = 'https://cdn.disneyplus.com/t/en_cc.m3u8';
  const segUrl = 'https://cdn.disneyplus.com/t/seg0.vtt';

  const master = [
    '#EXTM3U',
    `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",URI="${enNormalUrl}"`,
    `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English [CC]",LANGUAGE="en",CHARACTERISTICS="public.accessibility.transcribes-spoken-dialog",URI="${enCcUrl}"`,
  ].join('\n');

  const adapter = new DisneySubtitleAdapter({
    windowRef: { addEventListener() {}, removeEventListener() {} },
    getPathname: () => '/play/abc',
    getOrigin: () => 'https://www.disneyplus.com',
    postMessage: () => {},
    fetchResource: async (url) => {
      if (url.endsWith('.m3u8')) return `#EXTM3U\n#EXTINF:5.0,\n${segUrl}`;
      return 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello world';
    },
  });

  adapter.setPreferences({ primary: 'en|English [CC]|', secondary: 'none' });
  adapter.start();
  adapter.ingestNetworkMessage({
    type: 'capture',
    generation: 1,
    kind: 'master',
    url: masterUrl,
    text: master,
  });

  await new Promise((r) => setTimeout(r, 25));
  const state = adapter.getState();
  assert.equal(state.primary.track.label, 'English [CC]');
  assert.equal(state.primary.cues.length, 1);
  assert.equal(state.secondary.track, null);
});

test('computeNonOverlappingUpperBottomPx pushes upper subtitle above lower subtitle with clean gap', () => {
  // Viewport height = 1000px
  // Already spaced by 20px (>= 10px min gap): no adjustment needed
  assert.equal(
    computeNonOverlappingUpperBottomPx({
      viewportHeight: 1000,
      lowerTop: 820,
      upperBottom: 800,
      upperHeight: 40,
    }),
    null
  );

  // Overlapping (upperBottom 850 > lowerTop 820): push upper bottom to 1000 - 820 + 10 = 190px
  assert.equal(
    computeNonOverlappingUpperBottomPx({
      viewportHeight: 1000,
      lowerTop: 820,
      upperBottom: 850,
      upperHeight: 40,
    }),
    190
  );

  // Clamp near top of viewport so upper subtitle never overflows off-screen
  assert.equal(
    computeNonOverlappingUpperBottomPx({
      viewportHeight: 1000,
      lowerTop: 40,
      upperBottom: 60,
      upperHeight: 50,
    }),
    938 // 1000 - 50 - 12
  );
});

test('attachSidePanelPointerAutoBlur blurs pointer-activated controls while preserving keyboard nav and text inputs', () => {
  const createBus = () => {
    const map = new Map();
    return {
      addEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        if (!map.has(key)) map.set(key, new Set());
        map.get(key).add(fn);
      },
      removeEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        map.get(key)?.delete(fn);
      },
      emit(type, event = {}, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        for (const fn of map.get(key) || []) fn(event);
      },
    };
  };

  const docBus = createBus();
  const winBus = createBus();
  const doc = {
    activeElement: null,
    addEventListener: docBus.addEventListener,
    removeEventListener: docBus.removeEventListener,
  };
  const win = {
    addEventListener: winBus.addEventListener,
    removeEventListener: winBus.removeEventListener,
  };

  const makeEl = (tagName, type = '') => {
    const el = {
      tagName,
      type,
      blurred: 0,
      blur() {
        this.blurred += 1;
        if (doc.activeElement === this) doc.activeElement = null;
      },
      closest(selector) {
        const parts = selector.split(',').map((s) => s.trim().toLowerCase());
        const tag = tagName.toLowerCase();
        const t = type.toLowerCase();
        for (const part of parts) {
          if (part === tag) return el;
          const m = /^([a-z]+)\[type="([^"]+)"\]$/.exec(part);
          if (m && m[1] === tag && m[2] === t) return el;
        }
        return null;
      },
    };
    return el;
  };

  const detach = attachSidePanelPointerAutoBlur(doc, win);

  // 1) Mouse click on a button / switch blurs it immediately
  const switchBtn = makeEl('BUTTON', 'button');
  doc.activeElement = switchBtn;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: switchBtn, detail: 1 }, false);
  assert.equal(switchBtn.blurred, 1);
  assert.equal(doc.activeElement, null);

  // 2) Label-forwarded synthetic click (detail === 0 after pointerdown) blurs checkbox/switch
  const checkbox = makeEl('INPUT', 'checkbox');
  doc.activeElement = checkbox;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: checkbox, detail: 0 }, false);
  assert.equal(checkbox.blurred, 1);
  assert.equal(doc.activeElement, null);

  // 3) Keyboard Tab + Enter activation (detail === 0, keyboard modality) preserves focus
  const subTabBtn = makeEl('BUTTON', 'button');
  doc.activeElement = subTabBtn;
  docBus.emit('keydown', { key: 'Tab' }, true);
  docBus.emit('click', { target: subTabBtn, detail: 0 }, false);
  assert.equal(subTabBtn.blurred, 0);
  assert.equal(doc.activeElement, subTabBtn);

  // 4) Modifier-only key (Alt) before pointer click does NOT block auto-blur
  const starBtn = makeEl('BUTTON', 'button');
  doc.activeElement = starBtn;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('keydown', { key: 'Alt' }, true);
  docBus.emit('click', { target: starBtn, detail: 0 }, false);
  assert.equal(starBtn.blurred, 1);

  // 5) <select> does NOT blur on click (keeps native menu open), blurs on pointer change,
  //    and preserves focus on keyboard change
  const langSelect = makeEl('SELECT');
  doc.activeElement = langSelect;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: langSelect, detail: 1 }, false);
  assert.equal(langSelect.blurred, 0);
  docBus.emit('change', { target: langSelect }, false);
  assert.equal(langSelect.blurred, 1);
  assert.equal(doc.activeElement, null);

  doc.activeElement = langSelect;
  docBus.emit('keydown', { key: 'ArrowDown' }, true);
  docBus.emit('change', { target: langSelect }, false);
  assert.equal(langSelect.blurred, 1);
  assert.equal(doc.activeElement, langSelect);

  // 6) Range slider blurs on pointerup release (even when dragged and returned to same value)
  const rangeInput = makeEl('INPUT', 'range');
  doc.activeElement = rangeInput;
  docBus.emit('pointerdown', {}, true);
  winBus.emit('pointerup', {}, false);
  assert.equal(rangeInput.blurred, 1);
  assert.equal(doc.activeElement, null);

  // 7) Text & password inputs are never auto-blurred
  const textInput = makeEl('INPUT', 'text');
  doc.activeElement = textInput;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: textInput, detail: 1 }, false);
  docBus.emit('change', { target: textInput }, false);
  winBus.emit('pointerup', {}, false);
  assert.equal(textInput.blurred, 0);
  assert.equal(doc.activeElement, textInput);

  // 8) Clicking a button that already moved focus to a text input does NOT blur the input
  const findBtn = makeEl('BUTTON', 'button');
  doc.activeElement = textInput;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: findBtn, detail: 1 }, false);
  assert.equal(findBtn.blurred, 0);
  assert.equal(textInput.blurred, 0);
  assert.equal(doc.activeElement, textInput);

  // 9) Detach cleanly removes listeners
  detach();
  const afterBtn = makeEl('BUTTON', 'button');
  doc.activeElement = afterBtn;
  docBus.emit('pointerdown', {}, true);
  docBus.emit('click', { target: afterBtn, detail: 1 }, false);
  assert.equal(afterBtn.blurred, 0);
});
