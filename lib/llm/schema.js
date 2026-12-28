/**
 * Validate LLM recipe payloads (graph + table).
 */

const AMOUNT_ABS_TOLERANCE = 0.01;

/** Partial-use pills stay about 4–5 words. */
export const PILL_MAX_CHARS = 30;

const PILL_SKIP_WORDS = new Set([
  "and",
  "chile",
  "chiles",
  "chili",
  "chilis",
  "chopped",
  "diced",
  "minced",
  "more",
  "optional",
  "or",
  "packed",
  "removed",
  "seeds",
  "sliced",
  "softened",
  "stems",
  "taste",
  "the",
  "then",
  "to",
]);
const AMOUNT_REL_TOLERANCE = 1e-6;

/** Display strings that look like a quantity range (never average these). */
const RANGE_DISPLAY_RE =
  /(\d+(?:\.\d+)?|\d+\s*\/\s*\d+)\s*[-–—~to]+\s*(\d+(?:\.\d+)?|\d+\s*\/\s*\d+)/i;

/** A step duration ("30 sec", "4–5 min", "½ min"), not an ingredient amount. */
const VULGAR_FRACTIONS = "¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞";
const QUANTITY_NUMBER = `(?:\\d+\\s+)?(?:\\d+\\s*\\/\\s*\\d+|\\d*[${VULGAR_FRACTIONS}]|\\d+(?:\\.\\d+)?)`;
const TIME_NOTE_RE = new RegExp(
  `^(?:about\\s+|approx\\.?\\s+|~)?(?:${QUANTITY_NUMBER})(?:\\s*[-–]\\s*(?:${QUANTITY_NUMBER}))?\\s*(?:seconds?|minutes?|hours?|secs?|mins?|hrs?)\\.?$`,
  "i",
);
const SHARE_UNIT =
  /^(?:cups?|tbsp|tsp|teaspoons?|tablespoons?|oz|ounces?|lb|lbs|pounds?|g|kg|ml|l|liters?|pinch|pinches|cloves?)$/i;

/**
 * True when the cell text is only a step time note.
 * @param {unknown} text
 * @returns {boolean}
 */
export function isTimeNoteText(text) {
  return TIME_NOTE_RE.test(String(text || "").trim());
}

/**
 * A text share of a numeric total: "⅓", "1/2", "1½", "remaining", "rest".
 * A measured display such as "½ cup" is not a share.
 * @param {unknown} text
 * @returns {boolean}
 */
export function isTextShare(text) {
  const display = String(text || "").trim();
  if (/^(?:half|remaining|rest)$/i.test(display)) return true;
  const wordShare = display.match(/^(half|remaining|rest)\s+(\S+)/i);
  if (wordShare) return !SHARE_UNIT.test(wordShare[2]);
  if (new RegExp(`^${QUANTITY_NUMBER}$`, "i").test(display)) {
    return !/^\d+(?:\.\d+)?$/.test(display);
  }
  const named = display.match(new RegExp(`^${QUANTITY_NUMBER}\\s+(.+)$`, "i"));
  if (!named) return false;
  const first = named[1].split(/\s+/)[0];
  return !SHARE_UNIT.test(first);
}

/**
 * How many times the step header says to repeat that column. 1 when it does not.
 * Accepts "repeat 2×", "repeat 2x", "repeat ×12", and other x/× spellings.
 * @param {unknown} label
 * @returns {number}
 */
export function repeatCountFromHeader(label) {
  const text = String(label || "");
  const patterns = [/repeat\s+(\d+)\s*[x×]/i, /repeat\s*[x×]\s*(\d+)/i];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const count = Number(match[1]);
    if (Number.isInteger(count) && count >= 1) return count;
  }
  return 1;
}

/**
 * @typedef {{ value?: number, unit?: string, display?: string }} Amount
 * @typedef {{
 *   version: number,
 *   locale?: string,
 *   error?: string,
 *   recipe?: object,
 *   graph?: object,
 *   table?: object,
 * }} RecipePayload
 *
 * @typedef {{ ok: true, data: RecipePayload }} ValidateOk
 * @typedef {{ ok: false, code: string, error: string, rowId?: string }} ValidateFail
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Setup prep omits phase or uses "setup". Storage bands use "storage".
 * @param {unknown} phase
 * @returns {boolean}
 */
function isAllowedPrepPhase(phase) {
  return phase === undefined || phase === null || phase === "setup" || phase === "storage";
}

/**
 * Models often emit phase: null when the field does not apply.
 * @param {unknown} phase
 * @returns {boolean}
 */
function isOmittedPhase(phase) {
  return phase === undefined || phase === null;
}

/**
 * Make-ahead / leftover bands: kind "prep" with phase "storage".
 * @param {unknown} row
 * @returns {boolean}
 */
export function isStoragePrep(row) {
  return isObject(row) && row.kind === "prep" && row.phase === "storage";
}

/**
 * @param {unknown} amount
 * @returns {boolean}
 */
export function hasNumericAmount(amount) {
  if (!isObject(amount) || typeof amount.value !== "number" || !Number.isFinite(amount.value)) {
    return false;
  }
  // Counted items (eggs) may omit the unit. A present unit must be text.
  if (amount.unit == null) return true;
  return typeof amount.unit === "string";
}

/**
 * @param {unknown} amount
 * @returns {boolean}
 */
export function hasDisplayAmount(amount) {
  return isObject(amount) && typeof amount.display === "string" && amount.display.trim().length > 0;
}

/**
 * @param {unknown} amount
 * @returns {boolean}
 */
export function isRangeAmount(amount) {
  if (!hasDisplayAmount(amount)) return false;
  return RANGE_DISPLAY_RE.test(/** @type {{ display: string }} */ (amount).display);
}

/**
 * Format an amount the same way the renderer does (for label comparisons).
 * @param {unknown} amount
 * @returns {string}
 */
export function formatAmountText(amount) {
  if (!amount || typeof amount !== "object") return "";
  const a = /** @type {{ display?: unknown, value?: unknown, unit?: unknown }} */ (amount);
  if (typeof a.display === "string" && a.display.trim()) return a.display.trim();
  if (typeof a.value === "number" && Number.isFinite(a.value)) {
    const unit = typeof a.unit === "string" ? a.unit.trim() : "";
    return unit ? `${a.value} ${unit}` : String(a.value);
  }
  return "";
}

/**
 * @param {string} text
 * @returns {string}
 */
function normalizeAmountText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when the row label already embeds the total amount (duplicate of formatRowLabel).
 * @param {string} label
 * @param {unknown} totalAmount
 * @returns {boolean}
 */
