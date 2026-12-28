/**
 * Amount parsing, proportional rescale, and edit warnings.
 * Numbers stay as reduced ratios so 1/3 scales to 2/3, not 0.666.
 * "to taste" never scales. Non-numeric text is kept and left out of the sum.
 */

import { canonicalUnit, convertQuantity } from "./units.js";

/** Matches lib/llm/schema.js amount sums. */
export const AMOUNT_ABS_TOLERANCE = 0.01;

const SUM_REL_TOLERANCE = 1e-6;

/** @typedef {{ n: number, d: number }} Ratio */

/**
 * @typedef {{
 *   kind: "number",
 *   ratio: Ratio,
 *   value: number,
 *   unit: string,
 *   display: string,
 * }} NumericAmount
 *
 * @typedef {{
 *   kind: "range",
 *   low: Ratio,
 *   high: Ratio,
 *   unit: string,
 *   display: string,
 * }} RangeAmount
 *
 * @typedef {{
 *   kind: "taste",
 *   unit: "to taste",
 *   display: "to taste",
 * }} TasteAmount
 *
 * @typedef {{
 *   kind: "text",
 *   text: string,
 *   unit: string,
 *   display: string,
 * }} TextAmount
 *
 * @typedef {NumericAmount | RangeAmount | TasteAmount | TextAmount} ParsedAmount
 *
 * @typedef {{ kind: "unit", from: string, to: string }} UnitConfirm
 */

const VULGAR = {
  "¼": "1/4",
  "½": "1/2",
  "¾": "3/4",
  "⅐": "1/7",
  "⅑": "1/9",
  "⅒": "1/10",
  "⅓": "1/3",
  "⅔": "2/3",
  "⅕": "1/5",
  "⅖": "2/5",
  "⅗": "3/5",
  "⅘": "4/5",
  "⅙": "1/6",
  "⅚": "5/6",
  "⅛": "1/8",
  "⅜": "3/8",
  "⅝": "5/8",
  "⅞": "7/8",
};

/**
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x || 1;
}

/**
 * @param {number} n
 * @param {number} d
 * @returns {Ratio | null}
 */
function ratio(n, d) {
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) return null;
  const sign = n < 0 !== d < 0 ? -1 : 1;
  const an = Math.abs(n);
  const ad = Math.abs(d);
  const divisor = gcd(an, ad);
  return { n: (sign * an) / divisor, d: ad / divisor };
}

/**
 * @param {Ratio} left
 * @param {Ratio} right
 * @returns {Ratio | null}
 */
function mul(left, right) {
  return ratio(left.n * right.n, left.d * right.d);
}

/**
 * @param {Ratio} left
 * @param {Ratio} right
 * @returns {Ratio | null}
 */
function add(left, right) {
  return ratio(left.n * right.d + right.n * left.d, left.d * right.d);
}

/**
 * @param {Ratio} left
 * @param {Ratio} right
 * @returns {Ratio | null}
 */
function sub(left, right) {
  return ratio(left.n * right.d - right.n * left.d, left.d * right.d);
}

/**
 * @param {Ratio} left
 * @param {Ratio} right
 * @returns {Ratio | null}
 */
function div(left, right) {
  if (right.n === 0) return null;
  return ratio(left.n * right.d, left.d * right.n);
}

/**
 * @param {Ratio} value
 * @returns {number}
 */
function ratioValue(value) {
  return value.n / value.d;
}

/**
 * Recognize a cooking fraction already stored as a float.
 * @param {number} value
 * @returns {Ratio}
 */
function floatToRatio(value) {
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  for (let d = 1; d <= 16; d += 1) {
    const n = Math.round(abs * d);
    if (Math.abs(abs - n / d) <= 1e-6) {
      return ratio(sign * n, d) || { n: 0, d: 1 };
    }
  }
  const rounded = Math.round(abs * 1e6) / 1e6;
  const text = String(rounded);
  const [whole, frac = ""] = text.split(".");
  const denom = 10 ** frac.length;
  const numer = Number(whole) * denom + Number(frac || 0);
  return ratio(sign * numer, denom) || { n: 0, d: 1 };
}

