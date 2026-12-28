import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dragIngredientToStep, removeIngredientFromStep } from "../lib/edit/ops.js";
import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import {
  attachTableScrollFade,
  breakAtCommas,
  buildStepRegions,
  cellDisplayForColumn,
  firstUseColIndex,
  formatAmountChip,
  formatRowLabel,
  formatTotalAmount,
  formatRowLabelWithTotal,
  isCellUsed,
  lastUseColIndex,
  mountRecipeTable,
  regionCellKeys,
  recipeTableToPlainText,
  renderRecipeTableHtml,
  warningPhrase,
  sortedColumns,
  sortedRows,
  visibleCellText,
} from "../lib/table/render.js";
import { isAbsentCell } from "../lib/llm/schema.js";
import { hasVerticalLine, ingredientGrid } from "./helpers/html-grid.js";

/** Inner HTML of each drawn step header cell. */
function stepHeadInnerHtml(html) {
  return [...html.matchAll(/<td[^>]*\bis-step-head\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
}

describe("table renderer", () => {
  const table = SAMPLE_RECIPE_PAYLOAD.table;

  it("formats ingredient names separately from totals", () => {
    const oil = table.rows.find((r) => r.id === "ing_oil");
    assert.equal(formatRowLabel(oil), "olive oil");
    assert.equal(formatRowLabelWithTotal(oil), "olive oil — 2 tbsp");
    assert.equal(formatTotalAmount({ value: 0.25, unit: "cup" }), "1/4 cup");
    assert.equal(formatTotalAmount({ value: 1.5, unit: "lb" }), "1 1/2 lb");
    assert.equal(formatTotalAmount({ value: 2, unit: "tsp" }), "2 tsp");
    assert.equal(
      formatTotalAmount({ display: "1/4 cup", value: 0.25, unit: "cup" }),
      "1/4 cup",
    );
    assert.equal(formatTotalAmount({ display: "0.25 cup" }), "1/4 cup");
    const skillet = table.columns[0].tools[0];
    assert.equal(skillet.name, "skillet");
    const prep = table.rows.find((r) => r.id === "prep_heat");
    assert.equal(formatRowLabel(prep), "Preheat skillet over medium heat");
  });

  it("names the ingredient in partial amount chips", () => {
    const oil = table.rows.find((r) => r.id === "ing_oil");
    assert.equal(formatAmountChip(oil, "step_1"), "1 tbsp olive");
    assert.equal(
      formatAmountChip(
        { ...oil, cells: [{ columnId: "step_1", display: "half" }] },
        "step_1",
      ),
      "half olive",
    );
    assert.equal(
      formatAmountChip(
        {
          ...oil,
          cells: [{ columnId: "step_1", display: "remaining olive oil" }],
        },
        "step_1",
      ),
      "remaining olive oil",
    );
  });

  it("does not append the row label to a pill that already names the ingredient", () => {
    const serrano = {
      id: "ing_serrano",
      kind: "ingredient",
      label: "Serrano or jalapeño chiles, stems and seeds removed, minced",
      cells: [{ columnId: "step_1", display: "1/2+ serrano to taste" }],
    };
    assert.equal(formatAmountChip(serrano, "step_1"), "1/2+ serrano to taste");
    const salt = {
      id: "ing_salt",
      kind: "ingredient",
      label: "Salt",
      cells: [{ columnId: "step_1", display: "1/4 tsp+ salt to taste" }],
    };
    assert.equal(formatAmountChip(salt, "step_1"), "1/4 tsp+ salt to taste");
    assert.equal(
      formatAmountChip(
        { ...salt, cells: [{ columnId: "step_1", display: "simmer" }] },
        "step_1",
      ),
      "simmer",
    );
    assert.equal(
      formatAmountChip(
        { ...salt, cells: [{ columnId: "step_1", display: "to taste" }] },
        "step_1",
      ),
      "salt to taste",
    );
    assert.equal(
      formatAmountChip(
        { ...salt, cells: [{ columnId: "step_1", display: "salt to taste" }] },
        "step_1",
      ),
      "salt to taste",
    );
  });

  it("uses the row short name on partial pills and ingredient time notes", () => {
    const cheese = {
      id: "ing_mozz",
      kind: /** @type {const} */ ("ingredient"),
      label: "Whole milk mozzarella, grated or sliced",
      shortName: "mozzarella",
      cells: [
        { columnId: "layer", display: "1/3" },
        { columnId: "bake", display: "30 sec" },
      ],
    };
    assert.equal(formatAmountChip(cheese, "layer"), "1/3 mozzarella");
    assert.equal(formatAmountChip(cheese, "bake"), "mozzarella 30 sec");
    const fallback = { ...cheese };
    delete fallback.shortName;
    assert.equal(formatAmountChip(fallback, "layer"), "1/3 whole");
    const garlic = {
      id: "ing_garlic",
      kind: /** @type {const} */ ("ingredient"),
      label: "Garlic, minced",
      cells: [{ columnId: "cook", display: "30 sec" }],
    };
    assert.equal(formatAmountChip(garlic, "cook"), "garlic 30 sec");
    assert.equal(
      formatAmountChip(
        { ...cheese, cells: [{ columnId: "layer", display: "⅓" }] },
        "layer",
      ),
      "⅓ mozzarella",
    );
    assert.equal(
      formatAmountChip(
        { ...cheese, cells: [{ columnId: "layer", display: "1½" }] },
        "layer",
      ),
      "1½ mozzarella",
    );
    assert.equal(
      formatAmountChip(
        { ...garlic, cells: [{ columnId: "cook", display: "½ min" }] },
        "cook",
      ),
      "garlic ½ min",
    );
  });

  it("names the real warning instead of always citing amounts", () => {
    const order = renderRecipeTableHtml({
      columns: [{ id: "step_1", label: "Warm", index: 0 }],
      rows: [
        {
          id: "ing_a",
          kind: "ingredient",
          label: "Oil",
          totalAmount: { display: "1 tbsp" },
          cells: [{ columnId: "step_1", display: "" }],
        },
      ],
      warnings: ["rows_out_of_first_use_order"],
    });
    assert.equal(order.includes("rt-table-warning"), false);
    assert.equal(order.includes("first-use order"), false);

    const mixed = renderRecipeTableHtml({
      columns: [{ id: "step_1", label: "Warm", index: 0 }],
      rows: [
        {
          id: "ing_a",
          kind: "ingredient",
          label: "Oil",
          totalAmount: { display: "1 tbsp" },
          cells: [{ columnId: "step_1", display: "" }],
          issues: ["blank_with_partial"],
        },
      ],
    });
    assert.match(mixed, /blank whole-use cell with partial amounts/);
    assert.match(mixed, /rt-row--issue/);
    assert.match(warningPhrase("numeric_and_display_pills"), /numeric amounts with display-only pills/);
    assert.match(
      warningPhrase("display_total_with_numeric_cells"),
      /display-only total sits next to numeric/,
    );
    const codes = [
      "duplicate_graph_node",
      "duplicate_column_id",
      "amount_sum_mismatch",
      "blank_with_partial",
      "not_a_real_code",
    ];
    for (const code of codes) {
      const phrase = warningPhrase(code);
      assert.equal(phrase.includes(code), false, phrase);
      assert.match(phrase, /\.$/);
    }
    assert.match(warningPhrase("duplicate_graph_node"), /shared an id/);
  });

  it("breaks step headers at commas and leaves row labels on one line", () => {
    assert.equal(breakAtCommas("Cream until light, ~4 min"), "Cream until light,\n~4 min");
    const html = renderRecipeTableHtml({
      columns: [{ id: "step_1", label: "Beat until creamy, ~4 min", index: 0 }],
      rows: [
        {
          id: "ing_butter",
          kind: "ingredient",
          label: "Butter, softened",
          totalAmount: { display: "1 cup" },
          cells: [{ columnId: "step_1", display: "" }],
        },
      ],
    });
    assert.match(html, /rt-step-instruction">Beat until creamy,<br>~4 min/);
    assert.match(html, /rt-name">Butter, softened</);
    assert.equal(html.includes("Butter,<br>"), false);
  });

  it("looks up cell displays and leaves gaps empty", () => {
    const oil = table.rows.find((r) => r.id === "ing_oil");
    assert.equal(cellDisplayForColumn(oil, "step_1"), "1 tbsp of 2 tbsp");
    assert.equal(cellDisplayForColumn(oil, "step_3"), "");
    const eggs = table.rows.find((r) => r.id === "ing_eggs");
    assert.equal(cellDisplayForColumn(eggs, "step_2"), "");
  });

  it("orders prep first, then rows by first use (not tools-before-all)", () => {
    const rows = sortedRows(table);
    assert.equal(rows[0].kind, "prep");
    assert.equal(rows[0].id, "prep_heat");
    assert.equal(rows[1].id, "ing_oil");
    assert.equal(visibleCellText(rows[1], "step_1"), "1 tbsp of 2 tbsp");
  });

  it("spans each step across the rows it uses, and the final step across every row", () => {
    const columns = sortedColumns(table);
    const rows = sortedRows(table).filter((r) => r.kind !== "prep");
    const regions = buildStepRegions(rows, columns);
    assert.equal(regions.length, 3);
    const [warm, cook, plate] = regions;
    assert.equal(warm.rowStart, 0);
    assert.equal(warm.rowEnd, 0);
    assert.equal(cook.rowStart, 0);
    assert.equal(cook.rowEnd, 1);
    assert.equal(plate.rowStart, 0);
    assert.equal(plate.rowEnd, rows.length - 1);
    assert.deepEqual(plate.leadIns, []);
    assert.deepEqual([...regionCellKeys(warm)].sort(), ["0:0"]);
    assert.deepEqual([...regionCellKeys(cook)].sort(), ["0:1", "1:1"]);
    assert.deepEqual(
      [...regionCellKeys(plate)].sort(),
      rows.map((_, rowIndex) => `${rowIndex}:2`),
    );
  });

  it("pulls a step's rows together when first use would split them", () => {
    const split = {
      columns: [
        { id: "s1", label: "Start", index: 0 },
        { id: "s2", label: "Middle", index: 1 },
        { id: "s3", label: "Finish", index: 2 },
      ],
      rows: [
        {
          id: "a",
          kind: "ingredient",
          label: "A",
          cells: [
            { columnId: "s1", display: "" },
            { columnId: "s2", display: "" },
          ],
        },
        {
          id: "c",
          kind: "ingredient",
          label: "C",
          cells: [{ columnId: "s1", display: "" }],
        },
        {
          id: "b",
          kind: "ingredient",
          label: "B",
          cells: [{ columnId: "s2", display: "" }],
        },
      ],
    };
    const ids = sortedRows(split).map((row) => row.id);
    assert.deepEqual(ids, ["b", "a", "c"]);
    const html = renderRecipeTableHtml(split);
    const found = new Map();
    for (const id of ["s1", "s2", "s3"]) {
      const cell = html.match(new RegExp(`rowspan="(\\d+)"[^>]*data-column-id="${id}"`));
      found.set(id, cell ? Number(cell[1]) : 0);
    }
    assert.equal(found.get("s1"), 2);
    assert.equal(found.get("s2"), 2);
    assert.equal(found.get("s3"), 3);
  });

  it("renders prep bands, named chips, and unused cells without orphan borders", () => {
    const html = renderRecipeTableHtml(table, {
      caption: "Skillet Eggs with Toast",
      sampleBanner: "Sample response",
    });

    assert.match(html, /rt-sample-banner/);
    assert.match(html, /Sample response/);
    assert.match(html, /<table class="rt-recipe-table">/);
    assert.match(html, /<colgroup><col class="rt-col-label" \/>/);
    assert.equal((html.match(/<col class="rt-col-step" \/>/g) || []).length, 3);
    assert.equal(html.includes("<thead"), false);
    assert.match(html, /Skillet Eggs with Toast/);
    assert.match(html, /rt-row--prep/);
    assert.match(html, /rt-prep-tag">PREP/);
    assert.match(html, /Preheat skillet over medium heat/);
    assert.match(html, /rt-name">olive oil/);
    assert.match(html, /rt-total">2 tbsp/);

    assert.match(
      html,
      /data-step="1"[^>]*>[\s\S]*rt-step-instruction">Warm oil<\/div>[\s\S]*rt-amount">1 tbsp olive<button/,
    );
    assert.match(
      html,
      /data-step="2"[^>]*>[\s\S]*rt-step-instruction">Cook eggs,<br>~3 min<\/div>[\s\S]*rt-amount">1 tbsp olive<button/,
    );
    assert.equal(html.includes('rt-amount">eggs'), false);
    assert.match(
      html,
      /data-step="3"[^>]*>[\s\S]*rt-step-instruction">Toast and plate<\/div>/,
    );
    assert.equal(html.includes('rt-amount">bread'), false);
    assert.equal(html.includes('rt-amount">4</span>'), false);
    assert.equal(html.includes('rt-amount">2 slices</span>'), false);
    // Totals still appear under the ingredient name.
    assert.match(html, /rt-total">4<\/span>/);
    assert.match(html, /rt-total">2 slices<\/span>/);

    assert.equal((html.match(/rt-step-instruction/g) || []).length, 3);
    assert.match(html, /rowspan="1"[^>]*data-column-id="step_1"/);
    assert.match(html, /rowspan="2"[^>]*data-column-id="step_2"/);
    assert.match(html, /rowspan="3"[^>]*data-column-id="step_3"/);
    assert.match(html, /class="rt-cell is-gap righthide[^"]*"/);
    assert.equal(html.includes("is-lead"), false);
    assert.match(html, /is-step-block/);
    assert.equal(/is-region-left/.test(html), false);
    assert.equal(html.includes("rt-row-label--region-right"), false);
    assert.equal(html.includes("is-unused"), false);

    const columns = sortedColumns(table);
    assert.equal(columns.length, 3);
    for (const col of columns) {
      assert.match(html, new RegExp(`data-column-id="${col.id}"`));
    }

    assert.equal((html.match(/<tr class="rt-row /g) || []).length, table.rows.length);

    const withKeep = structuredClone(table);
    withKeep.rows = [
      ...withKeep.rows,
      {
        id: "keep_1",
        kind: "prep",
        phase: "storage",
        label: "Refrigerate leftovers",
        cells: [],
      },
    ];
    const kept = renderRecipeTableHtml(withKeep);
    const prepAt = kept.indexOf('data-row-id="prep_heat"');
    const oilAt = kept.indexOf('data-row-id="ing_oil"');
    const keepAt = kept.indexOf('data-row-id="keep_1"');
    assert.ok(prepAt >= 0 && oilAt > prepAt && keepAt > oilAt);
    assert.match(kept, /data-kind="storage"[\s\S]*rt-prep-tag">KEEP/);
    assert.match(kept, /rt-prep-tag">PREP/);
    const noted = renderRecipeTableHtml(withKeep, {
      notes: "Rest the lasagna 15 minutes. <b>Don't</b> rush it.",
    });
    const noteAt = noted.indexOf('data-kind="notes"');
    const keepInNoted = noted.indexOf('data-kind="storage"');
    assert.ok(noteAt > keepInNoted);
    assert.match(noted, /rt-row--prep/);
    assert.match(noted, /rt-prep-tag">NOTE/);
    assert.match(noted, /Rest the lasagna 15 minutes\./);
    assert.match(noted, /&lt;b&gt;Don't&lt;\/b&gt;/);
    assert.equal(renderRecipeTableHtml(withKeep, { notes: "  " }).includes('data-kind="notes"'), false);
    assert.equal(renderRecipeTableHtml(withKeep).includes('data-kind="notes"'), false);
    const plain = recipeTableToPlainText(withKeep);
    assert.match(plain, /KEEP Refrigerate leftovers/);
    assert.ok(plain.indexOf("KEEP") > plain.indexOf("olive oil"));
    assert.match(html, /rt-row--ingredient/);
    assert.match(html, /rt-tool-pill">skillet/);
    assert.equal(/\buse\b/i.test(html.replace(/Sample response/g, "")), false);
  });

  it("shows a tool cell purpose in the step block and the plain-text copy", () => {
    const html = renderRecipeTableHtml({
      columns: [{ id: "step_1", label: "Hold", index: 0 }],
      rows: [
        {
          id: "tool_wrap",
          kind: "tool",
          label: "Wrap",
          cells: [{ columnId: "step_1", display: "cover the bowl" }],
        },
      ],
    }, { showToolsInSteps: false });
    assert.match(html, /rt-tool-pill">cover the bowl</);
    const plain = recipeTableToPlainText({
      columns: [{ id: "step_1", label: "Hold", index: 0 }],
      rows: [
        {
          id: "tool_wrap",
          kind: "tool",
          label: "Wrap",
          cells: [{ columnId: "step_1", display: "cover the bowl" }],
        },
      ],
    });
    assert.match(plain, /cover the bowl/);
    assert.equal(plain.includes("✓"), false);

    const moved = renderRecipeTableHtml(
      {
        columns: [{ id: "step_1", label: "Hold", index: 0 }],
        rows: [
          {
            id: "tool_wrap",
            kind: "tool",
            label: "Wrap",
            cells: [{ columnId: "step_1", display: "cover the bowl" }],
          },
          {
            id: "ing_a",
            kind: "ingredient",
            label: "Mixture",
            totalAmount: { display: "1 bowl" },
            cells: [{ columnId: "step_1", display: "" }],
          },
        ],
      },
      { showToolsInSteps: true },
    );
    assert.match(moved, /rt-tool-pill">Wrap: cover the bowl</);
  });

  it("derives a tool row at first use when step pills are off", () => {
    const html = renderRecipeTableHtml(table, { showToolsInSteps: false });
    assert.match(html, /data-kind="tool"/);
    assert.match(html, /rt-name">skillet/);
    assert.equal(html.includes("rt-tool-pill"), false);
  });

  it("shows each step's tools as pills by default", () => {
    const html = renderRecipeTableHtml(table);
    assert.equal(html.includes('data-kind="tool"'), false);
    assert.match(html, /rt-tool-pill">skillet<\/span>/);
    assert.match(html, /data-step="1"[^>]*>[\s\S]*rt-tool-pill">skillet/);
    assert.match(html, /data-step="2"[^>]*>[\s\S]*rt-tool-pill">skillet/);
  });

  it("escapes HTML in labels", () => {
    const html = renderRecipeTableHtml({
      columns: [{ id: "step_1", label: 'Heat <script>alert(1)</script>', index: 0 }],
      rows: [
        {
          id: "ing_a",
          kind: "ingredient",
          label: 'Salt & "pepper"',
          totalAmount: { display: "1 tsp" },
          cells: [{ columnId: "step_1", display: "" }],
        },
      ],
    });
    assert.equal(html.includes("<script>"), false);
    assert.match(html, /Salt &amp; &quot;pepper&quot;/);
  });

  it("marks scroll-end so the right-edge fade does not clip the last step", () => {
    assert.equal(typeof attachTableScrollFade, "function");
    assert.equal(typeof mountRecipeTable, "function");
    const html = renderRecipeTableHtml(table);
    assert.match(html, /rt-table-wrap/);
    assert.match(html, /rt-table-scroll/);

    const classes = new Set();
    /** @type {{ type?: string, fn?: () => void }} */
    let scrollListener = {};
    const scroll = {
      scrollWidth: 560,
      clientWidth: 400,
      scrollLeft: 0,
      addEventListener(type, fn) {
        scrollListener = { type, fn };
      },
    };
    const wrap = {
      classList: {
        toggle(name, force) {
          if (force) classes.add(name);
          else classes.delete(name);
        },
      },
      querySelector(sel) {
        return sel === ".rt-table-scroll" ? scroll : null;
      },
    };
    const root = {
      querySelector(sel) {
        return sel === ".rt-table-wrap" ? wrap : null;
      },
    };

    attachTableScrollFade(/** @type {any} */ (root));
    assert.equal(scrollListener.type, "scroll");
    assert.equal(classes.has("is-scroll-end"), false);
    assert.equal(classes.has("is-scroll-start"), true);

    scroll.scrollLeft = 160;
    scrollListener.fn?.();
    assert.equal(classes.has("is-scroll-end"), true);
    assert.equal(classes.has("is-scroll-start"), false);
  });

  it("ignores amount:null placeholders but keeps blank whole-use marks and the wings sauce gap", () => {
    const columns = [
      { id: "s1", label: "Chop in half and season", index: 0 },
      { id: "s2", label: "Fry half until golden", index: 1 },
      { id: "s3", label: "Drain and fry remaining", index: 2 },
      { id: "s4", label: "Melt and stir sauce", index: 3 },
    ];
    const wings = {
      id: "ing_wings",
      kind: "ingredient",
      label: "Chicken wings",
      totalAmount: { display: "4-5 lb" },
      cells: [
        { columnId: "s1", display: "", amount: { display: "" } },
        { columnId: "s2", display: "half chicken wings", amount: { display: "half" } },
        { columnId: "s3", display: "remaining chicken wings", amount: { display: "remaining" } },
        // Spurious unused-step placeholder — must not expand into sauce.
        { columnId: "s4", display: "", amount: null },
      ],
    };
    const oil = {
      id: "ing_oil",
      kind: "ingredient",
      label: "Vegetable oil",
      totalAmount: { value: 4, unit: "cup", display: "4 C" },
      cells: [
        { columnId: "s2", display: "", amount: { value: 4, unit: "cup", display: "" } },
        { columnId: "s3", display: "", amount: { value: 4, unit: "cup", display: "" } },
        { columnId: "s4", display: "", amount: null },
      ],
    };

    assert.equal(isAbsentCell(wings.cells[3]), true);
    assert.equal(isAbsentCell(wings.cells[0]), false);
    assert.equal(isCellUsed(wings, "s1"), true, "blank whole-use mark counts");
    assert.equal(isCellUsed(wings, "s4"), false, "placeholder is not a use");
    assert.equal(isCellUsed(oil, "s2"), true);
    assert.equal(isCellUsed(oil, "s4"), false);

    assert.equal(firstUseColIndex(wings, columns), 0);
    assert.equal(lastUseColIndex(wings, columns), 2);
    assert.equal(firstUseColIndex(oil, columns), 1);
    assert.equal(lastUseColIndex(oil, columns), 2);

    const rows = [wings, oil];
    const regions = buildStepRegions(rows, columns);
    const sauce = regions.find((r) => r.columnId === "s4");
    // Trailing border claim may still cover prior rows; placeholders must not
    // invent a use or lead-in into Melt and stir sauce.
    assert.ok(sauce, "trailing cells may still claim the sauce column");
    assert.deepEqual(
      sauce.leadIns,
      [],
      "wings/oil placeholders must not create sauce lead-ins",
    );

    const fry2 = regions.find((r) => r.columnId === "s3");
    assert.ok(fry2);
    assert.equal(fry2.rowStart, 0);
    assert.equal(fry2.rowEnd, 1);

    const plain = recipeTableToPlainText({ columns, rows });
    const wingsLine = plain.split("\n").find((l) => /Chicken wings/i.test(l));
    assert.ok(wingsLine);
    const parts = wingsLine.split("\t");
    // Item + s1..s4 — sauce column must stay blank in copy text.
    assert.equal(parts.length, 5);
    assert.equal(parts[4], "");
  });
});

describe("chip and copy cases", () => {
  it("does not append the first label word onto a pill that already names the ingredient", () => {
    assert.equal(
      formatAmountChip(
        {
          kind: "ingredient",
          label: "Whole milk mozzarella",
          cells: [{ columnId: "s", display: "1/3 mozzarella" }],
        },
        "s",
      ),
      "1/3 mozzarella",
    );
  });

  it("names a time note when the name is only a prefix of the unit", () => {
    assert.equal(
      formatAmountChip(
        {
          kind: "ingredient",
          label: "minute rice",
          shortName: "minute",
          cells: [{ columnId: "s", display: "5 minutes" }],
        },
        "s",
      ),
      "minute 5 minutes",
    );
    assert.equal(
      formatAmountChip(
        {
          kind: "ingredient",
          label: "garlic",
          shortName: "garlic",
          cells: [{ columnId: "s", display: "30 sec" }],
        },
        "s",
      ),
      "garlic 30 sec",
    );
  });

  it("names a bare to-taste pill", () => {
    const row = {
      kind: "ingredient",
      label: "Salt",
      shortName: "salt",
      cells: [{ columnId: "s", display: "to taste" }],
    };
    assert.equal(formatAmountChip(row, "s"), "salt to taste");
    row.cells[0].display = "1/2 to taste";
    assert.equal(formatAmountChip(row, "s"), "1/2 salt to taste");
    row.cells[0].display = "½ to taste";
    assert.equal(formatAmountChip(row, "s"), "½ salt to taste");
  });

  it("copies tools that live on the step column", () => {
    const plain = recipeTableToPlainText({
      columns: [
        {
          id: "fry",
          label: "Fry",
          tools: [{ name: "skillet", purpose: "heat" }],
        },
      ],
      rows: [
        {
          id: "oil",
          kind: "ingredient",
          label: "oil",
          cells: [{ columnId: "fry", display: "" }],
        },
      ],
    });
    assert.match(plain, /skillet\theat/);
    const withNote = recipeTableToPlainText(
      {
        columns: [
          {
            id: "fry",
            label: "Fry",
            tools: [{ name: "skillet", purpose: "heat" }],
          },
        ],
        rows: [
          {
            id: "oil",
            kind: "ingredient",
            label: "oil",
            cells: [{ columnId: "fry", display: "" }],
          },
        ],
      },
      { notes: "Rest it." },
    );
    assert.ok(withNote.indexOf("skillet") < withNote.indexOf("NOTE"));
  });

  it("does not draw step numbers in step headers", () => {
    const html = renderRecipeTableHtml({
      columns: [
        { id: "s1", label: "Warm oil", index: 0, tools: [{ name: "skillet" }] },
        { id: "s2", label: "Cook eggs", index: 1 },
        { id: "s3", label: "Plate", index: 2 },
        { id: "s4", label: "Serve hot", index: 3 },
      ],
      rows: [
        {
          id: "oil",
          kind: "ingredient",
          label: "olive oil",
          totalAmount: { display: "2 tbsp" },
          cells: [
            { columnId: "s1", display: "1 tbsp", amount: { display: "1 tbsp" } },
            { columnId: "s2", display: "1 tbsp", amount: { display: "1 tbsp" } },
          ],
        },
        {
          id: "eggs",
          kind: "ingredient",
          label: "eggs",
          totalAmount: { display: "4" },
          cells: [{ columnId: "s2", display: "4", amount: { display: "4" } }],
        },
        {
          id: "bread",
          kind: "ingredient",
          label: "bread",
          totalAmount: { display: "2 slices" },
          cells: [{ columnId: "s3", display: "", amount: { display: "" } }],
        },
      ],
    });
    const heads = stepHeadInnerHtml(html);
    assert.ok(heads.length >= 3, `expected several step headers, got ${heads.length}`);
    for (const [i, head] of heads.entries()) {
      assert.equal(
        head.includes("rt-step-num"),
        false,
        `step header ${i + 1} must not include rt-step-num`,
      );
      assert.equal(
        head.match(/<span class="rt-step-num">\s*\d+\s*<\/span>/),
        null,
        `step header ${i + 1} must not show a step number above the instruction`,
      );
    }
    assert.match(html, /rt-step-instruction">Warm oil/);
    assert.match(html, /rt-tool-pill/);
  });
});

describe("ingredient step borders and partial pills", () => {
  it("draws each step as its own cell and opens the unused lead-in into the last step", () => {
    const table = structuredClone(SAMPLE_RECIPE_PAYLOAD.table);
    const eggs = table.rows.find((row) => row.id === "ing_eggs");
    eggs.cells = [
      { columnId: "step_1", display: "", amount: { value: 4, unit: "count", display: "" } },
      { columnId: "step_2", display: "", amount: { value: 4, unit: "count", display: "" } },
    ];
    const grid = ingredientGrid(renderRecipeTableHtml(table));
    const step1 = grid.occ.get("0:0");
    const step2 = grid.occ.get("0:1");
    assert.equal(step1.rowspan, 2);
    assert.equal(step2.rowspan, 2);
    assert.notEqual(step1, step2);
    assert.match(step1.attrs, /\bis-region-right\b/);
    assert.equal(/\bis-region-left\b/.test(step2.attrs), false);
    assert.equal(hasVerticalLine(grid, 0, 1), true);
    const lead = grid.occ.get("2:0");
    assert.equal(lead, grid.occ.get("2:1"));
    assert.equal(lead.colspan, 2);
    assert.match(lead.attrs, /\brighthide\b/);
    assert.equal(hasVerticalLine(grid, 2, 1), false);
    assert.equal(hasVerticalLine(grid, 2, 2), false);
  });

  it("closes a linked step and opens a gap again when that link is removed", () => {
    const table = structuredClone(SAMPLE_RECIPE_PAYLOAD.table);
    const oil = table.rows.find((row) => row.id === "ing_oil");
    oil.cells = oil.cells.filter((cell) => cell.columnId === "step_1");
    assert.equal(dragIngredientToStep(table, "ing_oil", "step_2").changed, true);
    let grid = ingredientGrid(renderRecipeTableHtml(table));
    assert.match(grid.occ.get("0:0").attrs, /\bis-region-right\b/);
    assert.match(grid.occ.get("0:1").attrs, /data-column-id="step_2"/);
    assert.equal(grid.occ.get("0:1"), grid.occ.get("1:1"));
    assert.equal(removeIngredientFromStep(table, "ing_oil", "step_2").changed, true);
    grid = ingredientGrid(renderRecipeTableHtml(table));
    assert.match(grid.occ.get("0:0").attrs, /\bis-region-right\b/);
    assert.match(grid.occ.get("0:1").attrs, /\brighthide\b/);
    assert.equal(hasVerticalLine(grid, 0, 2), false);
    assert.match(grid.occ.get("1:1").attrs, /data-column-id="step_2"/);
  });

  it("leaves an idle column as one open gap instead of a border through it", () => {
    const table = {
      columns: [
        { id: "step_1", label: "Warm oil", index: 0 },
        { id: "step_2", label: "Cook eggs", index: 1 },
        { id: "step_3", label: "Toast bread", index: 2 },
        { id: "step_4", label: "Plate", index: 3 },
      ],
      rows: [
        {
          id: "ing_oil",
          kind: "ingredient",
          label: "olive oil",
          totalAmount: { value: 2, unit: "tbsp", display: "2 tbsp" },
          cells: [
            { columnId: "step_1", display: "1 tbsp", amount: { value: 1, unit: "tbsp", display: "1 tbsp" } },
            { columnId: "step_2", display: "1 tbsp", amount: { value: 1, unit: "tbsp", display: "1 tbsp" } },
            { columnId: "step_4", display: "", unassigned: true, amount: { display: "" } },
          ],
        },
        {
          id: "ing_eggs",
          kind: "ingredient",
          label: "eggs",
          totalAmount: { value: 4, unit: "count", display: "4" },
          cells: [
            { columnId: "step_2", display: "", amount: { value: 4, unit: "count", display: "" } },
            { columnId: "step_4", display: "", amount: { value: 4, unit: "count", display: "" } },
          ],
        },
      ],
    };
    const grid = ingredientGrid(renderRecipeTableHtml(table));
    const idle = grid.occ.get("0:2");
    assert.equal(idle, grid.occ.get("1:2"));
    assert.equal(idle.rowspan, 2);
    assert.equal(idle.colspan, 1);
    assert.match(idle.attrs, /\brighthide\b/);
    assert.match(idle.inner, /Toast bread/);
    assert.equal(idle.inner.includes("rt-amount"), false);
    assert.equal(hasVerticalLine(grid, 0, 3), false);
    assert.equal(hasVerticalLine(grid, 0, 2), true);
    const eggsLead = grid.occ.get("1:0");
    assert.match(eggsLead.attrs, /\brighthide\b/);
    assert.equal(eggsLead.inner.includes("rt-amount"), false);
    assert.match(grid.occ.get("0:3").attrs, /\bis-region-right\b/);
    assert.equal(grid.occ.get("0:3").inner.includes("rt-amount"), false);
  });

  it("paints a pill only for a genuine partial", () => {
    const table = SAMPLE_RECIPE_PAYLOAD.table;
    const oil = table.rows.find((row) => row.id === "ing_oil");
    const eggs = table.rows.find((row) => row.id === "ing_eggs");
    const bread = table.rows.find((row) => row.id === "ing_bread");
    assert.equal(formatAmountChip(oil, "step_1"), "1 tbsp olive");
    assert.equal(formatAmountChip(eggs, "step_2"), "");
    assert.equal(formatAmountChip(bread, "step_3"), "");
    const html = renderRecipeTableHtml(table);
    assert.match(html, /rt-amount">1 tbsp olive/);
    assert.equal(html.includes('rt-amount">eggs'), false);
    assert.equal(html.includes('rt-amount">bread'), false);
  });
});
