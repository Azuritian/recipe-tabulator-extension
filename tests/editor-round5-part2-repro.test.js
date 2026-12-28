// Failing repros for editor round 5, fix 2 of 2.
// Base: 1b53aca (v0.12.0), round 5 fix 1 of 2.
// Every test here asserts behavior that is still wrong on 1b53aca, so each one fails there.
// No API calls: fixtures only.
//
// Scope agreed for this round:
//  1. The PREP, NOTE and KEEP labels are separate elements, never inside the editable text.
//  2. The temporary column of a step move is one column wide and pushes the other columns aside,
//     also when the drop is not next to the last step.
//  3. Editable text shows the text (I-beam) cursor; the cell area around it keeps the grab cursor.
//  4. Adding a step above "Shred chicken" (onion row, Shred chicken column): the cell to the right of
//     the new step keeps its top border but has no bottom border, and the empty cell on the chicken row
//     directly left of "Shred chicken" has no bottom border. (Asserted in tests/editor-round5-repro.test.js.)
//  5. A new ingredient row is linked by default to the closest step, so it stays where it was added
//     Adding one below "bacon, diced" links it to "Crisp bacon".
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

/** @returns {import('playwright').Page} */
function p() {
  assert.ok(page);
  return page;
}

const r0 = (/** @type {number} */ n) => Math.round(n);

