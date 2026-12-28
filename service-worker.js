/**
 * Background service worker.
 * Opens the side panel / dashboard / options when requested by the UI.
 * Holds no in-memory state (service workers are ephemeral).
 */

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (!message || typeof message !== "object" || typeof message.type !== "string") {
      sendResponse({ ok: false, error: "invalid_message" });
      return;
    }

    const type = message.type;

    switch (type) {
      case "open-side-panel": {
        const windowId = message.windowId;
        if (typeof windowId !== "number") {
          sendResponse({ ok: false, error: "missing_window_id" });
          return;
        }
        await chrome.sidePanel.open({ windowId });
        sendResponse({ ok: true });
        return;
      }
      case "open-dashboard": {
        await chrome.tabs.create({
          url: chrome.runtime.getURL("dashboard/dashboard.html"),
        });
        sendResponse({ ok: true });
        return;
      }
      case "open-options": {
        await chrome.runtime.openOptionsPage();
        sendResponse({ ok: true });
        return;
      }
      default: {
        sendResponse({ ok: false, error: "unknown_message" });
      }
    }
  })().catch((err) => {
    sendResponse({
      ok: false,
      error: err instanceof Error ? err.message : "unknown_error",
    });
  });

  return true;
});
