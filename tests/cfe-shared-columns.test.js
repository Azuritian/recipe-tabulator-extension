import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { renderRecipeTableHtml } from "../lib/table/render.js";
import {
  hasVerticalLine,
  ingredientGrid,
  renderedIngredientRowIds,
  stepColumnCount,
  stepPlacements,
} from "./helpers/html-grid.js";

/**
 * Round 2 repro: steps are defined by the ingredient rows they work on, and
 * parallel steps share columns the way Cooking for Engineers (CFE) draws them.
 *
 * Design under test (the fix implements it):
 *  1. A step (entry of table.columns) may carry ingredientRowIds: every
 *     ingredient row it works on, including contents carried from earlier steps.
 *     Cells/pills only mark where something is ADDED, so the fixtures here keep
 *     one cell per row (the step where the ingredient enters) and nothing else.
 *     When ingredientRowIds is absent the step's rows come from its cells
 *     (legacy; see cfe-legacy-layout.test.js).
 *  2. Placement rule: a step sits in the leftmost step column after the
 *     rightmost EARLIER step (data order) that shares an ingredient row with
 *     it; column 0 if it shares none. Disjoint steps therefore share a column.
 *  3. Rows are ordered so each step's rows are contiguous; each step is one
 *     cell whose rowspan covers its rows.
 *
 * CFE-to-ours column mapping: CFE column 0 is the ingredient, column 1 holds
 * prep text (chop, slice), which in our layout lives in the ingredient label.
 * So CFE step column k is our step column k - 2 (fixture field cfeColumn).
 * Exception: CFE sometimes pushes a step right because it waits for an earlier
 * chain to finish (4 of 402 cells in the 61 tables checked). Chicken Marsala
 * "cook 1 min." (mushrooms) is one: CFE puts it in column 5, after the
 * chicken's "remove". The chosen design: an optional step field after: string[]
 * (step ids of EARLIER steps). The step is placed no earlier than the column
 * right after each listed step's column:
 *   placement = max(rule result, each after-linked step's column + 1)
 * It adds NO rows to the step; absent = no effect. Marsala s4 "cook 1 min."
 * carries after: ["s3"], so expectedLayout equals CFE for all three tables.
 */

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "cfe-shared");
const load = (name) => JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));

/** Reference implementation of the placement rule, used only to check the fixtures. */
function placeByRule(columns) {
  const cols = [];
  for (const step of columns) {
    const rows = new Set(step.ingredientRowIds);
    let col = 0;
    for (let i = 0; i < cols.length; i++) {
      if (cols[i].rows.some((r) => rows.has(r))) col = Math.max(col, cols[i].col + 1);
    }
    for (const linked of step.after || []) {
      const found = cols.find((c) => c.id === linked);
      if (found) col = Math.max(col, found.col + 1);
    }
    cols.push({ id: step.id, col, rows: [...rows] });
  }
  return new Map(cols.map((c) => [c.id, c.col]));
}

/** Rendered row ordinals -> row ids -> must equal the step's ingredientRowIds as a set. */
function renderedRowSet(order, place) {
  return order.slice(place.rowStart, place.rowStart + place.span).sort();
}

const CASES = ["beef-stroganoff", "ratatouille", "chicken-mushroom-marsala"];

