import { useState } from "react";
import { ApiError, api } from "../api";
import { browser, type DriveStatus, monthLabel } from "../costReport";
import { isDesktopShell } from "../desktopDownloads";
import { SaveButton } from "./save";
import { SkelLines } from "./Skeleton";
import { Card, ErrorNotice, Modal, fmtDate, useAction, useLoad } from "./ui";

/** What Google sent back to /costs: the code to hand over, or that access was not given. */
export type GoogleReturn = { code: string; state: string } | { denied: true };
export const GOOGLE_PARAMS = ["code", "state", "error", "scope", "authuser", "prompt", "hd", "iss"];

export function googleReturn(params: URLSearchParams): GoogleReturn | null {
  const code = params.get("code"), state = params.get("state");
  if (code && state) return { code, state };
  return params.get("error") && state ? { denied: true } : null;
}

// A code works once: one exchange per code, however often the page asks.
const exchanges = new Map<string, Promise<DriveStatus>>();
function exchange(back: { code: string; state: string }) {
  let p = exchanges.get(back.code);
  if (!p) {
    p = api.costDriveCallback({ code: back.code, state: back.state });
    exchanges.set(back.code, p);
  }
  return p;
}

const DENIED = "Google Drive was not connected. Press Connect Google Drive and allow access.";

/**
 * The report PDF goes to the company's Google Drive by itself every month;
 * this card connects it, shows the last upload and sends on demand.
 */
export function DriveCard({ month, back }: { month: string | null; back: GoogleReturn | null }) {
  const [backError, setBackError] = useState<unknown>(() => (back && "denied" in back ? new Error(DENIED) : null));
  const drive = useLoad(async () => {
    if (back && "code" in back) await exchange(back).then(() => setBackError(null), setBackError);
    return api.costDrive();
  });
  const connect = useAction();
  const send = useAction();
  const disconnect = useAction();
  const [confirm, setConfirm] = useState(false);
  const [away, setAway] = useState(false);

  const start = () => connect.run(async () => {
    setBackError(null);
    const { url } = await api.costDriveConnect();
    if (!/^https:\/\//.test(url)) throw new ApiError(200, "bad_response", "Booqy sent an answer we can't read.");
    browser.go(url);
    setAway(true);
  });
  const sendNow = async () => {
    if (!month) return;
    const next = await send.run(() => api.costDriveUpload(month));
    if (next) drive.setData(next);
    else void drive.reload();
  };
  const remove = async () => {
    const next = await disconnect.run(() => api.costDriveDisconnect());
    setConfirm(false);
    if (next) { setBackError(null); drive.setData(next); }
  };

  const s = drive.data;
  const last = s?.lastUpload;
  const demo = s?.demo === true;
  // The last upload's failure, worded by its code (errors.ts: who acts).
  const failed = s?.error ? new ApiError(502, s.error.code, s.error.message) : null;
  return (
    <Card title="Google Drive"
          info={demo
            ? "Demo. Only prod saves the report to Google Drive, so nothing is sent from here."
            : "On the 10th of each month last month's report PDF and AWS's own PDF of each invoice (one per card charge, to book) go to the folder AWS (kept in IT Hjälparna Nordic AB, Booqy, faktura), then the year and the month. Nothing is saved until every invoice is issued and checked. Send now writes that month's files again over the ones there, and Booqy's older copies go to the Drive bin."}
          actions={demo ? <span className="tag">Demo</span> : undefined}>
      <div className="drive">
        <ErrorNotice error={backError} />
        {!s && !drive.error && (
          <div role="status" aria-label={back && "code" in back ? "Connecting Google Drive" : "Loading Google Drive"}><SkelLines n={2} /></div>
        )}
        {!s && <ErrorNotice error={drive.error} onRetry={() => void drive.reload()} />}
        {s?.state === "not_configured" && <p>Not set up here. The account owner adds the Google client ID and secret.</p>}
        {s?.state === "disconnected" && (
          <>
            <ErrorNotice error={failed} />
            <SaveButton type="button" kind="primary" label="Connect Google Drive" busy={connect.busy} busyLabel="Opening Google…" onClick={() => void start()} />
            {away && isDesktopShell() && <p role="status">Finish in your browser. This card updates by itself.</p>}
            <ErrorNotice error={connect.error} />
          </>
        )}
        {s?.state === "connected" && (
          <>
            <ErrorNotice error={send.error ?? disconnect.error ?? failed} />
            <dl className="drive__last">
              <div><dt>Last upload</dt><dd>{last ? monthLabel(last.month) : "None yet"}</dd></div>
              {last && <div><dt>Sent</dt><dd>{fmtDate(last.at)}</dd></div>}
              {last?.state === "preliminary" && <div><dt>Version</dt><dd>Preliminary</dd></div>}
            </dl>
            <div className="drive__actions">
              <SaveButton type="button" kind="ghost" label="Send now" busy={send.busy} busyLabel="Sending…" done={send.done} doneLabel={demo ? "Demo, not sent" : "Sent"}
                          disabled={!month} title={month ? `Send the report for ${monthLabel(month)}` : "This month's report isn't ready yet"}
                          onClick={() => void sendNow()} />
              {last && /^https:\/\//.test(last.url) && <a className="btn btn--ghost" href={last.url} target="_blank" rel="noreferrer">Open file</a>}
              <button type="button" className="link drive__off" onClick={() => setConfirm(true)}>Disconnect</button>
            </div>
          </>
        )}
      </div>
      {confirm && (
        <Modal title="Disconnect Google Drive?" onClose={() => setConfirm(false)}>
          <div className="stack">
            <p>The monthly report stops going to Google Drive. Files already there stay.</p>
            <div className="row">
              <SaveButton type="button" kind="danger" label="Disconnect" busy={disconnect.busy} busyLabel="Disconnecting…" onClick={() => void remove()} />
              <button type="button" className="btn btn--ghost" autoFocus onClick={() => setConfirm(false)}>Cancel</button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  );
}
