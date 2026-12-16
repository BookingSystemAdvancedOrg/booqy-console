import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Tabs } from "./Tabs";

describe("Tabs", () => {
  it("marks the chosen tab, keeps one tab stop and opens a tab on click", async () => {
    const onSelect = vi.fn();
    render(<Tabs names={["One", "Two", "Three"] as const} value="Two" onSelect={onSelect} helpPrefix="x-tab" label="Pages" />);
    expect(screen.getByRole("tablist", { name: "Pages" })).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(tabs.map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
    expect(tabs[0].getAttribute("data-help")).toBe("x-tab:one");
    await userEvent.click(tabs[2]);
    expect(onSelect).toHaveBeenCalledWith("Three");
  });

  it("moves focus with the arrow keys and Home/End, and opens the focused tab on Enter", async () => {
    const onSelect = vi.fn();
    render(<Tabs names={["One", "Two", "Three"] as const} value="One" onSelect={onSelect} helpPrefix="x-tab" />);
    const [one, two, three] = screen.getAllByRole("tab");
    one.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(two);
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(three);
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(one);
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(three);
    expect(onSelect).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("Three");
  });

  it("keeps the first tab reachable when the value is not one of the names", () => {
    render(<Tabs names={["One", "Two"] as const} value={"Hidden" as "One"} onSelect={vi.fn()} helpPrefix="x-tab" />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "false"]);
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1]);
  });
});
