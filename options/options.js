import { applyI18n, t } from "../lib/i18n.js";
import { getProvider, listEnabledProviders, resolveModelId } from "../lib/llm/index.js";
import {
  activateProvider,
  apiKeyLast4,
  clearProviderKey,
  getSettings,
  hasVerifiedModels,
  mergeListedModels,
  preferProviderModelId,
  saveSettings,
} from "../lib/storage.js";
import {
  resolveSavedApiKey,
  shouldApplyFetchedModels,
  shouldBlankModelsOnListFailure,
  shouldPersistPrefsDespiteModelListFailure,
} from "../lib/ux/options-save.js";
applyI18n();
document.title = t("optionsTitle");

const form = /** @type {HTMLFormElement} */ (document.getElementById("settings-form"));
const providerEl = /** @type {HTMLSelectElement} */ (document.getElementById("provider"));
const geminiHelpEl = /** @type {HTMLElement} */ (document.getElementById("provider-help-gemini"));
const xaiHelpEl = /** @type {HTMLElement} */ (document.getElementById("provider-help-xai"));
const apiKeyEl = /** @type {HTMLInputElement} */ (document.getElementById("api-key"));
const apiKeyHintEl = /** @type {HTMLElement} */ (document.getElementById("api-key-hint"));
const modelEl = /** @type {HTMLSelectElement} */ (document.getElementById("model"));
const modelOverrideEl = /** @type {HTMLInputElement} */ (document.getElementById("model-override"));
const reasoningEl = /** @type {HTMLSelectElement} */ (document.getElementById("reasoning"));
const refreshBtn = /** @type {HTMLButtonElement} */ (document.getElementById("refresh-models"));
const modelsMetaEl = /** @type {HTMLElement} */ (document.getElementById("models-meta"));
const textCapEnabledEl = /** @type {HTMLInputElement} */ (document.getElementById("text-cap-enabled"));
const textCapEl = /** @type {HTMLInputElement} */ (document.getElementById("text-cap"));
const useSampleRecipeEl = /** @type {HTMLInputElement} */ (
  document.getElementById("use-sample-recipe")
);
const showToolsInStepsEl = /** @type {HTMLInputElement} */ (
  document.getElementById("show-tools-in-steps")
);
const keyBadgeEl = /** @type {HTMLElement} */ (document.getElementById("key-badge"));
const toggleKeyBtn = /** @type {HTMLButtonElement} */ (document.getElementById("toggle-key"));
const verifyKeyBtn = /** @type {HTMLButtonElement} */ (document.getElementById("verify-key"));
const clearKeyBtn = /** @type {HTMLButtonElement} */ (document.getElementById("clear-key"));
const engineLocalEl = /** @type {HTMLInputElement} */ (document.getElementById("engine-local"));
const engineModelEl = /** @type {HTMLInputElement} */ (document.getElementById("engine-model"));
const statusEl = /** @type {HTMLElement} */ (document.getElementById("status"));
const saveBtn = /** @type {HTMLButtonElement} */ (document.getElementById("save"));

/** @type {import('../lib/storage.js').RtSettings | null} */
let current = null;

/** Typed-but-unsaved keys, keyed by provider, so switching does not drop them. */
/** @type {Record<string, string>} */
const typedDrafts = {};

/** True after the user edits the key field. A blank field alone is not a clear. */
let keyFieldEdited = false;
/** Edited state per provider, so switching away and back does not forget a clear. */
/** @type {Record<string, boolean>} */
const keyEditedFor = {};

/**
 * @returns {'local' | 'model'}
 */
function selectedEngine() {
  return engineModelEl.checked ? "model" : "local";
}

function syncEngineControls() {
  const local = selectedEngine() === "local";
  const ids = [
    "provider",
    "api-key",
    "toggle-key",
    "verify-key",
    "model",
    "refresh-models",
    "model-override",
    "reasoning",
    "use-sample-recipe",
  ];
  for (const id of ids) {
    const node = document.getElementById(id);
    if (!(node instanceof HTMLInputElement || node instanceof HTMLSelectElement || node instanceof HTMLButtonElement)) {
      continue;
    }
    if (local) node.disabled = true;
    else if (id !== "model" && id !== "refresh-models") node.disabled = false;
  }
  if (!local) refreshBtn.disabled = !keyForRequest();
  clearKeyBtn.disabled = !current?.apiKey;
}

