import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CONSOLE_GLASS } from "./glass/consoleGlass";

/* Bars that float over scrolling content are solid (owner plan: glass is for
   navigation over the wallpaper only). jsdom has no layout: read the sheets. */
const read = (p: string) => readFileSync(resolve(__dirname, p), "utf8");
/** The declarations of the first rule whose selector list is exactly `selector`. */
const rule = (css: string, selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};
const glass = JSON.stringify(CONSOLE_GLASS);

describe("solid save bars", () => {
  it("are not glass", () => {
    expect(glass).not.toContain(".save-bar--dirty");
    expect(glass).not.toContain(".submit-bar");
  });

  it("are painted with the surface colour and one shadow", () => {
    expect(rule(read("components/saveBar.css"), ".save-bar--dirty")).toContain("background: var(--bq-surface);");
    expect(read("styles.css")).toContain(".submit-bar { border-top: 0; border-radius: var(--r-lg); margin-top: 12px; background: var(--bq-surface);");
  });

  it("keeps Unsaved, Discard and Save plan on one row in a card on a phone", () => {
    const phone = read("components/saveBar.css").split("@media (max-width: 600px)")[1];
    expect(phone).toContain(".card .save-bar--dirty { margin-inline: -10px; }");
    expect(phone).toMatch(/\.save-bar__status \{[^}]*letter-spacing: 0; text-transform: none;/);
  });

  it("leaves room below a focused field", () => {
    expect(read("components/saveBar.css")).toContain("scroll-padding-bottom: calc(var(--savebar-room) + var(--tabbar-room, 0px));");
    expect(read("components/saveBar.css")).toContain("scroll-margin-bottom: calc(var(--savebar-room) + var(--tabbar-room, 0px));");
  });
});

describe("solid floating bars", () => {
  it("paints the menus and the Workspace sheet solid", () => {
    expect(glass).not.toContain(".menu-pop");
    expect(glass).not.toContain(".ws-sheet");
    expect(read("calm.css").slice(read("calm.css").indexOf("\n.menu-pop {"))).toContain("background: var(--bq-surface);");
    expect(read("components/tabbar.css")).toMatch(/\.ws-sheet \{[^}]*background: var\(--bq-surface\);/);
  });

  it("paints the search palette solid too, it is read and typed in", () => {
    expect(rule(read("ds.css"), ".palette")).toContain("background: var(--bq-surface);");
    expect(CONSOLE_GLASS.pop).not.toContainEqual(expect.objectContaining({ selector: expect.stringContaining(".palette") }));
  });

  it("leaves only the top bar (the desktop side menu) as glass", () => {
    for (const sel of [".tabbar", ".flow-progress", ".help-panel"]) expect(glass).not.toContain(sel);
  });

  it.each([
    ["components/tabbar.css", "  .tabbar"],
    ["components/stepFlow.css", ".flow-progress"],
    ["features/help/helpChat.css", ".help-panel"],
  ])("paints %s %s solid", (file, sel) => {
    const body = rule(read(file), sel);
    expect(body).toContain("background: var(--bq-surface);");
    expect(body).not.toContain("--lg-");
  });

  it("paints the top bar solid below the side menu's width, and cards nearly solid", () => {
    expect(read("styles.css")).toContain("@media (max-width: 1023px) {\n  :root .topbar { background: var(--bq-surface);");
    expect(read("styles.css")).toContain("color-mix(in srgb, var(--bq-surface) 94%, transparent)");
  });

  it("has almost no colour fringe on glass", () => {
    const css = read("glass/liquid-glass.css");
    expect(css.match(/--lg-chroma: [\d.]+/g)).toEqual(["--lg-chroma: 0.02"]);
  });
});
