# Finance dashboard: what goes where

The console's Finance page (`web/src/pages/FinancePage.tsx`, Overview tab) is
Booqy's own dashboard. Its order follows the questions the founder asks, in
the order they ask them. Put a new figure where its question belongs.

Filters (billing period: a calendar month, number of periods, inactive customers,
one customer or location), the CSV exports, Refresh, Import from Stripe and
Rebuild stay at the top, as they set the scope for everything below.

## 1. "Is recurring revenue growing, and are we profitable?"

`kpis--lead`, four larger tiles, 2 x 2 on a phone: **MRR**, **AWS cost** (or
bill), **gross margin** with its percent on its own line, and **paying
customers**.

## 2. "What needs me?"

**Needs attention**, right after the lead tiles: customers past due and active
customers without a subscription, one 48 px row each with a pill, opening their
Billing tab; five, then "Show all". The nightly job's warnings stand in the same
card.

## 3. "Is the cash coming in?"

**Revenue**, **collected** and **outstanding** (amber when anything is open).

## 4. "Why, and who?"

- Unit economics (folded): ARPU, cost per booking and order, SMS.
- Charts: MRR over time, revenue, then AWS cost with what it is for as four bars.
- Best and weakest margin per customer, then the sortable customer table.

Rebuild shows on Overview only; on Payments "Run invoicing" is the one filled
button.

## Rules for new figures

- Colours come from `web/src/trend.ts` (green better, red worse, neutral when
  there is nothing to compare or the change is noise); the text change always
  stands beside the colour.
- Figures count up with `CountUp`; reduced motion shows the final value.
- A new action item goes in "Needs attention", and if it is about money also
  as a count in the lead row's sub text, not as a new tile.

## Proposals (not in `GET /finance/overview` today)

- **Net MRR movement**: new, expansion, contraction and churned MRR for the
  period (today only MRR at the start and end of the series).
- **Net revenue retention** and **trial to paid conversion**.
- **Failed Stripe payments** (count and amount) separate from outstanding
  invoices, and days sales outstanding.
- **Failed operational jobs**: onboarding runs, print jobs and outbox mail that
  failed, as one count on this page (each lives on its own page today).
- **AWS cost forecast** for the rest of the billing period.
