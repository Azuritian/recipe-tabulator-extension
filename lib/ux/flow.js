/**
 * Pure UX decisions: when to auto-tabulate, which panel view to show.
 */

/**
 * @typedef {{
 *   status: 'candidates' | 'empty' | 'error',
 *   selectedId: string | null,
 *   candidates: unknown[],
 *   llmStatus: 'idle' | 'loading' | 'ok' | 'error',
 *   extractedAt?: number,
 *   pageUrl?: string,
 *   pageTitle?: string,
 * }} FlowSession
 */

/**
 * Auto-tabulate once a candidate is selected and the LLM has not started yet.
 * @param {FlowSession | null | undefined} session
 * @returns {boolean}
 */
export function shouldAutoTabulate(session) {
  if (!session) return false;
  if (session.status !== "candidates") return false;
  if (!session.selectedId) return false;
  if (!Array.isArray(session.candidates) || session.candidates.length === 0) {
    return false;
  }
  const selected = session.candidates.some(
    (c) =>
      c &&
      typeof c === "object" &&
      /** @type {{ id?: unknown }} */ (c).id === session.selectedId,
  );
  if (!selected) return false;
  return session.llmStatus === "idle";
}

/**
 * Stable key so we only auto-fire once per extract+selection pair.
 * @param {FlowSession | null | undefined} session
 * @returns {string | null}
 */
export function autoTabulateKey(session) {
  if (!session?.selectedId) return null;
  const at = typeof session.extractedAt === "number" ? session.extractedAt : 0;
  return `${at}:${session.selectedId}`;
}

/**
 * User-visible chrome around a successful tabulation (page chip, selected
 * card, result title). Sample mode shows the sample recipe title but omits
 * any page/host URL chip (fixture sourceUrl stays internal for schema/save).
 *
 * @param {{
 *   usedSample?: boolean,
 *   llmStatus?: string,
 *   pageUrl?: string,
 *   pageTitle?: string,
 *   recipePayload?: {
 *     recipe?: { title?: string, sourceUrl?: string, notes?: string },
 *   } | null,
 *   selectedTitle?: string,
 *   selectedPreview?: string,
 * } | null | undefined} session
 * @returns {{
 *   pageUrl: string,
 *   pageTitle: string,
 *   selectedTitle: string,
 *   selectedPreview: string,
 *   resultTitle: string,
 *   fromSample: boolean,
 * }}
 */
export function resultChromeMeta(session) {
  const recipe = session?.recipePayload?.recipe;
  // Keep sample chrome across re-tabulate loading (and any status) as long as
  // usedSample is set and the prior sample payload is still present. Gating on
  // llmStatus === "ok" alone snapped the chip back to the host page mid-load.
  const sampleTitle =
    Boolean(session?.usedSample) &&
    recipe &&
    typeof recipe.title === "string"
      ? recipe.title.trim()
      : "";

  if (sampleTitle) {
    const notes = typeof recipe.notes === "string" ? recipe.notes.trim() : "";
    return {
      // Empty pageUrl/pageTitle hides the page-chip (no example.test / host URL).
      pageUrl: "",
      pageTitle: "",
      selectedTitle: sampleTitle,
      selectedPreview: notes,
      resultTitle: sampleTitle,
      fromSample: true,
    };
  }

  const liveTitle =
    (recipe && typeof recipe.title === "string" && recipe.title.trim()) ||
    (typeof session?.selectedTitle === "string" ? session.selectedTitle : "") ||
    "";
  return {
    pageUrl: typeof session?.pageUrl === "string" ? session.pageUrl : "",
    pageTitle: typeof session?.pageTitle === "string" ? session.pageTitle : "",
    selectedTitle:
      typeof session?.selectedTitle === "string" ? session.selectedTitle : "",
    selectedPreview:
      typeof session?.selectedPreview === "string"
        ? session.selectedPreview
        : "",
    resultTitle: liveTitle,
    fromSample: false,
  };
}

/**
 * Side panel view mode derived from session.
 * @param {FlowSession | null | undefined} session
 * @returns {'idle' | 'empty' | 'error' | 'picker' | 'selected'}
 */
/**
 * A kept table that failed validation is not a clean success.
 * @param {boolean} needsReview
 * @returns {{ showValidatedChip: boolean, allowSave: boolean }}
 */
export function tabulatedResultActions(needsReview) {
  return {
    showValidatedChip: !needsReview,
    allowSave: !needsReview,
  };
}

/**
 * Auto-save and the Save button both use this. A table that needs a look
 * is not written to the library by either path.
 * @param {boolean} needsReview
 * @returns {boolean}
 */
export function shouldSaveTabulatedRecipe(needsReview) {
  return tabulatedResultActions(Boolean(needsReview)).allowSave;
}

/**
 * Model mode must show the send notice once before any provider call.
 * Local mode and the built-in sample never send the page.
 * @param {{ engine?: string, useSampleRecipe?: boolean, useMockLlm?: boolean, providerNoticeAccepted?: boolean } | null | undefined} settings
 * @returns {boolean}
 */
export function needsProviderNotice(settings) {
  if (!settings || settings.engine !== "model") return false;
  if (settings.useSampleRecipe || settings.useMockLlm) return false;
  return settings.providerNoticeAccepted !== true;
}

export function sidePanelView(session) {
  if (!session) return "idle";
  if (session.status === "error") return "error";

  const pageUrl = typeof session.pageUrl === "string" ? session.pageUrl : "";
  const hasCandidates =
    Array.isArray(session.candidates) && session.candidates.length > 0;

  if (!pageUrl && !hasCandidates) return "idle";
  if (session.status === "empty" || !hasCandidates) return "empty";
  if (session.selectedId) return "selected";
  return "picker";
}