export function labelEmbedsAmount(label, totalAmount) {
  const total = formatAmountText(totalAmount);
  if (!total) return false;
  const l = normalizeAmountText(label);
  const t = normalizeAmountText(total);
  if (!t || !l) return false;
  if (l.includes(t)) return true;
  // Common parenthetical / trailing forms: "(1 cup)", "— 1 cup", "- 1 cup"
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wrapped = new RegExp(
    `(\\(|\\[|—|-|–|,)\\s*${escaped}\\s*(\\)|\\])?$`,
    "i",
  );
  if (wrapped.test(label.trim())) return true;
  if (hasNumericAmount(totalAmount)) {
    const value = /** @type {Amount} */ (totalAmount).value;
    const unit = /** @type {Amount} */ (totalAmount).unit;
    const unitEsc = String(unit).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const numForm = new RegExp(
      `(\\(|—|-|,)\\s*${value}\\s*${unitEsc}\\s*\\)?`,
      "i",
    );
    if (numForm.test(label)) return true;
  }
  return false;
}

/**
 * Unused-step placeholders only: empty display with an explicit `amount: null`.
 * Empty amount objects (`{ display: "" }`) and bare `{ columnId, display: "" }`
 * cells are participation / whole-use marks, not placeholders.
 * @param {unknown} cell
 * @returns {boolean}
 */
export function isAbsentCell(cell) {
  if (!isObject(cell)) return false;
  const display =
    typeof cell.display === "string" ? cell.display.trim() : "";
  if (display) return false;
  // Explicit amount object (even empty) = whole-use / tool participation mark.
  if (isObject(cell.amount)) return false;
  // Only explicit null is an unused-step placeholder. Missing amount on a bare
  // empty-display cell is treated as a participation mark (common for tools).
  return cell.amount === null;
}

/**
 * @param {number} expected
 * @param {number} actual
 */
/**
 * @param {Record<string, unknown>} row
 * @param {string} code
 */
/**
 * Derived graphs keep steps and rows in separate id spaces (`step:` / `row:`).
 * Graphs saved before that change use the raw table id.
 * @param {Map<string, Record<string, unknown>>} graphNodes
 * @param {unknown} id
 * @param {"step" | "row"} role
 * @returns {Record<string, unknown> | undefined}
 */
function graphNodeFor(graphNodes, id, role) {
  if (typeof id !== "string" || !id) return undefined;
  return graphNodes.get(`${role}:${id}`) || graphNodes.get(id);
}

function flagRowIssue(row, code) {
  if (!Array.isArray(row.issues)) row.issues = [];
  const issues = /** @type {string[]} */ (row.issues);
  if (!issues.includes(code)) issues.push(code);
  // A checker finding means the problem is still in the table the banner draws.
  if (Array.isArray(row.bannerSuppressed)) {
    const hidden = /** @type {string[]} */ (row.bannerSuppressed).filter((item) => item !== code);
    if (hidden.length === 0) delete row.bannerSuppressed;
    else row.bannerSuppressed = hidden;
  }
}

/**
 * Keep `code` on row.issues for validateRecipePayload, collectFindings, and
 * the retabulate follow-up, but do not draw it in the table banner.
 * @param {Record<string, unknown>} row
 * @param {string} code
 */
function suppressBannerIssue(row, code) {
  if (!Array.isArray(row.bannerSuppressed)) row.bannerSuppressed = [];
  const hidden = /** @type {string[]} */ (row.bannerSuppressed);
  if (!hidden.includes(code)) hidden.push(code);
}

function amountsClose(expected, actual) {
  const diff = Math.abs(expected - actual);
  return (
    diff <= AMOUNT_ABS_TOLERANCE ||
    diff <= Math.abs(expected) * AMOUNT_REL_TOLERANCE
  );
}

/**
 * Bare "half"/"remaining"/"rest" without the ingredient name.
 * @param {string} display
 * @param {unknown} _label
 * @returns {boolean}
 */
export function isBarePartialDisplay(display, _label) {
  const d = typeof display === "string" ? display.trim() : "";
  return /^(half|remaining|rest)$/i.test(d);
}

/**
 * Cell amount equals the row total (whole-amount use).
 * @param {unknown} cellAmount
 * @param {unknown} total
 * @returns {boolean}
 */
function cellMatchesTotal(cellAmount, total) {
  if (hasNumericAmount(total) && hasNumericAmount(cellAmount)) {
    const t = /** @type {Amount} */ (total);
    const c = /** @type {Amount} */ (cellAmount);
    return t.unit === c.unit && amountsClose(/** @type {number} */ (t.value), /** @type {number} */ (c.value));
  }
  if (hasDisplayAmount(total) && hasDisplayAmount(cellAmount)) {
    return (
      normalizeAmountText(/** @type {Amount} */ (total).display || "") ===
      normalizeAmountText(/** @type {Amount} */ (cellAmount).display || "")
    );
  }
  return false;
}

/** Unicode fractions used as a leading quantity ("½ small pack"). */
const VULGAR_VALUE = {
  "¼": 0.25,
  "½": 0.5,
  "¾": 0.75,
  "⅐": 1 / 7,
  "⅑": 1 / 9,
  "⅒": 0.1,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
  "⅕": 0.2,
  "⅖": 0.4,
  "⅗": 0.6,
  "⅘": 0.8,
  "⅙": 1 / 6,
  "⅚": 5 / 6,
  "⅛": 0.125,
  "⅜": 0.375,
  "⅝": 0.625,
  "⅞": 0.875,
};

const VULGAR_CHARS = Object.keys(VULGAR_VALUE).join("");

/**
 * Longest spelling first so "grams" is not read as "g" plus leftover letters.
 * A unit must end at a boundary so "g" does not match the start of "garlic".
 */
const LEADING_UNIT_RE =
  /^\s*(fluid\s+ounces?|fl\s*oz|tablespoons?|teaspoons?|millilit(?:re|er)s?|kilograms?|ounces?|pounds?|cloves?|pinches?|lit(?:re|er)s?|grams?|cups?|tbsp|tsp|kg|ml|oz|lbs?|g|l)\b/i;

/** @type {Record<string, string>} */
const LEADING_UNIT_CANON = {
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
  tsp: "tsp",
  teaspoon: "tsp",
  teaspoons: "tsp",
  tbsp: "tbsp",
  tablespoon: "tbsp",
  tablespoons: "tbsp",
  cup: "cup",
  cups: "cup",
  "fl oz": "fl oz",
  floz: "fl oz",
  "fluid ounce": "fl oz",
  "fluid ounces": "fl oz",
  clove: "clove",
  cloves: "clove",
  pinch: "pinch",
  pinches: "pinch",
};

/**
 * @param {string} unit
 * @returns {string}
 */
function canonLeadingUnit(unit) {
  const key = unit.toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
  return LEADING_UNIT_CANON[key] || key;
}

/**
 * Leading quantity and unit of an amount string.
 * "250g/9oz" is 250 g; "1½" and "½" are quantities; "1 onion" is 1 with no unit.
 * @param {string} text
 * @returns {{ qty: number, unit: string, rest: string } | null}
 */
