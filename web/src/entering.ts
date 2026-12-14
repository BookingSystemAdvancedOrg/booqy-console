/**
 * Lists print in (owner plan 2026-12-14, ux-motion #3): when a table (or the
 * phone list, the same .table-wrap) first appears it gets `.is-entering` for
 * 420 ms, and while it has it the first eight rows drop in 30 ms apart
 * (styles.css: calm.css "rows print in"); rows past the eighth come with the
 * eighth. It is set only when the .table-wrap element itself is added to the
 * page, so a live refetch, a filter or a sort (same element, new rows) never
 * replays it. With "reduce motion" nothing is set.
 */
import { prefersReducedMotion } from "./components/motion";

export const ENTERING_MS = 420;
const SELECTOR = ".table-wrap";

/** Marks one freshly mounted list. */
export function markEntering(el: Element) {
  if (prefersReducedMotion() || el.classList.contains("skel-card")) return;
  el.classList.add("is-entering");
  window.setTimeout(() => el.classList.remove("is-entering"), ENTERING_MS);
}

function scan(node: Node) {
  if (!(node instanceof Element)) return;
  if (node.matches(SELECTOR)) markEntering(node);
  node.querySelectorAll(SELECTOR).forEach(markEntering);
}

let installed = false;

/** Watches the page once for lists that appear. */
export function installEntering(root: Node = document.body): MutationObserver | null {
  if (typeof MutationObserver === "undefined" || (installed && root === document.body)) return null;
  if (root === document.body) installed = true;
  const mo = new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach(scan);
  });
  mo.observe(root, { childList: true, subtree: true });
  return mo;
}
