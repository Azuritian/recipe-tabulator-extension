/**
 * Server-sent events for a single streamed generation call.
 * The side panel owns the fetch so a long response is not tied to the
 * service worker lifetime. There is no per-try timeout and no automatic retry.
 */

/** Abort when no stream bytes, including a keep-alive, arrive for this long. */
export const GENERATION_INACTIVITY_MS = 60_000;

/** Output token cap for one generation. Shared by every provider. */
export const GENERATION_MAX_OUTPUT_TOKENS = 16384;

export const GENERATION_INACTIVITY_MESSAGE =
  "The provider went quiet for 60 seconds. Use Retry to try again.";

export const GENERATION_DISCONNECT_MESSAGE =
  "The connection closed before the model finished. Use Retry to try again.";

export const REASONING_REJECTED_MESSAGE =
  "The model rejected the reasoning setting. Choose Provider default in Settings and try again.";

export const CANCELLED = "cancelled";

/**
 * @param {unknown} value
 * @returns {"default" | "low" | "medium" | "high"}
 */
export function normalizeReasoning(value) {
  const text = String(value || "").trim().toLowerCase();
  if (text === "low" || text === "medium" || text === "high") return text;
  return "default";
}

/**
 * xAI reasoning.effort. Null means omit the field (provider default).
 * @param {unknown} value
 * @returns {"low" | "medium" | "high" | null}
 */
export function xaiReasoningEffort(value) {
  const normalized = normalizeReasoning(value);
  if (normalized === "default") return null;
  return normalized;
}

/**
 * Gemini thinkingConfig.thinkingLevel. Null means do not send a level.
 * @param {unknown} value
 * @returns {"LOW" | "MEDIUM" | "HIGH" | null}
 */
export function geminiThinkingLevel(value) {
  const effort = xaiReasoningEffort(value);
  if (!effort) return null;
  if (effort === "low") return "LOW";
  if (effort === "medium") return "MEDIUM";
  return "HIGH";
}

/**
 * @param {number} status
 * @param {string} detail
 * @returns {boolean}
 */
export function isReasoningRejection(status, detail) {
  if (status < 400 || status >= 500) return false;
  return /reasoning|thinking(?:_|\s)?level|thinkingconfig|effort/i.test(String(detail || ""));
}

/** One status row. Longer thoughts keep the start and end with an ellipsis. */
const THOUGHT_LINE_MAX = 96;

/** Periods that continue a quantity or a short label, not a sentence. */
const THOUGHT_ABBREV = new Set([
  "approx",
  "cm",
  "dr",
  "eg",
  "etc",
  "fig",
  "fl",
  "g",
  "gal",
  "hr",
  "hrs",
  "ie",
  "kg",
  "lb",
  "lbs",
  "min",
  "mins",
  "ml",
  "mm",
  "mr",
  "mrs",
  "ms",
  "no",
  "oz",
  "pt",
  "qt",
  "sec",
  "secs",
  "st",
  "tbsp",
  "tsp",
  "vs",
]);

/**
 * True when this `.` `!` or `?` ends a sentence. Decimals (`1.5`), list
 * markers (`1. Preheat`), and abbreviations (`tbsp.`) do not.
 * @param {string} flat
 * @param {number} index
 * @returns {boolean}
 */
function isThoughtSentenceEnd(flat, index) {
  const ch = flat[index];
  const prev = index > 0 ? flat[index - 1] : "";
  const next = index + 1 < flat.length ? flat[index + 1] : "";
  if (ch === "." && /\d/.test(prev) && /\d/.test(next)) return false;
  if (ch === "." && next === ".") return false;
  if (next && !/\s/.test(next)) return false;
  if (ch === "." && isThoughtListMarker(flat, index)) return false;
  if (ch === "." && isThoughtAbbreviation(flat, index)) return false;
  return true;
}

/**
 * `1.` or `a.` at the start of a sentence is a list marker, not the end.
 * A period after a quantity (`350.`) stays a sentence end.
 * @param {string} flat
 * @param {number} index
 * @returns {boolean}
 */
function isThoughtListMarker(flat, index) {
  const next = index + 1 < flat.length ? flat[index + 1] : "";
  if (!next || !/\s/.test(next) || !/\S/.test(flat.slice(index + 1))) return false;
  let j = index - 1;
  if (j < 0) return false;
  if (/\d/.test(flat[j])) {
    while (j >= 0 && /\d/.test(flat[j])) j -= 1;
  } else if (/[A-Za-z]/.test(flat[j]) && (j === 0 || /\s/.test(flat[j - 1]))) {
    j -= 1;
  } else {
    return false;
  }
  while (j >= 0 && /\s/.test(flat[j])) j -= 1;
  if (j < 0) return true;
  const before = flat[j];
  return before === "." || before === "!" || before === "?";
}

/**
 * @param {string} flat
 * @param {number} index
 * @returns {boolean}
 */
function isThoughtAbbreviation(flat, index) {
  let j = index - 1;
  while (j >= 0 && /[A-Za-z]/.test(flat[j])) j -= 1;
  const word = flat.slice(j + 1, index).toLowerCase();
  if (!word) return false;
  if (THOUGHT_ABBREV.has(word)) return true;
  return word.length === 1 && j >= 0 && flat[j] === ".";
}

/**
 * Latest complete sentence, from its start. An unfinished tail is dropped
 * when an earlier sentence already ended. Over-long text is cut on a word
 * boundary with an ending ellipsis.
 * @param {string} text
 * @returns {string}
 */
