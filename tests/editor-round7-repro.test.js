// Failing repros for editor round 7, fix 1 of 2.
// Base: 8a86212 (v0.12.0).
// Every test here asserts behavior that is still wrong on 8a86212, so each one fails there.
// No API calls: fixtures only.
//
// Scope agreed for this round:
//  1. Declarative grid-wide border rule, recomputed from the current grid on every render:
//     - No left borders ever on ingredient-row td cells.
//     - Step cells (td.is-step-block) draw a top, right and bottom border, never a left border.
//     - Every other td in an ingredient row draws no left or right border. It draws a top border
//       only if the cell immediately to its right has a top border on that same row edge, and a
//       bottom border only if the cell immediately to its right has a bottom border on that same
//       row edge. A step cell's interior (rows it spans through) stops that propagation.
//       Ingredient label cells (th.rt-row-label) and full-length rows are not checked.
//     Checked on the saved recipe viewer and the editor for Pan dinner and Chicken Corn Chowder,
//     and in the editor after adding a step above Shred chicken, adding an ingredient row below
//     bacon, and shrinking Saute veggies' bottom edge.
//  2. Clicking straight from one changed inline text edit to another editable text must not log
//     the warning "addRange(): The given range isn't in document." (edit/edit.js beginTextEdit).
//
// Run headed on a display whose pointer does not move, for example DISPLAY=:77.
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

/** @type {import('playwright').BrowserContext | null} */
let context = null;
/** @type {import('playwright').Page | null} */
let page = null;
let extensionId = "";
let userData = "";
/** @type {string[]} */
let consoleLog = [];

/** @returns {import('playwright').Page} */
function p() {
  assert.ok(page);
  return page;
}

