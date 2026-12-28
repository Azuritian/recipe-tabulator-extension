import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import {
  buildGeminiGenerateBody,
  GEMINI_MAX_OUTPUT_TOKENS,
  generateStructuredRecipe as generateGemini,
  isUnsupportedThinkingConfigError,
} from "../lib/llm/providers/gemini.js";
import {
  applyXaiSseEvent,
  buildResponsesBody,
  generateStructuredRecipe as generateXai,
  XAI_MAX_OUTPUT_TOKENS,
} from "../lib/llm/providers/xai.js";
import { buildSystemPrompt } from "../lib/llm/prompts.js";
import {
  CANCELLED,
  GENERATION_DISCONNECT_MESSAGE,
  GENERATION_INACTIVITY_MESSAGE,
  REASONING_REJECTED_MESSAGE,
  encodeSse,
  geminiThinkingLevel,
  latestThoughtLine,
  streamFromText,
  xaiReasoningEffort,
} from "../lib/llm/sse.js";

const RECIPE_JSON = JSON.stringify(SAMPLE_RECIPE_PAYLOAD);

/**
 * @param {string} sse
 * @param {number} [status]
 */
function sseResponse(sse, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    body: streamFromText(sse),
    async json() {
      return {};
    },
  };
}

describe("reasoning request shapes", () => {
  it("omits the field for provider default and maps the three levels", () => {
    assert.equal(xaiReasoningEffort("default"), null);
    assert.equal(xaiReasoningEffort(undefined), null);
    assert.equal(xaiReasoningEffort("low"), "low");
    assert.equal(geminiThinkingLevel("medium"), "MEDIUM");
    assert.equal(geminiThinkingLevel("high"), "HIGH");
    assert.equal(geminiThinkingLevel("default"), null);

    const xai = buildResponsesBody({
      model: "grok-4.7",
      systemPrompt: "",
      userText: "hi",
      reasoning: "low",
    });
    assert.equal(xai.stream, true);
    assert.deepEqual(xai.reasoning, { effort: "low" });
    const xaiDefault = buildResponsesBody({
      model: "grok-4.7",
      systemPrompt: "",
      userText: "hi",
      reasoning: "default",
    });
    assert.equal(xaiDefault.reasoning, undefined);

    const gemini = buildGeminiGenerateBody({
      systemPrompt: "",
      userText: "hi",
      reasoning: "high",
    });
    assert.deepEqual(gemini.generationConfig.thinkingConfig, {
      includeThoughts: true,
      thinkingLevel: "HIGH",
    });
    assert.equal("thinkingBudget" in gemini.generationConfig.thinkingConfig, false);
    const geminiDefault = buildGeminiGenerateBody({
      systemPrompt: "",
      userText: "hi",
    });
    assert.deepEqual(geminiDefault.generationConfig.thinkingConfig, {
      includeThoughts: true,
    });
    assert.equal(GEMINI_MAX_OUTPUT_TOKENS, 16384);
    assert.equal(XAI_MAX_OUTPUT_TOKENS, GEMINI_MAX_OUTPUT_TOKENS);
    assert.equal(geminiDefault.generationConfig.maxOutputTokens, 16384);
    assert.equal(geminiDefault.generationConfig.responseSchema, undefined);
    assert.equal(geminiDefault.generationConfig.responseJsonSchema.additionalProperties, false);
    assert.equal(
      geminiDefault.generationConfig.responseJsonSchema,
      gemini.generationConfig.responseJsonSchema,
    );
  });
});

