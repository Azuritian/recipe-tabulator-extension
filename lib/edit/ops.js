/**
 * Pure table edits: drag, reorder, merge, delete, and first-use re-sort.
 * The graph is rebuilt by the caller via normalizeLayoutPayload.
 */

import { isAbsentCell } from "../llm/schema.js";
import { sortedColumns, sortedRows } from "../table/render.js";
import {
  amountWarnings,
  fromPayloadAmount,
  remainingNumeric,
  toPayloadAmount,
} from "./amount.js";
import { canonicalUnit, convertQuantity } from "./units.js";

/**
 * @typedef {{ id: string, label?: string, index?: number, parallel?: boolean, ingredientRowIds?: string[], tools?: { name?: string, purpose?: string }[], times?: string[], temperatures?: string[], notes?: string[] }} StepColumn
 * @typedef {{ id?: string, kind?: string, phase?: string, label?: string, totalAmount?: { value?: number, unit?: string, display?: string }, cells?: { columnId?: string, display?: string, amount?: unknown }[] }} EditRow
 * @typedef {{ columns?: StepColumn[], rows?: EditRow[] }} EditTable
 */

/**
 * @param {EditTable} table
 * @returns {EditTable}
 */
/**
 * Column index of the first real cell, matching the recipe checker's first-use rule.
 * @param {EditRow | null | undefined} row
 * @param {Map<string, number>} indexById
 * @returns {number}
 */
function firstCellColumn(row, indexById) {
  if (!row || row.kind === "prep" || row.kind === "tool" || !Array.isArray(row.cells)) return -1;
  let min = Number.POSITIVE_INFINITY;
  for (const cell of row.cells) {
    if (!cell || typeof cell.columnId !== "string" || isAbsentCell(cell)) continue;
    const idx = indexById.get(cell.columnId);
    if (typeof idx === "number" && idx < min) min = idx;
  }
  return Number.isFinite(min) ? min : -1;
}

/**
 * Reorder ingredient rows into first-use order while leaving prep, notes, and
 * storage where the renderer already grouped them. Rows with no step stay put.
 * @param {EditRow[]} rows
 * @param {StepColumn[]} columns
 * @returns {EditRow[]}
 */
function withFirstUseBody(rows, columns) {
  /** @type {Map<string, number>} */
  const indexById = new Map();
  columns.forEach((column, index) => {
    if (column && column.id) indexById.set(column.id, typeof column.index === "number" ? column.index : index);
  });
  /** @type {number[]} */
  const bodyIndexes = [];
  rows.forEach((row, index) => {
    if (row && row.kind !== "prep" && row.kind !== "note") bodyIndexes.push(index);
  });
  const body = bodyIndexes.map((index) => rows[index]);
  const ranked = body
    .map((row, index) => ({ row, index, first: firstCellColumn(row, indexById) }))
    .filter((item) => item.first >= 0)
    .sort((a, b) => a.first - b.first || a.index - b.index);
  let cursor = 0;
  const ordered = body.map((row) => {
    if (firstCellColumn(row, indexById) < 0) return row;
    const next = ranked[cursor];
    cursor += 1;
    return next ? next.row : row;
  });
  const next = rows.slice();
  bodyIndexes.forEach((index, position) => {
    next[index] = ordered[position];
  });
  return next;
}

export function resortByFirstUse(table) {
  const columns = sortedColumns(/** @type {import('../table/render.js').RecipeTable} */ (table));
  columns.forEach((column, index) => {
    column.index = index;
  });
  table.columns = columns;
  const displayed = sortedRows(/** @type {import('../table/render.js').RecipeTable} */ (table));
  table.rows = withFirstUseBody(/** @type {EditRow[]} */ (displayed), columns);
  return table;
}

/**
 * @param {EditRow} row
 * @param {StepColumn} column
 * @returns {boolean}
 */
