import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stepInstructionCells, tableCells } from "./helpers/html-grid.js";

describe("html-grid helper", () => {
  it("reads a rowspan step cell that starts below the first row", () => {
    const html =
      '<table><tbody><tr><th>a</th><td data-column-id="s1"></td></tr>' +
      '<tr><th>b</th><td rowspan="2" data-column-id="s1"><div class="rt-step-instruction">x</div></td></tr>' +
      "<tr><th>c</th></tr></tbody></table>";
    assert.equal(tableCells(html).length, 5);
    assert.deepEqual(stepInstructionCells(html, ["s1"]).get("s1"), { rowStart: 1, span: 2, count: 1 });
  });
});
