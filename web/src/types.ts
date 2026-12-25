export type TenantStatus =
  | "provisioning" | "provisioning_failed" | "active" | "suspended" | "offboarding" | "offboarded" | "purged";

import type { LimitKey } from "./contracts";

export type Features = Record<string, boolean>;
/** Plan and tenant limits (CONTRACTS.md 2); a missing limit counts as its default. */
export type Limits = Partial<Record<LimitKey, number>>;

export interface Plan {
  planId: string;
  name: string;
  maxLocations: number;
  features: Features;
  limits?: Limits;
  /** Monthly price excluding VAT (the plan's default; a customer can have their own). */
  priceSek?: number | null;
  /** The Free plan: no monthly charge, Pro's features. */
  free?: boolean;
}

/** The Free plan's period: until = the last free day (null = no end date), then the plan after it. */
export interface FreePeriod {
  until: string | null;
  since?: string | null;
  switchOn?: string | null;
  thenPlanId: string;
  thenPlanName?: string | null;
  thenPriceSek?: number | null;
  /** thenPriceSek is the customer's own price (kept while on Free). */
  thenOwnPrice?: boolean;
  noticeSentFor?: string | null;
}

/** What PUT .../plan and the New customer form send with planId "free":
 * a preset (the end date computed by the API) or, for an older customer, the date as saved. */
export type FreeInput =
  | { preset: "until_changed" | "3m" | "6m"; thenPlanId?: string }
  | { until: string | null; thenPlanId: string };

export type BillingTerms = "trial" | "subscription";

export interface Address {
  street: string;
  postalCode: string;
  city: string;
  country?: string;
}

export interface StripeState {
  accountId?: string;
  chargesEnabled?: boolean;
  payoutsEnabled?: boolean;
  detailsSubmitted?: boolean;
  requirementsDue?: string[];
  disconnected?: boolean;
  updatedAt?: string;
}

export interface Tenant {
  tenantId: string;
  name: string;
  slug: string;
  status: TenantStatus;
  planId: string;
  /** Dev console: "test" = a test customer (sandbox sites, simulated own domains); "prod-link" = a prod customer's dev side. */
  siteKind?: "test" | "prod-link";
  /** Dev console: the customer's dev twin (API devtwin.py, docs/DEV-TWINS.md). */
  devTwin?: DevTwin;
  /** Dev console: the prod customer this is the twin of. */
  twinOf?: { env: "prod"; tenantId: string; linkedAt?: string };
  /** Dev console: a prod customer's twin was refused here (slug clash). */
  twinClash?: { code: string; message: string; at: string; prodTenantId?: string };
  /** Dev console: prod offboarded the real customer (the twin is only flagged). */
  twinProdOffboardedAt?: string;
  /** Dev console: the last copy of the real restaurant's public content. */
  devTwinContent?: DevTwin & { copiedAt?: string };
  /** featuresEver: every feature key ever turned on (read-only; only grows, CONTRACTS.md 9.2). */
  entitlements: { maxLocations: number; features: Features; limits?: Limits; featuresEver?: string[] };
  locationCount: number;
  ownerEmail?: string;
  ownerName?: string;
  ownerPhone?: string;
  legalName?: string;
  orgNumber?: string;
  vatNumber?: string;
  contactEmail?: string;
  contactPhone?: string;
  billingEmail?: string;
  senderName?: string;
  replyToEmail?: string;
  address?: Address;
  branding?: Record<string, unknown>;
  notes?: string;
  primaryDomain?: string;
  stripe?: StripeState;
  lastError?: string;
  createdAt?: string;
  createdBy?: string;
  updatedAt?: string;
  offboardedAt?: string;
  /** When tenant-purge deletes the data and the website repo (set at
   * offboarding); Restore works until then. */
  purgeAt?: string;
  purgeStartedAt?: string;
  purgedAt?: string;
  /** Kom igång (application tenant-setup): each step's state, and when it was first finished. */
  setupState?: SetupState;
  setupCompletedAt?: string;
  billing?: Omit<Partial<Billing>, "free"> & { customerId?: string; freeUntil?: string; freeThenPlanId?: string;
                                                         freeSince?: string; freePreset?: string };
}

