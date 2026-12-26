import { FEATURE_LABELS } from "./contracts";
import { fmtDay, fmtSek } from "./finance";
import { planName } from "./components/planName";
import type { AuditEntry, OperatorAccount } from "./types";

/** The audit rows as English lines: what happened, and the facts a person can use. Ids and internals are left out. */

type NameOf = (username?: string | null) => string;

// Jobs that write audit rows by themselves (api: billing, devtwin, site, tenants; application: tenant-purge, tenant-setup).
const JOBS = new Set(["billing", "catalogue", "dunning", "dev-twin", "dev-twin-sweep", "prod-site-repo", "tenant-purge"]);
const isJob = (by?: string | null) => !by || JOBS.has(by) || by.startsWith("system:");

/** Turns the username stored with a change into a name. `null` while the operators load, `undefined` when they could not be loaded. */
export function operatorNames(operators: OperatorAccount[] | null | undefined): NameOf {
  return (username) => {
    if (!username || isJob(username)) return "Booqy (automatic)";
    const o = operators?.find((x) => x.username === username);
    if (o) return o.name || o.email;
    if (username.includes("@")) return username;
    if (operators === null) return "";
    return operators ? "a former operator" : "an operator";
  };
}

/** The same name on its own, in a cell: "A former operator". */
export const sentenceName = (name: string) => name.replace(/^an? /, sentence);

/** Who did it. The setup list is worked through by the restaurant's own people, who are not operators. */
export function activityBy(e: AuditEntry, nameOf: NameOf): string {
  if (e.action.startsWith("setup_") && !isJob(e.by)) return "The restaurant";
  return sentenceName(nameOf(e.by));
}

const ACTIONS: Record<string, string> = {
  billing_customer_synced: "Billing details updated in Stripe",
  billing_migrated_to_advance: "Billing moved to monthly in advance",
  billing_collection_changed: "Payment method changed",
  billing_rewound: "Invoiced period moved back",
  billing_start_moved: "Agreement start moved",
  billing_free_days_credited: "Free days credited",
  billing_free_days_credit_failed: "Free days not credited",
  billing_free_days_credit_settled: "Free days credit settled",
  billing_free_days_credit_reduced: "Free days credit reduced",
  stripe_customer_created: "Stripe customer created",
  stripe_link_created: "Stripe link created",
  card_link_created: "Card link created",
  subscription_started: "Agreement started",
  subscription_start_failed: "Agreement not started",
  subscription_cancel: "Agreement ended with notice",
  subscription_cancel_now: "Agreement ended at once",
  subscription_cancelled: "Agreement ended",
  subscription_keep: "Agreement kept",
  subscription_convert: "Try-out made a subscription",
  subscription_converted: "Try-out became a subscription",
  subscription_use_card: "Saved card taken into use",
  invoice_created: "Invoice created",
  invoice_reminder_sent: "Invoice reminder sent",
  invoice_refunded: "Invoice refunded",
  invoice_credited: "Invoice credited",
  late_fees_invoiced: "Late fees invoiced",
  late_fee_added: "Late fee added",
  interest_added: "Interest added",
  free_period_ended: "Free period ended",
  free_period_notice_sent: "Free period notice sent",
  tenant_created: "Customer created",
  tenant_offboarding_requested: "Customer offboarded",
  tenant_purge_requested: "Customer deletion requested",
  profile_updated: "Customer details changed",
  plan_changed: "Plan changed",
  catalogue_applied: "New plan contents applied",
  suspended: "Customer suspended",
  resumed: "Customer resumed",
  restored: "Customer restored",
  offboarding_started: "Offboarding started",
  purge_requested: "Deletion requested",
  onboarding_rerun: "Setup run again",
  setup_completed: "Setup completed",
  setup_step_skipped: "Setup step skipped",
  setup_step_unskipped: "Setup step taken up again",
  location_created: "Location added",
  location_updated: "Location changed",
  location_deleted: "Location deleted",
  owner_invited: "Owner invited",
  user_invited: "User invited",
  user_invite_resent: "User invite sent again",
  user_updated: "User changed",
  user_role_changed: "User role changed",
  user_disabled: "User disabled",
  user_enabled: "User enabled",
  user_removed: "User removed",
  user_two_step_reset: "Two-step login reset",
  operator_created: "Operator added",
  operator_email_changed: "Operator e-mail changed",
  operator_disabled: "Operator disabled",
  operator_enabled: "Operator enabled",
  operator_deleted: "Operator deleted",
  operator_invite_resent: "Operator invite sent again",
  booqy_access_granted: "Booqy super user added",
  booqy_access_removed: "Booqy super user removed",
  booqy_access_opened: "Restaurant admin opened by Booqy",
  booqy_access_closed: "Booqy visit ended",
  printer_added: "Printer added",
  printer_changed: "Printer changed",
  printer_removed: "Printer removed",
  printer_test_print: "Test print sent",
  site_setup_rerun: "Website setup run again",
  site_access_granted: "Website access given",
  site_redeployed: "Website published again",
  site_archived: "Website archived",
  site_domain_mounted: "Domain added to the website",
  site_domain_canonical: "Main website domain set",
  site_domain_unmounted: "Domain removed from the website",
  site_linked_from_prod: "Linked to the live customer",
  site_repo_deleted: "Website code deleted",
  site_repo_not_deleted: "Website code kept",
  site_repo_delete_failed: "Website code not deleted",
  domain_attach_started: "Domain being connected",
  domain_detach_started: "Domain being disconnected",
  domain_connect_started: "Domain being connected",
  domain_records_started: "Domain records being set up",
  domain_test_mapped: "Test domain added",
  domain_test_unmapped: "Test domain removed",
  domain_registration_started: "Domain being bought",
  domain_registration_refused: "Domain not bought",
  domain_transfer_started: "Domain transfer started",
  domain_transfer_refused: "Domain transfer refused",
  domain_transfer_in_started: "Domain transfer started",
  domain_transfer_in_refused: "Domain transfer refused",
  domain_retried: "Domain setup tried again",
  domain_steps_sent: "Domain steps sent",
  domain_simulated: "Domain step simulated",
  domain_auth_code_sent: "Domain transfer code sent",
  domain_auth_code_shown: "Domain transfer code shown",
  domain_removed: "Domain removed",
  dev_twin_requested: "Dev copy requested",
  dev_twin_content_requested: "Dev copy content requested",
  dev_twin_content_copied: "Dev copy content copied",
  dev_twin_seeded: "Dev copy filled",
  dev_twin_features_on: "Dev copy features turned on",
  dev_twin_location_repaired: "Dev copy location repaired",
  twin_refused_slug_clash: "Dev copy refused, address taken",
  twin_prod_offboarded: "Live customer offboarded",
  meta_ads_settings_changed: "Meta ads settings changed",
  meta_ads_paused: "Meta ads paused",
  meta_ads_resumed: "Meta ads resumed",
  phone_agent_settings_changed: "Phone assistant settings changed",
  phone_agent_paused: "Phone assistant paused",
  phone_agent_resumed: "Phone assistant resumed",
  staff_ledger_exported: "Staff ledger exported",
};

