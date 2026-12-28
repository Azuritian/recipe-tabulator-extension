// Failing repro for editor round 7, fix 2 of 2 (chosen behavior after testing 4c37d2b).
// Base: 4c37d2b (v0.12.0).
// On 4c37d2b the addRange warning is gone, but clicking straight from a changed inline text edit
// onto another editable text commits the first edit and does NOT open the second one; it takes a
// second click. Each case here asserts behavior that is still wrong on 4c37d2b, so it fails there.
// No API calls: fixtures only.
//
// For each case: open the Pan dinner editor, click the oil name, replace its text with
// "olive oil", then click directly onto a second editable text without pressing Enter:
//   1. the onion ingredient name (.rt-name)
//   2. the Cook garlic step instruction (.rt-step-instruction)
// Pass requires all three, per case:
//   a. zero console warnings/errors matching /addRange|isn't in document/i
//   b. the first edit ("olive oil") is committed to the table
//   c. the second clicked text is immediately open for inline editing: the re-rendered second
//      node has contenteditable="true" and is document.activeElement.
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

/** @type {import('playwright').BrowserContext | null} */
let context = null;
/** @type {import('playwright').Page | null} */
let page = null;
let extensionId = "";
let userData = "";
/** @type {string[]} */
let consoleLog = [];

/** @returns {import('playwright').Page} */
function p() {
  assert.ok(page);
  return page;
}

describe("editor round 7 part 2 repros", { timeout: 600000 }, () => {
  before(async () => {
    userData = await mkdtemp(path.join(tmpdir(), "rt-edit-r7p2-"));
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
    }, [pan]);
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.setViewportSize({ width: 1800, height: 1100 });
    page.on("console", (msg) => consoleLog.push(msg.type() + ": " + msg.text()));
    page.on("pageerror", (err) => consoleLog.push("pageerror: " + err.message));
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
    await pg.goto("chrome-extension://" + extensionId + "/edit/edit.html?id=" + encodeURIComponent(pan.id), { waitUntil: "load" });
    await pg.locator("#done-edit").waitFor({ timeout: 10000 });
    await pg.locator("#editor tr[data-kind='ingredient']").first().waitFor({ timeout: 10000 });
    await park();
  }

  const oilSel = "#editor tr[data-row-id='oil'] .rt-name";

  for (const [secondSel, secondName] of [
    ["#editor tr[data-row-id='onion'] .rt-name", "onion name"],
    ["#editor td[data-column-id='s3'] .rt-step-instruction", "Cook garlic instruction"],
  ]) {
    it("opens the " + secondName + " when clicking straight onto it from the changed oil name", async () => {
      const pg = p();
      await openEditor();
      consoleLog = [];
      await pg.locator(oilSel).click();
      await pg.waitForTimeout(200);
      const started = await pg.evaluate(
        () => document.activeElement?.classList.contains("rt-name") && document.activeElement?.getAttribute("contenteditable") === "true",
      );
      assert.ok(started, "clicking the oil name should start its inline edit");
      // beginTextEdit selects the whole text, so typing replaces "oil".
      await pg.keyboard.type("olive oil");
      await pg.waitForTimeout(100);
      const typed = await pg.evaluate((sel) => (document.querySelector(sel)?.textContent || "").trim(), oilSel);
      assert.equal(typed, "olive oil", "typing should replace the selected oil name with olive oil before leaving it");

      await pg.locator(secondSel).click();
      await pg.waitForTimeout(500);

      const state = await pg.evaluate(
        ([oil, second]) => {
          const node = document.querySelector(second);
          const active = document.activeElement;
          return {
            oil: (document.querySelector(oil)?.textContent || "").trim(),
            secondFound: !!node,
            secondEditable: node?.getAttribute("contenteditable") ?? null,
            secondIsActive: !!node && active === node,
            active: active ? active.tagName.toLowerCase() + "." + String(active.className).trim().replace(/\s+/g, ".") : "none",
            editing: [...document.querySelectorAll("#editor [contenteditable='true']")].map(
              (e) => e.className + ":" + (e.textContent || "").trim(),
            ),
          };
        },
        [oilSel, secondSel],
      );
      const warnings = consoleLog.filter((line) => /addRange|isn't in document/i.test(line));
      console.log(
        "# oil -> " + secondName + ": oil name now " + JSON.stringify(state.oil) + ", second contenteditable " +
          JSON.stringify(state.secondEditable) + ", second is activeElement " + state.secondIsActive + ", active " + state.active +
          ", editing nodes " + JSON.stringify(state.editing) + ", console " + JSON.stringify(consoleLog),
      );

      assert.ok(state.secondFound, "the " + secondName + " should still be in the table after the click");
      /** @type {string[]} */
      const failures = [];
      if (warnings.length) {
        failures.push("clicking from the changed oil name straight to the " + secondName + " logged " + JSON.stringify(warnings));
      }
      if (state.oil !== "olive oil") {
        failures.push("the oil name should be committed as \"olive oil\" after clicking the " + secondName + ", but it is " + JSON.stringify(state.oil));
      }
      if (state.secondEditable !== "true" || !state.secondIsActive) {
        failures.push(
          "clicking straight from the changed oil name onto the " + secondName + " should open it for inline editing, but its contenteditable is " +
            JSON.stringify(state.secondEditable) + " and document.activeElement is " + state.active +
            " (editing nodes " + JSON.stringify(state.editing) + ")",
        );
      }
      assert.deepEqual(failures, [], failures.join("\n"));
    });
  }
});
