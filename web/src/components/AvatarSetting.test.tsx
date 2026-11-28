import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mine = vi.hoisted(() => ({ url: null, loaded: true }));
vi.mock("../avatar", async (orig) => ({
  ...(await orig<typeof import("../avatar")>()),
  getMyAvatar: () => mine,
  subscribeMyAvatar: () => () => {},
  loadMyAvatar: vi.fn(),
  saveMyAvatar: vi.fn(),
  removeMyAvatar: vi.fn(),
}));

import { AvatarSetting } from "./AvatarSetting";

const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
afterEach(() => {
  URL.createObjectURL = original.create;
  URL.revokeObjectURL = original.revoke;
});

describe("AvatarSetting: drag and drop", () => {
  it("a picture dropped on the row opens the same crop dialog as the picker", () => {
    const createObjectURL = vi.fn(() => "blob:me");
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = vi.fn();
    render(<AvatarSetting name="Lamo" email="l@booqy.se" />);
    const row = document.querySelector("[data-drop-zone]") as HTMLElement;
    const file = new File(["p"], "me.png", { type: "image/png" });
    const dt = { dataTransfer: { types: ["Files"], files: [file] } };
    fireEvent.dragEnter(row, dt);
    expect(screen.getByText("Drop picture here")).toBeInTheDocument();
    fireEvent.drop(row, dt);
    expect(createObjectURL).toHaveBeenCalledWith(file);
    expect(screen.getByRole("dialog", { name: "Position your picture" })).toBeInTheDocument();
    expect(screen.queryByText("Drop picture here")).toBeNull();
  });
});