function parseLeadingMeasure(text) {
  const source = normalizeAmountText(text);
  if (!source) return null;
  const match = source.match(
    new RegExp(
      "^(?:" +
        "(\\d+(?:\\.\\d+)?)\\s+(\\d+)\\s*/\\s*(\\d+)" +
        "|(\\d+(?:\\.\\d+)?)\\s*([" +
        VULGAR_CHARS +
        "])" +
        "|(\\d+)\\s*/\\s*(\\d+)" +
        "|([" +
        VULGAR_CHARS +
        "])" +
        "|(\\d+(?:\\.\\d+)?)" +
        ")",
    ),
  );
  if (!match) return null;
  let qty = NaN;
  if (match[1] != null) {
    const denom = Number(match[3]);
    if (!denom) return null;
    qty = Number(match[1]) + Number(match[2]) / denom;
  } else if (match[4] != null) {
    qty = Number(match[4]) + (VULGAR_VALUE[match[5]] || 0);
  } else if (match[6] != null) {
    const denom = Number(match[7]);
    if (!denom) return null;
    qty = Number(match[6]) / denom;
  } else if (match[8] != null) {
    qty = VULGAR_VALUE[match[8]] || NaN;
  } else if (match[9] != null) {
    qty = Number(match[9]);
  }
  if (!Number.isFinite(qty)) return null;
  let rest = source.slice(match[0].length);
  let unit = "";
  const unitMatch = rest.match(LEADING_UNIT_RE);
  if (unitMatch) {
    unit = canonLeadingUnit(unitMatch[1]);
    rest = rest.slice(unitMatch[0].length);
  }
  return { qty, unit, rest };
}

/**
 * Empty, a slash alternate ("/9oz"), or words that are not another quantity
 * ("onion", "small pack"). "2 oz" after "1 lb" is still part of the amount.
 * @param {string} rest
 * @returns {boolean}
 */
function leadingRemainderIgnorable(rest) {
  const text = rest.trim();
  if (!text || text.startsWith("/")) return true;
  return !new RegExp("(?:^|\\s)(?:\\d|[" + VULGAR_CHARS + "])").test(text);
}

/**
 * Same opening quantity and unit. "250g" matches "250g/9oz"; "1 onion" matches "1".
 * @param {string} left
 * @param {string} right
 * @returns {boolean}
 */
function sameLeadingMeasure(left, right) {
  const a = parseLeadingMeasure(left);
  const b = parseLeadingMeasure(right);
  if (!a || !b) return false;
  if (a.unit !== b.unit || !amountsClose(a.qty, b.qty)) return false;
  return leadingRemainderIgnorable(a.rest) && leadingRemainderIgnorable(b.rest);
}

/**
 * Display text is the ingredient's whole total: the same text after case and
 * whitespace normalization, or the same leading quantity and unit.
 * @param {string} text
 * @param {unknown} total
 * @returns {boolean}
 */
function displayTextIsWholeTotal(text, total) {
  const cellText = normalizeAmountText(text);
  if (!cellText || isTimeNoteText(cellText)) return false;
  const totalText = normalizeAmountText(formatAmountText(total));
  if (!totalText) return false;
  if (cellText === totalText) return true;
  return sameLeadingMeasure(cellText, totalText);
}

/**
 * Text the table would draw for a cell that has no numeric amount.
 * @param {Record<string, unknown>} cell
 * @returns {string}
 */
function displayOnlyCellText(cell) {
  if (typeof cell.display === "string" && cell.display.trim()) return cell.display.trim();
  if (
    isObject(cell.amount) &&
    typeof cell.amount.display === "string" &&
    cell.amount.display.trim()
  ) {
    return cell.amount.display.trim();
  }
  return "";
}

/**
 * A display-only cell (no numeric amount) whose text is the whole total.
 * Numeric partials stay pills even when the wording looks similar.
 * @param {Record<string, unknown>} cell
 * @param {unknown} total
 * @returns {boolean}
 */
function isDisplayOnlyWholeAmount(cell, total) {
  if (hasNumericAmount(cell.amount)) return false;
  const text = displayOnlyCellText(cell);
  if (!text) return false;
  return displayTextIsWholeTotal(text, total);
}

/**
 * @param {Record<string, unknown>} cell
 */
function clearWholeUseDisplay(cell) {
  cell.display = "";
  if (isObject(cell.amount) && typeof cell.amount.display === "string") {
    cell.amount.display = "";
  }
}

/**
 * A non-numeric cell that still has text the table would draw as a pill.
 * Time notes and text shares are not display-only amount pills.
 * @param {Record<string, unknown>} row
 * @returns {boolean}
 */
function rowHasDisplayOnlyPill(row) {
  if (!Array.isArray(row.cells)) return false;
  for (const cell of row.cells) {
    if (!isObject(cell) || cell.unassigned === true) continue;
    if (hasNumericAmount(cell.amount)) continue;
    const text = displayOnlyCellText(cell);
    if (!text || isTimeNoteText(text) || isTextShare(text)) continue;
    return true;
  }
  return false;
}

/**
 * @param {unknown} raw
 * @returns {ValidateOk | ValidateFail}
 */
