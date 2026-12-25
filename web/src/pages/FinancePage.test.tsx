import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FinanceOverview, TenantSummary } from "../types";

const mocks = vi.hoisted(() => ({
  financeOverview: vi.fn(),
  tenants: vi.fn(),
  financeRebuild: vi.fn(),
  financeStripeSync: vi.fn(),
  financeInvoices: vi.fn(),
  remindInvoice: vi.fn(),
  financeInvoicing: vi.fn(),
}));
vi.mock("../api", () => ({ api: mocks, ApiError: class extends Error {} }));

import FinancePage from "./FinancePage";
import { selectValue } from "../test/select";

const tenants: TenantSummary[] = [
  { tenantId: "t1", name: "Pizzeria Roma", slug: "pizzeria-roma", orgNumber: "556677-8899", status: "active", planId: "starter", locationCount: 1, chargesEnabled: true },
  { tenantId: "t2", name: "Bistro Linnea", slug: "linnea", status: "active", planId: "growth", locationCount: 2, chargesEnabled: true },
];

function overview(extra: Partial<FinanceOverview> = {}): FinanceOverview {
  return {
    period: { from: "2026-10-01", to: "2026-10-21", days: 21, includeInactive: false, tenantId: null },
    kpis: {
      // cost in USD; gross margin is the period's MRR (recurringSek) minus the cost at the day rates (10 USD = 100 kr)
      mrrSek: 2980, recurringSek: 2880, costLoaded: true, revenueSek: 2880, collectedSek: 990, outstandingSek: 1990, costUsd: 10,
      marginSek: 2780, marginPct: 96.5,
      customers: 2, activeCustomers: 2, payingCustomers: 2, newCustomers: 0, churnedCustomers: 0, churnPct: 0, arpuSek: 1490,
      bookings: 23, orders: 11, costPerBookingUsd: 0.4348, costPerOrderUsd: 0.9091, requests: 650, emails: 5, sms: 0,
      smsParts: 412, smsCostUsd: 6.15, freeCustomers: 1,
    },
    fx: { source: "Riksbank SEKUSDPMI", from: "2026-10-01", to: "2026-10-02", min: 10, max: 10.11, latest: 10.11, latestDate: "2026-10-02", days: 2 },
    series: [
      { day: "2026-10-01", invoicedSek: 2980, paidSek: 0, costUsd: 6, mrrSek: 2980, bookings: 14, orders: 7, requests: 400, activeTenants: 2 },
      { day: "2026-10-02", invoicedSek: -100, paidSek: 990, costUsd: 4, mrrSek: 2980, bookings: 9, orders: 4, requests: 250, activeTenants: 2 },
    ],
    tenants: [
      { tenantId: "t2", name: "Bistro Linnea", slug: "linnea", orgNumber: "556000-0001", status: "active", planId: "growth", billingStatus: "active",
        mrrSek: 1990, revenueSek: 1890, collectedSek: 0, creditedSek: 100, outstandingSek: 1990, costUsd: 7,
        costSplitUsd: { baseline: 1, requests: 6, email: 0, sms: 0 }, marginSek: 1820, marginPct: 96.3, bookings: 18, orders: 9,
        requests: 500, emails: 0, sms: 0, marketingEmails: 0, costPerBookingUsd: 0.3889, costPerOrderUsd: 0.7778, activeDays: 2, invoiceCount: 1,
        smsParts: 300, smsCostUsd: 0.0045 },
      { tenantId: "t1", name: "Pizzeria Roma", slug: "pizzeria-roma", orgNumber: "556677-8899", status: "active", planId: "starter", billingStatus: "past_due",
        pastDueSince: "2026-10-10T00:00:00Z", mrrSek: 990, revenueSek: 990, collectedSek: 990, creditedSek: 0, outstandingSek: 0, costUsd: 3,
        costSplitUsd: { baseline: 1, requests: 1.5, email: 0.5, sms: 0 }, marginSek: 960, marginPct: 97, bookings: 5, orders: 2,
        requests: 150, emails: 5, sms: 0, marketingEmails: 0, costPerBookingUsd: 0.6, costPerOrderUsd: 1.5, activeDays: 2, invoiceCount: 1,
        smsParts: 112, smsCostUsd: 1.65, free: true, freeUntil: "2027-02-14" },
    ],
    attention: { pastDue: [{ tenantId: "t1", name: "Pizzeria Roma", since: "2026-10-10T00:00:00Z", status: "active" }], noSubscription: [] },
    job: { finishedAt: "2026-10-21T04:35:00Z", warnings: [] },
    asOf: "2026-10-21T04:35:00Z",
    ...extra,
  };
}

