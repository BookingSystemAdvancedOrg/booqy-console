import { flushSync } from "react-dom";
import { prefersReducedMotion } from "./components/motion";

/**
 * The one shared-element helper (owner plan 2026-12-14): opening a customer
 * morphs the name you pressed into the customer page's title, and Back morphs
 * it home again. It uses the View Transitions API on the document, but scoped:
 * only during this navigation does <html> carry data-vt ("open" or "back") and
 * only the two named elements carry `data-vt-shared` (calm.css gives that
 * `view-transition-name: tenant-name`), so the theme and
 * backdrop transitions (theme.ts, glassBackdrop.ts) are untouched. Timings in
 * styles.css (::view-transition-*). Browsers without the API, and "reduce
 * motion", get the plain cut.
 *
 * `from` is the element pressed; `to` is a selector for its twin on the new
 * page (it may be missing, e.g. while the page still loads: then only the
 * page crossfades).
 */
export const SHARED_NAME = "tenant-name";
/** Carries the shared name while a morph runs (calm.css). */
export const ATTR = "data-vt-shared";

type StartViewTransition = (update: () => void | Promise<void>) => { finished: Promise<void> };

/** How long the morph waits for the new page's title before it lets go. */
const WAIT_MS = 250;
const nextFrame = () => new Promise<void>((r) => setTimeout(r, 16));

export function canMorph(): boolean {
  return typeof document !== "undefined" && typeof (document as unknown as { startViewTransition?: unknown }).startViewTransition === "function"
    && !prefersReducedMotion();
}

export function morphTo(go: () => void, { from, to, back = false }: { from: Element | null; to: string; back?: boolean }): boolean {
  if (!canMorph()) { go(); return false; }
  const root = document.documentElement;
  const source = from instanceof HTMLElement ? from : null;
  let target: HTMLElement | null = null;
  source?.setAttribute(ATTR, "");
  root.dataset.vt = back ? "back" : "open";
  const start = (document as unknown as { startViewTransition: StartViewTransition }).startViewTransition.bind(document);
  const vt = start(async () => {
    source?.removeAttribute(ATTR);
    flushSync(go);
    // React Router commits a navigation as a transition, so the new page may land a
    // frame or two later: wait for its title (at most WAIT_MS, then only the page crossfades).
    const until = Date.now() + WAIT_MS;
    while (!(target = document.querySelector<HTMLElement>(to)) && Date.now() < until) await nextFrame();
    target?.setAttribute(ATTR, "");
  });
  const done = () => {
    target?.removeAttribute(ATTR);
    source?.removeAttribute(ATTR);
    delete root.dataset.vt;
  };
  vt.finished.then(done, done);
  return true;
}

/** A plain left click (no new tab, no modifier): the only kind that morphs. */
export function plainClick(e: { button?: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean }): boolean {
  return !e.defaultPrevented && (e.button ?? 0) === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
