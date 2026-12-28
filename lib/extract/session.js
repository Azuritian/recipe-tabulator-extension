/**
 * Persist the latest extraction session for the side panel (chrome.storage.session).
 */

export const EXTRACTION_SESSION_KEY = "rtExtractionSession";

/**
 * @typedef {import('./index.js').RecipeCandidate} RecipeCandidate
 * @typedef {import('../llm/schema.js').RecipePayload} RecipePayload
 *
 * @typedef {{
 *   extractedAt: number,
 *   tabId: number | null,
 *   pageUrl: string,
 *   pageTitle: string,
 *   status: 'candidates' | 'empty' | 'error',
 *   errorCode?: string,
 *   errorMessage?: string,
 *   candidates: RecipeCandidate[],
 *   selectedId: string | null,
 *   llmStatus: 'idle' | 'loading' | 'ok' | 'error',
 *   llmErrorCode?: string,
 *   llmErrorMessage?: string,
 *   usedSample?: boolean,
 *   parsedLocally?: boolean,
 *   needsReview?: boolean,
 *   savedRecipeId?: string,
 *   recipePayload?: RecipePayload | null,
 *   attempts?: Record<string, {
 *     candidateId: string,
 *     rawOutput: string,
 *     findings: string[],
 *   }>,
 * }} ExtractionSession
 */

/** @returns {ExtractionSession} */
export function emptySession() {
  return {
    extractedAt: Date.now(),
    tabId: null,
    pageUrl: "",
    pageTitle: "",
    status: "empty",
    candidates: [],
    selectedId: null,
    llmStatus: "idle",
    recipePayload: null,
  };
}

/**
 * @param {unknown} raw
 * @returns {ExtractionSession}
 */
export function normalizeSession(raw) {
  const base = emptySession();
  if (!raw || typeof raw !== "object") return base;
  const src = /** @type {Record<string, unknown>} */ (raw);

  const status =
    src.status === "candidates" || src.status === "empty" || src.status === "error"
      ? src.status
      : base.status;

  const llmStatus =
    src.llmStatus === "idle" ||
    src.llmStatus === "loading" ||
    src.llmStatus === "ok" ||
    src.llmStatus === "error"
      ? src.llmStatus
      : base.llmStatus;

  const candidates = Array.isArray(src.candidates)
    ? src.candidates.filter((c) => c && typeof c === "object")
    : [];
  const candidateIds = new Set(
    candidates
      .map((candidate) => /** @type {{ id?: unknown }} */ (candidate).id)
      .filter((id) => typeof id === "string" && id),
  );

  return {
    extractedAt:
      typeof src.extractedAt === "number" ? src.extractedAt : base.extractedAt,
    tabId: typeof src.tabId === "number" ? src.tabId : null,
    pageUrl: typeof src.pageUrl === "string" ? src.pageUrl : "",
    pageTitle: typeof src.pageTitle === "string" ? src.pageTitle : "",
    status,
    errorCode: typeof src.errorCode === "string" ? src.errorCode : undefined,
    errorMessage:
      typeof src.errorMessage === "string" ? src.errorMessage : undefined,
    candidates: /** @type {RecipeCandidate[]} */ (candidates),
    selectedId: typeof src.selectedId === "string" ? src.selectedId : null,
    llmStatus,
    llmErrorCode:
      typeof src.llmErrorCode === "string" ? src.llmErrorCode : undefined,
    llmErrorMessage:
      typeof src.llmErrorMessage === "string" ? src.llmErrorMessage : undefined,
    usedSample: Boolean(src.usedSample ?? src.usedMock),
    parsedLocally: Boolean(src.parsedLocally),
    needsReview: Boolean(src.needsReview),
    savedRecipeId: typeof src.savedRecipeId === "string" ? src.savedRecipeId : undefined,
    recipePayload:
      src.recipePayload && typeof src.recipePayload === "object"
        ? /** @type {RecipePayload} */ (src.recipePayload)
        : null,
    attempts: normalizeAttempts(src.attempts, /** @type {Set<string>} */ (candidateIds)),
  };
}

/**
 * Last model answer per candidate still on this page. Other ids are dropped.
 * @param {unknown} raw
 * @param {Set<string>} candidateIds
 * @returns {ExtractionSession['attempts']}
 */
function normalizeAttempts(raw, candidateIds) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  /** @type {NonNullable<ExtractionSession['attempts']>} */
  const attempts = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!candidateIds.has(key) || !value || typeof value !== "object") continue;
    const item = /** @type {Record<string, unknown>} */ (value);
    if (item.candidateId !== key || typeof item.rawOutput !== "string") continue;
    const findings = Array.isArray(item.findings)
      ? item.findings.filter((code) => typeof code === "string")
      : [];
    attempts[key] = {
      candidateId: key,
      rawOutput: item.rawOutput,
      findings,
    };
  }
  return Object.keys(attempts).length ? attempts : undefined;
}

/**
 * @param {ExtractionSession} session
 * @param {typeof chrome.storage} [storageHost]
 */
export async function saveExtractionSession(
  session,
  storageHost = chrome.storage,
) {
  const normalized = normalizeSession(session);
  await storageHost.session.set({ [EXTRACTION_SESSION_KEY]: normalized });
  return normalized;
}

/**
 * @param {typeof chrome.storage} [storageHost]
 * @returns {Promise<ExtractionSession | null>}
 */
export async function getExtractionSession(storageHost = chrome.storage) {
  if (!storageHost.session) return null;
  const result = await storageHost.session.get(EXTRACTION_SESSION_KEY);
  if (!result[EXTRACTION_SESSION_KEY]) return null;
  return normalizeSession(result[EXTRACTION_SESSION_KEY]);
}
