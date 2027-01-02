import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api";
import { type BankLink, type BankMonth, type BankOverview, type DriveStatus, browser, monthLabel } from "../costReport";
import { isDesktopShell } from "../desktopDownloads";
import { fmtDay } from "../finance";
import { fmtKr } from "./CostFigures";
import { Icon } from "./ds";
import type { GoogleReturn } from "./DriveCard";
import { SaveButton } from "./save";
import { SkelLines } from "./Skeleton";
import { DropHint, useFileDrop } from "./useFileDrop";
import { Card, ErrorNotice, Modal, Notice, fmtDate, useAction, useLoad } from "./ui";

const MAX_BYTES = 3_000_000;
const NOT_PDF = "Pick the account statement as a PDF from SEB Business Arena (at most 3 MB).";

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw = "";
  // In pieces: a whole file as arguments overflows the call stack.
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(raw);
}

const DENIED = "SEB didn't approve. Press Connect SEB and approve with BankID.";

// A code works once: one exchange per code, however often the page asks.
const exchanges = new Map<string, Promise<DriveStatus>>();
function exchange(back: { code: string; state: string }) {
  let p = exchanges.get(back.code);
  if (!p) {
    p = api.costBankCallback({ code: back.code, state: back.state });
    exchanges.set(back.code, p);
  }
  return p;
}

/**
 * The charges on the company's bank account: fetched from SEB once connected,
 * or read from SEB's statement, and listed next to their invoices, here and as
 * a PDF a month in Google Drive.
 */
export function BankCard({ back }: { back: GoogleReturn | null }) {
  const [backError, setBackError] = useState<unknown>(() => (back && "denied" in back ? new Error(DENIED) : null));
  const status = useLoad(async () => {
    if (back && "code" in back) await exchange(back).then(() => setBackError(null), setBackError);
    return api.costDrive();
  });
  const upload = useAction();
  const input = useRef<HTMLInputElement>(null);
  const [sent, setSent] = useState<DriveStatus | null>(null);
  const s = status.data;
  const open = s?.state === "connected";
  const linked = !!s?.link && s.link.state !== "not_configured" && s.link.state !== "demo";

  const send = async (file: File | null) => {
    if (!file) return;
    const next = await upload.run(async () => {
      if (!/\.pdf$/i.test(file.name) || file.size > MAX_BYTES) throw new Error(NOT_PDF);
      return api.costBankUpload(await toBase64(file));
    });
    if (input.current) input.current.value = "";          // the same file can be picked again
    if (next) { setSent(next); status.setData(next); }
  };
  const drop = useFileDrop({ accept: "application/pdf", onFile: (f) => void send(f), disabled: !open || upload.busy });
  const months = s?.bank ?? [];

  return (
    <Card title="Bank charges"
          info="Connect SEB and approve with BankID: booked charges on the company account then come in by themselves (Booqy can only read). Reserved ones wait until they are booked. You can also drop SEB's statement (Kontoutdrag, PDF): a whole month's statement always wins. Each charge is matched to its AWS invoice and saved as a PDF a month in Google Drive. Recurring means charged in at least 2 of the last 3 whole months."
          actions={s?.link?.state === "demo" ? <span className="tag">Demo</span> : undefined}>
      <div className="bank">
        <ErrorNotice error={backError} />
        {!s && !status.error && (
          <div role="status" aria-label={back && "code" in back ? "Connecting SEB" : "Loading the bank charges"}><SkelLines n={2} /></div>
        )}
        {!s && <ErrorNotice error={status.error} onRetry={() => void status.reload()} />}
        {s?.link && <Link link={s.link} onStatus={status.setData} onStart={() => setBackError(null)} />}
        {s && !open && <p>Connect Google Drive first.</p>}
        {open && (
          <div className="bank__drop" {...drop.zoneProps}>
            <DropHint over={drop.over} label="Drop the statement here" />
            <input ref={input} id="bank-file" className="sr-only" type="file" accept="application/pdf" disabled={upload.busy}
                   onChange={(e) => void send(e.target.files?.[0] ?? null)} />
            <label htmlFor="bank-file" className={`btn${linked ? "" : " btn--primary"}`} aria-busy={upload.busy || undefined}>
              {upload.busy ? "Reading…" : "Pick SEB statement"}
            </label>
          </div>
        )}
        <ErrorNotice error={upload.error} />
        {sent && !upload.error && <Notice kind="ok">{sent.demo ? "Read. Demo: nothing was sent to Google Drive." : "Saved in Google Drive."}</Notice>}
        {s?.overview && s.overview.months.length > 0 && <Overview overview={s.overview} months={months} />}
        {months.map((m, i) => <Month key={m.month} month={m} open={i === 0} />)}
      </div>
    </Card>
  );
}

