// Failing repros for editor round 3 (2026-12-17).
// These assert the wanted behavior and fail on the combined dc217a5 + f0c438e code.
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
const panStepIds = ["s1", "s2", "s3", "s4", "s5"];

/** @type {import('playwright').BrowserContext | null} */
let context = null;
/** @type {import('playwright').Page | null} */
let page = null;
let extensionId = "";
let userData = "";

describe("editor round 3 repros", { timeout: 60000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r3-"));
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

  async function modelTable() {
    assert.ok(page);
    return page.locator("#editor-model").evaluate((node) => JSON.parse(node.textContent || "{}").table);
  }

  it("removes a partial-amount pill when its x is clicked", async () => {
    assert.ok(page);
    await openPan();
    await page.locator("td.is-step-block[data-column-id='s1']").first().hover();
    await page.locator(".edit-step-add[data-column-id='s1']").click();
    await page.locator(".edit-menu").getByRole("button", { name: "Partial amount", exact: true }).click();
    const chipX = page.locator("span.rt-amount button.rt-chip-remove").first();
    await chipX.waitFor({ state: "attached", timeout: 2000 });
    const partialsBefore = (await modelTable()).rows.flatMap((row) =>
      row.cells.filter((cell) => cell.columnId === "s1"),
    );
    assert.equal(partialsBefore.length, 1, "setup: s1 should hold one partial amount");

    await chipX.click({ force: true });
    await page.waitForTimeout(300);

    const partialsAfter = (await modelTable()).rows.flatMap((row) =>
      row.cells.filter((cell) => cell.columnId === "s1"),
    );
    assert.equal(partialsAfter.length, 0, "clicking the partial amount's x should remove it from the step");
    assert.equal(await page.locator("span.rt-amount button.rt-chip-remove").count(), 0);
  });

  it("closes the step add menu on a click outside it", async () => {
    assert.ok(page);
    await openPan();
    await page.locator("td.is-step-block[data-column-id='s2']").first().hover();
    await page.locator(".edit-step-add[data-column-id='s2']").click();
    await page.locator(".edit-menu").waitFor({ state: "visible", timeout: 2000 });

    // Click on empty page area outside the editor and outside the menu.
    await page.mouse.click(5, 700);
    await page.waitForTimeout(300);
    assert.equal(await page.locator(".edit-menu").count(), 0, "a click outside the menu should close it");
  });

  /**
   * @param {string} how
   * @param {() => Promise<void>} addStep
   */
  async function newStepKeepsTypedText(how, addStep) {
    assert.ok(page);
    await openPan();
    await addStep();
    const focused = page.locator(".rt-step-instruction:focus");
    await focused.waitFor({ state: "visible", timeout: 2000 });
    const created = (await modelTable()).columns.find((column) => !panStepIds.includes(column.id));
    assert.ok(created, `${how}: a new step should be added`);

    await page.keyboard.type("Rest the dough", { delay: 30 });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await page.mouse.click(5, 700);
    await page.waitForTimeout(300);

    const after = (await modelTable()).columns.find((column) => column.id === created.id);
    assert.ok(after, `${how}: the new step should still exist after typing its name`);
    assert.equal(after.label, "Rest the dough", `${how}: the new step should keep the typed instruction`);
    const shown = page.locator(`td.is-step-block[data-column-id='${created.id}'] .rt-step-instruction`).first();
    assert.equal((await shown.innerText()).trim(), "Rest the dough", `${how}: the typed instruction should be shown`);
  }

  it("lets a step added from an empty cell take a typed instruction", async () => {
    assert.ok(page);
    await newStepKeepsTypedText("empty-cell +", async () => {
      await page.locator("tr[data-row-id='onion'] td.is-gap").first().hover();
      const gapPlus = page.locator(".edit-gap-add");
      await gapPlus.waitFor({ state: "visible", timeout: 2000 });
      await gapPlus.click();
    });
  });

  it("lets a step added from a step's right edge take a typed instruction", async () => {
    assert.ok(page);
    await newStepKeepsTypedText("right-edge +", async () => {
      const cell = page.locator("td.is-step-block[data-column-id='s1']").first();
      const box = await cell.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width - 3, box.y + box.height / 2);
      const edge = page.locator(".edit-step-next[data-column-id='s1']");
      await edge.waitFor({ state: "visible", timeout: 2000 });
      await edge.click();
    });
  });
});
