// Failing repro for the misplaced row x (2026-12-18: "Fix the row x first").
// The row x (button.edit-x[data-row-id]) should sit vertically inside the hovered row,
// on the inside left edge of that row's label cell. On b880ed3 it is drawn far below the row.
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
const TOL = 4;

/** @type {import('playwright').BrowserContext | null} */
let context = null;
/** @type {import('playwright').Page | null} */
let page = null;
let extensionId = "";
let userData = "";

describe("row x position repro", { timeout: 60000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-rowx-"));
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
    }, [pan]);
    page = await context.newPage();
    page.setDefaultTimeout(8000);
  });

  after(async () => {
    await context?.close();
    if (userData) await rm(userData, { recursive: true, force: true });
  });

  async function openPan() {
    assert.ok(page);
    await page.goto(`chrome-extension://${extensionId}/edit/edit.html?id=${encodeURIComponent(pan.id)}`, {
      waitUntil: "load",
    });
    await page.locator("#done-edit").waitFor({ timeout: 10000 });
  }

  /**
   * Hover the row, then assert its x is vertically inside the row and inside the left edge of its label cell.
   * @param {string} rowSelector
   * @param {string} label
   */
  async function assertRowXInsideRow(rowSelector, label) {
    assert.ok(page);
    const row = page.locator(rowSelector).first();
    const cell = row.locator("th.rt-row-label, td.rt-prep").first();
    await cell.hover();
    const rowId = await row.getAttribute("data-row-id");
    const rowX = page.locator(`button.edit-x[data-row-id='${rowId}']`);
    await rowX.waitFor({ state: "visible", timeout: 2000 });
    await page.waitForTimeout(100);
    const m = await rowX.evaluate(
      (btn, sel) => {
        const r = document.querySelector(sel);
        if (!r) return null;
        const c = r.querySelector("th.rt-row-label, td.rt-prep");
        const b = btn.getBoundingClientRect();
        const rr = r.getBoundingClientRect();
        const cr = (c || r).getBoundingClientRect();
        return {
          x: { left: b.left, right: b.right, top: b.top, bottom: b.bottom },
          row: { left: rr.left, top: rr.top, bottom: rr.bottom },
          cell: { left: cr.left, right: cr.right },
        };
      },
      rowSelector,
    );
    assert.ok(m, `${label}: row not found`);
    const fmt = (o) => JSON.stringify(o, (_k, v) => (typeof v === "number" ? Math.round(v) : v));
    assert.ok(
      m.x.top >= m.row.top - TOL && m.x.bottom <= m.row.bottom + TOL,
      `${label}: row x should be vertically inside its row. Measured ${fmt(m)}`,
    );
    assert.ok(
      m.x.left >= m.cell.left - 1 && m.x.right <= m.cell.left + (m.cell.right - m.cell.left) / 2,
      `${label}: row x should sit on the inside left edge of its cell. Measured ${fmt(m)}`,
    );
  }

  /**
   * @param {"Prep" | "Note" | "Storage"} kind
   * @param {string} text
   */
  async function addRow(kind, text) {
    assert.ok(page);
    const label = page.locator("tr[data-row-id='oil'] th.rt-row-label");
    const box = await label.boundingBox();
    assert.ok(box);
    await page.mouse.move(5, 700);
    await page.mouse.move(box.x + 8, box.y + 2);
    await page.locator(".edit-row-add").click();
    await page.locator(".edit-menu").getByRole("button", { name: kind, exact: true }).click();
    const selector = kind === "Storage" ? "tr[data-kind='storage']" : kind === "Note" ? "tr[data-kind='notes']" : "tr[data-kind='prep']:not([data-kind='storage'])";
    const focused = page.locator(`${selector} .rt-prep-text:focus`);
    await focused.waitFor({ state: "visible" });
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
  }

  it("draws the ingredient row x inside the hovered row", async () => {
    await openPan();
    await assertRowXInsideRow("tr[data-row-id='garlic']", "garlic");
  });

  it("draws the ingredient row x inside each hovered ingredient row", async () => {
    await openPan();
    for (const id of ["oil", "onion", "bread"]) {
      await page?.mouse.move(5, 700);
      await assertRowXInsideRow(`tr[data-row-id='${id}']`, id);
    }
  });

  it("draws the prep, note, and storage row x inside the hovered row", async () => {
    await openPan();
    await addRow("Prep", "Dice the onion");
    await addRow("Note", "Rest");
    await addRow("Storage", "Chill");
    for (const [sel, label] of [
      ["tr[data-kind='prep']:not([data-kind='storage'])", "prep"],
      ["tr[data-kind='notes']", "note"],
      ["tr[data-kind='storage']", "storage"],
    ]) {
      await page?.mouse.move(5, 700);
      await assertRowXInsideRow(sel, label);
    }
  });
});
