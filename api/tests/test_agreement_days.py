"""Which days and which price an agreement is invoiced for: a raised limit
keeps the agreed price, a closed customer and one whose setup failed are
never invoiced for days without access. Stripe is a fake, DynamoDB moto."""
from datetime import date, timedelta
from decimal import Decimal

import pytest

from conftest import NEW_TENANT, call
from test_billing import (_activate, _profile, _set_billing, _set_status, _start, finance, mails, stripe)  # noqa: F401 (fixtures)

PLAN = "PUT /platform/tenants/{tenantId}/plan"
D = date


def _put_plan(tenant, **body):
    status, out = call(PLAN, {"tenantId": tenant}, body=body)
    assert status == 200, out
    return out["tenant"]


def _invoiced(out):
    return [(i["periodStart"], i["periodEnd"], i["feeSek"]) for i in out["invoices"]]


def _set(aws, tenant, **fields):
    names = {f"#k{i}": k for i, k in enumerate(fields)}
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET " + ", ".join(f"{n} = :v{i}" for i, n in enumerate(names)),
                           ExpressionAttributeNames=names,
                           ExpressionAttributeValues={f":v{i}": {"S": v} for i, v in enumerate(fields.values())})


# ------------------------------------------------- raising the limit keeps the price and Free
RAISE = {"overrides": {"maxLocations": 4}}


@pytest.mark.parametrize("own", [3500, 0, None])
def test_raising_the_limit_keeps_the_own_price(finance, stripe, aws, tenant, own):  # noqa: F811
    from app.billing import invoice_plan, next_period, period_of, _today
    _activate(aws, tenant)
    _put_plan(tenant, planId="growth", **({"priceSek": own} if own is not None else {}))
    _start(tenant)
    t = _put_plan(tenant, planId="growth", **RAISE)
    assert t["billing"].get("priceSek") == own and t["entitlements"]["maxLocations"] == 4
    nxt = invoice_plan(_profile(aws, tenant), *next_period(period_of(_today())[1]))
    assert nxt["feeSek"] == (1990 if own is None else own)


def test_an_own_price_the_list_price_caught_up_with_stays_agreed(finance, stripe, aws, tenant):  # noqa: F811
    """The own price equals the plan's today: raising the limit, or the end of Free, must not tie it to the plan's next price."""
    from app.billing import free_step
    from app.website import stockholm_today
    _activate(aws, tenant)
    _put_plan(tenant, planId="growth", priceSek=3500)
    _set_billing(aws, tenant, priceSek=1990)
    assert _put_plan(tenant, planId="growth", **RAISE)["billing"]["priceSek"] == 1990
    until = (stockholm_today() - timedelta(days=1)).isoformat()
    _put_plan(tenant, planId="free", free={"until": None, "thenPlanId": "growth"})
    _set_billing(aws, tenant, freeUntil=until, freeNoticeFor=until)
    assert free_step(_profile(aws, tenant), stockholm_today(), "dunning")["switched"]
    profile = _profile(aws, tenant)
    assert profile["planId"] == "growth" and profile["billing"]["priceSek"] == 1990


def test_on_free_an_emptied_price_goes_and_one_left_out_stays(finance, stripe, aws, tenant):  # noqa: F811
    _activate(aws, tenant)
    _put_plan(tenant, planId="growth", priceSek=3500)
    free = {"preset": "until_changed"}
    assert _put_plan(tenant, planId="free", free=free)["billing"]["priceSek"] == 3500
    assert _put_plan(tenant, planId="free", free=free)["billing"]["priceSek"] == 3500
    assert _put_plan(tenant, planId="free", free=None, **RAISE)["billing"]["freePreset"] == "until_changed"
    assert "priceSek" not in _put_plan(tenant, planId="free", free=free, priceSek=None)["billing"]


