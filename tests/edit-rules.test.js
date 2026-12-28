import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  closestStep,
  ingredientDropDecision,
  ingredientNamesMatch,
  mergeRowsDecision,
  normalizeIngredientName,
  parallelToggleDecision,
  sharedToolWarning,
  stepEdgeDecision,
  withoutAfterLinks,
} from "../lib/edit/rules.js";

/**
 * @param {string} id
 * @param {string} label
 * @param {string} columnId
 */
function ingredient(id, label, columnId) {
  return {
    id,
    kind: "ingredient",
    label,
    totalAmount: { value: 1, unit: "count", display: "1" },
    cells: [{ columnId, display: "", amount: { value: 1, unit: "count", display: "" } }],
  };
}

function panTable() {
  return {
    columns: [
      { id: "s1", index: 0, label: "Warm oil", ingredientRowIds: ["oil"], tools: [{ name: "skillet" }] },
      { id: "s2", index: 1, label: "Cook onion", ingredientRowIds: ["oil", "onion"] },
      { id: "s3", index: 2, label: "Cook garlic", ingredientRowIds: ["garlic"] },
      { id: "s4", index: 3, label: "Toast", ingredientRowIds: ["bread"], tools: [{ name: " Skillet" }] },
      { id: "s5", index: 4, label: "Plate", ingredientRowIds: ["oil", "onion", "garlic", "bread"] },
    ],
    rows: [
      ingredient("oil", "oil", "s1"),
      ingredient("onion", "onion", "s2"),
      ingredient("garlic", "garlic", "s3"),
      ingredient("bread", "bread", "s4"),
    ],
  };
}

describe("ingredient names", () => {
  it("trims, collapses whitespace, and ignores case", () => {
    assert.equal(normalizeIngredientName("  Sea   SALT "), "sea salt");
  });

  it("matches only that normalized name", () => {
    assert.equal(ingredientNamesMatch("Salt", " salt "), true);
    assert.equal(ingredientNamesMatch("sea   salt", "Sea Salt"), true);
    assert.equal(ingredientNamesMatch("salt", "sea salt"), false);
    assert.equal(ingredientNamesMatch("salt.", "salt"), false);
    assert.equal(ingredientNamesMatch("seasalt", "sea salt"), false);
  });
});

describe("merging ingredient rows", () => {
  const table = {
    columns: [{ id: "s1", index: 0, label: "Mix" }],
    rows: [
      ingredient("a", "Salt", "s1"),
      ingredient("b", "  salt ", "s1"),
      ingredient("c", "Pepper", "s1"),
    ],
  };

  it("allows a merge when the names match", () => {
    const decision = mergeRowsDecision(table, "a", "b");
    assert.equal(decision.ok, true);
    assert.equal(decision.reason, "");
  });

  it("refuses a merge when the names differ", () => {
    const decision = mergeRowsDecision(table, "a", "c");
    assert.equal(decision.ok, false);
    assert.equal(decision.reason, "These ingredients have different names.");
  });

  it("refuses a merge that does not name two different rows", () => {
    assert.equal(mergeRowsDecision(table, "a", "a").ok, false);
    assert.equal(mergeRowsDecision(table, "a", "missing").ok, false);
  });
});

describe("moving an ingredient", () => {
  const table = panTable();

  it("adds a non-adjacent row to the leftmost closest step", () => {
    const target = closestStep(table, 0);
    assert.ok(target);
    assert.equal(target.columnId, "s1");
    assert.equal(target.distance, 0);
    const drop = ingredientDropDecision(table, "bread", "s1");
    assert.equal(drop.ok, true);
    assert.equal(drop.reason, "");
  });

  it("prefers the leftmost step when the finished dish also covers the row", () => {
    const target = closestStep(table, 1);
    assert.ok(target);
    assert.equal(target.columnId, "s2");
  });

  it("returns no step when the pointer is off the grid", () => {
    assert.equal(closestStep(table, -1), null);
    assert.equal(closestStep(table, 99), null);
  });

  it("refuses a drop onto a step the ingredient is already in", () => {
    const target = closestStep(table, 1);
    assert.equal(target && target.columnId, "s2");
    const drop = ingredientDropDecision(table, "onion", "s2");
    assert.equal(drop.ok, false);
    assert.equal(drop.reason, "This ingredient is already in that step.");
  });

  it("refuses a drop that does not name a step", () => {
    const drop = ingredientDropDecision(table, "onion", "missing");
    assert.equal(drop.ok, false);
    assert.equal(drop.reason, "That drop does not land on a step.");
  });
});

describe("step edge", () => {
  const table = panTable();

  it("covers the next ingredient row when the bottom edge grows", () => {
    const decision = stepEdgeDecision(table, "s3", "bottom", "grow");
    assert.equal(decision.ok, true);
    assert.equal(decision.rowId, "bread");
  });

  it("refuses to grow past the last ingredient row", () => {
    const decision = stepEdgeDecision(table, "s4", "bottom", "grow");
    assert.equal(decision.ok, false);
    assert.equal(decision.reason, "No ingredient row sits next to that edge.");
  });

  it("uncovers the edge row when that edge shrinks", () => {
    const decision = stepEdgeDecision(table, "s2", "bottom", "shrink");
    assert.equal(decision.ok, true);
    assert.equal(decision.rowId, "onion");
  });
});

