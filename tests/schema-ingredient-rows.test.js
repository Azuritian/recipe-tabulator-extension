import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { validateRecipePayload } from "../lib/llm/schema.js";

/**
 * Round 2: validator for the optional step field ingredientRowIds.
 * Error names asserted here are part of the contract the fix must implement:
 *   invalid_step_rows       not an array of non-empty strings
 *   step_unknown_row        an id that is not a row of the table
 *   step_row_not_ingredient the id names a prep, note or storage row
 */

function payload() {
  const p = structuredClone(SAMPLE_RECIPE_PAYLOAD);
  // add a note row and a storage prep row so every non-ingredient kind is present
  p.table.rows.push(
    { id: "note_1", kind: "note", label: "Eggs keep better at room temperature." },
    { id: "prep_store", kind: "prep", phase: "storage", label: "Best eaten right away." },
  );
  p.graph.nodes.push(
    { id: "note_1", kind: "note", label: "Eggs keep better at room temperature.", orderHint: 100 },
    { id: "prep_store", kind: "prep", phase: "storage", label: "Best eaten right away.", orderHint: 101 },
  );
  return p;
}

function withRows(ids) {
  const p = payload();
  p.table.columns[1].ingredientRowIds = ids;
  return p;
}

describe("validateRecipePayload: ingredientRowIds", () => {
  it("the base payload used here is valid", () => {
    const result = validateRecipePayload(payload());
    assert.equal(result.ok, true, result.ok ? "" : result.error);
  });

  it("accepts ingredientRowIds that name ingredient rows, including rows with no cell in the step", () => {
    // step_2 has a cell only on ing_eggs; ing_oil is carried in the pan.
    const result = validateRecipePayload(withRows(["ing_oil", "ing_eggs"]));
    assert.equal(result.ok, true, result.ok ? "" : result.error);
  });

  it("keeps ingredientRowIds on the validated data", () => {
    const result = validateRecipePayload(withRows(["ing_oil", "ing_eggs"]));
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.data.table.columns[1].ingredientRowIds, ["ing_oil", "ing_eggs"]);
    }
  });

  it("still accepts steps without ingredientRowIds", () => {
    assert.equal(validateRecipePayload(payload()).ok, true);
  });

  it("rejects an unknown row id", () => {
    const result = validateRecipePayload(withRows(["ing_oil", "ing_missing"]));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "invalid_json");
      assert.equal(result.error, "step_unknown_row");
    }
  });

  for (const [kind, id] of [["prep", "prep_heat"], ["note", "note_1"], ["storage", "prep_store"]]) {
    it("rejects a " + kind + " row id", () => {
      const result = validateRecipePayload(withRows(["ing_oil", id]));
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.code, "invalid_json");
        assert.equal(result.error, "step_row_not_ingredient");
      }
    });
  }

  for (const [what, value] of [["a string", "ing_oil"], ["a non-string entry", ["ing_oil", 3]], ["an empty id", ["ing_oil", ""]]]) {
    it("rejects ingredientRowIds that is " + what, () => {
      const result = validateRecipePayload(withRows(value));
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.code, "invalid_json");
        assert.equal(result.error, "invalid_step_rows");
      }
    });
  }
});
