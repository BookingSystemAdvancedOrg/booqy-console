import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OPEN_EVENT, setHelpChatEnabled } from "../features/help/chatState";
import { TopActions } from "./TopActions";

describe("phone top bar", () => {
  afterEach(() => act(() => setHelpChatEnabled(false)));

  it("has Search, Ask Booqy (while the chat is on) and the theme button", () => {
    render(<TopActions />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Search", "Light mode, switch to dark mode"]);
    act(() => setHelpChatEnabled(true));
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Search", "Ask Booqy", "Light mode, switch to dark mode"]);
  });

  it("opens the search and the chat with the pressed button focused, so focus comes back to it", () => {
    act(() => setHelpChatEnabled(true));
    const focused: (string | null | undefined)[] = [];
    const note = () => focused.push(document.activeElement?.getAttribute("aria-label"));
    window.addEventListener("booqy:palette", note);
    window.addEventListener(OPEN_EVENT, note);
    render(<TopActions />);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(screen.getByRole("button", { name: "Ask Booqy" }));
    window.removeEventListener("booqy:palette", note);
    window.removeEventListener(OPEN_EVENT, note);
    expect(focused).toEqual(["Search", "Ask Booqy"]);
  });

  it("is for phones only, and hides the floating help button only while its own shows", () => {
    const css = readFileSync(resolve(__dirname, "topActions.css"), "utf8");
    expect(css).toContain(".top-actions { display: none; }");
    expect(css).toContain("body:has(.top-actions__help) .help-launcher { display: none; }");
  });
});
