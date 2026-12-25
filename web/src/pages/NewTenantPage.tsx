import { FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { firstInvoiceText as firstInvoiceFor, fmtDay, isoDay } from "../finance";
import { Card, ErrorNotice, Field, Notice, Printing, Reason, compact, useAction, useLoad } from "../components/ui";
import { formatOrgNumber, orgNumberProblem, vatFromOrgNumber, vatPreview } from "../orgNumber";
import { POSTAL_CODE_INPUT, formatPostalCode, postalCodeDigits } from "../postalCode";
import { PhoneInput } from "../components/PhoneInput";
import { DateInput } from "../components/DateInput";
import type { Features, Limits, LocationInput } from "../types";
import { FEATURE_KEYS, FEATURE_LABELS, LIMIT_KEYS, LIMITS, type LimitKey } from "../contracts";
import { SaveButton, useDirty } from "../components/save";
import { CountUp, prefersReducedMotion } from "../components/motion";
import { DrawnTick, InfoTip, PrintedTicket, StepCard, StepProgress, Summary, revealStep } from "../components/StepFlow";
import { celebrate } from "../components/Celebrate";
import { SelfGrantNotice, grantSelf, type SelfGrant } from "../components/BooqyAccessCard";
import { STEPS, detailProblems, inMoreDetails, progressPct, stepOfField, stepProblems, type StepId } from "./newTenantSteps";
import { Disclosure } from "../components/ds";
import { FreeFields } from "../components/FreeFields";
import { FeatureList } from "../components/FeatureList";
import { LocationStepper, PlanCard, SelectAllFeatures, defaultLocations } from "../components/PlanFields";
import { DEFAULT_THEN_PLAN_ID, FREE_PLAN_ID, formUntil, freeInput, freeLabel, freeProblems, newFreeForm, stockholmToday } from "../free";

const PLATFORM_DOMAIN = import.meta.env.VITE_PLATFORM_DOMAIN;

/** Every contract feature, ticked or not. A key a plan or tenant still carries
    but the contract no longer has (a retired feature) is not shown or sent. */
export const featureKeys = (): string[] => [...FEATURE_KEYS];
/** Only the contract's keys of a feature map (drops retired ones). */
export const contractFeatures = (m: Features): Features =>
  Object.fromEntries(Object.entries(m).filter(([k]) => (FEATURE_KEYS as readonly string[]).includes(k)));
/** Only the contract's limits (drops a retired one, e.g. the removed site builder's AI edits). */
export const contractLimits = (m: Limits): Limits =>
  Object.fromEntries(Object.entries(m).filter(([k]) => (LIMIT_KEYS as readonly string[]).includes(k)));
export const featureLabel = (k: string) => (FEATURE_LABELS as Record<string, { en: string }>)[k]?.en ?? k;
/** The input label of each contract limit (CONTRACTS.md 8.3); a new limit without one fails typecheck. */
export const LIMIT_LABELS: Record<LimitKey, string> = {
  phoneAgentMinutesPerMonth: "Phone agent minutes per month",
  smsPerMonth: "SMS per month",
};
/** A plan's or tenant's value of a limit (else the contract default), as input text. */
export const limitValue = (k: LimitKey, limits?: Limits) => String(limits?.[k] ?? LIMITS[k].default);

export function slugify(name: string) {
  return name
    .toLowerCase()
    .replace(/[åä]/g, "a").replace(/ö/g, "o").replace(/é/g, "e")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 40).replace(/-+$/g, "");
}

/** A slug near a taken one that nobody has: with the town, else numbered. */
export function freeSlug(slug: string, city: string, used: Set<string>): string {
  const town = slugify(city);
  const first = town && !slug.endsWith(town) ? slugify(`${slug} ${town}`) : "";
  if (first && !used.has(first)) return first;
  let n = 2;
  // a slug has at most 40 characters, the number included
  const numbered = () => `${slug.slice(0, 39 - String(n).length).replace(/-+$/, "")}-${n}`;
  while (used.has(numbered())) n++;
  return numbered();
}

const emptyLocation = (): LocationInput => ({ name: "", address: "", phone: "", email: "" });

// Field names as the API reports them -> the label the operator sees.
const LABELS: Record<string, string> = {
  name: "Restaurant / brand name", slug: "Slug", legalName: "Legal name", orgNumber: "Org. number",
  vatNumber: "VAT number", "address.street": "Street address", "address.postalCode": "Postal code",
  "address.city": "City", ownerName: "Owner full name", ownerEmail: "Owner business email", ownerPhone: "Owner phone",
  contactEmail: "Contact email", contactPhone: "Contact phone", billingEmail: "Billing email",
  senderName: "Sender name", replyToEmail: "Reply-to email", planId: "Plan",
  "overrides.maxLocations": "Locations", "free.preset": "Free period", "free.until": "Free period",
  "free.thenPlanId": "Then switch to",
  ...Object.fromEntries(LIMIT_KEYS.map((k) => [`overrides.limits.${k}`, LIMIT_LABELS[k]])),
  "overrides.features": "Features", locations: "Locations", notes: "Notes",
  "billing.priceSek": "Monthly price", "billing.terms": "Terms", "billing.startDate": "Agreement start date",
  "billing.collectionMethod": "Invoicing",
  "billing.collectionPreference": "Invoicing",
};
const LOCATION_LABELS: Record<string, string> = { name: "name", address: "address", phone: "phone", email: "email" };

