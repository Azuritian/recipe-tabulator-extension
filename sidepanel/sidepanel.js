import { applyI18n, t } from "../lib/i18n.js";
import {
  extractActiveTabRecipe,
  shouldPaintSessionAfterExtract,
} from "../lib/extract/run.js";
import {
  EXTRACTION_SESSION_KEY,
  getExtractionSession,
  normalizeSession,
  saveExtractionSession,
} from "../lib/extract/session.js";
import { getProvider, resolveModelId } from "../lib/llm/index.js";
import { latestThoughtLine } from "../lib/llm/sse.js";
import { tabulateCandidate } from "../lib/llm/pipeline.js";
import {
  getSavedRecipe,
  getSavedRecipesQuota,
  saveOrReplaceRecipeByUrl,
} from "../lib/recipes/saved.js";
import { getSettings, updateSettings } from "../lib/storage.js";
import { canOverlayTab, injectRecipeOverlay } from "../lib/table/overlay.js";
import {
  mountRecipeTable,
  renderRecipeTableHtml,
  recipeTableToPlainText,
} from "../lib/table/render.js";
import { handoffAppliesToPage, handoffArea } from "../lib/edit/handoff.js";
import {
  autoTabulateKey,
  resultChromeMeta,
  shouldAutoTabulate,
  needsProviderNotice,
  shouldSaveTabulatedRecipe,
  tabulatedResultActions,
} from "../lib/ux/flow.js";
import { classifyLlmError } from "../lib/ux/llm-errors.js";

applyI18n();

const pageMetaEl = /** @type {HTMLElement} */ (document.getElementById("page-meta"));
const pageHostEl = /** @type {HTMLElement} */ (document.getElementById("page-host"));
const pageTitleEl = /** @type {HTMLElement} */ (document.getElementById("page-title"));
const idleEl = /** @type {HTMLElement} */ (document.getElementById("state-idle"));
const emptyEl = /** @type {HTMLElement} */ (document.getElementById("state-empty"));
const errorEl = /** @type {HTMLElement} */ (document.getElementById("state-error"));
const errorTitleEl = /** @type {HTMLElement} */ (document.getElementById("error-title"));
const errorMessageEl = /** @type {HTMLElement} */ (document.getElementById("error-message"));
const pickerEl = /** @type {HTMLElement} */ (document.getElementById("state-picker"));
const candidateListEl = /** @type {HTMLElement} */ (document.getElementById("candidate-list"));
const selectedEl = /** @type {HTMLElement} */ (document.getElementById("state-selected"));
const selectedTitleEl = /** @type {HTMLElement} */ (document.getElementById("selected-title"));
const selectedPreviewEl = /** @type {HTMLElement} */ (document.getElementById("selected-preview"));
const selectedMethodEl = /** @type {HTMLElement} */ (document.getElementById("selected-method"));
const llmStatusEl = /** @type {HTMLElement} */ (document.getElementById("llm-status"));
const llmSpinnerEl = /** @type {HTMLElement} */ (document.getElementById("llm-spinner"));
const llmStatusTitleEl = /** @type {HTMLElement} */ (document.getElementById("llm-status-title"));
const llmStatusDetailEl = /** @type {HTMLElement} */ (document.getElementById("llm-status-detail"));
const llmThoughtEl = /** @type {HTMLElement} */ (document.getElementById("llm-status-thought"));
const llmCancelBtn = /** @type {HTMLButtonElement} */ (document.getElementById("llm-cancel"));
const llmRetryBtn = /** @type {HTMLButtonElement} */ (document.getElementById("llm-retry"));
const llmErrorActsEl = /** @type {HTMLElement} */ (document.getElementById("llm-error-acts"));
const llmSkeletonEl = /** @type {HTMLElement} */ (document.getElementById("llm-skeleton"));
const llmResultEl = /** @type {HTMLElement} */ (document.getElementById("llm-result"));
const llmResultTitleEl = /** @type {HTMLElement} */ (document.getElementById("llm-result-title"));
const localDisclaimerEl = /** @type {HTMLElement} */ (document.getElementById("local-disclaimer"));
const providerNoticeEl = /** @type {HTMLElement} */ (document.getElementById("provider-notice"));
const noticeAcceptBtn = /** @type {HTMLButtonElement} */ (document.getElementById("notice-accept"));
const noticeLocalBtn = /** @type {HTMLButtonElement} */ (document.getElementById("notice-local"));
const llmResultChipsEl = /** @type {HTMLElement} */ (document.getElementById("llm-result-chips"));
const recipeTableRoot = /** @type {HTMLElement} */ (document.getElementById("recipe-table-root"));
const actionbarEl = /** @type {HTMLElement} */ (document.getElementById("actionbar"));
const tabulateBtn = /** @type {HTMLButtonElement} */ (document.getElementById("tabulate"));
const saveBtn = /** @type {HTMLButtonElement} */ (document.getElementById("save-recipe"));
const expandBtn = /** @type {HTMLButtonElement} */ (document.getElementById("expand-table"));
const copyBtn = /** @type {HTMLButtonElement} */ (document.getElementById("copy-table"));
const editBtn = /** @type {HTMLButtonElement} */ (document.getElementById("edit-recipe"));
const saveStatusEl = /** @type {HTMLElement} */ (document.getElementById("save-status"));
const changeBtn = /** @type {HTMLButtonElement} */ (document.getElementById("change-selection"));
const openSettingsBtn = /** @type {HTMLButtonElement} */ (document.getElementById("open-settings"));
const pickModelBtn = /** @type {HTMLButtonElement} */ (document.getElementById("pick-model"));
const openDashboardBtn = /** @type {HTMLButtonElement} */ (document.getElementById("open-dashboard"));
const headerSettingsBtn = /** @type {HTMLButtonElement} */ (document.getElementById("header-settings"));
const closePanelBtn = /** @type {HTMLButtonElement} */ (document.getElementById("close-panel"));
const footerStatusEl = /** @type {HTMLElement} */ (document.getElementById("footer-status"));

