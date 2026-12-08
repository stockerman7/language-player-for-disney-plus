// Zero-dependency Gemini Interactions API REST client for connection testing
// and multimodal audio-to-subtitle alignment.

import {
  alignWordsToCandidates,
  buildAlignmentPrompt,
  extractInteractionText,
  parseAlignmentResponse,
} from '../core/ai-sync.js';
import {
  buildChunkAnalysisPrompt,
  buildWordLookupPrompt,
  CHUNK_RESPONSE_SCHEMA,
  parseChunkBatchResponse,
  parseWordLookupResponse,
  WORD_LOOKUP_SCHEMA,
} from '../core/chunk-engine.js';
import { t } from '../core/i18n.js';

const BASE_V1BETA = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const API_REVISION = '2026-05-20';
const REQUEST_TIMEOUT_MS = 25000;
const TRANSCRIBE_FALLBACK_MODEL = 'gemini-3.6-flash';

function formatApiError(status, bodyText) {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText);
    detail = parsed?.error?.message || parsed?.message || '';
  } catch {
    detail = String(bodyText || '').slice(0, 140);
  }

  const suffix = detail ? `: ${detail}` : '';
  if (status === 401 || status === 403) {
    return t('errApiAuth', [status, suffix], 'API key authentication failed ($1)$2');
  }
  if (status === 400) {
    return t('errApiBadRequest', [suffix], 'Bad request (400)$1');
  }
  if (status === 404) {
    return t('errApiNotFound', [status, suffix], 'Selected model not found ($1)$2');
  }
  if (status === 429) {
    return t('errApiRateLimit', [suffix], 'Rate limit exceeded (429)$1');
  }
  return t('errApiGeneric', [status, suffix], 'Gemini API error ($1)$2');
}

async function callInteractionsApi(
  apiKey,
  _model,
  body,
  timeoutMs = REQUEST_TIMEOUT_MS,
  externalSignal = null
) {
  if (externalSignal && externalSignal.aborted) {
    return { ok: false, status: 0, aborted: true, error: t('errReqAborted', undefined, 'Request was cancelled.') };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(BASE_V1BETA, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Api-Revision': API_REVISION,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);

    const text = await res.text();
    if (!res.ok) {
      let retryAfterMs = 0;
      const ra = res.headers ? res.headers.get('retry-after') : null;
      if (ra) {
        const sec = Number(ra);
        if (Number.isFinite(sec) && sec > 0) {
          retryAfterMs = Math.min(30000, Math.round(sec * 1000));
        }
      }
      return {
        ok: false,
        status: res.status,
        retryAfterMs,
        error: formatApiError(res.status, text),
      };
    }

    const json = JSON.parse(text);
    return { ok: true, status: res.status, data: json };
  } catch (err) {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    if (externalSignal && externalSignal.aborted) {
      return { ok: false, status: 0, aborted: true, error: t('errReqAborted', undefined, 'Request was cancelled.') };
    }
    if (err && err.name === 'AbortError') {
      return {
        ok: false,
        status: 0,
        aborted: !timedOut,
        error: timedOut
          ? t('errReqTimeout', undefined, 'Gemini API request timed out.')
          : t('errReqAborted', undefined, 'Request was cancelled.'),
      };
    }
    return {
      ok: false,
      status: 0,
      error: t('errNetwork', [String(err && err.message ? err.message : err)], 'Network error: $1'),
    };
  }
}

export async function testGeminiConnection({ apiKey, model }) {
  const trimmedKey = String(apiKey || '').trim();
  if (!trimmedKey) {
    return { ok: false, error: t('apiFeedbackEnterKey', undefined, 'Please enter your Gemini API key first.') };
  }

  const startedAt = Date.now();

  // gemini-3.5-transcribe is audio-only; verify key with lightweight flash-lite probe models
  const probeModels =
    model === 'gemini-3.5-transcribe'
      ? ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.6-flash']
      : [model];

  let lastRes = null;
  for (const probeModel of probeModels) {
    const res = await callInteractionsApi(
      trimmedKey,
      probeModel,
      {
        model: probeModel,
        store: false,
        input: 'Reply with OK.',
      },
      15000
    );

    const latencyMs = Date.now() - startedAt;
    if (res.ok) {
      const reply = extractInteractionText(res.data);
      return {
        ok: true,
        model,
        latencyMs,
        reply: reply.slice(0, 40) || 'OK',
      };
    }

    lastRes = { ok: false, error: res.error, latencyMs };
    if (res.status !== 503 && res.status !== 500) {
      return lastRes;
    }
  }

  return lastRes || { ok: false, error: t('apiFeedbackTestFail', undefined, 'Connection test failed.') };
}

function sliceUtf8Bytes(str, startIndex, endIndex) {
  if (typeof str !== 'string' || !Number.isFinite(startIndex) || !Number.isFinite(endIndex)) {
    return '';
  }
  try {
    const bytes = new TextEncoder().encode(str);
    return new TextDecoder().decode(bytes.slice(startIndex, endIndex)).trim();
  } catch {
    return str.slice(startIndex, endIndex).trim();
  }
}

export function extractTranscribeWords(responseJson) {
  if (!responseJson || typeof responseJson !== 'object') return [];
  const words = [];
  const containers = [
    ...(Array.isArray(responseJson.steps) ? responseJson.steps : []),
    ...(Array.isArray(responseJson.outputs) ? responseJson.outputs : []),
  ];

  for (const item of containers) {
    if (!item || typeof item !== 'object') continue;
    const parts = Array.isArray(item.content) ? item.content : [item];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      if (Array.isArray(part.words)) {
        words.push(...part.words);
      }
      if (Array.isArray(part.annotations)) {
        for (const ann of part.annotations) {
          if (!ann || typeof ann !== 'object') continue;
          const hasTiming =
            ann.start_offset !== undefined ||
            ann.startOffset !== undefined ||
            ann.start !== undefined ||
            ann.start_time !== undefined ||
            ann.startTime !== undefined;
          if (!hasTiming) continue;

          const wordText =
            ann.text ||
            ann.word ||
            (typeof part.text === 'string' &&
            typeof ann.start_index === 'number' &&
            typeof ann.end_index === 'number'
              ? sliceUtf8Bytes(part.text, ann.start_index, ann.end_index)
              : '');
          if (wordText) {
            words.push({
              ...ann,
              text: wordText,
            });
          }
        }
      }
    }
  }
  return words;
}

