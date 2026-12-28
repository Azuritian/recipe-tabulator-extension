/**
 * Render validated recipe `table` data in Cooking for Engineers notation:
 * one cell per step spanning the ingredient rows it uses, and one open
 * gap cell for each idle stretch between uses.
 *
 * A step may list `ingredientRowIds` (every ingredient it works on, including
 * contents carried from earlier steps). Steps are sequential by default. Each
 * step sits at least one column right of the previous step. A step may share
 * an earlier column, using the leftmost non-overlapping packing, only when it
 * sets `parallel: true`. Even then, a step that shares an ingredient row with
 * an earlier step sits right of that step. A block that would start under
 * another block in that column moves right so the step is still drawn.
 * Optional `after` (earlier step ids) pushes a step at least one column past
 * each linked step and adds no rows. The last step spans every row. Without
 * `ingredientRowIds`, a step's rows still come from its cells and each step
 * keeps its own column.
 */

import {
  columnTools,
  deriveToolRowsFromColumns,
  hasDisplayAmount,
  hasNumericAmount,
  isAbsentCell,
  isStoragePrep,
  isTimeNoteText,
  sharesMeaningfulIngredientWord,
} from "../llm/schema.js";

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   index?: number,
 *   ingredientRowIds?: string[],
 *   after?: string[],
 *   parallel?: boolean,
 * }} TableColumn
 * @typedef {{
 *   id: string,
 *   kind: 'ingredient' | 'tool' | 'prep',
 *   phase?: 'setup' | 'storage',
 *   label: string,
 *   shortName?: string,
 *   totalAmount?: { display?: string, value?: number, unit?: string },
 *   cells?: { columnId: string, display: string }[],
 *   issues?: string[],
 *   bannerSuppressed?: string[],
 * }} TableRow
 * @typedef {{ columns: TableColumn[], rows: TableRow[], warnings?: string[] }} RecipeTable
 *
 * @typedef {{
 *   columnIndex: number,
 *   columnId: string,
 *   stepNumber: number,
 *   label: string,
 *   rowStart: number,
 *   rowEnd: number,
 *   leadIns: { rowIndex: number, colStart: number, colEnd: number }[],
 * }} StepRegion
 *
 * @typedef {{
 *   caption?: string,
 *   sampleBanner?: string,
 *   showToolsInSteps?: boolean,
 *   notes?: string,
 * }} RenderOpts
 */

const TOOL_FILLER = /^(use|yes|x|✓|✔|•|-|—)$/i;

/** Common cooking fractions, closest match within 0.02 of the fractional part. */
const COMMON_FRACTIONS = [
  [1, 8],
  [1, 6],
  [1, 5],
  [1, 4],
  [1, 3],
  [3, 8],
  [2, 5],
  [1, 2],
  [3, 5],
  [5, 8],
  [2, 3],
  [3, 4],
  [4, 5],
  [5, 6],
  [7, 8],
];

/**
 * @param {number} value
 * @returns {string}
 */
export function formatQuantityNumber(value) {
  if (!Number.isFinite(value)) return "";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  const whole = Math.floor(abs + 1e-9);
  const frac = abs - whole;
  if (frac < 0.02) return `${sign}${whole}`;
  let best = null;
  let bestDiff = 0.02;
  for (const [numerator, denominator] of COMMON_FRACTIONS) {
    const diff = Math.abs(frac - numerator / denominator);
    if (diff < bestDiff) {
      best = `${numerator}/${denominator}`;
      bestDiff = diff;
    }
  }
  if (!best) {
    const rounded = Math.round(abs * 1000) / 1000;
    return `${sign}${rounded}`;
  }
  return whole ? `${sign}${whole} ${best}` : `${sign}${best}`;
}

/**
 * Rewrite decimal quantities that are common fractions. Leave written fractions alone.
 * @param {string} text
 * @returns {string}
 */
function fractionizeDecimals(text) {
  return text.replace(/(^|[^\d./])(\d+\.\d+)(?![\d/])/g, (full, lead, num) => {
    const formatted = formatQuantityNumber(Number(num));
    if (!formatted.includes("/")) return full;
    return `${lead}${formatted}`;
  });
}

/**
 * @param {unknown} amount
 * @returns {string}
 */
export function formatTotalAmount(amount) {
  if (!amount || typeof amount !== "object") return "";
  const a = /** @type {{ display?: unknown, value?: unknown, unit?: unknown }} */ (amount);
  if (typeof a.display === "string" && a.display.trim()) {
    return fractionizeDecimals(a.display.trim());
  }
  if (typeof a.value === "number" && Number.isFinite(a.value)) {
    const unit = typeof a.unit === "string" ? a.unit.trim() : "";
    const qty = formatQuantityNumber(a.value);
    return unit ? `${qty} ${unit}` : qty;
  }
  return "";
}

/**
 * Plain-text row label (name only; totals render under the name in HTML).
 * @param {TableRow} row
 * @returns {string}
 */
export function formatRowLabel(row) {
  const name = typeof row.label === "string" ? row.label.trim() : row.id;
  return name;
}

/**
 * Compact plain label with total for copy / legacy strings.
 * @param {TableRow} row
 * @returns {string}
 */
export function formatRowLabelWithTotal(row) {
  const total = formatTotalAmount(row.totalAmount);
  const name = formatRowLabel(row);
  if (row.kind === "tool" || row.kind === "prep") return name;
  return total ? `${name} — ${total}` : name;
}

/**
 * Step headers only: break at commas so a narrow column can wrap.
 * Ingredient and tool labels do not use this.
 * @param {string} text
 * @returns {string}
 */
