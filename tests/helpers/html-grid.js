/**
 * Tiny string-level reader for the table HTML that renderRecipeTableHtml returns.
 * No DOM: the tests run in plain node. Returns one entry per <td>/<th> with its
 * grid position, so a test can check where a cell sits and how far it spans.
 */

/**
 * @param {string} html
 * @returns {{ rowIndex: number, col: number, rowspan: number, colspan: number, tag: string, attrs: string, inner: string, text: string }[]}
 */
export function tableCells(html) {
  const cells = [];
  const taken = new Set();
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)];
  rows.forEach((tr, rowIndex) => {
    let col = 0;
    for (const m of tr[1].matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
      while (taken.has(rowIndex + ":" + col)) col++;
      const rowspan = Number((m[2].match(/rowspan="(\d+)"/) || [])[1] || 1);
      const colspan = Number((m[2].match(/colspan="(\d+)"/) || [])[1] || 1);
      for (let dr = 0; dr < rowspan; dr++) {
        for (let dc = 0; dc < colspan; dc++) taken.add(rowIndex + dr + ":" + (col + dc));
      }
      cells.push({
        rowIndex,
        col,
        rowspan,
        colspan,
        tag: m[1],
        attrs: m[2],
        inner: m[3],
        text: m[3].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
      });
      col += colspan;
    }
  });
  return cells;
}

/**
 * Where each step's instruction cell sits among the ingredient rows.
 * Rows are counted over ingredient rows only (setup/note/storage bands skipped).
 * @param {string} html
 * @param {string[]} columnIds
 * @returns {Map<string, { rowStart: number, span: number, count: number }>}
 */
export function stepInstructionCells(html, columnIds) {
  const cells = tableCells(html);
  const bandRows = new Set(
    cells.filter((c) => /\brt-prep\b/.test(c.attrs)).map((c) => c.rowIndex),
  );
  const ingredientRowIndexes = [...new Set(cells.map((c) => c.rowIndex))]
    .filter((r) => !bandRows.has(r))
    .sort((a, b) => a - b);
  const ordinal = new Map(ingredientRowIndexes.map((r, i) => [r, i]));
  const found = new Map();
  for (const id of columnIds) {
    const hits = cells.filter(
      (c) => c.attrs.includes('data-column-id="' + id + '"') && c.inner.includes("rt-step-instruction"),
    );
    found.set(id, {
      rowStart: hits.length ? ordinal.get(hits[0].rowIndex) : -1,
      span: hits.length ? hits[0].rowspan : 0,
      count: hits.length,
    });
  }
  return found;
}

/**
 * The ingredient-row grid of a rendered table, in step-column coordinates.
 * Column -1 is the ingredient label; step columns are 0..n-1.
 * @param {string} html
 */
export function ingredientGrid(html) {
  const cells = tableCells(html);
  const bandRows = new Set(
    cells.filter((c) => /\brt-prep\b/.test(c.attrs)).map((c) => c.rowIndex),
  );
  const rowIndexes = [...new Set(cells.map((c) => c.rowIndex))]
    .filter((r) => !bandRows.has(r))
    .sort((a, b) => a - b);
  const ordinal = new Map(rowIndexes.map((r, i) => [r, i]));
  const out = [];
  const occ = new Map();
  for (const c of cells) {
    if (!ordinal.has(c.rowIndex)) continue;
    const cell = { ...c, row: ordinal.get(c.rowIndex), step: c.col - 1 };
    out.push(cell);
    for (let dr = 0; dr < c.rowspan; dr++) {
      for (let dc = 0; dc < c.colspan; dc++) {
        occ.set(cell.row + dr + ":" + (cell.step + dc), cell);
      }
    }
  }
  return { cells: out, occ, rowCount: rowIndexes.length };
}

const classes = (cell) => ((cell && cell.attrs.match(/class="([^"]*)"/)) || [])[1] || "";

/**
 * Does the renderer draw a vertical line at the boundary between step columns
 * b-1 and b, in ingredient row r? The label column is step -1. Step cells draw
 * their own left/right borders (is-run-left/right); the label draws a 1px rule
 * on its right (box-shadow inset). Gap cells draw no vertical border.
 */
export function hasVerticalLine(grid, r, b) {
  const left = grid.occ.get(r + ":" + (b - 1));
  const right = grid.occ.get(r + ":" + b);
  if (left && left === right) return false;
  if (b - 1 === -1) return true; // label's right rule
  const lc = classes(left);
  const rc = classes(right);
  if (/\bis-run-right\b|\bis-region-right\b/.test(lc)) return true;
  if (/\bis-run-left\b|\bis-region-left\b/.test(rc)) return true;
  return false;
}


/**
 * Ingredient row ids in rendered top-to-bottom order (prep/note/storage bands skipped).
 * @param {string} html
 * @returns {string[]}
 */
export function renderedIngredientRowIds(html) {
  return [...html.matchAll(/<tr\b[^>]*\bdata-row-id="([^"]*)"[^>]*>/g)]
    .filter((m) => !/\brt-row--prep\b/.test(m[0]))
    .map((m) => m[1]);
}

/**
 * Where each step's instruction cell sits: step column (0-based, label column
 * excluded), first ingredient row ordinal, rowspan, colspan and cell count.
 * @param {string} html
 * @param {string[]} columnIds
 * @returns {Map<string, { col: number, rowStart: number, span: number, colspan: number, count: number }>}
 */
export function stepPlacements(html, columnIds) {
  const grid = ingredientGrid(html);
  const out = new Map();
  for (const id of columnIds) {
    const hits = grid.cells.filter(
      (c) => c.attrs.includes('data-column-id="' + id + '"') && c.inner.includes("rt-step-instruction"),
    );
    out.set(id, {
      col: hits.length ? hits[0].step : -1,
      rowStart: hits.length ? hits[0].row : -1,
      span: hits.length ? hits[0].rowspan : 0,
      colspan: hits.length ? hits[0].colspan : 0,
      count: hits.length,
    });
  }
  return out;
}

/** Number of step columns the rendered ingredient grid uses (label column excluded). */
export function stepColumnCount(html) {
  const grid = ingredientGrid(html);
  let max = 0;
  for (const c of grid.cells) {
    if (c.step < 0) continue;
    max = Math.max(max, c.step + c.colspan);
  }
  return max;
}