/**
 * @param {string} message
 * @param {'ok' | 'error' | 'info'} kind
 */
function setStatus(message, kind) {
  statusEl.hidden = !message;
  statusEl.textContent = message;
  statusEl.dataset.kind = kind;
}

function fillProviders() {
  providerEl.replaceChildren();
  for (const provider of listEnabledProviders()) {
    const opt = document.createElement("option");
    opt.value = provider.id;
    opt.textContent = provider.displayName;
    providerEl.appendChild(opt);
  }
}

/**
 * @param {string} providerId
 */
function showProviderHelp(providerId) {
  const grok = providerId === "xai";
  geminiHelpEl.hidden = grok;
  xaiHelpEl.hidden = !grok;
}

/**
 * @param {{ id: string, displayName?: string }[]} models
 * @param {string} selectedId
 * @param {{ enabled: boolean }} opts
 */
function fillModels(models, selectedId, opts) {
  modelEl.replaceChildren();
  const enabled = Boolean(opts.enabled);
  modelEl.disabled = !enabled;

  if (!enabled) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = t("optionsModelNeedsKey");
    modelEl.appendChild(opt);
    return;
  }

  for (const model of models) {
    const opt = document.createElement("option");
    opt.value = model.id;
    opt.textContent = model.displayName || model.id;
    modelEl.appendChild(opt);
  }
  if (selectedId && [...modelEl.options].some((o) => o.value === selectedId)) {
    modelEl.value = selectedId;
  } else if (modelEl.options.length > 0) {
    modelEl.selectedIndex = 0;
  }
}

/**
 * @param {import('../lib/storage.js').RtSettings} settings
 */
function updateKeyHint(settings) {
  const verified = hasVerifiedModels(settings);
  keyBadgeEl.hidden = false;
  if (verified) {
    keyBadgeEl.className = "badge verified";
    keyBadgeEl.textContent = t("optionsKeyVerified");
  } else {
    keyBadgeEl.className = "badge unverified";
    keyBadgeEl.textContent = t("optionsKeyNotVerified");
  }
  verifyKeyBtn.textContent = settings.apiKey
    ? t("optionsReplaceKey")
    : t("optionsVerifyKey");
  if (settings.apiKey) {
    apiKeyHintEl.hidden = false;
    apiKeyHintEl.textContent = t("optionsApiKeySavedHint", apiKeyLast4(settings.apiKey));
  } else {
    apiKeyHintEl.hidden = false;
    apiKeyHintEl.textContent = t("optionsApiKeyMissingHint");
  }
}

/**
 * @param {import('../lib/storage.js').RtSettings} settings
 * @param {boolean} verified
 */
function updateModelsMeta(settings, verified) {
  if (!verified) {
    modelsMetaEl.textContent = t("optionsModelsNeedKeyHint");
    return;
  }
  if (settings.modelsFetchedAt) {
    const when = new Date(settings.modelsFetchedAt).toLocaleString();
    modelsMetaEl.textContent = t("optionsModelsFetchedHint", when);
    return;
  }
  modelsMetaEl.textContent = "";
}

/**
 * @param {import('../lib/storage.js').RtSettings} settings
 */
function paintForm(settings) {
  current = settings;
  providerEl.value = settings.providerId;
  showProviderHelp(settings.providerId);
  apiKeyEl.value = "";
  modelOverrideEl.value = settings.modelOverride || "";
  reasoningEl.value = settings.reasoning || "default";
  updateKeyHint(settings);
  const verified = hasVerifiedModels(settings);
  fillModels(settings.cachedModels, settings.modelId, { enabled: verified });
  updateModelsMeta(settings, verified);
  // Refresh is allowed when a key is available (saved or typed).
  refreshBtn.disabled = !keyForRequest();
  const capped = typeof settings.textCap === "number" && settings.textCap > 0;
  textCapEnabledEl.checked = capped;
  textCapEl.disabled = !capped;
  if (capped) textCapEl.value = String(settings.textCap);
  useSampleRecipeEl.checked = Boolean(settings.useSampleRecipe);
  showToolsInStepsEl.checked = Boolean(settings.showToolsInSteps);
  engineLocalEl.checked = settings.engine !== "model";
  engineModelEl.checked = settings.engine === "model";
  keyFieldEdited = false;
  syncEngineControls();
}

