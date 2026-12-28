import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { listEnabledProviders, resolveModelId } from "../lib/llm/index.js";
import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { tabulateCandidate } from "../lib/llm/pipeline.js";
import {
  XAI_CONSOLE_URL,
  XAI_LANGUAGE_MODELS_URL,
  XAI_MAX_OUTPUT_TOKENS,
  XAI_QUOTA_MESSAGE,
  XAI_RESPONSES_URL,
  XAI_TRUNCATED_MESSAGE,
  buildResponsesBody,
  extractXaiText,
  generateStructuredRecipe,
  isGrokChatModel,
  listModels,
  parseXaiModelsResponse,
  validateKey,
} from "../lib/llm/providers/xai.js";
import { encodeSse, streamFromText } from "../lib/llm/sse.js";
import { renderRecipeTableHtml } from "../lib/table/render.js";
import { classifyLlmError } from "../lib/ux/llm-errors.js";

const FAKE_KEY = "xai-fake-key-for-unit-tests";

/**
 * @param {unknown} body
 */
/**
 * @param {string} answer
 * @param {{ thoughts?: string, incomplete?: boolean, error?: string, completed?: boolean }} [opts]
 */
function xaiSse(answer, opts = {}) {
  /** @type {{ event: string, data: unknown }[]} */
  const frames = [];
  if (opts.thoughts) {
    frames.push({
      event: "response.reasoning_summary_text.delta",
      data: { delta: opts.thoughts },
    });
  }
  if (answer) {
    frames.push({
      event: "response.output_text.delta",
      data: { delta: answer },
    });
  }
  if (opts.error) frames.push({ event: "error", data: { message: opts.error } });
  else if (opts.incomplete) {
    frames.push({ event: "response.incomplete", data: { type: "response.incomplete" } });
  } else if (opts.completed !== false) {
    frames.push({ event: "response.completed", data: { type: "response.completed" } });
  }
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: streamFromText(encodeSse(frames)),
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    async json() {
      return body;
    },
  };
}

describe("xAI model list", () => {
  it("keeps text chat models and aliases, and drops image, voice, and short-context ids", () => {
    const models = parseXaiModelsResponse({
      models: [
        {
          id: "grok-4.7",
          output_modalities: ["text"],
          context_length: 500000,
          aliases: ["grok-4-latest"],
        },
        {
          id: "grok-imagine-image",
          output_modalities: ["image"],
          context_length: 1024,
        },
        {
          id: "grok-voice-3",
          output_modalities: ["text"],
          context_length: 32000,
        },
        {
          id: "embedding-model",
          output_modalities: ["text"],
          context_length: 8192,
        },
        {
          id: "latest",
          output_modalities: ["text"],
          context_length: 131072,
          aliases: ["grok-imagine-latest"],
        },
      ],
    });
    assert.deepEqual(
      models.map((model) => model.id),
      ["grok-4-latest", "grok-4.7", "latest"],
    );
  });

  it("also accepts the /v1/models data array and skips image-priced rows", () => {
    const models = parseXaiModelsResponse({
      object: "list",
      data: [
        { id: "grok-4.3", completion_text_token_price: 25000, context_length: 1000000 },
        { id: "grok-imagine-image", image_price: 200000000, context_length: 1024 },
      ],
    });
    assert.deepEqual(models.map((model) => model.id), ["grok-4.3"]);
    assert.equal(isGrokChatModel({ id: "grok-4.6", output_modalities: ["text"] }), true);
    assert.equal(isGrokChatModel(null), false);
  });

  it("validates a key by listing language models and never puts the key in the URL", async () => {
    const fetchImpl = async (url, init) => {
      assert.equal(String(url), XAI_LANGUAGE_MODELS_URL);
      assert.equal(init?.headers?.Authorization, `Bearer ${FAKE_KEY}`);
      assert.equal(String(url).includes(FAKE_KEY), false);
      return jsonResponse({
        models: [
          { id: "grok-4.6", output_modalities: ["text"], context_length: 500000 },
          { id: "grok-4.7", output_modalities: ["text"], context_length: 500000 },
        ],
      });
    };
    const result = await validateKey(FAKE_KEY, { fetchImpl });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(
        result.models?.map((model) => model.id),
        ["grok-4.6", "grok-4.7"],
      );
    }
  });

  it("errors when the account list has no chat models", async () => {
    const fetchImpl = async () => jsonResponse({ models: [] });
    const result = await listModels(FAKE_KEY, { fetchImpl });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "no_chat_models");
  });

  it("rejects an invalid key without echoing it", async () => {
    const fetchImpl = async () =>
      jsonResponse({ error: { message: `Incorrect API key ${FAKE_KEY}` } }, 401);
    const result = await validateKey(FAKE_KEY, { fetchImpl });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.includes(FAKE_KEY), false);
      assert.match(result.error, /redacted/i);
    }
  });

  it("redacts the key on a network failure", async () => {
    const fetchImpl = async () => {
      throw new Error(`connect failed for ${FAKE_KEY}`);
    };
    const result = await listModels(FAKE_KEY, { fetchImpl });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.includes(FAKE_KEY), false);
  });

  it("returns missing_key for a blank key", async () => {
    const result = await validateKey("  ");
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "missing_key");
  });
});