/** "billing_rewound" or "ownerEmail" as words. */
const words = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_.]+/g, " ").toLowerCase();
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What happened: the known wording, else the action's own words. */
export function activityTitle(action: string): string {
  return ACTIONS[action] ?? sentence(words(action));
}

const FIELDS: Record<string, string> = {
  access: "access", email: "e-mail", contactEmail: "contact e-mail", billingEmail: "billing e-mail", ownerEmail: "owner e-mail",
  replyToEmail: "reply-to e-mail", orgNumber: "org. number", vatNumber: "VAT number", locationId: "location",
};
const VALUES: Record<string, string> = { owner_user: "owner", staff_user: "staff", trial: "try-out" };
const DAY = /^\d{4}-\d{2}-\d{2}(T\S+)?$/;

const text = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
const count = (v: unknown): number => (Array.isArray(v) ? v.length : Number(v) || 0);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const day = (v: unknown): string => (DAY.test(text(v)) ? fmtDay(text(v)) : "");
const kr = (v: unknown): string => (text(v) !== "" && Number.isFinite(Number(v)) ? fmtSek(Number(v), { decimals: Number(v) % 1 !== 0 }) : "");
/** A stored value as a reader says it: a day, a role, a code in words; e-mails, names and sentences as they are. */
const value = (v: unknown): string => {
  const s = text(v);
  return day(s) || VALUES[s] || (/^[a-z]+(_[a-z]+)+$/.test(s) ? words(s) : s);
};

/** The sum of a row's credits ("450 kr"), "" when it stores no amounts. */
const sum = (v: unknown): string => {
  const amounts = (Array.isArray(v) ? v : []).map((x) => text((x as Record<string, unknown> | null)?.amountSek)).filter(Boolean).map(Number);
  return amounts.length ? kr(Math.round(amounts.reduce((a, b) => a + b, 0) * 100) / 100) : "";
};
const record = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;

/** Whether features, limits or the number of locations differ (a feature left out is off). */
function contentsChanged(from: unknown, to: unknown): boolean {
  const [a, b] = [record(from), record(to)];
  const differs = (key: string, read: (v: unknown) => string) => {
    const [x, y] = [record(a[key]), record(b[key])];
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].some((k) => read(x[k]) !== read(y[k]));
  };
  return text(a.maxLocations) !== text(b.maxLocations) || differs("features", (v) => String(!!v)) || differs("limits", (v) => text(v));
}

