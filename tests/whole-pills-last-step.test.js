/**
 * Failing repro: the live Gemini answer for beef stroganoff (BBC Good Food,
 * gemini-3.5-flash-lite) draws an amount pill on every ingredient, and its
 * last step "Garnish and serve" covers only the parsley row.
 *
 * Fixture: tests/fixtures/gemini-stroganoff-live.json is the model's own table
 * JSON, unchanged. The pipeline runs it through normalizeLayoutPayload and the
 * side panel renders the result with renderRecipeTableHtml, so these tests use
 * the same two calls and check the rendered HTML.
 *
 * A. Pills. No ingredient in this recipe is split across steps: each row has
 *    one cell, and that cell holds the whole amount as display text
 *    ("1 tbsp", "250g", ...). The prompt asks for a blank cell when one step
 *    uses the whole amount. The renderer draws any non-blank display-only cell
 *    as a pill, so the table shows 11 pills. Only partial amounts should be
 *    pills.
 *
 * B. Last step. Step 6 "Garnish and serve" lists only r11 (parsley), so its
 *    block is one row. The last step is always drawn over the whole
 *    ingredient list (a side serving belongs in notes, not in a step).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { normalizeLayoutPayload } from "../lib/llm/schema.js";
import { renderRecipeTableHtml } from "../lib/table/render.js";
import {
  renderedIngredientRowIds,
  stepPlacements,
  stepColumnCount,
} from "./helpers/html-grid.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(here, "fixtures", "gemini-stroganoff-live.json");

/** Model JSON -> normalizeLayoutPayload (as the pipeline does) -> rendered HTML. */
function renderLiveAnswer() {
  const modelJson = JSON.parse(readFileSync(fixturePath, "utf8"));
  const payload = normalizeLayoutPayload(modelJson);
  return { payload, html: renderRecipeTableHtml(payload.table) };
}

/** Amount pills in the rendered table: { columnId, rowId, text }. */
function amountPills(html) {
  return [...html.matchAll(/<span\b([^>]*\bclass="rt-amount"[^>]*)>([\s\S]*?)<\/span>/g)].map((m) => ({
    columnId: (m[1].match(/data-column-id="([^"]*)"/) || [])[1] || "",
    rowId: (m[1].match(/data-row-id="([^"]*)"/) || [])[1] || "",
    text: m[2].replace(/<button[\s\S]*?<\/button>/g, "").replace(/<[^>]+>/g, "").trim(),
  }));
}

/**
 * Each drawn step block: column, first and last ingredient row it covers
 * (row ids), rowspan and how many times it is drawn.
 */
function stepBlocks(html, columnIds) {
  const order = renderedIngredientRowIds(html);
  const placed = stepPlacements(html, columnIds);
  return columnIds.map((id) => {
    const p = placed.get(id);
    return {
      id,
      col: p.col,
      drawn: p.count,
      rowspan: p.span,
      firstRow: p.rowStart >= 0 ? order[p.rowStart] : null,
      lastRow: p.rowStart >= 0 ? order[p.rowStart + p.span - 1] : null,
      rows: p.rowStart >= 0 ? order.slice(p.rowStart, p.rowStart + p.span) : [],
    };
  });
}

/** Row ranges from 5648fb0 (v0.11.12). Columns are sequential: c1..c5 at 0..4. */
const CURRENT_BLOCKS = {
  c1: { col: 0, firstRow: "r1", lastRow: "r3", rowspan: 3 },
  c2: { col: 1, firstRow: "r4", lastRow: "r5", rowspan: 2 },
  c3: { col: 2, firstRow: "r6", lastRow: "r7", rowspan: 2 },
  c4: { col: 3, firstRow: "r7", lastRow: "r7", rowspan: 1 },
  c5: { col: 4, firstRow: "r1", lastRow: "r10", rowspan: 10 },
};

