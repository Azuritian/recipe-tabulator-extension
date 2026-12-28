import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  collectEditWarnings,
  commitEdit,
  copyStepIngredients,
  createEditHistory,
  deleteStep,
  dragIngredientToStep,
  removeIngredientFromStep,
  mergeIngredientRows,
  mergeSteps,
  insertRowByKind,
  reorderStep,
  reorderStepTo,
  stepMoveGap,
  resortByFirstUse,
  undoEdit,
} from "../lib/edit/ops.js";
import { handoffAppliesToPage, handoffArea } from "../lib/edit/handoff.js";
import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { recipeTableToPlainText } from "../lib/table/render.js";

/**
 * @returns {import('../lib/edit/ops.js').EditTable}
 */
function sampleTable() {
  return structuredClone(SAMPLE_RECIPE_PAYLOAD.table);
}

/**
 * @param {import('../lib/edit/ops.js').EditTable} table
 * @param {string} rowId
 */
function row(table, rowId) {
  const found = (table.rows || []).find((item) => item && item.id === rowId);
  assert.ok(found);
  return found;
}

/**
 * @param {import('../lib/edit/ops.js').EditRow} item
 * @param {string} columnId
 */
function cell(item, columnId) {
  const found = (item.cells || []).find((entry) => entry && entry.columnId === columnId);
  assert.ok(found);
  return found;
}

describe("drag rules", () => {
  it("drops an ingredient on a step at the full amount when nothing is partialed", () => {
    const table = sampleTable();
    const result = dragIngredientToStep(table, "ing_eggs", "step_1");
    assert.equal(result.changed, true);
    const eggs = row(table, "ing_eggs");
    const used = cell(eggs, "step_1");
    assert.equal(used.display, "");
    assert.equal(used.amount && used.amount.value, 4);
    assert.ok(cell(eggs, "step_2"));
  });

  it("removes a step link and leaves the amount on the total", () => {
    const table = sampleTable();
    const oil = row(table, "ing_oil");
    const removed = oil.cells?.find((entry) => entry.columnId === "step_1");
    assert.equal(removeIngredientFromStep(table, "ing_oil", "step_1").changed, true);
    assert.equal((row(table, "ing_oil").cells || []).some((entry) => entry.columnId === "step_1"), false);
    assert.equal(row(table, "ing_oil").totalAmount.value, 2);
    assert.equal(removed && removed.amount && removed.amount.value, 1);
    assert.equal(removeIngredientFromStep(table, "ing_oil", "step_1").changed, false);
  });

  it("links a split ingredient to a step without taking an amount", () => {
    const table = sampleTable();
    const oil = row(table, "ing_oil");
    oil.totalAmount = { value: 3, unit: "tbsp", display: "3 tbsp" };
    const before = structuredClone(oil.cells);
    const result = dragIngredientToStep(table, "ing_oil", "step_3");
    assert.equal(result.changed, true);
    const placed = cell(row(table, "ing_oil"), "step_3");
    assert.equal(placed.unassigned, true);
    assert.equal(placed.display, "");
    assert.equal(placed.amount && placed.amount.value, undefined);
    assert.deepEqual(
      row(table, "ing_oil").cells?.filter((entry) => entry.columnId !== "step_3"),
      before,
    );
  });

  it("copies ingredients onto another step and leaves the dragged step unchanged", () => {
    const table = sampleTable();
    const before = structuredClone(row(table, "ing_oil").cells);
    const result = copyStepIngredients(table, "step_1", "step_3");
    assert.equal(result.changed, true);
    assert.deepEqual(row(table, "ing_oil").cells?.find((entry) => entry.columnId === "step_1"), before[0]);
    assert.equal(cell(row(table, "ing_oil"), "step_3").amount.value, 1);
    assert.equal(copyStepIngredients(table, "step_1", "step_3").changed, false);
    assert.equal((row(table, "ing_bread").cells || []).filter((entry) => entry.columnId === "step_3").length, 1);
  });

  it("keeps the sample egg unit when the eggs are dragged onto another step", () => {
    const table = sampleTable();
    dragIngredientToStep(table, "ing_eggs", "step_1");
    const eggs = row(table, "ing_eggs");
    for (const entry of eggs.cells || []) {
      assert.equal(entry.amount && entry.amount.unit, "count");
    }
  });

  it("still links a step when the measured total is already assigned", () => {
    const usedUp = sampleTable();
    const oil = row(usedUp, "ing_oil");
    oil.totalAmount = { value: 2, unit: "tbsp", display: "2 tbsp" };
    oil.cells = [
      { columnId: "step_1", display: "2 tbsp", amount: { value: 2, unit: "tbsp", display: "2 tbsp" } },
    ];
    assert.equal(dragIngredientToStep(usedUp, "ing_oil", "step_3").changed, true);
    const placed = cell(row(usedUp, "ing_oil"), "step_3");
    assert.equal(placed.unassigned, true);
    assert.equal(placed.amount && placed.amount.value, undefined);

    const over = sampleTable();
    const overOil = row(over, "ing_oil");
    overOil.totalAmount = { value: 3, unit: "tbsp", display: "3 tbsp" };
    overOil.cells = [
      { columnId: "step_1", display: "1 cup", amount: { value: 1, unit: "cup", display: "1 cup" } },
    ];
    assert.equal(dragIngredientToStep(over, "ing_oil", "step_3").changed, true);
    assert.equal(cell(row(over, "ing_oil"), "step_3").unassigned, true);
  });

  it("does not merge steps when one is dropped on another", () => {
    const table = sampleTable();
    const labels = (table.columns || []).map((column) => column.label);
    copyStepIngredients(table, "step_1", "step_2");
    assert.deepEqual(
      (table.columns || []).map((column) => column.label),
      labels,
    );
  });
});