describe("xAI responses request and mapping", () => {
  it("builds a stored-off JSON schema request without model-specific reasoning", () => {
    assert.equal(XAI_CONSOLE_URL, "https://console.x.ai/");

    const body = buildResponsesBody({
      model: "grok-4.7",
      systemPrompt: "sys",
      userText: "recipe",
    });
    assert.equal(body.store, false);
    assert.equal(body.stream, true);
    assert.equal(body.max_output_tokens, XAI_MAX_OUTPUT_TOKENS);
    assert.equal(body.reasoning, undefined);
    const format = /** @type {{ text: { format: { type: string, name: string } } }} */ (body)
      .text.format;
    assert.equal(format.type, "json_schema");
    assert.equal(format.name, "recipe_tabulation");

    const other = buildResponsesBody({
      model: "grok-4-latest",
      systemPrompt: "",
      userText: "",
    });
    assert.equal(other.reasoning, undefined);
    assert.equal(other.max_output_tokens, XAI_MAX_OUTPUT_TOKENS);
  });

  it("reads output_text parts and ignores reasoning items", () => {
    const text = extractXaiText({
      output: [
        { type: "reasoning", content: [{ type: "output_text", text: "thinking" }] },
        {
          type: "message",
          content: [{ type: "output_text", text: "{\"version\":1}" }],
        },
      ],
    });
    assert.equal(text, "{\"version\":1}");
    assert.equal(extractXaiText({ output_text: "  {\"a\":1}  " }), "{\"a\":1}");
    assert.equal(extractXaiText(null), "");
  });

  it("posts to /v1/responses and maps JSON onto the shared recipe schema", async () => {
    /** @type {unknown} */
    let sent = null;
    const fetchImpl = async (url, init) => {
      assert.equal(String(url), XAI_RESPONSES_URL);
      assert.equal(init?.headers?.Authorization, `Bearer ${FAKE_KEY}`);
      assert.equal(String(init?.body).includes(FAKE_KEY), false);
      sent = JSON.parse(String(init?.body));
      return xaiSse(JSON.stringify(SAMPLE_RECIPE_PAYLOAD), { thoughts: "Reading the method" });
    };

    const result = await tabulateCandidate({
      candidate: {
        title: "Host page title",
        method: "jsonld",
        payload: { name: "Host page title" },
      },
      settings: {
        providerId: "xai",
        apiKey: FAKE_KEY,
        modelId: "grok-4.3",
        modelOverride: " grok-4.7 ",
        useSampleRecipe: false,
      },
      fetchImpl,
      sleep: async () => {},
    });

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.usedSample, false);
      assert.equal(result.data.recipe.title, "Skillet Eggs with Toast");
      const html = renderRecipeTableHtml(result.data.table);
      assert.match(html, /<table/);
      assert.match(html, /olive oil/);
      assert.match(html, /Warm oil/);
    }
    assert.ok(sent && typeof sent === "object");
    assert.equal(/** @type {{ model?: string }} */ (sent).model, "grok-4.7");
    assert.equal(/** @type {{ store?: boolean }} */ (sent).store, false);
    assert.equal(resolveModelId({ modelId: "grok-4.3", modelOverride: " grok-4.7 " }), "grok-4.7");
  });

  it("sample mode still tabulates with xAI selected and no key", async () => {
    let called = false;
    const result = await tabulateCandidate({
      candidate: {
        title: "Example Domain",
        method: "visible-text",
        payload: "not a recipe",
      },
      settings: {
        providerId: "xai",
        apiKey: "",
        modelId: "",
        useSampleRecipe: true,
      },
      fetchImpl: async () => {
        called = true;
        throw new Error("network");
      },
    });
    assert.equal(called, false);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.usedSample, true);
      assert.equal(result.data.recipe.title, "Skillet Eggs with Toast");
    }
  });

  it("returns missing_key for live xAI tabulation without a key", async () => {
    const result = await tabulateCandidate({
      candidate: { title: "Soup", method: "visible-text", payload: "soup" },
      settings: {
        providerId: "xai",
        apiKey: "",
        modelId: "grok-4.7",
        useSampleRecipe: false,
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "missing_key");
  });
});