/**
 * The blank field means a stored key again. Drop a pending clear for this provider.
 * @param {string} providerId
 */
function forgetKeyEdit(providerId) {
  delete keyEditedFor[providerId];
  delete typedDrafts[providerId];
  if ((current?.providerId || providerEl.value) === providerId) keyFieldEdited = false;
}

/**
 * @returns {string}
 */
function keyForRequest() {
  const typed = apiKeyEl.value.trim();
  if (typed) return typed;
  return current?.apiKey || "";
}

/**
 * @param {string} apiKey
 * @param {string} providerId
 */
async function fetchModelsForKey(apiKey, providerId) {
  const provider = getProvider(providerId);
  if (!provider || !provider.enabled) {
    return { ok: false, error: "provider_unavailable" };
  }
  return provider.listModels(apiKey);
}

/**
 * Apply a successful listModels result to settings + UI.
 * Persists when a saved key is in play (not a newly typed unsaved key alone).
 * @param {{ id: string, displayName?: string }[]} models
 * @param {{ persist: boolean }} opts
 */
async function applyModelList(models, opts) {
  const base = {
    ...(current || (await getSettings())),
    modelId: modelEl.value || current?.modelId || "",
    modelOverride: modelOverrideEl.value.trim(),
    reasoning: reasoningEl.value,
  };
  const next = mergeListedModels(base, models);
  if (opts.persist) {
    await saveSettings(next);
    current = await getSettings();
    paintForm(current);
  } else {
    current = { ...next, apiKey: base.apiKey || "" };
    fillModels(next.cachedModels, next.modelId, { enabled: next.cachedModels.length > 0 });
    updateModelsMeta(next, next.cachedModels.length > 0);
  }
  return next;
}

apiKeyEl.addEventListener("input", () => {
  const providerId = current?.providerId || providerEl.value;
  keyFieldEdited = true;
  keyEditedFor[providerId] = true;
  typedDrafts[providerId] = apiKeyEl.value;
  refreshBtn.disabled = !keyForRequest();
});

engineLocalEl.addEventListener("change", syncEngineControls);
engineModelEl.addEventListener("change", syncEngineControls);

clearKeyBtn.addEventListener("click", async () => {
  const existing = current || (await getSettings());
  const providerId = providerEl.value;
  clearKeyBtn.disabled = true;
  try {
    const cleared = clearProviderKey(existing, providerId);
    const saved = await saveSettings({
      ...cleared,
      engine: selectedEngine(),
      textCap: textCapEnabledEl.checked
        ? Math.max(1000, Number(textCapEl.value) || 30000)
        : null,
      useSampleRecipe: useSampleRecipeEl.checked,
      showToolsInSteps: showToolsInStepsEl.checked,
      providerNoticeAccepted: existing.providerNoticeAccepted,
    });
    delete typedDrafts[providerId];
    delete keyEditedFor[providerId];
    paintForm(saved);
    setStatus(t("optionsKeyCleared"), "ok");
  } finally {
    clearKeyBtn.disabled = !current?.apiKey;
  }
});

providerEl.addEventListener("change", () => {
  if (!current) return;
  typedDrafts[current.providerId] = apiKeyEl.value;
  const snap = {
    ...current,
    modelId: modelEl.value || current.modelId,
    modelOverride: modelOverrideEl.value.trim(),
    reasoning: reasoningEl.value,
    textCap: textCapEnabledEl.checked
      ? Math.max(1000, Number(textCapEl.value) || 30000)
      : null,
    useSampleRecipe: useSampleRecipeEl.checked,
    showToolsInSteps: showToolsInStepsEl.checked,
    engine: selectedEngine(),
  };
  const next = activateProvider(snap, providerEl.value);
  paintForm(next);
  if (Object.prototype.hasOwnProperty.call(typedDrafts, next.providerId)) {
    apiKeyEl.value = typedDrafts[next.providerId];
  }
  keyFieldEdited = Boolean(keyEditedFor[next.providerId]);
  refreshBtn.disabled = !keyForRequest();
  setStatus("", "info");
});

