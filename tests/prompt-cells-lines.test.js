/**
 * Fails on 61e728b (v0.11.17). The Cells rules are one paragraph, so the
 * whole-amount blank-cell rule sits after "Give an ingredient one cell for
 * each step that adds it", and several system-prompt lines exceed 200
 * characters. A small model skipped the buried rule and wrote a pill for
 * every whole amount.
 *
 * Pass: the Cells section's first rule line is the whole-amount blank-cell
 * rule, and no system-prompt line is longer than 200 characters.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildSystemPrompt } from "../lib/llm/prompts.js";

const MAX_LINE = 200;

const WHOLE_AMOUNT_RULE =
  "- When one step uses an ingredient's whole amount, leave that cell blank (no pill).";

describe("system prompt lines a small model can follow", () => {
  it("keeps every line of buildSystemPrompt('en') at most 200 characters", () => {
    const long = buildSystemPrompt("en")
      .split("\n")
      .map((line, index) => ({ index, length: line.length, line }))
      .filter((row) => row.length > MAX_LINE);
    assert.deepEqual(
      long,
      [],
      long.map((row) => "line " + row.index + " is " + row.length + " characters").join("\n"),
    );
  });

  it("puts the whole-amount blank-cell rule first under Cells", () => {
    const lines = buildSystemPrompt("en").split("\n");
    const heading = lines.findIndex((line) => line === "Cells:" || line.startsWith("Cells:"));
    assert.ok(heading >= 0, "no Cells section");
    const firstRule = lines[heading] === "Cells:" ? lines[heading + 1] : lines[heading];
    assert.equal(firstRule, WHOLE_AMOUNT_RULE);
  });
});
