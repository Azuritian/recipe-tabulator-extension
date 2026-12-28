import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { buildStepRegions, renderRecipeTableHtml, warningPhrase } from "../lib/table/render.js";
import { ingredientGrid } from "./helpers/html-grid.js";

describe("edit surface", () => {
  it("describes a sum mismatch in a sentence", () => {
    const phrase = warningPhrase("amount_sum_mismatch");
    assert.equal(phrase.includes("amount_sum_mismatch"), false);
    assert.match(phrase, /add up/);
  });

  it("says step numbers change by dragging", () => {
    const tutorial = readFileSync(new URL("../lib/edit/tutorial.js", import.meta.url), "utf8");
    assert.equal(tutorial.includes("step numbers are choices"), false);
    assert.match(tutorial, /Step numbers change only when you drag a step/);
  });

  it("does not offer a step-number control", () => {
    const page = readFileSync(new URL("../edit/edit.html", import.meta.url), "utf8");
    const script = readFileSync(new URL("../edit/edit.js", import.meta.url), "utf8");
    assert.equal(page.includes("step-number"), false);
    assert.equal(script.includes('dataset.field = "step-number"'), false);
    assert.equal(script.includes("renderRecipeTableHtml"), true);
  });

  it("draws a step column that no ingredient uses yet", () => {
    const html = renderRecipeTableHtml({
      columns: [
        { id: "a", label: "First", index: 0 },
        { id: "b", label: "New step", index: 1 },
        { id: "c", label: "Later", index: 2 },
      ],
      rows: [
        {
          id: "ing",
          kind: "ingredient",
          label: "salt",
          totalAmount: { value: 1, unit: "tsp", display: "1 tsp" },
          cells: [
            { columnId: "a", display: "1 tsp", amount: { value: 1, unit: "tsp", display: "1 tsp" } },
            { columnId: "c", display: "", amount: { value: 1, unit: "tsp", display: "" } },
          ],
        },
      ],
    });
    assert.match(html, /rt-step-instruction">New step/);
  });

  it("moves a note and a storage row below the ingredient grid", () => {
    const html = renderRecipeTableHtml({
      columns: [
        { id: "a", label: "Mix", index: 0 },
        { id: "b", label: "Bake", index: 1 },
      ],
      rows: [
        {
          id: "oil",
          kind: "ingredient",
          label: "oil",
          totalAmount: { value: 1, unit: "tbsp", display: "1 tbsp" },
          cells: [
            { columnId: "a", display: "1 tbsp", amount: { value: 1, unit: "tbsp", display: "1 tbsp" } },
          ],
        },
        { id: "rest", kind: "note", label: "Rest the dough" },
        {
          id: "keep",
          kind: "prep",
          phase: "storage",
          label: "Refrigerate",
          cells: [],
        },
        {
          id: "flour",
          kind: "ingredient",
          label: "flour",
          totalAmount: { value: 1, unit: "cup", display: "1 cup" },
          cells: [{ columnId: "b", display: "", amount: { value: 1, unit: "cup", display: "" } }],
        },
      ],
    });
    const oilAt = html.indexOf('data-row-id="oil"');
    const flourAt = html.indexOf('data-row-id="flour"');
    const noteAt = html.indexOf('data-row-id="rest"');
    const keepAt = html.indexOf('data-row-id="keep"');
    assert.ok(oilAt >= 0 && flourAt > oilAt && noteAt > flourAt && keepAt > noteAt);
    assert.equal((html.match(/class="rt-step-instruction"/g) || []).length, 2);
    assert.match(html, /Rest the dough/);
  });

  it("hides add, remove, merge, and parallel until a hover opens them", () => {
    const css = readFileSync(new URL("../edit/edit.css", import.meta.url), "utf8");
    const page = readFileSync(new URL("../edit/edit.html", import.meta.url), "utf8");
    assert.match(css, /#edit-hover\s*\{[^}]*display:\s*none/);
    assert.match(css, /#edit-hover\.is-open\s*\{[^}]*display:\s*block/);
    assert.equal(page.includes('id="add-top"'), false);
    assert.equal(page.includes("tutorial"), false);
  });

  it("keeps a comma in the stored step label and shows a typed fact", () => {
    const html = renderRecipeTableHtml({
      columns: [{ id: "a", label: "Mix well, then bake", index: 0, times: ["", "1 min"] }],
      rows: [
        {
          id: "ing",
          kind: "ingredient",
          label: "salt",
          totalAmount: { display: "1 tsp" },
          cells: [{ columnId: "a", display: "" }],
        },
      ],
    });
    assert.match(html, /Mix well,<br>then bake/);
    assert.match(html, /data-fact="times" data-index="1"[^>]*>1 min/);
    assert.equal(html.includes("> </span>"), false);
  });

  it("renders the finished table and asks the checker before a drop", () => {
    const script = readFileSync(new URL("../edit/edit.js", import.meta.url), "utf8");
    assert.match(script, /renderRecipeTableHtml/);
    assert.match(script, /closestStep/);
    assert.match(script, /ingredientDropDecision/);
    assert.equal(script.includes("editPlain"), false);
    assert.equal(script.includes("tutorial"), false);
  });

  it("keeps step time, heat, and note from running together", () => {
    const html = renderRecipeTableHtml({
      columns: [
        {
          id: "step_1",
          label: "Warm oil",
          index: 0,
          times: ["1 min"],
          temperatures: ["medium"],
          notes: ["Don't crowd the pan"],
        },
      ],
      rows: [
        {
          id: "ing_oil",
          kind: "ingredient",
          label: "olive oil",
          totalAmount: { value: 1, unit: "tbsp", display: "1 tbsp" },
          cells: [
            { columnId: "step_1", display: "1 tbsp", amount: { value: 1, unit: "tbsp", display: "1 tbsp" } },
          ],
        },
      ],
    });
    const visible = html.replace(/<[^>]+>/g, "");
    assert.equal(visible.includes("1 minmedium"), false);
    assert.equal(visible.includes("mediumDon't"), false);
    assert.match(html, /data-fact="times"[^>]*>1 min</);
    assert.match(html, /data-fact="temperatures"[^>]*>medium</);
    assert.match(html, /data-fact="notes"[^>]*>Don't crowd the pan</);
  });

  it("gives full-page views the window width and keeps Cancel and Done in the toolbar", () => {
    const shell = readFileSync(new URL("../shared/shell.css", import.meta.url), "utf8");
    const page = readFileSync(new URL("../edit/edit.html", import.meta.url), "utf8");
    const css = readFileSync(new URL("../edit/edit.css", import.meta.url), "utf8");
    assert.match(shell, /\.page\s*\{[^}]*max-width:\s*none/);
    assert.match(shell, /\.page \.rt-recipe-table\s*\{[^}]*width:\s*max-content/);
    assert.equal(/\.page \.rt-recipe-table\s*\{[^}]*min-width:\s*100%/.test(shell), false);
    assert.match(page, /edit-actions-primary[\s\S]*id="cancel-edit"[\s\S]*id="done-edit"/);
    assert.equal(page.includes("edit-actions-rest"), false);
    assert.equal(page.includes("tutorial"), false);
    assert.equal(css.includes("tutorial"), false);
  });

  it("spans an early step over its own rows and keeps a later ingredient out of it", () => {
    const columns = ["Warm oil", "Crack eggs", "Season", "Cook", "Plate"].map((label, index) => ({
      id: `s${index + 1}`,
      label,
      index,
    }));
    const rows = [
      {
        id: "oil",
        kind: "ingredient",
        label: "olive oil",
        totalAmount: { value: 2, unit: "tbsp", display: "2 tbsp" },
        cells: [{ columnId: "s1", display: "2 tbsp", amount: { value: 2, unit: "tbsp", display: "2 tbsp" } }],
      },
      {
        id: "eggs",
        kind: "ingredient",
        label: "eggs",
        totalAmount: { value: 4, unit: "count", display: "4" },
        cells: [{ columnId: "s4", display: "", amount: { value: 4, unit: "count", display: "" } }],
      },
    ];
    const regions = buildStepRegions(rows, columns);
    assert.equal(regions.length, 5);
    assert.equal(regions[0].rowStart, 0);
    assert.equal(regions[0].rowEnd, 0);
    assert.equal(regions[1].rowEnd, -1);
    assert.equal(regions[2].rowEnd, -1);
    assert.equal(regions[3].rowStart, 1);
    assert.equal(regions[3].rowEnd, 1);
    assert.equal(regions[4].rowStart, 0);
    assert.equal(regions[4].rowEnd, 1);
    const html = renderRecipeTableHtml({ columns, rows });
    const grid = ingredientGrid(html);
    assert.match(grid.occ.get("0:0").attrs, /data-column-id="s1"/);
    assert.match(grid.occ.get("1:3").attrs, /data-column-id="s4"/);
    assert.match(grid.occ.get("1:0").attrs, /\brighthide\b/);
    assert.equal(grid.occ.get("1:0").attrs.includes('data-column-id="s1"'), false);
    assert.equal(grid.occ.get("0:3").attrs.includes('data-column-id="s4"'), false);
    assert.equal(html.includes("is-lead"), false);
    const eggsCells = rows[1].cells.map((cell) => cell.columnId);
    assert.deepEqual(eggsCells, ["s4"]);
  });

  it("extends an ingredient row to a linked step without a new amount chip", () => {
    const html = renderRecipeTableHtml({
      columns: [
        { id: "s1", label: "Warm oil", index: 0 },
        { id: "s2", label: "Cook eggs", index: 1 },
        { id: "s3", label: "Toast and plate", index: 2 },
      ],
      rows: [
        {
          id: "ing_oil",
          kind: "ingredient",
          label: "olive oil",
          totalAmount: { value: 2, unit: "tbsp", display: "2 tbsp" },
          cells: [
            { columnId: "s1", display: "1 tbsp", amount: { value: 1, unit: "tbsp", display: "1 tbsp" } },
            { columnId: "s3", display: "", unassigned: true, amount: { display: "" } },
          ],
        },
      ],
    });
    const grid = ingredientGrid(html);
    assert.match(grid.occ.get("0:2").attrs, /data-column-id="s3"/);
    assert.equal(grid.occ.get("0:2").inner.includes("rt-amount"), false);
    assert.match(grid.occ.get("0:1").attrs, /\brighthide\b/);
    assert.match(html, /class="rt-chip-remove"/);
  });

  it("links, unlinks, merges, and undoes through the shared edit operations", () => {
    const script = readFileSync(new URL("../edit/edit.js", import.meta.url), "utf8");
    assert.match(script, /dragIngredientToStep/);
    assert.match(script, /removeIngredientFromStep/);
    assert.match(script, /mergeIngredientRows/);
    assert.match(script, /undoEdit/);
    assert.match(script, /withoutAfterLinks/);
  });

  it("does not ship the edit tutorial", () => {
    const page = readFileSync(new URL("../edit/edit.html", import.meta.url), "utf8");
    const css = readFileSync(new URL("../edit/edit.css", import.meta.url), "utf8");
    const script = readFileSync(new URL("../edit/edit.js", import.meta.url), "utf8");
    assert.equal(page.includes("tutorial"), false);
    assert.equal(css.includes("tutorial"), false);
    assert.equal(script.includes("tutorial"), false);
  });
});