describe("parallel toggle", () => {
  const table = panTable();

  it("refuses the first step", () => {
    const decision = parallelToggleDecision(table, "s1");
    assert.equal(decision.ok, false);
    assert.equal(decision.reason, "The first step starts the timeline.");
  });

  it("refuses the last step", () => {
    const decision = parallelToggleDecision(table, "s5");
    assert.equal(decision.ok, false);
    assert.equal(decision.reason, "The finished dish spans every row.");
  });

  it("refuses a step that shares a carried ingredient with the previous step", () => {
    const oil = table.rows.find((row) => row.id === "oil");
    assert.equal(oil.cells.some((cell) => cell.columnId === "s2"), false);
    const decision = parallelToggleDecision(table, "s2");
    assert.equal(decision.ok, false);
    assert.equal(decision.reason, "This step shares an ingredient with the previous step.");
  });

  it("refuses when the flag would not change the column", () => {
    const pinned = {
      columns: [
        { id: "s1", index: 0, label: "Warm", ingredientRowIds: ["oil"] },
        { id: "s2", index: 1, label: "Toast", ingredientRowIds: ["bread"], after: ["s1"] },
        { id: "s3", index: 2, label: "Plate", ingredientRowIds: ["oil", "bread"] },
      ],
      rows: [ingredient("oil", "oil", "s1"), ingredient("bread", "bread", "s2")],
    };
    const decision = parallelToggleDecision(pinned, "s2");
    assert.equal(decision.ok, false);
    assert.equal(decision.reason, "Parallel would not change this step's column.");
    assert.equal(/after/i.test(decision.reason), false);
  });

  it("allows parallel when an after link is present and the column would change", () => {
    const linked = {
      columns: [
        { id: "s1", index: 0, label: "Warm", ingredientRowIds: ["oil"] },
        { id: "s2", index: 1, label: "Cook", ingredientRowIds: ["onion"] },
        { id: "s3", index: 2, label: "Toast", ingredientRowIds: ["bread"], after: ["s1"] },
        { id: "s4", index: 3, label: "Plate", ingredientRowIds: ["oil"] },
      ],
      rows: [
        ingredient("oil", "oil", "s1"),
        ingredient("onion", "onion", "s2"),
        ingredient("bread", "bread", "s3"),
      ],
    };
    const decision = parallelToggleDecision(linked, "s3");
    assert.equal(decision.ok, true);
    assert.equal(decision.confirm, false);
  });

  it("allows a middle step whose column would change", () => {
    const decision = parallelToggleDecision(table, "s3");
    assert.equal(decision.ok, true);
    assert.equal(decision.confirm, false);
    assert.equal(decision.reason, "");
  });
});

describe("shared tool warning", () => {
  it("asks for confirmation and still allows the toggle", () => {
    const decision = parallelToggleDecision(panTable(), "s4");
    assert.equal(decision.ok, true);
    assert.equal(decision.confirm, true);
    assert.equal(decision.reason, "This step uses the same tool as a step it overlaps.");
  });

  it("matches tool names after columnTools trim, case, and inner whitespace", () => {
    const table = {
      columns: [
        { id: "s1", index: 0, label: "Warm", ingredientRowIds: ["oil"], tools: [{ name: "  sauce   pan " }] },
        { id: "s2", index: 1, label: "Cook", ingredientRowIds: ["onion"], tools: [{ name: "" }] },
        {
          id: "s3",
          index: 2,
          label: "Toast",
          ingredientRowIds: ["bread"],
          parallel: true,
          tools: [{ name: "Sauce Pan" }, { name: "   " }],
        },
        { id: "s4", index: 3, label: "Plate", ingredientRowIds: ["oil"] },
      ],
      rows: [
        ingredient("oil", "oil", "s1"),
        ingredient("onion", "onion", "s2"),
        ingredient("bread", "bread", "s3"),
      ],
    };
    assert.equal(sharedToolWarning(table, "s3"), "This step uses the same tool as a step it overlaps.");
  });

  it("stays quiet when the same tool is on a step in another column", () => {
    const table = panTable();
    const toast = table.columns.find((column) => column.id === "s4");
    toast.tools = [{ name: "pan" }];
    toast.parallel = true;
    assert.equal(sharedToolWarning(table, "s4"), null);
  });
});

describe("legacy after links", () => {
  it("drops after links and leaves the rest of the table", () => {
    const table = {
      columns: [
        { id: "s1", index: 0, label: "Season" },
        { id: "s2", index: 1, label: "Cook", after: ["s1"] },
      ],
      rows: [],
    };
    const next = withoutAfterLinks(table);
    assert.deepEqual(table.columns[1].after, ["s1"]);
    assert.equal(Object.hasOwn(next.columns[1], "after"), false);
    assert.equal(next.columns[1].label, "Cook");
    assert.equal(Object.hasOwn(withoutAfterLinks(next).columns[1], "after"), false);
  });
});
