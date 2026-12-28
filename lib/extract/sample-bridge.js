/**
 * Bridge empty extracts into sample-mode tabulation.
 * Live mode never invents candidates; sample mode injects one selected
 * candidate so the normal auto-tabulate → tabulateCandidate path runs.
 */

import { SAMPLE_RECIPE_PAYLOAD } from "../llm/fixtures/sample-recipe.js";

export const SAMPLE_BRIDGE_CANDIDATE_ID = "sample-bridge";

/**
 * Minimal candidate whose content is ignored by the sample provider.
 * Title/preview match the built-in sample for picker chrome before tabulate.
 * @returns {import('./index.js').RecipeCandidate}
 */
export function buildSampleBridgeCandidate() {
  const title =
    typeof SAMPLE_RECIPE_PAYLOAD.recipe?.title === "string"
      ? SAMPLE_RECIPE_PAYLOAD.recipe.title
      : "Sample recipe";
  const notes =
    typeof SAMPLE_RECIPE_PAYLOAD.recipe?.notes === "string"
      ? SAMPLE_RECIPE_PAYLOAD.recipe.notes
      : "";
  return {
    id: SAMPLE_BRIDGE_CANDIDATE_ID,
    method: /** @type {const} */ ("visible-text"),
    title,
    preview: notes,
    payload: notes || title,
  };
}

/**
 * Resolve post-extract candidates for the session.
 * Sample mode + zero real candidates → one selected sample bridge.
 * Live empty stays empty. Real candidates are unchanged.
 *
 * @param {{
 *   candidates?: import('./index.js').RecipeCandidate[] | null,
 *   useSampleRecipe?: boolean,
 * }} args
 * @returns {{
 *   status: 'candidates' | 'empty',
 *   candidates: import('./index.js').RecipeCandidate[],
 *   selectedId: string | null,
 *   bridgedSample: boolean,
 * }}
 */
export function resolveExtractCandidates(args) {
  const list = Array.isArray(args.candidates) ? [...args.candidates] : [];
  if (list.length > 0) {
    return {
      status: "candidates",
      candidates: list,
      selectedId: list.length === 1 ? list[0].id : null,
      bridgedSample: false,
    };
  }
  if (args.useSampleRecipe) {
    const sample = buildSampleBridgeCandidate();
    return {
      status: "candidates",
      candidates: [sample],
      selectedId: sample.id,
      bridgedSample: true,
    };
  }
  return {
    status: "empty",
    candidates: [],
    selectedId: null,
    bridgedSample: false,
  };
}
