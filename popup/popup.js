import { applyI18n, t } from "../lib/i18n.js";
import { extractActiveTabRecipe } from "../lib/extract/run.js";

applyI18n();

const extractBtn = /** @type {HTMLButtonElement | null} */ (
  document.getElementById("extract")
);
const statusEl = /** @type {HTMLElement | null} */ (
  document.getElementById("popup-status")
);

/**
 * @param {string} type
 * @param {Record<string, unknown>} [extra]
 */
async function send(type, extra = {}) {
  return chrome.runtime.sendMessage({ type, ...extra });
}

/**
 * @param {string} message
 * @param {'info' | 'error' | 'ok'} [kind]
 */
function setStatus(message, kind = "info") {
  if (!statusEl) return;
  statusEl.hidden = !message;
  statusEl.textContent = message;
  statusEl.dataset.kind = kind;
}

document.getElementById("open-side-panel")?.addEventListener("click", async () => {
  const current = await chrome.windows.getCurrent();
  await send("open-side-panel", { windowId: current.id });
  window.close();
});

document.getElementById("open-dashboard")?.addEventListener("click", async () => {
  await send("open-dashboard");
  window.close();
});

document.getElementById("open-options")?.addEventListener("click", async () => {
  await send("open-options");
  window.close();
});

extractBtn?.addEventListener("click", async () => {
  if (!extractBtn) return;
  extractBtn.disabled = true;
  setStatus(t("popupStatusExtracting"), "info");

  try {
    const result = await extractActiveTabRecipe({ t });
    if (!result.ok) {
      setStatus(result.error, "error");
      return;
    }
    const current = await chrome.windows.getCurrent();
    await send("open-side-panel", { windowId: current.id });
    window.close();
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "unknown_error";
    setStatus(t("popupErrorExtract", message), "error");
  } finally {
    extractBtn.disabled = false;
  }
});

if (extractBtn) extractBtn.disabled = false;
