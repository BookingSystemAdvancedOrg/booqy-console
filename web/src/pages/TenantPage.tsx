import { FormEvent, Fragment, type ReactNode, useEffect, useRef, useState, useLayoutEffect } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { MenuButton } from "../components/RowActions";
import { CountUp, prefersReducedMotion } from "../components/motion";
import { morphTo, plainClick } from "../viewTransition";
import { api, ApiError } from "../api";
import {
  Card, ChangedNote, ErrorNotice, Field, Modal, ModalActions, Notice, Reason, Status, compact, errorMessage, fmtDate, useAction, useConfirm, useLoad } from "../components/ui";
import type { AuditEntry, Location, LocationInput, SimulateEvent, Tenant, TenantDetail, Zone } from "../types";
import { UsersTab } from "../components/UsersTab";
import { BooqyAccessCard, OpenAdminDialog, SelfGrantNotice, type SelfGrant } from "../components/BooqyAccessCard";
import { PhoneInput } from "../components/PhoneInput";
import { POSTAL_CODE_INPUT, formatPostalCode, postalCodeDigits } from "../postalCode";
import { formatOrgNumber, orgNumberProblem, vatFromOrgNumber, vatPreview } from "../orgNumber";
import DomainWizard, { NameServerBox, RecordsTable, RestaurantText, SupportCaseBox, TransferModal, money, whoActs, withoutWho } from "../components/DomainWizard";
import { Select } from "../components/Select";
import { CopyButton } from "../components/CopyButton";
import { isProd } from "../testSites";
import BillingTab from "../components/BillingTab";
import WebsiteTab from "../components/WebsiteTab";
import { LIMIT_LABELS, contractFeatures, contractLimits, featureKeys, featureLabel, limitValue, setupFailure } from "./NewTenantPage";
import { LIMIT_KEYS, LIMITS, type LimitKey } from "../contracts";
import { Slot, slotOn } from "../slots";
import { RefreshButton, SaveBar, SaveButton, confirmLeave, useDirty, useFlash } from "../components/save";
import { SkelBlock, SkelCard, SkelPage } from "../components/Skeleton";
import { Tabs } from "../components/Tabs";
import { FreeBadge, FreeFields } from "../components/FreeFields";
import { FREE_PLAN_ID, formUntil, freeInput, freeProblems, newFreeForm, savedFreeForm, stockholmToday } from "../free";
import { FeatureList } from "../components/FeatureList";
import { LocationStepper, SelectAllFeatures, defaultLocations, PlanCard } from "../components/PlanFields";
import { DrawnTick, InfoTip } from "../components/StepFlow";
import { celebrate } from "../components/Celebrate";
import { planName } from "../components/planName";
import { PrintersCard } from "../components/PrintersCard";
import { DevKindBadge, DevTwinCard, devKind, devTwinBusy } from "../components/DevTwinCard";
import { BackButton } from "../components/ds";
import { AuditTimeline, useOperatorNames } from "../components/AuditTimeline";
import { SetupCard } from "../components/SetupCard";
import { PrinterBadge } from "../components/PrintersCard";
import { customerInvoices } from "../finance";
import "./tenant.css";

const PLATFORM_DOMAIN = import.meta.env.VITE_PLATFORM_DOMAIN;

const TABS = ["Overview", "Locations", "Users", "Plan", "Billing", "Payments", "Domains", "Website", "Integrations", "Activity", "Suspend or offboard"] as const;
/** Not a tab beside the everyday ones (Hick's law, owner plan 2026-12-14): opened from the head's More menu. */
const DANGER: Tab = "Suspend or offboard";
type Tab = (typeof TABS)[number];

