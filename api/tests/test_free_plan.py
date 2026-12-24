"""The Free plan: no monthly charge, Growth's features, a default three
months from the start (or no end date), a notice to the owner and the
operators 14 days before the first paid day, then the plan chosen for
afterwards. Stripe is a fake; DynamoDB and Cognito are moto."""
from datetime import date, timedelta
from decimal import Decimal

import pytest

from conftest import NEW_TENANT, REGION, call
from test_billing import _activate, _profile, _set_billing, finance, stripe  # noqa: F401 (fixtures)


@pytest.fixture
def mails(monkeypatch):
    from app import mail
    sent = []
    monkeypatch.setattr(mail, "_send_one", lambda to, subject, body, template: sent.append((to, subject, body)))
    return sent


def _today():
    from app.website import stockholm_today
    return stockholm_today()


def _add_months(day, months):
    from app.tenants import add_months
    return add_months(day, months)


def _sms_limits(aws, starter=600, growth=2500):
    """The catalogue's SMS allowances (the PLAN rows of tfvars)."""
    for plan, value in (("starter", starter), ("growth", growth)):
        aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"PLAN#{plan}"}, "SK": {"S": "PLAN"}},
                               UpdateExpression="SET limits = :l",
                               ExpressionAttributeValues={":l": {"M": {"smsPerMonth": {"N": str(value)}}}})


def _free(aws, tenant, until, then="starter", told=False, **body):
    """On Free with `until` as its last free day (set directly: the API wants
    at least 14 days ahead), told = the owner has had the notice for it."""
    status, out = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant},
                       body={"planId": "free", "free": {"until": (_today() + timedelta(days=30)).isoformat(),
                                                        "thenPlanId": then}, **body})
    assert status == 200, out
    _set_billing(aws, tenant, freeUntil=until.isoformat(), **({"freeNoticeFor": until.isoformat()} if told else {}))


def test_plans_list_free_with_growths_features_and_no_price(aws):
    _sms_limits(aws)
    status, body = call("GET /platform/plans")
    assert status == 200
    by_id = {p["planId"]: p for p in body["plans"]}
    assert set(by_id) == {"starter", "growth", "free"} and list(by_id)[-1] == "free"
    free, growth = by_id["free"], by_id["growth"]
    assert free["name"] == "Free" and free["priceSek"] == 0 and free["free"] is True and growth["free"] is False
    assert free["features"] == growth["features"] and free["maxLocations"] == growth["maxLocations"]
    # Pro's limits, except the SMS allowance: Free gets 300 a month (owner 2026-12-17).
    assert growth["limits"] == {"smsPerMonth": 2500} and free["limits"] == {"smsPerMonth": 300}
    assert body["freeDefaultUntil"] == (_add_months(_today(), 3) - timedelta(days=1)).isoformat()


def test_setting_free_defaults_to_three_months_then_starter(finance, stripe, aws, tenant):
    _activate(aws, tenant)
    status, body = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "free"})
    assert status == 200, body
    t = body["tenant"]
    growth = _profile(aws, tenant)
    assert t["planId"] == "free" and t["entitlements"]["maxLocations"] == 3
    assert t["entitlements"]["features"]["catering"] is True                      # Growth's features
    until = (_add_months(_today(), 3) - timedelta(days=1)).isoformat()
    assert growth["billing"]["freeUntil"] == until and growth["billing"]["freeThenPlanId"] == "starter"
    status, body = call("GET /platform/tenants/{tenantId}/billing", {"tenantId": tenant})
    free = body["billing"]["free"]
    assert free["until"] == until and free["thenPlanId"] == "starter" and free["thenPlanName"] == "Starter"
    assert free["switchOn"] == (date.fromisoformat(until) + timedelta(days=1)).isoformat()
    assert body["billing"]["monthlySek"] == 0 and body["billing"]["plan"]["free"] is True
    status, body = call("GET /platform/tenants")
    assert next(r for r in body["tenants"] if r["tenantId"] == tenant)["freeUntil"] == until


def test_free_entitlements_equal_growth(aws, tenant):
    _sms_limits(aws)
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "growth"})
    growth = _profile(aws, tenant)["entitlements"]
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "free", "free": {"until": None}})
    free = _profile(aws, tenant)["entitlements"]
    assert {k: free[k] for k in ("maxLocations", "features")} == {k: growth[k] for k in ("maxLocations", "features")}
    assert growth["limits"] == {"smsPerMonth": 2500} and free["limits"] == {"smsPerMonth": 300}