describe("editor round 7 repros", { timeout: 600000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r7-"));
    context = await chromium.launchPersistentContext(userData, {
      headless: false,
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--disable-extensions-except=" + root,
        "--load-extension=" + root,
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
    page.on("console", (msg) => consoleLog.push(msg.type() + ": " + msg.text()));
    page.on("pageerror", (err) => consoleLog.push("pageerror: " + err.message));
  });

  after(async () => {
    await context?.close();
    if (userData) await rm(userData, { recursive: true, force: true });
  });

  async function park() {
    await p().mouse.move(5, 1080);
    await p().waitForTimeout(150);
  }

  /** @param {string} id */
  async function openEditor(id) {
    const pg = p();
    await pg.setViewportSize({ width: 1800, height: 1100 });
    await pg.goto("chrome-extension://" + extensionId + "/edit/edit.html?id=" + encodeURIComponent(id), { waitUntil: "load" });
    await pg.locator("#done-edit").waitFor({ timeout: 10000 });
    await pg.locator("#editor tr[data-kind='ingredient']").first().waitFor({ timeout: 10000 });
    await park();
  }

  /** @param {string} id */
  async function openViewer(id) {
    const pg = p();
    await pg.setViewportSize({ width: 1800, height: 1100 });
    await pg.goto("chrome-extension://" + extensionId + "/dashboard/dashboard.html?id=" + encodeURIComponent(id), { waitUntil: "load" });
    await pg.locator("#detail-table-root tr[data-kind='ingredient']").first().waitFor({ timeout: 10000 });
    await park();
  }

  async function modelTable() {
    return p().locator("#editor-model").evaluate((node) => JSON.parse(node.textContent || "{}").table);
  }

  // ================================================================ 1. declarative border rule

  /**
   * Reads the rendered ingredient-row grid under rootSel, expands rowspan/colspan into a
   * (row, col) occupancy map of td cells, and checks every td against the declarative rule.
   * @param {string} rootSel
   */
  async function checkBorders(rootSel) {
    return p().evaluate((rootSel) => {
      /** @param {string} w @param {string} s */
      const drawn = (w, s) => parseFloat(w) > 0 && s !== "none" && s !== "hidden";
      const rows = [...document.querySelectorAll(rootSel + " tr[data-kind='ingredient']")];
      const rowIds = rows.map((r) => r.getAttribute("data-row-id") || "");
      const R = rows.length;
      /** @type {number[][]} */
      const occ = Array.from({ length: R }, () => []);
      /** @type {any[]} */
      const cells = [];
      /** @type {string[]} */
      const failures = [];
      for (let r = 0; r < R; r++) {
        let c = 0;
        for (const td of rows[r].querySelectorAll("td")) {
          while (occ[r][c] !== undefined) c++;
          const rs = Number(td.getAttribute("rowspan") || 1);
          const cs = Number(td.getAttribute("colspan") || 1);
          const st = getComputedStyle(td);
          const idx = cells.length;
          cells.push({
            idx,
            rStart: r,
            rEnd: Math.min(R - 1, r + rs - 1),
            cStart: c,
            cEnd: c + cs - 1,
            isStep: td.classList.contains("is-step-block"),
            columnId: td.getAttribute("data-column-id") || "",
            cls: String(td.className),
            text: (td.textContent || "").replace(/\s+/g, " ").trim().slice(0, 24),
            top: drawn(st.borderTopWidth, st.borderTopStyle),
            right: drawn(st.borderRightWidth, st.borderRightStyle),
            bottom: drawn(st.borderBottomWidth, st.borderBottomStyle),
            left: drawn(st.borderLeftWidth, st.borderLeftStyle),
            raw: "T" + st.borderTopWidth + "/" + st.borderTopStyle + " R" + st.borderRightWidth + "/" + st.borderRightStyle +
              " B" + st.borderBottomWidth + "/" + st.borderBottomStyle + " L" + st.borderLeftWidth + "/" + st.borderLeftStyle,
          });
          for (let rr = r; rr < r + rs && rr < R; rr++) {
            for (let cc = c; cc < c + cs; cc++) {
              if (occ[rr][cc] !== undefined) occ[rr][cc] = -999;
              else occ[rr][cc] = idx;
            }
          }
          c += cs;
        }
      }
      const C = occ.reduce((m, row) => Math.max(m, row.length), 0);
      for (let r = 0; r < R; r++) {
        for (let c = 0; c < C; c++) {
          const v = occ[r][c];
          if (v === undefined) failures.push("grid hole at (" + rowIds[r] + ", col " + c + "): no td covers it");
          else if (v === -999) failures.push("grid overlap at (" + rowIds[r] + ", col " + c + ")");
        }
      }
      if (R === 0 || C === 0) failures.push("no ingredient rows rendered under " + rootSel);
      if (failures.length) return { R, C, rowIds, cellCount: cells.length, failures, grid: [] };

      /** @param {number} r @param {number} c */
      const at = (r, c) => cells[occ[r][c]];
      /** @type {Map<string, boolean>} */
      const memoTop = new Map();
      /** @type {Map<string, boolean>} */
      const memoBottom = new Map();
      /** Expected top border on the top edge of row r in column c, computed right-to-left.
       * @param {number} r @param {number} c @returns {boolean} */
      const expectedTop = (r, c) => {
        const key = r + "," + c;
        const hit = memoTop.get(key);
        if (hit !== undefined) return hit;
        const cell = at(r, c);
        let v;
        if (cell.isStep) v = cell.rStart === r;
        else v = c + 1 < C ? expectedTop(r, c + 1) : false;
        memoTop.set(key, v);
        return v;
      };
      /** Expected bottom border on the bottom edge of row r in column c, computed right-to-left.
       * @param {number} r @param {number} c @returns {boolean} */
      const expectedBottom = (r, c) => {
        const key = r + "," + c;
        const hit = memoBottom.get(key);
        if (hit !== undefined) return hit;
        const cell = at(r, c);
        let v;
        if (cell.isStep) v = cell.rEnd === r;
        else v = c + 1 < C ? expectedBottom(r, c + 1) : false;
        memoBottom.set(key, v);
        return v;
      };
      /** @param {any} cell */
      const loc = (cell) =>
        (cell.isStep ? "step " : "gap ") + "r" + cell.rStart + "-" + cell.rEnd + " (" + rowIds[cell.rStart] +
        (cell.rEnd !== cell.rStart ? ".." + rowIds[cell.rEnd] : "") + ") c" + cell.cStart +
        (cell.cEnd !== cell.cStart ? "-" + cell.cEnd : "") + (cell.columnId ? " [" + cell.columnId + "]" : "") +
        (cell.text ? " " + JSON.stringify(cell.text) : "") + " {" + cell.raw + "}";
      /** @param {boolean} b */
      const yn = (b) => (b ? "drawn" : "not drawn");

      for (const cell of cells) {
        if (cell.left) failures.push(loc(cell) + ": has a left border; no left borders ever");
        if (cell.isStep) {
          if (!cell.top) failures.push(loc(cell) + ": step cell is missing its top border");
          if (!cell.right) failures.push(loc(cell) + ": step cell is missing its right border");
          if (!cell.bottom) failures.push(loc(cell) + ": step cell is missing its bottom border");
          continue;
        }
        if (cell.right) failures.push(loc(cell) + ": non-step cell has a right border; non-step cells draw no vertical borders");
        for (let c = cell.cStart; c <= cell.cEnd; c++) {
          const wantTop = expectedTop(cell.rStart, c);
          if (wantTop !== cell.top) {
            failures.push(loc(cell) + ": top border is " + yn(cell.top) + " at col " + c + ", but the rule expects it " + yn(wantTop) +
              " (from the cell to its right on row " + rowIds[cell.rStart] + ")");
          }
          const wantBottom = expectedBottom(cell.rEnd, c);
          if (wantBottom !== cell.bottom) {
            failures.push(loc(cell) + ": bottom border is " + yn(cell.bottom) + " at col " + c + ", but the rule expects it " + yn(wantBottom) +
              " (from the cell to its right on row " + rowIds[cell.rEnd] + ")");
          }
          for (let r = cell.rStart + 1; r <= cell.rEnd; r++) {
            if (expectedTop(r, c)) {
              failures.push(loc(cell) + ": merged gap cell swallows the required top line of row " + rowIds[r] + " at col " + c);
            }
            if (expectedBottom(r - 1, c)) {
              failures.push(loc(cell) + ": merged gap cell swallows the required bottom line of row " + rowIds[r - 1] + " at col " + c);
            }
          }
        }
      }
      const grid = rows.map((row, r) =>
        rowIds[r] + " | " + [...row.querySelectorAll("td")].map((td) => {
          const cell = cells.find((x) => x.cls === String(td.className) && td.contains(td) && (td.textContent || "").replace(/\s+/g, " ").trim().slice(0, 24) === x.text &&
            x.rStart <= r && x.rEnd >= r && !x.printed);
          if (cell) cell.printed = true;
          return cell ? (cell.isStep ? "STEP " : "gap ") + "c" + cell.cStart + (cell.cEnd !== cell.cStart ? "-" + cell.cEnd : "") +
            " r" + cell.rStart + "-" + cell.rEnd + " " + cell.raw + (cell.columnId ? " " + cell.columnId : "") : "(span)";
        }).join(" || "),
      );
      return { R, C, rowIds, cellCount: cells.length, failures, grid };
    }, rootSel);
  }

  /**
   * @param {string} label
   * @param {string} rootSel
   * @param {string[]} failures
   */
  async function audit(label, rootSel, failures) {
    const res = await checkBorders(rootSel);
    console.log("# " + label + ": " + res.R + " ingredient rows x " + res.C + " step columns, " + res.cellCount + " td cells, " + res.failures.length + " violation(s)");
    for (const line of res.grid) console.log("#   " + line);
    for (const f of res.failures) failures.push(label + ": " + f);
  }

  it("draws borders on the saved recipe viewer by the declarative rule (Pan dinner, Chicken Corn Chowder)", async () => {
    /** @type {string[]} */
    const failures = [];
    await openViewer(pan.id);
    await audit("viewer Pan dinner", "#detail-table-root", failures);
    await openViewer(chowder.id);
    await audit("viewer Chicken Corn Chowder", "#detail-table-root", failures);
    assert.deepEqual(failures, [], failures.length + " border rule violation(s):\n" + failures.join("\n"));
  });

  it("draws borders in the editor by the declarative rule (Pan dinner, Chicken Corn Chowder)", async () => {
    /** @type {string[]} */
    const failures = [];
    await openEditor(pan.id);
    await audit("editor Pan dinner", "#editor", failures);
    await openEditor(chowder.id);
    await audit("editor Chicken Corn Chowder", "#editor", failures);
    assert.deepEqual(failures, [], failures.length + " border rule violation(s):\n" + failures.join("\n"));
  });

  it("keeps borders on the declarative rule after adding a step above Shred chicken", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    await openEditor(chowder.id);
    const beforeCols = (await modelTable()).columns.length;
    const shredBox = await pg.locator("td.is-step-block[data-column-id='col_shred']").boundingBox();
    assert.ok(shredBox, "missing Shred chicken step");
    const spot = await pg.evaluate((shred) => {
      const rows = [...document.querySelectorAll("#editor tr[data-kind='ingredient']")];
      for (const g of document.querySelectorAll("#editor td.is-gap:not(.is-step-block)")) {
        const r = g.getBoundingClientRect();
        const cs = Number(g.getAttribute("colspan") || 1);
        const rs = Number(g.getAttribute("rowspan") || 1);
        const start = rows.indexOf(g.closest("tr"));
        for (let rr = 0; rr < rs; rr++) {
          const rowEl = rows[start + rr];
          if (!rowEl || rowEl.getAttribute("data-row-id") !== "ing_onion") continue;
          const rb = rowEl.getBoundingClientRect();
          for (let s = 0; s < cs; s++) {
            const x = r.left + ((s + 0.5) * r.width) / cs;
            if (x > shred.x && x < shred.x + shred.width) return { x, y: rb.top + rb.height / 2 };
          }
        }
      }
      return null;
    }, shredBox);
    assert.ok(spot, "could not find the gap on ing_onion in the Shred chicken column");
    await park();
    await pg.mouse.move(spot.x, spot.y);
    await pg.waitForTimeout(250);
    await pg.locator(".edit-gap-add").click();
    await pg.waitForTimeout(250);
    await pg.keyboard.type("New step");
    await pg.keyboard.press("Enter");
    await pg.waitForTimeout(350);
    await park();
    const afterCols = (await modelTable()).columns.length;
    console.log("# add step above Shred chicken: columns " + beforeCols + " -> " + afterCols);
    assert.equal(afterCols, beforeCols + 1, "adding a step above Shred chicken should add one column");
    await audit("editor Chicken Corn Chowder after adding a step above Shred chicken", "#editor", failures);
    assert.deepEqual(failures, [], failures.length + " border rule violation(s):\n" + failures.join("\n"));
  });

  it("keeps borders on the declarative rule after adding an ingredient row below bacon", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    await openEditor(chowder.id);
    const beforeRows = (await modelTable()).rows.filter((/** @type {{ kind: string }} */ r) => r.kind === "ingredient").length;
    const baconBox = await pg.locator("tr[data-row-id='ing_bacon'] th.rt-row-label").boundingBox();
    assert.ok(baconBox, "missing bacon row");
    await park();
    await pg.mouse.move(baconBox.x + 40, baconBox.y + baconBox.height - 2);
    await pg.waitForTimeout(200);
    await pg.locator(".edit-row-add").click();
    await pg.locator(".edit-menu").getByRole("button", { name: "Ingredient", exact: true }).click();
    await pg.locator(".rt-name:focus").waitFor();
    await pg.keyboard.type("test");
    await pg.keyboard.press("Enter");
    await pg.waitForTimeout(350);
    await park();
    const afterRows = (await modelTable()).rows.filter((/** @type {{ kind: string }} */ r) => r.kind === "ingredient").length;
    console.log("# add ingredient below bacon: ingredient rows " + beforeRows + " -> " + afterRows);
    assert.equal(afterRows, beforeRows + 1, "adding an ingredient below bacon should add one ingredient row");
    await audit("editor Chicken Corn Chowder after adding an ingredient row below bacon", "#editor", failures);
    assert.deepEqual(failures, [], failures.length + " border rule violation(s):\n" + failures.join("\n"));
  });

  it("keeps borders on the declarative rule after shrinking Saute veggies' bottom edge", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    await openEditor(chowder.id);
    const linked = async () => (await modelTable()).columns.find((/** @type {{ id: string }} */ c) => c.id === "col_saute").ingredientRowIds || [];
    const before = await linked();
    await pg.locator("td.is-step-block[data-column-id='col_saute']").first().hover();
    await pg.waitForTimeout(200);
    const hb = await pg.locator(".edit-edge[data-edge='bottom']").boundingBox();
    assert.ok(hb, "missing bottom edge handle on Saute veggies");
    const target = await pg.locator("#editor tr[data-row-id='ing_carrots']").boundingBox();
    assert.ok(target, "missing carrots row");
    await pg.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await pg.mouse.down();
    await pg.mouse.move(hb.x + hb.width / 2, target.y + target.height / 2, { steps: 10 });
    await pg.waitForTimeout(200);
    await pg.mouse.up();
    await pg.waitForTimeout(350);
    await park();
    const after = await linked();
    console.log("# shrink Saute veggies bottom edge to carrots: [" + before.join(",") + "] -> [" + after.join(",") + "]");
    assert.ok(after.length < before.length, "shrinking Saute veggies' bottom edge to carrots should unlink rows");
    await audit("editor Chicken Corn Chowder after shrinking Saute veggies' bottom edge to carrots", "#editor", failures);
    assert.deepEqual(failures, [], failures.length + " border rule violation(s):\n" + failures.join("\n"));
  });

  // ================================================================ 2. addRange warning

  it("logs no addRange warning when clicking straight from a changed inline edit to another editable text", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [firstSel, secondSel, secondName] of [
      ["#editor tr[data-row-id='oil'] .rt-name", "#editor tr[data-row-id='onion'] .rt-name", "onion name"],
      ["#editor tr[data-row-id='oil'] .rt-name", "#editor td[data-column-id='s3'] .rt-step-instruction", "Cook garlic instruction"],
    ]) {
      await openEditor(pan.id);
      consoleLog = [];
      await pg.locator(firstSel).click();
      await pg.waitForTimeout(200);
      const started = await pg.evaluate(() => document.activeElement?.classList.contains("rt-name") && document.activeElement?.getAttribute("contenteditable") === "true");
      assert.ok(started, "clicking the oil name should start its inline edit");
      await pg.keyboard.type("x");
      await pg.waitForTimeout(100);
      await pg.locator(secondSel).click();
      await pg.waitForTimeout(500);
      const state = await pg.evaluate((sel) => {
        const node = document.querySelector(sel);
        const editing = [...document.querySelectorAll("#editor [contenteditable='true']")].map((e) => e.className + ":" + (e.textContent || "").trim());
        return {
          secondEditing: !!node && node.getAttribute("contenteditable") === "true",
          editing,
          oil: (document.querySelector("#editor tr[data-row-id='oil'] .rt-name")?.textContent || "").trim(),
        };
      }, secondSel);
      const warnings = consoleLog.filter((line) => /addRange|isn't in document/i.test(line));
      console.log(
        "# oil -> " + secondName + ": oil name now " + JSON.stringify(state.oil) + ", second node editing " + state.secondEditing +
          ", editing nodes " + JSON.stringify(state.editing) + ", console " + JSON.stringify(consoleLog),
      );
      assert.equal(state.oil, "x", "typing x into the oil name should commit on blur");
      if (warnings.length) {
        failures.push("clicking from the changed oil name straight to the " + secondName + " logged " + JSON.stringify(warnings) +
          "; it should log no addRange warning" + (state.secondEditing ? "" : " (and the " + secondName + " did not enter inline edit)"));
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });
});