export interface TenantSummary {
  tenantId: string;
  name: string;
  slug: string;
  legalName?: string;
  orgNumber?: string;
  status: TenantStatus;
  planId: string;
  locationCount: number;
  maxLocations?: number;
  chargesEnabled: boolean;
  primaryDomain?: string;
  ownerEmail?: string;
  /** Dev console: "twin" = a prod customer's dev twin, "test" = a dev test customer. */
  devKind?: "twin" | "test";
  createdAt?: string;
  /** On the Free plan: the last free day, null = no end date. */
  freeUntil?: string | null;
  /** Kom igång progress (application tenant-setup); null until evaluated once. */
  setup?: SetupSummary | null;
}

/** Kom igång progress: finished = done + skipped steps. */
export interface SetupSummary {
  finished: number;
  total: number;
  complete: boolean;
  completedAt?: string | null;
}

export type SetupStepState = "done" | "skipped" | "open";

/** PROFILE.setupState, written by the application's tenant-setup function. */
export interface SetupState {
  complete: boolean;
  total: number;
  done: number;
  skipped: number;
  open: number;
  evaluatedAt?: string;
  steps: {
    id: string;
    labelEn: string;
    scope: "tenant" | "location";
    state: SetupStepState;
    locations?: { locationId: string; name: string; state: SetupStepState }[];
  }[];
}

/** An operator notice (the bell): today only "a restaurant finished Kom igång". */
export interface OperatorNotice {
  id: string;
  kind: "setup_completed";
  tenantId: string;
  tenantName?: string | null;
  at: string;
  seenAt?: string | null;
}

export interface Location {
  locationId: string;
  tenantId: string;
  name: string;
  address: string;
  phone?: string;
  email?: string;
  stripeAccountId?: string;
  createdAt?: string;
}

export type LocationInput = { name: string; address: string; phone?: string; email?: string; stripeAccountId?: string };

export interface Domain {
  domain: string;
  kind: "platform" | "custom";
  status: string;
  primary: boolean;
  lastError?: string;
  distributionTenantId?: string;
}

export interface Money {
  amount: number;
  currency: string;
}

/** Who has to act on an own-domain order: the restaurant (with Swedish steps) or Booqy. */
export type DomainWho = "restaurant" | "booqy";

/** A record the restaurant adds at its registrar (own domain, DNS records mode). */
export interface RequiredRecord {
  type: "CNAME" | "Forwarding";
  name: string;
  host: string;
  value: string;
  purpose: string;
}

/** An own-domain order: bought, moved to Booqy, name servers pointed at us, or DNS records at their registrar. */
export interface Zone {
  domain: string;
  mode: "register" | "transfer_in" | "connect" | "records" | "transfer";
  status: string;
  statusDetail?: string;
  nameServers?: string[];
  price?: Money;
  renewalPrice?: Money;
  makePrimary?: boolean;
  lastError?: string;
  requestedAt?: string;
  requestedBy?: string;
  updatedAt?: string;
  importedRecords?: number;
  verificationRequired?: boolean;
  hasDocument: boolean;
  supportCase?: SupportCase;
  registrar?: "route53" | "external";
  transferable?: boolean;
  transfer?: {
    status: string;
    statusDetail?: string;
    price?: Money;
    error?: string;
    requestedAt?: string;
    completedAt?: string;
    supportCase?: SupportCase;
  };
  canonicalHost?: string;
  aliasHosts?: string[];
  devHost?: string;
  devStatus?: string;
  devError?: string;
  who?: DomainWho;
  errorCode?: string;
  /** Swedish: what the restaurant reads (and gets by e-mail). */
  lastErrorSv?: string;
  restaurantSteps?: string;
  records?: RequiredRecord[];
  attempt?: number;
  simulated?: boolean;
  simState?: string;
  remindersSent?: number;
  expiresAt?: string;
  autoRenew?: boolean;
  liveAt?: string;
  registered?: boolean;
  canRetry?: boolean;
  canResubmit?: boolean;
  canRemove?: boolean;
}

