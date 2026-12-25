import { useEffect, useMemo, useState } from "react";
import type { MutableRefObject } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { INVOICE_STATUS_TEXT, fmtDay, fmtInt, fmtSek, invoiceStatus, isOverdue, isoDay, matchesCustomer, monthLabel, monthRange, periodText, shiftMonth } from "../finance";
import type { InvoicingRun, PaymentRow } from "../types";
import { ErrorNotice, Modal, Notice, Reason, Status, useAction, useLoad } from "./ui";
import { SaveButton } from "./save";
import { SkelKpis, SkelPage, SkelRows, SkelTable } from "./Skeleton";
import { ScrollEdges } from "./ScrollEdges";
import { useRowOpen } from "./rowLink";
import { helpSlug } from "../features/help/helpId";
import { InfoTip } from "./StepFlow";
import { MonthPicker } from "./DateInput";
import "../pages/finance.css";

const STATUSES = [
  { id: "all", label: "All" }, { id: "paid", label: "Paid" }, { id: "open", label: "Open" }, { id: "overdue", label: "Overdue" },
] as const;
type StatusFilter = (typeof STATUSES)[number]["id"];

/** Who has paid for a month: one row per invoice, with reminders and fees. */
export default function PaymentsView({ reloadRef }: { reloadRef?: MutableRefObject<(() => Promise<boolean>) | null> } = {}) {
  const [month, setMonth] = useState(() => isoDay(new Date()).slice(0, 7));
  const [status, setStatus] = useState<StatusFilter>("all");
  const [needle, setNeedle] = useState("");
  const range = monthRange(month);
  const { data, error, loading, reload } = useLoad(() => api.financeInvoices({ ...range, status }), [month, status]);
  const rows = useMemo(() => (data?.invoices ?? []).filter((r) => matchesCustomer(r, needle)), [data, needle]);
  const thisMonth = isoDay(new Date()).slice(0, 7);
  const s = data?.summary;
  const [invoicing, setInvoicing] = useState(false);
  // Lets the Finance header's Refresh reload this list.
  useEffect(() => {
    if (!reloadRef) return;
    reloadRef.current = reload;
    return () => { reloadRef.current = null; };
  }, [reloadRef, reload]);

  return (
    <>
      <div className="row payments-actions">
        <p className="muted small">
          Runs on the 1st{" "}
          <InfoTip label="About invoicing">
            Invoices are created on the 1st for that calendar month, in advance (the monthly price; SMS are included, Free has no charge). A new agreement gets its first month pro rata on its start day. The daily run catches up by itself; run it by hand with a preview first.
          </InfoTip>
        </p>
        <button className="btn btn--primary" onClick={() => setInvoicing(true)}>Run invoicing</button>
      </div>
      {invoicing && <InvoicingModal onClose={() => setInvoicing(false)} onDone={() => { setInvoicing(false); void reload(); }} />}
      <div className="toolbar finance-toolbar payments-toolbar">
        {/* One sand pill like the status bar beside it: arrows either side and
            the month as words, which open the Booqy month calendar. */}
        <div className="month-pick" role="group" aria-label="Month">
          <button type="button" className="month-pick__step" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
          <MonthPicker className="month-pick__label" value={month} max={thisMonth} aria-label="Month" onChange={setMonth}>
            {monthLabel(month)}
          </MonthPicker>
          <button type="button" className="month-pick__step" aria-label="Next month" disabled={month >= thisMonth}
                  onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
        </div>
        <div className="chips" role="group" aria-label="Status">
          {STATUSES.map((st) => (
            <button key={st.id} className={`chip${status === st.id ? " chip--on" : ""}`} aria-pressed={status === st.id} onClick={() => setStatus(st.id)}>
              {st.label}{s && st.id !== "all" ? <span className="chip__n">{st.id === "overdue" ? s.overdue : s[st.id]}</span> : null}
            </button>
          ))}
        </div>
        <input className="input search payments-search" type="search" placeholder="Search customers" value={needle}
               aria-label="Filter invoices by customer" onChange={(e) => setNeedle(e.target.value)} />
      </div>

      <ErrorNotice error={error} onRetry={() => void reload()} />
      {loading && !data ? <SkelPage label="Checking payments"><SkelKpis className="kpis--row" /><SkelTable rows={5} cols={8} /></SkelPage> : data && s && (
        <>
          <section className="kpis kpis--row" aria-label={`Payments ${monthLabel(month)}`}>
            <Kpi label={monthLabel(month)} value={`${fmtInt(s.paid)} of ${fmtInt(s.invoices)} paid`} />
            <Kpi label="Outstanding" value={fmtSek(s.outstandingSek)} tone={s.outstandingSek > 0 ? "warn" : undefined} />
            <Kpi label="Overdue" value={fmtSek(s.overdueSek)} tone={s.overdue > 0 ? "bad" : "good"} />
            <Kpi label="Fees and interest" value={fmtSek(s.lateFeesSek + s.interestSek)} />
          </section>
          {rows.length === 0 ? (
            <Notice kind="info">
              {data.invoices.length === 0
                ? `No invoices for ${monthLabel(month).toLowerCase()}${status !== "all" ? ` with status ${status}` : ""}.${s.invoices === 0 ? " They are created on the 1st." : ""}`
                : "No invoice matches that customer."}
            </Notice>
          ) : (
            <ScrollEdges>
            <div className="table-wrap">
              <table className="table finance-table payments-table">
                <thead>
                  <tr><th>Customer</th><th>Invoice</th><th>Status</th><th className="num" data-col="exvat">Ex VAT</th><th className="num">Total</th><th>Due</th><th>Paid</th><th>Late</th><th className="num">Fees</th></tr>
                </thead>
                <tbody>{rows.map((r) => <Row key={r.invoiceId} r={r} month={range} onChanged={reload} />)}</tbody>
              </table>
            </div>
            </ScrollEdges>
          )}
        </>
      )}
    </>
  );
}

