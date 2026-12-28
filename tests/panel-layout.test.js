import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("../shared/shell.css", import.meta.url), "utf8");
const sidepanel = readFileSync(
  new URL("../sidepanel/sidepanel.html", import.meta.url),
  "utf8",
);
const dashboard = readFileSync(
  new URL("../dashboard/dashboard.js", import.meta.url),
  "utf8",
);

describe("side panel table scroll", () => {
  it("keeps the action bar in normal flow under a height-bounded body", () => {
    assert.match(css, /html:has\(main\.shell\)[\s\S]*overflow:\s*hidden/);
    assert.match(css, /main\.shell\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/);
    assert.match(css, /\.actionbar\s*\{[^}]*position:\s*static/);
    assert.equal(/\.actionbar\s*\{[^}]*position:\s*sticky/.test(css), false);
    assert.match(
      css,
      /main\.shell > \.panel-body:has\(#state-selected:not\(\[hidden\]\) #llm-result:not\(\[hidden\]\)\)\s*\{[^}]*overflow:\s*hidden/,
    );
    assert.match(css, /main\.shell \.rt-table-root\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*auto/);
    assert.match(css, /tr\[data-kind="notes"\] \.rt-prep-text\s*\{[^}]*white-space:\s*normal/);
  });

  it("places the action bar after the scrolling body, not over the table", () => {
    const bodyAt = sidepanel.indexOf('class="panel-body"');
    const tableAt = sidepanel.indexOf('id="recipe-table-root"');
    const barAt = sidepanel.indexOf('class="actionbar"');
    assert.ok(bodyAt > 0 && tableAt > bodyAt && barAt > tableAt);
    assert.ok(barAt > sidepanel.lastIndexOf("</section>"));
    assert.match(dashboard, /showToolsInSteps:\s*settings\.showToolsInSteps/);
  });
});