export function validateRecipePayload(raw) {
  if (!isObject(raw)) {
    return { ok: false, code: "invalid_json", error: "payload_not_object" };
  }

  if (raw.error === "no_recipe") {
    return { ok: false, code: "no_recipe", error: "model_reported_no_recipe" };
  }

  if (raw.version !== 1) {
    return { ok: false, code: "invalid_json", error: "unsupported_version" };
  }

  const missingTitle =
    !isObject(raw.recipe) ||
    typeof raw.recipe.title !== "string" ||
    !raw.recipe.title.trim();

  /**
   * The title check comes first. A later structural failure keeps that error.
   * @param {string} error
   * @returns {ValidateFail}
   */
  function structuralFail(error) {
    return {
      ok: false,
      code: "invalid_json",
      error: missingTitle ? "missing_recipe_title" : error,
    };
  }

  if (!isObject(raw.graph) || !Array.isArray(raw.graph.nodes) || !Array.isArray(raw.graph.edges)) {
    return structuralFail("missing_graph");
  }

  if (!isObject(raw.table) || !Array.isArray(raw.table.columns) || !Array.isArray(raw.table.rows)) {
    return structuralFail("missing_table");
  }

  const columns = raw.table.columns;
  const rows = raw.table.rows;
  if (columns.length < 1) {
    return structuralFail("missing_steps");
  }
  if (rows.length < 1) {
    return structuralFail("missing_rows");
  }

  /** @type {Set<string>} */
  const columnIds = new Set();
  for (const col of columns) {
    if (!isObject(col) || typeof col.id !== "string" || !col.id) {
      return structuralFail("invalid_column");
    }
    if (columnIds.has(col.id)) {
      return structuralFail("duplicate_column_id");
    }
    columnIds.add(col.id);
    if (typeof col.label !== "string" || !col.label.trim()) {
      return structuralFail("column_missing_label");
    }
    if (col.tools != null && !Array.isArray(col.tools)) {
      return structuralFail("invalid_column");
    }
    if (Array.isArray(col.tools)) {
      for (const tool of col.tools) {
        if (!isObject(tool) || typeof tool.name !== "string" || !tool.name.trim()) {
          return structuralFail("invalid_column");
        }
        if (tool.purpose != null && typeof tool.purpose !== "string") {
          return structuralFail("invalid_column");
        }
      }
    }
  }

  /** @type {Map<string, Record<string, unknown>>} */
  const graphNodes = new Map();
  for (const node of raw.graph.nodes) {
    if (!isObject(node) || typeof node.id !== "string" || !node.id) {
      return structuralFail("invalid_graph_node");
    }
    if (graphNodes.has(node.id)) {
      return structuralFail("duplicate_graph_node");
    }
    const kind = node.kind;
    if (
      kind !== "ingredient" &&
      kind !== "tool" &&
      kind !== "step" &&
      kind !== "prep" &&
      kind !== "note"
    ) {
      return structuralFail("invalid_node_kind");
    }
    if (node.kind === "prep" && !isAllowedPrepPhase(node.phase)) {
      return structuralFail("invalid_prep_phase");
    }
    graphNodes.set(node.id, node);
  }

  /** @type {{ error: string, rowId?: string } | null} */
  let firstHard = null;

  /**
   * @param {string} error
   * @param {Record<string, unknown> | null | undefined} row
   */
  function keepFinding(error, row) {
    const rowId = row && typeof row.id === "string" ? row.id : undefined;
    if (row && typeof row === "object") flagRowIssue(row, error);
    else if (isObject(raw.table)) {
      const table = /** @type {{ warnings?: string[] }} */ (raw.table);
      if (!Array.isArray(table.warnings)) table.warnings = [];
      if (!table.warnings.includes(error)) table.warnings.push(error);
    }
    if (!firstHard) firstHard = rowId ? { error, rowId } : { error };
  }

  if (missingTitle) keepFinding("missing_recipe_title", null);

  for (const col of columns) {
    const node = graphNodeFor(graphNodes, col.id, "step");
    if (!node || node.kind !== "step") keepFinding("column_missing_step_node", null);
  }

  // Setup prep is a prefix. Storage prep (phase "storage") is a suffix.
  let stage = "setup";
  for (const row of rows) {
    if (!isObject(row)) {
      keepFinding("invalid_row", null);
      continue;
    }
    if (row.kind === "prep") {
      if (!isAllowedPrepPhase(row.phase)) {
        keepFinding("invalid_prep_phase", row);
        continue;
      }
      if (row.phase === "storage") {
        stage = "storage";
      } else if (stage !== "setup") {
        keepFinding("prep_rows_not_first", row);
      }
    } else {
      if (!isOmittedPhase(row.phase)) {
        keepFinding("invalid_prep_phase", row);
        continue;
      }
      if (stage === "storage") {
        keepFinding("storage_rows_not_last", row);
        continue;
      }
      stage = "body";
    }
  }

  /** @type {Set<string>} */
  const rowIds = new Set();
  for (const row of rows) {
    if (!isObject(row) || typeof row.id !== "string" || !row.id) {
      keepFinding("invalid_row", isObject(row) ? row : null);
      continue;
    }
    if (rowIds.has(row.id)) {
      keepFinding("duplicate_row_id", row);
      continue;
    }
    rowIds.add(row.id);

    if (
      row.kind !== "ingredient" &&
      row.kind !== "tool" &&
      row.kind !== "prep" &&
      row.kind !== "note"
    ) {
      keepFinding("invalid_row_kind", row);
      continue;
    }
    if (typeof row.label !== "string" || !row.label.trim()) {
      keepFinding("row_missing_label", row);
      continue;
    }

    const graphNode = graphNodeFor(graphNodes, row.id, "row");
    if (!graphNode || graphNode.kind !== row.kind) {
      keepFinding("row_missing_graph_node", row);
      continue;
    }

    if (row.kind === "note") {
      if (Array.isArray(row.cells) && row.cells.some((cell) => isObject(cell) && !isAbsentCell(cell))) {
        keepFinding("note_row_has_step_cells", row);
      }
      continue;
    }

    if (row.kind === "prep") {
      const rowStorage = row.phase === "storage";
      const nodeStorage = graphNode.phase === "storage";
      if (rowStorage !== nodeStorage) {
        keepFinding("prep_phase_mismatch", row);
        continue;
      }
      if (Array.isArray(row.cells) && row.cells.length > 0) {
        const nonAbsent = row.cells.some((c) => isObject(c) && !isAbsentCell(c));
        if (nonAbsent) {
          keepFinding("prep_row_has_step_cells", row);
        }
      }
      continue;
    }

    if (!Array.isArray(row.cells) || row.cells.length < 1) {
      if (row.kind === "ingredient") {
        flagRowIssue(row, "unused_ingredient");
        continue;
      }
      keepFinding("row_missing_cells", row);
      continue;
    }

    if (row.kind === "ingredient" && labelEmbedsAmount(row.label, row.totalAmount)) {
      keepFinding("label_embeds_amount", row);
    }

    const amountCheck = validateRowAmounts(row, columns);
    if (!amountCheck.ok) {
      keepFinding(amountCheck.error, row);
    }

    for (const cell of row.cells) {
      if (!isObject(cell) || typeof cell.columnId !== "string" || !cell.columnId) {
        keepFinding("invalid_cell", row);
        continue;
      }
      if (!columnIds.has(cell.columnId)) {
        keepFinding("cell_unknown_column", row);
        continue;
      }
      if (isAbsentCell(cell)) continue;
      if (typeof cell.display !== "string") {
        keepFinding("cell_missing_display", row);
        continue;
      }
      // Tools and whole-amount ingredient marks may use an empty display.
      // Partial ingredient uses need a non-empty partial display (rule 5).
      if (row.kind === "ingredient") {
        const wholeUse =
          cellMatchesTotal(cell.amount, row.totalAmount) ||
          (!hasNumericAmount(cell.amount) &&
            !hasDisplayAmount(cell.amount) &&
            !cell.display.trim());
        if (!wholeUse && !cell.display.trim()) {
          keepFinding("cell_missing_display", row);
        }
      }
    }
  }

  for (const edge of raw.graph.edges) {
    if (!isObject(edge)) {
      keepFinding("invalid_edge", null);
      continue;
    }
    if (typeof edge.from !== "string" || typeof edge.to !== "string") {
      keepFinding("invalid_edge_endpoints", null);
      continue;
    }
    if (!graphNodes.has(edge.from) || !graphNodes.has(edge.to)) {
      keepFinding("edge_unknown_node", null);
    }
  }

  validateOptionalStepFields(columns, rows, keepFinding);

  const orderCheck = validateFirstUseOrder(rows, columns);
  if (!orderCheck.ok && !firstHard) return orderCheck;

  if (firstHard) {
    return {
      ok: false,
      code: "invalid_json",
      error: firstHard.error,
      rowId: firstHard.rowId,
    };
  }

  return { ok: true, data: /** @type {RecipePayload} */ (raw) };
}

/**
 * Optional step fields. `ingredientRowIds` names ingredient rows the step
 * works on. `after` names earlier steps the step must sit to the right of.
 * `parallel` is true when the step may share an earlier column.
 * @param {unknown[]} columns
 * @param {unknown[]} rows
 * @param {(error: string, row: Record<string, unknown> | null | undefined) => void} keepFinding
 * @returns {ValidateOk}
 */