describe("editor round 5 part 2 repros", { timeout: 600000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r5p2-"));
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

  // ================================================================ 1. PREP / NOTE / KEEP labels outside the edit box

  /** @param {"Prep" | "Note" | "Storage"} kind */
  async function startTypedRow(kind) {
    const pg = p();
    const box = await boxOf("tr[data-row-id='oil'] th.rt-row-label");
    await pg.mouse.move(5, 1080);
    await pg.mouse.move(box.x + 12, box.y + 2);
    await pg.locator(".edit-row-add").click();
    await pg.locator(".edit-menu").getByRole("button", { name: kind, exact: true }).click();
    await pg.waitForTimeout(300);
  }

  /** @type {Record<string, string>} */
  const kindSel = { Prep: "tr[data-kind='prep']", Note: "tr[data-kind='notes']", Storage: "tr[data-kind='storage']" };
  /** @type {Record<string, string>} */
  const kindTag = { Prep: "PREP", Note: "NOTE", Storage: "KEEP" };
  const KINDS = /** @type {const} */ (["Prep", "Note", "Storage"]);

  /** @param {string} kind */
  async function tagState(kind) {
    return p().evaluate((s) => {
      const tr = document.querySelector("#editor " + s);
      if (!tr) return null;
      const tag = tr.querySelector(".rt-prep-tag");
      const ed = tr.querySelector("[contenteditable='true']");
      const shown = (/** @type {Element | null} */ el) =>
        el instanceof HTMLElement && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
      const rr = tr.getBoundingClientRect();
      const er = ed ? ed.getBoundingClientRect() : null;
      const cs = ed ? getComputedStyle(ed) : null;
      return {
        tag: tag ? (tag.textContent || "").trim() : "",
        tagShown: shown(tag),
        tagInsideEditable: !!(tag && tag.closest("[contenteditable='true']")),
        tagEditable: tag instanceof HTMLElement ? tag.isContentEditable : false,
        tagParent: tag && tag.parentElement ? tag.parentElement.tagName.toLowerCase() + "." + String(tag.parentElement.className).trim() : "",
        editing: !!ed,
        editClass: ed ? String(ed.className) : "",
        editText: ed ? (ed.textContent || "").replace(/\u200b/g, "").trim() : "",
        rowH: rr.height,
        editH: er ? er.height : 0,
        lineH: cs ? parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3 : 0,
        rowText: (tr.textContent || "").replace(/\s+/g, " ").trim(),
      };
    }, kindSel[kind]);
  }

  it("keeps the PREP, NOTE and KEEP labels out of the editable text, so the type can never be edited", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const kind of KINDS) {
      const label = kindTag[kind];
      await open(pan.id);
      await startTypedRow(kind);
      /** @param {string} when @param {boolean} expectEditing */
      const check = async (when, expectEditing) => {
        const s = await tagState(kind);
        console.log("# " + kind + " " + when + ": " + JSON.stringify(s));
        if (!s) {
          failures.push(kind + " row: the row is missing " + when);
          return;
        }
        if (!s.tagShown || s.tag !== label) {
          failures.push(kind + " row: the " + label + " label is not shown " + when + " (row shows " + JSON.stringify(s.rowText) + ")");
        }
        if (s.tagInsideEditable || s.tagEditable) {
          failures.push(
            kind + " row: the " + label + " label is inside the editable text " + when + " (label parent " + s.tagParent + ", editing box " + s.editClass + "); it should be a separate element that cannot be edited",
          );
        }
        if (expectEditing && !s.editing) failures.push(kind + " row: no editing box " + when);
        if (expectEditing && s.editing && s.editH > s.lineH + 12) {
          failures.push(kind + " row: the editing box is " + r0(s.editH) + "px tall " + when + " (text line " + r0(s.lineH) + "px); it should stay at the text's height");
        }
      };
      await check("while the row is first being made", true);
      await pg.keyboard.type("Some text");
      await pg.keyboard.press("Enter");
      await pg.waitForTimeout(300);
      await check("after it was created", false);
      await pg.locator(kindSel[kind] + " .rt-prep-text").first().click();
      await pg.waitForTimeout(200);
      await check("while editing it again", true);
      await pg.keyboard.press("End");
      await pg.keyboard.type(" changed");
      await pg.keyboard.press("Enter");
      await pg.waitForTimeout(300);
      await check("after editing and pressing Enter", false);
      // Select everything in the edit box and delete it: the label must survive.
      await pg.locator(kindSel[kind] + " .rt-prep-text").first().click();
      await pg.waitForTimeout(200);
      await pg.keyboard.press("Control+a");
      await pg.keyboard.press("Backspace");
      await pg.waitForTimeout(200);
      await check("after selecting all text in the edit box and deleting it", true);
      await pg.mouse.click(1700, 1050);
      await pg.waitForTimeout(300);
      await check("after deleting the text and clicking outside", false);
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 2. one-column step-move drop slot

  /**
   * Drag one step to the left or right half of another step, and hold.
   * @param {string} recipeId @param {string} from @param {string} to @param {string} side
   */
  async function holdStepMove(recipeId, from, to, side) {
    const pg = p();
    await open(recipeId);
    const startSel = "td.is-step-block[data-column-id='" + from + "'] .rt-step-instruction";
    const targetSel = "td.is-step-block[data-column-id='" + to + "']";
    let txt = await boxOf(startSel);
    // Hover first so the step buttons can push the instruction down, then drag the live text box.
    // On a narrow column the unhovered instruction center can sit on the Parallel button.
    await pg.mouse.move(txt.x + txt.width / 2, txt.y + txt.height / 2);
    await pg.waitForTimeout(200);
    txt = await boxOf(startSel);
    const n = await boxOf(targetSel);
    const sx = txt.x + txt.width / 2;
    const sy = txt.y + txt.height / 2;
    await pg.mouse.move(sx, sy);
    await pg.mouse.down();
    await pg.mouse.move(sx + (side === "left" ? -10 : 10), sy, { steps: 3 });
    await pg.mouse.move(side === "left" ? n.x + n.width * 0.25 : n.x + n.width * 0.75, n.y + Math.min(n.height / 2, 60), { steps: 12 });
    await pg.waitForTimeout(300);
  }

  async function slotState() {
    return p().evaluate(() => {
      const slot = document.querySelector(".edit-step-slot");
      const steps = [...document.querySelectorAll("#editor td.is-step-block")].map((c) => {
        const r = c.getBoundingClientRect();
        return { id: c.getAttribute("data-column-id") || "", left: r.left, right: r.right };
      });
      if (!slot) return { slot: null, steps };
      const r = slot.getBoundingClientRect();
      return { slot: { left: r.left, right: r.right }, steps };
    });
  }

  it("opens a one-column temporary column that covers no other step when a step is dragged to a drop that is not beside the last step", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, recipeName, from, to, side] of [
      [pan.id, "Pan dinner", "s5", "s2", "left"],
      [pan.id, "Pan dinner", "s4", "s2", "left"],
      [pan.id, "Pan dinner", "s3", "s1", "right"],
      [pan.id, "Pan dinner", "s1", "s3", "left"],
      [pan.id, "Pan dinner", "s5", "s1", "right"],
      [chowder.id, "Chicken Corn Chowder", "col_serve", "col_bacon", "right"],
      [chowder.id, "Chicken Corn Chowder", "col_serve", "col_saute", "right"],
      [chowder.id, "Chicken Corn Chowder", "col_shred", "col_saute", "left"],
      [chowder.id, "Chicken Corn Chowder", "col_bacon", "col_saute", "left"],
      [chowder.id, "Chicken Corn Chowder", "col_combine", "col_flour", "left"],
    ]) {
      await open(recipeId);
      const srcW = (await boxOf("td.is-step-block[data-column-id='" + from + "']")).width;
      await holdStepMove(recipeId, from, to, side);
      const m = await slotState();
      await pg.mouse.up();
      await pg.waitForTimeout(300);
      const desc = recipeName + ": dragging " + from + " to the " + side + " of " + to;
      if (!m.slot) {
        failures.push(desc + ": no temporary column (.edit-step-slot) shown");
        continue;
      }
      const slot = m.slot;
      const w = slot.right - slot.left;
      const covered = m.steps
        .filter((c) => Math.min(slot.right, c.right) - Math.max(slot.left, c.left) > 3)
        .map((c) => c.id + " x" + r0(c.left) + "-" + r0(c.right));
      console.log(
        "# " + desc + ": temporary column x" + r0(slot.left) + "-" + r0(slot.right) + " w" + r0(w) + ", dragged step width " + r0(srcW) + ", covers " + (covered.join(", ") || "no step"),
      );
      if (Math.abs(w - srcW) > 25) {
        failures.push(
          desc + ": the temporary column is " + r0(w) + "px wide (x" + r0(slot.left) + "-" + r0(slot.right) + "), but the dragged step is " + r0(srcW) + "px wide; it should be one column wide",
        );
      }
      if (covered.length) {
        failures.push(desc + ": the temporary column (x" + r0(slot.left) + "-" + r0(slot.right) + ") covers step columns [" + covered.join("; ") + "] instead of pushing them aside");
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 3. text cursor on editable text

  it("shows the text cursor over editable text, and keeps the grab cursor on the cell around it", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    const textSel = [".rt-name", ".rt-total", ".rt-step-instruction", ".rt-prep-text", ".rt-amount", ".rt-step-fact", ".rt-tool-pill"];
    for (const [recipeId, recipeName] of [
      [pan.id, "Pan dinner"],
      [chowder.id, "Chicken Corn Chowder"],
    ]) {
      await open(recipeId);
      if (recipeId === pan.id) {
        // Pan dinner has no prep, note or storage row; add one so .rt-prep-text is on the page.
        await startTypedRow("Prep");
        await pg.keyboard.type("Prep text");
        await pg.keyboard.press("Enter");
        await pg.waitForTimeout(300);
        await pg.mouse.move(1700, 1080);
      }
      const m = await pg.evaluate(
        ([textSel]) => {
          /** @param {string} sel */
          const info = (sel) => {
            const els = [...document.querySelectorAll("#editor " + sel)];
            return { count: els.length, cursors: [...new Set(els.map((e) => getComputedStyle(e).cursor))] };
          };
          /** @type {Record<string, { count: number, cursors: string[] }>} */
          const out = {};
          for (const sel of [...textSel, "th.rt-row-label", "td.is-step-block"]) out[sel] = info(sel);
          return out;
        },
        [textSel],
      );
      console.log("# " + recipeName + " cursors: " + JSON.stringify(m));
      for (const sel of textSel) {
        const c = m[sel];
        if (!c.count) continue;
        const bad = c.cursors.filter((x) => x !== "text");
        if (bad.length) failures.push(recipeName + ": editable text " + sel + " (" + c.count + " on the page) has cursor " + bad.join("/") + ", should be text");
      }
      for (const sel of ["th.rt-row-label", "td.is-step-block"]) {
        const bad = m[sel].cursors.filter((x) => x !== "grab");
        if (bad.length) failures.push(recipeName + ": " + sel + " has cursor " + bad.join("/") + ", should stay grab");
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 5. new ingredient linked to the closest step

  /**
   * Every horizontal line painted at the bottom of ingredient row rowId, with the x-range it covers
   * (same measurement as the round 5 repros).
   * @param {string} rowId
   */
  async function linesBelowRow(rowId) {
    return p().evaluate((id) => {
      const rows = [...document.querySelectorAll("#editor tr[data-kind='ingredient']")];
      const index = rows.findIndex((r) => r.getAttribute("data-row-id") === id);
      if (index < 0) throw new Error("row not found: " + id);
      /** @param {string} w @param {string} s */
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
        if (end === index && visible(s.borderBottomWidth, s.borderBottomStyle)) lines.push({ left: r.left, right: r.right, cls: cell.className });
        if (start === index + 1 && visible(s.borderTopWidth, s.borderTopStyle)) lines.push({ left: r.left, right: r.right, cls: cell.className });
      }
      return lines;
    }, rowId);
  }

  const fmtLines = (/** @type {{ left: number, right: number, cls: string }[]} */ lines) =>
    lines.map((l) => r0(l.left) + "-" + r0(l.right) + " [" + l.cls + "]").join("; ") || "none";

  /** x-ranges inside [left, right] not covered by any line. */
  function uncovered(/** @type {{ left: number, right: number }[]} */ lines, left, right) {
    const segs = lines
      .map((l) => [Math.max(l.left, left), Math.min(l.right, right)])
      .filter(([a, b]) => b > a)
      .sort((a, b) => a[0] - b[0]);
    /** @type {string[]} */
    const gaps = [];
    let cursor = left;
    for (const [a, b] of segs) {
      if (a > cursor + 2) gaps.push(r0(cursor) + "-" + r0(a));
      cursor = Math.max(cursor, b);
    }
    if (right > cursor + 2) gaps.push(r0(cursor) + "-" + r0(right));
    return gaps;
  }

  /**
   * @param {string} anchorRow @param {"top" | "bottom"} edge @param {string} name
   */
  async function addIngredientRow(anchorRow, edge, name) {
    const pg = p();
    const box = await boxOf("tr[data-row-id='" + anchorRow + "'] th.rt-row-label");
    await pg.mouse.move(5, 1080);
    await pg.mouse.move(box.x + 40, edge === "top" ? box.y + 2 : box.y + box.height - 2);
    await pg.locator(".edit-row-add").click();
    await pg.locator(".edit-menu").getByRole("button", { name: "Ingredient", exact: true }).click();
    await pg.locator(".rt-name:focus").waitFor();
    await pg.keyboard.type(name);
    await pg.keyboard.press("Enter");
    await pg.waitForTimeout(300);
    await pg.mouse.move(1700, 1080);
    await pg.waitForTimeout(200);
  }

  const ingredientIds = async () =>
    p().evaluate(() => [...document.querySelectorAll("#editor tr[data-kind='ingredient']")].map((r) => r.getAttribute("data-row-id") || ""));

  it("links a new ingredient added below bacon, diced in Chicken Corn Chowder to Crisp bacon, keeps it there, and keeps the borders clean", async () => {
    await open(chowder.id);
    const baconCol = await boxOf("td.is-step-block[data-column-id='col_bacon']");
    const serveCol = await boxOf("td.is-step-block[data-column-id='col_serve']");
    await addIngredientRow("ing_bacon", "bottom", "test");
    const table = await modelTable();
    const added = table.rows.find((/** @type {{ kind: string, label: string }} */ r) => r.kind === "ingredient" && String(r.label).trim() === "test");
    assert.ok(added, "the new ingredient row 'test' should exist");
    const order = await ingredientIds();
    const linked = (added.cells || []).map((/** @type {{ columnId: string }} */ c) => c.columnId);
    const belowAdded = await linesBelowRow(added.id);
    const belowBacon = await linesBelowRow("ing_bacon");
    console.log("# added row cells " + JSON.stringify(linked) + "; order " + order.join(",") + "; below bacon " + fmtLines(belowBacon) + "; below added (above onion) " + fmtLines(belowAdded));
    /** @type {string[]} */
    const failures = [];
    if (!linked.includes("col_bacon")) {
      failures.push("the ingredient added below bacon, diced is linked to " + (linked.length ? linked.join(", ") : "no step") + "; it should be linked by default to bacon, diced's first-use step, Crisp bacon (col_bacon)");
    }
    const at = order.indexOf(added.id);
    if (order[at - 1] !== "ing_bacon" || order[at + 1] !== "ing_onion") {
      failures.push("the new ingredient is not directly below bacon, diced (order " + order.join(",") + ")");
    }
    // The line above onion, diced ran unbroken from the Crisp bacon column to the Garnish column before the insert.
    const gaps = uncovered(belowAdded, baconCol.x, serveCol.x);
    if (gaps.length) {
      failures.push("the border above onion, diced is broken in x-ranges " + gaps.join(", ") + " after adding the ingredient below bacon, diced. Lines: " + fmtLines(belowAdded));
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("links a new ingredient added at the top edge of onion, diced in Chicken Corn Chowder to the closest step and keeps it directly above onion, diced", async () => {
    await open(chowder.id);
    await addIngredientRow("ing_onion", "top", "test top");
    const table = await modelTable();
    const added = table.rows.find((/** @type {{ kind: string, label: string }} */ r) => r.kind === "ingredient" && String(r.label).trim() === "test top");
    assert.ok(added, "the new ingredient row 'test top' should exist");
    const order = await ingredientIds();
    const linked = (added.cells || []).map((/** @type {{ columnId: string }} */ c) => c.columnId);
    const belowAdded = await linesBelowRow(added.id);
    console.log("# added-above-onion row cells " + JSON.stringify(linked) + "; order " + order.join(",") + "; below added " + fmtLines(belowAdded));
    /** @type {string[]} */
    const failures = [];
    if (!linked.length) failures.push("the ingredient added at the top edge of onion, diced is linked to no step; it should be linked by default to the closest step");
    const at = order.indexOf(added.id);
    if (order[at + 1] !== "ing_onion" || order[at - 1] !== "ing_bacon") {
      failures.push("the new ingredient is not directly above onion, diced (order " + order.join(",") + ")");
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });
});