function rowUsedByStep(row, column) {
  if (Array.isArray(column.ingredientRowIds) && row.kind !== "tool" && row.kind !== "prep" && row.kind !== "note") {
    return column.ingredientRowIds.includes(row.id || "");
  }
  return (row.cells || []).some((cell) => cell && cell.columnId === column.id && !isAbsentCell(cell));
}

/**
 * Rows between a step's first and last used row that the step does not use.
 * @param {EditTable} table
 * @returns {Map<string, Set<string>>}
 */
function unlistedSpanRows(table) {
  const columns = sortedColumns(/** @type {import('../table/render.js').RecipeTable} */ (table));
  const rows = sortedRows(/** @type {import('../table/render.js').RecipeTable} */ (table)).filter(
    (row) => row && row.kind !== "prep" && row.kind !== "note",
  );
  /** @type {Map<string, Set<string>>} */
  const out = new Map();
  for (const column of columns) {
    /** @type {number[]} */
    const indexes = [];
    rows.forEach((row, index) => {
      if (rowUsedByStep(row, column)) indexes.push(index);
    });
    const extra = new Set();
    if (indexes.length > 1) {
      for (let index = indexes[0]; index <= indexes[indexes.length - 1]; index++) {
        const row = rows[index];
        if (row && !rowUsedByStep(row, column)) extra.add(row.id || "");
      }
    }
    out.set(column.id || "", extra);
  }
  return out;
}

/**
 * @param {Map<string, Set<string>>} before
 * @param {Map<string, Set<string>>} after
 * @returns {boolean}
 */
function spanGainedUnlistedRow(before, after) {
  for (const [columnId, extra] of after) {
    const prior = before.get(columnId) || new Set();
    for (const rowId of extra) {
      if (!prior.has(rowId)) return true;
    }
  }
  return false;
}

/**
 * @param {EditRow} row
 * @param {string} columnId
 */
function activeCell(row, columnId) {
  if (!Array.isArray(row.cells)) return null;
  return (
    row.cells.find(
      (cell) => cell && cell.columnId === columnId && !isAbsentCell(cell),
    ) || null
  );
}

/**
 * @param {EditRow} row
 * @param {{ columnId?: string, display?: string, amount?: unknown }} cell
 */
function isWholeUse(row, cell) {
  if (cell.unassigned) return false;
  const display = typeof cell.display === "string" ? cell.display.trim() : "";
  if (display) return false;
  const total = fromPayloadAmount(row.totalAmount);
  const amount = fromPayloadAmount(cell.amount);
  if (total.kind === "number" && amount.kind === "number") {
    return (
      canonicalUnit(amount.unit) === canonicalUnit(total.unit) &&
      Math.abs(amount.value - total.value) <= 0.01
    );
  }
  return amount.kind === "text" && !amount.text;
}

/**
 * @param {EditRow} row
 * @returns {import('./amount.js').ParsedAmount[]}
 */
function partialAmounts(row) {
  /** @type {import('./amount.js').ParsedAmount[]} */
  const partials = [];
  for (const cell of row.cells || []) {
    if (!cell || isAbsentCell(cell) || cell.unassigned || isWholeUse(row, cell)) continue;
    partials.push(fromPayloadAmount(cell.amount || { display: cell.display }));
  }
  return partials;
}

/**
 * @param {EditRow} row
 * @param {string} columnId
 * @param {import('./amount.js').ParsedAmount | null} amount
 * @param {boolean} whole
 */
function writeCell(row, columnId, amount, whole) {
  const cells = (row.cells || []).filter((cell) => !cell || cell.columnId !== columnId);
  if (whole) {
    const total = fromPayloadAmount(row.totalAmount);
    const payload =
      total.kind === "number"
        ? { value: total.value, unit: total.unit, display: "" }
        : { display: "" };
    cells.push({ columnId, display: "", amount: payload });
  } else if (amount) {
    const payload = toPayloadAmount(amount);
    cells.push({
      columnId,
      display: amount.kind === "number" && payload.display === fromPayloadAmount(row.totalAmount).display
        ? ""
        : payload.display,
      amount: payload,
    });
  }
  row.cells = cells;
}