export default function TenantPage() {
  const { tenantId = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  // "Add me as Booqy super user" on New customer: how it went, when there is something to say.
  const navState = useLocation().state as { selfGrant?: SelfGrant; name?: string } | null;
  const selfGrant = navState?.selfGrant;
  const navigate = useNavigate();
  const tabsRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>(search.get("stripe") ? "Payments" : TABS.find((n) => n.toLowerCase() === search.get("tab")) ?? "Overview");
  const { data, error, loading, reload } = useLoad(() => api.tenant(tenantId), [tenantId]);
  // Refresh also loads a tab (Billing, Website, Users) whose own first load failed.
  const [refreshed, setRefreshed] = useState(0);
  const refresh = () => { setRefreshed((n) => n + 1); return reload(); };
  // Switching tabs drops what a form holds, so a dirty form asks first.
  const goTab = (next: Tab) => { if (next === tab || confirmLeave()) setTab(next); };
  // Booqy super users open the restaurant's admin from the head, on every tab.
  const access = useLoad(() => api.booqyAccess(tenantId), [tenantId]);
  const [opening, setOpening] = useState(false);
  // "Fix it" on the failed-setup banner: open Overview's edit form on that field.
  const [fixField, setFixField] = useState<string | null>(null);

  // Poll while something is in progress (onboarding, domain workflows, offboarding): every 5 s while it
  // moves by itself, every 15 s while an own domain waits on the restaurant, the owner or the registry.
  const busy =
    data &&
    (["provisioning", "offboarding"].includes(data.tenant.status) ||
      data.onboarding?.status === "RUNNING" ||
      (!isProd() && devTwinBusy(data.tenant)) ||
      data.domains.some((d) => ["pending_dns", "pending_validation", "removing"].includes(d.status)) ||
      data.zones.some((z) => ZONE_BUSY.includes(z.status)));
  const waiting = data && data.zones.some(zoneWaiting);
  // Phones and tablets scroll the tab row sideways: keep the chosen tab in the middle of it.
  useEffect(() => {
    const bar = tabsRef.current;
    const on = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!bar || !on || bar.scrollWidth <= bar.clientWidth) return;
    const left = on.offsetLeft - (bar.clientWidth - on.offsetWidth) / 2;
    bar.scrollTo?.({ left, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [tab, data !== null]);
  // Watched it set up on this visit: the moment it goes live is the end of onboarding.
  const sawSetup = useRef(false);
  if (data?.tenant.status === "provisioning") sawSetup.current = true;
  useEffect(() => {
    if (!busy && !waiting) return;
    const id = window.setInterval(() => void reload(), busy ? 5000 : 15000);
    return () => window.clearInterval(id);
  }, [busy, waiting, reload]);

  if (loading && !data) return (
    <SkelPage label="Loading the customer">
      <SkelBlock w={160} h={14} />
      {/* opened from the list: the name is known already, so the title is there (and the name's morph lands on it) */}
      <div className="page-head">{navState?.name ? <h1 data-vt-title="">{navState.name}</h1> : <SkelBlock w={300} h={34} />}</div>
      <SkelBlock w={520} h={48} round />
      <div className="cols">
        <SkelCard lines={6} />
        <SkelCard rows={4} cols={2} />
      </div>
    </SkelPage>
  );
  // A failed load keeps the way back and a retry: never a page with only the error box.
  if (!data) return (
    <>
      <div className="back-row"><BackButton to="/">Customers</BackButton></div>
      <div className="page-head">
        <div><h1>Customer</h1></div>
        <RefreshButton reload={reload} />
      </div>
      <ErrorNotice error={error ?? "Not found"} onRetry={() => void reload()} />
    </>
  );
  const t = data.tenant;
  const me = access.data?.me;
  const canOpen = t.status === "active" && !!access.data?.grants?.some((g) => g.operator === me);
  const mySession = access.data?.sessions?.find((x) => x.operator === me) ?? null;

  return (
    <>
      <div className="back-row"><BackButton to="/" onClick={(e) => {
        if (!confirmLeave()) { e.preventDefault(); return; }
        if (!plainClick(e)) return;
        // the title morphs back into its row's name (viewTransition.ts)
        e.preventDefault();
        morphTo(() => navigate("/"), { from: document.querySelector("[data-vt-title]"), to: `[data-vt-for="${t.tenantId}"]`, back: true });
      }}>Customers</BackButton></div>
      <div className="page-head">
        <div>
          <h1><span data-vt-title="">{t.name}</span> <Status value={t.status} />{t.planId === FREE_PLAN_ID && <> <FreeBadge until={t.billing?.freeUntil ?? null} /></>}
            {!isProd() && <> <DevKindBadge kind={devKind(t)} /></>}</h1>
          <p className="muted mono small">{t.slug} · {t.tenantId}</p>
        </div>
        <div className="row page-head__actions">
          <span className="refresh-icon"><RefreshButton reload={refresh} /></span>
          <MenuButton label="More" items={[
            ...(canOpen ? [] : [{ key: "access", label: "Booqy access", onSelect: () => goTab("Users") }]),
            { key: "danger", label: DANGER, danger: true, onSelect: () => goTab(DANGER) },
          ]} />
          {canOpen ? <button type="button" className="btn btn--primary open-admin" onClick={() => setOpening(true)}>Open admin</button>
            : t.status === "active" && access.loading && <span className="open-admin" aria-hidden="true" />}
        </div>
      </div>

      {search.get("created") && t.status === "provisioning" && (
        <Notice kind="info">
          Customer created. Setting up: inviting {t.ownerEmail}, creating the Stripe account
          {t.slug ? " and the website" : ""}… this page updates by itself.
          <button className="link" onClick={() => setSearch({})}>Dismiss</button>
        </Notice>
      )}
      {search.get("created") && t.status === "active" && sawSetup.current && (
        <LiveNotice tenantId={t.tenantId} name={t.name} onDismiss={() => setSearch({})} />
      )}
      {selfGrant && <SelfGrantNotice tenantId={t.tenantId} result={selfGrant} onUsers={tab === "Users" ? undefined : () => goTab("Users")} />}
      {t.status === "offboarded" && restorable(t) && (
        <Notice kind="warn">
          Offboarded. Restorable until <strong>{fmtDate(t.purgeAt)}</strong>; after that the data and the website repo are deleted.
          <button className="link" onClick={() => goTab("Suspend or offboard")}>Restore or delete</button>
        </Notice>
      )}
      {!isProd() && t.twinClash && (
        <Notice kind="warn"><strong>A prod customer's twin was refused here.</strong> {t.twinClash.message}</Notice>
      )}
      {t.status === "provisioning_failed" && (
        <RetryBanner tenant={t} onDone={reload} onFix={(field) => { if (confirmLeave()) { setTab("Overview"); setFixField(field); } }} />
      )}
      <ErrorNotice error={error} />
      {opening && <OpenAdminDialog tenantId={t.tenantId} session={mySession} onClose={() => setOpening(false)} onChanged={() => void access.reload()} />}

      <Tabs names={TABS.filter((name) => name !== DANGER && (name !== "Integrations" || hasIntegrations(t)))} value={tab}
            onSelect={goTab} helpPrefix="tenant-tab" className="tabs tabs--scroll" barRef={tabsRef} label="Customer"
            suffix={(name) => name === "Locations" && <span className="tab__n">{t.locationCount}/{t.entitlements.maxLocations}</span>} />

      {tab === "Overview" && <>
        <Overview detail={data} goTab={goTab} onSaved={reload} fixField={fixField} onFixed={() => setFixField(null)} />
        {!isProd() && devKind(t) === "twin" && <DevTwinCard tenant={t} onChanged={reload} />}
      </>}
      {tab === "Locations" && <>
        <Locations detail={data} onChanged={reload} goPlan={() => goTab("Plan")} />
        <PrintersCard tenant={t} locations={data.locations} />
      </>}
      {tab === "Users" && <>
        <UsersTab tenant={t} locations={data.locations} refreshed={refreshed} />
        <BooqyAccessCard tenant={t} refreshed={refreshed} />
      </>}
      {tab === "Plan" && <PlanTab tenant={t} onSaved={reload} />}
      {tab === "Billing" && <BillingTab tenant={t} cardParam={search.get("card")} onChanged={reload} refreshed={refreshed} />}
      {tab === "Payments" && <Payments tenant={t} onChanged={reload} stripeParam={search.get("stripe")} />}
      {tab === "Domains" && <Domains detail={data} onChanged={reload} />}
      {tab === "Website" && <WebsiteTab tenant={t} refreshed={refreshed} />}
      {tab === "Integrations" && hasIntegrations(t) && <Integrations tenant={t} />}
      {tab === "Activity" && <Activity key={t.tenantId} detail={data} />}
      {tab === DANGER && <>
        <div className="back-row"><BackButton onClick={() => goTab("Overview")}>Overview</BackButton></div>
        <Danger tenant={t} onChanged={reload} />
      </>}
    </>
  );
}

const INTEGRATION_SLOTS = ["tenant.integrations.metaAds", "tenant.integrations.googleBusiness", "tenant.integrations.phoneAgent"] as const;

// Visible while one of its slots' features is on (CONTRACTS.md 8.3).
const hasIntegrations = (t: Tenant) => INTEGRATION_SLOTS.some((id) => slotOn(id, t.entitlements.features));

function Integrations({ tenant }: { tenant: Tenant }) {
  const props = { tenantId: tenant.tenantId };
  return (
    <div className="stack">
      <h2 className="sr-only">Integrations</h2>
      {INTEGRATION_SLOTS.map((id) => <Slot key={id} id={id} features={tenant.entitlements.features} props={props} />)}
    </div>
  );
}

function RetryBanner({ tenant, onDone, onFix }: { tenant: Tenant; onDone: () => void; onFix: (field: string) => void }) {
  const a = useAction();
  const failure = setupFailure(tenant.lastError);
  const field = Object.keys(failure.fields)[0];
  return (
    <Notice kind="error">
      <strong>Setup failed.</strong> {field ? failure.fields[field] : <Reason text={failure.message || "-"} fallback="Booqy couldn't finish it. Press Retry setup." />}
      <div className="row">
        {field && <button className="btn btn--small btn--primary" onClick={() => onFix(field)}>Fix {FIX_LABEL[field] ?? field}</button>}
        <SaveButton kind="plain" small type="button" label="Retry setup" busy={a.busy} busyLabel="Retrying…" done={a.done} doneLabel="Started"
                    onClick={async () => { if (await a.run(() => api.retryOnboarding(tenant.tenantId))) onDone(); }} />
      </div>
      <ErrorNotice error={a.error} />
    </Notice>
  );
}

const FIX_LABEL: Record<string, string> = { ownerEmail: "the owner email" };

// ------------------------------------------------------------------ overview
const PROFILE_FIELDS: [keyof Tenant, string, string?][] = [
  ["name", "Restaurant / brand name"], ["legalName", "Legal name"], ["orgNumber", "Org. number"],
  ["vatNumber", "VAT number"], ["contactEmail", "Contact email"], ["contactPhone", "Contact phone"],
  ["billingEmail", "Billing email"], ["senderName", "Sender name", "Max 11 chars"], ["replyToEmail", "Reply-to email"],
];

// Editable only while setup has failed: the owner hasn't been invited yet.
const OWNER_FIELDS: [keyof Tenant, string, string?][] = [
  ["ownerName", "Owner full name"], ["ownerEmail", "Owner business email", "Used to sign in"], ["ownerPhone", "Owner phone"],
];

function Overview({ detail, goTab, onSaved, fixField, onFixed }: {
  detail: TenantDetail; goTab: (tab: Tab) => void; onSaved: () => void; fixField: string | null; onFixed: () => void;
}) {
  const live = detail.tenant;
  const plans = useLoad(() => api.plans());
  // While editing, changes are counted against the customer as it was when
  // Edit was pressed: the page refetches live, and a field changed elsewhere
  // in the meantime is not overwritten unless you changed it too.
  const [base, setBase] = useState<Tenant | null>(null);
  const [editing, setEditing] = useState(false);
  const t = editing && base ? base : live;
  /** The value on the server now, when it changed since Edit and differs from yours. */
  const there = (k: string, mine: string): string | null => {
    if (!editing || !base) return null;
    const read = (x: Tenant) => (k === "street" || k === "city" ? x.address?.[k] ?? "" : k === "postalCode" ? formatPostalCode(x.address?.postalCode ?? "")
      : ((x as unknown as Record<string, string | null>)[k] ?? ""));
    const now = read(live);
    return now !== read(base) && now !== mine ? now : null;
  };
  const note = (k: string) => {
    const v = there(k, f[k] ?? "");
    return v === null ? undefined : <ChangedNote value={v} onUse={() => setF({ ...f, [k]: v })} />;
  };
  const fields = t.status === "provisioning_failed" ? [...PROFILE_FIELDS, ...OWNER_FIELDS] : PROFILE_FIELDS;
  const failure = t.status === "provisioning_failed" ? setupFailure(t.lastError).fields : {};
  const initial = () => ({
    ...Object.fromEntries(fields.map(([k]) => [k, (t[k] as string) ?? ""])),
    street: t.address?.street ?? "", postalCode: formatPostalCode(t.address?.postalCode ?? ""), city: t.address?.city ?? "",
    notes: t.notes ?? "",
  }) as Record<string, string>;
  const [f, setF] = useState(initial);
  const a = useAction();
  const dirty = useDirty(f, initial(), { guard: editing });
  const [saved, flashSaved] = useFlash();
  useEffect(() => {
    if (!fixField) return;
    setF(initial());
    setBase(live);
    setEditing(true);
    window.setTimeout(() => {
      const el = document.getElementById(`e-${fixField}`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.focus({ preventScroll: true });
    }, 50);
    onFixed();
  }, [fixField]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (orgNumberProblem(f.orgNumber)) return;
    // The VAT number always follows the org. number (SE + 10 digits + 01).
    const values: Record<string, string> = { ...f, vatNumber: f.orgNumber ? vatFromOrgNumber(f.orgNumber) : "" };
    const patch: Record<string, unknown> = {};
    for (const [k] of fields) if ((values[k] ?? "") !== ((t[k] as string) ?? "")) patch[k] = values[k] || null;
    if (f.notes !== (t.notes ?? "")) patch.notes = f.notes || null;
    const addr = { street: f.street, postalCode: postalCodeDigits(f.postalCode), city: f.city };
    // Compared as digits: a stored "123 45" and the form's "12345" are the same code.
    if (JSON.stringify(addr) !== JSON.stringify({ street: t.address?.street ?? "", postalCode: postalCodeDigits(t.address?.postalCode ?? ""), city: t.address?.city ?? "" }))
      patch.address = f.street || f.postalCode || f.city ? addr : null;
    const failed = t.status === "provisioning_failed";
    if (Object.keys(patch).length === 0 && !failed) return setEditing(false);
    // After a failed setup, saving the fix runs setup again straight away.
    const ok = await a.run(async () => {
      if (Object.keys(patch).length) await api.updateTenant(t.tenantId, patch);
      return failed ? api.retryOnboarding(t.tenantId) : true;
    });
    if (ok) { setEditing(false); flashSaved(); onSaved(); }
  }

  return (
    <div className="cols">
      <div className="stack">
        <Card title="At a glance">
          <dl className="dl">
            <Health tenant={t} goTab={goTab} />
            <Row label="Owner" value={t.ownerName && `${t.ownerName} · ${t.ownerEmail}`} />
            <Row label="Plan" value={`${planName(t.planId, plans.data)} - ${t.locationCount} of ${t.entitlements.maxLocations} locations`} />
            {detail.smsUsage && (
              <>
                <dt>SMS this month</dt>
                <dd data-testid="sms-usage">
                  <span className="mono"><CountUp value={detail.smsUsage.used} format={(n) => String(Math.round(n))} /> / {detail.smsUsage.limit}</span>
                  {detail.smsUsage.fellBack > 0 && <span className="muted small"> ({detail.smsUsage.fellBack} by e-mail)</span>}
                </dd>
              </>
            )}
            <Row label="Created" value={`${fmtDate(t.createdAt)}`} />
            <Row label="Features" value={Object.entries(contractFeatures(t.entitlements.features)).filter(([, on]) => on).map(([k]) => featureLabel(k)).join(", ")} />
            <Row label="Users" value={String(detail.userCount)} />
            {detail.onboarding && detail.onboarding.status !== "SUCCEEDED" && (
              <Row label="Setup run" value={`${detail.onboarding.status} · ${fmtDate(detail.onboarding.startDate)}`} />
            )}
          </dl>
        </Card>
        <SetupCard tenant={t} />
      </div>
      <Card title="Company" saved={saved} actions={!editing && t.status !== "purged" && <button className="btn btn--ghost" onClick={() => { setF(initial()); setBase(live); setEditing(true); }}>Edit</button>}>
        {!editing ? (
          <CompanyRows rows={[
            ...fields.map(([k, label]): [string, string | null | undefined] => [label, t[k] as string]),
            ["Address", t.address && `${t.address.street}, ${formatPostalCode(t.address.postalCode)} ${t.address.city}`],
            ["Notes", t.notes],
          ]} />
        ) : (
          <form onSubmit={save} noValidate>
            <ErrorNotice error={a.error} />
            <div className="grid">
              {fields.map(([k, label, hint]) => (
                <Field key={k} label={label} required={k === "name" || k === "ownerName" || k === "ownerEmail"} changed={k !== "vatNumber" && dirty.changed(k)}
                       note={k === "vatNumber" ? undefined : note(k)}
                       tip={k === "orgNumber" ? "10 digits, the dash is added for you" : k === "vatNumber" ? "SE + org. number + 01, filled in from the org. number" : hint}
                       error={a.fields[k] ?? (f[k] === ((t[k] as string) ?? "") ? failure[k] : undefined) ?? (k === "orgNumber" ? orgNumberProblem(f.orgNumber) : undefined)}>
                  {k === "contactPhone" || k === "ownerPhone" ? (
                    <PhoneInput id={`e-${k}`} className="input" value={f[k]} onChange={(v) => setF({ ...f, [k]: v })} />
                  ) : k === "orgNumber" ? (
                    <input className="input mono" inputMode="numeric" maxLength={11} placeholder="556677-8899" value={f[k]}
                           onChange={(e) => setF({ ...f, orgNumber: formatOrgNumber(e.target.value) })} />
                  ) : k === "vatNumber" ? (
                    <input className="input mono" value={vatPreview(f.orgNumber)} readOnly tabIndex={-1} placeholder="SE··········01" />
                  ) : (
                    <input id={`e-${k}`} className="input" type={k.endsWith("mail") || k === "ownerEmail" ? "email" : undefined} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
                  )}
                </Field>
              ))}
              <Field label="Street" changed={dirty.changed("street")} error={a.fields["address.street"]} note={note("street")}><input className="input" value={f.street} onChange={(e) => setF({ ...f, street: e.target.value })} /></Field>
              <Field label="Postal code" changed={dirty.changed("postalCode")} error={a.fields["address.postalCode"]} note={note("postalCode")}><input className="input mono" {...POSTAL_CODE_INPUT} value={f.postalCode} onChange={(e) => setF({ ...f, postalCode: formatPostalCode(e.target.value) })} /></Field>
              <Field label="City" changed={dirty.changed("city")} error={a.fields["address.city"]} note={note("city")}><input className="input" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
              <Field label="Internal notes" wide changed={dirty.changed("notes")} error={a.fields.notes} note={note("notes")}><textarea className="input" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
            </div>
            <SaveBar label={t.status === "provisioning_failed" ? "Save and retry setup" : "Save"} busy={a.busy}
                     dirty={dirty.dirty} allowClean={t.status === "provisioning_failed"} failed={!!a.error}
                     onDiscard={() => { setF(dirty.base); a.setError(null); }} onCancel={() => setEditing(false)} />
          </form>
        )}
      </Card>
    </div>
  );
}

/** Invoices, payments, printers and website at a glance: each a pill that opens its tab, loading on its own. */
function Health({ tenant: t, goTab }: { tenant: Tenant; goTab: (tab: Tab) => void }) {
  const billing = useLoad(() => api.billing(t.tenantId), [t.tenantId]);
  const printers = useLoad(() => api.tenantPrinters(t.tenantId), [t.tenantId]);
  const site = useLoad(() => api.site(t.tenantId), [t.tenantId]);
  const pill = (label: string, tab: Tab, load: { data: unknown; error: unknown }, content: () => ReactNode, extra?: ReactNode) => (
    <>
      <dt>{label}</dt>
      <dd>
        <button type="button" className="health" onClick={() => goTab(tab)}>
          {load.data ? content() : load.error ? <span className="status status--unknown">Not loaded</span>
            : <span className="muted" role="status" aria-label={`Loading ${label.toLowerCase()}`}>…</span>}
        </button>
        {extra}
      </dd>
    </>
  );
  const badge = (tone: string, text: string) => <span className={`status status--${tone}`}>{text}</span>;
  return (
    <>
      {pill("Invoices", "Billing", billing, () => {
        const i = customerInvoices(billing.data?.invoices?.map((x) => ({ ...x, daysLate: x.daysLate ?? 0 })) ?? []);
        if (i.state === "overdue") return badge("invoice-overdue", `Overdue ${i.daysLate} ${i.daysLate === 1 ? "day" : "days"}`);
        return i.state === "open" ? badge("invoice-open", `${i.open} open`) : i.state === "paid" ? badge("invoice-paid", "Paid") : badge("none", "None yet");
      })}
      {pill("Payments", "Payments", { data: t, error: null }, () => t.stripe?.chargesEnabled ? badge("ready", "Ready")
        : t.stripe?.accountId ? badge("creating", "Stripe setup not finished") : badge("none", "No Stripe account yet"))}
      {pill("Printers", "Locations", printers, () => (
        <PrinterBadge status={printers.data?.status ?? "none"} offline={printers.data?.locations?.flatMap((l) => l.printers ?? []).filter((p) => !p.online).length} />
      ))}
      {pill("Website", "Website", site, () => {
        const w = site.data!;
        return w.enabled ? <Status value={w.status} /> : badge("slug_only", "Shared site");
      }, t.primaryDomain && <div className="muted small">{t.primaryDomain}</div>)}
    </>
  );
}

function Row({ label, value }: { label: string; value?: string | null }) {
  return (<><dt>{label}</dt><dd>{value || <span className="muted dl-empty">-</span>}</dd></>);
}

/** The company's facts. With four or more not filled in, the filled ones are
 * listed and the rest fold into one quiet row ("6 empty", with Edit) that
 * opens in place (owner plan 2026-12-14): the card reads as "not filled in
 * yet", not as broken. */
export function CompanyRows({ rows }: { rows: [string, string | null | undefined][] }) {
  const [open, setOpen] = useState(false);
  const empty = rows.filter(([, v]) => !v);
  const fold = empty.length >= 4 && !open;
  const shown = fold ? rows.filter(([, v]) => !!v) : rows;
  return (
    <dl className="dl">
      {shown.map(([label, value]) => (
        <Fragment key={label}>
          <dt className={open && !value ? "dl-reveal" : undefined}>{label}</dt>
          <dd className={open && !value ? "dl-reveal" : undefined}>{value || <span className="muted dl-empty">-</span>}</dd>
        </Fragment>
      ))}
      {empty.length >= 4 && (
        <dt className="dl-fold-row">
          {/* stays in place when opened, so keyboard focus keeps its spot */}
          <button type="button" className="dl-fold" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Hide empty" : `${empty.length} empty`}
            <svg className="dl-fold__chev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
                 strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6.5 9.5L12 15l5.5-5.5" /></svg>
          </button>
        </dt>
      )}
    </dl>
  );
}

// ----------------------------------------------------------------- locations
function Locations({ detail, onChanged, goPlan }: { detail: TenantDetail; onChanged: () => void; goPlan: () => void }) {
  const t = detail.tenant;
  const [edit, setEdit] = useState<Location | "new" | null>(null);
  const [del, setDel] = useState<Location | null>(null);
  const [saved, flashSaved] = useFlash();
  const [savedLabel, setSavedLabel] = useState("Saved");
  const changed = (label: string) => { setSavedLabel(label); flashSaved(); onChanged(); };
  const atLimit = t.locationCount >= t.entitlements.maxLocations;
  const purged = t.status === "purged";
  return (
    <Card title={`Locations - ${t.locationCount} of ${t.entitlements.maxLocations}`} saved={saved} savedLabel={savedLabel}
          actions={!purged && <button className="btn btn--primary" onClick={() => setEdit("new")}>+ Add location</button>}>
      {atLimit && !purged && (
        <Notice kind="warn">
          The plan's limit is reached. Adding a location will offer to raise the limit by one - or change the plan in <button className="link" onClick={goPlan}>Plan</button>.
        </Notice>
      )}
      <div className="table-fold">
      <table className="table table--fold locations-table">
        <thead><tr><th>Name</th><th>Address</th><th>Contact</th><th>Stripe override</th><th /></tr></thead>
        <tbody>
          {detail.locations.map((l) => (
            <tr key={l.locationId}>
              <td className="strong cell-title">{l.name}<div className="muted small mono">{l.locationId}</div></td>
              <td className="cell-stack" data-label="Address">{l.address}</td>
              <td className="small cell-stack" data-label="Contact">
                {l.phone && <span className="one-line one-line--cap" title={l.phone}>{l.phone}</span>}
                {l.email && <span className="one-line one-line--cap" title={l.email}>{l.email}</span>}
                {!l.phone && !l.email && <span className="muted">-</span>}
              </td>
              <td className="small mono" data-label="Stripe override">{l.stripeAccountId ?? <span className="muted">tenant's</span>}</td>
              <td className="right">
                {!purged && <span className="row-actions">
                  <button className="btn btn--ghost btn--small" onClick={() => setEdit(l)}>Edit</button>
                  <button className="btn btn--ghost btn--small danger" onClick={() => setDel(l)}>Delete</button>
                </span>}
              </td>
            </tr>
          ))}
          {detail.locations.length === 0 && <tr><td colSpan={5} className="empty">No locations yet.</td></tr>}
        </tbody>
      </table>
      </div>
      {edit && <LocationModal tenant={t} location={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); changed(edit === "new" ? "Added" : "Saved"); }} />}
      {del && <DeleteLocationModal tenant={t} location={del} onClose={() => setDel(null)} onDone={() => { setDel(null); changed("Deleted"); }} />}
    </Card>
  );
}

function LocationModal({ tenant, location, onClose, onSaved }: { tenant: Tenant; location: Location | null; onClose: () => void; onSaved: () => void }) {
  const initial: LocationInput = {
    name: location?.name ?? "", address: location?.address ?? "", phone: location?.phone ?? "",
    email: location?.email ?? "", stripeAccountId: location?.stripeAccountId ?? "",
  };
  const [f, setF] = useState<LocationInput>(initial);
  const a = useAction();
  const dirty = useDirty(f, initial);
  const close = () => { if (!dirty.dirty || window.confirm("Close without saving?")) onClose(); };
  const [needsRaise, setNeedsRaise] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (location) {
      const patch: Record<string, string> = {};
      (Object.keys(f) as (keyof LocationInput)[]).forEach((k) => {
        if ((f[k] ?? "") !== ((location[k] as string) ?? "")) patch[k] = f[k] ?? "";
      });
      if (!Object.keys(patch).length) return onClose();
      if (await a.run(() => api.updateLocation(tenant.tenantId, location.locationId, patch))) onSaved();
      return;
    }
    const res = await a.run(() => api.createLocation(tenant.tenantId, compact(f) as LocationInput));
    if (res) onSaved();
  }

  async function raiseAndAdd() {
    const res = await a.run(async () => {
      await api.setPlan(tenant.tenantId, {
        planId: tenant.planId,
        overrides: { maxLocations: tenant.entitlements.maxLocations + 1, features: contractFeatures(tenant.entitlements.features),
                     ...(tenant.entitlements.limits ? { limits: contractLimits(tenant.entitlements.limits) } : {}) },
      });
      return api.createLocation(tenant.tenantId, compact(f) as LocationInput);
    });
    if (res) onSaved();
  }

  useEffect(() => {
    if (a.error instanceof ApiError && a.error.code === "plan_limit_reached") setNeedsRaise(true);
  }, [a.error]);

  return (
    <Modal title={location ? `Edit ${location.name}` : "Add location"} onClose={close}>
      <form onSubmit={save} noValidate>
        {needsRaise ? (
          <Notice kind="warn">
            {tenant.name} is on {tenant.entitlements.maxLocations} location(s). Raise the limit to {tenant.entitlements.maxLocations + 1} and add this one?
            <div className="row">
              <button type="button" className="btn btn--primary btn--small" disabled={a.busy} onClick={raiseAndAdd}>Raise limit and add</button>
            </div>
          </Notice>
        ) : <ErrorNotice error={a.error} />}
        <div className="grid">
          <Field label="Name" required changed={!!location && dirty.changed("name")} error={a.fields.name}><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
          <Field label="Address" required changed={!!location && dirty.changed("address")} error={a.fields.address}><input className="input" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
          <Field label="Phone" changed={!!location && dirty.changed("phone")} error={a.fields.phone}><PhoneInput className="input" value={f.phone ?? ""} onChange={(v) => setF({ ...f, phone: v })} /></Field>
          <Field label="Email" changed={!!location && dirty.changed("email")} error={a.fields.email}><input className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Separate Stripe account" wide changed={!!location && dirty.changed("stripeAccountId")} error={a.fields.stripeAccountId}
                 hint="Only for a different company. Empty = the customer's account.">
            <input className="input mono" value={f.stripeAccountId} onChange={(e) => setF({ ...f, stripeAccountId: e.target.value })} placeholder="acct_…" />
          </Field>
        </div>
        <SaveBar label={location ? "Save" : "Add location"} busy={a.busy} dirty={dirty.dirty} failed={!!a.error && !needsRaise}>
          <button type="button" className="btn btn--ghost" onClick={close}>Cancel</button>
        </SaveBar>
      </form>
    </Modal>
  );
}

function DeleteLocationModal({ tenant, location, onClose, onDone }: { tenant: Tenant; location: Location; onClose: () => void; onDone: () => void }) {
  const [typed, setTyped] = useState("");
  const a = useAction();
  return (
    <Modal title={`Delete ${location.name}?`} onClose={onClose}>
      <p>The location disappears from the admin app and the website, and frees a slot in the plan. Its menu, reservations and orders stay stored but are no longer reachable. This can't be undone.</p>
      <Field label={`Type "${location.name}" to confirm`}><input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} /></Field>
      <ErrorNotice error={a.error} />
      <ModalActions>
        <button className="btn btn--ghost" onClick={onClose}>Cancel</button>
        <SaveButton kind="danger" type="button" label="Delete location" busy={a.busy} busyLabel="Deleting…" disabled={typed !== location.name}
                    onClick={async () => { if (await a.run(() => api.deleteLocation(tenant.tenantId, location.locationId))) onDone(); }} />
      </ModalActions>
    </Modal>
  );
}

// ---------------------------------------------------------------------- plan
export function PlanTab({ tenant, onSaved }: { tenant: Tenant; onSaved: () => void }) {
  const plans = useLoad(() => api.plans());
  const [planId, setPlanId] = useState(tenant.planId);
  const [maxLocations, setMax] = useState(tenant.entitlements.maxLocations);
  // Contract keys only: a retired key (terminal) would make the form look changed from the start.
  const [features, setFeatures] = useState(() => contractFeatures(tenant.entitlements.features));
  // Every contract limit as input text: the plan's, or the tenant's own (incl. overrides).
  const limitsOf = (p?: { limits?: Tenant["entitlements"]["limits"] }) =>
    Object.fromEntries(LIMIT_KEYS.map((k) => [k, limitValue(k, p?.limits)])) as Record<LimitKey, string>;
  const [limits, setLimits] = useState(limitsOf(tenant.entitlements));
  const ownPrice = tenant.billing?.priceSek;
  const [price, setPrice] = useState(ownPrice != null ? String(ownPrice) : "");
  // The Free plan's period: as saved, or 3 months for a new one (the plan after it to pick).
  const onFree = tenant.planId === FREE_PLAN_ID;
  const savedFree = onFree ? savedFreeForm(tenant.billing) : null;
  const [free, setFree] = useState(() => savedFree ?? newFreeForm());
  const isFree = planId === FREE_PLAN_ID;
  // A preset counts from the day Free began (or today, onto Free); an unchanged one keeps its saved end.
  const freeStart = onFree && tenant.billing?.freeSince ? tenant.billing.freeSince : stockholmToday();
  const freeUntil = formUntil(free, freeStart, savedFree);
  const [tried, setTried] = useState(false);
  const freeErrs = isFree && tried ? freeProblems(free, price) : {};
  const a = useAction();
  const plan = plans.data?.find((p) => p.planId === planId);
  const current = plans.data?.find((p) => p.planId === tenant.planId);
  // On Free the price field is the price after it: own, else the next plan's.
  const thenPlan = plans.data?.find((p) => p.planId === free.thenPlanId);
  const savedThen = plans.data?.find((p) => p.planId === savedFree?.thenPlanId);
  const priceText = (p?: { priceSek?: number | null }) => (p?.priceSek != null ? String(p.priceSek) : "");
  // What is saved: the tenant's plan, limits (incl. overrides) and price (own, else the plan's).
  const savedPrice = ownPrice != null ? String(ownPrice) : priceText(onFree ? savedThen : current);
  const dirty = useDirty(
    { planId, maxLocations, features, price, ...limits, ...(isFree ? { freePreset: free.preset ?? "", freeThen: free.thenPlanId } : {}) },
    { planId: tenant.planId, maxLocations: tenant.entitlements.maxLocations, features: contractFeatures(tenant.entitlements.features),
      price: savedPrice, ...limitsOf(tenant.entitlements),
      ...(isFree ? { freePreset: savedFree?.preset ?? "", freeThen: savedFree?.thenPlanId ?? "" } : {}) },
  );

  // Layout effect: when the plans arrive the price must be in place before the
  // screen (and Save plan) shows, or the form looks changed for one frame.
  useLayoutEffect(() => {
    // Back on the current plan: show the tenant's real limits (incl. overrides)
    // and own price; another plan: start from that plan's defaults.
    if (planId === tenant.planId) {
      setMax(tenant.entitlements.maxLocations);
      setFeatures(contractFeatures(tenant.entitlements.features));
      setLimits(limitsOf(tenant.entitlements));
      setPrice(ownPrice != null ? String(ownPrice) : priceText(plan?.free ? thenPlan : plan));
    } else if (plan) {
      // Onto Free: never below the locations in use (Free has no fixed limit).
      setMax(plan.free ? Math.max(defaultLocations(plan), tenant.locationCount) : defaultLocations(plan));
      setFeatures(contractFeatures(plan.features));
      setLimits(limitsOf(plan));
      // Onto Free: the own price stays as the price after it.
      setPrice(plan.free ? (ownPrice != null ? String(ownPrice) : priceText(thenPlan)) : priceText(plan));
    }
  }, [planId, plan]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(force = false) {
    setTried(true);
    if (isFree && Object.keys(freeProblems(free, price)).length) return;
    const overrides: Record<string, unknown> = {};
    // On Free the number is always sent, so the api records it as chosen (billing.freeLocationsChosen).
    if (plan && (plan.free || maxLocations !== plan.maxLocations)) overrides.maxLocations = maxLocations;
    const changed = plan ? Object.fromEntries(Object.entries(contractFeatures(features)).filter(([k, v]) => plan.features[k] !== v)) : {};
    if (Object.keys(changed).length) overrides.features = changed;
    // An emptied field is no override (Number("") would save 0): the plan's value applies.
    const emptied = LIMIT_KEYS.filter((k) => limits[k].trim() === "");
    const changedLimits = plan ? LIMIT_KEYS.filter((k) => !emptied.includes(k) && limits[k] !== limitValue(k, plan.limits)) : [];
    if (changedLimits.length) overrides.limits = Object.fromEntries(changedLimits.map((k) => [k, Number(limits[k])]));
    const body: Parameters<typeof api.setPlan>[1] = { planId, overrides, force };
    if (isFree) body.free = freeInput(free);
    // Emptied: the plan's price (left out, the api keeps the customer's own).
    body.priceSek = price !== "" ? Number(price) : null;
    if (await a.run(() => api.setPlan(tenant.tenantId, body))) {
      dirty.markSaved();
      if (plan && emptied.length) setLimits((now) => ({ ...now, ...Object.fromEntries(emptied.map((k) => [k, limitValue(k, plan.limits)])) }));
      onSaved();
    }
  }
  const belowCount = a.error instanceof ApiError && a.error.code === "below_location_count";
  /** Back to what is saved: the plan, its limits, price and Free period. */
  function discard() {
    setPlanId(tenant.planId);
    setMax(tenant.entitlements.maxLocations);
    setFeatures(contractFeatures(tenant.entitlements.features));
    setLimits(limitsOf(tenant.entitlements));
    setPrice(savedPrice);
    setFree(savedFree ?? newFreeForm());
    setTried(false);
    a.setError(null);
  }

  return (
    <Card title="Plan & limits" info={`Limits take effect immediately, e.g. a customer opening a second restaurant: raise Locations, then add the location. A changed plan or price is invoiced from the next month; the paid month stays as it is. Onto or off Free applies from that day.`}>
      {tenant.status === "purged" && <Notice kind="info">Data deleted: nothing can be changed.</Notice>}
      <fieldset className="fieldset-plain" disabled={tenant.status === "purged"}>
      <div className="plans">
        {(plans.data ?? []).map((p) => (
          <PlanCard key={p.planId} plan={p} name="tenant-plan" on={planId === p.planId}
                    changed={planId === p.planId && dirty.changed("planId")} onChange={() => setPlanId(p.planId)} />
        ))}
      </div>
      {isFree && (
        <FreeFields value={free} plans={plans.data ?? []} until={freeUntil}
                    onChange={(next) => {
                      // A price that was the next plan's (or none) follows the next plan.
                      const nextThen = plans.data?.find((p) => p.planId === next.thenPlanId);
                      if (next.thenPlanId !== free.thenPlanId && (price === "" || price === priceText(thenPlan))) setPrice(priceText(nextThen));
                      setFree(next);
                    }}
                    errors={{ preset: a.fields["free.preset"] ?? a.fields["free.until"],
                              thenPlanId: freeErrs.thenPlanId ?? a.fields["free.thenPlanId"], price: freeErrs.price ?? a.fields.priceSek }}
                    changed={{ thenPlanId: dirty.changed("freeThen"), price: dirty.changed("price") }}
                    price={{ value: price, onChange: setPrice }} />
      )}
      <div className="grid">
        <LocationStepper value={maxLocations} onChange={setMax} changed={dirty.changed("maxLocations")}
                         error={a.fields["overrides.maxLocations"]} hint={`In use: ${tenant.locationCount}`} />
        {!isFree && (
          <Field label="Monthly price, SEK ex VAT" changed={dirty.changed("price")} error={a.fields.priceSek}>
            <input className="input mono" type="number" min={0} step={1} value={price} onChange={(e) => setPrice(e.target.value)} />
          </Field>
        )}
        {LIMIT_KEYS.map((k) => (
          <Field key={k} label={LIMIT_LABELS[k]} changed={dirty.changed(k)} error={a.fields[`overrides.limits.${k}`]}>
            <input className="input" type="number" min={LIMITS[k].min} max={LIMITS[k].max} step={1} value={limits[k]}
                   onChange={(e) => setLimits({ ...limits, [k]: e.target.value })} />
          </Field>
        ))}
        <div className={`field field--wide${dirty.changed("features") ? " field--changed" : ""}`}>
          <div className="features__head">
            <span className="field__label">Features</span>
            <SelectAllFeatures keys={featureKeys()} features={features} onChange={setFeatures} />
          </div>
          <FeatureList keys={featureKeys()} checked={features} onToggle={(k, on) => setFeatures({ ...features, [k]: on })}
                       changed={(k) => !!features[k] !== !!tenant.entitlements.features[k]} />
        </div>
      </div>
      </fieldset>
      {belowCount ? (
        <Notice kind="warn">
          {errorMessage(a.error)}
          <div className="row"><SaveButton kind="danger" small type="button" label="Apply anyway" busy={a.busy} onClick={() => void save(true)} /></div>
        </Notice>
      ) : <ErrorNotice error={a.error} />}
      {tenant.status !== "purged" && <SaveBar label="Save plan" busy={a.busy} done={a.done} dirty={dirty.dirty} disabled={!plan} failed={!!a.error && !belowCount}
               onSave={() => void save()} onDiscard={discard} />}
    </Card>
  );
}

// ------------------------------------------------------------------ payments
function Payments({ tenant, onChanged, stripeParam }: { tenant: Tenant; onChanged: () => void; stripeParam: string | null }) {
  const s = tenant.stripe ?? {};
  const link = useAction();
  const sync = useAction();
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (stripeParam === "return" && s.accountId) void sync.run(() => api.stripeSync(tenant.tenantId)).then(() => onChanged());
  }, [stripeParam]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Card title="Stripe (Connect)" info="The restaurant gets its own Stripe account connected to your platform account: they're the merchant, money goes to them, and they see everything in their own Stripe dashboard. No keys are exchanged. What's left after setup is Stripe's identity and bank details form, which the owner fills in from their admin app (Settings → Payments) or via a link from here.">
      {stripeParam === "refresh" && <Notice kind="warn">That onboarding link expired - create a new one.</Notice>}
      <dl className="dl">
        <Row label="Connected account" value={s.accountId} />
        <Row label="Details submitted" value={s.accountId ? (s.detailsSubmitted ? "Yes" : "No") : undefined} />
        <Row label="Can take payments" value={s.accountId ? (s.chargesEnabled ? "Yes" : "Not yet") : undefined} />
        <Row label="Payouts" value={s.accountId ? (s.payoutsEnabled ? "Enabled" : "Paused") : undefined} />
        <Row label="Stripe still needs" value={s.requirementsDue?.length ? s.requirementsDue.join(", ") : undefined} />
        <Row label="Last updated" value={s.updatedAt ? fmtDate(s.updatedAt) : undefined} />
      </dl>
      {s.disconnected && <Notice kind="error">The restaurant disconnected your platform in Stripe. Payments are off until they reconnect.</Notice>}
      {!s.accountId && <Notice kind="info">The connected account is created by the setup run{tenant.status === "provisioning" ? " - in progress" : ""}.</Notice>}
      <ErrorNotice error={link.error ?? sync.error} />
      {url && (
        <Notice kind="ok">
          Onboarding link (expires within minutes - open it now, or share on a call):
          <div className="copy"><input className="input mono" readOnly value={url} onFocus={(e) => e.target.select()} />
            <CopyButton text={url} />
            <a className="btn btn--small" href={url} target="_blank" rel="noreferrer">Open</a></div>
        </Notice>
      )}
      <div className="row">
        <SaveButton type="button" label="Create onboarding link" busy={link.busy} busyLabel="Creating…" done={link.done} doneLabel="Link ready"
                    disabled={!s.accountId} onClick={async () => { const r = await link.run(() => api.stripeLink(tenant.tenantId)); if (r) setUrl(r.url); }} />
        <SaveButton kind="ghost" type="button" label="Check status with Stripe" busy={sync.busy} busyLabel="Checking…" done={sync.done} doneLabel="Status updated"
                    disabled={!s.accountId} onClick={async () => { if (await sync.run(() => api.stripeSync(tenant.tenantId))) onChanged(); }} />
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------- domains
const ZONE_BUSY = ["creating_zone", "registered", "transferred_in", "attaching", "removing"];
const ZONE_WAITING = ["registering", "awaiting_verification", "awaiting_owner_approval", "transferring",
  "awaiting_nameservers", "blocked_dnssec", "awaiting_records"];
const DEV_WAITING = ["waiting_for_prod", "mounting", "awaiting_dev_record"];

function zoneWaiting(z: Zone) {
  return ZONE_WAITING.includes(z.status) || (z.status === "live" && DEV_WAITING.includes(z.devStatus ?? ""));
}

const MODE_LABEL: Record<Zone["mode"], string> = {
  register: "Bought", transfer_in: "Moved to Booqy", connect: "Name servers", records: "DNS records", transfer: "Connected",
};

/** The Simulate buttons a simulated order (dev console) offers in its current state. */
function simEvents(z: Zone): SimulateEvent[] {
  if (z.status === "live" || z.status === "removed") return [];
  if (z.mode === "register" && ["registering", "awaiting_verification"].includes(z.status)) return ["approve"];
  if (z.mode === "transfer_in" && ["awaiting_owner_approval", "awaiting_verification", "transferring"].includes(z.status)) return ["approve", "reject", "expire"];
  if (z.mode === "records" && z.status === "awaiting_records") return ["records_added", "expire"];
  if (z.mode === "connect" && ["awaiting_nameservers", "blocked_dnssec"].includes(z.status)) return ["ns_switched"];
  return [];
}

const SIM_LABEL: Record<SimulateEvent, string> = {
  approve: "Approve", reject: "Reject", expire: "Expire", records_added: "Records added", ns_switched: "Name servers switched",
};

export function Domains({ detail, onChanged }: { detail: TenantDetail; onChanged: () => void }) {
  const t = detail.tenant;
  const [wizard, setWizard] = useState<null | { path?: "move"; domain?: string }>(null);
  const [transfer, setTransfer] = useState<string | null>(null);
  const remove = useAction();
  const [confirm, confirmDialog] = useConfirm();
  const zones = detail.zones.filter((z) => z.status !== "removed");
  const removed = detail.zones.filter((z) => z.status === "removed");
  return (
    <div className="stack">
      <Card title="Own domains" info="Bought, moved to Booqy, or kept at their registrar. Live: the site answers on the domain; www and the slug address 301 to it; dev.<domain> is the dev site."
            actions={<button className="btn btn--primary" onClick={() => setWizard({})}>Add domain</button>}>
        {zones.length === 0 && <p className="empty">None yet. <button className="link" onClick={() => setWizard({})}>Add a domain</button></p>}
        <div className="zones">
          {zones.map((z) => (
            <ZoneCard key={z.domain} tenant={t} zone={z} onChanged={onChanged}
                      onTransfer={() => setTransfer(z.domain)} onMoveAgain={() => setWizard({ path: "move", domain: z.domain })} />
          ))}
        </div>
        {removed.length > 0 && <p className="small muted">Removed: {removed.map((z) => z.domain).join(", ")}</p>}
        {zones.some((z) => z.status === "live") && (
          <p className="small muted">Live domains (and www.) go in Turnstile's hostname list in Cloudflare.</p>
        )}
      </Card>
      <Card title="Website hostnames" saved={remove.done} savedLabel="Removing" actions={t.status === "active" && <RerunSetup tenant={t} running={detail.onboarding?.status === "RUNNING"} onDone={onChanged} />}>
        {t.status === "active" && !detail.domains.some((d) => d.kind === "platform") && (
          <Notice kind="info">
            No {PLATFORM_DOMAIN ? <span className="mono">{t.slug}.{PLATFORM_DOMAIN}</span> : "platform"} address yet - this
            customer was set up before platform addresses were switched on. <strong>Re-run setup</strong> adds it.
          </Notice>
        )}
        <table className="table">
          <thead><tr><th>Hostname</th><th>Type</th><th>Status</th><th /></tr></thead>
          <tbody>
            {detail.domains.map((d) => {
              const ofOrder = zones.some((z) => z.status !== "removed" && (d.domain === z.domain || d.domain === `www.${z.domain}`));
              return (
                <tr key={d.domain}>
                  <td className="strong cell-title">{d.domain} {d.primary && <span className="tag">primary</span>}
                    {d.lastError && <div className="small error-text"><Reason text={d.lastError} fallback="This domain didn't connect. This is Booqy's fault." /></div>}</td>
                  <td data-label="Type">{d.kind === "platform" ? "Platform" : "Restaurant's own"}</td>
                  <td className="cell-badge"><Status value={d.status} /></td>
                  <td className="right">{d.kind === "custom" && d.status !== "removing" && !ofOrder && (
                    <button className="btn btn--ghost btn--small danger" disabled={remove.busy}
                            onClick={async () => {
                              if (await confirm({ title: `Remove ${d.domain}?`, body: "The site stops answering on it.", action: "Remove domain", danger: true }) &&
                                  await remove.run(() => api.removeDomain(t.tenantId, d.domain))) onChanged();
                            }}>Remove</button>
                  )}</td>
                </tr>
              );
            })}
            {detail.domains.length === 0 && <tr><td colSpan={4} className="empty">No hostnames yet - they appear here once a domain is attached.</td></tr>}
          </tbody>
        </table>
        <ErrorNotice error={remove.error} />
      </Card>
      {wizard && <DomainWizard tenant={t} onClose={() => setWizard(null)} onChanged={onChanged}
                               initial={wizard.path ? { path: wizard.path, domain: wizard.domain } : undefined} />}
      {transfer && <TransferModal tenant={t} domain={transfer} onClose={() => setTransfer(null)} onDone={onChanged} />}
      {confirmDialog}
    </div>
  );
}

/** One own domain: how it came in, where it stands, who acts, and its actions. */
function ZoneCard({ tenant, zone: z, onChanged, onTransfer, onMoveAgain }: {
  tenant: Tenant; zone: Zone; onChanged: () => void; onTransfer: () => void; onMoveAgain: () => void;
}) {
  const act = useAction();
  const notify = useAction();
  const [confirm, confirmDialog] = useConfirm();
  const [code, setCode] = useState<string | null>(null);
  const [sim, setSim] = useState<SimulateEvent | "">("");
  const id = tenant.tenantId;
  const run = async (fn: () => Promise<unknown>) => { if (await act.run(fn)) onChanged(); };
  const events = z.simulated && !isProd() ? simEvents(z) : [];
  const checkable = zoneWaiting(z);
  return (
    <section className="zone" aria-label={z.domain}>
      <div className="zone__head">
        <div className="zone__name">
          <strong className="mono">{z.canonicalHost ?? z.domain}</strong>
          {z.simulated && <span className="tag">simulated</span>}
          <div className="small muted">{MODE_LABEL[z.mode] ?? z.mode}
            {z.mode === "register" && z.price && <> · {money(z.price)}, then {money(z.renewalPrice)}/yr</>}
            {z.importedRecords !== undefined && <> · {z.importedRecords} records copied</>}
            {" · "}Registrar: {z.registrar === "route53" ? "Booqy" : "theirs"}
            {z.expiresAt && <> · renews {fmtDate(z.expiresAt)}{z.autoRenew === false && " (auto-renew off)"}</>}</div>
        </div>
        <div className="zone__status">
          <Status value={z.status} />
          {z.status === "live" && z.devStatus && z.devStatus !== "live" && (
            <div className="small">dev: <Status value={z.devStatus} /></div>
          )}
        </div>
      </div>
      {z.statusDetail && <p className="small muted">{z.statusDetail}</p>}
      {z.status === "live" && (
        <dl className="dl zone__hosts">
          <dt>Site</dt><dd className="mono">{z.canonicalHost}</dd>
          {(z.aliasHosts ?? []).length > 0 && <><dt>301 to it</dt><dd className="mono">{z.aliasHosts!.join(", ")} + slug address</dd></>}
          {z.devHost && <><dt>Dev</dt><dd className="mono">{z.devHost}</dd></>}
        </dl>
      )}
      {z.lastError && (
        <Notice kind={z.who === "restaurant" ? "warn" : "error"}>
          <strong>{whoActs(z.who === "restaurant" ? "restaurant" : "booqy")}:</strong> <Reason text={withoutWho(z.lastError)} fallback="This domain step stopped. Try again, or copy the details so we can fix it." />
        </Notice>
      )}
      {z.devError && <p className="small error-text">Dev site: <Reason text={z.devError} fallback="The dev site didn't connect." /></p>}
      {z.supportCase && <SupportCaseBox domain={z.domain} tenantId={id} supportCase={z.supportCase} />}
      {z.transfer?.supportCase && <SupportCaseBox domain={z.domain} tenantId={id} supportCase={z.transfer.supportCase} />}
      {z.transfer && z.transfer.status !== "transferred" && (
        <p className="small">Transfer: <Status value={z.transfer.status} /> {z.transfer.statusDetail}
          {z.transfer.error && <span className="error-text"> <Reason text={z.transfer.error} fallback="The move stopped." /></span>}</p>
      )}
      {z.records && ["awaiting_records", "records_timeout"].includes(z.status) && <RecordsTable records={z.records} />}
      {z.status === "awaiting_nameservers" && z.nameServers && <NameServerBox domain={z.domain} nameServers={z.nameServers} />}
      {z.restaurantSteps && <RestaurantText text={z.restaurantSteps} />}
      {code && <Notice kind="info">Transfer code (shown once): <span className="mono strong">{code}</span></Notice>}
      <ErrorNotice error={act.error ?? notify.error} />
      <div className="row-actions zone__actions">
        {checkable && <SaveButton kind="ghost" small type="button" busy={act.busy} busyLabel="Checking…" label="Check now"
                                  onClick={() => void run(() => api.checkZone(id, z.domain))} />}
        {z.canRetry && <SaveButton kind="ghost" small type="button" busy={act.busy} busyLabel="Retrying…"
                                   label={z.status === "live" ? "Retry dev" : "Retry"} onClick={() => void run(() => api.retryZone(id, z.domain))} />}
        {z.canResubmit && <button type="button" className="btn btn--ghost btn--small" onClick={onMoveAgain}>Move again</button>}
        {z.restaurantSteps && <SaveButton kind="ghost" small type="button" busy={notify.busy} busyLabel="Sending…" done={notify.done} doneLabel="Sent"
                                          label="E-mail steps" onClick={() => void notify.run(() => api.notifyZone(id, z.domain))} />}
        {z.transferable && isProd() && <button type="button" className="btn btn--ghost btn--small" onClick={onTransfer}>Transfer to Booqy</button>}
        {z.registered && (
          <>
            <button type="button" className="btn btn--ghost btn--small" disabled={act.busy}
                    onClick={async () => { const r = await act.run(() => api.zoneAuthCode(id, z.domain, false)); if (r?.authCode) setCode(r.authCode); }}>Show transfer code</button>
            <button type="button" className="btn btn--ghost btn--small" disabled={act.busy}
                    onClick={() => void run(() => api.zoneAuthCode(id, z.domain, true))}>E-mail transfer code</button>
          </>
        )}
        {z.canRemove && (
          <button type="button" className="btn btn--ghost btn--small danger" disabled={act.busy}
                  onClick={async () => {
                    if (await confirm({ title: `Remove ${z.domain}?`, body: `Guests go back to the slug address; dev.${z.domain} leaves the dev site.`, action: "Remove domain", danger: true })) {
                      void run(() => api.removeZone(id, z.domain));
                    }
                  }}>Remove</button>
        )}
      </div>
      {events.length > 0 && (
        <div className="row sim-bar">
          <Select aria-label="Simulate" value={sim} onChange={(v) => setSim(v as SimulateEvent)} placeholder="Simulate…"
                  options={events.map((e) => ({ value: e, label: SIM_LABEL[e] }))} />
          <button type="button" className="btn btn--small" disabled={!sim || act.busy}
                  onClick={() => { if (sim) void run(() => api.simulateZone(id, z.domain, sim)); setSim(""); }}>Simulate</button>
        </div>
      )}
      {confirmDialog}
    </section>
  );
}

/**
 * Runs the onboarding workflow again for an active customer. Every step is
 * idempotent: it adds what is missing (the <slug> platform address, a new VAT
 * rate) and skips the rest - no second invite, no second Stripe account, and a
 * failed run never takes the customer offline.
 */
function RerunSetup({ tenant, running, onDone }: { tenant: Tenant; running: boolean; onDone: () => void }) {
  const a = useAction();
  const [confirm, confirmDialog] = useConfirm();
  return (
    <span className="row-actions">
      <SaveButton
        kind="ghost" small type="button" busy={a.busy} busyLabel="Starting…" done={a.done} doneLabel="Started"
        label={running ? "Setup running…" : "Re-run setup"}
        disabled={running}
        title="Adds anything missing from setup (like the platform address). No new invite, no new Stripe account."
        onClick={async () => {
          const ok = await confirm({
            title: `Re-run setup for ${tenant.name}?`, action: "Re-run setup",
            body: "Adds anything that's missing, like the platform address. It doesn't send a new invite, doesn't create another Stripe account and won't take the site offline.",
          });
          if (ok && (await a.run(() => api.retryOnboarding(tenant.tenantId)))) onDone();
        }}
      />
      {a.error != null && <ErrorNotice error={a.error} />}
      {confirmDialog}
    </span>
  );
}

// ------------------------------------------------------------------ activity
function Activity({ detail }: { detail: TenantDetail }) {
  const a = useAction();
  const nameOf = useOperatorNames();
  // What "Show more" fetched, below the newest rows, which the page itself keeps fresh.
  const [older, setOlder] = useState<{ rows: AuditEntry[]; next?: string | null } | null>(null);
  const newest = older ? detail.audit.filter((e) => e.at > older.rows[0].at) : detail.audit;
  const rows = [...newest, ...(older?.rows ?? [])];
  const next = older ? older.next : detail.auditNext;
  const more = async () => {
    const page = await a.run(() => api.tenantAudit(detail.tenant.tenantId, next!));
    if (page) setOlder({ rows: [...rows, ...page.audit], next: page.auditNext });
  };
  return (
    <Card title="Activity">
      <AuditTimeline rows={rows} nameOf={nameOf} locations={detail.locations} />
      <ErrorNotice error={a.error} />
      {next && (
        <div className="row timeline__more">
          <button type="button" className="btn btn--ghost" disabled={a.busy} onClick={() => void more()}>{a.busy ? "Loading…" : "Show more"}</button>
        </div>
      )}
    </Card>
  );
}

// ------------------------------------------------------- suspend or offboard
/** Restore works until purgeAt (none yet: until the next deletion run sets it). */
function restorable(t: Tenant): boolean {
  return t.status === "offboarded" && !t.purgeStartedAt && (!t.purgeAt || new Date(t.purgeAt).getTime() > Date.now());
}

/** Offboarding can fail or time out and stay "offboarding": it can be started again (a running one is left alone). */
function Offboarding({ tenant, onChanged }: { tenant: Tenant; onChanged: () => void }) {
  const a = useAction();
  const [running, setRunning] = useState(false);
  return (
    <Notice kind="info">
      Offboarding is running: this page updates by itself. If it got stuck, run it again.
      <div className="row">
        <SaveButton kind="ghost" small type="button" label="Run offboarding again" busy={a.busy} busyLabel="Starting…" done={a.done}
                    doneLabel={running ? "Still running" : "Started"}
                    onClick={async () => {
                      const r = await a.run(() => api.offboard(tenant.tenantId, tenant.slug));
                      if (r) { setRunning(!!r.alreadyRunning); onChanged(); }
                    }} />
      </div>
      <ErrorNotice error={a.error} />
    </Notice>
  );
}

export function Danger({ tenant, onChanged }: { tenant: Tenant; onChanged: () => void }) {
  const a = useAction();
  const [failed, setFailed] = useState<string[]>([]);
  const lifecycle = async (fn: () => Promise<unknown>) => {
    const r = (await a.run(fn)) as { failed?: string[] } | undefined;
    if (r) { setFailed(r.failed ?? []); onChanged(); }
  };
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [ask, askDialog] = useConfirm();
  const done = ["offboarding", "offboarded", "purged"].includes(tenant.status);
  if (done) {
    return (
      <div className="stack">
        {tenant.status === "offboarding" && <Offboarding tenant={tenant} onChanged={onChanged} />}
        {tenant.status === "offboarded" && <Restore tenant={tenant} onChanged={onChanged} />}
        {tenant.status !== "offboarding" && <DeleteCustomer tenant={tenant} onChanged={onChanged} />}
        <Slot id="tenant.offboard.personalliggare" props={{ tenantId: tenant.tenantId }} />
      </div>
    );
  }
  return (
    <div className="stack">
      <Card title={tenant.status === "suspended" ? "Resume" : "Suspend"} tone="danger" saved={a.done} savedLabel="Done">
        <ErrorNotice error={a.error} />
        {failed.length > 0 && (
          <Notice kind="warn">Some users weren't updated: {failed.join(", ")}. Press the button again.</Notice>
        )}
        {tenant.status === "suspended" ? (
          <>
            <p>Signs-in work again for every user that was active before the suspension. The website and online payments come back.</p>
            <div className="row">
              <SaveButton type="button" label="Resume customer" busy={a.busy} busyLabel="Working…" onClick={() => void lifecycle(() => api.resume(tenant.tenantId))} />
              <SaveButton kind="ghost" type="button" label="Re-apply suspension" busy={a.busy} busyLabel="Working…" onClick={() => void lifecycle(() => api.suspend(tenant.tenantId, reason))} />
            </div>
          </>
        ) : (
          <>
            <p>
              For unpaid invoices or abuse: every user is signed out and blocked and the website shows "unavailable".
              Nothing is deleted and nothing is archived; Resume undoes it at any time.
            </p>
            <Field label="Reason (kept in the activity log)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
            <SaveButton kind="danger" type="button" label="Suspend customer" busy={a.busy} busyLabel="Suspending…" disabled={tenant.status !== "active"}
                        onClick={async () => {
                          if (await ask({ title: `Suspend ${tenant.name}?`, body: "Every user is signed out and the website shows \"unavailable\". Resume undoes it.", action: "Suspend", danger: true }))
                            void lifecycle(() => api.suspend(tenant.tenantId, reason));
                        }} />
          </>
        )}
      </Card>
      <Card title="Offboard customer" tone="danger">
        <p>
          The customer stops using Booqy: all users are signed out and blocked, the website and its domains go offline,
          the website repo is archived and the subscription ends.
        </p>
        <p className="muted small">
          Restorable for 90 days.{" "}
          <InfoTip label="About offboarding">
            <strong>Restore</strong> brings everything back until the retention period is over (90 days in production).
            After that, or at once with <strong>Delete customer</strong>, the data and the website repo are deleted for good.
            Catering documents are kept 7 years for bookkeeping, and their Stripe account stays theirs.
          </InfoTip>
        </p>
        <Field label={`Type the slug "${tenant.slug}" to confirm`} error={a.fields.confirmSlug}>
          <input className="input mono" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        {tenant.status === "provisioning" && <Notice kind="info">Wait until setup has finished before offboarding.</Notice>}
        <SaveButton kind="danger" type="button" label="Offboard customer" busy={a.busy} busyLabel="Offboarding…" disabled={tenant.status === "provisioning" || confirm !== tenant.slug}
                    onClick={async () => { if (await a.run(() => api.offboard(tenant.tenantId, confirm))) { setConfirm(""); onChanged(); } }} />
      </Card>
      <Slot id="tenant.offboard.personalliggare" props={{ tenantId: tenant.tenantId }} />
      {askDialog}
    </div>
  );
}

function Restore({ tenant, onChanged }: { tenant: Tenant; onChanged: () => void }) {
  const a = useAction();
  const [confirm, confirmDialog] = useConfirm();
  const [result, setResult] = useState<{ failed: string[]; onboardingError?: string } | null>(null);
  if (!restorable(tenant)) return null;
  return (
    <Card title="Restore customer" saved={a.done} savedLabel="Restoring">
      <ErrorNotice error={a.error} />
      {result && result.failed.length > 0 && (
        <Notice kind="warn">Some users weren't turned on: {result.failed.join(", ")}. Try again.</Notice>
      )}
      {result?.onboardingError && <Notice kind="warn">Setup didn't start. Use Retry on the Overview tab. <Reason text={result.onboardingError} fallback="" /></Notice>}
      <p>
        Restorable until <strong>{fmtDate(tenant.purgeAt)}</strong>{!tenant.purgeAt && " (the date is set at the next deletion run)"}.
        Users can sign in again, the website comes back on {tenant.slug}.{PLATFORM_DOMAIN || "booqy.se"} and its repo is unarchived.
      </p>
      <p className="muted small">Own domains are added again on the Domains tab; start the subscription again on the Billing tab.</p>
      <SaveButton type="button" label="Restore customer" busy={a.busy} busyLabel="Restoring…"
                  onClick={async () => {
                    if (!await confirm({ title: `Restore ${tenant.name}?`, body: "Users can sign in again and the website comes back.", action: "Restore" })) return;
                    const r = await a.run(() => api.restore(tenant.tenantId));
                    if (r) { setResult(r); onChanged(); }
                  }} />
      {confirmDialog}
    </Card>
  );
}

function DeleteCustomer({ tenant, onChanged }: { tenant: Tenant; onChanged: () => void }) {
  const a = useAction();
  const [confirm, setConfirm] = useState("");
  const [repoError, setRepoError] = useState<string | null>(null);
  if (tenant.status === "purged") {
    return (
      <Card title="Customer deleted" tone="danger">
        <p>
          Deleted {fmtDate(tenant.purgedAt)}. Only this company record is left (no personal data). The slug is free again:
          New customer with "{tenant.slug}" starts with a fresh website repo. Catering documents are kept 7 years for bookkeeping.
        </p>
      </Card>
    );
  }
  const due = !restorable(tenant);
  return (
    <Card title="Delete customer" tone="danger">
      <ErrorNotice error={a.error} />
      {repoError && <Notice kind="warn">The website repo was not deleted: {repoError}. The deletion run tries again; the activity log has the details.</Notice>}
      {due ? (
        <Notice kind="info">The data and the website repo are deleted at the next deletion run (nightly in production). Nothing to do.</Notice>
      ) : (
        <>
          <p>
            Deletes the website repo now, and bookings, orders, menus, layouts, catering requests, marketing contacts,
            users and images at the next deletion run (nightly in production) instead of on {tenant.purgeAt ? fmtDate(tenant.purgeAt) : "the deletion date"}.
            Restore is no longer possible. This can't be undone.
          </p>
          <Field label={`Type the slug "${tenant.slug}" to confirm`} error={a.fields.confirmSlug}>
            <input className="input mono" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </Field>
          <SaveButton kind="danger" type="button" label="Delete customer" busy={a.busy} busyLabel="Deleting…" disabled={confirm !== tenant.slug}
                      onClick={async () => {
                        const r = await a.run(() => api.purgeNow(tenant.tenantId, confirm));
                        if (r) { setConfirm(""); setRepoError(r.repoError ?? null); onChanged(); }
                      }} />
        </>
      )}
    </Card>
  );
}

/** The end of onboarding a customer, seen live: the one peak moment for it
 * (tick, pop and the fanfare), once per customer per session. */
function LiveNotice({ tenantId, name, onDismiss }: { tenantId: string; name: string; onDismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { celebrate(ref.current, "finish", `live:${tenantId}`); }, [tenantId]);
  return (
    <div ref={ref} className="live-notice">
      <Notice kind="ok">
        <span className="submit-ready"><DrawnTick /> Live.</span> {name} is set up and ready.
        <button className="link" onClick={onDismiss}>Dismiss</button>
      </Notice>
    </div>
  );
}
