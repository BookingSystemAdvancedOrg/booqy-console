import type { AuditEntry } from "../types";
import { fmtDate } from "./ui";

/** Who did what, newest first. `nameOf` turns an operator's username into a name where the page knows it. */
export function AuditTimeline({ rows, nameOf = (by) => by }: { rows: AuditEntry[]; nameOf?: (username: string) => string }) {
  return (
    <ul className="timeline">
      {rows.map((e, i) => (
        <li key={i}>
          <span className="small muted">{fmtDate(e.at)}</span>
          <strong>{e.action.replace(/_/g, " ")}</strong>
          <span className="small muted mono">{nameOf(e.by)}</span>
          {e.details && Object.keys(e.details).length > 0 && <code className="small">{JSON.stringify(e.details)}</code>}
        </li>
      ))}
      {rows.length === 0 && <li className="muted">Nothing yet.</li>}
    </ul>
  );
}
