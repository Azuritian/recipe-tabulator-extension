import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { buildCandidatesFromScrape, scrapePageRaw } from "../lib/extract/index.js";
import { tabulateCandidate } from "../lib/llm/pipeline.js";
import { normalizeLayoutPayload, validateRecipePayload } from "../lib/llm/schema.js";
import { parseLocalCandidate } from "../lib/parse/local.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/**
 * @param {string} tag
 * @param {{ attrs?: Record<string, string>, text?: string, children?: any[] }} [opts]
 */
function el(tag, opts = {}) {
  const node = {
    tagName: tag.toUpperCase(),
    attrs: opts.attrs || {},
    children: opts.children || [],
    parent: /** @type {any} */ (null),
    get textContent() {
      if (opts.text != null) return opts.text;
      return this.children.map((child) => child.textContent || "").join(" ");
    },
    get innerText() {
      return this.textContent;
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    },
    get nextElementSibling() {
      if (!this.parent) return null;
      const index = this.parent.children.indexOf(this);
      return this.parent.children[index + 1] || null;
    },
    closest(selector) {
      let current = this;
      while (current) {
        if (matchSel(current, selector)) return current;
        current = current.parent;
      }
      return null;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      /** @type {any[]} */
      const found = [];
      const walk = (item) => {
        if (matchSel(item, selector)) found.push(item);
        for (const child of item.children) walk(child);
      };
      for (const child of this.children) walk(child);
      return found;
    },
  };
  for (const child of node.children) {
    child.parent = node;
    child.parentElement = node;
  }
  return node;
}

/**
 * @param {any} node
 * @param {string} selector
 */
function matchSel(node, selector) {
  return selector.split(",").some((part) => matchOne(node, part.trim()));
}

/**
 * @param {any} node
 * @param {string} selector
 */