/**
 * @param {Ratio} value
 * @returns {string}
 */
export function formatRatio(value) {
  const sign = value.n < 0 ? "-" : "";
  const whole = Math.trunc(Math.abs(value.n) / value.d);
  const rem = Math.abs(value.n) % value.d;
  if (rem === 0) return `${sign}${whole}`;
  if (value.d > 16) {
    const rounded = Math.round(ratioValue(value) * 1000) / 1000;
    return String(rounded);
  }
  const frac = `${rem}/${value.d}`;
  return whole ? `${sign}${whole} ${frac}` : `${sign}${frac}`;
}

/**
 * @param {string} qty
 * @param {string} unit canonical
 * @returns {string}
 */
function withUnit(qty, unit) {
  if (!qty) return unit === "to taste" ? "to taste" : qty;
  return unit ? `${qty} ${unit}` : qty;
}

/**
 * @param {string} text
 * @returns {string}
 */
function expandVulgar(text) {
  let next = text;
  for (const [mark, replacement] of Object.entries(VULGAR)) {
    next = next.replaceAll(mark, ` ${replacement}`);
  }
  return next.replace(/\s+/g, " ").trim();
}

/**
 * @param {string} token
 * @returns {Ratio | null}
 */
function parseNumberToken(token) {
  const text = token.trim();
  const mixed = text.match(/^(-?\d+)\s+(\d+)\s*\/\s*(\d+)$/);
  if (mixed) {
    const whole = ratio(Number(mixed[1]), 1);
    const frac = ratio(Number(mixed[2]), Number(mixed[3]));
    if (!whole || !frac) return null;
    const sign = whole.n < 0 ? -1 : 1;
    return ratio(sign * (Math.abs(whole.n) * frac.d + frac.n), frac.d);
  }
  const frac = text.match(/^(-?\d+)\s*\/\s*(\d+)$/);
  if (frac) return ratio(Number(frac[1]), Number(frac[2]));
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return floatToRatio(Number(text));
  return null;
}

/**
 * @param {string} text
 * @returns {{ low: Ratio, high: Ratio } | null}
 */
/**
 * "1-1/2" and "1-½" are mixed numbers. "1-2" stays a range.
 * @param {string} text
 * @returns {Ratio | null}
 */
function parseMixedHyphen(text) {
  const match = text.match(/^(-?\d+)\s*-\s*(\d+\s*\/\s*\d+)$/);
  if (!match) return null;
  return parseNumberToken(`${match[1]} ${match[2]}`);
}

function parseRange(text) {
  const match = text.match(/^(.+?)\s*(?:–|—|-|to)\s*(.+)$/i);
  if (!match) return null;
  const low = parseNumberToken(match[1]);
  const high = parseNumberToken(match[2]);
  if (!low || !high) return null;
  return { low, high };
}

/**
 * @param {Ratio} value
 * @param {string} unit canonical
 * @returns {NumericAmount}
 */
function numberAmount(value, unit) {
  const reduced = ratio(value.n, value.d) || { n: 0, d: 1 };
  return {
    kind: "number",
    ratio: reduced,
    value: ratioValue(reduced),
    unit,
    display: withUnit(formatRatio(reduced), unit),
  };
}

/**
 * @param {Ratio} low
 * @param {Ratio} high
 * @param {string} unit
 * @returns {RangeAmount}
 */
function rangeAmount(low, high, unit) {
  const left = ratio(low.n, low.d) || { n: 0, d: 1 };
  const right = ratio(high.n, high.d) || { n: 0, d: 1 };
  const qty = `${formatRatio(left)} to ${formatRatio(right)}`;
  return { kind: "range", low: left, high: right, unit, display: withUnit(qty, unit) };
}