describe("A: whole amounts are not drawn as pills", () => {
  it("draws no amount pill on the live Gemini stroganoff table", () => {
    const { html } = renderLiveAnswer();
    const pills = amountPills(html);
    assert.deepEqual(
      pills,
      [],
      "expected 0 amount pills (every use is the whole amount), found " +
        pills.length +
        ": " +
        pills.map((p) => p.columnId + "/" + p.rowId + ' "' + p.text + '"').join(", "),
    );
  });

  it("keeps steps 1-5 over the same rows while the pills go away", () => {
    const { payload, html } = renderLiveAnswer();
    const ids = payload.table.columns.map((c) => c.id);
    const blocks = stepBlocks(html, ids);
    const problems = [];
    for (const b of blocks) {
      const want = CURRENT_BLOCKS[b.id];
      if (!want) continue;
      if (b.drawn !== 1 || b.col !== want.col || b.firstRow !== want.firstRow || b.lastRow !== want.lastRow) {
        problems.push(
          b.id + ": drawn " + b.drawn + "x, col " + b.col + ", rows " + b.firstRow + ".." + b.lastRow +
            " (expected col " + want.col + ", rows " + want.firstRow + ".." + want.lastRow + ")",
        );
      }
    }
    // Step 6 must still be drawn and still include the parsley it adds.
    const c6 = blocks.find((b) => b.id === "c6");
    if (!c6 || c6.drawn !== 1 || !c6.rows.includes("r11")) {
      problems.push("c6: drawn " + (c6 ? c6.drawn : 0) + "x, rows " + (c6 ? c6.rows.join(",") : "none"));
    }
    assert.deepEqual(problems, [], problems.join("\n"));
  });

  it("guard: a real partial still shows a pill (sample recipe, olive oil split 1 tbsp + 1 tbsp)", () => {
    const payload = normalizeLayoutPayload(structuredClone(SAMPLE_RECIPE_PAYLOAD));
    const html = renderRecipeTableHtml(payload.table);
    const pills = amountPills(html).filter((p) => p.rowId === "ing_oil");
    assert.deepEqual(
      pills.map((p) => p.columnId + ":" + p.text).sort(),
      ["step_1:1 tbsp olive", "step_2:1 tbsp olive"],
      "olive oil partials: " + JSON.stringify(amountPills(html)),
    );
  });
});

describe('B: the last step "Garnish and serve" covers every ingredient row', () => {
  it("draws step 6 over all 11 ingredient rows, starting at r1", () => {
    const { payload, html } = renderLiveAnswer();
    const order = renderedIngredientRowIds(html);
    const ingredientIds = payload.table.rows.filter((r) => r.kind === "ingredient").map((r) => r.id);
    assert.equal(ingredientIds.length, 11);
    const [c6] = stepBlocks(html, ["c6"]);
    const label = payload.table.columns.find((c) => c.id === "c6").label;
    assert.equal(label, "Garnish and serve");
    const missing = order.filter((id) => !c6.rows.includes(id));
    assert.ok(
      c6.drawn === 1 && c6.rowspan === order.length && c6.firstRow === order[0] && missing.length === 0,
      'step 6 "' + label + '" is drawn ' + c6.drawn + "x with rowspan " + c6.rowspan +
        ", starting at " + c6.firstRow + ", covering " + (c6.rows.join(",") || "nothing") +
        "; expected rowspan " + order.length + " starting at " + order[0] +
        "; rows not covered: " + (missing.join(",") || "none"),
    );
  });

  it("keeps steps 1-5 over their current rows", () => {
    const { payload, html } = renderLiveAnswer();
    const ids = payload.table.columns.map((c) => c.id).filter((id) => id !== "c6");
    const actual = stepBlocks(html, ids).map((b) => ({
      id: b.id, drawn: b.drawn, col: b.col, firstRow: b.firstRow, lastRow: b.lastRow, rowspan: b.rowspan,
    }));
    const expected = ids.map((id) => ({ id, drawn: 1, ...CURRENT_BLOCKS[id] }));
    assert.deepEqual(actual, expected);
  });
});

describe("B guard: the three CFE reference tables keep their layout", () => {
  for (const name of ["beef-stroganoff", "ratatouille", "chicken-mushroom-marsala"]) {
    it(name + ": each step keeps its CFE column and rows, and the last step spans every row", () => {
      const fx = JSON.parse(readFileSync(join(here, "fixtures", "cfe-shared", name + ".json"), "utf8"));
      const html = renderRecipeTableHtml(fx.table);
      const order = renderedIngredientRowIds(html);
      const ids = fx.table.columns.map((c) => c.id);
      const blocks = stepBlocks(html, ids);
      const actual = blocks.map((b) => ({ id: b.id, drawn: b.drawn, col: b.col, rows: b.rows.slice().sort() }));
      const expected = fx.expectedLayout.map((s) => ({
        id: s.columnId,
        drawn: 1,
        col: s.col,
        rows: fx.table.rows.map((r) => r.id).slice(s.rowStart, s.rowEnd + 1).sort(),
      }));
      assert.deepEqual(actual, expected);
      assert.equal(stepColumnCount(html), Math.max(...fx.expectedLayout.map((s) => s.col)) + 1);
      const last = blocks[blocks.length - 1];
      assert.equal(last.rowspan, order.length, "last step rowspan");
      assert.equal(last.firstRow, order[0], "last step starts at the first row");
    });
  }
});
