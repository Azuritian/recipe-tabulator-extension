import { anthropicProvider } from "./providers/anthropic.js";
import { geminiProvider } from "./providers/gemini.js";
import { mockProvider } from "./providers/mock.js";
import { openaiProvider } from "./providers/openai.js";
import { xaiProvider } from "./providers/xai.js";

/** @type {import('./types.js').LlmProvider[]} */
const PROVIDERS = [
  geminiProvider,
  xaiProvider,
  openaiProvider,
  anthropicProvider,
];

export { mockProvider };

/**
 * @returns {import('./types.js').LlmProvider[]}
 */
export function listProviders() {
  return [...PROVIDERS];
}

/**
 * Providers the settings UI offers. Disabled stubs stay registered so they
 * can be turned on later, but they are not shown as choices.
 * @returns {import('./types.js').LlmProvider[]}
 */
export function listEnabledProviders() {
  return PROVIDERS.filter((provider) => provider.enabled);
}

/**
 * @param {string} id
 * @returns {import('./types.js').LlmProvider | null}
 */
export function getProvider(id) {
  return PROVIDERS.find((p) => p.id === id) || null;
}

/**
 * Effective model id. A non-empty free-text override wins over the dropdown.
 * @param {{ modelId?: string, modelOverride?: string }} settings
 * @returns {string}
 */
export function resolveModelId(settings) {
  const override =
    settings && typeof settings.modelOverride === "string"
      ? settings.modelOverride.trim()
      : "";
  if (override) return override;
  return settings && typeof settings.modelId === "string"
    ? settings.modelId.trim()
    : "";
}