export async function analyzeAudioForSync({
  apiKey,
  model,
  wavBase64,
  mimeType = 'audio/wav',
  clipDurationSec,
  candidates,
}) {
  const trimmedKey = String(apiKey || '').trim();
  if (!trimmedKey) {
    return { ok: false, error: t('errAiNeedKeyFirst', undefined, 'Please enter and save your Gemini API key in the API tab first.') };
  }

  let transcribeFallbackReason = '';

  if (model === 'gemini-3.5-transcribe') {
    const res = await callInteractionsApi(trimmedKey, model, {
      model,
      store: false,
      input: [
        {
          type: 'audio',
          data: wavBase64,
          mime_type: mimeType,
        },
      ],
      generation_config: {
        transcription_config: {
          mode: {
            type: 'verbatim',
            timestamp_granularities: ['word'],
          },
        },
      },
    });

    if (res.ok) {
      const words = extractTranscribeWords(res.data);
      let matches = alignWordsToCandidates(words, candidates);
      if (matches.length === 0) {
        const rawText = extractInteractionText(res.data);
        matches = parseAlignmentResponse(rawText);
      }
      if (matches.length > 0) {
        return { ok: true, matches, usedModel: 'gemini-3.5-transcribe', source: 'transcribe' };
      }
      // If transcribe produced no direct lexical match (e.g., paraphrased/translated subtitles),
      // fall through seamlessly to multimodal alignment using the same audio clip!
      transcribeFallbackReason = 'no-direct-word-match';
    } else if (res.status !== 503 && res.status !== 500 && res.status !== 404) {
      return res;
    } else {
      transcribeFallbackReason = `status-${res.status}`;
    }
  }

  const prompt = buildAlignmentPrompt(candidates, clipDurationSec);
  // Prevent cross-model quota bleed: transcribe falls back to 1 multimodal model;
  // an explicitly selected multimodal model calls ONLY that chosen model.
  const candidatesToTry =
    model === 'gemini-3.5-transcribe' ? [TRANSCRIBE_FALLBACK_MODEL] : [model];
  let lastRes = null;

  for (let i = 0; i < candidatesToTry.length; i++) {
    const tryModel = candidatesToTry[i];
    const res = await callInteractionsApi(trimmedKey, tryModel, {
      model: tryModel,
      store: false,
      input: [
        { type: 'text', text: prompt },
        { type: 'audio', data: wavBase64, mime_type: mimeType },
      ],
    });

    if (res.ok) {
      const rawText = extractInteractionText(res.data);
      const matches = parseAlignmentResponse(rawText);
      return {
        ok: true,
        matches,
        rawText,
        usedModel: tryModel,
        source: 'multimodal',
        fallbackFrom: transcribeFallbackReason ? 'gemini-3.5-transcribe' : '',
      };
    }

    lastRes = res;
    if (res.status !== 503 && res.status !== 500) {
      return res;
    }
  }

  return (
    lastRes || {
      ok: false,
      error: t('errServerBusy', undefined, 'Gemini servers are temporarily busy. Please try again shortly.'),
    }
  );
}

