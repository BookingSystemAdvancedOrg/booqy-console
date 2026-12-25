import { describe, expect, it } from "vitest";
import {
  bucketKey, bucketSeries, costPoints, canCredit, customerInvoices, daysBetween, fmtDay, fmtPct, periodLabel, fmtSek, fmtUsd, fmtRate, grainFor, invoiceStatus, isOverdue, matchesCustomer, parseSek, periodBefore, periodChoices, previousSpanRange, sortRows, spanRange, topAndBottom,
} from "./finance";
import type { FinancePoint, FinanceTenantRow } from "./types";

const wed = new Date(2026, 9, 21); // Wednesday 21 October 2026

describe("billing periods (calendar months)", () => {
  it("lists the current month first, then the ones before it", () => {
    const choices = periodChoices(3, wed);
    expect(choices).toEqual([
      { from: "2026-10-01", to: "2026-10-31", current: true },
      { from: "2026-09-01", to: "2026-09-30", current: false },
      { from: "2026-08-01", to: "2026-08-31", current: false },
    ]);
  });
  it("the month in progress runs from the 1st to today", () => {
    expect(spanRange("2026-10-01", 1, wed)).toEqual({ from: "2026-10-01", to: "2026-10-21" });
    expect(spanRange("2026-07-01", 1, new Date(2026, 6, 7))).toEqual({ from: "2026-07-01", to: "2026-07-07" });
  });
  it("a past month is shown whole, and spans go back from the picked month", () => {
    expect(spanRange("2026-08-01", 1, wed)).toEqual({ from: "2026-08-01", to: "2026-08-31" });
    expect(spanRange("2026-10-01", 3, wed)).toEqual({ from: "2026-08-01", to: "2026-10-21" });
    expect(spanRange("2026-10-01", 12, wed).from).toBe("2025-11-01");
  });
  it("crosses the year and February", () => {
    expect(periodBefore("2026-01-01")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(periodBefore("2026-03-01")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(periodBefore("2028-03-01")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
  it("compares a month in progress with the same days of the month before", () => {
    const now = spanRange("2026-10-01", 1, wed);
    expect(previousSpanRange(now, 1)).toEqual({ from: "2026-09-01", to: "2026-09-21" });   // 21 days each
    expect(daysBetween("2026-09-01", "2026-09-21")).toBe(daysBetween(now.from, now.to));
    expect(previousSpanRange({ from: "2026-08-01", to: "2026-10-21" }, 3).from).toBe("2026-05-01");
  });
  it("never lets the comparison run into the picked period after shorter months", () => {
    expect(previousSpanRange({ from: "2026-07-01", to: "2026-07-31" }, 1)).toEqual({ from: "2026-06-01", to: "2026-06-30" });
    expect(previousSpanRange({ from: "2026-03-01", to: "2026-03-31" }, 1)).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(previousSpanRange({ from: "2026-05-01", to: "2026-07-31" }, 3)).toEqual({ from: "2026-02-01", to: "2026-04-30" });
  });
});

describe("formatting", () => {
  it("formats SEK the Swedish way", () => {
    const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
    expect(plain(fmtSek(12345))).toBe("12 345 kr");
    expect(plain(fmtSek(4.349, { decimals: true }))).toBe("4,35 kr");
    expect(fmtSek(null)).toBe("-");
    // costs: USD as AWS Billing shows it (en-US); four decimals under a dollar only when asked
    expect(fmtUsd(1234.5)).toBe("$1,234.50");
    expect(fmtUsd(0.4348)).toBe("$0.43");
    expect(fmtUsd(0.4348, { precise: true })).toBe("$0.4348");
    expect(fmtUsd(0, { precise: true })).toBe("$0.00");
    expect(fmtUsd(-2)).toBe("-$2.00");
    expect(fmtUsd(null)).toBe("-");
    expect(fmtRate(10.11011)).toBe("10.1101 SEK per USD");
    expect(plain(fmtSek(0))).toBe("0 kr");
    expect(plain(fmtPct(96.5))).toBe("96,5 %");
  });
  it("writes dates in English, the console's language, never with a trailing dot", () => {
    expect(fmtDay("2026-10-10")).toBe("10 Oct");
    expect(fmtDay("2026-07-01T06:35:00Z")).toBe("1 Jul");
    expect(periodLabel({ from: "2026-07-01", to: "2026-07-31" })).toBe("1 Jul to 31 Jul 2026");
    expect(fmtDay("2026-10-01")).toBe("1 Oct");
    expect(`past due since ${fmtDay("2026-10-10")}.`).not.toMatch(/\.\.$/);
  });
});

describe("series", () => {
  it("picks the grain from the range length", () => {
    expect(grainFor(7)).toBe("day");
    expect(grainFor(90)).toBe("week");
    expect(grainFor(365)).toBe("month");
  });
  it("buckets days into weeks (Monday) and months", () => {
    expect(bucketKey("2026-10-21", "week")).toBe("2026-10-19");
    expect(bucketKey("2026-10-19", "week")).toBe("2026-10-19");
    expect(bucketKey("2026-10-21", "month")).toBe("2026-10-01");
  });
  it("sums revenue and cost, keeps the last MRR snapshot", () => {
    const series: FinancePoint[] = [
      { day: "2026-10-19", invoicedSek: 100, paidSek: 50, costUsd: 10, mrrSek: 900, bookings: 1, orders: 0, requests: 5, activeTenants: 1 },
      { day: "2026-10-20", invoicedSek: 200, paidSek: 0, costUsd: 15, mrrSek: 990, bookings: 2, orders: 1, requests: 5, activeTenants: 1 },
      { day: "2026-10-26", invoicedSek: 1, paidSek: 0, costUsd: 1, mrrSek: 1000, bookings: 0, orders: 0, requests: 0, activeTenants: 1 },
    ];
    const weeks = bucketSeries(series, "week");
    expect(weeks.map((b) => b.key)).toEqual(["2026-10-19", "2026-10-26"]);
    expect(weeks[0]).toMatchObject({ revenue: 300, collected: 50, cost: 25, mrr: 990, bookings: 3, orders: 1 });
  });

  it("ends the cost line at the last day AWS has a cost for", () => {
    const day = (d: string, costUsd: number) => ({ day: d, costUsd, invoicedSek: 0, paidSek: 0, mrrSek: 0, bookings: 0, orders: 0, requests: 0, activeTenants: 0 }) as FinancePoint;
    const days = [day("2026-10-01", 3), day("2026-10-02", 0), day("2026-10-03", 4), day("2026-10-04", 0), day("2026-10-05", 0)];
    const keys = (o?: Parameters<typeof costPoints>[2]) => costPoints(days, "day", o).map((p) => p.key.slice(-2));
    expect(keys({ costAsOf: "2026-10-04" })).toEqual(["01", "02", "03", "04"]);        // one customer can cost 0 on a known day
    expect(keys({ costAsOf: "2026-10-04", wholeBill: true })).toEqual(["01", "02", "03"]);   // stored before AWS booked it
    expect(keys()).toHaveLength(5);
    expect(costPoints(days, "week", { costAsOf: "2026-10-03" })).toEqual([{ key: "2026-09-28", value: 7 }]);
  });
});

function row(name: string, marginSek: number, extra: Partial<FinanceTenantRow> = {}): FinanceTenantRow {
  return {
    tenantId: name, name, slug: name.toLowerCase(), status: "active", billingStatus: "active", mrrSek: 0, revenueSek: 0,
    collectedSek: 0, creditedSek: 0, outstandingSek: 0, costUsd: 0, costSplitUsd: { baseline: 0, requests: 0, email: 0, sms: 0 },
    marginSek, marginPct: null, bookings: 0, orders: 0, requests: 0, emails: 0, sms: 0, marketingEmails: 0,
    smsParts: 0, smsCostUsd: 0,
    costPerBookingUsd: null, costPerOrderUsd: null, activeDays: 0, invoiceCount: 0, ...extra,
  };
}

describe("months", () => {
  it("gives a month's range and neighbours", async () => {
    const { monthRange, shiftMonth, monthLabel } = await import("./finance");
    expect(monthRange("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(monthLabel("2026-10")).toBe("October 2026");
    const { addMonths } = await import("./finance");
    expect(addMonths("2026-11-01", 3)).toBe("2027-02-01");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
  });
});

describe("rows", () => {
  it("splits top and bottom only when there are enough customers", () => {
    const rows = [row("A", 5), row("B", 1), row("C", -2)];
    expect(topAndBottom(rows, 5)).toEqual({ top: [rows[0], rows[1], rows[2]], bottom: [] });
    const many = Array.from({ length: 12 }, (_, i) => row(`T${i}`, i));
    const { top, bottom } = topAndBottom(many, 5);
    expect(top.map((t) => t.marginSek)).toEqual([11, 10, 9, 8, 7]);
    expect(bottom.map((t) => t.marginSek)).toEqual([0, 1, 2, 3, 4]);
  });
  it("sorts by number or by name", () => {
    const rows = [row("Örjans", 1, { revenueSek: 10 }), row("Anna", 3, { revenueSek: 30 }), row("Bo", 2, { revenueSek: 20 })];
    expect(sortRows(rows, "revenueSek", "desc").map((r) => r.name)).toEqual(["Anna", "Bo", "Örjans"]);
    expect(sortRows(rows, "name", "asc").map((r) => r.name)).toEqual(["Anna", "Bo", "Örjans"]);
  });
  it("matches a customer by name, org number or slug", () => {
    const t = { name: "Pizzeria Roma", legalName: "Roma Restaurang AB", orgNumber: "556677-8899", slug: "pizzeria-roma" };
    expect(matchesCustomer(t, "roma")).toBe(true);
    expect(matchesCustomer(t, "5566778899")).toBe(true);
    expect(matchesCustomer(t, "556677-88")).toBe(true);
    expect(matchesCustomer(t, "linnea")).toBe(false);
    expect(matchesCustomer(t, "")).toBe(true);
  });
});

describe("billing periods are calendar months", () => {
  it("finds the period of a day and the next one", async () => {
    const { periodOf, nextPeriod, periodText, endDateFor } = await import("./finance");
    expect(periodOf("2026-09-10")).toEqual({ start: "2026-09-01", end: "2026-09-30" });
    expect(periodOf("2026-09-25")).toEqual({ start: "2026-09-01", end: "2026-09-30" });
    expect(periodOf("2026-01-03")).toEqual({ start: "2026-01-01", end: "2026-01-31" });
    expect(nextPeriod("2026-09-30")).toEqual({ start: "2026-10-01", end: "2026-10-31" });
    expect(periodText("2026-08-25", "2026-09-24")).toBe("25 Aug to 24 Sept 2026");
    expect(periodText("2026-12-24", "2026-12-31")).toBe("24 to 31 Dec 2026");
    expect(periodText("2026-12-24", "2027-01-31")).toBe("24 Dec 2026 to 31 Jan 2027");
    expect(endDateFor("trial", 3, "2026-10-21")).toBe("2026-10-31");
    expect(endDateFor("subscription", 3, "2026-10-21")).toBe("2027-01-31");
    const { monthOf, firstInvoiceText } = await import("./finance");
    expect(monthOf("2026-02-10")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(firstInvoiceText("2026-11-25", "25 Nov 2026")).toBe(
      "First invoice on 25 Nov 2026, for 25 to 30 Nov 2026 (pro rata); then on the 1st of every month, in advance.");
  });
});

describe("CSV export", () => {
  it("writes one row per customer with semicolons, decimal commas and quoting", async () => {
    const { customersCsv, dailyCsv, csvName } = await import("./finance");
    const row = {
      tenantId: "t1", name: "Roma; Södermalm", slug: "roma", legalName: 'Roma "AB"', orgNumber: "556000-0001", status: "active",
      billingStatus: "active", mrrSek: 990, revenueSek: 1234.5, collectedSek: 1000, creditedSek: 0, outstandingSek: 234.5, costUsd: 8.025,
      costSplitUsd: { baseline: 5, requests: 1.025, email: 0, sms: 2 }, marginSek: 1154.25, marginPct: 93.51, bookings: 12, orders: 3,
      requests: 900, emails: 15, sms: 10, marketingEmails: 0, smsParts: 12, smsCostUsd: 0.0123,
      costPerBookingUsd: 0.6688, costPerOrderUsd: null, activeDays: 30, invoiceCount: 1,
    } as unknown as FinanceTenantRow;
    const csv = customersCsv([row]);
    expect(csv.startsWith("﻿Customer;Legal name;")).toBe(true);
    const line = csv.split("\r\n")[1];
    expect(line).toContain('"Roma; Södermalm";"Roma ""AB""";556000-0001;active;active;990;1234,5;');
    expect(line).toContain(";93,5;12;3;");
    // cost in USD with four decimals (a month adds up to the AWS bill), revenue and margin in SEK
    expect(csv.split("\r\n")[0]).toContain(";Outstanding SEK;Cost USD;Cost baseline USD;");
    expect(line).toContain(";234,5;8,025;5;1,025;0;2;1154,25;");
    expect(line).toContain(";0,0123;");
    expect(csv.endsWith("\r\n")).toBe(true);
    const day = { day: "2026-10-01", invoicedSek: 0, paidSek: 0, costUsd: 3.45678, mrrSek: 990, bookings: 1, orders: 0, requests: 5,
                  activeTenants: 1 } as FinancePoint;
    expect(dailyCsv([day]).split("\r\n")[0]).toContain(";Cost USD;");
    expect(dailyCsv([day]).split("\r\n")[1]).toBe("2026-10-01;0;0;3,4568;990;1;0;5;1;");
    // days AWS has not billed yet are empty, a known 0 stays 0
    const cost = (known?: Parameters<typeof dailyCsv>[1]) => dailyCsv(
      [{ ...day, costUsd: 2 }, { ...day, day: "2026-10-02", costUsd: 0 }, { ...day, day: "2026-10-03", costUsd: 0 }], known)
      .trim().split("\r\n").slice(1).map((l) => l.split(";")[3]);
    expect(cost({ costAsOf: "2026-10-02" })).toEqual(["2", "0", ""]);
    expect(cost({ costAsOf: "2026-10-02", wholeBill: true })).toEqual(["2", "", ""]);
    expect(cost({ loaded: false })).toEqual(["", "", ""]);
    expect(csvName("daily", { from: "2026-09-25", to: "2026-10-24" })).toBe("booqy-finance-daily-2026-09-25-2026-10-24.csv");
  });
});

describe("invoice status for the operator", () => {
  it("calls an open invoice past its due date overdue", () => {
    expect(invoiceStatus({ status: "open", daysLate: 0 })).toBe("open");
    expect(invoiceStatus({ status: "open", daysLate: 3 })).toBe("overdue");
    // uncollectible after the last card retry is still owed, so overdue too
    expect(isOverdue({ status: "uncollectible", daysLate: 20 })).toBe(true);
    expect(isOverdue({ status: "open", daysLate: 0 })).toBe(false);
    expect(isOverdue({ status: "paid", daysLate: 5 })).toBe(false);
    expect(invoiceStatus({ status: "paid", daysLate: 3 })).toBe("paid");
  });

  it("calls a paid invoice with credit notes refunded, partly refunded or credited", () => {
    const paid = { status: "paid" as const, daysLate: 0, amountPaidSek: 1250 };
    expect(invoiceStatus({ ...paid, refundedSek: 1250, creditedSek: 0 })).toBe("refunded");
    expect(invoiceStatus({ ...paid, refundedSek: 250, creditedSek: 1000 })).toBe("refunded");
    expect(invoiceStatus({ ...paid, refundedSek: 250, creditedSek: 0 })).toBe("partly_refunded");
    expect(invoiceStatus({ ...paid, refundedSek: 0, creditedSek: 100 })).toBe("credited");
    // a credit on an open invoice only lowers what is owed: still open (or overdue)
    expect(invoiceStatus({ status: "open", daysLate: 2, creditedSek: 100 })).toBe("overdue");
    expect(canCredit({ status: "paid", creditableSek: 1 })).toBe(true);
    expect(canCredit({ status: "paid", creditableSek: 0 })).toBe(false);
    expect(canCredit({ status: "void", creditableSek: 10 })).toBe(false);
    expect(parseSek("12,50")).toBe(12.5);
    expect(parseSek("1 250 kr")).toBe(1250);
    expect(parseSek("1.234")).toBeNull();
    expect(parseSek("-5")).toBeNull();
  });

  it("sums a customer's invoices: overdue before open before paid", () => {
    expect(customerInvoices([])).toEqual({ state: "none", daysLate: 0, open: 0, latestMonth: undefined });
    expect(customerInvoices([{ status: "paid", daysLate: 0, month: "2026-09" }, { status: "paid", daysLate: 0, month: "2026-10" }]))
      .toEqual({ state: "paid", daysLate: 0, open: 0, latestMonth: "2026-10" });
    expect(customerInvoices([{ status: "paid", daysLate: 0, month: "2026-09" }, { status: "open", daysLate: 0, month: "2026-10" }]).state).toBe("open");
    expect(customerInvoices([{ status: "open", daysLate: 12, month: "2026-09" }, { status: "open", daysLate: 0, month: "2026-10" },
      { status: "void", daysLate: 40, month: "2026-08" }])).toEqual({ state: "overdue", daysLate: 12, open: 2, latestMonth: "2026-10" });
    // closed by a credit note, nothing received: not paid
    const credited = { status: "paid" as const, daysLate: 0, month: "2026-10", creditedSek: 1237.5 };
    expect(customerInvoices([{ ...credited, amountPaidSek: 0 }]).state).toBe("none");
    expect(customerInvoices([{ ...credited, amountPaidSek: 1237.5 }]).state).toBe("paid");
    expect(customerInvoices([{ ...credited, amountPaidSek: 0, paidOutOfBand: true }]).state).toBe("paid");
  });
});
