// Failing repro for editor round 8 (after testing 74a8144).
// Base: 74a8144 (v0.12.0).
// On 74a8144, clicking + in the empty cell in column 0 on the onion row of Chicken Corn Chowder
// (immediately right of onion, below Crisp bacon, left of Saute veggies) inserts the new step
// BEFORE Crisp bacon. Onion is then the first ingredient used, so it moves to row 0, Crisp bacon
// shifts to column 1, and Saute veggies stretches over bacon.
// Each case asserts the chosen behavior: the new step stays in column 0 as a parallel step
// after Crisp bacon. Both cases fail on 74a8144.
// No API calls: fixtures only.
//
// Visual columns here count only step columns: column 0 is the first step column, right of the
// ingredient label. The ingredient label th is not counted.
//
//  1. After clicking + there, typing "Dice onion" and pressing Enter:
//     - ingredient rows stay bacon, onion, garlic, carrots, celery, pepper, ...
//     - Crisp bacon stays in column 0 on the bacon row
//     - "Dice onion" is in column 0 on the onion row
//     - Saute veggies stays in column 1 with rowspan 5, covering onion through pepper only
//  2. Right after clicking + (before typing or committing the name): the same placement holds,
//     with bacon on row 0 and onion on row 1.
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
const chowder = {
  ...JSON.parse(readFileSync(new URL("./fixtures/gemini-chicken-corn-chowder-saved.json", import.meta.url), "utf8")),
  id: "chowder-saved",
  savedAt: 1710000000001,
};

const EXPECTED_ROWS = ["ing_bacon", "ing_onion", "ing_garlic", "ing_carrots", "ing_celery", "ing_pepper"];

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