/** @type {import('../lib/extract/session.js').ExtractionSession | null} */
let session = null;

/** @type {string | null} */
let lastAutoTabulateKey = null;

/** @type {boolean} */
let tabulateInFlight = false;
/** A later paint must not hide the notice once this extract is waiting on it. */
let noticePending = false;
/** @type {AbortController | null} */
let runAbort = null;
/** @type {ReturnType<typeof setInterval> | null} */
let runTimer = null;
/** @type {{ startedAt: number, phase: 'thinking' | 'writing' | 'repair', thought: string, providerLabel: string } | null} */
let liveRun = null;

/** @type {import('../lib/storage.js').RtSettings | null} */
let cachedSettings = null;

/**
 * @param {string | undefined} method
 * @returns {string}
 */
function methodLabel(method) {
  if (method === "jsonld") return t("extractMethodJsonLd");
  if (method === "microdata") return t("extractMethodMicrodata");
  if (method === "dom") return t("extractMethodDom");
  return t("extractMethodVisibleText");
}

function hideAllStates() {
  idleEl.hidden = true;
  emptyEl.hidden = true;
  errorEl.hidden = true;
  pickerEl.hidden = true;
  selectedEl.hidden = true;
  actionbarEl.hidden = true;
}

/**
 * @param {string} type
 * @param {Record<string, unknown>} [extra]
 */
async function send(type, extra = {}) {
  return chrome.runtime.sendMessage({ type, ...extra });
}

/**
 * @param {string} code
 * @param {string} detail
 * @returns {{ title: string, detail: string, showSettings: boolean, showPickModel: boolean, showRetry: boolean }}
 */
function llmErrorInfo(code, detail) {
  switch (classifyLlmError(code, detail)) {
    case "missing_key":
      return {
        title: t("llmErrorTitleKey"),
        detail: t("llmErrorMissingKey"),
        showSettings: true,
        showPickModel: false,
        showRetry: false,
      };
    case "missing_model":
      return {
        title: t("llmErrorTitleModel"),
        detail: t("llmErrorMissingModel"),
        showSettings: true,
        showPickModel: true,
        showRetry: false,
      };
    case "model_not_found":
      return {
        title: t("llmErrorTitleModel"),
        detail: t("llmErrorModelNotFound"),
        showSettings: true,
        showPickModel: true,
        showRetry: true,
      };
    case "timeout":
      return {
        title: t("llmErrorTitleTimeout"),
        detail: /went quiet for 60|took too long to respond/i.test(detail)
          ? detail
          : t("llmErrorTimeout"),
        showSettings: false,
        showPickModel: false,
        showRetry: true,
      };
    case "quota":
      return {
        title: t("llmErrorTitleQuota"),
        detail: t("llmErrorApiFailure", detail),
        showSettings: false,
        showPickModel: true,
        showRetry: true,
      };
    case "busy":
      return {
        title: t("llmErrorTitleBusy"),
        detail: t("llmErrorBusy"),
        showSettings: false,
        showPickModel: true,
        showRetry: true,
      };
    case "invalid_json":
      return {
        title: t("llmErrorTitleInvalid"),
        detail: t("llmErrorInvalidJson", detail),
        showSettings: false,
        showPickModel: false,
        showRetry: true,
      };
    case "no_recipe":
      return {
        title: t("llmErrorTitleNoRecipe"),
        detail: t("llmErrorNoRecipe"),
        showSettings: false,
        showPickModel: false,
        showRetry: false,
      };
    case "provider_unavailable":
      return {
        title: t("llmErrorTitleApi"),
        detail: t("llmErrorProvider"),
        showSettings: true,
        showPickModel: false,
        showRetry: false,
      };
    case "unparsed":
      return {
        title: t("localUnparsedTitle"),
        detail: t("localUnparsedBody"),
        showSettings: false,
        showPickModel: false,
        showRetry: false,
      };
    case "notice_required":
      return {
        title: t("providerNoticeTitle"),
        detail: t("providerNoticeBody"),
        showSettings: false,
        showPickModel: false,
        showRetry: false,
      };
    default:
      return {
        title: t("llmErrorTitleApi"),
        detail: t("llmErrorApiFailure", detail || code),
        showSettings: false,
        showPickModel: false,
        showRetry: true,
      };
  }
}

