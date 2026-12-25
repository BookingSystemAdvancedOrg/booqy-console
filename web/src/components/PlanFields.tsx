import { useEffect, useId, useState, type ChangeEvent } from "react";
import { fmtSek } from "../finance";
import type { Plan } from "../types";
import "./planFields.css";

/** A plan's monthly price on its card, from the plan itself. */
export function planPrice(p: { free?: boolean; priceSek?: number | null }): string {
  if (p.free) return "No charge";
  return p.priceSek == null ? "" : `${fmtSek(p.priceSek)}/month`;
}

export const planLocations = (n: number) => `${n} location${n === 1 ? "" : "s"}`;

/** One plan to pick (New customer and the Plan tab): its name, price and locations. */
export function PlanCard({ plan, name, id, on, changed = false, onChange }: {
  plan: Plan; name: string; id?: string; on: boolean; changed?: boolean; onChange: (e: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <label className={`plan${on ? " plan--on" : ""}${changed ? " plan--changed" : ""}`}>
      <input id={id} type="radio" name={name} value={plan.planId} checked={on} onChange={onChange} />
      <strong className="plan__name">{plan.name}</strong>
      <span>{planPrice(plan)}</span>
      <span className="small muted">{planLocations(plan.maxLocations)}</span>
    </label>
  );
}

/** Where the locations stepper starts on a plan: Free 1, else the plan's number. */
export const defaultLocations = (p: { free?: boolean; maxLocations: number }) => (p.free ? 1 : p.maxLocations);

export const MAX_LOCATIONS = 100;

/** Clamped to 1..100 whole locations. */
export const clampLocations = (n: number) => Math.min(MAX_LOCATIONS, Math.max(1, Math.round(Number.isFinite(n) ? n : 1)));

/** The number of locations the customer may have: minus, the number, plus.
 * The number can be cleared while typing; it is clamped to 1..100 on blur or Enter. */
export function LocationStepper({ id, value, onChange, error, changed, hint }: {
  id?: string;
  value: number;
  onChange: (next: number) => void;
  error?: string;
  changed?: boolean;
  hint?: string;
}) {
  const ownId = useId();
  const inputId = id ?? ownId;
  const msgId = useId();
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = clampLocations(text.trim() === "" ? value : Number(text));
    setText(String(n));
    if (n !== value) onChange(n);
  };
  return (
    <div className={`field${error ? " field--error" : ""}${changed ? " field--changed" : ""}`} >
      <label htmlFor={inputId} className="field__label">Locations{changed && <span className="sr-only"> (changed)</span>}</label>
      <div className="stepper">
        <button type="button" className="stepper__btn" aria-label="Fewer locations" disabled={value <= 1}
                onClick={() => onChange(clampLocations(value - 1))}>−</button>
        <input id={inputId} className="input mono stepper__num" type="number" inputMode="numeric" min={1} max={MAX_LOCATIONS} step={1}
               aria-invalid={error ? true : undefined} aria-describedby={error || hint ? msgId : undefined}
               value={text}
               onChange={(e) => {
                 const raw = e.target.value;
                 setText(raw);
                 const n = Number(raw);
                 if (raw.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= MAX_LOCATIONS && n !== value) onChange(n);
               }}
               onBlur={commit}
               onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} />
        <button type="button" className="stepper__btn" aria-label="More locations" disabled={value >= MAX_LOCATIONS}
                onClick={() => onChange(clampLocations(value + 1))}>+</button>
      </div>
      {error ? <span id={msgId} className="field__msg">{error}</span> : hint && <span id={msgId} className="field__hint">{hint}</span>}
    </div>
  );
}

/** Ticks every feature on, or all off when every one is on already. */
export function SelectAllFeatures({ keys, features, onChange }: {
  keys: string[];
  features: Record<string, boolean>;
  onChange: (next: Record<string, boolean>) => void;
}) {
  const all = keys.length > 0 && keys.every((k) => features[k]);
  return (
    <button type="button" className="btn btn--ghost btn--small features__all"
            onClick={() => onChange(Object.fromEntries(keys.map((k) => [k, !all])))}>
      {all ? "Clear all" : "Select all"}
    </button>
  );
}
