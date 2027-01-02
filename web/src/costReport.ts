/**
 * The monthly AWS cost report (pages/CostsPage.tsx and the pop-up,
 * components/CostReportPopup.tsx): types of /platform/cost-report, the small
 * rules around them and saving a file the API sends as base64.
 */

export type CostState = "ready" | "preliminary" | "waiting";

export type CostReport = {
  environment: string;
  month: string;               // YYYY-MM
  months: string[];            // finished months, newest first
  days: number;
  daysLoaded: number;
  state: CostState;
  /** Decimal strings, 2 decimals. */
  usd: { costs: string; credits: string; vat: string; total: string };
  rate: { usdSek: string | number; date: string } | null;
  /** "invoice": the exact kronor on the month's AWS invoices (the whole organization; costs and credits
   * included). Else an estimate of this account at the rate above, or of the typed invoice amount. */
  sek: { total: string; vat: string; net: string; costs?: string; credits?: string } | null;
  source?: CostSource;
  invoices?: CostInvoice[];
  /** Invoiced months are booked from one environment ("prod"): set in the other one, which gives no Visma file. */
  bookedIn?: string | null;
  /** This environment's own account (Cost Explorer), USD. */
  services: { name: string; usd: string }[];
  popup: boolean;
};

export type CostSource = "invoice" | "estimate";

export type CostInvoice = {
  number: string;
  issuer: string;
  billingEntity?: string;
  issuedDate: string | null;
  type: "INVOICE" | "CREDIT_MEMO";
  /** null when AWS gave no SEK and no rate was found. */
  sek: { beforeTax: string; vat: string; total: string } | null;
  /** AWS gave no SEK for this one: converted. */
  sekEstimated?: boolean;
  usd: { total: string };
  rate: string | null;
};

/** The month's figures are the AWS invoices, exact. */
export const invoiced = (r: CostReport): boolean => r.source === "invoice";

/** "Amazon Web Services EMEA SARL" -> "AWS EMEA SARL", "Amazon Web Services, Inc." (Marketplace) -> "AWS Inc. Marketplace". */
export function issuerShort(invoice: Pick<CostInvoice, "issuer" | "billingEntity">): string {
  const name = (invoice.issuer || "AWS").replace(/^Amazon Web Services,?/, "AWS").replace(/\s+/g, " ").trim();
  return invoice.billingEntity === "AWS_MARKETPLACE" ? `${name} Marketplace` : name;
}

export type CostFileFormat = "sie" | "pdf" | "csv";
export type CostFile = { filename: string; contentType: string; base64: string; warning?: string };

export type DriveStatus = {
  state: "not_configured" | "disconnected" | "connected";
  lastUpload: { month: string; at: string; url: string; state: "preliminary" | "ready" } | null;
  error: { code: string; message: string } | null;
  /** Dev: only prod saves to Google Drive, so here the card is a demo. */
  demo?: boolean;
  /** The months of charges, newest first (api bank.py). */
  bank?: BankMonth[];
  overview?: BankOverview;
  /** The connection that fetches them from SEB (api banklink.py). */
  link?: BankLink;
};

export type BankLink = {
  state: "demo" | "not_configured" | "disconnected" | "pick" | "connected" | "ended";
  /** The day the consent at SEB ends, and whether that is near. */
  until?: string;
  soon?: boolean;
  /** Last four digits of the account. */
  account?: string | null;
  accounts?: { id: number; last4: string }[];
  fetched?: string | null;
  /** Nothing was fetched for six hours: the page asks for it. */
  due?: boolean;
  error?: { code: string; message: string } | null;
};

export type BankOverview = {
  /** `change` from the month before, only between two whole months. */
  months: { month: string; total: string; change: string | null }[];
  recurring: { name: string; amount: string }[];
};

/** One month of charges on the company's bank account; amounts are decimal strings in kronor. */
export type BankMonth = {
  month: string;
  from: string;
  to: string;
  /** From a statement file, or fetched from SEB. */
  source?: "statement" | "bank";
  /** It covers the whole month, and the month was over. */
  complete: boolean;
  total: string;
  url?: string | null;
  charges: { date: string; text: string; amount: string; invoice: string | null; invoiceUrl?: string | null }[];
  /** Charges without an invoice. */
  missing: number;
  /** AWS invoices issued in the period that are not on the account. */
  notCharged: { number: string; total: string }[];
};

