import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildSystemPrompt, buildUserPayload } from "../lib/llm/prompts.js";
import {
  RECIPE_OUTPUT_SCHEMA,
  normalizeLayoutPayload,
  validateRecipePayload,
} from "../lib/llm/schema.js";
import { mockProvider } from "../lib/llm/providers/mock.js";

/**
 * Layout the prompt and JSON template describe. Since 857d841 each step
 * (entry of table.columns) carries ingredientRowIds (every ingredient row the
 * step works on, including contents carried from earlier steps). Steps are
 * sequential by default. after is not sent to the model; local validation
 * still accepts it on saved recipes. Requirements for the prompt:
 *   1. The JSON template/example shows ingredientRowIds on every step.
 *   2. Prep, note and storage rows are full-width rows (not steps).
 *   3. Cut/prep words go in the ingredient cell, past tense after a comma:
 *      "mushrooms, chopped", "garlic, minced".
 *   4. Cooking actions are steps.
 *   5. Efficiency: say only what the JSON schema/example cannot express, and
 *      say what the model should do rather than what it should not.
 *
 * Checks are concept-level regexes, not exact wording. "en" is the locale
 * lib/llm/pipeline.js passes to buildSystemPrompt.
 */

const systemPrompt = () => buildSystemPrompt("en");

// v0.11.19 approved prompt is 2307 characters. Leave a little headroom.
const SYSTEM_PROMPT_CHAR_BUDGET = 2400;

// Measured at 857d841: 4 negative lines; at 682ab2b: 3. Cleanup round must
// go below 3 ("Do not return a graph" must stay; tests/stream.test.js needs it).
const NEGATIVE_LINES_AT_857d841 = 3;
const NEGATIVE_RE = /\b(do not|don't|don’t|never)\b/i;

function contractColumn() {
  const payload = buildUserPayload({ title: "t", method: "jsonld", payload: {} }, "en");
  return payload.outputContract.table.columns[0];
}

function schemaColumnProperties() {
  return RECIPE_OUTPUT_SCHEMA.properties.table.properties.columns.items.properties;
}

/** Balanced {...} substrings of text that parse as JSON objects. */
function embeddedJsonObjects(text) {
  const found = [];
  for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (ch === "\\") i++;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          try {
            found.push(JSON.parse(text.slice(start, i + 1)));
          } catch {
            // not JSON
          }
          break;
        }
      }
    }
  }
  return found;
}

const isRecipeExample = (obj) =>
  Boolean(obj && typeof obj === "object" && obj.table && Array.isArray(obj.table.columns));

function assertStepsHaveRows(columns, where) {
  assert.ok(columns.length > 0, where + " has no steps");
  for (const column of columns) {
    assert.ok(
      Array.isArray(column.ingredientRowIds) && column.ingredientRowIds.length > 0,
      where + ": step " + column.id + " lacks a non-empty ingredientRowIds",
    );
  }
}

/**
 * A row's amount pill is drawn only inside the block of a step that lists the
 * row in ingredientRowIds (render.js renderMergedStepCell walks the step's
 * rows). A cell on any other step is silently dropped.
 */
function assertCellsInListedSteps(table, where) {
  const byId = new Map(table.columns.map((c) => [c.id, c]));
  for (const row of table.rows) {
    if (row.kind !== "ingredient" || !Array.isArray(row.cells)) continue;
    for (const cell of row.cells) {
      const step = byId.get(cell.columnId);
      assert.ok(step, where + ": row " + row.id + " has a cell on unknown step " + cell.columnId);
      assert.ok(
        step.ingredientRowIds.includes(row.id),
        where + ": row " + row.id + " has a cell on step " + cell.columnId + " that does not list it",
      );
    }
  }
}

const BASE_FORM_CUTS =
  /\b(chop|slice|dice|mince|cube|shred|grate|julienne|quarter|halve|crush|trim|peel|core|seed)\b/i;

