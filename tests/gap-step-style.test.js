import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { renderRecipeTableHtml } from "../lib/table/render.js";
import { ingredientGrid } from "./helpers/html-grid.js";

/**
 * A blank (gap) cell keeps the step fill and never draws a left border.
 * Top and bottom edges follow the declarative right-to-left rule: a gap
 * draws a 2px step line on an edge only when it carries draw-top or
 * draw-bottom. The CSS cascade is resolved from shared/shell.css by class
 * list (simple compound selectors only; rules with pseudo-classes or
 * combinators are skipped). Right edge: an open gap hides it by design.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "shared", "shell.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

const SIDES = ["top", "right", "bottom", "left"];

function parseRules(source) {
  const rules = [];
  let order = 0;
  for (const m of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = m[2]
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const i = d.indexOf(":");
        return [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim().replace(/\s*!important$/, "")];
      });
    for (const sel of m[1].split(",")) {
      const s = sel.trim();
      if (!/^(\.[A-Za-z0-9_-]+)+$/.test(s)) continue; // compound class selectors only
      rules.push({ classes: s.slice(1).split("."), specificity: s.split(".").length - 1, order: order++, decls });
    }
  }
  return rules;
}
const RULES = parseRules(css);

function borderParts(value) {
  const v = value.trim();
  if (v === "0" || v === "none") return { width: "0", style: "none", color: "" };
  if (v === "hidden") return { width: "0", style: "hidden", color: "" };
  const width = (v.match(/^[\d.]+px|\b[\d.]+px\b/) || ["medium"])[0];
  const style = (v.match(/\b(solid|dashed|dotted|double|none|hidden)\b/) || [, "none"])[1];
  const color = v.replace(width, "").replace(style, "").trim();
  return { width, style, color };
}

/** Effective border sides + background for an element with these classes. */
function effectiveStyle(classList) {
  const have = new Set(classList);
  const hits = RULES.filter((r) => r.classes.every((c) => have.has(c))).sort(
    (a, b) => a.specificity - b.specificity || a.order - b.order,
  );
  const out = {};
  for (const side of SIDES) out[side] = { width: "0", style: "none", color: "" };
  out.background = "transparent";
  for (const rule of hits) {
    for (const [prop, value] of rule.decls) {
      if (prop === "border") for (const side of SIDES) out[side] = borderParts(value);
      else if (/^border-(top|right|bottom|left)$/.test(prop)) out[prop.slice(7)] = borderParts(value);
      else if (prop === "background" || prop === "background-color") out.background = value;
    }
  }
  for (const side of SIDES) {
    if (out[side].width === "0" || out[side].style === "none") out[side] = { width: "0", style: "none", color: "" };
  }
  return out;
}

const classesOf = (cell) => ((cell.attrs.match(/class="([^"]*)"/) || [])[1] || "").split(/\s+/).filter(Boolean);

const NAMES = ["beef-stroganoff", "ratatouille", "chicken-mushroom-marsala"];

function cellsOf(name, fixtureDir = "cfe-shared") {
  const fx = JSON.parse(readFileSync(join(root, "tests", "fixtures", fixtureDir, name + ".json"), "utf8"));
  const grid = ingredientGrid(renderRecipeTableHtml(fx.table));
  const body = grid.cells.filter((c) => c.step >= 0);
  const steps = body.filter((c) => c.inner.includes("rt-step-instruction"));
  const gaps = body.filter((c) => !c.inner.includes("rt-step-instruction"));
  return { steps, gaps };
}

describe("gap cells are styled like step cells", () => {
  it("a step cell is 2px var(--rt-step-line) on its bottom edge with var(--rt-step-bg) fill", () => {
    // legacy fixture: every step renders as a real step block today
    const { steps } = cellsOf("chicken-mushroom-marsala", "cfe");
    assert.ok(steps.length > 0);
    for (const step of steps) {
      const s = effectiveStyle(classesOf(step));
      assert.equal(s.bottom.width, "2px");
      assert.equal(s.bottom.style, "solid");
      assert.equal(s.bottom.color, "var(--rt-step-line)");
      assert.equal(s.background, "var(--rt-step-bg)");
    }
  });

  for (const name of NAMES) {
    it(name + ": every gap cell keeps the step fill, no left border, and top/bottom only when marked", () => {
      const { gaps } = cellsOf(name);
      assert.ok(gaps.length > 0);
      const { steps } = cellsOf(name, "cfe");
      const reference = effectiveStyle(classesOf(steps[steps.length - 1]));
      const none = { width: "0", style: "none", color: "" };
      const problems = [];
      for (const gap of gaps) {
        const classes = classesOf(gap);
        const g = effectiveStyle(classes);
        const label = "gap at row " + gap.row + " col " + gap.step + " [" + classes.join(" ") + "]";
        if (JSON.stringify(g.left) !== JSON.stringify(none)) {
          problems.push(label + " left: " + JSON.stringify(g.left));
        }
        const wantTop = classes.includes("draw-top") ? reference.top : none;
        const wantBottom = classes.includes("draw-bottom") ? reference.bottom : none;
        if (JSON.stringify(g.top) !== JSON.stringify(wantTop)) {
          problems.push(label + " top: " + JSON.stringify(g.top) + " vs " + JSON.stringify(wantTop));
        }
        if (JSON.stringify(g.bottom) !== JSON.stringify(wantBottom)) {
          problems.push(label + " bottom: " + JSON.stringify(g.bottom) + " vs " + JSON.stringify(wantBottom));
        }
        if (g.background !== reference.background) {
          problems.push(label + " background: " + g.background + " vs step " + reference.background);
        }
      }
      assert.deepEqual(problems, []);
    });
  }

  it("an open gap still hides its right edge (it opens into the next step)", () => {
    const { gaps } = cellsOf("chicken-mushroom-marsala");
    assert.ok(gaps.length > 0);
    for (const gap of gaps) {
      const g = effectiveStyle(classesOf(gap));
      assert.ok(g.right.style === "hidden" || g.right.style === "none", JSON.stringify(g.right));
    }
  });
});
