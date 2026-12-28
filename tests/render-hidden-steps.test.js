/**
 * Failing repro: a live Gemini answer (gemini-3.5-flash-lite, beef stroganoff,
 * 11 ingredient rows, 6 steps) renders with steps 2 "Cook mushrooms" and 3
 * "Coat steak" missing.
 *
 * Fixture: tests/fixtures/gemini-stroganoff-live.json is the model's own table
 * JSON (attempt.rawOutput of the live call), unchanged. It has no graph; the
 * pipeline derives it in normalizeLayoutPayload.
 *
 * What happens on 2319125 (v0.11.11): the renderer reorders the rows to
 * r1,r3,r5,r7,r8,r9,r10,r2,r4,r6,r11 to make step 5 "Simmer sauce" (which lists
 * r1,r3,r5,r7,r8,r9,r10 but not r2,r4,r6) one contiguous block. That splits
 * step 1 (r1,r2,r3), so step 1's block runs from row r1 down to row r2
 * (rowspan 8) in the same visual step column as steps 2 and 3. The renderer
 * treats every row under step 1's rowspan as already drawn, so the cells where
 * steps 2 and 3 start are skipped and neither step is drawn.
 *
 * The side panel shows the table with mountRecipeTable(payload.table, ...),
 * which calls renderRecipeTableHtml on the normalized payload the pipeline
 * stored (sidepanel/sidepanel.js). This test uses the same two calls.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { normalizeLayoutPayload } from "../lib/llm/schema.js";
import { renderRecipeTableHtml } from "../lib/table/render.js";
import { ingredientGrid, renderedIngredientRowIds } from "./helpers/html-grid.js";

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

/** Text of each drawn step instruction, in document order. */
function drawnStepLabels(html) {
  return [...html.matchAll(/<div class="rt-step-instruction">([\s\S]*?)<\/div>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
  );
}

describe("live Gemini stroganoff: every step is drawn", () => {
  it("fixture is the model's table JSON only (no graph, no request metadata)", () => {
    const modelJson = JSON.parse(readFileSync(fixturePath, "utf8"));
    assert.deepEqual(Object.keys(modelJson).sort(), ["locale", "recipe", "table", "version"]);
    assert.equal(modelJson.table.columns.length, 6);
    assert.equal(modelJson.table.rows.length, 11);
  });

  it("draws each of the 6 step labels exactly once", () => {
    const { payload, html } = renderLiveAnswer();
    const drawn = drawnStepLabels(html);
    const counts = payload.table.columns.map((column) => ({
      step: column.id + ' "' + column.label + '"',
      drawn: drawn.filter((label) => label === column.label).length,
    }));
    const missing = counts.filter((c) => c.drawn !== 1);
    assert.deepEqual(
      missing,
      [],
      "steps not drawn exactly once: " +
        missing.map((c) => c.step + " drawn " + c.drawn + "x").join(", ") +
        "; drawn step labels: " +
        JSON.stringify(drawn) +
        "; rendered row order: " +
        renderedIngredientRowIds(html).join(","),
    );
  });

  it("draws each step's block over every ingredient row the step lists", () => {
    const { payload, html } = renderLiveAnswer();
    const grid = ingredientGrid(html);
    const rowIds = renderedIngredientRowIds(html);
    const problems = [];
    for (const column of payload.table.columns) {
      const hits = grid.cells.filter(
        (cell) =>
          cell.attrs.includes('data-column-id="' + column.id + '"') &&
          cell.inner.includes("rt-step-instruction"),
      );
      const covered = new Set();
      for (const hit of hits) {
        for (let r = hit.row; r < hit.row + hit.rowspan; r++) covered.add(rowIds[r]);
      }
      const listed = column.ingredientRowIds || [];
      const uncovered = listed.filter((id) => !covered.has(id));
      if (hits.length !== 1 || uncovered.length > 0) {
        problems.push(
          column.id +
            ' "' +
            column.label +
            '": drawn ' +
            hits.length +
            "x, lists " +
            listed.join(",") +
            ", block covers " +
            ([...covered].join(",") || "nothing"),
        );
      }
    }
    assert.deepEqual(
      problems,
      [],
      "step blocks missing or not covering their listed rows (rendered row order " +
        rowIds.join(",") +
        "):\n" +
        problems.join("\n"),
    );
  });
});
