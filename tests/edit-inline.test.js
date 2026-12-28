import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { insertStepAfter, insertStepAt } from "../lib/edit/ops.js";
import { stepMenuRows, textEditDecision, visualInsertIndex } from "../lib/edit/rules.js";

function panTable() {
  return {
    columns: [
      { id: "s1", index: 0, label: "Warm oil", ingredientRowIds: ["oil"], tools: [{ name: "skillet" }] },
      { id: "s2", index: 1, label: "Cook onion", ingredientRowIds: ["oil", "onion"] },
      { id: "s3", index: 2, label: "Cook garlic", ingredientRowIds: ["garlic"] },
      { id: "s4", index: 3, label: "Toast", ingredientRowIds: ["bread"], tools: [{ name: " Skillet" }] },
      { id: "s5", index: 4, label: "Plate", ingredientRowIds: ["oil", "onion", "garlic", "bread"] },
    ],
    rows: ["oil", "onion", "garlic", "bread"].map((id, index) => ({
      id,
      kind: "ingredient",
      label: id,
      totalAmount: { value: 1, unit: "count", display: "1" },
      cells: [
        {
          columnId: `s${index + 1}`,
          display: "",
          amount: { value: 1, unit: "count", display: "" },
        },
      ],
    })),
  };
}

function richTable() {
  return {
    columns: [
      {
        id: "s1",
        index: 0,
        label: "Mix",
        ingredientRowIds: ["salt"],
        tools: [{ name: "bowl", purpose: "stir" }],
        times: ["5 min"],
        temperatures: ["350 F"],
        notes: ["Don't rush"],
      },
      {
        id: "s2",
        index: 1,
        label: "Bake",
        ingredientRowIds: ["salt"],
      },
    ],
    rows: [
      { id: "heat", kind: "prep", phase: "setup", label: "Heat the oven" },
      {
        id: "salt",
        kind: "ingredient",
        label: "salt",
        totalAmount: { value: 1, unit: "tsp", display: "1 tsp" },
        cells: [
          {
            columnId: "s1",
            display: "1/2 tsp salt",
            amount: { value: 0.5, unit: "tsp", display: "1/2 tsp" },
          },
          {
            columnId: "s2",
            display: "1/2 tsp salt",
            amount: { value: 0.5, unit: "tsp", display: "1/2 tsp" },
          },
        ],
      },
      { id: "rest", kind: "note", label: "Rest the dough" },
      { id: "keep", kind: "prep", phase: "storage", label: "Refrigerate" },
    ],
  };
}

function row(table, id) {
  return table.rows.find((item) => item.id === id);
}

function column(table, id) {
  return table.columns.find((item) => item.id === id);
}

