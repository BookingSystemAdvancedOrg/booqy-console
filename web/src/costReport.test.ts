import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { issuerShort, monthLabel, nothingToBook, parseSek, saveFile, sekFigures, stockholmDay } from "./costReport";
import { costReport, invoicedReport } from "./test/costFixture";

vi.mock("./auth", () => ({
  accessToken: async () => "t", refreshedAccessToken: async () => null, signOut: async () => {}, notifySignedOut: () => {},
  AuthUnavailableError: class extends Error {},
}));

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("cost report helpers", () => {
  it("uses the invoices' exact kronor and ignores a typed amount once invoiced", () => {
    expect(sekFigures(invoicedReport(), "1000.00")).toEqual({ costs: 1552.89, credits: 0, vat: 388.26, total: 1941.15 });
    expect(nothingToBook(invoicedReport({ usd: { costs: "0.00", credits: "0.00", vat: "0.00", total: "0.00" } }))).toBe(false);
    expect(issuerShort({ issuer: "Amazon Web Services EMEA SARL" })).toBe("AWS EMEA SARL");
    expect(issuerShort({ issuer: "Amazon Web Services, Inc.", billingEntity: "AWS_MARKETPLACE" })).toBe("AWS Inc. Marketplace");
  });

  it("names months and takes the date in Stockholm", () => {
    expect(monthLabel("2026-11")).toBe("November 2026");
    expect(monthLabel("2027-01")).toBe("January 2027");
    expect(stockholmDay(new Date("2026-11-30T23:30:00Z"))).toBe("2026-12-01");
  });

  it("reads the invoice amount the way people type it", () => {
    expect(parseSek("")).toEqual({});
    expect(parseSek("12 345,67")).toEqual({ value: "12345.67" });
    expect(parseSek("12 345.6 kr")).toEqual({ value: "12345.6" });
    for (const bad of ["0", "-5", "1,234.56", "12,345", "abc", "10000001"]) expect(parseSek(bad).error).toBeTruthy();
  });

  it("has nothing to book when credits cover everything, never while waiting", () => {
    const zero = { costs: "10.00", credits: "-10.00", vat: "0.00", total: "0.00" };
    expect(nothingToBook(costReport({ usd: zero }))).toBe(true);
    expect(nothingToBook(costReport({ usd: zero, state: "waiting" }))).toBe(false);
    expect(nothingToBook(costReport())).toBe(false);
  });

  it("splits the kronor so that costs, credits and VAT add up to the total to the öre", () => {
    const adds = (f: ReturnType<typeof sekFigures>) => Math.round((f!.costs + f!.credits + f!.vat) * 100) === Math.round(f!.total * 100);
    expect(sekFigures(costReport())).toEqual({ costs: 13165.12, credits: -1053.21, vat: 3027.98, total: 15139.89 });
    expect(sekFigures(costReport(), "15200.5")).toEqual({ costs: 13217.83, credits: -1057.43, vat: 3040.1, total: 15200.5 });
    for (const typed of ["0.01", "0.07", "999.99", "12345.67", "10000000"]) expect(adds(sekFigures(costReport(), typed))).toBe(true);
    expect(sekFigures(costReport({ rate: null, sek: null }))).toBeNull();
    expect(adds(sekFigures(costReport({ rate: null, sek: null }), "100"))).toBe(true);
    const covered = costReport({ usd: { costs: "5.00", credits: "-5.00", vat: "0.00", total: "0.00" }, sek: { total: "0.00", vat: "0.00", net: "0.00" } });
    expect(sekFigures(covered, "100")).toEqual({ costs: 52.66, credits: -52.66, vat: 0, total: 0 });
  });

  it("saves the bytes the API sent under its file name", async () => {
    vi.useFakeTimers();
    let blob: Blob | undefined;
    URL.createObjectURL = vi.fn((b: Blob | MediaSource) => { blob = b as Blob; return "blob:cost"; });
    URL.revokeObjectURL = vi.fn();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    saveFile({ filename: "a.se", contentType: "application/octet-stream", base64: btoa(String.fromCharCode(0x86, 65)) });
    expect(names).toEqual(["a.se"]);
    expect(blob?.size).toBe(2);           // CP437 bytes untouched, not re-encoded
    vi.advanceTimersByTime(30_000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:cost");
  });

  it("asks for a file with the month, the format and the typed amount", async () => {
    const fetch = vi.fn(async (_url: string) => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await api.costReportFile("2026-11", "sie", "12345.67");
    expect(fetch.mock.calls[0][0]).toContain("/platform/cost-report/file?month=2026-11&format=sie&totalSek=12345.67");
  });
});
