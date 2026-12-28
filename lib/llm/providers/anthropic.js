/** Anthropic adapter stub — not enabled. */

async function notImplemented() {
  return { ok: false, error: "not_implemented" };
}

/** @type {import('../types.js').LlmProvider} */
export const anthropicProvider = {
  id: "anthropic",
  displayName: "Anthropic",
  enabled: false,
  validateKey: notImplemented,
  listModels: notImplemented,
  generateStructuredRecipe: notImplemented,
};