def test_a_price_that_is_sent_or_another_plan_still_decides(finance, stripe, aws, tenant):  # noqa: F811
    _activate(aws, tenant)
    _put_plan(tenant, planId="growth", priceSek=3500)
    assert _put_plan(tenant, planId="growth", priceSek=2500, **RAISE)["billing"]["priceSek"] == 2500
    assert "priceSek" not in _put_plan(tenant, planId="growth", priceSek=1990)["billing"]      # the plan's own
    _put_plan(tenant, planId="growth", priceSek=3500)
    assert "priceSek" not in _put_plan(tenant, planId="growth", priceSek=None)["billing"]      # emptied on the Plan tab
    _put_plan(tenant, planId="growth", priceSek=3500)
    assert "priceSek" not in _put_plan(tenant, planId="starter")["billing"]                    # another plan


@pytest.mark.parametrize("own", [None, 1490])
@pytest.mark.parametrize("free", [{"preset": "until_changed"}, {"preset": "3m", "thenPlanId": "growth"},
                                  {"preset": "6m", "thenPlanId": "starter"}, {"until": None, "thenPlanId": "growth"},
                                  {"until": "+40", "thenPlanId": "growth"}])
def test_raising_the_limit_keeps_the_free_period(finance, stripe, aws, tenant, free, own):  # noqa: F811
    from app.website import stockholm_today
    _activate(aws, tenant)
    if free.get("until"):
        free = {**free, "until": (stockholm_today() + timedelta(days=40)).isoformat()}
    price = own or (1990 if free.get("thenPlanId") == "growth" else 990) if free.get("preset") in ("3m", "6m") else own
    _put_plan(tenant, planId="free", free=free, **({"priceSek": price} if price else {}))
    keys = ("freeUntil", "freeThenPlanId", "freePreset", "freeSince", "priceSek")
    before = {k: _profile(aws, tenant)["billing"].get(k) for k in keys}
    _put_plan(tenant, planId="free", **RAISE)
    assert {k: _profile(aws, tenant)["billing"].get(k) for k in keys} == before


def test_an_announced_end_of_free_stays_when_the_limit_is_raised(finance, stripe, aws, tenant):  # noqa: F811
    """Less than 14 days left: the saved end is not checked again, and the owner is not told twice."""
    from app.website import stockholm_today
    _activate(aws, tenant)
    until = (stockholm_today() + timedelta(days=5)).isoformat()
    _put_plan(tenant, planId="free", free={"preset": "3m", "thenPlanId": "growth"}, priceSek=1490)
    _set_billing(aws, tenant, freeUntil=until, freeNoticeFor=until)
    b = _put_plan(tenant, planId="free", **RAISE)["billing"]
    assert (b["freeUntil"], b["freeNoticeFor"], b["freePreset"], b["priceSek"]) == (until, until, "3m", 1490)


def test_onto_free_without_a_period_is_still_three_months(finance, stripe, aws, tenant):  # noqa: F811
    from app.tenants import default_free_until
    _activate(aws, tenant)
    b = _put_plan(tenant, planId="free")["billing"]
    assert b["freeUntil"] == default_free_until().isoformat() and b["freeThenPlanId"] == "starter"


# ------------------------------------------------- closed months are never invoiced
@pytest.mark.parametrize("agreement", [False, True])
def test_a_restored_customer_is_told_again_and_pays_no_closed_month(finance, stripe, aws, tenant, mails, agreement):  # noqa: F811
    from app.billing import free_step, run_invoicing
    from app.website import stockholm_today
    _activate(aws, tenant)
    today = stockholm_today()
    if agreement:                                                    # one that ran through Free ended with the offboarding
        _start(tenant)
    ended = today - timedelta(days=50)
    _put_plan(tenant, planId="free", free={"preset": "3m", "thenPlanId": "starter"}, priceSek=990)
    _set_billing(aws, tenant, freeUntil=ended.isoformat(), freeNoticeFor=ended.isoformat(), freeNoticeAt="2026-01-17T06:00:00Z")
    assert call("POST /platform/tenants/{tenantId}/offboard", {"tenantId": tenant}, body={"confirmSlug": "pizzeria-roma"})[0] == 202
    _set_status(aws, tenant, "offboarded")
    run_invoicing("invoicing", today=today + timedelta(days=1))      # settles the ended agreement
    assert call("POST /platform/tenants/{tenantId}/restore", {"tenantId": tenant})[0] == 202
    back = today + timedelta(days=60)
    out = free_step(_profile(aws, tenant), back, "dunning")
    assert out["notice"] and out["switched"] is None and len(mails) == 1
    assert run_invoicing("invoicing", today=back)["invoices"] == []
    profile = _profile(aws, tenant)
    assert profile["planId"] == "free" and profile["billing"]["freeUntil"] == (back + timedelta(days=13)).isoformat()
    # the first paid day is 14 days after the notice, and the invoice starts there
    first = back + timedelta(days=14)
    assert free_step(profile, first, "dunning")["switched"]
    assert [i["periodStart"] for i in run_invoicing("invoicing", today=first)["invoices"]] == [first.isoformat()]


