import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { RowActions } from "./RowActions";
import { useConfirm } from "./ui";

const read = (p: string) => readFileSync(resolve(__dirname, p), "utf8");

describe("dialog buttons", () => {
  function Asker({ done }: { done: (ok: boolean) => void }) {
    const [confirm, dialog] = useConfirm();
    return <><button onClick={() => void confirm({ title: "Sign out?", body: "Sure?", action: "Sign out" }).then(done)}>ask</button>{dialog}</>;
  }

  it("asks with Cancel first and the action last, and answers", async () => {
    const done = vi.fn();
    render(<Asker done={done} />);
    await userEvent.click(screen.getByRole("button", { name: "ask" }));
    const dialog = screen.getByRole("dialog", { name: "Sign out?" });
    const buttons = within(dialog).getAllByRole("button").map((b) => b.textContent);
    expect(buttons.slice(-2)).toEqual(["Cancel", "Sign out"]);
    expect(document.activeElement).toHaveTextContent("Sign out");
    await userEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
    expect(done).toHaveBeenLastCalledWith(true);
    await userEvent.click(screen.getByRole("button", { name: "ask" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(done).toHaveBeenLastCalledWith(false);
  });

  it("puts the action on top below 600 px, also in a dialog's save row", () => {
    const css = read("../styles.css");
    expect(css).toContain(".modal-actions, .modal__panel .save-bar { display: flex; flex-wrap: wrap; justify-content: flex-end;");
    expect(css).toContain(".modal-actions, .modal__panel .save-bar { flex-direction: column-reverse; flex-wrap: nowrap; align-items: stretch; }");
  });

  it.each(["../main.tsx", "RefundModal.tsx", "PrintersCard.tsx", "../pages/OperatorsPage.tsx", "UsersTab.tsx"])("%s has no hand-made button row in a dialog", (file) => {
    expect(read(file)).not.toMatch(/<div className="row">\s*<(button|SaveButton)/);
  });
});

describe("row menu", () => {
  it("floats on the page, outside the table, and clicks in it do not open the row", async () => {
    const open = vi.fn();
    const edit = vi.fn();
    const { container } = render(
      <table><tbody><tr onClick={open}><td>
        <RowActions label="Actions for Anna"><button type="button" className="row-action" onClick={edit}>Edit</button></RowActions>
      </td></tr></tbody></table>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Actions for Anna" }));
    open.mockClear();
    const list = document.querySelector<HTMLElement>(".row-menu__list")!;
    expect(container.contains(list)).toBe(false);
    expect(list).toHaveClass("menu-pop");
    expect(document.activeElement).toBe(within(list).getByRole("button", { name: "Edit" }));
    fireEvent.click(list);
    fireEvent.click(within(list).getByRole("button", { name: "Edit" }));
    expect(edit).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    await act(() => new Promise((r) => setTimeout(r, 200)));
    expect(document.querySelector(".row-menu__list")).toBeNull();
  });
});
