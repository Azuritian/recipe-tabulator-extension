import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  activateProvider,
  apiKeyLast4,
  clearProviderKey,
  createMemoryStorage,
  defaultSettings,
  flashModelScore,
  getSettings,
  mergeListedModels,
  normalizeSettings,
  preferDefaultModelId,
  preferGrokModelId,
  saveSettings,
  toLoggableSettings,
} from "../lib/storage.js";
import { shouldBlankModelsOnListFailure } from "../lib/ux/options-save.js";

describe("storage helpers", () => {
  it("round-trips settings with a fake key via memory storage", async () => {
    const memory = createMemoryStorage();
    const settings = {
      ...defaultSettings(),
      apiKey: "AIzaSyFakeTestKey_do_not_use_0001",
      modelId: "gemini-2.0-flash",
      textCap: 20000,
      modelsFromFallback: false,
      modelsFetchedAt: 1_700_000_000_000,
      cachedModels: [{ id: "gemini-2.0-flash", displayName: "Gemini 2.0 Flash" }],
    };

    await saveSettings(settings, memory);
    const loaded = await getSettings(memory);
    assert.equal(loaded.apiKey, settings.apiKey);
    assert.equal(loaded.modelId, "gemini-2.0-flash");
    assert.equal(loaded.textCap, 20000);
    assert.equal(loaded.cachedModels[0].id, "gemini-2.0-flash");
  });

  it("toLoggableSettings never includes the raw API key", () => {
    const settings = normalizeSettings({
      apiKey: "AIzaSySuperSecretKeyValue9999",
      modelId: "gemini-2.0-flash",
    });
    const loggable = toLoggableSettings(settings);
    const serialized = JSON.stringify(loggable);

    assert.equal(serialized.includes("AIzaSySuperSecretKeyValue9999"), false);
    assert.equal(serialized.includes("SuperSecret"), false);
    assert.match(String(loggable.apiKey), /redacted/);
    assert.equal(apiKeyLast4(settings.apiKey), "9999");
    assert.ok(serialized.includes("9999"));
  });

  it("normalizeSettings defaults textCap to null (no cap)", () => {
    const settings = normalizeSettings({});
    assert.equal(settings.textCap, null);
    assert.equal(settings.providerId, "gemini");
    assert.equal(settings.modelId, "");
    assert.deepEqual(settings.cachedModels, []);
    assert.equal("modelsFromFallback" in settings, false);
    assert.equal(settings.showToolsInSteps, true);
    assert.equal(settings.engine, "local");
    assert.equal(settings.providerNoticeAccepted, false);
  });

  it("keeps model mode for a saved key that predates the engine field", () => {
    const settings = normalizeSettings({ apiKey: "legacy-key-value" });
    assert.equal(settings.engine, "model");
  });

  it("clears one provider key and its model list", () => {
    const settings = normalizeSettings({
      providerId: "gemini",
      apiKey: "gemini-key-1234",
      modelId: "gemini-flash-latest",
      cachedModels: [{ id: "gemini-flash-latest" }],
      modelsFetchedAt: 10,
      byProvider: {
        gemini: {
          apiKey: "gemini-key-1234",
          modelId: "gemini-flash-latest",
          modelOverride: "",
          reasoning: "default",
          cachedModels: [{ id: "gemini-flash-latest" }],
          modelsFetchedAt: 10,
        },
        xai: {
          apiKey: "xai-key-9876",
          modelId: "grok-4",
          modelOverride: "",
          reasoning: "default",
          cachedModels: [{ id: "grok-4" }],
          modelsFetchedAt: 11,
        },
      },
    });
    const cleared = clearProviderKey(settings, "gemini");
    assert.equal(cleared.apiKey, "");
    assert.equal(cleared.modelId, "");
    assert.deepEqual(cleared.cachedModels, []);
    assert.equal(cleared.byProvider.xai.apiKey, "xai-key-9876");
    assert.equal(cleared.byProvider.xai.cachedModels[0].id, "grok-4");
    const clearedXai = clearProviderKey(cleared, "xai");
    assert.equal(clearedXai.byProvider.xai.apiKey, "");
    assert.deepEqual(clearedXai.byProvider.xai.cachedModels, []);
  });

  it("clears legacy curated fallback model lists", () => {
    const settings = normalizeSettings({
      apiKey: "AIzaSyLegacyKey_xxxx",
      modelId: "gemini-2.5-flash",
      modelsFromFallback: true,
      cachedModels: [
        { id: "gemini-2.5-flash", displayName: "gemini-2.5-flash" },
      ],
    });
    assert.deepEqual(settings.cachedModels, []);
    assert.equal("modelsFromFallback" in settings, false);
    assert.equal(settings.modelsFetchedAt, null);
  });

  it("keeps a free-text model override and coerces a missing modelId to a preferred flash", () => {
    const settings = normalizeSettings({
      apiKey: "AIzaSyLegacyOverride",
      modelId: "not-in-list",
      modelOverride: " gemini-exp-free-text ",
      cachedModels: [
        { id: "antigravity-preview-05-2026", displayName: "Agent" },
        { id: "gemini-2.0-flash", displayName: "Flash" },
        { id: "gemini-2.5-pro", displayName: "Pro" },
        { id: "gemini-3-flash-preview", displayName: "Flash 3" },
      ],
      modelsFromFallback: false,
    });
    assert.equal(settings.modelOverride, "gemini-exp-free-text");
    assert.equal(settings.modelId, "gemini-3-flash-preview");
    assert.equal(settings.byProvider.gemini.modelOverride, "gemini-exp-free-text");
  });

  it("preferDefaultModelId prefers gemini-flash-latest, else newest flash", () => {
    assert.equal(
      preferDefaultModelId([
        { id: "gemini-3-flash-preview" },
        { id: "gemini-2.5-flash" },
        { id: "gemini-flash-latest" },
      ]),
      "gemini-flash-latest",
    );
    assert.equal(
      preferDefaultModelId([
        { id: "antigravity-preview-05-2026" },
        { id: "gemini-2.5-pro" },
        { id: "gemini-2.0-flash" },
        { id: "gemini-2.5-flash" },
      ]),
      "gemini-2.5-flash",
    );
    assert.equal(
      preferDefaultModelId([
        { id: "antigravity-preview-05-2026" },
        { id: "gemini-2.5-pro" },
      ]),
      "",
    );
    assert.ok(
      flashModelScore("gemini-3-flash-preview") >
        flashModelScore("gemini-2.5-flash"),
    );
  });

  it("mergeListedModels keeps a still-valid selection and updates the catalog", () => {
    const merged = mergeListedModels(
      {
        ...defaultSettings(),
        apiKey: "AIzaSyMergeTest",
        modelId: "gemini-2.5-pro",
      },
      [
        { id: "gemini-2.0-flash", displayName: "Flash" },
        { id: "gemini-2.5-pro", displayName: "Pro" },
      ],
      { fetchedAt: 42 },
    );
    assert.equal(merged.modelId, "gemini-2.5-pro");
    assert.equal(merged.modelsFetchedAt, 42);
    assert.equal(merged.cachedModels.length, 2);

    const reset = mergeListedModels(
      { ...merged, modelId: "retired-model" },
      [
        { id: "antigravity-preview-05-2026", displayName: "Agent" },
        { id: "gemini-flash-latest", displayName: "Latest" },
      ],
      { fetchedAt: 99 },
    );
    assert.equal(reset.modelId, "gemini-flash-latest");
    assert.equal(reset.modelsFetchedAt, 99);
  });

  it("stores exactly the model ids the provider returned", () => {
    const merged = mergeListedModels(
      {
        ...defaultSettings(),
        providerId: "xai",
        apiKey: "xai-key",
        modelId: "grok-4.7",
      },
      [
        { id: "grok-4", displayName: "Grok 4" },
        { id: "grok-3", displayName: "Grok 3" },
      ],
    );
    assert.deepEqual(
      merged.cachedModels.map((model) => model.id),
      ["grok-4", "grok-3"],
    );
  });

  it("keeps a verified cache when listing fails and shows nothing when there is no cache", () => {
    const verified = normalizeSettings({
      providerId: "xai",
      apiKey: "xai-key",
      modelId: "grok-4",
      cachedModels: [{ id: "grok-4", displayName: "Grok 4" }],
      modelsFetchedAt: 5,
    });
    assert.equal(shouldBlankModelsOnListFailure(verified), false);
    assert.deepEqual(
      verified.cachedModels.map((model) => model.id),
      ["grok-4"],
    );

    const empty = normalizeSettings({ providerId: "xai", apiKey: "xai-key" });
    assert.equal(shouldBlankModelsOnListFailure(empty), true);
    assert.deepEqual(empty.cachedModels, []);
  });

  it("migrates a legacy Gemini blob and keeps that key when switching to xAI", async () => {
    const memory = createMemoryStorage();
    const legacy = {
      providerId: "gemini",
      apiKey: "AIzaSyLegacyKey_xxxx",
      modelId: "gemini-2.0-flash",
      modelOverride: "gemini-custom-id",
      textCap: 12000,
      useSampleRecipe: true,
      cachedModels: [{ id: "gemini-2.0-flash", displayName: "Flash" }],
      modelsFetchedAt: 5,
      modelsFromFallback: false,
    };
    const migrated = normalizeSettings(legacy);
    assert.equal(migrated.providerId, "gemini");
    assert.equal(migrated.apiKey, "AIzaSyLegacyKey_xxxx");
    assert.equal(migrated.modelOverride, "gemini-custom-id");
    assert.equal(migrated.textCap, 12000);
    assert.equal(migrated.useSampleRecipe, true);
    assert.equal(migrated.byProvider.gemini.apiKey, "AIzaSyLegacyKey_xxxx");
    assert.equal(migrated.byProvider.xai.apiKey, "");

    await saveSettings(migrated, memory);
    const switched = activateProvider(await getSettings(memory), "xai");
    assert.equal(switched.providerId, "xai");
    assert.equal(switched.apiKey, "");
    assert.equal(switched.modelOverride, "");
    assert.equal(switched.byProvider.gemini.apiKey, "AIzaSyLegacyKey_xxxx");
    assert.equal(switched.byProvider.gemini.modelId, "gemini-2.0-flash");
    assert.equal(switched.byProvider.gemini.modelOverride, "gemini-custom-id");

    await saveSettings(
      {
        ...switched,
        apiKey: "xai-fake-key-for-unit-tests",
        modelId: "grok-4.6",
        modelOverride: "grok-4.7",
        cachedModels: [
          { id: "grok-4.6", displayName: "Grok 4.6" },
          { id: "grok-4.7", displayName: "Grok 4.7" },
        ],
        modelsFetchedAt: 9,
      },
      memory,
    );
    const loaded = await getSettings(memory);
    assert.equal(loaded.providerId, "xai");
    assert.equal(loaded.apiKey, "xai-fake-key-for-unit-tests");
    assert.equal(loaded.modelId, "grok-4.6");
    assert.equal(loaded.modelOverride, "grok-4.7");
    assert.equal(loaded.byProvider.gemini.apiKey, "AIzaSyLegacyKey_xxxx");
    assert.equal(loaded.byProvider.xai.apiKey, "xai-fake-key-for-unit-tests");

    const back = activateProvider(loaded, "gemini");
    assert.equal(back.providerId, "gemini");
    assert.equal(back.apiKey, "AIzaSyLegacyKey_xxxx");
    assert.equal(back.modelId, "gemini-2.0-flash");
    assert.equal(back.modelOverride, "gemini-custom-id");
    assert.equal(back.byProvider.xai.apiKey, "xai-fake-key-for-unit-tests");
    assert.equal(back.byProvider.xai.modelOverride, "grok-4.7");

    const loggable = toLoggableSettings(loaded);
    const serialized = JSON.stringify(loggable);
    assert.equal(serialized.includes("AIzaSyLegacyKey_xxxx"), false);
    assert.equal(serialized.includes("xai-fake-key-for-unit-tests"), false);
    assert.equal(preferGrokModelId(loaded.cachedModels), "grok-4.7");
  });

  it("clears a leftover curated model list for xAI the same way as Gemini", () => {
    const grok = normalizeSettings({
      providerId: "xai",
      apiKey: "xai-fake-key-for-unit-tests",
      modelId: "grok-4.5",
      modelsFromFallback: true,
      cachedModels: [
        { id: "grok-4.7", displayName: "Grok 4.7" },
        { id: "grok-4.5", displayName: "Grok 4.5" },
      ],
      modelsFetchedAt: 11,
    });
    assert.deepEqual(grok.cachedModels, []);
    assert.equal("modelsFromFallback" in grok, false);
    assert.equal(grok.modelsFetchedAt, null);

    const gemini = normalizeSettings({
      providerId: "gemini",
      apiKey: "AIzaSyLegacyKey_xxxx",
      modelId: "gemini-2.5-flash",
      modelsFromFallback: true,
      cachedModels: [{ id: "gemini-2.5-flash", displayName: "gemini-2.5-flash" }],
    });
    assert.deepEqual(gemini.cachedModels, []);
    assert.equal("modelsFromFallback" in gemini, false);
  });

  it("rejects disabled provider ids by coercing on save", async () => {
    const memory = createMemoryStorage();
    await saveSettings(
      {
        ...defaultSettings(),
        providerId: "openai",
        apiKey: "sk-test",
      },
      memory,
    );
    const loaded = await getSettings(memory);
    assert.equal(loaded.providerId, "gemini");
  });
});