function validateOptionalStepFields(columns, rows, keepFinding) {
  /** @type {Map<string, string>} */
  const rowKind = new Map();
  for (const row of rows) {
    if (isObject(row) && typeof row.id === "string") rowKind.set(row.id, String(row.kind));
  }
  /** @type {string[]} */
  const columnIds = [];
  for (const col of columns) {
    if (isObject(col) && typeof col.id === "string") columnIds.push(col.id);
  }

  for (let index = 0; index < columns.length; index++) {
    const col = columns[index];
    if (!isObject(col)) continue;
    if (col.ingredientRowIds != null) {
      const ids = col.ingredientRowIds;
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id.length === 0)) {
        keepFinding("invalid_step_rows", null);
      } else {
        for (const id of ids) {
          if (!rowKind.has(id)) {
            keepFinding("step_unknown_row", null);
          } else if (rowKind.get(id) !== "ingredient") {
            keepFinding("step_row_not_ingredient", null);
          }
        }
      }
    }
    if (col.after != null) {
      const after = col.after;
      if (!Array.isArray(after) || after.some((id) => typeof id !== "string" || id.length === 0)) {
        keepFinding("invalid_step_after", null);
      } else {
        const earlier = new Set(columnIds.slice(0, index));
        for (const id of after) {
          if (!columnIds.includes(id)) {
            keepFinding("step_after_unknown", null);
          } else if (!earlier.has(id)) {
            keepFinding("step_after_not_earlier", null);
          }
        }
      }
    }
    if (col.parallel !== undefined && typeof col.parallel !== "boolean") {
      keepFinding("invalid_step_parallel", null);
    }
  }
  return { ok: true, data: /** @type {RecipePayload} */ ({}) };
}

/**
 * First column index referenced by any cell on the row, or -1.
 * @param {Record<string, unknown>} row
 * @param {Map<string, number>} columnIndexById
 * @returns {number}
 */
export function firstUsedColumnIndex(row, columnIndexById) {
  if (!Array.isArray(row.cells)) return -1;
  let min = Number.POSITIVE_INFINITY;
  for (const cell of row.cells) {
    if (!isObject(cell) || typeof cell.columnId !== "string") continue;
    if (isAbsentCell(cell)) continue;
    const idx = columnIndexById.get(cell.columnId);
    if (typeof idx === "number" && idx < min) min = idx;
  }
  return Number.isFinite(min) ? min : -1;
}

/**
 * After prep rows, first-used column indexes must be non-decreasing (order of use).
 * Fails validation so the repair pass can ask the model to reorder — the renderer
 * still reorders as a safety net for display.
 * @param {unknown[]} rows
 * @param {unknown[]} columns
 * @returns {ValidateOk | ValidateFail}
 */
export function validateFirstUseOrder(rows, columns) {
  /** @type {Map<string, number>} */
  const columnIndexById = new Map();
  columns.forEach((col, index) => {
    if (isObject(col) && typeof col.id === "string") {
      const explicit = typeof col.index === "number" ? col.index : index;
      columnIndexById.set(col.id, explicit);
    }
  });

  let lastFirst = -1;
  for (const row of rows) {
    if (!isObject(row) || row.kind === "prep" || row.kind === "tool") continue;
    const first = firstUsedColumnIndex(row, columnIndexById);
    if (first < 0) continue;
    if (first < lastFirst) {
      return { ok: false, code: "invalid_json", error: "rows_out_of_first_use_order" };
    }
    lastFirst = first;
  }
  return { ok: true, data: /** @type {RecipePayload} */ ({}) };
}

/**
 * @param {Record<string, unknown>} row
 * @param {unknown[]} [columns]
 * @returns {ValidateOk | ValidateFail}
 */
