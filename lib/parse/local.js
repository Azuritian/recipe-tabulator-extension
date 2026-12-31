/**
 * Deterministic recipe table from a page candidate. No network.
 */

const VULGAR = "¼½¾⅓⅔⅛⅜⅝⅞";
const NUM = `(?:\\d+\\s*[${VULGAR}]|(?:\\d+\\s+)?\\d+\\s*/\\s*\\d+|\\d+(?:\\.\\d+)?|[${VULGAR}])`;
const UNITS =
  "tbsp|tsp|tablespoons?|teaspoons?|cups?|c|oz|ounces?|lb|lbs|pounds?|g|kg|ml|l|liters?|cloves?|pinch|pinches|can|cans|pack|packet|bunch|bunches";
const UNIT_RE = new RegExp(`^(${NUM})\\s*(?:(${UNITS})\\.?)\\s+(.+)$`, "i");
const RANGE_RE = new RegExp(`^(${NUM})\\s*(?:to|-)\\s*(${NUM})\\s+(${UNITS})\\.?\\s+(.+)$`, "i");
const GLUED_RE = /^(\d+(?:\.\d+)?)(g|kg|ml|l|oz|lb)\b\s+(.+)$/i;
const COUNT_RE = /^(\d+)\s+(.+)$/;
const PREP = new Set(
  "finely roughly chopped diced minced sliced grated peeled softened melted packed divided large small medium fresh dried ground boneless skinless extra virgin very ripe mashed spooned leveled unsalted plain all purpose cane brown baby halved optional plus serving serve frying removed sinew fat cubes sticks leaves leaf extract breasts cloves clove pack and the with for from into".split(
    " ",
  ),
);

/**
 * @param {unknown} value
 * @returns {string[]}
 */
export function flattenInstructions(value) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : [value];
  /** @type {string[]} */
  const out = [];
  for (const item of list) {
    if (item && typeof item === "object" && Array.isArray(item.itemListElement)) {
      out.push(...flattenInstructions(item.itemListElement));
      continue;
    }
    const text =
      typeof item === "string"
        ? item
        : item && typeof item === "object"
          ? /** @type {{ text?: unknown, name?: unknown }} */ (item).text ||
            /** @type {{ name?: unknown }} */ (item).name
          : "";
    const line = String(text || "").trim();
    if (line) out.push(line);
  }
  return out;
}

/**
 * @param {string} line
 * @returns {{ display: string, label: string }}
 */
export function splitIngredientLine(line) {
  const trimmed = String(line || "").trim();
  const glued = trimmed.match(GLUED_RE);
  if (glued) {
    return { display: `${glued[1]}${glued[2]}`, label: cleanLabel(glued[3]) };
  }
  const range = trimmed.match(RANGE_RE);
  if (range) {
    return {
      display: `${range[1]} to ${range[2]} ${range[3].replace(/\.$/, "")}`,
      label: cleanLabel(range[4]),
    };
  }
  const unit = trimmed.match(UNIT_RE);
  if (unit) {
    return { display: `${unit[1]} ${unit[2].replace(/\.$/, "")}`, label: cleanLabel(unit[3]) };
  }
  const count = trimmed.match(COUNT_RE);
  if (count) {
    return { display: count[1], label: cleanLabel(count[2]) };
  }
  const taste = /\bto taste\b/i.test(trimmed);
  return {
    display: taste ? "to taste" : "as listed",
    label: cleanLabel(trimmed),
  };
}

/**
 * @param {string} label
 * @returns {string}
 */
function cleanLabel(label) {
  return String(label || "")
    .replace(/\(.*?\)/g, " ")
    .replace(/\bto taste\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/[, ]+$/g, "")
    .trim();
}

/**
 * @param {string} label
 * @returns {string[]}
 */
export function ingredientTokens(label) {
  let text = String(label || "").toLowerCase();
  text = text.replace(
    /\b(plus|or|to serve|for serving|for frying|for the pan|for topping)\b[\s\S]*$/,
    " ",
  );
  return text
    .split(/[^a-z]+/)
    .filter((word) => word.length > 2 && !PREP.has(word));
}

/**
 * @param {string} step
 * @param {string} label
 * @returns {boolean}
 */
export function stepMentions(step, label) {
  const words = ingredientTokens(label);
  return words.some((word) => {
    const stem = word.replace(/s$/i, "");
    if (stem.length < 3) return false;
    return new RegExp(`\\b${stem}(?:es|s)?\\b`, "i").test(step);
  });
}

/**
 * @param {unknown} tool
 * @returns {string[]}
 */
