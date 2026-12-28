// Failing repros for editor round 6, fix 1 of 2 (plus the 4 lib/edit/ops.js edge cases).
// Base: 4dc95f6 (v0.12.0).
// Every test here asserts behavior that is still wrong on 4dc95f6, so each one fails there.
// No API calls: fixtures only.
//
// Scope agreed for this round:
//  1. The saved recipe viewer (dashboard, shared/shell.css only) hides the x button inside partial
//     amount pills; the editor still shows it on hover.
//  2. The editor ingredient row x has a clear gap (at least 6px) before the ingredient name and total,
//     and stays inside the row label cell.
//  3. The I-beam cursor appears only directly over visible text; empty space to the right of short
//     text in the same cell keeps the grab cursor.
//  4. Dragging a step's edge inward across 2 rows highlights every ingredient row being removed and
//     unlinks all of them on drop.
//  5. lib/edit/ops.js handles absent placeholder cells ({ columnId, display: "", amount: null }):
//     mergeSteps leaves no cell for a deleted column, and dragIngredientToStep, copyStepIngredients
//     and mergeIngredientRows never leave two cells with the same columnId in one row.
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

import { copyStepIngredients, dragIngredientToStep, mergeIngredientRows, mergeSteps } from "../lib/edit/ops.js";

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

/** @returns {import('playwright').Page} */
function p() {
  assert.ok(page);
  return page;
}

const r1 = (/** @type {number} */ n) => Math.round(n * 10) / 10;