def test_no_end_date_stays_free(finance, stripe, aws, tenant, mails):
    from app.billing import free_step
    _activate(aws, tenant)
    status, body = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant},
                        body={"planId": "free", "free": {"until": None, "thenPlanId": "growth"}})
    assert status == 200, body
    profile = _profile(aws, tenant)
    assert "freeUntil" not in profile["billing"] and profile["billing"]["freeThenPlanId"] == "growth"
    out = free_step(profile, _today() + timedelta(days=3650), "dunning")
    assert out == {"notice": None, "switched": None, "failed": None, "attention": []} and mails == []
    assert _profile(aws, tenant)["planId"] == "free"
    status, body = call("GET /platform/tenants")
    assert next(r for r in body["tenants"] if r["tenantId"] == tenant)["freeUntil"] is None


def test_free_validation(aws, tenant):
    path = {"tenantId": tenant}
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path,
                        body={"planId": "free", "free": {"until": "2020-01-01", "thenPlanId": "free"}})
    assert status == 400 and set(body["fields"]) == {"free.until", "free.thenPlanId"}
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "free", "free": {"until": "soon"}})
    assert status == 400 and "free.until" in body["fields"]


def test_create_customer_on_free(finance, stripe, aws):
    until = (_today() + timedelta(days=30)).isoformat()
    status, body = call("POST /platform/tenants", body={**NEW_TENANT, "planId": "free",
                                                        "free": {"until": until, "thenPlanId": "growth"},
                                                        "billing": {"terms": "subscription", "priceSek": 500}})
    assert status == 202, body
    profile = _profile(aws, body["tenantId"])
    assert profile["planId"] == "free" and profile["entitlements"]["maxLocations"] == 3
    assert profile["billing"]["freeUntil"] == until and profile["billing"]["freeThenPlanId"] == "growth"
    assert profile["billing"]["priceSek"] == 500                                  # the price after Free
    status, view = call("GET /platform/tenants/{tenantId}/billing", {"tenantId": body["tenantId"]})
    assert view["billing"]["monthlySek"] == 0 and view["billing"]["free"]["thenPriceSek"] == 500
    # left out: three months, then Starter
    status, body = call("POST /platform/tenants", body={**NEW_TENANT, "slug": "roma-2", "ownerEmail": "o2@roma.se",
                                                        "planId": "free"})
    assert status == 202
    b = _profile(aws, body["tenantId"])["billing"]
    assert b["freeUntil"] == (_add_months(_today(), 3) - timedelta(days=1)).isoformat() and b["freeThenPlanId"] == "starter"


def test_free_has_no_charge(finance, stripe, aws, tenant):
    from app.billing import run_invoicing
    _activate(aws, tenant)
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "free", "free": {"until": None}})
    status, body = call("POST /platform/tenants/{tenantId}/billing/subscription", {"tenantId": tenant},
                        body={"startDate": "2026-08-01", "priceSek": 700})
    assert status == 201, body
    assert body["billing"]["monthlySek"] == 0 and body["billing"]["priceSek"] is None
    out = run_invoicing("invoicing", dry_run=False, today=date(2026, 10, 25))
    # in advance: August, September and October, all at 0 kr
    assert out["invoices"] == [] and len(out["skipped"]) == 3
    assert stripe["items"] == [] and stripe["oneoff"] == [] and stripe["paid"] == []
    assert _profile(aws, tenant)["billing"]["paidThrough"] == "2026-10-31"


def test_the_period_free_ends_in_is_charged_pro_rata_from_the_first_paid_day(finance, stripe, aws, tenant):
    from app.billing import invoice_plan
    _activate(aws, tenant)
    call("POST /platform/tenants/{tenantId}/billing/subscription", {"tenantId": tenant}, body={"startDate": "2026-08-01"})
    _set_billing(aws, tenant, priceHistory=[{"from": "2026-08-01", "monthlySek": 0, "planName": "Free"},
                                            {"from": "2026-09-10", "monthlySek": 990, "planName": "Starter", "exact": True},
                                            {"from": "2026-09-15", "monthlySek": 1990, "planName": "Growth"}])
    plan = invoice_plan(_profile(aws, tenant), date(2026, 9, 1), date(2026, 9, 30))
    # 10 to 30 Sep at Starter's price; the later (not exact) change waits for the next month
    assert plan["feeSek"] == Decimal("693.00") and plan["billedDays"] == 21 and plan["activeDays"] == 30
    assert plan["feeText"] == "Booqy Starter, 10 sep till 30 sep 2026 (21 av 30 dagar)"
    after = invoice_plan(_profile(aws, tenant), date(2026, 10, 1), date(2026, 10, 31))
    assert after["feeSek"] == Decimal("1990.00") and after["feeText"].startswith("Booqy Growth,")


