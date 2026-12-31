import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseLocalCandidate } from "../lib/parse/local.js";

/** @param {Record<string, unknown>} times */
function notesFor(times) {
  const parsed = parseLocalCandidate({
    method: "jsonld",
    title: "Cake",
    payload: {
      name: "Cake",
      ...times,
      recipeIngredient: ["1 cup flour"],
      recipeInstructions: ["Mix the flour."],
    },
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return "";
  return parsed.payload.recipe.notes;
}

describe("on-device recipe times", () => {
  it("shows ISO 8601 durations in readable words with labels", () => {
    assert.equal(notesFor({ prepTime: "PT15M", cookTime: "PT1H30M" }), "Prep 15 min · Cook 1 hr 30 min");
  });

  it("shows hours alone and a total time", () => {
    assert.equal(notesFor({ cookTime: "PT2H", totalTime: "PT2H15M" }), "Cook 2 hr · Total 2 hr 15 min");
  });

  it("keeps a time it cannot read instead of hiding it", () => {
    assert.equal(notesFor({ cookTime: "about 20 minutes" }), "Cook about 20 minutes");
  });
});