describe("xAI error handling", () => {
  it("returns a 429 once and does not retry", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse({ error: { message: "Rate limit exceeded" } }, 429);
    };
    const result = await generateStructuredRecipe({
      apiKey: FAKE_KEY,
      model: "grok-4.7",
      systemPrompt: "sys",
      userPayload: { task: "tabulate_recipe" },
      fetchImpl,
    });
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /Rate limit exceeded/);
    assert.equal(classifyLlmError("api_failure", "Rate limit exceeded"), "busy");
  });

  it("returns a 503 once and does not retry", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse(
        { error: { message: "The model is overloaded. Please try again later." } },
        503,
      );
    };
    const result = await generateStructuredRecipe({
      apiKey: FAKE_KEY,
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      fetchImpl,
    });
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /overloaded/i);
      assert.equal(classifyLlmError("api_failure", result.error), "busy");
    }
  });

  it("does not retry a billing failure", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse({ error: { message: "Insufficient credits" } }, 402);
    };
    const result = await generateStructuredRecipe({
      apiKey: FAKE_KEY,
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      fetchImpl,
      sleep: async () => {},
    });
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, XAI_QUOTA_MESSAGE);
    assert.equal(classifyLlmError("api_failure", XAI_QUOTA_MESSAGE), "quota");
  });

  it("returns model_not_found on 404 without retrying", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse({ error: { message: "model not found" } }, 404);
    };
    const result = await generateStructuredRecipe({
      apiKey: FAKE_KEY,
      model: "grok-does-not-exist",
      systemPrompt: "",
      userPayload: {},
      fetchImpl,
      sleep: async () => {},
    });
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "model_not_found");
  });

  it("treats a user abort as cancelled and does not call again", async () => {
    let calls = 0;
    const signal = AbortSignal.abort();
    const fetchImpl = async () => {
      calls += 1;
      const err = new Error("aborted");
      err.name = "AbortError";
      throw err;
    };
    const result = await generateStructuredRecipe({
      apiKey: FAKE_KEY,
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      fetchImpl,
      signal,
    });
    assert.equal(calls, 1);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "cancelled");
  });

  it("treats incomplete, empty, and non-JSON streams as failures", async () => {
    const empty = await generateStructuredRecipe({
      apiKey: FAKE_KEY,
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      fetchImpl: async () => xaiSse(""),
    });
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.error, "empty_response");

    const broken = await generateStructuredRecipe({
      apiKey: FAKE_KEY,
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      fetchImpl: async () => xaiSse("not-json"),
    });
    assert.equal(broken.ok, false);
    if (!broken.ok) assert.equal(broken.error, "json_parse_failed");

    const cut = await generateStructuredRecipe({
      apiKey: FAKE_KEY,
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      fetchImpl: async () => xaiSse("{\"version\":1", { incomplete: true }),
    });
    assert.equal(cut.ok, false);
    if (!cut.ok) assert.equal(cut.error, XAI_TRUNCATED_MESSAGE);
  });

  it("redacts the key from a 400 body", async () => {
    const result = await generateStructuredRecipe({
      apiKey: FAKE_KEY,
      model: "grok-4.7",
      systemPrompt: "",
      userPayload: {},
      fetchImpl: async () =>
        jsonResponse({ error: { message: `bad request ${FAKE_KEY}` } }, 400),
      sleep: async () => {},
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.includes(FAKE_KEY), false);
  });
});

describe("enabled providers", () => {
  it("offers Gemini and xAI only", () => {
    assert.deepEqual(
      listEnabledProviders().map((provider) => provider.id),
      ["gemini", "xai"],
    );
    const xai = listEnabledProviders().find((provider) => provider.id === "xai");
    assert.equal(xai?.displayName, "xAI Grok");
    assert.equal("fallbackModels" in (xai || {}), false);
  });
});
