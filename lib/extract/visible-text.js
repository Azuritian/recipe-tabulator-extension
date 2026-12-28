/**
 * Visible-text helpers for recipe fallback extraction.
 */

const NAMED_HTML_ENTITIES = {
  amp: "&",
  apos: "'",
  deg: "\u00b0",
  gt: ">",
  hellip: "\u2026",
  ldquo: "\u201c",
  lsquo: "\u2018",
  lt: "<",
  mdash: "\u2014",
  nbsp: "\u00a0",
  ndash: "\u2013",
  quot: '"',
  rdquo: "\u201d",
  rsquo: "\u2019",
};

/**
 * Turn HTML character references into text. Two passes so `&amp;#39;`
 * becomes an apostrophe. Leaves unknown names alone.
 * @param {string} text
 * @returns {string}
 */
export function decodeHtmlEntities(text) {
  let value = String(text ?? "");
  for (let pass = 0; pass < 2; pass += 1) {
    const next = value.replace(
      /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi,
      (full, body) => {
        if (body[0] === "#") {
          const hex = body[1] === "x" || body[1] === "X";
          const codePoint = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
          if (
            !Number.isInteger(codePoint) ||
            codePoint < 0 ||
            codePoint > 0x10ffff ||
            (codePoint >= 0xd800 && codePoint <= 0xdfff)
          ) {
            return full;
          }
          return String.fromCodePoint(codePoint);
        }
        const named = NAMED_HTML_ENTITIES[String(body).toLowerCase()];
        return named === undefined ? full : named;
      },
    );
    if (next === value) break;
    value = next;
  }
  return value;
}

/**
 * Apply an optional character cap.
 * @param {string} text
 * @param {number | null | undefined} textCap
 * @returns {{ text: string, truncated: boolean }}
 */
export function applyTextCap(text, textCap) {
  const source = typeof text === "string" ? text : "";
  if (textCap == null || !Number.isFinite(textCap) || textCap <= 0) {
    return { text: source, truncated: false };
  }
  const cap = Math.floor(textCap);
  if (source.length <= cap) {
    return { text: source, truncated: false };
  }
  return { text: source.slice(0, cap), truncated: true };
}

/**
 * Normalize whitespace in scraped page text.
 * @param {string} text
 * @returns {string}
 */
export function normalizeVisibleText(text) {
  return decodeHtmlEntities(String(text || ""))
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * Heuristic: enough prose to bother sending as a fallback candidate.
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeUsablePageText(text) {
  const normalized = normalizeVisibleText(text);
  if (normalized.length < 80) return false;
  // Prefer pages that mention cooking-ish vocabulary OR are long enough to try.
  if (normalized.length >= 400) return true;
  return /ingredient|instruction|recipe|prep|cook|bake|serves|tablespoon|teaspoon|oven|cup\b/i.test(
    normalized,
  );
}