describe("editor round 8 repros", { timeout: 600000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r8-"));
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
    }, [chowder]);
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.setViewportSize({ width: 1800, height: 1100 });
  });

  after(async () => {
    await context?.close();
    if (userData) await rm(userData, { recursive: true, force: true });
  });

  async function park() {
    await p().mouse.move(5, 1080);
    await p().waitForTimeout(150);
  }

  async function openEditor() {
    const pg = p();
    await pg.goto("chrome-extension://" + extensionId + "/edit/edit.html?id=" + encodeURIComponent(chowder.id), { waitUntil: "load" });
    await pg.locator("#done-edit").waitFor({ timeout: 10000 });
    await pg.locator("#editor tr[data-kind='ingredient']").first().waitFor({ timeout: 10000 });
    await park();
  }

  /** Center of the empty gap cell in column 0 on the onion row. */
  async function onionGapSpot() {
    return p().evaluate(() => {
      const rows = [...document.querySelectorAll("#editor tr[data-kind='ingredient']")];
      /** @type {number[][]} */
      const occ = rows.map(() => []);
      for (let ri = 0; ri < rows.length; ri++) {
        let c = 0;
        for (const cell of rows[ri].children) {
          while (occ[ri][c] !== undefined) c++;
          if (cell.tagName === "TH") continue;
          const rs = Number(cell.getAttribute("rowspan") || 1);
          const cs = Number(cell.getAttribute("colspan") || 1);
          const isGap = cell.tagName === "TD" && cell.classList.contains("is-gap") && !cell.classList.contains("is-step-block");
          if (isGap && c === 0) {
            const r = cell.getBoundingClientRect();
            for (let rr = 0; rr < rs; rr++) {
              const rowEl = rows[ri + rr];
              if (rowEl && rowEl.getAttribute("data-row-id") === "ing_onion") {
                const rb = rowEl.getBoundingClientRect();
                return { x: r.left + r.width / (2 * cs), y: rb.top + rb.height / 2 };
              }
            }
          }
          for (let dr = 0; dr < rs; dr++) {
            for (let dc = 0; dc < cs; dc++) if (occ[ri + dr]) occ[ri + dr][c + dc] = 1;
          }
          c += cs;
        }
      }
      return null;
    });
  }

  async function clickOnionGapPlus() {
    const pg = p();
    const spot = await onionGapSpot();
    assert.ok(spot, "could not find the empty gap cell in column 0 on the onion row");
    await park();
    await pg.mouse.move(spot.x, spot.y);
    await pg.waitForTimeout(250);
    const plus = pg.locator(".edit-gap-add");
    await plus.waitFor({ state: "visible", timeout: 2000 });
    assert.equal(await plus.getAttribute("data-row-id"), "ing_onion", "the + should belong to the onion row");
    assert.equal(await plus.getAttribute("data-slice"), "0", "the + should be in column 0");
    await plus.click();
    await pg.waitForTimeout(400);
  }

  /**
   * Reads ingredient row order and every step block: label, visual column (step columns only),
   * rowspan, and the ingredient rows it covers.
   */
  async function readGrid() {
    return p().evaluate(() => {
      const rows = [...document.querySelectorAll("#editor tr[data-kind='ingredient']")];
      const rowIds = rows.map((r) => r.getAttribute("data-row-id") || "");
      /** @type {number[][]} */
      const occ = rows.map(() => []);
      /** @type {{ columnId: string, label: string, col: number, rowspan: number, rows: string[] }[]} */
      const steps = [];
      for (let ri = 0; ri < rows.length; ri++) {
        let c = 0;
        for (const cell of rows[ri].children) {
          while (occ[ri][c] !== undefined) c++;
          if (cell.tagName === "TH") continue;
          const rs = Number(cell.getAttribute("rowspan") || 1);
          const cs = Number(cell.getAttribute("colspan") || 1);
          if (cell.tagName === "TD" && cell.classList.contains("is-step-block")) {
            const label = cell.querySelector(".rt-step-instruction");
            steps.push({
              columnId: cell.getAttribute("data-column-id") || "",
              label: ((label ? label.textContent : cell.textContent) || "").replace(/\s+/g, " ").trim(),
              col: c,
              rowspan: rs,
              rows: rowIds.slice(ri, ri + rs),
            });
          }
          for (let dr = 0; dr < rs; dr++) {
            for (let dc = 0; dc < cs; dc++) if (occ[ri + dr]) occ[ri + dr][c + dc] = 1;
          }
          c += cs;
        }
      }
      const editing = [...document.querySelectorAll("#editor [contenteditable='true']")].map(
        (e) => (e.closest("[data-column-id]")?.getAttribute("data-column-id") || "") + ":" + (e.textContent || "").trim(),
      );
      return { rowIds, steps, editing };
    });
  }

  /** @param {Awaited<ReturnType<typeof readGrid>>} g */
  function fmt(g) {
    return (
      "rows [" + g.rowIds.slice(0, 6).join(", ") + "]; steps " +
      g.steps
        .filter((s) => s.col <= 2 && s.rows.some((r) => EXPECTED_ROWS.includes(r)))
        .map((s) => JSON.stringify(s.label) + "@col" + s.col + "/rowspan" + s.rowspan + "[" + s.rows.join(",") + "]")
        .join(" ")
    );
  }

  /**
   * @param {Awaited<ReturnType<typeof readGrid>>} g
   * @param {string} newLabel label the new step should show ("" while still unnamed)
   * @param {string} when
   */
  function checkPlacement(g, newLabel, when) {
    /** @type {string[]} */
    const failures = [];
    const first = g.rowIds.slice(0, EXPECTED_ROWS.length);
    if (JSON.stringify(first) !== JSON.stringify(EXPECTED_ROWS)) {
      failures.push(when + ": ingredient rows should stay [" + EXPECTED_ROWS.join(", ") + "], but they are [" + first.join(", ") + "]");
    }
    const bacon = g.steps.find((s) => s.columnId === "col_bacon");
    if (!bacon || bacon.col !== 0 || bacon.rows[0] !== "ing_bacon") {
      failures.push(
        when + ": Crisp bacon should stay in column 0 on the bacon row, but it is " +
          (bacon ? "in column " + bacon.col + " on [" + bacon.rows.join(",") + "]" : "missing"),
      );
    }
    const created = g.steps.find((s) => s.columnId !== "col_bacon" && s.rows.includes("ing_onion") && s.label === newLabel && !/^col_/.test(s.columnId));
    if (!created || created.col !== 0 || created.rows[0] !== "ing_onion") {
      failures.push(
        when + ": the new step " + JSON.stringify(newLabel) + " should be in column 0 on the onion row, directly below Crisp bacon, but it is " +
          (created ? "in column " + created.col + " on [" + created.rows.join(",") + "]" : "not found") +
          " (new steps: " + JSON.stringify(g.steps.filter((s) => !/^col_/.test(s.columnId))) + ")",
      );
    }
    const saute = g.steps.find((s) => s.columnId === "col_saute");
    const sauteRows = ["ing_onion", "ing_garlic", "ing_carrots", "ing_celery", "ing_pepper"];
    if (!saute || saute.col !== 1 || saute.rowspan !== 5 || JSON.stringify(saute.rows) !== JSON.stringify(sauteRows)) {
      failures.push(
        when + ": Saute veggies should stay in column 1 with rowspan 5 covering onion through pepper (not bacon), but it is " +
          (saute ? "in column " + saute.col + " with rowspan " + saute.rowspan + " covering [" + saute.rows.join(",") + "]" : "missing"),
      );
    }
    return failures;
  }

  it("keeps the new step in column 0 below Crisp bacon after naming it Dice onion", async () => {
    const pg = p();
    await openEditor();
    const before = await readGrid();
    assert.deepEqual(before.rowIds.slice(0, 6), EXPECTED_ROWS, "fixture should start with bacon, onion, garlic, carrots, celery, pepper");
    await clickOnionGapPlus();
    await pg.keyboard.type("Dice onion");
    await pg.keyboard.press("Enter");
    await pg.waitForTimeout(400);
    await park();
    const g = await readGrid();
    console.log("# after naming Dice onion: " + fmt(g));
    const failures = checkPlacement(g, "Dice onion", "after naming the new step Dice onion");
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("places the new step in column 0 below Crisp bacon right after clicking +, before naming it", async () => {
    await openEditor();
    await clickOnionGapPlus();
    const g = await readGrid();
    console.log("# right after clicking +: " + fmt(g) + "; editing " + JSON.stringify(g.editing));
    assert.ok(g.editing.length > 0, "clicking + should open the new step's label editor");
    const failures = checkPlacement(g, "", "right after clicking +, before naming the new step");
    assert.deepEqual(failures, [], failures.join("\n"));
  });
});
