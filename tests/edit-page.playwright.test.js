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
const legacy = JSON.parse(
  readFileSync(new URL("./fixtures/edit-v12/legacy-mushrooms.json", import.meta.url), "utf8"),
);

/** @type {import('playwright').BrowserContext | null} */
let context = null;
/** @type {import('playwright').Page | null} */
let page = null;
let extensionId = "";
let userData = "";

/**
 * @param {string} id
 */
function editUrl(id) {
  return `chrome-extension://${extensionId}/edit/edit.html?id=${encodeURIComponent(id)}`;
}

describe("edit page", { timeout: 60000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-"));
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
    }, [pan, legacy]);
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.bringToFront();
  });

  after(async () => {
    await context?.close();
    if (userData) await rm(userData, { recursive: true, force: true });
  });

  async function openRecipe(id) {
    assert.ok(page);
    await page.bringToFront();
    await page.goto(editUrl(id), { waitUntil: "load" });
    await page.locator("#done-edit").waitFor({ timeout: 10000 });
    await page.locator("#editor tr[data-kind='ingredient']").first().waitFor({ timeout: 10000 });
    await page.waitForFunction(() => {
      const model = document.getElementById("editor-model");
      return Boolean(model && model.textContent);
    });
  }

  /**
   * @param {string} selector
   */
  async function waitForInlineEdit(selector) {
    assert.ok(page);
    await page.waitForFunction(
      (sel) => {
        const node = document.querySelector(sel);
        return Boolean(
          node instanceof HTMLElement &&
            node.getAttribute("contenteditable") === "true" &&
            document.activeElement === node,
        );
      },
      selector,
      { timeout: 2000 },
    );
  }

  /**
   * Click a table field and wait until it is the focused inline editor.
   * @param {string} selector
   */
  async function beginInlineEdit(selector) {
    assert.ok(page);
    await page.bringToFront();
    const field = page.locator(selector);
    await field.click();
    try {
      await waitForInlineEdit(selector);
    } catch {
      await field.click();
      await waitForInlineEdit(selector);
    }
  }

  /**
   * @param {string} selector
   * @param {string} text
   */
  async function replaceInlineText(selector, text) {
    assert.ok(page);
    await beginInlineEdit(selector);
    await page.keyboard.press("Control+A");
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
  }

  /**
   * Hover the warning icon until its tip stays visible long enough to read.
   * Parallel headed tests share one X pointer, so a sibling file can park the
   * real cursor and fire pointerleave before the tip text is read.
   * @param {import('playwright').Locator} icon
   */
  async function readVisibleWarnTip(icon) {
    assert.ok(page);
    const tip = page.locator(".edit-warn-tip");
    const deadline = Date.now() + 8000;
    /** @type {unknown} */
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        await page.bringToFront();
        await icon.hover();
        await tip.waitFor({ state: "visible", timeout: 400 });
        const text = (await tip.innerText({ timeout: 400 })).trim();
        if (text) return text;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("warning tip did not stay visible");
  }

  async function tableMatchesRender() {
    assert.ok(page);
    const same = await page.evaluate(async () => {
      const model = document.getElementById("editor-model");
      if (!model || !model.textContent) return false;
      const parsed = JSON.parse(model.textContent);
      const { renderRecipeTableHtml } = await import(chrome.runtime.getURL("lib/table/render.js"));
      const fresh = renderRecipeTableHtml(parsed.table, { caption: parsed.caption || "" });
      const holder = document.createElement("div");
      holder.innerHTML = fresh;
      const live = document.querySelector("#editor table.rt-recipe-table");
      const expected = holder.querySelector("table.rt-recipe-table");
      return Boolean(live && expected && live.outerHTML === expected.outerHTML);
    });
    assert.equal(same, true);
  }

  it("shows only Cancel and Done at rest", async () => {
    await openRecipe(pan.id);
    await tableMatchesRender();
    const visible = page.locator("button:visible");
    await assert.equal(await visible.count(), 2);
    await assert.equal(await visible.nth(0).innerText(), "Cancel");
    await assert.equal(await visible.nth(1).innerText(), "Done");
  });

  it("joins a highlighted non-adjacent step and re-sorts the rows", async () => {
    await openRecipe(pan.id);
    const before = await page.locator("tr[data-kind='ingredient']").evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-row-id")),
    );
    assert.deepEqual(before, ["oil", "onion", "garlic", "bread"]);
    const bread = page.locator("tr[data-row-id='bread'] .rt-name");
    const oil = page.locator("tr[data-row-id='oil']");
    const oilBox = await oil.boundingBox();
    assert.ok(oilBox);
    await bread.hover();
    await page.mouse.down();
    await page.mouse.move(oilBox.x + oilBox.width / 2, oilBox.y + oilBox.height / 2, { steps: 8 });
    await page.locator("td.is-drop-target[data-column-id='s1']").first().waitFor({ timeout: 3000 });
    await page.mouse.up();
    const afterIds = await page.locator("tr[data-kind='ingredient']").evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-row-id")),
    );
    assert.ok(afterIds.indexOf("bread") < afterIds.indexOf("garlic"));
    await tableMatchesRender();
  });

  it("refuses an invalid drop and shows the reason", async () => {
    await openRecipe(pan.id);
    const onionName = page.locator("tr[data-row-id='onion'] .rt-name");
    const onionRow = page.locator("tr[data-row-id='onion']");
    const box = await onionRow.boundingBox();
    assert.ok(box);
    await onionName.hover();
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.locator("#edit-reason").waitFor({ state: "visible" });
    const reason = await page.locator("#edit-reason").innerText();
    assert.match(reason, /already in that step/i);
    assert.deepEqual(
      await page.locator("tr[data-kind='ingredient']").evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-row-id")),
      ),
      ["oil", "onion", "garlic", "bread"],
    );
    await tableMatchesRender();
  });

  it("refuses a blocked parallel toggle and shows the reason", async () => {
    await openRecipe(pan.id);
    const step = page.locator("td.is-step-block[data-column-id='s2']").first();
    await step.hover();
    const toggle = page.locator(".edit-parallel[data-column-id='s2']");
    await toggle.waitFor({ state: "visible" });
    assert.equal(await toggle.isDisabled(), true);
    const reason = page.locator(".edit-hover-reason[data-column-id='s2']");
    assert.equal(await reason.isVisible(), false);
    await toggle.hover();
    assert.match(await reason.innerText(), /shares an ingredient with the previous step/i);
    await tableMatchesRender();
  });

  it("asks before a parallel step shares a tool, then marks the cell", async () => {
    await openRecipe(pan.id);
    const step = page.locator("td.is-step-block[data-column-id='s4']").first();
    await step.hover();
    const toggle = page.locator(".edit-parallel[data-column-id='s4']");
    await toggle.waitFor({ state: "visible" });
    assert.equal(await toggle.isDisabled(), false);
    let confirmText = "";
    page.once("dialog", (dialog) => {
      confirmText = dialog.message();
      return dialog.accept();
    });
    await toggle.click();
    assert.match(confirmText, /same tool/i);
    const icon = page.locator(".edit-warn[data-column-id='s4']");
    await icon.waitFor({ state: "visible" });
    assert.equal(await icon.getAttribute("title"), null);
    assert.match(await readVisibleWarnTip(icon), /same tool/i);
    await tableMatchesRender();
  });

  it("saves a legacy recipe without after links", async () => {
    await openRecipe(legacy.id);
    await tableMatchesRender();
    await page.locator("#done-edit").click();
    await page.waitForFunction(async () => {
      const stored = await chrome.storage.local.get("rtSavedRecipes");
      const recipe = (stored.rtSavedRecipes || []).find((item) => item.id === "edit-v12-legacy");
      if (!recipe) return false;
      return recipe.payload.table.columns.every((column) => !Object.hasOwn(column, "after"));
    });
    await tableMatchesRender();
  });

  async function modelTable() {
    assert.ok(page);
    return page.locator("#editor-model").evaluate((node) => JSON.parse(node.textContent || "{}").table);
  }

  it("edits visible text in place and reverts a change the checker rejects", async () => {
    await openRecipe(pan.id);
    const nameSel = "tr[data-row-id='oil'] .rt-name";
    await replaceInlineText(nameSel, "olive oil");
    await page.waitForFunction(() => {
      const model = document.getElementById("editor-model");
      return Boolean(model && model.textContent && model.textContent.includes("olive oil"));
    });
    assert.equal((await modelTable()).rows.find((row) => row.id === "oil").label, "olive oil");

    await replaceInlineText("td.is-step-block[data-column-id='s1'] .rt-step-instruction", "Heat the oil");
    await page.waitForFunction(() => {
      const model = document.getElementById("editor-model");
      return Boolean(model && model.textContent && model.textContent.includes("Heat the oil"));
    });

    await replaceInlineText("tr[data-row-id='onion'] .rt-total", "2");
    await page.waitForFunction(() => {
      const model = document.getElementById("editor-model");
      return Boolean(model && model.textContent && model.textContent.includes('"value":2'));
    });
    assert.equal(await page.locator("tr[data-row-id='onion'] .rt-total").innerText(), "2");

    await replaceInlineText(nameSel, "1 oil");
    await page.waitForFunction(() => {
      const node = document.querySelector("tr[data-row-id='oil'] .rt-name");
      return Boolean(node && /amount/i.test(node.getAttribute("title") || ""));
    });
    assert.equal(await page.locator(nameSel).innerText(), "olive oil");
  });

  it("inserts a row from the ingredient border and deletes it with a borderless x", async () => {
    await openRecipe(pan.id);
    const label = page.locator("tr[data-row-id='oil'] th.rt-row-label");
    const box = await label.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 6, box.y + box.height - 1);
    const plus = page.locator(".edit-row-add");
    await plus.waitFor({ state: "visible", timeout: 2000 });
    await page.locator(".edit-row-line").waitFor({ state: "visible", timeout: 2000 });
    const radius = await plus.evaluate((node) => getComputedStyle(node).borderRadius);
    assert.match(radius, /999|50%/);
    await plus.click();
    await page.locator(".edit-menu").getByRole("button", { name: "Ingredient", exact: true }).click();
    const focused = page.locator("tr[data-kind='ingredient'] .rt-name:focus");
    await focused.waitFor({ state: "visible", timeout: 2000 });
    assert.equal(await page.locator("tr[data-kind='ingredient']").count(), 5);

    const garlic = page.locator("tr[data-row-id='garlic'] th.rt-row-label");
    const garlicBox = await garlic.boundingBox();
    assert.ok(garlicBox);
    await page.mouse.move(garlicBox.x + garlicBox.width / 2, garlicBox.y + garlicBox.height / 2);
    const remove = page.locator("button.edit-x[data-row-id='garlic']");
    await remove.waitFor({ state: "visible", timeout: 2000 });
    assert.equal(await page.getByRole("button", { name: "Remove", exact: true }).count(), 0);
    assert.equal(await remove.evaluate((node) => getComputedStyle(node).borderTopWidth), "0px");
    await remove.click();
    await page.locator("tr[data-row-id='garlic']").waitFor({ state: "detached", timeout: 2000 });
  });

  it("adds a step from an empty cell and from a step edge, never as New step", async () => {
    await openRecipe(pan.id);
    const gap = page.locator("tr[data-row-id='onion'] td.is-gap");
    await gap.hover();
    const gapPlus = page.locator(".edit-gap-add");
    await gapPlus.waitFor({ state: "visible", timeout: 2000 });
    await gapPlus.click();
    const focused = page.locator(".rt-step-instruction:focus");
    await focused.waitFor({ state: "visible", timeout: 2000 });
    assert.equal((await focused.innerText()).includes("New step"), false);
    const afterGap = await modelTable();
    const created = afterGap.columns.find((column) => !["s1", "s2", "s3", "s4", "s5"].includes(column.id));
    assert.ok(created);
    assert.notEqual(created.label, "New step");
    assert.ok(created.ingredientRowIds.includes("onion"));

    await openRecipe(pan.id);
    const edgeCell = page.locator("td.is-step-block[data-column-id='s1']").first();
    const edgeBox = await edgeCell.boundingBox();
    assert.ok(edgeBox);
    await page.mouse.move(edgeBox.x + edgeBox.width - 3, edgeBox.y + edgeBox.height / 2);
    const edge = page.locator(".edit-step-next[data-column-id='s1']");
    await edge.waitFor({ state: "visible", timeout: 2000 });
    await edge.click();
    await page.locator(".rt-step-instruction:focus").waitFor({ state: "visible", timeout: 2000 });
    const afterEdge = await modelTable();
    const carried = afterEdge.columns.find((column) => !["s1", "s2", "s3", "s4", "s5"].includes(column.id));
    assert.ok(carried);
    assert.notEqual(carried.label, "New step");
    assert.deepEqual(carried.ingredientRowIds, ["oil"]);
    const oil = afterEdge.rows.find((row) => row.id === "oil");
    assert.ok(oil.cells.some((cell) => cell.columnId === carried.id));
    const stepX = page.locator("button.edit-x[data-column-id='s3']");
    await page.locator("td.is-step-block[data-column-id='s3']").first().hover();
    await stepX.waitFor({ state: "visible", timeout: 2000 });
    assert.equal(await stepX.evaluate((node) => getComputedStyle(node).borderTopWidth), "0px");
  });

  it("opens an add menu under the step and edits the new element in place", async () => {
    await openRecipe(pan.id);
    await page.locator("td.is-step-block[data-column-id='s2']").first().hover();
    await page.locator(".edit-step-add[data-column-id='s2']").click();
    const menu = page.locator(".edit-menu");
    await menu.waitFor({ state: "visible", timeout: 2000 });
    await menu.getByRole("button", { name: "Add ingredient", exact: true }).click();
    for (const label of ["New ingredient", "Partial amount", "Tool", "Time", "Temperature", "Note"]) {
      assert.equal(await menu.getByRole("button", { name: label, exact: true }).count(), 1);
    }
    const onion = menu.locator("[data-row-id='onion']");
    const bread = menu.locator("[data-row-id='bread']");
    assert.equal(await onion.getAttribute("aria-disabled"), "true");
    assert.match((await onion.getAttribute("title")) || "", /already in that step/i);
    assert.equal(await bread.getAttribute("aria-disabled"), null);
    await menu.getByRole("button", { name: "Time", exact: true }).click();
    const fact = page.locator("[data-fact='times']:focus");
    await fact.waitFor({ state: "visible", timeout: 2000 });
    await waitForInlineEdit("[data-fact='times']");
    await page.keyboard.press("Control+A");
    await page.keyboard.type("4 min");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const model = document.getElementById("editor-model");
      return Boolean(model && model.textContent && model.textContent.includes("4 min"));
    });
  });

  it("draws every x without a border, including a partial amount", async () => {
    await openRecipe(pan.id);
    await page.locator("td.is-step-block[data-column-id='s1']").first().hover();
    await page.locator(".edit-step-add[data-column-id='s1']").click();
    await page.locator(".edit-menu").getByRole("button", { name: "Partial amount", exact: true }).click();
    const chipX = page.locator("button.rt-chip-remove").first();
    await chipX.waitFor({ state: "attached", timeout: 2000 });
    assert.equal(await chipX.evaluate((node) => getComputedStyle(node).borderTopWidth), "0px");
    assert.equal(await chipX.evaluate((node) => getComputedStyle(node).borderStyle), "none");
  });
});