/**
 * Drop an ingredient on a step. That links the ingredient to the step.
 * A whole-use ingredient gains the step. A total already split across
 * steps joins the new step with no amount taken.
 * @param {EditTable} table
 * @param {string} rowId
 * @param {string} columnId
 * @returns {{ changed: boolean }}
 */
export function dragIngredientToStep(table, rowId, columnId) {
  const row = (table.rows || []).find((item) => item && item.id === rowId && item.kind === "ingredient");
  if (!row || !(table.columns || []).some((column) => column && column.id === columnId)) {
    return { changed: false };
  }
  if (activeCell(row, columnId)) return { changed: false };
  const partials = partialAmounts(row);
  if (partials.length === 0) {
    writeCell(row, columnId, null, true);
  } else {
    row.cells = [
      ...(row.cells || []).filter((cell) => !cell || cell.columnId !== columnId),
      { columnId, display: "", unassigned: true, amount: { display: "" } },
    ];
  }
  resortByFirstUse(table);
  return { changed: true };
}

/**
 * Remove one ingredient from one step. The amount that step held is no longer
 * assigned, so it returns to the ingredient's unassigned remainder.
 * @param {EditTable} table
 * @param {string} rowId
 * @param {string} columnId
 * @returns {{ changed: boolean }}
 */
export function removeIngredientFromStep(table, rowId, columnId) {
  const row = (table.rows || []).find((item) => item && item.id === rowId && item.kind === "ingredient");
  if (!row || !activeCell(row, columnId)) return { changed: false };
  row.cells = (row.cells || []).filter((cell) => !cell || cell.columnId !== columnId);
  resortByFirstUse(table);
  return { changed: true };
}

/**
 * Insert a step at a column index. A rowId links that ingredient as a whole use.
 * The label stays empty so the editor can focus the instruction.
 * @param {EditTable} table
 * @param {number} index
 * @param {{ id: string, rowId?: string, parallel?: boolean }} spec
 * @returns {string}
 */
export function insertStepAt(table, index, spec) {
  const columns = sortedColumns(/** @type {import('../table/render.js').RecipeTable} */ (table));
  const at = Math.max(0, Math.min(index, columns.length));
  /** @type {StepColumn} */
  const column = {
    id: spec.id,
    label: "",
    index: at,
    ingredientRowIds: spec.rowId ? [spec.rowId] : [],
  };
  if (spec.parallel === true) column.parallel = true;
  columns.splice(at, 0, column);
  columns.forEach((item, position) => {
    item.index = position;
  });
  table.columns = columns;
  if (spec.rowId) dragIngredientToStep(table, spec.rowId, spec.id);
  resortByFirstUse(table);
  return spec.id;
}

/**
 * Insert the next step and carry the source step's ingredients forward.
 * @param {EditTable} table
 * @param {string} columnId
 * @param {{ id: string }} spec
 * @returns {string}
 */
export function insertStepAfter(table, columnId, spec) {
  const columns = sortedColumns(/** @type {import('../table/render.js').RecipeTable} */ (table));
  const index = columns.findIndex((column) => column && column.id === columnId);
  const source = index >= 0 ? columns[index] : null;
  const at = index >= 0 ? index + 1 : columns.length;
  /** @type {StepColumn} */
  const column = {
    id: spec.id,
    label: "",
    index: at,
    ingredientRowIds: Array.isArray(source?.ingredientRowIds) ? [...source.ingredientRowIds] : [],
  };
  columns.splice(at, 0, column);
  columns.forEach((item, position) => {
    item.index = position;
  });
  table.columns = columns;
  copyStepIngredients(table, columnId, spec.id);
  resortByFirstUse(table);
  return spec.id;
}

