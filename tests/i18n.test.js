import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { t, getUiLanguage, applyDocumentI18n } from '../src/core/i18n.js';
import { GEMINI_MODELS, CHUNK_MODELS } from '../src/storage/settings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
}

function collectFiles(dir, exts) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

function withMockChromeI18n(catalog, uiLang, fn) {
  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    i18n: {
      getUILanguage: () => uiLang,
      getMessage: (key, subs) => {
        const entry = catalog[key];
        if (!entry || typeof entry.message !== 'string') return '';
        let msg = entry.message;
        if (subs !== undefined) {
          const arr = Array.isArray(subs) ? subs : [subs];
          arr.forEach((v, idx) => {
            msg = msg.split(`$${idx + 1}`).join(String(v));
          });
        }
        return msg;
      },
    },
  };
  try {
    return fn();
  } finally {
    if (prevChrome === undefined) {
      delete globalThis.chrome;
    } else {
      globalThis.chrome = prevChrome;
    }
  }
}

test('t() formats fallback strings and positional substitutions outside Chrome', () => {
  assert.equal(t('anyMissingKey', null, 'Simple fallback'), 'Simple fallback');
  assert.equal(
    t('toastSyncStep', ['+0.10s', '+0.30s'], 'Subtitle sync $1 (Total $2)'),
    'Subtitle sync +0.10s (Total +0.30s)'
  );
  assert.equal(t('onlyKeyFallback'), 'onlyKeyFallback');
  assert.equal(getUiLanguage(), 'en');
});

test('t() and settings model getters dynamically switch between English and Korean via chrome.i18n', () => {
  const en = readJson('_locales/en/messages.json');
  const ko = readJson('_locales/ko/messages.json');

  withMockChromeI18n(en, 'en-US', () => {
    assert.equal(getUiLanguage(), 'en-US');
    assert.equal(t('tabSubtitles'), 'Subtitles');
    assert.equal(t('toastSyncStep', ['+0.10s', '+0.20s']), 'Subtitle sync +0.10s (Total +0.20s)');
    assert.match(GEMINI_MODELS[0].label, /Default/);
    assert.match(CHUNK_MODELS[0].label, /Default/);
  });

  withMockChromeI18n(ko, 'ko', () => {
    assert.equal(getUiLanguage(), 'ko');
    assert.equal(t('tabSubtitles'), '자막');
    assert.equal(t('toastSyncStep', ['+0.10s', '+0.20s']), '자막 싱크 +0.10s (누적 +0.20s)');
    assert.match(GEMINI_MODELS[0].label, /기본/);
    assert.match(CHUNK_MODELS[0].label, /기본/);
  });
});

test('applyDocumentI18n hydrates text, title, aria-label, placeholder, and <html lang>', () => {
  const ko = readJson('_locales/ko/messages.json');

  const makeEl = (attrs) => {
    const map = new Map(Object.entries(attrs));
    return {
      textContent: '',
      title: '',
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      setAttribute: (k, v) => map.set(k, v),
    };
  };

  const tabEl = makeEl({ 'data-i18n': 'tabSubtitles' });
  const titleEl = makeEl({ 'data-i18n-title': 'hdrAiSyncTitle' });
  const ariaEl = makeEl({ 'data-i18n-aria-label': 'hdrAiChunkAria' });
  const inputEl = makeEl({ 'data-i18n-placeholder': 'subFindPlaceholder' });

  const fakeDoc = {
    documentElement: { lang: 'en' },
    querySelectorAll(sel) {
      if (sel === '[data-i18n]') return [tabEl];
      if (sel === '[data-i18n-title]') return [titleEl];
      if (sel === '[data-i18n-aria-label]') return [ariaEl];
      if (sel === '[data-i18n-placeholder]') return [inputEl];
      return [];
    },
  };

  withMockChromeI18n(ko, 'ko-KR', () => {
    applyDocumentI18n(fakeDoc);
  });

  assert.equal(fakeDoc.documentElement.lang, 'ko');
  assert.equal(tabEl.textContent, ko.tabSubtitles.message);
  assert.equal(titleEl.title, ko.hdrAiSyncTitle.message);
  assert.equal(ariaEl.getAttribute('aria-label'), ko.hdrAiChunkAria.message);
  assert.equal(inputEl.getAttribute('placeholder'), ko.subFindPlaceholder.message);
});

test('locale catalogs have 1:1 key & placeholder parity and cover every referenced key', () => {
  const manifest = readJson('manifest.json');
  assert.equal(manifest.default_locale, 'en');

  const en = readJson('_locales/en/messages.json');
  const ko = readJson('_locales/ko/messages.json');

  const enKeys = Object.keys(en).sort();
  const koKeys = Object.keys(ko).sort();
  assert.deepEqual(enKeys, koKeys, 'EN and KO catalogs must define the exact same keys');

  for (const key of enKeys) {
    assert.match(key, /^[A-Za-z0-9_@]+$/, `Invalid Chrome i18n key name "${key}"`);
    assert.equal(typeof en[key].message, 'string', `en.${key} must have a string message`);
    assert.equal(typeof ko[key].message, 'string', `ko.${key} must have a string message`);
    assert.ok(en[key].message.length > 0, `en.${key} must be non-empty`);
    assert.ok(ko[key].message.length > 0, `ko.${key} must be non-empty`);

    // Guard against Chromium MessageBundle::ReplaceVariables parsing `$VAR$` (e.g. `$2$3` -> `$2$`)
    // as an undefined named placeholder when loading manifest.json.
    for (const [localeName, entry] of [
      ['en', en[key]],
      ['ko', ko[key]],
    ]) {
      const msg = entry.message;
      const definedPlaceholders = new Set(
        Object.keys(entry.placeholders || {}).map((k) => k.toLowerCase())
      );
      for (const m of msg.matchAll(/\$([A-Za-z0-9_@]+)\$/g)) {
        const varName = m[1].toLowerCase();
        assert.ok(
          definedPlaceholders.has(varName),
          `${localeName}.${key}: Chrome parses "$${m[1]}$" as undefined placeholder variable in "${msg}"`
        );
      }
      assert.doesNotMatch(
        msg,
        /\$[1-9][0-9]/,
        `${localeName}.${key}: positional placeholder immediately followed by digit in "${msg}"`
      );
    }

    const enPh = [...new Set(en[key].message.match(/\$\d+/g) || [])].sort();
    const koPh = [...new Set(ko[key].message.match(/\$\d+/g) || [])].sort();
    assert.deepEqual(enPh, koPh, `Placeholder mismatch for key "${key}"`);
  }

  const referenced = new Set();
  const manifestRaw = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
  for (const m of manifestRaw.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
    referenced.add(m[1]);
  }

  const srcFiles = collectFiles(path.join(ROOT, 'src'), ['.js', '.html']);
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const m of content.matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+)['"]/g)) {
      referenced.add(m[1]);
    }
    for (const m of content.matchAll(/data-i18n(?:-[a-z-]+)?=['"]([A-Za-z0-9_]+)['"]/g)) {
      referenced.add(m[1]);
    }
  }

  for (const key of referenced) {
    assert.ok(Object.hasOwn(en, key), `Referenced key "${key}" missing from _locales/en/messages.json`);
    assert.ok(Object.hasOwn(ko, key), `Referenced key "${key}" missing from _locales/ko/messages.json`);
  }
});
