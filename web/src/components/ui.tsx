import { ReactNode, RefObject, cloneElement, isValidElement, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "../api";
import { Link } from "react-router-dom";
import { describeError, errorDetails, fieldTexts, plainReason, type ErrorInfo } from "../errors";
import { CheckMark, useFlash } from "./save";
import { InfoTip } from "./StepFlow";
import { useClosing, useOpener, useOriginFrom } from "./motion";
import { helpSlug } from "../features/help/helpId";
import { quietly, sameData, useLiveRefresh } from "../live";
import { trapTab } from "./focusTrap";

export function Field(props: {
  label: ReactNode;
  error?: string;
  hint?: string;
  /** An explanation: an (i) beside the label instead of a line under the field (minimal copy). */
  tip?: string;
  required?: boolean;
  children: ReactNode;
  wide?: boolean;
  /** Differs from the saved value: a light marker until saved or undone. */
  changed?: boolean;
  /** Under the field, e.g. a ChangedNote when the value changed elsewhere. */
  note?: ReactNode;
}) {
  const msgId = useId();
  const autoId = useId();
  // The (i) button sits inside the label, so a label without "for" would name the button:
  // with a tip, point the label at the control explicitly (its own id, or one made here).
  const controlId = props.tip && isValidElement<Record<string, unknown>>(props.children)
    ? ((props.children.props.id as string | undefined) ?? autoId) : undefined;
  // One control inside: point it at the error (or hint) so screen readers read it with the field.
  const described = props.error || props.hint || props.tip ? msgId : undefined;
  const control = isValidElement<Record<string, unknown>>(props.children)
    ? cloneElement(props.children, {
        "aria-invalid": props.error ? true : props.children.props["aria-invalid"],
        "aria-describedby": [props.children.props["aria-describedby"], described].filter(Boolean).join(" ") || undefined,
        ...(controlId ? { id: controlId } : {}),
      })
    : props.children;
  const cls = `field${props.wide ? " field--wide" : ""}${props.error ? " field--error" : ""}${props.changed ? " field--changed" : ""}`;
  const name = (
    <>
      {props.label}
      {props.required && <span className="field__req" aria-hidden> *</span>}
      {props.changed && <span className="sr-only"> (changed)</span>}
    </>
  );
  const after = (
    <>
      {props.error ? <span id={msgId} className="field__msg">{props.error}</span>
        : props.hint ? <span id={msgId} className="field__hint">{props.hint}</span>
        : props.tip && <span id={msgId} className="sr-only">{props.tip}</span>}
      {props.note}
    </>
  );
  // With a tip the (i) button must stay out of the label: a label names its first control
  // (and folds the button's name into its own), so the label holds only the name and points
  // at the control with "for".
  if (props.tip) {
    return (
      <div className={cls}>
        <span className="field__label">
          <label htmlFor={controlId}>{name}</label>
          <InfoTip label={`About ${typeof props.label === "string" ? props.label : "this field"}`}>{props.tip}</InfoTip>
        </span>
        {control}
        {after}
      </div>
    );
  }
  return (
    <label className={cls}>
      <span className="field__label">{name}</span>
      {control}
      {after}
    </label>
  );
}

/**
 * A calm line under a field: the value was changed elsewhere (another
 * operator, or the restaurant in its admin) while you were editing. Your
 * value stays in the field; "Use" takes the other one.
 */
export function ChangedNote({ value, onUse }: { value: string; onUse?: () => void }) {
  return (
    <span className="changed-note" role="status">
      <span>Changed elsewhere just now: <strong>{value || "empty"}</strong></span>
      {onUse && <button type="button" className="changed-note__use" onClick={(e) => { e.preventDefault(); onUse(); }}>Use</button>}
    </span>
  );
}

export const STATUS_TEXT: Record<string, string> = {
  provisioning: "Setting up",
  provisioning_failed: "Setup failed",
  active: "Active",
  suspended: "Suspended",
  offboarding: "Offboarding",
  offboarded: "Offboarded",
  purged: "Data deleted",
  pending_dns: "Waiting for DNS",
  pending_validation: "Issuing certificate",
  validation_timeout: "DNS never appeared",
  failed: "Failed",
  removing: "Removing",
  registering: "Registering",
  awaiting_verification: "Waiting for .se verification",
  registered: "Registered",
  creating_zone: "Creating DNS zone",
  awaiting_nameservers: "Waiting for name servers",
  attaching: "Issuing certificates",
  live: "Live",
  slug_only: "Slug address only",
  not_mounted: "Not mounted yet",
  unknown: "Unknown",
  timed_out: "Timed out",
  transferring: "Transferring",
  transferred: "Transferred",
  sending: "Sending",
  stalled: "Stopped",
  sent: "Sent",
  partly_sent: "Partly sent",
  creating: "Setting up",
  legacy: "Legacy",
  ready: "Ready",
  archived: "Archived",
  deploying: "Deploying",
  cancelled: "Cancelled",
  none: "None",
  // own domains
  awaiting_owner_approval: "Waiting for the owner's approval",
  transferred_in: "Moved to Booqy",
  transfer_rejected: "Move declined",
  transfer_expired: "Move expired",
  awaiting_records: "Waiting for DNS records",
  records_timeout: "Records never added",
  nameservers_timeout: "Name servers not switched",
  blocked_dnssec: "DNSSEC must be off",
  removed: "Removed",
  waiting_for_prod: "Waits for production",
  mounting: "Going on the dev site",
  awaiting_dev_record: "Waiting for the dev record",
  skipped: "Skipped",
};

export function Status({ value }: { value: string }) {
  return <span className={`status status--${value}`}>{STATUS_TEXT[value] ?? value}</span>;
}

export function Notice({ kind = "info", children }: { kind?: "info" | "error" | "ok" | "warn"; children: ReactNode }) {
  return <div className={`notice notice--${kind}`} role={kind === "error" ? "alert" : "status"}>{children}</div>;
}

/** The loading state: a strip of receipt printing out. */
export function Printing({ label = "Loading", inline = false }: { label?: string; inline?: boolean }) {
  return (
    <div className={`printing${inline ? " printing--inline" : ""}`} role="status" aria-live="polite" aria-label={label}>
      <span className="printing__label">{label}</span>
      <i /><i /><i /><i />
    </div>
  );
}

/** What to show for any thrown value: who acts (errors.ts), never "[object Object]",
 * a browser's "Failed to fetch" or a bare "try again". */
export function errorMessage(error: unknown): string {
  return describeError(error).text;
}

/**
 * An error with what to do next: a link to the place the operator fixes it,
 * or, for a Booqy fault, the details to copy (code, status, request id, page,
 * time) and Try again when the page can retry.
 */
export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const info = describeError(error);
  // Try again wherever the text says so: a Booqy fault, no connection, too many requests.
  const retry = onRetry && (info.actor === "booqy" || info.code === "network" || info.code === "timeout" || info.status === 429 || info.code === "too_many_requests" || info.code === "rate_limited");
  return (
    <Notice kind="error">
      <span>{info.text}</span>
      {(info.link || info.actor === "booqy" || retry) && (
        <span className="error-notice__actions">
          {info.link && <Link className="btn btn--ghost btn--small" to={info.link.to}>{info.link.label}</Link>}
          {retry && <button type="button" className="btn btn--ghost btn--small" onClick={onRetry}>Try again</button>}
          {info.actor === "booqy" && <CopyDetails info={info} />}
        </span>
      )}
    </Notice>
  );
}

