/**
 * Settings + API key persistence in chrome.storage.local only.
 * Never log or return settings objects to console helpers without redaction.
 *
 * Each enabled provider keeps its own key, model, and model list. The
 * top-level apiKey / modelId fields always mirror the active provider so
 * existing callers keep working. Legacy Gemini-only blobs (no byProvider)
 * migrate on read.
 */

import { getProvider } from "./llm/index.js";
import { normalizeReasoning } from "./llm/sse.js";

export const SETTINGS_STORAGE_KEY = "rtSettings";

/**
 * @typedef {{
 *   apiKey: string,
 *   modelId: string,
 *   modelOverride: string,
 *   reasoning: 'default' | 'low' | 'medium' | 'high',
 *   cachedModels: { id: string, displayName?: string }[],
 *   modelsFetchedAt: number | null,
 * }} ProviderProfile
 *
 * @typedef {{
 *   providerId: string,
 *   apiKey: string,
 *   modelId: string,
 *   modelOverride: string,
 *   reasoning: 'default' | 'low' | 'medium' | 'high',
 *   textCap: number | null,
 *   showToolsInSteps: boolean,
 *   engine: 'local' | 'model',
 *   providerNoticeAccepted: boolean,
 *   cachedModels: { id: string, displayName?: string }[],
 *   modelsFetchedAt: number | null,
 *   byProvider: { gemini: ProviderProfile, xai: ProviderProfile },
 * }} RtSettings
 */

/** @returns {ProviderProfile} */
export function emptyProviderProfile() {
  return {
    apiKey: "",
    modelId: "",
    modelOverride: "",
    reasoning: "default",
    cachedModels: [],
    modelsFetchedAt: null,
  };
}

/** @returns {RtSettings} */
export function defaultSettings() {
  const gemini = emptyProviderProfile();
  const xai = emptyProviderProfile();
  return {
    providerId: "gemini",
    apiKey: gemini.apiKey,
    modelId: gemini.modelId,
    modelOverride: gemini.modelOverride,
    reasoning: gemini.reasoning,
    textCap: null,
    // Display-only: pills on each step that lists a tool. Default on.
    showToolsInSteps: true,
    engine: "local",
    providerNoticeAccepted: false,
    cachedModels: gemini.cachedModels,
    modelsFetchedAt: gemini.modelsFetchedAt,
    byProvider: { gemini, xai },
  };
}

/**
 * @param {unknown} value
 * @returns {{ id: string, displayName?: string }[]}
 */
function parseModelList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (model) =>
        model &&
        typeof model === "object" &&
        typeof /** @type {{ id?: unknown }} */ (model).id === "string" &&
        /** @type {{ id: string }} */ (model).id,
    )
    .map((model) => {
      const item = /** @type {{ id: string, displayName?: unknown }} */ (model);
      return {
        id: item.id,
        displayName:
          typeof item.displayName === "string" && item.displayName
            ? item.displayName
            : item.id,
      };
    });
}

/**
 * Score gemini-*-flash ids so the newest flash text model wins.
 * Non-flash ids score as -1.
 * @param {string} id
 * @returns {number}
 */
export function flashModelScore(id) {
  const lower = String(id || "").toLowerCase();
  if (!/gemini-.*flash/.test(lower)) return -1;
  // Exclude specialized flash variants that are not general text chat.
  if (/tts|image|embed|lyria|music|deep[-_]?research/.test(lower)) return -1;
  const versionMatch = lower.match(/gemini-(\d+(?:\.\d+)?)/);
  const version = versionMatch ? Number(versionMatch[1]) : 0;
  let score = Number.isFinite(version) ? version * 100 : 0;
  if (/latest/.test(lower)) score += 3;
  if (/preview/.test(lower)) score += 2;
  if (/lite/.test(lower)) score -= 1;
  return score;
}

/**
 * Prefer the stable gemini-flash-latest alias when listed; else newest flash;
 * otherwise leave unset so the user picks.
 * @param {{ id: string, displayName?: string }[]} models
 * @returns {string}
 */
