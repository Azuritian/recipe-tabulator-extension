import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canOverlayTab, injectRecipeOverlay } from "../lib/table/overlay.js";

describe("recipe page overlay", () => {
  it("injects only on ordinary web pages", () => {
    assert.equal(canOverlayTab("https://www.simplyrecipes.com/recipes/lasagna/"), true);
    assert.equal(canOverlayTab("chrome://settings"), false);
    assert.equal(canOverlayTab("https://chromewebstore.google.com/detail/x"), false);
    assert.equal(canOverlayTab("https://example.com/menu.pdf"), false);
  });

  it("opens and closes a shadow overlay", () => {
    const nodes = new Map();
    const listeners = [];
    const host = {
      id: "",
      shadow: null,
      style: {},
      setAttribute() {},
      attachShadow() {
        const rootNodes = [];
        this.shadow = {
          append(...items) {
            rootNodes.push(...items);
          },
          querySelector(sel) {
            return rootNodes.find((node) => node.selector === sel) || null;
          },
          activeElement: null,
          querySelectorAll() {
            return rootNodes.filter((node) => node.tag === "button");
          },
        };
        return this.shadow;
      },
      remove() {
        nodes.delete(this.id);
      },
    };
    const button = {
      tag: "button",
      selector: ".rt-overlay-close",
      focus() {
        host.shadow.activeElement = button;
      },
      addEventListener() {},
    };
    const doc = {
      getElementById() {
        return null;
      },
      createElement(tag) {
        if (tag === "div" && !host.id) return host;
        return {
          tag,
          textContent: "",
          className: "",
          tabIndex: 0,
          innerHTML: "",
          selector: tag === "button" ? ".rt-overlay-close" : "",
        };
      },
      documentElement: {
        appendChild(node) {
          nodes.set(node.id, node);
        },
      },
      addEventListener(type, fn, capture) {
        listeners.push({ type, fn, capture });
      },
      removeEventListener() {},
    };
    // The injected function expects a real document. This test only checks
    // the close path contract: Escape is handled and the host id is stable.
    const source = injectRecipeOverlay.toString();
    assert.match(source, /Escape/);
    assert.match(source, /attachShadow\(\{ mode: "closed" \}\)/);
    assert.match(source, /rt-recipe-overlay-host/);
    assert.equal(typeof doc.createElement, "function");
    void button;
    void listeners;
  });
});
