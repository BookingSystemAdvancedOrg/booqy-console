import type { MouseEvent } from "react";
import { openHelpChat, useHelpChatEnabled } from "../features/help/chatState";
import { HelpIcon } from "../features/help/HelpIcon";
import { Icon, openPalette } from "./ds";
import { ThemeToggle } from "./ThemeToggle";
import "./topActions.css";

/** Safari does not focus a pressed button: do it, so closing comes back here. */
const from = (open: () => void) => (e: MouseEvent<HTMLButtonElement>) => { e.currentTarget.focus(); open(); };

/** Phones: search, Ask Booqy and the theme, at the right of the top bar. */
export function TopActions() {
  const help = useHelpChatEnabled();
  return (
    <span className="top-actions">
      <button type="button" className="top-actions__btn" aria-label="Search" onClick={from(openPalette)}><Icon name="search" size={20} /></button>
      {help && <button type="button" className="top-actions__btn top-actions__help" aria-label="Ask Booqy" onClick={from(openHelpChat)}><HelpIcon size={20} /></button>}
      <ThemeToggle className="top-actions__btn" />
    </span>
  );
}
