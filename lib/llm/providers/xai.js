/**
 * xAI Grok provider (validateKey, listModels, generateStructuredRecipe).
 *
 * Checked against xAI's public docs (docs.x.ai), November 2026:
 * - Inference base https://api.x.ai, Authorization: Bearer
 *   https://docs.x.ai/developers/rest-api-reference/inference
 * - Model list: GET /v1/language-models
 *   https://docs.x.ai/developers/rest-api-reference/inference/models
 * - Generation: POST /v1/responses with store:false
 *   https://docs.x.ai/developers/rest-api-reference/inference/responses
 *   https://docs.x.ai/developers/model-capabilities/text/generate-text
 * - JSON output via text.format
 *   https://docs.x.ai/developers/model-capabilities/text/structured-outputs
 * - reasoning.effort is omitted. It defaults to high and is not accepted by every
 *   model, so a model-id allowlist would have to be maintained by hand.
 *   https://docs.x.ai/developers/model-capabilities/text/reasoning
 * - 429 rate limits, 401/403/404
 *   https://docs.x.ai/developers/rate-limits
 *   https://docs.x.ai/developers/debugging
 * - API keys are created at https://console.x.ai/ (not a Grok/X subscription)
 *   https://docs.x.ai/developers/quickstart
 */

import { formatUserPrompt } from "../prompts.js";
import { parseJsonFromModelText, RECIPE_OUTPUT_SCHEMA } from "../schema.js";
import { redactSecret } from "./gemini.js";
import {
  GENERATION_DISCONNECT_MESSAGE,
  GENERATION_INACTIVITY_MS,
  GENERATION_MAX_OUTPUT_TOKENS,
  REASONING_REJECTED_MESSAGE,
  isReasoningRejection,
  latestThoughtLine,
  openGenerationSignal,
  readSseEvents,
  xaiReasoningEffort,
} from "../sse.js";

export const XAI_API_ROOT = "https://api.x.ai/v1";

/** Chat/image-understanding models available to the key. */
export const XAI_LANGUAGE_MODELS_URL = `${XAI_API_ROOT}/language-models`;

/** Current text generation endpoint (Responses API). */
export const XAI_RESPONSES_URL = `${XAI_API_ROOT}/responses`;

/** Official console where API keys are created. A Grok subscription is not this. */
export const XAI_CONSOLE_URL = "https://console.x.ai/";

/**
 * Output budget for every model. Not tied to a model id. Reasoning effort is
 * left unset so the request stays valid for any chat model the key can call.
 */
export const XAI_MAX_OUTPUT_TOKENS = GENERATION_MAX_OUTPUT_TOKENS;

export const XAI_QUOTA_MESSAGE =
  "xAI API quota reached for this key; check billing in the xAI console or try another model.";

export const XAI_TRUNCATED_MESSAGE =
  "Grok's response was cut off before the recipe JSON finished. Try again.";

const BLOCKED_MODEL_RE =
  /imagine|voice|embed|video|tts|\baudio\b|speech|transcribe|image-gen/i;

/**
 * @param {string} text
 * @param {string} [apiKey]
 * @returns {string}
 */
export function redactXaiSecret(text, apiKey) {
  let out = redactSecret(text, apiKey);
  out = out.replace(/xai-[A-Za-z0-9_-]{8,}/g, "[redacted]");
  out = out.replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [redacted]");
  return out;
}

/**
 * @param {unknown} entry
 * @returns {boolean}
 */
export function isGrokChatModel(entry) {
  if (!entry || typeof entry !== "object") return false;
  const raw = /** @type {{
    id?: unknown,
    output_modalities?: unknown,
    context_length?: unknown,
    image_price?: unknown,
    completion_text_token_price?: unknown,
  }} */ (entry);
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id || BLOCKED_MODEL_RE.test(id)) return false;
  if (!/^grok/i.test(id) && id.toLowerCase() !== "latest") return false;

  const context = raw.context_length;
  if (typeof context === "number" && Number.isFinite(context) && context > 0 && context < 8192) {
    return false;
  }

  if (Array.isArray(raw.output_modalities)) {
    return raw.output_modalities.includes("text");
  }

  if (raw.image_price != null && raw.completion_text_token_price == null) {
    return false;
  }
  return true;
}

/**
 * @param {unknown} payload
 * @returns {{ id: string, displayName?: string }[]}
 */
