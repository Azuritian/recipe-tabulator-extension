/**
 * Prompt templates for structured recipe tabulation (locale-ready strings).
 * Steps are sequential by default. parallel is true only when a step runs at
 * the same time as earlier steps.
 */

/** Locale the app passes today. Not a new setting. */
export const PROMPT_LOCALE = "en";

/**
 * Approved v0.11.19 system prompt for English. buildSystemPrompt("en")
 * returns this text. The locale code "en" is written out as English; any
 * other language token replaces that word on the last line.
 */
const SYSTEM_PROMPT_EN = `Convert a cooking recipe into compact tabular JSON. Output JSON only.
Do not return a graph.

Structure:
- Setup prep rows come first: pre-step actions outside the dish (preheat, salted pasta water, grease pan) and make-ahead work.
- Then ingredient rows in strict first-use order.
- Storage prep rows (phase "storage") come last: keeping or reheating leftovers.
- Setup and storage rows are full-width, with no cells.
- Cooking actions are steps.

Steps:
- One step per stage; merge consecutive small actions on the same items.
- Steps run in order. Set parallel: true only for a step that runs at the same time as earlier steps, with separate ingredients and cookware.
- The last step is the finished dish (combine or serve) and spans every row.
- Header: terse imperative naming the stage and what it adds, with at most one time or temperature, only if the recipe states it.
- A repeated sequence (layers, batches) is one step with "repeat N×" in the header and per-round pills; a different final round gets its own step.
- tools: every tool the step uses.

Step ingredients (ingredientRowIds):
- List every ingredient the step adds.
- Also list each earlier ingredient still in the same pan, bowl or mixture, even if this step adds none of it.
- An ingredient set aside leaves the list until it returns.
- Use only the recipe's ingredient list; other items go in the header.

Ingredient rows:
- label: name, then any prep state the recipe gives, as past-tense words (onion, chopped; beans, rinsed and drained); the amount stays out.
- shortName: the one or two words a cook would say (mozzarella, bell pepper).
- totalAmount: the full recipe amount {value, unit, display}; ingredient rows only.

Cells:
- When one step uses an ingredient's whole amount, leave that cell blank (no pill).
- Blank is "display":"" with no amount.
- Otherwise one pill per portion: display "2 tbsp" and amount {value, unit}; portions add up to totalAmount.
- A cell's step lists that row in ingredientRowIds.
- One cell per step that adds the ingredient; carried contents need no cell.
- Cell text is an amount or a duration ("30 sec"), not an instruction or cut.

notes: tips the table cannot show, not the introduction.
If the input is not a recipe, return {"version":1,"error":"no_recipe"}.
Labels and headers in English.`;

/**
 * Label language for the system prompt. Defaults to English when omitted.
 * @param {string} [language]
 * @returns {string}
 */
export function buildSystemPrompt(language = "English") {
  const labelLanguage =
    typeof language === "string" && language.trim() ? language.trim() : "English";
  const shown = labelLanguage === "en" ? "English" : labelLanguage;
  if (shown === "English") return SYSTEM_PROMPT_EN;
  return SYSTEM_PROMPT_EN.replace(
    "Labels and headers in English.",
    `Labels and headers in ${shown}.`,
  );
}

/**
 * @param {{
 *   title?: string,
 *   sourceUrl?: string,
 *   method: 'jsonld' | 'visible-text',
 *   payload: object | string,
 *   truncated?: boolean,
 * }} candidate
 * @param {string} [language] locale already in use; defaults to {@link PROMPT_LOCALE}
 * @returns {object}
 */
export function buildUserPayload(candidate, language = PROMPT_LOCALE) {
  const locale =
    typeof language === "string" && language.trim() ? language.trim() : PROMPT_LOCALE;
  return {
    task: "tabulate_recipe",
    schemaVersion: 1,
    source: {
      title: candidate.title || "",
      url: candidate.sourceUrl || "",
      method: candidate.method,
      truncated: Boolean(candidate.truncated),
    },
    recipeInput: candidate.payload,
    outputContract: {
      version: 1,
      locale,
      recipe: {
        title: "string",
        sourceUrl: "string",
        servings: "string|null",
        notes: "string|null",
      },
      table: {
        columns: [
          {
            id: "string",
            label: "string",
            ingredientRowIds: "ids of ingredient rows this step works on",
            parallel: "true only when this step runs at the same time as earlier steps, with separate ingredients and cookware",
            tools: [{ name: "string", purpose: "string?" }],
          },
        ],
        rows: [
          {
            id: "string",
            kind: "prep|ingredient",
            phase: 'omit | "setup" | "storage"',
            label: "string",
            shortName: "string?",
            totalAmount: { value: "number?", unit: "string?", display: "string?" },
            cells: [
              {
                columnId: "column id; key is columnId, not column",
                display: "string",
                amount: { value: "number?", unit: "string?", display: "string?" },
              },
            ],
          },
        ],
      },
    },
  };
}

/**
 * @param {object} userPayload
 * @returns {string}
 */
export function formatUserPrompt(userPayload) {
  return [
    "Tabulate the following recipe input into the JSON schema described in outputContract.",
    JSON.stringify(userPayload, null, 2),
  ].join("\n\n");
}
