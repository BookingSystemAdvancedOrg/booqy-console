import type { CostInvoice, CostReport, DriveStatus } from "../costReport";

export const costReport = (extra: Partial<CostReport> = {}): CostReport => ({
  environment: "prod", month: "2026-11", months: ["2026-11", "2026-10", "2026-09"], days: 30, daysLoaded: 30, state: "ready",
  usd: { costs: "1250.00", credits: "-100.00", vat: "287.50", total: "1437.50" },
  rate: { usdSek: "10.5321", date: "2026-11-30" },
  sek: { total: "15139.89", vat: "3027.98", net: "12111.91" },
  services: [{ name: "AWS Lambda", usd: "700.00" }, { name: "Amazon DynamoDB", usd: "350.00" }, { name: "Other", usd: "100.00" }],
  popup: true, ...extra,
});

/** November 2026 as invoiced (the golden figures of the API test). */
export const NOV_INVOICES: CostInvoice[] = [
  { number: "EUINSE26-509869", issuer: "Amazon Web Services EMEA SARL", billingEntity: "AWS", issuedDate: "2026-12-02", type: "INVOICE",
    sek: { beforeTax: "20.31", vat: "5.08", total: "25.39" }, sekEstimated: false, usd: { total: "2.50" }, rate: "10.15326259038" },
  { number: "EUINSE26-509870", issuer: "Amazon Web Services EMEA SARL", billingEntity: "AWS", issuedDate: "2026-12-02", type: "INVOICE",
    sek: { beforeTax: "1485.42", vat: "371.36", total: "1856.78" }, sekEstimated: false, usd: { total: "182.88" }, rate: "10.15326259038" },
  { number: "IINSE26-19197", issuer: "Amazon Web Services, Inc.", billingEntity: "AWS_MARKETPLACE", issuedDate: "2026-12-02", type: "INVOICE",
    sek: { beforeTax: "47.78", vat: "11.92", total: "59.70" }, sekEstimated: false, usd: { total: "5.76" }, rate: "10.3652260002" },
  { number: "AMCSUS-IN-SE-2026-266", issuer: "Amazon Web Services, Inc.", billingEntity: "AWS", issuedDate: "2026-12-03", type: "INVOICE",
    sek: { beforeTax: "19.69", vat: "4.98", total: "24.67" }, sekEstimated: false, usd: { total: "2.38" }, rate: null },
];

export const invoicedReport = (extra: Partial<CostReport> = {}): CostReport => costReport({
  source: "invoice", invoices: NOV_INVOICES,
  usd: { costs: "154.81", credits: "0.00", vat: "38.71", total: "193.52" },
  sek: { total: "1966.54", vat: "393.34", net: "1573.20", costs: "1573.20", credits: "0.00" }, ...extra,
});

export const file = (format: string) => ({
  filename: `aws-2026-11.${format === "sie" ? "se" : format}`, contentType: "application/octet-stream", base64: btoa(format),
});

export const drive = (extra: Partial<DriveStatus> = {}): DriveStatus => ({
  state: "connected", error: null,
  lastUpload: { month: "2026-11", at: "2026-12-04T07:00:00Z", url: "https://drive.google.com/file/d/abc/view", state: "ready" },
  ...extra,
});
