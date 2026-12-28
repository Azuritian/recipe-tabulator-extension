/**
 * Build RecipeCandidate lists from scraped page data (runs in extension pages).
 */

import { recipeHasLocalLists } from "../parse/local.js";
import {
  findRecipesInJsonLdTexts,
  recipePreview,
  recipeTitle,
} from "./jsonld.js";
import {
  applyTextCap,
  decodeHtmlEntities,
  looksLikeUsablePageText,
  normalizeVisibleText,
} from "./visible-text.js";

/**
 * @typedef {{
 *   id: string,
 *   method: 'jsonld' | 'microdata' | 'dom' | 'visible-text',
 *   title: string,
 *   preview: string,
 *   payload: object | string,
 *   truncated?: boolean,
 * }} RecipeCandidate
 */

/**
 * @typedef {{
 *   name?: string,
 *   ingredients: string[],
 *   steps: string[],
 *   tools?: string[],
 * }} StructuredLists
 *
 * @typedef {{
 *   jsonLdTexts: string[],
 *   visibleText: string,
 *   title: string,
 *   url: string,
 *   microdata: StructuredLists | null,
 *   headingLists: { ingredients: string[], steps: string[] },
 * }} PageScrape
 */

/**
 * Tiny function injected into the page via chrome.scripting.executeScript.
 * Must stay self-contained (no closure over imports).
 * @param {void} [_unused]
 * @returns {PageScrape}
 */
