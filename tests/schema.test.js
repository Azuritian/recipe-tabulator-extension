import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * @param {unknown} payload
 */
function geminiSse(payload) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: streamFromText(
      encodeSse([
        {
          data: {
            candidates: [{ content: { parts: [{ text }] } }],
          },
        },
      ]),
    ),
  };
}

import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { getMockRecipePayload } from "../lib/llm/providers/mock.js";
import {
  extractGeminiText,
  generateStructuredRecipe as generateGemini,
} from "../lib/llm/providers/gemini.js";
import { openaiProvider } from "../lib/llm/providers/openai.js";
import { tabulateCandidate } from "../lib/llm/pipeline.js";
import { encodeSse, streamFromText } from "../lib/llm/sse.js";
import {
  columnTools,
  deriveToolRowsFromColumns,
  isTextShare,
  isTimeNoteText,
  labelEmbedsAmount,
  normalizeLayoutPayload,
  parseJsonFromModelText,
  RECIPE_OUTPUT_SCHEMA,
  repeatCountFromHeader,
  shortenPillDisplay,
  validateRecipePayload,
} from "../lib/llm/schema.js";
import { buildSystemPrompt, buildUserPayload } from "../lib/llm/prompts.js";
import { formatAmountChip, renderRecipeTableHtml } from "../lib/table/render.js";

const FIXTURES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "gemini-live",
);

describe("validateRecipePayload", () => {
  it("accepts the sample fixture", () => {
    const result = validateRecipePayload(SAMPLE_RECIPE_PAYLOAD);
    assert.equal(result.ok, true);
  });

  it("rejects broken JSON shapes", () => {
    const result = validateRecipePayload({ version: 1 });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "invalid_json");
  });

  it("rejects missing rows", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    payload.table.rows = [];
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /missing_rows/);
  });

  it("rejects amount splits that do not sum", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = payload.table.rows.find((r) => r.id === "ing_oil");
    assert.ok(oil);
    oil.cells[0].amount.value = 3;
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "amount_sum_mismatch");
  });

  it("accepts a step link that takes no amount", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = payload.table.rows.find((r) => r.id === "ing_oil");
    assert.ok(oil);
    oil.cells.push({
      columnId: "step_3",
      display: "",
      unassigned: true,
      amount: { display: "" },
    });
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    assert.equal(oil.issues, undefined);
  });

  it("maps no_recipe sentinel", () => {
    const result = validateRecipePayload({ version: 1, error: "no_recipe" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "no_recipe");
  });

  it("allows tool rows with missing, null, or empty totalAmount", () => {
    const cases = [undefined, null, {}, { display: "" }, { display: "   " }];
    for (const totalAmount of cases) {
      const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
      payload.table.rows.splice(1, 0, {
        id: "tool_skillet",
        kind: "tool",
        label: "skillet",
        totalAmount,
        cells: [{ columnId: "step_1", display: "", amount: { display: "" } }],
      });
      payload.graph.nodes.push({ id: "tool_skillet", kind: "tool", label: "skillet" });
      const tool = payload.table.rows.find((r) => r.kind === "tool");
      assert.ok(tool);
      if (totalAmount === undefined) {
        delete tool.totalAmount;
      } else {
        tool.totalAmount = totalAmount;
      }
      const graphTool = payload.graph.nodes.find((n) => n.id === tool.id);
      if (graphTool) {
        if (totalAmount === undefined) delete graphTool.totalAmount;
        else graphTool.totalAmount = totalAmount;
      }
      const result = validateRecipePayload(payload);
      assert.equal(result.ok, true, `expected ok for totalAmount=${JSON.stringify(totalAmount)}`);
    }
  });

  it("still requires totalAmount.display for ingredient rows in display-only mode", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = payload.table.rows.find((r) => r.id === "ing_oil");
    assert.ok(oil);
    // Force display-only by stripping numeric fields and clearing display.
    oil.totalAmount = { display: "" };
    for (const cell of oil.cells) {
      cell.amount = { display: cell.display || "splash" };
      delete cell.amount.value;
      delete cell.amount.unit;
    }
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "row_missing_total_display");
  });

  it("ignores absent placeholder cells when checking numeric amount mode", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = payload.table.rows.find((r) => r.id === "ing_oil");
    assert.ok(oil);
    // Keep one numeric participation cell; pad the rest as empty placeholders.
    const used = oil.cells.filter((c) => c.amount && typeof c.amount.value === "number");
    assert.ok(used.length >= 1);
    // Whole-amount use: empty display (rule 5).
    const whole = {
      ...used[0],
      display: "",
      amount: {
        value: used[0].amount.value,
        unit: used[0].amount.unit,
        display: "",
      },
    };
    oil.cells = [
      whole,
      {
        columnId: payload.table.columns[1]?.id || "step_b",
        display: "",
        amount: null,
      },
      {
        columnId: payload.table.columns[2]?.id || "step_c",
        display: "",
        amount: null,
      },
    ];
    oil.totalAmount = {
      value: used[0].amount.value,
      unit: used[0].amount.unit,
      display: `${used[0].amount.value} ${used[0].amount.unit}`,
    };
    const graphOil = payload.graph.nodes.find((n) => n.id === oil.id);
    if (graphOil) graphOil.totalAmount = oil.totalAmount;
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, true, result.ok ? "" : result.error);
  });

  it("allows multiple blank whole-use marks (CMU wings oil reused across fries)", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    // Collapse to two fry steps + sauce step so oil can mark whole-use twice.
    payload.table.columns = [
      { id: "s1", label: "Chop in half and season", index: 0 },
      { id: "s2", label: "Fry half until golden", index: 1 },
      { id: "s3", label: "Drain and fry remaining", index: 2 },
      { id: "s4", label: "Melt and stir sauce", index: 3 },
    ];
    payload.table.rows = [
      {
        id: "prep_tips",
        kind: "prep",
        label: "Chop off wing tips and discard",
        cells: [],
      },
      {
        id: "ing_wings",
        kind: "ingredient",
        label: "Chicken wings",
        totalAmount: { display: "4-5 lb" },
        cells: [
          { columnId: "s1", display: "", amount: { display: "" } },
          { columnId: "s2", display: "half chicken wings", amount: { display: "half" } },
          { columnId: "s3", display: "remaining chicken wings", amount: { display: "remaining" } },
        ],
      },
      {
        id: "ing_oil",
        kind: "ingredient",
        label: "Vegetable oil",
        totalAmount: { value: 4, unit: "cup", display: "4 C" },
        cells: [
          {
            columnId: "s2",
            display: "",
            amount: { value: 4, unit: "cup", display: "" },
          },
          {
            columnId: "s3",
            display: "",
            amount: { value: 4, unit: "cup", display: "" },
          },
        ],
      },
      {
        id: "tool_skillet",
        kind: "tool",
        label: "Deep skillet",
        cells: [
          { columnId: "s2", display: "" },
          { columnId: "s3", display: "" },
        ],
      },
      {
        id: "ing_butter",
        kind: "ingredient",
        label: "Butter",
        totalAmount: { value: 4, unit: "tbsp", display: "4 Tbs" },
        cells: [
          {
            columnId: "s4",
            display: "",
            amount: { value: 4, unit: "tbsp", display: "" },
          },
        ],
      },
    ];
    payload.graph = {
      nodes: [
        ...payload.table.columns.map((c, i) => ({
          id: c.id,
          kind: "step",
          label: c.label,
          orderHint: i,
        })),
        ...payload.table.rows.map((r, i) => ({
          id: r.id,
          kind: r.kind,
          label: r.label,
          totalAmount: r.totalAmount,
          orderHint: i,
        })),
      ],
      edges: [],
    };

    const ok = validateRecipePayload(payload);
    assert.equal(ok.ok, true, ok.ok ? "" : ok.error);

    // Real sum mismatch still fails.
    const bad = structuredClone(payload);
    const oil = bad.table.rows.find((r) => r.id === "ing_oil");
    oil.cells = [
      {
        columnId: "s2",
        display: "2 cups vegetable oil",
        amount: { value: 4, unit: "cup", display: "4 cups" },
      },
      {
        columnId: "s3",
        display: "1 cup vegetable oil",
        amount: { value: 1, unit: "cup", display: "1 cup" },
      },
    ];
    const mismatch = validateRecipePayload(bad);
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.error, "amount_sum_mismatch");
  });

  it("rejects bare half/remaining partial displays without the ingredient name", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = payload.table.rows.find((r) => r.id === "ing_oil");
    oil.cells = [
      {
        columnId: "step_1",
        display: "half",
        amount: { value: 1, unit: "tbsp", display: "half" },
      },
      {
        columnId: "step_2",
        display: "remaining",
        amount: { value: 1, unit: "tbsp", display: "remaining" },
      },
    ];
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "partial_missing_ingredient_name");
  });
});

