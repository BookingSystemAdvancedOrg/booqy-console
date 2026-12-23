import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useState } from "react";
import { describe, expect, it } from "vitest";
import { Modal } from "./ui";

function Page({ autoFocus = false }: { autoFocus?: boolean }) {
  const [open, setOpen] = useState(false);
  const [inner, setInner] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Cancel agreement</button>
      <button>Behind</button>
      {open && (
        <Modal title="Cancel the agreement?" onClose={() => setOpen(false)}>
          <input aria-label="Reason" autoFocus={autoFocus} />
          <button onClick={() => setInner(true)}>More</button>
          {inner && <Modal title="Really?" onClose={() => setInner(false)}><button>Yes</button></Modal>}
        </Modal>
      )}
    </>
  );
}

const opener = () => screen.getByRole("button", { name: "Cancel agreement" });
const dialog = () => screen.getByRole("dialog", { name: "Cancel the agreement?" });

describe("Modal: focus", () => {
  it("moves into the dialog, keeps Tab inside it and goes back to the opener", async () => {
    render(<StrictMode><Page /></StrictMode>);
    await userEvent.click(opener());
    expect(dialog()).toContainElement(document.activeElement as HTMLElement);
    for (let i = 0; i < 6; i++) {
      await userEvent.tab({ shift: i > 3 });
      expect(dialog()).toContainElement(document.activeElement as HTMLElement);
    }
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opener()).toHaveFocus();
  });

  it("leaves an autoFocus field alone and still returns to the opener", async () => {
    render(<Page autoFocus />);
    await userEvent.click(opener());
    expect(screen.getByLabelText("Reason")).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opener()).toHaveFocus();
  });

  it("only the dialog on top traps", async () => {
    render(<Page />);
    await userEvent.click(opener());
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    const top = screen.getByRole("dialog", { name: "Really?" });
    for (let i = 0; i < 4; i++) {
      await userEvent.tab();
      expect(top).toContainElement(document.activeElement as HTMLElement);
    }
  });
});
