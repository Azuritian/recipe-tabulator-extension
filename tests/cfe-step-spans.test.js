import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { renderRecipeTableHtml, sortedRows } from "../lib/table/render.js";
import { stepInstructionCells } from "./helpers/html-grid.js";

/**
 * Repro for the step-cell bug in PR #17 (v0.11.7).
 *
 * Cooking for Engineers (CFE) draws each step as ONE cell that spans exactly
 * the ingredient rows that step combines, starting at the first of those rows.
 * The fixtures are built from the real CFE tables (see tests/fixtures/cfe/*.json,
 * "expectedSteps"). Prep text such as "fine dice" is already folded into the
 * ingredient label, so only real steps remain.
 *
 * Today the renderer puts every step's instruction in the FIRST body row and
 * draws per-ingredient boxes instead of one block per step, so these fail.
 */

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "cfe");
const load = (name) => JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));

const CASES = [
  ["beef-stroganoff", "https://www.cookingforengineers.com/recipe/122/Beef-Stroganoff"],
  ["ratatouille", "https://www.cookingforengineers.com/recipe/227/Ratatouille"],
  ["chicken-mushroom-marsala", "https://www.cookingforengineers.com/recipe/59/Chicken-Mushroom-Marsala"],
];

for (const [name, url] of CASES) {
  describe("CFE step cells: " + name, () => {
    const fx = load(name);

    it("fixture is from " + url + " and already in first-use row order", () => {
      assert.equal(fx.source, url);
      const rows = sortedRows(fx.table);
      assert.deepEqual(
        rows.map((r) => r.id),
        fx.table.rows.map((r) => r.id),
      );
    });

    it("draws each step as one cell spanning exactly the rows it combines", () => {
      const html = renderRecipeTableHtml(fx.table);
      const found = stepInstructionCells(html, fx.table.columns.map((c) => c.id));
      const actual = fx.expectedSteps.map((s) => {
        const hit = found.get(s.columnId);
        return {
          columnId: s.columnId,
          label: s.label,
          rowStart: hit.rowStart,
          rowEnd: hit.rowStart + hit.span - 1,
          cells: hit.count,
        };
      });
      const expected = fx.expectedSteps.map((s) => ({
        columnId: s.columnId,
        label: s.label,
        rowStart: s.rowStart,
        rowEnd: s.rowEnd,
        cells: 1,
      }));
      assert.deepEqual(actual, expected);
    });
  });
}
