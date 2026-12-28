
// Failing repros and guards for editor round 5.
// Base: 5b47769 (v0.12.0).
// Tests that assert still-broken behavior fail on 5b47769. Guards assert behavior that is right on
// 5b47769 and must stay right. No API calls: fixtures only.
//
// Scope agreed for this round:
//  1. Ingredient rows drag from anywhere in the name cell, like steps drag from anywhere in the step cell.
//  2. Prep/note/storage rows show their PREP/NOTE/KEEP label when made and after editing; the edit box
//     stays at the text's height. Reordering those rows is NOT required (left out).
//  3. The edge-drag highlight extends left from the step's column to the ingredient cell or the next
//     step to the left, whichever is farther right.
//  4. Moving "Saute veggies 5-6 min" to after "Puree half soup & corn" must not stretch "Stir in flour".
//  5. The temporary column of a step move pushes the existing columns aside.
//  6. Border above the cell above "Shred chicken". When a step is added directly below the bacon,
//     keep the border on the top of the neighboring cell to its right (that step shares
//     an ingredient with the next step to the right).
//  7. Extra step height only while hovered, when the buttons are shown and there is no room.
//  8. The table is only as wide as its columns; the right-edge fade only when there is more to scroll.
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

describe("editor round 5 repros", { timeout: 600000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r5-"));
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

  /** @param {number} x @param {number} y */
  async function elementAt(x, y) {
    return p().evaluate(
      ([x, y]) => {
        const el = document.elementFromPoint(x, y);
        if (!el) return { desc: "none", cursor: "" };
        return {
          desc: el.tagName.toLowerCase() + (el.className ? "." + String(el.className).trim().replace(/\s+/g, ".") : ""),
          cursor: getComputedStyle(el).cursor,
        };
      },
      [x, y],
    );
  }

  async function editing() {
    return p()
      .locator("[contenteditable='true']")
      .evaluateAll((els) => els.map((e) => e.className + ":" + JSON.stringify((e.textContent || "").trim())));
  }

  // ================================================================ 1. ingredient row drag

  /**
   * Points inside an ingredient's name cell: on the name, on the total, and on blank padding.
   * @param {string} rowId
   */
  async function labelPoints(rowId) {
    const th = await boxOf("tr[data-row-id='" + rowId + "'] th.rt-row-label");
    const name = await boxOf("tr[data-row-id='" + rowId + "'] .rt-name");
    const totalLoc = p().locator("tr[data-row-id='" + rowId + "'] .rt-total");
    const total = (await totalLoc.count()) ? await totalLoc.first().boundingBox() : null;
    /** @type {{ spot: string, x: number, y: number }[]} */
    const pts = [
      { spot: "name (works today)", x: name.x + 6, y: name.y + name.height / 2 },
      { spot: "blank padding above the text", x: th.x + 50, y: th.y + 5 },
      { spot: "blank padding below the text", x: th.x + 50, y: th.y + th.height - 5 },
      { spot: "blank padding left of the text", x: th.x + 5, y: th.y + th.height / 2 },
    ];
    if (total) pts.splice(1, 0, { spot: "total amount", x: total.x + total.width / 2, y: total.y + total.height / 2 });
    return { th, pts };
  }

  it("starts an ingredient row drag from anywhere in the ingredient's name cell, like a step drag", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, recipeName, rowId, targetId] of [
      [pan.id, "Pan dinner", "oil", "bread"],
      [pan.id, "Pan dinner", "garlic", "oil"],
      [chowder.id, "Chicken Corn Chowder", "ing_onion", "ing_corn"],
    ]) {
      await open(recipeId);
      const { pts } = await labelPoints(rowId);
      for (const pt of pts) {
        await open(recipeId);
        const hit = await elementAt(pt.x, pt.y);
        const target = await boxOf("tr[data-row-id='" + targetId + "'] th.rt-row-label");
        await pg.mouse.move(pt.x, pt.y);
        await pg.mouse.down();
        await pg.mouse.move(pt.x, pt.y + (target.y > pt.y ? 12 : -12), { steps: 3 });
        await pg.mouse.move(target.x + 60, target.y + target.height / 2, { steps: 8 });
        await pg.waitForTimeout(250);
        const ghost = await pg.locator("#edit-row-ghost").count();
        const slot = await pg.locator("tr.edit-row-slot").count();
        await pg.mouse.up();
        await pg.waitForTimeout(250);
        const started = ghost > 0 || slot > 0;
        console.log("# " + recipeName + " " + rowId + " drag from " + pt.spot + " (" + hit.desc + "): ghost " + ghost + ", temporary row " + slot);
        if (!started) {
          failures.push(
            recipeName + ": dragging " + rowId + " from the " + pt.spot + " of its name cell (pressed on " + hit.desc + ") did not start a row drag (no ghost, no temporary row)",
          );
        }
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("opens text editing on a click without movement anywhere in the ingredient's name cell", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, recipeName, rowId] of [
      [pan.id, "Pan dinner", "oil"],
      [chowder.id, "Chicken Corn Chowder", "ing_onion"],
    ]) {
      await open(recipeId);
      const { pts } = await labelPoints(rowId);
      for (const pt of pts) {
        await open(recipeId);
        const hit = await elementAt(pt.x, pt.y);
        await pg.mouse.click(pt.x, pt.y);
        await pg.waitForTimeout(250);
        const ed = await editing();
        console.log("# " + recipeName + " " + rowId + " click on " + pt.spot + " (" + hit.desc + "): editing " + JSON.stringify(ed));
        if (!ed.length) {
          failures.push(
            recipeName + ": a click without movement on the " + pt.spot + " of " + rowId + "'s name cell (on " + hit.desc + ") did not open text editing",
          );
        }
        await pg.keyboard.press("Escape");
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("shows the text cursor over editable name/total text and grab cursor over blank ingredient cell space", async () => {
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, recipeName, rowId] of [
      [pan.id, "Pan dinner", "oil"],
      [chowder.id, "Chicken Corn Chowder", "ing_potatoes"],
    ]) {
      await open(recipeId);
      const { pts } = await labelPoints(rowId);
      /** @type {string[]} */
      const bad = [];
      for (const pt of pts) {
        const hit = await elementAt(pt.x, pt.y);
        const isText = hit.desc.includes("rt-name") || hit.desc.includes("rt-total");
        const want = isText ? "text" : "grab";
        if (hit.cursor !== want) bad.push(pt.spot + " (" + hit.desc + ") cursor " + hit.cursor + " (want " + want + ")");
      }
      const step = await boxOf("td.is-step-block .rt-step-block");
      const stepHit = await elementAt(step.x + 4, step.y + step.height - 4);
      console.log("# " + recipeName + " " + rowId + ": " + bad.length + " spots with wrong cursor; step blank area " + stepHit.desc + " cursor " + stepHit.cursor);
      if (bad.length) failures.push(recipeName + " " + rowId + ": unexpected cursors: " + bad.join("; "));
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("guard: the ingredient row x still deletes its row, and pressing on it does not start a drag", async () => {
    const pg = p();
    await open(pan.id);
    const th = await boxOf("tr[data-row-id='onion'] th.rt-row-label");
    await pg.mouse.move(th.x + th.width / 2, th.y + th.height / 2);
    await pg.waitForTimeout(300);
    const xb = await boxOf("button.edit-x[data-row-id='onion']");
    await pg.mouse.move(xb.x + xb.width / 2, xb.y + xb.height / 2);
    await pg.mouse.down();
    await pg.mouse.move(xb.x + xb.width / 2, xb.y + xb.height / 2 + 50, { steps: 6 });
    await pg.waitForTimeout(200);
    const ghost = await pg.locator("#edit-row-ghost").count();
    await pg.mouse.up();
    await pg.waitForTimeout(250);
    assert.equal(ghost, 0, "pressing and moving on the row x should not start a row drag");
    await open(pan.id);
    const th2 = await boxOf("tr[data-row-id='onion'] th.rt-row-label");
    await pg.mouse.move(th2.x + th2.width / 2, th2.y + th2.height / 2);
    await pg.waitForTimeout(300);
    await pg.locator("button.edit-x[data-row-id='onion']").click();
    await pg.waitForTimeout(300);
    const ids = (await modelTable()).rows.map((/** @type {{ id: string }} */ r) => r.id);
    assert.equal(ids.includes("onion"), false, "clicking the row x should delete the onion row; rows now " + ids.join(","));
  });

  // ================================================================ 2. prep / note / storage rows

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

  async function bandState() {
    return p().evaluate(() =>
      [...document.querySelectorAll("#editor tr.rt-row--prep")].map((tr) => {
        const tag = tr.querySelector(".rt-prep-tag");
        const tagVisible = tag instanceof HTMLElement && tag.getClientRects().length > 0 && getComputedStyle(tag).visibility !== "hidden";
        return {
          kind: tr.getAttribute("data-kind") || "",
          tag: tag ? (tag.textContent || "").trim() : "",
          tagVisible,
          text: (tr.textContent || "").replace(/\s+/g, " ").trim(),
        };
      }),
    );
  }

  /** @param {string} kind */
  async function bandOf(kind) {
    return (await bandState()).find((b) => "tr[data-kind='" + b.kind + "']" === kindSel[kind]);
  }

  it("shows the PREP, NOTE or KEEP label while a new prep, note or storage row is being made", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const kind of KINDS) {
      await open(pan.id);
      await startTypedRow(kind);
      const during = await bandOf(kind);
      console.log("# new " + kind + " row while first editing: " + JSON.stringify(during));
      if (!during || !during.tagVisible || during.tag !== kindTag[kind]) {
        failures.push(
          "new " + kind + " row: the " + kindTag[kind] + " label is not shown while the row is first being made (row shows " + JSON.stringify(during ? during.text : null) + ")",
        );
      }
      await pg.keyboard.type("Some text");
      await pg.keyboard.press("Enter");
      await pg.waitForTimeout(300);
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("keeps the PREP, NOTE or KEEP label after editing the row's text", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const kind of KINDS) {
      await open(pan.id);
      await startTypedRow(kind);
      await pg.keyboard.type("First text");
      await pg.keyboard.press("Enter");
      await pg.waitForTimeout(300);
      const sel = kindSel[kind];
      /** @param {string} when */
      const check = async (when) => {
        const b = await bandOf(kind);
        console.log("# " + kind + " " + when + ": " + JSON.stringify(b));
        if (!b || !b.tagVisible || b.tag !== kindTag[kind]) {
          failures.push(kind + " row: the " + kindTag[kind] + " label is gone " + when + " (row shows " + JSON.stringify(b ? b.text : null) + ")");
        }
      };
      await check("after it was created");
      await pg.locator(sel + " .rt-prep-text").first().click();
      await pg.waitForTimeout(200);
      await pg.keyboard.press("End");
      await pg.keyboard.type(" changed");
      await pg.keyboard.press("Enter");
      await pg.waitForTimeout(300);
      await check("after editing its text and pressing Enter");
      await pg.locator(sel + " .rt-prep-text").first().click();
      await pg.waitForTimeout(200);
      await pg.keyboard.press("End");
      await pg.keyboard.type(" again");
      await pg.mouse.click(1700, 1050);
      await pg.waitForTimeout(300);
      await check("after editing its text and clicking outside");
      await pg.locator(sel + " .rt-prep-text").first().click();
      await pg.waitForTimeout(200);
      await pg.mouse.click(1700, 1050);
      await pg.waitForTimeout(300);
      await check("after clicking into its text and clicking outside without changing it");
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("keeps the editing box of a prep, note or storage row at the text's height", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const kind of KINDS) {
      await open(pan.id);
      await startTypedRow(kind);
      await pg.keyboard.type("Some text");
      const sel = kindSel[kind];
      const measure = () =>
        pg.evaluate((s) => {
          const tr = document.querySelector(s);
          const ed = tr?.querySelector("[contenteditable='true']");
          if (!tr || !ed) return null;
          const rr = tr.getBoundingClientRect();
          const er = ed.getBoundingClientRect();
          const cs = getComputedStyle(ed);
          const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3;
          return { rowH: rr.height, editH: er.height, lineH: lh };
        }, sel);
      const fresh = await measure();
      await pg.keyboard.press("Enter");
      await pg.waitForTimeout(300);
      await pg.locator(sel + " .rt-prep-text").first().click();
      await pg.waitForTimeout(200);
      const again = await measure();
      for (const [when, m] of [
        ["while the row is first being made", fresh],
        ["when editing it again", again],
      ]) {
        console.log("# " + kind + " edit box " + when + ": " + JSON.stringify(m));
        if (!m) {
          failures.push(kind + ": no editing box " + when);
          continue;
        }
        // In place at the text's height: no taller than about two text lines, and clearly shorter than the row.
        if (m.editH > m.lineH + 12) {
          failures.push(
            kind + " row: the editing box is " + r0(m.editH) + "px tall " + when + ", in a " + r0(m.rowH) + "px row (text line " + r0(m.lineH) + "px); it should stay at the text's height",
          );
        }
      }
      await pg.keyboard.press("Escape");
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 3. edge-drag highlight

  async function occupancy() {
    return p().evaluate(() => {
      const rows = [...document.querySelectorAll("#editor tr[data-kind='ingredient']")];
      /** @type {({ step: string, left: number, right: number } | null)[][]} */
      const occ = rows.map(() => []);
      rows.forEach((tr, ri) => {
        let ci = 0;
        for (const c of tr.children) {
          while (occ[ri][ci]) ci++;
          const rs = Number(c.getAttribute("rowspan") || 1);
          const cs = Number(c.getAttribute("colspan") || 1);
          const r = c.getBoundingClientRect();
          const w = r.width / cs;
          for (let dr = 0; dr < rs; dr++) {
            for (let dc = 0; dc < cs; dc++) {
              if (!occ[ri + dr]) continue;
              occ[ri + dr][ci + dc] = {
                step: c.classList.contains("is-step-block") ? c.getAttribute("data-column-id") || "step" : "",
                left: r.left + dc * w,
                right: r.left + (dc + 1) * w,
              };
            }
          }
          ci += cs;
        }
      });
      return {
        rows: rows.map((tr) => {
          const r = tr.getBoundingClientRect();
          return { id: tr.getAttribute("data-row-id") || "", top: r.top, bottom: r.bottom };
        }),
        occ,
      };
    });
  }

  /**
   * Drag a step's edge to a row and hold.
   * @param {string} recipeId @param {string} columnId @param {string} edge @param {string} targetRow
   */
  async function holdEdgeDrag(recipeId, columnId, edge, targetRow) {
    const pg = p();
    await open(recipeId);
    const before = await occupancy();
    const stepCol = before.occ.flat().find((c) => c && c.step === columnId);
    assert.ok(stepCol, "step " + columnId);
    await pg.locator("td.is-step-block[data-column-id='" + columnId + "']").first().hover();
    await pg.waitForTimeout(250);
    const hb = await boxOf(".edit-edge[data-edge='" + edge + "']");
    const tr = await boxOf("tr[data-row-id='" + targetRow + "']");
    await pg.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await pg.mouse.down();
    await pg.mouse.move(hb.x + hb.width / 2, tr.y + tr.height / 2, { steps: 10 });
    await pg.waitForTimeout(250);
    const marks = await pg.evaluate(() =>
      [...document.querySelectorAll(".edit-edge-preview")].map((n) => {
        const r = n.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }),
    );
    const labels = await pg.evaluate(() =>
      [...document.querySelectorAll("th.rt-row-label.is-drop-target")].map((n) => n.closest("tr")?.getAttribute("data-row-id") || ""),
    );
    return { before, stepCol, marks, labels };
  }

  it("extends the edge-drag highlight left from the step's column to the ingredient or the next step to the left", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, recipeName, columnId, edge, targetRow] of [
      [pan.id, "Pan dinner", "s4", "top", "onion"],
      [pan.id, "Pan dinner", "s3", "top", "oil"],
      [pan.id, "Pan dinner", "s1", "bottom", "garlic"],
      [chowder.id, "Chicken Corn Chowder", "col_shred", "top", "ing_flour"],
      [chowder.id, "Chicken Corn Chowder", "col_shred", "bottom", "ing_corn"],
      [chowder.id, "Chicken Corn Chowder", "col_bacon", "bottom", "ing_onion"],
    ]) {
      const { before, stepCol, marks, labels } = await holdEdgeDrag(recipeId, columnId, edge, targetRow);
      await pg.mouse.up();
      await pg.waitForTimeout(250);
      if (!marks.length) {
        failures.push(recipeName + ": dragging the " + edge + " edge of " + columnId + " to " + targetRow + " showed no highlight");
        continue;
      }
      for (const m of marks) {
        const midY = (m.top + m.bottom) / 2;
        const ri = before.rows.findIndex((r) => midY >= r.top && midY <= r.bottom);
        if (ri < 0) continue;
        const row = before.rows[ri];
        const cells = before.occ[ri];
        const labelRight = cells[0] ? cells[0].right : 0;
        const mid = (stepCol.left + stepCol.right) / 2;
        const stepIdx = cells.findIndex((c, i) => i > 0 && c && c.left - 1 <= mid && mid <= c.right + 1);
        // Walk left: stop at the ingredient cell, or at the right border of the nearest step to the left on this row.
        let expectedLeft = labelRight;
        let stop = "ingredient cell";
        for (let k = stepIdx - 1; k >= 1; k--) {
          const c = cells[k];
          if (c && c.step && c.step !== columnId) {
            expectedLeft = c.right;
            stop = "step " + c.step;
            break;
          }
        }
        const desc = recipeName + ": " + columnId + " " + edge + " edge dragged to " + targetRow + ", row " + row.id;
        const ok = Math.abs(m.left - expectedLeft) <= 3 && Math.abs(m.right - stepCol.right) <= 3;
        console.log("# " + desc + ": highlight x" + r0(m.left) + "-" + r0(m.right) + ", expected x" + r0(expectedLeft) + "-" + r0(stepCol.right) + " (left limit: " + stop + ")");
        if (!ok) {
          failures.push(
            desc + ": highlight spans x" + r0(m.left) + "-" + r0(m.right) + ", but should span x" + r0(expectedLeft) + "-" + r0(stepCol.right) + ", from the step's right edge left to the " + stop,
          );
        }
        if (!labels.includes(row.id)) failures.push(desc + ": the ingredient cell is not highlighted");
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 4. step move stretching another step

  async function visualCoverage() {
    return p().evaluate(() => {
      const rows = [...document.querySelectorAll("#editor tr[data-kind='ingredient']")];
      /** @type {Record<string, string[]>} */
      const out = {};
      for (const c of document.querySelectorAll("#editor td.is-step-block")) {
        const start = rows.indexOf(/** @type {HTMLTableRowElement} */ (c.closest("tr")));
        const span = Number(c.getAttribute("rowspan") || 1);
        const id = c.getAttribute("data-column-id") || "";
        out[id] = [...(out[id] || []), ...rows.slice(start, start + span).map((r) => r.getAttribute("data-row-id") || "")];
      }
      return out;
    });
  }

  async function columnOrder() {
    const t = await modelTable();
    return t.columns
      .slice()
      .sort((/** @type {{ index: number }} */ a, /** @type {{ index: number }} */ b) => a.index - b.index)
      .map((/** @type {{ id: string }} */ c) => c.id);
  }

  /**
   * Drag one step to the left or right half of another step, and hold.
   * @param {string} recipeId @param {string} from @param {string} to @param {string} side
   */
  async function holdStepMove(recipeId, from, to, side) {
    const pg = p();
    await open(recipeId);
    const txt = await boxOf("td.is-step-block[data-column-id='" + from + "'] .rt-step-instruction");
    const n = await boxOf("td.is-step-block[data-column-id='" + to + "']");
    const sx = txt.x + txt.width / 2;
    const sy = txt.y + txt.height / 2;
    await pg.mouse.move(sx, sy);
    await pg.mouse.down();
    await pg.mouse.move(sx + (side === "left" ? -10 : 10), sy, { steps: 3 });
    await pg.mouse.move(side === "left" ? n.x + n.width * 0.25 : n.x + n.width * 0.75, n.y + Math.min(n.height / 2, 60), { steps: 12 });
    await pg.waitForTimeout(300);
  }

  it("does not stretch Stir in flour over all ingredients when Saute veggies moves to after Puree half soup", async () => {
    const pg = p();
    await open(chowder.id);
    const flourBefore = [...new Set((await visualCoverage()).col_flour || [])];
    const orderBefore = await columnOrder();
    await holdStepMove(chowder.id, "col_saute", "col_puree", "right");
    await pg.mouse.up();
    await pg.waitForTimeout(400);
    const table = await modelTable();
    const orderAfter = await columnOrder();
    const flourAfter = [...new Set((await visualCoverage()).col_flour || [])];
    const rowsAfter = table.rows.filter((/** @type {{ kind: string }} */ r) => r.kind === "ingredient").map((/** @type {{ id: string }} */ r) => r.id);
    const moved = orderAfter.join(",") !== orderBefore.join(",");
    const extra = flourAfter.filter((id) => !flourBefore.includes(id));
    const reason = ((await pg.locator("#edit-reason").textContent()) || "").trim();
    console.log(
      "# step order before " + orderBefore.join(",") + " / after " + orderAfter.join(",") + "; moved=" + moved + "; rows after: " + rowsAfter.join(",") +
        "; Stir in flour covers before [" + flourBefore.join(" ") + "] after [" + flourAfter.join(" ") + "]; reason " + JSON.stringify(reason),
    );
    assert.deepEqual(
      extra,
      [],
      "after moving Saute veggies to after Puree half soup (move " + (moved ? "happened" : "was prevented") + "), Stir in flour visually extends over " +
        extra.length + " rows it did not cover before: " + extra.join(", ") + ". It covered [" + flourBefore.join(" ") + "] and now covers [" + flourAfter.join(" ") + "]",
    );
  });

  // ================================================================ 5. temporary column of a step move

  it("opens a gap that pushes the existing columns aside for the temporary column of a step move", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, recipeName, from, to, side] of [
      [chowder.id, "Chicken Corn Chowder", "col_saute", "col_puree", "right"],
      [pan.id, "Pan dinner", "s3", "s1", "left"],
      [pan.id, "Pan dinner", "s2", "s4", "right"],
    ]) {
      await open(recipeId);
      const widthBefore = (await boxOf("#editor table")).width;
      await holdStepMove(recipeId, from, to, side);
      const m = await pg.evaluate(() => {
        const slot = document.querySelector(".edit-step-slot");
        if (!slot) return null;
        const sr = slot.getBoundingClientRect();
        const cols = [...document.querySelectorAll("#editor col")].map((c, i) => {
          const r = c.getBoundingClientRect();
          return { id: "col" + i, left: r.left, right: r.right };
        });
        const overlaps = cols
          .filter((c) => Math.min(sr.right, c.right) - Math.max(sr.left, c.left) > 3)
          .map((c) => c.id + " x" + Math.round(c.left) + "-" + Math.round(c.right));
        return {
          slot: { left: sr.left, right: sr.right },
          overlaps,
          tableWidth: document.querySelector("#editor table")?.getBoundingClientRect().width || 0,
        };
      });
      await pg.mouse.up();
      await pg.waitForTimeout(300);
      const desc = recipeName + ": moving " + from + " to the " + side + " of " + to;
      if (!m) {
        failures.push(desc + ": no temporary column shown");
        continue;
      }
      console.log(
        "# " + desc + ": temporary column x" + r0(m.slot.left) + "-" + r0(m.slot.right) + ", overlaps " + m.overlaps.length + " existing columns [" + m.overlaps.join("; ") + "], table width " + r0(widthBefore) + " -> " + r0(m.tableWidth),
      );
      if (m.overlaps.length) {
        failures.push(
          desc + ": the temporary column (x" + r0(m.slot.left) + "-" + r0(m.slot.right) + ") is drawn over existing columns [" + m.overlaps.join("; ") + "] instead of pushing them aside; table width " + r0(widthBefore) + " -> " + r0(m.tableWidth),
        );
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 6. borders

  /**
   * Every horizontal line painted at the bottom of ingredient row rowId, with the x-range it covers
   * (same measurement as the round 4 repros).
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

  /** Horizontal lines painted at the top of ingredient row rowId. @param {string} rowId */
  async function linesAboveRow(rowId) {
    const ids = await p().evaluate(() =>
      [...document.querySelectorAll("#editor tr[data-kind='ingredient']")].map((r) => r.getAttribute("data-row-id") || ""),
    );
    const i = ids.indexOf(rowId);
    assert.ok(i > 0, "row " + rowId + " is not below another ingredient row");
    return linesBelowRow(ids[i - 1]);
  }

  /**
   * @param {{ left: number, right: number }[]} lines
   * @param {{ x: number, width: number }} column
   */
  function lineCrossesColumn(lines, column) {
    const mid = column.x + column.width / 2;
    return lines.some((l) => l.left + 1 < mid && mid < l.right - 1);
  }

  const fmtLines = (/** @type {{ left: number, right: number, cls: string }[]} */ lines) =>
    lines.map((l) => r0(l.left) + "-" + r0(l.right) + " [" + l.cls + "]").join("; ") || "none";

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
  }

  /** @param {string} label */
  async function rowIdByLabel(label) {
    const table = await modelTable();
    const row = table.rows.find((/** @type {{ kind: string, label: string }} */ r) => r.kind === "ingredient" && String(r.label).trim() === label);
    assert.ok(row, "no ingredient row labelled " + label);
    return row.id;
  }

  /** Gap spots on one ingredient row. @param {string} rowId */
  async function gapSpotsOnRow(rowId) {
    return p().evaluate((rowId) => {
      /** @type {{ x: number, y: number }[]} */
      const out = [];
      const rows = [...document.querySelectorAll("#editor tr[data-kind='ingredient']")];
      [...document.querySelectorAll("#editor td.is-gap:not(.is-step-block)")].forEach((g) => {
        const r = g.getBoundingClientRect();
        const cs = Number(g.getAttribute("colspan") || 1);
        const rs = Number(g.getAttribute("rowspan") || 1);
        const start = rows.indexOf(/** @type {HTMLTableRowElement} */ (g.closest("tr")));
        for (let rr = 0; rr < rs; rr++) {
          const rowEl = rows[start + rr];
          if (!rowEl || rowEl.getAttribute("data-row-id") !== rowId) continue;
          const rb = rowEl.getBoundingClientRect();
          for (let s = 0; s < cs; s++) out.push({ x: r.left + ((s + 0.5) * r.width) / cs, y: rb.top + rb.height / 2 });
        }
      });
      return out;
    }, rowId);
  }

  it("draws a border above the cell above Shred chicken in Chicken Corn Chowder", async () => {
    await open(chowder.id);
    const shred = await boxOf("td.is-step-block[data-column-id='col_shred']");
    // The cell above Shred chicken starts on the onion row, the row below bacon.
    const above = await linesAboveRow("ing_onion");
    console.log("# lines above the onion row: " + fmtLines(above) + "; shred column x" + r0(shred.x) + "-" + r0(shred.x + shred.width));
    assert.equal(
      lineCrossesColumn(above, shred),
      true,
      "the cell above Shred chicken is part of the step to its right, so it should have a border above it (between the bacon row and the onion row in the Shred chicken column). Lines there: " + fmtLines(above),
    );
  });

  it("keeps the top border, and draws no bottom border, on the neighboring cell to the right, and copies Shred chicken's bottom border left, when a step is added directly below the bacon row, in the Shred chicken column", async () => {
    const pg = p();
    await open(chowder.id);
    const shred = await boxOf("td.is-step-block[data-column-id='col_shred']");
    const spots = await gapSpotsOnRow("ing_onion");
    const spot = spots.find((s) => s.x > shred.x && s.x < shred.x + shred.width);
    assert.ok(spot, "no gap spot on the onion row in the Shred chicken column");
    const before = (await modelTable()).columns.map((/** @type {{ id: string }} */ c) => c.id);
    await pg.mouse.move(5, 1080);
    await pg.mouse.move(spot.x, spot.y);
    await pg.waitForTimeout(200);
    await pg.locator(".edit-gap-add").click();
    await pg.waitForTimeout(300);
    await pg.keyboard.type("New step");
    await pg.keyboard.press("Enter");
    await pg.waitForTimeout(300);
    await pg.mouse.move(1700, 1080);
    await pg.waitForTimeout(200);
    const created = (await modelTable()).columns.find((/** @type {{ id: string }} */ c) => !before.includes(c.id));
    assert.ok(created, "a new step should be added");
    const nb = await boxOf("td.is-step-block[data-column-id='" + created.id + "']");
    const puree = await boxOf("td.is-step-block[data-column-id='col_puree']");
    const below = await linesBelowRow("ing_onion");
    const aboveNew = await linesAboveRow("ing_onion");
    console.log("# step added below bacon row: lines below the onion row " + fmtLines(below) + "; above " + fmtLines(aboveNew));
    assert.equal(lineCrossesColumn(below, nb), true, "bottom border of the new step should stay");
    assert.equal(lineCrossesColumn(aboveNew, nb), true, "top border of the new step should stay");
    // Adding a step there should keep the border on the top of the neighboring cell
    // to its right, since that step shares an ingredient with the next step to the right.
    // Round 5 fix 2: it still shows a border on the bottom of the cell to the right
    // when it shouldn't, and a border at the bottom of the cell below Shred chicken.
    const gapRight = { x: nb.x + nb.width, width: puree.x - (nb.x + nb.width) };
    assert.ok(gapRight.width > 2, "no neighboring cell to the right of the new step");
    const shredNow = await boxOf("td.is-step-block[data-column-id='col_shred']");
    const belowChicken = await linesBelowRow("ing_chicken");
    console.log(
      "# step added below bacon row: neighbor to the right x" + r0(gapRight.x) + "-" + r0(gapRight.x + gapRight.width) +
        "; lines below the chicken row " + fmtLines(belowChicken) + "; Shred chicken now x" + r0(shredNow.x) + "-" + r0(shredNow.x + shredNow.width),
    );
    /** @type {string[]} */
    const failures = [];
    if (!lineCrossesColumn(aboveNew, gapRight)) {
      failures.push(
        "the neighboring cell to the right of the new step should keep the border on its top, between the bacon row and the onion row (x" + r0(gapRight.x) + "-" + r0(gapRight.x + gapRight.width) + "). Lines above the onion row: " + fmtLines(aboveNew),
      );
    }
    if (lineCrossesColumn(below, gapRight)) {
      failures.push(
        "the neighboring cell to the right of the new step has a border on its bottom, between the onion row and the garlic row (x" + r0(gapRight.x) + "-" + r0(gapRight.x + gapRight.width) + "), which it should not. Lines below the onion row: " + fmtLines(below),
      );
    }
    // The empty cell on the chicken row directly left of Shred chicken copies
    // Shred chicken's bottom edge, because that step ends on this row.
    if (!lineCrossesColumn(belowChicken, nb)) {
      failures.push(
        "the empty cell on the chicken row directly left of Shred chicken is missing the bottom border copied from Shred chicken (x" + r0(nb.x) + "-" + r0(nb.x + nb.width) + "). Lines below the chicken row: " + fmtLines(belowChicken),
      );
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("guard: draws no loose border across empty space after adding bacon and onion below Crisp bacon", async () => {
    await open(chowder.id);
    await addIngredientRow("ing_bacon", "bottom", "bacon");
    await addIngredientRow("ing_onion", "top", "onion");
    const addedOnion = await rowIdByLabel("onion");
    const baconCol = await boxOf("td.is-step-block[data-column-id='col_bacon']");
    const lines = await linesBelowRow(addedOnion);
    // The added "onion" row is linked to Saute, so Saute starts on that row.
    // Flour and the later steps still start on onion, diced, so their tops stay
    // below the added onion row.
    for (const id of ["col_flour", "col_simmer", "col_puree", "col_combine"]) {
      const col = await boxOf("td.is-step-block[data-column-id='" + id + "']");
      assert.equal(lineCrossesColumn(lines, col), true, "top border of " + id + " should stay. Lines: " + fmtLines(lines));
    }
    const sauteCol = await boxOf("td.is-step-block[data-column-id='col_saute']");
    assert.equal(lineCrossesColumn(lines, sauteCol), false, "Saute continues through onion, diced, so it has no bottom on the added onion row. Lines: " + fmtLines(lines));
    const addedBacon = await rowIdByLabel("bacon");
    const underAddedBacon = await linesBelowRow(addedBacon);
    assert.equal(lineCrossesColumn(underAddedBacon, baconCol), true, "bottom border of Crisp bacon should stay under the added bacon row");
    assert.equal(lineCrossesColumn(underAddedBacon, sauteCol), true, "top border of Saute should stay above the added onion row");
  });

  it("guard: keeps the line directly under Crisp bacon and the borders around steps", async () => {
    await open(chowder.id);
    const baconCol = await boxOf("td.is-step-block[data-column-id='col_bacon']");
    const underBacon = await linesBelowRow("ing_bacon");
    assert.equal(lineCrossesColumn(underBacon, baconCol), true, "bottom border of Crisp bacon should stay");
    for (const [row, id, what] of [
      ["ing_pepper", "col_saute", "bottom border of Saute veggies"],
      ["ing_flour", "col_flour", "bottom border of Stir in flour"],
      ["ing_black_pepper", "col_simmer", "bottom border of Simmer soup"],
      ["ing_chicken", "col_shred", "bottom border of Shred chicken"],
      ["ing_corn", "col_puree", "bottom border of Puree"],
      ["ing_parsley", "col_combine", "bottom border of Combine"],
    ]) {
      const col = await boxOf("td.is-step-block[data-column-id='" + id + "']");
      const lines = await linesBelowRow(row);
      assert.equal(lineCrossesColumn(lines, col), true, what + " should stay. Lines: " + fmtLines(lines));
    }
    const shred = await boxOf("td.is-step-block[data-column-id='col_shred']");
    const aboveShred = await linesAboveRow("ing_chicken");
    assert.equal(lineCrossesColumn(aboveShred, shred), true, "top border of Shred chicken should stay");

    await open(pan.id);
    const garlicCol = await boxOf("td.is-step-block[data-column-id='s3']");
    const toastCol = await boxOf("td.is-step-block[data-column-id='s4']");
    const onionCol = await boxOf("td.is-step-block[data-column-id='s2']");
    const belowOnion = await linesBelowRow("onion");
    assert.equal(lineCrossesColumn(belowOnion, garlicCol), true, "top border of Cook garlic should stay");
    assert.equal(lineCrossesColumn(belowOnion, onionCol), true, "bottom border of Cook onion should stay");
    assert.equal(lineCrossesColumn(belowOnion, toastCol), false, "no loose border over the Toast column at the bottom of the onion row");
    const belowGarlic = await linesBelowRow("garlic");
    assert.equal(lineCrossesColumn(belowGarlic, toastCol), true, "top border of Toast should stay");
  });

  // ================================================================ 7. extra height only when needed

  async function tableHeight() {
    return (await boxOf("#editor table")).height;
  }

  it("keeps the unhovered table heights from before the extra step top padding", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, name] of [
      [pan.id, "Pan dinner"],
      [chowder.id, "Chicken Corn Chowder"],
    ]) {
      await open(recipeId);
      const h = await tableHeight();
      // Same-runner baseline: the editor table with hover-only step padding and cell growth cleared.
      const baseline = await pg.evaluate(() => {
        const table = document.querySelector("#editor table");
        if (!(table instanceof HTMLElement)) return 0;
        /** @type {{ cell: HTMLElement, height: string, pad: string }[]} */
        const saved = [];
        for (const cell of document.querySelectorAll("#editor td.is-step-block")) {
          if (!(cell instanceof HTMLElement)) continue;
          const block = cell.querySelector(".rt-step-block");
          saved.push({
            cell,
            height: cell.style.height,
            pad: block instanceof HTMLElement ? block.style.paddingTop : "",
          });
          cell.style.height = "";
          if (block instanceof HTMLElement) block.style.paddingTop = "";
        }
        const height = table.getBoundingClientRect().height;
        for (const item of saved) {
          item.cell.style.height = item.height;
          const block = item.cell.querySelector(".rt-step-block");
          if (block instanceof HTMLElement) block.style.paddingTop = item.pad;
        }
        return height;
      });
      console.log("# " + name + " unhovered table height " + r0(h) + "px, without extra step top padding " + r0(baseline) + "px");
      if (!(baseline > 0) || Math.abs(h - baseline) > 3) {
        failures.push(name + ": unhovered table is " + r0(h) + "px tall, but was " + r0(baseline) + "px without the extra step top padding");
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("keeps the Parallel, x and + buttons off the step text while a step is hovered", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, name, ids] of [
      [pan.id, "Pan dinner", ["s1", "s2", "s3", "s4", "s5"]],
      [chowder.id, "Chicken Corn Chowder", ["col_bacon", "col_saute", "col_flour", "col_simmer", "col_shred", "col_puree", "col_combine", "col_serve"]],
    ]) {
      for (const id of ids) {
        await open(recipeId);
        await pg.locator("td.is-step-block[data-column-id='" + id + "']").first().hover();
        await pg.waitForTimeout(300);
        const m = await pg.evaluate((cid) => {
          const cell = document.querySelector("td.is-step-block[data-column-id='" + cid + "']");
          if (!cell) return null;
          /** @type {{ k: string, r: DOMRect }[]} */
          const btns = [];
          for (const [k, sel] of [
            ["Parallel", ".edit-parallel[data-column-id='" + cid + "']"],
            ["x", "#edit-hover .edit-x[data-column-id='" + cid + "']"],
            ["+", ".edit-step-add[data-column-id='" + cid + "']"],
          ]) {
            const e = document.querySelector(sel);
            if (!(e instanceof HTMLElement) || !e.getClientRects().length) continue;
            const cs = getComputedStyle(e);
            if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
            btns.push({ k, r: e.getBoundingClientRect() });
          }
          /** @type {{ text: string, r: DOMRect }[]} */
          const texts = [];
          const w = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          let n;
          while ((n = w.nextNode())) {
            if (!n.textContent?.trim()) continue;
            const rg = document.createRange();
            rg.selectNodeContents(n);
            for (const rc of rg.getClientRects()) texts.push({ text: n.textContent.trim(), r: rc });
          }
          /** @type {string[]} */
          const hits = [];
          for (const b of btns) for (const t of texts) if (t.r.left < b.r.right && t.r.right > b.r.left && t.r.top < b.r.bottom && t.r.bottom > b.r.top) hits.push(b.k + "/" + t.text);
          return { buttons: btns.map((b) => b.k), hits, cellH: cell.getBoundingClientRect().height };
        }, id);
        if (!m) continue;
        console.log("# " + name + " " + id + " hovered: cell " + r0(m.cellH) + "px, buttons [" + m.buttons.join(" ") + "], overlaps [" + m.hits.join("; ") + "]");
        if (m.hits.length) failures.push(name + " " + id + ": on hover these buttons cover step text: " + m.hits.join("; "));
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 8. table width and fade

  async function wrapState() {
    return p().evaluate(() => {
      const table = document.querySelector("#editor table");
      const wrap = document.querySelector("#editor .rt-table-wrap");
      const scroll = document.querySelector("#editor .rt-table-scroll");
      if (!table || !wrap || !scroll) return null;
      const after = getComputedStyle(wrap, "::after");
      const fadeShown = after.content !== "none" && after.display !== "none" && Number(after.opacity) > 0.05 && parseFloat(after.width) > 0;
      return {
        tableW: table.getBoundingClientRect().width,
        wrapW: wrap.getBoundingClientRect().width,
        scrollW: scroll.scrollWidth,
        clientW: scroll.clientWidth,
        fadeShown,
        fade: after.content + " opacity " + after.opacity + " width " + after.width,
      };
    });
  }

  it("makes the table only as wide as its columns when it fits on the page", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const vw of [1800, 1200]) {
      for (const [recipeId, name] of [[pan.id, "Pan dinner"], [chowder.id, "Chicken Corn Chowder"]]) {
        await open(recipeId);
        await pg.setViewportSize({ width: vw, height: 1100 });
        await pg.waitForTimeout(200);
        const m = await wrapState();
        assert.ok(m, "no table wrap");
        if (m.tableW > m.clientW + 1) continue; // wider than the page: covered by the scroll test
        console.log("# " + vw + "px " + name + ": table " + r0(m.tableW) + "px, wrap " + r0(m.wrapW) + "px");
        if (m.wrapW > m.tableW + 6) {
          failures.push(vw + "px wide page, " + name + ": the table frame is " + r0(m.wrapW) + "px wide but the columns are only " + r0(m.tableW) + "px");
        }
      }
    }
    await pg.setViewportSize({ width: 1800, height: 1100 });
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  it("shows the right-edge fade only while there is more table to scroll to", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const vw of [1800, 900]) {
      for (const [recipeId, name] of [[pan.id, "Pan dinner"], [chowder.id, "Chicken Corn Chowder"]]) {
        await open(recipeId);
        await pg.setViewportSize({ width: vw, height: 1100 });
        await pg.waitForTimeout(250);
        const m = await wrapState();
        assert.ok(m, "no table wrap");
        const more = m.scrollW > m.clientW + 1;
        console.log("# " + vw + "px " + name + ": scroll " + m.scrollW + "/" + m.clientW + ", more to scroll=" + more + ", fade " + (m.fadeShown ? "shown" : "hidden"));
        if (!more && m.fadeShown) failures.push(vw + "px wide page, " + name + ": the fade shows although the whole table fits (scroll " + m.scrollW + "/" + m.clientW + ")");
        if (more && !m.fadeShown) failures.push(vw + "px wide page, " + name + ": the fade is missing although there is more table to scroll to");
        if (more) {
          await pg.evaluate(() => {
            const s = document.querySelector("#editor .rt-table-scroll");
            if (s) {
              s.scrollLeft = 99999;
              s.dispatchEvent(new Event("scroll"));
            }
          });
          await pg.waitForTimeout(350);
          const end = await wrapState();
          console.log("# " + vw + "px " + name + " scrolled to end: fade " + (end?.fadeShown ? "shown" : "hidden"));
          if (end?.fadeShown) failures.push(vw + "px wide page, " + name + ": the fade still shows when scrolled to the end");
        }
      }
    }
    await pg.setViewportSize({ width: 1800, height: 1100 });
    assert.deepEqual(failures, [], failures.join("\n"));
  });
});
