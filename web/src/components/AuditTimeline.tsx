import { activityBy, activityFacts, activityTitle, operatorNames } from "../activity";
import { api } from "../api";
import type { AuditEntry } from "../types";
import { fmtDate, useLoad } from "./ui";

/** An operator's username as a name, for pages that don't have the operators themselves. */
export function useOperatorNames() {
  const { data, loading } = useLoad(() => api.operators(), []);
  return operatorNames(data?.operators ?? (loading ? null : undefined));
}

/** Who did what, newest first, in plain English (activity.ts). */
export function AuditTimeline({ rows, nameOf, locations }: {
  rows: AuditEntry[]; nameOf: ReturnType<typeof operatorNames>; locations?: { locationId: string; name?: string }[];
}) {
  return (
    <ul className="timeline">
      {rows.map((e, i) => {
        const facts = activityFacts(e, { nameOf, locations });
        return (
          <li key={i}>
            <span className="small muted">{fmtDate(e.at)}</span>
            <strong>{activityTitle(e.action)}</strong>
            <span className="small muted" title={e.by}>{activityBy(e, nameOf)}</span>
            {facts && <span className="small timeline__facts">{facts}</span>}
          </li>
        );
      })}
      {rows.length === 0 && <li className="muted">Nothing yet.</li>}
    </ul>
  );
}