describe("LLM prompt: JSON template/example shows the step-row fields", () => {
  it("user-message outputContract column lists ingredientRowIds", () => {
    assert.ok(
      Object.hasOwn(contractColumn(), "ingredientRowIds"),
      "outputContract.table.columns[0] has no ingredientRowIds",
    );
  });

  it("user-message outputContract column does not list an after link", () => {
    assert.equal(
      Object.hasOwn(contractColumn(), "after"),
      false,
      "outputContract.table.columns[0] still has after",
    );
    assert.ok(
      Object.hasOwn(contractColumn(), "ingredientRowIds"),
      "outputContract.table.columns[0] has no ingredientRowIds",
    );
    assert.ok(Object.hasOwn(contractColumn(), "parallel"), "outputContract.table.columns[0] has no parallel");
  });

  it("structured-output schema (sent to Gemini/xAI) allows ingredientRowIds and not after on steps", () => {
    const props = schemaColumnProperties();
    assert.ok(props.ingredientRowIds, "RECIPE_OUTPUT_SCHEMA column has no ingredientRowIds");
    assert.equal(Object.hasOwn(props, "after"), false, "RECIPE_OUTPUT_SCHEMA column still has after");
    assert.ok(props.parallel, "RECIPE_OUTPUT_SCHEMA column has no parallel");
  });

  it("keeps ingredientRowIds on the contract, and any embedded recipe example agrees", () => {
    // The approved v0.11.19 system prompt does not embed a worked example.
    // outputContract still names ingredientRowIds. If a recipe JSON example
    // is put back in the system prompt, it must validate and list rows.
    assert.ok(
      Object.hasOwn(contractColumn(), "ingredientRowIds"),
      "outputContract.table.columns[0] has no ingredientRowIds",
    );
    const examples = embeddedJsonObjects(systemPrompt()).filter(isRecipeExample);
    for (const example of examples) {
      // The prompt says "Do not return a graph"; the example must agree. The
      // real pipeline derives graph in normalizeLayoutPayload before validating.
      assert.ok(!Object.hasOwn(example, "graph"), "example includes a graph block");
      const result = validateRecipePayload(normalizeLayoutPayload(structuredClone(example)));
      assert.equal(result.ok, true, result.ok ? "" : result.error);
      assertStepsHaveRows(example.table.columns, "example");
      assertCellsInListedSteps(example.table, "example");
    }
  });
});

describe("LLM prompt: sample/mock provider output follows the new layout", () => {
  it("sample recipe validates and every step has a non-empty ingredientRowIds", async () => {
    const generated = await mockProvider.generateStructuredRecipe({});
    assert.equal(generated.ok, true);
    const result = validateRecipePayload(structuredClone(generated.data));
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    assertStepsHaveRows(generated.data.table.columns, "sample");
    assertCellsInListedSteps(generated.data.table, "sample");
  });

  it("sample ingredient labels use no base-form cut word after a comma", async () => {
    // Conditional ("where a cut applies"): the built-in sample (olive oil,
    // eggs, bread) has no cut words today, so this passes now.
    const generated = await mockProvider.generateStructuredRecipe({});
    const ingredients = generated.data.table.rows.filter((row) => row.kind === "ingredient");
    for (const row of ingredients) {
      const descriptors = String(row.label).split(",").slice(1).join(",");
      assert.doesNotMatch(
        descriptors,
        BASE_FORM_CUTS,
        'sample ingredient "' + row.label + '" uses a base-form cut word',
      );
    }
  });
});

describe("LLM prompt: concepts the JSON cannot express", () => {
  it("mentions ingredientRowIds", () => {
    assert.match(systemPrompt(), /ingredientRowIds/);
  });

  it("does not mention an after link", () => {
    assert.doesNotMatch(systemPrompt(), /\bafter\b/);
  });

  it("says prep, note and storage rows are full-width rows", () => {
    const prompt = systemPrompt();
    assert.match(prompt, /full[- ]width/i);
    assert.match(prompt, /\bprep\b/i);
    assert.match(prompt, /\bnotes?\b/i);
    assert.match(prompt, /\bstorage\b/i);
  });

  it("says cut words go in the ingredient label in past tense", () => {
    const prompt = systemPrompt();
    assert.match(prompt, /past[- ]tense/i);
    assert.match(prompt, /\b(chopped|minced|sliced|diced)\b/i);
  });

  it("says each cell's step lists that row in ingredientRowIds", () => {
    assert.match(
      systemPrompt(),
      /cells?\b[^\n.]{0,80}ingredientRowIds|ingredientRowIds[^\n.]{0,80}\bcells?\b/i,
    );
  });

  it("says cooking actions are steps", () => {
    assert.match(
      systemPrompt(),
      /cooking actions?[^\n.]{0,60}\bsteps?\b|\bsteps?\b[^\n.]{0,60}cooking actions?/i,
    );
  });
});

describe("LLM prompt: efficiency", () => {
  it("system prompt stays within the character budget", () => {
    const length = systemPrompt().length;
    assert.ok(
      length <= SYSTEM_PROMPT_CHAR_BUDGET,
      "system prompt is " + length + " chars, budget " + SYSTEM_PROMPT_CHAR_BUDGET,
    );
  });

  it("system prompt uses fewer negative-instruction lines than at 857d841", () => {
    const lines = systemPrompt()
      .split("\n")
      .filter((line) => NEGATIVE_RE.test(line));
    assert.ok(
      lines.length < NEGATIVE_LINES_AT_857d841,
      lines.length + " negative lines (want < " + NEGATIVE_LINES_AT_857d841 + "):\n" + lines.join("\n"),
    );
  });
});