function toolNames(tool) {
  const list = Array.isArray(tool) ? tool : tool ? [tool] : [];
  /** @type {string[]} */
  const names = [];
  for (const item of list) {
    const name =
      typeof item === "string"
        ? item
        : item && typeof item === "object" && typeof item.name === "string"
          ? item.name
          : "";
    const trimmed = name.trim();
    if (trimmed) names.push(trimmed);
  }
  return names;
}

/** UN/CEFACT Rec 20 codes that show up on recipes, including schema.org's cup example. */
const UNIT_CODES = {
  G21: "cup",
  G24: "tbsp",
  G25: "tsp",
  GRM: "g",
  KGM: "kg",
  LBR: "lb",
  LTR: "l",
  MLT: "ml",
  ONZ: "oz",
};

/**
 * unitText is already words. unitCode is a CEFACT code or a URL to one.
 * An unknown code is omitted rather than printed.
 * @param {string} code
 * @returns {string}
 */
function unitFromCode(code) {
  const raw = String(code || "").trim();
  if (!raw) return "";
  const token = (raw.includes("/") ? raw.split("/").pop() : raw).split(":").pop();
  const known = UNIT_CODES[token.toUpperCase()];
  if (known) return known;
  if (/^(cups?|tbsp|tsp|g|kg|ml|l|oz|lb)$/i.test(token)) return token;
  return "";
}

/**
 * String, or a PropertyValue / HowToSupply object whose text is the line.
 * @param {unknown} item
 * @returns {string}
 */
function ingredientLine(item) {
  if (typeof item === "string") return item.trim();
  if (!item || typeof item !== "object") return "";
  const record = /** @type {Record<string, unknown>} */ (item);
  if (typeof record.text === "string" && record.text.trim()) return record.text.trim();
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const raw = record.value;
  const value =
    typeof raw === "number" && Number.isFinite(raw)
      ? String(raw)
      : typeof raw === "string"
        ? raw.trim()
        : "";
  const written =
    typeof record.unitText === "string" && record.unitText.trim()
      ? record.unitText.trim()
      : unitFromCode(typeof record.unitCode === "string" ? record.unitCode : "");
  const amount = value && written ? `${value} ${written}` : value;
  if (amount && name && !name.toLowerCase().includes(amount.toLowerCase())) {
    return `${amount} ${name}`;
  }
  return name || amount;
}

/**
 * @param {unknown[]} items
 * @returns {string[]}
 */
function ingredientLines(items) {
  if (!Array.isArray(items)) return [];
  return items.map(ingredientLine).filter(Boolean);
}

/**
 * True when a JSON-LD Recipe already has both lists the local parser needs.
 * @param {object} recipe
 * @returns {boolean}
 */
export function recipeHasLocalLists(recipe) {
  if (!recipe || typeof recipe !== "object") return false;
  const source = fromRecipeObject(/** @type {Record<string, unknown>} */ (recipe));
  return source.ingredients.length > 0 && source.steps.length > 0;
}

const ISO_DURATION =
  /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i;

/**
 * @param {string} value
 * @returns {boolean}
 */
function isIsoDuration(value) {
  const text = String(value || "").trim();
  const match = text.match(ISO_DURATION);
  return Boolean(match && match[0] === text);
}

/**
 * @param {string} iso
 * @returns {{ days: number, hours: number, minutes: number, seconds: number } | null}
 */
function parseIsoDuration(iso) {
  const text = String(iso || "").trim();
  const match = text.match(ISO_DURATION);
  if (!match || match[0] !== text) return null;
  const days = match[1] ? Number(match[1]) : 0;
  const hours = match[2] ? Number(match[2]) : 0;
  const minutes = match[3] ? Number(match[3]) : 0;
  const seconds = match[4] ? Number(match[4]) : 0;
  if (!days && !hours && !minutes && !seconds) return null;
  return { days, hours, minutes, seconds };
}

/**
 * @param {{ days: number, hours: number, minutes: number, seconds: number }} parts
 * @returns {string}
 */
function formatDurationParts(parts) {
  /** @type {string[]} */
  const bits = [];
  if (parts.days) {
    bits.push(parts.days === 1 ? "1 day" : `${parts.days} days`);
  }
  if (parts.hours) bits.push(`${parts.hours} hr`);
  if (parts.minutes) bits.push(`${parts.minutes} min`);
  if (parts.seconds) bits.push(`${parts.seconds} sec`);
  return bits.join(" ");
}

/**
 * @param {string} label
 * @param {unknown} value
 * @returns {string}
 */
