import type { CSSProperties } from "react";
import { COST_STATE_TEXT, type CostReport, type CostState, sekFigures } from "../costReport";
import { fmtSek, fmtUsd } from "../finance";
import { CountUp } from "./motion";
import "./costReport.css";

export function CostPill({ state }: { state: CostState }) {
  return <span className={`status status--cost-${state}`}>{COST_STATE_TEXT[state]}</span>;
}

/** Kronor with öre; the number never leaves its "kr". */
export const fmtKr = (value: number) => fmtSek(value, { decimals: true }).replace(/ kr$/, "\u00a0kr");

/** The one big number: SEK when there is a rate (or the invoice amount was typed), USD beside it. */
export function CostAmount({ report, invoiceSek }: { report: CostReport; invoiceSek?: string }) {
  if (report.state === "waiting") {
    return (
      <p className="cost-amount">
        <strong className="cost-amount__big">-</strong>
        <span className="cost-amount__side">{report.daysLoaded} of {report.days} days loaded</span>
      </p>
    );
  }
  const usd = Math.max(0, Number(report.usd.total));
  const sek = sekFigures(report, invoiceSek);
  const value = sek ? Math.max(0, sek.total) : usd;
  const format = sek ? fmtKr : fmtUsd;
  return (
    <p className="cost-amount">
      {/* --chars: a long amount gets smaller instead of breaking (costReport.css). */}
      <strong className="cost-amount__big" data-testid="to-pay" style={{ "--chars": format(value).length } as CSSProperties}>
        <CountUp value={value} format={format} />
      </strong>
      {sek && <span className="cost-amount__side">{fmtUsd(usd)}</span>}
    </p>
  );
}