/** Preview (dry run) of what the next run would invoice, then the real run. */
function InvoicingModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const preview = useLoad(() => api.financeInvoicing(true));
  const run = useAction();
  const [result, setResult] = useState<InvoicingRun | null>(null);
  const shown = result ?? preview.data;
  return (
    <Modal title={result ? "Invoicing done" : "Run invoicing: preview"} onClose={onClose} wide>
      <div className="stack">
        {preview.loading && !preview.data ? <SkelRows n={4} cols={4} /> : shown && (
          <>
            {shown.invoices.length === 0 && shown.errors.length === 0 ? (
              <Notice kind="info">{result ? "Nothing was invoiced." : shown.notSetUp?.length ? "Nothing to invoice yet." : "Nothing to invoice: every month is already invoiced."}</Notice>
            ) : (
              <div className="table-wrap table-wrap--inner">
                <table className="table">
                  <thead><tr><th>Customer</th><th>Period</th><th>Fee</th><th>Total ex VAT</th>{result && <th>Result</th>}</tr></thead>
                  <tbody>
                    {shown.invoices.map((i) => (
                      <tr key={`${i.tenantId}-${i.periodEnd}`}>
                        <td className="strong cell-title">{i.name}</td>
                        <td className="small" data-label="Period">{i.periodStart && i.periodEnd ? periodText(i.periodStart, i.periodEnd) : i.period}{i.activeDays < i.days ? ` (${i.activeDays} of ${i.days} days)` : ""}</td>
                        <td className="num" data-label="Fee">{fmtSek(i.feeSek, { decimals: true })}</td>
                        <td className="num" data-label="Total ex VAT">{fmtSek(i.totalSek, { decimals: true })}</td>
                        {result && <td className="small" data-label="Result">{i.number ?? i.invoiceId}, {i.delivery}</td>}
                      </tr>
                    ))}
                    {shown.errors.map((e) => (
                      <tr key={e.tenantId}><td className="strong">{e.name}</td><td colSpan={result ? 4 : 3} className="bad"><Reason text={e.error} fallback="Not invoiced. This is Booqy's fault, try again." /></td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="small muted">
              {shown.invoices.length} invoice{shown.invoices.length === 1 ? "" : "s"}, {fmtSek(shown.totalSek, { decimals: true })} ex VAT
              {shown.skipped?.length ? `; ${shown.skipped.length} period${shown.skipped.length === 1 ? "" : "s"} with nothing to charge` : ""}
              {shown.migrated?.length ? `; ${shown.migrated.length} legacy subscription${shown.migrated.length === 1 ? "" : "s"} moved to monthly invoicing` : ""}
              {shown.notSetUp?.length ? `; waiting for setup: ${shown.notSetUp.map((c) => c.name).join(", ")}` : ""}.
            </p>
          </>
        )}
        <ErrorNotice error={preview.error ?? run.error} />
        <div className="row">
          {!result && (
            <SaveButton type="button" label="Create these invoices" busy={run.busy} busyLabel="Creating invoices…"
                        disabled={!preview.data || preview.data.invoices.length === 0}
                        onClick={async () => { const r = await run.run(() => api.financeInvoicing(false)); if (r) setResult(r); }} />
          )}
          <button className="btn btn--ghost" onClick={result ? onDone : onClose}>{result ? "Close" : "Cancel"}</button>
        </div>
      </div>
    </Modal>
  );
}

function Row({ r, month, onChanged }: { r: PaymentRow; month: { from: string; to: string }; onChanged: () => void }) {
  const remind = useAction();
  const openRow = useRowOpen();
  const overdue = isOverdue(r);
  const fees = (Number(r.lateFeeSek) || 0) + (Number(r.interestSek) || 0);
  // the month is in the picker: only a part of it (a first month, a closing invoice) is said
  const period = r.periodStart && r.periodEnd && (r.periodStart.slice(0, 10) !== month.from || r.periodEnd.slice(0, 10) !== month.to)
    ? periodText(r.periodStart, r.periodEnd) : null;
  const late = [r.daysLate > 0 ? `${r.daysLate} ${r.daysLate === 1 ? "day" : "days"}` : "", r.remindersSent > 0 ? `${r.remindersSent} sent` : ""].filter(Boolean).join(", ");
  return (
    <tr className={overdue ? "row-link overdue" : "row-link"} onClick={(e) => openRow(e, `/tenants/${r.tenantId}?tab=billing`)}>
      <td className="cell-title">
        <Link to={`/tenants/${r.tenantId}?tab=billing`} className="strong row-link__name">{r.name}</Link>
        <div className="muted small mono"><span className="finance-org">{r.orgNumber ?? r.slug}</span>{r.tenantStatus !== "active" ? <> · <Status value={r.tenantStatus} /></> : null}</div>
      </td>
      <td className="mono small cell-stack" data-label="Invoice">
        {r.hostedInvoiceUrl ? <a href={r.hostedInvoiceUrl} target="_blank" rel="noreferrer">{r.number ?? r.invoiceId}</a> : r.number ?? r.invoiceId}
        {period && <div className="muted">{period}</div>}
      </td>
      <td className="cell-badge">
        {/* beside the status: in view on a tablet too, where the last columns scroll */}
        <div className="payments-status">
          <span className={`status status--invoice-${invoiceStatus(r)}`}>{INVOICE_STATUS_TEXT[invoiceStatus(r)] ?? r.status}</span>
          {overdue && r.status === "open" && r.collectionMethod !== "charge_automatically" && (
            <SaveButton kind="plain" small type="button" label="Send reminder" busy={remind.busy} busyLabel="Sending…" done={remind.done} doneLabel="Sent"
                        onClick={async () => { if (await remind.run(() => api.remindInvoice(r.tenantId, r.invoiceId))) onChanged(); }} />
          )}
        </div>
        <ErrorNotice error={remind.error} />
      </td>
      <td className="num" data-label="Ex VAT" data-col="exvat">{fmtSek(r.subtotalSek)}</td>
      <td className="num" data-label="Total">
        {fmtSek(r.totalSek)}
        <div className="small muted payments-exvat">{fmtSek(r.subtotalSek)} ex VAT</div>
      </td>
      <td className="small cell-fact" data-label="Due">{fmtDay(r.dueDate)}</td>
      <td className="small cell-fact" data-label="Paid">{r.paidAt ? `${fmtDay(r.paidAt)}${r.paidOutOfBand ? " (bankgiro)" : ""}` : "-"}</td>
      <td className={`small cell-fact${overdue ? " bad" : ""}`} data-label="Late">
        <span className="payments-late">{late || "-"}</span>
        {r.lastReminderAt && <div className="muted">last {fmtDay(r.lastReminderAt)}</div>}
      </td>
      <td className="num" data-label="Fees">{fees > 0 ? fmtSek(fees, { decimals: true }) : "-"}</td>
    </tr>
  );
}

/** A key figure: only its label and number. */
function Kpi({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" | "warn" }) {
  return (
    <div className={`kpi${tone ? ` kpi--${tone}` : ""}`} data-help={`kpi:${helpSlug(label)}`}>
      <span className="kpi__label">{label}</span>
      <strong className="kpi__value">{value}</strong>
    </div>
  );
}