def test_notice_once_fourteen_days_before_the_first_paid_day(finance, stripe, aws, tenant, mails):
    from app.billing import free_step, sv_day
    from app.handler import handler
    _activate(aws, tenant)
    until = _today() + timedelta(days=13)                                         # first paid day in 14 days
    _free(aws, tenant, until)
    out = handler({"financeTask": "dunning"}, None)
    assert len(out["freeNotices"]) == 1 and out["freeSwitched"] == [] and out["failed"] == []
    assert len(mails) == 1
    to, subject, body = mails[0]
    assert to == "owner@roma.se" and subject.startswith("Er gratisperiod hos Booqy slutar ")
    assert "Booqy Starter, 990 kr per månad exklusive moms" in body and "SMS ingår" in body
    assert "kommer fakturan i förskott den 1:a varje månad" in body and "Lägg till ett kort" in body
    assert "\u2013" not in body + subject and "\u2014" not in body + subject
    assert _profile(aws, tenant)["billing"]["freeNoticeFor"] == until.isoformat()
    # the next days: no second email, no switch yet
    out = handler({"financeTask": "dunning"}, None)
    assert out["freeNotices"] == [] and len(mails) == 1 and _profile(aws, tenant)["planId"] == "free"
    # extended: a new end date gets its own notice when its time comes
    later = _today() + timedelta(days=40)
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant},
         body={"planId": "free", "free": {"until": later.isoformat(), "thenPlanId": "starter"}})
    assert "freeNoticeFor" not in _profile(aws, tenant)["billing"]
    out = handler({"financeTask": "dunning"}, None)
    assert out["freeNotices"] == [] and len(mails) == 1
    # ... and gets it 14 days before its own first paid day
    out = free_step(_profile(aws, tenant), later + timedelta(days=1 - 14), "dunning")
    assert out["notice"] and len(mails) == 2 and f"till och med {sv_day(later)}" in mails[1][2]
    assert _profile(aws, tenant)["billing"]["freeNoticeFor"] == later.isoformat()


def test_no_notice_before_the_window(finance, stripe, aws, tenant, mails):
    from app.billing import free_step
    _activate(aws, tenant)
    until = _today() + timedelta(days=20)
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "free", "free": {"until": until.isoformat()}})
    assert free_step(_profile(aws, tenant), _today(), "dunning")["notice"] is None and mails == []


def test_a_failed_notice_is_tried_again_the_next_day(finance, stripe, aws, tenant, monkeypatch):
    from app import mail
    from app.billing import free_step
    from app.core import ApiError
    _activate(aws, tenant)
    until = _today() + timedelta(days=5)
    _free(aws, tenant, until)

    def broken(*_a, **_k):
        raise ApiError(500, "ses", "SES said no")
    monkeypatch.setattr(mail, "_send_one", broken)
    out = free_step(_profile(aws, tenant), _today(), "dunning")
    assert out["notice"] is None and "SES said no" in out["failed"]
    b = _profile(aws, tenant)["billing"]
    assert "freeNoticeFor" not in b and b["freeUntil"] == until.isoformat()     # back as it was


def test_switch_to_the_chosen_plan_once(finance, stripe, aws, tenant, mails):
    from app.billing import free_step
    from app.handler import handler
    _activate(aws, tenant)
    _free(aws, tenant, _today() - timedelta(days=1), then="growth", told=True)
    stale = _profile(aws, tenant)
    out = handler({"financeTask": "dunning"}, None)
    assert len(out["freeSwitched"]) == 1 and out["failed"] == [], out
    assert "now Growth" in out["freeSwitched"][0] and "agreement started" in out["freeSwitched"][0]
    profile = _profile(aws, tenant)
    assert profile["planId"] == "growth" and profile["entitlements"]["maxLocations"] == 3
    assert not any(k.startswith("free") for k in profile["billing"])
    b = profile["billing"]
    assert b["status"] == "active" and b["startsAt"] == _today().isoformat()
    assert [(h["monthlySek"], h["planName"]) for h in b["priceHistory"]] == [(1990, "Growth")]
    # a re-run, even with the old profile in hand, never switches again
    assert free_step(stale, _today(), "dunning")["switched"] is None
    assert handler({"financeTask": "dunning"}, None)["freeSwitched"] == []
    assert _profile(aws, tenant)["planId"] == "growth"


def test_switch_to_starter_by_default_with_a_running_agreement(finance, stripe, aws, tenant):
    from app.billing import free_step
    _activate(aws, tenant)
    call("POST /platform/tenants/{tenantId}/billing/subscription", {"tenantId": tenant}, body={})
    _free(aws, tenant, _today() - timedelta(days=1), told=True)
    out = free_step(_profile(aws, tenant), _today(), "dunning")
    assert "now Starter" in out["switched"] and "agreement started" not in out["switched"]
    profile = _profile(aws, tenant)
    assert profile["planId"] == "starter" and profile["entitlements"]["maxLocations"] == 1
    last = profile["billing"]["priceHistory"][-1]
    assert last["monthlySek"] == 990 and last["exact"] is True and last["from"] == _today().isoformat()


