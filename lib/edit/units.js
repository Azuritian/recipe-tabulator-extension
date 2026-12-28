/**
 * Closed unit list and within-family conversion.
 * Volume conversions among tsp, tbsp, fl oz, and cup stay exact.
 * Cross-family changes (cup to gram) do not convert.
 */

/** @typedef {"volume" | "weight" | "count" | "taste" | "custom"} UnitFamily */

/**
 * Dropdown order. Blank is a counted item with no unit word.
 * @type {readonly string[]}
 */
export const UNIT_OPTIONS = Object.freeze([
  "",
  "each",
  "pinch",
  "to taste",
  "tsp",
  "tbsp",
  "cup",
  "fl oz",
  "ml",
  "l",
  "g",
  "kg",
  "oz",
  "lb",
  "clove",
  "slice",
  "can",
  "bunch",
  "pack",
]);

/** @type {Record<string, string>} */
const ALIASES = {
  each: "each",
  pinch: "pinch",
  pinches: "pinch",
  "to taste": "to taste",
  taste: "to taste",
  tsp: "tsp",
  teaspoon: "tsp",
  teaspoons: "tsp",
  tbsp: "tbsp",
  tablespoon: "tbsp",
  tablespoons: "tbsp",
  cup: "cup",
  cups: "cup",
  c: "cup",
  "fl oz": "fl oz",
  "fluid oz": "fl oz",
  "fluid ounce": "fl oz",
  "fluid ounces": "fl oz",
  floz: "fl oz",
  ml: "ml",
  milliliter: "ml",
  milliliters: "ml",
  millilitre: "ml",
  millilitres: "ml",
  l: "l",
  liter: "l",
  liters: "l",
  litre: "l",
  litres: "l",
  g: "g",
  gram: "g",
  grams: "g",
  kg: "kg",
  kilogram: "kg",
  kilograms: "kg",
  oz: "oz",
  ounce: "oz",
  ounces: "oz",
  lb: "lb",
  lbs: "lb",
  pound: "lb",
  pounds: "lb",
  count: "count",
  counts: "count",
  clove: "clove",
  cloves: "clove",
  slice: "slice",
  slices: "slice",
  can: "can",
  cans: "can",
  bunch: "bunch",
  bunches: "bunch",
  pack: "pack",
  packet: "pack",
  packets: "pack",
};

/** Customary volume, in teaspoons, so cup ↔ tbsp stays an integer ratio. */
const VOLUME_TSP = {
  tsp: 1,
  tbsp: 3,
  "fl oz": 6,
  cup: 48,
};

/** 1 tsp in milliliters. Metric volume converts through this. */
const ML_PER_TSP = 4.92892159375;

const VOLUME_ML = {
  ml: 1,
  l: 1000,
};

/** Weight in ounces so lb ↔ oz stays 16. */
const WEIGHT_OZ = {
  oz: 1,
  lb: 16,
};

const GRAMS_PER_OZ = 28.349523125;

const WEIGHT_G = {
  g: 1,
  kg: 1000,
};

/**
 * @param {unknown} unit
 * @returns {string}
 */
export function canonicalUnit(unit) {
  const raw = String(unit ?? "")
    .trim()
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ");
  if (!raw) return "";
  if (Object.prototype.hasOwnProperty.call(ALIASES, raw)) return ALIASES[raw];
  return raw;
}

/**
 * @param {string} unit
 * @returns {UnitFamily}
 */
export function unitFamily(unit) {
  const id = canonicalUnit(unit);
  if (id === "to taste") return "taste";
  if (Object.prototype.hasOwnProperty.call(VOLUME_TSP, id)) return "volume";
  if (Object.prototype.hasOwnProperty.call(VOLUME_ML, id)) return "volume";
  if (Object.prototype.hasOwnProperty.call(WEIGHT_OZ, id)) return "weight";
  if (Object.prototype.hasOwnProperty.call(WEIGHT_G, id)) return "weight";
  if (id === "" || id === "each") return "count";
  if (UNIT_OPTIONS.includes(id)) return "count";
  return "custom";
}

/**
 * True when `value` in `from` can be restated in `to` without asking.
 * Blank and "each" are the same count and convert with factor 1.
 * @param {unknown} from
 * @param {unknown} to
 * @returns {boolean}
 */
export function unitsConvertible(from, to) {
  return convertQuantity(1, from, to) !== null;
}

/**
 * @param {number} value
 * @param {unknown} from
 * @param {unknown} to
 * @returns {number | null}
 */
export function convertQuantity(value, from, to) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const src = canonicalUnit(from);
  const dst = canonicalUnit(to);
  if (src === dst) return value;
  const counts = new Set(["", "each", "count"]);
  if (counts.has(src) && counts.has(dst)) return value;
  const srcMl = toMilliliters(1, src);
  const dstMl = toMilliliters(1, dst);
  if (srcMl !== null && dstMl !== null) return (value * srcMl) / dstMl;
  const srcG = toGrams(1, src);
  const dstG = toGrams(1, dst);
  if (srcG !== null && dstG !== null) return (value * srcG) / dstG;
  return null;
}

/**
 * @param {number} value
 * @param {string} unit canonical
 * @returns {number | null}
 */
function toMilliliters(value, unit) {
  if (Object.prototype.hasOwnProperty.call(VOLUME_TSP, unit)) {
    return value * VOLUME_TSP[/** @type {keyof typeof VOLUME_TSP} */ (unit)] * ML_PER_TSP;
  }
  if (Object.prototype.hasOwnProperty.call(VOLUME_ML, unit)) {
    return value * VOLUME_ML[/** @type {keyof typeof VOLUME_ML} */ (unit)];
  }
  return null;
}

/**
 * @param {number} value
 * @param {string} unit canonical
 * @returns {number | null}
 */
function toGrams(value, unit) {
  if (Object.prototype.hasOwnProperty.call(WEIGHT_OZ, unit)) {
    return value * WEIGHT_OZ[/** @type {keyof typeof WEIGHT_OZ} */ (unit)] * GRAMS_PER_OZ;
  }
  if (Object.prototype.hasOwnProperty.call(WEIGHT_G, unit)) {
    return value * WEIGHT_G[/** @type {keyof typeof WEIGHT_G} */ (unit)];
  }
  return null;
}
