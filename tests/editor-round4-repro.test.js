// Failing repros for editor round 4 (2026-12-19).
// These assert the wanted behavior and fail on 083f1bd (editor round 3 + row x fix).
// No API calls: fixtures only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pan = JSON.parse(readFileSync(new URL("./fixtures/edit-v12/pan-dinner.json", import.meta.url), "utf8"));
const chowder = {
  ...JSON.parse(readFileSync(new URL("./fixtures/gemini-chicken-corn-chowder-saved.json", import.meta.url), "utf8")),
  id: "chowder-saved",
  savedAt: 1710000000001,
};
const panStepIds = ["s1", "s2", "s3", "s4", "s5"];
const TYPED = "Rest the dough";

/** @type {import('playwright').BrowserContext | null} */
let context = null;
/** @type {import('playwright').Page | null} */
let page = null;
let extensionId = "";
let userData = "";

/** @returns {import('playwright').Page} */
function p() {
  assert.ok(page);
  return page;
}

describe("editor round 4 repros", { timeout: 600000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r4-"));
    context = await chromium.launchPersistentContext(userData, {
      headless: false,
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        `--disable-extensions-except=${root}`,
        `--load-extension=${root}`,
        "--disable-features=DisableLoadExtensionCommandLineSwitch",
        "--no-sandbox",
        "--disable-dev-shm-usage",
      ],
    });
    let worker = context.serviceWorkers()[0];
    if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 15000 });
    extensionId = new URL(worker.url()).host;
    await worker.evaluate(async (recipes) => {
      await chrome.storage.local.set({ rtSavedRecipes: recipes });
    }, [pan, chowder]);
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.setViewportSize({ width: 1800, height: 1100 });
  });

  after(async () => {
    await context?.close();
    if (userData) await rm(userData, { recursive: true, force: true });
  });

  /** @param {string} id */
  async function open(id) {
    const pg = p();
    await pg.goto(`chrome-extension://${extensionId}/edit/edit.html?id=${encodeURIComponent(id)}`, {
      waitUntil: "load",
    });
    await pg.locator("#done-edit").waitFor({ timeout: 10000 });
    await pg.mouse.move(5, 1080);
  }

  async function modelTable() {
    return p().locator("#editor-model").evaluate((node) => JSON.parse(node.textContent || "{}").table);
  }

  // ---------------------------------------------------------------- borders

  /**
   * Every horizontal line painted at the bottom of ingredient row `rowId`, with the
   * x-range it covers. A line is a visible bottom border on the cell that ends on that
   * row, or a visible top border on the cell that starts on the row below.
   * Works whether a gap is one colspan cell or split per column.
   */
  async function linesBelowRow(rowId) {
    return p().evaluate((id) => {
      const rows = [...document.querySelectorAll("#editor tr[data-kind='ingredient']")];
      const index = rows.findIndex((r) => r.getAttribute("data-row-id") === id);
      if (index < 0) throw new Error("row not found: " + id);
      const visible = (w, s) => parseFloat(w) > 0 && s !== "none" && s !== "hidden";
      /** @type {{ left: number, right: number, cls: string }[]} */
      const lines = [];
      for (const cell of document.querySelectorAll("#editor td.rt-cell")) {
        const tr = cell.closest("tr");
        const start = rows.indexOf(/** @type {HTMLTableRowElement} */ (tr));
        if (start < 0) continue;
        const span = Number(cell.getAttribute("rowspan") || 1);
        const end = start + span - 1;
        const s = getComputedStyle(cell);
        const r = cell.getBoundingClientRect();
        if (end === index && visible(s.borderBottomWidth, s.borderBottomStyle)) {
          lines.push({ left: r.left, right: r.right, cls: cell.className });
        }
        if (start === index + 1 && visible(s.borderTopWidth, s.borderTopStyle)) {
          lines.push({ left: r.left, right: r.right, cls: cell.className });
        }
      }
      return lines;
    }, rowId);
  }

  /** @param {string} selector */
  async function boxOf(selector) {
    const box = await p().locator(selector).first().boundingBox();
    assert.ok(box, "missing " + selector);
    return box;
  }

  /**
   * @param {{ left: number, right: number }[]} lines
   * @param {{ x: number, width: number }} column
   */
  function lineCrossesColumn(lines, column) {
    const mid = column.x + column.width / 2;
    return lines.some((l) => l.left + 1 < mid && mid < l.right - 1);
  }

  const fmtLines = (lines) =>
    lines.map((l) => `${Math.round(l.left)}-${Math.round(l.right)} [${l.cls}]`).join("; ") || "none";

  // Reported issue: "a loose border above the toast step". On 083f1bd that line is the bottom
  // border of the oil-row gap (rowspan 2, colspan 2 over the Cook garlic and Toast columns)
  // at the bottom of the onion row. The line directly above Toast (bottom of the garlic row)
  // is Toast's top edge and must stay.
  it("draws no loose bottom border on the gap over the Toast column, at the bottom of the onion row", async () => {
    await open(pan.id);
    const toast = await boxOf("td.is-step-block[data-column-id='s4']");
    const garlicCol = await boxOf("td.is-step-block[data-column-id='s3']");
    const onionCol = await boxOf("td.is-step-block[data-column-id='s2']");
    // The onion row is one row above the garlic row; the garlic row is one row above Toast.
    const lines = await linesBelowRow("onion");
    assert.equal(
      lineCrossesColumn(lines, toast),
      false,
      `the gap over the Toast column should draw no bottom border at the bottom of the onion row. Lines there: ${fmtLines(lines)}`,
    );
    // Borders that touch a step stay: top of Cook garlic, bottom of Cook onion.
    assert.equal(lineCrossesColumn(lines, garlicCol), true, `top border of Cook garlic should stay. Lines: ${fmtLines(lines)}`);
    assert.equal(lineCrossesColumn(lines, onionCol), true, `bottom border of Cook onion should stay. Lines: ${fmtLines(lines)}`);
    const aboveToast = await linesBelowRow("garlic");
    assert.equal(lineCrossesColumn(aboveToast, toast), true, `top border of Toast should stay. Lines: ${fmtLines(aboveToast)}`);
  });

  /**
   * Add an unused ingredient row at the given edge of a row, through the row + menu.
   * @param {string} anchorRow
   * @param {"top" | "bottom"} edge
   * @param {string} name
   */
  async function addIngredientRow(anchorRow, edge, name) {
    const pg = p();
    const box = await boxOf(`tr[data-row-id='${anchorRow}'] th.rt-row-label`);
    await pg.mouse.move(5, 1080);
    await pg.mouse.move(box.x + 40, edge === "top" ? box.y + 2 : box.y + box.height - 2);
    await pg.locator(".edit-row-add").click();
    await pg.locator(".edit-menu").getByRole("button", { name: "Ingredient", exact: true }).click();
    await pg.locator(".rt-name:focus").waitFor();
    await pg.keyboard.type(name);
    await pg.keyboard.press("Enter");
    await pg.waitForTimeout(300);
  }

  /** @param {string} label */
  async function rowIdByLabel(label) {
    const table = await modelTable();
    const row = table.rows.find((r) => r.kind === "ingredient" && String(r.label).trim() === label);
    assert.ok(row, "no ingredient row labelled " + label);
    return row.id;
  }

  it("draws no loose bottom border across empty space after adding bacon and onion to Chicken Corn Chowder", async () => {
    await open(chowder.id);
    await addIngredientRow("ing_bacon", "bottom", "bacon");
    await addIngredientRow("ing_onion", "top", "onion");
    const addedOnion = await rowIdByLabel("onion");
    const baconCol = await boxOf("td.is-step-block[data-column-id='col_bacon']");
    const lines = await linesBelowRow(addedOnion);
    // The added "onion" row is linked to Saute, so Saute starts on that row.
    // Flour and the later steps still start on onion, diced, so their tops stay
    // below the added onion row. Crisp bacon now ends on the added bacon row.
    for (const id of ["col_flour", "col_simmer", "col_puree", "col_combine"]) {
      const col = await boxOf(`td.is-step-block[data-column-id='${id}']`);
      assert.equal(lineCrossesColumn(lines, col), true, `top border of ${id} should stay. Lines: ${fmtLines(lines)}`);
    }
    const sauteCol = await boxOf("td.is-step-block[data-column-id='col_saute']");
    assert.equal(lineCrossesColumn(lines, sauteCol), false, `Saute continues through onion, diced, so it has no bottom on the added onion row. Lines: ${fmtLines(lines)}`);
    const addedBacon = await rowIdByLabel("bacon");
    const underAddedBacon = await linesBelowRow(addedBacon);
    assert.equal(lineCrossesColumn(underAddedBacon, baconCol), true, "bottom border of Crisp bacon should stay under the added bacon row");
    assert.equal(lineCrossesColumn(underAddedBacon, sauteCol), true, "top border of Saute should stay above the added onion row");
  });

  // ------------------------------------------------------- new step in a cell

  /**
   * Every gap slice a user can hover: one entry per gap cell, column slice and row it spans.
   * @returns {Promise<{ key: string, rowId: string, slice: number, x: number, y: number }[]>}
   */
  async function gapSpots() {
    return p().evaluate(() => {
      const out = [];
      const gaps = [...document.querySelectorAll("#editor td.is-gap:not(.is-step-block)")];
      gaps.forEach((g, gi) => {
        const r = g.getBoundingClientRect();
        const cs = Number(g.getAttribute("colspan") || 1);
        const rs = Number(g.getAttribute("rowspan") || 1);
        const rowId = g.closest("tr")?.getAttribute("data-row-id") || "";
        for (let rr = 0; rr < rs; rr++) {
          for (let s = 0; s < cs; s++) {
            out.push({
              key: `${rowId} gap#${gi} slice ${s} row+${rr}`,
              rowId,
              slice: s,
              x: r.left + ((s + 0.5) * r.width) / cs,
              y: r.top + ((rr + 0.5) * r.height) / rs,
            });
          }
        }
      });
      return out;
    });
  }

  /**
   * Add a step from a gap spot and type its instruction.
   * @param {string} recipeId
   * @param {number} spotIndex
   */
  async function addStepAtSpot(recipeId, spotIndex) {
    const pg = p();
    await open(recipeId);
    const spot = (await gapSpots())[spotIndex];
    assert.ok(spot, "gap spot " + spotIndex);
    const before = (await modelTable()).columns.map((c) => c.id);
    await pg.mouse.move(5, 1080);
    await pg.mouse.move(spot.x, spot.y);
    const plus = pg.locator(".edit-gap-add");
    await plus.waitFor({ state: "visible", timeout: 2000 });
    await plus.click();
    await pg.locator(".rt-step-instruction:focus").waitFor({ state: "visible", timeout: 2000 });
    const created = (await modelTable()).columns.find((c) => !before.includes(c.id));
    assert.ok(created, `${spot.key}: a new step should be added`);
    await pg.keyboard.type(TYPED, { delay: 10 });
    return { spot, createdId: created.id };
  }

  /** @param {string} columnId */
  async function shownInstruction(columnId) {
    const node = p().locator(`td.is-step-block[data-column-id='${columnId}'] .rt-step-instruction`).first();
    if (!(await node.count())) return "(step missing)";
    return (await node.innerText()).trim();
  }

  /**
   * @param {string} recipeId
   * @param {string} name
   */
  async function everyGapSpotKeepsInstruction(recipeId, name) {
    const pg = p();
    await open(recipeId);
    const count = (await gapSpots()).length;
    assert.ok(count > 0, `${name}: expected gap spots`);
    /** @type {string[]} */
    const failures = [];
    let checked = 0;
    for (let i = 0; i < count; i++) {
      for (const exit of ["Enter", "outside click"]) {
        const { spot, createdId } = await addStepAtSpot(recipeId, i);
        if (exit === "Enter") await pg.keyboard.press("Enter");
        else await pg.mouse.click(5, 1080);
        await pg.waitForTimeout(250);
        const col = (await modelTable()).columns.find((c) => c.id === createdId);
        const shown = await shownInstruction(createdId);
        checked++;
        if (!col || col.label !== TYPED || shown !== TYPED) {
          failures.push(
            `${spot.key}, exit ${exit}: label=${JSON.stringify(col ? col.label : null)} shown=${JSON.stringify(shown)}`,
          );
        }
      }
    }
    assert.deepEqual(
      failures,
      [],
      `${name}: ${failures.length} of ${checked} new-step edits lost the typed instruction:\n` + failures.join("\n"),
    );
  }

  it("keeps the typed instruction for a step added in Pan dinner's garlic-row gap slice 1", async () => {
    const pg = p();
    for (const exit of ["Enter", "outside click"]) {
      await open(pan.id);
      const spots = await gapSpots();
      const index = spots.findIndex((s) => s.rowId === "garlic" && s.slice === 1);
      assert.ok(index >= 0, "garlic-row gap slice 1");
      const { createdId } = await addStepAtSpot(pan.id, index);
      if (exit === "Enter") await pg.keyboard.press("Enter");
      else await pg.mouse.click(5, 1080);
      await pg.waitForTimeout(250);
      const col = (await modelTable()).columns.find((c) => c.id === createdId);
      assert.equal(col?.label, TYPED, `garlic slice 1, exit ${exit}: the new step should keep the typed instruction`);
      assert.equal(
        await shownInstruction(createdId),
        TYPED,
        `garlic slice 1, exit ${exit}: the new step should show the typed instruction, not ${createdId}`,
      );
    }
  });

  it("keeps other information added to a step added in Pan dinner's garlic-row gap slice 1", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [item, typed, field] of [
      ["Tool", "whisk", "tools"],
      ["Time", "5 min", "times"],
      ["Note", "gently", "notes"],
    ]) {
      await open(pan.id);
      const index = (await gapSpots()).findIndex((s) => s.rowId === "garlic" && s.slice === 1);
      const { createdId } = await addStepAtSpot(pan.id, index);
      await pg.keyboard.press("Enter");
      await pg.waitForTimeout(250);
      await pg.mouse.move(5, 1080);
      await pg.locator(`td.is-step-block[data-column-id='${createdId}']`).first().hover();
      await pg.waitForTimeout(150);
      await pg.locator(`.edit-step-add[data-column-id='${createdId}']`).evaluate((b) => /** @type {HTMLElement} */ (b).click());
      await pg.locator(".edit-menu").getByRole("button", { name: item, exact: true }).click();
      await pg.waitForTimeout(150);
      await pg.keyboard.press("Control+A");
      await pg.keyboard.type(typed, { delay: 10 });
      await pg.keyboard.press("Enter");
      await pg.waitForTimeout(250);
      const col = (await modelTable()).columns.find((c) => c.id === createdId);
      const values = (col?.[field] || []).map((v) => (typeof v === "string" ? v : v.name));
      if (!values.includes(typed)) {
        failures.push(`${item}: typed ${JSON.stringify(typed)}, kept ${JSON.stringify(values)}`);
      }
    }
    assert.deepEqual(failures, [], "information added to the new step should be kept:\n" + failures.join("\n"));
  });

  it("keeps the typed instruction for a step added in every Pan dinner gap spot", async () => {
    await everyGapSpotKeepsInstruction(pan.id, "Pan dinner");
  });

  it("keeps the typed instruction for a step added in every Chicken Corn Chowder gap spot", async () => {
    await everyGapSpotKeepsInstruction(chowder.id, "Chicken Corn Chowder");
  });

  // ------------------------------------------------------ row drag temp row

  async function domRows() {
    return p().evaluate(() =>
      [...document.querySelectorAll("#editor tbody tr")].map((tr) =>
        tr.classList.contains("edit-row-slot") ? "SLOT" : tr.getAttribute("data-row-id") || "",
      ),
    );
  }

  it("puts the temporary row between the rows where a row dragged downward will land", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [from, to] of [
      ["oil", "bread"],
      ["onion", "bread"],
    ]) {
      await open(pan.id);
      const a = await boxOf(`tr[data-row-id='${from}'] .rt-name`);
      const t = await boxOf(`tr[data-row-id='${to}'] th.rt-row-label`);
      await pg.mouse.move(a.x + 10, a.y + a.height / 2);
      await pg.mouse.down();
      await pg.mouse.move(a.x + 20, a.y + a.height / 2 + 10, { steps: 3 });
      await pg.mouse.move(t.x + 60, t.y + t.height / 2, { steps: 8 });
      await pg.waitForTimeout(200);
      const during = await domRows();
      await pg.mouse.up();
      await pg.waitForTimeout(300);
      const landed = (await modelTable()).rows.filter((r) => r.kind === "ingredient").map((r) => r.id);
      const at = landed.indexOf(from);
      const prev = landed[at - 1];
      const next = landed[at + 1];
      // Where the slot should be: right after `prev`, or right before `next`, skipping the dragged row.
      const rest = during.filter((id) => id !== from && id !== "SLOT");
      const slotAt = during.indexOf("SLOT");
      const before = during.slice(0, slotAt).filter((id) => id !== from && id !== "SLOT").length;
      const expected = prev ? rest.indexOf(prev) + 1 : 0;
      const desc = `${from} dragged over ${to}: during drag [${during.join(" ")}], after drop [${landed.join(" ")}]`;
      if (slotAt < 0) failures.push(`${desc}: no temporary row`);
      else if (before !== expected || (next && rest[expected] !== next)) {
        failures.push(
          `${desc}: temporary row should sit between ${prev || "start"} and ${next || "end"}`,
        );
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ------------------------------------------------------------------ pills

  /**
   * @param {string} col
   * @param {string} item
   */
  async function addStepItem(col, item) {
    const pg = p();
    await pg.mouse.move(5, 1080);
    await pg.locator(`td.is-step-block[data-column-id='${col}']`).first().hover();
    await pg.waitForTimeout(150);
    await pg.locator(`.edit-step-add[data-column-id='${col}']`).evaluate((b) => /** @type {HTMLElement} */ (b).click());
    await pg.locator(".edit-menu").getByRole("button", { name: item, exact: true }).click();
    await pg.waitForTimeout(150);
    await pg.keyboard.press("Enter");
    await pg.waitForTimeout(200);
  }

  it("shows an x inside tool, time, temperature and note elements on hover, and clicking it removes them", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [item, sel, field] of [
      ["Tool", ".rt-tool-pill", "tools"],
      ["Time", "[data-fact='times']", "times"],
      ["Temperature", "[data-fact='temperatures']", "temperatures"],
      ["Note", "[data-fact='notes']", "notes"],
    ]) {
      await open(pan.id);
      // Toast (s4) has a Skillet tool; add the item there.
      const before = ((await modelTable()).columns.find((c) => c.id === "s4")[field] || []).length;
      await addStepItem("s4", item);
      const pills = pg.locator(`td.is-step-block[data-column-id='s4'] ${sel}`);
      assert.equal(await pills.count(), before + 1, `${item}: setup should add one ${item}`);
      const pill = pills.nth(before);
      await pg.mouse.move(5, 1080);
      await pill.hover();
      await pg.waitForTimeout(200);
      const pillBox = await pill.boundingBox();
      assert.ok(pillBox);
      const buttons = pg.locator("button.rt-chip-remove");
      /** @type {{ x: number, y: number, width: number, height: number } | null} */
      let insideBtn = null;
      /** @type {string[]} */
      const seen = [];
      for (let i = 0; i < (await buttons.count()); i++) {
        const b = buttons.nth(i);
        if (!(await b.isVisible())) continue;
        const bb = await b.boundingBox();
        if (!bb) continue;
        seen.push(`${Math.round(bb.x)}-${Math.round(bb.x + bb.width)}`);
        const cx = bb.x + bb.width / 2;
        const cy = bb.y + bb.height / 2;
        if (cx >= pillBox.x && cx <= pillBox.x + pillBox.width && cy >= pillBox.y && cy <= pillBox.y + pillBox.height) {
          insideBtn = bb;
        }
      }
      const pillRange = `${Math.round(pillBox.x)}-${Math.round(pillBox.x + pillBox.width)}`;
      if (!insideBtn) {
        failures.push(`${item}: no visible x inside the element (element x ${pillRange}, visible x buttons at ${seen.join(", ") || "none"})`);
        continue;
      }
      await pg.mouse.click(insideBtn.x + insideBtn.width / 2, insideBtn.y + insideBtn.height / 2);
      await pg.waitForTimeout(250);
      const after = ((await modelTable()).columns.find((c) => c.id === "s4")[field] || []).length;
      if (after !== before) failures.push(`${item}: clicking the inside x should remove it (${before} before add, ${after} after click)`);
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // -------------------------------------------------------------- edge drag

  it("adds every row crossed by one drag of a step's bottom edge, with the highlight extending left from that step's column but not past its right edge", async () => {
    const pg = p();
    await open(pan.id);
    await pg.locator("td.is-step-block[data-column-id='s1']").first().hover();
    await pg.waitForTimeout(200);
    const step = await boxOf("td.is-step-block[data-column-id='s1']");
    const hb = await boxOf(".edit-edge[data-edge='bottom']");
    await pg.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await pg.mouse.down();
    const garlic = await boxOf("tr[data-row-id='garlic'] th.rt-row-label");
    await pg.mouse.move(hb.x + hb.width / 2, garlic.y + garlic.height / 2, { steps: 10 });
    await pg.waitForTimeout(200);
    const highlights = await pg.evaluate(() =>
      [...document.querySelectorAll(".is-drop-target, .is-step-preview")].map((n) => {
        const r = n.getBoundingClientRect();
        return { tag: n.tagName, cls: n.className, left: r.left, right: r.right };
      }),
    );
    await pg.mouse.up();
    await pg.waitForTimeout(300);
    const s1 = (await modelTable()).columns.find((c) => c.id === "s1");
    const problems = [];
    for (const row of ["onion", "garlic"]) {
      if (!(s1.ingredientRowIds || []).includes(row)) {
        problems.push(`dragging Warm oil's bottom edge down across onion and garlic should add ${row}; s1 has ${JSON.stringify(s1.ingredientRowIds)}`);
      }
    }
    // Round 5: the edge-drag highlight extends left from the step's column to the ingredient
    // cell or the next step to the left, whichever is farther right. It still must not pass the
    // step's right edge. Ingredient label cells are highlighted too and are excepted.
    const labelLeft = await pg.evaluate(() => {
      const el = document.querySelector("#editor th.rt-row-label");
      return el ? el.getBoundingClientRect().left : 0;
    });
    for (const h of highlights) {
      const inLabel = h.right <= step.x + 1;
      const reachesLeftOnly = h.left >= labelLeft - 1 && h.right <= step.x + step.width + 1;
      if (!inLabel && !reachesLeftOnly) {
        problems.push(
          `highlight ${h.tag} [${h.cls}] spans x ${Math.round(h.left)}-${Math.round(h.right)}, outside the allowed range from the ingredient cell at x ${Math.round(labelLeft)} to the step's right edge at x ${Math.round(step.x + step.width)} (ingredient label cells excepted)`,
        );
      }
    }
    assert.deepEqual(problems, [], problems.join("\n"));
  });

  it("shows a vertical resize cursor on a step's top and bottom edge handles", async () => {
    const pg = p();
    await open(pan.id);
    await pg.locator("td.is-step-block[data-column-id='s1']").first().hover();
    await pg.waitForTimeout(200);
    for (const edge of ["top", "bottom"]) {
      const hb = await boxOf(`.edit-edge[data-edge='${edge}']`);
      const cursor = await pg.evaluate(
        ([x, y]) => {
          const el = document.elementFromPoint(x, y);
          return el ? `${el.className}: ${getComputedStyle(el).cursor}` : "none";
        },
        [hb.x + hb.width / 2, hb.y + hb.height / 2],
      );
      assert.match(cursor, /: (ns-resize|row-resize)$/, `${edge} edge cursor should be vertical resize, got ${cursor}`);
    }
  });
});
