/**
 * Saved recipe library in chrome.storage.local.
 */

export const SAVED_RECIPES_KEY = "rtSavedRecipes";

/** Soft warn when estimated local storage use exceeds this fraction of quota. */
export const QUOTA_WARN_RATIO = 0.8;

/** chrome.storage.local QUOTA_BYTES (10 MiB). */
export const LOCAL_QUOTA_BYTES = 10 * 1024 * 1024;

/**
 * @typedef {import('../llm/schema.js').RecipePayload} RecipePayload
 *
 * @typedef {{
 *   id: string,
 *   name: string,
 *   sourceUrl: string,
 *   savedAt: number,
 *   needsReview?: boolean,
 *   isUserEdited?: boolean,
 *   editedFromId?: string,
 *   payload: RecipePayload,
 * }} SavedRecipe
 */

/**
 * @returns {string}
 */
export function createRecipeId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `rt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * @param {unknown} raw
 * @returns {SavedRecipe | null}
 */
export function normalizeSavedRecipe(raw) {
  if (!raw || typeof raw !== "object") return null;
  const src = /** @type {Record<string, unknown>} */ (raw);
  if (typeof src.id !== "string" || !src.id.trim()) return null;
  if (typeof src.name !== "string" || !src.name.trim()) return null;
  if (typeof src.savedAt !== "number" || !Number.isFinite(src.savedAt)) return null;
  if (!src.payload || typeof src.payload !== "object") return null;
  return {
    id: src.id.trim(),
    name: src.name.trim(),
    sourceUrl: typeof src.sourceUrl === "string" ? src.sourceUrl : "",
    savedAt: src.savedAt,
    needsReview: Boolean(src.needsReview),
    isUserEdited: Boolean(src.isUserEdited),
    editedFromId: typeof src.editedFromId === "string" ? src.editedFromId : "",
    payload: /** @type {RecipePayload} */ (src.payload),
  };
}

/**
 * @param {unknown} raw
 * @returns {SavedRecipe[]}
 */
export function normalizeSavedRecipeList(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {SavedRecipe[]} */
  const out = [];
  for (const item of raw) {
    const recipe = normalizeSavedRecipe(item);
    if (recipe) out.push(recipe);
  }
  out.sort((a, b) => b.savedAt - a.savedAt);
  return out;
}

/**
 * @param {typeof chrome.storage} [storageHost]
 * @returns {Promise<SavedRecipe[]>}
 */
export async function listSavedRecipes(storageHost = chrome.storage) {
  const result = await storageHost.local.get(SAVED_RECIPES_KEY);
  return normalizeSavedRecipeList(result[SAVED_RECIPES_KEY]);
}

/**
 * @param {string} id
 * @param {typeof chrome.storage} [storageHost]
 * @returns {Promise<SavedRecipe | null>}
 */
export async function getSavedRecipe(id, storageHost = chrome.storage) {
  if (typeof id !== "string" || !id) return null;
  const list = await listSavedRecipes(storageHost);
  return list.find((r) => r.id === id) || null;
}

/**
 * @param {{
 *   name: string,
 *   sourceUrl?: string,
 *   payload: RecipePayload,
 *   id?: string,
 *   savedAt?: number,
 *   needsReview?: boolean,
 *   isUserEdited?: boolean,
 *   editedFromId?: string,
 * }} input
 * @param {typeof chrome.storage} [storageHost]
 * @returns {Promise<SavedRecipe>}
 */
export async function saveRecipe(input, storageHost = chrome.storage) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) throw new Error("missing_name");
  if (!input.payload || typeof input.payload !== "object") {
    throw new Error("missing_payload");
  }

  const recipe = {
    id: typeof input.id === "string" && input.id ? input.id : createRecipeId(),
    name,
    sourceUrl: typeof input.sourceUrl === "string" ? input.sourceUrl : "",
    savedAt:
      typeof input.savedAt === "number" && Number.isFinite(input.savedAt)
        ? input.savedAt
        : Date.now(),
    needsReview: Boolean(input.needsReview),
    isUserEdited: Boolean(input.isUserEdited),
    editedFromId: typeof input.editedFromId === "string" ? input.editedFromId : "",
    payload: input.payload,
  };

  const list = await listSavedRecipes(storageHost);
  const next = [recipe, ...list.filter((r) => r.id !== recipe.id)];
  await storageHost.local.set({ [SAVED_RECIPES_KEY]: next });
  return recipe;
}

/**
 * Save a recipe, replacing an earlier save of the same source URL.
 * @param {Parameters<typeof saveRecipe>[0]} input
 * @param {typeof chrome.storage} [storageHost]
 */
export async function saveOrReplaceRecipeByUrl(input, storageHost = chrome.storage) {
  const sourceUrl = typeof input.sourceUrl === "string" ? input.sourceUrl.trim() : "";
  const list = await listSavedRecipes(storageHost);
  const existing = sourceUrl
    ? list.find((recipe) => recipe.sourceUrl === sourceUrl && !recipe.isUserEdited)
    : null;
  return saveRecipe(
    {
      ...input,
      sourceUrl,
      id: existing?.id || input.id,
    },
    storageHost,
  );
}

/**
 * @param {string} id
 * @param {typeof chrome.storage} [storageHost]
 * @returns {Promise<boolean>} true if something was removed
 */
export async function deleteSavedRecipe(id, storageHost = chrome.storage) {
  if (typeof id !== "string" || !id) return false;
  const list = await listSavedRecipes(storageHost);
  const next = list.filter((r) => r.id !== id);
  if (next.length === list.length) return false;
  await storageHost.local.set({ [SAVED_RECIPES_KEY]: next });
  return true;
}

/**
 * Rough byte size of a JSON value.
 * @param {unknown} value
 * @returns {number}
 */
export function estimateJsonBytes(value) {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return 0;
  }
}

/**
 * @param {typeof chrome.storage} [storageHost]
 * @returns {Promise<{ bytesInUse: number, quotaBytes: number, ratio: number, warn: boolean }>}
 */
export async function getSavedRecipesQuota(storageHost = chrome.storage) {
  const local = storageHost.local;
  let bytesInUse = 0;
  if (typeof local.getBytesInUse === "function") {
    try {
      bytesInUse = await local.getBytesInUse(null);
    } catch {
      bytesInUse = 0;
    }
  }
  if (!bytesInUse) {
    const all = await local.get(null);
    bytesInUse = estimateJsonBytes(all);
  }
  const quotaBytes =
    typeof local.QUOTA_BYTES === "number" && local.QUOTA_BYTES > 0
      ? local.QUOTA_BYTES
      : LOCAL_QUOTA_BYTES;
  const ratio = quotaBytes > 0 ? bytesInUse / quotaBytes : 0;
  return {
    bytesInUse,
    quotaBytes,
    ratio,
    warn: ratio >= QUOTA_WARN_RATIO,
  };
}