def test_paid_customers_are_untouched_by_the_free_step(finance, stripe, aws, tenant, mails):
    from app.handler import handler
    _activate(aws, tenant)
    call("POST /platform/tenants/{tenantId}/billing/subscription", {"tenantId": tenant}, body={})
    before = _profile(aws, tenant)
    out = handler({"financeTask": "dunning"}, None)
    after = _profile(aws, tenant)
    assert out["freeNotices"] == [] and out["freeSwitched"] == [] and mails == []
    assert after["planId"] == "starter" and after["billing"]["priceHistory"] == before["billing"]["priceHistory"]
    assert not any(k.startswith("free") for k in after["billing"])


def test_free_counts_zero_mrr(finance, stripe, aws, tenant):
    from app.finance import _mrr
    _activate(aws, tenant)
    call("POST /platform/tenants/{tenantId}/billing/subscription", {"tenantId": tenant}, body={})
    assert _mrr(_profile(aws, tenant)) == Decimal("990.00")
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "free"})
    assert _mrr(_profile(aws, tenant)) == Decimal("0.00")


def test_a_new_end_date_is_at_least_fourteen_days_ahead(aws, tenant):
    path = {"tenantId": tenant}
    soon = (_today() + timedelta(days=13)).isoformat()
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "free", "free": {"until": soon}})
    assert status == 400 and "14 days" in body["fields"]["free.until"]
    ok = (_today() + timedelta(days=14)).isoformat()
    assert call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "free", "free": {"until": ok}})[0] == 200
    # the end date already set may stay (e.g. only the next plan changes)
    _set_billing(aws, tenant, freeUntil=soon)
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path,
                        body={"planId": "free", "free": {"until": soon, "thenPlanId": "growth"}})
    assert status == 200, body


def test_never_switched_without_the_notice_the_first_paid_day_moves(finance, stripe, aws, tenant, mails):
    from app.billing import free_step
    from app.handler import handler
    _activate(aws, tenant)
    _free(aws, tenant, _today() - timedelta(days=1))                              # the switch day, never told
    out = handler({"financeTask": "dunning"}, None)
    assert out["freeSwitched"] == [] and len(out["freeNotices"]) == 1 and "told late" in out["freeNotices"][0]
    moved = _today() + timedelta(days=13)
    profile = _profile(aws, tenant)
    assert profile["planId"] == "free" and profile["billing"]["freeUntil"] == moved.isoformat()
    assert profile["billing"]["freeNoticeFor"] == moved.isoformat() and len(mails) == 1
    assert f"till och med {moved.day} " in mails[0][2]
    assert free_step(profile, _today() + timedelta(days=13), "dunning")["switched"] is None
    out = free_step(profile, _today() + timedelta(days=14), "dunning")
    assert "now Starter" in out["switched"] and _profile(aws, tenant)["planId"] == "starter"


def test_the_switch_waits_while_the_notice_fails(finance, stripe, aws, tenant, monkeypatch):
    from app import mail
    from app.billing import free_step
    from app.core import ApiError
    _activate(aws, tenant)
    until = _today() - timedelta(days=3)
    _free(aws, tenant, until)

    def broken(*_a, **_k):
        raise ApiError(500, "ses", "SES said no")
    monkeypatch.setattr(mail, "_send_one", broken)
    out = free_step(_profile(aws, tenant), _today(), "dunning")
    assert out["switched"] is None and "still on Free" in out["failed"]
    profile = _profile(aws, tenant)
    assert profile["planId"] == "free" and profile["billing"]["freeUntil"] == until.isoformat()


def test_the_notice_to_a_card_customer_says_the_card_is_charged(finance, stripe, aws, tenant, mails):
    from app.billing import free_step
    _activate(aws, tenant)
    _free(aws, tenant, _today() + timedelta(days=13))
    _set_billing(aws, tenant, collectionPreference="card", defaultPaymentMethod="pm_card1")
    assert free_step(_profile(aws, tenant), _today(), "dunning")["notice"]
    assert "dras månadsavgiften från ert kort i förskott den 1:a" in mails[0][2] and "Lägg till ett kort" not in mails[0][2]


