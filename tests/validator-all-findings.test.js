/**
 * Failing repro: the checker should report EVERY finding in one validation
 * pass, the side panel should group findings by type (collapsed by default),
 * and a retabulate should send all findings in one follow-up.
 *
 * Fixture: tests/fixtures/gemini-stroganoff-live.json is the model's own table
 * JSON (attempt.rawOutput of live Gemini call 1, gemini-3.5-flash-lite, beef
 * stroganoff), pretty-printed but otherwise unchanged. All 11 ingredient labels
 * start with their amount ("1 tbsp olive oil", "250g/9oz mushrooms sliced"),
 * and 9 rows have a numeric total next to a display-only cell ("1 tbsp").
 *
 * What happens on 2319125 (v0.11.11): validateRecipePayload returns at the
 * first ingredient whose label embeds its amount (lib/llm/schema.js:506),
 * before that row's amount check (validateRowAmounts) and before later rows.
 * So the live call 1 result carried findings ["label_embeds_amount"] only; the
 * 9 numeric_and_display_pills rows showed up only after the retabulate (call 2)
 * fixed the labels.
 *
 * Path under test (same as the side panel):
 *   model text -> tabulateCandidate (normalizeLayoutPayload, validateRecipePayload)
 *   -> result.data (stored as session.recipePayload) and result.attempt.findings
 *   (stored per candidate and passed back as previousAttempt on Retabulate)
 *   -> renderRecipeTableHtml(result.data.table), which mountRecipeTable puts in
 *   #recipe-table-root of sidepanel.html.
 *
 * Tests stub globalThis.fetch. Nothing touches the network.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { tabulateCandidate } from "../lib/llm/pipeline.js";
import { encodeSse, streamFromText } from "../lib/llm/sse.js";
import { renderRecipeTableHtml, warningPhrase } from "../lib/table/render.js";

const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "gemini-stroganoff-live.json",
);
const LIVE_TEXT = readFileSync(fixturePath, "utf8");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const LABEL_CODE = "label_embeds_amount";
const NUMERIC_CODE = "numeric_and_display_pills";
const LABEL_PHRASE = warningPhrase(LABEL_CODE); // "An ingredient name includes its amount."
const NUMERIC_PHRASE = warningPhrase(NUMERIC_CODE); // "A row mixes numeric amounts with display-only pills."

/** Rows of the live answer whose ingredient name includes its amount. */
const LIVE_LABEL_ROWS = ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9", "r10", "r11"];
/** Rows of the live answer with a numeric total and a display-only cell. */
const LIVE_NUMERIC_ROWS = ["r1", "r3", "r4", "r5", "r6", "r7", "r8", "r9", "r10"];

/** Gemini SSE reply carrying the model's answer. */
function geminiReply(text) {
  return encodeSse([{ data: { candidates: [{ content: { parts: [{ text }] } }] } }]);
}

/** Stub globalThis.fetch and record request bodies. */
function stubGemini(replyText) {
  /** @type {any[]} */
  const bodies = [];
  globalThis.fetch = /** @type {typeof fetch} */ (
    async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return /** @type {Response} */ (
        /** @type {unknown} */ ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          body: streamFromText(geminiReply(replyText)),
          async json() {
            return {};
          },
        })
      );
    }
  );
  return bodies;
}

/** One model run on the given answer text, optionally continuing previousAttempt. */
async function runGemini(text, previousAttempt) {
  const bodies = stubGemini(text);
  const result = await tabulateCandidate({
    candidate: { id: "c1", title: "Beef stroganoff", method: "visible-text", payload: "Beef stroganoff" },
    settings: {
      providerId: "gemini",
      apiKey: "test-key-not-real",
      modelId: "gemini-3.5-flash-lite",
      engine: "model",
      providerNoticeAccepted: true,
    },
    sourceUrl: "https://example.test/beef-stroganoff",
    ...(previousAttempt ? { previousAttempt } : {}),
  });
  return { result, bodies };
}

/** Text of each Gemini turn in a request body. */
function geminiTurns(body) {
  return (body.contents || []).map((item) => ({
    role: item.role,
    text: item.parts.map((part) => part.text ?? "").join(""),
  }));
}

/** The attempt the next Retabulate would send back (sidepanel attemptFor). */
function attemptOf(result) {
  assert.equal(result.ok, true, "the table should be kept and shown");
  const attempt = result.attempt;
  assert.ok(attempt, "result.attempt is missing");
  return attempt;
}

function missingCodes(findings, codes) {
  return codes.filter((code) => !findings.includes(code));
}

/**
 * Synthetic sample recipe where the label problem comes BEFORE the
 * display-only-amount problem in row order: "2 tbsp olive oil" (ing_oil) and
 * eggs with numeric total 4 but a display-only cell "4" (ing_eggs).
 */