/**
 * Insert an ingredient row among the body rows. Unused rows stay where placed.
 * @param {EditTable} table
 * @param {number} ingredientIndex
 * @param {EditRow} row
 * @returns {string}
 */
export function insertIngredientRow(table, ingredientIndex, row) {
  const rows = [...(table.rows || [])];
  /** @type {number[]} */
  const body = [];
  rows.forEach((item, index) => {
    if (item && item.kind !== "prep" && item.kind !== "note") body.push(index);
  });
  const tail = rows.findIndex(
    (item) => item && (item.kind === "note" || (item.kind === "prep" && item.phase === "storage")),
  );
  const end = tail === -1 ? rows.length : tail;
  const at =
    ingredientIndex <= 0
      ? (body[0] ?? end)
      : ingredientIndex >= body.length
        ? end
        : body[ingredientIndex];
  rows.splice(at, 0, row);
  table.rows = rows;
  resortByFirstUse(table);
  return row.id || "";
}

/**
 * @param {EditRow | null | undefined} row
 * @returns {"prep" | "ingredient" | "note" | "storage" | "other"}
 */
function rowBand(row) {
  if (!row) return "other";
  if (row.kind === "note") return "note";
  if (row.kind === "prep" && row.phase === "storage") return "storage";
  if (row.kind === "prep") return "prep";
  if (row.kind === "ingredient") return "ingredient";
  return "other";
}

/**
 * @param {EditRow[]} rows
 * @param {"prep" | "ingredient" | "note" | "storage"} band
 * @returns {number}
 */
function emptyBandIndex(rows, band) {
  if (band === "prep") return 0;
  if (band === "ingredient") {
    const at = rows.findIndex((item) => {
      const kind = rowBand(item);
      return kind === "note" || kind === "storage";
    });
    return at === -1 ? rows.length : at;
  }
  if (band === "note") {
    const at = rows.findIndex((item) => rowBand(item) === "storage");
    return at === -1 ? rows.length : at;
  }
  return rows.length;
}

/**
 * Insert a row of a chosen kind next to an anchor edge.
 * A different kind lands at the near end of that kind's band, because prep,
 * notes, and storage always render as their own groups.
 * @param {EditTable} table
 * @param {string} anchorId
 * @param {"top" | "bottom"} edge
 * @param {"ingredient" | "prep" | "note" | "storage"} kind
 * @param {EditRow} row
 * @returns {string}
 */
export function insertRowByKind(table, anchorId, edge, kind, row) {
  const rows = [...(table.rows || [])];
  const anchor = rows.findIndex((item) => item && item.id === anchorId);
  if (anchor >= 0 && rowBand(rows[anchor]) === kind) {
    rows.splice(edge === "bottom" ? anchor + 1 : anchor, 0, row);
  } else if (anchor < 0) {
    rows.splice(emptyBandIndex(rows, kind), 0, row);
  } else {
    const spots = rows
      .map((item, index) => (rowBand(item) === kind ? index : -1))
      .filter((index) => index >= 0);
    if (spots.length === 0) rows.splice(emptyBandIndex(rows, kind), 0, row);
    else if (anchor < spots[0]) rows.splice(spots[0], 0, row);
    else rows.splice(spots[spots.length - 1] + 1, 0, row);
  }
  table.rows = rows;
  resortByFirstUse(table);
  return row.id || "";
}

/**
 * Copy the source step's ingredients onto the target.
 * Ingredients already on the target are left alone. The source step is not changed.
 * @param {EditTable} table
 * @param {string} fromColumnId
 * @param {string} toColumnId
 * @returns {{ changed: boolean }}
 */
export function copyStepIngredients(table, fromColumnId, toColumnId) {
  if (!fromColumnId || fromColumnId === toColumnId) return { changed: false };
  let changed = false;
  for (const row of table.rows || []) {
    if (!row || row.kind !== "ingredient") continue;
    const source = activeCell(row, fromColumnId);
    if (!source || activeCell(row, toColumnId)) continue;
    const cells = (row.cells || []).filter((cell) => !cell || cell.columnId !== toColumnId);
    cells.push(structuredClone({ ...source, columnId: toColumnId }));
    row.cells = cells;
    changed = true;
  }
  if (changed) resortByFirstUse(table);
  return { changed };
}

