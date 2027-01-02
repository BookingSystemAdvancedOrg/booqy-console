# Booqy Console

The operator console for the restaurant SaaS - only the platform's owners
(you) can sign in. Create, edit and offboard customers (tenants), manage
their locations, owners, plan, Stripe connected account and domains.

```
booqy-console/
├── web/   React + Vite + TypeScript SPA (S3 + CloudFront, admin.<platform domain>)
└── api/   platform-tenants Lambda (Python 3.13, container image) - every /platform/* route
```

The AWS resources (bucket, distribution, Lambda, ECR repo, API routes,
operator Cognito pool, workflows, IAM) are all in the **infrastructure**
repo. This repo only holds the code and deploys it.

## How creating a customer works

```
Form submit ──POST /platform/tenants──▶ platform-tenants Lambda
   (one transaction)                     ├─ SLUG#<slug>         (slug unique)
                                         ├─ TENANT#<id>/PROFILE (status provisioning, plan limits)
                                         ├─ LOCATION rows       (the locations on the form)
                                         └─ AUDIT# row
                                        then StartExecution ─▶ tenant-onboarding (Step Functions)
                                                               ├─ Cognito: owner account with custom:tenant_id,
                                                               │  owner_user group, invite email
                                                               ├─ Stripe: connected account under YOUR platform
                                                               │  account + VAT rates on it
                                                               ├─ <slug>.<platform domain> + placeholder site
                                                               └─ status active
```

The page polls until the status is **Active** (about a minute). The only
human step left is Stripe's identity/bank form, which the owner completes
from their admin app (Settings → Payments) - or you create a link on the
customer's Payments tab and do it with them on a call.

**Who can get in:** the API Gateway route only accepts access tokens from
the *operator* Cognito pool (MFA required) with the `platform/admin` scope;
the Lambda additionally requires the `platform_admin` group. Operators are
the `platform_operator_emails` in the infrastructure tfvars.

**Forgot your password?** On the sign-in page. Cognito emails a link to
`/reset-password#code=…&email=…` (the operator pool's custom message
trigger in the infrastructure repo; the fragment never reaches a server and
the page clears it): choose a new password, then sign in with it and your
authenticator code. The link works once and for one hour. Until the pool
sends through SES (`cognito_invites_via_ses`, on in dev) the email shows a
6-digit code instead - "Got a code instead? Enter it" takes that.

## API

