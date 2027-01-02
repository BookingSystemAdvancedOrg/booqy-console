import { useRef, useState } from "react";
import { api } from "../api";
import { type BankMonth, type DriveStatus, monthLabel } from "../costReport";
import { fmtDay } from "../finance";
import { fmtKr } from "./CostFigures";
import { SkelLines } from "./Skeleton";
import { DropHint, useFileDrop } from "./useFileDrop";
import { Card, ErrorNotice, Notice, useAction, useLoad } from "./ui";

const MAX_BYTES = 3_000_000;
const NOT_PDF = "Pick the account statement as a PDF from SEB Business Arena (at most 3 MB).";

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw = "";
  // In pieces: a whole file as arguments overflows the call stack.
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(raw);
}

/**
 * The charges on the company's bank account: drop SEB's statement, and every
 * charge is listed next to its invoice, here and as a PDF in Google Drive.
 */
export function BankCard() {
  const status = useLoad(() => api.costDrive());
  const upload = useAction();
  const input = useRef<HTMLInputElement>(null);
  const [sent, setSent] = useState<DriveStatus | null>(null);
  const s = sent ?? status.data;
  const open = s?.state === "connected";

  const send = async (file: File | null) => {
    if (!file) return;
    const next = await upload.run(async () => {
      if (!/\.pdf$/i.test(file.name) || file.size > MAX_BYTES) throw new Error(NOT_PDF);
      return api.costBankUpload(await toBase64(file));
    });
    if (input.current) input.current.value = "";          // the same file can be picked again
    if (next) setSent(next);
  };
  const drop = useFileDrop({ accept: "application/pdf", onFile: (f) => void send(f), disabled: !open || upload.busy });
  const months = s?.bank ?? [];

  return (
    <Card title="Bank charges"
          info="In SEB Business Arena open the company account, pick the whole month and download the statement (Kontoutdrag) as a PDF. Drop it here: every charge is checked against the bank's balances, matched to its AWS invoice and saved as a PDF in Google Drive. If the balances don't add up, nothing is saved.">
      <div className="bank">
        {!s && !status.error && <div role="status" aria-label="Loading the bank charges"><SkelLines n={2} /></div>}
        {!s && <ErrorNotice error={status.error} onRetry={() => void status.reload()} />}
        {s && !open && <p>Connect Google Drive first.</p>}
        {open && (
          <div className="bank__drop" {...drop.zoneProps}>
            <DropHint over={drop.over} label="Drop the statement here" />
            <input ref={input} id="bank-file" className="sr-only" type="file" accept="application/pdf" disabled={upload.busy}
                   onChange={(e) => void send(e.target.files?.[0] ?? null)} />
            <label htmlFor="bank-file" className="btn btn--primary" aria-busy={upload.busy || undefined}>
              {upload.busy ? "Reading…" : "Pick SEB statement"}
            </label>
          </div>
        )}
        <ErrorNotice error={upload.error} />
        {sent && !upload.error && <Notice kind="ok">{sent.demo ? "Read. Demo: nothing was sent to Google Drive." : "Saved in Google Drive."}</Notice>}
        {months.map((m, i) => <Month key={m.month} month={m} open={i === 0} />)}
      </div>
    </Card>
  );
}

function Month({ month: m, open }: { month: BankMonth; open: boolean }) {
  return (
    <details className="bank__month" open={open}>
      <summary>
        <span className="bank__name">{monthLabel(m.month)}</span>
        {m.missing > 0 && <span className="tag">{m.missing} without invoice</span>}
        <span className="bank__total">{fmtKr(Number(m.total))}</span>
      </summary>
      {!m.complete && <p className="bank__part">Only {fmtDay(m.from)} to {fmtDay(m.to)}. Drop the statement again when the month is over.</p>}
      {m.charges.length === 0 ? <p>No charges.</p> : (
        <ul className="costs-invoices">
          {m.charges.map((c, i) => (
            <li key={i}>
              <span className="costs-invoices__who">
                <span className="costs-invoices__number">{c.text}</span>
                <span className="costs-invoices__issuer">{fmtDay(c.date)}, {c.invoice ? `invoice ${c.invoice}` : <strong>no invoice</strong>}</span>
              </span>
              <span className="costs-invoices__sum"><span className="costs-invoices__sek">{fmtKr(Number(c.amount))}</span></span>
            </li>
          ))}
        </ul>
      )}
      {m.notCharged.map((n) => (
        <p key={n.number} className="bank__part">AWS invoice {n.number} ({fmtKr(Number(n.total))}) isn't on the account.</p>
      ))}
      {m.url && /^https:\/\//.test(m.url) && <a className="btn btn--ghost" href={m.url} target="_blank" rel="noreferrer">Open {monthLabel(m.month)}</a>}
    </details>
  );
}