/**
 * @param {string} unit
 * @returns {TasteAmount}
 */
function tasteAmount() {
  return { kind: "taste", unit: "to taste", display: "to taste" };
}

/**
 * Parse the amount field. The unit dropdown is separate.
 * A blank unit is a counted item. Unit "to taste" is never numeric.
 * @param {unknown} text
 * @param {unknown} [unit]
 * @returns {ParsedAmount}
 */
export function parseAmount(text, unit) {
  const canonical = canonicalUnit(unit);
  if (canonical === "to taste") return tasteAmount();
  const raw = expandVulgar(String(text ?? ""));
  if (/^to taste$/i.test(raw)) return tasteAmount();
  if (!raw) return { kind: "text", text: "", unit: canonical, display: "" };
  const mixed = parseMixedHyphen(raw);
  if (mixed) return numberAmount(mixed, canonical);
  const range = parseRange(raw);
  if (range) return rangeAmount(range.low, range.high, canonical);
  const qty = parseNumberToken(raw);
  if (qty) return numberAmount(qty, canonical);
  return { kind: "text", text: raw, unit: canonical, display: raw };
}

/**
 * @param {unknown} amount
 * @returns {ParsedAmount}
 */
export function fromPayloadAmount(amount) {
  if (!amount || typeof amount !== "object") return parseAmount("", "");
  const record = /** @type {{ value?: unknown, unit?: unknown, display?: unknown }} */ (amount);
  const unit = canonicalUnit(record.unit);
  const display = typeof record.display === "string" ? record.display.trim() : "";
  if (unit === "to taste" || /^to taste$/i.test(display)) return tasteAmount();
  const stripped = stripKnownUnit(display, unit);
  const fromDisplay = stripped ? parseAmount(stripped, unit) : null;
  if (fromDisplay && fromDisplay.kind !== "text") return fromDisplay;
  if (typeof record.value === "number" && Number.isFinite(record.value)) {
    return numberAmount(floatToRatio(record.value), unit);
  }
  if (display) return { kind: "text", text: display, unit, display };
  return { kind: "text", text: "", unit, display: "" };
}

/**
 * Payload shape. Ranges and text omit `value` so validation stays display-only.
 * Counted items keep `unit: ""`.
 * @param {ParsedAmount} amount
 * @returns {{ value?: number, unit: string, display: string }}
 */
export function toPayloadAmount(amount) {
  if (amount.kind === "number") {
    return { value: amount.value, unit: amount.unit, display: amount.display };
  }
  return { unit: amount.unit, display: amount.display };
}

/**
 * @param {string} display
 * @param {string} unit canonical
 * @returns {string}
 */
function stripKnownUnit(display, unit) {
  if (!display) return "";
  if (!unit) return display;
  const escaped = unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const plural = new RegExp(`\\s+${escaped}s?$`, "i");
  return display.replace(plural, "").trim();
}

/**
 * @param {ParsedAmount} amount
 * @param {Ratio} lowFactor
 * @param {Ratio} highFactor
 * @returns {ParsedAmount}
 */
function scaleEnds(amount, lowFactor, highFactor) {
  if (amount.kind === "taste" || amount.kind === "text") return amount;
  const same = lowFactor.n * highFactor.d === highFactor.n * lowFactor.d;
  if (amount.kind === "number") {
    if (!same) return amount;
    const next = mul(amount.ratio, lowFactor);
    return next ? numberAmount(next, amount.unit) : amount;
  }
  if (amount.kind === "range") {
    const low = mul(amount.low, lowFactor);
    const high = mul(amount.high, highFactor);
    if (!low || !high) return amount;
    return rangeAmount(low, high, amount.unit);
  }
  throw new Error(`unexpected amount ${amount.kind}`);
}

/**
 * @param {ParsedAmount} amount
 * @param {string} unit canonical
 * @returns {ParsedAmount | null}
 */