/** The connection to SEB: connect, fetch, renew and disconnect. */
function Link({ link, onStatus, onStart }: { link: BankLink; onStatus: (s: DriveStatus) => void; onStart: () => void }) {
  const connect = useAction();
  const fetching = useAction();
  const disconnect = useAction();
  const [confirm, setConfirm] = useState(false);
  const [away, setAway] = useState(false);
  const asked = useRef(false);

  const get = async (body?: { auto?: true; account?: number }) => {
    const next = await fetching.run(() => api.costBankFetch(body));
    if (next) onStatus(next);
  };
  // Opening the page fetches when it is due (the API holds it to every six hours).
  useEffect(() => {
    if (!link.due || asked.current) return;
    asked.current = true;
    void get({ auto: true });
  }, [link.due]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = () => connect.run(async () => {
    onStart();
    const { url } = await api.costBankConnect();
    if (!/^https:\/\//.test(url)) throw new ApiError(200, "bad_response", "Booqy sent an answer we can't read.");
    browser.go(url);
    setAway(true);
  });
  const remove = async () => {
    const next = await disconnect.run(() => api.costBankDisconnect());
    setConfirm(false);
    if (next) onStatus(next);
  };
  const connectButton = (label: string, kind: "primary" | "ghost") => (
    <SaveButton type="button" kind={kind} label={label} busy={connect.busy} busyLabel="Opening SEB…" onClick={() => void start()} />
  );
  const off = <button type="button" className="link bank__off" onClick={() => setConfirm(true)}>Disconnect</button>;
  const failed = link.error ? new ApiError(502, link.error.code, link.error.message) : null;

  return (
    <div className="bank__link">
      <ErrorNotice error={fetching.error ?? connect.error ?? disconnect.error ?? failed} />
      {link.state === "demo" && <p>Only prod connects to SEB.</p>}
      {link.state === "not_configured" && <p>SEB isn't set up. The account owner adds <code>bank_app_id</code> and <code>bank_private_key</code> in AWS Secrets Manager.</p>}
      {link.state === "disconnected" && <div className="bank__actions">{connectButton("Connect SEB", "primary")}</div>}
      {link.state === "ended" && (
        <>
          <Notice kind="warn">The consent at SEB ended{link.until ? ` ${fmtDay(link.until)}` : ""}. Nothing new comes in.</Notice>
          <div className="bank__actions">{connectButton("Connect SEB again", "primary")}{off}</div>
        </>
      )}
      {link.state === "pick" && (
        <>
          <p>Which is the company account?</p>
          <div className="bank__actions">
            {link.accounts?.map((a) => (
              <button key={a.id} type="button" className="btn" disabled={fetching.busy} onClick={() => void get({ account: a.id })}>
                Account ending {a.last4}
              </button>
            ))}
            {off}
          </div>
        </>
      )}
      {link.state === "connected" && (
        <>
          {link.soon && link.until && <Notice kind="warn">The consent at SEB ends {fmtDay(link.until)}. Press Renew and approve with BankID.</Notice>}
          <dl className="drive__last">
            <div><dt>SEB account</dt><dd>{link.account ? `ending ${link.account}` : "Connected"}</dd></div>
            <div><dt>Fetched</dt><dd>{link.fetched ? fmtDate(link.fetched) : "Not yet"}</dd></div>
            {link.until && <div><dt>Consent until</dt><dd>{fmtDay(link.until)}</dd></div>}
          </dl>
          <div className="bank__actions">
            <SaveButton type="button" kind="plain" label="Fetch now" busy={fetching.busy} busyLabel="Fetching…"
                        onClick={() => void get()} />
            {link.soon && connectButton("Renew", "primary")}
            {off}
          </div>
        </>
      )}
      {away && isDesktopShell() && <p role="status">Finish in your browser. This card updates by itself.</p>}
      {confirm && (
        <Modal title="Disconnect SEB?" onClose={() => setConfirm(false)}>
          <div className="stack">
            <p>The consent at SEB ends and nothing new comes in. The charges already here stay.</p>
            <div className="row">
              <SaveButton type="button" kind="danger" label="Disconnect" busy={disconnect.busy} busyLabel="Disconnecting…" onClick={() => void remove()} />
              <button type="button" className="btn btn--ghost" autoFocus onClick={() => setConfirm(false)}>Cancel</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** A total a month with the change from the month before, and what comes back. */
function Overview({ overview, months }: { overview: BankOverview; months: BankMonth[] }) {
  const change = (value: string) => {
    const n = Number(value);
    return n === 0 ? "same as before" : `${n > 0 ? "up" : "down"} ${fmtKr(Math.abs(n))}`;
  };
  return (
    <section className="bank__over" aria-label="Overview">
      <h3>Per month</h3>
      <ul>
        {overview.months.map((m) => (
          <li key={m.month}>
            <span>{monthLabel(m.month)}</span>
            <span className="bank__change">
              {m.change !== null ? change(m.change) : months.find((x) => x.month === m.month)?.complete === false ? "so far" : ""}
            </span>
            <span className="bank__total">{fmtKr(Number(m.total))}</span>
          </li>
        ))}
      </ul>
      {overview.recurring.length > 0 && (
        <>
          <h3>Recurring, usual amount a month</h3>
          <ul>
            {overview.recurring.map((r) => (
              <li key={r.name}><span>{r.name}</span><span className="bank__total">{fmtKr(Number(r.amount))}</span></li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Month({ month: m, open }: { month: BankMonth; open: boolean }) {
  return (
    <details className="bank__month" open={open}>
      <summary>
        <span className="bank__name">{monthLabel(m.month)}</span>
        {m.missing > 0 && <span className="tag">{m.missing} without invoice</span>}
        <span className="bank__total">{fmtKr(Number(m.total))}</span>
        <Icon name="chevron-down" size={18} className="ds-acc-chevron" />
      </summary>
      {!m.complete && (
        <p className="bank__part">
          Only {fmtDay(m.from)} to {fmtDay(m.to)}. {m.source === "bank" ? "The rest is fetched from SEB." : "Drop the statement again when the month is over."}
        </p>
      )}
      {m.charges.length === 0 ? <p>No charges.</p> : (
        <ul className="costs-invoices">
          {m.charges.map((c, i) => (
            <li key={i}>
              <span className="costs-invoices__who">
                <span className="costs-invoices__number">{c.text}</span>
                <span className="costs-invoices__issuer">{fmtDay(c.date)}, {c.invoice && c.invoiceUrl ? <a className="link" href={c.invoiceUrl} target="_blank" rel="noreferrer">invoice {c.invoice}</a>
                  : c.invoice ? `invoice ${c.invoice}` : <strong>no invoice</strong>}</span>
              </span>
              <span className="costs-invoices__sum"><span className="costs-invoices__sek">{fmtKr(Number(c.amount))}</span></span>
            </li>
          ))}
        </ul>
      )}
      {m.notCharged.map((n) => (
        <p key={n.number} className="bank__part">AWS invoice {n.number} ({fmtKr(Number(n.total))}) isn't on the account.</p>
      ))}
      {m.url && /^https:\/\//.test(m.url) && <a className="btn" href={m.url} target="_blank" rel="noreferrer">Open {monthLabel(m.month)}</a>}
    </details>
  );
}
