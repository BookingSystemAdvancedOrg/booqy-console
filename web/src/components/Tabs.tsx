import type { KeyboardEvent, ReactNode, Ref } from "react";
import { helpSlug } from "../features/help/helpId";

/** The tab bar of a page: role=tablist, one role=tab per name, the chosen one marked aria-selected.
 *  Left/Right/Home/End move focus (the page keeps one tab stop); Enter or Space opens the focused tab. */
export function Tabs<T extends string>({ names, value, onSelect, helpPrefix, barRef, className = "tabs", suffix, label }: {
  names: readonly T[];
  value: T;
  onSelect: (name: T) => void;
  helpPrefix: string;
  barRef?: Ref<HTMLDivElement>;
  className?: string;
  suffix?: (name: T) => ReactNode;
  label?: string;
}) {
  // With a value outside names (a hidden or More-menu tab) the first tab keeps the one tab stop.
  const stop = names.includes(value) ? value : names[0];
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const to = e.key === "ArrowRight" ? (at + 1) % tabs.length
      : e.key === "ArrowLeft" ? (at - 1 + tabs.length) % tabs.length
      : e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : -1;
    if (to < 0) return;
    e.preventDefault();
    tabs[to].focus();
  };
  return (
    <div className={className} role="tablist" aria-label={label} ref={barRef} onKeyDown={onKeyDown}>
      {names.map((name) => (
        <button key={name} type="button" role="tab" className="tab" aria-selected={value === name}
                tabIndex={name === stop ? 0 : -1} data-help={`${helpPrefix}:${helpSlug(name)}`}
                onClick={() => onSelect(name)}>
          {name}
          {suffix?.(name)}
        </button>
      ))}
    </div>
  );
}