function labeledRecipeTime(label, value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  if (isIsoDuration(raw)) {
    const parts = parseIsoDuration(raw);
    if (parts) {
      const readable = formatDurationParts(parts);
      if (readable) return `${label} ${readable}`;
    }
  }
  return `${label} ${raw}`;
}

/**
 * @param {Record<string, unknown>} recipe
 * @returns {string}
 */
function recipeTimeNotes(recipe) {
  /** @type {string[]} */
  const notes = [];
  for (const [key, label] of [
    ["prepTime", "Prep"],
    ["cookTime", "Cook"],
    ["totalTime", "Total"],
  ]) {
    const line = labeledRecipeTime(label, recipe[key]);
    if (line) notes.push(line);
  }
  return notes.join(" · ");
}

/**
 * @param {Record<string, unknown>} recipe
 * @returns {{ title: string, ingredients: string[], steps: string[], tools: string[], servings: string, notes: string }}
 */
function fromRecipeObject(recipe) {
  const ingredients = ingredientLines(
    Array.isArray(recipe.recipeIngredient) ? recipe.recipeIngredient : recipe.ingredients,
  );
  const steps = flattenInstructions(
    recipe.recipeInstructions != null ? recipe.recipeInstructions : recipe.steps,
  );
  const yieldText = recipe.recipeYield ?? recipe.servings;
  const servings =
    typeof yieldText === "string"
      ? yieldText.trim()
      : typeof yieldText === "number" && Number.isFinite(yieldText)
        ? String(yieldText)
        : "";
  const notes = recipeTimeNotes(recipe);
  const title = typeof recipe.name === "string" ? recipe.name.trim() : "";
  return {
    title,
    ingredients: /** @type {string[]} */ (ingredients),
    steps,
    tools: toolNames(recipe.tool),
    servings,
    notes,
  };
}

/**
 * @param {{
 *   title?: string,
 *   method?: string,
 *   payload?: unknown,
 * }} candidate
 * @param {string} [sourceUrl]
 * @returns {{ ok: true, payload: import("../llm/schema.js").RecipePayload } | { ok: false, code: "unparsed" }}
 */
export function parseLocalCandidate(candidate, sourceUrl = "") {
  const payload = candidate && candidate.payload;
  /** @type {{ title: string, ingredients: string[], steps: string[], tools: string[], servings: string, notes: string } | null} */
  let source = null;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = /** @type {Record<string, unknown>} */ (payload);
    if (candidate.method === "microdata" || candidate.method === "dom") {
      source = fromRecipeObject({
        name: record.name || candidate.title,
        ingredients: record.ingredients,
        steps: record.steps,
        tool: record.tools,
      });
    } else {
      source = fromRecipeObject(record);
    }
  }
  if (!source || source.ingredients.length < 1 || source.steps.length < 1) {
    return { ok: false, code: "unparsed" };
  }

  const columns = source.steps.map((label, index) => ({
    id: `step_${index + 1}`,
    label: label.trim(),
    index,
    tools: /** @type {{ name: string }[]} */ ([]),
  }));
  for (const name of source.tools) {
    const index = source.steps.findIndex((step) => stepMentions(step, name));
    const column = columns[index >= 0 ? index : 0];
    if (!column.tools.some((tool) => tool.name.toLowerCase() === name.toLowerCase())) {
      column.tools.push({ name });
    }
  }

  const rows = source.ingredients.map((line, index) => {
    const split = splitIngredientLine(line);
    const used = source.steps
      .map((step, stepIndex) => (stepMentions(step, split.label) ? stepIndex : -1))
      .filter((stepIndex) => stepIndex >= 0);
    const marks = used.length > 0 ? used : [0];
    return {
      id: `ing_${index + 1}`,
      kind: "ingredient",
      label: split.label || line.trim(),
      totalAmount: { display: split.display },
      first: marks[0],
      cells: marks.map((stepIndex) => ({
        columnId: `step_${stepIndex + 1}`,
        display: "",
        amount: {},
      })),
    };
  });
  rows.sort((a, b) => a.first - b.first || a.id.localeCompare(b.id));
  for (const row of rows) {
    delete row.first;
  }

  const title = source.title || (candidate.title || "").trim() || "Untitled recipe";
  return {
    ok: true,
    payload: {
      version: 1,
      locale: "en",
      recipe: {
        title,
        sourceUrl: sourceUrl || "",
        servings: source.servings || null,
        notes: source.notes || null,
      },
      table: { columns, rows },
    },
  };
}
