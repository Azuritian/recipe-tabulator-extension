/**
 * Pure answers for the editor: is this edit allowed, and if not, why?
 * The page and the tests both call this module. Mutations stay in ops.js.
 */

import { parseAmount, toPayloadAmount } from "./amount.js";
import { canonicalUnit } from "./units.js";
import { buildGraphFromTable, columnTools, isBarePartialDisplay, validateRecipePayload } from "../llm/schema.js";
import { isCellUsed, placeStepColumns, sortedColumns, sortedRows, warningPhrase } from "../table/render.js";

/**
 * @param {string} label
 * @returns {string}
 */
export function normalizeIngredientName(label) {
  return String(label || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * @param {string} left
 * @param {string} right
 * @returns {boolean}
 */
export function ingredientNamesMatch(left, right) {
  const a = normalizeIngredientName(left);
  const b = normalizeIngredientName(right);
  return a.length > 0 && a === b;
}

/**
 * @param {import('./ops.js').EditTable} table
 * @returns {{ columns: import('../table/render.js').TableColumn[], rows: import('../table/render.js').TableRow[], placed: Map<string, number> }}
 */
function grid(table) {
  const columns = sortedColumns(/** @type {import('../table/render.js').RecipeTable} */ (table));
  const rows = sortedRows(/** @type {import('../table/render.js').RecipeTable} */ (table)).filter(
    (row) => row && row.kind !== "prep" && row.kind !== "note" && row.kind !== "tool",
  );
  return { columns, rows, placed: placeStepColumns(rows, columns) };
}

/**
 * @param {import('../table/render.js').TableColumn} column
 * @param {import('../table/render.js').TableRow} row
 * @returns {boolean}
 */
function stepListsRow(column, row) {
  if (Array.isArray(column.ingredientRowIds)) return column.ingredientRowIds.includes(row.id);
  return isCellUsed(row, column.id);
}

/**
 * @param {import('../table/render.js').TableRow[]} rows
 * @param {import('../table/render.js').TableColumn} column
 * @returns {{ rowStart: number, rowEnd: number } | null}
 */
function listedSpan(rows, column) {
  /** @type {number[]} */
  const indexes = [];
  rows.forEach((row, index) => {
    if (stepListsRow(column, row)) indexes.push(index);
  });
  if (indexes.length === 0) return null;
  return { rowStart: indexes[0], rowEnd: indexes[indexes.length - 1] };
}

/**
 * @param {import('../table/render.js').TableColumn} column
 * @param {import('../table/render.js').TableRow[]} rows
 * @returns {string[]}
 */
function listedIds(column, rows) {
  return rows.filter((row) => stepListsRow(column, row)).map((row) => row.id);
}

/**
 * @param {string} name
 * @returns {string}
 */
function normalizeToolName(name) {
  return String(name || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/**
 * @param {import('./ops.js').EditTable} table
 * @param {string} keepRowId
 * @param {string} dropRowId
 * @returns {{ ok: true, reason: string } | { ok: false, reason: string }}
 */
export function mergeRowsDecision(table, keepRowId, dropRowId) {
  const rows = table.rows || [];
  const keep = rows.find((row) => row && row.id === keepRowId && row.kind === "ingredient");
  const drop = rows.find((row) => row && row.id === dropRowId && row.kind === "ingredient");
  if (!keep || !drop || keep === drop) {
    return { ok: false, reason: "Choose two different ingredients." };
  }
  if (!ingredientNamesMatch(String(keep.label || ""), String(drop.label || ""))) {
    return { ok: false, reason: "These ingredients have different names." };
  }
  return { ok: true, reason: "" };
}

/**
 * Leftmost step whose listed rows are closest to this ingredient-row index.
 * The finished dish's drawn span is not treated as covering every row.
 * @param {import('./ops.js').EditTable} table
 * @param {number} ingredientRowIndex
 * @returns {{ columnId: string, distance: number } | null}
 */
export function closestStep(table, ingredientRowIndex) {
  if (!Number.isInteger(ingredientRowIndex)) return null;
  const { columns, rows, placed } = grid(table);
  if (ingredientRowIndex < 0 || ingredientRowIndex >= rows.length) return null;
  /** @type {{ columnId: string, distance: number, visual: number, index: number } | null} */
  let best = null;
  columns.forEach((column, index) => {
    const span = listedSpan(rows, column);
    if (!span) return;
    const distance =
      ingredientRowIndex < span.rowStart
        ? span.rowStart - ingredientRowIndex
        : ingredientRowIndex > span.rowEnd
          ? ingredientRowIndex - span.rowEnd
          : 0;
    const visual = placed.get(column.id) ?? index;
    if (
      !best ||
      distance < best.distance ||
      (distance === best.distance && visual < best.visual) ||
      (distance === best.distance && visual === best.visual && index < best.index)
    ) {
      best = { columnId: column.id, distance, visual, index };
    }
  });
  if (!best) return null;
  return { columnId: best.columnId, distance: best.distance };
}

/**
 * @param {import('./ops.js').EditTable} table
 * @param {string} rowId
 * @param {string} columnId
 * @returns {{ ok: true, reason: string } | { ok: false, reason: string }}
 */
export function ingredientDropDecision(table, rowId, columnId) {
  const { columns, rows } = grid(table);
  const row = rows.find((item) => item.id === rowId);
  const column = columns.find((item) => item.id === columnId);
  if (!row || !column) return { ok: false, reason: "That drop does not land on a step." };
  if (stepListsRow(column, row)) {
    return { ok: false, reason: "This ingredient is already in that step." };
  }
  return { ok: true, reason: "" };
}

/**
 * @param {import('./ops.js').EditTable} table
 * @param {string} columnId
 * @param {"top" | "bottom"} edge
 * @param {"grow" | "shrink"} direction
 * @returns {{ ok: true, reason: string, rowId: string } | { ok: false, reason: string, rowId?: string }}
 */
export function stepEdgeDecision(table, columnId, edge, direction) {
  const { columns, rows } = grid(table);
  const column = columns.find((item) => item.id === columnId);
  if (!column || (edge !== "top" && edge !== "bottom") || (direction !== "grow" && direction !== "shrink")) {
    return { ok: false, reason: "That edge does not move a row." };
  }
  const span = listedSpan(rows, column);
  if (!span) return { ok: false, reason: "No ingredient row sits next to that edge." };
  if (direction === "grow") {
    const index = edge === "top" ? span.rowStart - 1 : span.rowEnd + 1;
    const row = rows[index];
    if (!row) return { ok: false, reason: "No ingredient row sits next to that edge." };
    return { ok: true, reason: "", rowId: row.id };
  }
  const index = edge === "top" ? span.rowStart : span.rowEnd;
  const row = rows[index];
  if (!row || !stepListsRow(column, row)) {
    return { ok: false, reason: "No ingredient row sits next to that edge." };
  }
  return { ok: true, reason: "", rowId: row.id };
}

/**
 * @param {import('../table/render.js').TableColumn} column
 * @returns {Set<string>}
 */
function toolKeys(column) {
  /** @type {Set<string>} */
  const keys = new Set();
  for (const tool of columnTools(column)) {
    const key = normalizeToolName(tool.name);
    if (key) keys.add(key);
  }
  return keys;
}

/**
 * Warning when a parallel step uses the same tool as a step in its time column.
 * @param {import('./ops.js').EditTable} table
 * @param {string} columnId
 * @returns {string | null}
 */
export function sharedToolWarning(table, columnId) {
  const { columns, placed } = grid(table);
  const column = columns.find((item) => item.id === columnId);
  if (!column || column.parallel !== true) return null;
  const visual = placed.get(columnId);
  if (visual === undefined) return null;
  const mine = toolKeys(column);
  if (mine.size === 0) return null;
  for (const other of columns) {
    if (other.id === columnId || placed.get(other.id) !== visual) continue;
    for (const key of toolKeys(other)) {
      if (mine.has(key)) return "This step uses the same tool as a step it overlaps.";
    }
  }
  return null;
}

/**
 * @param {import('./ops.js').EditTable} table
 * @param {string} columnId
 * @returns {{ ok: boolean, reason: string, confirm: boolean }}
 */
export function parallelToggleDecision(table, columnId) {
  const { columns, rows } = grid(table);
  const index = columns.findIndex((column) => column.id === columnId);
  if (index < 0) return { ok: false, reason: "That step is not in this table.", confirm: false };
  if (index === 0) return { ok: false, reason: "The first step starts the timeline.", confirm: false };
  if (index === columns.length - 1) {
    return { ok: false, reason: "The finished dish spans every row.", confirm: false };
  }
  const current = columns[index];
  const previous = columns[index - 1];
  const shared = listedIds(current, rows).some((id) => listedIds(previous, rows).includes(id));
  if (shared) {
    return {
      ok: false,
      reason: "This step shares an ingredient with the previous step.",
      confirm: false,
    };
  }
  const before = grid(table).placed.get(columnId);
  const next = structuredClone(table);
  const column = (next.columns || []).find((item) => item && item.id === columnId);
  if (!column) return { ok: false, reason: "That step is not in this table.", confirm: false };
  column.parallel = column.parallel !== true;
  const after = grid(next).placed.get(columnId);
  if (before === after) {
    return { ok: false, reason: "Parallel would not change this step's column.", confirm: false };
  }
  const warning = sharedToolWarning(next, columnId);
  if (warning) return { ok: true, reason: warning, confirm: true };
  return { ok: true, reason: "", confirm: false };
}

/**
 * Last list position of a step already placed in `visualColumn` whose rows
 * end above `rowId`. Returns -1 when no such step exists.
 * @param {import('./ops.js').EditTable} table
 * @param {number} visualColumn
 * @param {string} [rowId]
 * @returns {number}
 */
function lastStepAboveInColumn(table, visualColumn, rowId) {
  if (!rowId) return -1;
  const { columns, rows, placed } = grid(table);
  const rowIndex = rows.findIndex((row) => row.id === rowId);
  if (rowIndex < 0) return -1;
  let lastAbove = -1;
  columns.forEach((column, position) => {
    const visual = placed.get(column.id) ?? position;
    if (visual !== visualColumn) return;
    const span = listedSpan(rows, column);
    if (span && span.rowEnd < rowIndex) lastAbove = position;
  });
  return lastAbove;
}

/**
 * @param {import('./ops.js').EditTable} table
 * @param {number} visualColumn
 * @param {string} [rowId]
 * @returns {number}
 */
export function visualInsertIndex(table, visualColumn, rowId) {
  const lastAbove = lastStepAboveInColumn(table, visualColumn, rowId);
  if (lastAbove >= 0) return lastAbove + 1;
  const { columns, placed } = grid(table);
  let index = columns.length;
  columns.forEach((column, position) => {
    const visual = placed.get(column.id) ?? position;
    if (visual >= visualColumn && position < index) index = position;
  });
  return index;
}

/**
 * A gap insert below an earlier step in the same visual column needs
 * `parallel` so placement can land the new step in that column.
 * @param {import('./ops.js').EditTable} table
 * @param {number} visualColumn
 * @param {string} [rowId]
 * @returns {boolean}
 */
export function gapInsertParallel(table, visualColumn, rowId) {
  if (lastStepAboveInColumn(table, visualColumn, rowId) < 0) return false;
  if (visualColumn === 0) return true;
  const { columns, rows, placed } = grid(table);
  const row = rows.find((item) => item.id === rowId);
  if (!row) return false;
  return columns.some((column, position) => {
    const visual = placed.get(column.id) ?? position;
    return visual === visualColumn - 1 && stepListsRow(column, row);
  });
}

/**
 * @param {import('./ops.js').EditTable} table
 * @param {string} columnId
 * @returns {{ id: string, label: string, ok: boolean, reason: string }[]}
 */
export function stepMenuRows(table, columnId) {
  return (table.rows || [])
    .filter((row) => row && row.kind === "ingredient" && row.id)
    .map((row) => {
      const decision = ingredientDropDecision(table, row.id, columnId);
      return {
        id: row.id,
        label: String(row.label || ""),
        ok: decision.ok,
        reason: decision.reason,
      };
    });
}

const KNOWN_UNITS = new Set([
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
  "pinch",
  "clove",
  "slice",
  "can",
  "bunch",
  "pack",
  "each",
  "to taste",
]);

/**
 * A blank cell that currently means "use the whole ingredient".
 * @param {{ totalAmount?: { value?: number, unit?: string } }} row
 * @param {{ display?: string, unassigned?: boolean, amount?: { value?: number, unit?: string, display?: string } }} cell
 * @returns {boolean}
 */
function wholeUseCell(row, cell) {
  if (!cell || cell.unassigned) return false;
  if (typeof cell.display === "string" && cell.display.trim()) return false;
  const total = row.totalAmount;
  const amount = cell.amount;
  if (!total || !amount) return false;
  if (typeof total.value === "number" && typeof amount.value === "number") {
    return amount.unit === total.unit && Math.abs(amount.value - total.value) <= 0.01;
  }
  return !(typeof amount.display === "string" && amount.display.trim());
}

/**
 * @param {string} text
 * @param {string} [previousUnit]
 * @returns {{ value?: number, unit: string, display: string }}
 */
function amountPayload(text, previousUnit = "") {
  const raw = String(text || "").trim();
  const parts = raw.split(/\s+/);
  const tail = parts.length > 1 ? canonicalUnit(parts[parts.length - 1]) : "";
  const known = KNOWN_UNITS.has(tail);
  const parsed = known ? parseAmount(parts.slice(0, -1).join(" "), tail) : parseAmount(raw, previousUnit);
  const payload = toPayloadAmount(parsed);
  if (parsed.kind === "number" && !known) {
    payload.unit = previousUnit || payload.unit || "";
    const quiet = !payload.unit || payload.unit === "count";
    payload.display = quiet ? String(parsed.value) : payload.display;
    if (previousUnit === "count") payload.unit = "count";
  }
  return payload;
}

/**
 * @param {import('./ops.js').EditTable} table
 * @param {{ field: string, rowId?: string, columnId?: string, fact?: string, index?: number }} target
 * @param {string} text
 * @returns {{ ok: true, reason: string } | { ok: false, reason: string }}
 */
function applyText(table, target, text) {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  if (target.field === "row-label") {
    const row = (table.rows || []).find((item) => item && item.id === target.rowId);
    if (!row) return { ok: false, reason: "That row is not in this table." };
    row.label = value;
    return { ok: true, reason: "" };
  }
  if (target.field === "row-total") {
    const row = (table.rows || []).find((item) => item && item.id === target.rowId && item.kind === "ingredient");
    if (!row) return { ok: false, reason: "That row has no amount." };
    const wholes = (row.cells || []).filter((cell) => wholeUseCell(row, cell));
    const previous = row.totalAmount && typeof row.totalAmount.unit === "string" ? row.totalAmount.unit : "";
    row.totalAmount = amountPayload(value, previous);
    for (const cell of wholes) {
      cell.display = "";
      cell.amount = {
        value: row.totalAmount.value,
        unit: row.totalAmount.unit,
        display: "",
      };
    }
    return { ok: true, reason: "" };
  }
  if (target.field === "step-label") {
    const column = (table.columns || []).find((item) => item && item.id === target.columnId);
    if (!column) return { ok: false, reason: "That step is not in this table." };
    column.label = value;
    return { ok: true, reason: "" };
  }
  if (target.field === "step-fact") {
    const column = (table.columns || []).find((item) => item && item.id === target.columnId);
    const fact = target.fact;
    if (!column || (fact !== "times" && fact !== "temperatures" && fact !== "notes")) {
      return { ok: false, reason: "That text is not on the table." };
    }
    const list = Array.isArray(column[fact]) ? column[fact] : [];
    column[fact] = list;
    const index = target.index ?? 0;
    if (!value) list.splice(index, 1);
    else list[index] = value;
    return { ok: true, reason: "" };
  }
  if (target.field === "tool") {
    const column = (table.columns || []).find((item) => item && item.id === target.columnId);
    if (!column || !Array.isArray(column.tools) || !column.tools[target.index ?? 0]) {
      return { ok: false, reason: "That tool is not on this step." };
    }
    if (!value) return { ok: false, reason: warningPhrase("invalid_column") };
    const [name, ...rest] = value.split(":");
    const tool = { name: name.trim() };
    const purpose = rest.join(":").trim();
    if (purpose) tool.purpose = purpose;
    column.tools[target.index ?? 0] = tool;
    return { ok: true, reason: "" };
  }
  if (target.field === "amount") {
    const row = (table.rows || []).find((item) => item && item.id === target.rowId && item.kind === "ingredient");
    const cell = row?.cells?.find((item) => item && item.columnId === target.columnId);
    if (!row || !cell) return { ok: false, reason: "That amount is not on this step." };
    if (isBarePartialDisplay(value, row.label)) {
      return { ok: false, reason: warningPhrase("partial_missing_ingredient_name") };
    }
    const name = String(row.label || "").trim();
    const stripped = name
      ? value.replace(new RegExp(`\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "").trim()
      : value;
    const previous = row.totalAmount && typeof row.totalAmount.unit === "string" ? row.totalAmount.unit : "";
    cell.display = value;
    cell.amount = amountPayload(stripped || value, previous);
    delete cell.unassigned;
    return { ok: true, reason: "" };
  }
  return { ok: false, reason: "That text is not on the table." };
}

/**
 * Apply one visible-text edit when the recipe checker accepts it.
 * @param {import('./ops.js').EditTable} table
 * @param {{ field: string, rowId?: string, columnId?: string, fact?: string, index?: number }} target
 * @param {string} text
 * @returns {{ ok: true, reason: string, table: import('./ops.js').EditTable } | { ok: false, reason: string }}
 */
export function textEditDecision(table, target, text) {
  const next = structuredClone(table);
  const applied = applyText(next, target, text);
  if (!applied.ok) return applied;
  const payload = {
    version: 1,
    recipe: { title: "Recipe", notes: "" },
    graph: buildGraphFromTable(structuredClone(next)),
    table: structuredClone(next),
  };
  const review = validateRecipePayload(payload);
  if (!review.ok) {
    const before = validateRecipePayload({
      version: 1,
      recipe: { title: "Recipe", notes: "" },
      graph: buildGraphFromTable(structuredClone(table)),
      table: structuredClone(table),
    });
    const orderOnly =
      review.error === "rows_out_of_first_use_order" &&
      !before.ok &&
      before.error === "rows_out_of_first_use_order";
    if (!orderOnly) return { ok: false, reason: warningPhrase(review.error) };
  }
  return { ok: true, reason: "", table: next };
}

/**
 * Remove legacy `after` links so steps fall back to sequential order.
 * @param {import('./ops.js').EditTable} table
 * @returns {import('./ops.js').EditTable}
 */
export function withoutAfterLinks(table) {
  const copy = structuredClone(table);
  for (const column of copy.columns || []) {
    if (column && Object.prototype.hasOwnProperty.call(column, "after")) delete column.after;
  }
  return copy;
}
