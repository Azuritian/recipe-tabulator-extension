/**
 * Failing repro: "after" is still offered to the model.
 *
 * Steps are sequential by default (v0.11.16), so the optional after link adds
 * nothing for new recipes. The approved change removes after from what we send the
 * model (the system prompt, the user-message outputContract, and
 * RECIPE_OUTPUT_SCHEMA), while keeping local support so old saved recipes that
 * use after still load and lay out the same.
 *
 * Tests 1 and 2 fail on e6348a9 (v0.11.16). Test 3 is the backward-compat
 * guard: it passes now and must keep passing.
 *
 * Note for the fix: tests/llm-prompt-step-rows.test.js currently asserts the
 * opposite (prompt, outputContract and schema mention/allow after).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { buildSystemPrompt, buildUserPayload, formatUserPrompt } from "../lib/llm/prompts.js";
import { normalizeLayoutPayload, RECIPE_OUTPUT_SCHEMA, validateRecipePayload } from "../lib/llm/schema.js";
import { renderRecipeTableHtml } from "../lib/table/render.js";
import { stepPlacements } from "./helpers/html-grid.js";

const here = dirname(fileURLToPath(import.meta.url));
const AFTER_CONTEXT = /.{0,30}\bafter\b.{0,30}/gi;

describe("1: prompt sent to the model does not mention after", () => {
  it("system prompt has no after", () => {
    const hits = buildSystemPrompt().match(AFTER_CONTEXT) || [];
    assert.equal(hits.length, 0, "system prompt mentions after: " + JSON.stringify(hits));
  });

  it("user message (outputContract) has no after", () => {
    const user = formatUserPrompt(
      buildUserPayload({ title: "t", method: "visible-text", payload: "recipe text" }),
    );
    const hits = user.match(AFTER_CONTEXT) || [];
    assert.equal(hits.length, 0, "user message mentions after: " + JSON.stringify(hits));
  });
});

describe("2: RECIPE_OUTPUT_SCHEMA step has no after property", () => {
  it("step object properties do not include after", () => {
    const props = RECIPE_OUTPUT_SCHEMA.properties.table.properties.columns.items.properties;
    assert.equal(Object.hasOwn(props, "after"), false, "RECIPE_OUTPUT_SCHEMA step still has after");
    assert.ok(props.ingredientRowIds, "ingredientRowIds missing");
    assert.ok(props.parallel, "parallel missing");
  });
});

describe("3: guard: old recipes that use after still load and lay out the same", () => {
  it("live Gemini call3 answer (6 steps with after) validates and keeps today's columns 0..7", () => {
    const raw = JSON.parse(
      readFileSync(join(here, "fixtures", "gemini-call3-after-live.json"), "utf8"),
    );
    const payload = normalizeLayoutPayload(structuredClone(raw));
    const result = validateRecipePayload(structuredClone(payload));
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    assert.deepEqual(
      payload.table.columns.map((c) => c.after ?? null),
      [null, ["c1"], ["c2"], ["c3"], null, ["c5"], ["c4", "c6"], ["c7"]],
      "after links are not kept on the normalized payload",
    );
    const ids = payload.table.columns.map((c) => c.id);
    const placed = stepPlacements(renderRecipeTableHtml(payload.table), ids);
    const actual = ids.map((id) => ({ id, col: placed.get(id).col, drawn: placed.get(id).count }));
    assert.deepEqual(
      actual,
      ids.map((id, i) => ({ id, col: i, drawn: 1 })),
    );
  });

  it("a step with parallel: true and after: [earlier] is still pushed right of that earlier step", () => {
    // s2 is parallel (would sit in column 0) but after [s1] pushes it to column 1.
    const steps = [
      { id: "s1", rows: ["a"] },
      { id: "s2", rows: ["b"], parallel: true, after: ["s1"] },
      { id: "s3", rows: ["c"] },
    ];
    const raw = {
      version: 1,
      recipe: { title: "T" },
      table: {
        columns: steps.map((s, i) => ({
          id: s.id,
          label: s.id,
          index: i,
          ingredientRowIds: s.rows,
          ...(s.after ? { after: s.after } : {}),
          ...(s.parallel !== undefined ? { parallel: s.parallel } : {}),
        })),
        rows: ["a", "b", "c"].map((id) => ({
          id,
          kind: "ingredient",
          label: id,
          totalAmount: { display: "1" },
          cells: [{ columnId: steps.find((s) => s.rows.includes(id)).id, display: "" }],
        })),
      },
    };
    const payload = normalizeLayoutPayload(raw);
    const result = validateRecipePayload(structuredClone(payload));
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    const placed = stepPlacements(renderRecipeTableHtml(payload.table), ["s1", "s2", "s3"]);
    assert.deepEqual(
      ["s1", "s2", "s3"].map((id) => placed.get(id).col),
      [0, 1, 2],
    );
  });
});
