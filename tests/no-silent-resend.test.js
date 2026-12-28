/**
 * Failing repro: Gemini silently sends a second request.
 *
 * When Gemini answers a generateContent request with HTTP 400 rejecting the
 * thinking settings (thinkingConfig / includeThoughts) and reasoning is
 * Provider default, generateStructuredRecipe (lib/llm/providers/gemini.js)
 * quietly re-sends the request without thinkingConfig. Free-tier API keys have
 * a limited number of calls per day, and the approved change removes
 * this silent second request: a rejected request must surface its error after
 * exactly one HTTP request. GEMINI_MAX_ATTEMPTS is an unused retry setting
 * left over from the old retry loop and is to be deleted.
 *
 * fetch is mocked; no real API is called.
 *
 * On e6348a9 (v0.11.16): both tests fail.
 *
 * Note for the fix: tests/stream.test.js has two tests that currently require
 * the re-send ("re-sends once without thinkingConfig when Provider default is
 * rejected", "re-sends once for Gemini's real thinkingConfig 400 wording").
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import * as gemini from "../lib/llm/providers/gemini.js";

const THINKING_400 =
  'Invalid JSON payload received. Unknown name "thinkingConfig" at \'generation_config\': Cannot find field.';

describe("Gemini: a 400 rejecting thinking settings is not re-sent", () => {
  it("sends exactly one request and surfaces the error when Gemini rejects thinkingConfig with 400", async () => {
    let calls = 0;
    const result = await gemini.generateStructuredRecipe({
      apiKey: "AIzaSyMockKey_ABCDEFG_1234",
      model: "gemini-3.5-flash-lite",
      systemPrompt: "sys",
      userPayload: { task: "tabulate_recipe" },
      reasoning: "default",
      fetchImpl: async () => {
        calls += 1;
        return {
          ok: false,
          status: 400,
          headers: { get: () => null },
          async json() {
            return { error: { message: THINKING_400 } };
          },
        };
      },
    });
    assert.equal(result.ok, false, "a rejected request must surface an error");
    if (!result.ok) assert.ok(String(result.error).length > 0, "error message is empty");
    assert.equal(calls, 1, "Gemini requests sent for one rejected call: " + calls + " (expected 1)");
  });

  it("no longer exports or declares GEMINI_MAX_ATTEMPTS", () => {
    assert.equal(
      Object.hasOwn(gemini, "GEMINI_MAX_ATTEMPTS"),
      false,
      "GEMINI_MAX_ATTEMPTS is still exported",
    );
    const src = readFileSync(new URL("../lib/llm/providers/gemini.js", import.meta.url), "utf8");
    assert.doesNotMatch(src, /GEMINI_MAX_ATTEMPTS/, "gemini.js still mentions GEMINI_MAX_ATTEMPTS");
  });
});
