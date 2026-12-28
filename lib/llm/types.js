/**
 * Shared JSDoc shapes for LLM providers (no runtime exports required).
 *
 * @typedef {{ id: string, displayName?: string }} LlmModelInfo
 *
 * @typedef {{
 *   ok: true,
 *   models?: LlmModelInfo[],
 * }} LlmValidateOk
 *
 * @typedef {{ ok: false, error: string }} LlmFail
 *
 * @typedef {{
 *   kind: string,
 *   attempt?: number,
 *   maxAttempts?: number,
 *   message?: string,
 * }} LlmStatusEvent
 *
 * @typedef {{
 *   id: string,
 *   displayName: string,
 *   enabled: boolean,
 *   validateKey: (apiKey: string, opts?: { fetchImpl?: typeof fetch }) => Promise<LlmValidateOk | LlmFail>,
 *   listModels: (apiKey: string, opts?: { fetchImpl?: typeof fetch }) => Promise<
 *     { ok: true, models: LlmModelInfo[] } | LlmFail
 *   >,
 *   generateStructuredRecipe: (args: {
 *     apiKey: string,
 *     model: string,
 *     systemPrompt: string,
 *     userPayload: object,
 *     fetchImpl?: typeof fetch,
 *     continuation?: { rawOutput: string, followUp: string },
 *     reasoning?: string,
 *     onProgress?: (progress: { phase: 'thinking' | 'writing', thought: string }) => void,
 *     signal?: AbortSignal,
 *     inactivityMs?: number,
 *   }) => Promise<{ ok: true, data: unknown, rawOutput?: string } | LlmFail>,
 * }} LlmProvider
 */

export {};