def test_an_agreement_waiting_since_before_the_closing_never_starts_by_itself(finance, stripe, aws, tenant):  # noqa: F811
    from app.billing import free_step, run_invoicing
    _activate(aws, tenant)
    _set_billing(aws, tenant, freeSwitchAgreementPending="2026-02-01")
    _set_status(aws, tenant, "offboarded")
    assert free_step(_profile(aws, tenant), D(2026, 3, 1), "dunning") == {"notice": None, "switched": None, "failed": None, "attention": []}
    assert call("POST /platform/tenants/{tenantId}/restore", {"tenantId": tenant})[0] == 202
    assert free_step(_profile(aws, tenant), D(2026, 3, 20), "dunning")["switched"] is None
    assert run_invoicing("invoicing", today=D(2026, 3, 20))["invoices"] == []


# ------------------------------------------------- a customer whose setup failed
def _failed(aws, tenant, *, made="2026-11-10T09:00:00Z", starts="2026-11-10", status="provisioning_failed", **billing):
    """An agreement made on 10 Nov (Stockholm) with the customer; setup failed."""
    _start(tenant, startDate=starts)
    _set_billing(aws, tenant, startedAt=made, **billing)
    _set(aws, tenant, status=status, lastError="Error: setup")


def test_nothing_is_invoiced_until_setup_succeeds_and_then_from_that_day(finance, stripe, aws, tenant, ops_mail):  # noqa: F811
    from app.billing import run_invoicing
    _failed(aws, tenant)
    for status in ("provisioning_failed", "provisioning"):
        _set(aws, tenant, status=status)
        for day in (D(2026, 11, 10), D(2026, 12, 5)):
            for dry in (True, False):
                out = run_invoicing("invoicing", today=day, dry_run=dry)
                assert out["invoices"] == [] and out["errors"] == [] and out["notSetUp"] == [{"tenantId": tenant, "name": "Pizzeria Roma"}]
        status_, body = call("POST /platform/tenants/{tenantId}/billing/invoice", {"tenantId": tenant})
        assert status_ == 409 and body["currentStatus"] == status
    assert stripe["oneoff"] == [] and ops_mail == []
    # 23:30 UTC on 15 Dec is 16 Dec in Stockholm: 16 of December's 31 days
    _set(aws, tenant, status="active", activatedAt="2026-12-15T23:30:00.000Z")
    want = [("2026-12-16", "2026-12-31", Decimal("510.97"))]
    assert _invoiced(run_invoicing("invoicing", dry_run=True, today=D(2026, 12, 16))) == want
    assert _profile(aws, tenant)["billing"]["startsAt"] == "2026-11-10"          # a preview writes nothing
    out = run_invoicing("invoicing", today=D(2026, 12, 16))
    assert _invoiced(out) == want and out["notSetUp"] == []
    b = _profile(aws, tenant)["billing"]
    assert b["startsAt"] == "2026-12-16" and b["termsSince"] == "2026-12-16T00:00:00Z" and b["paidThrough"] == "2026-12-31"
    assert run_invoicing("invoicing", today=D(2026, 12, 17))["invoices"] == []
    assert _invoiced(run_invoicing("invoicing", today=D(2027, 1, 1))) == [("2027-01-01", "2027-01-31", Decimal("990.00"))]


@pytest.fixture
def ops_mail(monkeypatch):
    from app import billing
    sent = []
    monkeypatch.setattr(billing, "_ops_publish", lambda subject, message: sent.append(subject) or True)
    return sent


