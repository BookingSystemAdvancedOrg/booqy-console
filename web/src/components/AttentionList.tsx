import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Card } from "./ui";

const MAX = 5;

export interface AttentionRow {
  key: string;
  name: string;
  /** The worst problem, in the pill. */
  text: string;
  /** The pill's status class. */
  tone: string;
  to: string;
}

/** What the operator has to act on, one row each, the worst first. Nothing to do: no card. */
export function AttentionList({ rows, children }: { rows: AttentionRow[]; children?: ReactNode }) {
  const [all, setAll] = useState(false);
  if (!rows.length && !children) return null;
  return (
    <div className="attention">
      <Card title="Needs attention">
        {rows.length > 0 && <ul className="attention__list">
          {(all ? rows : rows.slice(0, MAX)).map((r) => (
            <li key={r.key}>
              <Link to={r.to} className="attention__row">
                <span className="attention__name">{r.name}</span>
                <span className={`status status--${r.tone}`}>{r.text}</span>
                <span className="attention__chev" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>}
        {!all && rows.length > MAX && (
          <button type="button" className="btn btn--ghost attention__more" onClick={() => setAll(true)}>Show all {rows.length}</button>
        )}
        {children}
      </Card>
    </div>
  );
}
