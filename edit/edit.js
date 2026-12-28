import { applyI18n, t } from "../lib/i18n.js";
import { handoffArea as selectHandoffArea } from "../lib/edit/handoff.js";
import {
  commitEdit,
  createEditHistory,
  deleteStep,
  dragIngredientToStep,
  insertIngredientRow,
  insertRowByKind,
  insertStepAfter,
  insertStepAt,
  mergeIngredientRows,
  removeIngredientFromStep,
  reorderStepTo,
  resortByFirstUse,
  undoEdit,
} from "../lib/edit/ops.js";
import {
  closestStep,
  gapInsertParallel,
  ingredientDropDecision,
  mergeRowsDecision,
  parallelToggleDecision,
  sharedToolWarning,
  stepEdgeDecision,
  stepMenuRows,
  textEditDecision,
  visualInsertIndex,
  withoutAfterLinks,
} from "../lib/edit/rules.js";
import {
  buildGraphFromTable,
  normalizeLayoutPayload,
  validateRecipePayload,
} from "../lib/llm/schema.js";
import { getSavedRecipe, saveRecipe } from "../lib/recipes/saved.js";
import { attachTableScrollFade, renderRecipeTableHtml, sortedColumns, warningPhrase } from "../lib/table/render.js";

applyI18n();

const HANDOFF_KEY = "rtEditHandoff";

const editorEl = document.getElementById("editor");
const reasonEl = document.getElementById("edit-reason");
const statusEl = document.getElementById("edit-status");
const modelEl = document.getElementById("editor-model");

/** @type {import('../lib/llm/schema.js').RecipePayload} */
let draft = blankPayload();
/** @type {import('../lib/llm/schema.js').RecipePayload} */
let baseline = blankPayload();
/** @type {ReturnType<typeof createEditHistory>} */
let history = createEditHistory(draft.table);
let savedId = "";
let editedFromId = "";
let sourceUrl = "";
let pageUrl = "";
let userEdited = false;
let dirty = false;
let ownWriteAt = 0;
let dragging = false;
let hotKey = "";
let committing = false;
/** @type {{ cell: HTMLTableCellElement, rowspan: number }[]} */
let slotSpans = [];
/** @type {{ id: string, rect: DOMRect }[]} */
let frozenStepSlots = [];
let stepGapOpen = false;
/** @type {HTMLElement | null} */
let detachedStepColgroup = null;
/** @type {{ cell: HTMLTableCellElement, right: HTMLTableCellElement, colspan: number }[]} */
let stepGapSplits = [];
let hoverFitTimer = 0;
let hoverReady = false;

/**
 * @returns {import('../lib/llm/schema.js').RecipePayload}
 */
function blankPayload() {
  return {
    version: 1,
    recipe: { title: "Recipe", notes: "" },
    graph: { nodes: [], edges: [] },
    table: { columns: [], rows: [] },
  };
}

/**
 * @param {string} prefix
 * @returns {string}
 */
function createId(prefix) {
  const rand =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `${prefix}_${rand.slice(0, 8)}`;
}

function handoffArea() {
  return selectHandoffArea(chrome.storage);
}

/**
 * @param {string} text
 */
function showReason(text) {
  if (!reasonEl) return;
  reasonEl.hidden = !text;
  reasonEl.textContent = text;
}

function hideReason() {
  showReason("");
}

/**
 * @param {import('../lib/edit/ops.js').EditTable} table
 */
function remember(table) {
  history = commitEdit(history, draft.table);
  draft.table = table;
  dirty = true;
  hideReason();
  render();
}

/**
 * @param {import('../lib/llm/schema.js').RecipePayload['table']} table
 * @param {string} rowId
 * @param {string} columnId
 */
function linkRow(table, rowId, columnId) {
  const column = (table.columns || []).find((item) => item && item.id === columnId);
  if (column && Array.isArray(column.ingredientRowIds) && !column.ingredientRowIds.includes(rowId)) {
    column.ingredientRowIds.push(rowId);
  }
  dragIngredientToStep(table, rowId, columnId);
  resortByFirstUse(table);
}

/**
 * @param {import('../lib/llm/schema.js').RecipePayload['table']} table
 * @param {string} rowId
 * @param {string} columnId
 */
function unlinkRow(table, rowId, columnId) {
  const column = (table.columns || []).find((item) => item && item.id === columnId);
  if (column && Array.isArray(column.ingredientRowIds)) {
    column.ingredientRowIds = column.ingredientRowIds.filter((id) => id !== rowId);
  }
  removeIngredientFromStep(table, rowId, columnId);
  resortByFirstUse(table);
}

function render() {
  if (!editorEl) return;
  hotKey = "";
  hoverReady = false;
  window.clearTimeout(hoverFitTimer);
  const caption = draft.recipe?.title || "";
  editorEl.innerHTML = renderRecipeTableHtml(draft.table, { caption });
  attachTableScrollFade(editorEl);
  if (modelEl) {
    modelEl.textContent = JSON.stringify({ table: draft.table, caption });
  }
  paintWarnings();
}

function paintWarnings() {
  if (!editorEl) return;
  const columns = sortedColumns(draft.table);
  for (const column of columns) {
    const shared = sharedToolWarning(draft.table, column.id);
    if (shared) placeWarn(column.id, "", shared);
    if (!String(column.label || "").trim()) {
      placeWarn(column.id, "", warningPhrase("column_missing_label"));
    }
  }
}

/**
 * @param {string} columnId
 * @param {string} rowId
 * @param {string} text
 */
function placeWarn(columnId, rowId, text) {
  const cell = columnId
    ? editorEl?.querySelector(`td.is-step-block[data-column-id="${cssEscape(columnId)}"]`)
    : editorEl?.querySelector(`tr[data-row-id="${cssEscape(rowId)}"]`);
  if (!(cell instanceof HTMLElement) || !editorEl) return;
  const icon = document.createElement("span");
  icon.className = "edit-warn";
  icon.textContent = "!";
  if (columnId) icon.dataset.columnId = columnId;
  if (rowId) icon.dataset.rowId = rowId;
  const host = editorEl.getBoundingClientRect();
  const rect = cell.getBoundingClientRect();
  // Bottom-left, above the step's bottom edge handle and clear of the top-left ×.
  icon.style.left = `${rect.left - host.left + 2}px`;
  icon.style.top = `${rect.bottom - host.top - 28}px`;
  icon.addEventListener("pointerenter", () => showWarnTip(icon, text));
  icon.addEventListener("pointerleave", () => hideWarnTip());
  editorEl.append(icon);
}

function hideWarnTip() {
  document.querySelector(".edit-warn-tip")?.remove();
}

/**
 * @param {HTMLElement} icon
 * @param {string} text
 */
function showWarnTip(icon, text) {
  hideWarnTip();
  if (!editorEl || !text) return;
  const tip = document.createElement("div");
  tip.className = "edit-warn-tip";
  tip.textContent = text;
  const host = editorEl.getBoundingClientRect();
  const rect = icon.getBoundingClientRect();
  tip.style.left = `${rect.right - host.left + 6}px`;
  tip.style.top = `${rect.top - host.top}px`;
  editorEl.append(tip);
}

/**
 * @param {string} value
 * @returns {string}
 */
function cssEscape(value) {
  if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

/**
 * @param {HTMLElement} anchor
 * @param {"step" | "row"} kind
 * @param {string} id
 */
function openHover(anchor, kind, id) {
  const key = `${kind}:${id}`;
  if (hotKey === key && document.getElementById("edit-hover")) return;
  hotKey = key;
  closeHover();
  hotKey = key;
  if (!editorEl) return;
  const host = editorEl.getBoundingClientRect();
  const rect = anchor.getBoundingClientRect();
  const layer = document.createElement("div");
  layer.id = "edit-hover";
  layer.className = "is-open";
  layer.style.left = `${rect.left - host.left}px`;
  layer.style.top = `${rect.top - host.top}px`;
  layer.style.width = `${rect.width}px`;
  layer.style.height = `${rect.height}px`;
  const bar = document.createElement("div");
  bar.className = "edit-hover-bar";
  layer.append(bar);
  layer.addEventListener("pointerdown", (event) => event.stopPropagation());
  editorEl.append(layer);
  if (kind === "step") fillStepHover(bar, id);
  else fillRowHover(bar, id);
  if (kind === "step") {
    const next = layer.querySelector(".edit-step-next");
    const add = layer.querySelector(".edit-step-add");
    if (next instanceof HTMLElement && add instanceof HTMLElement) placeStepControls(id, next, add);
    window.clearTimeout(hoverFitTimer);
    hoverFitTimer = window.setTimeout(() => {
      if (hotKey !== key) return;
      fitHoveredStepTop(id);
      const laterNext = document.querySelector(".edit-step-next");
      const laterAdd = document.querySelector(".edit-step-add");
      if (laterNext instanceof HTMLElement && laterAdd instanceof HTMLElement) placeStepControls(id, laterNext, laterAdd);
    }, 120);
  }
}

/**
 * Grow a hovered step only when the top buttons would cover its text.
 * @param {string} columnId
 */
function fitHoveredStepTop(columnId) {
  const cell = editorEl?.querySelector(`td.is-step-block[data-column-id="${cssEscape(columnId)}"]`);
  const block = cell?.querySelector(".rt-step-block");
  const layer = document.getElementById("edit-hover");
  if (!(cell instanceof HTMLElement) || !(block instanceof HTMLElement) || !(layer instanceof HTMLElement) || !editorEl) {
    return;
  }
  const buttons = [
    layer.querySelector(".edit-x"),
    layer.querySelector(".edit-parallel"),
  ].filter((node) => node instanceof HTMLElement);
  /** @type {{ top: number, bottom: number, left: number, right: number }[]} */
  const texts = [];
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.textContent?.trim()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) texts.push(rect);
    }
    node = walker.nextNode();
  }
  let need = 0;
  for (const button of buttons) {
    const box = button.getBoundingClientRect();
    for (const text of texts) {
      if (text.left < box.right && text.right > box.left && text.top < box.bottom && text.bottom > box.top) {
        need = Math.max(need, box.bottom + 1 - text.top);
      }
    }
  }
  if (need <= 0) return;
  const current = parseFloat(getComputedStyle(block).paddingTop) || 0;
  block.style.paddingTop = `${current + need}px`;
  const host = editorEl.getBoundingClientRect();
  const grown = cell.getBoundingClientRect();
  layer.style.height = `${grown.height}px`;
  layer.style.top = `${grown.top - host.top}px`;
}

