import { config, aiConfigured } from '../config.js';
import { geminiModel } from '../settings.js';
import { ApiError } from '../lib/errors.js';

// Thin wrapper around the Gemini REST API. The API key only ever lives on the server
// and is sent in a header, never in a URL or to the browser.
export async function generate({ system, contents, json = false, temperature = 0.3, maxOutputTokens = 8192 }) {
  if (!aiConfigured()) {
    throw new ApiError(503, 'AI_NOT_CONFIGURED', 'AI features are not set up on this server yet. Please contact the administrator.');
  }
  const model = geminiModel();
  const url = config.gemini.apiBase + '/models/' + encodeURIComponent(model) + ':generateContent';
  const body = {
    contents,
    generationConfig: { temperature, maxOutputTokens, ...(json ? { responseMimeType: 'application/json' } : {}) },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.gemini.timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': config.gemini.apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw new ApiError(504, 'AI_TIMEOUT', 'The AI took too long to respond. Please try again.');
    console.error('[gemini] network error:', e?.message);
    throw new ApiError(502, 'AI_UNAVAILABLE', 'Could not reach the AI service. Please try again shortly.');
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    // handled below
  }

  if (!res.ok) {
    const message = data?.error?.message ? String(data.error.message).slice(0, 300) : 'HTTP ' + res.status;
    console.error('[gemini] request failed (' + res.status + '): ' + message);
    if (res.status === 429) throw new ApiError(503, 'AI_BUSY', 'The AI service is busy right now. Please try again in a minute.');
    throw new ApiError(502, 'AI_UNAVAILABLE', 'The AI service could not complete this request. Please try again.');
  }

  const blocked = data?.promptFeedback?.blockReason;
  if (blocked) {
    throw new ApiError(422, 'AI_BLOCKED', 'The AI could not process this document because of its content safety rules.');
  }
  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts || []).map((p) => (typeof p.text === 'string' ? p.text : '')).join('').trim();
  if (!text) {
    if (candidate?.finishReason === 'SAFETY' || candidate?.finishReason === 'PROHIBITED_CONTENT') {
      throw new ApiError(422, 'AI_BLOCKED', 'The AI could not answer this because of its content safety rules.');
    }
    throw new ApiError(502, 'AI_EMPTY', 'The AI returned an empty answer. Please try again.');
  }
  return {
    text,
    model,
    finishReason: candidate?.finishReason || null,
    tokens: data?.usageMetadata?.totalTokenCount ?? null,
  };
}