/**
 * @param {{ kind?: string, reason?: string, attempt?: number, maxAttempts?: number, message?: string }} status
 */
/**
 * @param {number} ms
 * @returns {string}
 */
function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * @param {string} providerId
 * @returns {string}
 */
function thinkingProviderLabel(providerId) {
  if (providerId === "xai") return "Grok";
  if (providerId === "gemini") return "Gemini";
  return getProvider(providerId)?.displayName || "The model";
}

function paintLiveProgress() {
  if (!liveRun) return;
  const elapsed = formatElapsed(Date.now() - liveRun.startedAt);
  llmStatusEl.hidden = false;
  llmStatusEl.dataset.kind = "info";
  llmSpinnerEl.hidden = false;
  llmSkeletonEl.hidden = false;
  llmCancelBtn.hidden = false;
  llmRetryBtn.hidden = true;
  llmErrorActsEl.hidden = true;
  llmStatusTitleEl.textContent =
    liveRun.phase === "writing"
      ? t("llmStatusWriting", elapsed)
      : liveRun.phase === "repair"
        ? `${t("llmStatusRepairing")} ${elapsed}`
        : t("llmStatusThinking", [liveRun.providerLabel, elapsed]);
  const thought = latestThoughtLine(liveRun.thought);
  llmThoughtEl.hidden = !thought;
  llmThoughtEl.textContent = thought;
  llmStatusDetailEl.textContent = "";
}

function paintLlmProgress(status) {
  if (!liveRun) return;
  if (status.kind === "repair") {
    liveRun.phase = "repair";
    liveRun.thought = "";
    paintLiveProgress();
    return;
  }
  if (status.kind === "progress") {
    if (status.phase === "writing") liveRun.phase = "writing";
    else if (liveRun.phase !== "repair") liveRun.phase = "thinking";
    if (typeof status.thought === "string") liveRun.thought = status.thought;
    paintLiveProgress();
  }
}

/**
 * @param {string} url
 * @returns {string}
 */
function hostFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url || "";
  }
}

async function refreshFooter() {
  try {
    cachedSettings = await getSettings();
    const model = resolveModelId(cachedSettings) || "—";
    const providerInfo = getProvider(cachedSettings.providerId);
    const provider = providerInfo?.displayName || cachedSettings.providerId || "gemini";
    const verified = Boolean(cachedSettings.apiKey && cachedSettings.cachedModels.length);
    footerStatusEl.hidden = false;
    footerStatusEl.textContent = verified
      ? t("sidepanelFooterVerified", [provider, model])
      : t("sidepanelFooterUnverified", [provider, model]);
  } catch {
    footerStatusEl.hidden = true;
  }
}

/**
 * @param {import('../lib/extract/session.js').ExtractionSession} next
 */
