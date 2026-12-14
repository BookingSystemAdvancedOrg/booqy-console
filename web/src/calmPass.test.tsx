import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ENTERING_MS, installEntering } from "./entering";
import { MenuButton } from "./components/RowActions";
import { CtaAddLink, CtaButton } from "./components/ds";
import { CountUp } from "./components/motion";
import { PrintedTicket } from "./components/StepFlow";
import { SkelCard } from "./components/Skeleton";
import { FilterSheet } from "./components/FilterSheet";
import { useMorphLink, useRowOpen } from "./components/rowLink";
import { ATTR } from "./viewTransition";
import { LOUD } from "./press";
import { CompanyRows } from "./pages/TenantPage";
import { Field } from "./components/ui";

// The calm pass (owner plan 2026-12-14): focus, list entry, menus, the quiet
// CTA, the till tick, the printed ticket, the printing skeleton and the
// customer name's shared-element morph.

const SRC = resolve(__dirname);
const read = (p: string) => readFileSync(join(SRC, p), "utf8");
const motion = (reduce: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: reduce && q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); sessionStorage.clear(); });

describe("keyboard focus (WCAG 1.4.11)", () => {
  it("is one solid 2 px ring in the print colour, loaded after every component sheet", () => {
    const css = read("focus.css");
    expect(css).toMatch(/:focus-visible:not\(tr[^)]*\) \{\s*outline-style: solid !important;\s*outline-width: 2px !important;\s*outline-color: var\(--print\) !important;\s*outline-offset: 2px !important;/);
    // the old translucent tan rings draw nothing
    expect(css).toMatch(/--focus: transparent;/);
    expect(css).toMatch(/--field-ring: transparent;/);
    const imports = [...read("main.tsx").matchAll(/^import "(\.[^"]+\.css)";/gm)].map((m) => m[1]);
    expect(imports.indexOf("./focus.css")).toBe(imports.length - 2);
  });

  it("gives a keyboard-focused .btn a solid outline (the real sheet)", async () => {
    const style = document.createElement("style");
    // jsdom has no :focus-visible; a keyboard focus is what it means, so read it as :focus here
    style.textContent = read("focus.css").replaceAll(":focus-visible", ":focus");
    document.head.append(style);
    render(<button className="btn">Save</button>);
    await userEvent.tab();
    const btn = screen.getByRole("button", { name: "Save" });
    expect(btn).toHaveFocus();
    expect(getComputedStyle(btn).outlineStyle).toBe("solid");
    expect(getComputedStyle(btn).outlineWidth).toBe("2px");
    style.remove();
  });
});

