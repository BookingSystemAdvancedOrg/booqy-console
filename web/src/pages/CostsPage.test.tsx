import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../api";
import { type BankMonth, browser } from "../costReport";
import { costReport, drive, file, invoicedReport } from "../test/costFixture";
import { pick } from "../test/select";
import CostsPage from "./CostsPage";

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname + l.search}</p>;
}
const show = (at = "/costs") => render(<StrictMode><MemoryRouter initialEntries={[at]}><CostsPage /><Where /></MemoryRouter></StrictMode>);
const saved: string[] = [];
const text = (el: Element) => el.textContent?.replace(/\s/g, " ");
/** [shown, small underneath] of Costs, Credits and VAT. */
const parts = () => ["Costs", "Credits", "VAT"].map((label) =>
  [...screen.getByText(label, { selector: "dt" }).nextElementSibling!.children].map(text));

describe("AWS costs page", () => {
  let report: MockInstance<typeof api.costReport>;
  let status: MockInstance<typeof api.costDrive>;
  beforeEach(() => {
    saved.length = 0;
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { if (this.download) saved.push(this.download); });
    report = vi.spyOn(api, "costReport").mockImplementation(async (m) => costReport(m ? { month: m } : {}));
    status = vi.spyOn(api, "costDrive").mockResolvedValue(drive());
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows the amount, the three figures, the state, the steps and the services folded away", async () => {
    show();
    expect(text(await screen.findByTestId("to-pay"))).toBe("15 139,89 kr");
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(parts()).toEqual([["13 165,12 kr", "$1,250.00"], ["\u22121 053,21 kr", "-$100.00"], ["3 027,98 kr", "$287.50"]]);
    expect(screen.getByText("In Visma import the file (SIE)")).toBeInTheDocument();
    expect(screen.getByText("Services").closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("combobox", { name: "Month" })).toHaveTextContent("November 2026");
  });

  it("downloads each format, with the typed invoice amount", async () => {
    const get = vi.spyOn(api, "costReportFile").mockImplementation(async (_m, f) => file(f));
    show();
    fireEvent.change(await screen.findByLabelText("Amount on the AWS invoice (SEK)"), { target: { value: "15 200,50" } });
    expect(text(screen.getByTestId("to-pay"))).toBe("15 200,50 kr");
    expect(parts().map(([kr]) => kr)).toEqual(["13 217,83 kr", "\u22121 057,43 kr", "3 040,10 kr"]);
    fireEvent.click(screen.getByRole("button", { name: "Download for Visma" }));
    await waitFor(() => expect(saved).toEqual(["aws-2026-11.se"]));
    fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
    await waitFor(() => expect(saved).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    await waitFor(() => expect(saved).toHaveLength(3));
    expect(get.mock.calls).toEqual([["2026-11", "sie", "15200.50"], ["2026-11", "pdf", "15200.50"], ["2026-11", "csv", "15200.50"]]);
  });

  it("goes to the amount field when the amount is not a number", async () => {
    const get = vi.spyOn(api, "costReportFile");
    show();
    const input = await screen.findByLabelText("Amount on the AWS invoice (SEK)");
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Download for Visma" }));
    expect(screen.getByText("Write the amount like this: 12345,67.")).toBeInTheDocument();
    expect(document.activeElement).toBe(input);
    expect(get).not.toHaveBeenCalled();
  });

  it("says what to do when there is no rate", async () => {
    vi.spyOn(api, "costReportFile").mockRejectedValue(new ApiError(409, "no_rate", "no_rate", { totalSek: "Type the SEK total on the AWS invoice." }));
    report.mockResolvedValue(costReport({ rate: null, sek: null }));
    show();
    expect(text(await screen.findByTestId("to-pay"))).toBe("$1,437.50");
    expect(parts()).toEqual([["$1,250.00"], ["-$100.00"], ["$287.50"]]);
    fireEvent.click(screen.getByRole("button", { name: "Download for Visma" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No exchange rate. Type the amount from the AWS invoice, then download again.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getAllByText(/Type the amount from the AWS invoice/)).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Amount on the AWS invoice (SEK)")));
  });

  it("another month is loaded from the dropdown and kept in the address", async () => {
    show();
    await screen.findByTestId("to-pay");
    pick(screen.getByRole("combobox", { name: "Month" }), "October 2026");
    await waitFor(() => expect(report).toHaveBeenCalledWith("2026-10"));
    expect(screen.getByTestId("where")).toHaveTextContent("/costs?month=2026-10");
  });

  it("being prepared: no downloads and no amount field", async () => {
    report.mockResolvedValue(costReport({ state: "waiting", daysLoaded: 12 }));
    show();
    expect(await screen.findByText("Being prepared")).toBeInTheDocument();
    expect(screen.getByText("12 of 30 days loaded")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download for Visma" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeDisabled();
    expect(screen.queryByLabelText("Amount on the AWS invoice (SEK)")).toBeNull();
    expect(await screen.findByRole("button", { name: "Send now" })).toBeDisabled();
  });

  it("nothing to book replaces the Visma button, the PDF stays", async () => {
    report.mockResolvedValue(costReport({ state: "preliminary", usd: { costs: "5.00", credits: "-5.00", vat: "0.00", total: "0.00" }, sek: { total: "0.00", vat: "0.00", net: "0.00" } }));
    show();
    expect(await screen.findByText("Nothing to book this month")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download for Visma" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeEnabled();
    expect(screen.getByText("Preliminary")).toBeInTheDocument();
  });

  it("invoiced in dev: booked from prod replaces the Visma button, the PDF stays", async () => {
    report.mockResolvedValue(invoicedReport({ bookedIn: "prod" }));
    show();
    expect(await screen.findByText("Booked from prod")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download for Visma" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download PDF" })).toBeEnabled();
  });

  it("an estimate says so, and the services are this account's", async () => {
    show();
    expect(await screen.findByRole("heading", { name: "Estimate, this account" })).toBeInTheDocument();
    expect(screen.queryByText("Invoices")).toBeNull();
    expect(screen.getByText("prod account, USD")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "About the services" })).toBeInTheDocument();
  });

  it("invoiced: the exact kronor of the AWS invoices, each listed, no amount field", async () => {
    const get = vi.spyOn(api, "costReportFile").mockImplementation(async (_m, f) => file(f));
    report.mockResolvedValue(invoicedReport());
    show();
    expect(text(await screen.findByTestId("to-pay"))).toBe("1 966,54 kr");
    expect(screen.getByRole("heading", { name: "To pay" })).toBeInTheDocument();
    expect(parts()).toEqual([["1 573,20 kr", "$154.81"], ["0,00 kr", "$0.00"], ["393,34 kr", "$38.71"]]);
    expect(screen.queryByLabelText("Amount on the AWS invoice (SEK)")).toBeNull();
    const rows = [...document.querySelectorAll(".costs-invoices li")].map((li) => text(li));
    expect(rows).toEqual([
      "EUINSE26-509869AWS EMEA SARL, 2 Dec25,39 kr$2.50",
      "EUINSE26-509870AWS EMEA SARL, 2 Dec1 856,78 kr$182.88",
      "IINSE26-19197AWS Inc. Marketplace, 2 Dec59,70 kr$5.76",
      "AMCSUS-IN-SE-2026-266AWS Inc., 3 Dec24,67 kr$2.38",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Download for Visma" }));
    await waitFor(() => expect(get).toHaveBeenCalledWith("2026-11", "sie", undefined));
  });

  describe("Google Drive", () => {
    it("not set up says who acts", async () => {
      status.mockResolvedValue(drive({ state: "not_configured", lastUpload: null }));
      show();
      expect(await screen.findByText("Not set up here. The account owner adds the Google client ID and secret.")).toBeInTheDocument();
    });

    it("connect leaves for Google", async () => {
      status.mockResolvedValue(drive({ state: "disconnected", lastUpload: null }));
      vi.spyOn(api, "costDriveConnect").mockResolvedValue({ url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" });
      const go = vi.spyOn(browser, "go").mockImplementation(() => {});
      show();
      fireEvent.click(await screen.findByRole("button", { name: "Connect Google Drive" }));
      await waitFor(() => expect(go).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?x=1"));
    });

    it("hands Google's code over once and cleans the address", async () => {
      const callback = vi.spyOn(api, "costDriveCallback").mockResolvedValue(drive());
      show("/costs?state=s1&code=c-once&scope=https://www.googleapis.com/auth/drive.file");
      expect(await screen.findByText("Last upload")).toBeInTheDocument();
      expect(screen.getByTestId("where").textContent).toBe("/costs");
      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith({ code: "c-once", state: "s1" });
    });

    it("says when the code was refused or access was not given", async () => {
      status.mockResolvedValue(drive({ state: "disconnected", lastUpload: null }));
      vi.spyOn(api, "costDriveCallback").mockRejectedValue(new ApiError(502, "internal_error", "x"));
      const first = show("/costs?state=s2&code=c-bad");
      expect(await screen.findByRole("alert")).toHaveTextContent("Booqy's fault");
      first.unmount();
      show("/costs?error=access_denied&state=s3");
      expect(await screen.findByRole("alert")).toHaveTextContent("Google Drive was not connected");
      expect(screen.getByTestId("where").textContent).toBe("/costs");
    });

    it("shows the last upload, sends now and disconnects after a question", async () => {
      const upload = vi.spyOn(api, "costDriveUpload").mockResolvedValue(drive());
      const off = vi.spyOn(api, "costDriveDisconnect").mockResolvedValue(drive({ state: "disconnected", lastUpload: null }));
      show();
      expect(await screen.findByRole("link", { name: "Open file" })).toHaveAttribute("href", "https://drive.google.com/file/d/abc/view");
      await screen.findByTestId("to-pay");
      fireEvent.click(screen.getByRole("button", { name: "Send now" }));
      await waitFor(() => expect(upload).toHaveBeenCalledWith("2026-11"));
      fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
      expect(off).not.toHaveBeenCalled();
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Disconnect" }));
      expect(await screen.findByRole("button", { name: "Connect Google Drive" })).toBeInTheDocument();
    });

    it("words a failed upload by its code, with who acts", async () => {
      status.mockResolvedValue(drive({ error: { code: "drive_access_lost", message: "x" } }));
      const first = show();
      expect(await screen.findByRole("alert")).toHaveTextContent("Press Disconnect, then Connect Google Drive again.");
      first.unmount();
      status.mockResolvedValue(drive({ error: { code: "drive_failed", message: "x" } }));
      show();
      expect(await screen.findByRole("alert")).toHaveTextContent("Booqy's fault");
    });

    it("dev is a demo: marked so, and Send now says nothing was sent", async () => {
      status.mockResolvedValue(drive({ demo: true, lastUpload: null }));
      const upload = vi.spyOn(api, "costDriveUpload").mockResolvedValue(drive({ demo: true, lastUpload: null }));
      show();
      expect(await screen.findByText("Demo")).toBeInTheDocument();
      await screen.findByTestId("to-pay");
      fireEvent.click(screen.getByRole("button", { name: "Send now" }));
      await waitFor(() => expect(upload).toHaveBeenCalledWith("2026-11"));
      expect(await screen.findByText("Demo, not sent")).toBeInTheDocument();
    });

    it("a failed Send now shows one message", async () => {
      vi.spyOn(api, "costDriveUpload").mockRejectedValue(new ApiError(502, "drive_storage_full", "x"));
      show();
      await screen.findByTestId("to-pay");
      status.mockResolvedValue(drive({ error: { code: "drive_storage_full", message: "x" } }));
      fireEvent.click(await screen.findByRole("button", { name: "Send now" }));
      await waitFor(() => expect(status.mock.calls.length).toBeGreaterThan(2));
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(screen.getByRole("alert")).toHaveTextContent("Google Drive is full.");
    });
  });

  describe("bank charges", () => {
    const month = (extra: Partial<BankMonth> = {}): BankMonth => ({
      month: "2026-12", from: "2026-12-01", to: "2026-12-31", complete: true, total: "1524.67", url: "https://drive.google.com/file/d/bank/view",
      charges: [{ date: "2026-12-02", text: "AMAZON WEB S/26-12-02", amount: "24.67", invoice: "IN-266", invoiceUrl: "https://drive.google.com/file/d/inv/view" },
        { date: "2026-12-30", text: "INSURANCE", amount: "1500.00", invoice: null }],
      missing: 1, notCharged: [], ...extra,
    });
    const pdf = (name = "Kontoutdrag.pdf") => new File(["%PDF-1.4 x"], name, { type: "application/pdf" });
    const picker = () => screen.findByLabelText("Pick SEB statement");

    it("sends the statement and lists every charge with its invoice", async () => {
      const upload = vi.spyOn(api, "costBankUpload").mockResolvedValue(drive({ bank: [month()] }));
      show();
      fireEvent.change(await picker(), { target: { files: [pdf()] } });
      expect(await screen.findByText("Saved in Google Drive.")).toBeInTheDocument();
      expect(upload).toHaveBeenCalledWith(btoa("%PDF-1.4 x"));
      expect(screen.getByRole("link", { name: "invoice IN-266" })).toHaveAttribute("href", "https://drive.google.com/file/d/inv/view");
      expect(screen.getByText("no invoice")).toBeInTheDocument();
      expect(screen.getByText("1 without invoice")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Open December 2026" })).toHaveAttribute("href", "https://drive.google.com/file/d/bank/view");
    });

    it("says what to do when the balances don't add up, and keeps the earlier months", async () => {
      status.mockResolvedValue(drive({ bank: [month({ complete: false, to: "2026-12-15" })] }));
      vi.spyOn(api, "costBankUpload").mockRejectedValue(new ApiError(400, "bank_balance_mismatch", "x"));
      show();
      fireEvent.change(await picker(), { target: { files: [pdf()] } });
      expect(await screen.findByText(/Nothing was saved\. Download the statement again from SEB/)).toBeInTheDocument();
      expect(screen.getByText("INSURANCE")).toBeInTheDocument();
      expect(screen.getByText(/Drop the statement again when the month is over/)).toBeInTheDocument();
    });

    it("refuses another kind of file without sending it", async () => {
      const upload = vi.spyOn(api, "costBankUpload");
      show();
      fireEvent.change(await picker(), { target: { files: [pdf("lines.csv")] } });
      expect(await screen.findByText(/Pick the account statement as a PDF from SEB/)).toBeInTheDocument();
      expect(upload).not.toHaveBeenCalled();
    });

    it("goes to SEB to connect", async () => {
      status.mockResolvedValue(drive({ link: { state: "disconnected" } }));
      vi.spyOn(api, "costBankConnect").mockResolvedValue({ url: "https://bank.example/approve" });
      const go = vi.spyOn(browser, "go").mockImplementation(() => {});
      show();
      fireEvent.click(await screen.findByRole("button", { name: "Connect SEB" }));
      await waitFor(() => expect(go).toHaveBeenCalledWith("https://bank.example/approve"));
    });

    it("hands what SEB sent back over once and clears it from the history", async () => {
      const callback = vi.spyOn(api, "costBankCallback").mockResolvedValue(drive());
      render(<StrictMode><MemoryRouter initialEntries={[{ pathname: "/costs", state: { bank: "?code=seb-code&state=st" } }]}><CostsPage /><Where /></MemoryRouter></StrictMode>);
      await picker();
      expect(callback.mock.calls).toEqual([[{ code: "seb-code", state: "st" }]]);
    });

    it("fetches when due, warns before the consent ends and shows the overview", async () => {
      const link = { state: "connected" as const, until: "2026-12-20", soon: true, account: "1234", fetched: null, due: true };
      status.mockResolvedValue(drive({ link }));
      const fetch = vi.spyOn(api, "costBankFetch").mockResolvedValue(drive({
        link: { ...link, due: false, fetched: "2026-12-10T08:00:00Z" }, bank: [month({ source: "bank", complete: false })],
        overview: { months: [{ month: "2026-12", total: "150.00", change: null }, { month: "2026-11", total: "100.00", change: "-20.00" }],
          recurring: [{ name: "ACME AB", amount: "100.00" }] },
      }));
      show();
      expect(await screen.findByText("ACME AB")).toBeInTheDocument();
      expect(fetch.mock.calls).toEqual([[{ auto: true }]]);
      expect(screen.getByText(/The consent at SEB ends/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Renew" })).toBeInTheDocument();
      expect(screen.getByText("so far")).toBeInTheDocument();
      expect(screen.getByText(/down 20,00/)).toBeInTheDocument();
      expect(screen.getByText(/The rest is fetched from SEB/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Fetch now" }));
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    });

    it("asks which account, and says when the consent ended", async () => {
      status.mockResolvedValue(drive({ link: { state: "pick", accounts: [{ id: 0, last4: "1234" }, { id: 1, last4: "9999" }] } }));
      const fetch = vi.spyOn(api, "costBankFetch").mockResolvedValue(drive({ link: { state: "ended", until: "2026-12-01" } }));
      show();
      fireEvent.click(await screen.findByRole("button", { name: "Account ending 9999" }));
      expect(await screen.findByRole("button", { name: "Connect SEB again" })).toBeInTheDocument();
      expect(fetch).toHaveBeenCalledWith({ account: 1 });
    });

    it("says what the account owner adds when the values are missing", async () => {
      status.mockResolvedValue(drive({ link: { state: "not_configured" } }));
      show();
      expect(await screen.findByText("bank_private_key")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Connect SEB" })).not.toBeInTheDocument();
    });
  });

  it("puts Bank charges under the report, and marks each month as one that opens", async () => {
    const month: BankMonth = { month: "2026-11", from: "2026-11-01", to: "2026-11-30", source: "bank", complete: true, total: "10.00", url: null, missing: 0, notCharged: [], charges: [] };
    status.mockResolvedValue(drive({ bank: [month] }));
    show();
    const bank = (await screen.findByRole("heading", { name: "Bank charges" })).closest(".costs-col")!;
    expect(bank).toContainElement(await screen.findByTestId("to-pay"));
    const summary = await waitFor(() => {
      const el = document.querySelector(".bank__month summary");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(summary.querySelector(".ds-acc-chevron")).not.toBeNull();
  });
});