function renderPage() {
  return render(<MemoryRouter><FinancePage /></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tenants.mockResolvedValue(tenants);
  mocks.financeOverview.mockResolvedValue(overview());
});

describe("FinancePage", () => {
  it("shows the whole AWS bill, the part allocated to customers and the cost date", async () => {
    const base = overview();
    mocks.financeOverview.mockResolvedValue({
      ...base, costAsOf: "2026-10-20",
      kpis: { ...base.kpis, costUsd: 14, costScope: "platform", allocatedCostUsd: 10, unallocatedUsd: 4,
              costSplitUsd: { baseline: 6, requests: 8, email: 0, sms: 0 } },
    });
    renderPage();
    expect(await screen.findByText(/AWS cost known up to 20 Oct/)).toBeInTheDocument();
    expect(screen.getAllByText("AWS bill").length).toBe(1);                       // the tile: label and number only
    expect(screen.queryByText(/allocated to customers/i)).not.toBeInTheDocument();
  });

  it("shows every cost in USD, as AWS bills it, and revenue in SEK", async () => {
    renderPage();
    expect(await screen.findByText(/Revenue SEK ex VAT · Cost USD/)).toBeInTheDocument();
    const lead = screen.getByRole("region", { name: "MRR, AWS cost and gross margin" });
    await waitFor(() => expect(lead).toHaveTextContent("$10.00"));                    // AWS cost, en-US like AWS Billing
    const units = screen.getByRole("region", { name: "Unit economics" });
    expect(units).toHaveTextContent("$0.4348");                                       // cost per booking, a fraction of a dollar
    expect(units).toHaveTextContent("$6.15");                                         // SMS
    expect(units).not.toHaveTextContent(/AWS (bill|cost)\s*[\d\s,]+ kr/);
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    await waitFor(() => expect(within(rows[0]).getByText("$7.00")).toBeInTheDocument());
    expect(within(rows[0]).getByText("1 820 kr")).toBeInTheDocument();               // margin stays SEK
    expect(within(rows[0]).getByText("$0.0045 cost")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /AWS cost \(USD\)/ })).toBeInTheDocument();
    // the split of the AWS cost, four bars in USD
    expect(screen.getByRole("img", { name: "AWS cost by use" })).toBeInTheDocument();
    // the margin names the rate and its date
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "About Gross margin" }));
    expect(await screen.findByText(/10\.00 SEK per USD to 10\.11 SEK per USD, latest 10\.11 SEK per USD on 2 Oct/)).toBeInTheDocument();
  });

  it("leaves the margin empty without a USD/SEK rate", async () => {
    const base = overview();
    mocks.financeOverview.mockResolvedValue({ ...base, fx: null, kpis: { ...base.kpis, marginSek: null, marginPct: null },
      tenants: base.tenants.map((t) => ({ ...t, marginSek: null, marginPct: null })) });
    renderPage();
    expect(await screen.findByText("No USD/SEK rate yet")).toBeInTheDocument();
    expect(screen.queryByText(/of MRR/)).not.toBeInTheDocument();
  });

  it("says plainly when the AWS cost is not loaded yet and still shows the MRR", async () => {
    const base = overview();
    mocks.financeOverview.mockResolvedValue({ ...base, fx: null,
      kpis: { ...base.kpis, costLoaded: false, costUsd: null, marginSek: null, marginPct: null,
              costPerBookingUsd: null, costPerOrderUsd: null, smsCostUsd: null } });
    renderPage();
    const lead = await screen.findByRole("region", { name: "MRR, AWS cost and gross margin" });
    await waitFor(() => expect(lead).toHaveTextContent("2 980 kr"));
    expect(lead).toHaveTextContent("AWS cost not loaded yet");
    expect(lead).toHaveTextContent("Not loaded yet");
    expect(lead).not.toHaveTextContent(/Gross margin\s*-/);
    const unit = screen.getByRole("region", { name: "Unit economics", hidden: true });
    for (const label of ["Cost per booking", "Cost per order", "SMS"]) {
      const tile = within(unit).getByText(label).closest(".kpi")!;
      expect(tile).toHaveTextContent("Not loaded yet");
    }
  });

  it("puts MRR, AWS cost, gross margin and paying customers first, cash below", async () => {
    renderPage();
    const lead = await screen.findByRole("region", { name: "MRR, AWS cost and gross margin" });
    const labels = Array.from(lead.querySelectorAll(".kpi__label"), (el) => el.textContent?.trim());
    expect(labels).toEqual(["MRR", "AWS cost", "Gross margin", "Paying customers"]);
    await waitFor(() => expect(lead).toHaveTextContent("2 780 kr"));                 // MRR minus AWS cost
    expect(lead).toHaveTextContent("96,5 %");
    const cash = screen.getByRole("region", { name: "Cash" });
    expect(Array.from(cash.querySelectorAll(".kpi__label"), (el) => el.textContent?.trim())).toEqual(["Revenue", "Collected", "Outstanding"]);
    // Each tile shows only its label and number: no line under it.
    expect(lead).not.toHaveTextContent(/past due|invoiced|a year at this rate/);
  });

  it("puts what needs action right after the lead tiles, one link per customer to Billing", async () => {
    renderPage();
    const lead = await screen.findByRole("region", { name: "MRR, AWS cost and gross margin" });
    const card = lead.nextElementSibling as HTMLElement;
    expect(card).toHaveClass("attention");
    for (const a of card.querySelectorAll("a")) expect(a.getAttribute("href")).toMatch(/\?tab=billing$/);
    expect(card.querySelector(".attention__row .status")).toBeInTheDocument();
  });

  it("shows Rebuild on Overview only, so Payments has one filled button", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByRole("button", { name: "Rebuild" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Payments" }));
    expect(screen.queryByRole("button", { name: "Rebuild" })).toBeNull();
  });

  it("shows the key figures, the charts and the customers", async () => {
    // the period before earned less: revenue gets a chip; the unchanged figures get none, only the (i)
    const was = overview();
    mocks.financeOverview.mockResolvedValueOnce(overview()).mockResolvedValueOnce({ ...was, kpis: { ...was.kpis, revenueSek: 2000 } });
    renderPage();
    expect((await screen.findAllByText("2 980 kr")).length).toBeGreaterThan(0);   // MRR
    expect(screen.getAllByText("2 880 kr").length).toBeGreaterThan(0);             // revenue (tile and hero facts)
    expect(screen.getByText(/AWS cost 3,5 % of MRR/)).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Where the MRR goes|How much is collected/ })).toBeNull();
    expect(document.querySelectorAll(".kpi .delta").length).toBe(1);              // trends are chips, only where something moved
    expect(screen.getAllByText("Unchanged vs previous period")[0]).toHaveClass("sr-only");
    expect(document.querySelector(".delta__label")).toBeNull();                   // with no words
    expect(screen.queryByText("412 parts")).not.toBeInTheDocument();              // the SMS tile: cost only
    expect(screen.queryByText(/SMS revenue|parts charged/)).not.toBeInTheDocument();
    expect(screen.getByText("Free until 14 Feb 2027")).toBeInTheDocument();
    expect(mocks.financeOverview).toHaveBeenCalledTimes(2);                        // this period and the one before
    // revenue (SEK) and AWS cost (USD) never share an axis
    expect(screen.getByRole("img", { name: /Revenue in SEK per day/ })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /AWS cost in USD per day/ })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Monthly recurring revenue/ })).toBeInTheDocument();
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("Bistro Linnea")).toHaveAttribute("href", "/tenants/t2?tab=billing");
    expect(within(rows[1]).getByText("Past due")).toBeInTheDocument();
    expect(screen.getByText(/^Past due since/)).toBeInTheDocument();
    expect(mocks.financeOverview).toHaveBeenLastCalledWith(expect.objectContaining({ includeInactive: false, tenantId: null }));
  });

  it("picks a billing period from the list, spans and the inactive toggle", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("2 980 kr");
    const period = screen.getByRole("combobox", { name: "Billing period" });
    await user.click(period);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(24);
    expect(options[0].textContent).toMatch(/\(now\)$/);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByLabelText("From")).toBeNull();                 // no free date pickers any more
    const third = options[2].textContent!;
    await user.click(options[2]);
    const picked = selectValue(period)!;
    expect(period).toHaveTextContent(third);
    await waitFor(() => expect(mocks.financeOverview).toHaveBeenCalledWith(expect.objectContaining({ from: picked })));
    await user.click(screen.getByRole("button", { name: "3 months" }));
    await waitFor(() => expect(mocks.financeOverview).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: expect.any(String), from: expect.stringMatching(/-01$/) })));
    await user.click(screen.getByLabelText("Include inactive customers"));
    await waitFor(() => expect(mocks.financeOverview).toHaveBeenLastCalledWith(expect.objectContaining({ includeInactive: true })));
  });

  it("filters to one customer by org number and clears again", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.type(screen.getByLabelText("Filter by customer"), "556677");
    await user.click(await screen.findByRole("option", { name: /Pizzeria Roma/ }));
    await waitFor(() => expect(mocks.financeOverview).toHaveBeenLastCalledWith(expect.objectContaining({ tenantId: "t1" })));
    await user.click(screen.getByRole("button", { name: "Show all customers" }));
    await waitFor(() => expect(mocks.financeOverview).toHaveBeenLastCalledWith(expect.objectContaining({ tenantId: null })));
  });

  it("offers the customer's locations and scopes the figures to one", async () => {
    const user = userEvent.setup();
    mocks.financeOverview.mockImplementation(async (p: { tenantId?: string | null; locationId?: string | null }) => ({
      ...overview(), period: { ...overview().period, tenantId: p.tenantId ?? null, locationId: p.locationId ?? null, revenueScope: p.locationId ? "tenant" : null },
      locations: p.tenantId ? [{ locationId: "loc-1", name: "Södermalm" }, { locationId: "loc-2", name: "Vasastan" }] : [],
    }));
    renderPage();
    await screen.findAllByText("2 980 kr");
    expect(screen.queryByLabelText("Location")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Filter by customer"), "roma");
    await user.click(await screen.findByRole("option", { name: /Pizzeria Roma/ }));
    const select = await screen.findByRole("combobox", { name: "Location" });
    await user.click(select);
    await user.click(screen.getByRole("option", { name: "Vasastan" }));
    await waitFor(() => expect(mocks.financeOverview).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "t1", locationId: "loc-2" })));
    expect(await screen.findByText(/One location/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all customers" }));
    await waitFor(() => expect(screen.queryByLabelText("Location")).not.toBeInTheDocument());
  });

  it("says which customers the Stripe import could not read instead of 'Imported'", async () => {
    const user = userEvent.setup();
    mocks.financeStripeSync.mockResolvedValue({ sync: { tenants: 2, invoices: 0, booked: 0, errors: ["Pizzeria Roma: Stripe is busy."] } });
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Import from Stripe" }));
    expect(await screen.findByText("Pizzeria Roma: Stripe is busy.")).toBeInTheDocument();
    expect(screen.getByText("Not everything was imported from Stripe.")).toBeInTheDocument();
    expect(screen.queryByText("Imported")).not.toBeInTheDocument();
  });

  it("shows what the Stripe import could not read on the Payments tab too", async () => {
    const user = userEvent.setup();
    mocks.financeInvoices.mockResolvedValue({
      period: { from: "2026-10-01", to: "2026-10-31", status: "all" },
      summary: { invoices: 0, paid: 0, open: 0, overdue: 0, invoicedSek: 0, collectedSek: 0, outstandingSek: 0,
                 overdueSek: 0, lateFeesSek: 0, interestSek: 0 },
      invoices: [],
    });
    mocks.financeStripeSync.mockResolvedValue({ sync: { tenants: 2, invoices: 0, booked: 0, errors: ["Pizzeria Roma: Stripe is busy."] } });
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.click(screen.getByRole("tab", { name: "Payments" }));
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Import from Stripe" }));
    expect(await screen.findByText("Pizzeria Roma: Stripe is busy.")).toBeInTheDocument();
  });

  it("reloads the invoice list after a Stripe import on the Payments tab", async () => {
    const user = userEvent.setup();
    mocks.financeInvoices.mockResolvedValue({
      period: { from: "2026-10-01", to: "2026-10-31", status: "all" },
      summary: { invoices: 0, paid: 0, open: 0, overdue: 0, invoicedSek: 0, collectedSek: 0, outstandingSek: 0,
                 overdueSek: 0, lateFeesSek: 0, interestSek: 0 },
      invoices: [],
    });
    mocks.financeStripeSync.mockResolvedValue({ sync: { tenants: 1, invoices: 1, booked: 1, errors: [] } });
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.click(screen.getByRole("tab", { name: "Payments" }));
    await waitFor(() => expect(mocks.financeInvoices).toHaveBeenCalled());
    const before = mocks.financeInvoices.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Import from Stripe" }));
    await waitFor(() => expect(mocks.financeInvoices.mock.calls.length).toBeGreaterThan(before));
  });

  it("shows a failed Stripe import on the Payments tab", async () => {
    const user = userEvent.setup();
    mocks.financeInvoices.mockResolvedValue({
      period: { from: "2026-10-01", to: "2026-10-31", status: "all" },
      summary: { invoices: 0, paid: 0, open: 0, overdue: 0, invoicedSek: 0, collectedSek: 0, outstandingSek: 0,
                 overdueSek: 0, lateFeesSek: 0, interestSek: 0 },
      invoices: [],
    });
    mocks.financeStripeSync.mockRejectedValue(new Error("Stripe did not answer."));
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.click(screen.getByRole("tab", { name: "Payments" }));
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "Import from Stripe" }));
    expect(await screen.findByText(/Stripe did not answer/)).toBeInTheDocument();
  });

  it("leaves out the cost breakdown and SMS cost for one location", async () => {
    const user = userEvent.setup();
    mocks.financeOverview.mockImplementation(async (p: { locationId?: string | null }) => {
      const base = overview();
      const one = !!p.locationId;
      return {
        ...base, locations: [{ locationId: "loc-1", name: "Södermalm" }],
        period: { ...base.period, tenantId: "t1", locationId: p.locationId ?? null },
        tenants: one ? base.tenants.map((t) => ({ ...t, costSplitUsd: null, smsCostUsd: null })) : base.tenants,
      };
    });
    renderPage();
    await screen.findAllByText("2 980 kr");
    expect(screen.getByText("What the AWS cost is for")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Filter by customer"), "roma");
    await user.click(await screen.findByRole("option", { name: /Pizzeria Roma/ }));
    await user.click(await screen.findByRole("combobox", { name: "Location" }));
    await user.click(screen.getByRole("option", { name: "Södermalm" }));
    await waitFor(() => expect(screen.queryByText("What the AWS cost is for")).not.toBeInTheDocument());
    expect(screen.queryByText(/\$[\d.,]+ cost/)).not.toBeInTheDocument();
  });

  it("sorts the table by a column", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.click(screen.getByRole("button", { name: /^Bookings/ }));
    let rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("Bistro Linnea")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Bookings/ }));
    rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("Pizzeria Roma")).toBeInTheDocument();
  });

  it("explains an empty platform and job warnings", async () => {
    mocks.financeOverview.mockResolvedValue(overview({
      tenants: [], series: [], attention: { pastDue: [], noSubscription: [] },
      job: { finishedAt: "2026-10-21T04:35:00Z", warnings: ["Cost Explorer: not enabled"] },
      kpis: { ...overview().kpis, mrrSek: 0, revenueSek: 0, costUsd: 0, marginSek: 0, marginPct: null, customers: 0, payingCustomers: 0 },
    }));
    renderPage();
    expect(await screen.findByText("Nothing to add up yet")).toBeInTheDocument();
    expect(screen.getByText("Cost Explorer: not enabled")).toBeInTheDocument();
    expect(screen.getAllByText("Nothing to draw yet.").length).toBeGreaterThan(0);
  });

  it("starts a rebuild for a range", async () => {
    const user = userEvent.setup();
    mocks.financeRebuild.mockResolvedValue({ from: "2026-10-01", to: "2026-10-20", status: "started" });
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.click(screen.getByRole("button", { name: "Rebuild" }));
    await user.click(screen.getByRole("button", { name: "Start rebuild" }));
    expect(await screen.findByText(/Rebuild started for 2026-10-01 to 2026-10-20/)).toBeInTheDocument();
    expect(mocks.financeRebuild).toHaveBeenCalledTimes(1);
  });

  it("switches to the Payments view: a month's invoices with reminders and fees", async () => {
    const user = userEvent.setup();
    mocks.financeInvoices.mockResolvedValue({
      period: { from: "2026-10-01", to: "2026-10-31", status: "all" },
      summary: { invoices: 2, paid: 1, open: 1, overdue: 1, invoicedSek: 2980, collectedSek: 1990, outstandingSek: 990,
                 overdueSek: 990, lateFeesSek: 450, interestSek: 0 },
      invoices: [
        { invoiceId: "in_x", number: "F-0003", status: "open", subtotalSek: 990, taxSek: 247.5, totalSek: 1237.5, amountPaidSek: 0,
          amountRemainingSek: 1237.5, outstandingSek: 990, dueDate: "2026-10-31T00:00:00Z", periodStart: "2026-10-01T00:00:00Z",
          periodEnd: "2026-11-01T00:00:00Z", paidOutOfBand: false, month: "2026-10", daysLate: 9, remindersSent: 2,
          lastReminderAt: "2026-11-08T05:00:00Z", lateFeeSek: 450, interestSek: null, collectionMethod: "send_invoice",
          tenantId: "t1", name: "Pizzeria Roma", slug: "pizzeria-roma", orgNumber: "556677-8899", tenantStatus: "active" },
        { invoiceId: "in_y", number: "F-0004", status: "paid", subtotalSek: 1990, taxSek: 497.5, totalSek: 2487.5, amountPaidSek: 2487.5,
          amountRemainingSek: 0, outstandingSek: 0, dueDate: "2026-10-31T00:00:00Z", paidAt: "2026-10-20T00:00:00Z",
          periodStart: "2026-10-01T00:00:00Z", periodEnd: "2026-11-01T00:00:00Z", paidOutOfBand: true, month: "2026-10",
          daysLate: 0, remindersSent: 0, collectionMethod: "send_invoice",
          tenantId: "t2", name: "Bistro Linnea", slug: "linnea", orgNumber: "556000-0001", tenantStatus: "active" },
      ],
    });
    mocks.remindInvoice.mockResolvedValue({ remindersSent: 3 });
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.click(screen.getByRole("tab", { name: "Payments" }));
    expect(await screen.findByText("1 of 2 paid")).toBeInTheDocument();
    expect(mocks.financeInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ status: "all" }));
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("9 d")).toBeInTheDocument();
    expect(within(rows[0]).getByText("2 sent")).toBeInTheDocument();
    expect(within(rows[1]).getByText(/bankgiro/)).toBeInTheDocument();
    await user.click(within(rows[0]).getByRole("button", { name: "Send reminder" }));
    await waitFor(() => expect(mocks.remindInvoice).toHaveBeenCalledWith("t1", "in_x"));
    await user.click(screen.getByRole("button", { name: /^Overdue/ }));
    await waitFor(() => expect(mocks.financeInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ status: "overdue" })));
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(mocks.financeInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ from: expect.stringMatching(/-01$/) })));
  });

  it("previews and runs the invoicing from the Payments view", async () => {
    const user = userEvent.setup();
    mocks.financeInvoices.mockResolvedValue({ period: { from: "2026-10-01", to: "2026-10-31", status: "all" },
      summary: { invoices: 0, paid: 0, open: 0, overdue: 0, invoicedSek: 0, collectedSek: 0, outstandingSek: 0, overdueSek: 0, lateFeesSek: 0, interestSek: 0 },
      invoices: [] });
    const line = { tenantId: "t1", name: "Pizzeria Roma", periodStart: "2026-08-25", periodEnd: "2026-09-24", period: "25 aug till 24 sep 2026",
                   days: 31, activeDays: 15, monthlySek: 990, feeSek: 479.03, feeText: "Booqy Starter, 25 aug till 24 sep 2026 (15 av 31 dagar)",
                   totalSek: 479.03, final: false };
    mocks.financeInvoicing.mockImplementation(async (dryRun: boolean) => ({
      dryRun, today: "2026-09-25", invoices: [dryRun ? line : { ...line, invoiceId: "in_1", number: "F-0001", delivery: "sent" }],
      skipped: [], errors: [], migrated: [], totalSek: 479.03 }));
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.click(screen.getByRole("tab", { name: "Payments" }));
    await user.click(await screen.findByRole("button", { name: "Run invoicing" }));
    expect(await screen.findByText("25 aug till 24 sep 2026 (15 of 31 days)")).toBeInTheDocument();
    expect(mocks.financeInvoicing).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole("button", { name: "Create these invoices" }));
    await waitFor(() => expect(mocks.financeInvoicing).toHaveBeenCalledWith(false));
    expect(await screen.findByText("F-0001, sent")).toBeInTheDocument();
  });

  it("shows the agreement phase in words, not the API code", async () => {
    const base = overview();
    mocks.financeOverview.mockResolvedValue({ ...base, tenants: [
      { ...base.tenants[0], billingStatus: "scheduled" },
      { ...base.tenants[1], billingStatus: "ending" },
    ] });
    renderPage();
    expect(await screen.findByText("Starts later")).toBeInTheDocument();
    expect(screen.getByText("Ending")).toBeInTheDocument();
    expect(screen.queryByText("scheduled")).not.toBeInTheDocument();
    expect(screen.getByText("556000-0001")).toHaveClass("finance-org");
  });

  it("shows the customer list's error with Try again instead of 'No customer matches'", async () => {
    const user = userEvent.setup();
    mocks.tenants.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.type(screen.getByLabelText("Filter by customer"), "roma");
    expect(screen.queryByText("No customer matches.")).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("option", { name: /Pizzeria Roma/ })).toBeInTheDocument();
  });

  it("refreshes the Payments list from the header Refresh", async () => {
    const user = userEvent.setup();
    mocks.financeInvoices.mockResolvedValue({ period: { from: "2026-10-01", to: "2026-10-31", status: "all" },
      summary: { invoices: 0, paid: 0, open: 0, overdue: 0, invoicedSek: 0, collectedSek: 0, outstandingSek: 0, overdueSek: 0, lateFeesSek: 0, interestSek: 0 },
      invoices: [] });
    renderPage();
    await screen.findAllByText("2 980 kr");
    await user.click(screen.getByRole("tab", { name: "Payments" }));
    await screen.findByText("0 of 0 paid");
    const overviewCalls = mocks.financeOverview.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(mocks.financeInvoices).toHaveBeenCalledTimes(2));
    expect(mocks.financeOverview.mock.calls.length).toBe(overviewCalls);
  });

  it("shows the API error", async () => {
    mocks.financeOverview.mockRejectedValue(new Error("The overview didn't load."));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("The overview didn't load.");
  });
});