function convertAmount(amount, unit) {
  if (amount.kind === "taste" || amount.kind === "text") return amount;
  if (amount.kind === "number") {
    const value = convertQuantity(amount.value, amount.unit, unit);
    if (value === null) return null;
    return numberAmount(floatToRatio(value), unit);
  }
  if (amount.kind === "range") {
    const low = convertQuantity(ratioValue(amount.low), amount.unit, unit);
    const high = convertQuantity(ratioValue(amount.high), amount.unit, unit);
    if (low === null || high === null) return null;
    return rangeAmount(floatToRatio(low), floatToRatio(high), unit);
  }
  throw new Error(`unexpected amount ${amount.kind}`);
}

/**
 * @param {ParsedAmount} amount
 * @returns {Ratio | null}
 */
function scalarRatio(amount) {
  if (amount.kind !== "number") return null;
  return amount.ratio;
}

/**
 * Editing a total rescales partials by the same factor.
 * A unit change converts first. An impossible conversion asks and changes nothing.
 * @param {ParsedAmount} before
 * @param {ParsedAmount} after
 * @param {ParsedAmount[]} partials
 * @returns {{ partials: ParsedAmount[], confirm: UnitConfirm | null, scaled: boolean }}
 */
export function rescalePartials(before, after, partials) {
  const original = partials.map((partial) => partial);
  if (before.kind === "taste" || after.kind === "taste") {
    return { partials: original, confirm: null, scaled: false };
  }
  if (before.kind === "text" || after.kind === "text") {
    return { partials: original, confirm: null, scaled: false };
  }

  const nextUnit = after.unit;
  if (before.unit !== nextUnit) {
    const probe = convertQuantity(1, before.unit, nextUnit);
    if (probe === null) {
      return {
        partials: original,
        confirm: { kind: "unit", from: before.unit, to: nextUnit },
        scaled: false,
      };
    }
  }

  /** @type {ParsedAmount[]} */
  const converted = [];
  for (const partial of partials) {
    if (partial.kind === "taste" || partial.kind === "text") {
      converted.push(partial);
      continue;
    }
    const next = convertAmount(partial, nextUnit);
    if (!next) {
      return {
        partials: original,
        confirm: { kind: "unit", from: partial.unit || before.unit, to: nextUnit },
        scaled: false,
      };
    }
    converted.push(next);
  }

  const factors = scaleFactors(before, after);
  if (!factors) return { partials: converted, confirm: null, scaled: false };
  return {
    partials: converted.map((partial) => scaleEnds(partial, factors.low, factors.high)),
    confirm: null,
    scaled: true,
  };
}

/**
 * Low and high factors of the new total over the old one, in the new unit.
 * A single amount uses the same factor for both. A zero old total does not scale.
 * @param {ParsedAmount} before
 * @param {ParsedAmount} after
 * @returns {{ low: Ratio, high: Ratio } | null}
 */
function scaleFactors(before, after) {
  if (before.kind === "number" && after.kind === "number") {
    if (before.ratio.n === 0) return null;
    const beforeInNext = convertAmount(before, after.unit);
    if (!beforeInNext || beforeInNext.kind !== "number" || beforeInNext.ratio.n === 0) return null;
    const factor = div(after.ratio, beforeInNext.ratio);
    return factor ? { low: factor, high: factor } : null;
  }
  if (before.kind === "range" && after.kind === "range") {
    const oldLow = convertQuantity(ratioValue(before.low), before.unit, after.unit);
    const oldHigh = convertQuantity(ratioValue(before.high), before.unit, after.unit);
    if (oldLow === null || oldHigh === null || oldLow === 0 || oldHigh === 0) return null;
    const low = div(after.low, floatToRatio(oldLow));
    const high = div(after.high, floatToRatio(oldHigh));
    if (!low || !high) return null;
    return { low, high };
  }
  return null;
}

