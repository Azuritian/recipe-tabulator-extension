// Failing repros for editor round 6, fix 2 of 2 (the two issues found while verifying fix 1 of 2 at 01b2e9e).
// Base: 01b2e9e (v0.12.0).
// Every test here asserts behavior that is still wrong on 01b2e9e, so each one fails there.
// No API calls: fixtures only.
//
// Scope agreed for this round:
//  1. Dragging a step's top edge inward across more than 2 rows highlights every ingredient row being
//     removed and unlinks all of them on drop (on 01b2e9e, rowsUnlinkedByShrink keeps the listed row
//     just above the pointer when hoverIndex - start > 2).
//  2. The editor ingredient label column goes back to the normal viewer's width (168px), so the editor
//     table stays within 5px of the live same-runner width of its columns, while the ingredient row x
//     keeps its gap of at least 6px before the name and total.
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

const r1 = (/** @type {number} */ n) => Math.round(n * 10) / 10;

describe("editor round 6 part 2 repros", { timeout: 600000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r6p2-"));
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

  // ================================================================ 1. top-edge shrink across more than 2 rows

  it("highlights and removes all 3 ingredient rows crossed when a step's top edge is dragged inward to the 4th row", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    const col = "col_saute";
    for (const [target, crossed] of /** @type {const} */ ([
      ["ing_celery", ["ing_onion", "ing_garlic", "ing_carrots"]],
      ["ing_pepper", ["ing_onion", "ing_garlic", "ing_carrots", "ing_celery"]],
    ])) {
      await open(chowder.id);
      const before = (await modelTable()).columns.find((/** @type {{ id: string }} */ c) => c.id === col).ingredientRowIds || [];
      assert.deepEqual(before, ["ing_onion", "ing_garlic", "ing_carrots", "ing_celery", "ing_pepper"], "Saute veggies should start linked to its 5 ingredients");
      await pg.locator("td.is-step-block[data-column-id='" + col + "']").first().hover();
      await pg.waitForTimeout(200);
      const hb = await boxOf(".edit-edge[data-edge='top']");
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
      // Same highlight markers as tests/editor-round6-repro.test.js: th.rt-row-label.is-drop-target on the
      // row label and a .edit-edge-preview.is-drop-target box over the step; .is-step-preview counted too.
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
      const desc = "Saute veggies: dragging the top edge inward to " + target + " (crossing " + crossed.length + " rows)";
      console.log(
        "# " + desc + ": before [" + before.join(",") + "], highlighted rows [" + [...highlighted].join(",") + "] from " +
          JSON.stringify(marks.map((mk) => mk.tag + "." + mk.cls + (mk.row ? "@" + mk.row : ""))) + ", after [" + after.join(",") + "]",
      );
      const notHighlighted = crossed.filter((id) => !highlighted.has(id));
      if (notHighlighted.length) {
        failures.push(desc + ": [" + notHighlighted.join(",") + "] not highlighted while dragging (highlighted [" + [...highlighted].join(",") + "]); every crossed row [" + crossed.join(",") + "] should be highlighted");
      }
      const wronglyHighlighted = [...highlighted].filter((id) => !crossed.includes(/** @type {string} */ (id)));
      if (wronglyHighlighted.length) {
        failures.push(desc + ": [" + wronglyHighlighted.join(",") + "] highlighted while dragging; only the crossed rows [" + crossed.join(",") + "] should be highlighted");
      }
      const stillLinked = crossed.filter((id) => after.includes(id));
      if (stillLinked.length) {
        failures.push(desc + ": [" + stillLinked.join(",") + "] still linked to the step after the drop (step now [" + after.join(",") + "]); every crossed row [" + crossed.join(",") + "] should be unlinked");
      }
      const kept = before.filter((/** @type {string} */ id) => !crossed.includes(id) && !after.includes(id));
      if (kept.length) failures.push(desc + ": [" + kept.join(",") + "] were unlinked too; rows not crossed should stay on the step");
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ================================================================ 2. editor label column back to the viewer's 168px

  it("keeps the editor ingredient label column at the normal viewer's width and the editor table within 5px of its live column width, with the row x gap", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    const TOL = 5;
    for (const [recipeId, recipeName, rowIds] of /** @type {const} */ ([
      [pan.id, "Pan dinner", ["oil", "onion"]],
      [chowder.id, "Chicken Corn Chowder", ["ing_bacon", "ing_salt", "ing_corn"]],
    ])) {
      // Normal dashboard viewer.
      await pg.setViewportSize({ width: 1800, height: 1100 });
      await pg.goto("chrome-extension://" + extensionId + "/dashboard/dashboard.html?id=" + encodeURIComponent(recipeId), { waitUntil: "load" });
      await pg.locator("#detail-table-root table.rt-recipe-table").waitFor({ timeout: 10000 });
      await pg.waitForTimeout(300);
      const viewer = await pg.evaluate(() => {
        const t = document.querySelector("#detail-table-root table.rt-recipe-table");
        const th = t && t.querySelector("tbody th.rt-row-label");
        return { table: t ? t.getBoundingClientRect().width : 0, label: th ? th.getBoundingClientRect().width : 0 };
      });
      // Editor.
      await open(recipeId);
      const editor = await pg.evaluate(() => {
        const t = document.querySelector("#editor table");
        const th = t && t.querySelector("tbody th.rt-row-label");
        const cols = t ? [...t.querySelectorAll("col")] : [];
        const columns = cols.reduce((sum, col) => sum + col.getBoundingClientRect().width, 0);
        return {
          table: t ? t.getBoundingClientRect().width : 0,
          label: th ? th.getBoundingClientRect().width : 0,
          columns,
        };
      });
      assert.ok(viewer.label > 0 && editor.label > 0, recipeName + ": missing th.rt-row-label in the viewer or the editor");
      console.log(
        "# " + recipeName + ": viewer label column " + r1(viewer.label) + "px, editor label column " + r1(editor.label) + "px; editor table " +
          r1(editor.table) + "px (live columns " + r1(editor.columns) + "px); viewer table " + r1(viewer.table) + "px",
      );
      if (Math.abs(editor.label - viewer.label) > TOL) {
        failures.push(recipeName + ": the editor ingredient label column is " + r1(editor.label) + "px, " + r1(editor.label - viewer.label) + "px wider than the normal viewer's " + r1(viewer.label) + "px (tol " + TOL + "px)");
      }
      if (!(editor.columns > 0) || Math.abs(editor.table - editor.columns) > TOL) {
        failures.push(recipeName + ": the editor table is " + r1(editor.table) + "px wide, " + r1(editor.table - editor.columns) + "px wider than its live column width " + r1(editor.columns) + "px (tol " + TOL + "px)");
      }

      // The row x gap from tests/editor-round6-repro.test.js must stay at least 6px.
      for (const rowId of rowIds) {
        const th = await boxOf("#editor tr[data-row-id='" + rowId + "'] th.rt-row-label");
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
          };
        }, rowId);
        assert.ok(m && m.th && m.name, "missing row label for " + rowId);
        const where = recipeName + " " + rowId;
        if (!m.x) {
          failures.push(where + ": hovering the row did not show its x button");
          continue;
        }
        const nameGap = m.name.left - m.x.right;
        const totalGap = m.total ? m.total.left - m.x.right : null;
        console.log("# " + where + ": gap from row x to name " + r1(nameGap) + "px" + (totalGap === null ? "" : ", to total " + r1(totalGap) + "px"));
        if (m.x.left < m.th.left - 0.5 || m.x.right > m.th.right + 0.5 || m.x.top < m.th.top - 0.5 || m.x.bottom > m.th.bottom + 0.5) {
          failures.push(where + ": the row x is not contained inside the row label cell on both axes");
        }
        if (nameGap < 6) failures.push(where + ": the gap between the row x and the ingredient name is " + r1(nameGap) + "px; it should be at least 6px");
        if (totalGap !== null && totalGap < 6) failures.push(where + ": the gap between the row x and the ingredient total is " + r1(totalGap) + "px; it should be at least 6px");
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });
});