export function scrapePageRaw(_unused) {
  function textOf(el) {
    const raw = el && (el.innerText || el.textContent || "");
    return String(raw).replace(/\s+/g, " ").trim();
  }

  function isRecipeItemType(value) {
    return /(^|[/:])Recipe$/i.test(String(value || "").trim());
  }

  const scripts = Array.from(
    document.querySelectorAll('script[type="application/ld+json"]'),
  );
  const jsonLdTexts = scripts.map((el) => el.textContent || "");

  let visibleText = "";
  try {
    visibleText = document.body ? document.body.innerText || "" : "";
  } catch {
    visibleText = "";
  }

  const scopes = Array.from(document.querySelectorAll("[itemscope]")).filter((el) =>
    isRecipeItemType(el.getAttribute("itemtype")),
  );
  /** @type {StructuredLists | null} */
  let microdata = null;
  const scope = scopes[0];
  if (scope) {
    function closestRecipe(el) {
      let node = el;
      while (node) {
        if (node.getAttribute && isRecipeItemType(node.getAttribute("itemtype"))) return node;
        node = node.parentElement || null;
      }
      return null;
    }
    const props = Array.from(scope.querySelectorAll("[itemprop]")).filter(
      (el) => closestRecipe(el) === scope,
    );
    /** @type {string[]} */
    const ingredients = [];
    /** @type {string[]} */
    const steps = [];
    /** @type {string[]} */
    const tools = [];
    let name = "";
    for (const el of props) {
      const prop = el.getAttribute("itemprop");
      if (prop === "name") {
        const owner = typeof el.closest === "function" ? el.closest("[itemscope]") : null;
        if (owner === scope && !name) name = textOf(el);
      } else if (prop === "recipeIngredient") {
        const text = textOf(el);
        if (text) ingredients.push(text);
      } else if (prop === "recipeInstructions") {
        const nested = Array.from(el.querySelectorAll("[itemprop='text']"))
          .map(textOf)
          .filter(Boolean);
        if (nested.length) steps.push(...nested);
        else {
          const text = textOf(el);
          if (text) steps.push(text);
        }
      } else if (prop === "tool") {
        const named = el.querySelector && el.querySelector("[itemprop='name']");
        const text = named ? textOf(named) : textOf(el);
        if (text) tools.push(text);
      }
    }
    microdata = { name, ingredients, steps, tools };
  }

  /** @type {string[]} */
  let ingredientList = [];
  /** @type {string[]} */
  let stepList = [];
  const headings = Array.from(
    document.querySelectorAll("h1, h2, h3, h4, h5, h6"),
  );
  function headingRank(el) {
    const match = String(el.tagName || "").toLowerCase().match(/^h([1-6])$/);
    return match ? Number(match[1]) : 6;
  }
  function sectionKind(label) {
    const words = label
      .toLowerCase()
      .replace(/[^a-z\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .split(" ")
      .filter(Boolean);
    if (words.length < 1 || words.length > 6) return "";
    if (/^(add|mix|stir|bake|cook|heat|pour|combine|whisk|beat|fold|place|put|set|preheat|make|prepare)$/.test(words[0])) {
      return "";
    }
    const kindOf = (word) => {
      if (/^ingredients?$/.test(word)) return "ingredients";
      if (/^(instructions?|directions?|method|steps)$/.test(word)) return "steps";
      return "";
    };
    return kindOf(words[0]) || kindOf(words[words.length - 1]);
  }
  function collectSection(start, sameKind) {
    const otherKind = sameKind === "ingredients" ? "steps" : "ingredients";
    const rank = headingRank(start);
    /** @type {string[]} */
    const items = [];
    let el = start.nextElementSibling;
    while (el) {
      const tag = el.tagName ? String(el.tagName).toLowerCase() : "";
      if (/^h[1-6]$/.test(tag)) {
        const kind = sectionKind(textOf(el));
        if (kind === otherKind || (headingRank(el) <= rank && kind !== sameKind)) break;
        el = el.nextElementSibling;
        continue;
      }
      const list =
        tag === "ul" || tag === "ol"
          ? el
          : typeof el.querySelector === "function"
            ? el.querySelector("ul, ol")
            : null;
      if (list) items.push(...Array.from(list.querySelectorAll("li")).map(textOf).filter(Boolean));
      el = el.nextElementSibling;
    }
    return items;
  }
  for (const heading of headings) {
    const label = textOf(heading);
    const kind = sectionKind(label);
    if (!ingredientList.length && kind === "ingredients") {
      ingredientList = collectSection(heading, "ingredients");
    } else if (!stepList.length && kind === "steps") {
      stepList = collectSection(heading, "steps");
    }
  }

  return {
    jsonLdTexts,
    visibleText,
    title: document.title || "",
    url: typeof location !== "undefined" ? location.href : "",
    microdata,
    headingLists: { ingredients: ingredientList, steps: stepList },
  };
}

/**
 * @param {PageScrape} scrape
 * @param {{ textCap?: number | null }} [opts]
 * @returns {RecipeCandidate[]}
 */
export function buildCandidatesFromScrape(scrape, opts = {}) {
  const textCap = opts.textCap ?? null;
  const pageTitle = decodeHtmlEntities(scrape.title || "").trim() || "Untitled page";
  const recipes = findRecipesInJsonLdTexts(scrape.jsonLdTexts || []);
  const jsonLdCandidates = recipes.map((recipe, index) => ({
    id: `jsonld-${index}`,
    method: /** @type {const} */ ("jsonld"),
    title: recipeTitle(recipe, pageTitle),
    preview: recipePreview(recipe),
    payload: recipe,
  }));
  const usableJsonLd = jsonLdCandidates.filter((candidate) =>
    recipeHasLocalLists(/** @type {object} */ (candidate.payload)),
  );
  if (usableJsonLd.length > 0) return usableJsonLd;

  const micro = scrape.microdata;
  if (
    micro &&
    Array.isArray(micro.ingredients) &&
    micro.ingredients.length > 0 &&
    Array.isArray(micro.steps) &&
    micro.steps.length > 0
  ) {
    const preview = micro.ingredients.slice(0, 6).join("; ");
    return [
      {
        id: "microdata-0",
        method: /** @type {const} */ ("microdata"),
        title: (micro.name || "").trim() || pageTitle,
        preview: preview.slice(0, 180),
        payload: micro,
      },
    ];
  }

  const lists = scrape.headingLists;
  if (
    lists &&
    Array.isArray(lists.ingredients) &&
    lists.ingredients.length > 0 &&
    Array.isArray(lists.steps) &&
    lists.steps.length > 0
  ) {
    const preview = lists.ingredients.slice(0, 6).join("; ");
    return [
      {
        id: "dom-0",
        method: /** @type {const} */ ("dom"),
        title: pageTitle,
        preview: preview.slice(0, 180),
        payload: {
          name: pageTitle,
          ingredients: lists.ingredients,
          steps: lists.steps,
          tools: [],
        },
      },
    ];
  }

  if (jsonLdCandidates.length > 0) return jsonLdCandidates;

  const normalized = normalizeVisibleText(scrape.visibleText || "");
  if (!looksLikeUsablePageText(normalized)) {
    return [];
  }

  const { text, truncated } = applyTextCap(normalized, textCap);
  return [
    {
      id: "visible-text-0",
      method: /** @type {const} */ ("visible-text"),
      title: pageTitle,
      preview: text.slice(0, 180) + (text.length > 180 ? "…" : ""),
      payload: text,
      truncated,
    },
  ];
}

/**
 * URLs where scripting / extraction is not allowed or useful.
 * @param {string | undefined} url
 * @returns {boolean}
 */
export function isRestrictedTabUrl(url) {
  if (!url || typeof url !== "string") return true;
  const lower = url.toLowerCase();
  return (
    lower.startsWith("chrome://") ||
    lower.startsWith("chrome-extension://") ||
    lower.startsWith("edge://") ||
    lower.startsWith("about:") ||
    lower.startsWith("devtools://") ||
    lower.startsWith("https://chrome.google.com/webstore") ||
    lower.startsWith("https://chromewebstore.google.com")
  );
}