describe("reorder, merge, and re-sort", () => {
  it("reorders a step dropped between two steps and re-sorts rows by first use", () => {
    const table = sampleTable();
    const result = reorderStep(table, "step_3", 0);
    assert.equal(result.changed, true);
    assert.deepEqual(
      (table.columns || []).map((column) => column.id),
      ["step_3", "step_1", "step_2"],
    );
    const ids = (table.rows || []).filter((item) => item.kind === "ingredient").map((item) => item.id);
    assert.deepEqual(ids, ["ing_bread", "ing_oil", "ing_eggs"]);
  });

  it("moves a step to the last slot when the step number says so", () => {
    const table = sampleTable();
    const moved = reorderStep(table, "step_1", stepMoveGap(0, 2));
    assert.equal(moved.changed, true);
    assert.deepEqual(
      (table.columns || []).map((column) => column.id),
      ["step_2", "step_3", "step_1"],
    );
    assert.equal(stepMoveGap(0, 1), 2);
    assert.equal(stepMoveGap(2, 0), 0);
  });

  it("moves the step the number names when column order and index disagree", () => {
    const table = sampleTable();
    table.columns = [
      { id: "step_3", label: "Toast and plate", index: 2 },
      { id: "step_1", label: "Warm oil", index: 0 },
      { id: "step_2", label: "Cook eggs", index: 1 },
    ];
    const moved = reorderStepTo(table, "step_3", 1);
    assert.equal(moved.changed, true);
    assert.deepEqual(
      (table.columns || []).map((column) => column.id),
      ["step_1", "step_3", "step_2"],
    );
  });

  it("inserts prep, note, and storage rows into their own bands", () => {
    const table = sampleTable();
    insertRowByKind(table, "ing_oil", "top", "prep", {
      id: "heat",
      kind: "prep",
      phase: "setup",
      label: "Heat",
      cells: [],
    });
    insertRowByKind(table, "ing_oil", "bottom", "note", {
      id: "rest",
      kind: "note",
      label: "Rest",
      cells: [],
    });
    insertRowByKind(table, "ing_bread", "bottom", "storage", {
      id: "keep",
      kind: "prep",
      phase: "storage",
      label: "Keep",
      cells: [],
    });
    const ids = (table.rows || []).map((item) => item && item.id);
    assert.ok(ids.indexOf("heat") < ids.indexOf("ing_oil"));
    assert.ok(ids.indexOf("rest") > ids.indexOf("ing_bread"));
    assert.ok(ids.indexOf("keep") > ids.indexOf("rest"));
  });

  it("re-sorts ingredient rows by first use after a change", () => {
    const table = sampleTable();
    const rows = table.rows || [];
    const oil = rows.find((item) => item.id === "ing_oil");
    const bread = rows.find((item) => item.id === "ing_bread");
    assert.ok(oil && bread);
    table.rows = [rows[0], bread, oil, rows.find((item) => item.id === "ing_eggs")].filter(Boolean);
    resortByFirstUse(table);
    const ids = (table.rows || []).filter((item) => item.kind === "ingredient").map((item) => item.id);
    assert.deepEqual(ids, ["ing_oil", "ing_eggs", "ing_bread"]);
  });

  it("merges steps by adding amounts and joining step text in order", () => {
    const table = sampleTable();
    const result = mergeSteps(table, ["step_2", "step_1"]);
    assert.equal(result.confirm, null);
    assert.equal(result.changed, true);
    assert.deepEqual(
      (table.columns || []).map((column) => column.id),
      ["step_1", "step_3"],
    );
    assert.match(String(table.columns?.[0].label), /Warm oil/);
    assert.match(String(table.columns?.[0].label), /Cook eggs/);
    const oil = row(table, "ing_oil");
    assert.equal((oil.cells || []).length, 1);
    assert.equal(cell(oil, "step_1").amount.value, 2);
    const eggs = row(table, "ing_eggs");
    assert.equal(cell(eggs, "step_1").amount.value, 4);
  });

  it("converts units when merging duplicate ingredients and asks otherwise", () => {
    const table = sampleTable();
    table.rows?.push({
      id: "ing_oil_2",
      kind: "ingredient",
      label: "Olive Oil",
      totalAmount: { value: 3, unit: "tsp", display: "3 tsp" },
      cells: [{ columnId: "step_3", display: "3 tsp", amount: { value: 3, unit: "tsp", display: "3 tsp" } }],
    });
    const blocked = mergeIngredientRows(
      structuredClone(table),
      "ing_oil",
      "ing_salt",
    );
    assert.equal(blocked.changed, false);

    table.rows?.push({
      id: "ing_salt",
      kind: "ingredient",
      label: "salt",
      totalAmount: { value: 20, unit: "g", display: "20 g" },
      cells: [],
    });
    const ask = mergeIngredientRows(table, "ing_oil", "ing_salt");
    assert.equal(ask.confirm, "merge_units");
    assert.equal((table.rows || []).some((item) => item.id === "ing_salt"), true);

    const merged = mergeIngredientRows(structuredClone(sampleTable()), "ing_oil", "ing_oil_2");
    assert.equal(merged.changed, false);

    const live = sampleTable();
    live.rows?.push({
      id: "ing_oil_2",
      kind: "ingredient",
      label: "Olive Oil",
      totalAmount: { value: 3, unit: "tsp", display: "3 tsp" },
      cells: [{ columnId: "step_3", display: "3 tsp", amount: { value: 3, unit: "tsp", display: "3 tsp" } }],
    });
    const done = mergeIngredientRows(live, "ing_oil", "ing_oil_2");
    assert.equal(done.confirm, null);
    assert.equal(done.changed, true);
    assert.equal((live.rows || []).some((item) => item.id === "ing_oil_2"), false);
    const oil = row(live, "ing_oil");
    assert.equal(oil.totalAmount && oil.totalAmount.unit, "tbsp");
    assert.ok(Math.abs((oil.totalAmount?.value || 0) - 3) < 1e-9);
  });

  it("asks before merging incompatible units and adds them once after confirmation", () => {
    const table = sampleTable();
    table.rows?.push({
      id: "ing_oil_g",
      kind: "ingredient",
      label: "olive oil",
      totalAmount: { value: 20, unit: "g", display: "20 g" },
      cells: [
        { columnId: "step_3", display: "20 g", amount: { value: 20, unit: "g", display: "20 g" } },
      ],
    });
    const asked = mergeIngredientRows(table, "ing_oil", "ing_oil_g");
    assert.equal(asked.confirm, "merge_units");
    assert.equal(row(table, "ing_oil").totalAmount?.value, 2);
    assert.equal((table.rows || []).some((item) => item.id === "ing_oil_g"), true);
    const done = mergeIngredientRows(table, "ing_oil", "ing_oil_g", { confirmed: true });
    assert.equal(done.changed, true);
    assert.equal(row(table, "ing_oil").totalAmount?.value, 22);
    assert.equal((table.rows || []).some((item) => item.id === "ing_oil_g"), false);
  });

  it("keeps both amounts when a confirmed step merge cannot convert units", () => {
    const table = sampleTable();
    const oil = row(table, "ing_oil");
    oil.cells = [
      { columnId: "step_1", display: "1 tbsp", amount: { value: 1, unit: "tbsp", display: "1 tbsp" } },
      { columnId: "step_2", display: "20 g", amount: { value: 20, unit: "g", display: "20 g" } },
    ];
    const asked = mergeSteps(table, ["step_1", "step_2"]);
    assert.equal(asked.confirm, "merge_units");
    assert.equal((table.columns || []).length, 3);
    const done = mergeSteps(table, ["step_1", "step_2"], { confirmed: true });
    assert.equal(done.changed, true);
    assert.equal(cell(row(table, "ing_oil"), "step_1").amount.value, 21);
  });

  it("adds a whole-use amount to a partial when those steps merge", () => {
    const table = sampleTable();
    const oil = row(table, "ing_oil");
    oil.totalAmount = { value: 4, unit: "tbsp", display: "4 tbsp" };
    oil.cells = [
      { columnId: "step_1", display: "", amount: { value: 4, unit: "tbsp", display: "" } },
      { columnId: "step_2", display: "2 tbsp", amount: { value: 2, unit: "tbsp", display: "2 tbsp" } },
    ];
    const merged = mergeSteps(table, ["step_1", "step_2"]);
    assert.equal(merged.confirm, null);
    assert.equal(cell(row(table, "ing_oil"), "step_1").amount.value, 6);
  });

  it("converts a copied partial into the kept ingredient unit", () => {
    const table = sampleTable();
    table.rows?.push({
      id: "ing_oil_tsp",
      kind: "ingredient",
      label: "olive oil",
      totalAmount: { value: 3, unit: "tsp", display: "3 tsp" },
      cells: [{ columnId: "step_3", display: "3 tsp", amount: { value: 3, unit: "tsp", display: "3 tsp" } }],
    });
    const merged = mergeIngredientRows(table, "ing_oil", "ing_oil_tsp");
    assert.equal(merged.confirm, null);
    const oil = row(table, "ing_oil");
    assert.equal(oil.totalAmount?.unit, "tbsp");
    assert.equal(cell(oil, "step_3").amount.unit, "tbsp");
    assert.equal(cell(oil, "step_3").amount.value, 1);
  });

  it("puts a later step's time under that step when copied", () => {
    const table = sampleTable();
    const third = (table.columns || []).find((column) => column.id === "step_3");
    assert.ok(third);
    third.times = ["4 min"];
    const plain = recipeTableToPlainText(table);
    const line = plain.split("\n").find((item) => item.startsWith("Toast and plate"));
    assert.ok(line);
    const cells = line.split("\t");
    assert.equal(cells[3], "4 min");
    assert.equal(cells[1], "");
  });
});

