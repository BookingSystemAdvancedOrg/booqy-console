import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* jsdom has no layout: read the sheets. */
const read = (p: string) => readFileSync(resolve(__dirname, p), "utf8");
const styles = read("styles.css");

describe("chosen plan and choice cards", () => {
  it("are solid espresso with a tick, also under the pointer (after the hover rule)", () => {
    const on = styles.indexOf(".plan--on, .plan--on:hover, .choice--on, .choice--on:hover { background: #1a120e;");
    expect(on).toBeGreaterThan(styles.indexOf(".plan:hover, .choice:hover, .logo-option:hover"));
    expect(styles).toContain(':root[data-theme="dark"] .choice--on:hover { background: #f6f1ea;');
    expect(styles).toContain(".plan--on::before, .choice--on::before { content: \"\\2713\";");
  });

  it("show as cards at rest, on a sheet that is nearly solid", () => {
    expect(styles).toContain(".plan, .choice { background: color-mix(in srgb, var(--print) 6%, transparent); }");
  });

  it("lays plans out 1, 2, then 4 across", () => {
    expect(styles).toContain(".plans { display: grid; grid-template-columns: minmax(0, 1fr);");
    expect(styles).toContain("@media (min-width: 600px) { .plans { grid-template-columns: repeat(2, minmax(0, 1fr)); } }");
    expect(styles).toContain("@media (min-width: 900px) { .plans { grid-template-columns: repeat(4, minmax(0, 1fr)); } }");
    expect(styles).toMatch(/\.plan \{[^}]*min-height: 72px;/);
  });

  it("keeps a label with an info icon on the same 20 px line", () => {
    expect(styles).toContain(".field__label { line-height: 20px; }\n.field__label .info-tip { vertical-align: top; }");
  });

  it("counts up in 450 ms, the pop and the chip following", () => {
    expect(read("components/motion.tsx")).toContain("const COUNT_MS = 450;");
    expect(read("components/motion.tsx")).toContain("delayMs = 300");
    expect(read("calm.css")).toContain("animation: delta-in 120ms var(--ease-out) 300ms both;");
  });
});