export function latestThoughtLine(text) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  /** @type {number[]} */
  const ends = [];
  for (let i = 0; i < flat.length; i += 1) {
    const ch = flat[i];
    if ((ch === "." || ch === "!" || ch === "?") && isThoughtSentenceEnd(flat, i)) {
      ends.push(i);
    }
  }
  let sentence = flat;
  if (ends.length > 0) {
    const last = ends[ends.length - 1];
    const prev = ends.length > 1 ? ends[ends.length - 2] : -1;
    sentence = flat.slice(prev + 1, last + 1).trim();
  }
  if (sentence.length <= THOUGHT_LINE_MAX) return sentence;
  const budget = THOUGHT_LINE_MAX - 1;
  let cut = sentence.slice(0, budget);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace >= 24) cut = cut.slice(0, lastSpace);
  return `${cut.trimEnd()}…`;
}

/**
 * @param {string} block
 * @returns {{ event: string, data: string } | null}
 */
export function parseSseBlock(block) {
  const lines = String(block || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let event = "message";
  /** @type {string[]} */
  const dataLines = [];
  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).replace(/^ /, ""));
    }
  }
  if (dataLines.length === 0) return null;
  const data = dataLines.join("\n");
  if (!data || data === "[DONE]") return null;
  return { event, data };
}

/**
 * `reader.read()` does not always reject when the fetch signal aborts, so a
 * quiet socket can sit past the inactivity timer. Race the read against abort.
 * @param {ReadableStreamDefaultReader<Uint8Array>} reader
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<ReadableStreamReadResult<Uint8Array>>}
 */
function readOrAbort(reader, signal) {
  if (!signal) return reader.read();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      fn(value);
    };
    const onAbort = () => {
      reader.cancel().catch(() => {});
      const err = new Error("aborted");
      err.name = "AbortError";
      finish(reject, err);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort);
    reader.read().then(
      (value) => finish(resolve, value),
      (err) => finish(reject, err),
    );
  });
}

/**
 * @param {ReadableStream<Uint8Array> | null | undefined} body
 * @param {(event: { event: string, data: string }) => void} onEvent
 * @param {AbortSignal | undefined} signal
 * @param {() => void} [onActivity] called for every received chunk, including partial events and keep-alives
 */
export async function readSseEvents(body, onEvent, signal, onActivity) {
  if (!body || typeof body.getReader !== "function") {
    throw new Error("missing_stream_body");
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  /**
   * @param {string} chunk
   */
  function drain(chunk) {
    buffer += chunk;
    buffer = buffer.replace(/\r\n/g, "\n");
    while (true) {
      const splitAt = buffer.indexOf("\n\n");
      if (splitAt < 0) break;
      const raw = buffer.slice(0, splitAt);
      buffer = buffer.slice(splitAt + 2);
      const parsed = parseSseBlock(raw);
      if (parsed) onEvent(parsed);
    }
  }
  try {
    while (true) {
      const { done, value } = await readOrAbort(reader, signal);
      if (done) break;
      if (value && value.byteLength > 0) onActivity?.();
      drain(decoder.decode(value, { stream: true }));
    }
    drain(decoder.decode());
    if (buffer.trim()) {
      const parsed = parseSseBlock(buffer);
      if (parsed) onEvent(parsed);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
}

/**
 * @param {string} text
 * @returns {ReadableStream<Uint8Array>}
 */
export function streamFromText(text) {
  const encoded = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoded);
      controller.close();
    },
  });
}

/**
 * @param {{ event?: string, data: unknown }[]} frames
 * @returns {string}
 */
export function encodeSse(frames) {
  return frames
    .map((frame) => {
      const eventLine = frame.event ? `event: ${frame.event}\n` : "";
      const data = typeof frame.data === "string" ? frame.data : JSON.stringify(frame.data);
      return `${eventLine}data: ${data}\n\n`;
    })
    .join("");
}

/**
 * User cancel, plus an inactivity timer. The timer is armed when the
 * request starts and resets when any stream bytes arrive.
 * @param {AbortSignal | undefined} userSignal
 * @param {number} [inactivityMs]
 */
export function openGenerationSignal(userSignal, inactivityMs = GENERATION_INACTIVITY_MS) {
  const cap = new AbortController();
  let quiet = false;
  /** @type {ReturnType<typeof setTimeout>} */
  let timer = setTimeout(() => {
    quiet = true;
    cap.abort();
  }, inactivityMs);
  const onUserAbort = () => cap.abort();
  if (userSignal) {
    if (userSignal.aborted) cap.abort();
    else userSignal.addEventListener("abort", onUserAbort);
  }
  return {
    signal: cap.signal,
    touch() {
      if (quiet || cap.signal.aborted) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        quiet = true;
        cap.abort();
      }, inactivityMs);
    },
    finish() {
      clearTimeout(timer);
      userSignal?.removeEventListener("abort", onUserAbort);
    },
    /**
     * @param {unknown} err
     * @returns {{ ok: false, error: string } | null}
     */
    failure(err) {
      if (userSignal?.aborted) return { ok: false, error: CANCELLED };
      const aborted =
        quiet ||
        cap.signal.aborted ||
        (err &&
          typeof err === "object" &&
          "name" in err &&
          /** @type {{ name?: string }} */ (err).name === "AbortError");
      if (aborted && !userSignal?.aborted) {
        return { ok: false, error: GENERATION_INACTIVITY_MESSAGE };
      }
      return null;
    },
  };
}