export const COST_STATE_TEXT: Record<CostState, string> = { ready: "Ready", preliminary: "Preliminary", waiting: "Being prepared" };

export const isMonth = (s: string | null | undefined): s is string => !!s && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** "2026-11" -> "November 2026". */
export function monthLabel(month: string): string {
  if (!isMonth(month)) return month;
  const [y, m] = month.split("-").map(Number);
  return monthFormat.format(new Date(Date.UTC(y, m - 1, 1)));
}

/** Today's date in Stockholm (the report's calendar): "2026-12-01". */
export function stockholmDay(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export type SekFigures = { costs: number; credits: number; vat: number; total: number };

/** A decimal string as [integer, decimals]: "-10.5321" -> [-105321n, 4]. */
function exact(value: string | number): [bigint, number] {
  const [whole, frac = ""] = String(value).split(".");
  return [BigInt(whole + frac), frac.length];
}
const ore = (value: string | number): bigint => BigInt(Math.round(Number(value) * 100));
/** a * b / c to the nearest integer, halves away from zero (as the API rounds). */
function scaled(a: bigint, b: bigint, c: bigint): bigint {
  const n = a * b, abs = (x: bigint) => (x < 0n ? -x : x);
  const q = (abs(n) * 2n + abs(c)) / (abs(c) * 2n);
  return (n < 0n) !== (c < 0n) ? -q : q;
}

/**
 * Costs, credits, VAT and the total in kronor, or null when there is no SEK
 * amount. The total is the typed invoice amount, else the API's estimate; the
 * same sums as the files (api cost_report.py): credits and VAT in proportion,
 * costs the rest, so costs + credits + vat is the total to the öre.
 */
export function sekFigures(report: CostReport, invoiceSek?: string): SekFigures | null {
  if (invoiced(report) && report.sek?.costs !== undefined && report.sek.credits !== undefined) {
    const kr = (v: string) => Number(ore(v)) / 100;
    return { costs: kr(report.sek.costs), credits: kr(report.sek.credits), vat: kr(report.sek.vat), total: kr(report.sek.total) };
  }
  const usdTotal = ore(report.usd.total);
  const typed = invoiceSek !== undefined && usdTotal > 0n ? invoiceSek : undefined;
  const totalText = typed ?? report.sek?.total;
  if (totalText === undefined) return null;
  const total = ore(totalText);
  const part = (usd: string): bigint => {
    if (usdTotal > 0n) return scaled(ore(usd), total, usdTotal);
    if (!report.rate) return 0n;
    const [rate, decimals] = exact(report.rate.usdSek);
    return scaled(ore(usd), rate, 10n ** BigInt(decimals));
  };
  const vat = typed === undefined && report.sek ? ore(report.sek.vat) : part(report.usd.vat);
  const credits = part(report.usd.credits);
  const kronor = (v: bigint) => Number(v) / 100;
  return { costs: kronor(total - vat - credits), credits: kronor(credits), vat: kronor(vat), total: kronor(total) };
}

/** Booked from another environment: no Visma file here. */
export const bookedElsewhere = (r: CostReport): boolean => r.state !== "waiting" && !!r.bookedIn;

/** Credits cover the whole bill: there is no voucher to book. */
export const nothingToBook = (r: CostReport) =>
  r.state !== "waiting" && Number(invoiced(r) && r.sek ? r.sek.total : r.usd.total) <= 0;

export const MAX_INVOICE_SEK = 10_000_000;

/** The amount typed from the AWS invoice: "12 345,67" or "12345.67". Empty is fine (the estimate is used). */
export function parseSek(text: string): { value?: string; error?: string } {
  const t = text.replace(/\s/g, "").replace(/(kr|sek)$/i, "").replace(",", ".");
  if (!t) return {};
  if (!/^\d+(\.\d{1,2})?$/.test(t) || Number(t) <= 0 || Number(t) > MAX_INVOICE_SEK) {
    return { error: "Write the amount like this: 12345,67." };
  }
  return { value: t };
}

/** Saves a file the API sent (base64), in browsers, the installed web app and the desktop app alike. */
export function saveFile(file: CostFile): void {
  const raw = atob(file.base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: file.contentType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = file.filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Not at once: Safari reads the blob after the click returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Leaving for another site (Google's sign-in); an object so tests can watch it. */
export const browser = { go: (url: string) => window.location.assign(url) };
