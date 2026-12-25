import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ tenants: vi.fn(), financeInvoices: vi.fn(), plans: vi.fn(), printerSummary: vi.fn() }));
vi.mock("../api", () => ({ api: mocks, ApiError: class extends Error {} }));

import TenantsPage, { matchesSearch } from "./TenantsPage";

const tenants = [
  { tenantId: "t1", name: "Pizzeria Roma", slug: "roma", status: "active", planId: "starter", locationCount: 1, maxLocations: 3,
    chargesEnabled: true, ownerEmail: "roma@example.test", primaryDomain: "roma.example.test", createdAt: "2026-09-01T10:00:00Z",
    orgNumber: "559123-4567" },
  { tenantId: "t2", name: "Krogen Norr", slug: "norr", status: "provisioning_failed", planId: "growth", locationCount: 0,
    chargesEnabled: false, createdAt: "2026-11-01T10:00:00Z" },
];

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<TenantsPage />} />
        <Route path="/tenants/:id" element={<p>Customer page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tenants.mockResolvedValue(tenants);
  mocks.financeInvoices.mockResolvedValue({ invoices: [] });
  mocks.plans.mockResolvedValue([{ planId: "starter", name: "Starter", maxLocations: 3, features: {} }]);
  mocks.printerSummary.mockResolvedValue({ t1: { status: "offline", printers: 2, offline: 1, locations: 1 } });
});

// by link: the name also stands in "Needs attention", with the problem after it
const cardOf = async (name: string) => (await screen.findByRole("link", { name })).closest("tr") as HTMLTableRowElement;

describe("Customers when the list fails", () => {
  it("shows the error with Try again, not an empty list", async () => {
    mocks.tenants.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderPage();
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText(/No customers match/)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Pizzeria Roma" })).toBeInTheDocument();
  });
});