describe("layout rules (prompt + validator)", () => {
  it("rule 1: accepts prep rows first and rejects prep after ingredients", () => {
    const ok = validateRecipePayload(SAMPLE_RECIPE_PAYLOAD);
    assert.equal(ok.ok, true);
    assert.equal(SAMPLE_RECIPE_PAYLOAD.table.rows[0].kind, "prep");

    const bad = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const prep = bad.table.rows.shift();
    bad.table.rows.push(prep);
    const result = validateRecipePayload(bad);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "prep_rows_not_first");
  });

  it("accepts storage prep only as a suffix and requires a matching graph phase", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    payload.table.rows.push({
      id: "keep_1",
      kind: "prep",
      phase: "storage",
      label: "Refrigerate leftovers",
      cells: [],
    });
    payload.graph.nodes.push({
      id: "keep_1",
      kind: "prep",
      phase: "storage",
      label: "Refrigerate leftovers",
    });
    const ok = validateRecipePayload(payload);
    assert.equal(ok.ok, true, ok.ok ? "" : ok.error);

    const middle = structuredClone(payload);
    const keep = middle.table.rows.pop();
    middle.table.rows.splice(1, 0, keep);
    const mid = validateRecipePayload(middle);
    assert.equal(mid.ok, false);
    if (!mid.ok) assert.equal(mid.error, "storage_rows_not_last");

    const mismatch = structuredClone(payload);
    const node = mismatch.graph.nodes.find((item) => item.id === "keep_1");
    delete node.phase;
    const badPhase = validateRecipePayload(mismatch);
    assert.equal(badPhase.ok, false);
    if (!badPhase.ok) assert.equal(badPhase.error, "prep_phase_mismatch");
  });

  it("treats phase null as omitted on ingredients, tools, and setup prep", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    for (const row of payload.table.rows) row.phase = null;
    for (const node of payload.graph.nodes) node.phase = null;
    const ok = validateRecipePayload(payload);
    assert.equal(ok.ok, true, ok.ok ? "" : ok.error);
    const normalized = normalizeLayoutPayload(payload);
    assert.ok(normalized.table.rows.every((row) => row.phase === undefined));
    assert.ok(normalized.graph.nodes.every((node) => node.phase === undefined));
  });

  it("rule 2/6: rejects labels that embed the total amount; descriptors alone are fine", () => {
    assert.equal(
      labelEmbedsAmount("Butter, softened (1 cup)", {
        value: 1,
        unit: "cup",
        display: "1 cup",
      }),
      true,
    );
    assert.equal(
      labelEmbedsAmount("Butter, softened", {
        value: 1,
        unit: "cup",
        display: "1 cup",
      }),
      false,
    );

    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = payload.table.rows.find((r) => r.id === "ing_oil");
    oil.label = "olive oil (2 tbsp)";
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "label_embeds_amount");
  });

  it("rule 5: rejects repeating the whole amount in a step cell display", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const eggs = payload.table.rows.find((r) => r.id === "ing_eggs");
    eggs.cells[0].display = "4";
    eggs.cells[0].amount.display = "4";
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "whole_amount_display_forbidden");
  });

  it("rule 8: rejects averaged numeric totals when display is a range", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = payload.table.rows.find((r) => r.id === "ing_oil");
    oil.totalAmount = { value: 4.5, unit: "lb", display: "4–5 lb" };
    oil.cells = [
      {
        columnId: "step_1",
        display: "",
        amount: { value: 4.5, unit: "lb", display: "" },
      },
    ];
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "range_must_be_display_only");

    oil.totalAmount = { display: "4–5 lb" };
    oil.cells = [{ columnId: "step_1", display: "", amount: { display: "4–5 lb" } }];
    // Whole-use mark with matching range display cleared? cell amount display matches -
    // actually cellMatchesTotal with display amounts - then whole_amount if display on cell.
    oil.cells[0] = { columnId: "step_1", display: "", amount: { display: "" } };
    const ok = validateRecipePayload(payload);
    assert.equal(ok.ok, true, ok.ok ? "" : ok.error);
  });

  it("uses the sectioned system prompt and substitutes the label language", () => {
    const prompt = buildSystemPrompt("en");
    assert.match(prompt, /^Convert a cooking recipe into compact tabular JSON/);
    assert.match(prompt, /Do not return a graph\.\n\nStructure:\n- Setup prep rows come first/);
    assert.match(prompt, /\nSteps:\n- One step per stage/);
    assert.match(prompt, /\nStep ingredients \(ingredientRowIds\):\n- List every ingredient the step adds\./);
    assert.match(prompt, /\nIngredient rows:\n- label:/);
    assert.match(
      prompt,
      /\nCells:\n- When one step uses an ingredient's whole amount, leave that cell blank \(no pill\)\./,
    );
    assert.match(prompt, /totalAmount: the full recipe amount \{value, unit, display\}; ingredient rows only\./);
    assert.match(prompt, /repeat N×/);
    assert.match(
      prompt,
      /pre-step actions outside the dish \(preheat, salted pasta water, grease pan\) and make-ahead work/,
    );
    assert.doesNotMatch(prompt, /Do not turn these into step columns or notes/);
    assert.match(
      prompt,
      /shortName: the one or two words a cook would say \(mozzarella, bell pepper\)\./,
    );
    assert.match(
      prompt,
      /Cell text is an amount or a duration \("30 sec"\), not an instruction or cut\./,
    );
    assert.match(prompt, /A cell's step lists that row in ingredientRowIds/);
    assert.match(prompt, /at most one time or temperature, only if the recipe states it/);
    assert.match(prompt, /Use only the recipe's ingredient list; other items go in the header\./);
    assert.match(
      prompt,
      /When one step uses an ingredient's whole amount, leave that cell blank \(no pill\)\.\n- Blank is "display":"" with no amount\./,
    );
    assert.match(prompt, /carried contents need no cell/);
    assert.doesNotMatch(prompt, /do not mark it again/);
    assert.doesNotMatch(prompt, /Do not mix blank whole-use cells with partial pills/);
    assert.doesNotMatch(prompt, /consume no measured ingredient/);
    assert.match(prompt, /notes: tips the table cannot show, not the introduction/);
    assert.match(prompt, /tools: every tool the step uses/);
    assert.doesNotMatch(prompt, /Tool cell:/);
    assert.doesNotMatch(prompt, /Tools sit at first use/);
    assert.doesNotMatch(prompt, /Tool: name only/);
    assert.match(prompt, /Labels and headers in English\.$/);
    const french = buildSystemPrompt("fr");
    assert.match(french, /Labels and headers in fr\.$/);
    assert.doesNotMatch(french, /\ben\b/);
    assert.match(buildSystemPrompt(), /Labels and headers in English\.$/);
    assert.equal(prompt.includes("\n"), true);
  });

  it("folds legacy tool rows onto the steps that use them", () => {
    const normalized = normalizeLayoutPayload({
      version: 1,
      recipe: { title: "Tools" },
      table: {
        columns: [
          { id: "heat", label: "Warm the pan" },
          { id: "cook", label: "Cook" },
        ],
        rows: [
          {
            id: "tool_pan",
            kind: "tool",
            label: "skillet",
            cells: [
              { columnId: "heat", display: "" },
              { columnId: "cook", display: "fry" },
            ],
          },
          {
            id: "ing_oil",
            kind: "ingredient",
            label: "olive oil",
            totalAmount: { value: 1, unit: "tbsp", display: "1 tbsp" },
            cells: [{ columnId: "heat", display: "" }],
          },
        ],
      },
    });
    assert.equal(normalized.table.rows.some((row) => row.kind === "tool"), false);
    assert.deepEqual(columnTools(normalized.table.columns[0]), [{ name: "skillet" }]);
    assert.deepEqual(columnTools(normalized.table.columns[1]), [
      { name: "skillet", purpose: "fry" },
    ]);
    const derived = deriveToolRowsFromColumns(normalized.table);
    assert.equal(derived[0].label, "skillet");
    assert.equal(derived[0].cells[0].columnId, "heat");
  });

  it("splits a Gemini row whose fields were smashed into the label", () => {
    const smashed =
      'ripe avocados (pitted, scooped)Short name: avocadoTotal amount: 2Cells: [{"columnId": "prep_mash", "display": ""}]';
    const normalized = normalizeLayoutPayload({
      version: 1,
      recipe: { title: "Guacamole" },
      table: {
        columns: [{ id: "prep_mash", label: "Mash" }],
        rows: [
          {
            id: "avocado",
            kind: "ingredient",
            label: smashed,
          },
        ],
      },
    });
    const row = normalized.table.rows[0];
    assert.equal(row.label, "ripe avocados (pitted, scooped)");
    assert.equal(row.shortName, "avocado");
    assert.equal(row.totalAmount.value, 2);
    assert.equal(row.cells[0].columnId, "prep_mash");
    assert.equal(row.cells[0].display, "");
    const html = renderRecipeTableHtml(normalized.table);
    assert.match(html, /is-step-block/);
    const rowSchema =
      RECIPE_OUTPUT_SCHEMA.properties.table.properties.rows.items.properties;
    assert.ok(rowSchema.shortName);
    assert.ok(rowSchema.totalAmount);
    assert.ok(rowSchema.cells);
  });

  it("rejects rows that are out of first-use order (triggers repair)", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const rows = payload.table.rows;
    const bread = rows.findIndex((r) => r.id === "ing_bread");
    const oil = rows.findIndex((r) => r.id === "ing_oil");
    assert.ok(bread > oil);
    // Move bread (first use step_3) before oil (first use step_1).
    const [breadRow] = rows.splice(bread, 1);
    rows.splice(oil, 0, breadRow);
    const result = validateRecipePayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "rows_out_of_first_use_order");
  });

  it("does not mark a first-use reorder as needing a look", async () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const rows = payload.table.rows;
    const bread = rows.findIndex((r) => r.id === "ing_bread");
    const oil = rows.findIndex((r) => r.id === "ing_oil");
    const [breadRow] = rows.splice(bread, 1);
    rows.splice(oil, 0, breadRow);
    const shown = await tabulateCandidate({
      candidate: {
        title: "Skillet Eggs",
        method: "jsonld",
        payload: { name: "Skillet Eggs" },
      },
      settings: {
        providerId: "gemini",
        apiKey: "AIzaSyOrderKey_ABCDEF",
        modelId: "gemini-flash-latest",
        useSampleRecipe: false,
      },
      fetchImpl: async () => geminiSse(payload),
    });
    assert.equal(shown.ok, true);
    if (shown.ok) {
      assert.equal(shown.needsReview, false);
      const warnings = shown.data.table.warnings || [];
      assert.equal(warnings.includes("rows_out_of_first_use_order"), false);
    }
  });

  it("compacts an overly long partial pill and strips the duplicated row label", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const row = {
      id: "ing_serrano",
      kind: "ingredient",
      label: "Serrano or jalapeño chiles, stems and seeds removed, minced",
      totalAmount: { display: "2" },
      cells: [
        {
          columnId: payload.table.columns[0].id,
          display:
            "1/2 serrano or jalapeño chile, then more to taste Serrano or jalapeño chiles, stems and seeds removed, minced",
          amount: { display: "1/2" },
        },
      ],
    };
    payload.table.rows.push(row);
    const normalized = normalizeLayoutPayload(payload);
    const cell = normalized.table.rows.find((item) => item.id === "ing_serrano").cells[0];
    assert.equal(cell.display, "1/2+ serrano to taste");
    assert.ok(cell.display.length <= 30);
  });

  it("keeps the unit when a short pill repeats the ingredient name", () => {
    const normalized = normalizeLayoutPayload({
      version: 1,
      recipe: { title: "Oil" },
      table: {
        columns: [
          { id: "heat", label: "Warm" },
          { id: "fry", label: "Fry" },
        ],
        rows: [
          {
            id: "oil",
            kind: "ingredient",
            label: "olive oil",
            shortName: "olive oil",
            totalAmount: { value: 4, unit: "tbsp", display: "4 tbsp" },
            cells: [
              {
                columnId: "heat",
                display: "1 tbsp olive oil",
                amount: { value: 1, unit: "tbsp", display: "1 tbsp olive oil" },
              },
              {
                columnId: "fry",
                display: "3 tbsp olive oil",
                amount: { value: 3, unit: "tbsp", display: "3 tbsp olive oil" },
              },
            ],
          },
        ],
      },
    });
    const row = normalized.table.rows[0];
    assert.equal(formatAmountChip(row, "heat"), "1 tbsp olive oil");
    assert.equal(formatAmountChip(row, "fry"), "3 tbsp olive oil");
    const result = validateRecipePayload(normalized);
    assert.equal(result.ok, true);
  });

  it("keeps the unit on a short measured to-taste pill", () => {
    assert.equal(
      shortenPillDisplay("1/4 tsp salt to taste", "fine sea salt"),
      "1/4 tsp salt to taste",
    );
    assert.equal(
      shortenPillDisplay("1 1/2 tsp salt to taste", "fine sea salt"),
      "1 1/2 tsp salt to taste",
    );
  });

  it("keeps a to-taste pill as name to taste instead of a bare to taste", () => {
    assert.equal(
      shortenPillDisplay(
        "to taste, then more salt than the line can hold in one cell",
        "Salt",
      ),
      "salt to taste",
    );
  });

  it("copies cell.display onto amount.display and the graph edge when they differ", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const stepId = payload.table.columns[0].id;
    payload.table.rows.push({
      id: "ing_salt",
      kind: "ingredient",
      label: "Salt",
      totalAmount: { display: "to taste" },
      cells: [
        {
          columnId: stepId,
          display: "1/4+ salt to taste",
          amount: { display: "1/4 tsp+ salt to taste" },
        },
      ],
    });
    payload.graph.nodes.push({
      id: "ing_salt",
      kind: "ingredient",
      label: "Salt",
      totalAmount: { display: "to taste" },
    });
    payload.graph.edges.push({
      from: "ing_salt",
      to: stepId,
      kind: "used_in",
      amount: { display: "1/4 tsp+ salt to taste" },
    });
    const normalized = normalizeLayoutPayload(payload);
    const cell = normalized.table.rows.find((item) => item.id === "ing_salt").cells[0];
    assert.equal(cell.display, "1/4+ salt to taste");
    assert.equal(cell.amount.display, "1/4+ salt to taste");
    const edge = normalized.graph.edges.find((item) => item.from === "row:ing_salt");
    assert.equal(edge.amount.display, "1/4+ salt to taste");
  });

  it("aliases cell.column to columnId in normalizeLayoutPayload", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = payload.table.rows.find((r) => r.id === "ing_oil");
    for (const cell of oil.cells) {
      cell.column = cell.columnId;
      delete cell.columnId;
    }
    assert.equal(validateRecipePayload(payload).ok, false);
    const normalized = normalizeLayoutPayload(payload);
    const fixed = normalized.table.rows.find((r) => r.id === "ing_oil");
    assert.ok(fixed.cells.every((c) => typeof c.columnId === "string"));
    assert.ok(fixed.cells.every((c) => c.column === undefined));
    assert.equal(validateRecipePayload(normalized).ok, true);
  });

  it("names columnId explicitly in the output contract", () => {
    const contract = JSON.stringify(
      buildUserPayload({
        title: "t",
        method: "jsonld",
        payload: {},
      }).outputContract,
    );
    assert.match(contract, /"columnId"/);
    assert.match(contract, /not column/i);
    assert.equal(contract.includes('"edges"'), false);
    assert.equal(contract.includes('"orderHint"'), false);
    assert.equal(contract.includes("make-ahead"), false);
    assert.match(contract, /"shortName"/);
    assert.equal(contract.includes("terse imperative"), false);
    assert.equal(contract.includes("30 characters"), false);
  });

  it("builds a graph from a table-only model response", () => {
    const payload = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    delete payload.graph;
    for (const column of payload.table.columns) delete column.index;
    const normalized = normalizeLayoutPayload(payload);
    const ok = validateRecipePayload(normalized);
    assert.equal(ok.ok, true, ok.ok ? "" : ok.error);
    assert.equal(normalized.table.columns[0].index, 0);
    assert.ok(
      normalized.graph.nodes.some((node) => node.id === "step:step_1" && node.kind === "step"),
    );
    assert.equal(
      normalized.graph.edges.filter((edge) => edge.from === "row:ing_oil").length,
      2,
    );
    const salt = normalized.graph.nodes.find((node) => node.id === "row:prep_heat");
    assert.equal(salt.kind, "prep");
    assert.equal(salt.phase, undefined);
  });

  it("allows a step and a row to share an id", () => {
    const normalized = normalizeLayoutPayload({
      version: 1,
      recipe: { title: "Shared id" },
      table: {
        columns: [{ id: "noodles", label: "Boil noodles" }],
        rows: [
          {
            id: "noodles",
            kind: "ingredient",
            label: "lasagna noodles",
            totalAmount: { value: 12, unit: "oz", display: "12 oz" },
            cells: [{ columnId: "noodles", display: "" }],
          },
        ],
      },
    });
    const result = validateRecipePayload(normalized);
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    assert.equal(normalized.table.columns[0].id, "noodles");
    assert.equal(normalized.table.rows[0].id, "noodles");
    assert.equal(normalized.table.rows[0].cells[0].columnId, "noodles");
    const ids = normalized.graph.nodes.map((node) => node.id);
    assert.deepEqual(ids.sort(), ["row:noodles", "step:noodles"]);
    assert.equal(normalized.graph.edges[0].from, "row:noodles");
    assert.equal(normalized.graph.edges[0].to, "step:noodles");
  });

  it("counts a repeated step N times when summing a row", () => {
    assert.equal(repeatCountFromHeader("Layer the filling, repeat 2×"), 2);
    assert.equal(repeatCountFromHeader("Layer the filling, repeat 2x"), 2);
    assert.equal(repeatCountFromHeader("Layer repeat ×12"), 12);
    assert.equal(repeatCountFromHeader("Simmer the sauce"), 1);

    /**
     * @param {string} header
     * @param {number} value
     * @param {number} total
     */
    function ricotta(header, value, total) {
      return normalizeLayoutPayload({
        version: 1,
        recipe: { title: "Repeat" },
        table: {
          columns: [{ id: "layer", label: header }],
          rows: [
            {
              id: "ricotta",
              kind: "ingredient",
              label: "whole milk ricotta",
              shortName: "ricotta",
              totalAmount: { value: total, unit: "oz", display: `${total} oz` },
              cells: [
                {
                  columnId: "layer",
                  display: `${value} oz ricotta`,
                  amount: { value, unit: "oz" },
                },
              ],
            },
          ],
        },
      });
    }

    const repeated = validateRecipePayload(ricotta("Layer the filling, repeat 2×", 7.5, 15));
    assert.equal(repeated.ok, true, repeated.ok ? "" : repeated.error);
    const ascii = validateRecipePayload(ricotta("Layer the filling, repeat 12x", 1, 12));
    assert.equal(ascii.ok, true, ascii.ok ? "" : ascii.error);
    const once = validateRecipePayload(ricotta("Layer the filling", 20, 15));
    assert.equal(once.ok, false);
    if (!once.ok) assert.equal(once.error, "amount_sum_mismatch");
  });

  it("treats a duration cell as a time note, not a display-only amount", () => {
    assert.equal(isTimeNoteText("30 sec"), true);
    assert.equal(isTimeNoteText("4–5 min"), true);
    assert.equal(isTimeNoteText("1/3 mozzarella"), false);
    const normalized = normalizeLayoutPayload({
      version: 1,
      recipe: { title: "Time note" },
      table: {
        columns: [
          { id: "sauce", label: "Stir in the cheese" },
          { id: "layer", label: "Layer the filling" },
          { id: "simmer", label: "Simmer" },
        ],
        rows: [
          {
            id: "ricotta",
            kind: "ingredient",
            label: "whole milk ricotta",
            shortName: "ricotta",
            totalAmount: { value: 7.5, unit: "oz", display: "7.5 oz" },
            cells: [
              {
                columnId: "sauce",
                display: "5 oz ricotta",
                amount: { value: 5, unit: "oz" },
              },
              {
                columnId: "layer",
                display: "2.5 oz ricotta",
                amount: { value: 2.5, unit: "oz" },
              },
              { columnId: "simmer", display: "30 sec" },
            ],
          },
        ],
      },
    });
    const result = validateRecipePayload(normalized);
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    const row = normalized.table.rows.find((item) => item.id === "ricotta");
    assert.equal(Array.isArray(row.issues) ? row.issues.includes("numeric_and_display_pills") : false, false);
    assert.equal(row.cells[2].display, "30 sec");
  });

  it("accepts text shares under a numeric total", () => {
    const normalized = normalizeLayoutPayload({
      version: 1,
      recipe: { title: "Layers" },
      table: {
        columns: [
          { id: "first", label: "First layer" },
          { id: "second", label: "Second layer" },
          { id: "top", label: "Finish" },
        ],
        rows: [
          {
            id: "mozz",
            kind: "ingredient",
            label: "Mozzarella, grated or sliced",
            shortName: "mozzarella",
            totalAmount: { value: 16, unit: "oz", display: "16 oz" },
            cells: [
              { columnId: "first", display: "⅓" },
              { columnId: "second", display: "⅓" },
              { columnId: "top", display: "⅓" },
            ],
          },
          {
            id: "ricotta",
            kind: "ingredient",
            label: "whole milk ricotta",
            shortName: "ricotta",
            totalAmount: { value: 15, unit: "oz", display: "15 oz" },
            cells: [
              { columnId: "first", display: "½" },
              { columnId: "second", display: "½" },
            ],
          },
          {
            id: "parm",
            kind: "ingredient",
            label: "Parmesan",
            shortName: "Parmesan",
            totalAmount: { value: 1.25, unit: "cup", display: "1 1/4 cup" },
            cells: [
              { columnId: "first", display: "remaining" },
              { columnId: "top", display: "rest" },
            ],
          },
        ],
      },
    });
    const result = validateRecipePayload(normalized);
    assert.equal(result.ok, true, result.ok ? "" : result.error);
    for (const id of ["mozz", "ricotta", "parm"]) {
      const row = normalized.table.rows.find((item) => item.id === id);
      const issues = Array.isArray(row.issues) ? row.issues : [];
      assert.equal(issues.includes("numeric_and_display_pills"), false, id);
    }
  });
});

