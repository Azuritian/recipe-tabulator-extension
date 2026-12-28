/**
 * Shared extract-from-active-tab flow used by popup and side panel.
 */

import {
  buildCandidatesFromScrape,
  isRestrictedTabUrl,
  scrapePageRaw,
} from "./index.js";
import { resolveExtractCandidates } from "./sample-bridge.js";
import { saveExtractionSession } from "./session.js";
import { getSettings } from "../storage.js";

/**
 * After extract, only paint a stored session when it reflects this attempt.
 * Failed extracts must not resurrect a prior successful recipe.
 * @param {{ ok: boolean }} result
 * @param {{ status?: string } | null | undefined} session
 * @returns {boolean}
 */
export function shouldPaintSessionAfterExtract(result, session) {
  if (!session) return false;
  if (result.ok) return true;
  return session.status === "error";
}

/**
 * @param {{
 *   t: (key: string, subs?: string | string[]) => string,
 * }} args
 * @returns {Promise<{ ok: true } | { ok: false, error: string }>}
 */
export async function extractActiveTabRecipe({ t }) {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (!tab?.id) {
    return { ok: false, error: t("popupErrorNoTab") };
  }

  if (isRestrictedTabUrl(tab.url)) {
    await saveExtractionSession({
      extractedAt: Date.now(),
      tabId: tab.id,
      pageUrl: tab.url || "",
      pageTitle: tab.title || "",
      status: "error",
      errorCode: "restricted_page",
      errorMessage: t("extractErrorRestricted"),
      candidates: [],
      selectedId: null,
    });
    return { ok: true };
  }

  const settings = await getSettings();
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: scrapePageRaw,
    args: [null],
  });
  const scrape = results?.[0]?.result;
  if (!scrape || typeof scrape !== "object") {
    const error = t("popupErrorExtract", "scrape_failed");
    // Persist the failure so the side panel cannot reload a stale success.
    await saveExtractionSession({
      extractedAt: Date.now(),
      tabId: tab.id,
      pageUrl: tab.url || "",
      pageTitle: tab.title || "",
      status: "error",
      errorCode: "scrape_failed",
      errorMessage: error,
      candidates: [],
      selectedId: null,
    });
    return { ok: false, error };
  }

  const scraped = buildCandidatesFromScrape(scrape, {
    textCap: settings.textCap,
  });
  const useSample =
    settings.engine !== "local" &&
    Boolean(settings.useSampleRecipe ?? settings.useMockLlm);
  // Sample mode + empty page (e.g. google.com) → bridge candidate so
  // auto-tabulate reaches tabulateCandidate. Live empty stays empty.
  const resolved = resolveExtractCandidates({
    candidates: scraped,
    useSampleRecipe: useSample,
  });

  await saveExtractionSession({
    extractedAt: Date.now(),
    tabId: tab.id,
    pageUrl: scrape.url || tab.url || "",
    pageTitle: scrape.title || tab.title || "",
    status: resolved.status,
    candidates: resolved.candidates,
    selectedId: resolved.selectedId,
    llmStatus: "idle",
    usedSample: false,
    recipePayload: null,
  });

  return { ok: true };
}
