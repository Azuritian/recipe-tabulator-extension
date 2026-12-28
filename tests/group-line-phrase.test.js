/**
 * Group row lines and auto-repaired whole-amount pills.
 *
 * Each findings group is a collapsed <details class="rt-table-warning">.
 * Its summary shows the phrase and the count of affected rows. Each
 * <p class="rt-finding-row"> shows only the ingredient (formatRowLabel).
 *
 * When normalizeLayoutPayload blanks a display-only whole amount under a
 * numeric total, numeric_and_display_pills stays on the row for the checker
 * and the retabulate follow-up. The banner omits that group when the table
 * draws no pill. A display-only pill that is still drawn keeps its group.
 *
 * Fixture: tests/fixtures/gemini-stroganoff-live.json. No network, no API calls.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { tabulateCandidate } from "../lib/llm/pipeline.js";
import { encodeSse, streamFromText } from "../lib/llm/sse.js";
import { normalizeLayoutPayload, validateRecipePayload } from "../lib/llm/schema.js";
import { renderRecipeTableHtml, warningPhrase } from "../lib/table/render.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(here, "fixtures", "gemini-stroganoff-live.json");
const LIVE_TEXT = readFileSync(fixturePath, "utf8");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const LABEL_CODE = "label_embeds_amount";
const NUMERIC_CODE = "numeric_and_display_pills";
const LABEL_PHRASE = warningPhrase(LABEL_CODE);
const NUMERIC_PHRASE = warningPhrase(NUMERIC_CODE);

function renderLiveAnswer() {
  const modelJson = JSON.parse(LIVE_TEXT);
  const payload = normalizeLayoutPayload(modelJson);
  validateRecipePayload(payload);
  return { payload, html: renderRecipeTableHtml(payload.table) };
}

function decode(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function textOf(html) {
  return decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Every <details class="rt-table-warning"> in the rendered table. */
function warningGroups(html) {
  return [...html.matchAll(/<details\b([^>]*\brt-table-warning\b[^>]*)>([\s\S]*?)<\/details>/g)].map((m) => {
    const attrs = m[1];
    const inner = m[2];
    const summary = (inner.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/) || [])[1] || "";
    const count = (summary.match(/<span class="rt-finding-count">(\d+)<\/span>/) || [])[1];
    const lines = [...inner.matchAll(/<p class="rt-finding-row">([\s\S]*?)<\/p>/g)].map((p) => textOf(p[1]));
    return {
      open: /\sopen(?:\s|=|$)/i.test(attrs),
      summary: textOf(summary),
      count: count === undefined ? null : Number(count),
      lines,
    };
  });
}

/** Amount pills drawn in the table body. */
function amountPills(html) {
  return [...html.matchAll(/<span\b([^>]*\bclass="rt-amount"[^>]*)>([\s\S]*?)<\/span>/g)];
}

function geminiReply(text) {
  return encodeSse([{ data: { candidates: [{ content: { parts: [{ text }] } }] } }]);
}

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

describe("findings group row lines show only the ingredient", () => {
  it("validated live stroganoff: each row line is the ingredient and not the group phrase", () => {
    const { payload, html } = renderLiveAnswer();
    const groups = warningGroups(html).filter((g) => g.lines.length >= 2);
    assert.ok(groups.length >= 1, "expected at least one group with 2+ row lines");

    const labels = payload.table.rows.map((row) => String(row.label ?? "")).filter(Boolean);
    const problems = [];
    for (const group of groups) {
      const phrase = group.summary.replace(/\s*\d+\s*$/, "").trim();
      for (const line of group.lines) {
        if (!labels.includes(line)) {
          problems.push("row line is not only an ingredient label: " + JSON.stringify(line));
        }
        if (phrase && line.includes(phrase)) {
          problems.push("row line repeats the group phrase: " + JSON.stringify(line));
        }
      }
    }
    assert.deepEqual(problems, [], problems.join("\n"));
  });

  it("validated live stroganoff: each label_embeds_amount row line contains that ingredient", () => {
    const { payload, html } = renderLiveAnswer();
    const labels = payload.table.rows
      .filter((row) => Array.isArray(row.issues) && row.issues.includes(LABEL_CODE))
      .map((row) => String(row.label));
    assert.ok(labels.length >= 2, "fixture should flag 2+ rows");
    const group = warningGroups(html).find((g) => g.summary.startsWith(LABEL_PHRASE));
    assert.ok(group, "label_embeds_amount group is missing");
    assert.equal(group.lines.length, labels.length);
    for (const label of labels) {
      assert.ok(
        group.lines.some((line) => line.includes(label)),
        "no row line contains " + JSON.stringify(label) + "; lines: " + JSON.stringify(group.lines),
      );
    }
  });

  it("validated live stroganoff: the group summary keeps the phrase and count, and the group stays collapsed", () => {
    const { payload, html } = renderLiveAnswer();
    const flagged = payload.table.rows.filter(
      (row) => Array.isArray(row.issues) && row.issues.includes(LABEL_CODE),
    ).length;
    const group = warningGroups(html).find((g) => g.summary.startsWith(LABEL_PHRASE));
    assert.ok(group, "label_embeds_amount group is missing");
    assert.ok(group.summary.includes(LABEL_PHRASE));
    assert.equal(group.count, flagged);
    assert.ok(flagged >= 2);
    assert.equal(group.open, false, "group should be collapsed by default (no open attribute)");
  });
});

describe("stale pill warning after whole-use blanking", () => {
  it("live stroganoff: no numeric_and_display_pills banner group when the table draws no pills", () => {
    const { payload, html } = renderLiveAnswer();
    const pills = amountPills(html);
    assert.equal(pills.length, 0, "whole-amount cells are blank, so no pill is drawn");
    const group = warningGroups(html).find((g) => g.summary.startsWith(NUMERIC_PHRASE));
    assert.equal(
      group,
      undefined,
      "banner warns about display-only pills on " + (group ? group.count : 0) + " rows, but no pill is drawn:\n" +
        (group ? group.lines.join("\n") : ""),
    );
    const flagged = payload.table.rows.filter(
      (row) => Array.isArray(row.issues) && row.issues.includes(NUMERIC_CODE),
    );
    assert.ok(flagged.length >= 2, "the checker still records the repaired pill finding");
  });

  it("live stroganoff: validator findings and the retabulate follow-up still list numeric_and_display_pills", async () => {
    const first = await runGemini(LIVE_TEXT);
    assert.equal(first.result.ok, true);
    const findings = first.result.attempt && first.result.attempt.findings;
    assert.ok(Array.isArray(findings), "result.attempt.findings is missing");
    assert.ok(findings.includes(NUMERIC_CODE), "findings: " + JSON.stringify(findings));
    assert.ok(findings.includes(LABEL_CODE), "findings: " + JSON.stringify(findings));

    const second = await runGemini(LIVE_TEXT, first.result.attempt);
    assert.equal(second.bodies.length, 1);
    const turns = (second.bodies[0].contents || []).map((item) => ({
      role: item.role,
      text: item.parts.map((part) => part.text ?? "").join(""),
    }));
    assert.equal(turns.length, 3);
    assert.match(turns[2].text, new RegExp(NUMERIC_CODE));
    assert.match(turns[2].text, /^Fix these findings and return the full corrected JSON:/);
  });
});