toggleKeyBtn.addEventListener("click", () => {
  const showing = apiKeyEl.type === "text";
  apiKeyEl.type = showing ? "password" : "text";
  toggleKeyBtn.setAttribute(
    "aria-label",
    showing ? "Show API key" : "Hide API key",
  );
});

verifyKeyBtn.addEventListener("click", async () => {
  const key = keyForRequest();
  if (!key) {
    setStatus(t("optionsErrorMissingKey"), "error");
    return;
  }
  verifyKeyBtn.disabled = true;
  setStatus(t("optionsStatusRefreshing"), "info");
  const requestedProviderId = providerEl.value;
  try {
    const provider = getProvider(requestedProviderId);
    if (!provider || !provider.enabled) {
      setStatus(t("optionsErrorProvider"), "error");
      return;
    }
    const validated = await provider.validateKey(key);
    if (!validated.ok) {
      fillModels([], "", { enabled: false });
      modelsMetaEl.textContent = t("optionsModelsNeedKeyHint");
      setStatus(
        t("optionsErrorKeyInvalid", String(validated.error || "unknown_error")),
        "error",
      );
      return;
    }
    if (!shouldApplyFetchedModels(requestedProviderId, providerEl.value)) return;
    const base = current || (await getSettings());
    const next = mergeListedModels(
      {
        ...base,
        providerId: requestedProviderId,
        apiKey: key,
        modelOverride: modelOverrideEl.value.trim(),
        reasoning: reasoningEl.value,
      },
      validated.models || [],
    );
    await saveSettings(next);
    current = await getSettings();
    forgetKeyEdit(current.providerId);
    paintForm(current);
    apiKeyEl.value = "";
    setStatus(t("optionsStatusModelsOk"), "ok");
  } finally {
    verifyKeyBtn.disabled = false;
    refreshBtn.disabled = !keyForRequest();
  }
});

refreshBtn.addEventListener("click", async () => {
  const key = keyForRequest();
  if (!key) {
    setStatus(t("optionsErrorMissingKey"), "error");
    return;
  }
  refreshBtn.disabled = true;
  setStatus(t("optionsStatusRefreshing"), "info");
  const requestedProviderId = providerEl.value;
  try {
    const result = await fetchModelsForKey(key, requestedProviderId);
    if (!result.ok) {
      const cached = current || (await getSettings());
      if (!shouldBlankModelsOnListFailure(cached)) {
        fillModels(cached.cachedModels, cached.modelId, { enabled: true });
        updateModelsMeta(cached, true);
      }
      setStatus(t("optionsErrorModels", result.error), "error");
      return;
    }
    if (!shouldApplyFetchedModels(requestedProviderId, providerEl.value)) return;
    const persist = !apiKeyEl.value.trim() && Boolean(current?.apiKey);
    await applyModelList(result.models, { persist });
    setStatus(t("optionsStatusModelsOk"), "ok");
  } finally {
    refreshBtn.disabled = !keyForRequest();
  }
});

