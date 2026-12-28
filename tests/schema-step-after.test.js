import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { validateRecipePayload } from "../lib/llm/schema.js";

/**
 * Round 2: validator for the optional step field after: string[] (step ids).
 * Semantics: the step is placed no earlier than the column right after each
 * listed step's column; it adds no rows. Links must point BACKWARD (to an
 * earlier step in data order), so a cycle is impossible in valid data.
 *
 * Error names asserted here are part of the contract the fix must implement
 * (code invalid_json):
 *   invalid_step_after     not an array of non-empty strings
 *   step_after_unknown     an id that is not a step of the table
 *   step_after_not_earlier the id is the step itself or a later step
 */

// sample recipe steps, in data order: step_1, step_2, step_3
function withAfter(columnIndex, value) {
  const p = structuredClone(SAMPLE_RECIPE_PAYLOAD);
  p.table.columns[columnIndex].after = value;
  return p;
}

describe("validateRecipePayload: after", () => {
  it("accepts after naming an earlier step", () => {
    const result = validateRecipePayload(withAfter(2, ["step_1"]));
    assert.equal(result.ok, true, result.ok ? "" : result.error);
  });

  it("accepts after with several earlier steps", () => {
    const result = validateRecipePayload(withAfter(2, ["step_1", "step_2"]));
    assert.equal(result.ok, true, result.ok ? "" : result.error);
  });

  it("keeps after on the validated data", () => {
    const result = validateRecipePayload(withAfter(2, ["step_1"]));
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.data.table.columns[2].after, ["step_1"]);
  });

  it("still accepts steps without after", () => {
    assert.equal(validateRecipePayload(structuredClone(SAMPLE_RECIPE_PAYLOAD)).ok, true);
  });

  it("rejects after that names an unknown step", () => {
    const result = validateRecipePayload(withAfter(2, ["step_missing"]));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "invalid_json");
      assert.equal(result.error, "step_after_unknown");
    }
  });

  it("rejects after that names the step itself", () => {
    const result = validateRecipePayload(withAfter(1, ["step_2"]));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "invalid_json");
      assert.equal(result.error, "step_after_not_earlier");
    }
  });

  it("rejects after that names a later step (links must point backward)", () => {
    const result = validateRecipePayload(withAfter(0, ["step_3"]));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "invalid_json");
      assert.equal(result.error, "step_after_not_earlier");
    }
  });

  it("rejects a cycle between two steps", () => {
    // step_2 after step_3 and step_3 after step_2: the backward rule forbids it.
    const p = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    p.table.columns[1].after = ["step_3"];
    p.table.columns[2].after = ["step_2"];
    const result = validateRecipePayload(p);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "invalid_json");
      assert.equal(result.error, "step_after_not_earlier");
    }
  });

  for (const [what, value] of [["a string", "step_1"], ["a non-string entry", ["step_1", 3]], ["an empty id", ["step_1", ""]]]) {
    it("rejects after that is " + what, () => {
      const result = validateRecipePayload(withAfter(2, value));
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.code, "invalid_json");
        assert.equal(result.error, "invalid_step_after");
      }
    });
  }
});