export function preferDefaultModelId(models) {
  const list = Array.isArray(models) ? models : [];
  if (list.some((model) => model && model.id === "gemini-flash-latest")) {
    return "gemini-flash-latest";
  }
  /** @type {{ id: string, score: number }[]} */
  const flash = [];
  for (const model of list) {
    if (!model || typeof model.id !== "string" || !model.id) continue;
    const score = flashModelScore(model.id);
    if (score >= 0) flash.push({ id: model.id, score });
  }
  if (flash.length === 0) return "";
  flash.sort((a, b) => b.score - a.score || b.id.localeCompare(a.id));
  return flash[0].id;
}

/**
 * Prefer the current flagship Grok chat model when the account lists it.
 * @param {{ id: string, displayName?: string }[]} models
 * @returns {string}
 */
export function preferGrokModelId(models) {
  const list = Array.isArray(models) ? models : [];
  const ids = list
    .map((model) => (model && typeof model.id === "string" ? model.id : ""))
    .filter(Boolean);
  const preferred = ["grok-4.7", "grok-4.6", "grok-4.5", "grok-4.3"];
  for (const id of preferred) {
    if (ids.includes(id)) return id;
  }
  return ids.find((id) => /^grok/i.test(id)) || ids[0] || "";
}

/**
 * @param {string} providerId
 * @param {{ id: string, displayName?: string }[]} models
 * @returns {string}
 */
export function preferProviderModelId(providerId, models) {
  if (providerId === "xai") return preferGrokModelId(models);
  return preferDefaultModelId(models);
}

/**
 * @param {unknown} raw
 * @param {string} providerId
 * @returns {ProviderProfile}
 */
function parseProfile(raw, providerId) {
  const base = emptyProviderProfile();
  if (!raw || typeof raw !== "object") return base;
  const src = /** @type {Record<string, unknown>} */ (raw);

  const apiKey = typeof src.apiKey === "string" ? src.apiKey : "";
  const modelOverride =
    typeof src.modelOverride === "string" ? src.modelOverride.trim() : "";
  const reasoning = normalizeReasoning(src.reasoning);
  let modelId = typeof src.modelId === "string" ? src.modelId.trim() : "";
  let cachedModels = parseModelList(src.cachedModels);
  let modelsFetchedAt =
    typeof src.modelsFetchedAt === "number" && Number.isFinite(src.modelsFetchedAt)
      ? src.modelsFetchedAt
      : null;
  // A stored modelsFromFallback cache was a curated catalog. Drop it.
  if (src.modelsFromFallback === true) {
    cachedModels = [];
    modelsFetchedAt = null;
  }

  if (
    cachedModels.length > 0 &&
    (!modelId || !cachedModels.some((model) => model.id === modelId))
  ) {
    modelId = preferProviderModelId(providerId, cachedModels);
  }

  return {
    apiKey,
    modelId,
    modelOverride,
    reasoning,
    cachedModels,
    modelsFetchedAt,
  };
}

/**
 * @param {string} providerId
 * @returns {providerId is "gemini" | "xai"}
 */
function isEnabledProvider(providerId) {
  const provider = getProvider(providerId);
  return Boolean(provider && provider.enabled);
}

/**
 * Normalize unknown storage payload into RtSettings.
 * @param {unknown} raw
 * @returns {RtSettings}
 */
export function normalizeSettings(raw) {
  const base = defaultSettings();
  if (!raw || typeof raw !== "object") return base;
  const src = /** @type {Record<string, unknown>} */ (raw);

  let providerId =
    typeof src.providerId === "string" && src.providerId
      ? src.providerId
      : base.providerId;
  if (!isEnabledProvider(providerId)) providerId = "gemini";

  const hasByProvider =
    src.byProvider && typeof src.byProvider === "object" && !Array.isArray(src.byProvider);
  const stored = hasByProvider
    ? /** @type {Record<string, unknown>} */ (src.byProvider)
    : null;

  /** @type {ProviderProfile} */
  const gemini = stored
    ? parseProfile(stored.gemini, "gemini")
    : providerId === "gemini"
      ? parseProfile(src, "gemini")
      : emptyProviderProfile();
  /** @type {ProviderProfile} */
  const xai = stored
    ? parseProfile(stored.xai, "xai")
    : providerId === "xai"
      ? parseProfile(src, "xai")
      : emptyProviderProfile();

  // Top-level fields are the latest edit for the active provider.
  const profiles = {
    gemini: providerId === "gemini" ? parseProfile(src, "gemini") : gemini,
    xai: providerId === "xai" ? parseProfile(src, "xai") : xai,
  };
  const active = profiles[providerId];

  let textCap = null;
  if (typeof src.textCap === "number" && Number.isFinite(src.textCap) && src.textCap > 0) {
    textCap = Math.floor(src.textCap);
  }

  const showToolsInSteps =
    src.showToolsInSteps === undefined ? true : Boolean(src.showToolsInSteps);
  const anyKey = Boolean(profiles.gemini.apiKey || profiles.xai.apiKey);
  const engine =
    src.engine === "local" || src.engine === "model"
      ? src.engine
      : anyKey
        ? "model"
        : "local";

  return {
    providerId,
    apiKey: active.apiKey,
    modelId: active.modelId,
    modelOverride: active.modelOverride,
    reasoning: active.reasoning,
    textCap,
    showToolsInSteps,
    engine,
    providerNoticeAccepted: src.providerNoticeAccepted === true,
    cachedModels: active.cachedModels,
    modelsFetchedAt: active.modelsFetchedAt,
    byProvider: profiles,
  };
}