@pytest.mark.parametrize("starts,made,opened,want", [
    # set up the same day, or before a scheduled start: as agreed
    ("2026-11-10", "2026-11-10T09:00:00Z", "2026-11-10T09:05:00Z", [("2026-11-10", "2026-11-30")]),
    ("2026-11-20", "2026-11-10T09:00:00Z", "2026-11-15T09:00:00Z", [("2026-11-20", "2026-11-30")]),
    # a scheduled start that passed while setup was stuck
    ("2026-11-20", "2026-11-10T09:00:00Z", "2026-11-25T09:00:00Z", [("2026-11-25", "2026-11-30")]),
    # a start before the day it was made is the operator's choice: only the stuck days go
    ("2026-10-20", "2026-11-10T09:00:00Z", "2026-11-10T09:05:00Z", [("2026-10-20", "2026-10-31"), ("2026-11-01", "2026-11-30")]),
    ("2026-10-20", "2026-11-10T09:00:00Z", "2026-11-25T09:00:00Z",
     [("2026-10-20", "2026-10-31"), ("2026-11-01", "2026-11-09"), ("2026-11-25", "2026-11-30")]),
    # made after setup succeeded: untouched, also when backdated
    ("2026-11-01", "2026-11-28T09:00:00Z", "2026-11-25T09:00:00Z", [("2026-11-01", "2026-11-30")]),
])
def test_only_the_days_setup_was_stuck_are_left_out(finance, stripe, aws, tenant, starts, made, opened, want):  # noqa: F811
    from app.billing import run_invoicing
    _failed(aws, tenant, starts=starts, made=made)
    _set(aws, tenant, status="active", activatedAt=opened)
    out = run_invoicing("invoicing", today=D(2026, 11, 28))
    assert [(a, b) for a, b, _ in _invoiced(out)] == want
    days = {10: 31, 11: 30}
    assert [i["feeSek"] for i in out["invoices"]] == [
        (Decimal(990) * (int(b[8:]) - int(a[8:]) + 1) / days[int(a[5:7])]).quantize(Decimal("0.01")) for a, b in want]
    assert run_invoicing("invoicing", today=D(2026, 11, 28))["invoices"] == []


def test_a_lagging_list_never_moves_an_agreement_made_since(finance, stripe, aws, tenant, monkeypatch):  # noqa: F811
    """The run lists customers from an index; the agreement itself decides."""
    from app import billing
    _failed(aws, tenant)
    _set(aws, tenant, status="active", activatedAt="2026-11-20T09:00:00Z")
    stale = _profile(aws, tenant)
    _set_billing(aws, tenant, startsAt="2026-12-01", startedAt="2026-11-25T09:00:00Z")
    monkeypatch.setattr(billing, "_all_profiles", lambda: [stale])
    assert billing.run_invoicing("invoicing", today=D(2026, 11, 28))["invoices"] == []
    assert _profile(aws, tenant)["billing"]["startsAt"] == "2026-12-01"


def test_a_month_already_invoiced_is_not_moved(finance, stripe, aws, tenant):  # noqa: F811
    from app.billing import run_invoicing, setup_gap_fields
    _failed(aws, tenant, paidThrough="2026-11-30")
    _set(aws, tenant, status="active", activatedAt="2026-11-20T09:00:00Z")
    assert setup_gap_fields(_profile(aws, tenant)) == {}
    # stuck past the invoiced month: the next one starts the day setup succeeded
    _set(aws, tenant, activatedAt="2026-12-10T09:00:00Z")
    assert [i["periodStart"] for i in run_invoicing("invoicing", today=D(2026, 12, 10))["invoices"]] == ["2026-12-10"]


def test_an_agreement_that_ended_before_setup_succeeded_is_only_ended(finance, stripe, aws, tenant):  # noqa: F811
    from app.billing import run_invoicing
    _failed(aws, tenant, endsAt="2026-11-30", offboardAtEnd=True)
    _set(aws, tenant, status="active", activatedAt="2026-12-10T09:00:00Z")
    assert run_invoicing("invoicing", today=D(2026, 12, 10))["invoices"] == []
    b = _profile(aws, tenant)["billing"]
    assert b["status"] == "ended" and b["endsAt"] == "2026-11-30" and b["offboardAtEnd"] is True


