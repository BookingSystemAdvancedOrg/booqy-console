import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useClosing } from "./motion";

/**
 * Filters on phones and small tablets (owner plan 2026-12-14): one chip that
 * shows what is picked, opening a branded bottom sheet with the filters
 * (the same glass and grip as the phone dropdown, select.css). It slides up
 * in 280 ms ease-out and leaves in 140 ms ease-in. Wider screens never show
 * it: the page keeps its toolbar (select.css: .filter-chip).
 */
export function FilterSheet({ summary, label = "Filters", children }: { summary: string; label?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={chip} type="button" className="chip filter-chip" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" />
        </svg>
        <span className="filter-chip__label">{label}</span>
        <span className="filter-chip__value">{summary}</span>
      </button>
      {open && <Sheet label={label} onClose={() => { setOpen(false); chip.current?.focus({ preventScroll: true }); }}>{children}</Sheet>}
    </>
  );
}

const TABBABLE = "a[href], button:not(:disabled), input:not(:disabled):not([type='hidden']), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const [closing, close] = useClosing(onClose, 140);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    const esc = (e: KeyboardEvent) => {
      // a dropdown open inside the sheet closes first
      if (e.key === "Escape" && !document.querySelector(".select-list:not(.filter-sheet)")) close();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [close]);
  // aria-modal: keep Tab inside the sheet, wrapping between its first and last control.
  const trap = (e: ReactKeyboardEvent) => {
    if (e.key !== "Tab" || !box.current) return;
    const stops = [...box.current.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => el.tabIndex >= 0 && !el.closest("[hidden], [inert]"));
    if (!stops.length) { e.preventDefault(); return; }
    const first = stops[0], last = stops[stops.length - 1], at = document.activeElement;
    if (e.shiftKey && (at === first || at === box.current)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  };
  return createPortal(
    <>
      <div className="select-scrim filter-sheet__scrim" aria-hidden="true" data-closing={closing || undefined} onClick={close} />
      <div ref={box} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={trap}
           className="select-list select-list--sheet filter-sheet" data-closing={closing || undefined}>
        <div className="select-list__grip" aria-hidden="true" />
        <div className="filter-sheet__body">{children}</div>
        <button type="button" className="btn btn--primary filter-sheet__done" onClick={close}>Done</button>
      </div>
    </>,
    document.body,
  );
}