/**
 * Keep the number and switch the unit after the cook confirms an impossible conversion.
 * @param {ParsedAmount} amount
 * @param {unknown} unit
 * @returns {ParsedAmount}
 */
export function assignUnit(amount, unit) {
  const next = canonicalUnit(unit);
  if (next === "to taste") return tasteAmount();
  if (amount.kind === "number") return numberAmount(amount.ratio, next);
  if (amount.kind === "range") return rangeAmount(amount.low, amount.high, next);
  if (amount.kind === "taste") return tasteAmount();
  return { ...amount, unit: next };
}

/**
 * @param {number} left
 * @param {number} right
 * @returns {boolean}
 */
function amountsClose(left, right) {
  const diff = Math.abs(left - right);
  return diff <= AMOUNT_ABS_TOLERANCE || diff <= Math.abs(right) * SUM_REL_TOLERANCE;
}

/**
 * @param {ParsedAmount} amount
 * @returns {number | null}
 */
function numericValue(amount) {
  if (amount.kind === "number") return amount.value;
  return null;
}

/**
 * Warnings a cook can see after an amount edit.
 * Text amounts are reported and left out of the sum.
 * @param {ParsedAmount} total
 * @param {ParsedAmount[]} partials
 * @param {{ wholeUse?: boolean }} [opts]
 * @returns {string[]}
 */
export function amountWarnings(total, partials, opts = {}) {
  /** @type {string[]} */
  const warnings = [];
  const wholeUse = Boolean(opts.wholeUse);
  const active = partials.filter((partial) => partial.kind !== "taste");
  if (wholeUse && active.length > 0) warnings.push("blank_with_partial");

  let nonNumeric = false;
  let nonPositive = false;
  let exceeds = false;
  /** @type {number[]} */
  const values = [];

  for (const partial of partials) {
    if (partial.kind === "taste") continue;
    if (partial.kind === "text") {
      nonNumeric = true;
      continue;
    }
    if (partial.kind === "range") {
      const high = ratioValue(partial.high);
      const low = ratioValue(partial.low);
      if (low <= 0 || high <= 0) nonPositive = true;
      if (total.kind === "number" && high - total.value > AMOUNT_ABS_TOLERANCE) exceeds = true;
      if (total.kind === "range" && high - ratioValue(total.high) > AMOUNT_ABS_TOLERANCE) {
        exceeds = true;
      }
      continue;
    }
    if (partial.kind === "number") {
      if (partial.value <= 0) nonPositive = true;
      if (total.kind === "number" && partial.value - total.value > AMOUNT_ABS_TOLERANCE) {
        exceeds = true;
      }
      values.push(partial.value);
    }
  }

  if (nonNumeric) warnings.push("non_numeric_amount");
  if (nonPositive) warnings.push("non_positive_amount");
  if (exceeds) warnings.push("partial_exceeds_total");

  if (!wholeUse && total.kind === "number" && values.length > 0) {
    const sum = values.reduce((totalSum, value) => totalSum + value, 0);
    if (!amountsClose(sum, total.value)) warnings.push("amount_sum_mismatch");
  }
  if (!wholeUse && total.kind === "range" && values.length > 0) {
    const sum = values.reduce((totalSum, value) => totalSum + value, 0);
    const low = ratioValue(total.low);
    const high = ratioValue(total.high);
    if (sum + AMOUNT_ABS_TOLERANCE < low || sum - AMOUNT_ABS_TOLERANCE > high) {
      warnings.push("amount_sum_mismatch");
    }
  }
  return warnings;
}

/**
 * @param {ParsedAmount[]} partials
 * @returns {number}
 */
/**
 * Total minus numeric partials, in the total's unit.
 * Text partials are ignored. Returns null when the total is not numeric
 * or a partial cannot be converted.
 * @param {ParsedAmount} total
 * @param {ParsedAmount[]} partials
 * @returns {NumericAmount | null}
 */
