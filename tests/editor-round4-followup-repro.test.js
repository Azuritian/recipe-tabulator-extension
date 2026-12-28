// Failing repros and guards for the editor round 4 follow-up (second fix).
// Base: 91e230c (v0.12.0).
// Tests that assert still-broken behavior fail on 91e230c. Guards assert behavior
// that is already right on 91e230c and must stay right. No API calls: fixtures only.
//
// Note: on this box the real X pointer can sit over the headed browser window.
// Taking a screenshot then sends a pointerleave from the real pointer, which ends
// CSS :hover. The hover checks below park the real pointer outside the window with
// xdotool when it is available, and skip the pixel check if hover was lost anyway.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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

/** Move the real X pointer to the bottom-right corner, outside the browser window. */
function parkRealPointer() {
  try {
    execFileSync("xdotool", ["mousemove", "1910", "1190"], { stdio: "ignore" });
  } catch {
    // No xdotool or no X display (for example headless): nothing to park.
  }
}

describe("editor round 4 follow-up repros", { timeout: 600000 }, () => {
  before(async () => {
    parkRealPointer();
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r4f-"));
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
    await pg.goto(`chrome-extension://${extensionId}/edit/edit.html?id=${encodeURIComponent(id)}`, {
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

  // ------------------------------------------- 1. blocked Parallel reason

  /**
   * Hover the blocked Parallel control of a step and measure whether the reason
   * text is actually painted: pixels in the reason's box that change when the
   * reason is hidden.
   * @param {string} recipeId
   * @param {string} columnId
   */
  async function reasonPaint(recipeId, columnId) {
    const pg = p();
    parkRealPointer();
    await open(recipeId);
    await pg.locator(`td.is-step-block[data-column-id='${columnId}']`).first().hover();
    await pg.waitForTimeout(250);
    const toggle = pg.locator(`.edit-parallel[data-column-id='${columnId}']`);
    assert.equal(await toggle.isDisabled(), true, `${columnId}: Parallel should be blocked`);
    const tb = await boxOf(`.edit-parallel[data-column-id='${columnId}']`);
    await pg.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
    await pg.waitForTimeout(300);
    const sel = `.edit-hover-reason[data-column-id='${columnId}']`;
    const reason = pg.locator(sel);
    assert.equal(await reason.count(), 1, `${columnId}: blocked Parallel should have a reason element`);
    const text = (await reason.textContent())?.trim() || "";
    const state = () =>
      pg.evaluate((s) => {
        const r = document.querySelector(s);
        return r ? getComputedStyle(r).display : "missing";
      }, sel);
    const rb = await reason.boundingBox();
    assert.ok(rb, `${columnId}: reason has no box`);
    const clip = {
      x: Math.floor(rb.x - 4),
      y: Math.floor(rb.y - 4),
      width: Math.ceil(rb.width + 8),
      height: Math.ceil(rb.height + 8),
    };
    const before = await state();
    const shown = await pg.screenshot({ clip });
    const afterShot = await state();
    await reason.evaluate((e) => e.style.setProperty("visibility", "hidden", "important"));
    await pg.waitForTimeout(80);
    const hidden = await pg.screenshot({ clip });
    const changed = await pg.evaluate(
      async ([a, b]) => {
        /** @param {string} d */
        const load = async (d) => {
          const img = new Image();
          img.src = "data:image/png;base64," + d;
          await img.decode();
          const c = document.createElement("canvas");
          c.width = img.width;
          c.height = img.height;
          const g = c.getContext("2d");
          assert2d(g);
          g.drawImage(img, 0, 0);
          return g.getImageData(0, 0, c.width, c.height).data;
          /** @param {CanvasRenderingContext2D | null} ctx */
          function assert2d(ctx) {
            if (!ctx) throw new Error("no 2d context");
          }
        };
        const A = await load(a);
        const B = await load(b);
        let n = 0;
        for (let i = 0; i < A.length; i += 4) {
          if (Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]) > 12) n++;
        }
        return n;
      },
      [shown.toString("base64"), hidden.toString("base64")],
    );
    return { text, changed, before, afterShot, area: clip.width * clip.height };
  }

  /**
   * @param {string} recipeId
   * @param {string[]} columnIds
   * @param {string} name
   */
  async function reasonsArePainted(recipeId, columnIds, name) {
    /** @type {string[]} */
    const failures = [];
    for (const id of columnIds) {
      const r = await reasonPaint(recipeId, id);
      const hoverKept = r.before === "block" && r.afterShot === "block";
      console.log(
        `# ${name} ${id}: reason ${JSON.stringify(r.text)} display ${r.before}/${r.afterShot}, pixels changed when hidden: ${r.changed} of ${r.area}`,
      );
      if (!hoverKept) {
        failures.push(`${name} ${id}: hover was lost before the screenshot (display ${r.before}/${r.afterShot}); cannot measure`);
      } else if (r.changed < 100) {
        failures.push(
          `${name} ${id}: hovering the blocked Parallel control does not paint the reason ${JSON.stringify(r.text)} (hiding it changed ${r.changed} pixels)`,
        );
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  }

  it("paints the blocked Parallel reason on top when hovering Parallel on Pan dinner's Warm oil, Cook onion and Plate", async () => {
    await reasonsArePainted(pan.id, ["s1", "s2", "s5"], "Pan dinner");
  });

  it("guard: paints the blocked Parallel reason on Chicken Corn Chowder steps", async () => {
    await reasonsArePainted(chowder.id, ["col_bacon", "col_flour", "col_shred", "col_serve"], "Chicken Corn Chowder");
  });

  // ------------------------------------- 2. table drawing during row drag

  /**
   * The table grid while a drag is in progress. For each row, lists which cell
   * covers each column; "EMPTY" means no cell covers that spot (a white gap).
   */
  async function gridDuringDrag() {
    return p().evaluate(() => {
      const table = document.querySelector("#editor table");
      if (!table) throw new Error("no table");
      const rows = [...table.querySelectorAll("tr")];
      const cols = table.querySelectorAll("col").length;
      /** @type {(string | undefined)[][]} */
      const occ = rows.map(() => []);
      rows.forEach((tr, ri) => {
        let ci = 0;
        for (const c of tr.children) {
          while (occ[ri][ci]) ci++;
          const rs = Number(c.getAttribute("rowspan") || 1);
          const cs = Number(c.getAttribute("colspan") || 1);
          const label = c.closest("tr")?.classList.contains("edit-row-slot")
            ? "slot"
            : c.tagName === "TH"
              ? "label"
              : c.getAttribute("data-column-id")
                ? "step:" + c.getAttribute("data-column-id")
                : "gap";
          for (let dr = 0; dr < rs; dr++) {
            for (let dc = 0; dc < cs; dc++) if (occ[ri + dr]) occ[ri + dr][ci + dc] = label;
          }
          ci += cs;
        }
      });
      return rows.map((tr, i) => ({
        row: tr.classList.contains("edit-row-slot") ? "SLOT" : tr.getAttribute("data-row-id") || "",
        cells: Array.from({ length: cols }, (_, k) => occ[i][k] || "EMPTY"),
      }));
    });
  }

  /**
   * Start dragging ingredient row `from` by its name and hold it over row `to`.
   * @param {string} from
   * @param {string} to
   */
  async function dragRowOver(from, to) {
    const pg = p();
    const a = await boxOf(`tr[data-row-id='${from}'] .rt-name`);
    const t = await boxOf(`tr[data-row-id='${to}'] th.rt-row-label`);
    await pg.mouse.move(a.x + 10, a.y + a.height / 2);
    await pg.mouse.down();
    await pg.mouse.move(a.x + 20, a.y + a.height / 2 + (t.y > a.y ? 10 : -10), { steps: 3 });
    await pg.mouse.move(t.x + 60, t.y + t.height / 2, { steps: 8 });
    await pg.waitForTimeout(250);
  }

  it("keeps the table drawn correctly, with no empty grid spots, while a row drag shows the temporary row", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, name, from, to] of [
      [pan.id, "Pan dinner", "oil", "bread"],
      [pan.id, "Pan dinner", "onion", "bread"],
      [pan.id, "Pan dinner", "garlic", "bread"],
      [pan.id, "Pan dinner", "bread", "oil"],
      [pan.id, "Pan dinner", "bread", "onion"],
      [pan.id, "Pan dinner", "garlic", "oil"],
      [chowder.id, "Chicken Corn Chowder", "ing_chicken", "ing_onion"],
      [chowder.id, "Chicken Corn Chowder", "ing_flour", "ing_corn"],
    ]) {
      await open(recipeId);
      const plateBefore = await pg
        .locator("td.is-step-block[data-column-id='s5'], td.is-step-block[data-column-id='col_serve']")
        .first()
        .boundingBox();
      await dragRowOver(from, to);
      const grid = await gridDuringDrag();
      const plateDuring = await pg
        .locator("td.is-step-block[data-column-id='s5'], td.is-step-block[data-column-id='col_serve']")
        .first()
        .boundingBox();
      await pg.mouse.up();
      await pg.waitForTimeout(200);
      const desc = `${name}: ${from} dragged over ${to}`;
      if (!grid.some((r) => r.row === "SLOT")) {
        failures.push(`${desc}: no temporary row shown`);
        continue;
      }
      const holes = [];
      for (const r of grid) {
        r.cells.forEach((c, k) => {
          if (c === "EMPTY") holes.push(`${r.row} col ${k}`);
        });
      }
      const plateShift =
        plateBefore && plateDuring ? Math.round(plateDuring.x - plateBefore.x) : NaN;
      console.log(`# ${desc}: rows [${grid.map((r) => r.row).join(" ")}], empty spots ${holes.length}, last-step shift ${plateShift}px`);
      if (holes.length) {
        failures.push(
          `${desc}: ${holes.length} grid spots are not covered by any cell while the temporary row is shown (${holes.join(", ")}); last step shifted ${plateShift}px`,
        );
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ------------------------------------------------ 3. row drag ghost

  /**
   * Geometry of a drag ghost and the cell it was cloned from.
   * @param {string} ghostSel
   * @param {string} sourceSel
   */
  async function ghostGeometry(ghostSel, sourceSel) {
    return p().evaluate(
      ([g, s]) => {
        const ghost = document.querySelector(g);
        const source = document.querySelector(s);
        if (!ghost || !source) return null;
        const clone = ghost.firstElementChild;
        if (!clone) return null;
        const gr = ghost.getBoundingClientRect();
        const cr = clone.getBoundingClientRect();
        const sr = source.getBoundingClientRect();
        /** @param {Element} rootEl */
        const texts = (rootEl) => {
          /** @type {{ text: string, left: number, right: number }[]} */
          const out = [];
          const w = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
          let n;
          while ((n = w.nextNode())) {
            if (!n.textContent?.trim()) continue;
            const rg = document.createRange();
            rg.selectNodeContents(n);
            for (const rc of rg.getClientRects()) out.push({ text: n.textContent.trim(), left: rc.left, right: rc.right });
          }
          return out;
        };
        const gt = texts(ghost);
        return {
          ghost: { left: gr.left, right: gr.right, width: gr.width },
          clone: { left: cr.left, right: cr.right, width: cr.width, tag: clone.tagName },
          source: { left: sr.left, width: sr.width },
          ghostTexts: gt,
          sourceTexts: texts(source),
          ghostText: ghost.textContent?.replace(/\s+/g, " ").trim() || "",
          sourceCells: source.tagName === "TR" ? source.children.length : 0,
        };
      },
      [ghostSel, sourceSel],
    );
  }

  it("shows the dragged row's ingredient name and amount uncut in the row drag ghost", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, name, from, to] of [
      [pan.id, "Pan dinner", "oil", "bread"],
      [pan.id, "Pan dinner", "bread", "oil"],
      [chowder.id, "Chicken Corn Chowder", "ing_chicken", "ing_onion"],
      [chowder.id, "Chicken Corn Chowder", "ing_bacon", "ing_onion"],
    ]) {
      await open(recipeId);
      const label = await pg.locator(`tr[data-row-id='${from}'] th.rt-row-label`).innerText();
      const [ingName, amount] = label.split("\n").map((s) => s.trim());
      await dragRowOver(from, to);
      const g = await ghostGeometry(".edit-row-ghost", `tr[data-row-id='${from}'] th.rt-row-label`);
      await pg.mouse.up();
      await pg.waitForTimeout(200);
      const desc = `${name}: dragging ${from} over ${to}`;
      if (!g) {
        failures.push(`${desc}: no row drag ghost`);
        continue;
      }
      const problems = [];
      if (ingName && !g.ghostText.includes(ingName)) problems.push(`ghost does not contain the name ${JSON.stringify(ingName)}`);
      if (amount && !g.ghostText.includes(amount)) problems.push(`ghost does not contain the amount ${JSON.stringify(amount)}`);
      // The cloned cell must fill the ghost; a table cell outside a table shrinks to its content.
      if (g.clone.width < g.ghost.width - 4) {
        problems.push(
          `the cloned cell is ${Math.round(g.clone.width)}px wide inside a ${Math.round(g.ghost.width)}px ghost, leaving an empty part`,
        );
      }
      // Text must keep its left inset from the cell edge, as in the table.
      const srcInset = Math.min(...g.sourceTexts.map((t) => t.left)) - g.source.left;
      const ghostInset = Math.min(...g.ghostTexts.map((t) => t.left)) - g.ghost.left;
      if (ghostInset < srcInset - 2) {
        problems.push(
          `text starts ${ghostInset.toFixed(1)}px from the ghost's left edge, but ${srcInset.toFixed(1)}px from the cell's left edge in the table`,
        );
      }
      for (const t of g.ghostTexts) {
        if (t.left < g.ghost.left + 1 || t.right > g.ghost.right - 1) {
          problems.push(`text ${JSON.stringify(t.text)} runs outside the ghost`);
        }
      }
      console.log(
        `# ${desc}: ghost ${Math.round(g.ghost.width)}px, clone ${Math.round(g.clone.width)}px, left inset ghost ${ghostInset.toFixed(1)}px vs table ${srcInset.toFixed(1)}px`,
      );
      if (problems.length) failures.push(`${desc}: ${problems.join("; ")}`);
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ----------------------------------------------- 4. step move ghost

  it("shows the full step cell with its text uncut in the step move ghost", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [id, target, dir] of [
      ["s3", "s1", "left"],
      ["s4", "s2", "left"],
      ["s1", "s3", "right"],
      ["s2", "s4", "right"],
    ]) {
      await open(pan.id);
      const txt = await boxOf(`td.is-step-block[data-column-id='${id}'] .rt-step-instruction`);
      const n = await boxOf(`td.is-step-block[data-column-id='${target}']`);
      const sx = txt.x + txt.width / 2;
      const sy = txt.y + txt.height / 2;
      await pg.mouse.move(sx, sy);
      await pg.mouse.down();
      await pg.mouse.move(sx + (dir === "left" ? -10 : 10), sy, { steps: 3 });
      await pg.mouse.move(n.x + n.width / 2, sy, { steps: 10 });
      await pg.waitForTimeout(300);
      const g = await ghostGeometry(".edit-step-ghost", `td.is-step-block[data-column-id='${id}']`);
      await pg.mouse.up();
      await pg.waitForTimeout(200);
      const desc = `moving step ${id} ${dir}`;
      if (!g) {
        failures.push(`${desc}: no step move ghost`);
        continue;
      }
      const problems = [];
      if (Math.abs(g.clone.width - g.source.width) > 2) {
        problems.push(
          `the cloned step cell is ${Math.round(g.clone.width)}px wide, but the step cell is ${Math.round(g.source.width)}px wide`,
        );
      }
      if (g.clone.right < g.ghost.right - 4) {
        problems.push(
          `the cloned step cell ends at ${Math.round(g.clone.right - g.ghost.left)}px inside a ${Math.round(g.ghost.width)}px ghost, leaving an empty white part on the right`,
        );
      }
      const srcText = g.sourceTexts.map((t) => t.text).join(" ");
      for (const t of g.sourceTexts) {
        if (!g.ghostText.includes(t.text)) problems.push(`ghost is missing ${JSON.stringify(t.text)}`);
      }
      for (const t of g.ghostTexts) {
        if (t.left < g.ghost.left + 1 || t.right > g.ghost.right - 1) {
          problems.push(`text ${JSON.stringify(t.text)} runs outside the ghost`);
        }
      }
      console.log(
        `# ${desc}: step cell ${Math.round(g.source.width)}px, ghost ${Math.round(g.ghost.width)}px, clone ${Math.round(g.clone.width)}px, text ${JSON.stringify(srcText)}`,
      );
      if (problems.length) failures.push(`${desc}: ${problems.join("; ")}`);
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ------------------------------------- 5. Parallel button over step name

  it("keeps the Parallel button off the step name on hover in narrow columns", async () => {
    const pg = p();
    /** @type {string[]} */
    const failures = [];
    for (const [recipeId, name, ids] of [
      [pan.id, "Pan dinner", ["s1", "s2", "s3", "s4", "s5"]],
      [chowder.id, "Chicken Corn Chowder", ["col_bacon", "col_shred", "col_saute", "col_flour"]],
    ]) {
      for (const id of ids) {
        await open(recipeId);
        await pg.locator(`td.is-step-block[data-column-id='${id}']`).first().hover();
        await pg.waitForTimeout(300);
        const m = await pg.evaluate((cid) => {
          const cell = document.querySelector(`td.is-step-block[data-column-id='${cid}']`);
          const par = document.querySelector(`.edit-parallel[data-column-id='${cid}']`);
          const ins = cell?.querySelector(".rt-step-instruction");
          if (!cell || !ins) return null;
          if (!(par instanceof HTMLElement) || !par.getClientRects().length) return { noButton: true };
          const pr = par.getBoundingClientRect();
          const rg = document.createRange();
          rg.selectNodeContents(ins);
          const lines = [...rg.getClientRects()];
          const hit = lines.filter((r) => r.left < pr.right && r.right > pr.left && r.top < pr.bottom && r.bottom > pr.top);
          return {
            noButton: false,
            text: ins.textContent?.trim() || "",
            cellWidth: Math.round(cell.getBoundingClientRect().width),
            overlap: hit.length,
            button: `${Math.round(pr.left)}-${Math.round(pr.right)} y${Math.round(pr.top)}-${Math.round(pr.bottom)}`,
            lines: lines.map((r) => `${Math.round(r.left)}-${Math.round(r.right)} y${Math.round(r.top)}-${Math.round(r.bottom)}`).join("; "),
          };
        }, id);
        if (!m) continue;
        if (m.noButton) continue;
        console.log(`# ${name} ${id} "${m.text}" cell ${m.cellWidth}px: Parallel button ${m.button}, name lines ${m.lines}, overlapping lines ${m.overlap}`);
        if (m.overlap) {
          failures.push(
            `${name} ${id}: on hover the Parallel button (${m.button}) covers the step name ${JSON.stringify(m.text)} (lines ${m.lines}) in a ${m.cellWidth}px column`,
          );
        }
      }
    }
    assert.deepEqual(failures, [], failures.join("\n"));
  });

  // ------------------------------------------- 6. guard: borders stay

  /**
   * Every horizontal line painted at the bottom of ingredient row `rowId`, with the
   * x-range it covers (same measurement as the round 4 repro).
   * @param {string} rowId
   */
  async function linesBelowRow(rowId) {
    return p().evaluate((id) => {
      const rows = [...document.querySelectorAll("#editor tr[data-kind='ingredient']")];
      const index = rows.findIndex((r) => r.getAttribute("data-row-id") === id);
      if (index < 0) throw new Error("row not found: " + id);
      /** @param {string} w @param {string} s */
      const visible = (w, s) => parseFloat(w) > 0 && s !== "none" && s !== "hidden";
      /** @type {{ left: number, right: number }[]} */
      const lines = [];
      for (const cell of document.querySelectorAll("#editor td.rt-cell")) {
        const tr = cell.closest("tr");
        const start = rows.indexOf(/** @type {HTMLTableRowElement} */ (tr));
        if (start < 0) continue;
        const span = Number(cell.getAttribute("rowspan") || 1);
        const end = start + span - 1;
        const s = getComputedStyle(cell);
        const r = cell.getBoundingClientRect();
        if (end === index && visible(s.borderBottomWidth, s.borderBottomStyle)) lines.push({ left: r.left, right: r.right });
        if (start === index + 1 && visible(s.borderTopWidth, s.borderTopStyle)) lines.push({ left: r.left, right: r.right });
      }
      return lines;
    }, rowId);
  }

  /**
   * @param {{ left: number, right: number }[]} lines
   * @param {{ x: number, width: number }} column
   */
  function lineCrossesColumn(lines, column) {
    const mid = column.x + column.width / 2;
    return lines.some((l) => l.left + 1 < mid && mid < l.right - 1);
  }

  /**
   * @param {string} anchorRow
   * @param {"top" | "bottom"} edge
   * @param {string} name
   */
  async function addIngredientRow(anchorRow, edge, name) {
    const pg = p();
    const box = await boxOf(`tr[data-row-id='${anchorRow}'] th.rt-row-label`);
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
    const row = table.rows.find((r) => r.kind === "ingredient" && String(r.label).trim() === label);
    assert.ok(row, "no ingredient row labelled " + label);
    return row.id;
  }

  it("guard: keeps the line directly under Crisp bacon and the borders around steps in Chicken Corn Chowder after adding bacon and onion", async () => {
    await open(chowder.id);
    await addIngredientRow("ing_bacon", "bottom", "bacon");
    await addIngredientRow("ing_onion", "top", "onion");
    const addedOnion = await rowIdByLabel("onion");
    const addedBacon = await rowIdByLabel("bacon");
    /** @param {string} id */
    const col = (id) => boxOf(`td.is-step-block[data-column-id='${id}']`);
    const baconCol = await col("col_bacon");
    const underBacon = await linesBelowRow("ing_bacon");
    const underAddedBacon = await linesBelowRow(addedBacon);
    console.log(
      `# under Crisp bacon row: ${underBacon.map((l) => Math.round(l.left) + "-" + Math.round(l.right)).join(", ")}; under added bacon row: ${underAddedBacon.map((l) => Math.round(l.left) + "-" + Math.round(l.right)).join(", ")}`,
    );
    assert.equal(
      lineCrossesColumn(underBacon, baconCol) || lineCrossesColumn(underAddedBacon, baconCol),
      true,
      "the line directly under Crisp bacon should stay",
    );
    // Borders around steps: bottoms of steps, and tops of steps that start lower.
    const belowAddedOnion = await linesBelowRow(addedOnion);
    const belowAddedBacon = await linesBelowRow(addedBacon);
    assert.equal(lineCrossesColumn(belowAddedBacon, await col("col_saute")), true, "top border of col_saute should stay");
    for (const id of ["col_flour", "col_simmer", "col_puree", "col_combine"]) {
      assert.equal(lineCrossesColumn(belowAddedOnion, await col(id)), true, `top border of ${id} should stay`);
    }
    const rows = (await modelTable()).rows.filter((r) => r.kind === "ingredient").map((r) => r.id);
    const lastRow = rows[rows.length - 1];
    const bottom = await linesBelowRow(lastRow);
    for (const id of ["col_serve"]) {
      assert.equal(lineCrossesColumn(bottom, await col(id)), true, `bottom border of ${id} should stay`);
    }
  });

  it("guard: keeps the line under Crisp bacon's step and the step borders in Pan dinner", async () => {
    await open(pan.id);
    // Bottom of Cook onion (onion row), top of Cook garlic, top of Toast (below garlic row).
    const onionCol = await boxOf("td.is-step-block[data-column-id='s2']");
    const garlicCol = await boxOf("td.is-step-block[data-column-id='s3']");
    const toastCol = await boxOf("td.is-step-block[data-column-id='s4']");
    const belowOnion = await linesBelowRow("onion");
    assert.equal(lineCrossesColumn(belowOnion, onionCol), true, "bottom border of Cook onion should stay");
    assert.equal(lineCrossesColumn(belowOnion, garlicCol), true, "top border of Cook garlic should stay");
    const belowGarlic = await linesBelowRow("garlic");
    assert.equal(lineCrossesColumn(belowGarlic, toastCol), true, "top border of Toast should stay");
    const belowBread = await linesBelowRow("bread");
    assert.equal(lineCrossesColumn(belowBread, toastCol), true, "bottom border of Toast should stay");
    const plateCol = await boxOf("td.is-step-block[data-column-id='s5']");
    assert.equal(lineCrossesColumn(belowBread, plateCol), true, "bottom border of Plate should stay");
  });

  // ------------------------------------------- 7. guard: edge cursors

  it("guard: shows a vertical resize cursor on a step's top and bottom edge handles", async () => {
    const pg = p();
    await open(pan.id);
    for (const id of ["s1", "s2", "s4"]) {
      await pg.mouse.move(5, 1080);
      await pg.locator(`td.is-step-block[data-column-id='${id}']`).first().hover();
      await pg.waitForTimeout(200);
      for (const edge of ["top", "bottom"]) {
        const hb = await boxOf(`.edit-edge[data-edge='${edge}']`);
        const cursor = await pg.evaluate(
          ([x, y]) => {
            const el = document.elementFromPoint(x, y);
            return el ? `${el.className}: ${getComputedStyle(el).cursor}` : "none";
          },
          [hb.x + hb.width / 2, hb.y + hb.height / 2],
        );
        assert.match(cursor, /: (ns-resize|row-resize)$/, `${id} ${edge} edge cursor should be vertical resize, got ${cursor}`);
      }
    }
  });
});
