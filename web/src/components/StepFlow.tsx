/** A long form as steps on one page (New customer): a sticky progress bar,
 * step cards that fold into a summary when done, and small rewards on the
 * way (the tick draws itself and pops with a chime; one peak at the end:
 * the new customer's ticket prints, PrintedTicket, with the fanfare,
 * components/Celebrate.ts). With "reduce motion" nothing moves: states
 * change at once, the chime stays (as the click does). */
import { CSSProperties, KeyboardEvent, ReactNode, useId, useLayoutEffect, useRef } from "react";
import { celebrate, claimOnce } from "./Celebrate";
import { CountUp, prefersReducedMotion } from "./motion";
import "./stepFlow.css";

/** The brand palette for sparks: wine, ink red, tan, walnut, sand, snow. */
export const SPARK_COLOURS = ["#350001", "#9e1d26", "#a88462", "#6b4a2e", "#d5c4ae", "#f6f1ea"];

export { InfoTip } from "./InfoTip";

/** The tick that draws itself when a step is done. */
export function DrawnTick({ className = "" }: { className?: string }) {
  return (
    <svg className={`drawn-tick ${className}`} viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M5 12.5 10 17.5 19 7" fill="none" stroke="currentColor" strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round"
            pathLength={1} />
    </svg>
  );
}

/** Keeps --flow-top on <html> at the bottom of the sticky top bar, so the
 * progress bar sticks right under it and scrolled-to steps clear both. */
function useTopbarOffset() {
  useLayoutEffect(() => {
    const bar = document.querySelector<HTMLElement>(".topbar");
    const root = document.documentElement;
    const main = document.querySelector<HTMLElement>(".main");
    const update = () => {
      // Only a bar above the page counts; the side bar on wide screens sits beside it.
      const r = bar?.getBoundingClientRect();
      const m = main?.getBoundingClientRect();
      const above = r && (!m || (r.left < m.right && r.right > m.left));
      const top = above ? r.height + 12 : 0;
      root.style.setProperty("--flow-top", `${Math.round(top) + 8}px`);
    };
    update();
    window.addEventListener("resize", update);
    const ro = bar && typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    if (bar) ro?.observe(bar);
    return () => { ro?.disconnect(); window.removeEventListener("resize", update); root.style.removeProperty("--flow-top"); };
  }, []);
}

/** The bar: receipt tape with a perforation per step, the fill, the
 * percentage counting up, and the current step's name (owner: no "Step 3 of
 * 6", it reads as too much work). `won` gives it one small pop; `still` shows
 * it as it is, without counting (back on the form after a failed setup). */
export function StepProgress({ pct, done, total, current, won = false, still = false }: {
  pct: number; done: number; total: number; current: string; won?: boolean; still?: boolean;
}) {
  useTopbarOffset();
  return (
    <div className={`flow-progress${won ? " flow-progress--won" : ""}`} data-done={done} style={{ "--steps": total } as CSSProperties}>
      <div className="flow-progress__track" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100}
           aria-valuenow={Math.round(pct)} aria-valuetext={`${Math.round(pct)} %`}>
        {/* full width, slid in from the left, so the rounded end keeps its shape */}
        <div className="flow-progress__fill" style={{ transform: `translateX(${pct - 100}%)` }} />
      </div>
      <span className="flow-progress__pct">
        {still ? `${Math.round(pct)} %` : <CountUp value={Math.round(pct)} format={(n) => `${Math.round(n)} %`} />}
      </span>
      <span className="flow-progress__step">
        {done >= total ? <><DrawnTick /> Ready</> : <span className="flow-progress__name">{current}</span>}
      </span>
    </div>
  );
}

export interface StepCardProps {
  id: string;
  index: number;
  total: number;
  title: string;
  /** Open to edit (else folded into its summary). */
  open: boolean;
  done: boolean;
  /** The step just appeared: it rises in. */
  entering?: boolean;
  info?: ReactNode;
  summary?: ReactNode;
  /** No Edit link (the step can't change any more). */
  locked?: boolean;
  doneLabel?: string;
  onDone: () => void;
  onEdit: () => void;
  children: ReactNode;
}

/** One step: open with its fields and a Done button, or done as a summary with Edit. */
export function StepCard(p: StepCardProps) {
  const headId = useId();
  const last = p.index === p.total - 1;
  // Enter in a one-line field finishes the step (Done), not the whole form.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (e.key !== "Enter" || e.defaultPrevented || !(t instanceof HTMLInputElement) || ["checkbox", "radio"].includes(t.type)) return;
    e.preventDefault();
    p.onDone();
  };
  return (
    <section id={`step-${p.id}`} aria-labelledby={headId} data-help={`card:${p.id}`} data-step={p.index}
             className={`card step${p.open ? " step--open" : ""}${p.done ? " step--done" : ""}${p.entering ? " step--enter" : ""}`}>
      <header className="card__head step__head">
        <h2 id={headId}>
          <span className="step__num" aria-hidden="true">{p.done ? <DrawnTick /> : p.index + 1}</span>
          <span>{p.title}</span>
          {p.done && <span className="sr-only"> (done)</span>}
        </h2>
        <div className="card__actions">
          {p.info}
          {p.done && !p.open && !p.locked && (
            <button type="button" className="linkish step__edit" onClick={p.onEdit} aria-label={`Edit ${p.title}`}>Edit</button>
          )}
        </div>
      </header>
      {p.done && !p.open && p.summary && <div className="step__summary">{p.summary}</div>}
      <div className="card__body step__body" hidden={!p.open} onKeyDown={onKeyDown}>
        {p.children}
        <div className="step__foot">
          <button type="button" className="btn btn--primary step__done" onClick={p.onDone}>
            {p.doneLabel ?? (p.done ? "Done" : last ? "Done, review" : "Done, next")}
          </button>
        </div>
      </div>
    </section>
  );
}

