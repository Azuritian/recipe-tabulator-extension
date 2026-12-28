import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { renderRecipeTableHtml } from "../lib/table/render.js";
import { hasVerticalLine, ingredientGrid } from "./helpers/html-grid.js";

/**
 * Repro for the gap (idle) cells in PR #17.
 *
 * Cooking for Engineers draws each idle stretch of a row (after the row's last
 * use, before its next use) as ONE cell with class righthide: the right border is
 * hidden, so the gap opens into the next step that uses the row. Rows idle over
 * the same columns share one cell (rowspan). expectedGaps in the fixtures come
 * from those righthide cells.
 * Coordinates: ingredient rows and step columns are 0-based; the prep column of
 * CFE is not part of the extension's step columns.
 */

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "cfe");
const load = (name) => JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));

for (const name of ["beef-stroganoff", "ratatouille", "chicken-mushroom-marsala"]) {
  describe("CFE gap cells: " + name, () => {
    const fx = load(name);

    it("draws each idle stretch as one cell, merged across identical rows, open to the next step", () => {
      const grid = ingredientGrid(renderRecipeTableHtml(fx.table));
      const problems = [];
      for (const gap of fx.expectedGaps) {
        const gapProblems = [];
        const label =
          "rows " + gap.rowStart + "-" + gap.rowEnd + ", steps " + gap.colStart + "-" + gap.colEnd +
          " (opens into " + gap.opensInto + ")";
        const inside = new Set();
        for (let r = gap.rowStart; r <= gap.rowEnd; r++) {
          for (let c = gap.colStart; c <= gap.colEnd; c++) {
            const cell = grid.occ.get(r + ":" + c);
            if (cell) inside.add(cell);
          }
        }
        if (inside.size !== 1) {
          gapProblems.push(label + ": covered by " + inside.size + " cells, expected 1");
        } else {
          const [cell] = [...inside];
          if (
            cell.row !== gap.rowStart ||
            cell.step !== gap.colStart ||
            cell.rowspan !== gap.rowspan ||
            cell.colspan !== gap.colspan
          ) {
            gapProblems.push(
              label + ": cell starts at row " + cell.row + " step " + cell.step +
                " rowspan " + cell.rowspan + " colspan " + cell.colspan,
            );
          }
        }
        for (let r = gap.rowStart; r <= gap.rowEnd; r++) {
          for (let b = gap.colStart + 1; b <= gap.colEnd; b++) {
            if (hasVerticalLine(grid, r, b)) gapProblems.push(label + ": vertical line inside the gap at row " + r + ", before step " + b);
          }
          if (hasVerticalLine(grid, r, gap.colEnd + 1)) {
            gapProblems.push(label + ": right edge closed by a vertical line at row " + r);
          }
        }
        if (gapProblems.length) problems.push(gapProblems.join("; "));
      }
      assert.deepEqual(problems, []);
    });
  });
}
