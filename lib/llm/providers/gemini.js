/**
 * Google Gemini provider (validateKey, listModels, generateStructuredRecipe).
 */

import { formatUserPrompt } from "../prompts.js";
import { parseJsonFromModelText, RECIPE_OUTPUT_SCHEMA } from "../schema.js";
import {
  CANCELLED,
  GENERATION_DISCONNECT_MESSAGE,
  GENERATION_INACTIVITY_MS,
  GENERATION_MAX_OUTPUT_TOKENS,
  REASONING_REJECTED_MESSAGE,
  geminiThinkingLevel,
  isReasoningRejection,
  latestThoughtLine,
  openGenerationSignal,
  readSseEvents,
} from "../sse.js";

const API_ROOT = "https://generativelanguage.googleapis.com/v1beta";

/** Default max output tokens — keeps JSON from truncating on long recipes. */
export const GEMINI_MAX_OUTPUT_TOKENS = GENERATION_MAX_OUTPUT_TOKENS;

/** Shown when the stream ends at MAX_TOKENS before valid recipe JSON. */
export const GEMINI_MAX_TOKENS_MESSAGE =
  "Gemini hit the output limit before the recipe JSON finished. Choose Low reasoning in Settings and try again.";

/** Per-request timeout for Gemini HTTP calls. There is no retry budget. */
export const GEMINI_REQUEST_TIMEOUT_MS = 30_000;

/** User-facing error when a Gemini call times out. */
export const GEMINI_TIMEOUT_MESSAGE =
  "Gemini took too long to respond; try again or pick another model.";

/** Retry-After at or above this is treated as a daily/long quota, not a blip. */
export const GEMINI_LONG_RETRY_AFTER_MS = 60_000;

/** User-facing error when a 429 is a daily (or multi-hour) quota. */
export const GEMINI_DAILY_QUOTA_MESSAGE =
  "Daily Gemini quota reached for this model; try another model or wait until it resets.";

/**
 * Strip a secret from text so UI/errors never echo the key.
 * @param {string} text
 * @param {string} [apiKey]
 * @returns {string}
 */
export function redactSecret(text, apiKey) {
  if (!text) return "";
  let out = String(text);
  if (apiKey && apiKey.length > 0) {
    out = out.split(apiKey).join("[redacted]");
  }
  out = out.replace(/key=([A-Za-z0-9_\-]{8,})/gi, "key=[redacted]");
  out = out.replace(/AIza[0-9A-Za-z_\-]{20,}/g, "[redacted]");
  return out;
}

/**
 * Name fragments that are never suitable for structured JSON recipe tabulation.
 * Text models stay listed even when the name is not flash or pro, including
 * -latest aliases. TTS, image, music, embedding, and the other families here
 * stay hidden. The models-list parser also requires generateContent.
 */
export const GEMINI_CHAT_MODEL_BLOCK_RE =
  /antigravity|computer-use|transcribe|nano-banana|banana|omni|robotics|argon|customtools|tts|imagen|image-generation|lyria|embed|deep[-_]?research/i;

/**
 * Drop TTS / image / music / embedding / deep-research / agent ids that are not
 * suitable for structured JSON recipe tabulation.
 * @param {string} id
 * @returns {boolean}
 */
export function isStructuredTextModelId(id) {
  const raw = String(id || "").trim();
  if (!raw) return false;
  return !GEMINI_CHAT_MODEL_BLOCK_RE.test(raw);
}

/**
 * Prefer models with usable context for recipe JSON when the API reports limits.
 * @param {{ inputTokenLimit?: unknown, outputTokenLimit?: unknown }} entry
 * @returns {boolean}
 */
export function hasUsableTokenLimits(entry) {
  if (!entry || typeof entry !== "object") return true;
  const input = entry.inputTokenLimit;
  const output = entry.outputTokenLimit;
  if (typeof output === "number" && Number.isFinite(output) && output > 0 && output < 2048) {
    return false;
  }
  if (typeof input === "number" && Number.isFinite(input) && input > 0 && input < 8192) {
    return false;
  }
  return true;
}

/**
 * @param {unknown} payload
 * @returns {{ id: string, displayName?: string }[]}
 */