function closeHover() {
  hotKey = "";
  window.clearTimeout(hoverFitTimer);
  document.getElementById("edit-hover")?.remove();
  clearPillRemove();
  for (const cell of editorEl?.querySelectorAll("td.is-step-block") || []) {
    if (!(cell instanceof HTMLElement)) continue;
    cell.style.height = "";
    const block = cell.querySelector(".rt-step-block");
    if (block instanceof HTMLElement) block.style.paddingTop = "";
  }
}

/**
 * @param {HTMLElement} bar
 * @param {string} columnId
 */
function fillStepHover(bar, columnId) {
  const layer = bar.parentElement;
  const remove = textButton("×", () => removeStep(columnId));
  remove.className = "edit-x";
  remove.dataset.columnId = columnId;
  remove.setAttribute("aria-label", "Delete step");
  layer?.append(remove);
  const decision = parallelToggleDecision(draft.table, columnId);
  const parallel = textButton("Parallel", () => toggleParallel(columnId));
  parallel.classList.add("edit-parallel");
  parallel.dataset.columnId = columnId;
  parallel.disabled = !decision.ok;
  bar.append(parallel);
  if (!decision.ok) {
    const reason = document.createElement("p");
    reason.className = "edit-hover-reason";
    reason.dataset.columnId = columnId;
    reason.textContent = decision.reason;
    bar.append(reason);
  }
  const next = textButton("+", () => addStepAfter(columnId));
  next.className = "edit-plus edit-step-next";
  next.dataset.columnId = columnId;
  next.hidden = true;
  next.setAttribute("aria-label", "Add the next step");
  const add = textButton("+", () => openAddMenu(columnId, add));
  add.className = "edit-plus edit-step-add";
  add.dataset.columnId = columnId;
  add.setAttribute("aria-label", "Add to this step");
  layer?.append(next, add);
  for (const edge of ["top", "bottom"]) {
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "edit-edge";
    handle.dataset.edge = edge;
    handle.setAttribute("aria-label", edge === "top" ? "Cover the row above" : "Cover the row below");
    handle.addEventListener("pointerdown", (event) => startEdgeDrag(event, columnId, edge));
    layer?.append(handle);
  }
}

/**
 * @param {string} columnId
 * @param {HTMLElement} next
 * @param {HTMLElement} add
 */
function placeStepControls(columnId, next, add) {
  const layer = document.getElementById("edit-hover");
  const block = editorEl?.querySelector(
    `td.is-step-block[data-column-id="${cssEscape(columnId)}"] .rt-step-block`,
  );
  if (!layer || !(block instanceof HTMLElement)) return;
  const layerRect = layer.getBoundingClientRect();
  const blockRect = block.getBoundingClientRect();
  next.style.top = `${blockRect.top + blockRect.height / 2 - layerRect.top - 9}px`;
  const stack = [...block.children].filter((child) => child instanceof HTMLElement);
  const last = stack.length ? stack[stack.length - 1] : block;
  const lastRect = last.getBoundingClientRect();
  add.style.left = `${blockRect.left - layerRect.left + blockRect.width / 2}px`;
  add.style.transform = "translateX(-50%)";
  const cell = block.closest("td");
  if (!(cell instanceof HTMLElement) || !editorEl) return;
  const cellRect = cell.getBoundingClientRect();
  const addHeight = add.getBoundingClientRect().height || 16;
  const belowText = lastRect.bottom + 2;
  const insideBottom = cellRect.bottom - addHeight - 2;
  add.style.top = `${Math.max(belowText, insideBottom) - layerRect.top}px`;
  const addRect = add.getBoundingClientRect();
  const hitsText = lastRect.bottom > addRect.top && lastRect.top < addRect.bottom;
  const overflow = Math.max(0, addRect.bottom + 2 - cellRect.bottom);
  const clearText = hitsText ? addRect.bottom + 2 - lastRect.bottom : 0;
  if (overflow <= 0 && clearText <= 0) return;
  cell.style.height = `${cellRect.height + Math.max(overflow, clearText)}px`;
  const host = editorEl.getBoundingClientRect();
  const grown = cell.getBoundingClientRect();
  layer.style.height = `${grown.height}px`;
  layer.style.top = `${grown.top - host.top}px`;
  const warn = editorEl.querySelector(`.edit-warn[data-column-id="${cssEscape(columnId)}"]`);
  if (warn instanceof HTMLElement) warn.style.top = `${grown.bottom - host.top - 28}px`;
}

/**
 * @param {HTMLElement} bar
 * @param {string} rowId
 */
function fillRowHover(bar, rowId) {
  const row = editorEl?.querySelector(`tr[data-row-id="${cssEscape(rowId)}"]`);
  if (!(row instanceof HTMLElement) || !editorEl) return;
  if (row.getAttribute("data-kind") === "ingredient") {
    const partner = mergePartner(rowId);
    if (partner) bar.append(textButton("Merge", () => mergeRows(rowId, partner)));
  }
  const cell = row.querySelector("th.rt-row-label, td.rt-prep");
  const layer = bar.parentElement;
  if (!(cell instanceof HTMLElement) || !layer) return;
  const rect = cell.getBoundingClientRect();
  const rowRect = layer.getBoundingClientRect();
  const remove = textButton("×", () => removeRow(rowId));
  remove.className = "edit-x";
  remove.dataset.rowId = rowId;
  remove.setAttribute("aria-label", "Delete row");
  remove.style.left = `${rect.left - rowRect.left + 8}px`;
  remove.style.top = `${rect.top - rowRect.top + rect.height / 2 - 10}px`;
  layer.append(remove);
}

/**
 * @param {string} label
 * @param {() => void} action
 * @returns {HTMLButtonElement}
 */
function textButton(label, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    action();
  });
  return button;
}

/**
 * @param {string} rowId
 * @returns {string}
 */
function mergePartner(rowId) {
  for (const row of draft.table.rows || []) {
    if (!row || row.kind !== "ingredient" || row.id === rowId) continue;
    if (mergeRowsDecision(draft.table, rowId, row.id).ok) return row.id;
  }
  return "";
}

/**
 * @param {PointerEvent} event
 */
function onPointerOver(event) {
  if (dragging || committing || !hoverReady) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest("#edit-hover, .edit-menu, .edit-plus, .edit-x, .edit-row-line")) return;
  const gap = target.closest("td.is-gap");
  if (gap instanceof HTMLElement && !gap.classList.contains("is-step-block")) showGapAdd(gap, event);
  else clearGapAdd();
  const step = target.closest("td.is-step-block");
  if (step instanceof HTMLElement) {
    const columnId = step.getAttribute("data-column-id") || "";
    if (columnId) openHover(step, "step", columnId);
    return;
  }
  const row = target.closest(
    "tr[data-kind='ingredient'], tr[data-kind='prep'], tr[data-kind='notes'], tr[data-kind='storage']",
  );
  if (row instanceof HTMLElement) {
    const rowId = row.getAttribute("data-row-id") || "";
    if (rowId) openHover(row, "row", rowId);
    return;
  }
  if (!target.closest("#editor")) closeHover();
}

/**
 * @param {PointerEvent} event
 */
function onPointerMove(event) {
  if (dragging || committing) return;
  hoverReady = true;
  onPointerOver(event);
  syncPillRemove(event);
  syncStepEdgePlus(event);
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest(".edit-row-add, .edit-row-line, .edit-menu")) return;
  const label = target.closest("th.rt-row-label, td.rt-prep");
  if (!(label instanceof HTMLElement)) {
    clearRowInsert();
    return;
  }
  const rect = label.getBoundingClientRect();
  const edge = event.clientY - rect.top <= 7 ? "top" : rect.bottom - event.clientY <= 7 ? "bottom" : "";
  if (!edge) {
    clearRowInsert();
    return;
  }
  showRowInsert(label, edge);
}

/**
 * The right-edge + belongs to the step's right edge, not the whole cell.
 * @param {PointerEvent} event
 */
function syncStepEdgePlus(event) {
  const next = document.querySelector(".edit-step-next");
  if (!(next instanceof HTMLElement) || !editorEl) return;
  const columnId = next.dataset.columnId || "";
  const step = editorEl.querySelector(`td.is-step-block[data-column-id="${cssEscape(columnId)}"]`);
  if (!(step instanceof HTMLElement)) return;
  const rect = step.getBoundingClientRect();
  const box = next.getBoundingClientRect();
  const overButton =
    !next.hidden &&
    event.clientX >= box.left - 4 &&
    event.clientX <= box.right + 4 &&
    event.clientY >= box.top - 4 &&
    event.clientY <= box.bottom + 4;
  const near =
    event.clientX >= rect.right - 28 &&
    event.clientX <= rect.right + 20 &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom;
  next.hidden = !(near || overButton);
}

function onPointerDown(event) {
  const target = event.target;
  if (!(target instanceof Element) || event.button !== 0) return;
  const chip = target.closest(".rt-chip-remove");
  if (chip instanceof HTMLElement) {
    event.preventDefault();
    event.stopPropagation();
    removePill(chip);
    return;
  }
  if (target.closest("#edit-hover, .edit-warn, .edit-menu, .edit-plus, button")) return;
  const label = target.closest("th.rt-row-label");
  if (label instanceof HTMLElement && label.closest("tr[data-kind='ingredient']")) {
    armRowDrag(event, label);
    return;
  }
  const instruction = target.closest(".rt-step-instruction");
  if (instruction instanceof HTMLElement) {
    armStepDrag(event, instruction);
    return;
  }
  const block = target.closest(".rt-step-block");
  if (block instanceof HTMLElement && !target.closest(".rt-amount, .rt-step-fact, .rt-tool-pill")) {
    armStepDrag(event, block);
    return;
  }
  const field = fieldFrom(target);
  if (field) beginTextEdit(field.node, field.target);
}

