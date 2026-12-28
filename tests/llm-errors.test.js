import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  classifyLlmError,
  isBusyErrorDetail,
  isQuotaErrorDetail,
  isTimeoutErrorDetail,
} from "../lib/ux/llm-errors.js";
import { GEMINI_DAILY_QUOTA_MESSAGE } from "../lib/llm/providers/gemini.js";

describe("llm error classification", () => {
  it("detects timeouts", () => {
    assert.equal(
      isTimeoutErrorDetail(
        "Gemini took too long to respond; try again or pick another model.",
      ),
      true,
    );
    assert.equal(isTimeoutErrorDetail("request_timeout"), true);
    assert.equal(
      isTimeoutErrorDetail("The provider went quiet for 60 seconds. Use Retry to try again."),
      true,
    );
    assert.equal(isTimeoutErrorDetail("high demand"), false);
    const messages = JSON.parse(
      readFileSync(new URL("../_locales/en/messages.json", import.meta.url), "utf8"),
    );
    assert.match(messages.llmErrorTimeout.message, /went quiet for 60 seconds/);
    assert.equal(/15 minutes/.test(messages.llmErrorTimeout.message), false);
  });

  it("detects daily quota without treating transient resource exhausted as quota", () => {
    assert.equal(isQuotaErrorDetail(GEMINI_DAILY_QUOTA_MESSAGE), true);
    assert.equal(isQuotaErrorDetail("Daily limit reached"), true);
    assert.equal(isQuotaErrorDetail("Resource exhausted"), false);
  });

  it("detects busy / high-demand after retries are exhausted", () => {
    assert.equal(
      isBusyErrorDetail(
        "This model is currently experiencing high demand. Please try again later.",
      ),
      true,
    );
    assert.equal(
      isBusyErrorDetail("The model is overloaded. Please try again later."),
      true,
    );
    assert.equal(isBusyErrorDetail("Resource exhausted"), true);
    assert.equal(isBusyErrorDetail(GEMINI_DAILY_QUOTA_MESSAGE), false);
  });

  it("treats bare http_429 / http_503 exhaustion as busy (bodyless / non-JSON)", () => {
    assert.equal(isBusyErrorDetail("http_503"), true);
    assert.equal(isBusyErrorDetail("http_429"), true);
    assert.equal(isBusyErrorDetail("http_500"), false);
    assert.equal(classifyLlmError("api_failure", "http_503"), "busy");
    assert.equal(classifyLlmError("api_failure", "http_429"), "busy");
    // Daily quota still wins over any busy-looking detail.
    assert.equal(
      classifyLlmError("api_failure", GEMINI_DAILY_QUOTA_MESSAGE),
      "quota",
    );
  });

  it("classifies api_failure into timeout, quota, busy, or generic", () => {
    assert.equal(
      classifyLlmError("api_failure", "Gemini took too long to respond"),
      "timeout",
    );
    assert.equal(
      classifyLlmError("api_failure", GEMINI_DAILY_QUOTA_MESSAGE),
      "quota",
    );
    assert.equal(
      classifyLlmError(
        "api_failure",
        "This model is currently experiencing high demand. Please try again later.",
      ),
      "busy",
    );
    assert.equal(classifyLlmError("api_failure", "http_500"), "api_failure");
    assert.equal(classifyLlmError("missing_key", ""), "missing_key");
  });
});