describe("live Gemini fixtures (v0.7.0 regression)", () => {
  const fixtureNames = [
    "allrecipes.com.gemini-raw.json",
    "simplyrecipes.com.gemini-raw.json",
    "cs.cmu.edu.gemini-raw.json",
    // Full-grid empty cells (amount:null + "") previously failed mixed_amount_mode.
    "cs.cmu.edu.gemini-3-flash-preview.gemini-raw.json",
  ];

  for (const name of fixtureNames) {
    it(`parses and validates ${name} under layout rules`, () => {
      const raw = JSON.parse(readFileSync(join(FIXTURES_DIR, name), "utf8"));
      const text = extractGeminiText(raw);
      assert.ok(text, "fixture should include model text");
      const parsed = parseJsonFromModelText(text);
      assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.error);
      if (!parsed.ok) return;
      const validated = validateRecipePayload(parsed.data);
      assert.equal(
        validated.ok,
        true,
        validated.ok ? "" : `${validated.error}`,
      );
      if (!validated.ok) return;
      const rows = validated.data.table?.rows || [];
      const tools = rows.filter((r) => r.kind === "tool");
      assert.ok(tools.length > 0, "fixture should include tool rows");
      // Prep rows when present must lead; cookies/wings include them.
      const prepIdx = rows.findIndex((r) => r.kind === "prep");
      if (prepIdx >= 0) {
        assert.equal(prepIdx, 0, "prep rows must start the table");
      }
      // Labels must not embed totals; step cells must not repeat whole amounts.
      for (const row of rows) {
        if (row.kind !== "ingredient") continue;
        assert.equal(
          labelEmbedsAmount(row.label, row.totalAmount),
          false,
          `${row.id} label embeds amount`,
        );
        for (const cell of row.cells || []) {
          const totalDisplay =
            row.totalAmount && typeof row.totalAmount.display === "string"
              ? row.totalAmount.display.trim().toLowerCase()
              : "";
          const cellDisplay =
            typeof cell.display === "string" ? cell.display.trim().toLowerCase() : "";
          if (totalDisplay && cellDisplay && cellDisplay === totalDisplay) {
            assert.fail(`${row.id} repeats whole amount in ${cell.columnId}`);
          }
        }
      }
    });
  }
});