describe("Gemini SSE", () => {
  it("keeps thought parts separate and parses the answer at the end", async () => {
    /** @type {string[]} */
    const phases = [];
    const sse = encodeSse([
      {
        data: {
          candidates: [{ content: { parts: [{ thought: true, text: "Check amounts. " }] } }],
        },
      },
      {
        data: {
          candidates: [{ content: { parts: [{ thought: true, text: "Then the table." }] } }],
        },
      },
      {
        data: {
          candidates: [{ content: { parts: [{ text: RECIPE_JSON.slice(0, 40) }] } }],
        },
      },
      {
        data: {
          candidates: [{ content: { parts: [{ text: RECIPE_JSON.slice(40) }] } }],
        },
      },
    ]);
    const result = await generateGemini({
      apiKey: "AIzaSyStreamKey_ABCDEFG",
      model: "gemini-2.0-flash",
      systemPrompt: "sys",
      userPayload: { task: "tabulate_recipe" },
      fetchImpl: async (url, init) => {
        assert.match(String(url), /:streamGenerateContent\?alt=sse$/);
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(body.generationConfig.thinkingConfig, { includeThoughts: true });
        return sseResponse(sse);
      },
      onProgress: (progress) => phases.push(progress.phase),
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.data.recipe.title, "Skillet Eggs with Toast");
    assert.equal(phases.includes("thinking"), true);
    assert.equal(phases.includes("writing"), true);
  });

  it("does not retry a 429 and reports a rejected reasoning setting once", async () => {
    let busyCalls = 0;
    const busy = await generateGemini({
      apiKey: "AIzaSyStreamKey_ABCDEFG",
      model: "gemini-2.0-flash",
      systemPrompt: "",
      userPayload: {},
      fetchImpl: async () => {
        busyCalls += 1;
        return {
          ok: false,
          status: 429,
          headers: { get: () => null },
          async json() {
            return { error: { message: "Resource exhausted" } };
          },
        };
      },
    });
    assert.equal(busyCalls, 1);
    assert.equal(busy.ok, false);
    if (!busy.ok) assert.notEqual(busy.error, "Daily Gemini quota reached for this model; try another model or wait until it resets.");

    const quota = await generateGemini({
      apiKey: "AIzaSyStreamKey_ABCDEFG",
      model: "gemini-2.0-flash",
      systemPrompt: "",
      userPayload: {},
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        headers: { get: (name) => (String(name).toLowerCase() === "retry-after" ? "3600" : null) },
        async json() {
          return { error: { message: "Resource exhausted" } };
        },
      }),
    });
    assert.equal(quota.ok, false);
    if (!quota.ok) {
      assert.match(quota.error, /Daily Gemini quota/);
    }

    let rejectCalls = 0;
    const rejected = await generateGemini({
      apiKey: "AIzaSyStreamKey_ABCDEFG",
      model: "gemini-2.0-flash",
      systemPrompt: "",
      userPayload: {},
      reasoning: "low",
      fetchImpl: async () => {
        rejectCalls += 1;
        return {
          ok: false,
          status: 400,
          async json() {
            return { error: { message: "thinkingLevel is not supported" } };
          },
        };
      },
    });
    assert.equal(rejectCalls, 1);
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.error, REASONING_REJECTED_MESSAGE);
  });

  it("surfaces the error and does not re-send when Provider default thinkingConfig is rejected", async () => {
    const message = "includeThoughts is not supported for this model";
    /** @type {unknown[]} */
    const bodies = [];
    const result = await generateGemini({
      apiKey: "AIzaSyStreamKey_ABCDEFG",
      model: "gemini-2.0-flash",
      systemPrompt: "sys",
      userPayload: { task: "tabulate_recipe" },
      reasoning: "default",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body.generationConfig.thinkingConfig ?? null);
        return {
          ok: false,
          status: 400,
          headers: { get: () => null },
          async json() {
            return { error: { message } };
          },
        };
      },
    });
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0], { includeThoughts: true });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, message);
  });

  it("surfaces Gemini's real thinkingConfig 400 and does not re-send", async () => {
    const unknownName =
      'Invalid JSON payload received. Unknown name "thinkingConfig" at \'generation_config\': Cannot find field.';
    const includeThoughts =
      "include_thoughts is only enabled when thinking is enabled";
    assert.equal(isUnsupportedThinkingConfigError(400, unknownName), true);
    assert.equal(isUnsupportedThinkingConfigError(400, includeThoughts), true);
    assert.equal(
      isUnsupportedThinkingConfigError(
        400,
        'Invalid JSON payload received. Unknown name "temperature"',
      ),
      false,
    );

    for (const message of [unknownName, includeThoughts]) {
      /** @type {unknown[]} */
      const bodies = [];
      const result = await generateGemini({
        apiKey: "AIzaSyStreamKey_ABCDEFG",
        model: "gemini-2.0-flash",
        systemPrompt: "",
        userPayload: {},
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body));
          bodies.push(body.generationConfig.thinkingConfig ?? null);
          return {
            ok: false,
            status: 400,
            headers: { get: () => null },
            async json() {
              return { error: { message } };
            },
          };
        },
      });
      assert.equal(bodies.length, 1, message);
      assert.deepEqual(bodies[0], { includeThoughts: true }, message);
      assert.equal(result.ok, false, message);
      if (!result.ok) assert.equal(result.error, message, message);
    }
  });

  it("reports MAX_TOKENS with partial JSON and suggests Low reasoning", async () => {
    const result = await generateGemini({
      apiKey: "AIzaSyStreamKey_ABCDEFG",
      model: "gemini-2.5-flash",
      systemPrompt: "",
      userPayload: {},
      fetchImpl: async () =>
        sseResponse(
          encodeSse([
            {
              data: {
                candidates: [
                  {
                    content: { parts: [{ text: "{\"version\":1" }] },
                    finishReason: "MAX_TOKENS",
                  },
                ],
              },
            },
          ]),
        ),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /Low reasoning/);
  });
});

