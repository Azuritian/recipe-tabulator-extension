/**
 * Shared extract-from-active-tab flow used by popup and side panel.
 */

import {
  buildCandidatesFromScrape,
  isRestrictedTabUrl,
  scrapePageRaw,
} from "./index.js";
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

  await saveExtractionSession({
    extractedAt: Date.now(),
    tabId: tab.id,
    pageUrl: scrape.url || tab.url || "",
    pageTitle: scrape.title || tab.title || "",
    status: scraped.length > 0 ? "candidates" : "empty",
    candidates: scraped,
    selectedId: scraped.length === 1 ? scraped[0].id : null,
    llmStatus: "idle",
    recipePayload: null,
  });

  return { ok: true };
}