function labelFor(key: string): string {
  const loc = key.match(/^locations\.(\d+)\.(\w+)$/);
  if (loc) return `Location ${Number(loc[1]) + 1}: ${LOCATION_LABELS[loc[2]] ?? loc[2]}`;
  return LABELS[key] ?? key;
}

/** "More details" is opened on the element itself and never by React, so nothing closes it while it is typed in. */
function openMore(el: Element | null | undefined) {
  el?.closest("details")?.setAttribute("open", "");
}

function jump(key: string) {
  const el = document.getElementById(`f-${key}`) ?? document.getElementById(`f-${key.split(".")[0]}`);
  openMore(el);
  el?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  el?.focus({ preventScroll: true });
}

/** A failed onboarding run (tenant.lastError, "Error: Cause") as the form
 * field to fix, when there is one. */
export function setupFailure(lastError: string | undefined): { fields: Record<string, string>; message: string } {
  const text = lastError ?? "";
  if (text.startsWith("OwnerEmailInUse")) {
    return { fields: { ownerEmail: "This email already owns another customer. Use another email." }, message: text };
  }
  return { fields: {}, message: text.replace(/^[A-Za-z.]+: /, "") };
}

// Long enough for the slowest onboarding (Stripe); after that the customer
// page takes over, and keeps showing the progress.
const SETUP_POLL_MS = 2500;
const SETUP_MAX_MS = 180_000;
// How long the finish celebration shows before the setup screen (none with reduced motion).
const CELEBRATE_MS = 700;

/** Field errors listed by label; each one jumps to its input. */
function FieldErrors({ fields }: { fields: Record<string, string> }) {
  return (
    <ul className="field-errors">
      {Object.entries(fields).map(([key, msg]) => (
        <li key={key}>
          <button type="button" className="linkish" onClick={() => jump(key)}>{labelFor(key)}</button>: {msg}
        </li>
      ))}
    </ul>
  );
}

const BLANK = {
  name: "", slug: "", legalName: "", orgNumber: "",
  street: "", postalCode: "", city: "",
  ownerName: "", ownerEmail: "", ownerPhone: "",
  contactEmail: "", contactPhone: "", billingEmail: "", senderName: "", replyToEmail: "",
  planId: "", notes: "",
};

