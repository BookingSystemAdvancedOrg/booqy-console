import { Link } from "react-router-dom";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ButtonHTMLAttributes, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { createPortal } from "react-dom";

/* The design-system pieces the console shares with admin (admin-front-end/src/shared):
   one stroke icon set, the command palette (Cmd/Ctrl+K), the primary CTA and the
   accordion. Styles in src/ds.css. */

export type IconName = "users" | "plus" | "user-plus" | "badge" | "staff" | "mail" | "chart" | "globe" | "gear" | "logout" | "search" | "send" | "chevron-down" | "arrow-right" | "arrow-left" | "close" | "menu" | "home" | "download" | "rotate" | "flag" | "check" | "bell" | "receipt";

// 24x24, 1.8 px stroke: the same drawings as admin's Icon.tsx.
const PATHS: Record<IconName, string> = {
  flag: '<path d="M5.5 21V4M5.5 4.5h11l-2.2 4 2.2 4h-11"/>',
  receipt: '<path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4zM9 8h6M9 11.5h6M9 15h3.5"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2H4.5zM10 20.5a2 2 0 0 0 4 0"/>',
  users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5a5.5 5.5 0 0 1 11 0M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17.5 14.2a5.5 5.5 0 0 1 3 5.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  "user-plus": '<circle cx="9.5" cy="8" r="3.5"/><path d="M3 19.5a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6"/>',
  staff: '<circle cx="12" cy="7.5" r="3.5"/><path d="M5 20.5a7 7 0 0 1 14 0M9.5 14.5l2.5 3 2.5-3"/>',
  badge: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M9.5 3v4h5V3M9 14.5a3 3 0 0 1 6 0M12 11.5h.01"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M4 7l8 6 8-6"/>',
  chart: '<path d="M4 20h16M6.5 20v-6M11 20V9M15.5 20v-8M20 20V5"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5S9.6 5.9 12 3.5z"/>',
  gear: '<path d="M19.3 13.3 L21.5 14.5 L20.4 17.0 L18.1 16.2 L16.2 18.1 L17.0 20.4 L14.5 21.5 L13.3 19.3 L10.7 19.3 L9.5 21.5 L7.0 20.4 L7.8 18.1 L5.9 16.2 L3.6 17.0 L2.5 14.5 L4.7 13.3 L4.7 10.7 L2.5 9.5 L3.6 7.0 L5.9 7.8 L7.8 5.9 L7.0 3.6 L9.5 2.5 L10.7 4.7 L13.3 4.7 L14.5 2.5 L17.0 3.6 L16.2 5.9 L18.1 7.8 L20.4 7.0 L21.5 9.5 L19.3 10.7Z" stroke-linejoin="round"/><circle cx="12" cy="12" r="3"/>',
  logout: '<path d="M14 4.5H6.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5H14M10 12h10M16.5 8.5L20 12l-3.5 3.5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
  send: '<path d="M20.5 3.5L3.5 10.8l6.6 2.6 2.6 6.6zM20.5 3.5l-10.4 9.9"/>',
  'chevron-down': '<path d="M6.5 9.5L12 15l5.5-5.5"/>',
  check: '<path d="M5 12.6l4.3 4.2L19 7.2"/>',
  'arrow-right': '<path d="M4.5 12H19M13.5 6.5L19 12l-5.5 5.5"/>',
  'arrow-left': '<path d="M19.5 12H5M10.5 6.5L5 12l5.5 5.5"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  home: '<path d="M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-6h-6v6H5.5A1.5 1.5 0 0 1 4 19z"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"/>',
  rotate: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.6h-4.6"/>',
};

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className ?? ""}`} viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
         strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"
         dangerouslySetInnerHTML={{ __html: PATHS[name] }} />
  );
}

/* --- Back -----------------------------------------------------------------
   The one back control: a clear secondary pill with an arrow, top left of the
   page or card (in a form, above the heading). `to` makes it a link, otherwise
   a button. backButton.test.tsx fails on plain-text back links. */
export function BackButton({ to, onClick, children = "Back", className = "" }: {
  to?: string; onClick?: (e: ReactMouseEvent) => void; children?: ReactNode; className?: string;
}) {
  const cls = `btn back-btn ${className}`.trim();
  const inner = <><Icon name="arrow-left" className="back-btn__icon" /><span>{children}</span></>;
  return to !== undefined
    ? <Link className={cls} to={to} onClick={onClick}>{inner}</Link>
    : <button type="button" className={cls} onClick={onClick}>{inner}</button>;
}

/* --- Primary CTA ----------------------------------------------------------
   The page's one main button, pressed all day, so it stays quiet (ux-motion
   #20, owner plan 2026-12-14: no label swaps): on hover the paper plane nudges
   2 px up and right. Reduced motion: still (ds.css). */
export function CtaButton({ label, className = "", ...rest }:
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { label: ReactNode }) {
  return (
    <button type="button" {...rest} className={`btn btn--primary cta ${className}`.trim()}>
      <span className="cta-plane" aria-hidden="true">
        <span className="cta-plane-fly"><Icon name="send" size={16} /></span>
      </span>
      <span className="cta-label"><span className="cta-text">{label}</span></span>
    </button>
  );
}

/* --- Add CTA ------------------------------------------------------------------
   The paper plane's sibling for adding something new: on hover the "+" turns
   a quarter in 200 ms. Transform only; reduced motion: no movement. */
export function CtaAddLink({ to, label, className = "" }: { to: string; label: ReactNode; className?: string }) {
  return (
    <Link to={to} className={`btn btn--primary cta cta--add ${className}`.trim()}>
      <span className="cta-add" aria-hidden="true"><Icon name="plus" size={16} className="cta-add-plus" /></span>
      <span className="cta-label"><span className="cta-text">{label}</span></span>
    </Link>
  );
}

/* --- Accordion --------------------------------------------------------------
   Rarely needed detail, folded away with a heading and a turning chevron.
   Closed unless told otherwise; a plain <details>, so keyboard and screen readers work. */
export function Disclosure({ title, meta, defaultOpen = false, className = "", children }:
  { title: ReactNode; meta?: ReactNode; defaultOpen?: boolean; className?: string; children: ReactNode }) {
  return (
    <details className={`ds-acc ${className}`.trim()} open={defaultOpen || undefined}>
      <summary className="ds-acc-head">
        <span className="ds-acc-title">{title}</span>
        {meta && <span className="ds-acc-meta">{meta}</span>}
        <Icon name="chevron-down" size={18} className="ds-acc-chevron" />
      </summary>
      <div className="ds-acc-body">{children}</div>
    </details>
  );
}

/* --- Command palette -----------------------------------------------------
   Cmd+K (Ctrl+K on Windows and Linux) or the search widget opens a centred
   glass dialog over a dimmed page: a focused input, grouped results
   (Actions, Go to, Settings when typing, Recent), arrows to move, Enter to run, Esc to close. */
/** `searchOnly`: shown only once something is typed (single settings, customers).
 * `emptyOnly`: shown only before that (recent customers), and then its group comes first. */
export type PaletteItem = { id: string; group: "Customers" | "Actions" | "Go to" | "Settings" | "Recent"; label: string; hint?: string; icon: IconName; keywords?: string; searchOnly?: boolean; emptyOnly?: boolean; run: () => void };
const GROUPS: PaletteItem["group"][] = ["Customers", "Actions", "Go to", "Settings", "Recent"];
const MAX_CUSTOMERS = 8;
const OPEN_EVENT = "booqy:palette";

export function openPalette() { window.dispatchEvent(new Event(OPEN_EVENT)); }
export function paletteShortcut(): string {
  return /Mac|iPhone|iPad/.test(typeof navigator === "undefined" ? "" : navigator.userAgent) ? "⌘K" : "Ctrl K";
}
const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** `onOpen`, `loading` and `failure`: items that are fetched when the dialog opens. */
export function CommandPalette({ items, onOpen, loading = false, failure }: {
  items: () => PaletteItem[]; onOpen?: () => void; loading?: boolean; failure?: { text: string; retry: () => void };
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // The option moved to, by id: it stays put when more results arrive. null = the first.
  const [active, setActive] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const baseId = useId();
  const retryRef = useRef<HTMLButtonElement>(null);

  const show = useCallback(() => {
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery(""); setActive(null); setOpen(true);
    onOpen?.();
  }, [onOpen]);
  const close = useCallback(() => { setOpen(false); requestAnimationFrame(() => returnTo.current?.focus?.()); }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); if (open) close(); else show(); }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, show);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener(OPEN_EVENT, show); };
  }, [open, show, close]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const html = document.documentElement; const prev = html.style.overflow; html.style.overflow = "hidden";
    return () => { html.style.overflow = prev; };
  }, [open]);

  const all = useMemo(() => (open ? items() : []), [open, items]);
  const q = fold(query.trim());
  const [results, order] = useMemo(() => {
    const hit = q ? all.filter((i) => !i.emptyOnly && fold(`${i.label} ${i.hint ?? ""} ${i.keywords ?? ""}`).includes(q)) : all.filter((i) => !i.searchOnly);
    const first = hit.find((i) => i.emptyOnly)?.group;
    const groups = first ? [first, ...GROUPS.filter((g) => g !== first)] : GROUPS;
    const named = (i: PaletteItem) => (fold(i.label).includes(q) ? 0 : 1);
    return [groups.flatMap((g) => {
      const inGroup = hit.filter((i) => i.group === g);
      // A customer found by its name comes before one found by its e-mail or number.
      return g === "Customers" ? inGroup.sort((a, b) => named(a) - named(b)).slice(0, MAX_CUSTOMERS) : inGroup;
    }), groups] as const;
  }, [all, q]);
  const current = Math.max(results.findIndex((i) => i.id === active), 0);
  useEffect(() => { listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [current, results]);

  if (!open) return null;
  const optionId = (i: number) => `${baseId}-opt-${i}`;
  const run = (item: PaletteItem | undefined) => { if (!item) return; setOpen(false); returnTo.current = null; item.run(); };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const n = results.length;
    const goTo = (i: number) => setActive(results[i]?.id ?? null);
    if (e.key === "Enter" && e.target === retryRef.current) return;
    if (e.key === "ArrowDown") { e.preventDefault(); goTo((current + 1) % n); }
    else if (e.key === "ArrowUp") { e.preventDefault(); goTo((current - 1 + n) % n); }
    else if (e.key === "Home") { e.preventDefault(); goTo(0); }
    else if (e.key === "End") { e.preventDefault(); goTo(n - 1); }
    else if (e.key === "Enter") { e.preventDefault(); run(results[current]); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Tab") {
      e.preventDefault();
      (document.activeElement === inputRef.current ? retryRef.current : inputRef.current)?.focus();
    }
  };

  let index = -1;
  return createPortal(
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search and commands" onKeyDown={onKeyDown}>
        <div className="palette-search">
          <Icon name="search" size={18} />
          <input ref={inputRef} className="palette-input" type="text" role="combobox" aria-expanded="true"
                 aria-controls={`${baseId}-list`} aria-activedescendant={results.length ? optionId(current) : undefined}
                 aria-autocomplete="list" autoComplete="off" spellCheck={false} placeholder="Search customers, pages, settings"
                 value={query} onChange={(e) => { setQuery(e.target.value); setActive(null); }} />
          <kbd className="palette-kbd">Esc</kbd>
        </div>
        {failure && (
          <p className="palette-fail" role="alert">
            <span>{failure.text}</span>
            <button ref={retryRef} type="button" className="btn btn--ghost btn--small" onClick={() => { inputRef.current?.focus(); failure.retry(); }}>Try again</button>
          </p>
        )}
        <div className="palette-list" id={`${baseId}-list`} role="listbox" aria-label="Results" ref={listRef}>
          {results.length === 0 && !loading && <p className="palette-empty">Nothing matches “{query.trim()}”.</p>}
          {order.map((group) => {
            const inGroup = results.filter((r) => r.group === group);
            if (!inGroup.length) return null;
            const headId = `${baseId}-g${GROUPS.indexOf(group)}`;
            return (
              <div key={group} role="group" aria-labelledby={headId} className="palette-group">
                <p className="palette-group-label" id={headId}>{group}</p>
                {inGroup.map((item) => {
                  index += 1; const i = index;
                  return (
                    <div key={item.id} id={optionId(i)} role="option" aria-selected={i === current} className="palette-option"
                         onMouseMove={() => i !== current && setActive(item.id)} onClick={() => run(item)}>
                      <span className="palette-option-icon" aria-hidden="true"><Icon name={item.icon} size={18} /></span>
                      <span className="palette-option-label">{item.label}</span>
                      {item.hint && <span className="palette-option-hint">{item.hint}</span>}
                      <Icon name="arrow-right" size={16} className="palette-option-go" />
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <p className="palette-foot" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> choose</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span>
        </p>
      </div>
    </div>,
    document.body,
  );
}

export function PaletteTrigger() {
  return (
    // The name is the visible word; the shortcut is announced by aria-keyshortcuts, not read twice.
    <button type="button" className="palette-trigger" onClick={openPalette} title={`Search (${paletteShortcut()})`}
            aria-keyshortcuts={paletteShortcut() === "⌘K" ? "Meta+K" : "Control+K"}>
      <Icon name="search" size={16} />
      <span className="palette-trigger-text">Search</span>
      <kbd className="palette-trigger-kbd" aria-hidden="true">{paletteShortcut()}</kbd>
    </button>
  );
}