describe("no bounce", () => {
  it("has no overshoot easing left in the motion tokens", () => {
    const all = read("ds.css") + read("components/stepFlow.css") + read("updateNotice.ts") + read("calm.css");
    expect(all).not.toMatch(/cubic-bezier\(\s*0?\.34,\s*1\.56/);
  });
});

describe("lists print in once (entering.ts)", () => {
  it("marks a new list on mount, clears it after 420 ms and never on a live refresh", async () => {
    motion(false);
    vi.useFakeTimers();
    const root = document.createElement("div");
    document.body.append(root);
    const mo = installEntering(root)!;
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    wrap.innerHTML = "<table><tbody><tr><td>a</td></tr></tbody></table>";
    root.append(wrap);
    await Promise.resolve();
    expect(wrap).toHaveClass("is-entering");
    vi.advanceTimersByTime(ENTERING_MS);
    expect(wrap).not.toHaveClass("is-entering");
    // a refetch: new rows in the same list
    wrap.querySelector("tbody")!.insertAdjacentHTML("beforeend", "<tr><td>b</td></tr>");
    await Promise.resolve();
    expect(wrap).not.toHaveClass("is-entering");
    mo.disconnect();
    root.remove();
  });

  it("does nothing with reduced motion", async () => {
    motion(true);
    const root = document.createElement("div");
    document.body.append(root);
    const mo = installEntering(root)!;
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    root.append(wrap);
    await Promise.resolve();
    expect(wrap).not.toHaveClass("is-entering");
    mo.disconnect();
    root.remove();
  });
});

describe("More menu (MenuButton)", () => {
  it("opens from its trigger, runs an item, and closes on Escape with the focus back", async () => {
    motion(true);
    const run = vi.fn();
    render(<MenuButton label="More" items={[
      { key: "a", label: "Export daily (CSV)", onSelect: run },
      { key: "b", label: "Import from Stripe", onSelect: () => {}, disabled: true },
    ]} />);
    const trigger = screen.getByRole("button", { name: /More/ });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    await userEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "More" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Export daily (CSV)" })).toHaveFocus();
    expect(screen.getByRole("menuitem", { name: "Import from Stripe" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("menuitem", { name: "Export daily (CSV)" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps the page order on Tab: focus goes to the control after the trigger, Shift+Tab to the trigger", async () => {
    motion(true);
    render(<><MenuButton label="More" items={[{ key: "a", label: "Export daily (CSV)", onSelect: () => {} }]} /><button>After</button></>);
    const trigger = screen.getByRole("button", { name: /More/ });
    await userEvent.click(trigger);
    await userEvent.tab();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
    await userEvent.click(trigger);
    await userEvent.tab({ shift: true });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("shows what an item is doing in the trigger", () => {
    render(<MenuButton label="More" busy status="Reading Stripe…" items={[]} />);
    expect(screen.getByRole("button", { name: /Reading Stripe/ })).toHaveAttribute("aria-busy", "true");
  });
});

describe("Filters sheet (FinancePage on phones)", () => {
  it("shows the active range on its chip and opens the filters in a dialog", async () => {
    motion(true);
    render(<FilterSheet summary="3 months, 1 Oct to 14 Dec 2026"><button>12 months</button></FilterSheet>);
    const chip = screen.getByRole("button", { name: /Filters/ });
    expect(chip).toHaveTextContent("3 months, 1 Oct to 14 Dec 2026");
    await userEvent.click(chip);
    expect(screen.getByRole("dialog", { name: "Filters" })).toContainElement(screen.getByRole("button", { name: "12 months" }));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps Tab inside the sheet (aria-modal): from Done back to the first control", async () => {
    motion(true);
    render(<><FilterSheet summary="3 months"><button>12 months</button></FilterSheet><button>Behind</button></>);
    await userEvent.click(screen.getByRole("button", { name: /Filters/ }));
    screen.getByRole("button", { name: "Done" }).focus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "12 months" })).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Done" })).toHaveFocus();
  });
});

describe("Field with an (i) tip", () => {
  it("still labels the control, not the (i) button", async () => {
    render(<Field label="Org. number" tip="10 digits, the dash is added for you"><input /></Field>);
    const input = screen.getByLabelText("Org. number");
    expect(input.tagName).toBe("INPUT");
    expect(screen.getByRole("textbox", { name: "Org. number" })).toBe(input);
    await userEvent.click(screen.getByText("Org. number"));
    expect(input).toHaveFocus();
  });

  it("keeps the control's own id", () => {
    render(<Field label="Slug" tip="Lowercase id"><input id="f-slug" /></Field>);
    expect(screen.getByLabelText("Slug")).toHaveAttribute("id", "f-slug");
  });
});

describe("quiet CTAs", () => {
  it("never swaps the label on hover: the label is the only text", () => {
    render(<MemoryRouter><CtaAddLink to="/tenants/new" label="New customer" /><CtaButton label="Rebuild" /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "New customer" }).textContent).toBe("New customer");
    expect(screen.getByRole("button", { name: "Rebuild" }).textContent).toBe("Rebuild");
    expect(document.querySelector(".cta-win, .cta-add-person")).toBeNull();
  });

  it("never loops the paper plane: no flight state", () => {
    render(<CtaButton label="Rebuild" />);
    expect(screen.getByRole("button")).not.toHaveClass("is-flying");
  });

  it("keeps the full press signal for the primary CTA and the centre +", () => {
    expect(LOUD).toBe(".btn--primary.cta, .tabbar__new");
  });
});

describe("till tick (CountUp)", () => {
  it("flashes the tile on a live change after the first count, not on mount", () => {
    motion(false);
    vi.useFakeTimers();
    const { container, rerender } = render(<div className="kpi"><CountUp value={100} format={(n) => `${Math.round(n)}`} /></div>);
    const tile = container.querySelector(".kpi")!;
    expect(tile).not.toHaveClass("till-tick");
    act(() => { vi.advanceTimersByTime(1500); });
    rerender(<div className="kpi"><CountUp value={120} format={(n) => `${Math.round(n)}`} /></div>);
    expect(tile).toHaveClass("till-tick");
    act(() => { vi.advanceTimersByTime(700); });
    expect(tile).not.toHaveClass("till-tick");
  });

  it("does not flash with reduced motion", () => {
    motion(true);
    const { container, rerender } = render(<div className="kpi"><CountUp value={100} format={(n) => `${n}`} /></div>);
    rerender(<div className="kpi"><CountUp value={120} format={(n) => `${n}`} /></div>);
    expect(container.querySelector(".kpi")).not.toHaveClass("till-tick");
    expect(screen.getByText("120")).toBeInTheDocument();
  });
});

describe("New customer's ticket (PrintedTicket)", () => {
  it("prints once per customer, then is simply there", () => {
    motion(false);
    vi.useFakeTimers();
    const lines: [string, string][] = [["Slug", "roma"], ["Plan", "Starter"], ["Locations", "1"]];
    const first = render(<PrintedTicket id="t-print" title="Roma" lines={lines} />);
    const ticket = screen.getByRole("group", { name: "Ticket for Roma" });
    expect(ticket).toHaveClass("printed-ticket--feed");
    expect(ticket).toHaveTextContent("SlugromaPlanStarterLocations1");
    first.unmount();
    render(<PrintedTicket id="t-print" title="Roma" lines={lines} />);
    expect(screen.getByRole("group", { name: "Ticket for Roma" })).not.toHaveClass("printed-ticket--feed");
  });
});

describe("loading prints like a receipt (Skeleton)", () => {
  it("has no sheen and staggers the printed lines from the top", () => {
    const { container } = render(<SkelCard lines={3} />);
    expect(container.querySelector(".skel-sheen")).toBeNull();
    const lines = [...container.querySelectorAll<HTMLElement>(".skel-block")].map((b) => b.style.getPropertyValue("--i"));
    expect(lines).toEqual(["0", "1", "2", "3"]);
  });
});

describe("opening a customer morphs its name (viewTransition.ts)", () => {
  function Rows() {
    const open = useRowOpen();
    const morph = useMorphLink();
    return (
      <table><tbody>
        <tr className="row-link" onClick={(e) => open(e, "/tenants/t1", { to: "[data-vt-title]", state: { name: "Roma" } })}>
          <td><a href="/tenants/t1" className="row-link__name" onClick={(e) => morph(e, "/tenants/t1", { to: "[data-vt-title]", state: { name: "Roma" } })}>Roma</a></td>
          <td>Active</td>
        </tr>
      </tbody></table>
    );
  }
  function Title() {
    const name = (useLocation().state as { name?: string } | null)?.name;
    return <h1 data-vt-title="">{name}</h1>;
  }
  const page = () => render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes><Route path="/" element={<Rows />} /><Route path="/tenants/:id" element={<Title />} /></Routes>
    </MemoryRouter>,
  );

  it("runs the navigation inside a view transition and names the pressed name, then the title", async () => {
    motion(false);
    let named = false;
    let finish = () => {};
    let updated: Promise<void> = Promise.resolve();
    const start = vi.fn((update: () => Promise<void>) => {
      named = (document.querySelector(".row-link__name") as HTMLElement).hasAttribute(ATTR);
      updated = update();
      return { finished: new Promise<void>((r) => { finish = r; }) };
    });
    (document as unknown as { startViewTransition: unknown }).startViewTransition = start;
    try {
      page();
      await userEvent.click(screen.getByRole("link", { name: "Roma" }));
      expect(start).toHaveBeenCalledTimes(1);
      expect(named).toBe(true);
      await act(async () => { await updated; });
      const title = screen.getByRole("heading", { name: "Roma" });   // the name rode along in the state
      expect(title).toHaveAttribute(ATTR);
      expect(document.documentElement.dataset.vt).toBe("open");
      await act(async () => { finish(); });
      expect(title).not.toHaveAttribute(ATTR);
      expect(document.documentElement.dataset.vt).toBeUndefined();
    } finally {
      delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
    }
  });

  it("is a plain navigation without the API or with reduced motion", async () => {
    motion(true);
    const start = vi.fn();
    (document as unknown as { startViewTransition: unknown }).startViewTransition = start;
    try {
      page();
      await userEvent.click(screen.getByText("Active"));
      expect(start).not.toHaveBeenCalled();
      expect(screen.getByRole("heading", { name: "Roma" })).toBeInTheDocument();
    } finally {
      delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
    }
  });
});

describe("empty company facts fold (TenantPage CompanyRows)", () => {
  it("folds four or more empty fields into one row that opens them", async () => {
    const rows: [string, string | null][] = [["Name", "Roma"], ["Legal name", null], ["VAT number", null], ["Contact email", null], ["Phone", ""]];
    render(<CompanyRows rows={rows} />);
    expect(screen.queryByText("Legal name")).toBeNull();
    const fold = screen.getByRole("button", { name: "4 empty" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(fold);
    expect(screen.getByText("Legal name")).toHaveClass("dl-reveal");
    expect(screen.queryByRole("button", { name: "4 empty" })).toBeNull();
    // the button stays (focus keeps its place) and folds them again
    const hide = screen.getByRole("button", { name: "Hide empty" });
    expect(hide).toBe(fold);
    expect(hide).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(hide);
    expect(screen.queryByText("Legal name")).toBeNull();
  });

  it("shows up to three empty fields as quiet dashes", () => {
    render(<CompanyRows rows={[["Name", "Roma"], ["Legal name", null], ["Phone", null]]} />);
    expect(screen.getByText("Legal name")).toBeInTheDocument();
    expect(document.querySelectorAll(".dl-empty")).toHaveLength(2);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
