import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../api";
import { costReport, file, invoicedReport } from "../test/costFixture";
import { CostReportPopup } from "./CostReportPopup";

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname + l.search}</p>;
}
const show = () => render(<MemoryRouter><CostReportPopup /><Where /></MemoryRouter>);
const saved: string[] = [];

describe("cost report pop-up", () => {
  let seen: MockInstance<typeof api.costReportSeen>;
  beforeEach(() => {
    saved.length = 0;
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { if (this.download) saved.push(this.download); });
    seen = vi.spyOn(api, "costReportSeen").mockResolvedValue({});
  });
  afterEach(async () => {
    vi.useRealTimers();
    // The second file is saved 400 ms after the first: let it land here, not in the next test.
    await new Promise((resolve) => setTimeout(resolve, 450));
    vi.restoreAllMocks();
  });

  const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  it("shows the month and the amount, and OK acknowledges once", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport());
    show();
    expect(await screen.findByRole("dialog", { name: "AWS costs, November 2026" })).toBeInTheDocument();
    expect(screen.getByTestId("to-pay").textContent?.replace(/\s/g, " ")).toBe("15 139,89 kr");
    expect(screen.getByText("$1,437.50")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await gone();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith("2026-11", "ready", "estimate");
  });

  it("invoiced in dev: booked from prod, only the PDF, and the invoices are acknowledged", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(invoicedReport({ bookedIn: "prod" }));
    const get = vi.spyOn(api, "costReportFile").mockImplementation(async (_m, f) => file(f));
    show();
    expect(await screen.findByText("Booked from prod")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
    await gone();
    expect(get.mock.calls.map((c) => c[1])).toEqual(["pdf"]);
    expect(seen).toHaveBeenCalledWith("2026-11", "ready", "invoice");
  });

  it.each([["the X", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
           ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })]])("closing with %s acknowledges", async (_n, close) => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport());
    show();
    await screen.findByRole("dialog");
    close();
    await gone();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("closes even when the acknowledge fails", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport());
    seen.mockRejectedValue(new ApiError(500, "internal_error", "x"));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "OK" }));
    await gone();
  });

  it("Download for Visma saves the SIE and the PDF in one press, then acknowledges", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport());
    const get = vi.spyOn(api, "costReportFile").mockImplementation(async (_m, f) => file(f));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Download for Visma" }));
    await gone();
    await waitFor(() => expect(saved).toEqual(["aws-2026-11.se", "aws-2026-11.pdf"]));
    expect(get.mock.calls.map((c) => c[1])).toEqual(["sie", "pdf"]);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("a failed download saves nothing, does not acknowledge and offers Retry", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport());
    const get = vi.spyOn(api, "costReportFile").mockImplementation(async (_m, f) => {
      if (f === "pdf") throw new ApiError(500, "internal_error", "x");
      return file(f);
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Download for Visma" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Booqy's fault");
    expect(saved).toEqual([]);
    expect(seen).not.toHaveBeenCalled();
    get.mockImplementation(async (_m, f) => file(f));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await gone();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("Open report acknowledges and goes to that month", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport());
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Open report" }));
    await gone();
    expect(screen.getByTestId("where")).toHaveTextContent("/costs?month=2026-11");
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("waiting: says it is being prepared, with OK only", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport({ state: "waiting", daysLoaded: 29 }));
    show();
    expect(await screen.findByText("The report for November 2026 is being prepared.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await gone();
    expect(seen).toHaveBeenCalledWith("2026-11", "waiting", "estimate");
  });

  it("acknowledges the preliminary report as preliminary", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport({ state: "preliminary" }));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "OK" }));
    await gone();
    expect(seen).toHaveBeenCalledWith("2026-11", "preliminary", "estimate");
  });

  it("takes focus on opening, keeps Tab inside and gives focus back", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport());
    const outside = document.body.appendChild(document.createElement("button"));
    outside.focus();
    show();
    const dialog = await screen.findByRole("dialog");
    const main = screen.getByRole("button", { name: "Download for Visma" });
    expect(document.activeElement).toBe(main);
    const order = ["Open report", "OK", "Close", "Download for Visma"];
    for (const name of order) {
      fireEvent.keyDown(document.activeElement!, { key: "Tab" });
      expect(document.activeElement).toBe(screen.getByRole("button", { name }));
    }
    fireEvent.keyDown(main, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    outside.focus();
    fireEvent.keyDown(outside, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await gone();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("keeps the focus inside while preparing and puts it on Retry after a failure", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport());
    let fail: (e: unknown) => void = () => {};
    vi.spyOn(api, "costReportFile").mockImplementation(() => new Promise((_ok, no) => { fail = no; }));
    show();
    const main = await screen.findByRole("button", { name: "Download for Visma" });
    fireEvent.click(main);
    const busy = await screen.findByRole("button", { name: "Preparing\u2026" });
    expect(busy).toHaveClass("btn--primary", "save-btn--busy");
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBeInstanceOf(HTMLButtonElement);
    await act(async () => fail(new ApiError(500, "internal_error", "x")));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry" }));
  });

  it("waiting: OK has the focus", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport({ state: "waiting", daysLoaded: 2 }));
    show();
    await screen.findByRole("dialog");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "OK" }));
  });

  it("nothing to book: only the PDF", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport({ usd: { costs: "5.00", credits: "-5.00", vat: "0.00", total: "0.00" } }));
    const get = vi.spyOn(api, "costReportFile").mockImplementation(async (_m, f) => file(f));
    show();
    expect(await screen.findByText("Nothing to book this month")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download PDF" }));
    await gone();
    expect(get.mock.calls.map((c) => c[1])).toEqual(["pdf"]);
  });

  it("no exchange rate: Open report is the way on, no download that cannot succeed", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport({ rate: null, sek: null }));
    const get = vi.spyOn(api, "costReportFile");
    show();
    expect(await screen.findByText("Type the invoice amount in the report")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Download|Retry/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Open report" })).toHaveClass("btn--primary");
    fireEvent.click(screen.getByRole("button", { name: "Open report" }));
    await gone();
    expect(screen.getByTestId("where")).toHaveTextContent("/costs?month=2026-11");
    expect(get).not.toHaveBeenCalled();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("a rate that went away before the download leads to the report, not to Retry", async () => {
    vi.spyOn(api, "costReport").mockResolvedValue(costReport());
    vi.spyOn(api, "costReportFile").mockImplementation(async (_m, f) => {
      if (f === "sie") throw new ApiError(409, "no_rate", "no_rate", { totalSek: "Type the SEK total on the AWS invoice." });
      return file(f);
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Download for Visma" }));
    expect(await screen.findByText("Type the invoice amount in the report")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Download|Retry/ })).toBeNull();
    expect(saved).toEqual([]);
    expect(seen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open report" }));
    await gone();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("stays away when already acknowledged and says nothing when the request fails", async () => {
    const get = vi.spyOn(api, "costReport").mockResolvedValue(costReport({ popup: false }));
    const first = show();
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    first.unmount();
    get.mockRejectedValue(new ApiError(404, "not_found", "x"));
    show();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks again when a tab comes back on a new date, not on the same one", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    const get = vi.spyOn(api, "costReport").mockResolvedValue(costReport({ popup: false }));
    show();
    await act(async () => {});
    fireEvent(document, new Event("visibilitychange"));
    await act(async () => {});
    expect(get).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-12-01T07:00:00Z"));
    get.mockResolvedValue(costReport());
    fireEvent(document, new Event("visibilitychange"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);
  });
});