export function parseXaiModelsResponse(payload) {
  if (!payload || typeof payload !== "object") return [];
  const body = /** @type {{ models?: unknown, data?: unknown }} */ (payload);
  const rawList = Array.isArray(body.models)
    ? body.models
    : Array.isArray(body.data)
      ? body.data
      : [];

  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {{ id: string, displayName?: string }[]} */
  const out = [];

  /**
   * @param {string} id
   */
  function add(id) {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push({ id: trimmed, displayName: trimmed });
  }

  for (const entry of rawList) {
    if (!isGrokChatModel(entry)) continue;
    const item = /** @type {{ id?: unknown, aliases?: unknown }} */ (entry);
    if (typeof item.id === "string") add(item.id);
    if (Array.isArray(item.aliases)) {
      for (const alias of item.aliases) {
        if (typeof alias !== "string" || !alias.trim()) continue;
        if (!isGrokChatModel({ ...(/** @type {object} */ (entry)), id: alias, aliases: [] })) {
          continue;
        }
        add(alias);
      }
    }
  }

  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

/**
 * @param {number} status
 * @param {string} detail
 * @returns {boolean}
 */
export function isAuthFailure(status, detail) {
  if (status === 401 || status === 403) return true;
  return /incorrect api key|invalid api key|invalid_api_key|api key provided|unauthori[sz]ed/i.test(
    String(detail || ""),
  );
}

/**
 * @param {number} status
 * @param {string} detail
 * @returns {boolean}
 */
export function isModelNotFoundError(status, detail) {
  if (status === 404) return true;
  return /not\s*found|NOT_FOUND|does not exist|model .* not/i.test(String(detail || ""));
}

/**
 * Billing / credit failures are not transient busy blips.
 * Plain 429s are rate limits and stay retryable.
 * @param {number} status
 * @param {string} detail
 * @returns {boolean}
 */
export function isQuotaError(status, detail) {
  if (status === 402) return true;
  return /insufficient credit|credit balance|out of credits|spending limit|payment required|quota exceeded|quota reached|billing/i.test(
    String(detail || ""),
  );
}

/**
 * @param {unknown} body
 * @param {number} status
 * @returns {string}
 */
function errorMessageFromBody(body, status) {
  if (body && typeof body === "object") {
    const record = /** @type {{ error?: unknown, message?: unknown }} */ (body);
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim();
    }
    const err = record.error;
    if (typeof err === "string" && err.trim()) return err.trim();
    if (err && typeof err === "object") {
      const message = /** @type {{ message?: unknown }} */ (err).message;
      if (typeof message === "string" && message.trim()) return message.trim();
    }
  }
  return `http_${status}`;
}

/**
 * @param {string} apiKey
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ ok: true, models: { id: string, displayName?: string }[] } | { ok: false, error: string }>}
 */
export async function listModels(apiKey, opts = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key) return { ok: false, error: "missing_key" };

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "fetch_unavailable" };
  }

  try {
    const res = await fetchImpl(XAI_LANGUAGE_MODELS_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
    });

    if (!res.ok) {
      let detail = `http_${res.status}`;
      try {
        detail = errorMessageFromBody(await res.json(), res.status);
      } catch {
        // ignore body parse errors
      }
      detail = redactXaiSecret(detail, key);
      return { ok: false, error: detail };
    }

    const models = parseXaiModelsResponse(await res.json());
    if (models.length === 0) {
      return { ok: false, error: "no_chat_models" };
    }
    return { ok: true, models };
  } catch (err) {
    const message = err instanceof Error ? err.message : "network_error";
    return { ok: false, error: redactXaiSecret(message, key) };
  }
}

/**
 * Validate by listing language models (one round-trip).
 * A non-auth list failure does not count as a valid key.
 * @param {string} apiKey
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 */
export async function validateKey(apiKey, opts = {}) {
  const result = await listModels(apiKey, opts);
  if (!result.ok) return result;
  return { ok: true, models: result.models };
}

/**
 * @param {{
 *   model: string,
 *   systemPrompt: string,
 *   userText: string,
 *   reasoning?: string,
 * }} args
 */
export function buildResponsesBody(args) {
  /** @type {Record<string, unknown>} */
  const body = {
    model: args.model,
    store: false,
    stream: true,
    instructions: args.systemPrompt || "",
    input: args.userText,
    temperature: 0.2,
    max_output_tokens: XAI_MAX_OUTPUT_TOKENS,
    text: {
      format: {
        type: "json_schema",
        name: "recipe_tabulation",
        strict: true,
        schema: RECIPE_OUTPUT_SCHEMA,
      },
    },
  };
  const effort = xaiReasoningEffort(args.reasoning);
  if (effort) body.reasoning = { effort };
  return body;
}

/**
 * @param {{
 *   thoughts: string,
 *   answer: string,
 *   completed: boolean,
 *   incomplete: boolean,
 *   error: string,
 * }} state
 * @param {{ event: string, data: string }} event
 */
export function applyXaiSseEvent(state, event) {
  let payload = null;
  try {
    payload = JSON.parse(event.data);
  } catch {
    payload = null;
  }
  const type = event.event && event.event !== "message"
    ? event.event
    : payload && typeof payload === "object" && typeof payload.type === "string"
      ? payload.type
      : event.event;
  const delta = payload && typeof payload === "object" && typeof payload.delta === "string"
    ? payload.delta
    : "";
  if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
    state.thoughts += delta;
    return;
  }
  if (type === "response.output_text.delta") {
    state.answer += delta;
    return;
  }
  if (type === "response.completed") {
    state.completed = true;
    if (!state.answer.trim() && payload) {
      const text = extractXaiText(payload.response || payload);
      if (text) state.answer = text;
    }
    return;
  }
  if (type === "response.incomplete") {
    state.incomplete = true;
    return;
  }
  if (type === "error" || type === "response.failed") {
    const message = payload && typeof payload === "object"
      ? payload.message || payload.error?.message
      : "";
    state.error = typeof message === "string" && message ? message : "The model returned an error.";
  }
}