function paint(next) {
  const normalized = normalizeSession(next);
  const pageChanged = session !== null && normalized.pageUrl !== session.pageUrl;
  if (pageChanged) normalized.attempts = undefined;
  session = normalized;
  if (pageChanged && next && typeof next === "object" && next.attempts) {
    void saveExtractionSession(session);
  }
  hideAllStates();
  void refreshFooter();

  const selected = session.selectedId
    ? session.candidates.find((c) => c.id === session?.selectedId)
    : null;

  // Sample success paints chrome from the sample payload (not the host tab).
  const chrome = resultChromeMeta({
    usedSample: session.usedSample,
    llmStatus: session.llmStatus,
    pageUrl: session.pageUrl,
    pageTitle: session.pageTitle,
    recipePayload: session.recipePayload,
    selectedTitle: selected?.title || "",
    selectedPreview: selected?.preview || "",
  });

  if (chrome.pageUrl || chrome.pageTitle) {
    pageMetaEl.hidden = false;
    pageHostEl.textContent = hostFromUrl(chrome.pageUrl || "");
    pageTitleEl.textContent = chrome.pageTitle || "";
  } else {
    pageMetaEl.hidden = true;
    pageHostEl.textContent = "";
    pageTitleEl.textContent = "";
  }

  if (session.status === "error") {
    errorEl.hidden = false;
    errorTitleEl.textContent = t("extractErrorGeneric");
    errorMessageEl.textContent =
      session.errorMessage || t("extractErrorGeneric");
    return;
  }

  if (!session.pageUrl && session.candidates.length === 0) {
    idleEl.hidden = false;
    return;
  }

  if (session.status === "empty" || session.candidates.length === 0) {
    emptyEl.hidden = false;
    return;
  }

  if (selected) {
    selectedEl.hidden = false;
    actionbarEl.hidden = false;
    selectedTitleEl.textContent = chrome.selectedTitle || selected.title;
    selectedPreviewEl.textContent =
      chrome.selectedPreview || selected.preview || "";
    selectedMethodEl.textContent = chrome.fromSample
      ? t("extractMethodSample")
      : methodLabel(selected.method);
    changeBtn.hidden = session.candidates.length < 2;

    const busy = session.llmStatus === "loading" || tabulateInFlight;
    tabulateBtn.disabled = busy;
    tabulateBtn.hidden = false;
    tabulateBtn.textContent =
      session.llmStatus === "ok" || session.llmStatus === "error"
        ? t("llmRetabulate")
        : busy
          ? t("llmStatusLoading")
          : t("llmTabulate");

    providerNoticeEl.hidden = !noticePending;
    localDisclaimerEl.hidden = true;
    llmStatusEl.hidden = true;
    llmSpinnerEl.hidden = true;
    llmErrorActsEl.hidden = true;
    llmCancelBtn.hidden = true;
    llmRetryBtn.hidden = true;
    llmThoughtEl.hidden = true;
    llmThoughtEl.textContent = "";
    llmSkeletonEl.hidden = true;
    llmResultEl.hidden = true;
    openSettingsBtn.hidden = true;
    pickModelBtn.hidden = true;
    saveBtn.hidden = true;
    copyBtn.hidden = true;
    if (editBtn) editBtn.hidden = true;
    saveStatusEl.hidden = true;
    saveStatusEl.textContent = "";
    recipeTableRoot.innerHTML = "";
    llmResultChipsEl.replaceChildren();

    if (session.llmStatus === "loading") {
      llmStatusEl.hidden = false;
      llmStatusEl.dataset.kind = "info";
      llmSpinnerEl.hidden = false;
      llmSkeletonEl.hidden = false;
      if (liveRun) paintLiveProgress();
      else {
        llmStatusTitleEl.textContent = t("llmStatusLoading");
        llmStatusDetailEl.textContent = "";
      }
    } else if (session.llmStatus === "error") {
      const info = llmErrorInfo(
        session.llmErrorCode || "api_failure",
        session.llmErrorMessage || "",
      );
      llmStatusEl.hidden = false;
      llmStatusEl.dataset.kind = session.llmErrorCode === "unparsed" ? "warn" : "error";
      llmSpinnerEl.hidden = true;
      llmStatusTitleEl.textContent = info.title;
      llmStatusDetailEl.textContent = info.detail;
      llmCancelBtn.hidden = true;
      llmRetryBtn.hidden = !info.showRetry;
      llmErrorActsEl.hidden = !(info.showSettings || info.showPickModel || info.showRetry);
      openSettingsBtn.hidden = !info.showSettings;
      pickModelBtn.hidden = !info.showPickModel;
    } else if (session.llmStatus === "ok" && session.recipePayload) {
      llmResultEl.hidden = false;
      if (session.parsedLocally) {
        localDisclaimerEl.hidden = false;
        localDisclaimerEl.textContent = t("localDisclaimer");
      }
      const actions = tabulatedResultActions(Boolean(session.needsReview));
      saveBtn.hidden = true;
      copyBtn.hidden = false;
      if (editBtn) editBtn.hidden = false;
      if (expandBtn) expandBtn.hidden = false;
      if (session.savedRecipeId) {
        saveStatusEl.hidden = false;
        saveStatusEl.dataset.kind = "ok";
        saveStatusEl.textContent = session.needsReview ? t("savedNeedsLook") : t("savedState");
      }
      const payload = session.recipePayload;
      llmResultTitleEl.textContent = chrome.resultTitle || selected.title;
      const cols = payload.table?.columns?.length || 0;
      const rows = payload.table?.rows?.length || 0;

      const validated = document.createElement("span");
      validated.className = actions.showValidatedChip ? "chip ok" : "chip";
      validated.innerHTML = `<span class="dot"></span>${escapeText(
        actions.showValidatedChip ? t("llmValidatedChip") : t("llmNeedsReviewChip"),
      )}`;
      llmResultChipsEl.append(validated);

      const dims = document.createElement("span");
      dims.className = "chip";
      dims.textContent = t("llmResultMetaDims", [String(cols), String(rows)]);
      if (session.usedSample) {
        dims.title = t("llmResultMetaSample", [String(cols), String(rows)]);
      }
      llmResultChipsEl.append(dims);

      const servings =
        payload.recipe && typeof payload.recipe.servings === "string"
          ? payload.recipe.servings.trim()
          : "";
      if (servings) {
        const serveChip = document.createElement("span");
        serveChip.className = "chip teal";
        serveChip.textContent = /^makes\b/i.test(servings)
          ? servings
          : t("llmServingsChip", servings);
        llmResultChipsEl.append(serveChip);
      }

      if (payload.table) {
        void (async () => {
          if (!cachedSettings) {
            try {
              cachedSettings = await getSettings();
            } catch {
              cachedSettings = null;
            }
          }
          mountRecipeTable(payload.table, recipeTableRoot, {
            caption: "",
            sampleBanner: session.usedSample ? t("llmSampleBanner") : "",
            showToolsInSteps: Boolean(cachedSettings?.showToolsInSteps),
            notes:
              payload.recipe && typeof payload.recipe.notes === "string"
                ? payload.recipe.notes
                : "",
          });
        })();
      } else {
        recipeTableRoot.innerHTML = "";
      }
    }

    maybeAutoTabulate();
    return;
  }

  pickerEl.hidden = false;
  candidateListEl.replaceChildren();
  for (const candidate of session.candidates) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "candidate-card";

    const title = document.createElement("strong");
    title.textContent = candidate.title;
    const preview = document.createElement("span");
    preview.textContent = candidate.preview || t("extractNoPreview");
    const method = document.createElement("span");
    method.className = "chip";
    method.textContent = methodLabel(candidate.method);

    button.append(title, preview, method);
    button.addEventListener("click", () => {
      void selectCandidate(candidate.id);
    });
    candidateListEl.append(button);
  }
}