describe("delete and undo", () => {
  it("asks before deleting a step that still has amounts", () => {
    const table = sampleTable();
    const asked = deleteStep(table, "step_2");
    assert.equal(asked.confirm, "delete_step_with_amounts");
    assert.equal((table.columns || []).length, 3);
    const removed = deleteStep(table, "step_2", { confirmed: true });
    assert.equal(removed.changed, true);
    assert.deepEqual(
      (table.columns || []).map((column) => column.id),
      ["step_1", "step_3"],
    );
    assert.equal((row(table, "ing_eggs").cells || []).some((entry) => entry.columnId === "step_2"), false);
  });

  it("undoes a typed ingredient name and keeps that name when the amount is undone", () => {
    const table = sampleTable();
    const flour = row(table, "ing_bread");
    flour.label = "flour";
    let history = createEditHistory(table);
    history = commitEdit(history, table);
    flour.label = "rye";
    const undone = undoEdit(history);
    assert.equal(row(undone.present, "ing_bread").label, "flour");

    const renamed = structuredClone(table);
    const renamedFlour = row(renamed, "ing_bread");
    renamedFlour.label = "rye";
    let afterName = createEditHistory(table);
    afterName = commitEdit(afterName, table);
    afterName = { ...afterName, present: structuredClone(renamed) };
    renamedFlour.totalAmount = { value: 4, unit: "slice", display: "4 slice" };
    afterName = commitEdit(afterName, renamed);
    const amountUndone = undoEdit(afterName);
    assert.equal(row(amountUndone.present, "ing_bread").label, "rye");
    assert.equal(row(amountUndone.present, "ing_bread").totalAmount?.value, 2);
  });

  it("undoes a drag", () => {
    const table = sampleTable();
    let history = createEditHistory(table);
    dragIngredientToStep(table, "ing_eggs", "step_1");
    history = commitEdit(history, table);
    history = undoEdit(history);
    const eggs = (history.present.rows || []).find((item) => item.id === "ing_eggs");
    assert.equal((eggs?.cells || []).some((entry) => entry.columnId === "step_1"), false);
  });
});