export function parseGeminiModelsResponse(payload) {
  if (!payload || typeof payload !== "object") return [];
  const models = /** @type {{ models?: unknown }} */ (payload).models;
  if (!Array.isArray(models)) return [];

  /** @type {{ id: string, displayName?: string }[]} */
  const out = [];
  for (const entry of models) {
    if (!entry || typeof entry !== "object") continue;
    const raw = /** @type {{
      name?: unknown,
      displayName?: unknown,
      supportedGenerationMethods?: unknown,
      inputTokenLimit?: unknown,
      outputTokenLimit?: unknown,
    }} */ (entry);
    if (typeof raw.name !== "string" || !raw.name) continue;

    const methods = Array.isArray(raw.supportedGenerationMethods)
      ? raw.supportedGenerationMethods
      : [];
    // Only models that explicitly support generateContent.
    if (!methods.includes("generateContent")) continue;
    if (!hasUsableTokenLimits(raw)) continue;

    const id = raw.name.startsWith("models/")
      ? raw.name.slice("models/".length)
      : raw.name;
    if (!id || !isStructuredTextModelId(id)) continue;

    out.push({
      id,
      displayName:
        typeof raw.displayName === "string" && raw.displayName
          ? raw.displayName
          : id,
    });
  }

  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

/**
 * @param {string} apiKey
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ ok: true, models: { id: string, displayName?: string }[] } | { ok: false, error: string }>}
 */
export async function listModels(apiKey, opts = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key) {
    return { ok: false, error: "missing_key" };
  }

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "fetch_unavailable" };
  }

  try {
    const url = `${API_ROOT}/models?pageSize=100`;
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        "x-goog-api-key": key,
      },
    });

    if (!res.ok) {
      let detail = `http_${res.status}`;
      try {
        const body = await res.json();
        const msg = body?.error?.message;
        if (typeof msg === "string" && msg) detail = msg;
      } catch {
        // ignore body parse errors
      }
      return { ok: false, error: redactSecret(detail, key) };
    }

    const json = await res.json();
    const models = parseGeminiModelsResponse(json);
    if (models.length === 0) {
      return { ok: false, error: "no_generate_content_models" };
    }
    return { ok: true, models };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "network_error";
    return { ok: false, error: redactSecret(message, key) };
  }
}

/**
 * Validate by listing models (one round-trip for key check + discovery).
 * @param {string} apiKey
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 */
export async function validateKey(apiKey, opts = {}) {
  const result = await listModels(apiKey, opts);
  if (!result.ok) return result;
  return {
    ok: true,
    models: result.models,
  };
}

/**
 * @param {number} status
 * @param {string} detail
 * @returns {boolean}
 */
export function isModelNotFoundError(status, detail) {
  if (status === 404) return true;
  return /not\s*found|NOT_FOUND|is not supported|does not exist/i.test(
    String(detail || ""),
  );
}

/**
 * Detect per-day / long-window quota 429s that should not be retried.
 * @param {number} status
 * @param {string} detail
 * @param {number} [retryAfterMs]
 * @returns {boolean}
 */
export function isDailyQuotaError(status, detail, retryAfterMs) {
  if (status !== 429) return false;
  const text = String(detail || "");
  if (
    /per\s*day|daily(\s+quota)?|quota.*?day|day.*?quota|GenerateRequestsPerDay|PerDayPerProject|limit:\s*0/i.test(
      text,
    )
  ) {
    return true;
  }
  if (
    typeof retryAfterMs === "number" &&
    Number.isFinite(retryAfterMs) &&
    retryAfterMs >= GEMINI_LONG_RETRY_AFTER_MS
  ) {
    return true;
  }
  return false;
}

/**
 * @param {number} attemptIndex zero-based
 * @param {number} [retryAfterMs]
 * @returns {number}
 */
export function computeBackoffMs(attemptIndex, retryAfterMs) {
  if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    return Math.min(retryAfterMs, 60_000);
  }
  const base = 500 * 2 ** attemptIndex;
  const jitter = Math.floor(Math.random() * 250);
  return Math.min(base + jitter, 15_000);
}

/**
 * @param {Headers | { get?: (name: string) => string | null } | undefined} headers
 * @returns {number | undefined}
 */
export function parseRetryAfterMs(headers) {
  if (!headers || typeof headers.get !== "function") return undefined;
  const raw = headers.get("retry-after");
  if (!raw) return undefined;
  const asNumber = Number(raw);
  if (Number.isFinite(asNumber) && asNumber >= 0) {
    return asNumber * 1000;
  }
  const when = Date.parse(raw);
  if (Number.isFinite(when)) {
    return Math.max(0, when - Date.now());
  }
  return undefined;
}

/**
 * @param {unknown} body
 * @returns {string}
 */
