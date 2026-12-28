import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("manifest.json (Phase 0 smoke)", () => {
  const raw = readFileSync(join(root, "manifest.json"), "utf8");
  const manifest = JSON.parse(raw);

  it("is valid JSON with manifest_version 3", () => {
    assert.equal(manifest.manifest_version, 3);
  });

  it("declares a name", () => {
    assert.ok(typeof manifest.name === "string" && manifest.name.length > 0);
  });

  it("includes activeTab among permissions", () => {
    assert.ok(Array.isArray(manifest.permissions));
    assert.ok(manifest.permissions.includes("activeTab"));
  });

  it("grants only Gemini and xAI host permissions (no broad hosts)", () => {
    assert.deepEqual(manifest.host_permissions, [
      "https://generativelanguage.googleapis.com/*",
      "https://api.x.ai/*",
    ]);
    for (const host of manifest.host_permissions) {
      assert.equal(host.includes("<all_urls>"), false);
      assert.equal(host === "*://*/*", false);
    }
  });

  it("wires popup, side panel, options, and module service worker", () => {
    assert.equal(manifest.action?.default_popup, "popup/popup.html");
    assert.equal(manifest.side_panel?.default_path, "sidepanel/sidepanel.html");
    assert.equal(manifest.options_ui?.page, "options/options.html");
    assert.equal(manifest.background?.service_worker, "service-worker.js");
    assert.equal(manifest.background?.type, "module");
  });

  it("sets default_locale for i18n", () => {
    assert.equal(manifest.default_locale, "en");
  });
});

describe("shell.css panel + table constraints", () => {
  const css = readFileSync(join(root, "shared/shell.css"), "utf8");

  it("forces [hidden] to display:none so flex states do not stack", () => {
    assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
  });

  it("sizes step columns from their contents up to 16rem", () => {
    assert.match(css, /table-layout:\s*auto/);
    assert.match(css, /--rt-step-col-max:\s*16rem/);
    assert.match(css, /col\.rt-col-step/);
  });

  it("draws step borders on the right and bottom, and lets a gap drop the right border", () => {
    assert.match(css, /\.rt-cell\.is-step-block\s*\{[^}]*border-right:\s*2px solid/);
    assert.match(css, /\.rt-cell\.is-step-block\s*\{[^}]*border-bottom:\s*2px solid/);
    assert.match(css, /\.rt-cell\.righthide\s*\{[^}]*border-right:\s*hidden/);
    assert.equal(/\.rt-cell\.is-step-block\s*\{[^}]*border-left:\s*2px/.test(css), false);
    assert.equal(/\.rt-row-label--region-right\s*\{[^}]*inset -2px/.test(css), false);
    // General cell reset stays; label padding must win via higher specificity.
    assert.match(
      css,
      /\.rt-recipe-table th,\s*\n\s*\.rt-recipe-table td\s*\{\s*\n\s*padding:\s*0;/,
    );
    assert.match(
      css,
      /\.rt-recipe-table th\.rt-row-label\s*\{\s*\n\s*padding:\s*4px 4px 4px 18px;/,
    );
    // Bare `.rt-row-label { padding: ... }` loses to the th/td reset — forbid it.
    // (Do not match `th.rt-row-label`, which is the winning selector.)
    assert.equal(
      /(^|[^.\w-])\.rt-row-label\s*\{[^}]*padding:\s*4px 4px 4px 18px;/.test(css),
      false,
    );
  });
});