/**
 * Point the active fields at another provider without dropping the rest.
 * @param {RtSettings | unknown} settings
 * @param {string} providerId
 * @returns {RtSettings}
 */
export function activateProvider(settings, providerId) {
  const current = normalizeSettings(settings);
  const requested = typeof providerId === "string" ? providerId : "";
  const nextId = isEnabledProvider(requested) ? requested : "gemini";
  const profile = current.byProvider[nextId === "xai" ? "xai" : "gemini"];
  return normalizeSettings({
    ...current,
    providerId: nextId,
    apiKey: profile.apiKey,
    modelId: profile.modelId,
    modelOverride: profile.modelOverride,
    reasoning: profile.reasoning,
    cachedModels: profile.cachedModels,
    modelsFetchedAt: profile.modelsFetchedAt,
    byProvider: current.byProvider,
  });
}

/**
 * Safe view of settings for logging/tests — never includes a raw key.
 * @param {RtSettings} settings
 * @returns {Record<string, unknown>}
 */
export function toLoggableSettings(settings) {
  const normalized = normalizeSettings(settings);
  /**
   * @param {string} apiKey
   * @returns {string}
   */
  function mask(apiKey) {
    return apiKey ? `[redacted:last4=${apiKeyLast4(apiKey)}]` : "";
  }
  return {
    providerId: normalized.providerId,
    apiKey: mask(normalized.apiKey),
    modelId: normalized.modelId,
    modelOverride: normalized.modelOverride,
    reasoning: normalized.reasoning,
    textCap: normalized.textCap,
    showToolsInSteps: normalized.showToolsInSteps,
    engine: normalized.engine,
    providerNoticeAccepted: normalized.providerNoticeAccepted,
    cachedModelCount: normalized.cachedModels.length,
    modelsFetchedAt: normalized.modelsFetchedAt,
    byProvider: {
      gemini: mask(normalized.byProvider.gemini.apiKey),
      xai: mask(normalized.byProvider.xai.apiKey),
    },
  };
}

/**
 * @param {string} apiKey
 * @returns {string}
 */
export function apiKeyLast4(apiKey) {
  if (!apiKey || typeof apiKey !== "string") return "";
  const trimmed = apiKey.trim();
  if (trimmed.length <= 4) return trimmed;
  return trimmed.slice(-4);
}

/**
 * True when the user has a verified, non-empty model list from listModels.
 * @param {RtSettings | { apiKey?: string, cachedModels?: { id: string }[] }} settings
 */
export function hasVerifiedModels(settings) {
  return (
    Boolean(settings.apiKey) &&
    Array.isArray(settings.cachedModels) &&
    settings.cachedModels.length > 0
  );
}

/**
 * Merge a freshly listed model catalog into settings, keeping the prior
 * selection when it is still available.
 * @param {RtSettings} settings
 * @param {{ id: string, displayName?: string }[]} models
 * @param {{ fetchedAt?: number }} [opts]
 * @returns {RtSettings}
 */
