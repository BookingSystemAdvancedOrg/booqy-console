import "../components/usersTab.css";
import { Avatar } from "../components/Avatar";
import { emailName, getMyAvatar, subscribeMyAvatar } from "../avatar";
import { AvatarLightbox } from "../components/AvatarLightbox";
import { rowAction } from "../components/rowLink";
import { RowButton } from "../components/RowButton";
import { RowActions } from "../components/RowActions";
import { FormEvent, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api";
import { Card, ErrorNotice, Field, Modal, ModalActions, Notice, fmtDate, useAction, useLoad, focusFirstError } from "../components/ui";
import type { OperatorAccount } from "../types";
import { RefreshButton, SaveBar, useDirty } from "../components/save";
import { SkelPage, SkelTable } from "../components/Skeleton";
import { InfoTip } from "../components/StepFlow";
import { AuditTimeline } from "../components/AuditTimeline";
import { EmailField } from "../components/EmailField";

function state(o: OperatorAccount): { label: string; cls: string } {
  if (!o.enabled) return { label: "Disabled", cls: "suspended" };
  if (o.status === "FORCE_CHANGE_PASSWORD") return { label: "Invited", cls: "provisioning" };
  return { label: "Active", cls: "active" };
}

export default function OperatorsPage({ me }: { me: string }) {
  const myAvatar = useSyncExternalStore(subscribeMyAvatar, getMyAvatar, getMyAvatar);
  const { data, error, loading, reload } = useLoad(() => api.operators());
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<OperatorAccount | null>(null);
  const [deleting, setDeleting] = useState<OperatorAccount | null>(null);
  const [viewing, setViewing] = useState<OperatorAccount | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const row = useAction();

  const list = data?.operators;
  const canChangeEmail = data?.canChangeEmail === true;
  const rows = [...(list ?? [])].sort((a, b) => (a.username === me ? -1 : b.username === me ? 1 : a.email.localeCompare(b.email)));
  const nameOf = (username: string) => {
    const o = list?.find((x) => x.username === username);
    return o ? o.name || o.email : username;
  };
  const activeCount = (list ?? []).filter((o) => o.enabled).length;
  const avatarFor = (o: OperatorAccount) => (o.username === me ? (myAvatar.url ?? o.avatarUrl) : o.avatarUrl);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setDone(null);
    const ok = await row.run(fn);
    if (ok !== undefined) {
      setDone(msg);
      await reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Operators</h1>
        </div>
        <div className="row">
          <RefreshButton reload={reload} />
          <button className="btn btn--primary" onClick={() => setAdding(true)}>+ Add operator</button>
        </div>
      </div>

      <ErrorNotice error={error} onRetry={() => void reload()} />
      <ErrorNotice error={row.error} />
      {done && <Notice kind="ok">{done}</Notice>}

      {/* A failed load is not an empty list: no "No operators" under the error. */}
      {loading && !data ? <SkelPage label="Loading operators"><SkelTable rows={4} cols={4} /></SkelPage> : data && (
        <div className="stack">
        <div className="table-wrap">
          <table className="table table--fold operators-table">
            <thead>
              <tr><th>Name</th><th>Email</th><th>Status</th><th>Added</th><th className="right">Actions</th></tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={5} className="empty">No operators.</td></tr>}
              {rows.map((o) => {
                const s = state(o);
                const self = o.username === me;
                const lastActive = o.enabled && activeCount <= 1;
                // Only an owner disables, enables or deletes an owner (the API checks it too).
                const ownerOnly = o.role === "owner" && !canChangeEmail;
                return (
                  // Every operator may edit every operator: the whole row opens Edit
                  // (click, Enter or Space). The picture opens the lightbox and the
                  // action buttons do their own thing (rowLink.ts skips buttons).
                  <tr key={o.username} className="row-link operator-row" {...rowAction(() => setEditing(o))}>
                    <td className="strong cell-title">
                      <span className="operator-name">
                        <button type="button" className="avatar-btn" aria-label={`Show the profile picture of ${o.name || o.email}`} onClick={() => setViewing(o)}>
                          <Avatar url={avatarFor(o)} name={o.name} email={o.email} size="sm" />
                        </button>
                        <RowButton onClick={() => setEditing(o)} label={`Edit ${o.name || o.email}${self ? " (you)" : ""}`}>
                          {o.name ? <span className="one-line one-line--cap" title={o.name}>{o.name}</span>
                            : <span className="operator-name__fallback one-line one-line--cap" title="No name yet">{emailName(o.email)}</span>}
                        </RowButton>
                        {o.role === "owner" && <span className="tag tag--owner">owner</span>}
                        {self && <span className="tag" aria-hidden="true">you</span>}
                      </span>
                      {/* phones: one quiet line instead of the pills (usersTab.css) */}
                      {(self || o.role === "owner") && (
                        <span className="operator-meta" aria-hidden="true">{[self && "You", o.role === "owner" && "Owner"].filter(Boolean).join(", ")}</span>
                      )}
                    </td>
                    <td className="cell-stack cell-fill fold-line" data-label="Email"><span className="one-line" title={o.email}>{o.email}</span></td>
                    <td className="cell-badge"><span className={`status status--${s.cls}`}>{s.label}</span></td>
                    <td className="muted small cell-keep" data-label="Added">{fmtDate(o.createdAt)}</td>
                    <td className="right fold-actions">
                      <RowActions label={`Actions for ${o.email}`}>
                        <button className="row-action" onClick={() => setEditing(o)}>Edit</button>
                        {o.status === "FORCE_CHANGE_PASSWORD" && o.enabled && (
                          <button className="row-action" disabled={row.busy}
                                  onClick={() => act(() => api.resendInvite(o.username), `Invite sent again to ${o.email}.`)}>
                            Resend invite
                          </button>
                        )}
                        {o.enabled ? (
                          <button className="row-action" disabled={row.busy || self || lastActive || ownerOnly}
                                  title={self ? "You can't disable yourself" : lastActive ? "The last active operator" : ownerOnly ? "Only an owner can disable an owner" : undefined}
                                  onClick={() => act(() => api.updateOperator(o.username, { enabled: false }),
                                                     `${o.email} is disabled and signed out.`)}>
                            Disable
                          </button>
                        ) : (
                          <button className="row-action" disabled={row.busy || ownerOnly}
                                  title={ownerOnly ? "Only an owner can enable an owner" : undefined}
                                  onClick={() => act(() => api.updateOperator(o.username, { enabled: true }),
                                                     `${o.email} can sign in again.`)}>
                            Enable
                          </button>
                        )}
                        <button className="row-action row-action--danger" disabled={row.busy || self || lastActive || ownerOnly}
                                title={self ? "You can't delete yourself" : lastActive ? "The last active operator" : ownerOnly ? "Only an owner can delete an owner" : undefined}
                                onClick={() => setDeleting(o)}>
                          Delete
                        </button>
                      </RowActions>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Card title="Activity"><AuditTimeline rows={data.audit} nameOf={nameOf} /></Card>
        </div>
      )}

      {adding && (
        <AddOperator onClose={() => setAdding(false)}
                     onAdded={async (email) => { setAdding(false); setDone(`Invite sent to ${email}. It's valid for 3 days.`); await reload(); }} />
      )}
      {editing && (
        <EditOperator op={editing} canChangeEmail={canChangeEmail} onClose={() => setEditing(null)}
                      onSaved={async () => { setEditing(null); setDone("Saved."); await reload(); }} />
      )}
      {viewing && (
        <AvatarLightbox url={avatarFor(viewing)} name={viewing.name} email={viewing.email} onClose={() => setViewing(null)} />
      )}
      {deleting && (
        <DeleteOperator op={deleting} onClose={() => setDeleting(null)}
                        onDeleted={async () => { const e = deleting.email; setDeleting(null); setDone(`${e} was deleted.`); await reload(); }} />
      )}
    </>
  );
}

function AddOperator({ onClose, onAdded }: { onClose: () => void; onAdded: (email: string) => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const a = useAction();
  const dirty = useDirty({ email, name }, { email: "", name: "" });
  const [tried, setTried] = useState(false);
  const missing = { name: name.trim() ? undefined : "Enter a name", email: email.trim() ? undefined : "Enter an email" };
  const shown = tried ? missing : {} as Partial<typeof missing>;
  const form = useRef<HTMLFormElement>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (missing.name || missing.email) {
      setTried(true);
      focusFirstError(form.current);
      return;
    }
    const r = await a.run(() => api.createOperator(email.trim(), name.trim()));
    if (r) onAdded(r.operator.email);
  };
  return (
    <Modal title="Add operator" onClose={onClose}>
      <form ref={form} noValidate onSubmit={submit} className="stack">
        <p className="muted small" style={{ margin: 0 }}>
          Invite by email.{" "}
          <InfoTip label="About the invite">
            They get an email with a temporary password. On first sign-in they choose their own password and set up an
            authenticator app. They join as an operator: they can manage customers and other operators, but not owners
            or anyone's email.
          </InfoTip>
        </p>
        <ErrorNotice error={a.error && !Object.keys(a.fields).length ? a.error : null} />
        <Field label="Name" required error={shown.name ?? a.fields.name}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={100} />
        </Field>
        <Field label="Email" required error={shown.email ?? a.fields.email}>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <SaveBar label="Send invite" busy={a.busy} busyLabel="Sending invite…" dirty={dirty.dirty} allowClean failed={!!a.error}>
          <button type="button" className="btn btn--ghost" onClick={onClose}>Cancel</button>
        </SaveBar>
      </form>
    </Modal>
  );
}

function EditOperator({ op, canChangeEmail, onClose, onSaved }: { op: OperatorAccount; canChangeEmail: boolean; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(op.name);
  const [email, setEmail] = useState(op.email);
  const a = useAction();
  const dirty = useDirty(name.trim() || op.name, op.name);
  const emailDirty = useDirty(email.trim().toLowerCase(), op.email.toLowerCase());
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const patch = { name: name.trim(), ...(canChangeEmail && emailDirty.dirty ? { email: email.trim() } : {}) };
    if (await a.run(() => api.updateOperator(op.username, patch))) onSaved();
  };
  return (
    <Modal title="Edit operator" onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <ErrorNotice error={a.error && !Object.keys(a.fields).length ? a.error : null} />
        <Field label="Name" required changed={dirty.dirty} error={a.fields.name}
               hint={undefined}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={100}
                 placeholder={op.name ? undefined : "Add a name"} />
        </Field>
        <EmailField value={email} onChange={setEmail} editable={canChangeEmail}
                    changed={canChangeEmail && emailDirty.dirty} error={a.fields.email} />
        <SaveBar busy={a.busy} dirty={dirty.dirty || (canChangeEmail && emailDirty.dirty)} failed={!!a.error}>
          <button type="button" className="btn btn--ghost" onClick={onClose}>Cancel</button>
        </SaveBar>
      </form>
    </Modal>
  );
}

function DeleteOperator({ op, onClose, onDeleted }: { op: OperatorAccount; onClose: () => void; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState("");
  const a = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await a.run(() => api.deleteOperator(op.username))) onDeleted();
  };
  return (
    <Modal title="Delete operator" onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <Notice kind="warn">
          <strong>{op.email}</strong> is signed out everywhere and can't sign in again. This can't be undone - to give
          access back, add them as a new operator. To pause access instead, use <em>Disable</em>.
        </Notice>
        <ErrorNotice error={a.error} />
        <Field label={`Type ${op.email} to confirm`}>
          <input className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoFocus />
        </Field>
        <ModalActions>
          <button type="button" className="btn btn--ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn--danger" disabled={a.busy || confirm.trim().toLowerCase() !== op.email}>
            {a.busy ? "Deleting…" : "Delete operator"}
          </button>
        </ModalActions>
      </form>
    </Modal>
  );
}
