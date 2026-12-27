/**
 * Every pick-one control (the page tabs and the chip groups) is marked as a
 * track with data-glide once it has two or more options and one is chosen.
 * The pages render plain buttons; React never touches the attribute. The look
 * is in styles.css: a solid track and a solid pill on the chosen option.
 */

const GROUPS = [".tabs", ".chips"];
const ACTIVE = ".chip--on, [aria-pressed='true'], [aria-selected='true']";

function place(bar: HTMLElement) {
  if (bar.dataset.glide) return;
  const items = Array.from(bar.children).filter((c) => c.matches("button, a"));
  if (items.length > 1 && items.some((c) => c.matches(ACTIVE))) bar.dataset.glide = "track";
}

let queued = false;
function placeAll() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    for (const selector of GROUPS) document.querySelectorAll<HTMLElement>(selector).forEach(place);
  });
}

let installed = false;

/** Watches the page once; any group that appears or gets a choice is marked. */
export function installGlide() {
  if (installed || typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  installed = true;
  new MutationObserver(placeAll).observe(document.body, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-pressed", "aria-selected"],
  });
  placeAll();
}
