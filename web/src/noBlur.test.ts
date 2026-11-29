import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { blurInOutput, stripBlur } from "../scripts/no-blur.mjs";

/* Real glass everywhere (owner 2026-11-29): no CSS blur anywhere in the
   console. Every glass surface is a lens (glass/liquidGlass.ts) that bends the
   sharp wallpaper; scrims are a plain tint; soft drop shadows (box-shadow,
   drop-shadow) are shadows, not blur, and stay. This reads every CSS, TS, JS
   and HTML file of the web app and the desktop shell (not node_modules or
   dist) and fails on any blur: backdrop-filter or filter blur(), a
   backdropFilter with blur, Tailwind blur classes and feGaussianBlur (the lens
   engine needs none). element.blur() and fireEvent.blur() are focus calls,
   not CSS, and are allowed. */
const REPO = resolve(__dirname, "../..");
const ROOTS = ["web/src", "web/public", "web/scripts", "web/index.html", "desktop", "e2e"];
const SKIP_DIR = new Set(["node_modules", "dist", "build", "release", "out", ".vite"]);
const EXT = /\.(css|scss|ts|tsx|js|jsx|mjs|cjs|html|svg)$/;
const SELF = resolve(__filename);

function files(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return EXT.test(path) ? [path] : [];
  return readdirSync(path).flatMap((f) => (SKIP_DIR.has(f) ? [] : files(join(path, f))));
}

const ALL = ROOTS.flatMap((r) => files(join(REPO, r))).filter((f) => f !== SELF);

const RULES: [string, RegExp][] = [
  // blur( as a CSS function: "filter: blur(", "backdrop-filter:blur(", "saturate(1.2) blur(", "'blur(2px)'" (not .blur())
  ["blur()", /(^|[^.\w$])blur\(/m],
  ["feGaussianBlur", /feGaussianBlur/i],
  ["backdropFilter with blur", /backdrop-?filter[^;\n]*blur/i],
  ["Tailwind blur class", /(^|[\s"'`:])(backdrop-blur(-[\w.[\]]+)?|blur-(none|sm|md|lg|xl|2xl|3xl|\[[^\]]*\]))(?=[\s"'`]|$)/m],
  ["blur class in markup", /class(Name)?=["'`{][^>\n]*\bblur\b/],
];

describe("no CSS blur anywhere (real glass)", () => {
  it("scans the console's UI files", () => {
    expect(ALL.length).toBeGreaterThan(100);
    expect(ALL.some((f) => f.endsWith("glass/liquid-glass.css"))).toBe(true);
    expect(ALL.some((f) => f.endsWith("desktop/updates.cjs"))).toBe(true);
  });

  it("finds no blur in any CSS, TS, JS or HTML file", () => {
    const offenders: string[] = [];
    for (const file of ALL) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        for (const [name, re] of RULES) if (re.test(line)) offenders.push(`${relative(REPO, file)}:${i + 1} ${name}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it("has no trace of the old frosted glass: noise filter, refraction class, blur fallbacks, see-through desktop page", () => {
    const css = ALL.filter((f) => f.endsWith(".css")).map((f) => readFileSync(f, "utf8")).join("\n");
    const code = ALL.map((f) => readFileSync(f, "utf8")).join("\n");
    expect(existsSync(resolve(__dirname, "glassFilter.ts"))).toBe(false);
    expect(existsSync(resolve(__dirname, "assets/backdrop.webp"))).toBe(false);
    expect(code).not.toMatch(/#booqy-glass\b|["']booqy-glass["']/);
    expect(css).not.toMatch(/\.glass-refract\b/);
    expect(css).not.toMatch(/@supports\s+not\s*\(\s*\(?\s*(-webkit-)?backdrop-filter/);
    expect(css).not.toMatch(/--blur-(main|side|pop|modal)|--glass-blur/);
    expect(css).not.toMatch(/html\.is-desktop-glass/);
  });

  it("keeps the vendored brand sheet free of blur in the bundle (scripts/no-blur.mjs)", () => {
    const sheet = resolve(__dirname, "../node_modules/@booqy/brand/dist/brand.css");
    const out = stripBlur(readFileSync(sheet, "utf8"));
    expect(out).not.toMatch(/blur\(/);
    expect(out).not.toMatch(/\.glass-refract\b/);
    // only blur goes: the brand's own surfaces and tokens stay
    expect(out).toContain(".bq-bar");
    expect(out).toContain("--bq-snow-rgb");
  });

  it("strips blur from a sheet and keeps everything else", () => {
    const css = `.a{color:red;-webkit-backdrop-filter:blur(4px) saturate(1.2);backdrop-filter:blur(4px)}.glass-refract .a{backdrop-filter:url(#x) blur(2px)}.b,.glass-refract .b{filter:blur(3px);opacity:.5}@supports not ((backdrop-filter:blur(1px))){.a{background:#fff}}@media (min-width:1px){.c{filter:blur(1px) saturate(2)}.d{filter:drop-shadow(0 2px 4px #000)}}`;
    const out = stripBlur(css);
    expect(out).not.toMatch(/blur\(/);
    expect(out).toContain(".a{color:red}");
    expect(out).toContain(".b{opacity:.5}");
    expect(out).toContain("drop-shadow(0 2px 4px #000)");
    expect(out).not.toContain("@supports");
  });

  it("fails the build on blur in any emitted file, whatever path it came by", () => {
    const fn = "bl" + "ur(";
    expect(blurInOutput("assets/index.css", `.a{filter:${fn}4px)}`)).toEqual(["CSS blur"]);
    expect(blurInOutput("assets/index.js", `n.setAttribute("x","fe${"Gaussian"}Blur")`)).toEqual(["Gaussian blur primitive"]);
    expect(blurInOutput("assets/index.js", `e.style.backdropFilter="${fn}2px)"`)).toEqual(["blur with a length"]);
    // focus calls and drop shadows are fine
    expect(blurInOutput("assets/index.js", "a.blur();document.activeElement?.blur()")).toEqual([]);
    expect(blurInOutput("assets/index.css", ".d{filter:drop-shadow(0 2px 4px #000)}")).toEqual([]);
  });
});
