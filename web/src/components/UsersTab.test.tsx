import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pick } from "../test/select";

const mocks = vi.hoisted(() => ({ users: vi.fn(), createUser: vi.fn(), updateUser: vi.fn() }));
vi.mock("../api", () => ({ api: mocks, ApiError: class extends Error {} }));

import { UsersTab } from "./UsersTab";
import type { Location, Tenant } from "../types";

const tenant = { tenantId: "t1", name: "Anar", status: "active" } as Tenant;
const locations = [{ locationId: "l1", name: "Anar" }] as Location[];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.users.mockResolvedValue({
    users: [
      { cognitoSub: "a", email: "own@anar.se", name: "Owner One", role: "owner_user", status: "active", phone: "+46701234567" },
      { cognitoSub: "b", email: "staff@anar.se", name: "Staff Two", role: "staff_user", status: "active", locationId: "l1" },
    ],
    access: null,
  });
});

describe("Users tab", () => {
  it("shows each account's phone number as a call link, or a dash when there is none", async () => {
    render(<UsersTab tenant={tenant} locations={locations} />);
    const link = await screen.findByRole("link", { name: "+46 70 123 45 67" });
    expect(link).toHaveAttribute("href", "tel:+46701234567");
    expect(screen.getByRole("columnheader", { name: "Phone" })).toBeInTheDocument();
    const staffRow = screen.getByText("Staff Two").closest("tr") as HTMLElement;
    expect(within(staffRow).getByText("-", { selector: ".muted" })).toBeInTheDocument();
  });

  it("invites an owner with an optional mobile number, sent as E.164", async () => {
    mocks.createUser.mockResolvedValue({ user: { cognitoSub: "n" } });
    render(<UsersTab tenant={tenant} locations={locations} />);
    await screen.findByText("Owner One");
    pick(screen.getByRole("combobox", { name: "Role" }), "Owner");
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Ny Ägare" } });
    fireEvent.change(screen.getByLabelText(/Business email/), { target: { value: "ny@anar.se" } });
    const phone = screen.getByLabelText(/^Mobile number/);
    expect(phone.closest("label")?.querySelector(".field__req")).toBeNull();      // optional for owners
    fireEvent.change(phone, { target: { value: "070-174 06 05", selectionStart: 13 } });
    fireEvent.submit(phone.closest("form") as HTMLFormElement);
    expect(mocks.createUser).toHaveBeenCalledWith("t1", { role: "owner_user", name: "Ny Ägare", email: "ny@anar.se", phone: "+46701740605" });
  });

  it("invites an owner without a number", async () => {
    mocks.createUser.mockResolvedValue({ user: { cognitoSub: "n" } });
    render(<UsersTab tenant={tenant} locations={locations} />);
    await screen.findByText("Owner One");
    pick(screen.getByRole("combobox", { name: "Role" }), "Owner");
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Ny Ägare" } });
    fireEvent.change(screen.getByLabelText(/Business email/), { target: { value: "ny@anar.se" } });
    fireEvent.submit(screen.getByLabelText(/^Mobile number/).closest("form") as HTMLFormElement);
    expect(mocks.createUser).toHaveBeenCalledWith("t1", { role: "owner_user", name: "Ny Ägare", email: "ny@anar.se" });
  });

  it("lets an operator change an owner's mobile number", async () => {
    mocks.updateUser.mockResolvedValue({ user: { cognitoSub: "a" }, inviteResent: false });
    render(<UsersTab tenant={tenant} locations={locations} />);
    const ownerRow = (await screen.findByText("Owner One")).closest("tr") as HTMLElement;
    fireEvent.click(within(ownerRow).getAllByRole("button", { name: "Edit" })[0]);
    const dialog = screen.getByRole("dialog");
    const phone = within(dialog).getByLabelText(/^Mobile number/);
    expect(phone).toHaveValue("+46 70 123 45 67");
    fireEvent.change(phone, { target: { value: "0701740607", selectionStart: 10 } });
    fireEvent.submit(phone.closest("form") as HTMLFormElement);
    expect(mocks.updateUser).toHaveBeenCalledWith("t1", "a", { phone: "+46701740607" });
  });
});