/** Before moving a domain to Booqy. */
export interface TransferInCheck {
  domain: string;
  supported: boolean;
  transferable: boolean;
  transferability?: string;
  reason?: string | null;
  price?: Money | null;
  renewalPrice?: Money | null;
  verificationRequired?: boolean;
  dnssec?: boolean;
  simulated?: boolean;
  errorCode?: string;
  who?: DomainWho;
  lastError?: string;
  lastErrorSv?: string;
}

export type SimulateEvent = "approve" | "reject" | "expire" | "records_added" | "ns_switched";

export interface TransferCheck {
  domain: string;
  transferable: boolean;
  transferability?: string;
  reason?: string | null;
  price?: Money | null;
  renewalPrice?: Money | null;
  verificationRequired?: boolean;
}

export interface DomainOffer {
  domain: string;
  availability: string;
  available: boolean;
  sellable: boolean;
  verificationRequired: boolean;
  price?: Money | null;
  renewalPrice?: Money | null;
}

export interface DnsRecord {
  name: string;
  type: string;
  ttl: number;
  values: string[];
  skip?: string | null;
}

export interface DnsScan {
  domain: string;
  nameServers: string[];
  dnssec: boolean;
  registered: boolean;
  records: DnsRecord[];
}

export interface SupportCase {
  service: string;
  category: string;
  subject: string;
  body: string;
}

export interface RegistrantContact {
  legalName: string;
  orgNumber: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: { street: string; postalCode: string; city: string };
}

export interface AuditEntry {
  action: string;
  by: string;
  at: string;
  details?: Record<string, unknown>;
}

export interface TenantDetail {
  tenant: Tenant;
  domains: Domain[];
  zones: Zone[];
  locations: Location[];
  userCount: number;
  onboarding: { status: string; startDate: string; stopDate?: string } | null;
  audit: AuditEntry[];
  /** Cursor of the older entries (api.tenantAudit); null or missing: that was all. */
  auditNext?: string | null;
  /** Guest SMS sent this calendar month against the smsPerMonth allowance. */
  smsUsage?: SmsUsage;
}

export interface SmsUsage {
  month: string;
  used: number;
  limit: number;
  /** Messages that went by e-mail because the allowance was used up. */
  fellBack: number;
  resetsOn: string;
}

export type UserRole = "owner_user" | "staff_user";

export interface TenantUser {
  cognitoSub: string;
  email: string;
  name?: string;
  phone?: string;
  role: UserRole;
  status?: string;
  locationId?: string;
  createdAt?: string;
  /** Never signed in yet (temporary password unused). */
  invited?: boolean;
  /** Signs in with a code from an authenticator app too. */
  twoStep?: boolean;
  /** A feature's own account (the phone assistant): no sign-in, nothing to change. */
  system?: boolean;
}

/** Staff permissions as the owner edits them (application shared/staff_access.py owner_view). */
export interface StaffAccess {
  areas: string[];
  defaults: string[];
  users: Record<string, { add: string[]; remove: string[] }>;
  version: number;
}

export interface NewTenantInput {
  name: string;
  slug: string;
  planId: string;
  ownerName: string;
  ownerEmail: string;
  ownerPhone?: string;
  legalName?: string;
  orgNumber?: string;
  vatNumber?: string;
  contactEmail?: string;
  contactPhone?: string;
  billingEmail?: string;
  senderName?: string;
  replyToEmail?: string;
  billing?: { terms: BillingTerms; priceSek?: number; startInvoicing?: boolean; startDate?: string;
              collectionMethod?: "send_invoice" | "charge_automatically"; collectionPreference?: "card" | "invoice" };
  address?: Address;
  notes?: string;
  overrides?: { maxLocations?: number; features?: Features; limits?: Limits };
  /** With planId "free": its end date (null = none) and the plan after it. */
  free?: FreeInput;
  locations: LocationInput[];
}

