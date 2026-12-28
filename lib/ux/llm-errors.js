/**
 * Classify LLM failure details for friendly side-panel error cards.
 */

/**
 * @param {unknown} detail
 * @returns {boolean}
 */
export function isTimeoutErrorDetail(detail) {
  return /took too long to respond|stopped after 15 minutes|went quiet for 60|request_timeout/i.test(
    String(detail || ""),
  );
}

/**
 * Daily / long-window quota — not a transient busy blip.
 * @param {unknown} detail
 * @returns {boolean}
 */
export function isQuotaErrorDetail(detail) {
  const text = String(detail || "");
  return /daily.?gemini.?quota|daily.?limit|quota reached/i.test(text);
}

/**
 * Transient busy / high-demand / overloaded after 429/503 retries are exhausted.
 * Includes bare `http_429` / `http_503` when the response body was missing or
 * non-JSON (provider falls back to that detail after retries).
 * @param {unknown} detail
 * @returns {boolean}
 */
export function isBusyErrorDetail(detail) {
  const text = String(detail || "");
  if (isQuotaErrorDetail(text)) return false;
  return /high.?demand|overloaded|unavailable|resource.?exhausted|rate.?limit|too many requests|currently busy|\bbusy\b|\bhttp_429\b|\bhttp_503\b/i.test(
    text,
  );
}

/**
 * @param {string} code
 * @param {unknown} detail
 * @returns {'missing_key' | 'missing_model' | 'model_not_found' | 'timeout' | 'quota' | 'busy' | 'invalid_json' | 'no_recipe' | 'provider_unavailable' | 'unparsed' | 'notice_required' | 'api_failure'}
 */
export function classifyLlmError(code, detail) {
  switch (code) {
    case "missing_key":
    case "missing_model":
    case "model_not_found":
    case "invalid_json":
    case "no_recipe":
    case "provider_unavailable":
    case "unparsed":
    case "notice_required":
      return code;
    case "api_failure":
      if (isTimeoutErrorDetail(detail)) return "timeout";
      if (isQuotaErrorDetail(detail)) return "quota";
      if (isBusyErrorDetail(detail)) return "busy";
      return "api_failure";
    default:
      if (isTimeoutErrorDetail(detail)) return "timeout";
      if (isQuotaErrorDetail(detail)) return "quota";
      if (isBusyErrorDetail(detail)) return "busy";
      return "api_failure";
  }
}