describe("Customers list as phone cards", () => {
  it("gives each card a heading, a status badge and the key facts with their labels", async () => {
    renderPage();
    const card = await cardOf("Pizzeria Roma");
    expect(card.querySelector(".cell-title")).toHaveTextContent("Pizzeria Roma");
    expect(card.querySelector(".cell-title")).toHaveTextContent("roma@example.test");
    expect(card.querySelector(".cell-badge .status")).toBeInTheDocument();
    const facts = Object.fromEntries([...card.querySelectorAll("td.cell-fact")].map((td) => [td.getAttribute("data-label"), td.textContent]));
    expect(facts).toEqual({ Setup: "-", Plan: "Starter", Invoices: "-", Locations: "1 / 3", Printers: "1 offline" });
  });

  it("labels every other cell and leaves the details for the customer page on phones", async () => {
    renderPage();
    const card = await cardOf("Pizzeria Roma");
    const hidden = [...card.querySelectorAll("td.phone-hide")].map((td) => td.getAttribute("data-label"));
    expect(hidden).toEqual(["Payments", "Site", "Created"]);
    // every cell is either the heading, the badge or labelled
    for (const td of card.querySelectorAll("td")) {
      expect(td.matches(".cell-title, .cell-badge, [data-label]")).toBe(true);
    }
  });

  it("opens the customer when the card is tapped anywhere", async () => {
    renderPage();
    const card = await cardOf("Pizzeria Roma");
    await userEvent.click(card.querySelector('td[data-label="Locations"]')!);
    expect(await screen.findByText("Customer page")).toBeInTheDocument();
  });

  it("names the card by the restaurant for keyboards and screen readers", async () => {
    renderPage();
    expect(await screen.findByRole("link", { name: "Pizzeria Roma" })).toHaveAttribute("href", "/tenants/t1");
  });

  it("keeps a short, centred empty state when the search finds nothing", async () => {
    renderPage();
    await screen.findByRole("link", { name: "Pizzeria Roma" });
    await userEvent.type(screen.getByLabelText("Search customers"), "zzz");
    const empty = document.querySelector("td.empty");
    expect(empty).toHaveTextContent('No customer matches "zzz" Clear search');
    expect(empty?.querySelector("a")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(await screen.findByRole("link", { name: "Pizzeria Roma" })).toBeInTheDocument();
  });

  it("shows every status filter with its count", async () => {
    renderPage();
    await screen.findByRole("link", { name: "Pizzeria Roma" });
    const chips = [...document.querySelectorAll(".chips .chip")];
    expect(chips).toHaveLength(7);
    expect(chips.find((c) => c.textContent?.includes("Setup failed"))).toHaveTextContent("1");
  });
});

describe("Status filter (one pill beside the search where the chips do not fit)", () => {
  it("shows the chosen status with its count and lists every status with its count", async () => {
    renderPage();
    await screen.findByRole("link", { name: "Pizzeria Roma" });
    const pill = screen.getByRole("combobox", { name: "Status filter" });
    expect(pill).toHaveTextContent("Active1");
    await userEvent.click(pill);
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["All2", "Active1", "Setting up", "Setup failed1", "Suspended", "Offboarded", "Data deleted"]);
  });

  it("filters the list by the chosen status", async () => {
    renderPage();
    await screen.findByRole("link", { name: "Pizzeria Roma" });
    await userEvent.click(screen.getByRole("combobox", { name: "Status filter" }));
    await userEvent.click(screen.getByRole("option", { name: /^Setup failed/ }));
    expect(screen.getByRole("combobox", { name: "Status filter" })).toHaveTextContent("Setup failed1");
    expect(await screen.findByRole("link", { name: "Krogen Norr" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Pizzeria Roma" })).not.toBeInTheDocument();
    // the chip bar follows the same choice
    expect(document.querySelector(".chips .chip--on")).toHaveTextContent("Setup failed");
  });

  it("keeps the chip bar for wide pages and hides it where the pill shows (styles.css)", () => {
    const css = readFileSync(resolve(__dirname, "../styles.css"), "utf8");
    const q = css.slice(css.indexOf("@container tenants-toolbar"));
    expect(css).toContain(".tenants-toolbar { container: tenants-toolbar / inline-size; }");
    expect(q).toContain(".tenants-toolbar > .chips { display: none !important; }");
    expect(q).toContain(".tenants-filter { display: block; flex: 0 1 auto; min-width: 0; max-width: min(55%, calc(100% - 132px)); }");
    // the search keeps its room next to a long status (320 px, "Data deleted")
    expect(q).toMatch(/\.input\.search \{[^}]*min-width: 120px/);
    expect(css).toMatch(/\.status-filter \.select__label \{[^}]*text-overflow: ellipsis/);
    expect(css).toMatch(/\.input\.select\.status-filter \{[^}]*min-height: 44px/);
  });
});

describe("Search", () => {
  const roma = tenants[0] as Parameters<typeof matchesSearch>[0];
  it("matches name, slug, owner email and domain", () => {
    for (const q of ["roma", "ROMA", "roma@example", "example.test"]) expect(matchesSearch(roma, q)).toBe(true);
    expect(matchesSearch(roma, "norr")).toBe(false);
  });
  it("matches the org. number with or without the dash", () => {
    for (const q of ["559123-4567", "5591234567", "5591234", "  5591234567 "]) expect(matchesSearch(roma, q)).toBe(true);
    expect(matchesSearch(roma, "5591239999")).toBe(false);
    expect(matchesSearch({ ...roma, orgNumber: undefined }, "5591234567")).toBe(false);
  });
  it("finds a customer by org. number in the list", async () => {
    renderPage();
    await screen.findByRole("link", { name: "Pizzeria Roma" });
    await userEvent.type(screen.getByLabelText("Search customers"), "5591234567");
    expect(screen.getByRole("link", { name: "Pizzeria Roma" })).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText("Search customers"));
    await userEvent.type(screen.getByLabelText("Search customers"), "559123-4567");
    expect(screen.getByRole("link", { name: "Pizzeria Roma" })).toBeInTheDocument();
  });
});

describe("phone table styles", () => {
  const css = readFileSync(resolve(__dirname, "../phoneTables.css"), "utf8");
  it("turns tables into cards only at phone width and wraps the chips", () => {
    const phone = css.slice(css.indexOf("@media (max-width: 640px) {"));
    expect(phone).toContain(".table.table > thead { display: none; }");
    expect(phone).toContain("content: attr(data-label)");
    expect(phone).toContain('[data-glide="track"] { flex-wrap: wrap !important');
    expect(css.indexOf("@media (max-width: 640px) {")).toBeLessThan(css.indexOf(".table.table"));
  });
  it("makes Customers rows slim on phones: the name and a small status, nothing else", async () => {
    renderPage();
    const card = await cardOf("Pizzeria Roma");
    expect(card.closest("table")).toHaveClass("table--slim");
    const slim = css.slice(css.indexOf(".table--slim (the Customers list)"));
    expect(slim).toContain(".table.table--slim > tbody > tr > td:not(.cell-title):not(.cell-badge):not(.empty) { display: none; }");
    expect(slim).toContain(".table.table--slim > tbody > tr > td.cell-title > :not(.row-link__name) { display: none; }");
    expect(slim).toMatch(/min-height: 52px/);
    // what is left on the phone row: the name link and the badge
    expect(card.querySelector(".cell-title > .row-link__name")).toHaveTextContent("Pizzeria Roma");
    expect(card.querySelector(".cell-badge .status")).toHaveTextContent("Active");
  });
  it("stacks long values, keeps the you tag whole and leaves room for the Ask Booqy button", () => {
    const phone = css.slice(css.indexOf("@media (max-width: 640px) {"));
    expect(phone).toMatch(/td\.cell-stack::before \{ float: none; display: block;/);
    expect(phone).toContain(".operator-name .tag { flex: none; white-space: nowrap; }");
    expect(phone).toContain("margin-bottom: 72px");
    expect(css.slice(0, css.indexOf("@media (max-width: 640px) {"))).toContain(".web-sub { display: none; }");
  });
});

describe("Customers when the invoices fail (finding 191)", () => {
  it("shows the error with Try again and '?' instead of '-' in Invoices", async () => {
    mocks.financeInvoices.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderPage();
    const card = await cardOf("Pizzeria Roma");
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(card.querySelector('td[data-label="Invoices"]')).toHaveTextContent("?");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Pizzeria Roma" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect((await cardOf("Pizzeria Roma")).querySelector('td[data-label="Invoices"]')).toHaveTextContent("-");
  });
});

describe("Plan column (finding 211)", () => {
  it("shows the plan's name, and the known name (else the id capitalised) for a plan not in the list", async () => {
    mocks.plans.mockResolvedValue([{ planId: "starter", name: "Starter Plus", maxLocations: 3, features: {} }]);
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "All" }));
    expect((await cardOf("Pizzeria Roma")).querySelector('td[data-label="Plan"]')).toHaveTextContent(/^Starter Plus$/);
    expect((await cardOf("Krogen Norr")).querySelector('td[data-label="Plan"]')).toHaveTextContent(/^Pro$/);
  });
});

