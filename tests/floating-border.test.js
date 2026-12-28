/**
 * Step-grid borders on the saved Gemini recipe "Chicken Corn Chowder".
 *
 * Fixture: tests/fixtures/gemini-chicken-corn-chowder-saved.json.
 *
 * Gap cells take their top and bottom edges from the cell immediately to
 * the right. A spanning step has no top or bottom edge on the rows it
 * covers through, so a gap beside that interior draws neither edge.
 * The empty cell under "Shred chicken" sits beside Puree's interior, so
 * it draws no bottom. The empty cell above Shred chicken is the top of
 * that step, so it draws a top.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { renderRecipeTableHtml } from "../lib/table/render.js";
import { ingredientGrid, renderedIngredientRowIds } from "./helpers/html-grid.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fixture = JSON.parse(readFileSync(join(dir, "gemini-chicken-corn-chowder-saved.json"), "utf8"));
const table = fixture.payload.table;

function setup() {
  const html = renderRecipeTableHtml(table);
  return { html, grid: ingredientGrid(html) };
}

describe("floating step border: saved Chicken Corn Chowder", () => {
  it("draws gap top and bottom edges from the cell to the right", () => {
    const { grid } = setup();
    const css = readFileSync(join(dir, "..", "..", "shared", "shell.css"), "utf8");
    assert.match(css, /\.rt-cell\.is-gap\.draw-bottom\s*\{[^}]*border-bottom:\s*2px solid/);
    assert.match(css, /\.rt-cell\.is-step-block\s*\{[^}]*border-top:\s*2px solid/);

    const shred = grid.cells.find(
      (cell) => /\bis-step-block\b/.test(cell.attrs) && cell.inner.includes("Shred chicken"),
    );
    assert.ok(shred);
    const under = grid.occ.get(shred.row + shred.rowspan + ":" + shred.step);
    assert.ok(under, "expected the empty cell under Shred chicken");
    assert.match(under.attrs, /\bis-gap\b/);
    assert.equal(/\bdraw-bottom\b/.test(under.attrs), false, "the gap under Shred chicken sits beside Puree's interior");
    const over = grid.occ.get(shred.row - 1 + ":" + shred.step);
    assert.ok(over);
    assert.match(over.attrs, /\bis-gap\b/);
    assert.match(over.attrs, /\bdraw-top\b/, "the line above Shred chicken is the top of that step");
  });

  it("keeps the saved ingredient order", () => {
    const saved = table.rows.filter((row) => row.kind === "ingredient").map((row) => row.id);
    assert.deepEqual(renderedIngredientRowIds(renderRecipeTableHtml(table)), saved);
  });
});

describe("floating step border: gap under a step inside a taller block", () => {
  it("drops only the bottom step edge that closes no step", () => {
    const recipe = {
      columns: [
        { id: "simmer", label: "Simmer", index: 0, ingredientRowIds: ["onion", "chicken", "pepper"] },
        { id: "shred", label: "Shred", index: 1, ingredientRowIds: ["chicken"] },
        { id: "puree", label: "Puree", index: 2, ingredientRowIds: ["onion", "pepper", "corn"] },
        { id: "serve", label: "Serve", index: 3, ingredientRowIds: ["onion", "chicken", "pepper", "corn"] },
      ],
      rows: ["onion", "chicken", "pepper", "corn"].map((id) => ({ id, kind: "ingredient", label: id })),
    };
    const grid = ingredientGrid(renderRecipeTableHtml(recipe));
    const shred = grid.cells.find(
      (cell) => /\bis-step-block\b/.test(cell.attrs) && cell.inner.includes("Shred"),
    );
    assert.ok(shred);
    const under = grid.occ.get(shred.row + shred.rowspan + ":" + shred.step);
    assert.ok(under);
    assert.match(under.attrs, /\bis-gap\b/);
    assert.equal(/\bdraw-bottom\b/.test(under.attrs), false);
    const beside = grid.occ.get(under.row + ":" + (under.step - 1));
    assert.match(beside.attrs, /\bis-step-block\b/);
    assert.match(beside.attrs, /\bis-region-right\b/);
    const abovePuree = grid.cells.find(
      (cell) => cell.step === shred.step + 1 && cell.row < shred.row + shred.rowspan && /\bis-gap\b/.test(cell.attrs),
    );
    assert.ok(abovePuree, "the cell above Puree draws the top of that step");
    assert.match(abovePuree.attrs, /\bdraw-top\b/);
  });
});