/**
 * @param {string} text
 */
function escapeText(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function maybeAutoTabulate() {
  if (!shouldAutoTabulate(session)) return;
  const key = autoTabulateKey(session);
  if (!key || key === lastAutoTabulateKey) return;
  lastAutoTabulateKey = key;
  void runTabulate();
}

/**
 * @param {string} id
 */
async function selectCandidate(id) {
  if (!session) return;
  const next = {
    ...session,
    selectedId: id,
    status: /** @type {const} */ ("candidates"),
    llmStatus: /** @type {const} */ ("idle"),
    llmErrorCode: undefined,
    llmErrorMessage: undefined,
    recipePayload: null,
    usedSample: false,
    attempts: withoutAttempt(session.attempts, id),
  };
  lastAutoTabulateKey = null;
  await saveExtractionSession(next);
  paint(next);
}

/**
 * @param {import('../lib/extract/session.js').ExtractionSession['attempts']} attempts
 * @param {string} candidateId
 */
function withoutAttempt(attempts, candidateId) {
  if (!attempts || !Object.prototype.hasOwnProperty.call(attempts, candidateId)) return attempts;
  const next = { ...attempts };
  delete next[candidateId];
  return Object.keys(next).length ? next : undefined;
}

/**
 * @param {import('../lib/extract/session.js').ExtractionSession['attempts']} attempts
 * @param {string} candidateId
 * @returns {import('../lib/llm/pipeline.js').ModelAttempt | undefined}
 */
function attemptFor(attempts, candidateId) {
  const stored = attempts?.[candidateId];
  if (!stored || stored.candidateId !== candidateId) return undefined;
  if (typeof stored.rawOutput !== "string" || stored.rawOutput.length === 0) return undefined;
  if (!Array.isArray(stored.findings)) return undefined;
  return {
    candidateId: stored.candidateId,
    rawOutput: stored.rawOutput,
    findings: stored.findings.slice(),
  };
}

/**
 * @param {{ continueConversation?: boolean }} [options]
 */
async function runTabulate(options = {}) {
  if (!session?.selectedId || tabulateInFlight) return;
  const editStore = handoffArea(chrome.storage);
  if (editStore) {
    const stored = await editStore.get("rtEditHandoff");
    const handoff = stored.rtEditHandoff;
    if (handoff && typeof handoff === "object" && handoff.dirty) {
      if (!window.confirm(t("editRetabulateConfirm"))) return;
      await editStore.remove("rtEditHandoff");
    }
  }
  const selected = session.candidates.find((c) => c.id === session?.selectedId);
  if (!selected) return;

  const settings = await getSettings();
  cachedSettings = settings;
  if (needsProviderNotice(settings)) {
    noticePending = true;
    providerNoticeEl.hidden = false;
    llmStatusEl.hidden = true;
    llmResultEl.hidden = true;
    return;
  }
  noticePending = false;

  tabulateInFlight = true;
  try {
    runAbort = new AbortController();
    liveRun = {
      startedAt: Date.now(),
      phase: "thinking",
      thought: "",
      providerLabel: thinkingProviderLabel(settings.providerId),
    };
    if (runTimer) clearInterval(runTimer);
    runTimer = setInterval(() => paintLiveProgress(), 1000);
    const continueConversation = options.continueConversation === true;
    const previousAttempt = continueConversation
      ? attemptFor(session.attempts, selected.id)
      : undefined;
    const attempts = continueConversation
      ? session.attempts
      : withoutAttempt(session.attempts, selected.id);
    // Keep prior recipePayload / usedSample during loading so sample-mode chrome
    // (page chip, selected card) does not flicker back to the host page.
    const loading = {
      ...session,
      attempts,
      llmStatus: /** @type {const} */ ("loading"),
      llmErrorCode: undefined,
      llmErrorMessage: undefined,
    };
    await saveExtractionSession(loading);
    paint(loading);

    const result = await tabulateCandidate({
      candidate: selected,
      settings,
      sourceUrl: session.pageUrl,
      previousAttempt,
      signal: runAbort.signal,
      onStatus: paintLlmProgress,
      onProgress: (progress) => {
        if (!liveRun) return;
        liveRun.phase = progress.phase;
        liveRun.thought = progress.thought || "";
        paintLiveProgress();
      },
    });

    if (!result.ok && result.code === "cancelled") {
      const ready = {
        ...session,
        llmStatus: /** @type {const} */ ("idle"),
        llmErrorCode: undefined,
        llmErrorMessage: undefined,
      };
      await saveExtractionSession(ready);
      paint(ready);
      return;
    }

    if (!result.ok) {
      const failed = {
        ...session,
        llmStatus: /** @type {const} */ ("error"),
        llmErrorCode: result.code,
        llmErrorMessage: result.error,
        recipePayload: null,
        usedSample: false,
      };
      await saveExtractionSession(failed);
      paint(failed);
      return;
    }

    const keptAttempt =
      result.attempt && result.attempt.candidateId === selected.id
        ? {
            candidateId: result.attempt.candidateId,
            rawOutput: result.attempt.rawOutput,
            findings: result.attempt.findings.slice(),
          }
        : null;
    const ok = await rememberSavedRecipe({
      ...session,
      attempts: keptAttempt
        ? { ...(session.attempts || {}), [selected.id]: keptAttempt }
        : withoutAttempt(session.attempts, selected.id),
      llmStatus: /** @type {const} */ ("ok"),
      llmErrorCode: undefined,
      llmErrorMessage: undefined,
      recipePayload: result.data,
      usedSample: result.usedSample,
      parsedLocally: Boolean(result.parsedLocally),
      needsReview: Boolean(result.needsReview),
    });
    await saveExtractionSession(ok);
    paint(ok);
  } catch (err) {
    const failed = {
      ...session,
      llmStatus: /** @type {const} */ ("error"),
      llmErrorCode: "api_failure",
      llmErrorMessage: err instanceof Error ? err.message : "unknown_error",
      recipePayload: null,
    };
    await saveExtractionSession(failed);
    paint(failed);
  } finally {
    if (runTimer) clearInterval(runTimer);
    runTimer = null;
    runAbort = null;
    liveRun = null;
    tabulateInFlight = false;
    tabulateBtn.disabled = false;
  }
}

async function runExtract() {
  const result = await extractActiveTabRecipe({ t });
  const value = await getExtractionSession();
  if (shouldPaintSessionAfterExtract(result, value)) {
    paint(value);
    return;
  }
  if (!result.ok) {
    // Do not reload a prior successful recipe over a failed extract.
    hideAllStates();
    errorEl.hidden = false;
    errorTitleEl.textContent = t("extractErrorGeneric");
    errorMessageEl.textContent = result.error;
  }
}

changeBtn.addEventListener("click", async () => {
  if (!session) return;
  const next = {
    ...session,
    selectedId: null,
    llmStatus: /** @type {const} */ ("idle"),
    recipePayload: null,
    attempts: undefined,
  };
  lastAutoTabulateKey = null;
  await saveExtractionSession(next);
  paint(next);
});

tabulateBtn.addEventListener("click", () => {
  lastAutoTabulateKey = autoTabulateKey(session);
  const continueConversation =
    session?.llmStatus === "ok" || session?.llmStatus === "error";
  void runTabulate({ continueConversation });
});

llmCancelBtn.addEventListener("click", () => {
  runAbort?.abort();
});

llmRetryBtn.addEventListener("click", () => {
  if (session) lastAutoTabulateKey = autoTabulateKey(session);
  void runTabulate({ continueConversation: true });
});

saveBtn.hidden = true;

async function rememberSavedRecipe(next) {
  if (!next?.recipePayload) return next;
  if (!shouldSaveTabulatedRecipe(Boolean(next.needsReview))) return next;
  try {
    const recipe = next.recipePayload.recipe || {};
    const name =
      (typeof recipe.title === "string" && recipe.title.trim()) ||
      next.candidates.find((c) => c.id === next.selectedId)?.title ||
      t("saveRecipeUntitled");
    const sourceUrl =
      (typeof recipe.sourceUrl === "string" && recipe.sourceUrl.trim()) ||
      next.pageUrl ||
      "";
    const saved = await saveOrReplaceRecipeByUrl({
      name,
      sourceUrl,
      payload: next.recipePayload,
      needsReview: Boolean(next.needsReview),
    });
    return { ...next, savedRecipeId: saved.id };
  } catch {
    return next;
  }
}

async function openSavedInDashboard(id) {
  const path = id
    ? `dashboard/dashboard.html?id=${encodeURIComponent(id)}`
    : "dashboard/dashboard.html";
  await chrome.tabs.create({ url: chrome.runtime.getURL(path) });
}

async function expandTable() {
  if (!session?.recipePayload?.table) return;
  if (!session.savedRecipeId) {
    const next = await rememberSavedRecipe(session);
    session = next;
    await saveExtractionSession(next);
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url || session.pageUrl || "";
  const failOpen = async () => {
    await openSavedInDashboard(session?.savedRecipeId);
    saveStatusEl.hidden = false;
    saveStatusEl.dataset.kind = "info";
    saveStatusEl.textContent = t("overlayFallback");
  };
  if (!tab?.id || !canOverlayTab(url)) {
    await failOpen();
    return;
  }
  try {
    const css = await (await fetch(chrome.runtime.getURL("shared/shell.css"))).text();
    const theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    const html = renderRecipeTableHtml(session.recipePayload.table, {
      notes:
        session.recipePayload.recipe &&
        typeof session.recipePayload.recipe.notes === "string"
          ? session.recipePayload.recipe.notes
          : "",
      showToolsInSteps: cachedSettings?.showToolsInSteps !== false,
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: injectRecipeOverlay,
      args: [{
        html,
        css,
        theme,
        disclaimer: session.parsedLocally ? t("localDisclaimer") : "",
      }],
    });
  } catch {
    await failOpen();
  }
}

expandBtn?.addEventListener("click", () => {
  void expandTable();
});

editBtn?.addEventListener("click", () => {
  void openEditor();
});

/**
 * The editor reads this handoff. Copy and Expand keep using session.recipePayload,
 * which is replaced when the editor saves.
 */
async function openEditor() {
  if (!session?.recipePayload) return;
  const sourceUrl =
    (session.recipePayload.recipe &&
      typeof session.recipePayload.recipe.sourceUrl === "string" &&
      session.recipePayload.recipe.sourceUrl) ||
    session.pageUrl ||
    "";
  let isUserEdited = false;
  let editedFromId = "";
  if (session.savedRecipeId) {
    const saved = await getSavedRecipe(session.savedRecipeId);
    if (saved?.isUserEdited) {
      isUserEdited = true;
      editedFromId = saved.editedFromId || "";
    }
  }
  const handoff = {
    payload: session.recipePayload,
    baseline: session.recipePayload,
    sourceUrl,
    savedRecipeId: session.savedRecipeId || "",
    editedFromId,
    isUserEdited,
    dirty: false,
    pageUrl: session.pageUrl || "",
  };
  const editStore = handoffArea(chrome.storage);
  if (editStore) await editStore.set({ rtEditHandoff: handoff });
  await chrome.tabs.create({ url: chrome.runtime.getURL("edit/edit.html?handoff=1") });
}

function applyEditedHandoff(handoff) {
  if (!session || !handoff || typeof handoff !== "object" || !handoff.payload) return;
  if (!handoffAppliesToPage(handoff, session.pageUrl)) return;
  session = {
    ...session,
    recipePayload: handoff.payload,
    needsReview: false,
    savedRecipeId: typeof handoff.savedRecipeId === "string" ? handoff.savedRecipeId : session.savedRecipeId,
    llmStatus: "ok",
    attempts: withoutAttempt(session.attempts, session.selectedId || ""),
  };
  void saveExtractionSession(session);
  paint(session);
}

const editStore = handoffArea(chrome.storage);
if (editStore) {
  editStore.onChanged.addListener((changes) => {
    if (!changes.rtEditHandoff) return;
    applyEditedHandoff(changes.rtEditHandoff.newValue);
  });
}

noticeAcceptBtn.addEventListener("click", async () => {
  noticePending = false;
  providerNoticeEl.hidden = true;
  await updateSettings({ providerNoticeAccepted: true });
  void runTabulate();
});

noticeLocalBtn.addEventListener("click", async () => {
  noticePending = false;
  providerNoticeEl.hidden = true;
  await updateSettings({ engine: "local" });
  void runTabulate();
});

saveBtn.addEventListener("click", async () => {
  if (!session?.recipePayload || session.llmStatus !== "ok" || !shouldSaveTabulatedRecipe(Boolean(session.needsReview))) return;
  saveBtn.disabled = true;
  saveStatusEl.hidden = false;
  saveStatusEl.dataset.kind = "info";
  saveStatusEl.textContent = t("saveRecipeSaving");
  try {
    const name =
      (session.recipePayload.recipe &&
        typeof session.recipePayload.recipe.title === "string" &&
        session.recipePayload.recipe.title.trim()) ||
      session.candidates.find((c) => c.id === session?.selectedId)?.title ||
      t("saveRecipeUntitled");
    const sourceUrl =
      (session.recipePayload.recipe &&
        typeof session.recipePayload.recipe.sourceUrl === "string" &&
        session.recipePayload.recipe.sourceUrl) ||
      session.pageUrl ||
      "";
    const saved = await saveRecipe({
      name,
      sourceUrl,
      payload: session.recipePayload,
    });
    const quota = await getSavedRecipesQuota();
    saveStatusEl.dataset.kind = "ok";
    saveStatusEl.textContent = quota.warn
      ? t("saveRecipeOkQuota", [
          saved.name,
          String(Math.round(quota.ratio * 100)),
        ])
      : t("saveRecipeOk", saved.name);
  } catch (err) {
    saveStatusEl.dataset.kind = "error";
    saveStatusEl.textContent = t(
      "saveRecipeError",
      err instanceof Error ? err.message : "unknown_error",
    );
  } finally {
    saveBtn.disabled = false;
  }
});

copyBtn.addEventListener("click", async () => {
  if (!session?.recipePayload?.table) return;
  try {
    const text = recipeTableToPlainText(session.recipePayload.table, {
      notes:
        session.recipePayload.recipe &&
        typeof session.recipePayload.recipe.notes === "string"
          ? session.recipePayload.recipe.notes
          : "",
    });
    await navigator.clipboard.writeText(text);
    saveStatusEl.hidden = false;
    saveStatusEl.dataset.kind = "ok";
    saveStatusEl.textContent = t("copyTableOk");
  } catch (err) {
    saveStatusEl.hidden = false;
    saveStatusEl.dataset.kind = "error";
    saveStatusEl.textContent = t(
      "copyTableError",
      err instanceof Error ? err.message : "unknown_error",
    );
  }
});

openSettingsBtn.addEventListener("click", async () => {
  await send("open-options");
});

pickModelBtn.addEventListener("click", async () => {
  await send("open-options");
});

headerSettingsBtn.addEventListener("click", async () => {
  await send("open-options");
});

openDashboardBtn.addEventListener("click", async () => {
  await send("open-dashboard");
});

closePanelBtn.addEventListener("click", () => {
  window.close();
});

for (const id of ["extract-idle", "extract-empty", "extract-error"]) {
  document.getElementById(id)?.addEventListener("click", () => {
    void runExtract();
  });
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "session") return;
  const change = changes[EXTRACTION_SESSION_KEY];
  if (!change) return;
  if (change.newValue) paint(change.newValue);
});

getExtractionSession()
  .then((value) => {
    if (value) paint(value);
    else {
      hideAllStates();
      idleEl.hidden = false;
      void refreshFooter();
    }
  })
  .catch(() => {
    hideAllStates();
    errorEl.hidden = false;
    errorTitleEl.textContent = t("extractErrorGeneric");
    errorMessageEl.textContent = t("extractErrorGeneric");
  });
