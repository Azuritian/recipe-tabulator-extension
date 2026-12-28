import { applyI18n } from "../lib/i18n.js";

applyI18n();
document.title = chrome.i18n.getMessage("privacyTitle") || "Privacy policy";