def test_an_own_price_is_kept_through_free(finance, stripe, aws, tenant, mails):
    from app.billing import free_step, invoice_plan, period_of
    _activate(aws, tenant)
    path = {"tenantId": tenant}
    assert call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "starter", "priceSek": 500})[0] == 200
    call("POST /platform/tenants/{tenantId}/billing/subscription", path, body={})
    _free(aws, tenant, _today() + timedelta(days=13))
    profile = _profile(aws, tenant)
    assert profile["billing"]["priceSek"] == 500
    status, body = call("GET /platform/tenants/{tenantId}/billing", path)
    assert body["billing"]["monthlySek"] == 0
    assert body["billing"]["free"]["thenPriceSek"] == 500 and body["billing"]["free"]["thenOwnPrice"] is True
    # nothing charged while on Free, even with the own price kept
    start, end = period_of(_today() + timedelta(days=40))
    _set_billing(aws, tenant, freeUntil=(end + timedelta(days=30)).isoformat())
    assert invoice_plan(_profile(aws, tenant), start, end)["feeSek"] == 0
    _set_billing(aws, tenant, freeUntil=(_today() + timedelta(days=13)).isoformat())
    assert free_step(_profile(aws, tenant), _today(), "dunning")["notice"]
    assert "500 kr per månad" in mails[0][2]
    _set_billing(aws, tenant, freeUntil=(_today() - timedelta(days=1)).isoformat(),
                 freeNoticeFor=(_today() - timedelta(days=1)).isoformat())
    out = free_step(_profile(aws, tenant), _today(), "dunning")
    assert "now Starter (500 kr per month)" in out["switched"]
    b = _profile(aws, tenant)["billing"]
    assert b["priceSek"] == 500 and b["priceHistory"][-1]["monthlySek"] == 500


def test_free_with_the_next_plans_price_drops_the_own_price(finance, stripe, aws, tenant):
    path = {"tenantId": tenant}
    call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "starter", "priceSek": 500})
    free = {"until": (_today() + timedelta(days=30)).isoformat(), "thenPlanId": "growth"}
    assert call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "free", "free": free, "priceSek": 1990})[0] == 200
    assert "priceSek" not in _profile(aws, tenant)["billing"]


@pytest.mark.parametrize("history", [True, False])
def test_a_paying_customer_moved_onto_free_mid_period_pays_the_paid_days(finance, stripe, aws, tenant, history):
    from app.billing import invoice_plan, period_days, period_of, prorate
    _activate(aws, tenant)
    start, end = period_of(_today())
    if start == _today():
        pytest.skip("no paid days before today on the 25th")
    call("POST /platform/tenants/{tenantId}/billing/subscription", {"tenantId": tenant}, body={"startDate": start.isoformat()})
    if not history:
        _set_billing(aws, tenant, priceHistory=[])                                # an agreement from before price history
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant},
         body={"planId": "free", "free": {"until": None}})
    b = _profile(aws, tenant)["billing"]
    assert [(h["from"], h["monthlySek"]) for h in b["priceHistory"]] == [(start.isoformat(), 990), (_today().isoformat(), 0)]
    paid = (_today() - start).days
    plan = invoice_plan(_profile(aws, tenant), start, end)
    assert plan["feeSek"] == prorate(990, paid, period_days(start, end)) and plan["billedDays"] == paid
    nxt = invoice_plan(_profile(aws, tenant), end + timedelta(days=1), period_of(end + timedelta(days=1))[1])
    assert nxt["feeSek"] == 0 and nxt["nothingToInvoice"] is True


def test_from_free_to_a_paid_plan_mid_period_pays_from_that_day(finance, stripe, aws, tenant):
    from app.billing import invoice_plan, period_days, period_of, prorate
    _activate(aws, tenant)
    start, end = period_of(_today())
    call("POST /platform/tenants/{tenantId}/billing/subscription", {"tenantId": tenant}, body={"startDate": start.isoformat()})
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "free", "free": {"until": None}})
    _set_billing(aws, tenant, priceHistory=[{"from": start.isoformat(), "monthlySek": 0, "planName": "Free"}])
    assert call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "growth"})[0] == 200
    profile = _profile(aws, tenant)
    assert profile["planId"] == "growth" and not any(k.startswith("free") for k in profile["billing"])
    paid = (end - _today()).days + 1
    plan = invoice_plan(profile, start, end)
    assert plan["feeSek"] == prorate(1990, paid, period_days(start, end)) and plan["billedDays"] == paid


def test_an_agreement_that_did_not_start_at_the_switch_is_tried_again(finance, stripe, aws, tenant, monkeypatch):
    from app import billing
    from app.core import ApiError
    _activate(aws, tenant)
    _free(aws, tenant, _today() - timedelta(days=1), told=True)
    _set_billing(aws, tenant, collectionPreference="card")
    real, seen = billing.start_for, []

    def broken(*_a, **kw):
        seen.append(kw["preference"])
        raise ApiError(409, "no_card", "No card on file yet")
    monkeypatch.setattr(billing, "start_for", broken)
    out = billing.free_step(_profile(aws, tenant), _today(), "dunning")
    assert "NO AGREEMENT" in out["attention"][0] and "NO AGREEMENT" not in out["switched"] and seen == ["card"]
    profile = _profile(aws, tenant)
    assert profile["planId"] == "starter" and profile["billing"]["freeSwitchAgreementPending"] == _today().isoformat()
    out = billing.free_step(profile, _today() + timedelta(days=1), "dunning")     # still failing: said again
    assert "NO AGREEMENT" in out["failed"]

    def works(tenant_id, profile, **kw):
        seen.append(kw["preference"])
        return real(tenant_id, profile, **{**kw, "preference": "invoice"})
    monkeypatch.setattr(billing, "start_for", works)
    out = billing.free_step(_profile(aws, tenant), _today() + timedelta(days=2), "dunning")
    assert "agreement after Free started" in out["switched"], out
    b = _profile(aws, tenant)["billing"]
    assert b["status"] == "active" and b["startsAt"] == _today().isoformat() and "freeSwitchAgreementPending" not in b
    assert billing.free_step(_profile(aws, tenant), _today() + timedelta(days=3), "dunning") == \
        {"notice": None, "switched": None, "failed": None, "attention": []}