/**
 * @param {EditTable} table
 * @param {string} columnId
 * @param {number} toIndex
 * @returns {{ changed: boolean }}
 */
/**
 * Gap index for a step-number control. `dest` is the final slot.
 * `reorderStep` expects the gap in the list before the step is removed.
 * @param {number} from
 * @param {number} dest
 * @returns {number}
 */
export function stepMoveGap(from, dest) {
  return dest > from ? dest + 1 : dest;
}

/**
 * Move a step to a final slot in index order, not raw array order.
 * @param {EditTable} table
 * @param {string} columnId
 * @param {number} finalIndex
 * @returns {{ changed: boolean, reason?: string }}
 */
export function reorderStepTo(table, columnId, finalIndex) {
  const columns = sortedColumns(/** @type {import('../table/render.js').RecipeTable} */ (table));
  const from = columns.findIndex((column) => column.id === columnId);
  if (from < 0) return { changed: false };
  return reorderStep(table, columnId, stepMoveGap(from, finalIndex));
}

export function reorderStep(table, columnId, toIndex) {
  const columns = sortedColumns(/** @type {import('../table/render.js').RecipeTable} */ (table));
  const from = columns.findIndex((column) => column.id === columnId);
  if (from < 0 || !Number.isInteger(toIndex)) return { changed: false };
  const [column] = columns.splice(from, 1);
  let dest = toIndex > from ? toIndex - 1 : toIndex;
  dest = Math.max(0, Math.min(dest, columns.length));
  if (dest === from) return { changed: false };
  const before = unlistedSpanRows(table);
  const previous = structuredClone(table);
  columns.splice(dest, 0, column);
  columns.forEach((item, index) => {
    item.index = index;
  });
  table.columns = columns;
  resortByFirstUse(table);
  if (spanGainedUnlistedRow(before, unlistedSpanRows(table))) {
    table.columns = previous.columns;
    table.rows = previous.rows;
    return { changed: false, reason: "That move would stretch a step over rows it does not use." };
  }
  return { changed: true };
}

/**
 * @param {string[]} parts
 * @returns {string}
 */
function joinStepText(parts) {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join(". ")
    .replace(/\.\s*\./g, ".");
}

/**
 * @param {StepColumn} column
 * @returns {boolean}
 */
export function stepHasAmounts(table, columnId) {
  return (table.rows || []).some((row) => {
    if (!row || row.kind !== "ingredient") return false;
    return Boolean(activeCell(row, columnId));
  });
}

/**
 * @param {EditTable} table
 * @param {string} columnId
 * @param {{ confirmed?: boolean }} [opts]
 * @returns {{ changed: boolean, confirm: "delete_step_with_amounts" | null }}
 */
export function deleteStep(table, columnId, opts = {}) {
  if (!(table.columns || []).some((column) => column && column.id === columnId)) {
    return { changed: false, confirm: null };
  }
  if (stepHasAmounts(table, columnId) && !opts.confirmed) {
    return { changed: false, confirm: "delete_step_with_amounts" };
  }
  table.columns = (table.columns || []).filter((column) => column && column.id !== columnId);
  for (const row of table.rows || []) {
    if (!row || !Array.isArray(row.cells)) continue;
    row.cells = row.cells.filter((cell) => !cell || cell.columnId !== columnId);
  }
  resortByFirstUse(table);
  return { changed: true, confirm: null };
}

/**
 * @param {EditRow} row
 * @param {string[]} columnIds
 */
function cellsFor(row, columnIds) {
  return columnIds
    .map((columnId) => activeCell(row, columnId))
    .filter((cell) => cell !== null);
}

