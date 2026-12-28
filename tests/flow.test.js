import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  autoTabulateKey,
  resultChromeMeta,
  needsProviderNotice,
  shouldAutoTabulate,
  shouldSaveTabulatedRecipe,
  sidePanelView,
  tabulatedResultActions,
} from "../lib/ux/flow.js";
import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";

describe("phase 5 ux flow", () => {
  const candidate = { id: "c1", title: "Soup" };

  it("surfaces sample recipe title in chrome with no URL/host chip", () => {
    const chrome = resultChromeMeta({
      usedSample: true,
      llmStatus: "ok",
      pageUrl: "https://www.google.com/",
      pageTitle: "Google",
      selectedTitle: "Google",
      selectedPreview: "Search the world's information.",
      recipePayload: SAMPLE_RECIPE_PAYLOAD,
    });
    assert.equal(chrome.fromSample, true);
    assert.equal(chrome.resultTitle, "Skillet Eggs with Toast");
    assert.equal(chrome.selectedTitle, "Skillet Eggs with Toast");
    assert.match(chrome.selectedPreview, /Built-in sample/i);
    // Page chip must stay hidden — no host URL for built-in sample.
    assert.equal(chrome.pageUrl, "");
    assert.equal(chrome.pageTitle, "");
  });

  it("keeps host page chrome for live (non-sample) success", () => {
    const chrome = resultChromeMeta({
      usedSample: false,
      llmStatus: "ok",
      pageUrl: "https://www.simplyrecipes.com/recipes/perfect_guacamole/",
      pageTitle: "Perfect Guacamole",
      selectedTitle: "Perfect Guacamole",
      selectedPreview: "Avocado dip",
      recipePayload: {
        recipe: {
          title: "How to Make the Best Guacamole",
          sourceUrl: "https://www.simplyrecipes.com/recipes/perfect_guacamole/",
        },
      },
    });
    assert.equal(chrome.fromSample, false);
    assert.equal(chrome.pageUrl, "https://www.simplyrecipes.com/recipes/perfect_guacamole/");
    assert.equal(chrome.pageTitle, "Perfect Guacamole");
    assert.equal(chrome.selectedTitle, "Perfect Guacamole");
    assert.equal(chrome.resultTitle, "How to Make the Best Guacamole");
  });

  it("keeps sample title (still no URL chip) while re-tabulating", () => {
    const chrome = resultChromeMeta({
      usedSample: true,
      llmStatus: "loading",
      pageUrl: "https://www.google.com/",
      pageTitle: "Google",
      selectedTitle: "Google",
      selectedPreview: "Search the world's information.",
      recipePayload: SAMPLE_RECIPE_PAYLOAD,
    });
    assert.equal(chrome.fromSample, true);
    assert.equal(chrome.selectedTitle, "Skillet Eggs with Toast");
    assert.equal(chrome.resultTitle, "Skillet Eggs with Toast");
    assert.equal(chrome.pageUrl, "");
    assert.equal(chrome.pageTitle, "");
  });

  it("auto-tabulates only for an idle selected candidate", () => {
    assert.equal(
      shouldAutoTabulate({
        status: "candidates",
        selectedId: "c1",
        candidates: [candidate],
        llmStatus: "idle",
      }),
      true,
    );
    assert.equal(
      shouldAutoTabulate({
        status: "candidates",
        selectedId: null,
        candidates: [candidate],
        llmStatus: "idle",
      }),
      false,
    );
    assert.equal(
      shouldAutoTabulate({
        status: "candidates",
        selectedId: "c1",
        candidates: [candidate],
        llmStatus: "ok",
      }),
      false,
    );
    assert.equal(
      shouldAutoTabulate({
        status: "empty",
        selectedId: null,
        candidates: [],
        llmStatus: "idle",
      }),
      false,
    );
  });

  it("builds a stable auto-tabulate key per extract+selection", () => {
    assert.equal(
      autoTabulateKey({
        status: "candidates",
        selectedId: "c1",
        candidates: [candidate],
        llmStatus: "idle",
        extractedAt: 42,
      }),
      "42:c1",
    );
    assert.equal(autoTabulateKey({ status: "empty", selectedId: null, candidates: [], llmStatus: "idle" }), null);
  });

  it("hides Validated and Save when a drawn table still needs review", () => {
    assert.deepEqual(tabulatedResultActions(false), {
      showValidatedChip: true,
      allowSave: true,
    });
    assert.deepEqual(tabulatedResultActions(true), {
      showValidatedChip: false,
      allowSave: false,
    });
  });

  it("saves a clean table and skips a table that needs a look", () => {
    assert.equal(shouldSaveTabulatedRecipe(false), true);
    assert.equal(shouldSaveTabulatedRecipe(true), false);
  });

  it("asks for the provider notice only in model mode", () => {
    assert.equal(
      needsProviderNotice({ engine: "model", providerNoticeAccepted: false }),
      true,
    );
    assert.equal(
      needsProviderNotice({
        engine: "model",
        providerNoticeAccepted: true,
      }),
      false,
    );
    assert.equal(
      needsProviderNotice({
        engine: "local",
        providerNoticeAccepted: false,
      }),
      false,
    );
    assert.equal(
      needsProviderNotice({
        engine: "model",
        useSampleRecipe: true,
        providerNoticeAccepted: false,
      }),
      false,
    );
  });

  it("maps sessions to side panel views", () => {
    assert.equal(sidePanelView(null), "idle");
    assert.equal(
      sidePanelView({
        status: "error",
        selectedId: null,
        candidates: [],
        llmStatus: "idle",
        pageUrl: "chrome://extensions",
      }),
      "error",
    );
    assert.equal(
      sidePanelView({
        status: "empty",
        selectedId: null,
        candidates: [],
        llmStatus: "idle",
        pageUrl: "https://example.test",
      }),
      "empty",
    );
    assert.equal(
      sidePanelView({
        status: "candidates",
        selectedId: null,
        candidates: [candidate, { id: "c2" }],
        llmStatus: "idle",
        pageUrl: "https://example.test",
      }),
      "picker",
    );
    assert.equal(
      sidePanelView({
        status: "candidates",
        selectedId: "c1",
        candidates: [candidate],
        llmStatus: "idle",
        pageUrl: "https://example.test",
      }),
      "selected",
    );
  });
});