export interface OperatorAccount {
  username: string;
  email: string;
  name: string;
  /** FORCE_CHANGE_PASSWORD = invited, hasn't signed in yet */
  status: string;
  enabled: boolean;
  createdAt?: string;
  updatedAt?: string;
  /** Presigned link to the operator's profile picture (1 h), or null. */
  avatarUrl?: string | null;
  /** owner = may change any operator's e-mail and is the only one who disables or deletes an owner. */
  role?: "owner" | "operator";
}

/** GET /platform/operators */
export interface OperatorList {
  operators: OperatorAccount[];
  /** The signed-in operator is an owner (from their token). */
  canChangeEmail: boolean;
  /** Booqy's own activity, newest first: operators, and customers offboarded or deleted. */
  audit: AuditEntry[];
}

/** Dev mail outbox (GET /platform/outbox) - dev only. */
export interface OutboxSummary {
  id: string;
  at: string;
  channel: "email" | "sms";
  to: string;
  /** Email subject, or the first 120 characters of an SMS. */
  subject: string | null;
}

export interface OutboxMessage {
  id: string;
  at: string;
  channel: "email" | "sms";
  to: string;
  from?: string | null;
  replyTo?: string[];
  subject?: string;
  text?: string;
  html?: string | null;
}

/** News to the restaurant owners (Mail page). */
export interface MailLogo {
  kind: "booqy" | "custom";
  name?: string | null;
  /** The one colour the logo is drawn in; null keeps the file's own colours. */
  color?: string | null;
  /** The logo as shown in the email (data URI), for the picker's preview. */
  dataUrl: string;
}

