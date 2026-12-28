/**
 * Failing repro: steps are drawn in parallel by default.
 *
 * Today placeStepColumns (lib/table/render.js) puts a step in the leftmost
 * column after the rightmost earlier step that shares an ingredient row, so
 * steps that share no row land in the same visual column unless the later step
 * carries after. On the live Gemini beef stroganoff answer, steps 1 "Softened
 * onion and garlic", 2 "Cook mushrooms" and 3 "Coat steak" share no rows, so
 * all three are drawn in column 0 and look parallel, although the recipe does
 * them one after another.
 *
 * Approved rule (2026-12-13): steps are sequential by default. Each step
 * sits at least one column right of the previous step. A step shares an
 * earlier column (existing leftmost non-overlapping packing) only when it sets
 * parallel: true, and even then a step that shares an ingredient row with an
 * earlier step still sits right of that step. The last step still spans every
 * ingredient row. after stays supported for older saved tables.
 *
 * Checks read the rendered HTML with the same helpers as
 * render-hidden-steps.test.js and whole-pills-last-step.test.js.
 *
 * On 66cc833 (v0.11.15): tests 1 and 2 fail; tests 3, 4 and 5 are guards that
 * already pass.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { normalizeLayoutPayload } from "../lib/llm/schema.js";
import { renderRecipeTableHtml } from "../lib/table/render.js";
import { renderedIngredientRowIds, stepPlacements } from "./helpers/html-grid.js";

const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "gemini-stroganoff-live.json",
);

/** Model JSON -> normalizeLayoutPayload (as the pipeline does) -> rendered HTML. */
function renderLiveAnswer() {
  const modelJson = JSON.parse(readFileSync(fixturePath, "utf8"));
  const payload = normalizeLayoutPayload(modelJson);
  return { payload, html: renderRecipeTableHtml(payload.table) };
}

/** Visual column of each step id, read from the rendered table. */
function stepColumns(html, ids) {
  const placed = stepPlacements(html, ids);
  return ids.map((id) => ({ id, col: placed.get(id).col, drawn: placed.get(id).count }));
}

/**
 * Synthetic table in the shared-column format (steps list ingredientRowIds).
 * Each row has one blank cell in the first step that lists it.
 */
function makeTable(rowIds, steps) {
  return {
    rows: rowIds.map((id) => ({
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
      ...(s.parallel !== undefined ? { parallel: s.parallel } : {}),
    })),
  };
}

function columnsOf(table) {
  const html = renderRecipeTableHtml(table);
  return stepColumns(html, table.columns.map((c) => c.id));
}

describe("1: live Gemini stroganoff, no parallel flags: steps are sequential", () => {
  it("draws steps c1..c6 in strictly increasing visual columns 0,1,2,3,4,5", () => {
    const { payload, html } = renderLiveAnswer();
    const ids = payload.table.columns.map((c) => c.id);
    assert.deepEqual(ids, ["c1", "c2", "c3", "c4", "c5", "c6"]);
    assert.ok(
      payload.table.columns.every((c) => c.parallel === undefined),
      "fixture carries no parallel flags",
    );
    const actual = stepColumns(html, ids);
    const expected = ids.map((id, i) => ({ id, col: i, drawn: 1 }));
    assert.deepEqual(
      actual,
      expected,
      "step columns: " + actual.map((s) => s.id + "=" + s.col).join(" ") +
        "; expected " + expected.map((s) => s.id + "=" + s.col).join(" "),
    );
  });
});

describe("2: three steps with disjoint rows and no flags: each gets its own column", () => {
  it("draws the three steps in increasing columns 0, 1, 2", () => {
    const table = makeTable(["a", "b", "c", "d", "e", "f"], [
      { id: "s1", rows: ["a", "b"] },
      { id: "s2", rows: ["c", "d"] },
      { id: "s3", rows: ["e", "f"] },
    ]);
    const actual = columnsOf(table);
    assert.deepEqual(actual, [
      { id: "s1", col: 0, drawn: 1 },
      { id: "s2", col: 1, drawn: 1 },
      { id: "s3", col: 2, drawn: 1 },
    ]);
  });
});

describe("3: guard: parallel: true with disjoint rows shares the earlier column", () => {
  it("draws step B (parallel: true, rows c,d) in step A's column 0", () => {
    const table = makeTable(["a", "b", "c", "d", "e"], [
      { id: "A", rows: ["a", "b"] },
      { id: "B", rows: ["c", "d"], parallel: true },
      { id: "C", rows: ["a", "b", "c", "d", "e"] },
    ]);
    const actual = columnsOf(table);
    const byId = Object.fromEntries(actual.map((s) => [s.id, s]));
    assert.equal(byId.A.drawn, 1);
    assert.equal(byId.B.drawn, 1);
    assert.equal(byId.A.col, 0);
    assert.equal(
      byId.B.col,
      byId.A.col,
      "B should share A's column: " + actual.map((s) => s.id + "=" + s.col).join(" "),
    );
  });
});

describe("4: guard: parallel: true but sharing an ingredient row still moves right", () => {
  it("draws step B (parallel: true, rows b,c) right of step A (rows a,b)", () => {
    const table = makeTable(["a", "b", "c", "d"], [
      { id: "A", rows: ["a", "b"] },
      { id: "B", rows: ["b", "c"], parallel: true },
      { id: "C", rows: ["a", "b", "c", "d"] },
    ]);
    const actual = columnsOf(table);
    const byId = Object.fromEntries(actual.map((s) => [s.id, s]));
    assert.equal(byId.A.drawn, 1);
    assert.equal(byId.B.drawn, 1);
    assert.ok(
      byId.B.col > byId.A.col,
      "B shares row b with A, so B must sit right of A: " +
        actual.map((s) => s.id + "=" + s.col).join(" "),
    );
  });
});

describe("5: guard: the last step still spans every ingredient row on stroganoff", () => {
  it("draws step c6 over all 11 ingredient rows, starting at the first", () => {
    const { payload, html } = renderLiveAnswer();
    const order = renderedIngredientRowIds(html);
    assert.equal(order.length, 11);
    assert.equal(payload.table.rows.filter((r) => r.kind === "ingredient").length, 11);
    const c6 = stepPlacements(html, ["c6"]).get("c6");
    assert.equal(c6.count, 1, "c6 drawn once");
    assert.equal(c6.rowStart, 0, "c6 starts at the first row");
    assert.equal(c6.span, order.length, "c6 rowspan covers every row");
  });
});