textCapEnabledEl.addEventListener("change", () => {
  textCapEl.disabled = !textCapEnabledEl.checked;
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  saveBtn.disabled = true;
  setStatus(t("optionsStatusSaving"), "info");

  try {
    const existing = current || (await getSettings());
    const typedKey = apiKeyEl.value.trim();
    const providerId = providerEl.value;
    const provider = getProvider(providerId);

    if (!provider || !provider.enabled) {
      setStatus(t("optionsErrorProvider"), "error");
      return;
    }

    /** @type {import('../lib/storage.js').RtSettings} */
    let next = {
      ...existing,
      providerId,
      modelId: modelEl.value || existing.modelId,
      modelOverride: modelOverrideEl.value.trim(),
      reasoning: reasoningEl.value,
      textCap: textCapEnabledEl.checked
        ? Math.max(1000, Number(textCapEl.value) || 30000)
        : null,
      useSampleRecipe: useSampleRecipeEl.checked,
      showToolsInSteps: showToolsInStepsEl.checked,
      engine: selectedEngine(),
      providerNoticeAccepted: existing.providerNoticeAccepted,
    };

    const keyDecision = resolveSavedApiKey({
      typedKey,
      fieldEdited: keyFieldEdited,
      existingKey: existing.apiKey,
    });

    if (keyDecision.action === "replace") {
      const validated = await provider.validateKey(typedKey);
      if (!validated.ok) {
        const detail = String(validated.error || "unknown_error").replace(/[.]+$/, "");
        setStatus(t("optionsErrorKeyInvalid", detail), "error");
        fillModels([], "", { enabled: false });
        modelsMetaEl.textContent = t("optionsModelsNeedKeyHint");
        // Keep previous key and settings untouched; re-sync controls (e.g. sample).
        forgetKeyEdit(providerId);
        paintForm(existing);
        return;
      }
      next = mergeListedModels(
        { ...next, apiKey: typedKey },
        validated.models || [],
      );
    } else if (keyDecision.action === "clear") {
      next = clearProviderKey(next, providerId);
    } else if (existing.apiKey && !hasVerifiedModels(next) && !next.useSampleRecipe) {
      // Saved key but no verified model list yet — try to re-list.
      // (Sample-off with no key falls through and persists — do not trap the toggle.)
      const listed = await provider.listModels(existing.apiKey);
      if (!listed.ok) {
        // Do not blank a cached picker. Still persist prefs (sample-off) so a
        // live-list blip cannot restore the sample checkbox via paintForm(existing).
        if (!shouldBlankModelsOnListFailure(existing)) {
          fillModels(existing.cachedModels, next.modelId || existing.modelId, {
            enabled: true,
          });
          updateModelsMeta(existing, true);
        }
        if (shouldPersistPrefsDespiteModelListFailure()) {
          await saveSettings(next);
          const saved = await getSettings();
          paintForm(saved);
          setStatus(t("optionsErrorModels", listed.error), "error");
          return;
        }
        setStatus(t("optionsErrorModels", listed.error), "error");
        paintForm(existing);
        return;
      }
      next = mergeListedModels(next, listed.models);
    } else if (
      next.cachedModels.length > 0 &&
      next.modelId &&
      !next.cachedModels.some((m) => m.id === next.modelId)
    ) {
      next.modelId = preferProviderModelId(next.providerId, next.cachedModels);
    }

    await saveSettings(next);
    const saved = await getSettings();
    delete typedDrafts[providerId];
    delete keyEditedFor[providerId];
    paintForm(saved);
    const effective = resolveModelId(saved);
    // Sample-off with no key is a valid save; live tabulate still needs a key.
    if (!saved.apiKey && !saved.useSampleRecipe) {
      setStatus(t("optionsStatusSavedSampleOffNoKey"), "ok");
    } else {
      setStatus(
        effective
          ? t("optionsStatusSaved", effective)
          : t("optionsStatusSavedNoModel"),
        "ok",
      );
    }
  } finally {
    saveBtn.disabled = false;
  }
});

/**
 * Boot: paint cached settings, then auto-relist whenever a saved key exists
 * so upgraded installs never keep an empty/stale picker.
 */
async function boot() {
  fillProviders();
  try {
    let settings = await getSettings();
    paintForm(settings);

    if (!settings.apiKey) return;

    refreshBtn.disabled = true;
    setStatus(t("optionsStatusRefreshing"), "info");
    const requestedProviderId = settings.providerId;
    const result = await fetchModelsForKey(settings.apiKey, requestedProviderId);
    if (!result.ok) {
      if (!shouldBlankModelsOnListFailure(settings)) {
        fillModels(settings.cachedModels, settings.modelId, { enabled: true });
        updateModelsMeta(settings, true);
      }
      setStatus(t("optionsErrorModels", result.error), "error");
      return;
    }
    if (!shouldApplyFetchedModels(requestedProviderId, providerEl.value)) return;
    await applyModelList(result.models, { persist: true });
    setStatus(t("optionsStatusModelsOk"), "ok");
  } catch {
    setStatus(t("optionsErrorLoad"), "error");
  } finally {
    refreshBtn.disabled = !keyForRequest();
  }
}

void boot();