describe("edit warnings", () => {
  it("flags a blank name, an unused ingredient, an empty step, and a duplicate name", () => {
    const table = sampleTable();
    table.columns?.push({ id: "step_empty", label: "  ", index: 3 });
    table.rows?.push({
      id: "ing_salt",
      kind: "ingredient",
      label: "salt",
      totalAmount: { value: 1, unit: "tsp", display: "1 tsp" },
      cells: [],
    });
    table.rows?.push({
      id: "ing_salt_2",
      kind: "ingredient",
      label: "Salt",
      totalAmount: { value: 1, unit: "tsp", display: "1 tsp" },
      cells: [{ columnId: "step_1", display: "1 tsp", amount: { value: 1, unit: "tsp", display: "1 tsp" } }],
    });
    const oil = row(table, "ing_oil");
    oil.label = "";
    const warnings = collectEditWarnings(table);
    assert.ok(warnings.includes("blank_step_name"));
    assert.ok(warnings.includes("blank_ingredient_name"));
    assert.ok(warnings.includes("unused_ingredient"));
    assert.ok(warnings.includes("step_without_ingredients"));
    assert.ok(warnings.includes("duplicate_ingredient"));
  });
});

describe("edit handoff storage", () => {
  it("uses local storage when session storage is missing", () => {
    const local = { get() {} };
    const session = { get() {} };
    assert.equal(handoffArea({ session, local }), session);
    assert.equal(handoffArea({ session: null, local }), local);
  });

  it("does not apply a dashboard save with no page URL to an open recipe", () => {
    const handoff = { isUserEdited: true, dirty: false, pageUrl: "", payload: { recipe: { title: "Tomato Soup" } } };
    assert.equal(handoffAppliesToPage(handoff, "https://cookies.example/recipe"), false);
    assert.equal(
      handoffAppliesToPage(
        { ...handoff, pageUrl: "https://chili.example/pot" },
        "https://cookies.example/recipe",
      ),
      false,
    );
    assert.equal(
      handoffAppliesToPage(
        { ...handoff, pageUrl: "https://cookies.example/recipe" },
        "https://cookies.example/recipe",
      ),
      true,
    );
  });
});