/**
 * Add numeric partials. Whole-use marks count once, as the total, and only
 * when every merged cell is a whole-use mark.
 * @param {EditRow} row
 * @param {NonNullable<ReturnType<typeof cellsFor>>} cells
 * @returns {import('./amount.js').ParsedAmount | "whole" | "confirm" | null}
 */
function combineCells(row, cells, loose = false) {
  if (cells.length === 0) return null;
  if (cells.every((cell) => isWholeUse(row, cell))) return "whole";
  const total = fromPayloadAmount(row.totalAmount);
  /** @type {import('./amount.js').Ratio | null} */
  let sum = { n: 0, d: 1 };
  let unit = total.kind === "number" ? total.unit : "";
  let sawNumber = false;
  /** @type {string[]} */
  const texts = [];
  for (const cell of cells) {
    let amount = isWholeUse(row, cell)
      ? fromPayloadAmount(row.totalAmount)
      : fromPayloadAmount(cell.amount || { display: cell.display });
    if (amount.kind !== "number") {
      if (!loose) return "confirm";
      const text = amount.display || (amount.kind === "text" ? amount.text : "");
      if (text) texts.push(text);
      continue;
    }
    if (!sawNumber) unit = amount.unit;
    const converted = convertQuantity(amount.value, amount.unit, unit);
    const value = converted === null ? (loose ? amount.value : null) : converted;
    if (value === null) return "confirm";
    const ratio = fromPayloadAmount({ value, unit }).ratio;
    if (!ratio) return "confirm";
    const nextN = sum.n * ratio.d + ratio.n * sum.d;
    const nextD = sum.d * ratio.d;
    sum = { n: nextN, d: nextD };
    sawNumber = true;
  }
  if (!sawNumber) {
    if (!texts.length) return null;
    const display = texts.join(", ");
    return { kind: "text", text: display, unit: "", display };
  }
  if (!sum) return null;
  return fromPayloadAmount({
    value: sum.n / sum.d,
    unit,
    display: "",
  });
}

/**
 * Merge steps in their current order. Ingredients on several of those steps
 * add. The first selected step keeps the column id.
 * @param {EditTable} table
 * @param {string[]} columnIds
 * @param {{ confirmed?: boolean }} [opts]
 * @returns {{ changed: boolean, confirm: "merge_units" | null }}
 */
export function mergeSteps(table, columnIds, opts = {}) {
  const order = sortedColumns(/** @type {import('../table/render.js').RecipeTable} */ (table)).map(
    (column) => column.id,
  );
  const ids = order.filter((id) => columnIds.includes(id));
  if (ids.length < 2) return { changed: false, confirm: null };
  const columns = /** @type {StepColumn[]} */ (table.columns || []);
  const selected = ids
    .map((id) => columns.find((column) => column && column.id === id))
    .filter((column) => column !== undefined);
  for (const row of table.rows || []) {
    if (!row || row.kind !== "ingredient") continue;
    const cells = cellsFor(row, ids);
    if (cells.length === 0) continue;
    const combined = combineCells(row, cells);
    if (combined === "confirm" && !opts.confirmed) return { changed: false, confirm: "merge_units" };
  }
  const survivor = selected[0];
  survivor.label = joinStepText(selected.map((column) => column.label || ""));
  survivor.tools = unionTools(selected);
  survivor.times = selected.flatMap((column) => column.times || []);
  survivor.temperatures = selected.flatMap((column) => column.temperatures || []);
  survivor.notes = selected.flatMap((column) => column.notes || []);
  const drop = new Set(ids.slice(1));
  for (const row of table.rows || []) {
    if (!row || row.kind !== "ingredient") continue;
    const cells = cellsFor(row, ids);
    row.cells = (row.cells || []).filter((cell) => !cell || !ids.includes(cell.columnId || ""));
    if (cells.length === 0) continue;
    const combined = combineCells(row, cells, Boolean(opts.confirmed));
    if (combined === "whole") writeCell(row, survivor.id, null, true);
    else if (combined && combined !== "confirm") writeCell(row, survivor.id, combined, false);
  }
  table.columns = columns.filter((column) => column && !drop.has(column.id));
  resortByFirstUse(table);
  return { changed: true, confirm: null };
}