function CopyDetails({ info }: { info: ErrorInfo }) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const details = errorDetails(info);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details);
      setCopied(true);
    } catch {
      setOpen(true); // no clipboard (http, permissions): show them to select by hand
    }
  };
  return (
    <>
      <button type="button" className="btn btn--ghost btn--small" onClick={() => void copy()}>{copied ? "Copied" : "Copy details"}</button>
      <button type="button" className="btn btn--ghost btn--small" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? "Hide details" : "Details"}</button>
      {open && <pre className="error-notice__details">{details}</pre>}
    </>
  );
}

/**
 * A reason a backend job stored (a domain's or a send's lastError): shown as it is when it reads
 * plainly, else `fallback` in plain words with the original behind Details, to copy for the logs.
 */
export function Reason({ text, fallback, className }: { text?: string | null; fallback: string; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  const plain = plainReason(text);
  if (plain) return <span className={className}>{plain}</span>;
  return (
    <span className={className}>
      {fallback}{" "}
      <button type="button" className="btn btn--ghost btn--small" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? "Hide details" : "Details"}</button>
      {open && <pre className="error-notice__details">{text}</pre>}
    </span>
  );
}

/** After a save refused field by field (by the form or the API): the first marked field gets
 * focus, so the operator fixes it and presses Save again. */