function validateRowAmounts(row, columns = []) {
  if (row.kind === "prep") {
    return { ok: true, data: /** @type {RecipePayload} */ ({}) };
  }

  /** @type {Map<string, Record<string, unknown>>} */
  const columnById = new Map();
  for (const column of columns) {
    if (isObject(column) && typeof column.id === "string") columnById.set(column.id, column);
  }

  const total = row.totalAmount;
  const cells = /** @type {unknown[]} */ (row.cells);
  const activeCells = cells.filter((cell) => isObject(cell) && !isAbsentCell(cell));
  // An unassigned link is step membership only. It holds no amount, so it is
  // neither a partial nor a whole-use mark.
  const amountCells = activeCells.filter(
    (cell) => isObject(cell) && cell.unassigned !== true && !isTimeNoteText(cell.display),
  );

  // Range totals stay display-only — never average into a single numeric value.
  if (isRangeAmount(total) && hasNumericAmount(total)) {
    return { ok: false, code: "invalid_json", error: "range_must_be_display_only" };
  }

  const numericCells = amountCells.filter(
    (cell) => isObject(cell) && hasNumericAmount(cell.amount),
  );

  const totalNumeric = hasNumericAmount(total) && !isRangeAmount(total);
  const totalDisplay = hasDisplayAmount(total) || isRangeAmount(total);

  /**
   * Blank whole-use mark: empty display and either matching total amount or no amount.
   * The same ingredient may be marked whole-use in several steps (e.g. oil reused).
   * @param {Record<string, unknown>} cell
   */
  function isBlankWholeUseMark(cell) {
    if (cell.unassigned === true) return false;
    const display =
      typeof cell.display === "string" ? cell.display.trim() : "";
    if (display) return false;
    if (cellMatchesTotal(cell.amount, total)) return true;
    if (!hasNumericAmount(cell.amount) && !hasDisplayAmount(cell.amount)) {
      return true;
    }
    return false;
  }

  // Rows that only have unused-step placeholders (amount: null) still count as
  // whole-use marks when the total is numeric and no active cells remain.
  if (totalNumeric && activeCells.length === 0) {
    const marks = cells.filter((c) => isObject(c) && isAbsentCell(c));
    if (marks.length >= 1) {
      return { ok: true, data: /** @type {RecipePayload} */ ({}) };
    }
  }

  if (totalNumeric) {
    /** @type {Record<string, unknown>[]} */
    const wholeMarks = [];
    /** @type {Record<string, unknown>[]} */
    const partials = [];
    for (const cell of amountCells) {
      if (!isObject(cell)) continue;
      if (isBlankWholeUseMark(cell)) wholeMarks.push(cell);
      else partials.push(cell);
    }

    // A blank whole-use cell beside a partial pill is kept and flagged.
    // The table still renders; the model is told not to mix the two modes.
    if (wholeMarks.length > 0 && partials.length > 0) {
      flagRowIssue(row, "blank_with_partial");
      return { ok: true, data: /** @type {RecipePayload} */ ({}) };
    }

    // Several blank whole-use marks are OK (same oil across frying steps).
    if (wholeMarks.length > 0 && partials.length === 0) {
      for (const cell of wholeMarks) {
        if (
          hasNumericAmount(cell.amount) &&
          !cellMatchesTotal(cell.amount, total)
        ) {
          return { ok: false, code: "invalid_json", error: "amount_sum_mismatch" };
        }
      }
      return { ok: true, data: /** @type {RecipePayload} */ ({}) };
    }

    // Partials only — numeric cells must sum. Text pills are flagged, not fatal.
    // A repeated step counts N times. A duration note is not an amount.
    // Text shares of a numeric total ("⅓", "remaining") are not display-only pills.
    if (amountCells.length === 0) {
      return { ok: true, data: /** @type {RecipePayload} */ ({}) };
    }
    const shareCells = amountCells.filter(
      (cell) => isObject(cell) && !hasNumericAmount(cell.amount) && isTextShare(cell.display),
    );
    const measuredCells = amountCells.filter((cell) => !shareCells.includes(cell));
    const measuredNumeric = measuredCells.filter(
      (cell) => isObject(cell) && hasNumericAmount(cell.amount),
    );
    if (measuredNumeric.length !== measuredCells.length) {
      flagRowIssue(row, "numeric_and_display_pills");
      return { ok: true, data: /** @type {RecipePayload} */ ({}) };
    }
    if (measuredNumeric.length === 0) {
      return { ok: true, data: /** @type {RecipePayload} */ ({}) };
    }

    const unit = /** @type {Amount} */ (total).unit;
    let sum = 0;
    for (const cell of measuredNumeric) {
      const amount = /** @type {{ amount: Amount }} */ (cell).amount;
      if (amount.unit !== unit) {
        return { ok: false, code: "invalid_json", error: "amount_unit_mismatch" };
      }
      const columnId = typeof cell.columnId === "string" ? cell.columnId : "";
      const column = columnById.get(columnId);
      const header = column && typeof column.label === "string" ? column.label : "";
      sum += /** @type {number} */ (amount.value) * repeatCountFromHeader(header);

      const display =
        typeof /** @type {{ display?: unknown }} */ (cell).display === "string"
          ? /** @type {{ display: string }} */ (cell).display.trim()
          : "";
      // Whole-amount use must not repeat the total in display.
      if (
        amountsClose(
          /** @type {number} */ (/** @type {Amount} */ (total).value),
          /** @type {number} */ (amount.value),
        ) &&
        display
      ) {
        const totalText = normalizeAmountText(formatAmountText(total));
        if (totalText && normalizeAmountText(display) === totalText) {
          return {
            ok: false,
            code: "invalid_json",
            error: "whole_amount_display_forbidden",
          };
        }
      }
      // Partials must name the ingredient (not bare "half" / "remaining").
      if (display && isBarePartialDisplay(display, row.label)) {
        return {
          ok: false,
          code: "invalid_json",
          error: "partial_missing_ingredient_name",
        };
      }
    }
    const totalValue = /** @type {number} */ (/** @type {Amount} */ (total).value);
    const sumsDiffer = !amountsClose(totalValue, sum);
    const shareCoversShortfall = shareCells.length > 0 && sum < totalValue;
    if (sumsDiffer && !shareCoversShortfall) {
      if (sum < totalValue) {
        flagRowIssue(row, "amount_sum_mismatch");
        return { ok: true, data: /** @type {RecipePayload} */ ({}) };
      }
      return { ok: false, code: "invalid_json", error: "amount_sum_mismatch" };
    }
    return { ok: true, data: /** @type {RecipePayload} */ ({}) };
  }

  if (!totalNumeric && numericCells.length > 0) {
    flagRowIssue(row, "display_total_with_numeric_cells");
    return { ok: true, data: /** @type {RecipePayload} */ ({}) };
  }

  if (!totalDisplay) {
    if (row.kind === "tool") {
      return { ok: true, data: /** @type {RecipePayload} */ ({}) };
    }
    return { ok: false, code: "invalid_json", error: "row_missing_total_display" };
  }
  return { ok: true, data: /** @type {RecipePayload} */ ({}) };
}

/**
 * Best-effort parse of model text into JSON.
 * @param {string} text
 * @returns {{ ok: true, data: unknown } | { ok: false, code: string, error: string }}
 */
export function parseJsonFromModelText(text) {
  const raw = typeof text === "string" ? text.trim() : "";
  if (!raw) {
    return { ok: false, code: "invalid_json", error: "empty_response" };
  }

  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch {
    // Fall through to fenced-block attempt
  }

  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    try {
      return { ok: true, data: JSON.parse(fenced[1].trim()) };
    } catch {
      return { ok: false, code: "invalid_json", error: "json_parse_failed" };
    }
  }

  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      return { ok: true, data: JSON.parse(raw.slice(start, end + 1)) };
    } catch {
      return { ok: false, code: "invalid_json", error: "json_parse_failed" };
    }
  }

  return { ok: false, code: "invalid_json", error: "json_parse_failed" };
}

/**
 * First usable ingredient word from a row label.
 * @param {string} label
 * @returns {string}
 */
export function firstShortIngredientName(label) {
  const words = String(label || "")
    .split(/[\s,;/]+/)
    .map((word) => word.replace(/[^a-zA-ZÀ-ÿ-]/g, ""))
    .filter(Boolean);
  for (const word of words) {
    if (word.length < 3) continue;
    if (PILL_SKIP_WORDS.has(word.toLowerCase())) continue;
    return word.toLowerCase();
  }
  return words[0] ? words[0].toLowerCase() : "";
}

/**
 * True when the pill already names the ingredient: a word of 3+ letters
 * appears in both texts and is not a prep/function word ("minced", "to", "taste").
 * @param {unknown} pill
 * @param {unknown} label
 * @returns {boolean}
 */
export function sharesMeaningfulIngredientWord(pill, label) {
  /** @type {Set<string>} */
  const labelWords = new Set();
  const labelText = String(label || "").toLowerCase();
  for (const match of labelText.matchAll(/[a-zà-ÿ][a-zà-ÿ-]{2,}/g)) {
    if (!PILL_SKIP_WORDS.has(match[0])) labelWords.add(match[0]);
  }
  if (labelWords.size === 0) return false;
  const pillText = String(pill || "").toLowerCase();
  for (const match of pillText.matchAll(/[a-zà-ÿ][a-zà-ÿ-]{2,}/g)) {
    if (labelWords.has(match[0])) return true;
  }
  return false;
}

/**
 * Shorten a partial-use pill. Leaves short displays alone.
 * The serrano example collapses to "1/2+ serrano to taste".
 * @param {unknown} display
 * @param {unknown} rowLabel
 * @returns {string}
 */