export function mergeListedModels(settings, models, opts = {}) {
  const base = normalizeSettings(settings);
  const list = Array.isArray(models)
    ? models
        .filter((model) => model && typeof model.id === "string" && model.id)
        .map((model) => ({
          id: model.id,
          displayName:
            typeof model.displayName === "string" && model.displayName
              ? model.displayName
              : model.id,
        }))
    : [];
  const fetchedAt =
    typeof opts.fetchedAt === "number" && Number.isFinite(opts.fetchedAt)
      ? opts.fetchedAt
      : Date.now();
  const priorId = typeof base.modelId === "string" ? base.modelId.trim() : "";
  const modelId =
    priorId && list.some((model) => model.id === priorId)
      ? priorId
      : preferProviderModelId(base.providerId, list);

  return normalizeSettings({
    ...base,
    cachedModels: list,
    modelsFetchedAt: list.length > 0 ? fetchedAt : null,
    modelId,
  });
}

/**
 * @param {typeof chrome.storage} [storageAreaHost]
 * @returns {Promise<RtSettings>}
 */
/**
 * Drop one provider's key and its cached model list. Other providers stay.
 * @param {RtSettings | unknown} settings
 * @param {string} providerId
 * @returns {RtSettings}
 */
export function clearProviderKey(settings, providerId) {
  const current = normalizeSettings(settings);
  const id = providerId === "xai" ? "xai" : "gemini";
  const cleared = {
    ...current.byProvider[id],
    apiKey: "",
    modelId: "",
    cachedModels: [],
    modelsFetchedAt: null,
  };
  const byProvider = { ...current.byProvider, [id]: cleared };
  /** @type {RtSettings} */
  const next = { ...current, byProvider };
  if (current.providerId === id) {
    next.apiKey = "";
    next.modelId = "";
    next.cachedModels = [];
    next.modelsFetchedAt = null;
  }
  return normalizeSettings(next);
}

export async function getSettings(storageAreaHost = chrome.storage) {
  const result = await storageAreaHost.local.get(SETTINGS_STORAGE_KEY);
  return normalizeSettings(result[SETTINGS_STORAGE_KEY]);
}

/**
 * Persist settings. Caller must already have validated a new key when required.
 * @param {RtSettings} settings
 * @param {typeof chrome.storage} [storageAreaHost]
 */
export async function saveSettings(settings, storageAreaHost = chrome.storage) {
  let normalized = normalizeSettings(settings);
  if (!isEnabledProvider(normalized.providerId)) {
    normalized = activateProvider(normalized, "gemini");
  }
  const stored = settingsForStorage(normalized);
  await storageAreaHost.local.set({ [SETTINGS_STORAGE_KEY]: stored });
  return normalized;
}

/**
 * Drop legacy sample/mock troubleshooting keys when persisting.
 * @param {RtSettings} settings
 * @returns {Record<string, unknown>}
 */
function settingsForStorage(settings) {
  const copy = /** @type {Record<string, unknown>} */ ({ ...settings });
  delete copy.useSampleRecipe;
  delete copy.useMockLlm;
  return copy;
}

/**
 * Merge patch onto current settings and save.
 * @param {Partial<RtSettings>} patch
 * @param {typeof chrome.storage} [storageAreaHost]
 */
export async function updateSettings(patch, storageAreaHost = chrome.storage) {
  const current = await getSettings(storageAreaHost);
  return saveSettings({ ...current, ...patch }, storageAreaHost);
}

/**
 * In-memory chrome.storage.local stand-in for unit tests.
 * @returns {typeof chrome.storage}
 */
export function createMemoryStorage() {
  /** @type {Record<string, unknown>} */
  const data = {};
  return {
    local: {
      async get(keys) {
        if (keys == null) return { ...data };
        if (typeof keys === "string") {
          return { [keys]: data[keys] };
        }
        if (Array.isArray(keys)) {
          /** @type {Record<string, unknown>} */
          const out = {};
          for (const key of keys) out[key] = data[key];
          return out;
        }
        /** @type {Record<string, unknown>} */
        const out = {};
        for (const [key, value] of Object.entries(keys)) {
          out[key] = key in data ? data[key] : value;
        }
        return out;
      },
      async set(items) {
        Object.assign(data, items);
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const key of list) delete data[key];
      },
      async clear() {
        for (const key of Object.keys(data)) delete data[key];
      },
    },
  };
}
