import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { advanceTutorial, tutorialShouldShow, TUTORIAL_STEPS } from "../lib/edit/tutorial.js";
import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { buildGraphFromTable, validateRecipePayload } from "../lib/llm/schema.js";
import { saveOrReplaceRecipeByUrl, saveRecipe } from "../lib/recipes/saved.js";
import { createMemoryStorage } from "../lib/storage.js";
import { renderRecipeTableHtml } from "../lib/table/render.js";

describe("tutorial persistence", () => {
  it("shows until Finish or Skip, and Show tutorial brings it back", () => {
    assert.equal(tutorialShouldShow(undefined), true);
    assert.equal(tutorialShouldShow(""), true);
    let state = advanceTutorial(undefined, "next", 0);
    assert.equal(state.open, true);
    assert.equal(state.stepIndex, 1);
    assert.equal(tutorialShouldShow(state.stored), true);

    const left = advanceTutorial(state.stored, "previous", state.stepIndex);
    assert.equal(left.stepIndex, 0);
    assert.equal(tutorialShouldShow(left.stored), true);

    const skipped = advanceTutorial("", "skip", 2);
    assert.equal(skipped.open, false);
    assert.equal(skipped.stored, "done");
    assert.equal(tutorialShouldShow(skipped.stored), false);

    const shown = advanceTutorial("done", "show", 4);
    assert.equal(shown.open, true);
    assert.equal(shown.stepIndex, 0);
    assert.equal(shown.stored, "done");
    assert.equal(tutorialShouldShow(shown.stored), false);
    const leftReplay = advanceTutorial(shown.stored, "next", shown.stepIndex);
    assert.equal(leftReplay.stored, "done");
    assert.equal(tutorialShouldShow(leftReplay.stored), false);

    const lastNext = advanceTutorial("", "next", TUTORIAL_STEPS.length - 1);
    assert.equal(lastNext.open, true);
    assert.equal(lastNext.stored, "");
    const finished = advanceTutorial("", "finish", TUTORIAL_STEPS.length - 1);
    assert.equal(finished.stored, "done");
    assert.equal(tutorialShouldShow(finished.stored), false);
  });

  it("treats leaving before Finish or Skip as still unseen", () => {
    const mid = advanceTutorial(undefined, "next", 0);
    assert.equal(tutorialShouldShow(mid.stored), true);
    assert.notEqual(mid.stored, "done");
  });
});

describe("edited copy and plain text", () => {
  it("does not let re-tabulate replace a user-edited save of the same page", async () => {
    const memory = createMemoryStorage();
    const edited = await saveRecipe(
      {
        name: "My eggs",
        sourceUrl: "https://example.test/eggs",
        payload: SAMPLE_RECIPE_PAYLOAD,
        isUserEdited: true,
        editedFromId: "tabulation-1",
      },
      memory,
    );
    const retabulated = await saveOrReplaceRecipeByUrl(
      {
        name: "Skillet Eggs with Toast",
        sourceUrl: "https://example.test/eggs",
        payload: SAMPLE_RECIPE_PAYLOAD,
      },
      memory,
    );
    assert.notEqual(retabulated.id, edited.id);
    const again = await saveOrReplaceRecipeByUrl(
      {
        name: "Skillet Eggs updated",
        sourceUrl: "https://example.test/eggs",
        payload: SAMPLE_RECIPE_PAYLOAD,
      },
      memory,
    );
    assert.equal(again.id, retabulated.id);
    assert.notEqual(again.id, edited.id);
  });

  it("renders note rows and step facts as text, never markup", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    payload.table.columns[0].times = ["<img src=x> 5 min"];
    payload.table.rows.splice(1, 0, {
      id: "note_rest",
      kind: "note",
      label: "<script>alert(1)</script>",
    });
    payload.graph = buildGraphFromTable(payload.table);
    const validated = validateRecipePayload(payload);
    assert.equal(validated.ok, true, validated.ok ? "" : validated.error);
    const html = renderRecipeTableHtml(payload.table);
    assert.match(html, /5 min/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.equal(html.includes("<script>alert"), false);
    assert.equal(html.includes("<img"), false);
  });
});