function syntheticTwoTypes() {
  const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
  payload.table.rows.find((row) => row.id === "ing_oil").label = "2 tbsp olive oil";
  payload.table.rows.find((row) => row.id === "ing_eggs").cells = [
    { columnId: "step_2", display: "4" },
  ];
  return JSON.stringify(payload);
}

describe("validator reports every finding in one pass", () => {
  it("fixture is the model's table JSON only (no graph, no request metadata)", () => {
    const modelJson = JSON.parse(LIVE_TEXT);
    assert.deepEqual(Object.keys(modelJson).sort(), ["locale", "recipe", "table", "version"]);
    assert.equal(modelJson.table.rows.length, 11);
    assert.equal(/api[_-]?key/i.test(LIVE_TEXT), false);
  });

  it("live Gemini call 1: one validation reports both label_embeds_amount and numeric_and_display_pills", async () => {
    const { result, bodies } = await runGemini(LIVE_TEXT);
    assert.equal(bodies.length, 1);
    const attempt = attemptOf(result);
    const missing = missingCodes(attempt.findings, [LABEL_CODE, NUMERIC_CODE]);
    assert.deepEqual(
      missing,
      [],
      "findings from one validation: " + JSON.stringify(attempt.findings) + "; missing: " + missing.join(", "),
    );
  });

  it("synthetic table: a label amount on an earlier row does not hide a display-only amount on a later row", async () => {
    const { result } = await runGemini(syntheticTwoTypes());
    const attempt = attemptOf(result);
    const missing = missingCodes(attempt.findings, [LABEL_CODE, NUMERIC_CODE]);
    assert.deepEqual(
      missing,
      [],
      "findings from one validation: " + JSON.stringify(attempt.findings) + "; missing: " + missing.join(", "),
    );
  });

  it("retabulate follow-up built from one validation of the live answer lists both finding types in one request", async () => {
    const first = await runGemini(LIVE_TEXT);
    const attempt = attemptOf(first.result);

    const second = await runGemini(LIVE_TEXT, attempt);
    assert.equal(second.bodies.length, 1, "exactly one request");
    const turns = geminiTurns(second.bodies[0]);
    assert.deepEqual(
      turns.map((turn) => turn.role),
      ["user", "model", "user"],
      "retabulate should continue the conversation",
    );
    const followUp = turns[2].text;
    assert.match(followUp, /^Fix these findings and return the full corrected JSON:/);
    const missing = missingCodes(followUp, [LABEL_CODE, NUMERIC_CODE]);
    assert.deepEqual(missing, [], "follow-up sent:\n" + followUp + "\nmissing: " + missing.join(", "));
  });
});

// ---------------------------------------------------------------------------
// Side-panel findings markup.
// ---------------------------------------------------------------------------

/** The part of the rendered table before the table itself (banner + warnings). */
function findingsArea(html) {
  const start = html.indexOf('<div class="rt-table-wrap"');
  return start === -1 ? html : html.slice(0, start);
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** Minimal HTML element tree for the small findings markup. */
function parseElements(html) {
  const root = { tag: "#root", attrs: "", children: [], parent: null, text: "" };
  let current = root;
  const tokens = html.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g);
  for (const token of tokens) {
    if (token[4] != null) {
      current.text += token[4];
      continue;
    }
    if (!token[2]) continue;
    const tag = token[2].toLowerCase();
    if (token[1] === "/") {
      let node = current;
      while (node !== root && node.tag !== tag) node = node.parent;
      if (node !== root) current = node.parent;
      continue;
    }
    const node = { tag, attrs: token[3] || "", children: [], parent: current, text: "" };
    current.children.push(node);
    if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(token[3] || "")) current = node;
  }
  const all = [];
  const walk = (node) => {
    for (const child of node.children) {
      all.push(child);
      walk(child);
    }
  };
  walk(root);
  return all;
}

