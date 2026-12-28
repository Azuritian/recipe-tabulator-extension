import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildCandidatesFromScrape,
  isRestrictedTabUrl,
} from "../lib/extract/index.js";
import {
  findRecipesInJsonLd,
  findRecipesInJsonLdText,
  isRecipeType,
} from "../lib/extract/jsonld.js";
import {
  extractActiveTabRecipe,
  shouldPaintSessionAfterExtract,
} from "../lib/extract/run.js";
import {
  SAMPLE_BRIDGE_CANDIDATE_ID,
  resolveExtractCandidates,
} from "../lib/extract/sample-bridge.js";
import {
  EXTRACTION_SESSION_KEY,
  getExtractionSession,
  saveExtractionSession,
} from "../lib/extract/session.js";
import { applyTextCap } from "../lib/extract/visible-text.js";
import { resultChromeMeta, shouldAutoTabulate } from "../lib/ux/flow.js";
import { SAMPLE_RECIPE_PAYLOAD } from "../lib/llm/fixtures/sample-recipe.js";
import { createMemoryStorage, SETTINGS_STORAGE_KEY } from "../lib/storage.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/**
 * @param {string} html
 * @returns {{ jsonLdTexts: string[], visibleText: string, title: string, url: string }}
 */
function scrapeFromHtmlFixture(html) {
  const jsonLdTexts = [];
  const re =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    jsonLdTexts.push(match[1]);
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].trim() : "";

  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  const bodyHtml = bodyMatch ? bodyMatch[1] : html;
  const visibleText = bodyHtml
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return {
    jsonLdTexts,
    visibleText,
    title,
    url: "https://example.test/recipe",
  };
}

describe("jsonld recipe discovery", () => {
  it("detects Recipe type forms", () => {
    assert.equal(isRecipeType("Recipe"), true);
    assert.equal(isRecipeType("https://schema.org/Recipe"), true);
    assert.equal(isRecipeType(["HowTo", "Recipe"]), true);
    assert.equal(isRecipeType("Article"), false);
  });

  it("finds a single Recipe JSON-LD candidate", () => {
    const html = readFileSync(join(fixtures, "jsonld-single.html"), "utf8");
    const scrape = scrapeFromHtmlFixture(html);
    const candidates = buildCandidatesFromScrape(scrape);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].method, "jsonld");
    assert.equal(candidates[0].title, "Simple Pancakes");
    assert.equal(typeof candidates[0].payload, "object");
  });

  it("returns multiple candidates when multiple Recipe objects exist", () => {
    const html = readFileSync(join(fixtures, "jsonld-multi.html"), "utf8");
    const scrape = scrapeFromHtmlFixture(html);
    const candidates = buildCandidatesFromScrape(scrape);
    assert.equal(candidates.length, 2);
    assert.deepEqual(
      candidates.map((c) => c.title).sort(),
      ["Grilled Cheese", "Tomato Soup"],
    );
  });

  it("supports @graph embedding and multi @type arrays", () => {
    const html = readFileSync(join(fixtures, "jsonld-graph.html"), "utf8");
    const scrape = scrapeFromHtmlFixture(html);
    const fromText = findRecipesInJsonLdText(scrape.jsonLdTexts[0]);
    assert.equal(fromText.length, 1);
    assert.equal(fromText[0].name, "Chocolate Cake");

    const candidates = buildCandidatesFromScrape(scrape);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].title, "Chocolate Cake");
  });

  it("walks nested objects for Recipe nodes", () => {
    const recipes = findRecipesInJsonLd({
      "@context": "https://schema.org",
      mainEntity: {
        "@type": "Recipe",
        name: "Nested Stew",
      },
    });
    assert.equal(recipes.length, 1);
    assert.equal(recipes[0].name, "Nested Stew");
  });
});

describe("visible-text fallback", () => {
  it("builds a visible-text candidate when no JSON-LD recipes exist", () => {
    const html = readFileSync(join(fixtures, "no-jsonld.html"), "utf8");
    const scrape = scrapeFromHtmlFixture(html);
    const candidates = buildCandidatesFromScrape(scrape);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].method, "visible-text");
    assert.equal(candidates[0].title, "Blog Pasta Night");
    assert.equal(typeof candidates[0].payload, "string");
    assert.match(String(candidates[0].payload), /pasta/i);
  });

  it("returns no candidates for empty/unusable text pages", () => {
    const candidates = buildCandidatesFromScrape({
      jsonLdTexts: [],
      visibleText: "Hi",
      title: "Empty",
      url: "https://example.test/",
    });
    assert.equal(candidates.length, 0);
  });

  it("applies text cap when configured", () => {
    const html = readFileSync(join(fixtures, "no-jsonld.html"), "utf8");
    const scrape = scrapeFromHtmlFixture(html);
    const candidates = buildCandidatesFromScrape(scrape, { textCap: 120 });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].truncated, true);
    assert.ok(String(candidates[0].payload).length <= 120);
  });
});

