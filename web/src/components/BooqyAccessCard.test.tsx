import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pick } from "../test/select";

const mocks = vi.hoisted(() => ({
  booqyAccess: vi.fn(), grantBooqy: vi.fn(), removeBooqyGrant: vi.fn(), openBooqySession: vi.fn(), closeBooqySession: vi.fn(),
  operators: vi.fn(),
}));
vi.mock("../api", () => ({ api: mocks, ApiError: class extends Error {} }));

import { BooqyAccessCard, SelfGrantNotice, grantSelf } from "./BooqyAccessCard";
import type { Tenant } from "../types";

const tenant = { tenantId: "t1", name: "Anar", status: "active" } as Tenant;
const LINK = "https://admin.example.se/support#SECRET-FRAGMENT";

const lamo = { operator: "lamo", name: "Lamo K", email: "lamo@booqy.se", grantedBy: "anna", grantedAt: "2026-12-01T10:00:00Z" };
const view = (over: Record<string, unknown> = {}) => ({
  me: "lamo", canManage: true, grants: [lamo], sessions: [], addable: [{ operator: "bo", name: "Bo B", email: "bo@booqy.se" }],
  log: [
    { at: "2026-12-05T09:30:00Z", name: "Lamo K", outcome: "allowed", routeKey: "GET /menu", method: "GET", path: "/menu" },
    { at: "2026-12-05T09:31:00Z", name: "Lamo K", outcome: "refused", routeKey: "ANY /admin/{proxy+}", method: "POST", path: "/admin/billing" },
  ],
  ...over,
});

beforeEach(() => {
  vi.restoreAllMocks();
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.booqyAccess.mockResolvedValue(view());
  mocks.operators.mockResolvedValue({ operators: [{ username: "anna", name: "Anna A", email: "anna@booqy.se" }], canChangeEmail: true });
});

