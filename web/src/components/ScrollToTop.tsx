import { useLayoutEffect } from "react";
import { useLocation } from "react-router-dom";

/**
 * Every page change starts at the top, never in the middle or at the bottom
 * (owner rule, all apps). A link with a # anchor may go to its target. The
 * layout effect runs before the pages' own effects, so a page that scrolls to
 * a section when it opens does so after the reset.
 */
export function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useLayoutEffect(() => {
    if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual";
  }, []);
  useLayoutEffect(() => {
    if (hash) return;
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [pathname, hash]);
  return null;
}