describe("applyTextCap / restricted URLs", () => {
  it("leaves text unchanged when cap is null", () => {
    assert.deepEqual(applyTextCap("abcdef", null), {
      text: "abcdef",
      truncated: false,
    });
  });

  it("flags restricted browser and store URLs", () => {
    assert.equal(isRestrictedTabUrl("chrome://extensions"), true);
    assert.equal(isRestrictedTabUrl("https://chromewebstore.google.com/detail/x"), true);
    assert.equal(isRestrictedTabUrl("https://www.seriouseats.com/recipe"), false);
  });
});

describe("sample bridge for empty extracts", () => {
  it("injects a selected sample candidate when sample mode is on and scrape is empty", () => {
    const resolved = resolveExtractCandidates({
      candidates: [],
      useSampleRecipe: true,
    });
    assert.equal(resolved.status, "candidates");
    assert.equal(resolved.bridgedSample, true);
    assert.equal(resolved.candidates.length, 1);
    assert.equal(resolved.selectedId, SAMPLE_BRIDGE_CANDIDATE_ID);
    assert.equal(resolved.candidates[0].title, "Skillet Eggs with Toast");
    assert.equal(
      shouldAutoTabulate({
        status: resolved.status,
        selectedId: resolved.selectedId,
        candidates: resolved.candidates,
        llmStatus: "idle",
      }),
      true,
    );
  });

  it("leaves empty extracts empty when sample mode is off", () => {
    const resolved = resolveExtractCandidates({
      candidates: [],
      useSampleRecipe: false,
    });
    assert.equal(resolved.status, "empty");
    assert.equal(resolved.bridgedSample, false);
    assert.equal(resolved.candidates.length, 0);
    assert.equal(resolved.selectedId, null);
  });

  it("does not invent candidates when real ones already exist", () => {
    const real = [
      {
        id: "jsonld-0",
        method: /** @type {const} */ ("jsonld"),
        title: "Real Soup",
        preview: "soup",
        payload: { name: "Real Soup" },
      },
    ];
    const resolved = resolveExtractCandidates({
      candidates: real,
      useSampleRecipe: true,
    });
    assert.equal(resolved.bridgedSample, false);
    assert.equal(resolved.candidates.length, 1);
    assert.equal(resolved.selectedId, "jsonld-0");
  });

  it("sample success chrome still hides the page URL chip after bridge tabulate", () => {
    const chrome = resultChromeMeta({
      usedSample: true,
      llmStatus: "ok",
      pageUrl: "https://www.google.com/",
      pageTitle: "Google",
      selectedTitle: "Skillet Eggs with Toast",
      recipePayload: SAMPLE_RECIPE_PAYLOAD,
    });
    assert.equal(chrome.fromSample, true);
    assert.equal(chrome.pageUrl, "");
    assert.equal(chrome.pageTitle, "");
    assert.equal(chrome.resultTitle, "Skillet Eggs with Toast");
  });

  it("extract on a google-like empty page with sample ON reaches a bridge candidate", async () => {
    const memory = createMemoryStorage();
    memory.session = memory.local;
    await memory.local.set({
      [SETTINGS_STORAGE_KEY]: {
        providerId: "gemini",
        apiKey: "",
        modelId: "",
        engine: "model",
        useSampleRecipe: true,
      },
    });

    const previousChrome = globalThis.chrome;
    globalThis.chrome = {
      tabs: {
        async query() {
          return [{ id: 7, url: "https://www.google.com/", title: "Google" }];
        },
      },
      scripting: {
        async executeScript() {
          // Short non-recipe text → zero candidates from scrape heuristics.
          return [
            {
              result: {
                jsonLdTexts: [],
                visibleText: "Google Search",
                title: "Google",
                url: "https://www.google.com/",
              },
            },
          ];
        },
      },
      storage: memory,
    };

    try {
      const result = await extractActiveTabRecipe({
        t: (key) => key,
      });
      assert.equal(result.ok, true);
      const session = await getExtractionSession(memory);
      assert.ok(session);
      assert.equal(session.status, "candidates");
      assert.equal(session.selectedId, SAMPLE_BRIDGE_CANDIDATE_ID);
      assert.equal(session.candidates[0]?.id, SAMPLE_BRIDGE_CANDIDATE_ID);
      assert.equal(
        shouldAutoTabulate({
          status: session.status,
          selectedId: session.selectedId,
          candidates: session.candidates,
          llmStatus: session.llmStatus || "idle",
        }),
        true,
      );
    } finally {
      globalThis.chrome = previousChrome;
    }
  });

  it("extract on a google-like empty page with sample OFF stays empty", async () => {
    const memory = createMemoryStorage();
    memory.session = memory.local;
    await memory.local.set({
      [SETTINGS_STORAGE_KEY]: {
        providerId: "gemini",
        apiKey: "",
        modelId: "",
        useSampleRecipe: false,
      },
    });

    const previousChrome = globalThis.chrome;
    globalThis.chrome = {
      tabs: {
        async query() {
          return [{ id: 7, url: "https://www.google.com/", title: "Google" }];
        },
      },
      scripting: {
        async executeScript() {
          return [
            {
              result: {
                jsonLdTexts: [],
                visibleText: "Google Search",
                title: "Google",
                url: "https://www.google.com/",
              },
            },
          ];
        },
      },
      storage: memory,
    };

    try {
      const result = await extractActiveTabRecipe({
        t: (key) => key,
      });
      assert.equal(result.ok, true);
      const session = await getExtractionSession(memory);
      assert.ok(session);
      assert.equal(session.status, "empty");
      assert.equal(session.candidates.length, 0);
      assert.equal(session.selectedId, null);
    } finally {
      globalThis.chrome = previousChrome;
    }
  });
});

