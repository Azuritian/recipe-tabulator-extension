/**
 * Failing repro on a98130a (v0.11.18 plus the v0.11.19 docs).
 *
 * 1. Every approved prompt rule that belongs in the prompt
 *    (status covered, partial, MISSING, or AMBIGUOUS — not unnecessary, and
 *    not DUPLICATE) is present in buildSystemPrompt("en"), via a short phrase
 *    taken from tests/fixtures/prompt-v0.11.19.txt. Rule 37 is the absence of
 *    the word "after". The English prompt must equal that fixture.
 * 2. normalizeLayoutPayload treats a cell that has columnId and no display
 *    as a blank display "" (the cell stays; validation does not reject it
 *    with cell_missing_display).
 * 3. The Gemini generate request body has no temperature field.
 * 4. The Gemini model list includes text models that are not named flash or
 *    pro (gemini-4-hydrogen). TTS, image, music, embedding, and the other
 *    blocked families stay hidden. A model whose supportedGenerationMethods
 *    does not include generateContent stays hidden. -latest aliases stay.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { buildGeminiGenerateBody, isStructuredTextModelId, parseGeminiModelsResponse } from "../lib/llm/providers/gemini.js";
import { buildSystemPrompt } from "../lib/llm/prompts.js";
import { normalizeLayoutPayload, validateRecipePayload } from "../lib/llm/schema.js";

const here = dirname(fileURLToPath(import.meta.url));
const APPROVED_PROMPT = readFileSync(
  join(here, "fixtures", "prompt-v0.11.19.txt"),
  "utf8",
);

/**
 * Rules kept out of this list:
 * unnecessary (schema or code already handles them; the draft drops them): 5, 6, 11, 21.
 * DUPLICATE (the draft merges them into another line): 12, 14, 18.
 * @type {{ id: string, phrase: string }[]}
 */
const PROMPT_RULES = [
  { id: "1", phrase: "Output JSON only." },
  { id: "2", phrase: "Do not return a graph." },
  { id: "3", phrase: '{"version":1,"error":"no_recipe"}' },
  { id: "4", phrase: "Labels and headers in" },
  { id: "7", phrase: "Setup prep rows come first" },
  { id: "8", phrase: "keeping or reheating leftovers" },
  { id: "9", phrase: "with no cells" },
  { id: "10", phrase: "strict first-use order" },
  { id: "13", phrase: "Steps run in order." },
  { id: "15", phrase: "spans every row" },
  { id: "16", phrase: "terse imperative" },
  { id: "17", phrase: "at most one time or temperature" },
  { id: "19", phrase: "repeat N×" },
  { id: "20", phrase: "every tool the step uses" },
  { id: "22", phrase: "still in the same pan, bowl or mixture" },
  { id: "23", phrase: "List every ingredient the step adds." },
  { id: "24", phrase: "An ingredient set aside" },
  { id: "25", phrase: "Use only the recipe's ingredient list" },
  { id: "26", phrase: "A cell's step lists that row in ingredientRowIds." },
  { id: "27", phrase: "rinsed and drained" },
  { id: "28", phrase: "the one or two words a cook would say" },
  { id: "29", phrase: "the full recipe amount" },
  { id: "30", phrase: "leave that cell blank (no pill)." },
  { id: "31", phrase: 'Blank is "display":""' },
  { id: "32", phrase: "portions add up to totalAmount" },
  { id: "33", phrase: "not an instruction or cut" },
  { id: "34", phrase: "One cell per step that adds the ingredient" },
  { id: "35", phrase: "carried contents need no cell" },
  { id: "36", phrase: "tips the table cannot show" },
];

describe("v0.11.19 prompt rules", () => {
  it("includes every prompt rule from the v0.11.19 inventory", () => {
    const prompt = buildSystemPrompt("en");
    const missing = PROMPT_RULES.filter((rule) => !prompt.includes(rule.phrase)).map(
      (rule) => rule.id + ": " + rule.phrase,
    );
    assert.deepEqual(missing, []);
    // Rule 37: do not offer "after". The approved text has no key phrase for it.
    assert.equal(/\bafter\b/.test(prompt), false);
  });

  it("buildSystemPrompt('en') equals the approved prompt text", () => {
    assert.equal(buildSystemPrompt("en"), APPROVED_PROMPT);
  });
});

