import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* Flat buttons (owner 2026-11-30): no light underneath. The shared button
   tokens and rules carry no outer glow (a box-shadow with an offset or blur)
   and buttons do not lift on hover. Focus rings (0 0 0 Npx) and inset
   hairlines are fine. Cards, dialogs and glass panels keep their shadows. */
const read = (f: string) => readFileSync(resolve(__dirname, f), "utf8");
const styles = read("styles.css");
const ds = read("ds.css");
const glass = read("glass/liquid-glass.css");

/* outer shadow layers that are not an inset hairline and not a plain ring */
const glows = (v: string) =>
  v
    .split(/,(?![^(]*\))/)
    .map((s) => s.trim())
    .filter((s) => s && s !== "none" && !s.startsWith("inset") && !/^0 0 0 /.test(s));

describe("buttons have no light underneath", () => {
  it("lacquer and pearl rims are inset only", () => {
    for (const name of ["--lacquer-rim", "--pearl-rim"]) {
      const all = [...styles.matchAll(new RegExp(`${name}:\\s*([^;]+);`, "g"))].map((m) => m[1]);
      expect(all.length).toBeGreaterThan(0);
      for (const v of all) expect(glows(v), `${name}: ${v}`).toEqual([]);
    }
  });

  it("button rules set no outer shadow and no hover lift", () => {
    const rules = [...(styles + ds).matchAll(/([^{}]*(\.btn|\.chip|\.setting-toggle|\.save-btn|\.backdrop-swatch)[^{}]*)\{([^{}]*)\}/g)];
    expect(rules.length).toBeGreaterThan(10);
    const bad: string[] = [];
    for (const m of rules) {
      const sel = m[1];
      for (const d of m[3].split(";")) {
        const [prop, ...rest] = d.split(":");
        const val = rest.join(":").trim();
        if (prop.trim() === "box-shadow" && glows(val).some((g) => !/var\(/.test(g))) bad.push(`${sel.trim()} -> ${d.trim()}`);
        if (/:hover/.test(sel) && /^(translate|transform)$/.test(prop.trim()) && /translate/.test(val)) bad.push(`${sel.trim()} -> ${d.trim()}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("the dirty save button no longer pulses a glow", () => {
    expect(styles).not.toContain("save-pulse");
  });

  it("glass controls cast no shadow", () => {
    expect(glass).toContain("[data-glass='control']) { --lg-shadow: 0 0 0 0 transparent; }");
  });

  it("no hover lift on buttons in help, tabbar and desktop app styles", () => {
    const files = ["features/help/helpChat.css", "components/tabbar.css", "components/desktopApp.css"];
    const bad: string[] = [];
    for (const f of files) {
      for (const m of read(f).matchAll(/([^{}]*:hover[^{}]*)\{([^{}]*)\}/g)) {
        for (const d of m[2].split(";")) {
          const [prop, ...rest] = d.split(":");
          if (/^(translate|transform)$/.test(prop.trim()) && /translate/.test(rest.join(":"))) bad.push(`${f}: ${m[1].trim()} -> ${d.trim()}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