describe("Customers Printers column", () => {
  it("shows each customer's printers, a dash without any", async () => {
    mocks.printerSummary.mockResolvedValue({ t1: { status: "ok", printers: 1, offline: 0, locations: 1 } });
    renderPage();
    const roma = await cardOf("Pizzeria Roma");
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(roma.querySelector('td[data-label="Printers"]')).toHaveTextContent("Connected");
  });

  it("shows a dash for a customer without printer rows", async () => {
    mocks.printerSummary.mockResolvedValue({});
    renderPage();
    const roma = await cardOf("Pizzeria Roma");
    await vi.waitFor(() => expect(mocks.printerSummary).toHaveBeenCalled());
    await vi.waitFor(() => expect(roma.querySelector('td[data-label="Printers"]')).toHaveTextContent(/^-$/));
  });

  it("does not hold up the list when the printers fail", async () => {
    mocks.printerSummary.mockRejectedValue(new TypeError("Failed to fetch"));
    renderPage();
    const roma = await cardOf("Pizzeria Roma");
    expect(await screen.findAllByLabelText("Printers did not load")).toHaveLength(1);
    expect(roma).toHaveTextContent("Pizzeria Roma");
  });
});


describe("Needs attention", () => {
  const overdue = { tenantId: "t1", status: "open", daysLate: 13, month: "2026-11" };
  const card = () => document.querySelector<HTMLElement>(".attention");

  it("lists each customer once with its worst problem, failed setup first, and links to where it is fixed", async () => {
    mocks.financeInvoices.mockResolvedValue({ invoices: [overdue] });
    mocks.tenants.mockResolvedValue([...tenants,
      { ...tenants[0], tenantId: "t3", name: "Bar Syd", status: "active" },
      { ...tenants[0], tenantId: "t4", name: "Kafe Öst", status: "suspended" }]);
    mocks.printerSummary.mockResolvedValue({ t1: { status: "offline", printers: 1, offline: 1, locations: 1 }, t3: { status: "offline", printers: 1, offline: 1, locations: 1 } });
    renderPage();
    await vi.waitFor(() => expect(card()).not.toBeNull());
    const links = [...card()!.querySelectorAll("a")];
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Krogen NorrSetup failed", "/tenants/t2"],
      ["Pizzeria RomaOverdue 13 days", "/tenants/t1?tab=billing"],
      ["Bar SydPrinter offline", "/tenants/t3?tab=locations"],
      ["Kafe ÖstSuspended", "/tenants/t4"],
    ]);
  });

  it("shows five and then all, and nothing when there is nothing to do", async () => {
    mocks.tenants.mockResolvedValue(Array.from({ length: 7 }, (_, i) => ({ ...tenants[0], tenantId: `s${i}`, name: `S${i}`, status: "suspended" })));
    mocks.printerSummary.mockResolvedValue({});
    const { unmount } = renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Show all 7" }));
    expect(card()!.querySelectorAll("a")).toHaveLength(7);
    unmount();
    mocks.tenants.mockResolvedValue([tenants[0]]);
    renderPage();
    await screen.findByRole("link", { name: "Pizzeria Roma" });
    expect(card()).toBeNull();
  });

  it("finds a suspended customer by search while Active is chosen, and dims the chips", async () => {
    mocks.tenants.mockResolvedValue([tenants[0], { ...tenants[0], tenantId: "t4", name: "Kafe Ost", status: "suspended" }]);
    renderPage();
    await screen.findByRole("link", { name: "Pizzeria Roma" });
    const table = document.querySelector("table")!;
    expect(table).toHaveClass("customers-table--one-status");
    await userEvent.type(screen.getByLabelText("Search customers"), "kafe");
    expect(table).not.toHaveClass("customers-table--one-status");
    expect(table).toHaveTextContent("Kafe Ost");
    expect(document.querySelector(".tenants-toolbar")).toHaveClass("tenants-toolbar--searching");
  });
});

describe("Customers cells", () => {
  it("puts the paid month beside the pill", async () => {
    mocks.financeInvoices.mockResolvedValue({ invoices: [{ tenantId: "t1", status: "paid", daysLate: 0, month: "2026-12" }] });
    renderPage();
    const card = await cardOf("Pizzeria Roma");
    await vi.waitFor(() => expect(card.querySelector('td[data-label="Invoices"]')).toHaveTextContent("Paid Dec"));
  });
});
