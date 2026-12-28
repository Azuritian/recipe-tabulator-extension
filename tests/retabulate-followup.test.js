/**
 * Retabulate follow-up: a repeat run on the SAME candidate continues the
 * previous conversation instead of starting over.
 *
 * CONTRACT (implement in lib/llm/pipeline.js + the two providers; the UI
 * wiring in sidepanel/sidepanel.js is out of scope for these tests)
 *
 * 1. tabulateCandidate(args) accepts a new optional field:
 *
 *      args.previousAttempt = {
 *        candidateId: string,   // === args.candidate.id of the run that made it
 *        rawOutput:   string,   // the model's exact answer text, unmodified
 *        findings:    string[], // checker/parser codes, e.g. "missing_recipe_title"
 *      }
 *
 * 2. A successful model result (ok: true, engine "model", not the sample
 *    provider) carries the data the next click needs:
 *
 *      result.attempt = { candidateId: candidate.id, rawOutput, findings }
 *
 *    rawOutput is the exact text the model streamed. findings is the
 *    de-duplicated list of codes behind needsReview: the validation error of a
 *    renderable-but-invalid table, table.warnings, and every row's issues
 *    (rows_out_of_first_use_order is not a finding). A clean result has
 *    findings: [].
 *
 * 3. CONTINUE: when args.previousAttempt.candidateId === args.candidate.id AND
 *    findings is non-empty AND rawOutput is a non-empty string, send exactly
 *    ONE provider request that continues the conversation:
 *
 *      xAI (POST /v1/responses)
 *        body.instructions  === the fresh request's instructions
 *        body.input         === array of three {role, content} items:
 *          [0] role "user"      content = the fresh request's input text
 *          [1] role "assistant" content = previousAttempt.rawOutput
 *          [2] role "user"      content = follow-up (below)
 *        content may be a string or an array of {text} parts.
 *        every other body field (model, schema, reasoning, ...) is unchanged.
 *
 *      Gemini (POST :streamGenerateContent)
 *        body.systemInstruction deep-equals the fresh request's
 *        body.contents = three items:
 *          [0] role "user"  deep-equals the fresh request's contents[0]
 *          [1] role "model" parts[0].text = previousAttempt.rawOutput
 *          [2] role "user"  parts[0].text = follow-up (below)
 *        generationConfig is unchanged.
 *
 *    FOLLOW-UP text: contains every finding string verbatim, asks for the
 *    full corrected JSON (mentions "corrected" and "JSON" and "full" or
 *    "complete"), and does NOT repeat the original user message.
 *
 * 4. CACHE: the system prompt and the first user message are byte-identical
 *    to the fresh request's, so the provider's prompt cache applies.
 *
 * 5. FRESH: no previousAttempt, empty findings, or a different candidateId
 *    sends the normal request, byte-identical to a run without previousAttempt
 *    (system + one user message only).
 *
 * 6. ONE CALL: one fetch per tabulateCandidate call, continuation or not,
 *    whatever the reply is. No automatic retry or second repair call.
 *
 * Tests stub globalThis.fetch. Nothing touches the network.
 */

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import * as pipeline from "../lib/llm/pipeline.js";
import { encodeSse, streamFromText } from "../lib/llm/sse.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const candidate = {
  id: "c1",
  title: "Skillet Eggs",
  method: "visible-text",
  payload: "Skillet eggs: 4 eggs, 2 tbsp olive oil, 2 slices bread. Warm oil, cook eggs, toast bread.",
};

const CLEAN_TEXT = JSON.stringify(SAMPLE_RECIPE_PAYLOAD);
// Renderable table, failing validation: the recipe has no title.
const INVALID_TEXT = JSON.stringify({
  ...SAMPLE_RECIPE_PAYLOAD,
  recipe: { ...SAMPLE_RECIPE_PAYLOAD.recipe, title: "" },
});
const FINDINGS = ["missing_recipe_title", "ingredient_amounts_mixed"];