describe("v0.11.19 blank cell display", () => {
  it("treats a cell with columnId and no display as blank display", () => {
    const normalized = normalizeLayoutPayload({
      version: 1,
      recipe: { title: "Blank display" },
      table: {
        columns: [{ id: "cook", label: "Cook the onion", ingredientRowIds: ["onion"] }],
        rows: [
          {
            id: "onion",
            kind: "ingredient",
            label: "yellow onion",
            totalAmount: { value: 1, unit: "pc", display: "1" },
            cells: [{ columnId: "cook" }],
          },
        ],
      },
    });
    const cells = normalized.table.rows[0].cells;
    assert.equal(cells.length, 1);
    assert.equal(cells[0].columnId, "cook");
    assert.equal(Object.hasOwn(cells[0], "amount"), false);
    assert.equal(cells[0].display, "");
    const result = validateRecipePayload(normalized);
    assert.notEqual(result.ok ? "" : result.error, "cell_missing_display");
    assert.equal(result.ok, true, result.ok ? "" : result.error);
  });
});

describe("v0.11.19 Gemini request", () => {
  it("omits temperature from the generate request body", () => {
    const body = buildGeminiGenerateBody({
      systemPrompt: "Convert the recipe.",
      userText: "1 onion",
      reasoning: "low",
    });
    assert.equal(Object.hasOwn(body.generationConfig, "temperature"), false);
    assert.equal(JSON.stringify(body).includes('"temperature"'), false);
  });
});

describe("v0.11.19 Gemini model list", () => {
  it("lists text models not named flash or pro, and hides non-chat and non-generateContent models", () => {
    const models = parseGeminiModelsResponse({
      models: [
        {
          name: "models/gemini-4-hydrogen",
          displayName: "Gemini 4 Hydrogen",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/gemini-exp-1206",
          displayName: "Gemini Exp",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/gemini-flash-latest",
          displayName: "Gemini Flash Latest",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/gemini-pro-latest",
          displayName: "Gemini Pro Latest",
          supportedGenerationMethods: ["generateContent"],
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
          name: "models/text-embedding-004",
          displayName: "Embedding",
          supportedGenerationMethods: ["generateContent", "embedContent"],
        },
        {
          name: "models/gemini-4-argon",
          displayName: "Argon",
          supportedGenerationMethods: ["generateContent"],
        },
        {
          name: "models/gemini-4-helium",
          displayName: "Gemini 4 Helium",
          supportedGenerationMethods: ["countTokens"],
        },
        {
          name: "models/gemini-exp-1114",
          displayName: "No methods field",
        },
      ],
    });
    assert.deepEqual(
      models.map((model) => model.id),
      ["gemini-4-hydrogen", "gemini-exp-1206", "gemini-flash-latest", "gemini-pro-latest"],
    );
    for (const hidden of [
      "gemini-2.5-flash-preview-tts",
      "imagen-4.0-generate-001",
      "lyria-realtime-exp",
      "text-embedding-004",
      "gemini-4-argon",
      "gemini-4-helium",
      "gemini-exp-1114",
    ]) {
      assert.equal(models.some((model) => model.id === hidden), false, hidden);
    }
    assert.equal(isStructuredTextModelId("gemini-4-hydrogen"), true);
    assert.equal(isStructuredTextModelId("gemini-exp-1206"), true);
    assert.equal(isStructuredTextModelId("gemini-flash-latest"), true);
    assert.equal(isStructuredTextModelId("gemini-pro-latest"), true);
    assert.equal(isStructuredTextModelId("gemini-2.5-flash-preview-tts"), false);
    assert.equal(isStructuredTextModelId("imagen-4.0-generate-001"), false);
    assert.equal(isStructuredTextModelId("lyria-realtime-exp"), false);
    assert.equal(isStructuredTextModelId("text-embedding-004"), false);
    assert.equal(isStructuredTextModelId("gemini-4-argon"), false);
  });
});