/**
 * @param {StepColumn[]} columns
 */
function unionTools(columns) {
  /** @type {{ name: string, purpose?: string }[]} */
  const tools = [];
  for (const column of columns) {
    for (const tool of column.tools || []) {
      const name = typeof tool.name === "string" ? tool.name.trim() : "";
      if (!name) continue;
      if (tools.some((item) => item.name.toLowerCase() === name.toLowerCase())) continue;
      const next = { name };
      if (typeof tool.purpose === "string" && tool.purpose.trim()) next.purpose = tool.purpose.trim();
      tools.push(next);
    }
  }
  return tools;
}

/**
 * @param {string} label
 * @returns {string}
 */
function nameKey(label) {
  return String(label || "").trim().toLowerCase();
}

/**
 * Merge two ingredient rows into the one that appears first.
 * Differing units convert into the kept row's unit, or ask.
 * @param {EditTable} table
 * @param {string} keepRowId
 * @param {string} dropRowId
 * @param {{ confirmed?: boolean }} [opts]
 * @returns {{ changed: boolean, confirm: "merge_units" | null }}
 */
export function mergeIngredientRows(table, keepRowId, dropRowId, opts = {}) {
  const rows = table.rows || [];
  const keep = rows.find((row) => row && row.id === keepRowId && row.kind === "ingredient");
  const drop = rows.find((row) => row && row.id === dropRowId && row.kind === "ingredient");
  if (!keep || !drop || keep === drop) return { changed: false, confirm: null };
  const keepTotal = fromPayloadAmount(keep.totalAmount);
  const dropTotal = fromPayloadAmount(drop.totalAmount);
  if (keepTotal.kind === "number" && dropTotal.kind === "number" && keepTotal.unit !== dropTotal.unit) {
    const converted = convertQuantity(dropTotal.value, dropTotal.unit, keepTotal.unit);
    if (converted === null && !opts.confirmed) return { changed: false, confirm: "merge_units" };
  }
  const nextTotal = addedTotals(keepTotal, dropTotal, Boolean(opts.confirmed));
  if (nextTotal === "confirm") return { changed: false, confirm: "merge_units" };
  const columnIds = (table.columns || []).map((column) => column.id);
  for (const columnId of columnIds) {
    const kept = activeCell(keep, columnId);
    const dropped = activeCell(drop, columnId);
    if (!kept || !dropped) continue;
    const combined = combineCells(keep, [kept, dropped]);
    if (combined === "confirm" && !opts.confirmed) return { changed: false, confirm: "merge_units" };
  }
  if (nextTotal) keep.totalAmount = toPayloadAmount(nextTotal);
  for (const columnId of columnIds) {
    const kept = activeCell(keep, columnId);
    const dropped = activeCell(drop, columnId);
    if (!dropped) continue;
    if (!kept) {
      const clone = structuredClone({ ...dropped, columnId });
      const amount = fromPayloadAmount(clone.amount || { display: clone.display });
      const total = fromPayloadAmount(keep.totalAmount);
      if (amount.kind === "number" && total.kind === "number" && amount.unit !== total.unit) {
        const converted = convertQuantity(amount.value, amount.unit, total.unit);
        if (converted !== null) {
          const next = toPayloadAmount(fromPayloadAmount({ value: converted, unit: total.unit, display: "" }));
          clone.amount = next;
          clone.display = next.display;
        }
      }
      keep.cells = [...(keep.cells || []).filter((cell) => !cell || cell.columnId !== columnId), clone];
      continue;
    }
    const combined = combineCells(keep, [kept, dropped], Boolean(opts.confirmed));
    keep.cells = (keep.cells || []).filter((cell) => !cell || cell.columnId !== columnId);
    if (combined === "whole") writeCell(keep, columnId, null, true);
    else if (combined && combined !== "confirm") writeCell(keep, columnId, combined, false);
  }
  table.rows = rows.filter((row) => row !== drop);
  resortByFirstUse(table);
  return { changed: true, confirm: null };
}