for (const name of CASES) {
  describe("shared columns: " + name, () => {
    const fx = load(name);
    const ids = fx.table.columns.map((c) => c.id);

    it("fixture is consistent with the placement rule", () => {
      const placed = placeByRule(fx.table.columns);
      for (const s of fx.expectedLayout) assert.equal(placed.get(s.columnId), s.col, s.columnId);
      for (const s of fx.expectedLayout) {
        assert.equal(s.col, s.cfeColumn - 2, s.columnId + " matches CFE");
      }
      const rowIds = fx.table.rows.map((r) => r.id);
      for (const s of fx.expectedLayout) {
        assert.deepEqual(
          fx.table.columns.find((c) => c.id === s.columnId).ingredientRowIds,
          rowIds.slice(s.rowStart, s.rowEnd + 1),
        );
      }
    });

    it("draws each step as one cell in its CFE column, spanning its ingredient rows", () => {
      const html = renderRecipeTableHtml(fx.table);
      const order = renderedIngredientRowIds(html);
      const placed = stepPlacements(html, ids);
      const actual = fx.expectedLayout.map((s) => {
        const p = placed.get(s.columnId);
        return { columnId: s.columnId, col: p.col, cells: p.count, rows: renderedRowSet(order, p) };
      });
      const expected = fx.expectedLayout.map((s) => ({
        columnId: s.columnId,
        col: s.col,
        cells: 1,
        rows: fx.table.columns.find((c) => c.id === s.columnId).ingredientRowIds.slice().sort(),
      }));
      assert.deepEqual(actual, expected);
    });

    it("keeps the fixture's row order when it already makes every step contiguous", () => {
      const html = renderRecipeTableHtml(fx.table);
      assert.deepEqual(
        renderedIngredientRowIds(html),
        fx.table.rows.map((r) => r.id),
      );
    });

    it("uses as many step columns as the placement rule gives", () => {
      const html = renderRecipeTableHtml(fx.table);
      const want = Math.max(...fx.expectedLayout.map((s) => s.col)) + 1;
      assert.equal(stepColumnCount(html), want);
    });

    it("re-orders shuffled rows so every step is still one contiguous cell in the same column", () => {
      const shuffled = structuredClone(fx.table);
      // fixed permutation: reverse, then swap neighbours
      shuffled.rows.reverse();
      for (let i = 0; i + 1 < shuffled.rows.length; i += 2) {
        [shuffled.rows[i], shuffled.rows[i + 1]] = [shuffled.rows[i + 1], shuffled.rows[i]];
      }
      const html = renderRecipeTableHtml(shuffled);
      const order = renderedIngredientRowIds(html);
      assert.deepEqual(order.slice().sort(), fx.table.rows.map((r) => r.id).sort());
      const placed = stepPlacements(html, ids);
      for (const s of fx.expectedLayout) {
        const p = placed.get(s.columnId);
        const want = fx.table.columns.find((c) => c.id === s.columnId).ingredientRowIds;
        assert.equal(p.count, 1, s.columnId + " cell count");
        assert.equal(p.col, s.col, s.columnId + " column");
        assert.deepEqual(renderedRowSet(order, p), want.slice().sort(), s.columnId + " rows");
      }
    });

    it("draws each idle stretch as one right-open cell, merged across identical rows", () => {
      const grid = ingredientGrid(renderRecipeTableHtml(fx.table));
      const problems = [];
      for (const gap of fx.expectedGaps) {
        const label = "rows " + gap.rowStart + "-" + gap.rowEnd + ", cols " + gap.colStart + "-" + gap.colEnd;
        const inside = new Set();
        for (let r = gap.rowStart; r <= gap.rowEnd; r++) {
          for (let c = gap.colStart; c <= gap.colEnd; c++) {
            const cell = grid.occ.get(r + ":" + c);
            if (cell) inside.add(cell);
          }
        }
        if (inside.size !== 1) {
          problems.push(label + ": covered by " + inside.size + " cells, expected 1");
          continue;
        }
        const [cell] = [...inside];
        if (
          cell.row !== gap.rowStart || cell.step !== gap.colStart ||
          cell.rowspan !== gap.rowspan || cell.colspan !== gap.colspan
        ) {
          problems.push(label + ": cell is row " + cell.row + " col " + cell.step + " " + cell.rowspan + "x" + cell.colspan);
        }
        for (let r = gap.rowStart; r <= gap.rowEnd; r++) {
          for (let b = gap.colStart + 1; b <= gap.colEnd + 1; b++) {
            if (hasVerticalLine(grid, r, b)) problems.push(label + ": vertical line at row " + r + " before col " + b);
          }
        }
      }
      assert.deepEqual(problems, []);
    });
  });
}

