import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  library: { items: [] as unknown[], selectedId: null, max: 20, loaded: true },
  uploadBackdrop: vi.fn(),
}));
vi.mock("../backdropStore", () => ({
  getLibrary: () => store.library,
  subscribeLibrary: () => () => {},
  loadLibrary: vi.fn(),
  uploadBackdrop: store.uploadBackdrop,
  selectBackdrop: vi.fn(),
  deleteBackdrop: vi.fn(),
}));

import { BackdropLibrary } from "./BackdropLibrary";

const tile = () => screen.getByLabelText("Upload a new picture").closest("[data-drop-zone]") as HTMLElement;
const drop = (file: File) => ({ dataTransfer: { types: ["Files"], files: [file] } });

beforeEach(() => {
  store.uploadBackdrop.mockReset();
  store.library = { items: [], selectedId: null, max: 20, loaded: true };
});

describe("BackdropLibrary: drag and drop", () => {
  it("an image dropped on the upload tile goes through the same upload", async () => {
    store.uploadBackdrop.mockResolvedValue(null);
    render(<BackdropLibrary />);
    const file = new File(["p"], "wall.jpg", { type: "image/jpeg" });
    fireEvent.dragEnter(tile(), drop(file));
    expect(screen.getByText("Drop image here")).toBeInTheDocument();
    fireEvent.drop(tile(), drop(file));
    expect(store.uploadBackdrop).toHaveBeenCalledWith(file, expect.any(Function));
    expect(screen.queryByText("Drop image here")).toBeNull();
  });

  it("a dropped file that is not a picture shows the usual error", async () => {
    store.uploadBackdrop.mockResolvedValue("not-image");
    render(<BackdropLibrary />);
    fireEvent.drop(tile(), drop(new File(["x"], "notes.txt", { type: "text/plain" })));
    expect(await screen.findByText(/That is not a picture/)).toBeInTheDocument();
  });

  it("takes no drop while the library is full", () => {
    store.library = { ...store.library, max: 0 };
    render(<BackdropLibrary />);
    fireEvent.dragEnter(tile(), drop(new File(["p"], "wall.jpg", { type: "image/jpeg" })));
    expect(screen.queryByText("Drop image here")).toBeNull();
    fireEvent.drop(tile(), drop(new File(["p"], "wall.jpg", { type: "image/jpeg" })));
    expect(store.uploadBackdrop).not.toHaveBeenCalled();
  });
});