export function breakAtCommas(text) {
  return String(text)
    .split(/,\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .join(",\n");
}

/**
 * Ingredient name for chip text (strip trailing parentheticals like "(optional)").
 * @param {TableRow} row
 * @returns {string}
 */
export function ingredientChipName(row) {
  const given = typeof row.shortName === "string" ? row.shortName.trim() : "";
  if (given) return given;
  const first = formatRowLabel(row).split(/[\s,;/]+/).find(Boolean) || "";
  const cleaned = first.replace(/^[^A-Za-zÀ-ÿ]+|[^A-Za-zÀ-ÿ'-]+$/g, "");
  return (cleaned || first).toLowerCase();
}

function containsWholeWord(text, word) {
  if (!word) return false;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-zÀ-ÿ0-9])${escaped}([^A-Za-zÀ-ÿ0-9]|$)`, "i").test(text);
}

/** @param {string} raw @returns {boolean} */
function isNamelessToTaste(raw) {
  const vulgar = "¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞";
  const number = `(?:\\d+\\s+)?(?:\\d+\\s*\\/\\s*\\d+|\\d*[${vulgar}]|\\d+(?:\\.\\d+)?)`;
  return new RegExp(`^(?:${number}\\s+)?to taste$`, "i").test(raw);
}
/**
 * Compact partial: "1/2+ serrano to taste" or "1/4 tsp+ salt to taste".
 * @param {string} raw
 * @returns {boolean}
 */
function isCompactToTastePill(raw) {
  const text = raw.trim();
  if (
    /^(?:\d+\s+)?\d+(?:\s*\/\s*\d+|\.\d+)?(?:\s*[A-Za-z]+)?\s*\+\s+\S+(?:\s+\S+){0,3}\s+to taste$/i.test(
      text,
    )
  ) {
    return true;
  }
  return /^[A-Za-zÀ-ÿ][\wÀ-ÿ' -]{0,40}\s+to taste$/i.test(text);
}

/**
 * A number, optional fraction, and at most one unit. "half" counts.
 * Verbs and "to taste" do not.
 * @param {string} raw
 * @returns {boolean}
 */
function isBareAmountPill(raw) {
  const text = raw.replace(/\s+of\s+.+$/i, "").trim();
  if (/^(half|remaining|rest)$/i.test(text)) return true;
  const vulgar = "¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞";
  const number = `(?:\\d+\\s+)?(?:\\d+\\s*\\/\\s*\\d+|\\d*[${vulgar}]|\\d+(?:\\.\\d+)?)`;
  return new RegExp(`^${number}(?:\\s+[A-Za-z]+)?$`).test(text);
}

/**
 * Partial amount chip: amount used + ingredient name.
 * A duration in an ingredient cell is that ingredient's share of the step
 * time, so it takes the same short name: "garlic 30 sec". The column header
 * keeps the overall step time with no ingredient name.
 * Bare "half"/"remaining" become "half chicken wings"; numeric partials become
 * "1 1/2 cups chocolate chips". A pill that already names the ingredient, or
 * that is already the compact "amount+ name to taste" form, is left as-is.
 * @param {TableRow} row
 * @param {string} columnId
 * @returns {string}
 */
export function formatAmountChip(row, columnId) {
  const cell = Array.isArray(row.cells)
    ? row.cells.find((entry) => entry && entry.columnId === columnId)
    : undefined;
  if (cell && cell.unassigned) return "";
  if (cell && row.kind === "ingredient" && isFullyUsed(row, cell)) return "";
  const raw = visibleCellText(row, columnId);
  if (!raw) {
    if (row.kind !== "ingredient" || !isCellUsed(row, columnId) || !cell) return "";
    if (!hasNumericAmount(cell.amount)) return "";
    const amount = /** @type {{ value: number, unit?: string }} */ (cell.amount);
    const unit = typeof amount.unit === "string" && amount.unit ? ` ${amount.unit}` : "";
    const text = `${amount.value}${unit}`.trim();
    const name = ingredientChipName(row) || formatRowLabel(row);
    return name ? `${text} ${name}` : text;
  }
  if (row.kind === "tool") return raw;
  const name = ingredientChipName(row);
  if (isTimeNoteText(raw)) {
    if (!name || containsWholeWord(raw, name)) return raw;
    return `${name} ${raw}`.replace(/\s+/g, " ").trim();
  }
  if (!name) return raw;
  if (containsWholeWord(raw, name)) return raw;
  if (
    sharesMeaningfulIngredientWord(raw, formatRowLabel(row)) ||
    sharesMeaningfulIngredientWord(raw, name) ||
    isCompactToTastePill(raw)
  ) {
    return raw;
  }
  if (isNamelessToTaste(raw)) {
    if (/^to taste$/i.test(raw)) return `${name} to taste`;
    const amount = raw.replace(/\s*to taste$/i, "").trim();
    return `${amount} ${name} to taste`.replace(/\s+/g, " ").trim();
  }
  if (!isBareAmountPill(raw)) return raw;
  const amountOnly = raw.replace(/\s+of\s+.+$/i, "").trim();
  return `${amountOnly} ${name}`.replace(/\s+/g, " ").trim();
}

/**
 * @param {TableRow} row
 * @param {string} columnId
 * @returns {string}
 */
export function cellDisplayForColumn(row, columnId) {
  if (!Array.isArray(row.cells)) return "";
  const hit = row.cells.find((c) => c && c.columnId === columnId);
  if (!hit) return "";
  return typeof hit.display === "string" ? hit.display : "";
}

/**
 * True when the row participates in this step. Unused-step placeholders
 * (`amount: null` + empty display) do not count; blank whole-use / tool marks do.
 * @param {TableRow} row
 * @param {string} columnId
 * @returns {boolean}
 */
export function isCellUsed(row, columnId) {
  if (!Array.isArray(row.cells)) return false;
  return row.cells.some(
    (c) => c && c.columnId === columnId && !isAbsentCell(c),
  );
}

/**
 * True when this row belongs to the step. `ingredientRowIds` lists every
 * ingredient the step works on, including ones carried in with no new amount.
 * Any other row, and every row when the field is absent, still comes from cells.
 * @param {TableRow} row
 * @param {TableColumn} column
 * @returns {boolean}
 */
function rowInStep(row, column) {
  if (Array.isArray(column.ingredientRowIds) && row.kind !== "tool" && row.kind !== "prep" && row.kind !== "note") {
    return column.ingredientRowIds.includes(row.id);
  }
  return isCellUsed(row, column.id);
}

/**
 * Shared-column placement applies only when a step defines its rows. Legacy
 * tables keep one column per step.
 * @param {TableColumn[]} columns
 * @returns {boolean}
 */
function tableUsesIngredientRows(columns) {
  return columns.some((column) => Array.isArray(column.ingredientRowIds));
}

/**
 * @param {TableRow} row
 * @param {string} columnId
 * @returns {string}
 */
export function visibleCellText(row, columnId) {
  if (!isCellUsed(row, columnId)) return "";
  const raw = cellDisplayForColumn(row, columnId).trim();
  if (row.kind === "tool") {
    if (!raw || TOOL_FILLER.test(raw)) return "";
  }
  if (TOOL_FILLER.test(raw)) return "";
  return raw;
}

/**
 * @param {RecipeTable} table
 * @returns {TableColumn[]}
 */
export function sortedColumns(table) {
  const cols = Array.isArray(table?.columns) ? [...table.columns] : [];
  cols.sort((a, b) => {
    const ai = typeof a.index === "number" ? a.index : 0;
    const bi = typeof b.index === "number" ? b.index : 0;
    if (ai !== bi) return ai - bi;
    return String(a.id).localeCompare(String(b.id));
  });
  return cols;
}

/**
 * Setup prep first, then ingredient rows ordered so each step's rows are
 * contiguous, then notes and storage as full-width rows under that grid.
 * First-use order is kept when it already makes every step contiguous.
 * When no order makes every step one block, the model's row order is kept.
 * @param {RecipeTable} table
 * @returns {TableRow[]}
 */
export function sortedRows(table) {
  const rows = Array.isArray(table?.rows) ? [...table.rows] : [];
  const preps = rows.filter((r) => r.kind === "prep" && !isStoragePrep(r));
  const storage = rows.filter((r) => isStoragePrep(r));
  const notes = rows.filter((row) => row.kind === "note");
  const body = rows.filter((row) => row.kind !== "prep" && row.kind !== "note");
  const columns = sortedColumns(table);
  return [...preps, ...orderBodyRows(body, columns), ...notes, ...storage];
}

/**
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Escape a step header and break it at commas.
 * @param {string} text
 * @returns {string}
 */
export function escapeHtmlBreakCommas(text) {
  return escapeHtml(breakAtCommas(text)).replace(/\n/g, "<br>");
}

/**
 * First column index where this row is used, or -1.
 * @param {TableRow} row
 * @param {TableColumn[]} columns
 * @returns {number}
 */
export function firstUseColIndex(row, columns) {
  for (let i = 0; i < columns.length; i++) {
    if (rowInStep(row, columns[i])) return i;
  }
  return -1;
}

/**
 * Last column index where this row is used, or -1.
 * @param {TableRow} row
 * @param {TableColumn[]} columns
 * @returns {number}
 */
export function lastUseColIndex(row, columns) {
  for (let i = columns.length - 1; i >= 0; i--) {
    if (rowInStep(row, columns[i])) return i;
  }
  return -1;
}

/**
 * Previous column index where this row is used before `beforeIndex`, or -1.
 * @param {TableRow} row
 * @param {TableColumn[]} columns
 * @param {number} beforeIndex
 * @returns {number}
 */
/**
 * @param {number[]} indexes
 * @returns {boolean}
 */
function indexesAreContiguous(indexes) {
  if (indexes.length <= 1) return true;
  return indexes[indexes.length - 1] - indexes[0] + 1 === indexes.length;
}

/**
 * @param {TableRow[]} rows
 * @param {TableColumn} column
 * @returns {number[]}
 */
function stepUseIndexes(rows, column) {
  /** @type {number[]} */
  const indexes = [];
  rows.forEach((row, index) => {
    if (rowInStep(row, column)) indexes.push(index);
  });
  return indexes;
}

/**
 * @param {TableRow[]} rows
 * @param {TableColumn[]} columns
 * @returns {boolean}
 */
function stepsAreContiguous(rows, columns) {
  return columns.every((column) => indexesAreContiguous(stepUseIndexes(rows, column)));
}

/**
 * Stable first-use order. Rows that participate in no step stay in place.
 * @param {TableRow[]} body
 * @param {TableColumn[]} columns
 * @returns {TableRow[]}
 */
function firstUseOrder(body, columns) {
  const movable = body
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => firstUseColIndex(row, columns) >= 0);
  movable.sort((a, b) => {
    const fa = firstUseColIndex(a.row, columns);
    const fb = firstUseColIndex(b.row, columns);
    if (fa !== fb) return fa - fb;
    return a.index - b.index;
  });
  let cursor = 0;
  return body.map((row) => {
    if (firstUseColIndex(row, columns) < 0) return row;
    const next = movable[cursor];
    cursor += 1;
    return next ? next.row : row;
  });
}

/**
 * Pairwise disagreements with the seeded order. Lower is closer to first use.
 * @param {TableRow[]} order
 * @param {TableRow[]} seeded
 * @returns {number}
 */
function orderDistance(order, seeded) {
  const index = new Map(seeded.map((row, position) => [row, position]));
  let inversions = 0;
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      const ai = index.get(order[i]) ?? 0;
      const bi = index.get(order[j]) ?? 0;
      if (ai > bi) inversions += 1;
    }
  }
  return inversions;
}

/**
 * @param {TableRow[]} order
 * @param {TableRow[]} seeded
 * @param {TableColumn[]} columns
 * @returns {[number, number]}
 */
function orderScore(order, seeded, columns) {
  const contiguous = columns.reduce(
    (count, column) => count + (indexesAreContiguous(stepUseIndexes(order, column)) ? 1 : 0),
    0,
  );
  return [contiguous, -orderDistance(order, seeded)];
}

/**
 * @param {TableRow[]} left
 * @param {TableRow[]} right
 * @param {TableRow[]} seeded
 * @param {TableColumn[]} columns
 * @returns {TableRow[]}
 */
function preferOrder(left, right, seeded, columns) {
  const a = orderScore(left, seeded, columns);
  const b = orderScore(right, seeded, columns);
  if (a[0] !== b[0]) return a[0] > b[0] ? left : right;
  if (a[1] !== b[1]) return a[1] > b[1] ? left : right;
  return right;
}

/**
 * Insert each step's new rows beside the rows it already shares, so the
 * step stays one block. Falls back to a bounded search when that is not enough.
 * Returns null when no order makes every step contiguous.
 * @param {TableRow[]} seeded
 * @param {TableColumn[]} columns
 * @returns {TableRow[] | null}
 */
function placeRowsForSteps(seeded, columns) {
  /** @type {TableRow[]} */
  const ordered = [];
  for (const column of columns) {
    const members = seeded.filter((row) => rowInStep(row, column));
    if (members.length === 0) continue;
    const memberSet = new Set(members);
    const already = ordered.filter((row) => memberSet.has(row));
    const fresh = members.filter((row) => !ordered.includes(row));
    if (fresh.length === 0) continue;
    if (already.length === 0) {
      ordered.push(...fresh);
      continue;
    }
    const start = ordered.indexOf(already[0]);
    const blockOk = already.every((row, offset) => ordered[start + offset] === row);
    if (!blockOk) {
      /** @type {TableRow[]} */
      const gathered = [];
      let inserted = false;
      for (const row of ordered) {
        if (memberSet.has(row)) {
          if (!inserted) {
            gathered.push(...already, ...fresh);
            inserted = true;
          }
          continue;
        }
        gathered.push(row);
      }
      ordered.length = 0;
      ordered.push(...gathered);
      continue;
    }
    const left = ordered.slice();
    left.splice(start, 0, ...fresh);
    const right = ordered.slice();
    right.splice(start + already.length, 0, ...fresh);
    const choice = preferOrder(left, right, seeded, columns);
    ordered.length = 0;
    ordered.push(...choice);
  }
  for (const row of seeded) {
    if (!ordered.includes(row)) ordered.push(row);
  }
  if (stepsAreContiguous(ordered, columns)) return ordered;
  return searchContiguousOrder(seeded, columns);
}

/**
 * Depth-first placement. A step closes once a non-member follows a member,
 * and a closed step cannot take another member. Tries seeded order first.
 * @param {TableRow[]} seeded
 * @param {TableColumn[]} columns
 * @returns {TableRow[] | null}
 */
function searchContiguousOrder(seeded, columns) {
  const count = seeded.length;
  if (count === 0 || count > 16) return null;
  const members = columns.map(
    (column) => new Set(seeded.filter((row) => rowInStep(row, column))),
  );
  const state = columns.map(() => 0);
  /** @type {TableRow[]} */
  const placed = [];
  const used = new Set();
  /** @type {TableRow[] | null} */
  let found = null;
  let nodes = 0;

  const visit = () => {
    if (found || nodes > 250000) return;
    nodes += 1;
    if (placed.length === count) {
      found = placed.slice();
      return;
    }
    for (const row of seeded) {
      if (used.has(row)) continue;
      const next = state.slice();
      let ok = true;
      for (let column = 0; column < columns.length; column++) {
        if (members[column].has(row)) {
          if (state[column] === 2) {
            ok = false;
            break;
          }
          next[column] = 1;
        } else if (state[column] === 1) {
          next[column] = 2;
        }
      }
      if (!ok) continue;
      const previous = state.slice();
      for (let column = 0; column < columns.length; column++) state[column] = next[column];
      placed.push(row);
      used.add(row);
      visit();
      used.delete(row);
      placed.pop();
      for (let column = 0; column < columns.length; column++) state[column] = previous[column];
      if (found) return;
    }
  };
  visit();
  return found;
}

/**
 * @param {TableRow[]} body
 * @param {TableColumn[]} columns
 * @returns {TableRow[]}
 */
function orderBodyRows(body, columns) {
  // Shared-column tables keep a row order that already makes every step one block.
  if (tableUsesIngredientRows(columns) && stepsAreContiguous(body, columns)) return body;
  const seeded = firstUseOrder(body, columns);
  if (columns.length === 0 || stepsAreContiguous(seeded, columns)) return seeded;
  // A greedy gather that still leaves a step split is worse than the model's
  // order (it can stretch an earlier block over later steps). Keep a contiguous
  // order when one exists; otherwise leave the rows where the model put them.
  return placeRowsForSteps(seeded, columns) || body;
}

/**
 * Inclusive row span of the block that will be drawn for this step, or null
 * when the step lists no rows. The block runs from the first listed row to
 * the last, including any rows in between.
 * @param {TableRow[]} rows
 * @param {TableColumn} column
 * @returns {{ rowStart: number, rowEnd: number } | null}
 */
function stepBlockSpan(rows, column) {
  const used = stepUseIndexes(rows, column);
  if (used.length === 0) return null;
  return { rowStart: used[0], rowEnd: used[used.length - 1] };
}

/**
 * @param {{ rowStart: number, rowEnd: number }} left
 * @param {{ rowStart: number, rowEnd: number }} right
 * @returns {boolean}
 */
function spansOverlap(left, right) {
  return left.rowStart <= right.rowEnd && right.rowStart <= left.rowEnd;
}

/**
 * Visual step column for each step id. Steps are sequential by default. The
 * first step, and a step with `parallel === true`, starts at column 0. Every
 * other step starts one column right of the immediately previous step. A
 * shared ingredient row raises the column to that earlier step's column + 1.
 * Each `after` link raises the column to that step's column + 1 and adds no
 * rows. A step also moves right when its block would overlap a block already
 * in that column, so a rowspan cannot cover the row where a later step starts
 * and drop that step. The last step's span is every row.
 * @param {TableRow[]} rows
 * @param {TableColumn[]} columns
 * @returns {Map<string, number>}
 */
export function placeStepColumns(rows, columns) {
  /** @type {{ id: string, col: number, rowIds: string[], span: { rowStart: number, rowEnd: number } | null }[]} */
  const placed = [];
  /** @type {Map<string, number>} */
  const byId = new Map();
  for (let index = 0; index < columns.length; index++) {
    const column = columns[index];
    const rowIds = rows.filter((row) => rowInStep(row, column)).map((row) => row.id);
    const rowSet = new Set(rowIds);
    let col;
    if (index === 0 || column.parallel === true) col = 0;
    else col = placed[index - 1].col + 1;
    for (const earlier of placed) {
      if (earlier.rowIds.some((id) => rowSet.has(id))) col = Math.max(col, earlier.col + 1);
    }
    const links = Array.isArray(column.after) ? column.after : [];
    for (const linked of links) {
      const found = placed.find((item) => item.id === linked);
      if (found) col = Math.max(col, found.col + 1);
    }
    const isFinal = index === columns.length - 1;
    // The drawn last step covers every row, so its column must clear every
    // earlier block. A span of only its listed rows would hide those steps.
    const span =
      isFinal && rows.length > 0
        ? { rowStart: 0, rowEnd: rows.length - 1 }
        : stepBlockSpan(rows, column);
    if (span) {
      while (
        placed.some(
          (earlier) => earlier.col === col && earlier.span && spansOverlap(span, earlier.span),
        )
      ) {
        col += 1;
      }
    }
    placed.push({ id: column.id, col, rowIds, span });
    byId.set(column.id, col);
  }
  return byId;
}

/**
 * How many step columns the grid draws. Legacy tables use one per step.
 * Shared-column tables use the widest placed column.
 * @param {TableColumn[]} columns
 * @param {StepRegion[]} regions
 * @returns {number}
 */
function stepGridWidth(columns, regions) {
  if (!tableUsesIngredientRows(columns)) return columns.length;
  let max = -1;
  for (const region of regions) max = Math.max(max, region.columnIndex);
  return max + 1;
}

/**
 * One cell per step. The cell covers the contiguous rows that step uses,
 * starting at the first of those rows. A step with no ingredient yet has no
 * span; its instruction is drawn in the idle column until something is linked.
 *
 * Legacy tables (no ingredientRowIds) give each step its own column.
 * Tables that list ingredientRowIds place steps in sequence. A step shares an
 * earlier column only when `parallel` is true and it shares no ingredient row
 * with an earlier step. Every step except the last spans only the rows it
 * lists. The last step is the finished dish, so it spans every ingredient row,
 * as legacy tables did. Step numbers stay in list order.
 *
 * @param {TableRow[]} rows
 * @param {TableColumn[]} columns
 * @returns {StepRegion[]}
 */
export function buildStepRegions(rows, columns) {
  if (rows.length === 0) return [];
  const shared = tableUsesIngredientRows(columns);
  const visual = shared ? placeStepColumns(rows, columns) : null;
  return columns.map((col, colIndex) => {
    const used = stepUseIndexes(rows, col);
    const isFinal = colIndex === columns.length - 1;
    let rowStart = 0;
    let rowEnd = -1;
    // The last step is the finished dish, so it covers every ingredient row.
    // Earlier steps still span only the rows they list.
    if (isFinal) {
      rowEnd = rows.length - 1;
    } else if (used.length > 0) {
      rowStart = used[0];
      rowEnd = used[used.length - 1];
    }
    return {
      columnIndex: visual ? (visual.get(col.id) ?? colIndex) : colIndex,
      columnId: col.id,
      stepNumber: colIndex + 1,
      label: col.label || col.id,
      rowStart,
      rowEnd,
      leadIns: [],
    };
  });
}

/**
 * Which step region owns cell (rowIndex, colIndex), if any.
 * Vertical block cells belong to that column's step; lead-ins belong to the
 * step of the row's next use to the right.
 * @param {StepRegion[]} regions
 * @param {number} rowIndex
 * @param {number} colIndex
 * @returns {StepRegion | null}
 */
export function regionForCell(regions, rowIndex, colIndex) {
  for (const region of regions) {
    if (
      region.columnIndex === colIndex &&
      rowIndex >= region.rowStart &&
      rowIndex <= region.rowEnd
    ) {
      return region;
    }
  }
  for (const region of regions) {
    for (const lead of region.leadIns) {
      if (
        lead.rowIndex === rowIndex &&
        colIndex >= lead.colStart &&
        colIndex <= lead.colEnd
      ) {
        return region;
      }
    }
  }
  return null;
}

/**
 * All (row,col) keys owned by a step region.
 * @param {StepRegion} region
 * @returns {Set<string>}
 */
export function regionCellKeys(region) {
  /** @type {Set<string>} */
  const keys = new Set();
  for (let r = region.rowStart; r <= region.rowEnd; r++) {
    keys.add(`${r}:${region.columnIndex}`);
  }
  for (const lead of region.leadIns) {
    for (let c = lead.colStart; c <= lead.colEnd; c++) {
      keys.add(`${lead.rowIndex}:${c}`);
    }
  }
  return keys;
}

/**
 * Outer-edge classes for a cell inside a step region (for CSS borders).
 * Column 0 never gets is-region-left: the sticky label owns that seam via
 * rt-row-label--region-right. Painting both stacks a box-shadow on a border
 * (they do not collapse) and makes the leftmost step edge look thicker.
 * @param {StepRegion} region
 * @param {number} rowIndex
 * @param {number} colIndex
 * @returns {string[]}
 */
export function regionEdgeClasses(region, rowIndex, colIndex) {
  const keys = regionCellKeys(region);
  const key = `${rowIndex}:${colIndex}`;
  if (!keys.has(key)) return [];

  const has = (r, c) => keys.has(`${r}:${c}`);
  /** @type {string[]} */
  const edges = [`is-step-${region.stepNumber}`, "is-region"];

  if (!has(rowIndex - 1, colIndex)) edges.push("is-region-top");
  if (!has(rowIndex + 1, colIndex)) edges.push("is-region-bot");
  // Label column owns the left edge of the first step column.
  if (colIndex > 0 && !has(rowIndex, colIndex - 1)) edges.push("is-region-left");
  if (!has(rowIndex, colIndex + 1)) edges.push("is-region-right");

  return edges;
}

/**
 * Edge classes for a rowspan step cell. The cell draws its own right border.
 * It does not draw a left border, so a gap on that side stays open.
 * @param {StepRegion} region
 * @returns {string[]}
 */
export function mergedBlockEdgeClasses(region) {
  return [
    `is-step-${region.stepNumber}`,
    "is-region",
    "is-merged",
    "is-region-right",
  ];
}

/**
 * Whether the row-label cell should draw a teal right border (left edge of a
 * step region that starts in column 0, including lead-in arms).
 * @param {StepRegion[]} regions
 * @param {number} rowIndex
 * @returns {boolean}
 */
export function labelDrawsRegionRight(regions, rowIndex) {
  for (const region of regions) {
    if (
      region.columnIndex === 0 &&
      rowIndex >= region.rowStart &&
      rowIndex <= region.rowEnd
    ) {
      return true;
    }
    for (const lead of region.leadIns) {
      if (lead.rowIndex === rowIndex && lead.colStart === 0) return true;
    }
  }
  return false;
}

/**
 * @param {TableRow} row
 * @returns {string}
 */
function renderRowLabelHtml(row) {
  const name = formatRowLabel(row);
  const total =
    row.kind === "ingredient" ? formatTotalAmount(row.totalAmount) : "";
  const nameHtml = `<span class="rt-name">${escapeHtml(name)}</span>`;
  const totalHtml = total
    ? `<span class="rt-total">${escapeHtml(total)}</span>`
    : "";
  return `${nameHtml}${totalHtml}`;
}

/**
 * One combined step cell: instruction and any split amounts as separate pills.
 * @param {TableRow[]} rows
 * @param {StepRegion} region
 * @param {string[]} [toolPills]
 * @returns {string}
 */
function renderMergedStepCell(rows, region, toolPills = [], column) {
  const span = region.rowEnd - region.rowStart + 1;
  /** @type {string[]} */
  const amounts = [];
  /** @type {string[]} */
  const toolNotes = [];
  for (let r = region.rowStart; r <= region.rowEnd; r++) {
    const row = rows[r];
    if (row.kind === "tool") {
      const note = visibleCellText(row, region.columnId);
      if (note) toolNotes.push(note);
      continue;
    }
    const chip = amountChipHtml(row, region.columnId);
    if (chip) amounts.push(chip);
  }

  const amountHtml = amounts.length
    ? `<div class="rt-step-amounts">${amounts.join("")}</div>`
    : "";

  const shownTools = [...toolPills, ...toolNotes];
  const toolsHtml = shownTools.length
    ? `<div class="rt-step-tools">${shownTools
        .map((label, index) => `<span data-tool-index="${index}" class="rt-tool-pill">${escapeHtml(label)}</span>`)
        .join("")}</div>`
    : "";

  const extrasHtml = stepFactHtml(column);

  const edges = mergedBlockEdgeClasses(region);
  const gridTop = region.rowStart === 0 ? " is-grid-top" : "";

  return `<td class="rt-cell is-step-block is-step-head${gridTop} ${edges.join(" ")}" rowspan="${span}" data-column-id="${escapeHtml(region.columnId)}" data-step="${region.stepNumber}"><div class="rt-step-block" style="--rt-span:${span}"><div class="rt-step-instruction">${escapeHtmlBreakCommas(region.label)}</div>${extrasHtml}${toolsHtml}${amountHtml}</div></td>`;
}

/**
 * @param {TableColumn | undefined} column
 * @returns {string}
 */
function stepFactHtml(column) {
  if (!column) return "";
  const record = /** @type {TableColumn & { times?: unknown, temperatures?: unknown, notes?: unknown }} */ (
    column
  );
  /** @type {string[]} */
  const spans = [];
  for (const field of ["times", "temperatures", "notes"]) {
    const list = record[field];
    if (!Array.isArray(list)) continue;
    list.forEach((item, index) => {
      const text = typeof item === "string" ? item.trim() : "";
      if (!text) return;
      spans.push(
        `<span data-fact="${field}" data-index="${index}" class="rt-step-fact">${escapeHtml(text)}</span>`,
      );
    });
  }
  return spans.length ? `<div class="rt-step-facts">${spans.join("\n")}</div>` : "";
}

/**
 * Time, temperature, and note lines stored on a step. Plain text only.
 * @param {TableColumn | undefined} column
 * @returns {string[]}
 */
function stepFactLines(column) {
  if (!column) return [];
  const record = /** @type {TableColumn & { times?: unknown, temperatures?: unknown, notes?: unknown }} */ (
    column
  );
  /** @type {string[]} */
  const lines = [];
  for (const list of [record.times, record.temperatures, record.notes]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const text = typeof item === "string" ? item.trim() : "";
      if (text) lines.push(text);
    }
  }
  return lines;
}

/**
 * @param {TableRow} row
 * @param {{ display?: string, amount?: unknown }} cell
 */
function isFullyUsed(row, cell) {
  const total = row.totalAmount;
  const amount = cell.amount;
  if (hasNumericAmount(total) && hasNumericAmount(amount)) {
    const totalAmount = /** @type {{ value: number, unit?: string }} */ (total);
    const cellAmount = /** @type {{ value: number, unit?: string }} */ (amount);
    if (
      totalAmount.unit === cellAmount.unit &&
      Math.abs(totalAmount.value - cellAmount.value) <= 0.01
    ) {
      return true;
    }
  }
  const display = typeof cell.display === "string" ? cell.display.trim() : "";
  return !display && !hasNumericAmount(amount) && !hasDisplayAmount(amount);
}

/**
 * @param {TableColumn} column
 * @param {string[]} toolPills
 * @returns {string}
 */
function stepHeaderHtml(column, toolPills) {
  const toolsHtml = toolPills.length
    ? `<div class="rt-step-tools">${toolPills
        .map((label, index) => `<span data-tool-index="${index}" class="rt-tool-pill">${escapeHtml(label)}</span>`)
        .join("")}</div>`
    : "";
  return `<div class="rt-step-instruction">${escapeHtmlBreakCommas(column.label || "")}</div>${stepFactHtml(column)}${toolsHtml}`;
}

function amountChipHtml(row, columnId) {
  const text = formatAmountChip(row, columnId);
  if (!text) return "";
  return `<span tabindex="0" draggable="true" data-row-id="${escapeHtml(row.id)}" data-column-id="${escapeHtml(columnId)}" class="rt-amount">${escapeHtml(text)}<button type="button" class="rt-chip-remove" tabindex="-1" aria-label="Remove from step">×</button></span>`;
}

/**
 * @typedef {{
 *   row: number,
 *   colStart: number,
 *   colEnd: number,
 *   rowspan: number,
 *   colspan: number,
 *   rightOpen: boolean,
 *   drawTop: boolean,
 *   drawBottom: boolean,
 * }} GapCell
 *
 * @typedef {{
 *   top: boolean[][],
 *   bottom: boolean[][],
 * }} BorderEdges
 */

/**
 * Top and bottom step edges for every ingredient-grid slot, computed
 * right-to-left from the current covered map. A step draws a top edge on
 * the row it starts and a bottom edge on the row it ends. A gap copies
 * the edge of the slot immediately to its right. The rightmost column
 * draws neither edge unless a step occupies it.
 * @param {boolean[][]} covered
 * @param {StepRegion[]} regions
 * @returns {BorderEdges}
 */
function ingredientBorderEdges(covered, regions) {
  const rowCount = covered.length;
  const colCount = rowCount > 0 ? covered[0].length : 0;
  /** @type {number[][]} */
  const start = Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => -1));
  /** @type {number[][]} */
  const end = Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => -1));
  for (const region of regions) {
    if (region.rowEnd < region.rowStart) continue;
    for (let row = region.rowStart; row <= region.rowEnd; row++) {
      start[row][region.columnIndex] = region.rowStart;
      end[row][region.columnIndex] = region.rowEnd;
    }
  }
  /** @type {boolean[][]} */
  const top = Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => false));
  /** @type {boolean[][]} */
  const bottom = Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => false));
  for (let row = 0; row < rowCount; row++) {
    for (let col = colCount - 1; col >= 0; col--) {
      if (covered[row][col]) {
        top[row][col] = start[row][col] === row;
        bottom[row][col] = end[row][col] === row;
      } else if (col + 1 < colCount) {
        top[row][col] = top[row][col + 1];
        bottom[row][col] = bottom[row][col + 1];
      }
    }
  }
  return { top, bottom };
}

/**
 * One blank cell per idle stretch. Adjacent idle columns share a cell only
 * when they need the same top and bottom edges. Consecutive rows share a
 * cell only when the shared edge needs no line and the next row still has
 * that same stretch. A stretch that stops before the last column stays
 * right-open.
 * @param {boolean[][]} covered
 * @param {BorderEdges} edges
 * @returns {GapCell[]}
 */
function gapCells(covered, edges) {
  const rowCount = covered.length;
  const colCount = rowCount > 0 ? covered[0].length : 0;
  /** @type {{ row: number, colStart: number, colEnd: number }[][]} */
  const byRow = Array.from({ length: rowCount }, () => []);
  for (let row = 0; row < rowCount; row++) {
    let col = 0;
    while (col < colCount) {
      if (covered[row][col]) {
        col += 1;
        continue;
      }
      const stretchStart = col;
      while (col < colCount && !covered[row][col]) col += 1;
      const stretchEnd = col - 1;
      let pieceStart = stretchStart;
      for (let pieceCol = stretchStart + 1; pieceCol <= stretchEnd + 1; pieceCol++) {
        const same =
          pieceCol <= stretchEnd &&
          edges.top[row][pieceCol] === edges.top[row][pieceStart] &&
          edges.bottom[row][pieceCol] === edges.bottom[row][pieceStart];
        if (same) continue;
        byRow[row].push({ row, colStart: pieceStart, colEnd: pieceCol - 1 });
        pieceStart = pieceCol;
      }
    }
  }

  /** @type {GapCell[]} */
  const gaps = [];
  const consumed = new Set();
  for (let row = 0; row < rowCount; row++) {
    for (const stretch of byRow[row]) {
      const id = `${row}:${stretch.colStart}:${stretch.colEnd}`;
      if (consumed.has(id)) continue;
      let rowspan = 1;
      while (row + rowspan < rowCount) {
        const next = byRow[row + rowspan].some(
          (item) => item.colStart === stretch.colStart && item.colEnd === stretch.colEnd,
        );
        if (!next) break;
        const last = row + rowspan - 1;
        let blocked = false;
        for (let col = stretch.colStart; col <= stretch.colEnd; col++) {
          if (edges.bottom[last][col] || edges.top[last + 1][col]) {
            blocked = true;
            break;
          }
        }
        if (blocked) break;
        rowspan += 1;
      }
      for (let offset = 0; offset < rowspan; offset++) {
        consumed.add(`${row + offset}:${stretch.colStart}:${stretch.colEnd}`);
      }
      gaps.push({
        row,
        colStart: stretch.colStart,
        colEnd: stretch.colEnd,
        rowspan,
        colspan: stretch.colEnd - stretch.colStart + 1,
        rightOpen: stretch.colEnd < colCount - 1,
        drawTop: edges.top[row][stretch.colStart],
        drawBottom: edges.bottom[row + rowspan - 1][stretch.colStart],
      });
    }
  }
  return gaps;
}

/**
 * A step nobody is linked to yet still needs its instruction, in the idle
 * cell that covers that column. Non-step gaps never draw a left or right
 * border. They draw a top or bottom border only when the declarative
 * right-to-left pass marked that edge.
 * @param {GapCell} gap
 * @param {TableColumn[]} columns
 * @param {StepRegion[]} regions
 * @param {Map<string, string[]>} toolsByColumnId
 * @param {Set<number>} hostedColumns
 * @returns {string}
 */
function renderGapCell(gap, columns, regions, toolsByColumnId, hostedColumns) {
  /** @type {string[]} */
  const headers = [];
  for (let col = gap.colStart; col <= gap.colEnd; col++) {
    if (!hostedColumns.has(col)) continue;
    const region = regions.find((item) => item.columnIndex === col && item.rowEnd < item.rowStart);
    const column = region
      ? columns.find((item) => item.id === region.columnId)
      : columns[col];
    if (!column || !region) continue;
    headers.push(stepHeaderHtml(column, toolsByColumnId.get(column.id) || []));
    hostedColumns.delete(col);
  }
  /** @type {string[]} */
  const classes = ["rt-cell", "is-gap"];
  if (gap.rightOpen) classes.push("righthide");
  else classes.push("is-region", "is-region-right");
  const singleHost = headers.length === 1 && gap.colspan === 1;
  if (singleHost) classes.push("is-step-block", "is-step-head");
  else {
    if (gap.drawTop) classes.push("draw-top");
    if (gap.drawBottom) classes.push("draw-bottom");
  }
  const hostRegion = singleHost
    ? regions.find((item) => item.columnIndex === gap.colStart && item.rowEnd < item.rowStart)
    : undefined;
  const host = hostRegion
    ? columns.find((item) => item.id === hostRegion.columnId)
    : undefined;
  const columnAttr = host
    ? ` data-column-id="${escapeHtml(host.id)}" data-step="${hostRegion ? hostRegion.stepNumber : gap.colStart + 1}"`
    : "";
  const rowSpan = gap.rowspan > 1 ? ` rowspan="${gap.rowspan}"` : "";
  const colSpan = gap.colspan > 1 ? ` colspan="${gap.colspan}"` : "";
  return `<td class="${classes.join(" ")}"${rowSpan}${colSpan}${columnAttr}>${headers.join("")}</td>`;
}

/**
 * @param {TableRow[]} stepRows
 * @param {TableColumn[]} columns
 * @param {StepRegion[]} regions
 * @param {Map<string, string[]>} toolsByColumnId
 * @returns {string}
 */
/**
 * Issues the banner and the row highlight should show.
 * bannerSuppressed keeps a code on row.issues for the checker while the
 * rendered table omits it, because that display was already removed.
 * @param {TableRow} row
 * @returns {string[]}
 */
function bannerIssues(row) {
  if (!Array.isArray(row.issues)) return [];
  const hidden = new Set(Array.isArray(row.bannerSuppressed) ? row.bannerSuppressed : []);
  return row.issues.filter((code) => typeof code === "string" && !hidden.has(code));
}

function renderIngredientRows(stepRows, columns, regions, toolsByColumnId) {
  const width = stepGridWidth(columns, regions);
  const covered = stepRows.map(() => Array.from({ length: width }, () => false));
  for (const region of regions) {
    if (region.rowEnd < region.rowStart) continue;
    for (let row = region.rowStart; row <= region.rowEnd; row++) {
      covered[row][region.columnIndex] = true;
    }
  }
  const gaps = gapCells(covered, ingredientBorderEdges(covered, regions));
  /** @type {Map<string, GapCell>} */
  const gapAt = new Map(gaps.map((gap) => [`${gap.row}:${gap.colStart}`, gap]));
  const skip = new Set();
  for (const region of regions) {
    if (region.rowEnd < region.rowStart) continue;
    for (let row = region.rowStart; row <= region.rowEnd; row++) {
      if (row === region.rowStart) continue;
      skip.add(`${row}:${region.columnIndex}`);
    }
  }
  for (const gap of gaps) {
    for (let row = gap.row; row < gap.row + gap.rowspan; row++) {
      for (let col = gap.colStart; col <= gap.colEnd; col++) {
        if (row === gap.row && col === gap.colStart) continue;
        skip.add(`${row}:${col}`);
      }
    }
  }
  const hostedColumns = new Set(
    regions.filter((region) => region.rowEnd < region.rowStart).map((region) => region.columnIndex),
  );

  return stepRows
    .map((row, rowIndex) => {
      /** @type {string[]} */
      const cells = [];
      for (let colIndex = 0; colIndex < width; colIndex++) {
        const key = `${rowIndex}:${colIndex}`;
        if (skip.has(key)) continue;
        const region = regions.find(
          (item) =>
            item.columnIndex === colIndex &&
            item.rowStart === rowIndex &&
            item.rowEnd >= item.rowStart,
        );
        if (region) {
          const column = columns.find((item) => item.id === region.columnId) || columns[colIndex];
          cells.push(
            renderMergedStepCell(
              stepRows,
              region,
              toolsByColumnId.get(region.columnId) || [],
              column,
            ),
          );
          continue;
        }
        const gap = gapAt.get(key);
        if (gap) cells.push(renderGapCell(gap, columns, regions, toolsByColumnId, hostedColumns));
      }
      const kind = row.kind === "tool" ? "tool" : "ingredient";
      const visibleIssues = bannerIssues(row);
      const flagged = visibleIssues.length > 0;
      const issueTitle = flagged
        ? ` title="${escapeHtml(visibleIssues.map((code) => warningPhrase(code)).join(" "))}"`
        : "";
      return `<tr class="rt-row rt-row--${kind}${flagged ? " rt-row--issue" : ""}" data-row-id="${escapeHtml(row.id)}" data-kind="${kind}"${issueTitle}><th scope="row" class="rt-row-label">${renderRowLabelHtml(row)}</th>${cells.join("")}</tr>`;
    })
    .join("");
}

/**
 * Pure HTML string renderer (easy to unit test without a DOM).
 * @param {RecipeTable} table
 * @param {RenderOpts} [opts]
 * @returns {string}
 */
export function renderRecipeTableHtml(table, opts = {}) {
  const showToolsInSteps = opts.showToolsInSteps !== false;
  const source = structuredClone(table);
  const hasStepTools = (source.columns || []).some((column) => columnTools(column).length > 0);
  if (hasStepTools) {
    source.rows = (source.rows || []).filter((row) => row.kind !== "tool");
    if (!showToolsInSteps) source.rows.push(...deriveToolRowsFromColumns(source));
  }
  const columns = sortedColumns(source);
  const rows = sortedRows(source);

  /** @type {Map<string, string[]>} */
  const toolsByColumnId = new Map();
  let stepRows = rows.filter((row) => row.kind !== "prep" && row.kind !== "note");

  if (showToolsInSteps && hasStepTools) {
    for (const column of columns) {
      const labels = columnTools(column).map((tool) =>
        tool.purpose ? `${tool.name}: ${tool.purpose}` : tool.name,
      );
      if (labels.length) toolsByColumnId.set(column.id, labels);
    }
    stepRows = stepRows.filter((row) => row.kind !== "tool");
  } else if (showToolsInSteps) {
    for (const tool of stepRows.filter((row) => row.kind === "tool")) {
      const first = firstUseColIndex(tool, columns);
      if (first < 0) continue;
      const cid = columns[first].id;
      const list = toolsByColumnId.get(cid) || [];
      const purpose = visibleCellText(tool, cid);
      const name = formatRowLabel(tool);
      list.push(purpose ? `${name}: ${purpose}` : name);
      toolsByColumnId.set(cid, list);
    }
    stepRows = stepRows.filter((r) => r.kind !== "tool");
  }

  const regions = buildStepRegions(stepRows, columns);
  const gridWidth = stepGridWidth(columns, regions);

  const colspan = gridWidth + 1;
  const prepHtml = renderBandRows(
    rows.filter((row) => row.kind === "prep" && !isStoragePrep(row)),
    colspan,
    "prep",
    "PREP",
  );
  const noteBand = renderBandRows(
    rows.filter((row) => row.kind === "note"),
    colspan,
    "notes",
    "NOTE",
  );
  const storageHtml = renderBandRows(
    rows.filter((row) => isStoragePrep(row)),
    colspan,
    "storage",
    "KEEP",
  );
  const notesText = typeof opts.notes === "string" ? opts.notes.trim() : "";
  const notesHtml = notesText
    ? renderBandRows(
        [{ id: "recipe-notes", kind: "prep", label: notesText }],
        colspan,
        "notes",
        "NOTE",
      )
    : "";

  const bodyRows = renderIngredientRows(stepRows, columns, regions, toolsByColumnId);

  const caption = opts.caption
    ? `<caption class="rt-caption">${escapeHtml(opts.caption)}</caption>`
    : "";
  const banner = opts.sampleBanner
    ? `<p class="rt-sample-banner">${escapeHtml(opts.sampleBanner)}</p>`
    : "";
  const warning = renderFindingGroups(table, rows);
  const colgroup = `<colgroup><col class="rt-col-label" />${Array.from(
    { length: gridWidth },
    () => `<col class="rt-col-step" />`,
  ).join("")}</colgroup>`;

  return `${banner}${warning}<div class="rt-table-wrap"><div class="rt-table-scroll"><table class="rt-recipe-table">${caption}${colgroup}<tbody>${prepHtml}${bodyRows}${noteBand}${storageHtml}${notesHtml}</tbody></table></div></div>`;
}

/**
 * Human phrase for a kept-table warning code.
 * @param {string} code
 * @returns {string}
 */
export function warningPhrase(code) {
  switch (code) {
    case "blank_with_partial":
      return "A row mixes a blank whole-use cell with partial amounts.";
    case "numeric_and_display_pills":
      return "A row mixes numeric amounts with display-only pills.";
    case "display_total_with_numeric_cells":
      return "A display-only total sits next to numeric cell amounts.";
    case "rows_out_of_first_use_order":
      return "Rows were not in first-use order. They are shown in first-use order.";
    case "amount_sum_mismatch":
      return "A row's amounts do not add up to its total.";
    case "amount_unit_mismatch":
      return "A row uses more than one unit for its amounts.";
    case "invalid_cell":
      return "A cell could not be matched to a step.";
    case "column_missing_label":
      return "A step is missing its header.";
    case "duplicate_graph_node":
      return "Two items shared an id. Steps and rows are kept separate.";
    case "duplicate_column_id":
      return "Two steps share the same id.";
    case "duplicate_row_id":
      return "Two rows share the same id.";
    case "missing_steps":
      return "The table has no steps.";
    case "missing_rows":
      return "The table has no rows.";
    case "invalid_column":
      return "A step could not be read.";
    case "column_missing_step_node":
      return "A step is missing from the layout.";
    case "invalid_row":
      return "A row could not be read.";
    case "invalid_row_kind":
      return "A row is not an ingredient, tool, or prep note.";
    case "row_missing_label":
      return "A row is missing its name.";
    case "row_missing_graph_node":
      return "A row is missing from the layout.";
    case "prep_rows_not_first":
      return "A setup note is not at the top of the table.";
    case "storage_rows_not_last":
      return "A storage note is not at the bottom of the table.";
    case "invalid_prep_phase":
      return "A prep note has an unknown phase.";
    case "prep_phase_mismatch":
      return "A prep note disagrees with its layout entry.";
    case "prep_row_has_step_cells":
      return "A prep note is marked inside a step.";
    case "label_embeds_amount":
      return "An ingredient name includes its amount.";
    case "cell_unknown_column":
      return "A cell points at a step that is not in the table.";
    case "cell_missing_display":
      return "A cell is missing its text.";
    case "range_must_be_display_only":
      return "A range amount needs to be shown as text.";
    case "whole_amount_display_forbidden":
      return "A whole-use cell also has its own amount.";
    case "partial_missing_ingredient_name":
      return "A partial amount does not name its ingredient.";
    case "row_missing_total_display":
      return "An ingredient is missing its total.";
    case "row_missing_cells":
      return "A row is missing its cells.";
    case "invalid_edge":
      return "A link between an item and a step could not be read.";
    case "invalid_edge_endpoints":
      return "A link between an item and a step is incomplete.";
    case "edge_unknown_node":
      return "A link points at an item that is not in the table.";
    case "invalid_graph_node":
      return "A layout entry could not be read.";
    case "invalid_node_kind":
      return "A layout entry has an unknown kind.";
    case "missing_graph":
      return "The layout for this table is missing.";
    case "missing_table":
      return "The table itself is missing.";
    case "missing_recipe_title":
      return "The recipe is missing its title.";
    case "unsupported_version":
      return "This table uses a version the extension does not read.";
    case "payload_not_object":
      return "The recipe data was not a table.";
    case "empty_response":
      return "The recipe data was empty.";
    case "json_parse_failed":
      return "The recipe data could not be read.";
    case "model_reported_no_recipe":
      return "No recipe was found in the page.";
    default:
      return "This table was kept even though part of it could not be checked.";
  }
}

/**
 * @param {RecipeTable} table
 * @param {TableRow[]} rows
 * @returns {string[]}
 */
function warningCodesFor(table, rows) {
  /** @type {Set<string>} */
  const visible = new Set();
  /** @type {Set<string>} */
  const suppressed = new Set();
  for (const row of rows) {
    const hidden = new Set(Array.isArray(row.bannerSuppressed) ? row.bannerSuppressed : []);
    if (!Array.isArray(row.issues)) continue;
    for (const code of row.issues) {
      if (typeof code !== "string") continue;
      if (hidden.has(code)) suppressed.add(code);
      else visible.add(code);
    }
  }
  /** @type {string[]} */
  const codes = [];
  if (Array.isArray(table.warnings)) {
    for (const code of table.warnings) {
      // syncReviewFlags copies every row issue onto the table, including a
      // pill the normalizer already removed. Skip those when no row still shows them.
      if (suppressed.has(code) && !visible.has(code)) continue;
      codes.push(code);
    }
  }
  for (const code of visible) codes.push(code);
  return [...new Set(codes)].filter((code) => code !== "rows_out_of_first_use_order");
}

/**
 * One collapsed group per warning the table still shows.
 * The count is how many rows still show that code.
 * A code that lives only on table.warnings has count 0 and the phrase alone.
 * Each affected row line is the ingredient label, without the group phrase.
 * @param {RecipeTable} table
 * @param {TableRow[]} rows
 * @returns {string}
 */
function renderFindingGroups(table, rows) {
  return warningCodesFor(table, rows)
    .map((code) => {
      const phrase = warningPhrase(code);
      const affected = rows.filter((row) => bannerIssues(row).includes(code));
      const messages =
        affected.length > 0
          ? affected
              .map(
                (row) =>
                  `<p class="rt-finding-row">${escapeHtml(formatRowLabel(row))}</p>`,
              )
              .join("")
          : `<p class="rt-finding-row">${escapeHtml(phrase)}</p>`;
      return `<details class="rt-table-warning"><summary>${escapeHtml(phrase)} <span class="rt-finding-count">${affected.length}</span></summary>${messages}</details>`;
    })
    .join("");
}

/**
 * Full-width setup or storage band. Storage reuses the prep row styling.
 * @param {TableRow[]} bandRows
 * @param {number} colspan
 * @param {string} kind
 * @param {string} tag
 * @returns {string}
 */
function renderBandRows(bandRows, colspan, kind, tag) {
  return bandRows
    .map((row) => {
      return `<tr class="rt-row rt-row--prep" data-row-id="${escapeHtml(row.id)}" data-kind="${kind}"><td class="rt-prep" colspan="${colspan}"><span class="rt-prep-body"><span class="rt-prep-tag">${tag}</span><span class="rt-prep-text">${escapeHtml(formatRowLabel(row))}</span></span></td></tr>`;
    })
    .join("");
}

/**
 * Plain-text / TSV copy of the table for the clipboard.
 * @param {RecipeTable} table
 * @returns {string}
 */
export function recipeTableToPlainText(table, opts = {}) {
  const columns = sortedColumns(table);
  const rows = sortedRows(table);
  const header = ["Item", ...columns.map((c) => c.label || c.id)].join("\t");
  const lines = [header];
  for (const row of rows) {
    if (row.kind === "prep" || row.kind === "note") {
      const tag = row.kind === "note" ? "NOTE" : isStoragePrep(row) ? "KEEP" : "PREP";
      lines.push([`${tag} ${formatRowLabel(row)}`, ...columns.map(() => "")].join("\t"));
      continue;
    }
    const cells = columns.map((c) => {
      if (!isCellUsed(row, c.id)) return "";
      if (row.kind === "tool") return visibleCellText(row, c.id) || "✓";
      return formatAmountChip(row, c.id) || "✓";
    });
    lines.push([formatRowLabelWithTotal(row), ...cells].join("\t"));
  }
  for (const column of columns) {
    for (const tool of columnTools(column)) {
      const cells = columns.map((item) =>
        item.id === column.id ? tool.purpose || "✓" : "",
      );
      lines.push([tool.name, ...cells].join("\t"));
    }
  }
  for (const column of columns) {
    const facts = stepFactLines(column);
    if (!facts.length) continue;
    const factCells = columns.map((item) => (item.id === column.id ? facts.join("; ") : ""));
    lines.push([column.label || column.id, ...factCells].join("\t"));
  }
  const notes = typeof opts.notes === "string" ? opts.notes.trim() : "";
  if (notes) lines.push(`NOTE\t${notes}`);
  return lines.join("\n");
}

/**
 * Show the right-edge fade only while more columns remain to scroll.
 * At scroll end the last 140px step must not look clipped by the fade.
 * @param {ParentNode} root
 */
export function attachTableScrollFade(root) {
  const wrap =
    typeof Element !== "undefined" &&
    root instanceof Element &&
    root.classList?.contains("rt-table-wrap")
      ? root
      : root.querySelector?.(".rt-table-wrap");
  const scroll = wrap?.querySelector?.(".rt-table-scroll");
  if (!wrap || !scroll) return;

  const update = () => {
    const max = scroll.scrollWidth - scroll.clientWidth;
    // Subpixel scrollLeft often lands ~1–2px short of max on Chromium.
    const remaining = max - scroll.scrollLeft;
    const atEnd = max <= 1 || remaining < 2.5;
    wrap.classList.toggle("is-scroll-end", atEnd);
    wrap.classList.toggle("is-scroll-start", scroll.scrollLeft <= 1);
  };

  scroll.addEventListener("scroll", update, { passive: true });
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(update).observe(scroll);
  }
  update();
}

/**
 * @param {RecipeTable} table
 * @param {ParentNode & { innerHTML: string }} container
 * @param {RenderOpts} [opts]
 */
export function mountRecipeTable(table, container, opts = {}) {
  container.innerHTML = renderRecipeTableHtml(table, opts);
  attachTableScrollFade(container);
}
