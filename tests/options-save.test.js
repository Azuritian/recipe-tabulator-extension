import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canPersistSettingsWithoutKey,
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

  it("still persists prefs when listModels fails during save", () => {
    assert.equal(shouldPersistPrefsDespiteModelListFailure(), true);
  });

  it("drops a model list that returns after the provider changed", () => {
    assert.equal(shouldApplyFetchedModels("gemini", "xai"), false);
    assert.equal(shouldApplyFetchedModels("xai", "xai"), true);
  });
});

describe("options save without API key", () => {
  it("allows persisting settings with no API key", () => {
    assert.equal(
      canPersistSettingsWithoutKey({
        hasTypedKey: false,
        hasExistingKey: false,
      }),
      true,
    );
  });

  it("strips legacy sample-mode keys when saving", async () => {
    const memory = createMemoryStorage();
    await memory.local.set({
      rtSettings: {
        ...defaultSettings(),
        apiKey: "",
        useSampleRecipe: true,
        useMockLlm: true,
      },
    });
    const loaded = await getSettings(memory);
    assert.equal("useSampleRecipe" in loaded, false);
    await saveSettings(loaded, memory);
    const raw = await memory.local.get("rtSettings");
    assert.equal(raw.rtSettings.useSampleRecipe, undefined);
    assert.equal(raw.rtSettings.useMockLlm, undefined);
  });
});