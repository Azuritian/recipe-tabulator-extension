// Observable editor round 3 behavior: controls, menus, warnings, and drag previews.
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

/** @type {import('playwright').BrowserContext | null} */
let context = null;
/** @type {import('playwright').Page | null} */
let page = null;
let extensionId = "";
let userData = "";

describe("editor round 3 controls", { timeout: 60000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r3b-"));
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

  /**
   * @param {import('playwright').Locator} box
   */
  async function rectsOverlap(left, right) {
    const a = await left.boundingBox();
    const b = await right.boundingBox();
    if (!a || !b) return false;
    return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  }

  it("gives every plus a surface fill and shows the step edge plus only at the right edge", async () => {
    assert.ok(page);
    await openPan();
    const cell = page.locator("td.is-step-block[data-column-id='s1']").first();
    const box = await cell.boundingBox();
    assert.ok(box);
    const surface = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.background = "var(--rt-surface)";
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    async function assertFilled(locator) {
      await locator.waitFor({ state: "visible" });
      const background = await locator.evaluate((node) => getComputedStyle(node).backgroundColor);
      assert.equal(background, surface);
      assert.notEqual(background, "rgba(0, 0, 0, 0)");
    }

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await assertFilled(page.locator(".edit-step-add[data-column-id='s1']"));
    assert.equal(await page.locator(".edit-step-next").isVisible(), false);

    await page.mouse.move(box.x + box.width - 3, box.y + box.height / 2);
    await assertFilled(page.locator(".edit-step-next[data-column-id='s1']"));

    const gap = page.locator("tr[data-row-id='onion'] td.is-gap").first();
    await gap.hover();
    await assertFilled(page.locator(".edit-gap-add"));

    const label = page.locator("tr[data-row-id='oil'] th.rt-row-label");
    const labelBox = await label.boundingBox();
    assert.ok(labelBox);
    await page.mouse.move(labelBox.x + 8, labelBox.y + labelBox.height - 1);
    await assertFilled(page.locator(".edit-row-add"));
  });

  it("centers the inside-step plus under the step block", async () => {
    assert.ok(page);
    await openPan();
    const cell = page.locator("td.is-step-block[data-column-id='s2']").first();
    await cell.hover();
    const add = page.locator(".edit-step-add[data-column-id='s2']");
    await add.waitFor({ state: "visible" });
    const addBox = await add.boundingBox();
    const blockBox = await page.locator("td.is-step-block[data-column-id='s2'] .rt-step-block").first().boundingBox();
    assert.ok(addBox && blockBox);
    const addMid = addBox.x + addBox.width / 2;
    const blockMid = blockBox.x + blockBox.width / 2;
    assert.ok(Math.abs(addMid - blockMid) <= 2, `plus mid ${addMid} block mid ${blockMid}`);
    assert.ok(addBox.y >= blockBox.y);
  });

  it("nests ingredients under Add ingredient and greys ones already in the step", async () => {
    assert.ok(page);
    await openPan();
    await page.locator("td.is-step-block[data-column-id='s2']").first().hover();
    await page.locator(".edit-step-add[data-column-id='s2']").click();
    const menu = page.locator(".edit-menu");
    await menu.waitFor({ state: "visible" });
    const top = await menu.locator(":scope > button").allTextContents();
    assert.deepEqual(top, ["Partial amount", "Tool", "Time", "Temperature", "Note"]);
    assert.equal(await menu.locator(":scope > button", { hasText: "oil" }).count(), 0);
    const onion = menu.locator("[data-row-id='onion']");
    assert.equal(await onion.getAttribute("aria-disabled"), "true");
    assert.match((await onion.getAttribute("title")) || "", /already in that step/i);
    await menu.getByRole("button", { name: "Add ingredient", exact: true }).click();
    await menu.getByRole("button", { name: "New ingredient", exact: true }).waitFor({ state: "visible" });
    const bread = menu.locator("[data-row-id='bread']");
    assert.equal(await bread.getAttribute("aria-disabled"), null);
  });

  it("removes tool, time, temperature, and note pills from their borderless x, and drops an emptied time on blur", async () => {
    assert.ok(page);
    await openPan();
    await page.locator("td.is-step-block[data-column-id='s1']").first().hover();
    await page.locator(".edit-step-add[data-column-id='s1']").click();
    const menu = page.locator(".edit-menu");
    await menu.getByRole("button", { name: "Tool", exact: true }).click();
    await page.locator(".rt-tool-pill:focus").waitFor({ state: "visible" });
    await page.keyboard.press("Enter");
    const tool = page.locator("td.is-step-block[data-column-id='s1'] .rt-tool-pill").last();
    await tool.hover();
    const toolX = page.locator(".rt-pill-remove");
    await toolX.waitFor({ state: "visible" });
    assert.equal(await toolX.evaluate((node) => getComputedStyle(node).borderTopWidth), "0px");
    assert.equal(await toolX.evaluate((node) => getComputedStyle(node).borderStyle), "none");
    await toolX.click();
    await page.waitForFunction(() => {
      const model = document.getElementById("editor-model");
      const table = JSON.parse(model?.textContent || "{}").table;
      const column = table.columns.find((item) => item.id === "s1");
      return column.tools.length === 1;
    });

    for (const [label, fact, seed] of [
      ["Time", "times", "1 min"],
      ["Temperature", "temperatures", "medium"],
      ["Note", "notes", "note"],
    ]) {
      await page.locator("td.is-step-block[data-column-id='s1']").first().hover();
      await page.locator(".edit-step-add[data-column-id='s1']").click();
      await page.locator(".edit-menu").getByRole("button", { name: label, exact: true }).click();
      await page.locator(`[data-fact='${fact}']:focus`).waitFor({ state: "visible" });
      await page.keyboard.press("Enter");
      const pill = page.locator(`td.is-step-block[data-column-id='s1'] [data-fact='${fact}']`).last();
      await pill.hover();
      await page.locator(".rt-pill-remove").click();
      await page.waitForFunction(
        ([factName, seedText]) => {
          const model = document.getElementById("editor-model");
          const table = JSON.parse(model?.textContent || "{}").table;
          const column = table.columns.find((item) => item.id === "s1");
          const list = column[factName] || [];
          return !list.includes(seedText);
        },
        [fact, seed],
      );
    }

    await page.locator("td.is-step-block[data-column-id='s1']").first().hover();
    await page.locator(".edit-step-add[data-column-id='s1']").click();
    await page.locator(".edit-menu").getByRole("button", { name: "Time", exact: true }).click();
    const fact = page.locator("[data-fact='times']:focus");
    await fact.waitFor({ state: "visible" });
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const model = document.getElementById("editor-model");
      const table = JSON.parse(model?.textContent || "{}").table;
      const column = table.columns.find((item) => item.id === "s1");
      return !column.times || column.times.length === 0;
    });
  });

  it("puts the row x on the inside left and the step x on the top left", async () => {
    assert.ok(page);
    await openPan();
    const label = page.locator("tr[data-row-id='garlic'] th.rt-row-label");
    await label.hover();
    const rowX = page.locator("button.edit-x[data-row-id='garlic']");
    await rowX.waitFor({ state: "visible" });
    const labelBox = await label.boundingBox();
    const rowXBox = await rowX.boundingBox();
    assert.ok(labelBox && rowXBox);
    assert.ok(rowXBox.x < labelBox.x + labelBox.width / 2);
    assert.ok(rowXBox.x >= labelBox.x - 1);

    const cell = page.locator("td.is-step-block[data-column-id='s3']").first();
    await cell.hover();
    const stepX = page.locator("button.edit-x[data-column-id='s3']");
    await stepX.waitFor({ state: "visible" });
    const cellBox = await cell.boundingBox();
    const stepXBox = await stepX.boundingBox();
    assert.ok(cellBox && stepXBox);
    assert.ok(stepXBox.x < cellBox.x + 24);
    assert.ok(stepXBox.y < cellBox.y + 24);
  });

  it("shows a warning message only while the warning icon is hovered, clear of the hover bar", async () => {
    assert.ok(page);
    await openPan();
    const cell = page.locator("td.is-step-block[data-column-id='s1']").first();
    const box = await cell.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width - 3, box.y + 8);
    await page.locator(".edit-step-next[data-column-id='s1']").click();
    const warn = page.locator(".edit-warn").last();
    await warn.waitFor({ state: "visible" });
    const created = (await modelTable()).columns.find((column) => column.label === "");
    assert.ok(created);
    await page.locator(`td.is-step-block[data-column-id='${created.id}']`).first().hover();
    const bar = page.locator(".edit-hover-bar");
    await bar.waitFor({ state: "visible" });
    assert.equal(await rectsOverlap(warn, bar), false);
    const stepX = page.locator(`button.edit-x[data-column-id='${created.id}']`);
    if (await stepX.count()) assert.equal(await rectsOverlap(warn, stepX), false);
    assert.equal(await page.locator(".edit-warn-tip").count(), 0);
    await warn.hover();
    const tip = page.locator(".edit-warn-tip");
    await tip.waitFor({ state: "visible" });
    assert.match(await tip.innerText(), /header/i);
    await page.mouse.move(box.x + 40, box.y + box.height / 2);
    await tip.waitFor({ state: "hidden" });
  });

  it("adds and deletes prep, note, and storage rows from the row border", async () => {
    assert.ok(page);
    await openPan();
    const label = page.locator("tr[data-row-id='oil'] th.rt-row-label");
    const box = await label.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 8, box.y + 2);
    await page.locator(".edit-row-add").click();
    await page.locator(".edit-menu").getByRole("button", { name: "Prep", exact: true }).click();
    const prep = page.locator("tr[data-kind='prep'] .rt-prep-text:focus");
    await prep.waitFor({ state: "visible" });
    await page.keyboard.type("Dice the onion");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const model = document.getElementById("editor-model");
      return Boolean(model && model.textContent && model.textContent.includes("Dice the onion"));
    });

    const prepRow = page.locator("tr[data-kind='prep']").first();
    const prepBox = await prepRow.boundingBox();
    assert.ok(prepBox);
    await page.mouse.move(prepBox.x + 12, prepBox.y + prepBox.height - 1);
    await page.locator(".edit-row-add").click();
    await page.locator(".edit-menu").getByRole("button", { name: "Note", exact: true }).click();
    await page.locator("tr[data-kind='notes'] .rt-prep-text:focus").waitFor({ state: "visible" });
    await page.keyboard.type("Rest");
    await page.keyboard.press("Enter");

    const noteRow = page.locator("tr[data-kind='notes']").first();
    const noteBox = await noteRow.boundingBox();
    assert.ok(noteBox);
    await page.mouse.move(noteBox.x + 12, noteBox.y + noteBox.height - 1);
    await page.locator(".edit-row-add").click();
    await page.locator(".edit-menu").getByRole("button", { name: "Storage", exact: true }).click();
    await page.locator("tr[data-kind='storage'] .rt-prep-text:focus").waitFor({ state: "visible" });
    await page.keyboard.type("Chill");
    await page.keyboard.press("Enter");

    const table = await modelTable();
    assert.equal(table.rows.some((row) => row.kind === "prep" && row.phase !== "storage" && row.label === "Dice the onion"), true);
    assert.equal(table.rows.some((row) => row.kind === "note" && row.label === "Rest"), true);
    assert.equal(table.rows.some((row) => row.kind === "prep" && row.phase === "storage" && row.label === "Chill"), true);

    const storage = page.locator("tr[data-kind='storage']").first();
    await storage.hover();
    const storageId = await storage.getAttribute("data-row-id");
    const remove = page.locator(`button.edit-x[data-row-id='${storageId}']`);
    await remove.waitFor({ state: "visible" });
    await remove.click();
    await page.locator(`tr[data-row-id='${storageId}']`).waitFor({ state: "detached" });
    assert.equal((await modelTable()).rows.some((row) => row.id === storageId), false);
  });

  it("shows a row ghost and an empty target row while an ingredient is dragged", async () => {
    assert.ok(page);
    await openPan();
    const name = page.locator("tr[data-row-id='bread'] .rt-name");
    const box = await name.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 8, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 8, box.y - 80, { steps: 8 });
    const ghost = page.locator("#edit-row-ghost");
    await ghost.waitFor({ state: "visible" });
    const ghostBox = await ghost.boundingBox();
    assert.ok(ghostBox);
    assert.ok(Math.abs(ghostBox.x - (box.x + 20)) < 80);
    assert.equal(await page.locator("tr.edit-row-slot").count(), 1);
    await page.mouse.up();
    await ghost.waitFor({ state: "detached" });
    assert.equal(await page.locator("tr.edit-row-slot").count(), 0);
  });

  it("previews an edge drag before the row joins the step", async () => {
    assert.ok(page);
    await openPan();
    const cell = page.locator("td.is-step-block[data-column-id='s1']").first();
    await cell.hover();
    const handle = page.locator("#edit-hover .edit-edge[data-edge='bottom']");
    const box = await handle.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 50, { steps: 6 });
    await page.locator("tr[data-row-id='onion'] th.rt-row-label.is-drop-target").waitFor({ state: "visible" });
    assert.equal(await page.locator("tr[data-row-id='onion'].is-drop-target").count(), 0);
    assert.equal(await page.locator("td.is-step-block[data-column-id='s1'].is-step-preview").count(), 0);
    const before = await modelTable();
    assert.equal(before.columns.find((column) => column.id === "s1").ingredientRowIds.includes("onion"), false);
    await page.mouse.up();
    await page.waitForFunction(() => {
      const model = document.getElementById("editor-model");
      const table = JSON.parse(model?.textContent || "{}").table;
      return table.columns.find((column) => column.id === "s1").ingredientRowIds.includes("onion");
    });
  });

  it("previews a step move and reorders the step on drop", async () => {
    assert.ok(page);
    await openPan();
    const instruction = page.locator("td.is-step-block[data-column-id='s2'] .rt-step-instruction");
    const box = await instruction.boundingBox();
    assert.ok(box);
    const start = await modelTable();
    const before = start.columns.map((column) => column.id);
    await page.mouse.move(box.x + 10, box.y + 8);
    await page.mouse.down();
    const next = await page.locator("td.is-step-block[data-column-id='s3']").first().boundingBox();
    assert.ok(next);
    await page.mouse.move(next.x + next.width / 2 + 12, box.y + 8, { steps: 10 });
    await page.locator(".edit-step-slot").waitFor({ state: "visible" });
    await page.mouse.up();
    await page.locator(".edit-step-slot").waitFor({ state: "detached" });
    const after = (await modelTable()).columns.map((column) => column.id);
    assert.notDeepEqual(after, before);
    assert.equal(after.includes("s2"), true);
    const from = before.indexOf("s2");
    const to = after.indexOf("s2");
    assert.ok(to > from);
  });
});
