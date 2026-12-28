import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  amountWarnings,
  assignUnit,
  formatRatio,
  fromPayloadAmount,
  amountsAfterConfirmedUnitChange,
  parseAmount,
  partialsMatchTotal,
  rescalePartials,
  toPayloadAmount,
  totalWhenOnlyUnitChanges,
} from "../lib/edit/amount.js";
import { convertQuantity, unitsConvertible } from "../lib/edit/units.js";
import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { validateRecipePayload } from "../lib/llm/schema.js";

/**
 * @param {number} actual
 * @param {number} expected
 */
function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} !== ${expected}`);
}

describe("amount rescale", () => {
  it("scales partials as clean fractions when the total doubles", () => {
    const before = parseAmount("1", "cup");
    const after = parseAmount("2", "cup");
    const partials = [parseAmount("1/3", "cup"), parseAmount("2/3", "cup")];
    const scaled = rescalePartials(before, after, partials);
    assert.equal(scaled.confirm, null);
    assert.equal(scaled.scaled, true);
    assert.equal(scaled.partials[0].display, "2/3 cup");
    const halved = rescalePartials(parseAmount("1", "cup"), parseAmount("1/2", "cup"), [
      parseAmount("1/6", "cup"),
      parseAmount("5/6", "cup"),
    ]);
    assert.equal(halved.partials[0].display, "1/12 cup");
    assert.equal(halved.partials[1].display, "5/12 cup");
    assert.equal(scaled.partials[1].display, "1 1/3 cup");
    assert.equal(scaled.partials[0].display.includes("0.333"), false);
    if (scaled.partials[0].kind === "number") close(scaled.partials[0].value, 2 / 3);
    if (scaled.partials[1].kind === "number") close(scaled.partials[1].value, 4 / 3);
  });

  it("converts a balanced cup into tablespoons when only the unit changes", () => {
    const before = parseAmount("1", "cup");
    const after = totalWhenOnlyUnitChanges(before, "1", "tbsp");
    assert.equal(after.display, "16 tbsp");
    const scaled = rescalePartials(before, after, [
      parseAmount("1/3", "cup"),
      parseAmount("2/3", "cup"),
    ]);
    assert.equal(scaled.partials[0].display, "5 1/3 tbsp");
    assert.equal(scaled.partials[1].display, "10 2/3 tbsp");
  });

  it("converts an unmatched partial when only the unit changes", () => {
    const before = parseAmount("1", "cup");
    const partial = parseAmount("1/4", "cup");
    assert.equal(partialsMatchTotal(before, [partial]), false);
    const after = totalWhenOnlyUnitChanges(before, "1", "tbsp");
    const scaled = rescalePartials(before, after, [partial]);
    assert.equal(after.display, "16 tbsp");
    assert.equal(scaled.partials[0].display, "4 tbsp");
  });

  it("keeps the typed number on the total when a partial cannot convert", () => {
    const kept = amountsAfterConfirmedUnitChange("1", "tbsp", [parseAmount("50", "g")]);
    assert.equal(kept.total.display, "1 tbsp");
    assert.equal(kept.partials[0].display, "50 tbsp");
  });

  it("doubles both ends when a balanced range total is doubled", () => {
    const before = parseAmount("1 to 2", "cup");
    const partials = [parseAmount("1/2 to 1", "cup"), parseAmount("1/2 to 1", "cup")];
    assert.equal(partialsMatchTotal(before, partials), true);
    const after = parseAmount("2 to 4", "cup");
    const scaled = rescalePartials(before, after, partials);
    assert.equal(scaled.partials[0].display, "1 to 2 cup");
    assert.equal(scaled.partials[1].display, "1 to 2 cup");
  });

  it("scales both ends of a range", () => {
    const before = parseAmount("1 to 2", "cup");
    const after = parseAmount("2 to 4", "cup");
    const partial = parseAmount("1/2 to 1", "cup");
    const scaled = rescalePartials(before, after, [partial]);
    assert.equal(scaled.partials[0].display, "1 to 2 cup");
  });

  it("scales each end of a range when the ends change by different factors", () => {
    const before = parseAmount("1 to 2", "cup");
    const after = parseAmount("2 to 6", "cup");
    const partial = parseAmount("1/2 to 1", "cup");
    const scaled = rescalePartials(before, after, [partial]);
    assert.equal(scaled.partials[0].display, "1 to 3 cup");
  });

  it("leaves a to-taste partial unchanged when the total doubles", () => {
    const before = parseAmount("2", "tsp");
    const after = parseAmount("4", "tsp");
    const scaled = rescalePartials(before, after, [parseAmount("1", "tsp"), parseAmount("", "to taste")]);
    assert.equal(scaled.partials[0].display, "2 tsp");
    assert.equal(scaled.partials[1].kind, "taste");
    assert.equal(scaled.partials[1].display, "to taste");
  });

  it("does not scale anything when the total itself is to taste", () => {
    const before = parseAmount("1", "cup");
    const after = parseAmount("", "to taste");
    const partial = parseAmount("1/2", "cup");
    const scaled = rescalePartials(before, after, [partial]);
    assert.equal(scaled.scaled, false);
    assert.equal(scaled.partials[0].display, "1/2 cup");
  });
});

describe("unit conversion", () => {
  it("converts cups to tablespoons exactly", () => {
    assert.equal(unitsConvertible("cups", "tbsp"), true);
    close(/** @type {number} */ (convertQuantity(1, "cup", "tbsp")), 16);
    close(/** @type {number} */ (convertQuantity(1, "tbsp", "tsp")), 3);
    const before = parseAmount("1", "cup");
    const after = parseAmount("16", "tbsp");
    const scaled = rescalePartials(before, after, [parseAmount("1/2", "cup"), parseAmount("1/3", "cup")]);
    assert.equal(scaled.confirm, null);
    assert.equal(scaled.partials[0].display, "8 tbsp");
    assert.equal(scaled.partials[1].display, "5 1/3 tbsp");
  });

  it("asks before converting cups to grams and keeps the partials", () => {
    assert.equal(unitsConvertible("cups", "grams"), false);
    const before = parseAmount("1", "cup");
    const after = parseAmount("200", "g");
    const partial = parseAmount("1/2", "cup");
    const scaled = rescalePartials(before, after, [partial]);
    assert.deepEqual(scaled.confirm, { kind: "unit", from: "cup", to: "g" });
    assert.equal(scaled.partials[0].display, "1/2 cup");
    const forced = assignUnit(partial, "g");
    assert.equal(forced.display, "1/2 g");
  });

  it("treats a blank unit and each as the same count", () => {
    assert.equal(unitsConvertible("", "each"), true);
    const eggs = parseAmount("4", "");
    assert.equal(eggs.display, "4");
    const asEach = assignUnit(eggs, "each");
    assert.equal(asEach.display, "4 each");
  });

  it("accepts a counted ingredient with no unit in the recipe validator", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const eggs = payload.table.rows.find((row) => row.id === "ing_eggs");
    assert.ok(eggs);
    eggs.totalAmount = { value: 4, unit: "", display: "4" };
    eggs.cells = [
      {
        columnId: "step_2",
        display: "2",
        amount: { value: 2, unit: "", display: "2" },
      },
      {
        columnId: "step_3",
        display: "2",
        amount: { value: 2, unit: "", display: "2" },
      },
    ];
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, true, result.ok ? "" : result.error);
  });
});

describe("amount warnings", () => {
  it("warns when partials do not sum to the total and allows a small rounding gap", () => {
    const total = parseAmount("1", "cup");
    const off = amountWarnings(total, [parseAmount("1/4", "cup"), parseAmount("1/4", "cup")]);
    assert.ok(off.includes("amount_sum_mismatch"));
    const rounded = amountWarnings(total, [
      fromPayloadAmount({ value: 0.333, unit: "cup", display: "" }),
      fromPayloadAmount({ value: 0.667, unit: "cup", display: "" }),
    ]);
    assert.equal(rounded.includes("amount_sum_mismatch"), false);
  });

  it("warns when a partial is larger than the total, zero, or negative", () => {
    const total = parseAmount("2", "tsp");
    const tooBig = amountWarnings(total, [parseAmount("3", "tsp")]);
    assert.ok(tooBig.includes("partial_exceeds_total"));
    const bad = amountWarnings(total, [parseAmount("0", "tsp"), parseAmount("-1", "tsp")]);
    assert.ok(bad.includes("non_positive_amount"));
  });

  it("keeps a non-numeric amount as text and leaves it out of the sum", () => {
    const total = parseAmount("2", "cup");
    const handful = parseAmount("a handful", "cup");
    assert.equal(handful.kind, "text");
    assert.equal(toPayloadAmount(handful).value, undefined);
    const withMatch = amountWarnings(total, [handful, parseAmount("2", "cup")]);
    assert.deepEqual(withMatch, ["non_numeric_amount"]);
    const withGap = amountWarnings(total, [handful, parseAmount("1", "cup")]);
    assert.ok(withGap.includes("non_numeric_amount"));
    assert.ok(withGap.includes("amount_sum_mismatch"));
  });

  it("warns when a whole-use mark sits beside a partial", () => {
    const total = parseAmount("2", "tbsp");
    const warnings = amountWarnings(total, [parseAmount("1", "tbsp")], { wholeUse: true });
    assert.ok(warnings.includes("blank_with_partial"));
    assert.equal(warnings.includes("amount_sum_mismatch"), false);
  });

  it("formats a stored third as 1/3", () => {
    assert.equal(formatRatio({ n: 1, d: 3 }), "1/3");
    const parsed = fromPayloadAmount({ value: 1 / 3, unit: "cup", display: "" });
    assert.equal(parsed.display, "1/3 cup");
    assert.equal(parseAmount("1½", "cup").display, "1 1/2 cup");
    assert.equal(parseAmount("1-1/2", "cup").display, "1 1/2 cup");
    assert.equal(parseAmount("1-½", "cup").display, "1 1/2 cup");
    assert.equal(parseAmount("1-2", "cup").kind, "range");
  });
});
