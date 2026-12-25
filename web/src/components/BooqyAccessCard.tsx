import { FormEvent, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { BooqyAccessView, BooqyGrant, BooqyLogRow, BooqyOpened, BooqySession, Tenant } from "../types";
import { Card, ErrorNotice, Field, Modal, ModalActions, Notice, fmtDate, fmtDateOnly, useAction, useLoad } from "./ui";
import { SkelPage, SkelRows } from "./Skeleton";
import { Select } from "./Select";
import { InfoTip } from "./StepFlow";
import "./booqyAccess.css";

/**
 * Customers / <restaurant> / Users: Booqy super users, operators who may open
 * the restaurant's admin for support (application docs/SUPER-ACCESS.md).
 */

const DEFAULT_HOURS = "2";
const HOURS = Array.from({ length: 8 }, (_, i) => ({ value: String(i + 1), label: i === 0 ? "1 hour" : `${i + 1} hours` }));
const LOG_FIRST = 20;
const NOT_TOLD = "The restaurant was not e-mailed. Tell them yourself, or add their contact email on Overview.";

/** How adding yourself on New customer went. */
export type SelfGrant = "ok" | "untold" | "failed";

/** Adds the signed-in operator as super user. Never throws: the caller's own work (the new customer) stands. */
export async function grantSelf(tenantId: string): Promise<SelfGrant> {
  try {
    const view = await api.booqyAccess(tenantId);
    if (view.grants.some((g) => g.operator === view.me)) return "ok";
    return (await api.grantBooqy(tenantId, view.me)).restaurantTold ? "ok" : "untold";
  } catch {
    return "failed";
  }
}

export function SelfGrantNotice({ tenantId, result, onUsers }: { tenantId: string; result: SelfGrant; onUsers?: () => void }) {
  const [now, setNow] = useState(result);
  const [busy, setBusy] = useState(false);
  const retry = async () => { setBusy(true); setNow(await grantSelf(tenantId)); setBusy(false); };
  if (now === "ok") return result === "ok" ? null : <Notice kind="ok">You are a Booqy super user here.</Notice>;
  if (now === "untold") return <Notice kind="warn">You are a Booqy super user here. {NOT_TOLD}</Notice>;
  return (
    <Notice kind="warn">
      <span>The customer is created, but you weren't added as Booqy super user. Try again, or add yourself under Booqy access on the Users tab.</span>
      <span className="error-notice__actions">
        <button type="button" className="btn btn--ghost btn--small" disabled={busy} onClick={() => void retry()}>{busy ? "Adding…" : "Try again"}</button>
        {onUsers && <button type="button" className="btn btn--ghost btn--small" onClick={onUsers}>Open Users tab</button>}
      </span>
    </Notice>
  );
}

export function BooqyAccessCard({ tenant, refreshed = 0 }: { tenant: Tenant; refreshed?: number }) {
  const id = tenant.tenantId;
  const access = useLoad(() => api.booqyAccess(id), [id]);
  // Only for the name behind "added by"; without it that part is left out.
  const operators = useLoad(() => api.operators(), []);
  const seen = useRef(refreshed);
  useEffect(() => {
    if (refreshed === seen.current) return;
    seen.current = refreshed;
    void access.reload();
  }, [refreshed]); // eslint-disable-line react-hooks/exhaustive-deps
  const [removing, setRemoving] = useState<BooqyGrant | null>(null);
  const end = useAction();
  const [blocked, setBlocked] = useState<BooqyOpened | null>(null);
  // Said under the list: the form itself goes when the last operator was added.
  const [untold, setUntold] = useState(false);
  const data = access.data;
  const closing = ["offboarding", "offboarded", "purged"].includes(tenant.status);

  const update = (view: BooqyAccessView) => {
    access.setData((prev) => ({ ...view, log: prev?.log ?? [] }));
    if (blocked && !view.sessions.some((s) => s.sessionId === blocked.sessionId)) setBlocked(null);
    void access.reload();
  };
  const endSession = async (sessionId: string) => {
    const view = await end.run(() => api.closeBooqySession(id, sessionId));
    if (view) update(view);
  };
  const nameOf = (username?: string | null) => {
    if (!username) return null;
    const op = operators.data?.operators.find((o) => o.username === username);
    return op?.name || op?.email || data?.grants.find((g) => g.operator === username)?.name || null;
  };
  const granted = !!data?.grants.some((g) => g.operator === data.me);

  return (
    <div className="booqy">
      <Card title="Booqy access" info="Booqy super users can open this restaurant's admin for support and setup. Each visit has a reason and ends by itself. Payments and money can't be seen or changed. Everything is logged, and the restaurant sees it too. Only an owner can add someone.">
        <ErrorNotice error={access.error} onRetry={() => void access.reload()} />
        {!data && access.loading && <SkelPage label="Loading Booqy access"><SkelRows n={2} cols={3} /></SkelPage>}
        {data && (
          <>
            <div className="booqy__cols">
              <section className="booqy__part" aria-label="Super users">
                <h3 className="booqy__h">Super users</h3>
                {data.grants.length === 0 ? <p className="muted small booqy__none">No super users.</p> : (
                  <ul className="booqy__list">
                    {data.grants.map((g) => {
                      const by = nameOf(g.grantedBy);
                      return (
                        <li key={g.operator} className="booqy__item">
                          <div className="booqy__who">
                            <strong>{g.name}{g.operator === data.me && <span className="muted"> (you)</span>}</strong>
                            {g.email && <span className="muted small">{g.email}</span>}
                            <span className="muted small">Added {fmtDateOnly(g.grantedAt)}{by && ` by ${by}`}</span>
                          </div>
                          {(data.canManage || g.operator === data.me) && (
                            <button type="button" className="btn btn--ghost btn--small" aria-label={`Remove ${g.name}`}
                                    onClick={() => setRemoving(g)}>Remove</button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {data.canManage && !closing && data.addable.length > 0 && <AddSuperUser tenantId={id} addable={data.addable} onAdded={(view, told) => { setUntold(!told); update(view); }} onStart={() => setUntold(false)} />}
                {untold && <Notice kind="warn">Added. {NOT_TOLD}</Notice>}
              </section>
              {(granted || data.sessions.length > 0) && (
                <div className="booqy__part">
                  {granted && (
                    <section aria-label="Open admin">
                      <h3 className="booqy__h">Open admin <InfoTip label="About opening the admin">
                        Opens the restaurant's admin in a new tab for the time you choose. The link works once. Opening again ends your earlier session.
                      </InfoTip></h3>
                      {tenant.status === "active"
                        ? <OpenAdmin tenantId={id} blocked={blocked} setBlocked={setBlocked} onOpened={() => void access.reload()} />
                        : <p className="muted small booqy__none">Needs an active customer.</p>}
                    </section>
                  )}
                  {data.sessions.length > 0 && (
                    <section aria-label="Open sessions">
                      <h3 className="booqy__h">Open sessions</h3>
                      <ErrorNotice error={end.error} />
                      <ul className="booqy__list">
                        {data.sessions.map((s) => (
                          <li key={s.sessionId} className="booqy__item">
                            <div className="booqy__who">
                              <strong>{s.name}</strong>
                              <span className="small">{s.reason}</span>
                              <span className="muted small">Ends {fmtDate(s.expiresAt)}</span>
                            </div>
                            {(data.canManage || s.operator === data.me) && (
                              <button type="button" className="btn btn--ghost btn--small" disabled={end.busy}
                                      aria-label={`End the session of ${s.name}`} onClick={() => void endSession(s.sessionId)}>End</button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                </div>
              )}
            </div>
            <AccessLog rows={data.log} />
          </>
        )}
      </Card>
      {removing && data && (
        <RemoveGrant tenantId={id} grant={removing} self={removing.operator === data.me} onClose={() => setRemoving(null)}
                     onRemoved={(view) => { setRemoving(null); update(view); }} />
      )}
    </div>
  );
}

function AddSuperUser({ tenantId, addable, onAdded, onStart }: {
  tenantId: string; addable: BooqyAccessView["addable"]; onAdded: (view: BooqyAccessView, restaurantTold: boolean) => void; onStart: () => void;
}) {
  const [operator, setOperator] = useState("");
  const a = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    onStart();
    if (!operator) return;
    const r = await a.run(() => api.grantBooqy(tenantId, operator));
    if (!r) return;
    const { restaurantTold, ...view } = r;
    setOperator("");
    onAdded(view, restaurantTold);
  };
  return (
    <form noValidate onSubmit={submit} className="booqy__add">
      <ErrorNotice error={a.error} />
      <div className="booqy__row">
        <Select value={operator} onChange={setOperator} placeholder="Choose an operator" aria-label="Operator to add"
                aria-invalid={!!a.fields.operator}
                options={addable.map((o) => ({ value: o.operator, label: o.email && o.email !== o.name ? `${o.name} (${o.email})` : o.name }))} />
        <button type="submit" className="btn btn--primary" disabled={!operator || a.busy}>{a.busy ? "Adding…" : "Add super user"}</button>
      </div>
    </form>
  );
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** "Open admin" from the customer page's head, on every tab: why, for how long, or the session already open. */
export function OpenAdminDialog({ tenantId, session, onClose, onChanged }: {
  tenantId: string; session: BooqySession | null; onClose: () => void; onChanged: () => void;
}) {
  const [blocked, setBlocked] = useState<BooqyOpened | null>(null);
  const end = useAction();
  const endSession = async (id: string) => {
    if (await end.run(() => api.closeBooqySession(tenantId, id))) { setBlocked(null); onChanged(); }
  };
  return (
    <Modal title="Open admin" onClose={onClose}>
      <div className="stack booqy__dialog">
        {session && (
          <div className="booqy__session">
            <span>Ends {clock(session.expiresAt)}</span>
            <button type="button" className="btn btn--ghost" disabled={end.busy} onClick={() => void endSession(session.sessionId)}>End</button>
          </div>
        )}
        <ErrorNotice error={end.error} />
        <OpenAdmin tenantId={tenantId} dialog blocked={blocked} setBlocked={setBlocked} onCancel={onClose}
                   onOpened={(wasBlocked) => { onChanged(); if (!wasBlocked) onClose(); }} />
      </div>
    </Modal>
  );
}

const REASONS = ["Support call", "Setup help"];

/** The desktop app sends outside links to the system browser; a blank window first would stay behind, empty. */
const inDesktopApp = () => /\bBooqyDesktop\//.test(navigator.userAgent);

function OpenAdmin({ tenantId, blocked, setBlocked, onOpened, dialog = false, onCancel }: {
  tenantId: string; blocked: BooqyOpened | null; setBlocked: (b: BooqyOpened | null) => void; onOpened: (blocked: boolean) => void;
  /** In the head's dialog: reason chips, and the button is the filled one. */
  dialog?: boolean; onCancel?: () => void;
}) {
  const [reason, setReason] = useState("");
  const [hours, setHours] = useState(DEFAULT_HOURS);
  const [missing, setMissing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const a = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (a.busy) return;
    if (!reason.trim()) { setMissing(true); input.current?.focus(); return; }
    setBlocked(null);
    // Opened now, inside the click, or the browser blocks it; it gets the address when the answer is here.
    const desktop = inDesktopApp();
    const tab = desktop ? null : window.open("", "_blank");
    if (tab) {
      tab.opener = null;
      try { tab.document.title = "Opening admin"; tab.document.body.textContent = "Opening admin…"; } catch { /* only a nicety */ }
    }
    const r = await a.run(() => api.openBooqySession(tenantId, { reason: reason.trim(), hours: Number(hours) }));
    if (!r) { tab?.close(); return; }
    // The link holds a one-time password: it is only handed to the new tab, never logged, stored or shown.
    if (tab && !tab.closed) tab.location.replace(r.link);
    else if (desktop) window.open(r.link, "_blank", "noopener,noreferrer");
    else setBlocked(r);
    setReason("");
    onOpened(!desktop && !(tab && !tab.closed));
  };
  const openBlocked = () => {
    if (!blocked) return;
    window.open(blocked.link, "_blank", "noopener,noreferrer");
    setBlocked(null);
  };
  return (
    <form noValidate onSubmit={submit} className="booqy__open">
      <ErrorNotice error={a.error && !Object.keys(a.fields).length ? a.error : null} />
      {dialog && (
        <div className="chips" role="group" aria-label="Common reasons">
          {REASONS.map((r) => (
            <button key={r} type="button" className={`chip${reason === r ? " chip--on" : ""}`} aria-pressed={reason === r}
                    onClick={() => { setReason(r); setMissing(false); }}>{r}</button>
          ))}
        </div>
      )}
      <Field label="Reason" required error={missing ? "Write why you need to open it." : a.fields.reason}>
        <input ref={input} className="input" value={reason} maxLength={200} autoComplete="off"
               onChange={(e) => { setReason(e.target.value); setMissing(false); }} />
      </Field>
      {dialog ? (
        <Field label="Duration" error={a.fields.hours}>
          <Select value={hours} onChange={setHours} options={HOURS} aria-label="Duration" />
        </Field>
      ) : (
        <div className="booqy__row">
          <Field label="Duration" error={a.fields.hours}>
            <Select value={hours} onChange={setHours} options={HOURS} aria-label="Duration" />
          </Field>
          {/* not filled: the head's "Open admin" is the page's filled one */}
          <button type="submit" className="btn btn--ghost" disabled={a.busy}>{a.busy ? "Opening…" : "Open admin"}</button>
        </div>
      )}
      {blocked && (
        <Notice kind="warn">
          <span>Your browser blocked the new tab. Press the button to open it.</span>
          <span className="error-notice__actions">
            <button type="button" className="btn btn--ghost btn--small" onClick={openBlocked}>Open admin in new tab</button>
          </span>
        </Notice>
      )}
      {dialog && (
        <ModalActions>
          <button type="button" className="btn btn--ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn btn--primary" disabled={a.busy}>{a.busy ? "Opening…" : "Open admin"}</button>
        </ModalActions>
      )}
    </form>
  );
}

function RemoveGrant({ tenantId, grant, self, onClose, onRemoved }: {
  tenantId: string; grant: BooqyGrant; self: boolean; onClose: () => void; onRemoved: (view: BooqyAccessView) => void;
}) {
  const a = useAction();
  const remove = async () => {
    const view = await a.run(() => api.removeBooqyGrant(tenantId, grant.operator));
    if (view) onRemoved(view);
  };
  return (
    <Modal title="Remove super user?" onClose={onClose}>
      <div className="stack">
        <p>{self ? "You lose" : <><strong>{grant.name}</strong> loses</>} access to this restaurant's admin. Open sessions end now.</p>
        <ErrorNotice error={a.error} />
        <div className="row">
          <button type="button" className="btn btn--danger" disabled={a.busy} onClick={() => void remove()}>{a.busy ? "Removing…" : "Remove"}</button>
          <button type="button" className="btn btn--ghost" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Modal>
  );
}

/** A proxy route says nothing by itself: the method and the real path then. */
function routeOf(r: BooqyLogRow) {
  if (r.routeKey && !r.routeKey.includes("{proxy+}")) return r.routeKey;
  return [r.method, r.path].filter(Boolean).join(" ") || r.routeKey || "-";
}

function AccessLog({ rows }: { rows: BooqyLogRow[] }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, LOG_FIRST);
  return (
    <section className="booqy__log">
      <button type="button" className="btn btn--ghost btn--small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide access log" : "Show access log"} ({rows.length})
      </button>
      {open && (rows.length === 0 ? <p className="muted small booqy__none">Nothing logged yet.</p> : (
        <>
          <div className="table-wrap">
            <table className="table booqy__table">
              <thead><tr><th>Time</th><th>Name</th><th>Outcome</th><th>Route</th></tr></thead>
              <tbody>
                {shown.map((r, i) => (
                  <tr key={`${r.at}-${i}`}>
                    <td className="cell-title booqy__time">{fmtDate(r.at)}</td>
                    <td data-label="Name">{r.name || "-"}</td>
                    <td className="cell-badge" data-label="Outcome">
                      <span className={`status status--${r.outcome === "allowed" ? "active" : "failed"}`}>
                        {r.outcome === "allowed" ? "Allowed" : r.outcome === "refused" ? "Refused" : r.outcome || "-"}
                      </span>
                    </td>
                    <td className="cell-stack mono small booqy__route" data-label="Route">{routeOf(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > shown.length && (
            <button type="button" className="btn btn--ghost btn--small" onClick={() => setAll(true)}>Show all {rows.length}</button>
          )}
        </>
      ))}
    </section>
  );
}
