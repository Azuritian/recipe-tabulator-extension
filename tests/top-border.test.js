/**
 * Top border of the step grid: every step-block draws a 2px solid
 * var(--rt-step-line) top border. A gap cell draws that top border only
 * when the declarative right-to-left pass marks it with draw-top.
 *
 * There is no DOM/CSS engine in the dev dependencies, so this test builds a
 * small element tree from the rendered HTML and resolves shared/shell.css
 * against it. It supports type, class, id, attribute and simple pseudo-class
 * selectors (:first-child, :last-child, :only-child, :first-of-type,
 * :last-of-type, :nth-child(), :nth-last-child(), :not()), the combinators
 * space, >, + and ~, comma lists, specificity and source order. Rules inside
 * @media blocks and selectors it cannot parse (:has, ::pseudo-elements, ...)
 * are skipped; nothing in shell.css styles cell top borders that way today.
 * The expected result is the border the cell declares, not the collapsed
 * border Chrome resolves between neighbours.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { renderRecipeTableHtml } from "../lib/table/render.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "shared", "shell.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// ---------- tiny DOM ----------

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

function parseHtml(html) {
  const rootEl = { tag: "#root", attrs: {}, classes: [], children: [], parent: null };
  let cur = rootEl;
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g;
  for (const m of html.matchAll(re)) {
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) {
      let n = cur;
      while (n && n.tag !== m[1].toLowerCase()) n = n.parent;
      if (n && n.parent) cur = n.parent;
      continue;
    }
    const attrs = {};
    for (const a of (m[3] || "").matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? "";
    }
    const el = {
      tag: m[2].toLowerCase(),
      attrs,
      classes: (attrs.class || "").split(/\s+/).filter(Boolean),
      children: [],
      parent: cur,
    };
    cur.children.push(el);
    if (!VOID.has(el.tag) && !m[4]) cur = el;
  }
  return rootEl;
}

function walk(el, fn) {
  for (const c of el.children) {
    fn(c);
    walk(c, fn);
  }
}

const siblings = (el) => (el.parent ? el.parent.children : [el]);
const indexInParent = (el) => siblings(el).indexOf(el);

function nthMatch(expr, i, count, fromEnd) {
  const e = expr.trim().toLowerCase();
  const n = (fromEnd ? count - 1 - i : i) + 1; // 1-based position from the relevant end
  if (e === "odd") return n % 2 === 0;
  if (e === "even") return n % 2 === 1;
  const m = e.match(/^([+-]?\d*)n\s*([+-]\s*\d+)?$/) || e.match(/^()([+-]?\d+)$/);
  if (!m) return false;
  let a;
  if (m[1] === undefined || m[1] === "") a = m[2] !== undefined && e.includes("n") ? 1 : 0;
  else if (m[1] === "+") a = 1;
  else if (m[1] === "-") a = -1;
  else a = Number(m[1]);
  const b = m[2] !== undefined && !(m[1] === undefined && !e.includes("n")) ? Number(m[2].replace(/\s+/g, "")) : m[1] === undefined ? Number(e) : 0;
  if (a === 0) return n === b;
  const k = (n - b) / a;
  return Number.isInteger(k) && k >= 0;
}

// ---------- selectors ----------

function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let buf = "";
  for (const ch of s) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === sep && depth === 0) {
      out.push(buf);
      buf = "";
    } else buf += ch;
  }
  out.push(buf);
  return out;
}

/** Parse one complex selector into compounds + combinators, right to left. */
function parseSelector(sel) {
  const tokens = [];
  const s = sel.trim();
  let i = 0;
  let buf = "";
  let depth = 0;
  const flush = () => {
    if (buf) tokens.push({ compound: buf });
    buf = "";
  };
  while (i < s.length) {
    const ch = s[i];
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (depth === 0 && (/\s/.test(ch) || ch === ">" || ch === "+" || ch === "~")) {
      flush();
      let comb = " ";
      while (i < s.length && (/\s/.test(s[i]) || s[i] === ">" || s[i] === "+" || s[i] === "~")) {
        if (s[i] !== " " && /\S/.test(s[i])) comb = s[i];
        i++;
      }
      tokens.push({ comb });
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  const compounds = [];
  const combs = [];
  for (const t of tokens) {
    if (t.compound !== undefined) {
      const c = parseCompound(t.compound);
      if (!c) return null;
      compounds.push(c);
    } else combs.push(t.comb);
  }
  if (compounds.length !== combs.length + 1) return null;
  return { compounds, combs };
}

function parseCompound(text) {
  const parts = [];
  const re = /(\*)|([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]|:([\w-]+)(?:\(([^()]*)\))?/y;
  let i = 0;
  while (i < text.length) {
    re.lastIndex = i;
    const m = re.exec(text);
    if (!m) return null;
    if (m[1]) parts.push({ kind: "any" });
    else if (m[2]) parts.push({ kind: "tag", value: m[2].toLowerCase() });
    else if (m[3]) parts.push({ kind: "id", value: m[3] });
    else if (m[4]) parts.push({ kind: "class", value: m[4] });
    else if (m[5]) parts.push({ kind: "attr", name: m[5].toLowerCase(), op: m[6] || null, value: m[7] ?? m[8] ?? m[9] });
    else if (m[10]) {
      const p = m[10].toLowerCase();
      if (p === "not") {
        const inner = splitTop(m[11] || "", ",").map((x) => parseCompound(x.trim()));
        if (inner.some((x) => !x)) return null;
        parts.push({ kind: "not", list: inner });
      } else if (["first-child", "last-child", "only-child", "first-of-type", "last-of-type"].includes(p)) {
        parts.push({ kind: "pseudo", name: p });
      } else if (p === "nth-child" || p === "nth-last-child") {
        parts.push({ kind: "nth", name: p, expr: m[11] || "" });
      } else return null;
    }
    i = re.lastIndex;
  }
  return parts.length ? parts : null;
}

function specificity(parsed) {
  let a = 0, b = 0, c = 0;
  const add = (parts) => {
    for (const p of parts) {
      if (p.kind === "id") a++;
      else if (p.kind === "class" || p.kind === "attr" || p.kind === "pseudo" || p.kind === "nth") b++;
      else if (p.kind === "tag") c++;
      else if (p.kind === "not") for (const inner of p.list) add(inner);
    }
  };
  for (const comp of parsed.compounds) add(comp);
  return a * 10000 + b * 100 + c;
}

function matchCompound(parts, el) {
  for (const p of parts) {
    switch (p.kind) {
      case "any":
        break;
      case "tag":
        if (el.tag !== p.value) return false;
        break;
      case "id":
        if (el.attrs.id !== p.value) return false;
        break;
      case "class":
        if (!el.classes.includes(p.value)) return false;
        break;
      case "attr": {
        if (!(p.name in el.attrs)) return false;
        if (p.op === "=" && el.attrs[p.name] !== (p.value ?? "").trim()) return false;
        break;
      }
      case "pseudo": {
        const sib = siblings(el);
        const i = indexInParent(el);
        if (p.name === "first-child" && i !== 0) return false;
        if (p.name === "last-child" && i !== sib.length - 1) return false;
        if (p.name === "only-child" && sib.length !== 1) return false;
        if (p.name === "first-of-type" && sib.slice(0, i).some((s) => s.tag === el.tag)) return false;
        if (p.name === "last-of-type" && sib.slice(i + 1).some((s) => s.tag === el.tag)) return false;
        break;
      }
      case "nth": {
        const sib = siblings(el);
        const i = indexInParent(el);
        if (!nthMatch(p.expr, i, sib.length, p.name === "nth-last-child")) return false;
        break;
      }
      case "not":
        if (p.list.some((inner) => matchCompound(inner, el))) return false;
        break;
    }
  }
  return true;
}

function matchSelector(parsed, el) {
  const { compounds, combs } = parsed;
  let k = compounds.length - 1;
  if (!matchCompound(compounds[k], el)) return false;
  let node = el;
  while (k > 0) {
    const comb = combs[k - 1];
    const target = compounds[k - 1];
    if (comb === " ") {
      let p = node.parent;
      while (p && p.tag !== "#root" && !matchCompound(target, p)) p = p.parent;
      if (!p || p.tag === "#root") return false;
      node = p;
    } else if (comb === ">") {
      const p = node.parent;
      if (!p || p.tag === "#root" || !matchCompound(target, p)) return false;
      node = p;
    } else if (comb === "+") {
      const sib = siblings(node);
      const prev = sib[indexInParent(node) - 1];
      if (!prev || !matchCompound(target, prev)) return false;
      node = prev;
    } else if (comb === "~") {
      const sib = siblings(node);
      let j = indexInParent(node) - 1;
      while (j >= 0 && !matchCompound(target, sib[j])) j--;
      if (j < 0) return false;
      node = sib[j];
    }
    k--;
  }
  return true;
}

// ---------- stylesheet ----------

function parseStylesheet(source) {
  // drop @media/@supports blocks entirely (top-level rules only)
  let s = "";
  let i = 0;
  while (i < source.length) {
    if (source[i] === "@") {
      const open = source.indexOf("{", i);
      const semi = source.indexOf(";", i);
      if (semi !== -1 && (open === -1 || semi < open)) {
        i = semi + 1;
        continue;
      }
      let depth = 1;
      let k = open + 1;
      while (k < source.length && depth) {
        if (source[k] === "{") depth++;
        else if (source[k] === "}") depth--;
        k++;
      }
      i = k;
      continue;
    }
    s += source[i++];
  }
  const rules = [];
  let order = 0;
  for (const m of s.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = m[2]
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const j = d.indexOf(":");
        return [d.slice(0, j).trim().toLowerCase(), d.slice(j + 1).trim().replace(/\s*!important\s*$/, "")];
      })
      .filter(([prop]) => /^border(-top)?(-width|-style|-color)?$/.test(prop));
    if (!decls.length) continue;
    for (const raw of splitTop(m[1], ",")) {
      const parsed = parseSelector(raw);
      if (!parsed) continue;
      rules.push({ parsed, spec: specificity(parsed), order: order++, decls });
    }
  }
  return rules;
}

function borderParts(value) {
  const v = value.trim();
  if (v === "0" || v === "none") return { width: "0", style: "none", color: "" };
  if (v === "hidden") return { width: "0", style: "hidden", color: "" };
  const width = (v.match(/\b[\d.]+px\b/) || ["medium"])[0];
  const style = (v.match(/\b(solid|dashed|dotted|double|none|hidden)\b/) || [, "none"])[1];
  const color = v.replace(width, "").replace(style, "").trim();
  return { width, style, color };
}

const RULES = parseStylesheet(css);

/** Top border the cascade gives this element (declared value). */
function topBorder(el) {
  const hits = RULES.filter((r) => matchSelector(r.parsed, el)).sort((a, b) => a.spec - b.spec || a.order - b.order);
  let top = { width: "0", style: "none", color: "" }; // td initial border: none
  for (const rule of hits) {
    for (const [prop, value] of rule.decls) {
      if (prop === "border" || prop === "border-top") top = borderParts(value);
      else if (prop === "border-width" || prop === "border-top-width") top = { ...top, width: value.trim().split(/\s+/)[0] };
      else if (prop === "border-style" || prop === "border-top-style") top = { ...top, style: value.trim().split(/\s+/)[0] };
      else if (prop === "border-color" || prop === "border-top-color") top = { ...top, color: value.trim() };
    }
  }
  if (top.width === "0" || top.style === "none" || top.style === "hidden") return { width: "0", style: top.style === "hidden" ? "hidden" : "none", color: "" };
  return top;
}

const EXPECTED_TOP = { width: "2px", style: "solid", color: "var(--rt-step-line)" };

// ---------- grid position ----------

/** Step-block / gap cells with the ingredient-row ordinal they start in (prep/note/storage bands skipped). */
function stepGridCells(tableHtml) {
  const doc = parseHtml(tableHtml);
  const trs = [];
  walk(doc, (el) => {
    if (el.tag === "tr") trs.push(el);
  });
  const isBand = (tr) => tr.classes.includes("rt-row--prep");
  const bodyTrs = trs.filter((tr) => !isBand(tr));
  const out = [];
  bodyTrs.forEach((tr, row) => {
    for (const td of tr.children) {
      if (td.tag !== "td" || !td.classes.includes("rt-cell")) continue;
      if (td.classes.includes("is-step-block") || td.classes.includes("is-gap")) out.push({ el: td, row });
    }
  });
  return out;
}

const label = (c) =>
  "row " + c.row + " <td class=\"" + c.el.classes.join(" ") + "\">";

describe("top border of the step grid", () => {
  const fx = JSON.parse(readFileSync(join(root, "tests", "fixtures", "cfe-shared", "beef-stroganoff.json"), "utf8"));
  const cells = stepGridCells(renderRecipeTableHtml(fx.table));

  it("beef-stroganoff: every step-block or gap cell that starts in the first ingredient row has a 2px solid var(--rt-step-line) top border", () => {
    const first = cells.filter((c) => c.row === 0);
    assert.ok(first.length >= 2, "fixture should have step/gap cells in the first ingredient row");
    assert.ok(first.some((c) => c.el.classes.includes("is-step-block")), "first row has a step block");
    assert.ok(first.some((c) => c.el.classes.includes("is-gap")), "first row has a gap cell");
    const missing = first
      .filter((c) => JSON.stringify(topBorder(c.el)) !== JSON.stringify(EXPECTED_TOP))
      .map((c) => label(c) + " top border " + JSON.stringify(topBorder(c.el)));
    assert.deepEqual(
      missing,
      [],
      "first-row step/gap cells without a 2px solid var(--rt-step-line) top border:\n" + missing.join("\n"),
    );
  });

  it("beef-stroganoff: every step-block has a top border, and a lower gap has one only when marked draw-top", () => {
    const lower = cells.filter((c) => c.row > 0);
    assert.ok(lower.length > 0);
    const problems = [];
    for (const c of lower) {
      const top = topBorder(c.el);
      if (c.el.classes.includes("is-step-block")) {
        if (JSON.stringify(top) !== JSON.stringify(EXPECTED_TOP)) {
          problems.push(label(c) + " step top border " + JSON.stringify(top));
        }
        continue;
      }
      const wantsTop = c.el.classes.includes("draw-top");
      const hasTop = top.width !== "0";
      if (wantsTop !== hasTop) {
        problems.push(label(c) + " gap top border " + JSON.stringify(top) + (wantsTop ? " missing" : " unexpected"));
      }
    }
    assert.deepEqual(problems, [], "lower cells whose top border does not match the declarative rule:\n" + problems.join("\n"));
  });
});