export default function NewTenantPage() {
  const navigate = useNavigate();
  const plans = useLoad(() => api.plans());
  // Only platform owners may add a Booqy super user; unknown (or a failed load) hides the option.
  const owner = useLoad(async () => (await api.operators()).canChangeEmail);
  const [addMe, setAddMe] = useState(false);
  const grant = useRef<Promise<SelfGrant> | null>(null);
  const [selfGrant, setSelfGrant] = useState<SelfGrant | null>(null);
  const { busy, error, fields: apiFields, run } = useAction();
  // After Create: the tenant being set up, and what its onboarding said when it failed.
  const [tenantId, setTenantId] = useState<string | null>(null);
  const [phase, setPhase] = useState<"form" | "setup" | "failed">("form");
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupFields, setSetupFields] = useState<Record<string, string>>({});
  const fields = useMemo(() => ({ ...setupFields, ...apiFields }), [setupFields, apiFields]);
  const saved = phase === "failed";      // plan, invoicing and locations were saved with the customer

  const [f, setF] = useState(BLANK);
  // Limit overrides as typed; empty means the plan's.
  const [limitEdits, setLimitEdits] = useState<Partial<Record<LimitKey, string>>>({});
  const [slugTouched, setSlugTouched] = useState(false);
  const [locations, setLocations] = useState<LocationInput[]>([emptyLocation()]);
  // Invoicing: the plan's price unless typed over, try-out or subscription terms, start now.
  const [price, setPrice] = useState("");
  const [priceTouched, setPriceTouched] = useState(false);
  const [terms, setTerms] = useState<"trial" | "subscription">("trial");
  const [startInvoicing, setStartInvoicing] = useState(true);
  const [startDate, setStartDate] = useState("");
  // Card (charged automatically, the default) or invoice with 30 days to pay.
  const [collection, setCollection] = useState<"card" | "invoice">("card");
  // The Free plan's period: 3 months by default; the plan and price after it are picked here.
  const [free, setFree] = useState(newFreeForm);
  const [freePrice, setFreePrice] = useState("");
  // Features ticked differently from the plan, and the stepper's number; both start over on another plan.
  const [featureEdits, setFeatureEdits] = useState<Record<string, boolean>>({});
  const [locationsAllowed, setLocationsAllowed] = useState<number | null>(null);
  useEffect(() => { setFeatureEdits({}); setLocationsAllowed(null); }, [f.planId]);
  // Pro is pre-selected as the plan after Free (once, when the plans arrive); its price follows.
  const thenDefaulted = useRef(false);
  useEffect(() => {
    if (thenDefaulted.current || !plans.data) return;
    thenDefaulted.current = true;
    const pro = plans.data.find((p) => p.planId === DEFAULT_THEN_PLAN_ID && !p.free);
    if (!pro) return;
    setFree((cur) => (cur.thenPlanId ? cur : { ...cur, thenPlanId: pro.planId }));
    setFreePrice((cur) => (cur === "" && pro.priceSek != null ? String(pro.priceSek) : cur));
  }, [plans.data]);
  // Created: the celebration runs before setup (the customer exists already).
  const [won, setWon] = useState(false);
  const celebrateTimer = useRef<number | null>(null);
  useEffect(() => () => { if (celebrateTimer.current !== null) window.clearTimeout(celebrateTimer.current); }, []);
  // Anything typed is unsaved until Create; leaving asks first (not once it is created).
  const dirty = useDirty({ f, locations, limitEdits }, { f: BLANK, locations: [emptyLocation()], limitEdits: {} }, { guard: phase !== "setup" && !won });

  // Prefilled until typed over: the contact and billing email from the owner, location 1 from the company.
  const typed = useRef({ contactEmail: false, billingEmail: false, location: false });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => {
    const value = k === "orgNumber" ? formatOrgNumber(e.target.value)
      : k === "postalCode" ? formatPostalCode(e.target.value) : e.target.value;
    setF((prev) => {
      const next = { ...prev, [k]: value };
      if (k === "name" && !slugTouched) next.slug = slugify(value);
      if (k === "contactEmail" || k === "billingEmail") typed.current[k] = true;
      if (k === "ownerEmail") {
        if (!typed.current.contactEmail) next.contactEmail = value;
        if (!typed.current.billingEmail) next.billingEmail = value;
      }
      return next;
    });
    // A location needs both a name and an address: nothing is filled in until the company has a street.
    if (!typed.current.location && ["name", "street", "postalCode", "city"].includes(k)) {
      const c = { ...f, [k]: value };
      const address = c.street ? [c.street, `${c.postalCode} ${c.city}`.trim()].filter(Boolean).join(", ") : "";
      setLocations((all) => (all.length ? [{ ...all[0], name: address ? c.name : "", address }, ...all.slice(1)] : all));
    }
  };
  const changeLocations = (next: LocationInput[]) => { typed.current.location = true; setLocations(next); };

  // The slug is looked up when its field is left, so a taken one is said before Create.
  const tenants = useLoad(() => api.tenants());
  const [slugChecked, setSlugChecked] = useState(false);

  const plan = plans.data?.find((p) => p.planId === f.planId) ?? null;
  const maxLocations = locationsAllowed ?? (plan ? defaultLocations(plan) : 1);
  const features = { ...(plan?.features ?? {}), ...featureEdits };
  const featureOverrides = plan ? Object.fromEntries(Object.entries(featureEdits).filter(([k, on]) => !!plan.features[k] !== on)) : {};
  const limitOverrides: Limits = Object.fromEntries(LIMIT_KEYS.filter((k) => limitEdits[k]).map((k) => [k, Number(limitEdits[k])]));
  const isFree = f.planId === FREE_PLAN_ID;
  // On Free the price is the one after it, typed (or filled in from the plan picked after it).
  const shownPrice = isFree ? freePrice : priceTouched ? price : plan?.priceSek != null ? String(plan.priceSek) : "";
  // The free period counts from the agreement's first day (the API computes the same).
  const freeUntil = formUntil(free, startInvoicing && startDate ? startDate : stockholmToday());
  const freeErrs = isFree ? freeProblems(free, freePrice) : {};
  const addressGiven = f.street || f.postalCode || f.city;
  // In advance: the first invoice is on the start day for the rest of that month, then every 1st.
  const firstStart = startDate || isoDay(new Date());
  const firstInvoiceText = firstInvoiceFor(firstStart, startDate ? fmtDay(startDate) : "today");

  const errorsFor = (prefix: string) =>
    Object.fromEntries(Object.entries(fields).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));

  const vatNumber = vatFromOrgNumber(f.orgNumber);
  const orgProblem = orgNumberProblem(f.orgNumber);
  const used = new Set((Array.isArray(tenants.data) ? tenants.data : []).filter((t) => t.status !== "purged" && t.tenantId !== tenantId).map((t) => t.slug));
  const slugTaken = f.slug && used.has(f.slug) ? `Taken. Try ${freeSlug(f.slug, f.city, used)}.` : undefined;
  const moreProblems = detailProblems(f);

  // Why the button is disabled, in words - not a silently grey button.
  const missing = useMemo(() => {
    const out: string[] = [];
    if (!f.name) out.push("restaurant name");
    if (!f.slug) out.push("slug");
    if (!f.ownerName) out.push("owner full name");
    if (!f.ownerEmail) out.push("owner email");
    if (!f.planId) out.push("a plan");
    return out;
  }, [f]);
  const tooManyLocations = locations.length > maxLocations;
  const freeMissing = Object.keys(freeErrs).length > 0;
  const canSubmit = missing.length === 0 && !tooManyLocations && !freeMissing && !(slugTaken && !saved);


  // "More details" emails are only faulted once one was left (or on Create), not while they are typed.
  const [moreChecked, setMoreChecked] = useState(false);

  // The steps: only the first is open at first; Done folds a step into its
  // summary and brings up the next one under it. Done steps stay done.
  const [done, setDone] = useState<boolean[]>(() => STEPS.map(() => false));
  const [open, setOpen] = useState<Set<number>>(() => new Set([0]));
  const [reached, setReached] = useState(0);
  const [entering, setEntering] = useState<number | null>(0);
  const [attempted, setAttempted] = useState<Set<number>>(() => new Set());
  const [announce, setAnnounce] = useState("");
  const [reveal, setReveal] = useState<{ to: number | "submit"; n: number } | null>(null);
  const doneCount = done.filter(Boolean).length;
  const allDone = doneCount === STEPS.length;
  const pct = progressPct(doneCount);
  const stepInput = {
    name: f.name, slug: f.slug, orgProblem, slugTaken: saved ? undefined : slugTaken, ownerName: f.ownerName, ownerEmail: f.ownerEmail,
    planId: f.planId, locationCount: locations.length, maxLocations,
    planExtra: { ...(freeErrs.thenPlanId ? { "free.thenPlanId": freeErrs.thenPlanId } : {}),
                 ...(freeErrs.price ? { "billing.priceSek": freeErrs.price } : {}) },
  };
  // A step's own problems show once Done was pressed on it, and go as they are fixed.
  const stepErrors: Record<string, string> = Object.assign({}, ...[...attempted].map((i) => stepProblems(STEPS[i].id, stepInput)));
  const errs: Record<string, string> = {
    ...(slugChecked && slugTaken && !saved ? { slug: slugTaken } : {}), ...(moreChecked ? moreProblems : {}), ...stepErrors, ...fields,
  };
  const checkMore = () => setMoreChecked(true);

  function completeStep(i: number) {
    const problems = stepProblems(STEPS[i].id, stepInput);
    setAttempted((prev) => new Set(prev).add(i));
    const firstProblem = Object.keys(problems)[0];
    if (firstProblem) {
      window.setTimeout(() => jump(firstProblem), 0);
      return;
    }
    const nowDone = done.map((v, j) => v || j === i);
    const count = nowDone.filter(Boolean).length;
    const next = i === reached && i + 1 < STEPS.length ? i + 1 : null;
    setDone(nowDone);
    setOpen((prev) => {
      const n = new Set(prev);
      n.delete(i);
      if (next !== null) n.add(next);
      return n;
    });
    if (next !== null) { setReached(next); setEntering(next); }
    // where to go: the new step, else the next one still open, else Create
    const stillOpen = [...open].filter((j) => j !== i).sort((a, b) => a - b)[0];
    const to = next ?? stillOpen ?? (count === STEPS.length ? "submit" : null);
    if (to !== null) setReveal({ to, n: Date.now() });
    setAnnounce(next !== null ? `Next: ${STEPS[next].title}`
      : count === STEPS.length ? "All done. Ready to create." : `${STEPS[i].title} done`);
    // A quiet step reward: the tick draws and pops (stepFlow.css) with a chime; the peak waits for Create.
    celebrate(null, "step");
  }

  function editStep(i: number) {
    setOpen((prev) => new Set(prev).add(i));
    setReveal({ to: i, n: Date.now() });
  }

  // After a step opens: scroll it in under the bar and focus its first field.
  useEffect(() => {
    if (!reveal) return;
    if (reveal.to === "submit") {
      const btn = document.querySelector<HTMLElement>(".submit-bar button[type='submit']");
      btn?.scrollIntoView?.({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      btn?.focus({ preventScroll: true });
    } else {
      revealStep(document.getElementById(`step-${STEPS[reveal.to].id}`));
    }
  }, [reveal]);

  // A field the API (or a failed setup) points at opens its step, so the jump lands on it, and the step loses its tick.
  const errorKeys = Object.keys(fields).join("|");
  useEffect(() => {
    if (!errorKeys) return;
    const wrong = new Set(errorKeys.split("|").map(stepOfField));
    setDone((prev) => prev.map((v, i) => v && !wrong.has(i)));
    setOpen((prev) => {
      const n = new Set(prev);
      for (const k of errorKeys.split("|")) { const st = stepOfField(k); if (st >= 0) n.add(st); }
      return n;
    });
    if (errorKeys.split("|").some(inMoreDetails)) openMore(document.getElementById("f-notes"));
  }, [errorKeys]);

  const stepProps = (i: number) => ({
    id: STEPS[i].id, index: i, total: STEPS.length, title: STEPS[i].title as string,
    open: open.has(i), done: done[i], entering: entering === i,
    onDone: () => completeStep(i), onEdit: () => editStep(i),
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (won || busy) return;   // created already (the celebration runs), or on its way
    const wrongEmail = Object.keys(moreProblems)[0];
    // a bad owner email is prefilled into these: then the API's answer opens the owner step too
    if (wrongEmail && !stepProblems("owner", stepInput).ownerEmail) {
      setMoreChecked(true);
      window.setTimeout(() => jump(wrongEmail), 0);
      return;
    }
    const body = {
      ...compact({
        name: f.name, slug: f.slug, planId: f.planId, ownerName: f.ownerName, ownerEmail: f.ownerEmail,
        ownerPhone: f.ownerPhone, legalName: f.legalName, orgNumber: f.orgNumber, vatNumber,
        contactEmail: f.contactEmail, contactPhone: f.contactPhone, billingEmail: f.billingEmail,
        senderName: f.senderName, replyToEmail: f.replyToEmail, notes: f.notes,
      }),
      ...(addressGiven ? { address: { street: f.street, postalCode: postalCodeDigits(f.postalCode), city: f.city } } : {}),
      ...(plan || Object.keys(limitOverrides).length || Object.keys(featureOverrides).length ? {
        overrides: {
          ...(plan ? { maxLocations } : {}),
          ...(Object.keys(featureOverrides).length ? { features: featureOverrides } : {}),
          ...(Object.keys(limitOverrides).length ? { limits: limitOverrides } : {}),
        },
      } : {}),
      locations: locations.filter((l) => l.name || l.address).map((l) => compact(l) as LocationInput),
      billing: compact({
        terms, startInvoicing, priceSek: shownPrice !== "" ? Number(shownPrice) : undefined, collectionPreference: collection,
        startDate: startInvoicing && startDate ? startDate : undefined,
      }),
      ...(isFree ? { free: freeInput(free) } : {}),
    };
    if (saved && tenantId) {
      // Fix and run setup again: the profile and owner fields, then a new onboarding run.
      const patch = {
        ...compact({
          name: f.name, legalName: f.legalName, orgNumber: f.orgNumber, vatNumber, contactEmail: f.contactEmail,
          contactPhone: f.contactPhone, billingEmail: f.billingEmail, senderName: f.senderName,
          replyToEmail: f.replyToEmail, notes: f.notes, ownerName: f.ownerName, ownerEmail: f.ownerEmail,
          ownerPhone: f.ownerPhone,
        }),
        ...(addressGiven ? { address: { street: f.street, postalCode: postalCodeDigits(f.postalCode), city: f.city } } : {}),
      };
      const ok = await run(async () => { await api.updateTenant(tenantId, patch); return api.retryOnboarding(tenantId); });
      if (ok) { setSetupFields({}); setSetupError(null); setPhase("setup"); }
      return;
    }
    const res = await run(() => api.createTenant(body as never));
    if (res) {
      // The one peak: Create turns green, then the setup card prints the customer's ticket (PrintedTicket) with the fanfare.
      setTenantId(res.tenantId);
      // Beside the setup, never part of it: the customer is created whatever this answers.
      if (addMe) {
        grant.current = grantSelf(res.tenantId);
        void grant.current.then(setSelfGrant);
      }
      setWon(true);
      setAnnounce(`${f.name} created`);
      if (!prefersReducedMotion()) celebrateTimer.current = window.setTimeout(() => { celebrateTimer.current = null; setPhase("setup"); }, CELEBRATE_MS);
      else setPhase("setup");
    }
  }

  // While onboarding runs: the printing receipt, then the customer page on
  // success, or back to the form with the field to fix on failure.
  useEffect(() => {
    if (phase !== "setup" || !tenantId) return;
    const started = Date.now();
    let leaving = false;
    const id = window.setInterval(async () => {
      if (leaving) return;
      try {
        const { tenant } = await api.tenant(tenantId);
        if (tenant.status === "provisioning_failed") {
          const failure = setupFailure(tenant.lastError);
          setSetupFields(failure.fields);
          setSetupError(Object.keys(failure.fields).length ? null : failure.message);
          setWon(false);
          setEntering(null);   // back on the form: nothing rises in again
          setPhase("failed");
        } else if (tenant.status !== "provisioning" || Date.now() - started > SETUP_MAX_MS) {
          leaving = true;
          const result = await grant.current;   // never rejects (grantSelf)
          navigate(`/tenants/${tenantId}${tenant.status === "provisioning" ? "?created=1" : ""}`,
            result && result !== "ok" ? { state: { selfGrant: result } } : undefined);
        }
      } catch {
        // a blip: the next tick tries again
      }
    }, SETUP_POLL_MS);
    return () => window.clearInterval(id);
  }, [phase, tenantId, navigate]);

  // Errors take you to the first field to fix.
  const firstError = Object.keys(fields)[0];
  useEffect(() => {
    if (firstError) window.setTimeout(() => jump(firstError), 50);
  }, [firstError, phase]);

  if (phase === "setup") {
    return (
      <div className="form-page">
        <div className="page-head">
          <div>
            <h1>{f.name}</h1>
            <p className="muted">About a minute</p>
          </div>
        </div>
        <Card title="Setting up the customer">
          <PrintedTicket id={tenantId ?? f.slug} title={f.name} lines={[
            ["Slug", f.slug],
            ["Plan", isFree ? freeLabel(freeUntil) : plan?.name ?? ""],
            ["Locations", String(locations.filter((l) => l.name || l.address).length)],
          ]} />
          <Printing label={`Setting up ${f.name}`} />
          <p className="small muted">You can leave this page.</p>
        </Card>
        {selfGrant && selfGrant !== "ok" && <SelfGrantNotice tenantId={tenantId!} result={selfGrant} />}
      </div>
    );
  }

  const filledLocations = locations.filter((l) => l.name || l.address);
  const summaries: Record<StepId, [string, ReactNode][]> = {
    company: [["Name", f.name], ["Site", PLATFORM_DOMAIN ? `${f.slug}.${PLATFORM_DOMAIN}` : f.slug], ["Org. no.", f.orgNumber], ["City", f.city]],
    owner: [["Owner", f.ownerName], ["Email", f.ownerEmail], ["Phone", f.ownerPhone]],
    plan: [["Plan", plan?.name], ["Price", isFree ? freeLabel(freeUntil)
                                    : shownPrice !== "" ? <CountUp value={Number(shownPrice)} format={(n) => `${Math.round(n)} kr/mo`} /> : ""],
           ["Terms", terms === "trial" ? "Try-out" : "Subscription"], ["Starts", startInvoicing ? (startDate ? fmtDay(startDate) : "Today") : "Later"]],
    locations: [["Locations", <CountUp value={filledLocations.length} format={(n) => `${Math.round(n)} of ${maxLocations}`} />],
                ["Names", filledLocations.map((l) => l.name || l.address).join(", ")]],
  };
  const submitText = `On submit: tenant + locations are saved, owner invited by email, Stripe connected account created${PLATFORM_DOMAIN ? `, ${f.slug || "slug"}.${PLATFORM_DOMAIN} goes live` : ""}, status becomes Active (about a minute).${startInvoicing ? ` The agreement starts${startDate ? ` on ${fmtDay(startDate)}` : " today"} ${isFree ? `with no charge (${freeLabel(freeUntil)})` : `at ${shownPrice || "the plan's price"}${shownPrice ? " kr" : ""} a month ex VAT`} (${terms === "trial" ? "try-out" : "subscription"}). ${isFree ? "" : firstInvoiceText}` : ""}`;

  return (
    <form onSubmit={submit} className={`form-page${saved ? " form-page--back" : ""}`} noValidate>
      <div className="page-head">
        <div>
          <h1>New customer <InfoTip label="What Create does">Creates the tenant, invites the owner, opens their Stripe account and sets up their site. No deploy needed.</InfoTip></h1>
        </div>
      </div>

      <StepProgress pct={pct} done={doneCount} total={STEPS.length} current={STEPS[Math.min(doneCount, STEPS.length - 1)].title} won={won} still={saved} />
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>

      <StepCard {...stepProps(0)} summary={<Summary items={summaries.company} />}>
        <div className="grid">
          <Field label="Restaurant / brand name" required error={errs.name}>
            <input id="f-name" className="input" value={f.name} onChange={set("name")} onBlur={() => setSlugChecked(!!f.name)} placeholder="Pizzeria Roma" autoFocus />
          </Field>
          <Field label="Slug" required error={errs.slug} tip="Lowercase id, used in the site address. Can't be changed later."
                 hint={PLATFORM_DOMAIN ? `Website: ${f.slug || "slug"}.${PLATFORM_DOMAIN}` : undefined}>
            <input id="f-slug" className="input mono" disabled={saved} value={f.slug} onChange={(e) => { setSlugTouched(true); set("slug")(e); }} onBlur={() => setSlugChecked(true)} />
          </Field>
          <Field label="Legal name" error={errs.legalName}>
            <input id="f-legalName" className="input" value={f.legalName} onChange={set("legalName")} placeholder="Roma Restaurang AB" />
          </Field>
          <Field label="Org. number" error={errs.orgNumber ?? orgProblem} tip="10 digits, the dash is added for you">
            <input id="f-orgNumber" className="input mono" inputMode="numeric" maxLength={11} value={f.orgNumber}
                   onChange={set("orgNumber")} placeholder="556677-8899" />
          </Field>
          <Field label="VAT number" error={errs.vatNumber} tip="SE + org. number + 01, filled in from the org. number">
            <input id="f-vatNumber" className="input mono" value={vatPreview(f.orgNumber)} readOnly tabIndex={-1}
                   placeholder="SE··········01" aria-describedby="f-orgNumber" />
          </Field>
          <Field label="Street address" error={errs["address.street"]}>
            <input id="f-address.street" className="input" value={f.street} onChange={set("street")} />
          </Field>
          <Field label="Postal code" error={errs["address.postalCode"]}>
            <input id="f-address.postalCode" className="input mono" {...POSTAL_CODE_INPUT} value={f.postalCode} onChange={set("postalCode")} />
          </Field>
          <Field label="City" error={errs["address.city"]}>
            <input id="f-address.city" className="input" value={f.city} onChange={set("city")} />
          </Field>
        </div>
      </StepCard>

      {reached >= 1 && (
        <StepCard {...stepProps(1)} summary={<Summary items={summaries.owner} />}
                  info={<InfoTip label="About the owner login">This person gets an email with a temporary password and signs in to the restaurant admin app. Their account is tied to this customer permanently.</InfoTip>}>
          <div className="grid">
            <Field label="Owner full name" required error={errs.ownerName}>
              <input id="f-ownerName" className="input" value={f.ownerName} onChange={set("ownerName")} />
            </Field>
            <Field label="Owner business email" required error={errs.ownerEmail} tip="Used to sign in">
              <input id="f-ownerEmail" className="input" type="email" value={f.ownerEmail} onChange={set("ownerEmail")} />
            </Field>
            <Field label="Owner phone" error={errs.ownerPhone}>
              <PhoneInput id="f-ownerPhone" className="input" value={f.ownerPhone} onChange={(v) => set("ownerPhone")({ target: { value: v } })} />
            </Field>
          </div>
        </StepCard>
      )}

      {saved && reached >= 2 && <Notice kind="info">Saved. Change plan and locations on the customer page.</Notice>}
      {reached >= 2 && (
        <StepCard {...stepProps(2)} summary={<Summary items={summaries.plan} />} locked={saved}>
          <fieldset className="fieldset-plain" disabled={saved}>
            <ErrorNotice error={plans.error} />
            <div className="plans">
              {(plans.data ?? []).map((p, i) => (
                <PlanCard key={p.planId} plan={p} name="plan" id={i === 0 ? "f-planId" : undefined}
                          on={f.planId === p.planId} onChange={set("planId")} />
              ))}
            </div>
            {errs.planId && <p className="field__msg">{errs.planId}</p>}
            {isFree && (
              <FreeFields value={free} plans={plans.data ?? []} until={freeUntil}
                          onChange={(next) => {
                            // A price that is empty or the previous next plan's follows the plan after Free.
                            const prevThen = plans.data?.find((p) => p.planId === free.thenPlanId);
                            const then = plans.data?.find((p) => p.planId === next.thenPlanId);
                            if (next.thenPlanId !== free.thenPlanId && (freePrice === "" || freePrice === String(prevThen?.priceSek ?? "")))
                              setFreePrice(then?.priceSek != null ? String(then.priceSek) : "");
                            setFree(next);
                          }}
                          errors={{ preset: errs["free.preset"] ?? errs["free.until"], thenPlanId: errs["free.thenPlanId"], price: errs["billing.priceSek"] }}
                          price={{ id: "f-billing.priceSek", value: freePrice, onChange: setFreePrice }} />
            )}
            <div className="grid">
              {plan && (
                <LocationStepper id="f-overrides.maxLocations" value={maxLocations} onChange={setLocationsAllowed}
                                 error={errs["overrides.maxLocations"]} />
              )}
              {LIMIT_KEYS.map((k) => (
                <Field key={k} label={`${LIMIT_LABELS[k]} (override)`} error={errs[`overrides.limits.${k}`]}>
                  <input id={`f-overrides.limits.${k}`} className="input" type="number" min={LIMITS[k].min} max={LIMITS[k].max}
                         placeholder={plan ? limitValue(k, plan.limits) : undefined}
                         value={limitEdits[k] ?? ""} onChange={(e) => setLimitEdits({ ...limitEdits, [k]: e.target.value })} />
                </Field>
              ))}
              {!isFree && (
                <Field label="Monthly price, SEK ex VAT" error={errs["billing.priceSek"]}>
                  <input id="f-billing.priceSek" className="input mono" type="number" min={0} step={1} value={shownPrice}
                         onChange={(e) => { setPriceTouched(true); setPrice(e.target.value); }} />
                </Field>
              )}
              <div className="field field--wide">
                <div className="features__head">
                  <span className="field__label">Features</span>
                  {plan && <SelectAllFeatures keys={featureKeys()} features={features} onChange={(all) => setFeatureEdits(all)} />}
                </div>
                {plan ? (
                  <FeatureList keys={featureKeys()} checked={features}
                               onToggle={(k, on) => setFeatureEdits({ ...featureEdits, [k]: on })} />
                ) : <span className="field__hint">Pick a plan first</span>}
              </div>
            </div>

            <div className="step__sub">
              <h3>Invoicing</h3>
              <InfoTip label="How invoicing works">
                Invoiced in advance through Stripe: on the 1st, one invoice for that month (the first month pro rata from the start
                day, invoiced that day) with the monthly price plus 25 % VAT. Card: the owner adds a card in Booqy Admin and it is
                charged automatically; until then the invoice is emailed with 10 days to pay. Invoice: emailed with 30 days to pay.
                SMS are included in the price; Free has no charge, and when it ends the customer rolls over to the price after Free. A try-out customer can leave with any period and becomes a subscription by itself after
                6 months, or when you convert them; a subscription customer has 3 months' notice.
              </InfoTip>
            </div>
            <div className="choices">
              <label className={`choice${terms === "trial" ? " choice--on" : ""}`}>
                <input id="f-billing.terms" type="radio" name="terms" checked={terms === "trial"} onChange={() => setTerms("trial")} />
                <strong>Try-out period</strong>
                <span className="muted small">Any month · 6 months</span>
              </label>
              <label className={`choice${terms === "subscription" ? " choice--on" : ""}`}>
                <input type="radio" name="terms" checked={terms === "subscription"} onChange={() => setTerms("subscription")} />
                <strong>Subscription</strong>
                <span className="muted small">3 months' notice.</span>
              </label>
            </div>
            {errs["billing.terms"] && <p className="field__msg">{errs["billing.terms"]}</p>}
            <div className="choices">
              <label className={`choice${collection === "card" ? " choice--on" : ""}`}>
                <input id="f-billing.collectionPreference" type="radio" name="collection" checked={collection === "card"} onChange={() => setCollection("card")} />
                <strong>Card (automatic)</strong>
                <span className="muted small">Charged on the 1st. Emailed with 10 days to pay until the owner adds a card.</span>
              </label>
              <label className={`choice${collection === "invoice" ? " choice--on" : ""}`}>
                <input type="radio" name="collection" checked={collection === "invoice"} onChange={() => setCollection("invoice")} />
                <strong>Invoice (pay within 30 days)</strong>
                <span className="muted small">Emailed on the 1st.</span>
              </label>
            </div>
            <label className="check">
              <input type="checkbox" checked={startInvoicing} onChange={(e) => setStartInvoicing(e.target.checked)} />
              Start the agreement when the customer is created
            </label>
            {startInvoicing && (
              <div className="grid">
                <Field label="Agreement starts (optional)" error={errs["billing.startDate"]}
                       tip="Empty = today">
                  <DateInput id="f-billing.startDate" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
                </Field>
              </div>
            )}
            {!startInvoicing && <p className="muted small">Start later on the Billing tab.</p>}
          </fieldset>
        </StepCard>
      )}

      {reached >= 3 && (
        <StepCard {...stepProps(3)} title={`Locations (${locations.length} of ${maxLocations})`} summary={<Summary items={summaries.locations} />} locked={saved}>
          <fieldset className="fieldset-plain" disabled={saved}>
            {errs.locations && <p className="field__msg">{errs.locations}</p>}
            {locations.map((loc, i) => {
              const le = errorsFor(`locations.${i}.`);
              const upd = (k: keyof LocationInput) => (e: { target: { value: string } }) =>
                changeLocations(locations.map((l, j) => (j === i ? { ...l, [k]: e.target.value } : l)));
              return (
                <div key={i} className="loc-row">
                  <div className="grid">
                    <Field label="Location name" error={le.name}><input id={`f-locations.${i}.name`} className="input" value={loc.name} onChange={upd("name")} placeholder="Roma Södermalm" /></Field>
                    <Field label="Address" error={le.address}><input id={`f-locations.${i}.address`} className="input" value={loc.address} onChange={upd("address")} placeholder="Götgatan 10, 118 46 Stockholm" /></Field>
                    <Field label="Phone" error={le.phone}><PhoneInput id={`f-locations.${i}.phone`} className="input" value={loc.phone ?? ""} onChange={(v) => upd("phone")({ target: { value: v } })} /></Field>
                    <Field label="Email" error={le.email}><input id={`f-locations.${i}.email`} className="input" value={loc.email} onChange={upd("email")} /></Field>
                  </div>
                  <button type="button" className="btn btn--ghost btn--small" onClick={() => changeLocations(locations.filter((_, j) => j !== i))}>Remove</button>
                </div>
              );
            })}
            {locations.length === 0 && <p className="muted small">No locations yet.</p>}
            <button id="f-locations" type="button" className="btn btn--ghost btn--small step__add" disabled={locations.length >= maxLocations}
                    onClick={() => changeLocations([...locations, emptyLocation()])}>+ Add location</button>
          </fieldset>
        </StepCard>
      )}

      {reached >= 3 && (
        <Disclosure title="More details" meta="Contact, notes" className="new-more">
          <div className="grid">
            <Field label="Contact email" error={errs.contactEmail}>
              <input id="f-contactEmail" className="input" type="email" value={f.contactEmail} onChange={set("contactEmail")} onBlur={checkMore} />
            </Field>
            <Field label="Contact phone" error={errs.contactPhone}>
              <PhoneInput id="f-contactPhone" className="input" value={f.contactPhone} onChange={(v) => set("contactPhone")({ target: { value: v } })} />
            </Field>
            <Field label="Billing email" error={errs.billingEmail} tip="Where your invoices to them go">
              <input id="f-billingEmail" className="input" type="email" value={f.billingEmail} onChange={set("billingEmail")} onBlur={checkMore} />
            </Field>
            <Field label="Sender name" error={errs.senderName} tip="Email From name and SMS sender, max 11 chars">
              <input id="f-senderName" className="input" maxLength={11} value={f.senderName} onChange={set("senderName")} placeholder="Roma" />
            </Field>
            <Field label="Reply-to email" error={errs.replyToEmail} tip="Where guests' replies go">
              <input id="f-replyToEmail" className="input" type="email" value={f.replyToEmail} onChange={set("replyToEmail")} onBlur={checkMore} />
            </Field>
            <Field label="Notes (only visible here)" error={errs.notes} wide>
              <textarea id="f-notes" className="input" rows={3} value={f.notes} onChange={set("notes")} placeholder="Contract, contact person, agreed price…" />
            </Field>
          </div>
        </Disclosure>
      )}

      {saved && tenantId && selfGrant && selfGrant !== "ok" && <SelfGrantNotice tenantId={tenantId} result={selfGrant} />}
      {allDone && !saved && owner.data === true && (
        <label className="check">
          <input type="checkbox" checked={addMe} disabled={busy || won} onChange={(e) => setAddMe(e.target.checked)} />
          Add me as Booqy super user
        </label>
      )}

      {(allDone || saved || Object.keys(fields).length > 0) && (
        <div className="submit-bar submit-bar--enter">
          <div className="submit-bar__info">
            {Object.keys(fields).length > 0 ? (
              <div className="notice notice--error" role="alert">
                <strong>{saved ? "Setup stopped. " : ""}Fix {Object.keys(fields).length === 1 ? "1 field" : `${Object.keys(fields).length} fields`}</strong>
                <FieldErrors fields={fields} />
              </div>
            ) : saved && setupError ? (
              <div className="notice notice--error" role="alert">
                <strong>Setup stopped.</strong> <Reason text={setupError} fallback="Booqy couldn't finish it." /> Fix it if it's in the form, then <strong>Save and retry</strong>.
              </div>
            ) : error ? (
              <ErrorNotice error={error} />
            ) : !canSubmit ? (
              <div className="small muted">
                {missing.length > 0 ? `Fill in ${missing.join(", ")} to create the customer.` : ""}
                {slugTaken && !saved ? " The slug is taken: change it in step 1." : ""}
                {freeMissing ? " Pick the plan and price after Free." : ""}
                {tooManyLocations ? ` ${maxLocations} location${maxLocations > 1 ? "s" : ""} allowed: remove one or raise Locations in step 3.` : ""}
              </div>
            ) : (
              <div className="submit-ready">
                <DrawnTick /> {f.name || "Ready"}
                <InfoTip label="What happens on Create">{submitText}</InfoTip>
              </div>
            )}
          </div>
          <SaveButton label={saved ? "Save and retry" : "Create customer"} busy={busy} busyLabel={saved ? "Saving…" : "Creating…"}
                      done={won} doneLabel="Created"
                      dirty={dirty.dirty} allowClean disabled={!canSubmit} hint={false} />
        </div>
      )}
    </form>
  );
}
