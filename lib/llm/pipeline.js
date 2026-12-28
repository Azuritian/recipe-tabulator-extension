/**
 * End-to-end: candidate → provider → validate → typed error codes.
 */

import { parseLocalCandidate } from "../parse/local.js";
import { getProvider, resolveModelId } from "./index.js";
import { mockProvider } from "./providers/mock.js";
import { buildSystemPrompt, buildUserPayload, PROMPT_LOCALE } from "./prompts.js";
import { normalizeLayoutPayload, validateRecipePayload } from "./schema.js";

/**
 * @typedef {{
 *   candidateId: string,
 *   rawOutput: string,
 *   findings: string[],
 * }} ModelAttempt
 *
 * @typedef {{
 *   ok: true,
 *   data: import('./schema.js').RecipePayload,
 *   usedSample: boolean,
 *   needsReview?: boolean,
 *   parsedLocally?: boolean,
 *   attempt?: ModelAttempt,
 * }} PipelineOk
 *
 * @typedef {{
 *   ok: false,
 *   code: 'missing_key' | 'missing_model' | 'model_not_found' | 'api_failure' | 'invalid_json' | 'no_recipe' | 'provider_unavailable' | 'cancelled' | 'unparsed' | 'notice_required',
 *   error: string,
 * }} PipelineFail
 *
 * @typedef {{
 *   kind: string,
 *   attempt?: number,
 *   maxAttempts?: number,
 *   message?: string,
 * }} PipelineStatus
 */

/**
 * @param {{
 *   candidate: {
 *     id?: string,
 *     title: string,
 *     method: 'jsonld' | 'visible-text',
 *     payload: object | string,
 *     truncated?: boolean,
 *   },
 *   settings: {
 *     providerId: string,
 *     apiKey: string,
 *     modelId: string,
 *     modelOverride?: string,
 *     reasoning?: string,
 *     useSampleRecipe?: boolean,
 *     useMockLlm?: boolean,
 *     engine?: 'local' | 'model',
 *     providerNoticeAccepted?: boolean,
 *   },
 *   sourceUrl?: string,
 *   fetchImpl?: typeof fetch,
 *   onStatus?: (status: PipelineStatus) => void,
 *   onProgress?: (progress: { phase: 'thinking' | 'writing', thought: string }) => void,
 *   signal?: AbortSignal,
 *   inactivityMs?: number,
 *   previousAttempt?: ModelAttempt,
 * }} args
 * @returns {Promise<PipelineOk | PipelineFail>}
 */
export async function tabulateCandidate(args) {
  if (args.settings.engine === "local") {
    return tabulateLocally(args.candidate, args.sourceUrl || "");
  }

  const useSample = Boolean(
    args.settings.useSampleRecipe ?? args.settings.useMockLlm,
  );
  if (!useSample && args.settings.providerNoticeAccepted !== true && args.settings.engine === "model") {
    return { ok: false, code: "notice_required", error: "notice_required" };
  }
  const provider = useSample
    ? mockProvider
    : getProvider(args.settings.providerId);

  if (!provider || !provider.enabled) {
    return {
      ok: false,
      code: "provider_unavailable",
      error: "provider_unavailable",
    };
  }

  if (!useSample && !String(args.settings.apiKey || "").trim()) {
    return { ok: false, code: "missing_key", error: "missing_key" };
  }

  const model = useSample
    ? "sample-recipe-v1"
    : resolveModelId(args.settings);

  if (!useSample && !model) {
    return { ok: false, code: "missing_model", error: "missing_model" };
  }

  const userPayload = buildUserPayload(
    {
      title: args.candidate.title,
      sourceUrl: args.sourceUrl || "",
      method: args.candidate.method,
      payload: args.candidate.payload,
      truncated: args.candidate.truncated,
    },
    PROMPT_LOCALE,
  );

  const systemPrompt = buildSystemPrompt(PROMPT_LOCALE);
  const candidateId = typeof args.candidate.id === "string" ? args.candidate.id : "";
  const continuation = continuationFor(candidateId, args.previousAttempt);

  args.onStatus?.({ kind: "generate", message: "Tabulating…" });

  const generated = await provider.generateStructuredRecipe({
    apiKey: useSample ? "sample" : args.settings.apiKey,
    model,
    systemPrompt,
    userPayload,
    reasoning: args.settings.reasoning,
    fetchImpl: args.fetchImpl,
    onProgress: args.onProgress,
    signal: args.signal,
    inactivityMs: args.inactivityMs,
    ...(continuation ? { continuation } : {}),
  });

  if (!generated.ok) {
    if (generated.error === "cancelled") {
      return { ok: false, code: "cancelled", error: "cancelled" };
    }
    return mapGenerateFailure(generated.error || "api_failure");
  }

  const normalized = normalizeLayoutPayload(generated.data);
  const validated = validateRecipePayload(normalized);
  if (validated.ok) {
    const needsReview = syncReviewFlags(validated.data);
    return {
      ok: true,
      data: validated.data,
      usedSample: useSample,
      needsReview,
      ...modelAttempt(useSample, candidateId, generated.rawOutput, validated.data),
    };
  }

  if (validated.code === "no_recipe") {
    return { ok: false, code: "no_recipe", error: validated.error };
  }

  // One provider call only. A renderable table is shown with the problem
  // noted; there is no second paid request. Reordering rows into first-use
  // order is already what the table shows, so that code is not a review.
  if (isRenderableTable(normalized)) {
    const orderOnly = validated.error === "rows_out_of_first_use_order";
    if (!orderOnly) noteValidationIssue(normalized, validated);
    const needsReview = orderOnly ? syncReviewFlags(normalized) : true;
    return {
      ok: true,
      data: normalized,
      usedSample: useSample,
      needsReview,
      ...modelAttempt(
        useSample,
        candidateId,
        generated.rawOutput,
        normalized,
        orderOnly ? undefined : validated.error,
      ),
    };
  }

  return {
    ok: false,
    code: "invalid_json",
    error: validated.error,
  };
}