describe("Booqy access card", () => {
  it("lists the super users with who added them and when", async () => {
    render(<BooqyAccessCard tenant={tenant} />);
    expect(await screen.findByText("Lamo K")).toBeInTheDocument();
    expect(screen.getByText("(you)")).toBeInTheDocument();
    expect(await screen.findByText(/Added 1 Dec 2026 by Anna A/)).toBeInTheDocument();
  });

  it("adds a super user with the branded select and says when the restaurant was not e-mailed", async () => {
    mocks.grantBooqy.mockResolvedValue({ ...view({ grants: [lamo, { operator: "bo", name: "Bo B" }], addable: [] }), restaurantTold: false });
    render(<BooqyAccessCard tenant={tenant} />);
    await screen.findByText("Lamo K");
    expect(document.querySelector("select")).toBeNull();
    pick(screen.getByRole("combobox", { name: "Operator to add" }), /Bo B/);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add super user" })); });
    expect(mocks.grantBooqy).toHaveBeenCalledWith("t1", "bo");
    expect(await screen.findByText(/The restaurant was not e-mailed/)).toBeInTheDocument();
  });

  it("stays quiet about e-mail when the restaurant was told", async () => {
    mocks.grantBooqy.mockResolvedValue({ ...view({ addable: [] }), restaurantTold: true });
    render(<BooqyAccessCard tenant={tenant} />);
    await screen.findByText("Lamo K");
    pick(screen.getByRole("combobox", { name: "Operator to add" }), /Bo B/);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add super user" })); });
    expect(mocks.grantBooqy).toHaveBeenCalled();
    expect(screen.queryByText(/not e-mailed/)).toBeNull();
  });

  it("removes a super user after a confirmation", async () => {
    mocks.removeBooqyGrant.mockResolvedValue(view({ grants: [] }));
    render(<BooqyAccessCard tenant={tenant} />);
    await screen.findByText("Lamo K");
    fireEvent.click(screen.getByRole("button", { name: "Remove Lamo K" }));
    const dialog = screen.getByRole("dialog");
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Remove" })); });
    expect(mocks.removeBooqyGrant).toHaveBeenCalledWith("t1", "lamo");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens the admin: a tab first, then the link goes to it and is never shown", async () => {
    const tab = { opener: {} as unknown, closed: false, location: { replace: vi.fn() }, document: { title: "", body: { textContent: "" } }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    mocks.openBooqySession.mockResolvedValue({ sessionId: "s1", expiresAt: "2026-12-06T12:00:00Z", link: LINK });
    const { container } = render(<BooqyAccessCard tenant={tenant} />);
    await screen.findByText("Lamo K");
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "  Menu help  " } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open admin" })); });
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    expect(mocks.openBooqySession).toHaveBeenCalledWith("t1", { reason: "Menu help", hours: 2 });
    expect(tab.location.replace).toHaveBeenCalledWith(LINK);
    expect(container.innerHTML).not.toContain("SECRET-FRAGMENT");
    expect(screen.queryByText(/Open admin in new tab/)).toBeNull();
  });

  it("sends the chosen duration", async () => {
    vi.spyOn(window, "open").mockReturnValue({ closed: false, location: { replace: vi.fn() }, document: { body: {} } } as unknown as Window);
    mocks.openBooqySession.mockResolvedValue({ sessionId: "s1", expiresAt: "x", link: LINK });
    render(<BooqyAccessCard tenant={tenant} />);
    await screen.findByText("Lamo K");
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "Setup" } });
    pick(screen.getByRole("combobox", { name: "Duration" }), "8 hours");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open admin" })); });
    expect(mocks.openBooqySession).toHaveBeenCalledWith("t1", { reason: "Setup", hours: 8 });
  });

  it("offers a button when the browser blocks the new tab, and opens the link from it", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    mocks.openBooqySession.mockResolvedValue({ sessionId: "s1", expiresAt: "2026-12-06T12:00:00Z", link: LINK });
    const { container } = render(<BooqyAccessCard tenant={tenant} />);
    await screen.findByText("Lamo K");
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "Menu help" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open admin" })); });
    const fallback = await screen.findByRole("button", { name: "Open admin in new tab" });
    expect(container.innerHTML).not.toContain("SECRET-FRAGMENT");
    expect(container.querySelector("a[href]")).toBeNull();
    fireEvent.click(fallback);
    expect(open).toHaveBeenLastCalledWith(LINK, "_blank", "noopener,noreferrer");
    expect(screen.queryByRole("button", { name: "Open admin in new tab" })).toBeNull();
  });

  it("closes the blank tab when opening fails, and needs a reason first", async () => {
    const tab = { opener: {}, closed: false, location: { replace: vi.fn() }, document: { body: {} }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    mocks.openBooqySession.mockRejectedValue(new Error("Pick again."));
    render(<BooqyAccessCard tenant={tenant} />);
    await screen.findByText("Lamo K");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open admin" })); });
    expect(open).not.toHaveBeenCalled();
    expect(screen.getByText("Write why you need to open it.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value: "Help" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open admin" })); });
    expect(tab.close).toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("lists open sessions with End, and the access log behind a disclosure", async () => {
    mocks.booqyAccess.mockResolvedValue(view({ sessions: [{ sessionId: "s1", operator: "lamo", name: "Lamo K", reason: "Menu help", expiresAt: "2026-12-06T12:00:00Z" }] }));
    mocks.closeBooqySession.mockResolvedValue(view());
    render(<BooqyAccessCard tenant={tenant} />);
    await screen.findByText("Menu help");
    expect(screen.queryByText("GET /menu")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "End the session of Lamo K" })); });
    expect(mocks.closeBooqySession).toHaveBeenCalledWith("t1", "s1");
    const toggle = screen.getByRole("button", { name: /Show access log \(2\)/ });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("GET /menu")).toBeInTheDocument();
    expect(screen.getByText("POST /admin/billing")).toBeInTheDocument();
    expect(screen.getByText("Refused")).toBeInTheDocument();
  });

  it("shows an operator who is not an owner and has no grant only the list", async () => {
    mocks.booqyAccess.mockResolvedValue(view({ me: "bo", canManage: false, addable: [] }));
    render(<BooqyAccessCard tenant={tenant} />);
    await screen.findByText("Lamo K");
    expect(screen.queryByRole("button", { name: "Add super user" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Lamo K" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open admin" })).toBeNull();
  });

  it("lets an operator who is not an owner remove only themself and end only their own session", async () => {
    mocks.booqyAccess.mockResolvedValue(view({
      me: "bo", canManage: false, addable: [],
      grants: [lamo, { operator: "bo", name: "Bo B" }],
      sessions: [{ sessionId: "s1", operator: "lamo", name: "Lamo K", reason: "A", expiresAt: "2026-12-06T12:00:00Z" },
                 { sessionId: "s2", operator: "bo", name: "Bo B", reason: "B", expiresAt: "2026-12-06T12:00:00Z" }],
    }));
    render(<BooqyAccessCard tenant={tenant} />);
    await screen.findAllByText("Bo B");
    expect(screen.getByRole("button", { name: "Remove Bo B" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Lamo K" })).toBeNull();
    expect(screen.getByRole("button", { name: "End the session of Bo B" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "End the session of Lamo K" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open admin" })).toBeInTheDocument();
  });

  it("hides adding for a closing customer and opening for one that is not active", async () => {
    render(<BooqyAccessCard tenant={{ ...tenant, status: "suspended" } as Tenant} />);
    await screen.findByText("Lamo K");
    expect(screen.queryByRole("button", { name: "Open admin" })).toBeNull();
    expect(screen.getByText("Needs an active customer.")).toBeInTheDocument();
  });
});

describe("adding yourself on New customer", () => {
  it("grantSelf adds the signed-in operator, and never throws", async () => {
    mocks.booqyAccess.mockResolvedValue(view({ grants: [] }));
    mocks.grantBooqy.mockResolvedValue({ ...view(), restaurantTold: true });
    expect(await grantSelf("t1")).toBe("ok");
    expect(mocks.grantBooqy).toHaveBeenCalledWith("t1", "lamo");
    mocks.grantBooqy.mockResolvedValue({ ...view(), restaurantTold: false });
    expect(await grantSelf("t1")).toBe("untold");
    mocks.grantBooqy.mockRejectedValue(new Error("x"));
    expect(await grantSelf("t1")).toBe("failed");
    mocks.booqyAccess.mockResolvedValue(view());
    mocks.grantBooqy.mockClear();
    expect(await grantSelf("t1")).toBe("ok");                       // already a super user
    expect(mocks.grantBooqy).not.toHaveBeenCalled();
  });

  it("the notice for a failure points at the Users tab and retries", async () => {
    mocks.booqyAccess.mockResolvedValue(view({ grants: [] }));
    mocks.grantBooqy.mockResolvedValue({ ...view(), restaurantTold: true });
    const onUsers = vi.fn();
    render(<SelfGrantNotice tenantId="t1" result="failed" onUsers={onUsers} />);
    expect(screen.getByText(/The customer is created/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Users tab" }));
    expect(onUsers).toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(await screen.findByText("You are a Booqy super user here.")).toBeInTheDocument();
  });
});