| Route | What |
|---|---|
| `GET /platform/plans` | plan catalog, Free last (Growth's features, price 0) and `freeDefaultUntil` |
| `GET /platform/tenants` | all customers |
| `POST /platform/tenants` | create (the form); `billing: {terms, priceSek?, startInvoicing, startDate?}` starts the agreement right away (invoiced in advance: the rest of the first month on `startDate`, then every 1st); `planId: "free"` with `free: {preset, thenPlanId}` (as on the plan route; the end counts from `startDate`, else today) |
| `GET/PATCH /platform/tenants/{id}` | detail (profile, domains, locations, user count, setup run, last 25 audit entries with `auditNext`) / edit profile. `?auditBefore=<auditNext>` gives only `{audit, auditNext}`: the 50 entries before it |
| `PUT /platform/tenants/{id}/plan` | plan + overrides (max locations, features) + the customer's own `priceSek`; `force` to go below the current location count; a running agreement uses the new price from the next invoice. `planId: "free"` takes `free: {preset: "until_changed" \| "3m" \| "6m", thenPlanId}`: no end, or the last free day the day before the same date 3 or 6 calendar months after the day Free began (Stockholm; an unchanged preset keeps its end); 3m and 6m need `thenPlanId` and a `priceSek` above 0. `priceSek` or `free` left out on the plan the customer already has keeps the saved one; `priceSek: null` goes back to the plan's price. Older callers may still send `free: {until: yyyy-mm-dd \| null, thenPlanId}` (left out: three months, then Starter; a new end at least 14 days ahead): no charge, Growth's features, and onto or off Free applies from the day itself; with Free, `priceSek` is the price after it |
| `POST .../suspend`, `.../resume` | block / unblock all of the customer's users |
| `POST .../offboard` | `{confirmSlug}`; users disabled, domains detached, website repo archived, data kept until `purgeAt` |
| `POST .../restore` | an offboarded customer before `purgeAt`: active again, users enabled, setup re-run (slug address, website repo); a Free period that ended meanwhile is announced again, 14 days before the first paid day |
| `POST .../purge` | "Delete customer", offboarded only: `{confirmSlug}`; website repo deleted now, data at the next purge run, no Restore after |
| `POST .../onboarding/retry` | re-run setup (failed → retry; active → fill in what was added since, e.g. VAT rates) |
| `POST .../dev-twin` | dev only (prod 404): create or refresh the customer's dev twin, test data in every Kom igång step; 202, progress in the tenant's `devTwin` ([docs/DEV-TWINS.md](docs/DEV-TWINS.md)) |
| `GET .../users` | every sign-in account (owners, staff, and system accounts such as the phone assistant with `system: true`, which have no sign-in and can't be changed here); `invited` = never signed in; `access` = the staff permissions as the owner sees them on Behörigheter (`null` when the customer isn't active) |
| `POST .../users` | `{role: owner_user, name, email}` invites an owner (also while suspended, then disabled); `{role: staff_user, name, email, phone, locationId, access?: {add, remove, version}}` invites staff through manage-user, the admin's own rules; audited `user_invited` (owners `owner_invited`). A new owner, by invite or by role, is e-mailed to the contact owner and a changed owner address to the old one, in Swedish (`told` in the audit; nothing for the first owner) |
| `PATCH .../users/{userId}` | any of `name`, `email`, `phone`, `role`, `locationId` (staff), `access` (staff's own permissions, with the `version` from the list): manage-user and tenant-account do the change as an owner would (application `shared/console_invoke.py`); a new email is verified at once (sign-in and Glömt lösenord move, no code, sessions stay) and an invited user gets the invite again there (`inviteResent`); the contact owner (`ownerEmail`) follows; audited `user_role_changed` and `user_updated`, each as soon as its change is made |
| `POST .../users/{userId}/disable`, `.../enable` | disable signs the account out everywhere, and the contact owner moves to the oldest other active owner; `getsInvoices` = the billing email is still this person's (also on remove); audited `user_disabled`, `user_enabled` |
| `DELETE .../users/{userId}` | signed out, sign-in, profile and pictures deleted (manage-user), staff permissions cleared, the contact owner moves to the oldest other active owner; audited `user_removed` |
| `POST .../users/{userId}/resend-invite` | a new temporary password, only before the first sign-in (`409 already_signed_in_user`: Glömt lösenord instead); audited `user_invite_resent` |
| `POST .../users/{userId}/reset-two-step` | two-step login off for someone who lost the phone: every session ends and the next sign-in needs only the password; the person and the contact owner are told by email; `409 two_step_off` when it is not on, `409 account_disabled`; audited `user_two_step_reset`. The list says who has it on (`twoStep`) |
| | Rules: the restaurant always keeps one active owner (`409 last_owner` on disable, remove or making the last owner staff); staff changes need an active customer (`409 customer_not_active`); `409 system_account` for the phone assistant's account |
| `GET/POST .../locations`, `PATCH/DELETE .../locations/{locationId}` | location CRUD; create is blocked at the plan limit (`409 plan_limit_reached`) |
| `GET /platform/printers`, `GET .../printers` | printer status per customer (list badge) and per location (Locations tab): printers by kind, connected (polled in the last 2 min), last seen, "Inga skrivare än" chosen; Print table, read only |
| `GET /platform/notices`, `POST /platform/notices/seen` | Notifications (the bell): a restaurant finished Kom igång in Booqy Admin (every step done or skipped at every location; application `functions/tenant-setup`, `docs/SETUP-CHECKLIST.md`), newest first, with the unseen count for the badge; seen marks every notice seen for all operators. `GET /platform/tenants` carries `setup: {finished, total, complete, completedAt}` per customer, the detail `setupState` and `setupCompletedAt` |
| `POST .../locations/{locationId}/printers`, `PATCH/DELETE .../printers/{deviceId}`, `POST .../printers/{deviceId}/test` | add a printer (the connection details are returned once), rename or change its kind, remove, test print; each audited (`printer_added`, `printer_changed`, `printer_removed`, `printer_test_print`); the application's stations follow (`syncRouting`) |
| `POST .../domains`, `DELETE .../domains/{domain}` | customer's own domain (starts the attach/detach workflows) |
| `GET /platform/domains/search?q=` | availability + first-year/renewal price (Route 53 Domains, .se/.com/.eu/.net) |
| `POST .../domains/documents` | presigned POST for the registreringsbevis (PDF, required to buy a .se) |
| `POST .../domains/registrations` | buy a domain in the restaurant's AB's name: `{domain, contact, documentKey (.se), acceptedPrice}` - starts domain-provision |
| `GET /platform/domains/dns-scan?domain=` | the records a domain uses today (public DNS), for review before connecting |
| `POST .../domains/connections` | connect a domain the restaurant has: Route 53 zone with the reviewed records, then they switch name servers - starts domain-provision |
| `GET .../zones/{domain}/document` | 5-minute download link to the registreringsbevis (for the AWS Support case) |
| `GET/POST .../zones/{domain}/transfer` | move a connected, live domain's registration into Route 53: check (transferability + price) / start `{authCode, contact, documentKey (.se), acceptedPrice}` - name servers kept |
| `GET /platform/domains/tlds` | every TLD Route 53 Domains sells or takes in, with buy / transfer / renewal prices (a TLD missing, like .nu, can only stay at its registrar) |
| `GET /platform/domains/transfer-check?domain=` | before moving a domain to Booqy: TLD supported, transferable (lock, 60 days), price, DNSSEC on; `errorCode`, `who` and Swedish `lastErrorSv` when something blocks it |
| `POST .../domains/transfers` | move a domain to Booqy: `{domain, authCode, records, contact, documentKey (.se), acceptedPrice}`; the reviewed records go into a new zone first, then TransferDomain names our name servers; the owner approves by e-mail (reminders 24 h, 72 h, 6 days) - starts domain-provision (`transfer_in`) |
| `POST .../domains/records` | keep the registrar and its DNS: `{domain}`; the restaurant adds www (and dev) CNAMEs and forwards the apex to www (steps e-mailed in Swedish) - starts domain-provision (`records`) |
| `POST .../zones/{domain}/check`, `.../retry`, `.../notify` | run the current check now / start the order's workflow again (finished steps are found done; a failed dev side alone retries only dev) / e-mail the restaurant its steps again |
| `DELETE .../zones/{domain}` | remove the own domain: 301s and the primary domain go first, dev.<domain> leaves the dev site, the site records leave our zone, the hosts are detached; a registered domain stays the restaurant's |
| `POST .../zones/{domain}/auth-code` | the transfer-out code of a domain registered here: shown once, or `{send: true}` e-mailed to the restaurant; never logged |
| `POST .../zones/{domain}/simulate` | dev console only, a test customer's simulated order: `{event: approve \| reject \| expire \| records_added \| ns_switched}` |
| `GET /platform/me/backdrops`, `POST .../upload`, `POST .../{id}/complete`, `PUT .../selected`, `DELETE .../{id}` | the signed-in operator's background image library (max 20): list `{items: [{id, url, thumbUrl, uploadedAt, width, height}], selectedId, max}` (one-hour presigned links, newest first) / presigned POST `{id, url, fields}` for `{contentType: image/jpeg\|png\|webp, size <= 10 MB, width, height}` (409 `limit_reached`) / check the upload and write a 400 px WebP thumbnail / choose one (`{id\|null}`) / delete (204). Objects under `console/<sub>/backdrops/` in the user-backdrops bucket, items `OPERATOR#<sub>` in the user-backdrops table; all deleted with the operator |
| `GET/DELETE /platform/me/avatar`, `POST .../upload`, `POST .../complete` | the signed-in operator's profile picture: `{url\|null}` (one-hour presigned GET) / presigned POST `{url, fields}` to `console/<sub>/avatar.upload` for `{contentType: image/jpeg\|png\|webp, size <= 5 MB}` / decode, centre square, 256x256 WebP at `console/<sub>/avatar.webp`, staging deleted, `{url}` (400 `upload_missing`, `not_an_image`) / delete (204). Each operator changes only their own; `GET /platform/operators` gives every operator's `avatarUrl` (HeadObject per operator, no pointer row); deleted with the operator |
| `GET /platform/operators`, `PATCH /platform/operators/{username}` | operators with `role` (`owner` = in `platform_owner`, else `operator`) and `canChangeEmail` (the caller's token has `platform_owner`), and `audit`: the newest 50 entries of Booqy's own log (operators, customers offboarded or deleted). PATCH `{name?, email?, enabled?}`: `email` only for an owner, any operator's including their own (403 `owner_only`), set with `email_verified=true` in the same call so sign-in and password reset move to the new address at once (409 `user_exists` with `fields.email`); logged as `{"audit": "operator_email_changed"}`. Only an owner disables, enables or deletes an owner (403 `owner_only`) |

The domain-provision workflow also invokes this Lambda directly
(`{"workflowTask": ...}`, no `routeKey`) for its waiting and DNS steps -
see `api/src/app/own_domains.py` and `zones.py`. In prod EventBridge
Scheduler runs `{"domainTask": "health"}` daily: expiry, auto-renew,
failed Route 53 Domains operations and unconfirmed registrant e-mails as
`Booqy/Domains` metrics (alarms in the infrastructure repo). EventBridge Scheduler invokes it daily with
`{"financeTask": "dunning"}`: unpaid invoices get a reminder by email at
`BILLING_REMINDER_STEPS` days after the due date (3, 7 and 14) and a final
notice at `BILLING_FINAL_NOTICE_DAYS` (30). A reminder fee comes with the
first step, the statutory late fee (less the reminder fee) after
`BILLING_LATE_FEE_AFTER_DAYS` (7) and interest for the days late once paid,
all on separate fee invoices. Nothing is suspended automatically
(`BILLING_SUSPEND_AFTER_DAYS` 0; above 0, customers past due that long are
suspended, and resumed when they pay). It also runs daily with
`{"financeTask": "invoice"}`: on the 1st one Stripe invoice per customer for
the month that starts, in advance; on an agreement's first day the rest of
that month at once. Both the first month and an end date inside a month are
pro rata by the days of the month; other days only catch up. A customer
whose setup has not succeeded waits (`notSetUp`) and is invoiced from the
day it does. SMS are
included, never invoiced. The operators are emailed
only when a person must act: something failed, needs attention or was
suspended, an invoice was not created or not sent, and in prod each
reminder step and the list of overdue invoices (when one is new or could
not be checked with Stripe, else weekly). Routine work is in the log line
and the audit log. The daily run also
handles the Free plan: 14 days before a free period ends the owner gets
an email (an email that goes out
later moves the last free day, so nobody pays without 14 days notice), and
the day after its last free day the customer moves to the plan chosen for
afterwards, at their own price if one is kept, and an agreement that did
not start is tried again daily - `api/src/app/billing.py`.
| `POST .../stripe/account-link`, `POST .../stripe/sync` | Stripe onboarding link / pull the account status now |
| `GET .../billing` | the customer's agreement (status and phase, terms, start and end, monthly price, the free period, collection, last invoiced period, past due), a preview of the next invoice and the invoices with their period and fee |
| `POST .../billing/subscription` | start the agreement: `{collectionMethod: send_invoice \| charge_automatically, startDate?, terms: trial \| subscription, priceSek?}` (the rest of the first month is invoiced on `startDate`, then each month in advance on the 1st; priceSek = the customer's own monthly price ex VAT) |
| `PATCH .../billing/subscription` | `{action: cancel \| cancel_now \| keep \| convert \| use_card, offboardAtEnd?}`: cancel ends a try-out with the current period and a subscription after the notice period (offboarded automatically once the final invoice exists unless `offboardAtEnd: false`); cancel_now ends it today; keep undoes it; convert makes a try-out a subscription; use_card charges the card on file from the next invoice. While offboarding, offboarded or purged: cancel, keep and convert answer 409 `invalid_status` |
| `POST .../billing/invoice` | invoice this customer's months that have started and are not invoiced yet; `409 invalid_status` until its setup has succeeded |
| `POST .../billing/card-link` | Stripe Checkout (setup mode) link where the restaurant adds a card |
| `POST .../billing/invoices/{invoiceId}/remind` | Stripe re-sends the invoice email now (open invoices) |
| `GET /platform/finance/invoices?from&to&status` | the Payments view: every invoice of the period with days late, reminders, fees; status all, paid, open, overdue; an invoice closed by a credit note with nothing received is not paid |
| `POST /platform/finance/invoicing` | `{dryRun}`: the monthly run by hand; dryRun = the preview (customer, period, fee and amount) without creating anything |
| `GET /platform/finance/overview?from&to&includeInactive&tenantId&locationId` | the Finance page: KPIs (MRR, revenue, collected, outstanding, AWS cost, margin, customers, churn, ARPU, cost per booking/order, free customers, SMS parts sent and their cost), per-day series, per-customer rows, what needs attention, when the figures were computed. Active customers only unless `includeInactive=1` |
| `GET /platform/finance/tenants/{id}?from&to` | one customer's figures, day rows and invoices |
| `POST /platform/finance/rebuild` | `{from, to}`: recompute a range (invokes finance-rollup, max 92 days) |
| `POST /platform/finance/stripe-sync` | re-read every customer's invoices from Stripe into the ledger |
| `GET /platform/outbox[?after=<id>]`, `GET /platform/outbox/{messageId}` | dev mail outbox: what the platform would have emailed (and a copy of each SMS), newest first; `{"enabled": false}` when off (always in production) |
| `GET /platform/cost-report[?month=YYYY-MM]` | AWS costs: this environment's own AWS bill for a finished calendar month (Stockholm; default the previous one): `{environment, month, months, days, daysLoaded, state: ready\|preliminary\|waiting, usd: {costs, credits, vat, total}, rate: {usdSek, date}\|null, sek: {total, vat, net}\|null, services: [{name, usd}], popup}` (amounts are strings with 2 decimals) |
| `POST /platform/cost-report/seen` | `{month, state}`: this operator has seen the pop-up; `state` is the one the pop-up showed (not the one at the time of the POST), so seen while "waiting" pops up once more when downloadable |
| `GET /platform/cost-report/file?month&format=sie\|pdf\|csv[&totalSek]` | `{filename, contentType, base64, warning?}`; `totalSek` = the SEK total on the AWS invoice, replaces the estimate. 409 `report_not_ready`; SIE only: `nothing_to_book`, `no_rate` |
| `GET /platform/cost-report/drive` | `{state: not_configured\|disconnected\|connected, lastUpload: {month, at, url, state}\|null, error: {code, message}\|null}` |
| `POST /platform/cost-report/drive/connect`, `.../callback`, `.../disconnect`, `.../upload` | `{url}` of Google's consent page / `{code, state}` from the redirect to `/costs` / forget the token / `{month}`: Send now. The last three answer as the GET. 409 `drive_not_configured`, `drive_not_connected`, `drive_busy`, `report_not_ready`; 400 `drive_state_invalid`, `drive_permission_missing`; 502 `drive_access_lost`, `drive_client_invalid`, `drive_api_disabled`, `drive_storage_full`, `drive_unreachable`, `drive_failed`, `aws_invoice_pdf_failed`, `bill_check_failed`; 409 `bill_not_issued`, `bill_unverified` |

Errors: `{"error": "<code>", "message": "...", "fields": {"field": "message"}}`.

## Finance

**Finance** in the top bar: MRR, revenue (invoiced ex VAT), collected and
outstanding, AWS cost, gross margin, customers (new, churned), ARPU, cost
per booking and per order, SMS (included in the price: the parts sent
and the SNS cost behind them), free customers (0 kr MRR), charts (revenue vs cost, MRR trend, best and
weakest margin) and a sortable table per customer. Presets week, month,
quarter, year, last 30 days or a custom range; a customer filter (name,
org. number or slug); "Include inactive customers" adds suspended,
offboarded and purged ones. **Rebuild** recomputes a date range,
**Import from Stripe** re-reads the invoices. The figures
come from the `finance` table, written nightly by `finance-rollup`
(Cost Explorer + usage per customer, application repo) and by the
Stripe webhook; see the infrastructure repo's `docs/FINANCE.md`.

**Payments** (a tab on the Finance page) shows who has paid for a month:
one row per invoice with days late, reminders sent, fees and a Send
reminder button, and **Run invoicing**: a preview of every invoice the
monthly run would create now (period, fee, amount), then the run. The
customer page's **Plan** tab sets Starter, Growth or Free (until changed, or 3 or 6
months and then the plan and price after it) and the number of locations. The
**Billing** tab starts, cancels and converts the agreement, shows the free
period and the next invoice, invoices months not invoiced yet,
creates card links and lists the invoices.

## AWS costs

The monthly AWS cost report, for the bookkeeping in Visma
(`api/src/app/cost_report.py`). Each console shows its own account's costs,
from the `PLATFORM / COST#<day>` rows `finance-rollup` writes. A month is
**waiting** until every day has a row, **preliminary** while the 1st (AWS
books the tax there) or the last day was pulled before the 4th of the next
month, then **ready**. Files: SIE 4 for Visma (one voucher dated the last day
of the month: 6540 / 2641 / 2440, or with no tax from AWS the reverse charge
6540 / 2440 and 2645 / 2614), a one-page PDF underlag and a CSV. SEK is an
estimate at the Riksbank rate unless the AWS invoice total is typed in. The
AWS invoice itself is the legal receipt: attach it in Visma.

### Google Drive

On the 10th of each month, and on no other day, the previous month's PDF goes
to `AWS/<YYYY>/<MM>/cost_report_AWS_<prod\|dev>.pdf` (`<MM>` = the month it
covers) with AWS's own PDF of each invoice (`api/src/app/drive.py`, task
`{"financeTask": "costReportUpload"}`, prod only; up to three earlier months
missed since Drive was connected follow). It is saved only when every invoice
is issued, its SEK is the amount AWS charges the card, and the invoices add up
to the organisation's cost in Cost Explorer. Otherwise nothing is saved and the
operators get an email: fix it and press **Send now**. No estimate ever reaches
Drive. A PDF built from invoices holds no Cost Explorer figures.

One-time setup:

1. In one Google Cloud project: enable the **Google Drive API**.
2. Consent screen: the only scope is `https://www.googleapis.com/auth/drive.file`
   (Booqy sees only the files it created). **Internal** for a Google Workspace
   account; if External, **publish** it, because refresh tokens of an app in
   "Testing" expire after 7 days.
3. Create **one** OAuth client, type *Web application*, with both consoles as
   authorised redirect URIs: `https://admin.booqy.se/costs` (prod) and
   `https://admin.dev.booqy.se/costs` (dev).
   Prod and dev must share the project and be connected with the same Google
   account, otherwise they can't see each other's folders and make two.
4. Put `{"client_id": "...", "client_secret": "..."}` into each environment's
   Drive secret in Secrets Manager (infrastructure repo, `docs/FINANCE.md`).
5. In each console: **AWS costs**, **Connect Google Drive**.

Disconnect forgets the token in that environment only; it is not revoked at
Google (that would cut off the other environment too). To remove Booqy
entirely, remove its access in the Google account.

### SEB (bank charges)

Booked charges on the company account come in by themselves through Enable
Banking (`api/src/app/banklink.py`), which only reads. One-time setup, by the
owner:

1. At [enablebanking.com](https://enablebanking.com/) register a **production**
   application with the redirect URL `https://admin.booqy.se/costs/bank`, then
   press **Activate by linking accounts** and link the company account at SEB
   (without a contract only linked accounts can be read).
2. Add `bank_app_id` (the application ID) and `bank_private_key` (the whole
   private key, PEM) to prod's Drive secret, next to the values already there.
3. In the console: **AWS costs**, **Connect SEB**, approve with BankID.

The consent lasts at most 180 days; the console warns 14 days before. Dev never
connects to a bank.

## Local development

```bash
# API
cd api
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
python -m pytest            # moto-backed: DynamoDB, Cognito, Step Functions, Secrets Manager, S3; Stripe is faked
python -m pytest -n 0 tests/test_users.py -k invite   # one test: no workers to start

# Web - against the dev API
cd web
cp .env.example .env.local  # fill in from `terraform output` (dev)
npm install
npm run dev                 # http://localhost:5173 (an allowed sign-in callback outside production)
npm test                    # vitest: the Finance page, the Billing tab and the date/number helpers
```

## What's new (rule)

Every user-visible change adds one entry to `web/src/whatsNew.ts`: the next
`n`, newest last, and only where the change is, two to four words, no verbs
(for example `Operators profile picture`, `Finance MRR`). The build embeds
the highest `n` and ships the list as `/whats-new.json` (no-cache); the "A
new version is available" notice lists what is newer than the running build
(at most five, then `+N more`). `web/src/whatsNew.test.ts` checks the file.

## Deploy

| Workflow (`.github/workflows/`) | Runs on | What |
|---|---|---|
| `dev.yml` | push or PR to `dev` | `reusable_deploy.yml` for dev |
| `prod.yml` | push or PR to `main` | `reusable_deploy.yml` for production |
| `reusable_deploy.yml` | called by the two above and by `redeploy.yml` | a PR: API tests, web tests and build, no AWS access. A push: the same, then the web app (S3, CloudFront), the API image (ECR) and its blue/green release, and the smoke test (`scripts/smoke-test.sh`) |
| `redeploy.yml` | by hand: environment, full commit SHA | rebuilds and deploys an older commit, web and API; the commit must be on the environment's branch |
| `rollback.yml` | by hand: environment, Lambda version (empty: the one live before) | points the API's `live` alias back without a rebuild; the web app is not touched |
| `desktop-installers.yml` | push to `dev` or `main` that changes `desktop/`, or by hand: environment | builds the desktop installers on macOS, Windows and Linux and publishes them to `/downloads/` on booqy.se (dev: dev.booqy.se) through `desktop-release-role` ([desktop/README.md](desktop/README.md)) |

The deploy assumes `[dev-]platform-admin-front-end-deploy-role` via GitHub
OIDC (no AWS keys), which can only update this repo's bucket, distribution,
ECR repo and Lambda.

One-time: the repo must be named **`booqy-console`** in the org the
infrastructure trusts, and it needs two GitHub **environments** named exactly
`dev` and `prod` - the deploy role only trusts the deploy job of the
environment with its own name, so PR runs and other branches can never
deploy, and dev can never touch production.

The values are in `.github/config/project.env` (none are secrets), one per
environment with the suffix `_DEV` or `_PROD`; a deploy stops before touching
AWS when a required one is empty. The infrastructure repo prints most of them
for its account:

```bash
terraform output -json booqy_console_deploy      # run once with the dev state, once with production
```

| Value | What it is |
|---|---|
| `AWS_REGION` | `eu-north-1` (one for both) |
| `OIDC_ROLE_ARN` | `[dev-]platform-admin-front-end-deploy-role` (`AWS_ROLE_ARN` in the output) |
| `CODEDEPLOY_APP`, `ALERT_TOPIC_ARN` | the blue/green release, and where its result is e-mailed |
| `WEB_BUCKET` | the operator app's S3 bucket |
| `CLOUDFRONT_DISTRIBUTION_ID` | its CloudFront distribution |
| `ECR_REPOSITORY` | `[dev-]platform-tenants` |
| `LAMBDA_FUNCTION_NAME` | `[dev-]platform-tenants` |
| `VITE_API_URL` | the HTTP API |
| `VITE_COGNITO_AUTHORITY` / `VITE_COGNITO_CLIENT_ID` / `VITE_COGNITO_DOMAIN` | operator pool sign-in |
| `VITE_PLATFORM_DOMAIN` | `var.platform_domain` (optional) |
| `SMOKE_HOST`, `SMOKE_SITES` | what the smoke test opens (optional) |

What the deploy role may do - and nothing else:

| For | Permissions | On |
|---|---|---|
| web app | `s3:ListBucket`, `s3:PutObject`, `s3:DeleteObject` | the operator app bucket only |
| cache refresh | `cloudfront:CreateInvalidation` | the operator app distribution only |
| API image | ECR login + push (`BatchCheckLayerAvailability`, `BatchGetImage`, layer upload, `PutImage`) | the `platform-tenants` repo only (keeps the last 30 images) |
| API release | `lambda:UpdateFunctionCode`, `PublishVersion`, `GetFunction`, `GetFunctionConfiguration`, `GetAlias`, `ListVersionsByFunction`, and `UpdateAlias` on `live` (rollback) | the `platform-tenants` function only - its config, env vars, IAM and routes stay in Terraform |
| blue/green | CodeDeploy create, read and stop deployments; `sns:Publish` of the result | its own deployment group; the alert topic |

Give the `prod` environment a required reviewer if production deploys should need
an approval.

## Notes

- **Suspend** is for unpaid invoices (nothing archived or deleted).
  **Offboard** ends the customer's use and archives the website repo;
  **Restore** undoes it until `purgeAt` (90 days in production). After
  that, or at once with **Delete customer**, the data and the website repo
  are deleted (catering documents stay under their 7-year legal lock), and
  the slug is free for a new customer.
- Deleting a location removes the location row and frees a plan slot; its
  menu/reservations/orders stay stored but unreachable.
- `custom:tenant_id` is immutable: an email that already has an account
  can't be added to another customer - use a different email.