export interface MailTemplate {
  senderName: string;
  replyTo: string;
  accentColor: string;
  signature: string;
  footer: string;
  logo: MailLogo;
  /** The no-reply address the platform sends from (read-only). */
  from: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface MailTemplateInput {
  senderName: string;
  replyTo: string;
  accentColor: string;
  signature: string;
  footer: string;
  /** dataUrl (the finished PNG) only when the logo or its colour changed;
   * without it the saved logo is kept. */
  logo: { kind: "booqy" | "custom"; dataUrl?: string; name?: string; color?: string | null };
}

export interface MailRecipient {
  email: string;
  name: string;
  tenantName: string;
  tenantId: string;
}

export type NewsletterStatus = "sending" | "sent" | "partly_sent" | "failed";

export interface Newsletter {
  newsletterId: string;
  subject: string;
  body: string;
  status: NewsletterStatus;
  createdAt: string;
  createdBy: string;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  finishedAt?: string;
  lastError?: string;
  /** Still "sending" but nothing has happened for minutes: Resume carries on. */
  stalled?: boolean;
}

export interface NewsletterRecipient {
  email: string;
  tenantName: string;
  status: "pending" | "sent" | "failed";
  error?: string;
}

// ------------------------------------------------------------------ finance
/** Where a customer's agreement stands; past_due only on Finance rows while an invoice is overdue. */
export type BillingStatus = "none" | "scheduled" | "active" | "ending" | "ended" | "past_due";

export interface BillingPlan {
  planId?: string;
  name?: string;
  priceSek?: number | null;
  free?: boolean;
}

/** What the next invoice (on the 1st, for that calendar month in advance) would carry. */
export interface InvoicePlan {
  periodStart: string;
  periodEnd: string;
  period: string;
  days: number;
  activeDays: number;
  /** Days charged (the rest of the active days were free). */
  billedDays?: number;
  monthlySek: number;
  feeSek: number;
  feeText: string;
  totalSek: number;
  final: boolean;
  nothingToInvoice?: boolean;
}

export interface Billing {
  customerId?: string;
  status: BillingStatus;
  subscribed: boolean;
  /** trial = try-out period: leaves with the current period, becomes a subscription after trialMonths; subscription = notice period. */
  terms: BillingTerms;
  termsSince?: string;
  trialEndsAt?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  /** The customer's own monthly price ex VAT, or null for the plan's. */
  priceSek?: number | null;
  /** What they pay per period ex VAT (own price or the plan's). */
  monthlySek?: number | null;
  /** On the Free plan: its period; null on any other plan. */
  free?: FreePeriod | null;
  /** How the next invoice is collected: the card (preference card and a card on file), else emailed. */
  collectionMethod: "send_invoice" | "charge_automatically";
  /** card = charged automatically (default, emailed with 10 days until a card exists); invoice = emailed, 30 days. */
  collectionPreference: "card" | "invoice";
  hasCard: boolean;
  cardBrand?: string | null;
  cardLast4?: string | null;
  cardAddedAt?: string | null;
  /** advance = calendar months on the 1st; arrears = the old 25th cycle until its closing invoice. */
  cycle?: "advance" | "arrears";
  /** The last day invoiced. */
  paidThrough?: string | null;
  /** Where invoices go (the billing email, else the owner's). */
  billingEmail?: string | null;
  reminderSteps?: number[];
  finalNoticeDays?: number;
  /** Booqy's own invoice details missing from the configuration. */
  sellerMissing?: string[];
  pastDueSince?: string;
  autoSuspended: boolean;
  lastPaidAt?: string;
  lastPaymentFailedAt?: string;
  startedAt?: string;
  startedBy?: string;
  lastInvoicedPeriodEnd?: string | null;
  offboardAtEnd: boolean;
  noticeMonths: number;
  trialMonths: number;
  daysUntilDue: number;
  suspendAfterDays: number;
  plan: BillingPlan;
  legacySubscriptionId?: string | null;
  pendingSubscriptionId?: string | null;
  /** The current period so far; null when nothing runs. */
  nextInvoice: (InvoicePlan & { date: string; dueDate: string; kind?: "advance" | "closing" }) | null;
  /** Complete periods not invoiced yet (a missed run). */
  pendingPeriods: number;
  /** Earlier agreements that ended but are still on the next invoice (left and came back). */
  previous?: { startsAt: string; endsAt: string }[];
}

export interface Invoice {
  invoiceId: string;
  number?: string;
  status: "draft" | "open" | "paid" | "void" | "uncollectible";
  subtotalSek: number;
  taxSek: number;
  totalSek: number;
  amountPaidSek: number;
  amountRemainingSek: number;
  outstandingSek: number;
  createdAt?: string;
  dueDate?: string;
  paidAt?: string;
  periodStart?: string;
  periodEnd?: string;
  hostedInvoiceUrl?: string;
  invoicePdf?: string;
  paidOutOfBand: boolean;
  /** yyyy-mm of the period the invoice is for */
  month?: string | null;
  daysLate: number;
  remindersSent: number;
  lastReminderAt?: string;
  lateFeeSek?: number | null;
  interestSek?: number | null;
  collectionMethod?: "send_invoice" | "charge_automatically" | null;
  /** advance (a month), closing (the switch from arrears), fees (reminder fee, förseningsersättning, interest), period (old). */
  kind?: string | null;
  reminderStep?: number | null;
  /** The period's lines, when the console built the invoice; SMS only on invoices from before SMS were included. */
  feeSek?: number | null;
  smsParts?: number | null;
  smsSek?: number | null;
  /** Credit notes on it, incl VAT: paid back to the card, and the rest (to the customer's balance, or lowering what is owed). */
  refundedSek?: number;
  creditedSek?: number;
  /** What can still be refunded (paid) or credited (paid or open), incl VAT. */
  creditableSek?: number;
  /** Paid by card (not outside Stripe): can go back to the card. */
  refundable?: boolean;
}

/** POST .../billing/credit-notes: one result per invoice. */
export type CreditNoteResult =
  | { invoiceId: string; ok: true; creditNoteId: string; number?: string; totalSek: number; refundedSek: number; creditedSek: number; pdf?: string }
  | { invoiceId: string; ok: false; error: string; message: string; leftSek?: number };

export interface CreditNotesResponse {
  results: CreditNoteResult[];
  ok: number;
  failed: number;
  refundedSek: number;
  creditedSek: number;
}

/** One line of an invoicing run (preview or real). */
export interface InvoicingLine extends InvoicePlan {
  tenantId: string;
  name: string;
  invoiceId?: string | null;
  number?: string;
  delivery?: string;
  hostedInvoiceUrl?: string;
}

export interface InvoicingRun {
  dryRun: boolean;
  today: string;
  invoices: InvoicingLine[];
  skipped: InvoicingLine[];
  errors: { tenantId: string; name: string; error: string }[];
  migrated: { tenantId: string; name: string }[];
  /** Customers whose setup has not succeeded: invoiced from the day it does. */
  notSetUp?: { tenantId: string; name: string }[];
  totalSek: number;
}

/** One row of the Payments view: an invoice with its customer. */
export interface PaymentRow extends Invoice {
  tenantId: string;
  name: string;
  slug: string;
  orgNumber?: string;
  tenantStatus: TenantStatus;
}

export interface PaymentsView {
  period: { from: string; to: string; status: string };
  summary: {
    invoices: number; paid: number; open: number; overdue: number;
    invoicedSek: number; collectedSek: number; outstandingSek: number; overdueSek: number;
    lateFeesSek: number; interestSek: number;
    /** Paid back to the card, ex VAT; collectedSek is net of it. */
    refundedSek?: number;
  };
  invoices: PaymentRow[];
}

export interface BillingView {
  billing: Billing;
  invoices: Invoice[];
}

export interface FinanceKpis {
  mrrSek: number;
  revenueSek: number;
  /** Net of refunds (refundedSek, paid back to the card). */
  collectedSek: number;
  refundedSek?: number;
  outstandingSek: number;
  /** USD, as AWS Billing and Cost Explorer report it: the whole AWS bill ("platform") without a
   * customer filter, else the customer's allocated share. Costs are never converted.
   * null while Cost Explorer has no day in the range yet (costLoaded false). */
  costUsd: number | null;
  /** Cost Explorer has a day in (or after) the range's start: the nightly run has loaded it. */
  costLoaded?: boolean;
  /** MRR over the range: one month's MRR per calendar month in it (this month: today's MRR). */
  recurringSek?: number;
  /** The AWS cost in SEK at each day's rate: only to share the MRR between profit and cost. */
  costAtRateSek?: number | null;
  costScope?: "platform" | "allocated";
  /** The part of costUsd allocated to the customers shown. */
  allocatedCostUsd?: number;
  /** Bill not allocated to the customers shown: days nobody was active, customers left out by the filter. */
  unallocatedUsd?: number;
  /** The whole bill per bucket (platform scope only). */
  costSplitUsd?: CostSplit | null;
  /** SEK: gross margin, MRR over the range minus the AWS cost at each day's USD/SEK rate
   * (FinanceOverview.fx); null without a rate or before the cost is loaded. Percent of recurringSek. */
  marginSek: number | null;
  marginPct: number | null;
  customers: number;
  activeCustomers: number;
  payingCustomers: number;
  newCustomers: number;
  churnedCustomers: number;
  churnPct: number | null;
  arpuSek: number | null;
  bookings: number;
  orders: number;
  costPerBookingUsd: number | null;
  costPerOrderUsd: number | null;
  requests: number;
  emails: number;
  sms: number;
  /** Customers on the Free plan (0 kr MRR). */
  freeCustomers?: number;
  /** SMS are included in the price: the parts sent and their share of the AWS bill (our cost, USD;
   * null for one location, which has no cost split). */
  smsParts: number;
  smsCostUsd: number | null;
}

export interface CostSplit { baseline: number; requests: number; email: number; sms: number }

/** The Riksbank USD/SEK rates the margin used (cost itself stays USD). */
export interface FinanceFx {
  source: string;
  from: string;
  to: string;
  min: number;
  max: number;
  latest: number;
  latestDate: string;
  days: number;
}

export interface FinancePoint {
  day: string;
  invoicedSek: number;
  paidSek: number;
  /** USD */
  costUsd: number;
  allocatedCostUsd?: number;
  mrrSek: number;
  bookings: number;
  orders: number;
  requests: number;
  activeTenants: number;
  smsParts?: number;
}

export interface FinanceTenantRow {
  tenantId: string;
  name: string;
  slug: string;
  orgNumber?: string;
  legalName?: string;
  status: TenantStatus;
  planId?: string;
  billingStatus: BillingStatus;
  pastDueSince?: string;
  mrrSek: number;
  revenueSek: number;
  collectedSek: number;
  creditedSek: number;
  refundedSek?: number;
  outstandingSek: number;
  /** MRR over the range (see FinanceKpis.recurringSek); the margin is this minus the cost. */
  recurringSek?: number;
  /** Every cost figure and the margin are null while the AWS cost is not loaded. */
  costUsd: number | null;
  /** Also null for one location, as is smsCostUsd. */
  costSplitUsd: CostSplit | null;
  marginSek: number | null;
  marginPct: number | null;
  bookings: number;
  orders: number;
  requests: number;
  emails: number;
  sms: number;
  marketingEmails: number;
  smsParts: number;
  smsCostUsd: number | null;
  /** On the Free plan (MRR 0), with its last free day. */
  free?: boolean;
  freeUntil?: string | null;
  smsByType?: { booking: number; reminder: number; order: number; catering: number };
  costPerBookingUsd: number | null;
  costPerOrderUsd: number | null;
  activeDays: number;
  invoiceCount: number;
  createdAt?: string;
  offboardedAt?: string;
}

export interface FinanceJob {
  startedAt?: string;
  finishedAt?: string;
  days?: string[];
  done?: string[];
  warnings: string[];
}

export interface FinanceOverview {
  period: { from: string; to: string; days: number; includeInactive: boolean; tenantId: string | null;
            locationId?: string | null; revenueScope?: "tenant" | null };
  /** The picked customer's locations (for the location filter). */
  locations?: { locationId: string; name?: string }[];
  kpis: FinanceKpis;
  series: FinancePoint[];
  tenants: FinanceTenantRow[];
  attention: {
    pastDue: { tenantId: string; name: string; since: string; status: TenantStatus }[];
    noSubscription: { tenantId: string; name: string; createdAt?: string }[];
  };
  job: FinanceJob | null;
  asOf: string | null;
  /** Newest day the AWS cost is known for (Cost Explorer lags about a day). */
  costAsOf?: string | null;
  /** The USD/SEK rates behind the margin; null when none is known yet. */
  fx?: FinanceFx | null;
}

export interface FinanceTenantDetail {
  period: { from: string; to: string };
  tenant: FinanceTenantRow;
  fx?: FinanceFx | null;
  series: FinancePoint[];
  days: Record<string, unknown>[];
  invoices: Invoice[];
}

/** One deploy run of a site repo (GitHub Actions, workflow Deploy). */
export interface SiteDeploy {
  status: string;
  conclusion: string | null;
  sha: string;
  at: string;
  by: string | null;
  event: string;
  url: string;
}

/** Where one environment's site answers: its slug address always, its
 * own domain once mounted (prod www.<domain>, dev dev.<domain>). */
export interface SiteHosting {
  slugUrl?: string | null;
  host?: string | null;
  state: "slug_only" | "not_mounted" | "attaching" | "live" | "failed" | "unknown";
  /** The domain row's own status (pending_dns, pending_validation, ...). */
  status?: string | null;
  lastError?: string | null;
  /** The CNAME target of that environment's restaurant-site distribution. */
  cnameTarget?: string;
  canMount?: boolean;
  /** Booqy runs the domain's DNS: Mount writes the record itself. */
  dnsByBooqy?: boolean;
  /** Dev: the own domain that has to be live in production first. */
  waitsFor?: string | null;
  /** A test customer's mapped own domain (example.se for example-se.test.booqy.se). */
  mappedFrom?: string | null;
}

/** Website tab: the restaurant's own site repo site-<slug>. */
export interface SiteStatus {
  enabled: true;
  repo: string;
  org: string;
  environment: "dev" | "prod";
  status: "none" | "creating" | "ready" | "failed" | "archived" | "legacy";
  /** site: a real customer's repo (BooqyCustomers); test: a dev console test customer (BooqyCustomersDev,
   * main and dev both in the dev account sandbox); legacy: a dev customer from before test sites. */
  kind?: "site" | "test" | "legacy";
  /** Test customers: where each branch answers. */
  urls?: { main: string; dev: string };
  lastError?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  repoExists?: boolean;
  repoUrl?: string;
  archived?: boolean;
  /** Real sites: dev and prod; test customers: dev and main. */
  deploys?: Partial<Record<"dev" | "prod" | "main", SiteDeploy | null>>;
  /** Prod console: both environments; dev console: dev only; a test customer: main and dev. */
  hosting?: Partial<Record<"dev" | "prod" | "main", SiteHosting>>;
  /** This environment's booqy.json section: public values only. */
  config: {
    tenantId: string;
    apiBaseUrl: string;
    menuImageBaseUrl: string;
    stripePublishableKey: string;
    turnstileSiteKey: string;
    previewUrl?: string;
    domain?: string;
  };
}

/** An error report from Booqy Admin (support-reports Lambda). Never holds tokens or form contents. */
export type SupportReport = {
  reportId: string;
  tenantId: string;
  tenantName: string | null;
  userSub: string;
  role: string | null;
  code: string;
  status: number;
  path: string;
  requestId: string | null;
  appVersion: string | null;
  userAgent: string | null;
  createdAt: string;
  handled: boolean;
  handledAt: string | null;
  handledBy: string | null;
};

// ---------------------------------------------------------------- printers
/** A location's kitchen printer (application shared/printing.py, Print table). */
export type PrinterKind = "kok" | "dryck" | "annat";
export type Printer = {
  deviceId: string; name: string; kind: PrinterKind; protocol: "star" | "epson" | "sim";
  online: boolean; lastSeenAt?: string; createdAt?: string; simulated?: boolean;
};
/** ok: every printer connected; offline: one or more not; none: no printer;
 * skipped: no printer, the owner chose "Inga skrivare än". */
export type PrinterStatus = "ok" | "offline" | "none" | "skipped";
export type LocationPrinters = {
  locationId: string; status: PrinterStatus; setupSkipped: boolean; autoPrint: boolean; printers: Printer[];
};
export type PrinterSummary = { status: PrinterStatus | null; printers: number; offline: number; locations: number };
/** A new printer: the connection details are returned once. */
export type AddedPrinter = { printer: Printer; username?: string; secret?: string; serverUrl?: string | null };

/** A dev twin's seed: every Kom igång step set up with test data (dev only). */
export interface DevTwin {
  status: "queued" | "running" | "ready" | "partial" | "failed" | "skipped";
  requestedAt?: string;
  requestedBy?: string;
  startedAt?: string;
  finishedAt?: string;
  ownerEmail?: string;
  error?: string;
  steps: Record<string, { ok: boolean; note?: string }>;
}
/** "Refresh all dev twins": the twins queued, and those left alone and why. */
export interface DevTwinRefreshAll {
  queued: string[];
  skipped: { slug: string; reason: string }[];
}

/** Booqy super users (api booqy_access.py): who may open a restaurant's admin for support. */
export interface BooqyGrant { operator: string; name: string; email?: string | null; grantedBy?: string | null; grantedAt?: string | null }
export interface BooqySession { sessionId: string; operator: string; name: string; reason: string; openedAt?: string; expiresAt: string }
export interface BooqyLogRow {
  at: string; operator?: string | null; name?: string | null; method?: string | null;
  routeKey?: string | null; path?: string | null; outcome?: string | null; reason?: string | null;
}
export interface BooqyAccessView {
  /** The signed-in operator's username. */
  me: string;
  /** Platform owner: may add and remove anyone. */
  canManage: boolean;
  grants: BooqyGrant[];
  sessions: BooqySession[];
  addable: { operator: string; name: string; email?: string | null }[];
}
/** The link holds a one-time password: never log, store or show it. */
export interface BooqyOpened { sessionId: string; expiresAt: string; link: string }