/**
 * @param {import('./amount.js').ParsedAmount} keep
 * @param {import('./amount.js').ParsedAmount} drop
 * @param {boolean} confirmed
 * @returns {import('./amount.js').ParsedAmount | "confirm" | null}
 */
function addedTotals(keep, drop, confirmed) {
  if (keep.kind === "taste" && drop.kind === "taste") return keep;
  if (keep.kind === "taste" || drop.kind === "taste") {
    const measured = keep.kind === "number" || keep.kind === "range" ? keep : drop;
    if (measured.kind === "number" || measured.kind === "range") {
      if (!confirmed) return "confirm";
      return measured;
    }
    return keep.kind === "taste" ? keep : drop;
  }
  if (keep.kind !== "number" || drop.kind !== "number") return keep;
  const converted = convertQuantity(drop.value, drop.unit, keep.unit);
  if (converted === null) {
    if (!confirmed) return "confirm";
    return fromPayloadAmount({ value: keep.value + drop.value, unit: keep.unit, display: "" });
  }
  return fromPayloadAmount({ value: keep.value + converted, unit: keep.unit, display: "" });
}

/**
 * @param {EditTable} table
 * @returns {string[]}
 */
export function collectEditWarnings(table) {
  /** @type {string[]} */
  const warnings = [];
  const columns = sortedColumns(/** @type {import('../table/render.js').RecipeTable} */ (table));
  for (const column of columns) {
    if (!String(column.label || "").trim()) warnings.push("blank_step_name");
    const used = (table.rows || []).some(
      (row) => row && row.kind === "ingredient" && activeCell(row, column.id),
    );
    if (!used) warnings.push("step_without_ingredients");
  }
  /** @type {Map<string, number>} */
  const names = new Map();
  for (const row of table.rows || []) {
    if (!row || row.kind !== "ingredient") continue;
    if (!String(row.label || "").trim()) warnings.push("blank_ingredient_name");
    const key = nameKey(row.label || "");
    if (key) names.set(key, (names.get(key) || 0) + 1);
    const partials = partialAmounts(row);
    const whole = (row.cells || []).some((cell) => cell && !isAbsentCell(cell) && isWholeUse(row, cell));
    if (partials.length === 0 && !whole) warnings.push("unused_ingredient");
    warnings.push(
      ...amountWarnings(fromPayloadAmount(row.totalAmount), partials, { wholeUse: whole }),
    );
  }
  for (const count of names.values()) {
    if (count > 1) warnings.push("duplicate_ingredient");
  }
  return [...new Set(warnings)];
}

/**
 * @typedef {{ past: EditTable[], present: EditTable, future: EditTable[] }} EditHistory
 */

/**
 * @param {EditTable} present
 * @returns {EditHistory}
 */
export function createEditHistory(present) {
  return { past: [], present: structuredClone(present), future: [] };
}

/**
 * @param {EditHistory} history
 * @param {EditTable} present
 * @returns {EditHistory}
 */
export function commitEdit(history, present) {
  const past = [...history.past, structuredClone(history.present)].slice(-50);
  return { past, present: structuredClone(present), future: [] };
}

/**
 * @param {EditHistory} history
 * @returns {EditHistory}
 */
export function undoEdit(history) {
  if (history.past.length === 0) return history;
  const present = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present,
    future: [structuredClone(history.present), ...history.future],
  };
}

/**
 * @param {EditHistory} history
 * @returns {EditHistory}
 */
export function redoEdit(history) {
  if (history.future.length === 0) return history;
  const [present, ...future] = history.future;
  return {
    past: [...history.past, structuredClone(history.present)],
    present,
    future,
  };
}