/** Short summary values of a done step: "label value" pairs, the empty ones left out. */
export function Summary({ items }: { items: [string, ReactNode][] }) {
  const shown = items.filter(([, v]) => v !== "" && v !== null && v !== undefined && v !== false);
  if (shown.length === 0) return <p className="step-sum step-sum--none">Nothing added</p>;
  return (
    <dl className="step-sum">
      {shown.map(([k, v]) => (
        <div key={k} className="step-sum__item"><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

/** Scrolls a step into view below the sticky bars and focuses its first field. */
export function revealStep(el: HTMLElement | null) {
  if (!el) return;
  el.scrollIntoView?.({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
  const fields = [...el.querySelectorAll<HTMLElement>(".step__body input:not([type='hidden']):not([readonly]):not(:disabled), .step__body textarea:not(:disabled), .step__body select:not(:disabled), .step__body button:not(:disabled)")];
  // the first one on screen (a plan's radio sits under its card)
  const first = fields.find((f) => f.getClientRects().length > 0) ?? fields[0];
  (first ?? el).focus?.({ preventScroll: true });
}

/** A small burst of sparks from an element (the tick of a done step). The
 * sparks live inside it, so they move with it while the page scrolls on. */
export function burst(origin: Element | null, count = 14): HTMLElement | null {
  if (!origin || prefersReducedMotion() || typeof document === "undefined") return null;
  const layer = document.createElement("span");
  layer.className = "spark-layer";
  layer.setAttribute("aria-hidden", "true");
  origin.appendChild(layer);
  let left = count;
  for (let i = 0; i < count; i++) {
    const s = document.createElement("i");
    s.style.background = SPARK_COLOURS[i % SPARK_COLOURS.length];
    if (i % 3 === 0) s.style.borderRadius = "1px";
    layer.appendChild(s);
    const a = (i / count) * Math.PI * 2 + Math.random() * 0.4;
    const d = 26 + Math.random() * 30;
    const done = () => { s.remove(); if (--left === 0) layer.remove(); };
    if (typeof s.animate !== "function") { done(); continue; }
    s.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.4)", opacity: 1 },
        { transform: `translate(calc(-50% + ${Math.cos(a) * d * 0.7}px), calc(-50% + ${Math.sin(a) * d * 0.7}px)) scale(1)`, opacity: 1, offset: 0.45 },
        { transform: `translate(calc(-50% + ${Math.cos(a) * d}px), calc(-50% + ${Math.sin(a) * d + 8}px)) scale(0.2)`, opacity: 0 },
      ],
      { duration: 620 + Math.random() * 220, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    ).onfinish = done;
  }
  return layer;
}

/** Feed time of the ticket out of its slot; the fanfare plays as it settles. */
export const TICKET_FEED_MS = 600;
const FEED = "printed-ticket--feed";

/**
 * New customer's peak (owner plan 2026-12-14, ux-motion #19): the customer's
 * ticket feeds down out of a printer slot at the top of the result card, in
 * 600 ms ease-out, its mono lines stepping in 40 ms apart, a 2 px settle, then
 * the fanfare (Celebrate "finish"). Once per id per session; after that, and
 * with "reduce motion", it is simply there (the fanfare still plays once).
 * The feed class is set before the first paint and kept, so StrictMode's
 * second effect run (which can no longer claim the id) does not undo it.
 */
export function PrintedTicket({ id, title, lines }: { id: string; title: string; lines: [string, ReactNode][] }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!prefersReducedMotion() && claimOnce(`ticket:${id}`)) el.classList.add(FEED);
    // the fanfare claims its own id, so a second run never plays it twice
    const t = window.setTimeout(() => celebrate(el, "finish", `created:${id}`), el.classList.contains(FEED) ? TICKET_FEED_MS : 0);
    return () => window.clearTimeout(t);
  }, [id]);
  const shown = lines.filter(([, v]) => v !== "" && v !== null && v !== undefined);
  return (
    <div className="ticket-slot">
      <div ref={ref} className="printed-ticket" role="group" aria-label={`Ticket for ${title}`}>
        <p className="printed-ticket__title">{title}</p>
        <dl className="printed-ticket__lines">
          {shown.map(([k, v], i) => (
            <div key={k} className="printed-ticket__line" style={{ "--i": i } as CSSProperties}><dt>{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
      </div>
    </div>
  );
}
