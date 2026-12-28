import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import {
  deleteSavedRecipe,
  getSavedRecipe,
  getSavedRecipesQuota,
  listSavedRecipes,
  normalizeSavedRecipe,
  QUOTA_WARN_RATIO,
  saveOrReplaceRecipeByUrl,
  saveRecipe,
} from "../lib/recipes/saved.js";
import { createMemoryStorage } from "../lib/storage.js";

describe("saved recipes library", () => {
  it("normalizes valid records and rejects junk", () => {
    const ok = normalizeSavedRecipe({
      id: "abc",
      name: "Soup",
      sourceUrl: "https://example.test",
      savedAt: 100,
      payload: SAMPLE_RECIPE_PAYLOAD,
    });
    assert.ok(ok);
    assert.equal(ok?.name, "Soup");
    assert.equal(normalizeSavedRecipe({ id: "x" }), null);
  });

  it("saves, lists, opens, and deletes recipes", async () => {
    const memory = createMemoryStorage();
    const one = await saveRecipe(
      {
        name: "Skillet Eggs",
        sourceUrl: "https://example.test/eggs",
        payload: SAMPLE_RECIPE_PAYLOAD,
        savedAt: 200,
      },
      memory,
    );
    const two = await saveRecipe(
      {
        name: "Toast",
        sourceUrl: "https://example.test/toast",
        payload: SAMPLE_RECIPE_PAYLOAD,
        savedAt: 300,
      },
      memory,
    );

    const listed = await listSavedRecipes(memory);
    assert.equal(listed.length, 2);
    assert.equal(listed[0].id, two.id); // newest first
    assert.equal(listed[1].id, one.id);

    const opened = await getSavedRecipe(one.id, memory);
    assert.equal(opened?.name, "Skillet Eggs");
    assert.equal(opened?.payload.recipe?.title, "Skillet Eggs with Toast");

    assert.equal(await deleteSavedRecipe(one.id, memory), true);
    assert.equal(await deleteSavedRecipe(one.id, memory), false);
    assert.equal((await listSavedRecipes(memory)).length, 1);
    assert.equal(await getSavedRecipe(one.id, memory), null);
  });

  it("reports quota usage and warn flag from estimated bytes", async () => {
    const memory = createMemoryStorage();
    await saveRecipe(
      {
        name: "Big",
        payload: SAMPLE_RECIPE_PAYLOAD,
      },
      memory,
    );
    const quota = await getSavedRecipesQuota(memory);
    assert.ok(quota.bytesInUse > 0);
    assert.ok(quota.quotaBytes > 0);
    assert.equal(quota.warn, quota.ratio >= QUOTA_WARN_RATIO);
  });

  it("requires a name and payload on save", async () => {
    const memory = createMemoryStorage();
    await assert.rejects(
      () => saveRecipe({ name: "", payload: SAMPLE_RECIPE_PAYLOAD }, memory),
      /missing_name/,
    );
    await assert.rejects(
      () => saveRecipe({ name: "X", payload: null }, memory),
      /missing_payload/,
    );
  });

  it("replaces a saved recipe with the same source URL", async () => {
    const memory = createMemoryStorage();
    const first = await saveOrReplaceRecipeByUrl(
      {
        name: "Lasagna",
        sourceUrl: "https://example.test/lasagna",
        payload: SAMPLE_RECIPE_PAYLOAD,
        needsReview: true,
      },
      memory,
    );
    const second = await saveOrReplaceRecipeByUrl(
      {
        name: "Lasagna again",
        sourceUrl: "https://example.test/lasagna",
        payload: SAMPLE_RECIPE_PAYLOAD,
        needsReview: false,
      },
      memory,
    );
    const list = await listSavedRecipes(memory);
    assert.equal(list.length, 1);
    assert.equal(second.id, first.id);
    assert.equal(list[0].name, "Lasagna again");
    assert.equal(list[0].needsReview, false);
  });
});
