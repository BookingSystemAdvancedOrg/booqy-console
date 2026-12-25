import { describe, expect, it } from "vitest";
import { activityBy, activityFacts, activityTitle, operatorNames } from "./activity";
import type { AuditEntry, OperatorAccount } from "./types";

const ops = [{ username: "id-1", name: "Anna A", email: "anna@booqy.test" }, { username: "id-2", name: "", email: "bo@booqy.test" }] as OperatorAccount[];
const nameOf = operatorNames(ops);
const row = (action: string, details?: Record<string, unknown>, by = "id-1"): AuditEntry => ({ action, by, at: "2026-12-01T10:00:00Z", details });
const facts = (action: string, details?: Record<string, unknown>) => activityFacts(row(action, details), { nameOf });

describe("activity lines", () => {
  it("names who did it, also when the person is gone or it was a job", () => {
    expect(activityBy(row("resumed"), nameOf)).toBe("Anna A");
    expect(activityBy(row("resumed", {}, "id-2"), nameOf)).toBe("bo@booqy.test");
    expect(activityBy(row("resumed", {}, "id-9"), nameOf)).toBe("A former operator");
    expect(activityBy(row("resumed", {}, "dunning"), nameOf)).toBe("Booqy (automatic)");
    expect(activityBy(row("setup_completed", {}, "system:setup-sweep"), nameOf)).toBe("Booqy (automatic)");
    expect(activityBy(row("setup_completed", {}, "guest-sub"), nameOf)).toBe("The restaurant");
    expect(activityBy(row("resumed"), operatorNames(null))).toBe("");                    // still loading
    expect(activityBy(row("resumed"), operatorNames(undefined))).toBe("An operator");    // could not be loaded
  });

  it("says what happened, an unknown action in its own words", () => {
    expect(activityTitle("user_two_step_reset")).toBe("Two-step login reset");
    expect(activityTitle("some_new_thing")).toBe("Some new thing");
  });

  it.each([
    ["plan_changed", { from: { planId: "starter", entitlements: { a: 1 }, priceSek: null }, to: { planId: "growth", entitlements: {}, priceSek: 1790 } }, /^Bas to Pro, own price 1\s790 kr per month$/],
    ["plan_changed", { from: { planId: "growth", priceSek: "500" }, to: { planId: "growth", priceSek: null } }, /^Pro, list price$/],
    ["user_role_changed", { target: "u", email: "s@x.se", from: "staff_user", to: "owner_user" }, /^s@x\.se, staff to owner$/],
    ["user_updated", { target: "u", email: "new@x.se", from: "old@x.se", to: "new@x.se", fields: ["email"], told: false }, /^old@x\.se to new@x\.se, changed e-mail, e-mail not sent$/],
    ["user_updated", { target: "u", email: "s@x.se", fields: ["phone"], from: "ownerPhone" }, /^s@x\.se, changed phone$/],
    ["interest_added", { invoiceId: "in_1", number: "F-1", interestSek: "12.5", days: 1 }, /^F-1, 12,50 kr, 1 day late$/],
    ["subscription_cancel", { endsAt: "2026-12-31", terms: "subscription", offboardAtEnd: true }, /^ends 31 Dec, then offboarded$/],
    ["suspended", { usersDisabled: 3, failed: ["a: Error"], reason: "Subscription past due for 30 days" }, /^3 users, Subscription past due for 30 days, 1 failed$/],
    ["booqy_access_removed", { operator: "id-1", because: "operator_off" }, /^Anna A$/],
    ["plan_changed", { from: { planId: "starter", priceSek: null }, to: { planId: "free", priceSek: 500, free: { until: "2027-03-01", thenPlanId: "growth" } } }, /^Bas to Free, free until 1 Mar, then Pro, 500 kr per month after Free$/],
    ["plan_changed", { from: { planId: "growth", entitlements: { features: { a: false }, limits: { sms: 5 }, catalogue: "x" } }, to: { planId: "growth", entitlements: { features: {}, limits: { sms: 5 } } } }, /^Pro$/],
    ["plan_changed", { from: { planId: "growth", entitlements: { features: {}, limits: { sms: 5 } } }, to: { planId: "growth", entitlements: { features: {}, limits: { sms: 9 } } } }, /^Pro, contents changed$/],
    ["tenant_created", { planId: "free", ownerEmail: "o@x.se", locations: 1, free: { until: null, thenPlanId: "starter" } }, /^owner o@x\.se, Free, 1 location$/],
    ["invoice_refunded", { number: "F-1", totalSek: "1237.50", refundedSek: "500.00", reason: "other" }, /^F-1, 500 kr refunded, 1\s237,50 kr credited in all$/],
    ["invoice_refunded", { number: "F-1", totalSek: "500.00", refundedSek: "500.00" }, /^F-1, 500 kr refunded$/],
    ["invoice_credited", { number: "F-1", totalSek: "500.00", refundedSek: "0" }, /^F-1, 500 kr$/],
    ["billing_free_days_credited", { from: "2026-12-03", credited: [{ amountSek: "100.10" }, { amountSek: "200.20" }] }, /^from 3 Dec, 2 invoices, 300,30 kr ex VAT$/],
    ["billing_free_days_credit_reduced", { from: "2026-12-03", failed: [{ amountSek: 450, error: "x" }] }, /^from 3 Dec, 450 kr ex VAT to credit by hand$/],
    ["operator_disabled", { target: "id-9" }, /^$/],
    ["stripe_customer_created", { customerId: "cus_1" }, /^$/],
    ["some_new_thing", { deep: { a: [1] }, someId: "x" }, /^$/],
  ])("%s", (action, details, wanted) => {
    expect(facts(action, details)).toMatch(wanted);
  });
});
