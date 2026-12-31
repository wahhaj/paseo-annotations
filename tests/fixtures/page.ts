/*
 * A browser page for the tests. Import it before React, Tiptap or plugin code:
 * they look for `window` and `document` when they load.
 */

import { JSDOM } from "jsdom";

const { window } = new JSDOM("<!doctype html><body></body>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});

const names = [
  "window",
  "document",
  "navigator",
  "localStorage",
  "Node",
  "Element",
  "HTMLElement",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "MutationObserver",
  "DOMParser",
  "getSelection",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;
for (const name of names) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: window[name] });
}

// jsdom has no layout. Everything counts as shown except what sits under `display: none`.
const RECT = { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10, x: 0, y: 0 };
window.Element.prototype.getClientRects = function getClientRects(this: Element) {
  for (let node: Element | null = this; node; node = node.parentElement) {
    if ((node as HTMLElement).style?.display === "none") return [] as unknown as DOMRectList;
  }
  return [RECT] as unknown as DOMRectList;
};
window.Range.prototype.getClientRects = () => [RECT] as unknown as DOMRectList;
window.Range.prototype.getBoundingClientRect = () => RECT as DOMRect;
// Not in jsdom; returning false takes the plugin's own fallback for textareas.
window.document.execCommand = () => false;