export function shortenPillDisplay(display, rowLabel) {
  let text = String(display || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const label = String(rowLabel || "").replace(/\s+/g, " ").trim();
  const duplicatesLabel =
    label.length > 0 && text.toLowerCase().includes(label.toLowerCase());
  if (duplicatesLabel) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(escaped, "ig"), " ").replace(/\s+/g, " ").trim();
  }
  const wordy = /more to taste|then more/i.test(text);
  const namelessToTaste =
    duplicatesLabel && /^\d+\s*\/\s*\d+\+\s*to taste$/i.test(text);
  if (text.length <= PILL_MAX_CHARS && !wordy && !namelessToTaste) return text;
  const blob = `${text} ${label}`;
  const amountMatch = blob.match(/\d+\s*\/\s*\d+|\d+(?:\.\d+)?/);
  const name = firstShortIngredientName(label || text);
  const toTaste = /to taste/i.test(blob);
  if (toTaste && name && !amountMatch) {
    const named = `${name} to taste`;
    if (named.length <= PILL_MAX_CHARS) return named;
  }
  if (amountMatch && name) {
    const amount = amountMatch[0].replace(/\s+/g, "");
    const more = /more to taste|then more|\+/i.test(blob);
    let pill = more ? `${amount}+ ${name}` : `${amount} ${name}`;
    if (toTaste) pill += " to taste";
    if (pill.length <= PILL_MAX_CHARS) return pill;
  }
  if (text.length <= PILL_MAX_CHARS) return text;
  const cut = text.slice(0, PILL_MAX_CHARS).replace(/\s+\S*$/, "").trim();
  return cut || text.slice(0, PILL_MAX_CHARS).trim();
}

/**
 * cell.display is the string the table renders. amount.display must be that
 * same string on a partial pill (copy it; do not keep a second wording).
 * @param {Record<string, unknown>} cell
 * @param {string} display
 */
function agreeAmountDisplay(cell, display) {
  if (!display || !isObject(cell.amount)) return;
  if (typeof cell.amount.display !== "string" || cell.amount.display.trim() !== display) {
    cell.amount.display = display;
  }
}

/**
 * Steps, rows, and used_in edges implied by the table. The model does not
 * send this. Column order supplies a missing index.
 * @param {Record<string, unknown>} table
 * @returns {{ nodes: Record<string, unknown>[], edges: Record<string, unknown>[] }}
 */
export function buildGraphFromTable(table) {
  const columns = Array.isArray(table?.columns) ? table.columns : [];
  const rows = Array.isArray(table?.rows) ? table.rows : [];
  /** @type {Record<string, unknown>[]} */
  const nodes = [];
  /** @type {Record<string, unknown>[]} */
  const edges = [];
  columns.forEach((col, index) => {
    if (!isObject(col) || typeof col.id !== "string" || !col.id) return;
    if (typeof col.index !== "number") col.index = index;
    nodes.push({
      id: `step:${col.id}`,
      kind: "step",
      label: typeof col.label === "string" && col.label.trim() ? col.label : col.id,
      orderHint: col.index,
    });
  });
  rows.forEach((row, index) => {
    if (!isObject(row) || typeof row.id !== "string" || !row.id) return;
    /** @type {Record<string, unknown>} */
    const node = {
      id: `row:${row.id}`,
      kind: row.kind,
      label: typeof row.label === "string" ? row.label : row.id,
      orderHint: index,
    };
    if (row.kind === "prep" && row.phase === "storage") node.phase = "storage";
    if (row.kind === "note") {
      nodes.push(node);
      return;
    }
    if (row.kind === "ingredient" && isObject(row.totalAmount)) {
      node.totalAmount = structuredClone(row.totalAmount);
    }
    nodes.push(node);
    if (row.kind === "prep" || !Array.isArray(row.cells)) return;
    for (const cell of row.cells) {
      if (!isObject(cell) || typeof cell.columnId !== "string" || !cell.columnId) continue;
      if (isAbsentCell(cell)) continue;
      const amount = isObject(cell.amount)
        ? structuredClone(cell.amount)
        : { display: typeof cell.display === "string" ? cell.display : "" };
      edges.push({
        from: `row:${row.id}`,
        to: `step:${cell.columnId}`,
        kind: "used_in",
        amount,
      });
    }
  });
  return { nodes, edges };
}

/**
 * Tools listed on a step column. Blank names are dropped.
 * @param {unknown} column
 * @returns {{ name: string, purpose?: string }[]}
 */
export function columnTools(column) {
  if (!isObject(column) || !Array.isArray(column.tools)) return [];
  /** @type {{ name: string, purpose?: string }[]} */
  const out = [];
  for (const tool of column.tools) {
    if (!isObject(tool) || typeof tool.name !== "string" || !tool.name.trim()) continue;
    /** @type {{ name: string, purpose?: string }} */
    const item = { name: tool.name.trim() };
    if (typeof tool.purpose === "string" && tool.purpose.trim()) {
      item.purpose = tool.purpose.trim();
    }
    out.push(item);
  }
  return out;
}

/**
 * Move legacy tool rows onto the steps that use them, then drop the rows.
 * @param {{ columns?: unknown[], rows?: unknown[] }} table
 */
export function foldToolRowsIntoColumns(table) {
  const columns = Array.isArray(table.columns) ? table.columns : [];
  const rows = Array.isArray(table.rows) ? table.rows : [];
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  for (const column of columns) {
    if (isObject(column) && typeof column.id === "string") byId.set(column.id, column);
  }
  for (const row of rows) {
    if (!isObject(row) || row.kind !== "tool") continue;
    const name = typeof row.label === "string" ? row.label.trim() : "";
    if (!name || !Array.isArray(row.cells)) continue;
    for (const cell of row.cells) {
      if (!isObject(cell) || isAbsentCell(cell) || typeof cell.columnId !== "string") continue;
      const column = byId.get(cell.columnId);
      if (!column) continue;
      if (!Array.isArray(column.tools)) column.tools = [];
      const tools = /** @type {Record<string, unknown>[]} */ (column.tools);
      if (tools.some((tool) => isObject(tool) && tool.name === name)) continue;
      const purpose = typeof cell.display === "string" ? cell.display.trim() : "";
      tools.push(purpose && !/^use$/i.test(purpose) ? { name, purpose } : { name });
    }
  }
  table.rows = rows.filter((row) => !isObject(row) || row.kind !== "tool");
}

/**
 * One row per tool, on the first step that lists it.
 * @param {{ columns?: unknown[] }} table
 * @returns {Record<string, unknown>[]}
 */