describe("parseJsonFromModelText", () => {
  it("parses plain and fenced JSON", () => {
    assert.equal(parseJsonFromModelText('{"a":1}').ok, true);
    const fenced = parseJsonFromModelText('```json\n{"a":2}\n```');
    assert.equal(fenced.ok, true);
    if (fenced.ok) assert.deepEqual(fenced.data, { a: 2 });
  });

  it("fails on garbage", () => {
    const result = parseJsonFromModelText("not json");
    assert.equal(result.ok, false);
  });
});

describe("mock + pipeline", () => {
  it("mock generate returns a clonable fixture without fetch", async () => {
    const one = getMockRecipePayload();
    const two = getMockRecipePayload();
    one.recipe.title = "mutated";
    assert.notEqual(two.recipe.title, "mutated");
  });

  it("tabulateCandidate succeeds with sample recipe mode without an API key", async () => {
    const result = await tabulateCandidate({
      candidate: {
        // Host-page title must not overwrite the built-in sample title.
        title: "Example Domain",
        method: "visible-text",
        payload: "This domain is for use in documentation examples.",
      },
      settings: {
        providerId: "gemini",
        apiKey: "",
        modelId: "gemini-2.0-flash",
        useSampleRecipe: true,
      },
      sourceUrl: "https://example.com/",
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.usedSample, true);
      assert.equal(result.data.recipe.title, "Skillet Eggs with Toast");
      assert.equal(
        result.data.recipe.sourceUrl,
        "https://example.test/skillet-eggs",
      );
      assert.equal(result.data.recipe.title.includes("Example"), false);
    }
  });

  it("tabulateCandidate returns missing_key when live and no key", async () => {
    const result = await tabulateCandidate({
      candidate: {
        title: "Soup",
        method: "visible-text",
        payload: "soup text",
      },
      settings: {
        providerId: "gemini",
        apiKey: "",
        modelId: "gemini-2.0-flash",
        useSampleRecipe: false,
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "missing_key");
  });

  it("tabulateCandidate returns missing_model when key is set but no model", async () => {
    const result = await tabulateCandidate({
      candidate: {
        title: "Soup",
        method: "visible-text",
        payload: "soup text",
      },
      settings: {
        providerId: "gemini",
        apiKey: "AIzaSyHasKeyNoModel",
        modelId: "",
        useSampleRecipe: false,
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "missing_model");
  });

  it("makes exactly one provider request when validation fails", async () => {
    let calls = 0;
    /** @type {string[]} */
    const statuses = [];
    const empty = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    empty.table.rows = [];

    const result = await tabulateCandidate({
      candidate: {
        title: "Fixture Soup",
        method: "jsonld",
        payload: { name: "Fixture Soup" },
      },
      settings: {
        providerId: "gemini",
        apiKey: "AIzaSyRepairKey_ABCDEF",
        modelId: "gemini-flash-latest",
        useSampleRecipe: false,
      },
      fetchImpl: async () => {
        calls += 1;
        return geminiSse(empty);
      },
      onStatus: (s) => statuses.push(s.kind),
    });

    assert.equal(calls, 1);
    assert.equal(statuses.includes("repair"), false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "missing_rows");

    calls = 0;
    const messy = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = messy.table.rows.find((row) => row.id === "ing_oil");
    oil.cells = [
      { columnId: "step_1", display: "", amount: { display: "" } },
      { columnId: "step_2", display: "a little oil", amount: { display: "a little oil" } },
    ];
    const shown = await tabulateCandidate({
      candidate: {
        title: "Fixture Soup",
        method: "jsonld",
        payload: { name: "Fixture Soup" },
      },
      settings: {
        providerId: "gemini",
        apiKey: "AIzaSyRepairKey_ABCDEF",
        modelId: "gemini-flash-latest",
        useSampleRecipe: false,
      },
      fetchImpl: async () => {
        calls += 1;
        return geminiSse(messy);
      },
    });
    assert.equal(calls, 1);
    assert.equal(shown.ok, true);
    if (shown.ok) {
      const flagged = shown.data.table.rows.find((row) => row.id === "ing_oil");
      assert.ok(flagged.issues.includes("blank_with_partial"));
      assert.equal(shown.needsReview, true);
      assert.ok(shown.data.table.warnings.includes("blank_with_partial"));
    }
  });

  it("names each mixed-amount case separately", () => {
    const numericAndText = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const oil = numericAndText.table.rows.find((row) => row.id === "ing_oil");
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
    const numeric = validateRecipePayload(numericAndText);
    assert.equal(numeric.ok, true, numeric.ok ? "" : numeric.error);
    assert.ok(oil.issues.includes("numeric_and_display_pills"));

    const displayTotal = structuredClone(SAMPLE_RECIPE_PAYLOAD);
    const salt = displayTotal.table.rows.find((row) => row.id === "ing_oil");
    salt.totalAmount = { display: "to taste" };
    salt.cells = [
      {
        columnId: "step_1",
        display: "1 tsp",
        amount: { value: 1, unit: "tsp", display: "1 tsp" },
      },
    ];
    const display = validateRecipePayload(displayTotal);
    assert.equal(display.ok, true, display.ok ? "" : display.error);
    assert.ok(salt.issues.includes("display_total_with_numeric_cells"));
  });

  it("stub providers still return not_implemented", async () => {
    const result = await openaiProvider.generateStructuredRecipe({
      apiKey: "x",
      model: "gpt",
      systemPrompt: "",
      userPayload: {},
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "not_implemented");
  });
});

describe("gemini generateStructuredRecipe (mocked fetch)", () => {
  it("parses JSON responses and redacts keys on failure", async () => {
    const apiKey = "AIzaSyPhase3SecretKey_do_not_leak";
    const okFetch = async () => geminiSse(SAMPLE_RECIPE_PAYLOAD);
    const ok = await generateGemini({
      apiKey,
      model: "gemini-2.0-flash",
      systemPrompt: "sys",
      userPayload: { task: "tabulate_recipe" },
      fetchImpl: okFetch,
    });
    assert.equal(ok.ok, true);

    const badFetch = async () => ({
      ok: false,
      status: 400,
      async json() {
        return { error: { message: `bad ${apiKey}` } };
      },
    });
    const bad = await generateGemini({
      apiKey,
      model: "gemini-2.0-flash",
      systemPrompt: "sys",
      userPayload: {},
      fetchImpl: badFetch,
    });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.error.includes(apiKey), false);
  });
});

describe("amount and phase cases", () => {
  it("does not treat a measured half-unit as a text share", () => {
    assert.equal(isTextShare("half cup"), false);
    assert.equal(isTextShare("half"), true);
    assert.equal(isTextShare("½ cup"), false);
    assert.equal(isTextShare("remaining"), true);
  });

  it("keeps a numeric total that also has a text share", () => {
    const result = validateRecipePayload(
      normalizeLayoutPayload({
        version: 1,
        recipe: { title: "Oil" },
        table: {
          columns: [
            { id: "a", label: "Heat" },
            { id: "b", label: "Finish" },
          ],
          rows: [
            {
              id: "oil",
              kind: "ingredient",
              label: "olive oil",
              totalAmount: { value: 2, unit: "tbsp", display: "2 tbsp" },
              cells: [
                {
                  columnId: "a",
                  display: "1 tbsp",
                  amount: { value: 1, unit: "tbsp", display: "1 tbsp" },
                },
                { columnId: "b", display: "remaining", amount: { display: "remaining" } },
              ],
            },
          ],
        },
      }),
    );
    assert.equal(result.ok, true);
  });

  it("still rejects a numeric sum that is already over the total when a share is present", () => {
    const result = validateRecipePayload(
      normalizeLayoutPayload({
        version: 1,
        recipe: { title: "Oil" },
        table: {
          columns: [
            { id: "a", label: "Heat" },
            { id: "b", label: "Finish" },
          ],
          rows: [
            {
              id: "oil",
              kind: "ingredient",
              label: "olive oil",
              totalAmount: { value: 2, unit: "tbsp", display: "2 tbsp" },
              cells: [
                {
                  columnId: "a",
                  display: "3 tbsp",
                  amount: { value: 3, unit: "tbsp", display: "3 tbsp" },
                },
                { columnId: "b", display: "remaining", amount: { display: "remaining" } },
              ],
            },
          ],
        },
      }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "amount_sum_mismatch");
  });

  it("treats phase omit and blank as no phase", () => {
    for (const phase of ["omit", "Omit", ""]) {
      const payload = normalizeLayoutPayload({
        version: 1,
        recipe: { title: "T" },
        table: {
          columns: [{ id: "a", label: "Heat" }],
          rows: [{ id: "p", kind: "prep", phase, label: "Preheat", cells: [] }],
        },
      });
      assert.equal(payload.table.rows[0].phase, undefined);
      assert.equal(validateRecipePayload(payload).ok, true);
    }
  });
});