/** @param {string} text */
function xaiReply(text) {
  return encodeSse([
    { event: "response.output_text.delta", data: { delta: text } },
    { event: "response.completed", data: { type: "response.completed" } },
  ]);
}

/** @param {string} text */
function geminiReply(text) {
  return encodeSse([{ data: { candidates: [{ content: { parts: [{ text }] } }] } }]);
}

const PROVIDERS = [
  {
    id: "xai",
    modelId: "grok-4.7",
    reply: xaiReply,
    /** @param {any} body */
    system: (body) => body.instructions,
    /** @param {any} body @returns {{ role: string, text: string }[]} */
    turns: (body) => {
      const input = typeof body.input === "string" ? [{ role: "user", content: body.input }] : body.input;
      return input.map((/** @type {any} */ item) => ({
        role: item.role,
        text: Array.isArray(item.content)
          ? item.content.map((/** @type {any} */ part) => part.text ?? "").join("")
          : String(item.content),
      }));
    },
    /** @param {any} body */
    firstTurn: (body) => {
      const first = typeof body.input === "string" ? { role: "user", content: body.input } : body.input[0];
      return { role: first.role, text: Array.isArray(first.content) ? first.content.map((/** @type {any} */ p) => p.text ?? "").join("") : String(first.content) };
    },
    /** @param {any} body */
    rest: (body) => ({ ...body, input: undefined }),
    assistantRole: "assistant",
  },
  {
    id: "gemini",
    modelId: "gemini-2.5-flash",
    reply: geminiReply,
    /** @param {any} body */
    system: (body) => body.systemInstruction,
    /** @param {any} body @returns {{ role: string, text: string }[]} */
    turns: (body) =>
      body.contents.map((/** @type {any} */ item) => ({
        role: item.role,
        text: item.parts.map((/** @type {any} */ part) => part.text ?? "").join(""),
      })),
    /** @param {any} body */
    firstTurn: (body) => body.contents[0],
    /** @param {any} body */
    rest: (body) => ({ ...body, contents: undefined }),
    assistantRole: "model",
  },
];

/**
 * Stub globalThis.fetch (the pipeline gets no fetchImpl) and record bodies.
 * @param {(typeof PROVIDERS)[number]} provider
 * @param {string} replyText
 */
function stubFetch(provider, replyText) {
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
          body: streamFromText(provider.reply(replyText)),
          async json() {
            return {};
          },
        })
      );
    }
  );
  return bodies;
}

/**
 * @param {(typeof PROVIDERS)[number]} provider
 * @param {Record<string, unknown>} [extra]
 */
function run(provider, extra = {}) {
  return pipeline.tabulateCandidate({
    candidate,
    settings: {
      providerId: provider.id,
      apiKey: "test-key-not-real",
      modelId: provider.modelId,
      engine: "model",
      providerNoticeAccepted: true,
    },
    sourceUrl: "https://example.test/skillet-eggs",
    ...extra,
  });
}

/**
 * The fresh request body for this candidate, for comparison.
 * @param {(typeof PROVIDERS)[number]} provider
 */
async function freshBody(provider) {
  const bodies = stubFetch(provider, CLEAN_TEXT);
  await run(provider);
  assert.equal(bodies.length, 1);
  return bodies[0];
}

const attempt = (/** @type {Record<string, unknown>} */ over = {}) => ({
  candidateId: "c1",
  rawOutput: INVALID_TEXT,
  findings: FINDINGS,
  ...over,
});

