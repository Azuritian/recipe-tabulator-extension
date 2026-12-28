/**
 * Built-in sample recipe provider — no network.
 * Ships in production so users can tell extension bugs apart from LLM issues.
 */

import { SAMPLE_RECIPE_PAYLOAD } from "../fixtures/sample-recipe.js";

/**
 * @returns {object}
 */
export function getMockRecipePayload() {
  return structuredClone(SAMPLE_RECIPE_PAYLOAD);
}

/**
 * Sample-mode recipe. The exported fixture stays without ingredientRowIds so
 * legacy layout snapshots still match; this copy adds them, and writes the
 * cut on the bread row in past tense.
 * @returns {object}
 */
export function getSampleRecipePayload() {
  const payload = getMockRecipePayload();
  const bread = payload.table.rows.find((row) => row.id === "ing_bread");
  if (bread) bread.label = "bread, sliced";
  const breadNode = payload.graph.nodes.find((node) => node.id === "ing_bread");
  if (breadNode) breadNode.label = "bread, sliced";
  const rowsByStep = {
    step_1: ["ing_oil"],
    step_2: ["ing_oil", "ing_eggs"],
    step_3: ["ing_oil", "ing_eggs", "ing_bread"],
  };
  for (const column of payload.table.columns) {
    column.ingredientRowIds = rowsByStep[column.id] ?? [];
  }
  return payload;
}

/**
 * @param {string} _apiKey
 */
async function validateKey(_apiKey) {
  return { ok: true, models: [] };
}

/**
 * @param {string} _apiKey
 */
async function listModels(_apiKey) {
  return { ok: true, models: [] };
}

/**
 * Always return the built-in sample as-is (title + sourceUrl).
 * Do not copy the host-page candidate title — that made sample mode show
 * "Example Domain" while the table was still Skillet Eggs.
 * @param {{
 *   apiKey?: string,
 *   model?: string,
 *   systemPrompt?: string,
 *   userPayload?: object,
 * }} [_args]
 */
export async function generateStructuredRecipe(_args = {}) {
  const payload = getSampleRecipePayload();
  await Promise.resolve();
  return { ok: true, data: payload };
}

/** @type {import('../types.js').LlmProvider} */
export const mockProvider = {
  id: "sample",
  displayName: "Built-in sample recipe",
  enabled: true,
  validateKey,
  listModels,
  generateStructuredRecipe,
};
