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
  /** An estimate at the rate above. */
  sek: { total: string; vat: string; net: string } | null;
  services: { name: string; usd: string }[];
  popup: boolean;
};

export type CostFileFormat = "sie" | "pdf" | "csv";
export type CostFile = { filename: string; contentType: string; base64: string; warning?: string };

export type DriveStatus = {
  state: "not_configured" | "disconnected" | "connected";
  lastUpload: { month: string; at: string; url: string; state: "preliminary" | "ready" } | null;
  error: { code: string; message: string } | null;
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

/** Credits cover the whole bill: there is no voucher to book. */
export const nothingToBook = (r: CostReport) => r.state !== "waiting" && Number(r.usd.total) <= 0;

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