for (const provider of PROVIDERS) {
  describe("retabulate follow-up: " + provider.id, () => {
    it("continues the conversation with one request: system, user, assistant, user", async () => {
      const fresh = await freshBody(provider);
      const bodies = stubFetch(provider, CLEAN_TEXT);
      await run(provider, { previousAttempt: attempt() });

      assert.equal(bodies.length, 1);
      const turns = provider.turns(bodies[0]);
      assert.deepEqual(
        turns.map((turn) => turn.role),
        ["user", provider.assistantRole, "user"],
      );
      assert.equal(turns[0].text, provider.turns(fresh)[0].text);
      assert.equal(turns[1].text, INVALID_TEXT);
      for (const finding of FINDINGS) assert.ok(turns[2].text.includes(finding), finding);
      assert.match(turns[2].text, /corrected/i);
      assert.match(turns[2].text, /JSON/);
      assert.match(turns[2].text, /full|complete/i);
      assert.ok(!turns[2].text.includes(turns[0].text), "follow-up must not repeat the original message");
      assert.deepEqual(provider.rest(bodies[0]), provider.rest(fresh));
    });

    it("keeps the system prompt and first user message byte-identical for prompt caching", async () => {
      const fresh = await freshBody(provider);
      const bodies = stubFetch(provider, CLEAN_TEXT);
      await run(provider, { previousAttempt: attempt() });

      assert.equal(bodies.length, 1);
      assert.equal(JSON.stringify(provider.system(bodies[0])), JSON.stringify(provider.system(fresh)));
      assert.equal(provider.turns(bodies[0]).length, 3, "must be a continuation");
      assert.equal(
        JSON.stringify(provider.firstTurn(bodies[0])),
        JSON.stringify(provider.firstTurn(fresh)),
      );
    });

    it("sends a fresh request when the previous result had no findings", async () => {
      const fresh = await freshBody(provider);
      const bodies = stubFetch(provider, CLEAN_TEXT);
      await run(provider, { previousAttempt: attempt({ rawOutput: CLEAN_TEXT, findings: [] }) });

      assert.equal(bodies.length, 1);
      assert.equal(JSON.stringify(bodies[0]), JSON.stringify(fresh));
      assert.equal(provider.turns(bodies[0]).length, 1);
    });

    it("sends a fresh request for a different candidate", async () => {
      const fresh = await freshBody(provider);
      const bodies = stubFetch(provider, CLEAN_TEXT);
      await run(provider, { previousAttempt: attempt({ candidateId: "c2" }) });

      assert.equal(bodies.length, 1);
      assert.equal(JSON.stringify(bodies[0]), JSON.stringify(fresh));
      assert.equal(provider.turns(bodies[0]).length, 1);
    });

    it("makes exactly one request even when the corrected answer is still invalid", async () => {
      const bodies = stubFetch(provider, INVALID_TEXT);
      const result = await run(provider, { previousAttempt: attempt() });

      assert.equal(bodies.length, 1);
      assert.equal(provider.turns(bodies[0]).length, 3, "must be a continuation");
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.needsReview, true);
    });

    it("hands back the raw output and findings the next click needs", async () => {
      const bodies = stubFetch(provider, INVALID_TEXT);
      const result = await run(provider);

      assert.equal(bodies.length, 1);
      assert.equal(result.ok, true);
      if (!result.ok) return;
      const handed = /** @type {any} */ (result).attempt;
      assert.ok(handed, "result.attempt is missing");
      assert.equal(handed.candidateId, "c1");
      assert.equal(handed.rawOutput, INVALID_TEXT);
      assert.ok(handed.findings.includes("missing_recipe_title"));
      assert.equal(new Set(handed.findings).size, handed.findings.length);

      // Feeding it straight back continues the same conversation.
      const second = stubFetch(provider, CLEAN_TEXT);
      await run(provider, { previousAttempt: handed });
      assert.equal(second.length, 1);
      assert.equal(provider.turns(second[0]).length, 3);
    });

    it("reports no findings for a clean result", async () => {
      stubFetch(provider, CLEAN_TEXT);
      const result = await run(provider);
      assert.equal(result.ok, true);
      if (!result.ok) return;
      const handed = /** @type {any} */ (result).attempt;
      assert.equal(handed?.findings?.length ?? 0, 0);
    });
  });
}