/**
 * Pull assistant text out of a Responses API payload.
 * @param {unknown} body
 * @returns {string}
 */
export function extractXaiText(body) {
  if (!body || typeof body !== "object") return "";
  const record = /** @type {{ output_text?: unknown, output?: unknown }} */ (body);
  const output = record.output;
  if (Array.isArray(output)) {
    /** @type {string[]} */
    const chunks = [];
    for (const item of output) {
      if (!item || typeof item !== "object") continue;
      const message = /** @type {{ type?: unknown, content?: unknown }} */ (item);
      if (message.type === "reasoning") continue;
      if (!Array.isArray(message.content)) continue;
      for (const part of message.content) {
        if (!part || typeof part !== "object") continue;
        const piece = /** @type {{ type?: unknown, text?: unknown }} */ (part);
        if (
          (piece.type === "output_text" || piece.type === "text") &&
          typeof piece.text === "string" &&
          piece.text.trim()
        ) {
          chunks.push(piece.text);
        }
      }
    }
    if (chunks.length > 0) return chunks.join("\n").trim();
  }
  if (typeof record.output_text === "string" && record.output_text.trim()) {
    return record.output_text.trim();
  }
  return "";
}

/**
 * One streamed Responses API call. No automatic retry.
 * JSON is parsed only after response.completed.
 * A continuation keeps instructions and the first user turn identical to a
 * fresh request, then appends the previous answer and a short follow-up.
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
  const body = buildResponsesBody({
    model,
    systemPrompt: args.systemPrompt || "",
    userText,
    reasoning: args.reasoning,
  });
  const continuation = args.continuation;
  if (
    continuation &&
    typeof continuation.rawOutput === "string" &&
    continuation.rawOutput &&
    typeof continuation.followUp === "string" &&
    continuation.followUp
  ) {
    body.input = [
      { role: "user", content: userText },
      { role: "assistant", content: continuation.rawOutput },
      { role: "user", content: continuation.followUp },
    ];
  }
  const requestBody = JSON.stringify(body);
  const gate = openGenerationSignal(
    args.signal,
    args.inactivityMs ?? GENERATION_INACTIVITY_MS,
  );
  /** @type {{ thoughts: string, answer: string, completed: boolean, incomplete: boolean, error: string }} */
  const state = { thoughts: "", answer: "", completed: false, incomplete: false, error: "" };

  try {
    const res = await fetchImpl(XAI_RESPONSES_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: requestBody,
      signal: gate.signal,
    });

    if (!res.ok) {
      let detail = `http_${res.status}`;
      try {
        detail = errorMessageFromBody(await res.json(), res.status);
      } catch {
        // ignore
      }
      detail = redactXaiSecret(detail, key);
      if (isAuthFailure(res.status, detail)) return { ok: false, error: detail };
      if (isModelNotFoundError(res.status, detail)) return { ok: false, error: "model_not_found" };
      if (isQuotaError(res.status, detail)) return { ok: false, error: XAI_QUOTA_MESSAGE };
      if (isReasoningRejection(res.status, detail)) return { ok: false, error: REASONING_REJECTED_MESSAGE };
      return { ok: false, error: detail };
    }

    await readSseEvents(
      res.body,
      (event) => {
        applyXaiSseEvent(state, event);
        args.onProgress?.({
          phase: state.answer ? "writing" : "thinking",
          thought: latestThoughtLine(state.thoughts),
        });
      },
      gate.signal,
      () => gate.touch(),
    );

    if (state.error) return { ok: false, error: redactXaiSecret(state.error, key) };
    if (state.incomplete) return { ok: false, error: XAI_TRUNCATED_MESSAGE };
    if (!state.completed) return { ok: false, error: GENERATION_DISCONNECT_MESSAGE };
    if (!state.answer.trim()) return { ok: false, error: "empty_response" };
    const parsed = parseJsonFromModelText(state.answer);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return { ok: true, data: parsed.data, rawOutput: state.answer };
  } catch (err) {
    const aborted = gate.failure(err);
    if (aborted) return aborted;
    if (err instanceof Error && err.message === "missing_stream_body") {
      return { ok: false, error: GENERATION_DISCONNECT_MESSAGE };
    }
    const message = err instanceof Error ? err.message : "network_error";
    return { ok: false, error: redactXaiSecret(message, key) };
  } finally {
    gate.finish();
  }
}

export const xaiProvider = {
  id: "xai",
  displayName: "xAI Grok",
  enabled: true,
  validateKey,
  listModels,
  generateStructuredRecipe,
};