function matchOne(node, selector) {
  const attr = selector.match(/^\[([a-z]+)(?:=['"]([^'"]+)['"])?\]$/i);
  if (attr) {
    if (!Object.prototype.hasOwnProperty.call(node.attrs, attr[1])) return false;
    return attr[2] == null || node.attrs[attr[1]] === attr[2];
  }
  const match = selector.match(/^([a-z0-9]+)(?:\[([a-z]+)="([^"]+)"\])?$/i);
  if (!match) return false;
  if (String(node.tagName).toLowerCase() !== match[1].toLowerCase()) return false;
  if (match[2] && node.attrs[match[2]] !== match[3]) return false;
  return true;
}

/**
 * @param {{ title?: string, head?: any[], body?: any[] }} parts
 */
function installDocument(parts) {
  const head = el("head", { children: parts.head || [] });
  const body = el("body", { children: parts.body || [] });
  const root = el("html", { children: [head, body] });
  globalThis.document = /** @type {any} */ ({
    title: parts.title || "",
    body,
    querySelectorAll: (selector) => root.querySelectorAll(selector),
  });
  globalThis.location = /** @type {any} */ ({ href: "https://example.test/recipe" });
}

describe("local parser", () => {
  it("builds a validated table from JSON-LD", async () => {
    const html = readFileSync(join(fixtures, "jsonld-single.html"), "utf8");
    const jsonLd = html.match(
      /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i,
    );
    const candidates = buildCandidatesFromScrape({
      jsonLdTexts: [jsonLd[1]],
      visibleText: "Simple Pancakes",
      title: "Simple Pancakes",
      url: "https://example.test/pancakes",
      microdata: null,
      headingLists: { ingredients: [], steps: [] },
    });
    assert.equal(candidates[0].method, "jsonld");
    const result = await tabulateCandidate({
      candidate: candidates[0],
      settings: { providerId: "gemini", apiKey: "", modelId: "", engine: "local" },
      sourceUrl: "https://example.test/pancakes",
      fetchImpl: async () => {
        throw new Error("local mode must not call fetch");
      },
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.parsedLocally, true);
    assert.equal(result.needsReview, false);
    assert.equal(result.data.table.columns.length, 2);
    assert.equal(result.data.table.rows.length, 3);
    assert.equal(validateRecipePayload(result.data).ok, true);
  });

  it("reads microdata from the injected scraper", async () => {
    installDocument({
      title: "Toast",
      body: [
        el("div", {
          attrs: { itemscope: "", itemtype: "https://schema.org/Recipe" },
          children: [
            el("h1", { attrs: { itemprop: "name" }, text: "Buttered Toast" }),
            el("ul", {
              children: [
                el("li", { attrs: { itemprop: "recipeIngredient" }, text: "2 slices bread" }),
                el("li", { attrs: { itemprop: "recipeIngredient" }, text: "1 tbsp butter" }),
              ],
            }),
            el("ol", {
              children: [
                el("li", { attrs: { itemprop: "recipeInstructions" }, text: "Toast the bread." }),
                el("li", { attrs: { itemprop: "recipeInstructions" }, text: "Spread the butter." }),
              ],
            }),
          ],
        }),
      ],
    });
    const scrape = scrapePageRaw();
    const candidates = buildCandidatesFromScrape(scrape);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].method, "microdata");
    assert.equal(candidates[0].title, "Buttered Toast");
    const parsed = parseLocalCandidate(candidates[0], scrape.url);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const validated = validateRecipePayload(normalizeLayoutPayload(parsed.payload));
    assert.equal(validated.ok, true);
  });

  it("keeps lists that sit under a subgroup heading", () => {
    installDocument({
      title: "Cake",
      body: [
        el("h2", { text: "Ingredients" }),
        el("h3", { text: "For the cake" }),
        el("ul", {
          children: [el("li", { text: "1 cup flour" }), el("li", { text: "1 cup butter" })],
        }),
        el("h2", { text: "Instructions" }),
        el("h3", { text: "Make the batter" }),
        el("ol", { children: [el("li", { text: "Mix the flour and the butter." })] }),
      ],
    });
    const scrape = scrapePageRaw();
    assert.deepEqual(scrape.headingLists.ingredients, ["1 cup flour", "1 cup butter"]);
    assert.deepEqual(scrape.headingLists.steps, ["Mix the flour and the butter."]);
  });

  it("does not fold a lower Instructions heading into the ingredient list", () => {
    installDocument({
      title: "Cake",
      body: [
        el("h2", { text: "Ingredients" }),
        el("ul", { children: [el("li", { text: "1 cup flour" })] }),
        el("h3", { text: "Instructions" }),
        el("ol", { children: [el("li", { text: "Mix the flour." })] }),
      ],
    });
    const scrape = scrapePageRaw();
    assert.deepEqual(scrape.headingLists.ingredients, ["1 cup flour"]);
    assert.deepEqual(scrape.headingLists.steps, ["Mix the flour."]);
  });

  it("keeps collecting after a step subheading that mentions ingredients", () => {
    installDocument({
      title: "Cake",
      body: [
        el("h2", { text: "Instructions" }),
        el("h3", { text: "Add the dry ingredients" }),
        el("ol", { children: [el("li", { text: "Mix the flour." })] }),
        el("h3", { text: "Bake" }),
        el("ol", { children: [el("li", { text: "Bake until golden." })] }),
      ],
    });
    const scrape = scrapePageRaw();
    assert.deepEqual(scrape.headingLists.steps, ["Mix the flour.", "Bake until golden."]);
  });

  it("reads a section title that leads with Ingredients and a yield", () => {
    installDocument({
      title: "Soup",
      body: [
        el("h2", { text: "Ingredients for 4" }),
        el("ul", { children: [el("li", { text: "1 onion" })] }),
        el("h2", { text: "Method for the soup" }),
        el("ol", { children: [el("li", { text: "Simmer the onion." })] }),
      ],
    });
    const scrape = scrapePageRaw();
    assert.deepEqual(scrape.headingLists.ingredients, ["1 onion"]);
    assert.deepEqual(scrape.headingLists.steps, ["Simmer the onion."]);
  });

  it("keeps later ingredient groups that repeat the section title", () => {
    installDocument({
      title: "Cake",
      body: [
        el("h2", { text: "Ingredients for the cake" }),
        el("ul", { children: [el("li", { text: "1 cup flour" })] }),
        el("h2", { text: "Ingredients for the frosting" }),
        el("ul", { children: [el("li", { text: "1 cup butter" })] }),
        el("h2", { text: "Instructions" }),
        el("ol", { children: [el("li", { text: "Mix the flour and the butter." })] }),
      ],
    });
    const scrape = scrapePageRaw();
    assert.deepEqual(scrape.headingLists.ingredients, ["1 cup flour", "1 cup butter"]);
    assert.deepEqual(scrape.headingLists.steps, ["Mix the flour and the butter."]);
  });

  it("reads nested microdata steps and tools", () => {
    const step = (text) =>
      el("div", {
        attrs: { itemprop: "itemListElement", itemscope: "", itemtype: "https://schema.org/HowToStep" },
        children: [el("div", { attrs: { itemprop: "text" }, text })],
      });
    installDocument({
      title: "Banana Bread",
      body: [
        el("div", {
          attrs: { itemscope: "", itemtype: "https://schema.org/Recipe" },
          children: [
            el("span", { attrs: { itemprop: "name" }, text: "Banana Bread" }),
            el("span", { attrs: { itemprop: "recipeIngredient" }, text: "3 bananas" }),
            el("span", { attrs: { itemprop: "recipeIngredient" }, text: "1 egg" }),
            el("div", {
              attrs: {
                itemprop: "recipeInstructions",
                itemscope: "",
                itemtype: "https://schema.org/HowToSection",
              },
              children: [
                el("div", { attrs: { itemprop: "name" }, text: "Preparation" }),
                step("Preheat the oven to 350 degrees."),
                step("Mix the bananas and the egg."),
              ],
            }),
            el("div", {
              attrs: { itemprop: "tool", itemscope: "", itemtype: "https://schema.org/HowToTool" },
              children: [el("span", { attrs: { itemprop: "name" }, text: "loaf pan" })],
            }),
          ],
        }),
      ],
    });
    const scrape = scrapePageRaw();
    assert.deepEqual(scrape.microdata.steps, [
      "Preheat the oven to 350 degrees.",
      "Mix the bananas and the egg.",
    ]);
    assert.deepEqual(scrape.microdata.tools, ["loaf pan"]);
    const parsed = parseLocalCandidate(buildCandidatesFromScrape(scrape)[0]);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.payload.table.columns[0].tools[0].name, "loaf pan");
  });

  it("keeps mixed amounts and does not match the word and", () => {
    const amounts = parseLocalCandidate({
      method: "jsonld",
      title: "Cake",
      payload: {
        name: "Cake",
        recipeIngredient: ["1 ½ cups flour", "2 to 3 tablespoons olive oil"],
        recipeInstructions: ["Mix the flour with the olive oil."],
      },
    });
    assert.equal(amounts.ok, true);
    if (!amounts.ok) return;
    assert.equal(amounts.payload.table.rows[0].label, "flour");
    assert.equal(amounts.payload.table.rows[0].totalAmount.display, "1 ½ cups");
    const compact = parseLocalCandidate({
      method: "jsonld",
      title: "Cake",
      payload: {
        name: "Cake",
        recipeIngredient: ["1½ cups flour"],
        recipeInstructions: ["Mix the flour."],
      },
    });
    assert.equal(compact.ok, true);
    if (!compact.ok) return;
    assert.equal(compact.payload.table.rows[0].totalAmount.display, "1½ cups");
    assert.equal(compact.payload.table.rows[0].label, "flour");
    assert.equal(amounts.payload.table.rows[1].label, "olive oil");
    assert.equal(amounts.payload.table.rows[1].totalAmount.display, "2 to 3 tablespoons");

    const placed = parseLocalCandidate({
      method: "jsonld",
      title: "Skillet",
      payload: {
        name: "Skillet",
        recipeIngredient: ["Salt and pepper to taste", "1 tsp paprika"],
        recipeInstructions: [
          "Preheat the oven.",
          "Chop the onion and the garlic.",
          "Serve warm.",
        ],
      },
    });
    assert.equal(placed.ok, true);
    if (!placed.ok) return;
    const salt = placed.payload.table.rows.find((row) => row.label === "Salt and pepper");
    assert.equal(salt.cells[0].columnId, "step_1");
  });

  it("reads an Ingredients heading and an Instructions list", () => {
    installDocument({
      title: "Soup",
      body: [
        el("h2", { text: "Ingredients" }),
        el("ul", {
          children: [
            el("li", { text: "1 onion" }),
            el("li", { text: "2 carrots" }),
            el("li", { text: "1 liter stock" }),
          ],
        }),
        el("h2", { text: "Instructions" }),
        el("ol", {
          children: [
            el("li", { text: "Chop the onion and the carrots." }),
            el("li", { text: "Simmer the onion and carrots in the stock." }),
          ],
        }),
      ],
    });
    const candidates = buildCandidatesFromScrape(scrapePageRaw());
    assert.equal(candidates[0].method, "dom");
    const parsed = parseLocalCandidate(candidates[0]);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.payload.table.rows.length, 3);
    assert.equal(parsed.payload.table.columns.length, 2);
  });

  it("uses heading lists when JSON-LD has no ingredient or step lists", async () => {
    const scrape = {
      jsonLdTexts: [
        JSON.stringify({ "@context": "https://schema.org", "@type": "Recipe", name: "Soup" }),
      ],
      visibleText: "",
      title: "Soup",
      url: "https://example.test/soup",
      microdata: null,
      headingLists: {
        ingredients: ["1 onion", "2 carrots"],
        steps: ["Chop the onion.", "Simmer the carrots."],
      },
    };
    const candidates = buildCandidatesFromScrape(scrape);
    assert.equal(candidates[0].method, "dom");
    const result = await tabulateCandidate({
      candidate: candidates[0],
      settings: { providerId: "gemini", apiKey: "", modelId: "", engine: "local" },
      sourceUrl: scrape.url,
      fetchImpl: async () => {
        throw new Error("local mode must not call fetch");
      },
    });
    assert.equal(result.ok, true);
  });

  it("keeps a numeric PropertyValue amount and its unit", () => {
    const parsed = parseLocalCandidate({
      method: "jsonld",
      title: "Soup",
      payload: {
        "@type": "Recipe",
        name: "Soup",
        recipeInstructions: ["Simmer the flour."],
        recipeIngredient: [
          { "@type": "PropertyValue", name: "flour", value: 100, unitText: "g" },
        ],
      },
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const row = parsed.payload.table.rows[0];
    assert.equal(row.label, "flour");
    assert.equal(row.totalAmount.display, "100 g");
  });

  it("reads the schema.org cup code instead of printing it", () => {
    const parsed = parseLocalCandidate({
      method: "jsonld",
      title: "Bread",
      payload: {
        "@type": "Recipe",
        name: "Bread",
        recipeInstructions: ["Mix the sugar."],
        recipeIngredient: [
          { "@type": "PropertyValue", name: "sugar", value: "3/4", unitCode: "G21" },
        ],
      },
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    const row = parsed.payload.table.rows[0];
    assert.equal(row.label, "sugar");
    assert.equal(row.totalAmount.display, "3/4 cup");
    assert.equal(String(row.totalAmount.display).includes("G21"), false);
  });

  it("reads PropertyValue and HowToSupply ingredient lines", () => {
    const steps = ["Chop the onion."];
    for (const recipeIngredient of [
      [{ "@type": "PropertyValue", name: "1 onion" }],
      [{ "@type": "PropertyValue", value: "1 onion" }],
      [{ "@type": "HowToSupply", name: "1 onion" }],
    ]) {
      const parsed = parseLocalCandidate({
        method: "jsonld",
        title: "Soup",
        payload: { "@type": "Recipe", name: "Soup", recipeInstructions: steps, recipeIngredient },
      });
      assert.equal(parsed.ok, true);
    }
  });

  it("warns instead of building a table when the page has no lists", async () => {
    const result = await tabulateCandidate({
      candidate: {
        id: "visible-text-0",
        method: "visible-text",
        title: "Pancake - Wikipedia",
        preview: "A pancake is a flat cake",
        payload: "A pancake is a flat cake. ".repeat(40),
      },
      settings: { providerId: "gemini", apiKey: "present", modelId: "gemini-flash", engine: "local" },
      fetchImpl: async () => {
        throw new Error("local mode must not call fetch");
      },
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "unparsed");
  });

  it("stops before the provider when the notice has not been accepted", async () => {
    let called = false;
    const result = await tabulateCandidate({
      candidate: {
        id: "jsonld-0",
        method: "jsonld",
        title: "Soup",
        preview: "soup",
        payload: { name: "Soup" },
      },
      settings: {
        providerId: "gemini",
        apiKey: "present",
        modelId: "gemini-flash-latest",
        engine: "model",
        providerNoticeAccepted: false,
      },
      fetchImpl: async () => {
        called = true;
        throw new Error("notice must run before fetch");
      },
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "notice_required");
  });
});
