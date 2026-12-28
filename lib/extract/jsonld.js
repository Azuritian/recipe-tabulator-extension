/**
 * Find schema.org Recipe objects in parsed JSON-LD values.
 */

import { decodeHtmlEntities } from "./visible-text.js";

/**
 * @param {unknown} typeValue
 * @returns {boolean}
 */
export function isRecipeType(typeValue) {
  if (typeValue == null) return false;
  const types = Array.isArray(typeValue) ? typeValue : [typeValue];
  return types.some((entry) => {
    if (typeof entry !== "string") return false;
    const normalized = entry.trim();
    return (
      normalized === "Recipe" ||
      normalized.endsWith("/Recipe") ||
      normalized.endsWith(":Recipe")
    );
  });
}

/**
 * Depth-first collect Recipe nodes (does not descend into nested Recipe bodies twice
 * via a visited set on object identity).
 * @param {unknown} node
 * @param {object[]} out
 * @param {WeakSet<object>} [seen]
 */
function walk(node, out, seen = new WeakSet()) {
  if (node == null) return;

  if (Array.isArray(node)) {
    for (const item of node) walk(item, out, seen);
    return;
  }

  if (typeof node !== "object") return;
  if (seen.has(node)) return;
  seen.add(node);

  const obj = /** @type {Record<string, unknown>} */ (node);

  if (isRecipeType(obj["@type"])) {
    out.push(obj);
  }

  if (obj["@graph"] != null) {
    walk(obj["@graph"], out, seen);
  }

  for (const [key, value] of Object.entries(obj)) {
    if (key === "@graph" || key === "@type" || key === "@context") continue;
    if (value && typeof value === "object") walk(value, out, seen);
  }
}

/**
 * @param {unknown} parsed
 * @returns {object[]}
 */
/**
 * JSON-LD strings often keep literal character references (`&#39;`).
 * @param {unknown} node
 * @param {WeakSet<object>} [seen]
 * @returns {unknown}
 */
function decodeScrapedStrings(node, seen = new WeakSet()) {
  if (typeof node === "string") return decodeHtmlEntities(node);
  if (!node || typeof node !== "object") return node;
  if (seen.has(node)) return node;
  seen.add(node);
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      node[i] = decodeScrapedStrings(node[i], seen);
    }
    return node;
  }
  const obj = /** @type {Record<string, unknown>} */ (node);
  for (const key of Object.keys(obj)) {
    obj[key] = decodeScrapedStrings(obj[key], seen);
  }
  return obj;
}

export function findRecipesInJsonLd(parsed) {
  /** @type {object[]} */
  const recipes = [];
  walk(parsed, recipes);
  for (const recipe of recipes) decodeScrapedStrings(recipe);
  return recipes;
}

/**
 * Parse one raw JSON-LD script body; returns recipes found (empty on parse failure).
 * @param {string} rawText
 * @returns {object[]}
 */
export function findRecipesInJsonLdText(rawText) {
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return findRecipesInJsonLd(parsed);
  } catch {
    return [];
  }
}

/**
 * @param {string[]} jsonLdTexts
 * @returns {object[]}
 */
export function findRecipesInJsonLdTexts(jsonLdTexts) {
  /** @type {object[]} */
  const all = [];
  for (const raw of jsonLdTexts || []) {
    all.push(...findRecipesInJsonLdText(raw));
  }
  return all;
}

/**
 * Human title for a Recipe node.
 * @param {object} recipe
 * @param {string} [fallback]
 * @returns {string}
 */
export function recipeTitle(recipe, fallback = "Untitled recipe") {
  if (!recipe || typeof recipe !== "object") return fallback;
  const node = /** @type {Record<string, unknown>} */ (recipe);
  for (const key of ["name", "headline", "title"]) {
    const value = node[key];
    if (typeof value === "string" && value.trim()) return decodeHtmlEntities(value).trim();
    if (Array.isArray(value) && typeof value[0] === "string" && value[0].trim()) {
      return decodeHtmlEntities(value[0]).trim();
    }
  }
  return fallback;
}

/**
 * Short preview string for picker UI.
 * @param {object} recipe
 * @param {number} [maxLen]
 * @returns {string}
 */
export function recipePreview(recipe, maxLen = 180) {
  if (!recipe || typeof recipe !== "object") return "";
  const node = /** @type {Record<string, unknown>} */ (recipe);

  if (typeof node.description === "string" && node.description.trim()) {
    return truncate(decodeHtmlEntities(node.description).trim(), maxLen);
  }

  const ingredients = node.recipeIngredient;
  if (Array.isArray(ingredients) && ingredients.length > 0) {
    const line = ingredients
      .filter((x) => typeof x === "string")
      .map((x) => decodeHtmlEntities(x))
      .slice(0, 6)
      .join("; ");
    if (line) return truncate(line, maxLen);
  }

  return truncate(recipeTitle(recipe, ""), maxLen);
}

/**
 * @param {string} text
 * @param {number} maxLen
 */
function truncate(text, maxLen) {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}