export function extractGeminiText(body) {
  if (!body || typeof body !== "object") return "";
  const candidates = /** @type {{ candidates?: unknown }} */ (body).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return "";
  const first = candidates[0];
  if (!first || typeof first !== "object") return "";
  const content = /** @type {{ content?: { parts?: unknown } }} */ (first).content;
  const parts = content?.parts;
  if (!Array.isArray(parts)) return "";
  const texts = parts
    .map((part) =>
      part && typeof part === "object" && typeof /** @type {{text?: unknown}} */ (part).text === "string"
        ? /** @type {{ text: string }} */ (part).text
        : "",
    )
    .filter(Boolean);
  return texts.join("\n").trim();
}

/**
 * Sleep helper (exported for tests).
 * @param {number} ms
 * @param {{ sleep?: (ms: number) => Promise<void> }} [opts]
 */
export async function delay(ms, opts = {}) {
  if (typeof opts.sleep === "function") {
    await opts.sleep(ms);
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A 400 that says this model does not accept thinkingConfig / includeThoughts /
 * thinkingLevel. The request is not sent again; the error is returned.
 * @param {number} status
 * @param {string} detail
 * @returns {boolean}
 */
export function isUnsupportedThinkingConfigError(status, detail) {
  if (status !== 400) return false;
  const text = String(detail || "");
  const mentionsField =
    /thinkingConfig|thinking_config|includeThoughts|include_thoughts|thinkingLevel|thinking_level/i.test(
      text,
    );
  const unsupported =
    /not supported|unsupported|unknown name|unknown field|cannot find field|invalid argument|cannot be set|cannot be used|isn't supported|only enabled when thinking/i.test(
      text,
    );
  return mentionsField && unsupported;
}

/**
 * Default body sends includeThoughts only. A chosen level adds thinkingLevel
 * and never thinkingBudget. thinkingConfig is always sent; a 400 is not retried.
 * @param {{
 *   systemPrompt: string,
 *   userText: string,
 *   reasoning?: string,
 *   continuation?: { rawOutput: string, followUp: string },
 * }} args
 */
export function buildGeminiGenerateBody(args) {
  const level = geminiThinkingLevel(args.reasoning);
  /** @type {{ includeThoughts: boolean, thinkingLevel?: string }} */
  const thinkingConfig = { includeThoughts: true };
  if (level) thinkingConfig.thinkingLevel = level;
  /** @type {Record<string, unknown>} */
  const generationConfig = {
    responseMimeType: "application/json",
    responseJsonSchema: RECIPE_OUTPUT_SCHEMA,
    maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS,
    thinkingConfig,
  };
  /** @type {{ role: string, parts: { text: string }[] }[]} */
  const contents = [
    {
      role: "user",
      parts: [{ text: args.userText }],
    },
  ];
  const continuation = args.continuation;
  if (
    continuation &&
    typeof continuation.rawOutput === "string" &&
    continuation.rawOutput &&
    typeof continuation.followUp === "string" &&
    continuation.followUp
  ) {
    contents.push(
      { role: "model", parts: [{ text: continuation.rawOutput }] },
      { role: "user", parts: [{ text: continuation.followUp }] },
    );
  }
  return {
    systemInstruction: {
      parts: [{ text: args.systemPrompt || "" }],
    },
    contents,
    generationConfig,
  };
}

/**
 * Fold one Gemini SSE JSON payload into thoughts vs answer text.
 * @param {{ thoughts: string, answer: string, finishReason: string }} state
 * @param {string} data
 */
export function applyGeminiSseData(state, data) {
  let payload;
  try {
    payload = JSON.parse(data);
  } catch {
    return;
  }
  const candidates = payload?.candidates;
  if (!Array.isArray(candidates) || !candidates[0] || typeof candidates[0] !== "object") return;
  const finish = candidates[0].finishReason;
  if (typeof finish === "string" && finish) state.finishReason = finish;
  const parts = candidates[0]?.content?.parts;
  if (!Array.isArray(parts)) return;
  for (const part of parts) {
    if (!part || typeof part !== "object" || typeof part.text !== "string" || !part.text) continue;
    if (part.thought === true) state.thoughts += part.text;
    else state.answer += part.text;
  }
}

/**
 * One streamed generateContent call. No automatic retry and no resend.
 * A 400 that rejects thinking settings is returned to the caller.
 * A continuation keeps systemInstruction and contents[0] identical to a fresh
 * request, then appends the previous answer and a short follow-up.
 * @param {{
 *   apiKey: string,
 *   model: string,
 *   systemPrompt: string,
 *   userPayload: object,
 *   reasoning?: string,
 *   fetchImpl?: typeof fetch,
 *   continuation?: { rawOutput: string, followUp: string },
 *   onProgress?: (progress: { phase: 'thinking' | 'writing', thought: string }) => void,
 *   signal?: AbortSignal,
 *   inactivityMs?: number,
 * }} args
 * @returns {Promise<{ ok: true, data: unknown, rawOutput: string } | { ok: false, error: string }>}
 */
export async function generateStructuredRecipe(args) {
  const key = typeof args.apiKey === "string" ? args.apiKey.trim() : "";
  if (!key) return { ok: false, error: "missing_key" };

  const model = typeof args.model === "string" ? args.model.trim() : "";
  if (!model) return { ok: false, error: "missing_model" };

  const fetchImpl = args.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "fetch_unavailable" };
  }

  const userText = formatUserPrompt(args.userPayload || {});
  const url = `${API_ROOT}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const level = geminiThinkingLevel(args.reasoning);
  const gate = openGenerationSignal(
    args.signal,
    args.inactivityMs ?? GENERATION_INACTIVITY_MS,
  );

  /**
   * @param {string} requestBody
   * @returns {Promise<
   *   { ok: true, data: unknown } |
   *   { ok: false, error: string } |
   *   { ok: false, error: string, status: number, detail: string, retryAfterMs?: number }
   * >}
   */
  async function postOnce(requestBody) {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": key,
      },
      body: requestBody,
      signal: gate.signal,
    });

    if (!res.ok) {
      let detail = `http_${res.status}`;
      try {
        const errBody = await res.json();
        const msg = errBody?.error?.message;
        if (typeof msg === "string" && msg) detail = msg;
      } catch {
        // ignore
      }
      detail = redactSecret(detail, key);
      return {
        ok: false,
        error: detail,
        status: res.status,
        detail,
        retryAfterMs: parseRetryAfterMs(res.headers),
      };
    }

    /** @type {{ thoughts: string, answer: string, finishReason: string }} */
    const state = { thoughts: "", answer: "", finishReason: "" };
    await readSseEvents(
      res.body,
      (event) => {
        applyGeminiSseData(state, event.data);
        args.onProgress?.({
          phase: state.answer ? "writing" : "thinking",
          thought: latestThoughtLine(state.thoughts),
        });
      },
      gate.signal,
      () => gate.touch(),
    );

    const parsed = state.answer.trim() ? parseJsonFromModelText(state.answer) : null;
    if (parsed?.ok) return { ok: true, data: parsed.data, rawOutput: state.answer };
    if (state.finishReason === "MAX_TOKENS") {
      return { ok: false, error: GEMINI_MAX_TOKENS_MESSAGE };
    }
    if (!state.answer.trim()) {
      return {
        ok: false,
        error: state.thoughts ? GENERATION_DISCONNECT_MESSAGE : "empty_response",
      };
    }
    return { ok: false, error: parsed && !parsed.ok ? parsed.error : "json_parse_failed" };
  }

  try {
    const requestBody = JSON.stringify(
      buildGeminiGenerateBody({
        systemPrompt: args.systemPrompt || "",
        userText,
        reasoning: args.reasoning,
        continuation: args.continuation,
      }),
    );
    const result = await postOnce(requestBody);
    if (!result.ok && "status" in result) {
      const thinkingRejected = isUnsupportedThinkingConfigError(result.status, result.detail);
      if (
        level &&
        (thinkingRejected || isReasoningRejection(result.status, result.detail))
      ) {
        return { ok: false, error: REASONING_REJECTED_MESSAGE };
      }
      // "is not supported" also matches model-not-found. A thinking-settings
      // 400 is the provider's error, and it is not sent again.
      if (thinkingRejected) {
        return { ok: false, error: result.detail };
      }
      if (isModelNotFoundError(result.status, result.detail)) {
        return { ok: false, error: "model_not_found" };
      }
      if (isDailyQuotaError(result.status, result.detail, result.retryAfterMs)) {
        return { ok: false, error: GEMINI_DAILY_QUOTA_MESSAGE };
      }
      return { ok: false, error: result.detail };
    }
    return result;
  } catch (err) {
    const aborted = gate.failure(err);
    if (aborted) return aborted;
    if (err instanceof Error && err.message === "missing_stream_body") {
      return { ok: false, error: GENERATION_DISCONNECT_MESSAGE };
    }
    const message = err instanceof Error ? err.message : "network_error";
    return { ok: false, error: redactSecret(message, key) };
  } finally {
    gate.finish();
  }
}


/** @type {import('../types.js').LlmProvider} */
export const geminiProvider = {
  id: "gemini",
  displayName: "Google Gemini",
  enabled: true,
  validateKey,
  listModels,
  generateStructuredRecipe,
};