export function deriveToolRowsFromColumns(table) {
  const columns = (Array.isArray(table.columns) ? table.columns : [])
    .filter((column) => isObject(column) && typeof column.id === "string")
    .slice()
    .sort((a, b) => {
      const ai = isObject(a) && typeof a.index === "number" ? a.index : 0;
      const bi = isObject(b) && typeof b.index === "number" ? b.index : 0;
      return ai - bi;
    });
  /** @type {Map<string, { name: string, columnId: string, purpose: string }>} */
  const first = new Map();
  for (const column of columns) {
    if (!isObject(column) || typeof column.id !== "string") continue;
    for (const tool of columnTools(column)) {
      const key = tool.name.toLowerCase();
      if (first.has(key)) continue;
      first.set(key, {
        name: tool.name,
        columnId: column.id,
        purpose: tool.purpose || "",
      });
    }
  }
  return [...first.values()].map((tool) => ({
    id: `tool_${tool.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
    kind: "tool",
    label: tool.name,
    cells: [{ columnId: tool.columnId, display: tool.purpose }],
  }));
}

/**
 * @param {Record<string, unknown>} row
 */
function unsquashRowLabel(row) {
  if (typeof row.label !== "string") return;
  const match = row.label.match(
    /^(.*?)Short name:\s*(.*?)Total amount:\s*(.*?)Cells:\s*(\[[\s\S]*\])\s*$/,
  );
  if (!match) return;
  row.label = match[1].trim();
  if (typeof row.shortName !== "string" || !row.shortName.trim()) {
    row.shortName = match[2].trim();
  }
  if (!isObject(row.totalAmount)) {
    const raw = match[3].trim();
    const value = Number(raw);
    row.totalAmount =
      raw !== "" && Number.isFinite(value) && String(value) === raw
        ? { value, display: raw }
        : { display: raw };
  }
  if (!Array.isArray(row.cells) || row.cells.length === 0) {
    try {
      const cells = JSON.parse(match[4]);
      if (Array.isArray(cells)) row.cells = cells;
    } catch {
      return;
    }
  }
}

/**
 * Mechanically repair common model-output quirks before validation:
 * - alias cell.column → cell.columnId
 * - default a missing cell display to ""
 * - strip duplicate amounts from ingredient labels
 * - clear whole-use cell displays, including a display-only cell whose text is the whole total; keep ranges display-only
 * - replace any model graph with one built from the table
 * Does not invent prep rows or rewrite steps.
 * @param {unknown} raw
 * @returns {unknown}
 */
export function normalizeLayoutPayload(raw) {
  if (!isObject(raw) || !isObject(raw.table) || !Array.isArray(raw.table.rows)) {
    return raw;
  }
  const payload = structuredClone(raw);
  for (const row of payload.table.rows) {
    if (!isObject(row)) continue;
    unsquashRowLabel(row);
    if (typeof row.phase === "string" && row.phase.trim().toLowerCase() === "omit") {
      delete row.phase;
    } else if (row.phase === null || row.phase === "") {
      delete row.phase;
    }
    if (Array.isArray(row.cells)) {
      for (const cell of row.cells) {
        if (!isObject(cell)) continue;
        // Live models sometimes emit `column` instead of `columnId`.
        if (
          (typeof cell.columnId !== "string" || !cell.columnId) &&
          typeof cell.column === "string" &&
          cell.column
        ) {
          cell.columnId = cell.column;
          delete cell.column;
        }
        // {columnId} with no display is a blank cell. The validator rejects
        // a non-string display, and the schema does not require the field.
        if (
          typeof cell.columnId === "string" &&
          cell.columnId &&
          typeof cell.display !== "string"
        ) {
          cell.display = "";
        }
      }
    }
    if (row.kind !== "ingredient") continue;
    let total = row.totalAmount;
    // Ranges must stay display-only (rule 8) — drop averaged numeric fields.
    if (isRangeAmount(total) && isObject(total)) {
      row.totalAmount = { display: String(total.display).trim() };
      total = row.totalAmount;
    }
    const totalText = formatAmountText(total);
    if (typeof row.label === "string" && totalText && labelEmbedsAmount(row.label, total)) {
      let next = row.label;
      const t = totalText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      next = next.replace(new RegExp(`\\s*[—(,]\\s*${t}\\s*\\)?$`, "i"), "");
      next = next.replace(new RegExp(`\\(\\s*${t}\\s*\\)`, "i"), "");
      row.label = next.replace(/\s{2,}/g, " ").replace(/\s+,/g, ",").trim();
      // Keep a trailing prep descriptor comma-clean.
      row.label = row.label.replace(/,\s*$/g, "").trim();
    }
    if (!Array.isArray(row.cells)) continue;
    let repairedWholeAmountPill = false;
    for (const cell of row.cells) {
      if (!isObject(cell)) continue;
      if (isRangeAmount(cell.amount) && isObject(cell.amount)) {
        cell.amount = { display: String(cell.amount.display).trim() };
      }
      if (cellMatchesTotal(cell.amount, total)) {
        clearWholeUseDisplay(cell);
      } else if (isDisplayOnlyWholeAmount(cell, total)) {
        // The model wrote the whole amount as display text and no number.
        // Blank the pill. Keep numeric_and_display_pills on the row so the
        // checker and retabulate still see it. The banner marker is applied
        // after the row is walked, and only when no display-only pill remains.
        if (hasNumericAmount(total) && !isRangeAmount(total)) {
          flagRowIssue(row, "numeric_and_display_pills");
          repairedWholeAmountPill = true;
        }
        clearWholeUseDisplay(cell);
      } else if (typeof cell.display === "string" && cell.display.trim()) {
        cell.display = shortenPillDisplay(cell.display, row.label);
        agreeAmountDisplay(cell, cell.display);
      } else if (
        isObject(cell.amount) &&
        typeof cell.amount.display === "string" &&
        cell.amount.display.trim()
      ) {
        cell.display = shortenPillDisplay(cell.amount.display, row.label);
        agreeAmountDisplay(cell, cell.display);
      }
    }
    if (repairedWholeAmountPill && !rowHasDisplayOnlyPill(row)) {
      suppressBannerIssue(row, "numeric_and_display_pills");
    }
  }
  foldToolRowsIntoColumns(payload.table);
  payload.graph = buildGraphFromTable(payload.table);
  return payload;
}

/**
 * Shared response schema sent to the model. Steps carry tools,
 * ingredientRowIds, and optional parallel. after is not offered here; local
 * validation still accepts it on saved recipes. The model does not send tool
 * rows or a graph.
 */
export const RECIPE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    version: { type: "integer" },
    locale: { type: "string" },
    error: { type: "string" },
    recipe: {
      type: "object",
      additionalProperties: false,
      properties: {
        title: { type: "string" },
        sourceUrl: { type: "string" },
        servings: { type: "string" },
        notes: { type: "string" },
      },
      required: ["title"],
    },
    table: {
      type: "object",
      additionalProperties: false,
      properties: {
        columns: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              ingredientRowIds: {
                type: "array",
                items: { type: "string" },
              },
              parallel: { type: "boolean" },
              tools: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    name: { type: "string" },
                    purpose: { type: "string" },
                  },
                  required: ["name"],
                },
              },
            },
            required: ["id", "label", "ingredientRowIds"],
          },
        },
        rows: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: true,
            properties: {
              id: { type: "string" },
              kind: { type: "string", enum: ["prep", "ingredient"] },
              phase: { type: "string" },
              label: { type: "string" },
              shortName: { type: "string" },
              totalAmount: {
                type: "object",
                additionalProperties: false,
                properties: {
                  value: { type: "number" },
                  unit: { type: "string" },
                  display: { type: "string" },
                },
              },
              cells: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    columnId: { type: "string" },
                    display: { type: "string" },
                    amount: {
                      type: "object",
                      additionalProperties: false,
                      properties: {
                        value: { type: "number" },
                        unit: { type: "string" },
                        display: { type: "string" },
                      },
                    },
                  },
                  required: ["columnId"],
                },
              },
            },
            required: ["id", "kind", "label"],
          },
        },
      },
      required: ["columns", "rows"],
    },
  },
  required: ["version"],
};