function abortableDelay(ms, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Analyze a batch of English subtitle cues for multi-word chunks using Gemini Interactions API.
 * Retries transient errors (429 / 5xx / timeout / network) at most ONCE to prevent quota burn
 * during server overload spikes (e.g., 503 high demand).
 */
export async function analyzeChunkBatch({
  apiKey,
  model = 'gemini-3.5-flash-lite',
  cues,
  signal = null,
}) {
  const trimmedKey = String(apiKey || '').trim();
  if (!trimmedKey) {
    return { ok: false, status: 0, error: t('errChunkKeyUnset', undefined, 'Chunk API key is not configured.') };
  }
  if (!Array.isArray(cues) || cues.length === 0) {
    return { ok: true, chunksByCueId: {}, usedModel: model };
  }

  const prompt = buildChunkAnalysisPrompt(cues);
  const maxRetries = 1;
  let lastError = t('errChunkReqFail', undefined, 'Chunk analysis request failed.');
  let lastStatus = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal && signal.aborted) {
      return { ok: false, status: 0, aborted: true, error: t('errChunkAborted', undefined, 'Chunk analysis was cancelled.') };
    }

    const res = await callInteractionsApi(
      trimmedKey,
      model,
      {
        model,
        store: false,
        input: prompt,
        response_mime_type: 'application/json',
        response_format: CHUNK_RESPONSE_SCHEMA,
        generation_config: {
          temperature: 0.1,
        },
      },
      35000,
      signal
    );

    if (res.aborted) {
      return { ok: false, status: 0, aborted: true, error: res.error };
    }

    if (res.ok) {
      const rawText = extractInteractionText(res.data);
      const parsed = parseChunkBatchResponse(rawText, cues);
      if (parsed.ok) {
        return {
          ok: true,
          chunksByCueId: parsed.chunksByCueId,
          usedModel: model,
        };
      }
      lastError = parsed.error || t('errChunkParse', undefined, 'Failed to parse chunk JSON response.');
      lastStatus = 0;
    } else {
      lastError = res.error || lastError;
      lastStatus = Number(res.status || 0);
      // Do not retry permanent client/auth errors
      if (lastStatus === 400 || lastStatus === 401 || lastStatus === 403 || lastStatus === 404) {
        return { ok: false, status: lastStatus, error: lastError };
      }
      // On 429 Rate Limit: wait cleanly once (respecting Retry-After or 4.5s) rather than hammering the quota
      if (lastStatus === 429) {
        if (attempt >= 1) {
          return { ok: false, status: 429, rateLimited: true, error: lastError };
        }
        const waitMs = Math.max(4500, Math.min(12000, Number(res.retryAfterMs) || 4500));
        const waited = await abortableDelay(waitMs, signal);
        if (!waited) {
          return { ok: false, status: 0, aborted: true, error: t('errChunkAborted', undefined, 'Chunk analysis was cancelled.') };
        }
        continue;
      }
    }

    if (attempt < maxRetries) {
      const waitMs = lastStatus >= 500 ? 2500 : 1200;
      const waited = await abortableDelay(waitMs, signal);
      if (!waited) {
        return { ok: false, status: 0, aborted: true, error: t('errChunkAborted', undefined, 'Chunk analysis was cancelled.') };
      }
    }
  }

  return {
    ok: false,
    status: lastStatus,
    rateLimited: lastStatus === 429,
    serverOverloaded: lastStatus >= 500,
    error: lastError,
  };
}

/**
 * On-demand single-word contextual English definition for intentional Alt/Option + Hover.
 * Fast, lightweight (~65 total tokens), zero retry spam on 429.
 */
export async function lookupWordMeaning({
  apiKey,
  model = 'gemini-3.5-flash-lite',
  word,
  sentence = '',
  signal = null,
}) {
  const trimmedKey = String(apiKey || '').trim();
  const cleanWord = String(word || '').trim();
  if (!trimmedKey) {
    return { ok: false, noApiKey: true, error: t('errChunkKeyUnset', undefined, 'Chunk API key is not configured.') };
  }
  if (!cleanWord) {
    return { ok: false, error: t('errWordEmpty', undefined, 'No word provided for lookup.') };
  }

  const res = await callInteractionsApi(
    trimmedKey,
    model,
    {
      model,
      store: false,
      input: buildWordLookupPrompt(cleanWord, sentence),
      response_mime_type: 'application/json',
      response_format: WORD_LOOKUP_SCHEMA,
      generation_config: {
        temperature: 0.1,
      },
    },
    10000,
    signal
  );

  if (!res.ok) {
    return {
      ok: false,
      status: res.status || 0,
      aborted: Boolean(res.aborted),
      error: res.error || t('errWordFail', undefined, 'Failed to look up word meaning.'),
    };
  }

  const rawText = extractInteractionText(res.data);
  const parsed = parseWordLookupResponse(rawText, cleanWord);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  return {
    ok: true,
    baseForm: parsed.baseForm,
    meaningEn: parsed.meaningEn,
    usedModel: model,
  };
}