describe("xAI SSE", () => {
  it("accumulates thought deltas and parses JSON only after completed", async () => {
    /** @type {{ phase: string, thought: string }[]} */
    const progress = [];
    const sse = encodeSse([
      { event: "response.reasoning_text.delta", data: { delta: "Look at " } },
      { event: "response.reasoning_summary_text.delta", data: { delta: "the oil." } },
      { event: "response.output_text.delta", data: { delta: RECIPE_JSON.slice(0, 20) } },
      { event: "response.output_text.delta", data: { delta: RECIPE_JSON.slice(20) } },
      { event: "response.completed", data: { type: "response.completed" } },
    ]);
    const result = await generateXai({
      apiKey: "xai-fake-key-for-unit-tests",
      model: "grok-4.7",
      systemPrompt: "sys",
      userPayload: { task: "tabulate_recipe" },
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.stream, true);
        assert.equal(body.reasoning, undefined);
        return sseResponse(sse);
      },
      onProgress: (update) => progress.push(update),
    });
    assert.equal(result.ok, true);
    assert.equal(progress.some((item) => item.thought.includes("the oil")), true);
    assert.equal(progress.at(-1)?.phase, "writing");
  });

  it("surfaces an error event and an incomplete event without a second request", async () => {
    let calls = 0;
    const failed = await generateXai({
      apiKey: "xai-fake-key-for-unit-tests",
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      fetchImpl: async () => {
        calls += 1;
        return sseResponse(
          encodeSse([{ event: "error", data: { message: "upstream failed" } }]),
        );
      },
    });
    assert.equal(calls, 1);
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.match(failed.error, /upstream failed/);

    const incomplete = await generateXai({
      apiKey: "xai-fake-key-for-unit-tests",
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      fetchImpl: async () =>
        sseResponse(
          encodeSse([
            { event: "response.output_text.delta", data: { delta: "{" } },
            { event: "response.incomplete", data: {} },
          ]),
        ),
    });
    assert.equal(incomplete.ok, false);
    if (!incomplete.ok) assert.match(incomplete.error, /cut off/i);
  });

  it("returns cancelled when the caller aborts and quiet when the stream stalls", async () => {
    const signal = AbortSignal.abort();
    const cancelled = await generateXai({
      apiKey: "xai-fake-key-for-unit-tests",
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      signal,
      fetchImpl: async () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      },
    });
    assert.equal(cancelled.ok, false);
    if (!cancelled.ok) assert.equal(cancelled.error, CANCELLED);

    const capped = await generateXai({
      apiKey: "xai-fake-key-for-unit-tests",
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      inactivityMs: 20,
      fetchImpl: async (_url, init) => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener("abort", () => {
              try {
                controller.error(Object.assign(new Error("aborted"), { name: "AbortError" }));
              } catch {
                // already errored
              }
            });
          },
        }),
      }),
    });
    assert.equal(capped.ok, false);
    if (!capped.ok) assert.equal(capped.error, GENERATION_INACTIVITY_MESSAGE);

    const keptAlive = await generateXai({
      apiKey: "xai-fake-key-for-unit-tests",
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      inactivityMs: 80,
      fetchImpl: async (_url, init) => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        body: new ReadableStream({
          async start(controller) {
            const encode = new TextEncoder();
            const abort = () => {
              try {
                controller.error(Object.assign(new Error("aborted"), { name: "AbortError" }));
              } catch {
                // already closed
              }
            };
            init?.signal?.addEventListener("abort", abort);
            controller.enqueue(encode.encode(": keep-alive\n\n"));
            await new Promise((resolve) => setTimeout(resolve, 50));
            controller.enqueue(encode.encode(": keep-alive\n\n"));
            await new Promise((resolve) => setTimeout(resolve, 50));
            controller.enqueue(
              encode.encode(
                encodeSse([
                  { event: "response.output_text.delta", data: { delta: RECIPE_JSON } },
                  { event: "response.completed", data: {} },
                ]),
              ),
            );
            controller.close();
          },
        }),
      }),
    });
    assert.equal(keptAlive.ok, true);
  });

  it("aborts 60s after the last received byte, including a partial event", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const encoder = new TextEncoder();
      /** @type {((chunk: string | null) => void) | null} */
      let push = null;
      const body = new ReadableStream({
        pull(controller) {
          return new Promise((resolve) => {
            push = (chunk) => {
              push = null;
              if (chunk != null) controller.enqueue(encoder.encode(chunk));
              resolve();
            };
          });
        },
        cancel() {
          const resume = push;
          push = null;
          resume?.(null);
        },
      });
      const pending = generateXai({
        apiKey: "xai-fake-key-for-unit-tests",
        model: "grok-4.7",
        systemPrompt: "",
        userPayload: {},
        inactivityMs: 60_000,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          body,
        }),
      });
      const waitPush = async () => {
        for (let i = 0; i < 20 && !push; i += 1) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        assert.equal(typeof push, "function");
      };
      await waitPush();
      const send = push;
      send('data: {"delta":"a"}\n');
      await waitPush();
      mock.timers.tick(50_000);
      const sendLater = push;
      sendLater('{"delta":"b"}');
      await waitPush();
      let settled = false;
      pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      mock.timers.tick(59_000);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(settled, false);
      mock.timers.tick(1_000);
      const result = await pending;
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.error, GENERATION_INACTIVITY_MESSAGE);
    } finally {
      mock.timers.reset();
    }
  });

  it("treats a stream that ends before completed as a disconnect", () => {
    const state = {
      thoughts: "",
      answer: "partial",
      completed: false,
      incomplete: false,
      error: "",
    };
    applyXaiSseEvent(state, {
      event: "response.output_text.delta",
      data: JSON.stringify({ delta: "x" }),
    });
    assert.equal(state.completed, false);
    assert.equal(state.answer, "partialx");
    assert.equal(GENERATION_DISCONNECT_MESSAGE.includes("Retry"), true);
    const thought =
      "Check the salt. It is being seasoned, not an ingredient. Then the chiles go in next";
    assert.equal(
      latestThoughtLine(thought),
      "It is being seasoned, not an ingredient.",
    );
    const longLine = latestThoughtLine(`${"seasoned ingredient ".repeat(20)}.`);
    assert.equal(longLine.startsWith("seasoned ingredient"), true);
    assert.match(longLine, /(?:seasoned|ingredient)…$/);
    assert.equal(longLine.startsWith("…"), false);
    assert.equal(
      latestThoughtLine("Use 1.5 cups of flour. Then add salt."),
      "Then add salt.",
    );
    assert.equal(
      latestThoughtLine("1. Preheat the oven to 350 and wait"),
      "1. Preheat the oven to 350 and wait",
    );
    assert.equal(
      latestThoughtLine("Check salt. 1. Preheat the oven."),
      "1. Preheat the oven.",
    );
    assert.equal(
      latestThoughtLine("Check the salt. Preheat the oven to 350. Then mix"),
      "Preheat the oven to 350.",
    );
    assert.equal(
      latestThoughtLine("Preheat the oven to 350. Then mix the batter."),
      "Then mix the batter.",
    );
    assert.equal(
      latestThoughtLine("Add 1 tbsp. of oil slowly. Next the salt."),
      "Next the salt.",
    );
    assert.equal(
      latestThoughtLine("Check salt. Add 1 tbsp. of oil slowly"),
      "Check salt.",
    );
  });
});