def test_a_failed_setup_that_is_offboarded_owes_nothing(finance, stripe, aws, tenant):  # noqa: F811
    from app.billing import _today, run_invoicing
    today = _today()
    _failed(aws, tenant, starts=(today - timedelta(days=70)).isoformat(), made=f"{today - timedelta(days=70)}T09:00:00Z")
    assert call("POST /platform/tenants/{tenantId}/offboard", {"tenantId": tenant}, body={"confirmSlug": "pizzeria-roma"})[0] == 202
    b = _profile(aws, tenant)["billing"]
    assert b["status"] == "ended" and b["endsAt"] == today.isoformat() and "startsAt" not in b
    for status in ("offboarding", "offboarded"):
        _set(aws, tenant, status=status)
        assert run_invoicing("invoicing", today=today + timedelta(days=40))["invoices"] == []
    assert stripe["oneoff"] == []
    assert call("GET /platform/tenants/{tenantId}/billing", {"tenantId": tenant})[1]["billing"]["status"] == "ended"


@pytest.mark.parametrize("status", ["offboarding", "offboarded"])
def test_one_offboarded_before_its_agreement_was_closed_owes_nothing(finance, stripe, aws, tenant, status):  # noqa: F811
    from app.billing import run_invoicing
    _failed(aws, tenant, endsAt="2026-11-20", status=status)
    assert run_invoicing("invoicing", today=D(2026, 12, 1))["invoices"] == []
    assert _profile(aws, tenant)["billing"]["status"] == "ended"


def test_a_customer_that_was_set_up_still_pays_to_its_last_day(finance, stripe, aws, tenant):  # noqa: F811
    from app.billing import run_invoicing
    _failed(aws, tenant, endsAt="2026-11-20", status="offboarded")
    _set(aws, tenant, activatedAt="2026-11-10T09:05:00Z")
    assert [(a, b) for a, b, _ in _invoiced(run_invoicing("invoicing", today=D(2026, 12, 1)))] == [("2026-11-10", "2026-11-20")]


def test_the_billing_tab_promises_no_invoice_while_setup_is_stuck(finance, stripe, aws, tenant):  # noqa: F811
    _failed(aws, tenant)
    b = call("GET /platform/tenants/{tenantId}/billing", {"tenantId": tenant})[1]["billing"]
    assert b["status"] == "active" and b["pendingPeriods"] == 0 and b["nextInvoice"] is None
    _set(aws, tenant, status="active", activatedAt="2026-12-10T09:00:00Z")
    b = call("GET /platform/tenants/{tenantId}/billing", {"tenantId": tenant})[1]["billing"]
    assert b["startsAt"] == "2026-12-10" and b["nextInvoice"]["periodStart"] == "2026-12-10"


@pytest.mark.parametrize("status", ["provisioning", "provisioning_failed"])
def test_nobody_is_told_or_moved_off_free_before_setup_succeeded(finance, stripe, aws, tenant, mails, status):  # noqa: F811
    from app.billing import free_step
    from app.website import stockholm_today
    _activate(aws, tenant)
    today = stockholm_today()
    _put_plan(tenant, planId="free", free={"until": (today + timedelta(days=20)).isoformat()})
    _set(aws, tenant, status=status)
    for day in (today + timedelta(days=10), today + timedelta(days=60)):
        assert free_step(_profile(aws, tenant), day, "dunning")["notice"] is None
    assert mails == [] and _profile(aws, tenant)["planId"] == "free"


def test_create_then_fail_then_fix_the_next_day(finance, stripe, aws, monkeypatch):  # noqa: F811
    """The real path: the form starts the agreement while setup runs."""
    from app.billing import _today, run_invoicing
    status, body = call("POST /platform/tenants", body={**NEW_TENANT, "billing": {"terms": "subscription", "startInvoicing": True}})
    assert status == 202, body
    tenant, today = body["tenantId"], _today()
    _set(aws, tenant, status="provisioning_failed", lastError="Error: setup")
    assert run_invoicing("invoicing", today=today)["invoices"] == []
    fixed = today + timedelta(days=1)
    _set(aws, tenant, status="active", activatedAt=f"{fixed}T09:00:00Z")
    assert [i["periodStart"] for i in run_invoicing("invoicing", today=fixed)["invoices"]] == [fixed.isoformat()]