function decode(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function textOf(node) {
  return decode(node.text + node.children.map(textOf).join(" ")).replace(/\s+/g, " ").trim();
}

function attr(node, name) {
  const match = node.attrs.match(new RegExp("\\s" + name + "(?:\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+)))?", "i"));
  if (!match) return undefined;
  return decode(match[1] ?? match[2] ?? match[3] ?? "");
}

function isDescendant(node, maybeAncestor) {
  for (let p = node.parent; p; p = p.parent) if (p === maybeAncestor) return true;
  return false;
}

/**
 * Collapsible groups: a <details> element, or an element that is (or directly
 * holds) an aria-expanded control and the content it toggles.
 */
function collapsibleGroups(nodes) {
  const groups = [];
  for (const node of nodes) {
    if (node.tag === "details") {
      const summary = node.children.find((child) => child.tag === "summary");
      groups.push({
        node,
        header: summary ? textOf(summary) : "",
        collapsed: attr(node, "open") === undefined,
        kind: "details",
      });
      continue;
    }
    const control =
      attr(node, "aria-expanded") !== undefined
        ? node
        : node.children.find((child) => attr(child, "aria-expanded") !== undefined);
    if (!control) continue;
    if (groups.some((group) => group.node === node || isDescendant(node, group.node))) continue;
    groups.push({
      node,
      header: textOf(control),
      collapsed: attr(control, "aria-expanded") === "false",
      kind: "aria-expanded",
    });
  }
  return groups;
}

/** Innermost elements whose text contains the phrase. */
function phraseElements(nodes, phrase) {
  const hits = nodes.filter((node) => textOf(node).includes(phrase));
  return hits.filter((node) => !hits.some((other) => other !== node && isDescendant(other, node)));
}

/**
 * Numeric total with a display-only cell that is not the whole amount, so the
 * normalizer leaves the pill in the table.
 */
function syntheticUnrepairedPill() {
  const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
  const oil = payload.table.rows.find((row) => row.id === "ing_oil");
  oil.cells = [
    {
      columnId: "step_1",
      display: "1 tbsp olive oil",
      amount: { value: 1, unit: "tbsp", display: "1 tbsp" },
    },
    {
      columnId: "step_2",
      display: "a little oil",
      amount: { display: "a little oil" },
    },
  ];
  return JSON.stringify(payload);
}

describe("side panel groups findings by type, collapsed by default", () => {
  it("live Gemini call 1: one collapsed group per finding type, with its count and its messages", async () => {
    const { result } = await runGemini(LIVE_TEXT);
    assert.equal(result.ok, true);
    const stillFlagged = result.data.table.rows
      .filter((row) => Array.isArray(row.issues) && row.issues.includes(NUMERIC_CODE))
      .map((row) => row.id);
    assert.deepEqual(
      stillFlagged,
      LIVE_NUMERIC_ROWS,
      "auto-repaired whole-amount pills stay on row.issues for retabulate",
    );
    const html = renderRecipeTableHtml(result.data.table);
    const area = findingsArea(html);
    const nodes = parseElements(area);
    const groups = collapsibleGroups(nodes);

    const expected = [{ code: LABEL_CODE, phrase: LABEL_PHRASE, rows: LIVE_LABEL_ROWS }];
    const problems = [];
    for (const type of expected) {
      const matching = groups.filter((group) => textOf(group.node).includes(type.phrase));
      if (matching.length !== 1) {
        problems.push(type.code + ": expected exactly 1 collapsible group, found " + matching.length);
        continue;
      }
      const group = matching[0];
      if (!group.collapsed) problems.push(type.code + ": group is not collapsed by default");
      const count = Number((group.header.match(/\d+/) || [])[0]);
      if (count !== type.rows.length) {
        problems.push(
          type.code + ": group header " + JSON.stringify(group.header) + " should show count " + type.rows.length,
        );
      }
      const messages = phraseElements(nodes, type.phrase).filter((node) => isDescendant(node, group.node));
      if (messages.length < 1) problems.push(type.code + ": no message inside its group");
    }
    const numericGroups = groups.filter((group) => textOf(group.node).includes(NUMERIC_PHRASE));
    if (numericGroups.length !== 0) {
      problems.push(
        NUMERIC_CODE +
          ": auto-repaired whole-amount pills should not render a banner group, found " +
          numericGroups.length,
      );
    }
    assert.deepEqual(problems, [], problems.join("\n") + "\nfindings markup:\n" + (area.trim() || "(none)"));
  });

  it("a genuine un-repaired display-only pill still renders its numeric_and_display_pills banner group", async () => {
    const { result } = await runGemini(syntheticUnrepairedPill());
    assert.equal(result.ok, true);
    const html = renderRecipeTableHtml(result.data.table);
    assert.match(html, /class="rt-amount"[^>]*>a little oil/);
    const area = findingsArea(html);
    const nodes = parseElements(area);
    const groups = collapsibleGroups(nodes).filter((group) => textOf(group.node).includes(NUMERIC_PHRASE));
    assert.equal(groups.length, 1, "findings markup:\n" + (area.trim() || "(none)"));
    assert.equal(groups[0].collapsed, true);
    const count = Number((groups[0].header.match(/\d+/) || [])[0]);
    assert.equal(count, 1);
    const oilLine = nodes.find(
      (node) => node.tag === "p" && node.attrs.includes("rt-finding-row") && textOf(node) === "olive oil",
    );
    assert.ok(oilLine, "row line should be the ingredient only:\n" + area);
  });
});
