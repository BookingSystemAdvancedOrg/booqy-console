import { useNavigate } from "react-router-dom";
import type { MouseEvent } from "react";
import { morphTo, plainClick } from "../viewTransition";

/**
 * Whole-row clicks for lists. A row with class "row-link" lights up on hover
 * (styles.css) and a click anywhere on it does what its name does. Clicks on
 * the row's own links and buttons, and text selection, are left alone; the
 * name stays a real link so keyboards and screen readers work as before.
 */
function ignore(e: MouseEvent): boolean {
  const target = e.target;
  // A click from a portal (a dialog, a lightbox) bubbles up the React tree
  // but is not inside the row on the page: never treat it as a row click.
  if (!(target instanceof Element) || !(e.currentTarget as Element).contains(target)) return true;
  return Boolean(target.closest("a, button, input, select, label, textarea, .row-actions-box, [data-row-stop]")) || Boolean(window.getSelection()?.toString());
}

/** For rows that open a page: Cmd or Ctrl opens it in a new tab, like a link.
 * With `shared`, the row's name (.row-link__name) morphs into the page's
 * title (`shared.to`, viewTransition.ts) and `shared.state` rides along. */
export function useRowOpen() {
  const navigate = useNavigate();
  return (e: MouseEvent, to: string, shared?: { to: string; state?: unknown }) => {
    if (ignore(e)) return;
    if (e.metaKey || e.ctrlKey) { window.open(to, "_blank", "noopener"); return; }
    if (!shared) { navigate(to); return; }
    const name = (e.currentTarget as Element).querySelector(".row-link__name");
    morphTo(() => navigate(to, { state: shared.state }), { from: name, to: shared.to });
  };
}

/** The same morph for the row's own name link (a plain click; Cmd-click still opens a tab). */
export function useMorphLink() {
  const navigate = useNavigate();
  return (e: MouseEvent<HTMLAnchorElement>, to: string, shared: { to: string; state?: unknown; back?: boolean }) => {
    if (!plainClick(e)) return;
    e.preventDefault();
    const from = e.currentTarget;
    morphTo(() => navigate(to, { state: shared.state }), { from, to: shared.to, back: shared.back });
  };
}

/**
 * For rows that open something in place (a modal, a reading pane): a click
 * anywhere on the row. Spread on the <tr>. Keyboards and screen readers use
 * the row's own button instead (<RowButton> in the title cell), because a
 * focusable <tr> has no role once phones lay the table out as cards.
 */
export function rowAction(run: () => void) {
  return {
    onClick: (e: MouseEvent) => { if (!ignore(e)) run(); },
  };
}
