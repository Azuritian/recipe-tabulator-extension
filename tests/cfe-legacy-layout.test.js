import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { renderRecipeTableHtml } from "../lib/table/render.js";
import { tableCells } from "./helpers/html-grid.js";

/**
 * Legacy tables (steps without ingredientRowIds) must render exactly as they
 * did at a7f9b65: one column per step in data order, a step's rows taken from
 * its cells. The snapshot is the STRUCTURE of the a7f9b65 output (cell
 * positions, spans, step ids, text), not class names, so styling can change.
 * This test passes today and must keep passing after the fix.
 */

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "cfe");
const snapshot = JSON.parse(readFileSync(join(fixtures, "legacy-layout.snapshot.json"), "utf8"));

function structure(table) {
  const html = renderRecipeTableHtml(table);
  const rowIds = [...html.matchAll(/<tr\b[^>]*data-row-id="([^"]*)"/g)].map((m) => m[1]);
  const cells = tableCells(html).map((c) => ({
    rowIndex: c.rowIndex,
    col: c.col,
    rowspan: c.rowspan,
    colspan: c.colspan,
    tag: c.tag,
    columnId: (c.attrs.match(/data-column-id="([^"]*)"/) || [])[1] || null,
    instruction: c.inner.includes("rt-step-instruction"),
    text: c.text,
  }));
  return { rowIds, cells };
}

describe("legacy layout (no ingredientRowIds)", () => {
  for (const name of ["beef-stroganoff", "ratatouille", "chicken-mushroom-marsala"]) {
    it(name + " renders the same structure as a7f9b65", () => {
      const fx = JSON.parse(readFileSync(join(fixtures, name + ".json"), "utf8"));
      assert.ok(fx.table.columns.every((c) => c.ingredientRowIds === undefined));
      assert.deepEqual(structure(fx.table), snapshot[name]);
    });
  }

  it("the sample recipe renders the same structure as a7f9b65", () => {
    assert.ok(SAMPLE_RECIPE_PAYLOAD.table.columns.every((c) => c.ingredientRowIds === undefined));
    assert.deepEqual(structure(SAMPLE_RECIPE_PAYLOAD.table), snapshot["sample-recipe"]);
  });

  it("legacy Marsala still uses one column per step (no sharing without ingredientRowIds)", () => {
    const fx = JSON.parse(readFileSync(join(fixtures, "chicken-mushroom-marsala.json"), "utf8"));
    const cols = structure(fx.table).cells.filter((c) => c.instruction).map((c) => c.col - 1);
    assert.deepEqual(cols.slice().sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6]);
  });
});