# ------------------------------------------------------------------ presets
def test_preset_end_dates_are_calendar_months_minus_a_day():
    from app.tenants import free_until_for
    assert free_until_for("3m", date(2026, 11, 14)) == date(2027, 2, 13)
    assert free_until_for("6m", date(2026, 11, 14)) == date(2027, 5, 13)
    assert free_until_for("3m", date(2026, 11, 30)) == date(2027, 2, 27)       # 30 Feb does not exist: first paid 28 Feb
    assert free_until_for("6m", date(2026, 8, 31)) == date(2027, 2, 27)
    assert free_until_for("3m", date(2027, 11, 30)) == date(2028, 2, 28)       # leap year: first paid 29 Feb
    assert free_until_for("until_changed", date(2026, 11, 14)) is None
    from app.tenants import add_months
    assert add_months(date(2026, 1, 31), 1) == date(2026, 2, 28)


def test_set_plan_with_a_timed_preset(finance, stripe, aws, tenant):
    path = {"tenantId": tenant}
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path,
                        body={"planId": "free", "free": {"preset": "6m", "thenPlanId": "growth"}, "priceSek": 700})
    assert status == 200, body
    b = _profile(aws, tenant)["billing"]
    assert b["freeUntil"] == (_add_months(_today(), 6) - timedelta(days=1)).isoformat()
    assert b["freeThenPlanId"] == "growth" and b["freePreset"] == "6m" and b["priceSek"] == 700
    status, view = call("GET /platform/tenants/{tenantId}/billing", path)
    assert view["billing"]["free"]["preset"] == "6m"


def test_a_timed_preset_needs_the_plan_and_the_price_after_free(aws, tenant):
    path = {"tenantId": tenant}
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "free", "free": {"preset": "3m"}})
    assert status == 400 and set(body["fields"]) == {"free.thenPlanId", "priceSek"}
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path,
                        body={"planId": "free", "free": {"preset": "3m", "thenPlanId": "starter"}, "priceSek": 0})
    assert status == 400 and set(body["fields"]) == {"priceSek"}
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "free", "free": {"preset": "1y"}})
    assert status == 400 and "free.preset" in body["fields"]


def test_until_changed_has_no_end_and_needs_no_price(finance, stripe, aws, tenant, mails):
    from app.billing import free_step
    path = {"tenantId": tenant}
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "free", "free": {"preset": "until_changed"}})
    assert status == 200, body
    profile = _profile(aws, tenant)
    assert "freeUntil" not in profile["billing"] and profile["billing"]["freePreset"] == "until_changed"
    assert free_step(profile, _today() + timedelta(days=3650), "dunning") == {"notice": None, "switched": None, "failed": None, "attention": []}


def test_an_unchanged_preset_keeps_its_end_and_a_changed_one_counts_from_the_start(finance, stripe, aws, tenant):
    path = {"tenantId": tenant}
    start = _today() - timedelta(days=20)
    call("PUT /platform/tenants/{tenantId}/plan", path,
         body={"planId": "free", "free": {"preset": "3m", "thenPlanId": "starter"}, "priceSek": 500})
    _set_billing(aws, tenant, freeSince=start.isoformat(), freeUntil="2099-01-01")
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path,
                        body={"planId": "free", "free": {"preset": "3m", "thenPlanId": "growth"}, "priceSek": 500})
    assert status == 200, body
    assert _profile(aws, tenant)["billing"]["freeUntil"] == "2099-01-01"                    # kept
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path,
                        body={"planId": "free", "free": {"preset": "6m", "thenPlanId": "growth"}, "priceSek": 500})
    assert status == 200, body
    b = _profile(aws, tenant)["billing"]
    assert b["freeUntil"] == (_add_months(start, 6) - timedelta(days=1)).isoformat() and b["freeSince"] == start.isoformat()


def test_a_preset_with_less_than_fourteen_days_left_is_refused(aws, tenant):
    path = {"tenantId": tenant}
    call("PUT /platform/tenants/{tenantId}/plan", path, body={"planId": "free", "free": {"preset": "until_changed"}})
    _set_billing(aws, tenant, freeSince=(_add_months(_today(), -3) + timedelta(days=5)).isoformat())
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path,
                        body={"planId": "free", "free": {"preset": "3m", "thenPlanId": "starter"}, "priceSek": 500})
    assert status == 400 and "14 days" in body["fields"]["free.preset"]


