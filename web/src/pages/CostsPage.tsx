import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, api } from "../api";
import { type CostFileFormat, type CostReport, bookedElsewhere, invoiced, isMonth, issuerShort, monthLabel, nothingToBook, parseSek, saveFile, sekFigures } from "../costReport";
import { fmtDay, fmtRate, fmtUsd } from "../finance";
import { BankCard } from "../components/BankCard";
import { CostAmount, CostPill, fmtKr } from "../components/CostFigures";
import { Disclosure } from "../components/ds";
import { DriveCard, GOOGLE_PARAMS, googleReturn } from "../components/DriveCard";
import { InfoTip } from "../components/InfoTip";
import { CountUp } from "../components/motion";
import { SaveButton } from "../components/save";
import { Select } from "../components/Select";
import { SkelCard } from "../components/Skeleton";
import { Card, ErrorNotice, Notice, useAction, useLoad } from "../components/ui";

/** Last month's AWS bill and the files for the bookkeeping (Visma). */
export default function CostsPage() {
  const [params, setParams] = useSearchParams();
  const asked = params.get("month");
  const month = isMonth(asked) ? asked : undefined;
  // Back from Google (?code&state): kept for the Drive card, taken out of the address at once.
  const [back] = useState(() => googleReturn(params));
  useEffect(() => {
    if (!GOOGLE_PARAMS.some((k) => params.has(k))) return;
    const next = new URLSearchParams(params);
    for (const k of GOOGLE_PARAMS) next.delete(k);
    setParams(next, { replace: true });
  }, [params, setParams]);

  // Back from SEB (/costs/bank, main.tsx): the same for the bank card.
  const location = useLocation();
  const navigate = useNavigate();
  const fromBank = (location.state as { bank?: string } | null)?.bank;
  const [bankBack] = useState(() => (fromBank ? googleReturn(new URLSearchParams(fromBank)) : null));
  useEffect(() => {
    if (fromBank) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [fromBank, location.pathname, location.search, navigate]);

  const { data, error, reload } = useLoad(() => api.costReport(month), [month]);
  // The month list stays while another month loads.
  const months = useRef<string[]>([]);
  if (data) months.current = data.months;
  const shown = month ?? data?.month ?? "";
  const choices = shown && !months.current.includes(shown) ? [shown, ...months.current] : months.current;

  return (
    <div className="costs">
      <div className="page-head">
        <h1>AWS costs</h1>
        <Select className="costs-month" aria-label="Month" value={shown} placeholder="Month" disabled={choices.length === 0}
                options={choices.map((m) => ({ value: m, label: monthLabel(m) }))}
                onChange={(m) => setParams({ month: m }, { replace: true })} />
      </div>

      <div className="costs-grid">
        <div className="costs-col">
          {!data && !error && <div role="status" aria-label="Loading the cost report"><SkelCard lines={6} /></div>}
          {!data && <ErrorNotice error={error} onRetry={() => void reload()} />}
          {data && <Report key={data.month} report={data} reload={() => void reload()} />}
          <BankCard back={bankBack} />
        </div>
        <div className="costs-col">
          <Card title="How to book it">
            <ol className="costs-steps">
              <li>Download</li>
              <li>In Visma import the file (SIE)</li>
              <li>Attach the PDF and the AWS invoice</li>
            </ol>
          </Card>
          {data && invoiced(data) && (data.invoices?.length ?? 0) > 0 && <Invoices report={data} />}
          {data && data.state !== "waiting" && data.services.length > 0 && (
            <Disclosure className="costs-services card" title="Services" meta={`${data.services.length}`}>
              <p className="costs-services__scope">
                <span>{data.environment} account, USD</span>
                <InfoTip label="About the services">Cost Explorer for this environment's AWS account only. The AWS invoices cover every account, so the services add up to less than the invoices.</InfoTip>
              </p>
              <ul>
                {data.services.map((s) => (
                  <li key={s.name}><span>{s.name}</span><span className="costs-services__usd">{fmtUsd(Number(s.usd))}</span></li>
                ))}
              </ul>
            </Disclosure>
          )}
          <DriveCard month={data && data.state !== "waiting" ? data.month : null} back={back} />
        </div>
      </div>
    </div>
  );
}

/** The month's AWS invoices: number, issuer and the exact kronor of each. */
function Invoices({ report }: { report: CostReport }) {
  const list = report.invoices ?? [];
  return (
    <Card title="Invoices" info="The AWS invoices for the month, every AWS account in the organization. Kronor exactly as on each invoice, at AWS's own rate.">
      <ul className="costs-invoices">
        {list.map((inv) => (
          <li key={inv.number}>
            <span className="costs-invoices__who">
              <span className="costs-invoices__number">{inv.number}{inv.type === "CREDIT_MEMO" ? " (credit)" : ""}</span>
              <span className="costs-invoices__issuer">{issuerShort(inv)}{inv.issuedDate ? `, ${fmtDay(inv.issuedDate)}` : ""}</span>
            </span>
            <span className="costs-invoices__sum">
              <span className="costs-invoices__sek">{inv.sek ? <CountUp value={Number(inv.sek.total)} format={fmtKr} /> : "-"}</span>
              <span className="costs-invoices__usd">{fmtUsd(Number(inv.usd.total))}{inv.sekEstimated ? ", converted" : ""}</span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const FORMATS: Record<CostFileFormat, string> = { sie: "Download for Visma", pdf: "Download PDF", csv: "Download CSV" };

function about(report: CostReport, typed: boolean): string {
  if (invoiced(report)) {
    const state = report.state === "preliminary" ? "Preliminary: AWS can still correct the invoices until the 4th." : "Ready.";
    const booked = report.bookedIn ? ` The same invoices are in ${report.bookedIn}: book them from there, once.` : "";
    return `${state} Kronor exactly as on the AWS invoices, every AWS account in the organization, at AWS's own rate.${booked}`;
  }
  const scope = report.state === "waiting" ? "" : " Estimate of this account only: the AWS invoice covers every account and replaces it when it arrives.";
  const state = report.state === "waiting"
    ? "Not every day of the month has arrived from AWS yet. The downloads open when it has."
    : report.state === "preliminary"
      ? "Preliminary: AWS can still change tax and late usage until the 4th. Download again after that."
      : "Ready: the figures for the whole month are in.";
  const sek = typed ? " Kronor: the amount you typed from the AWS invoice."
    : report.rate && report.sek ? ` Kronor are an estimate at ${fmtRate(Number(report.rate.usdSek))} (Riksbank, ${fmtDay(report.rate.date)}).`
      : report.state === "waiting" ? "" : " No exchange rate for this month: type the amount on the AWS invoice.";
  return `${state}${scope}${sek}`;
}

function Report({ report, reload }: { report: CostReport; reload: () => void }) {
  const [amount, setAmount] = useState("");
  const [showError, setShowError] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const action = useAction();
  const [busy, setBusy] = useState<CostFileFormat | null>(null);
  const [saved, setSaved] = useState<CostFileFormat | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const waiting = report.state === "waiting";
  const nothing = nothingToBook(report);
  const elsewhere = !nothing && bookedElsewhere(report);
  const exact = invoiced(report);
  // The invoices give the exact kronor: nothing to type.
  const editable = !waiting && !nothing && !exact;
  const parsed = parseSek(editable ? amount : "");
  // The API's own field answer, in our words (no rate stored: the typed amount is the way on).
  const noRate = action.error instanceof ApiError && action.error.code === "no_rate";
  const refused = action.fields.totalSek
    ? noRate ? "No exchange rate. Type the amount from the AWS invoice, then download again." : "Write the amount like this: 12345,67."
    : undefined;
  const fieldError = (showError ? parsed.error : undefined) ?? refused;

  const get = async (format: CostFileFormat) => {
    if (parsed.error) {
      setShowError(true);
      field.current?.focus();
      return;
    }
    setBusy(format);
    setSaved(null);
    setWarning(null);
    const file = await action.run(async () => {
      try {
        return await api.costReportFile(report.month, format, parsed.value);
      } catch (e) {
        if (e instanceof ApiError && e.code === "no_rate") field.current?.focus();
        if (e instanceof ApiError && (e.code === "report_not_ready" || e.code === "nothing_to_book")) reload();
        throw e;
      }
    });
    setBusy(null);
    if (!file) return;
    saveFile(file);
    setSaved(format);
    setWarning(file.warning ?? null);
  };

  const button = (format: "sie" | "pdf", kind: "primary" | "plain") => (
    <SaveButton type="button" kind={kind} label={FORMATS[format]} disabled={waiting || (busy !== null && busy !== format)}
                busy={busy === format} busyLabel="Preparing…" done={action.done && saved === format} doneLabel="Downloaded"
                onClick={() => void get(format)} />
  );
  const inSek = sekFigures(report, parsed.value);
  const small = (label: string, part: "costs" | "credits" | "vat") => {
    const usd = fmtUsd(Number(report.usd[part]));
    return (
      <div>
        <dt>{label}</dt>
        <dd>
          {waiting ? "-" : <span className="costs-parts__main">{inSek ? <CountUp value={inSek[part]} format={fmtKr} /> : usd}</span>}
          {!waiting && inSek && <span className="costs-parts__usd">{usd}</span>}
        </dd>
      </div>
    );
  };

  return (
    <Card title={exact || waiting || parsed.value ? "To pay" : "Estimate, this account"} info={about(report, !!parsed.value)} actions={<CostPill state={report.state} />}>
      <CostAmount report={report} invoiceSek={parsed.value} />
      <dl className="costs-parts">
        {small("Costs", "costs")}
        {small("Credits", "credits")}
        {small("VAT", "vat")}
      </dl>
      <div className="costs-actions">
        {nothing ? <p className="costs-nothing">Nothing to book this month</p>
          : elsewhere ? <p className="costs-nothing">Booked from {report.bookedIn}</p> : button("sie", "primary")}
        {button("pdf", "plain")}
        <button type="button" className="link costs-csv" disabled={waiting || busy !== null} onClick={() => void get("csv")}>
          {busy === "csv" ? "Preparing…" : FORMATS.csv}
        </button>
      </div>
      {/* No rate is said once, at the field that solves it. */}
      {!(noRate && refused && editable) && <ErrorNotice error={action.error} />}
      {warning && <Notice kind="warn">{warning}</Notice>}
      {editable && (
        <div className="costs-invoice">
          {/* Not a Field: the (i) is a button, and a wrapping label would hand it the input's name. */}
          <div className={`field${fieldError ? " field--error" : ""}`}>
            <span className="costs-invoice__head">
              <label className="field__label" htmlFor="costs-invoice">Amount on the AWS invoice (SEK)</label>
              <InfoTip label="About the invoice amount">Optional. Type the total in kronor printed on the AWS invoice and the files match the invoice exactly.</InfoTip>
            </span>
            <input id="costs-invoice" ref={field} className="input" inputMode="decimal" autoComplete="off" placeholder="Optional" value={amount}
                   aria-invalid={fieldError ? true : undefined} aria-describedby={fieldError ? "costs-invoice-error" : undefined}
                   onChange={(e) => { setAmount(e.target.value); setShowError(false); action.setError(null); }}
                   onBlur={() => setShowError(true)} />
            {fieldError && <span id="costs-invoice-error" className="field__msg" role="alert">{fieldError}</span>}
          </div>
        </div>
      )}
    </Card>
  );
}