export function focusFirstError(within: ParentNode | null = document) {
  requestAnimationFrame(() => {
    within?.querySelector<HTMLElement>('.field--error input, .field--error select, .field--error textarea, .field--error [role="combobox"]')?.focus();
  });
}

/** `saved`: flash the card and stamp "Saved" in its head for a moment. */
/** A card. `info` puts the explanation behind an (i) next to the title instead of a line of text. */
export function Card(props: { title: string; info?: ReactNode; actions?: ReactNode; children: ReactNode; tone?: "danger"; saved?: boolean; savedLabel?: string }) {
  return (
    <section className={`card${props.tone ? ` card--${props.tone}` : ""}${props.saved ? " card--saved" : ""}`} data-help={`card:${helpSlug(props.title)}`}>
      <header className="card__head">
        {props.info ? (
          <span className="card__title"><h2>{props.title}</h2><InfoTip label={`About ${props.title}`}>{props.info}</InfoTip></span>
        ) : <h2>{props.title}</h2>}
        {(props.actions || props.saved) && (
          <div className="card__actions">
            {props.saved && <span className="saved-stamp" role="status"><CheckMark />{props.savedLabel ?? "Saved"}</span>}
            {props.actions}
          </div>
        )}
      </header>
      <div className="card__body">{props.children}</div>
    </section>
  );
}

/** A dialog. It grows from the control that opened it (`from`, else the
 * focused button at open) and eases out in half the time when closed from
 * inside: Esc, the backdrop or the close button (ux-motion #11, #18). Focus
 * moves into it (unless a field has autoFocus), Tab stays inside the top
 * dialog and focus returns to the opener afterwards. */
export function Modal(props: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; from?: Element | null }) {
  const opener = useOpener();
  const panel = useOriginFrom<HTMLDivElement>(props.from ?? opener);
  const [closing, close] = useClosing(props.onClose);
  useModalFocus(panel, opener);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);
  // Portalled to <body>: the glass panels use backdrop-filter, which would
  // otherwise trap position: fixed and leave the backdrop as a rectangle.
  return createPortal(
    <div className="modal" role="dialog" aria-modal aria-label={props.title} onMouseDown={close} data-closing={closing || undefined}>
      <div ref={panel} tabIndex={-1} className={`modal__panel${props.wide ? " modal__panel--wide" : ""}`} onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal__head">
          <h3>{props.title}</h3>
          <button className="btn btn--ghost" onClick={close} aria-label="Close">✕</button>
        </header>
        {props.children}
      </div>
    </div>,
    document.body,
  );
}

function useModalFocus(panel: RefObject<HTMLDivElement>, opener: Element | null) {
  // Read while rendering: an autoFocus field takes the focus before any effect runs.
  const [before] = useState(() => (document.activeElement === document.body ? null : document.activeElement));
  useEffect(() => {
    const box = panel.current;
    if (!box) return;
    if (!box.contains(document.activeElement)) box.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;                               // a control inside moved the focus itself
      const open = document.querySelectorAll(".modal");
      if (open[open.length - 1] !== box.parentElement) return;      // the dialog on top traps
      const other = document.activeElement?.closest('[role="dialog"]:not(.modal)');
      if (other && !other.contains(box)) return;                    // a calendar or picture opened from here
      trapTab(e, box);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (box.isConnected) return;                                  // still open (StrictMode runs effects twice)
      // Safari does not focus a clicked button, so the pressed control (opener) stands in.
      const back = [before, opener].find((el): el is HTMLElement => el instanceof HTMLElement && el.isConnected);
      back?.focus({ preventScroll: true });
    };
  }, [panel, before, opener]);
}