def test_create_on_free_with_a_preset_counts_from_the_start_date(finance, stripe, aws):
    start = _today() + timedelta(days=10)
    status, body = call("POST /platform/tenants", body={
        **NEW_TENANT, "planId": "free", "overrides": {"maxLocations": 2},
        "free": {"preset": "3m", "thenPlanId": "growth"},
        "billing": {"terms": "trial", "priceSek": 600, "startInvoicing": True, "startDate": start.isoformat()}})
    assert status == 202, body
    profile = _profile(aws, body["tenantId"])
    b = profile["billing"]
    assert b["freeUntil"] == (_add_months(start, 3) - timedelta(days=1)).isoformat() and b["freePreset"] == "3m"
    assert b["freeThenPlanId"] == "growth" and b["priceSek"] == 600 and b["freeSince"] == start.isoformat()
    assert profile["entitlements"]["maxLocations"] == 2                       # the stepper's number
    status, body = call("POST /platform/tenants", body={**NEW_TENANT, "slug": "roma-2", "ownerEmail": "o2@roma.se",
                                                        "planId": "free", "free": {"preset": "6m"}})
    assert status == 400 and set(body["fields"]) == {"free.thenPlanId", "billing.priceSek"}


def test_an_old_free_customer_with_a_date_still_saves(finance, stripe, aws, tenant):
    path = {"tenantId": tenant}
    until = (_today() + timedelta(days=40)).isoformat()
    assert call("PUT /platform/tenants/{tenantId}/plan", path,
                body={"planId": "free", "free": {"until": until, "thenPlanId": "growth"}})[0] == 200
    b = _profile(aws, tenant)["billing"]
    assert b["freeUntil"] == until and "freePreset" not in b
    status, body = call("PUT /platform/tenants/{tenantId}/plan", path,
                        body={"planId": "free", "free": {"until": until, "thenPlanId": "growth"}, "priceSek": 450,
                              "overrides": {"maxLocations": 2}})
    assert status == 200, body
    p = _profile(aws, tenant)
    assert p["billing"]["freeUntil"] == until and p["entitlements"]["maxLocations"] == 2


def test_the_chosen_number_of_locations_stays_after_free(finance, stripe, aws, tenant):
    from app.billing import free_step
    _activate(aws, tenant)
    _free(aws, tenant, _today() - timedelta(days=1), then="starter", told=True, overrides={"maxLocations": 2})
    assert _profile(aws, tenant)["entitlements"]["maxLocations"] == 2
    out = free_step(_profile(aws, tenant), _today(), "dunning")
    assert "now Starter" in out["switched"] and out["attention"] == []
    profile = _profile(aws, tenant)
    assert profile["planId"] == "starter" and profile["entitlements"]["maxLocations"] == 2


def test_more_locations_than_the_plan_after_free_allows_is_mailed(finance, stripe, aws, tenant, mails, monkeypatch):
    from app import billing
    sent = []
    monkeypatch.setattr(billing, "_ops_publish", lambda subject, message: sent.append((subject, message)))
    _activate(aws, tenant)
    _free(aws, tenant, _today() - timedelta(days=1), then="starter", told=True)
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET locationCount = :n", ExpressionAttributeValues={":n": {"N": "4"}})
    out = billing.dunning_task({}, None)
    ((subject, message),) = sent
    assert subject == "[dev] Booqy dunning: 0 failed, 1 need attention, 0 suspended", message
    assert "4 locations, Starter allows 1" in out["attention"][0] and f"NEEDS ATTENTION: {out['attention'][0]}" in message
    # the next day: nothing new
    billing.dunning_task({}, None)
    assert len(sent) == 1


def test_free_with_one_location_then_growth_gets_growths_number(finance, stripe, aws, tenant):
    from app.billing import free_step
    _activate(aws, tenant)
    _free(aws, tenant, _today() - timedelta(days=1), then="growth", told=True, overrides={"maxLocations": 1})
    assert "now Growth" in free_step(_profile(aws, tenant), _today(), "dunning")["switched"]
    assert _profile(aws, tenant)["entitlements"]["maxLocations"] == 3


def test_a_preset_that_is_not_a_string_is_a_400(aws, tenant):
    for preset in ([], {}, 3):
        status, body = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant},
                            body={"planId": "free", "free": {"preset": preset, "thenPlanId": "starter"}, "priceSek": 500})
        assert status == 400 and "free.preset" in body["fields"], (preset, body)


def test_a_timed_preset_with_price_zero_is_refused(aws, tenant):
    status, body = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant},
                        body={"planId": "free", "free": {"preset": "3m", "thenPlanId": "starter"}, "priceSek": 0})
    assert status == 400 and "priceSek" in body["fields"], body


