import type { CostReport, DriveStatus } from "../costReport";

export const costReport = (extra: Partial<CostReport> = {}): CostReport => ({
  environment: "prod", month: "2026-11", months: ["2026-11", "2026-10", "2026-09"], days: 30, daysLoaded: 30, state: "ready",
  usd: { costs: "1250.00", credits: "-100.00", vat: "287.50", total: "1437.50" },
  rate: { usdSek: "10.5321", date: "2026-11-30" },
  sek: { total: "15139.89", vat: "3027.98", net: "12111.91" },
  services: [{ name: "AWS Lambda", usd: "700.00" }, { name: "Amazon DynamoDB", usd: "350.00" }, { name: "Other", usd: "100.00" }],
  popup: true, ...extra,
});

export const file = (format: string) => ({
  filename: `aws-2026-11.${format === "sie" ? "se" : format}`, contentType: "application/octet-stream", base64: btoa(format),
});

export const drive = (extra: Partial<DriveStatus> = {}): DriveStatus => ({
  state: "connected", error: null,
  lastUpload: { month: "2026-11", at: "2026-12-04T07:00:00Z", url: "https://drive.google.com/file/d/abc/view", state: "ready" },
  ...extra,
});
