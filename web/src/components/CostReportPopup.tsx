import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, api } from "../api";
import { type CostReport, bookedElsewhere, invoiced, nothingToBook, monthLabel, saveFile, stockholmDay } from "../costReport";
import { quietly } from "../live";
import { CostAmount, CostPill } from "./CostFigures";
import { SaveButton, confirmLeave } from "./save";
import { ErrorNotice, Modal, useAction } from "./ui";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/** How often a tab that stays open looks at the calendar (no request unless the date changed). */
export const DAY_CHECK_MS = 60_000;

/**
 * From the 1st: last month's AWS cost report, first thing after sign-in, until
 * this operator downloads it, presses OK or closes it. Asked on every load and
 * when the date has changed in a long-open tab. A failing request says nothing.
 */
export function CostReportPopup() {
  const [report, setReport] = useState<CostReport | null>(null);
  const asked = useRef<string | null>(null);

  const check = useCallback(() => {
    asked.current = stockholmDay();
    void Promise.resolve()
      .then(() => quietly(() => api.costReport()))
      .then((r) => { if (r?.popup === true && r.usd) setReport((open) => open ?? r); })
      .catch(() => { asked.current = null; });   // silent: asked again when the tab comes back
  }, []);

  useEffect(() => {
    check();
    const visible = () => document.visibilityState !== "hidden";
    const back = () => { if (visible() && asked.current !== stockholmDay()) check(); };
    const tick = window.setInterval(() => { if (asked.current !== null) back(); }, DAY_CHECK_MS);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [check]);

  if (!report) return null;
  return <Popup key={`${report.month}-${report.state}`} report={report} onDone={() => setReport(null)} />;
}

/**
 * Focus for the pop-up, the pattern of AvatarLightbox and WorkspaceSheet: it
 * moves to the main button on opening, Tab stays inside the panel and focus
 * goes back where it was afterwards. Tab is moved by hand (Safari).
 */
function useHeldFocus(busy: boolean) {
  const body = useRef<HTMLDivElement>(null);
  const toMain = useCallback(() => {
    const panel = body.current?.closest<HTMLElement>(".modal__panel");
    (panel?.querySelector<HTMLElement>(".btn--primary:not([disabled])") ?? panel?.querySelector<HTMLElement>(FOCUSABLE))?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    toMain();
    const onKey = (e: KeyboardEvent) => {
      const panel = body.current?.closest<HTMLElement>(".modal__panel");
      if (e.key !== "Tab" || !panel) return;
      const other = document.activeElement?.closest('[role="dialog"]');
      if (other && !other.contains(panel)) return;   // a dialog opened on top keeps its own keys
      const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) return;
      e.preventDefault();
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = at < 0 ? (e.shiftKey ? items.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [toMain]);

  // A button switched off while busy drops the focus: it waits on the content
  // (not on another button, where Enter would act), then returns to the main one.
  useEffect(() => {
    const now = document.activeElement;
    const lost = !now || now === document.body;
    if (busy) { if (lost || now.matches(":disabled")) body.current?.focus({ preventScroll: true }); }
    else if (lost || now === body.current) toMain();
  }, [busy, toMain]);

  return body;
}

function Popup({ report, onDone }: { report: CostReport; onDone: () => void }) {
  const navigate = useNavigate();
  const download = useAction();
  const acked = useRef(false);
  const label = monthLabel(report.month);
  const waiting = report.state === "waiting";
  const nothing = nothingToBook(report);
  const elsewhere = !nothing && bookedElsewhere(report);
  const pdfOnly = nothing || elsewhere;
  // No exchange rate: the Visma file needs the invoice amount, typed on the page.
  // Also when the rate went away after this pop-up was fetched (retrying cannot help).
  const needsAmount = !nothing && (report.sek === null || (download.error instanceof ApiError && download.error.code === "no_rate"));

  /** Seen by this operator. If saving that fails, it simply comes back next time. */
  const dismiss = useCallback(() => {
    if (!acked.current) {
      acked.current = true;
      void Promise.resolve().then(() => api.costReportSeen(report.month, report.state, report.source ?? "estimate")).catch(() => {});
    }
    onDone();
  }, [report.month, report.state, report.source, onDone]);

  // Both files are fetched before either is saved, so a retry never leaves doubles.
  const get = async () => {
    const ok = await download.run(async () => {
      const files = await Promise.all((pdfOnly ? (["pdf"] as const) : (["sie", "pdf"] as const))
        .map((format) => api.costReportFile(report.month, format)));
      files.forEach((file, i) => { if (i === 0) saveFile(file); else window.setTimeout(() => saveFile(file), 400 * i); });
      return true;
    });
    if (ok) dismiss();
  };

  const body = useHeldFocus(download.busy);

  const open = () => {
    if (!confirmLeave()) return;
    dismiss();
    navigate(`/costs?month=${report.month}`);
  };

  return (
    <Modal title={`AWS costs, ${label}`} onClose={dismiss}>
      <div className="cost-popup" ref={body} tabIndex={-1}>
        {waiting ? (
          <>
            <p className="cost-popup__wait">The report for {label} is being prepared.</p>
            <button type="button" className="btn btn--primary costs-big" onClick={dismiss}>OK</button>
          </>
        ) : (
          <>
            <div className="cost-popup__head">
              <span className="kpi__label">{invoiced(report) ? "To pay" : "Estimate, this account"}</span>
              <CostPill state={report.state} />
            </div>
            <CostAmount report={report} />
            {nothing && <p className="costs-nothing">Nothing to book this month</p>}
            {elsewhere && <p className="costs-nothing">Booked from {report.bookedIn}</p>}
            {needsAmount ? (
              <>
                <p className="costs-nothing">Type the invoice amount in the report</p>
                <button type="button" className="btn btn--primary costs-big" onClick={open}>Open report</button>
                <button type="button" className="btn btn--ghost costs-big-second" onClick={dismiss}>OK</button>
              </>
            ) : (
              <>
                <ErrorNotice error={download.error} />
                <SaveButton type="button" kind="primary" busy={download.busy} busyLabel="Preparing…"
                            label={download.error ? "Retry" : pdfOnly ? "Download PDF" : "Download for Visma"}
                            onClick={() => void get()} />
                <div className="cost-popup__row">
                  <button type="button" className="btn btn--ghost" onClick={open}>Open report</button>
                  <button type="button" className="btn btn--ghost" onClick={dismiss}>OK</button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