/**
 * @param {PointerEvent} event
 * @param {HTMLElement} label
 */
function armRowDrag(event, label) {
  const startX = event.clientX;
  const startY = event.clientY;
  const startTarget = event.target;
  let moved = false;
  const move = (/** @type {PointerEvent} */ ev) => {
    if (moved || Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
    moved = true;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    startRowDrag(ev, label);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (moved) return;
    const rowId = label.closest("tr")?.getAttribute("data-row-id") || "";
    const total = startTarget instanceof Element ? startTarget.closest(".rt-total") : null;
    if (total instanceof HTMLElement) {
      beginTextEdit(total, { field: "row-total", rowId });
      return;
    }
    const name = label.querySelector(".rt-name");
    if (name instanceof HTMLElement) beginTextEdit(name, { field: "row-label", rowId });
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function startRowDrag(event, name) {
  const rowId = name.closest("tr")?.getAttribute("data-row-id") || "";
  if (!rowId) return;
  event.preventDefault();
  dragging = true;
  closeHover();
  closeMenu();
  document.body.classList.add("is-dragging");
  const source = name.closest("th.rt-row-label");
  const ghost = document.createElement("div");
  ghost.id = "edit-row-ghost";
  ghost.className = "edit-row-ghost";
  if (source instanceof HTMLElement) fillCellGhost(ghost, source);
  document.body.append(ghost);
  let settled = false;
  const move = (/** @type {PointerEvent | MouseEvent} */ ev) => {
    ghost.style.left = `${ev.clientX + 12}px`;
    ghost.style.top = `${ev.clientY + 12}px`;
    clearTargets();
    const landing = rowLanding(rowId, ev.clientY);
    if (!landing) {
      clearRowSlot();
      return;
    }
    for (const cell of editorEl?.querySelectorAll(
      `td.is-step-block[data-column-id="${cssEscape(landing.columnId)}"]`,
    ) || []) {
      cell.classList.add("is-drop-target");
    }
    showRowSlot(rowId, landing.ids);
  };
  const finish = (/** @type {PointerEvent | MouseEvent} */ ev) => {
    if (settled) return;
    settled = true;
    dragging = false;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("mousemove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("mouseup", finish);
    document.body.classList.remove("is-dragging");
    ghost.remove();
    clearRowSlot();
    const tr = rowAtPoint(ev.clientY);
    clearTargets();
    if (!tr) {
      showReason("That drop does not land on a step.");
      return;
    }
    const target = closestStep(draft.table, ingredientIndex(tr));
    if (!target) {
      showReason("That drop does not land on a step.");
      return;
    }
    const decision = ingredientDropDecision(draft.table, rowId, target.columnId);
    if (!decision.ok) {
      showReason(decision.reason);
      return;
    }
    const next = structuredClone(draft.table);
    linkRow(next, rowId, target.columnId);
    remember(next);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("mousemove", move);
  window.addEventListener("pointerup", finish);
  window.addEventListener("mouseup", finish);
}

/**
 * @param {HTMLElement} row
 * @returns {number}
 */
function ingredientIndex(row) {
  const rows = [...(editorEl?.querySelectorAll("tr[data-kind='ingredient']") || [])];
  return rows.indexOf(row);
}

/**
 * The ingredient row whose box contains this viewport Y.
 * A step cell with rowspan belongs to an earlier row in the DOM, so the
 * element under the pointer is the wrong row.
 * @param {number} clientY
 * @returns {HTMLElement | null}
 */
function rowAtPoint(clientY) {
  for (const row of editorEl?.querySelectorAll("tr[data-kind='ingredient']") || []) {
    if (!(row instanceof HTMLElement)) continue;
    const rect = row.getBoundingClientRect();
    if (clientY >= rect.top && clientY <= rect.bottom) return row;
  }
  return null;
}

function clearTargets() {
  editorEl?.querySelectorAll(".is-drop-target, .is-step-preview").forEach((cell) => {
    cell.classList.remove("is-drop-target", "is-step-preview");
  });
  editorEl?.querySelectorAll(".edit-edge-preview").forEach((node) => node.remove());
}

/**
 * Where this ingredient will sit after it joins the step under the pointer.
 * @param {string} rowId
 * @param {number} clientY
 * @returns {{ columnId: string, ids: string[] } | null}
 */
function rowLanding(rowId, clientY) {
  const tr = rowAtPoint(clientY);
  if (!tr) return null;
  const target = closestStep(draft.table, ingredientIndex(tr));
  if (!target) return null;
  const next = structuredClone(draft.table);
  const column = (next.columns || []).find((item) => item && item.id === target.columnId);
  if (column && Array.isArray(column.ingredientRowIds) && !column.ingredientRowIds.includes(rowId)) {
    column.ingredientRowIds.push(rowId);
  }
  dragIngredientToStep(next, rowId, target.columnId);
  resortByFirstUse(next);
  const ids = (next.rows || []).filter((row) => row && row.kind === "ingredient").map((row) => row.id || "");
  return { columnId: target.columnId, ids };
}

/**
 * @param {HTMLTableElement} table
 * @returns {HTMLTableRowElement[]}
 */
function tableRows(table) {
  return [...table.querySelectorAll("tr")].filter((row) => row instanceof HTMLTableRowElement);
}

/**
 * Columns covered at `insertIndex` by a cell that starts above that row.
 * @param {HTMLTableElement} table
 * @param {number} insertIndex
 * @returns {boolean[]}
 */
function columnsCoveredFromAbove(table, insertIndex) {
  const rows = tableRows(table);
  const cols = Math.max(1, table.querySelectorAll("col").length);
  /** @type {({ start: number } | null)[][]} */
  const occ = rows.map(() => Array(cols).fill(null));
  rows.forEach((tr, ri) => {
    let ci = 0;
    for (const cell of tr.children) {
      while (ci < cols && occ[ri][ci]) ci++;
      const rs = Number(cell.getAttribute("rowspan") || 1);
      const cs = Number(cell.getAttribute("colspan") || 1);
      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          if (occ[ri + dr]) occ[ri + dr][ci + dc] = { start: ri };
        }
      }
      ci += cs;
    }
  });
  return Array.from({ length: cols }, (_, c) => {
    const hit = occ[insertIndex]?.[c];
    return Boolean(hit && hit.start < insertIndex);
  });
}

/**
 * @param {HTMLTableElement} table
 * @param {number} insertIndex
 */
function extendSpansAcross(table, insertIndex) {
  tableRows(table).forEach((tr, ri) => {
    if (ri >= insertIndex) return;
    for (const cell of tr.children) {
      if (!(cell instanceof HTMLTableCellElement)) continue;
      const span = cell.rowSpan || 1;
      if (ri + span > insertIndex) {
        slotSpans.push({ cell, rowspan: span });
        cell.rowSpan = span + 1;
      }
    }
  });
}

/**
 * @param {HTMLTableRowElement} slot
 * @param {boolean[]} covered
 */
function fillSlotCells(slot, covered) {
  let i = 0;
  while (i < covered.length) {
    if (covered[i]) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < covered.length && !covered[j]) j++;
    const cell = document.createElement("td");
    cell.colSpan = j - i;
    slot.append(cell);
    i = j;
  }
}

/**
 * @param {HTMLElement} ghost
 * @param {HTMLElement} source
 */
function fillCellGhost(ghost, source) {
  const box = source.getBoundingClientRect();
  ghost.style.width = `${box.width}px`;
  ghost.style.height = `${box.height}px`;
  const table = document.createElement("table");
  table.className = source.closest("table")?.className || "rt-recipe-table";
  const row = document.createElement("tr");
  const clone = source.cloneNode(true);
  if (clone instanceof HTMLTableCellElement) {
    clone.rowSpan = 1;
    clone.colSpan = 1;
  }
  row.append(clone);
  table.append(row);
  ghost.append(table);
}

/**
 * @param {string} rowId
 * @param {string[]} landed
 */
function showRowSlot(rowId, landed) {
  clearRowSlot();
  const table = editorEl?.querySelector("table");
  const tbody = editorEl?.querySelector("tbody");
  if (!(table instanceof HTMLTableElement) || !tbody) return;
  const slot = document.createElement("tr");
  slot.className = "edit-row-slot";
  const at = landed.indexOf(rowId);
  const prev = at > 0 ? landed[at - 1] : "";
  const next = at >= 0 ? landed[at + 1] || "" : "";
  const prevRow = prev ? tbody.querySelector(`tr[data-row-id="${cssEscape(prev)}"]`) : null;
  const nextRow = next ? tbody.querySelector(`tr[data-row-id="${cssEscape(next)}"]`) : null;
  const rows = tableRows(table);
  let insertIndex = rows.length;
  if (prevRow instanceof HTMLTableRowElement) insertIndex = rows.indexOf(prevRow) + 1;
  else if (nextRow instanceof HTMLTableRowElement) insertIndex = rows.indexOf(nextRow);
  const covered = columnsCoveredFromAbove(table, insertIndex);
  extendSpansAcross(table, insertIndex);
  fillSlotCells(slot, covered);
  if (prevRow) prevRow.after(slot);
  else if (nextRow) nextRow.before(slot);
  else tbody.append(slot);
}

function clearRowSlot() {
  editorEl?.querySelectorAll(".edit-row-slot").forEach((node) => node.remove());
  for (const item of slotSpans) item.cell.rowSpan = item.rowspan;
  slotSpans = [];
}

/**
 * @param {string} columnId
 * @param {string} rowId
 */
function highlightEdgeTarget(columnId, rowId) {
  const row = editorEl?.querySelector(`tr[data-row-id="${cssEscape(rowId)}"]`);
  row?.querySelector("th.rt-row-label")?.classList.add("is-drop-target");
  const step = editorEl?.querySelector(`td.is-step-block[data-column-id="${cssEscape(columnId)}"]`);
  if (!(row instanceof HTMLElement) || !(step instanceof HTMLElement) || !editorEl) return;
  const host = editorEl.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const stepRect = step.getBoundingClientRect();
  const left = edgePreviewLeft(row, stepRect);
  const mark = document.createElement("div");
  mark.className = "edit-edge-preview is-drop-target";
  mark.style.left = `${left - host.left}px`;
  mark.style.top = `${rowRect.top - host.top + 1}px`;
  mark.style.width = `${stepRect.right - left}px`;
  mark.style.height = `${Math.max(0, rowRect.height - 2)}px`;
  editorEl.append(mark);
}

/**
 * Left edge of the highlight: the ingredient cell, or the next step to the
 * left on this row, whichever is farther right.
 * @param {HTMLElement} row
 * @param {DOMRect} stepRect
 * @returns {number}
 */
function edgePreviewLeft(row, stepRect) {
  const label = row.querySelector("th.rt-row-label");
  let left = label instanceof HTMLElement ? label.getBoundingClientRect().right : stepRect.left;
  const mid = (stepRect.left + stepRect.right) / 2;
  const rows = [...(editorEl?.querySelectorAll("tr[data-kind='ingredient']") || [])];
  const rowIndex = rows.indexOf(row);
  if (rowIndex < 0) return left;
  /** @type {{ left: number, right: number, step: string }[]} */
  const cells = [];
  for (const cell of editorEl?.querySelectorAll("td.rt-cell") || []) {
    if (!(cell instanceof HTMLElement)) continue;
    const startRow = rows.indexOf(/** @type {HTMLTableRowElement} */ (cell.closest("tr")));
    if (startRow < 0) continue;
    const span = Number(cell.getAttribute("rowspan") || 1);
    if (rowIndex < startRow || rowIndex >= startRow + span) continue;
    const rect = cell.getBoundingClientRect();
    const colspan = Number(cell.getAttribute("colspan") || 1);
    const width = rect.width / colspan;
    for (let dc = 0; dc < colspan; dc++) {
      cells.push({
        left: rect.left + dc * width,
        right: rect.left + (dc + 1) * width,
        step: cell.classList.contains("is-step-block") ? cell.getAttribute("data-column-id") || "step" : "",
      });
    }
  }
  cells.sort((a, b) => a.left - b.left);
  const stepIdx = cells.findIndex((cell) => cell.left - 1 <= mid && mid <= cell.right + 1);
  for (let k = stepIdx - 1; k >= 0; k--) {
    const cell = cells[k];
    if (cell.step && Math.abs(cell.left - stepRect.left) > 2) {
      return cell.right;
    }
  }
  return left;
}

/**
 * Rows between the step edge and the pointer, inclusive of the hovered row.
 * @param {string} columnId
 * @param {"top" | "bottom"} edge
 * @param {number} clientY
 * @returns {string[]}
 */
function rowsCrossedByEdge(columnId, edge, clientY) {
  const hover = rowAtPoint(clientY);
  if (!hover) return [];
  const hoverId = hover.getAttribute("data-row-id") || "";
  const rows = [...(editorEl?.querySelectorAll("tr[data-kind='ingredient']") || [])];
  const ids = rows.map((row) => row.getAttribute("data-row-id") || "");
  const column = (draft.table.columns || []).find((item) => item && item.id === columnId);
  const listed = new Set(Array.isArray(column?.ingredientRowIds) ? column.ingredientRowIds : []);
  const memberIndexes = ids.map((id, index) => (listed.has(id) ? index : -1)).filter((index) => index >= 0);
  if (!memberIndexes.length) return [];
  const hoverIndex = ids.indexOf(hoverId);
  if (hoverIndex < 0) return [];
  const start = edge === "bottom" ? Math.max(...memberIndexes) + 1 : Math.min(...memberIndexes) - 1;
  if (edge === "bottom" && hoverIndex < start) return [];
  if (edge === "top" && hoverIndex > start) return [];
  const from = Math.min(start, hoverIndex);
  const to = Math.max(start, hoverIndex);
  return ids.slice(from, to + 1).filter((id) => id && !listed.has(id));
}

/**
 * Listed rows between the step edge and the pointer, excluding the destination row.
 * Stops before unlinking the step's last remaining ingredient.
 * @param {string} columnId
 * @param {"top" | "bottom"} edge
 * @param {number} clientY
 * @returns {string[]}
 */
function rowsUnlinkedByShrink(columnId, edge, clientY) {
  const hover = rowAtPoint(clientY);
  if (!hover) return [];
  const hoverId = hover.getAttribute("data-row-id") || "";
  const rows = [...(editorEl?.querySelectorAll("tr[data-kind='ingredient']") || [])];
  const ids = rows.map((row) => row.getAttribute("data-row-id") || "");
  const column = (draft.table.columns || []).find((item) => item && item.id === columnId);
  const listed = Array.isArray(column?.ingredientRowIds) ? column.ingredientRowIds : [];
  const listedSet = new Set(listed);
  const memberIndexes = ids.map((id, index) => (listedSet.has(id) ? index : -1)).filter((index) => index >= 0);
  if (!memberIndexes.length) return [];
  const hoverIndex = ids.indexOf(hoverId);
  if (hoverIndex < 0) return [];
  const start = edge === "bottom" ? Math.max(...memberIndexes) : Math.min(...memberIndexes);
  if (edge === "bottom" && hoverIndex > start) return [];
  if (edge === "top" && hoverIndex < start) return [];
  const destIndex = hoverIndex;
  const destId = ids[destIndex] || "";
  const from = Math.min(start, destIndex);
  const to = Math.max(start, destIndex);
  const crossed = ids.slice(from, to + 1).filter((id) => id && listedSet.has(id) && id !== destId && id !== hoverId);
  if (listed.length - crossed.length >= 1) return crossed;
  return crossed.slice(0, Math.max(0, listed.length - 1));
}

/**
 * @param {PointerEvent} event
 * @param {string} columnId
 * @param {"top" | "bottom"} edge
 */
function startEdgeDrag(event, columnId, edge) {
  event.preventDefault();
  event.stopPropagation();
  dragging = true;
  const startY = event.clientY;
  let settled = false;
  /**
   * @param {number} clientY
   * @returns {{ direction: "grow" | "shrink", rowIds: string[] } | null}
   */
  const preview = (clientY) => {
    const delta = clientY - startY;
    if (Math.abs(delta) < 6) return null;
    const direction = edge === "bottom" ? (delta > 0 ? "grow" : "shrink") : delta < 0 ? "grow" : "shrink";
    if (direction === "grow") {
      const rowIds = rowsCrossedByEdge(columnId, edge, clientY);
      if (!rowIds.length) return null;
      return { direction, rowIds };
    }
    const decision = stepEdgeDecision(draft.table, columnId, edge, direction);
    if (!decision.ok || !decision.rowId) return null;
    const rowIds = rowsUnlinkedByShrink(columnId, edge, clientY);
    if (!rowIds.length) return null;
    return { direction, rowIds };
  };
  const move = (/** @type {PointerEvent} */ ev) => {
    clearTargets();
    const hit = preview(ev.clientY);
    if (!hit) return;
    for (const rowId of hit.rowIds) highlightEdgeTarget(columnId, rowId);
  };
  const finish = (/** @type {PointerEvent} */ ev) => {
    if (settled) return;
    settled = true;
    dragging = false;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("mousemove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("mouseup", finish);
    const hit = preview(ev.clientY);
    clearTargets();
    if (!hit) {
      const delta = ev.clientY - startY;
      if (Math.abs(delta) < 6) return;
      const direction = edge === "bottom" ? (delta > 0 ? "grow" : "shrink") : delta < 0 ? "grow" : "shrink";
      showReason(stepEdgeDecision(draft.table, columnId, edge, direction).reason);
      return;
    }
    const next = structuredClone(draft.table);
    if (hit.direction === "grow") {
      for (const rowId of hit.rowIds) linkRow(next, rowId, columnId);
    } else {
      for (const rowId of hit.rowIds) unlinkRow(next, rowId, columnId);
    }
    remember(next);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("mousemove", move);
  window.addEventListener("pointerup", finish);
  window.addEventListener("mouseup", finish);
}

/**
 * @param {PointerEvent} event
 * @param {HTMLElement} node
 */
function armStepDrag(event, node) {
  const columnId = node.closest("[data-column-id]")?.getAttribute("data-column-id") || "";
  const instruction = node.closest("td")?.querySelector(".rt-step-instruction");
  const startX = event.clientX;
  const startY = event.clientY;
  let moved = false;
  const move = (/** @type {PointerEvent} */ ev) => {
    if (moved || Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
    moved = true;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    startStepDrag(ev, columnId);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (moved || !(instruction instanceof HTMLElement)) return;
    beginTextEdit(instruction, { field: "step-label", columnId });
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

/**
 * @returns {{ id: string, rect: DOMRect }[]}
 */
function stepSlots() {
  /** @type {{ id: string, rect: DOMRect }[]} */
  const slots = [];
  const seen = new Set();
  for (const cell of editorEl?.querySelectorAll("td.is-step-block") || []) {
    if (!(cell instanceof HTMLElement)) continue;
    const id = cell.getAttribute("data-column-id") || "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    slots.push({ id, rect: cell.getBoundingClientRect() });
  }
  slots.sort((a, b) => a.rect.left - b.rect.left || a.rect.top - b.rect.top);
  return slots;
}

/**
 * Final column index for a step dropped at this x, ignoring the step's own box.
 * @param {number} clientX
 * @param {string} columnId
 * @returns {number}
 */
function stepDropIndex(clientX, columnId) {
  const slots = (frozenStepSlots.length ? frozenStepSlots : stepSlots()).filter((slot) => slot.id !== columnId);
  let visual = slots.length;
  for (let index = 0; index < slots.length; index += 1) {
    const rect = slots[index].rect;
    if (clientX < rect.left + rect.width / 2) {
      visual = index;
      break;
    }
  }
  const others = [...(draft.table.columns || [])]
    .filter((column) => column && column.id && column.id !== columnId)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const destId = slots[visual]?.id || "";
  if (!destId) return others.length;
  const at = others.findIndex((column) => column.id === destId);
  return at < 0 ? others.length : at;
}

/**
 * @param {number} index
 * @param {string} columnId
 */
function showStepSlot(index, columnId) {
  clearStepSlot();
  if (!editorEl) return;
  const slots = (frozenStepSlots.length ? frozenStepSlots : stepSlots()).filter((slot) => slot.id !== columnId);
  const target = slots[index];
  const last = slots[slots.length - 1];
  const source = editorEl.querySelector(`td.is-step-block[data-column-id="${cssEscape(columnId)}"]`);
  const width = source instanceof HTMLElement ? source.getBoundingClientRect().width : target?.rect.width || last?.rect.width || 0;
  if (!width) return;
  const visual = target ? visualStepIndex(target.id) : visualStepIndex(last?.id || "") + 1;
  if (visual < 0) return;
  insertStepGap(visual, width);
  const gaps = [...editorEl.querySelectorAll("td.edit-step-gap")].filter((node) => node instanceof HTMLElement);
  const table = editorEl.querySelector("table");
  if (!gaps.length || !(table instanceof HTMLElement)) return;
  const host = editorEl.getBoundingClientRect();
  const gapRect = gaps.reduce(
    (box, node) => {
      const rect = node.getBoundingClientRect();
      return {
        left: Math.min(box.left, rect.left),
        right: Math.max(box.right, rect.right),
      };
    },
    { left: Infinity, right: -Infinity },
  );
  const tableRect = table.getBoundingClientRect();
  const marker = document.createElement("div");
  marker.className = "edit-step-slot";
  marker.style.left = `${gapRect.left - host.left}px`;
  marker.style.top = `${tableRect.top - host.top}px`;
  marker.style.width = `${gapRect.right - gapRect.left}px`;
  marker.style.height = `${tableRect.height}px`;
  editorEl.append(marker);
}

/**
 * @param {string} columnId
 * @returns {number}
 */
function visualStepIndex(columnId) {
  if (!columnId) return -1;
  return stepSlots().findIndex((slot) => slot.id === columnId);
}

/**
 * @param {number} visual
 * @param {number} width
 */
function insertStepGap(visual, width) {
  const table = editorEl?.querySelector("table");
  if (!(table instanceof HTMLTableElement)) return;
  const insertAt = visual + 1;
  const rows = [...table.querySelectorAll("tr")];
  const occupied = rows.map(() => /** @type {boolean[]} */ ([]));
  rows.forEach((tr, rowIndex) => {
    const prep = tr.querySelector(":scope > td.rt-prep");
    if (prep instanceof HTMLTableCellElement) {
      prep.colSpan = Number(prep.colSpan || 1) + 1;
      return;
    }
    const gap = document.createElement("td");
    gap.className = "rt-cell is-gap edit-step-gap";
    gap.style.width = `${width}px`;
    gap.style.minWidth = `${width}px`;
    /** @type {HTMLTableCellElement | null} */
    let before = null;
    let visualCol = 0;
    let placed = false;
    for (const cell of [...tr.children]) {
      if (!(cell instanceof HTMLTableCellElement)) continue;
      while (occupied[rowIndex][visualCol]) visualCol += 1;
      const colspan = Number(cell.colSpan || 1);
      const rowspan = Number(cell.rowSpan || 1);
      if (cell.tagName !== "TH" && visualCol < insertAt && visualCol + colspan > insertAt) {
        const leftSpan = insertAt - visualCol;
        const rightSpan = visualCol + colspan - insertAt;
        cell.colSpan = leftSpan;
        const right = /** @type {HTMLTableCellElement} */ (cell.cloneNode(false));
        right.colSpan = rightSpan;
        cell.after(gap);
        gap.after(right);
        stepGapSplits.push({ cell, right, colspan });
        markOccupied(occupied, rowIndex, visualCol, rowspan, leftSpan);
        markOccupied(occupied, rowIndex, insertAt + 1, rowspan, rightSpan);
        placed = true;
        break;
      }
      if (cell.tagName !== "TH" && visualCol >= insertAt) {
        before = cell;
        break;
      }
      markOccupied(occupied, rowIndex, visualCol, rowspan, colspan);
      visualCol += colspan;
    }
    if (!placed) {
      if (before) tr.insertBefore(gap, before);
      else tr.append(gap);
    }
    occupied[rowIndex][insertAt] = true;
  });
  const colgroup = table.querySelector("colgroup");
  if (colgroup instanceof HTMLElement) {
    detachedStepColgroup = colgroup;
    colgroup.remove();
  }
  stepGapOpen = true;
}

/**
 * @param {boolean[][]} occupied
 * @param {number} rowIndex
 * @param {number} visualCol
 * @param {number} rowspan
 * @param {number} colspan
 */
function markOccupied(occupied, rowIndex, visualCol, rowspan, colspan) {
  for (let dr = 0; dr < rowspan; dr++) {
    for (let dc = 0; dc < colspan; dc++) {
      if (occupied[rowIndex + dr]) occupied[rowIndex + dr][visualCol + dc] = true;
    }
  }
}

function clearStepSlot() {
  editorEl?.querySelectorAll(".edit-step-slot").forEach((node) => node.remove());
  if (!stepGapOpen || !editorEl) return;
  editorEl.querySelectorAll("td.edit-step-gap").forEach((node) => node.remove());
  for (const split of stepGapSplits) {
    split.cell.colSpan = split.colspan;
    split.right.remove();
  }
  stepGapSplits = [];
  for (const prep of editorEl.querySelectorAll("td.rt-prep")) {
    if (prep instanceof HTMLTableCellElement) prep.colSpan = Math.max(1, Number(prep.colSpan || 1) - 1);
  }
  const table = editorEl.querySelector("table");
  if (detachedStepColgroup && table instanceof HTMLTableElement && !table.querySelector("colgroup")) {
    const body = table.querySelector("tbody");
    if (body) table.insertBefore(detachedStepColgroup, body);
    else table.append(detachedStepColgroup);
  }
  detachedStepColgroup = null;
  stepGapOpen = false;
}

/**
 * @param {PointerEvent} event
 * @param {string} columnId
 */
function startStepDrag(event, columnId) {
  if (!columnId) return;
  event.preventDefault();
  dragging = true;
  closeHover();
  closeMenu();
  document.body.classList.add("is-dragging");
  frozenStepSlots = stepSlots();
  const source = editorEl?.querySelector(`td.is-step-block[data-column-id="${cssEscape(columnId)}"]`);
  const ghost = document.createElement("div");
  ghost.id = "edit-step-ghost";
  ghost.className = "edit-step-ghost";
  if (source instanceof HTMLElement) fillCellGhost(ghost, source);
  document.body.append(ghost);
  let settled = false;
  const move = (/** @type {PointerEvent} */ ev) => {
    ghost.style.left = `${ev.clientX + 12}px`;
    ghost.style.top = `${ev.clientY + 12}px`;
    clearTargets();
    showStepSlot(stepDropIndex(ev.clientX, columnId), columnId);
  };
  const finish = (/** @type {PointerEvent} */ ev) => {
    if (settled) return;
    settled = true;
    dragging = false;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("mousemove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("mouseup", finish);
    document.body.classList.remove("is-dragging");
    ghost.remove();
    const index = stepDropIndex(ev.clientX, columnId);
    frozenStepSlots = [];
    clearTargets();
    clearStepSlot();
    const next = structuredClone(draft.table);
    const result = reorderStepTo(next, columnId, index);
    if (!result.changed) {
      if (result.reason) showReason(result.reason);
      return;
    }
    remember(next);
  };
  move(event);
  window.addEventListener("pointermove", move);
  window.addEventListener("mousemove", move);
  window.addEventListener("pointerup", finish);
  window.addEventListener("mouseup", finish);
}

/**
 * @param {string} columnId
 */
function addStepAfter(columnId) {
  const next = structuredClone(draft.table);
  const id = createId("step");
  insertStepAfter(next, columnId, { id });
  remember(next);
  focusField({ field: "step-label", columnId: id });
}

/**
 * @param {string} rowId
 * @param {HTMLElement} gap
 * @param {number} slice
 */
function addStepInGap(rowId, gap, slice) {
  const next = structuredClone(draft.table);
  const id = createId("step");
  const visualColumn = gapVisualColumn(gap, slice);
  insertStepAt(next, visualInsertIndex(next, visualColumn, rowId), {
    id,
    rowId,
    parallel: gapInsertParallel(next, visualColumn, rowId),
  });
  remember(next);
  focusField({ field: "step-label", columnId: id });
}

/**
 * @param {HTMLElement} gap
 * @param {number} slice
 * @returns {number}
 */
function gapVisualColumn(gap, slice) {
  const row = gap.closest("tr");
  let visual = 0;
  for (const cell of row?.children || []) {
    if (!(cell instanceof HTMLElement) || cell.tagName === "TH") continue;
    if (cell === gap) return visual + slice;
    visual += Number(cell.getAttribute("colspan") || 1);
  }
  return visual + slice;
}

/**
 * @param {string} id
 * @param {"ingredient" | "prep" | "note" | "storage"} kind
 * @returns {import('../lib/edit/ops.js').EditRow}
 */
function blankRow(id, kind) {
  switch (kind) {
    case "ingredient":
      return {
        id,
        kind: "ingredient",
        label: "",
        totalAmount: { value: 1, unit: "count", display: "1" },
        cells: [],
      };
    case "prep":
      return { id, kind: "prep", phase: "setup", label: "", cells: [] };
    case "note":
      return { id, kind: "note", label: "", cells: [] };
    case "storage":
      return { id, kind: "prep", phase: "storage", label: "", cells: [] };
    default: {
      const unreachable = kind;
      throw new Error(`unexpected row kind ${String(unreachable)}`);
    }
  }
}

/**
 * @param {string} rowId
 * @param {"top" | "bottom"} edge
 * @param {"ingredient" | "prep" | "note" | "storage"} kind
 */
function insertTypedRow(rowId, edge, kind) {
  const id = createId("row");
  const next = structuredClone(draft.table);
  insertRowByKind(next, rowId, edge, kind, blankRow(id, kind));
  if (kind === "ingredient") {
    const columnId = defaultIngredientColumn(next, rowId, id);
    if (columnId) linkRow(next, id, columnId);
  }
  remember(next);
  clearRowInsert();
  focusField({ field: "row-label", rowId: id });
}

/**
 * @param {import('../lib/llm/schema.js').RecipePayload['table']} table
 * @param {string} rowId
 * @returns {string}
 */
function firstUseColumnId(table, rowId) {
  const row = (table.rows || []).find((item) => item && item.id === rowId);
  if (!row) return "";
  for (const column of sortedColumns(table)) {
    if (Array.isArray(column.ingredientRowIds) && column.ingredientRowIds.includes(rowId)) return column.id;
    if ((row.cells || []).some((cell) => cell && cell.columnId === column.id)) return column.id;
  }
  return "";
}

/**
 * Link a new ingredient to the anchor's first-use step, else the nearest
 * neighboring ingredient's first-use step, else the first step column.
 * @param {import('../lib/llm/schema.js').RecipePayload['table']} table
 * @param {string} anchorId
 * @param {string} newId
 * @returns {string}
 */
function defaultIngredientColumn(table, anchorId, newId) {
  const anchor = (table.rows || []).find((row) => row && row.id === anchorId);
  if (anchor && anchor.kind === "ingredient") {
    const fromAnchor = firstUseColumnId(table, anchorId);
    if (fromAnchor) return fromAnchor;
  }
  const ingredients = (table.rows || []).filter((row) => row && row.kind === "ingredient");
  const at = ingredients.findIndex((row) => row && row.id === newId);
  for (let dist = 1; dist < ingredients.length; dist += 1) {
    for (const index of [at - dist, at + dist]) {
      const row = ingredients[index];
      if (!row || !row.id) continue;
      const columnId = firstUseColumnId(table, row.id);
      if (columnId) return columnId;
    }
  }
  return sortedColumns(table)[0]?.id || "";
}

/**
 * @param {string} columnId
 */
function removeStep(columnId) {
  const next = structuredClone(draft.table);
  let result = deleteStep(next, columnId);
  if (result.confirm && !window.confirm("Remove this step and the amounts it holds?")) return;
  if (result.confirm) result = deleteStep(next, columnId, { confirmed: true });
  if (!result.changed) return;
  resortByFirstUse(next);
  remember(next);
}

/**
 * @param {string} rowId
 */
function removeRow(rowId) {
  const next = structuredClone(draft.table);
  next.rows = (next.rows || []).filter((row) => row && row.id !== rowId);
  for (const column of next.columns || []) {
    if (column && Array.isArray(column.ingredientRowIds)) {
      column.ingredientRowIds = column.ingredientRowIds.filter((id) => id !== rowId);
    }
  }
  resortByFirstUse(next);
  remember(next);
}

/**
 * @param {string} keepId
 * @param {string} dropId
 */
function mergeRows(keepId, dropId) {
  const gate = mergeRowsDecision(draft.table, keepId, dropId);
  if (!gate.ok) {
    showReason(gate.reason);
    return;
  }
  const next = structuredClone(draft.table);
  let result = mergeIngredientRows(next, keepId, dropId);
  if (result.confirm && !window.confirm("These amounts use different units. Merge them anyway?")) return;
  if (result.confirm) result = mergeIngredientRows(next, keepId, dropId, { confirmed: true });
  if (!result.changed) return;
  for (const column of next.columns || []) {
    if (!column || !Array.isArray(column.ingredientRowIds)) continue;
    column.ingredientRowIds = [
      ...new Set(column.ingredientRowIds.map((id) => (id === dropId ? keepId : id))),
    ];
  }
  resortByFirstUse(next);
  remember(next);
}

/**
 * @param {string} columnId
 */
function toggleParallel(columnId) {
  const decision = parallelToggleDecision(draft.table, columnId);
  if (!decision.ok) {
    showReason(decision.reason);
    return;
  }
  if (decision.confirm && !window.confirm(decision.reason)) return;
  const next = structuredClone(draft.table);
  const column = (next.columns || []).find((item) => item && item.id === columnId);
  if (!column) return;
  column.parallel = column.parallel !== true;
  remember(next);
}

/**
 * @param {HTMLElement} label
 * @param {"top" | "bottom"} edge
 */
function showRowInsert(label, edge) {
  const rowId = label.closest("tr")?.getAttribute("data-row-id") || "";
  const existing = document.querySelector(".edit-row-add");
  if (existing instanceof HTMLElement && existing.dataset.rowId === rowId && existing.dataset.edge === edge) return;
  clearRowInsert();
  if (!editorEl) return;
  const host = editorEl.getBoundingClientRect();
  const rect = label.getBoundingClientRect();
  const y = edge === "top" ? rect.top : rect.bottom;
  const line = document.createElement("div");
  line.className = "edit-row-line";
  line.style.left = `${rect.left - host.left}px`;
  line.style.top = `${y - host.top - 1}px`;
  line.style.width = `${rect.width}px`;
  const plus = document.createElement("button");
  plus.type = "button";
  plus.className = "edit-plus edit-row-add";
  plus.textContent = "+";
  plus.dataset.rowId = rowId;
  plus.dataset.edge = edge;
  plus.setAttribute("aria-label", "Insert row");
  plus.style.left = `${rect.left - host.left - 2}px`;
  plus.style.top = `${y - host.top - 9}px`;
  plus.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openRowKindMenu(rowId, edge, plus);
  });
  editorEl.append(line, plus);
}

function clearRowInsert() {
  editorEl?.querySelectorAll(".edit-row-add, .edit-row-line").forEach((node) => node.remove());
}

/**
 * @param {HTMLElement} gap
 * @param {PointerEvent} event
 */
function showGapAdd(gap, event) {
  const rowId = gap.closest("tr")?.getAttribute("data-row-id") || "";
  const colspan = Number(gap.getAttribute("colspan") || 1);
  const rect = gap.getBoundingClientRect();
  const localX = Math.min(Math.max(event.clientX - rect.left, 0), Math.max(rect.width - 1, 0));
  const slice = Math.min(colspan - 1, Math.floor((localX / Math.max(rect.width, 1)) * colspan));
  const existing = document.querySelector(".edit-gap-add");
  if (
    existing instanceof HTMLElement &&
    existing.dataset.rowId === rowId &&
    existing.dataset.slice === String(slice)
  ) {
    return;
  }
  clearGapAdd();
  if (!editorEl) return;
  const host = editorEl.getBoundingClientRect();
  const sliceWidth = rect.width / colspan;
  const plus = document.createElement("button");
  plus.type = "button";
  plus.className = "edit-plus edit-gap-add";
  plus.textContent = "+";
  plus.dataset.rowId = rowId;
  plus.dataset.slice = String(slice);
  plus.setAttribute("aria-label", "Add step");
  plus.style.left = `${rect.left - host.left + slice * sliceWidth + 4}px`;
  plus.style.top = `${rect.top - host.top + 4}px`;
  plus.addEventListener("click", (click) => {
    click.preventDefault();
    click.stopPropagation();
    clearGapAdd();
    addStepInGap(rowId, gap, slice);
  });
  editorEl.append(plus);
}

function clearGapAdd() {
  editorEl?.querySelectorAll(".edit-gap-add").forEach((node) => node.remove());
}

/**
 * @param {string} columnId
 * @param {HTMLElement} anchor
 */
/**
 * @param {string} rowId
 * @param {"top" | "bottom"} edge
 * @param {HTMLElement} anchor
 */
function openRowKindMenu(rowId, edge, anchor) {
  closeMenu();
  if (!editorEl) return;
  const menu = document.createElement("div");
  menu.className = "edit-menu";
  menu.dataset.rowId = rowId;
  menu.dataset.edge = edge;
  /** @type {["Ingredient" | "Prep" | "Note" | "Storage", "ingredient" | "prep" | "note" | "storage"][]} */
  const kinds = [
    ["Ingredient", "ingredient"],
    ["Prep", "prep"],
    ["Note", "note"],
    ["Storage", "storage"],
  ];
  for (const [label, kind] of kinds) {
    menu.append(
      textButton(label, () => {
        closeMenu();
        insertTypedRow(rowId, edge, kind);
      }),
    );
  }
  placeMenu(menu, anchor);
}

/**
 * @param {HTMLElement} menu
 * @param {HTMLElement} anchor
 */
function placeMenu(menu, anchor) {
  if (!editorEl) return;
  const host = editorEl.getBoundingClientRect();
  const rect = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(0, rect.left - host.left)}px`;
  menu.style.top = `${rect.bottom - host.top + 4}px`;
  editorEl.append(menu);
}

function openAddMenu(columnId, anchor) {
  closeMenu();
  if (!editorEl) return;
  const menu = document.createElement("div");
  menu.className = "edit-menu";
  menu.dataset.columnId = columnId;
  const branch = document.createElement("div");
  branch.className = "edit-menu-branch";
  const opener = textButton("Add ingredient", () => {
    branch.classList.toggle("is-open");
  });
  opener.setAttribute("aria-haspopup", "menu");
  const submenu = document.createElement("div");
  submenu.className = "edit-submenu";
  submenu.setAttribute("role", "menu");
  for (const item of stepMenuRows(draft.table, columnId)) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.label || "Ingredient";
    button.dataset.rowId = item.id;
    if (!item.ok) {
      button.setAttribute("aria-disabled", "true");
      button.title = item.reason;
      button.classList.add("is-disabled");
    }
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!item.ok) return;
      closeMenu();
      joinIngredient(columnId, item.id);
    });
    submenu.append(button);
  }
  submenu.append(
    textButton("New ingredient", () => {
      closeMenu();
      addNewIngredient(columnId);
    }),
  );
  branch.append(opener, submenu);
  menu.append(branch);
  const actions = [
    ["Partial amount", () => addPartial(columnId)],
    ["Tool", () => addTool(columnId)],
    ["Time", () => addFact(columnId, "times")],
    ["Temperature", () => addFact(columnId, "temperatures")],
    ["Note", () => addFact(columnId, "notes")],
  ];
  for (const [label, action] of actions) {
    menu.append(
      textButton(label, () => {
        closeMenu();
        action();
      }),
    );
  }
  placeMenu(menu, anchor);
}

function closeMenu() {
  editorEl?.querySelector(".edit-menu")?.remove();
}

/**
 * @param {string} columnId
 * @param {string} rowId
 */
function joinIngredient(columnId, rowId) {
  const decision = ingredientDropDecision(draft.table, rowId, columnId);
  if (!decision.ok) {
    showReason(decision.reason);
    return;
  }
  const next = structuredClone(draft.table);
  linkRow(next, rowId, columnId);
  remember(next);
}

/**
 * @param {string} columnId
 */
function addNewIngredient(columnId) {
  const next = structuredClone(draft.table);
  const column = (next.columns || []).find((item) => item && item.id === columnId);
  const id = createId("row");
  const anchor = column && Array.isArray(column.ingredientRowIds) ? column.ingredientRowIds[0] : "";
  const ingredients = (next.rows || []).filter((row) => row && row.kind === "ingredient");
  const index = Math.max(0, ingredients.findIndex((row) => row.id === anchor));
  if (column && Array.isArray(column.ingredientRowIds) && !column.ingredientRowIds.includes(id)) {
    column.ingredientRowIds.push(id);
  }
  insertIngredientRow(next, index < 0 ? ingredients.length : index, {
    id,
    kind: "ingredient",
    label: "",
    totalAmount: { value: 1, unit: "count", display: "1" },
    cells: [{ columnId, display: "", amount: { value: 1, unit: "count", display: "" } }],
  });
  remember(next);
  focusField({ field: "row-label", rowId: id });
}

/**
 * @param {string} columnId
 */
function addPartial(columnId) {
  const next = structuredClone(draft.table);
  const column = (next.columns || []).find((item) => item && item.id === columnId);
  const rowId = column && Array.isArray(column.ingredientRowIds) ? column.ingredientRowIds[0] : "";
  const row = (next.rows || []).find((item) => item && item.id === rowId && item.kind === "ingredient");
  if (!row) return;
  const name = String(row.label || "ingredient");
  const total = row.totalAmount && typeof row.totalAmount.value === "number" ? row.totalAmount.value : 1;
  const unit = row.totalAmount && typeof row.totalAmount.unit === "string" ? row.totalAmount.unit : "";
  const half = total / 2;
  const display = `${half} ${name}`.replace(/\s+/g, " ").trim();
  row.cells = [
    ...(row.cells || []).filter((cell) => !cell || cell.columnId !== columnId),
    { columnId, display, amount: { value: half, unit, display: String(half) } },
  ];
  remember(next);
  focusField({ field: "amount", rowId, columnId });
}

/**
 * @param {string} columnId
 */
function addTool(columnId) {
  const next = structuredClone(draft.table);
  const column = (next.columns || []).find((item) => item && item.id === columnId);
  if (!column) return;
  if (!Array.isArray(column.tools)) column.tools = [];
  column.tools.push({ name: "tool" });
  const index = column.tools.length - 1;
  remember(next);
  focusField({ field: "tool", columnId, index });
}

/**
 * @param {string} columnId
 * @param {"times" | "temperatures" | "notes"} fact
 */
function addFact(columnId, fact) {
  const next = structuredClone(draft.table);
  const column = (next.columns || []).find((item) => item && item.id === columnId);
  if (!column) return;
  if (!Array.isArray(column[fact])) column[fact] = [];
  const seed = fact === "times" ? "1 min" : fact === "temperatures" ? "medium" : "note";
  column[fact].push(seed);
  const index = column[fact].length - 1;
  remember(next);
  focusField({ field: "step-fact", columnId, fact, index });
}

/**
 * @param {Element} target
 * @returns {{ node: HTMLElement, target: { field: string, rowId?: string, columnId?: string, fact?: string, index?: number } } | null}
 */
function fieldFrom(target) {
  const amount = target.closest(".rt-amount");
  if (amount instanceof HTMLElement) {
    return {
      node: amount,
      target: {
        field: "amount",
        rowId: amount.dataset.rowId || "",
        columnId: amount.dataset.columnId || "",
      },
    };
  }
  const fact = target.closest("[data-fact]");
  if (fact instanceof HTMLElement) {
    return {
      node: fact,
      target: {
        field: "step-fact",
        columnId: fact.closest("[data-column-id]")?.getAttribute("data-column-id") || "",
        fact: fact.dataset.fact || "",
        index: Number(fact.dataset.index || 0),
      },
    };
  }
  const tool = target.closest(".rt-tool-pill");
  if (tool instanceof HTMLElement) {
    return {
      node: tool,
      target: {
        field: "tool",
        columnId: tool.closest("[data-column-id]")?.getAttribute("data-column-id") || "",
        index: Number(tool.getAttribute("data-tool-index") || 0),
      },
    };
  }
  const instruction = target.closest(".rt-step-instruction");
  if (instruction instanceof HTMLElement) {
    return {
      node: instruction,
      target: {
        field: "step-label",
        columnId: instruction.closest("[data-column-id]")?.getAttribute("data-column-id") || "",
      },
    };
  }
  const total = target.closest(".rt-total");
  if (total instanceof HTMLElement) {
    return {
      node: total,
      target: { field: "row-total", rowId: total.closest("tr")?.getAttribute("data-row-id") || "" },
    };
  }
  const prep = target.closest(".rt-prep-text");
  if (prep instanceof HTMLElement) {
    return {
      node: prep,
      target: { field: "row-label", rowId: prep.closest("tr")?.getAttribute("data-row-id") || "" },
    };
  }
  const name = target.closest(".rt-name");
  if (name instanceof HTMLElement) {
    return {
      node: name,
      target: { field: "row-label", rowId: name.closest("tr")?.getAttribute("data-row-id") || "" },
    };
  }
  return null;
}

/**
 * @param {{ field: string, rowId?: string, columnId?: string, fact?: string, index?: number }} target
 * @returns {HTMLElement | null}
 */
function fieldNode(target) {
  if (!editorEl) return null;
  if (target.field === "row-label") {
    return editorEl.querySelector(
      `tr[data-row-id="${cssEscape(target.rowId || "")}"] .rt-name, tr[data-row-id="${cssEscape(target.rowId || "")}"] .rt-prep-text`,
    );
  }
  if (target.field === "row-total") {
    return editorEl.querySelector(`tr[data-row-id="${cssEscape(target.rowId || "")}"] .rt-total`);
  }
  if (target.field === "step-label") {
    return editorEl.querySelector(
      `td.is-step-block[data-column-id="${cssEscape(target.columnId || "")}"] .rt-step-instruction`,
    );
  }
  if (target.field === "step-fact") {
    return editorEl.querySelector(
      `td.is-step-block[data-column-id="${cssEscape(target.columnId || "")}"] [data-fact="${target.fact}"][data-index="${target.index}"]`,
    );
  }
  if (target.field === "tool") {
    return editorEl.querySelector(
      `td.is-step-block[data-column-id="${cssEscape(target.columnId || "")}"] [data-tool-index="${target.index}"]`,
    );
  }
  if (target.field === "amount") {
    return editorEl.querySelector(
      `.rt-amount[data-row-id="${cssEscape(target.rowId || "")}"][data-column-id="${cssEscape(target.columnId || "")}"]`,
    );
  }
  return null;
}

/**
 * @param {{ field: string, rowId?: string, columnId?: string, fact?: string, index?: number }} target
 * @returns {string}
 */
function sourceText(target) {
  if (target.field === "row-label" || target.field === "step-label" || target.field === "step-fact" || target.field === "tool") {
    if (target.field === "row-label") {
      const row = (draft.table.rows || []).find((item) => item && item.id === target.rowId);
      return String(row?.label || "");
    }
    const column = (draft.table.columns || []).find((item) => item && item.id === target.columnId);
    if (!column) return "";
    if (target.field === "step-label") return String(column.label || "");
    if (target.field === "step-fact") {
      const list = column[target.fact || ""];
      return Array.isArray(list) ? String(list[target.index ?? 0] || "") : "";
    }
    const tool = Array.isArray(column.tools) ? column.tools[target.index ?? 0] : null;
    if (!tool) return "";
    return tool.purpose ? `${tool.name}: ${tool.purpose}` : String(tool.name || "");
  }
  const node = fieldNode(target);
  if (!(node instanceof HTMLElement)) return "";
  const clone = node.cloneNode(true);
  if (clone instanceof HTMLElement) clone.querySelectorAll("button").forEach((button) => button.remove());
  return (clone.textContent || "").replace(/\s+/g, " ").trim();
}

/**
 * @param {{ field: string, rowId?: string, columnId?: string, fact?: string, index?: number }} target
 */
function focusField(target) {
  const node = fieldNode(target);
  if (node instanceof HTMLElement) beginTextEdit(node, target);
}

/**
 * @param {HTMLElement} node
 * @returns {string}
 */
function readEditableText(node) {
  const clone = node.cloneNode(true);
  if (clone instanceof HTMLElement) {
    clone.querySelectorAll("button").forEach((part) => part.remove());
  }
  return (clone.textContent || "").replace(/\u200b/g, "");
}

/**
 * Keep a chip's remove button while replacing the visible text.
 * @param {HTMLElement} node
 * @param {string} text
 */
function writeEditableText(node, text) {
  const keep = [...node.querySelectorAll(":scope > button")];
  if (!keep.length) {
    node.textContent = text;
    return;
  }
  for (const child of [...node.childNodes]) {
    if (!keep.includes(/** @type {Element} */ (child))) child.remove();
  }
  const button = node.querySelector(":scope > button");
  if (button) node.insertBefore(document.createTextNode(text), button);
  else node.append(document.createTextNode(text));
}

/**
 * @param {HTMLElement} node
 * @param {{ field: string, rowId?: string, columnId?: string, fact?: string, index?: number }} target
 */
function beginTextEdit(node, target) {
  if (committing) return;
  closeHover();
  clearRowInsert();
  clearGapAdd();
  closeMenu();
  if (!node.isConnected) {
    const live = fieldNode(target);
    if (!(live instanceof HTMLElement)) return;
    node = live;
  }
  const original = sourceText(target);
  node.contentEditable = "true";
  writeEditableText(node, original);
  node.focus();
  if (!node.isConnected) return;
  const range = document.createRange();
  const button = node.querySelector(":scope > button");
  if (button) {
    range.setStart(node, 0);
    range.setEndBefore(button);
  } else {
    range.selectNodeContents(node);
  }
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  const onKey = (/** @type {KeyboardEvent} */ event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      node.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      node.dataset.revert = "true";
      node.blur();
    }
  };
  node.addEventListener("keydown", onKey);
  node.addEventListener(
    "blur",
    (event) => {
      node.removeEventListener("keydown", onKey);
      if (!node.isConnected) return;
      const next = event.relatedTarget;
      if (next instanceof Element && next.closest("button, .edit-menu, .rt-chip-remove")) {
        node.contentEditable = "false";
        return;
      }
      const revert = node.dataset.revert === "true";
      commitText(target, revert ? original : readEditableText(node), original);
    },
    { once: true },
  );
}

/**
 * @param {{ field: string, rowId?: string, columnId?: string, fact?: string, index?: number }} target
 * @param {string} typed
 * @param {string} original
 */
function commitText(target, typed, original) {
  if (committing) return;
  committing = true;
  const text = String(typed).replace(/\s+/g, " ").trim();
  const prior = String(original).replace(/\s+/g, " ").trim();
  if (!text && !prior && (target.field === "step-label" || target.field === "row-label")) {
    const next = structuredClone(draft.table);
    if (target.field === "step-label" && target.columnId) deleteStep(next, target.columnId, { confirmed: true });
    else if (target.rowId) next.rows = (next.rows || []).filter((row) => row && row.id !== target.rowId);
    remember(next);
    committing = false;
    return;
  }
  if (text === prior) {
    const node = fieldNode(target);
    if (node instanceof HTMLElement) node.contentEditable = "false";
    committing = false;
    return;
  }
  const decision = textEditDecision(draft.table, target, text);
  if (!decision.ok) {
    render();
    const again = fieldNode(target);
    if (again instanceof HTMLElement) again.title = decision.reason;
    committing = false;
    return;
  }
  remember(decision.table);
  committing = false;
}

/**
 * Hovering a tool, time, temperature, or note pill inserts its × inside.
 * @param {PointerEvent} event
 */
function syncPillRemove(event) {
  const target = event.target;
  if (!(target instanceof Element) || !editorEl) return;
  if (target.closest(".rt-pill-remove")) return;
  const pill = target.closest(".rt-tool-pill, .rt-step-fact");
  if (!(pill instanceof HTMLElement)) {
    clearPillRemove();
    return;
  }
  const columnId = pill.closest("[data-column-id]")?.getAttribute("data-column-id") || "";
  const fact = pill.getAttribute("data-fact") || "";
  const index = pill.getAttribute("data-index") || pill.getAttribute("data-tool-index") || "0";
  const key = `${columnId}:${fact}:${index}`;
  const existing = pill.querySelector(".rt-pill-remove");
  if (existing instanceof HTMLElement && existing.dataset.key === key) return;
  clearPillRemove();
  const button = document.createElement("button");
  button.type = "button";
  button.className = "rt-chip-remove rt-pill-remove";
  button.tabIndex = -1;
  button.dataset.key = key;
  button.dataset.columnId = columnId;
  button.dataset.index = index;
  if (fact) button.dataset.fact = fact;
  button.setAttribute("aria-label", "Remove from step");
  button.textContent = "×";
  pill.append(button);
}

function clearPillRemove() {
  editorEl?.querySelectorAll(".rt-pill-remove").forEach((node) => node.remove());
}

/**
 * @param {HTMLElement} button
 */
function removePill(button) {
  if (button.classList.contains("rt-pill-remove")) {
    const columnId = button.dataset.columnId || "";
    const index = Number(button.dataset.index || 0);
    const fact = button.dataset.fact || "";
    clearPillRemove();
    switch (fact) {
      case "":
        removeTool(columnId, index);
        return;
      case "times":
      case "temperatures":
      case "notes":
        removeFact(columnId, fact, index);
        return;
      default: {
        const unreachable = fact;
        throw new Error(`unexpected pill fact ${String(unreachable)}`);
      }
    }
  }
  const amount = button.closest(".rt-amount");
  if (!(amount instanceof HTMLElement)) return;
  removeAmountPill(amount.dataset.rowId || "", amount.dataset.columnId || "");
}

/**
 * @param {string} rowId
 * @param {string} columnId
 */
function removeAmountPill(rowId, columnId) {
  const next = structuredClone(draft.table);
  const row = (next.rows || []).find((item) => item && item.id === rowId);
  if (!row) return;
  row.cells = (row.cells || []).filter((cell) => !cell || cell.columnId !== columnId);
  const column = (next.columns || []).find((item) => item && item.id === columnId);
  if (column && Array.isArray(column.ingredientRowIds)) {
    column.ingredientRowIds = column.ingredientRowIds.filter((id) => id !== rowId);
  }
  resortByFirstUse(next);
  remember(next);
}

/**
 * @param {string} columnId
 * @param {"times" | "temperatures" | "notes"} fact
 * @param {number} index
 */
function removeFact(columnId, fact, index) {
  const next = structuredClone(draft.table);
  const column = (next.columns || []).find((item) => item && item.id === columnId);
  if (!column || !Array.isArray(column[fact])) return;
  column[fact].splice(index, 1);
  remember(next);
}

/**
 * @param {string} columnId
 * @param {number} index
 */
function removeTool(columnId, index) {
  const next = structuredClone(draft.table);
  const column = (next.columns || []).find((item) => item && item.id === columnId);
  if (!column || !Array.isArray(column.tools)) return;
  column.tools.splice(index, 1);
  remember(next);
}

function undo() {
  const next = undoEdit(history);
  if (next === history) return;
  history = next;
  draft.table = structuredClone(history.present);
  dirty = history.past.length > 0;
  hideReason();
  render();
}

function leave(saved) {
  if (!saved && dirty && !window.confirm(t("editLeaveConfirm"))) return;
  dirty = false;
  if (savedId) location.href = `../dashboard/dashboard.html?id=${encodeURIComponent(savedId)}`;
  else location.href = "../dashboard/dashboard.html";
}

async function save() {
  draft.table = withoutAfterLinks(draft.table);
  draft.graph = buildGraphFromTable(draft.table);
  const normalized = /** @type {import('../lib/llm/schema.js').RecipePayload} */ (
    normalizeLayoutPayload(structuredClone(draft))
  );
  const review = validateRecipePayload(normalized);
  if (!review.ok) {
    showReason(warningPhrase(review.error));
    render();
    return;
  }
  const saved = await saveRecipe({
    id: userEdited ? savedId : undefined,
    name: normalized.recipe?.title?.trim() || t("editUntitled"),
    sourceUrl,
    payload: normalized,
    needsReview: false,
    isUserEdited: true,
    editedFromId: userEdited ? editedFromId : savedId,
  });
  savedId = saved.id;
  userEdited = true;
  ownWriteAt = saved.savedAt;
  dirty = false;
  draft = structuredClone(normalized);
  baseline = structuredClone(normalized);
  history = createEditHistory(draft.table);
  hideReason();
  render();
  await persistHandoff();
  if (statusEl) {
    statusEl.hidden = false;
    statusEl.dataset.kind = "ok";
    statusEl.textContent = t("editSaved");
  }
}

async function persistHandoff() {
  await handoffArea().set({
    [HANDOFF_KEY]: {
      payload: draft,
      baseline,
      sourceUrl,
      pageUrl,
      savedRecipeId: savedId,
      editedFromId,
      isUserEdited: userEdited,
      dirty,
      savedAt: ownWriteAt,
    },
  });
}

async function load() {
  const params = new URLSearchParams(location.search);
  const id = params.get("id");
  if (id) {
    const saved = await getSavedRecipe(id);
    if (!saved) {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = t("editMissing");
      }
      return;
    }
    draft = structuredClone(saved.payload);
    baseline = structuredClone(saved.payload);
    savedId = saved.id;
    sourceUrl = saved.sourceUrl;
    userEdited = Boolean(saved.isUserEdited);
    editedFromId = saved.editedFromId || "";
    ownWriteAt = saved.savedAt;
  } else {
    const stored = await handoffArea().get(HANDOFF_KEY);
    const handoff = stored[HANDOFF_KEY];
    if (handoff && typeof handoff === "object" && handoff.payload) {
      draft = structuredClone(handoff.payload);
      baseline = structuredClone(handoff.baseline || handoff.payload);
      savedId = typeof handoff.savedRecipeId === "string" ? handoff.savedRecipeId : "";
      sourceUrl = typeof handoff.sourceUrl === "string" ? handoff.sourceUrl : "";
      pageUrl = typeof handoff.pageUrl === "string" ? handoff.pageUrl : "";
      userEdited = Boolean(handoff.isUserEdited);
      editedFromId = typeof handoff.editedFromId === "string" ? handoff.editedFromId : "";
      ownWriteAt = typeof handoff.savedAt === "number" ? handoff.savedAt : 0;
    }
  }
  if (!draft.recipe) draft.recipe = { title: "" };
  if (!draft.table) draft.table = { columns: [], rows: [] };
  history = createEditHistory(draft.table);
  render();
}

editorEl?.addEventListener("pointerover", onPointerOver);
editorEl?.addEventListener("pointermove", onPointerMove);
editorEl?.addEventListener("pointerdown", onPointerDown);

document.getElementById("cancel-edit")?.addEventListener("click", () => leave(false));
document.getElementById("done-edit")?.addEventListener("click", () => void save());

document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
    event.preventDefault();
    undo();
  }
});

document.addEventListener("pointerdown", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) {
    closeMenu();
    return;
  }
  if (!target.closest(".edit-menu")) closeMenu();
  if (target.closest("#editor, #edit-hover, .edit-menu")) return;
  closeHover();
});

window.addEventListener("beforeunload", (event) => {
  if (!dirty) return;
  event.preventDefault();
  event.returnValue = "";
});

void load();