export function remainingNumeric(total, partials) {
  if (total.kind !== "number") return null;
  let sum = ratio(0, 1);
  if (!sum) return null;
  for (const partial of partials) {
    if (partial.kind === "taste" || partial.kind === "text") continue;
    if (partial.kind === "range") return null;
    const converted = convertAmount(partial, total.unit);
    if (!converted || converted.kind !== "number") return null;
    const next = add(sum, converted.ratio);
    if (!next) return null;
    sum = next;
  }
  const left = sub(total.ratio, sum);
  return left ? numberAmount(left, total.unit) : null;
}

/**
 * True when the partials already account for the whole total, including both
 * ends of a range. A later edit of that total can rescale them.
 * @param {ParsedAmount} total
 * @param {ParsedAmount[]} partials
 * @returns {boolean}
 */
export function partialsMatchTotal(total, partials) {
  const active = partials.filter((partial) => partial.kind === "number" || partial.kind === "range");
  if (!active.length) return false;
  if (total.kind === "number") {
    if (active.some((partial) => partial.kind !== "number")) return false;
    const sum = active.reduce((totalSum, partial) => totalSum + partial.value, 0);
    return Math.abs(sum - total.value) <= AMOUNT_ABS_TOLERANCE;
  }
  if (total.kind === "range") {
    if (active.some((partial) => partial.kind !== "range")) return false;
    const low = active.reduce((totalSum, partial) => totalSum + ratioValue(partial.low), 0);
    const high = active.reduce((totalSum, partial) => totalSum + ratioValue(partial.high), 0);
    return (
      Math.abs(low - ratioValue(total.low)) <= AMOUNT_ABS_TOLERANCE &&
      Math.abs(high - ratioValue(total.high)) <= AMOUNT_ABS_TOLERANCE
    );
  }
  return false;
}

/**
 * The amount field still shows the old quantity and only the unit menu changed.
 * Convert that quantity into the new unit instead of keeping the old number.
 * @param {ParsedAmount} before
 * @param {string} typedText
 * @param {unknown} newUnit
 * @returns {ParsedAmount}
 */
export function totalWhenOnlyUnitChanges(before, typedText, newUnit) {
  const typed = String(typedText || "").trim();
  const after = parseAmount(typed, newUnit);
  if ((before.kind !== "number" && before.kind !== "range") || before.unit === after.unit) return after;
  const unitPattern = before.unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const oldQty = before.display.replace(new RegExp(`\\s+${unitPattern}$`), "");
  if (typed !== oldQty) return after;
  if (before.kind === "number") {
    const converted = convertQuantity(before.value, before.unit, newUnit);
    if (converted === null) return after;
    return fromPayloadAmount({ value: converted, unit: canonicalUnit(newUnit), display: "" });
  }
  const low = convertQuantity(ratioValue(before.low), before.unit, newUnit);
  const high = convertQuantity(ratioValue(before.high), before.unit, newUnit);
  if (low === null || high === null) return after;
  return parseAmount(`${formatRatio(floatToRatio(low))} to ${formatRatio(floatToRatio(high))}`, newUnit);
}

/**
 * The cook accepted a unit change that cannot convert. Keep every typed number
 * and only switch the unit, including the total. Do not keep a converted total
 * beside relabeled partials.
 * @param {string} typedText
 * @param {unknown} newUnit
 * @param {ParsedAmount[]} partials
 * @returns {{ total: ParsedAmount, partials: ParsedAmount[] }}
 */
export function amountsAfterConfirmedUnitChange(typedText, newUnit, partials) {
  const total = parseAmount(String(typedText || "").trim(), newUnit);
  return {
    total,
    partials: partials.map((partial) => assignUnit(partial, total.unit)),
  };
}

export function sumNumericPartials(partials) {
  return partials.reduce((sum, partial) => {
    const value = numericValue(partial);
    return value === null ? sum : sum + value;
  }, 0);
}