describe("shared columns: synthetic tables", () => {
  const mk = (rows, steps) => ({
    rows: rows.map((id) => ({
      id,
      kind: "ingredient",
      label: id,
      totalAmount: { display: "1" },
      cells: [
        {
          columnId: steps.find((s) => s.rows.includes(id)).id,
          display: "",
          amount: {},
        },
      ],
    })),
    columns: steps.map((s, index) => ({
      id: s.id,
      label: s.id,
      index,
      ingredientRowIds: s.rows,
      ...(s.after ? { after: s.after } : {}),
      ...(s.parallel !== undefined ? { parallel: s.parallel } : {}),
    })),
  });

  it("puts two disjoint branches in one column and their merge after both (Corn Bread shape)", () => {
    const table = mk(["a", "b", "c", "d"], [
      { id: "s1", rows: ["a", "b"] },
      { id: "s2", rows: ["c", "d"], parallel: true },
      { id: "s3", rows: ["a", "b", "c", "d"] },
    ]);
    const html = renderRecipeTableHtml(table);
    const placed = stepPlacements(html, ["s1", "s2", "s3"]);
    assert.deepEqual(
      ["s1", "s2", "s3"].map((id) => [id, placed.get(id).col, placed.get(id).span, placed.get(id).count]),
      [["s1", 0, 2, 1], ["s2", 0, 2, 1], ["s3", 1, 4, 1]],
    );
  });

  it("places a step after the rightmost earlier step it shares any row with", () => {
    const table = mk(["a", "b", "c", "d", "e"], [
      { id: "s1", rows: ["a", "b"] },
      { id: "s2", rows: ["b", "c"] },
      { id: "s3", rows: ["d", "e"], parallel: true },
      { id: "s4", rows: ["c", "d"] },
      { id: "s5", rows: ["a", "b", "c", "d", "e"] },
    ]);
    const html = renderRecipeTableHtml(table);
    const order = renderedIngredientRowIds(html);
    const placed = stepPlacements(html, ["s1", "s2", "s3", "s4", "s5"]);
    assert.deepEqual(
      ["s1", "s2", "s3", "s4", "s5"].map((id) => [id, placed.get(id).col, placed.get(id).span, placed.get(id).count]),
      [["s1", 0, 2, 1], ["s2", 1, 2, 1], ["s3", 0, 2, 1], ["s4", 2, 2, 1], ["s5", 3, 5, 1]],
    );
    for (const [id, rows] of [["s2", ["b", "c"]], ["s4", ["c", "d"]]]) {
      assert.deepEqual(renderedRowSet(order, placed.get(id)), rows, id + " rows");
    }
  });

  it("takes a step's rows from ingredientRowIds, not from where cells are", () => {
    // "b" has no cell in s2, yet s2 covers it (carried contents).
    const table = mk(["a", "b", "c"], [
      { id: "s1", rows: ["a", "b"] },
      { id: "s2", rows: ["b", "c"] },
    ]);
    const html = renderRecipeTableHtml(table);
    const order = renderedIngredientRowIds(html);
    const placed = stepPlacements(html, ["s1", "s2"]);
    assert.equal(placed.get("s2").count, 1);
    assert.deepEqual(renderedRowSet(order, placed.get("s2")), ["a", "b", "c"]);
    assert.equal(placed.get("s2").col, 1);
  });
  it("the unlinked disjoint step takes the next column and after adds no rows", () => {
    // s2 shares no row and has no parallel flag, so it takes the next column.
    // s3 lists after s1. after adds no rows; its rows stay c, d.
    const table = mk(["a", "b", "c", "d", "e", "f"], [
      { id: "s1", rows: ["a", "b"] },
      { id: "s2", rows: ["e", "f"] },
      { id: "s3", rows: ["c", "d"], after: ["s1"] },
      { id: "s4", rows: ["a", "b", "c", "d", "e", "f"] },
    ]);
    const html = renderRecipeTableHtml(table);
    const order = renderedIngredientRowIds(html);
    const placed = stepPlacements(html, ["s1", "s2", "s3", "s4"]);
    assert.deepEqual(
      ["s1", "s2", "s3", "s4"].map((id) => [id, placed.get(id).col, placed.get(id).span, placed.get(id).count]),
      [["s1", 0, 2, 1], ["s2", 1, 2, 1], ["s3", 2, 2, 1], ["s4", 3, 6, 1]],
    );
    assert.deepEqual(renderedRowSet(order, placed.get("s3")), ["c", "d"], "s3 rows: after adds none");
  });

});