/**
 * @param {{ title?: string, method?: string, payload?: unknown }} candidate
 * @param {string} sourceUrl
 * @returns {PipelineOk | PipelineFail}
 */
function tabulateLocally(candidate, sourceUrl) {
  const parsed = parseLocalCandidate(candidate, sourceUrl);
  if (!parsed.ok) {
    return { ok: false, code: "unparsed", error: "unparsed" };
  }
  const normalized = normalizeLayoutPayload(parsed.payload);
  const validated = validateRecipePayload(normalized);
  if (validated.ok) {
    return {
      ok: true,
      data: validated.data,
      usedSample: false,
      parsedLocally: true,
      needsReview: syncReviewFlags(validated.data),
    };
  }
  if (isRenderableTable(normalized)) {
    noteValidationIssue(normalized, validated);
    return {
      ok: true,
      data: /** @type {import('./schema.js').RecipePayload} */ (normalized),
      usedSample: false,
      parsedLocally: true,
      needsReview: true,
    };
  }
  return { ok: false, code: "unparsed", error: "unparsed" };
}

/**
 * @param {unknown} raw
 * @returns {boolean}
 */
function isRenderableTable(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const table = /** @type {{ table?: unknown }} */ (raw).table;
  if (!table || typeof table !== "object" || Array.isArray(table)) return false;
  const columns = /** @type {{ columns?: unknown }} */ (table).columns;
  const rows = /** @type {{ rows?: unknown }} */ (table).rows;
  if (!Array.isArray(columns) || columns.length < 1) return false;
  if (!Array.isArray(rows) || rows.length < 1) return false;
  const columnsOk = columns.every(
    (col) =>
      col &&
      typeof col === "object" &&
      typeof /** @type {{ id?: unknown }} */ (col).id === "string" &&
      /** @type {{ id: string }} */ (col).id &&
      typeof /** @type {{ label?: unknown }} */ (col).label === "string",
  );
  const rowsOk = rows.every(
    (row) =>
      row &&
      typeof row === "object" &&
      typeof /** @type {{ id?: unknown }} */ (row).id === "string" &&
      typeof /** @type {{ label?: unknown }} */ (row).label === "string" &&
      typeof /** @type {{ kind?: unknown }} */ (row).kind === "string",
  );
  return columnsOk && rowsOk;
}

/**
 * @param {import('./schema.js').RecipePayload} payload
 * @param {{ error: string, rowId?: string }} fail
 */
function noteValidationIssue(payload, fail) {
  const table = /** @type {{ warnings?: string[], rows?: { id?: string, issues?: string[] }[] }} */ (
    payload.table
  );
  if (!table || typeof table !== "object") return;
  if (!Array.isArray(table.warnings)) table.warnings = [];
  if (!table.warnings.includes(fail.error)) table.warnings.push(fail.error);
  if (!fail.rowId || !Array.isArray(table.rows)) return;
  const row = table.rows.find((item) => item && item.id === fail.rowId);
  if (!row) return;
  if (!Array.isArray(row.issues)) row.issues = [];
  if (!row.issues.includes(fail.error)) row.issues.push(fail.error);
}

