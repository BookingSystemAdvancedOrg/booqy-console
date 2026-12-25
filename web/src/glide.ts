/**
 * The chosen option glides, like the "Boka bord · Beställ mat · Catering"
 * tabs on booqy.se: every pick-one control (the page tabs and the chip
 * groups) gets a sand track and one espresso pill (::before) that slides and
 * stretches to the chosen option instead of jumping.
 *
 * The pages render plain buttons; this only measures them and sets
 * data-glide and --glide-x/-y/-w/-h on the group (React never touches those
 * attributes). A group becomes a glider once it has two or more options and
 * one is chosen. The style sits at the end of styles.css.
 */

const GROUPS = [".tabs", ".chips"];
const ACTIVE = ".chip--on, [aria-pressed='true'], [aria-selected='true']";

// padding, a count or a late stylesheet can move the chosen button without any
// DOM change the observer below sees: a change of the group's size places again
let sizes: ResizeObserver | undefined;

function place(bar: HTMLElement) {
  const items = Array.from(bar.children).filter((c): c is HTMLElement => c instanceof HTMLElement && c.matches("button, a"));
  const on = items.find((c) => c.matches(ACTIVE));
  if (!bar.dataset.glide) {
    if (items.length < 2 || !on) return;
    bar.dataset.glide = "track";
    sizes?.observe(bar, { box: "border-box" }); // once: observing again would report again, for ever
  }
  if (!on || !on.getClientRects().length) {
    delete bar.dataset.glideOn;
    return;
  }
  // layout sizes, not getBoundingClientRect: the press feedback shrinks the
  // button for a moment (scale), and the pill would first aim at the smaller
  // button and then jump. offsetLeft/-Top count from the bar's edge and move
  // with it when it scrolls, just like the pill.
  bar.style.setProperty("--glide-x", `${on.offsetLeft}px`);
  bar.style.setProperty("--glide-y", `${on.offsetTop}px`);
  bar.style.setProperty("--glide-w", `${on.offsetWidth}px`);
  bar.style.setProperty("--glide-h", `${on.offsetHeight}px`);
  if (bar.dataset.glideOn === undefined) {
    // the first placement lands without sliding in from the edge
    bar.dataset.glideOn = "";
    requestAnimationFrame(() => requestAnimationFrame(() => { bar.dataset.glidePlaced = ""; }));
  }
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

/** Watches the page once; any group that appears or changes choice is placed again. */
export function installGlide() {
  if (installed || typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  installed = true;
  if (typeof ResizeObserver !== "undefined") sizes = new ResizeObserver(placeAll);
  new MutationObserver(placeAll).observe(document.body, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-pressed", "aria-selected"],
  });
  window.addEventListener("resize", placeAll);
  void document.fonts?.ready.then(placeAll);
  placeAll();
}
