import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canPersistSettingsWithoutKey,
  isSampleOffWithoutKey,
  resolveSavedApiKey,
  shouldApplyFetchedModels,
  shouldBlankModelsOnListFailure,
  shouldPersistPrefsDespiteModelListFailure,
} from "../lib/ux/options-save.js";
import {
  createMemoryStorage,
  defaultSettings,
  getSettings,
  saveSettings,
} from "../lib/storage.js";

describe("saved API key field", () => {
  it("keeps a stored key when the blank field was not edited", () => {
    assert.deepEqual(
      resolveSavedApiKey({
        typedKey: "",
        fieldEdited: false,
        existingKey: "stored-key",
      }),
      { action: "keep", apiKey: "stored-key" },
    );
  });

  it("clears the stored key when the user edits the field down to empty", () => {
    assert.deepEqual(
      resolveSavedApiKey({
        typedKey: "   ",
        fieldEdited: true,
        existingKey: "stored-key",
      }),
      { action: "clear", apiKey: "" },
    );
  });

  it("replaces the key when a new value is typed", () => {
    assert.deepEqual(
      resolveSavedApiKey({
        typedKey: "new-key",
        fieldEdited: true,
        existingKey: "stored-key",
      }),
      { action: "replace", apiKey: "new-key" },
    );
  });
});

describe("options model-list failure policy", () => {
  it("does not blank the picker when a verified cache exists", () => {
    assert.equal(
      shouldBlankModelsOnListFailure({
        apiKey: "AIzaSyCachedKey_ABCDEFG",
        cachedModels: [{ id: "gemini-flash-latest" }],
      }),
      false,
    );
  });

  it("may blank only when there is no verified cache", () => {
    assert.equal(
      shouldBlankModelsOnListFailure({
        apiKey: "AIzaSyCachedKey_ABCDEFG",
        cachedModels: [],
      }),
      true,
    );
    assert.equal(shouldBlankModelsOnListFailure(null), true);
  });

  it("still persists prefs (sample-off) when listModels fails during save", () => {
    assert.equal(shouldPersistPrefsDespiteModelListFailure(), true);
  });

  it("drops a model list that returns after the provider changed", () => {
    assert.equal(shouldApplyFetchedModels("gemini", "xai"), false);
    assert.equal(shouldApplyFetchedModels("xai", "xai"), true);
  });
});

describe("options sample-mode save policy", () => {
  it("allows persisting sample-off with no API key (toggle must not trap)", () => {
    assert.equal(
      canPersistSettingsWithoutKey({
        hasTypedKey: false,
        hasExistingKey: false,
        useSampleRecipe: false,
      }),
      true,
    );
    assert.equal(
      isSampleOffWithoutKey({
        hasTypedKey: false,
        hasExistingKey: false,
        useSampleRecipe: false,
      }),
      true,
    );
  });

  it("round-trips sample-off with empty key through storage", async () => {
    const memory = createMemoryStorage();
    await saveSettings(
      {
        ...defaultSettings(),
        apiKey: "",
        useSampleRecipe: true,
      },
      memory,
    );
    let loaded = await getSettings(memory);
    assert.equal(loaded.useSampleRecipe, true);

    await saveSettings(
      {
        ...loaded,
        useSampleRecipe: false,
      },
      memory,
    );
    loaded = await getSettings(memory);
    assert.equal(loaded.apiKey, "");
    assert.equal(loaded.useSampleRecipe, false);
  });
});
