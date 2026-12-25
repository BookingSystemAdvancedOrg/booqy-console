import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { originIn, useClosing, useOriginFrom } from "./motion";

/**
 * Row actions in a table or list: quiet ghost buttons (className "row-action",
 * "row-action row-action--danger" for destructive ones). When the table is
 * narrow (container query on .table-wrap) they fold into a "…" menu. The
 * menu renders its buttons only while open, so they are never in the DOM twice.
 */
export function RowActions({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <span className="row-actions-box">
      <span className="row-actions row-actions--inline">{children}</span>
      <span className="row-menu">
        <button ref={toggle} type="button" className="row-action row-menu__toggle" aria-label={label} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span aria-hidden="true">…</span>
        </button>
      </span>
      {open && (
        <Popover label={label} trigger={toggle} className="row-menu__list" onClose={() => setOpen(false)}>
          {() => children}
        </Popover>
      )}
    </span>
  );
}

export interface MenuItem {
  key: string;
  label: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** Destructive (Suspend or offboard): the red print. */
  danger?: boolean;
  title?: string;
}

/**
 * A page head's "More" (owner plan 2026-12-14, Hick's law): one visible
 * action per head, the rest behind this. The same quiet list as the row
 * "…" menu, on glass, in a portal (no card clips it), grown from its trigger
 * (scale 0.96 to 1, 180 ms ease-out) and gone in 110 ms ease-in. Arrow keys
 * move, Escape closes and gives the focus back. `status` replaces the label
 * while an item's action runs or just finished ("Reading Stripe…", "Imported").
 */
export function MenuButton({ label, items, icon, iconOnly = false, status, busy = false, className = "", align = "end" }: {
  label: string; items: MenuItem[]; icon?: ReactNode; iconOnly?: boolean; status?: string; busy?: boolean; className?: string;
  /** Which trigger edge the list lines up with. */
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const shown = items.filter(Boolean);
  return (
    <>
      <button ref={trigger} type="button" className={`btn btn--ghost menu-btn${iconOnly ? " menu-btn--icon" : ""}${busy ? " is-busy" : ""} ${className}`.trim()}
              aria-haspopup="menu" aria-expanded={open} aria-busy={busy || undefined}
              aria-label={iconOnly ? (status ?? label) : undefined} title={iconOnly ? label : undefined}
              onClick={() => setOpen((o) => !o)}>
        {icon}
        {!iconOnly && <span className="menu-btn__label">{status ?? label}</span>}
        {!iconOnly && <svg className="menu-btn__chevron" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
                           strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6.5 9.5L12 15l5.5-5.5" /></svg>}
      </button>
      {open && <MenuList items={shown} label={label} trigger={trigger} align={align} onClose={() => setOpen(false)} />}
    </>
  );
}

const TABBABLE = "a[href], button:not(:disabled), input:not(:disabled):not([type='hidden']), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])";

/** The next keyboard stop after `from` in page order, skipping anything inside `skip`. */
export function nextTabbable(from: HTMLElement | null, skip?: HTMLElement | null): HTMLElement | null {
  if (!from) return null;
  const all = [...document.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) =>
    el.tabIndex >= 0 && !(skip && skip.contains(el)) && !el.closest("[inert], [hidden]"));
  const i = all.indexOf(from);
  return i >= 0 ? all[i + 1] ?? null : null;
}

function MenuList({ items, label, trigger, align, onClose }: {
  items: MenuItem[]; label: string; trigger: RefObject<HTMLButtonElement>; align: "start" | "end"; onClose: () => void;
}) {
  return (
    <Popover label={label} trigger={trigger} align={align} role="menu" onClose={onClose}>
      {(done) => items.map((it) => (
        <button key={it.key} type="button" role="menuitem" className={`row-action${it.danger ? " row-action--danger" : ""}`}
                disabled={it.disabled} title={it.title}
                onClick={() => { done(); it.onSelect(); }}>
          {it.label}
        </button>
      ))}
    </Popover>
  );
}

/** The floating list both menus use: on <body>, beside its trigger (above it near the bottom). */
function Popover({ label, trigger, align = "end", role, className = "", onClose, children }: {
  label: string; trigger: RefObject<HTMLButtonElement>; align?: "start" | "end"; role?: "menu"; className?: string;
  onClose: () => void; children: (done: () => void) => ReactNode;
}) {
  const [closing, close] = useClosing(onClose, 110);
  const box = useOriginFrom<HTMLDivElement>(trigger.current);
  // Fixed under (or, without room, over) the trigger, inside the window; follows a scroll.
  useLayoutEffect(() => {
    const place = () => {
      const t = trigger.current?.getBoundingClientRect(), el = box.current;
      if (!t || !el) return;
      const gap = 6, edge = 8, vw = window.innerWidth, vh = window.innerHeight;
      const w = el.offsetWidth, h = el.offsetHeight;
      const left = Math.min(Math.max(edge, align === "end" ? t.right - w : t.left), vw - w - edge);
      const top = t.bottom + gap + h <= vh - edge ? t.bottom + gap : Math.max(edge, t.top - gap - h);
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      const origin = originIn(trigger.current, el);
      if (origin) el.style.setProperty("--origin", origin);
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => { window.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); };
  }, [trigger, box, align]);
  const buttons = () => [...(box.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
  useEffect(() => { buttons()[0]?.focus({ preventScroll: true }); }, []);
  const done = (back = true) => { close(); if (back) trigger.current?.focus({ preventScroll: true }); };
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !trigger.current?.contains(t)) done(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  });
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const list = buttons();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") { e.preventDefault(); done(); }
    else if (e.key === "Tab") {
      // The list is portaled to the end of <body>: keep the page order. Shift+Tab goes back to
      // the trigger, Tab to the control after it, instead of wrapping to the top of the page.
      e.preventDefault();
      done(!!e.shiftKey);
      if (!e.shiftKey) (nextTabbable(trigger.current, box.current) ?? trigger.current)?.focus({ preventScroll: false });
    }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = (at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
      list[next]?.focus();
    } else if (e.key === "Home" || e.key === "End") { e.preventDefault(); list[e.key === "Home" ? 0 : list.length - 1]?.focus(); }
  };
  return createPortal(
    <div ref={box} role={role} aria-label={role ? label : undefined} className={`menu-pop ${className}`.trim()}
         data-closing={closing || undefined} onKeyDown={onKeyDown}
         onClick={(e) => {
           // Portalled, but React still bubbles to the table row that would open.
           e.stopPropagation();
           // A row's own button: it has run, close the list (menu items close themselves).
           if (!role && (e.target as Element).closest("button")) done();
         }}>
      {children(done)}
    </div>,
    document.body,
  );
}