/**
 * Same-candidate retabulate with checker findings continues one conversation.
 * The first user message stays the fresh prompt so the provider cache still hits.
 * @param {string} candidateId
 * @param {ModelAttempt | null | undefined} previous
 * @returns {{ rawOutput: string, followUp: string } | null}
 */
function continuationFor(candidateId, previous) {
  if (!candidateId || !previous || previous.candidateId !== candidateId) return null;
  if (typeof previous.rawOutput !== "string" || previous.rawOutput.length === 0) return null;
  if (!Array.isArray(previous.findings) || previous.findings.length === 0) return null;
  /** @type {string[]} */
  const findings = [];
  for (const code of previous.findings) {
    if (typeof code === "string") findings.push(code);
  }
  if (!findings.length) return null;
  return { rawOutput: previous.rawOutput, followUp: formatRetabulateFollowUp(findings) };
}

/**
 * Short user turn. Lists each checker code verbatim and asks for one document.
 * @param {string[]} findings
 * @returns {string}
 */
function formatRetabulateFollowUp(findings) {
  const lines = findings.map((code) => `- ${code}`);
  return ["Fix these findings and return the full corrected JSON:", ...lines].join("\n");
}

/**
 * Successful model runs hand the next Retabulate the exact answer and findings.
 * Sample mode has no model conversation to continue.
 * @param {boolean} useSample
 * @param {string} candidateId
 * @param {unknown} rawOutput
 * @param {import('./schema.js').RecipePayload} payload
 * @param {string} [validationError]
 * @returns {{ attempt: ModelAttempt } | Record<string, never>}
 */
function modelAttempt(useSample, candidateId, rawOutput, payload, validationError) {
  if (useSample) return {};
  return {
    attempt: {
      candidateId,
      rawOutput: typeof rawOutput === "string" ? rawOutput : "",
      findings: collectFindings(payload, validationError),
    },
  };
}

/**
 * Codes behind needsReview: the validation error, table warnings, and row issues.
 * Row-order noise is not a finding. Duplicates collapse to the first occurrence.
 * @param {import('./schema.js').RecipePayload} payload
 * @param {string} [validationError]
 * @returns {string[]}
 */
function collectFindings(payload, validationError) {
  /** @type {string[]} */
  const codes = [];
  if (
    typeof validationError === "string" &&
    validationError &&
    validationError !== "rows_out_of_first_use_order"
  ) {
    codes.push(validationError);
  }
  const table = /** @type {{ warnings?: unknown, rows?: unknown }} */ (payload?.table);
  if (table && typeof table === "object") {
    if (Array.isArray(table.warnings)) {
      for (const code of table.warnings) {
        if (typeof code === "string") codes.push(code);
      }
    }
    if (Array.isArray(table.rows)) {
      for (const row of table.rows) {
        const issues = row && typeof row === "object"
          ? /** @type {{ issues?: unknown }} */ (row).issues
          : undefined;
        if (!Array.isArray(issues)) continue;
        for (const code of issues) {
          if (typeof code === "string") codes.push(code);
        }
      }
    }
  }
  return [...new Set(codes)].filter((code) => code !== "rows_out_of_first_use_order");
}

/**
 * Row flags such as mixed amounts are warnings too, so the banner matches them.
 * @param {import('./schema.js').RecipePayload} payload
 * @returns {boolean}
 */
function syncReviewFlags(payload) {
  const table = /** @type {{ warnings?: string[], rows?: { issues?: string[] }[] }} */ (
    payload.table
  );
  if (!table || typeof table !== "object") return false;
  /** @type {string[]} */
  const codes = Array.isArray(table.warnings) ? [...table.warnings] : [];
  if (Array.isArray(table.rows)) {
    for (const row of table.rows) {
      if (row && Array.isArray(row.issues)) codes.push(...row.issues);
    }
  }
  const unique = [...new Set(codes)].filter((code) => code !== "rows_out_of_first_use_order");
  if (!unique.length) return false;
  table.warnings = unique;
  return true;
}

/**
 * @param {string} err
 * @returns {PipelineFail}
 */
function mapGenerateFailure(err) {
  if (err === "missing_key") {
    return { ok: false, code: "missing_key", error: err };
  }
  if (err === "missing_model") {
    return { ok: false, code: "missing_model", error: err };
  }
  if (err === "model_not_found") {
    return { ok: false, code: "model_not_found", error: err };
  }
  if (err === "json_parse_failed" || err === "empty_response") {
    return { ok: false, code: "invalid_json", error: err };
  }
  return { ok: false, code: "api_failure", error: err };
}