describe("extract failure must not restore a stale success", () => {
  it("only paints stored sessions that belong to this extract attempt", () => {
    assert.equal(
      shouldPaintSessionAfterExtract({ ok: false }, {
        status: "candidates",
        recipePayload: { version: 1 },
      }),
      false,
      "failed extract must not paint a prior success",
    );
    assert.equal(
      shouldPaintSessionAfterExtract({ ok: false }, {
        status: "error",
        errorCode: "scrape_failed",
      }),
      true,
    );
    assert.equal(
      shouldPaintSessionAfterExtract({ ok: true }, { status: "candidates" }),
      true,
    );
    assert.equal(shouldPaintSessionAfterExtract({ ok: false }, null), false);
  });

  it("persists scrape_failed as an error session instead of leaving the prior recipe", async () => {
    const memory = createMemoryStorage();
    memory.session = memory.local;
    await memory.local.set({
      [SETTINGS_STORAGE_KEY]: { providerId: "gemini", apiKey: "", modelId: "" },
    });
    await saveExtractionSession(
      {
        extractedAt: 1,
        tabId: 9,
        pageUrl: "https://example.test/old",
        pageTitle: "Old recipe",
        status: "candidates",
        candidates: [{ id: "c1", title: "Old", method: "jsonld", preview: "" }],
        selectedId: "c1",
        llmStatus: "ok",
        recipePayload: { version: 1, recipe: { title: "Old" } },
      },
      memory,
    );

    const previousChrome = globalThis.chrome;
    globalThis.chrome = {
      tabs: {
        async query() {
          return [{ id: 42, url: "https://example.test/new", title: "New" }];
        },
      },
      scripting: {
        async executeScript() {
          return [{ result: null }];
        },
      },
      storage: memory,
    };

    try {
      const t = (key, sub) => (sub ? `${key}:${sub}` : key);
      const result = await extractActiveTabRecipe({ t });
      assert.equal(result.ok, false);
      assert.match(String(result.error), /scrape_failed/);

      const session = await getExtractionSession(memory);
      assert.ok(session);
      assert.equal(session.status, "error");
      assert.equal(session.errorCode, "scrape_failed");
      assert.equal(session.candidates.length, 0);
      assert.equal(session.recipePayload, null);
      assert.equal(
        shouldPaintSessionAfterExtract(result, session),
        true,
      );
      const raw = await memory.session.get(EXTRACTION_SESSION_KEY);
      assert.equal(raw[EXTRACTION_SESSION_KEY].status, "error");
    } finally {
      globalThis.chrome = previousChrome;
    }
  });
});

describe("scraped text entities", () => {
  it("decodes HTML entities in the recipe description", () => {
    const raw = JSON.stringify({
      "@type": "Recipe",
      name: "Lasagna",
      description: "there&#39;s more &amp; it&#x27;s good",
    });
    const candidates = buildCandidatesFromScrape({
      jsonLdTexts: [raw],
      visibleText: "",
      title: "there&#39;s a page",
      url: "https://example.com/lasagna",
    });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].title, "Lasagna");
    assert.equal(candidates[0].preview, "there's more & it's good");
    assert.equal(candidates[0].payload.description, "there's more & it's good");
  });

  it("decodes HTML entities in visible page text", () => {
    const candidates = buildCandidatesFromScrape({
      jsonLdTexts: [],
      visibleText:
        "Ingredients\n1 cup flour\nthere&#39;s salt and pepper\nInstructions\nMix everything in a bowl and bake.",
      title: "Weeknight pasta",
      url: "https://example.com/pasta",
    });
    assert.equal(candidates.length, 1);
    assert.match(candidates[0].preview, /there's salt/);
    assert.equal(String(candidates[0].payload).includes("&#39;"), false);
  });
});