describe("editor round 6 repros", { timeout: 600000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r6-"));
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
  });

  after(async () => {
    await context?.close();
    if (userData) await rm(userData, { recursive: true, force: true });
  });

  /** @param {string} id */
  async function open(id) {
    const pg = p();
    await pg.setViewportSize({ width: 1800, height: 1100 });
    await pg.goto("chrome-extension://" + extensionId + "/edit/edit.html?id=" + encodeURIComponent(id), {
      waitUntil: "load",
    });
    await pg.locator("#done-edit").waitFor({ timeout: 10000 });
    await pg.mouse.move(5, 1080);
    await pg.waitForTimeout(150);
  }

  async function modelTable() {
    return p().locator("#editor-model").evaluate((node) => JSON.parse(node.textContent || "{}").table);
  }

  /** @param {string} selector */
  async function boxOf(selector) {
    const box = await p().locator(selector).first().boundingBox();
    assert.ok(box, "missing " + selector);
    return box;
  }

  // ================================================================ 1. saved recipe viewer partial pills

  it("hides the x button inside partial amount pills on the saved recipe viewer", async () => {
    const pg = p();
    await pg.goto("chrome-extension://" + extensionId + "/dashboard/dashboard.html?id=" + encodeURIComponent(chowder.id), {
      waitUntil: "load",
    });
    await pg.locator("#detail-table-root .rt-recipe-table").waitFor({ timeout: 10000 });
    await pg.mouse.move(5, 1080);
    await pg.waitForTimeout(300);
    const m = await pg.evaluate(() => {
      const sheets = [...document.styleSheets].map((s) => (s.href || "").split("/").slice(-2).join("/"));
      const pills = [...document.querySelectorAll("#detail-table-root .rt-amount")].map((a) => {
        const btn = a.querySelector("button.rt-chip-remove");
        const r = btn ? btn.getBoundingClientRect() : null;
        return {
          text: (a.textContent || "").trim(),
          hasButton: !!btn,
          display: btn ? getComputedStyle(btn).display : "",
          visibility: btn ? getComputedStyle(btn).visibility : "",
          w: r ? r.width : 0,
          h: r ? r.height : 0,
        };
      });
      return { sheets, pills };
    });
    console.log("# viewer stylesheets " + JSON.stringify(m.sheets) + "; partial pills " + JSON.stringify(m.pills));
    assert.ok(m.sheets.includes("shared/shell.css"), "the dashboard viewer should load shared/shell.css");
    assert.ok(!m.sheets.some((s) => s.includes("edit.css")), "the dashboard viewer should not load edit/edit.css");
    assert.ok(m.pills.length >= 2, "Chicken Corn Chowder should show its partial corn pills (1/2 cup corn, 1 cup corn)");
    /** @type {string[]} */
    const failures = [];
    for (const pill of m.pills) {
      if (!pill.hasButton) continue;
      if (pill.display !== "none" || pill.w > 0 || pill.h > 0) {
        failures.push(
          "saved recipe viewer: the x button inside the partial pill " + JSON.stringify(pill.text) + " is visible (display " + pill.display + ", " + r1(pill.w) + "x" + r1(pill.h) + "px); it should be hidden",
        );
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 2. ingredient row x spacing

  it("keeps a clear gap between the ingredient row x and the ingredient name and total", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, recipeName, rowIds] of [
      [chowder.id, "Chicken Corn Chowder", ["ing_bacon", "ing_salt", "ing_corn"]],
      [pan.id, "Pan dinner", ["oil", "onion"]],
    ]) {
      await open(recipeId);
      for (const rowId of rowIds) {
        const th = await boxOf("tr[data-row-id='" + rowId + "'] th.rt-row-label");
        await pg.mouse.move(5, 1080);
        await pg.mouse.move(th.x + th.width / 2, th.y + th.height / 2);
        await pg.waitForTimeout(300);
        const m = await pg.evaluate((id) => {
          /** @param {Element | null} e */
          const R = (e) => {
            if (!e) return null;
            const r = e.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
          };
          const row = document.querySelector("#editor tr[data-row-id='" + id + "']");
          if (!row) return null;
          return {
            x: R(document.querySelector("button.edit-x[data-row-id='" + id + "']")),
            th: R(row.querySelector("th.rt-row-label")),
            name: R(row.querySelector(".rt-name")),
            total: R(row.querySelector(".rt-total")),
            nameText: (row.querySelector(".rt-name")?.textContent || "").trim(),
          };
        }, rowId);
        assert.ok(m && m.th && m.name, "missing row label for " + rowId);
        if (!m.x) {
          failures.push(recipeName + " " + rowId + ": hovering the row did not show its x button");
          continue;
        }
        const nameGap = m.name.left - m.x.right;
        const totalGap = m.total ? m.total.left - m.x.right : null;
        console.log(
          "# " + recipeName + " " + rowId + " (" + m.nameText + "): x x" + r1(m.x.left) + "-" + r1(m.x.right) + " y" + r1(m.x.top) + "-" + r1(m.x.bottom) +
            ", th x" + r1(m.th.left) + "-" + r1(m.th.right) + " y" + r1(m.th.top) + "-" + r1(m.th.bottom) +
            ", name left " + r1(m.name.left) + ", gap to name " + r1(nameGap) + "px" + (totalGap === null ? "" : ", gap to total " + r1(totalGap) + "px"),
        );
        const where = recipeName + " " + rowId + " (" + m.nameText + ")";
        if (m.x.left < m.th.left - 0.5 || m.x.right > m.th.right + 0.5 || m.x.top < m.th.top - 0.5 || m.x.bottom > m.th.bottom + 0.5) {
          failures.push(where + ": the row x is not contained inside the row label cell on both axes");
        }
        if (nameGap < 6) {
          failures.push(where + ": the gap between the row x and the ingredient name is " + r1(nameGap) + "px (nameRect.left - xRect.right); it should be at least 6px");
        }
        if (totalGap !== null && totalGap < 6) {
          failures.push(where + ": the gap between the row x and the ingredient total is " + r1(totalGap) + "px (totalRect.left - xRect.right); it should be at least 6px");
        }
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 3. I-beam only over visible text

  it("shows the I-beam cursor only directly over visible text, and the grab cursor on empty space beside short text", async () => {
    const pg = p();
    await open(pan.id);
    // Pan dinner has no time, temperature or note fact; add a time so .rt-step-fact is on the page.
    await pg.locator("td.is-step-block[data-column-id='s4']").first().hover();
    await pg.waitForTimeout(150);
    await pg.locator(".edit-step-add[data-column-id='s4']").evaluate((b) => /** @type {HTMLElement} */ (b).click());
    await pg.locator(".edit-menu").getByRole("button", { name: "Time", exact: true }).click();
    await pg.waitForTimeout(150);
    await pg.keyboard.type("5 min");
    await pg.keyboard.press("Enter");
    await pg.waitForTimeout(300);
    await pg.mouse.move(1700, 1080);
    await pg.waitForTimeout(200);

    /** @type {string[]} */
    const failures = [];
    /** @type {{ recipe: string, label: string, sel: string }[]} */
    const spots = [];
    for (const [recipeId, recipeName, rowIds] of [
      [pan.id, "Pan dinner", ["oil", "onion"]],
      [chowder.id, "Chicken Corn Chowder", ["ing_salt", "ing_bacon"]],
    ]) {
      if (recipeId !== pan.id) await open(recipeId);
      for (const rowId of rowIds) {
        spots.push({ recipe: recipeName, label: rowId + " .rt-name", sel: "#editor tr[data-row-id='" + rowId + "'] .rt-name" });
        spots.push({ recipe: recipeName, label: rowId + " .rt-total", sel: "#editor tr[data-row-id='" + rowId + "'] .rt-total" });
      }
      if (recipeId === pan.id) spots.push({ recipe: recipeName, label: "s4 .rt-step-fact", sel: "#editor .rt-step-fact" });
      const results = await pg.evaluate(
        (list) =>
          list.map((s) => {
            const el = document.querySelector(s.sel);
            if (!el) return { ...s, missing: true };
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            /** @type {Node | null} */
            let tn = null;
            let n;
            while ((n = walker.nextNode())) {
              if ((n.textContent || "").trim()) {
                tn = n;
                break;
              }
            }
            if (!tn) return { ...s, missing: true };
            const range = document.createRange();
            range.selectNodeContents(tn);
            const tr = range.getBoundingClientRect();
            const er = el.getBoundingClientRect();
            const cell = el.closest("th, td");
            const cr = (cell || el).getBoundingClientRect();
            const midY = tr.top + tr.height / 2;
            /** @param {number} x */
            const hit = (x) => {
              const e = document.elementFromPoint(x, midY);
              return e ? { desc: e.tagName.toLowerCase() + "." + String(e.className).split(" ")[0], cursor: getComputedStyle(e).cursor } : { desc: "none", cursor: "" };
            };
            const blankX = tr.right + 12;
            return {
              ...s,
              missing: false,
              text: (tn.textContent || "").trim(),
              display: getComputedStyle(el).display,
              textLeft: tr.left,
              textRight: tr.right,
              elRight: er.right,
              cellRight: cr.right,
              blankX,
              blankInside: blankX <= cr.right - 8,
              overText: hit(tr.left + tr.width / 2),
              blank: hit(blankX),
            };
          }),
        spots.splice(0, spots.length),
      );
      for (const s of results) {
        if (s.missing) {
          failures.push(s.recipe + " " + s.label + ": element or text not found");
          continue;
        }
        console.log(
          "# " + s.recipe + " " + s.label + " " + JSON.stringify(s.text) + ": display " + s.display + ", text x" + r1(s.textLeft) + "-" + r1(s.textRight) +
            ", element right " + r1(s.elRight) + ", cell right " + r1(s.cellRight) + ", over text " + s.overText.desc + " cursor " + s.overText.cursor +
            ", blank at x" + r1(s.blankX) + " " + s.blank.desc + " cursor " + s.blank.cursor,
        );
        const where = s.recipe + " " + s.label + " " + JSON.stringify(s.text);
        if (s.overText.cursor !== "text") {
          failures.push(where + ": hovering the text glyphs shows cursor " + s.overText.cursor + " on " + s.overText.desc + "; it should be text");
        }
        if (!s.blankInside) {
          failures.push(where + ": no empty space to the right of the text inside the cell to probe");
          continue;
        }
        if (s.blank.cursor !== "grab") {
          failures.push(where + ": hovering empty space 12px right of the text shows cursor " + s.blank.cursor + " on " + s.blank.desc + "; it should be grab");
        }
        if (s.elRight > s.textRight + 6) {
          failures.push(where + ": the element stretches to x" + r1(s.elRight) + ", past the visible text ending at x" + r1(s.textRight) + "; it should shrink-wrap the text");
        }
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 4. step edge-drag shrink

  it("highlights and removes every ingredient row crossed when a step's edge is dragged inward across 2 rows", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [col, colName, edge, target, crossed] of /** @type {const} */ ([
      ["col_saute", "Saute veggies", "bottom", "ing_carrots", ["ing_pepper", "ing_celery"]],
      ["col_saute", "Saute veggies", "top", "ing_carrots", ["ing_onion", "ing_garlic"]],
    ])) {
      await open(chowder.id);
      const before = (await modelTable()).columns.find((/** @type {{ id: string }} */ c) => c.id === col).ingredientRowIds || [];
      await pg.locator("td.is-step-block[data-column-id='" + col + "']").first().hover();
      await pg.waitForTimeout(200);
      const hb = await boxOf(".edit-edge[data-edge='" + edge + "']");
      const rows = await pg.evaluate(() =>
        [...document.querySelectorAll("#editor tr[data-kind='ingredient']")].map((r) => {
          const b = r.getBoundingClientRect();
          return { id: r.getAttribute("data-row-id") || "", top: b.top, bottom: b.bottom };
        }),
      );
      const t = rows.find((r) => r.id === target);
      assert.ok(t, "missing row " + target);
      await pg.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
      await pg.mouse.down();
      await pg.mouse.move(hb.x + hb.width / 2, (t.top + t.bottom) / 2, { steps: 10 });
      await pg.waitForTimeout(200);
      // The edge-drag highlight is drawn as th.rt-row-label.is-drop-target on the row label and a
      // .edit-edge-preview.is-drop-target box over the step; .is-step-preview is counted too.
      const marks = await pg.evaluate(() =>
        [...document.querySelectorAll("#editor .is-drop-target, #editor .is-step-preview, .edit-edge-preview")].map((n) => {
          const r = n.getBoundingClientRect();
          const tr = n.closest("tr");
          return { tag: n.tagName, cls: String(n.className), row: tr ? tr.getAttribute("data-row-id") || "" : "", top: r.top, bottom: r.bottom };
        }),
      );
      await pg.mouse.up();
      await pg.waitForTimeout(300);
      const after = (await modelTable()).columns.find((/** @type {{ id: string }} */ c) => c.id === col).ingredientRowIds || [];
      const highlighted = new Set();
      for (const mk of marks) {
        if (mk.row) {
          highlighted.add(mk.row);
          continue;
        }
        const mid = (mk.top + mk.bottom) / 2;
        const row = rows.find((r) => mid >= r.top && mid <= r.bottom);
        if (row) highlighted.add(row.id);
      }
      const desc = colName + ": dragging the " + edge + " edge inward to " + target;
      console.log(
        "# " + desc + ": before [" + before.join(",") + "], highlighted rows [" + [...highlighted].join(",") + "] from " +
          JSON.stringify(marks.map((mk) => mk.tag + "." + mk.cls + (mk.row ? "@" + mk.row : ""))) + ", after [" + after.join(",") + "]",
      );
      const notHighlighted = crossed.filter((id) => !highlighted.has(id));
      if (highlighted.size < 2 || notHighlighted.length) {
        failures.push(desc + ": only " + highlighted.size + " ingredient row(s) highlighted [" + [...highlighted].join(",") + "]; both crossed rows [" + crossed.join(",") + "] should be highlighted while dragging");
      }
      const stillLinked = crossed.filter((id) => after.includes(id));
      if (stillLinked.length) {
        failures.push(desc + ": [" + stillLinked.join(",") + "] still linked to the step after the drop (step now [" + after.join(",") + "]); both crossed rows should be unlinked");
      }
      const kept = before.filter((/** @type {string} */ id) => !crossed.includes(id) && !after.includes(id));
      if (kept.length) failures.push(desc + ": [" + kept.join(",") + "] were unlinked too; rows not crossed should stay on the step");
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });
});

// ================================================================ 5. absent placeholder cells in lib/edit/ops.js

/** synth-absent-and-partial from the formal ops checker: schema-valid, with absent placeholder cells. */
function absentTable() {
  return {
    columns: [
      { id: "a1", label: "Marinate", index: 0 },
      { id: "a2", label: "Sear", index: 1 },
      { id: "a3", label: "Deglaze", index: 2 },
    ],
    rows: [
      {
        id: "m1",
        kind: "ingredient",
        label: "Soy sauce",
        totalAmount: { value: 3, unit: "tbsp", display: "3 tbsp" },
        cells: [
          { columnId: "a1", display: "2 tbsp", amount: { value: 2, unit: "tbsp", display: "2 tbsp" } },
          { columnId: "a2", display: "", amount: null },
          { columnId: "a3", display: "1 tbsp", amount: { value: 1, unit: "tbsp", display: "1 tbsp" } },
        ],
      },
      {
        id: "m2",
        kind: "ingredient",
        label: "Mirin",
        totalAmount: { value: 2, unit: "tbsp", display: "2 tbsp" },
        cells: [
          { columnId: "a1", display: "", amount: null },
          { columnId: "a2", display: "1 tbsp", amount: { value: 1, unit: "tbsp", display: "1 tbsp" } },
          { columnId: "a3", display: "", amount: null },
        ],
      },
    ],
  };
}

/** @param {{ rows: { id: string, cells?: { columnId?: string }[] }[] }} table */
const cellsOf = (table) => table.rows.map((r) => r.id + ":" + JSON.stringify((r.cells || []).map((c) => c.columnId))).join(" ");

/** @param {{ rows: { id: string, cells?: { columnId?: string }[] }[] }} table */
function duplicateCells(table) {
  /** @type {string[]} */
  const dups = [];
  for (const row of table.rows) {
    const seen = new Set();
    for (const cell of row.cells || []) {
      const id = cell.columnId || "";
      if (seen.has(id)) dups.push(row.id + "/" + id);
      seen.add(id);
    }
  }
  return dups;
}

describe("editor round 6 ops repros (absent placeholder cells)", () => {
  it("mergeSteps leaves no cell referencing a deleted column, even on rows whose merged cells were only absent placeholders", () => {
    const table = absentTable();
    const result = mergeSteps(table, ["a3", "a1"], { confirmed: true });
    const columnIds = new Set(table.columns.map((c) => c.id));
    const dangling = table.rows.flatMap((r) => (r.cells || []).filter((c) => !columnIds.has(c.columnId || "")).map((c) => r.id + "/" + c.columnId));
    console.log("# mergeSteps(a3, a1): " + JSON.stringify(result) + "; columns [" + [...columnIds].join(",") + "]; cells " + cellsOf(table));
    assert.equal(result.changed, true, "mergeSteps should merge a3 into a1");
    assert.deepEqual(dangling, [], "mergeSteps left cells referencing deleted columns [" + dangling.join(", ") + "]; cells " + cellsOf(table));
  });

  it("dragIngredientToStep replaces an absent placeholder instead of adding a second cell for the same column", () => {
    const table = absentTable();
    const result = dragIngredientToStep(table, "m2", "a3");
    const dups = duplicateCells(table);
    console.log("# dragIngredientToStep(m2, a3): " + JSON.stringify(result) + "; cells " + cellsOf(table));
    assert.equal(result.changed, true, "dragIngredientToStep should link Mirin to Deglaze");
    assert.deepEqual(dups, [], "dragIngredientToStep left duplicate cells for [" + dups.join(", ") + "]; cells " + cellsOf(table));
  });

  it("copyStepIngredients replaces an absent placeholder instead of adding a second cell for the same column", () => {
    const table = absentTable();
    const result = copyStepIngredients(table, "a2", "a3");
    const dups = duplicateCells(table);
    console.log("# copyStepIngredients(a2, a3): " + JSON.stringify(result) + "; cells " + cellsOf(table));
    assert.equal(result.changed, true, "copyStepIngredients should copy Mirin from Sear to Deglaze");
    assert.deepEqual(dups, [], "copyStepIngredients left duplicate cells for [" + dups.join(", ") + "]; cells " + cellsOf(table));
  });

  it("mergeIngredientRows replaces the kept row's absent placeholder instead of adding a second cell for the same column", () => {
    const table = absentTable();
    const result = mergeIngredientRows(table, "m1", "m2", { confirmed: true });
    const dups = duplicateCells(table);
    console.log("# mergeIngredientRows(m1, m2): " + JSON.stringify(result) + "; cells " + cellsOf(table));
    assert.equal(result.changed, true, "mergeIngredientRows should merge Mirin into Soy sauce");
    assert.deepEqual(dups, [], "mergeIngredientRows left duplicate cells for [" + dups.join(", ") + "]; cells " + cellsOf(table));
  });
});
