import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DropHint, installDropGuard, matchesAccept, pickDropped, useFileDrop } from "./useFileDrop";

const png = () => new File(["p"], "dish.png", { type: "image/png" });
const pdf = () => new File(["%PDF"], "menu.pdf", { type: "application/pdf" });
const files = (...list: File[]) => ({ dataTransfer: { types: ["Files"], files: list, dropEffect: "none" } });

function Zone({ onFile, disabled }: { onFile: (f: File) => void; disabled?: boolean }) {
  const drop = useFileDrop({ accept: "image/*", onFile, disabled });
  return (
    <div data-testid="zone" {...drop.zoneProps}>
      <DropHint over={drop.over} label="Drop image here" />
      <p data-testid="child">
        <span data-testid="grandchild">Choose picture</span>
      </p>
    </div>
  );
}

const zone = () => screen.getByTestId("zone");
const hint = () => screen.queryByText("Drop image here");

describe("useFileDrop", () => {
  it("shows the droppable state while files hover the zone and clears it on leave", () => {
    render(<Zone onFile={() => {}} />);
    expect(hint()).toBeNull();
    fireEvent.dragEnter(zone(), files(png()));
    expect(hint()).toBeInTheDocument();
    expect(zone()).toHaveAttribute("data-dropping");
    fireEvent.dragLeave(zone(), files(png()));
    expect(hint()).toBeNull();
    expect(zone()).not.toHaveAttribute("data-dropping");
  });

  it("does not flicker when the drag moves over nested children", () => {
    render(<Zone onFile={() => {}} />);
    fireEvent.dragEnter(zone(), files(png()));
    // into the child, then the grandchild: enter fires before the leave of the element left
    fireEvent.dragEnter(screen.getByTestId("child"), files(png()));
    fireEvent.dragLeave(zone(), files(png()));
    expect(hint()).toBeInTheDocument();
    fireEvent.dragEnter(screen.getByTestId("grandchild"), files(png()));
    fireEvent.dragLeave(screen.getByTestId("child"), files(png()));
    expect(hint()).toBeInTheDocument();
    // straight out of the zone from the grandchild: one leave ends it
    fireEvent.dragLeave(screen.getByTestId("grandchild"), files(png()));
    expect(hint()).toBeNull();
  });

  it("hands a dropped image to the same onFile and clears the state", () => {
    const onFile = vi.fn();
    render(<Zone onFile={onFile} />);
    const image = png();
    fireEvent.dragEnter(zone(), files(image));
    const ev = createEvent.drop(zone(), files(image));
    fireEvent(zone(), ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(onFile).toHaveBeenCalledTimes(1);
    expect(onFile).toHaveBeenCalledWith(image);
    expect(hint()).toBeNull();
  });

  it("takes the first image from several files", () => {
    const onFile = vi.fn();
    render(<Zone onFile={onFile} />);
    const image = png();
    fireEvent.drop(zone(), files(pdf(), image, png()));
    expect(onFile).toHaveBeenCalledTimes(1);
    expect(onFile).toHaveBeenCalledWith(image);
  });

  it("passes a non-image on, so the caller's own check shows its usual error", () => {
    const onFile = vi.fn();
    render(<Zone onFile={onFile} />);
    const doc = pdf();
    fireEvent.drop(zone(), files(doc));
    expect(onFile).toHaveBeenCalledWith(doc);
  });

  it("ignores drags without files (text dragged inside the page)", () => {
    const onFile = vi.fn();
    render(<Zone onFile={onFile} />);
    const text = { dataTransfer: { types: ["text/plain"], files: [] } };
    fireEvent.dragEnter(zone(), text);
    expect(hint()).toBeNull();
    const ev = createEvent.drop(zone(), text);
    fireEvent(zone(), ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(onFile).not.toHaveBeenCalled();
  });

  it("shows nothing and uploads nothing while disabled, but still keeps the browser on the page", () => {
    const onFile = vi.fn();
    render(<Zone onFile={onFile} disabled />);
    fireEvent.dragEnter(zone(), files(png()));
    expect(hint()).toBeNull();
    const ev = createEvent.drop(zone(), files(png()));
    fireEvent(zone(), ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(onFile).not.toHaveBeenCalled();
  });

  it("clears the state when the drag ends somewhere else", () => {
    render(<Zone onFile={() => {}} />);
    fireEvent.dragEnter(zone(), files(png()));
    expect(hint()).toBeInTheDocument();
    fireEvent.drop(window, files(png()));
    expect(hint()).toBeNull();
  });
});

describe("installDropGuard", () => {
  it("stops a file dropped outside an upload area from opening in the browser", () => {
    installDropGuard();
    const over = createEvent.dragOver(document.body, files(png()));
    fireEvent(document.body, over);
    expect(over.defaultPrevented).toBe(true);
    const drop = createEvent.drop(document.body, files(png()));
    fireEvent(document.body, drop);
    expect(drop.defaultPrevented).toBe(true);
    const text = createEvent.drop(document.body, { dataTransfer: { types: ["text/plain"], files: [] } });
    fireEvent(document.body, text);
    expect(text.defaultPrevented).toBe(false);
  });
});

describe("accept matching", () => {
  it("reads <input accept> lists", () => {
    expect(matchesAccept(png(), "image/*")).toBe(true);
    expect(matchesAccept(png(), "image/jpeg,image/png")).toBe(true);
    expect(matchesAccept(pdf(), "image/jpeg,image/png")).toBe(false);
    expect(matchesAccept(pdf(), ".pdf")).toBe(true);
    expect(matchesAccept(pdf(), "")).toBe(true);
    expect(pickDropped([], "image/*")).toBeUndefined();
  });
});