export interface ActivityContext { nameOf: NameOf; locations?: { locationId: string; name?: string }[]; }

/** The facts of a row on one line, "" when there is nothing a person can use. Unknown keys and ids are never shown. */
export function activityFacts(e: AuditEntry, { nameOf, locations }: ActivityContext): string {
  const d = e.details ?? {};
  const facts: string[] = [];
  const add = (s: string | false | null | undefined) => { if (s && !facts.includes(s)) facts.push(s); };
  // someone who is gone says nothing more than the title does
  const known = (username: unknown) => { const n = text(username) && nameOf(text(username)); return /^an? /.test(n) ? "" : n; };
  const prefix = (p: string, s: string) => s && `${p} ${s}`;

  const free = (v: unknown) => {
    const f = record(v);
    const until = day(f.until);
    if (until) add(`free until ${until}, then ${planName(text(f.thenPlanId) || "starter")}`);
  };

  if (e.action === "plan_changed") {
    const [from, to] = [record(d.from), record(d.to)];
    const [a, b] = [planName(text(from.planId)), planName(text(to.planId))];
    add(a && b && a !== b ? `${a} to ${b}` : b);
    if (to.free) {                         // an own price here is what the plan after Free costs
      free(to.free);
      if (text(to.priceSek)) add(`${kr(to.priceSek)} per month after Free`);
    } else if (text(from.priceSek) !== text(to.priceSek)) add(text(to.priceSek) ? `own price ${kr(to.priceSek)} per month` : "list price");
    if (a === b && from.entitlements && to.entitlements && contentsChanged(from.entitlements, to.entitlements)) add("contents changed");
    return facts.join(", ");
  }

  add(text(d.name) || text(d.slug));
  if (e.action.startsWith("operator_") && !text(d.email) && !text(d.to)) add(known(d.target));
  if (!text(d.name)) add(known(d.operator));
  add(text(d.number));
  add(text(d.domain));
  if (text(d.email) !== text(d.to)) add(text(d.email));
  add(prefix("owner", text(d.ownerEmail)));
  if (text(d.locationId)) add(locations?.find((l) => l.locationId === text(d.locationId))?.name);
  if (text(d.from) && text(d.to)) add(`${value(d.from)} to ${value(d.to)}`);
  else {
    add(prefix("from", day(d.from)));
    add(prefix("to", text(d.to)));
  }
  if (!text(d.to)) add(VALUES[text(d.role)]);
  add(planName(text(d.planId) || text(d.thenPlanId)));
  free(d.free);
  add(text(d.period));
  // a refund can be a part of the credit note: the rest settles the invoice
  if (e.action === "invoice_refunded" && kr(d.refundedSek)) {
    add(`${kr(d.refundedSek)} refunded`);
    if (Number(d.totalSek) > Number(d.refundedSek)) add(`${kr(d.totalSek)} credited in all`);
  } else add(kr(d.totalSek) || kr(d.feeSek) || kr(d.interestSek) || (kr(d.priceSek) && `${kr(d.priceSek)} per month`));
  add(text(d.price));
  add(count(d.days) > 0 && `${plural(count(d.days), "day")} late`);
  add(prefix("from", day(d.startsAt)));
  add(prefix("ends", day(d.endsAt)));
  add(prefix("free until", day(d.freeUntil)));
  add(prefix("invoiced to", day(d.paidThrough)));
  add(d.offboardAtEnd === true && "then offboarded");
  add(count(d.hours) > 0 && plural(count(d.hours), "hour"));
  add(typeof d.locations === "number" && plural(d.locations, "location"));
  add(count(d.usersDisabled ?? d.usersEnabled) > 0 && plural(count(d.usersDisabled ?? d.usersEnabled), "user"));
  add(Array.isArray(d.credited) && plural(d.credited.length, "invoice"));
  add(typeof d.step === "string" && value(d.step));
  add(prefix("changed", list(d.fields).map((f) => FIELDS[f] ?? words(f)).join(", ")));
  add([...list(d.features), ...list(d.featuresTurnedOn)].map((f) => FEATURE_LABELS[f as keyof typeof FEATURE_LABELS]?.en ?? words(f)).join(", "));
  add(text(d.reason) !== "other" && value(d.reason));
  add(text(d.memo));
  add(value(d.error));
  if (e.action.startsWith("billing_free_days_credit")) {
    if (sum(d.credited)) add(`${sum(d.credited)} ex VAT`);
    if (sum(d.failed)) add(`${sum(d.failed)} ex VAT to credit by hand`);
    if (sum(d.settled)) add(`${sum(d.settled)} ex VAT`);
  } else add(count(d.failed) > 0 && `${count(d.failed)} failed`);
  add(d.told === false && "e-mail not sent");
  return facts.join(", ");
}
