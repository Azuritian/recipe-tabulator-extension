import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  computeBackoffMs,
  hasUsableTokenLimits,
  isDailyQuotaError,
  isModelNotFoundError,
  isStructuredTextModelId,
  listModels,
  parseGeminiModelsResponse,
  parseRetryAfterMs,
  redactSecret,
  validateKey,
} from "../lib/llm/providers/gemini.js";
import { resolveModelId } from "../lib/llm/index.js";

const MODELS_FIXTURE = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "fixtures", "gemini-models-list.json"),
    "utf8",
  ),
);

describe("parseGeminiModelsResponse", () => {
  it("maps provider payload to dropdown ids and skips non-generate / non-text models", () => {
    const models = parseGeminiModelsResponse({
      models: [
        {
          name: "models/gemini-2.0-flash",
          displayName: "Gemini 2.0 Flash",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/embedding-001",
          displayName: "Embedding",
          supportedGenerationMethods: ["embedContent"],
        },
        {
          name: "models/text-embedding-004",
          displayName: "Embed",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/gemini-2.5-pro",
          displayName: "Gemini 2.5 Pro",
          supportedGenerationMethods: ["generateContent", "countTokens"],
        },
        {
          name: "models/gemini-2.5-flash-preview-tts",
          displayName: "TTS",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/imagen-4.0-generate-001",
          displayName: "Imagen",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/lyria-realtime-exp",
          displayName: "Lyria",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/deep-research-pro-preview",
          displayName: "Deep Research",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/mystery-no-methods",
          displayName: "Mystery",
          supportedGenerationMethods: [],
        },
      ],
    });

    assert.deepEqual(
      models.map((m) => m.id),
      ["gemini-2.0-flash", "gemini-2.5-pro"],
    );
  });

  it("returns empty array on malformed payload", () => {
    assert.deepEqual(parseGeminiModelsResponse(null), []);
    assert.deepEqual(parseGeminiModelsResponse({ models: "nope" }), []);
  });

  it("classifies structured text model ids", () => {
    assert.equal(isStructuredTextModelId("gemini-2.5-flash"), true);
    assert.equal(isStructuredTextModelId("gemini-flash-latest"), true);
    assert.equal(isStructuredTextModelId("gemini-2.5-flash-preview-tts"), false);
    assert.equal(isStructuredTextModelId("imagen-4.0-generate-001"), false);
    assert.equal(isStructuredTextModelId("antigravity-preview-05-2026"), false);
    assert.equal(isStructuredTextModelId("gemini-2.5-computer-use-preview-10-2025"), false);
  });

  it("filters the live-style model list fixture to chat flash/pro only", () => {
    const models = parseGeminiModelsResponse(MODELS_FIXTURE);
    assert.deepEqual(
      models.map((m) => m.id),
      [
        "gemini-2.0-flash",
        "gemini-2.5-flash",
        "gemini-2.5-pro",
        "gemini-3-flash-preview",
        "gemini-flash-latest",
      ],
    );
    for (const blocked of [
      "antigravity-preview-05-2026",
      "gemini-2.5-computer-use-preview-10-2025",
      "gemini-3.5-transcribe",
      "gemini-nano-banana-2.1",
      "nano-banana-pro-preview",
      "gemini-omni-preview",
      "gemini-robotics-er-2-preview",
      "gemini-4-argon",
      "gemini-3.1-pro-preview-customtools",
      "gemini-2.5-flash-preview-tts",
    ]) {
      assert.equal(models.some((m) => m.id === blocked), false, blocked);
    }
  });

  it("rejects models with too-small token limits when reported", () => {
    assert.equal(hasUsableTokenLimits({ outputTokenLimit: 512 }), false);
    assert.equal(hasUsableTokenLimits({ inputTokenLimit: 4096 }), false);
    assert.equal(
      hasUsableTokenLimits({ inputTokenLimit: 100000, outputTokenLimit: 8192 }),
      true,
    );
  });
});

describe("validateKey / listModels with mocked fetch", () => {
  it("succeeds and returns parsed models", async () => {
    const apiKey = "AIzaSyTestKey_ABCDEFG_1234";
    const fetchImpl = async (url, init) => {
      assert.match(String(url), /generativelanguage\.googleapis\.com/);
      assert.equal(init?.headers?.["x-goog-api-key"], apiKey);
      assert.equal(String(url).includes(apiKey), false);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            models: [
              {
                name: "models/gemini-2.0-flash",
                displayName: "Flash",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          };
        },
      };
    };

    const result = await validateKey(apiKey, { fetchImpl });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.models?.[0]?.id, "gemini-2.0-flash");
    }
  });

  it("fails without echoing the API key", async () => {
    const apiKey = "AIzaSyLeakedKeyShouldNotAppear";
    const fetchImpl = async () => ({
      ok: false,
      status: 400,
      async json() {
        return {
          error: { message: `Invalid key ${apiKey} provided` },
        };
      },
    });

    const result = await validateKey(apiKey, { fetchImpl });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.includes(apiKey), false);
      assert.match(result.error, /redacted/i);
    }
  });

  it("errors when list is empty but HTTP ok (no hardcoded fallback)", async () => {
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      async json() {
        return { models: [] };
      },
    });

    const result = await listModels("AIzaSyEmptyListKey", { fetchImpl });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "no_generate_content_models");
  });

  it("returns missing_key for empty input", async () => {
    const result = await validateKey("  ");
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "missing_key");
  });
});

describe("redactSecret / resolveModelId / helpers", () => {
  it("redacts key-shaped tokens", () => {
    const key = "AIzaSyABCDEFGHIJKLMNOPQRSTUV";
    assert.equal(redactSecret(`failed ${key}`, key).includes(key), false);
  });

  it("uses a free-text model override when set, otherwise the selected model id", () => {
    assert.equal(resolveModelId({ modelId: "gemini-2.0-flash" }), "gemini-2.0-flash");
    assert.equal(resolveModelId({ modelId: "  " }), "");
    assert.equal(resolveModelId({}), "");
    assert.equal(
      resolveModelId({ modelId: "gemini-2.0-flash", modelOverride: " grok-4.7 " }),
      "grok-4.7",
    );
  });

  it("detects model-not-found responses", () => {
    assert.equal(isModelNotFoundError(404, "anything"), true);
    assert.equal(isModelNotFoundError(400, "models/foo is not found"), true);
    assert.equal(isModelNotFoundError(429, "rate limited"), false);
  });

  it("detects daily / long-window quota 429s", () => {
    assert.equal(
      isDailyQuotaError(429, "You exceeded your current quota: GenerateRequestsPerDayPerProject"),
      true,
    );
    assert.equal(isDailyQuotaError(429, "Resource exhausted", 3_600_000), true);
    assert.equal(isDailyQuotaError(429, "Resource exhausted", 2_000), false);
    assert.equal(isDailyQuotaError(503, "unavailable", 3_600_000), false);
  });

  it("parses Retry-After seconds", () => {
    assert.equal(
      parseRetryAfterMs({ get: (n) => (n === "retry-after" ? "2" : null) }),
      2000,
    );
  });

  it("computes backoff with Retry-After preference", () => {
    assert.equal(computeBackoffMs(0, 3500), 3500);
    const plain = computeBackoffMs(0);
    assert.ok(plain >= 500 && plain <= 750);
  });
});

