/**
 * Full-page recipe overlay injected into the active tab.
 * Uses the existing activeTab + scripting permissions. No new hosts.
 */

import { isRestrictedTabUrl } from "../extract/index.js";

/**
 * Pages where chrome.scripting cannot draw on top of the document.
 * @param {string | undefined} url
 * @returns {boolean}
 */
export function canOverlayTab(url) {
  if (isRestrictedTabUrl(url)) return false;
  const lower = String(url || "").toLowerCase();
  return !lower.startsWith("file:") && !lower.includes(".pdf");
}

/**
 * Injected into the page. Must stay self-contained (no imports).
 * @param {{ html: string, css: string, theme: "light" | "dark", disclaimer?: string }} payload
 */
export function injectRecipeOverlay(payload) {
  function esc(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  const previous = document.getElementById("rt-recipe-overlay-host");
  if (previous) previous.remove();

  const host = document.createElement("div");
  host.id = "rt-recipe-overlay-host";
  host.setAttribute("data-theme", payload.theme || "light");
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  const scoped = String(payload.css || "").replaceAll(":root", ":host");
  style.textContent = `${scoped}
    :host { all: initial; display: block; position: fixed; inset: 0; z-index: 2147483647; }
    .rt-overlay { position: fixed; inset: 0; display: flex; flex-direction: column; background: var(--rt-bg, #f3f5f4); color: var(--rt-ink, #181c1b); font: 14px/1.45 system-ui, sans-serif; }
    .rt-overlay-bar { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--rt-line, #d7dedb); background: var(--rt-surface, #fff); }
    .rt-overlay-title { font-weight: 650; font-size: 16px; }
    .rt-overlay-note { margin: 8px 0 0; font-size: 13px; max-width: 62ch; }
    .rt-overlay-close { appearance: none; border: 1px solid var(--rt-line-strong, #aeb9b4); background: transparent; color: var(--rt-accent, #0b6b63); border-radius: 999px; min-height: 36px; padding: 0 14px; font: inherit; font-weight: 600; cursor: pointer; }
    .rt-overlay-scroll { flex: 1; min-height: 0; overflow: auto; padding: 16px; }
  `;
  const root = document.createElement("div");
  root.className = "rt-overlay";
  root.tabIndex = -1;
  const note = payload.disclaimer
    ? `<p class="rt-overlay-note">${esc(payload.disclaimer)}</p>`
    : "";
  root.innerHTML = `<div class="rt-overlay-bar"><div><span class="rt-overlay-title">Recipe</span>${note}</div><button type="button" class="rt-overlay-close">Close</button></div><div class="rt-overlay-scroll">${payload.html || ""}</div>`;
  shadow.append(style, root);
  document.documentElement.appendChild(host);

  const closeBtn = shadow.querySelector(".rt-overlay-close");
  const focusable = () =>
    /** @type {HTMLElement[]} */ ([
      ...shadow.querySelectorAll("button, a[href], [tabindex]:not([tabindex='-1'])"),
    ]);
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    host.remove();
  };
  const onKey = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    const items = focusable();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = shadow.activeElement;
    if (event.shiftKey && (active === first || !active)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };
  closeBtn?.addEventListener("click", close);
  document.addEventListener("keydown", onKey, true);
  closeBtn?.focus();
}