describe("merges that keep text and measured totals", () => {
  it("keeps text amounts on the merged step", () => {
    const table = {
      columns: [
        { id: "s1", label: "Mix", index: 0 },
        { id: "s2", label: "Bake", index: 1 },
      ],
      rows: [
        {
          id: "salt",
          kind: "ingredient",
          label: "salt",
          totalAmount: { display: "a pinch" },
          cells: [
            { columnId: "s1", display: "a pinch", amount: { display: "a pinch" } },
            { columnId: "s2", display: "another pinch", amount: { display: "another pinch" } },
          ],
        },
      ],
    };
    const asked = mergeSteps(table, ["s1", "s2"]);
    assert.equal(asked.confirm, "merge_units");
    assert.equal(table.columns.length, 2);
    const done = mergeSteps(table, ["s1", "s2"], { confirmed: true });
    assert.equal(done.changed, true);
    const cells = table.rows[0].cells;
    assert.equal(cells.length, 1);
    assert.match(String(cells[0].display), /pinch/);
  });

  it("asks before a measured total becomes to taste", () => {
    const table = {
      columns: [
        { id: "s1", label: "Mix", index: 0 },
        { id: "s2", label: "Finish", index: 1 },
      ],
      rows: [
        {
          id: "a",
          kind: "ingredient",
          label: "salt",
          totalAmount: { value: 1, unit: "tsp", display: "1 tsp" },
          cells: [{ columnId: "s1", display: "", amount: { value: 1, unit: "tsp", display: "" } }],
        },
        {
          id: "b",
          kind: "ingredient",
          label: "salt",
          totalAmount: { unit: "to taste", display: "to taste" },
          cells: [{ columnId: "s2", display: "to taste", amount: { unit: "to taste", display: "to taste" } }],
        },
      ],
    };
    const asked = mergeIngredientRows(table, "a", "b");
    assert.equal(asked.confirm, "merge_units");
    assert.equal(table.rows.length, 2);
    const done = mergeIngredientRows(table, "a", "b", { confirmed: true });
    assert.equal(done.changed, true);
    assert.equal(table.rows[0].totalAmount.value, 1);
    assert.equal(table.rows[0].totalAmount.unit, "tsp");
  });
});
