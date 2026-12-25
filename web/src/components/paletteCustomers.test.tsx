import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const tenants = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ api: { tenants } }));

import { CommandPalette, openPalette, type PaletteItem } from "./ds";
import { customerOpened, forgetCustomers, useCustomers } from "./paletteCustomers";

const row = (tenantId: string, name: string, status = "active") => ({ tenantId, name, slug: tenantId, status, planId: "starter", locationCount: 1, chargesEnabled: true });
const ROWS = [row("t1", "Pizzeria Roma"), row("t3", "Café Solrosen", "suspended"), ...Array.from({ length: 10 }, (_, i) => row(`k${i}`, `Krogen ${i}`))];

const go = vi.fn();
function Harness() {
  const customers = useCustomers(go);
  const items = (): PaletteItem[] => [...customers.items(), { id: "n", group: "Go to", label: "Finance", icon: "chart", run: () => go("/finance") }];
  return <CommandPalette items={items} onOpen={customers.load} loading={customers.loading} failure={customers.failure} />;
}

const open = async () => { await act(async () => { openPalette(); }); };
const type = (value: string) => fireEvent.change(screen.getByRole("combobox"), { target: { value } });
const names = (group: string) => within(screen.getByRole("group", { name: group })).getAllByRole("option").map((o) => o.textContent);

describe("search finds customers", () => {
  beforeEach(() => { vi.clearAllMocks(); forgetCustomers(); tenants.mockResolvedValue(ROWS); });

  it("opens a suspended customer on three letters and Enter, accents folded, status shown", async () => {
    render(<Harness />);
    await open();
    type("cafe");
    expect(names("Customers")).toEqual(["Café SolrosenSuspended"]);
    type("sol");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(go).toHaveBeenCalledWith("/tenants/t3");
  });

  it("lists at most eight, only once typed, and fills in when the rows arrive", async () => {
    let arrive: (rows: unknown) => void = () => {};
    tenants.mockReturnValue(new Promise((r) => { arrive = r; }));
    render(<Harness />);
    await open();
    type("krog");
    expect(screen.queryByRole("option")).toBeNull();
    expect(screen.queryByText(/Nothing matches/)).toBeNull();
    await act(async () => arrive(ROWS));
    expect(names("Customers")).toHaveLength(8);
    type("");
    expect(screen.queryByRole("group", { name: "Customers" })).toBeNull();
  });

  it("keeps the option the operator moved to when the customers arrive", async () => {
    let arrive: (rows: unknown) => void = () => {};
    tenants.mockReturnValue(new Promise((r) => { arrive = r; }));
    const items = (): PaletteItem[] => ["Finance", "Finnish"].map((label) => ({ id: label, group: "Go to", label, icon: "chart", run: () => go(label) }));
    function Two() {
      const customers = useCustomers(go);
      return <CommandPalette items={() => [...customers.items(), ...items()]} onOpen={customers.load} />;
    }
    render(<Two />);
    await open();
    type("fin");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Finnish");
    await act(async () => arrive([row("t9", "Finn Bistro")]));
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Finnish");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(go).toHaveBeenCalledWith("Finnish");
  });

  it("offers the last four opened customers first on an empty field", async () => {
    for (const id of ["t1", "t3", "k0", "k1", "k2"]) customerOpened(`/tenants/${id}`);
    customerOpened("/tenants/new");
    render(<Harness />);
    await open();
    expect(names("Recent")).toEqual(["Krogen 2", "Krogen 1", "Krogen 0", "Café SolrosenSuspended"]);
    expect(screen.getAllByRole("group")[0]).toHaveAccessibleName("Recent");
    type("krogen 2");
    expect(screen.queryByRole("group", { name: "Recent" })).toBeNull();
  });

  it("says when customers did not load, retries, and keeps the rest working", async () => {
    tenants.mockRejectedValueOnce(new Error("down"));
    render(<Harness />);
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent("Customers did not load");
    expect(screen.getByRole("option", { name: "Finance" })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(screen.queryByRole("alert")).toBeNull();
    type("roma");
    expect(names("Customers")).toEqual(["Pizzeria Roma"]);
  });
});