describe("shared prompt", () => {
  it("states the sectioned prompt for both providers", () => {
    const prompt = buildSystemPrompt("en");
    assert.match(prompt, /Structure:\n-/);
    assert.match(prompt, /Steps:\n-/);
    assert.match(prompt, /Ingredient rows:\n-/);
    assert.match(
      prompt,
      /\nCells:\n- When one step uses an ingredient's whole amount, leave that cell blank \(no pill\)\./,
    );
    assert.match(prompt, /totalAmount: the full recipe amount/);
    assert.match(prompt, /Do not return a graph/);
    assert.match(prompt, /Labels and headers in English\.$/);
    assert.match(prompt, /make-ahead work/);
    assert.match(prompt, /shortName: the one or two words a cook would say/);
    assert.match(prompt, /a duration \("30 sec"\)/);
    assert.match(prompt, /pre-step actions outside the dish \(preheat, salted pasta water, grease pan\)/);
    assert.match(prompt, /Use only the recipe's ingredient list/);
    assert.match(
      prompt,
      /When one step uses an ingredient's whole amount, leave that cell blank \(no pill\)/,
    );
    assert.match(prompt, /one pill per portion/);
    assert.match(prompt, /carried contents need no cell/);
    assert.doesNotMatch(prompt, /Do not mix blank whole-use cells with partial pills/);
    assert.match(prompt, /notes: tips the table cannot show/);
    assert.match(prompt, /tools: every tool the step uses/);
    assert.doesNotMatch(prompt, /Tool cell:/);
    assert.match(prompt, /strict first-use order/);
    const spanish = buildSystemPrompt("es");
    assert.match(spanish, /Labels and headers in es\.$/);
    assert.doesNotMatch(spanish, /\ben\b/);
  });
});