/** A dialog's buttons, written Cancel first and the action last: that order at the right from
 * 600 px, the action on top below it (styles.css, the same for a dialog's SaveBar). */
export function ModalActions({ children }: { children: ReactNode }) {
  return <div className="modal-actions">{children}</div>;
}

export interface Question { title: string; body: ReactNode; action: string; danger?: boolean }

/** A yes or no dialog: `await confirm(question)`; render `dialog` somewhere. */
export function useConfirm(): [(question: Question) => Promise<boolean>, ReactNode] {
  const [asked, setAsked] = useState<(Question & { resolve: (ok: boolean) => void }) | null>(null);
  const confirm = useCallback((question: Question) => new Promise<boolean>((resolve) => setAsked({ ...question, resolve })), []);
  const answer = (ok: boolean) => { asked?.resolve(ok); setAsked(null); };
  const dialog = asked && (
    <Modal title={asked.title} onClose={() => answer(false)}>
      <p>{asked.body}</p>
      <ModalActions>
        <button type="button" className="btn btn--ghost" autoFocus={asked.danger} onClick={() => answer(false)}>Cancel</button>
        <button type="button" className={`btn btn--${asked.danger ? "danger" : "primary"}`} autoFocus={!asked.danger} onClick={() => answer(true)}>{asked.action}</button>
      </ModalActions>
    </Modal>
  );
  return [confirm, dialog];
}

/**
 * Data with reload(); errors kept for display. Live (live.ts): refetched
 * quietly every 15 s while the tab is visible, on focus, when back online and
 * right after a save, so changes made elsewhere show up by themselves. A quiet
 * refetch never shows loading or the busy bar, keeps the same object when
 * nothing changed (no re-render, open forms keep what they hold) and keeps
 * what is on screen when it fails.
 *
 * Loads on mount and when `deps` change. `refreshKey` (the page's Refresh counter): when it moves after a
 * load failed, the load runs again and `retrying` is true meanwhile. A loaded tab is left to live refresh.
 */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = [], opts: { refreshKey?: number } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(async (): Promise<boolean> => {
    const id = ++latest.current;           // a slower, older response must not win
    try {
      const value = await load();
      if (id === latest.current) {
        setError(null);
        setData(value);
      }
      return true;
    } catch (e) {
      if (id === latest.current) setError(e);
      return false;
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, deps);
  useEffect(() => {
    setData(null);                         // never show the previous record's data
    setLoading(true);
    void reload();
  }, [reload]);
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    try { await reload(); } finally { setRetrying(false); }
  };
  const seenKey = useRef(opts.refreshKey);
  const failed = data === null && error !== null;
  useEffect(() => {
    if (opts.refreshKey === seenKey.current) return;
    seenKey.current = opts.refreshKey;
    if (!failed) return;
    void retry();
  }, [opts.refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });
  useLiveRefresh(async () => {
    const id = ++latest.current;
    const value = await quietly(() => loadRef.current());
    if (id !== latest.current) return true;
    setError(null);
    setData((prev) => (sameData(prev, value) ? prev : value));
    return true;
  }, { enabled: data !== null && !loading });
  return { data, error, loading, reload, setData, retrying, retry };
}

/** Wraps an action: busy flag, field errors, general error, and `done` for a moment after it worked. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [done, flash] = useFlash();
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    setFields({});
    try {
      const result = await fn();
      flash();
      return result;
    } catch (e) {
      setError(e);
      if (e instanceof ApiError) {
        setFields(fieldTexts(e.fields));
        if (Object.keys(e.fields ?? {}).length) focusFirstError();
      }
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [flash]);
  return { busy, error, fields, run, setError, done };
}

export function fmtDate(iso?: string) {
  if (!iso) return "-";
  // en-GB, the console's language: "1 Sept 2026, 12:00" (sv-SE gave "1 sep. 2026 12:00" next to English dates)
  return new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}

/** The day only, "1 Sept 2026": for tables in narrow cards. */
export function fmtDateOnly(iso?: string | null) {
  return iso ? new Date(iso).toLocaleDateString("en-GB", { dateStyle: "medium" }) : "-";
}

/** Drops empty strings so optional fields are omitted, not sent blank. */
export function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== "" && v !== undefined)) as Partial<T>;
}
