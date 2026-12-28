/**
 * Options save policy helpers (no DOM).
 */

/**
 * Whether a failed listModels / refresh should wipe the model picker.
 * Never blank a verified cached list on a transient network/API failure.
 *
 * @param {{
 *   apiKey?: string,
 *   cachedModels?: { id: string }[],
 * } | null | undefined} settings
 * @returns {boolean}
 */
export function shouldBlankModelsOnListFailure(settings) {
  if (!settings || typeof settings !== "object") return true;
  const hasKey = Boolean(settings.apiKey);
  const cached = Array.isArray(settings.cachedModels) ? settings.cachedModels : [];
  const verified = hasKey && cached.length > 0;
  return !verified;
}

/**
 * When listModels fails during Save (saved key, no verified models yet),
 * still persist prefs including sample-off so a live-list blip cannot trap
 * the toggle via paintForm(existing).
 *
 * @returns {boolean}
 */
export function shouldPersistPrefsDespiteModelListFailure() {
  return true;
}

/**
 * A listModels response belongs to the provider selected when the fetch started.
 * @param {string} requestedProviderId
 * @param {string} activeProviderId
 * @returns {boolean}
 */
export function shouldApplyFetchedModels(requestedProviderId, activeProviderId) {
  return (
    typeof requestedProviderId === "string" &&
    requestedProviderId.length > 0 &&
    requestedProviderId === activeProviderId
  );
}

/**
 * Whether settings may be persisted without typing/saving an API key.
 * Sample-off with no key is allowed so the toggle is not trapped until a
 * disposable extension reset; live tabulate still surfaces missing_key.
 *
 * @param {{
 *   hasTypedKey: boolean,
 *   hasExistingKey: boolean,
 *   useSampleRecipe: boolean,
 * }} args
 * @returns {boolean}
 */
export function canPersistSettingsWithoutKey(args) {
  if (args.hasTypedKey) return true;
  if (args.hasExistingKey) return true;
  // Prefer sample mode when no key; also allow turning sample off / other prefs.
  return true;
}

/**
 * True when the only blocker for a no-key save used to be "sample off".
 * Kept for regression tests documenting the former trap.
 *
 * @param {{
 *   hasTypedKey: boolean,
 *   hasExistingKey: boolean,
 *   useSampleRecipe: boolean,
 * }} args
 * @returns {boolean}
 */
/**
 * An empty key field keeps the saved key until the user edits that field.
 * The field is painted blank so a saved key is not shown. Editing it down
 * to empty, or Clear, removes the key.
 * @param {{ typedKey?: string, fieldEdited?: boolean, existingKey?: string }} args
 * @returns {{ action: 'replace' | 'clear' | 'keep', apiKey: string }}
 */
export function resolveSavedApiKey(args) {
  const typed = String(args.typedKey || "").trim();
  if (typed) return { action: "replace", apiKey: typed };
  if (args.fieldEdited) return { action: "clear", apiKey: "" };
  return { action: "keep", apiKey: String(args.existingKey || "") };
}

export function isSampleOffWithoutKey(args) {
  return !args.hasTypedKey && !args.hasExistingKey && !args.useSampleRecipe;
}
