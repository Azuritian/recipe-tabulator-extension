/**
 * Thin wrapper around chrome.i18n so UI code never hard-codes copy.
 * @param {string} key
 * @param {string | string[]} [substitutions]
 * @returns {string}
 */
export function t(key, substitutions) {
  const message = chrome.i18n.getMessage(key, substitutions);
  return message || key;
}

/**
 * Apply data-i18n attributes: text content or attr via data-i18n-attr.
 * Example: <button data-i18n="popupExtract"></button>
 * Example: <input data-i18n="extName" data-i18n-attr="placeholder" />
 */
export function applyI18n(root = document) {
  for (const el of root.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    if (!key) continue;
    const text = t(key);
    const attr = el.getAttribute("data-i18n-attr");
    if (attr) {
      el.setAttribute(attr, text);
    } else {
      el.textContent = text;
    }
  }
}