def test_free_since_is_the_stockholm_day(aws, tenant, monkeypatch):
    from app import website
    day = date(2027, 3, 2)                       # e.g. 00:30 in Stockholm, still 1 March in UTC
    monkeypatch.setattr(website, "stockholm_today", lambda: day)
    assert call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant},
                body={"planId": "free", "free": {"preset": "until_changed"}})[0] == 200
    assert _profile(aws, tenant)["billing"]["freeSince"] == day.isoformat()


def test_free_with_exactly_frees_own_number_chosen_keeps_it(finance, stripe, aws, tenant):
    from app.billing import free_step
    from app.tenants import get_plan
    free_max = int(get_plan("free")["maxLocations"])
    _activate(aws, tenant)
    _free(aws, tenant, _today() - timedelta(days=1), then="starter", told=True, overrides={"maxLocations": free_max})
    assert _profile(aws, tenant)["billing"]["freeLocationsChosen"] is True
    assert "now Starter" in free_step(_profile(aws, tenant), _today(), "dunning")["switched"]
    profile = _profile(aws, tenant)
    assert profile["planId"] == "starter" and profile["entitlements"]["maxLocations"] == free_max
    assert "freeLocationsChosen" not in profile["billing"]                      # off Free: gone


def test_free_without_a_chosen_number_gets_the_next_plans(finance, stripe, aws, tenant):
    from app.billing import free_step
    _activate(aws, tenant)
    _free(aws, tenant, _today() - timedelta(days=1), then="starter", told=True)
    assert _profile(aws, tenant)["billing"]["freeLocationsChosen"] is False
    assert "now Starter" in free_step(_profile(aws, tenant), _today(), "dunning")["switched"]
    assert _profile(aws, tenant)["entitlements"]["maxLocations"] == 1


def test_free_saved_before_the_flag_treats_frees_own_number_as_not_chosen(finance, stripe, aws, tenant):
    from app.billing import free_step
    from app.tenants import get_plan
    _activate(aws, tenant)
    _free(aws, tenant, _today() - timedelta(days=1), then="starter", told=True,
          overrides={"maxLocations": int(get_plan("free")["maxLocations"])})
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="REMOVE billing.freeLocationsChosen")
    assert "freeLocationsChosen" not in _profile(aws, tenant)["billing"]
    assert "now Starter" in free_step(_profile(aws, tenant), _today(), "dunning")["switched"]
    assert _profile(aws, tenant)["entitlements"]["maxLocations"] == 1


def test_a_customer_on_free_gets_300_sms_and_the_operator_can_override_it(finance, stripe, aws, tenant):
    _sms_limits(aws)
    _activate(aws, tenant)
    status, body = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "free"})
    assert status == 200, body
    assert body["tenant"]["entitlements"]["limits"]["smsPerMonth"] == 300
    status, body = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant},
                        body={"planId": "free", "overrides": {"limits": {"smsPerMonth": 900}}})
    assert status == 200, body
    assert body["tenant"]["entitlements"]["limits"]["smsPerMonth"] == 900
    status, body = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant},
                        body={"planId": "free", "overrides": {"limits": {"smsPerMonth": 100001}}})
    assert status == 400
    status, body = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "growth"})
    assert body["tenant"]["entitlements"]["limits"]["smsPerMonth"] == 2500   # off Free: Pro's own allowance


def test_after_free_the_default_plan_is_still_the_cheapest(finance, stripe, aws, tenant):
    _activate(aws, tenant)
    status, body = call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "free"})
    assert status == 200 and body["tenant"]["billing"]["freeThenPlanId"] == "starter"


def test_tenant_detail_shows_this_months_sms_used_and_limit(finance, stripe, aws, tenant):
    import boto3
    from app import tenants
    _sms_limits(aws)
    _activate(aws, tenant)
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "free"})
    status, body = call("GET /platform/tenants/{tenantId}", {"tenantId": tenant})
    usage = body["smsUsage"]
    assert status == 200 and usage["used"] == 0 and usage["limit"] == 300 and usage["fellBack"] == 0
    month = usage["month"]
    ddb = boto3.client("dynamodb", region_name=REGION)
    ddb.put_item(TableName="dev-finance", Item={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": f"SMSMONTH#{month}"},
                                                 "used": {"N": "412"}, "fellBack": {"N": "3"}})
    ddb.put_item(TableName="dev-finance", Item={"PK": {"S": "TENANT#other"}, "SK": {"S": f"SMSMONTH#{month}"},
                                                 "used": {"N": "9"}})
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant}, body={"planId": "starter"})
    usage = call("GET /platform/tenants/{tenantId}", {"tenantId": tenant})[1]["smsUsage"]
    assert (usage["used"], usage["limit"], usage["fellBack"]) == (412, 600, 3)
    assert usage["resetsOn"] > month and tenants.FREE_SMS_PER_MONTH == 300
