/**
 * The editor and the side panel must read the same unsaved-edit record.
 * Session storage is used when this Chrome has it. Otherwise both use local.
 * @param {{ session?: { get: Function } | null, local?: { get: Function } } | null | undefined} storage
 */
export function handoffArea(storage) {
  return storage?.session || storage?.local || null;
}

/**
 * A saved edit applies to the open side panel only when it names that page.
 * A dashboard edit has no page URL and must not replace another recipe.
 * @param {{ isUserEdited?: unknown, dirty?: unknown, pageUrl?: unknown } | null | undefined} handoff
 * @param {unknown} sessionPageUrl
 * @returns {boolean}
 */
export function handoffAppliesToPage(handoff, sessionPageUrl) {
  if (!handoff || typeof handoff !== "object") return false;
  if (!handoff.isUserEdited || handoff.dirty) return false;
  if (typeof handoff.pageUrl !== "string" || !handoff.pageUrl) return false;
  if (typeof sessionPageUrl === "string" && sessionPageUrl && handoff.pageUrl !== sessionPageUrl) {
    return false;
  }
  return true;
}