describe("inline text edits", () => {
  it("renames an ingredient, a step, a tool, and a fact", () => {
    const table = panTable();
    const named = textEditDecision(table, { field: "row-label", rowId: "oil" }, "olive oil");
    assert.equal(named.ok, true);
    assert.equal(row(named.table, "oil").label, "olive oil");
    assert.equal(table.columns[0].label, "Warm oil");

    const step = textEditDecision(named.table, { field: "step-label", columnId: "s1" }, "Heat the oil");
    assert.equal(step.ok, true);
    assert.equal(column(step.table, "s1").label, "Heat the oil");

    const tool = textEditDecision(step.table, { field: "tool", columnId: "s1", index: 0 }, "saucepan");
    assert.equal(tool.ok, true);
    assert.equal(column(tool.table, "s1").tools[0].name, "saucepan");
  });

  it("edits prep, note, and storage names", () => {
    const table = richTable();
    const prep = textEditDecision(table, { field: "row-label", rowId: "heat" }, "Preheat");
    assert.equal(prep.ok, true);
    assert.equal(row(prep.table, "heat").label, "Preheat");
    const note = textEditDecision(prep.table, { field: "row-label", rowId: "rest" }, "Cool on a rack");
    assert.equal(note.ok, true);
    assert.equal(row(note.table, "rest").label, "Cool on a rack");
    const storage = textEditDecision(note.table, { field: "row-label", rowId: "keep" }, "Freeze");
    assert.equal(storage.ok, true);
    assert.equal(row(storage.table, "keep").label, "Freeze");
  });

  it("edits a time, a temperature, a note, and a total that still adds up", () => {
    const table = richTable();
    const time = textEditDecision(table, { field: "step-fact", columnId: "s1", fact: "times", index: 0 }, "8 min");
    assert.equal(time.ok, true);
    assert.deepEqual(column(time.table, "s1").times, ["8 min"]);
    const heat = textEditDecision(
      time.table,
      { field: "step-fact", columnId: "s1", fact: "temperatures", index: 0 },
      "375 F",
    );
    assert.equal(heat.ok, true);
    assert.deepEqual(column(heat.table, "s1").temperatures, ["375 F"]);
    const note = textEditDecision(
      heat.table,
      { field: "step-fact", columnId: "s1", fact: "notes", index: 0 },
      "Stir once",
    );
    assert.equal(note.ok, true);
    assert.deepEqual(column(note.table, "s1").notes, ["Stir once"]);

    const total = textEditDecision(panTable(), { field: "row-total", rowId: "oil" }, "2");
    assert.equal(total.ok, true);
    assert.equal(row(total.table, "oil").totalAmount.value, 2);
    assert.equal(row(total.table, "oil").cells[0].amount.value, 2);
    const shrunk = textEditDecision(panTable(), { field: "row-total", rowId: "oil" }, "0.5");
    assert.equal(shrunk.ok, true);
    assert.equal(row(shrunk.table, "oil").totalAmount.value, 0.5);
    assert.equal(row(shrunk.table, "oil").cells[0].amount.value, 0.5);
  });

  it("edits a partial amount that still names the ingredient", () => {
    const edited = textEditDecision(
      richTable(),
      { field: "amount", rowId: "salt", columnId: "s1" },
      "1/4 tsp salt",
    );
    assert.equal(edited.ok, true);
    const cell = row(edited.table, "salt").cells.find((item) => item.columnId === "s1");
    assert.equal(cell.amount.value, 0.25);
    assert.match(cell.display, /salt/i);
  });

  it("reverts an edit the checker rejects and leaves the table untouched", () => {
    const table = panTable();
    const embedded = textEditDecision(table, { field: "row-label", rowId: "oil" }, "1 oil");
    assert.equal(embedded.ok, false);
    assert.match(embedded.reason, /amount/i);
    assert.equal(table.columns[0].label, "Warm oil");

    const blankStep = textEditDecision(table, { field: "step-label", columnId: "s1" }, "   ");
    assert.equal(blankStep.ok, false);
    assert.match(blankStep.reason, /header/i);

    const bare = textEditDecision(richTable(), { field: "amount", rowId: "salt", columnId: "s1" }, "half");
    assert.equal(bare.ok, false);
    assert.match(bare.reason, /ingredient/i);

    const blankTool = textEditDecision(table, { field: "tool", columnId: "s1", index: 0 }, "  ");
    assert.equal(blankTool.ok, false);
    assert.equal(blankTool.reason.length > 0, true);
  });
});

describe("inline structure edits", () => {
  it("places a new step at a visual column without a New step label", () => {
    const table = panTable();
    assert.equal(visualInsertIndex(table, 0), 0);
    assert.equal(visualInsertIndex(table, 3), 3);
    const id = insertStepAt(table, visualInsertIndex(table, 0), { id: "fry", rowId: "onion" });
    const created = column(table, id);
    assert.equal(created.label, "");
    assert.equal(created.label === "New step", false);
    assert.deepEqual(created.ingredientRowIds, ["onion"]);
    assert.ok(row(table, "onion").cells.some((cell) => cell.columnId === id));
    const named = textEditDecision(table, { field: "step-label", columnId: id }, "Rest the dough");
    assert.equal(named.ok, true, named.ok ? "" : named.reason);
    assert.equal(named.table.columns.find((column) => column.id === id).label, "Rest the dough");
    const order = named.table.rows.filter((item) => item.kind === "ingredient").map((item) => item.id);
    assert.ok(order.indexOf("onion") < order.indexOf("oil"));
  });

  it("carries a step's food into the next step", () => {
    const table = panTable();
    const id = insertStepAfter(table, "s1", { id: "bake" });
    const created = column(table, id);
    const previous = table.columns.findIndex((item) => item.id === "s1");
    const next = table.columns.findIndex((item) => item.id === id);
    assert.equal(next, previous + 1);
    assert.equal(created.label, "");
    assert.deepEqual(created.ingredientRowIds, ["oil"]);
    assert.ok(row(table, "oil").cells.some((cell) => cell.columnId === id));
    assert.equal(row(table, "onion").cells.some((cell) => cell.columnId === id), false);
  });

  it("greys a step menu row that cannot join and explains why", () => {
    const rows = stepMenuRows(panTable(), "s2");
    const onion = rows.find((item) => item.id === "onion");
    const bread = rows.find((item) => item.id === "bread");
    assert.equal(onion.ok, false);
    assert.match(onion.reason, /already in that step/i);
    assert.equal(bread.ok, true);
    assert.equal(bread.reason, "");
  });
});
