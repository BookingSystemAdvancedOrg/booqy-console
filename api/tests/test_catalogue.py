"""The plan catalogue of 2026-12-17 reaches existing customers once
(tenants.reapply_catalogue, also run by the daily dunning task)."""
import pytest

from conftest import call
from test_billing import _profile


def _catalogue(aws):
    """The new PLAN rows (prod.tfvars): Bas = starter, Pro = growth."""
    rows = {"starter": ({"giftCards": True, "personalliggare": True, "guestCrm": False},
                        {"smsPerMonth": 600, "phoneAgentMinutesPerMonth": 0}),
            "growth": ({"giftCards": True, "personalliggare": True, "guestCrm": True, "waitlist": True,
                        "dishMargin": True, "events": True, "catering": True, "marketing": True, "phoneAgent": False},
                       {"smsPerMonth": 2500, "phoneAgentMinutesPerMonth": 300})}
    for plan_id, (features, limits) in rows.items():
        base = {"reservations": True, "ordering": True, **features}
        aws["ddb"].update_item(
            TableName="dev-tenant", Key={"PK": {"S": f"PLAN#{plan_id}"}, "SK": {"S": "PLAN"}},
            UpdateExpression="SET features = :f, limits = :l",
            ExpressionAttributeValues={":f": {"M": {k: {"BOOL": v} for k, v in base.items()}},
                                       ":l": {"M": {k: {"N": str(v)} for k, v in limits.items()}}})


def _plan(aws, tenant_id, plan_id):
    call("PUT /platform/tenants/{tenantId}/plan", {"tenantId": tenant_id}, body={"planId": plan_id})
    # the entitlements the plan row had BEFORE the new catalogue: no smsPerMonth, the cheaper features off,
    # and no mark (a plan assigned today carries it, so it is taken off again)
    aws["ddb"].update_item(
        TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant_id}"}, "SK": {"S": "PROFILE"}},
        UpdateExpression="SET entitlements.features = :f, entitlements.limits = :l REMOVE entitlements.catalogue",
        ExpressionAttributeValues={":f": {"M": {"reservations": {"BOOL": True}, "ordering": {"BOOL": True},
                                                 "giftCards": {"BOOL": False}, "guestCrm": {"BOOL": False},
                                                 "catering": {"BOOL": plan_id == "growth"}}},
                                   ":l": {"M": {"phoneAgentMinutesPerMonth": {"N": "0"}}}})


def test_existing_customers_get_the_new_features_and_limits_once(aws, tenant):
    from app.tenants import CATALOGUE, reapply_catalogue
    _plan(aws, tenant, "growth")
    _catalogue(aws)
    assert reapply_catalogue() == {"updated": [tenant], "failed": [], "dryRun": False}
    ent = _profile(aws, tenant)["entitlements"]
    assert ent["limits"] == {"smsPerMonth": 2500, "phoneAgentMinutesPerMonth": 300}
    assert all(ent["features"][k] for k in ("giftCards", "guestCrm", "waitlist", "dishMargin", "events", "personalliggare"))
    assert not ent["features"].get("phoneAgent") and ent["catalogue"] == CATALOGUE
    assert {"giftCards", "guestCrm"} <= set(ent["featuresEver"]) and ent["maxLocations"] == 3
    assert _profile(aws, tenant)["planId"] == "growth"
    assert reapply_catalogue() == {"updated": [], "failed": [], "dryRun": False}     # done once per customer


def test_a_bas_customer_gets_its_own_plans_values(aws, tenant):
    from app.tenants import reapply_catalogue
    _plan(aws, tenant, "starter")
    _catalogue(aws)
    reapply_catalogue()
    ent = _profile(aws, tenant)["entitlements"]
    assert ent["limits"] == {"smsPerMonth": 600, "phoneAgentMinutesPerMonth": 0}
    assert ent["features"]["giftCards"] is True and ent["features"]["personalliggare"] is True
    assert ent["features"]["guestCrm"] is False and ent["features"].get("catering") in (False, None)


def test_an_operator_override_of_a_limit_is_kept(aws, tenant):
    from app.tenants import reapply_catalogue
    _plan(aws, tenant, "growth")
    _catalogue(aws)
    aws["ddb"].update_item(
        TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
        UpdateExpression="SET entitlements.limits.smsPerMonth = :v", ExpressionAttributeValues={":v": {"N": "5000"}})
    reapply_catalogue()
    assert _profile(aws, tenant)["entitlements"]["limits"]["smsPerMonth"] == 5000


def test_a_later_console_change_is_not_overwritten_by_the_next_run(aws, tenant):
    from app.tenants import reapply_catalogue
    _plan(aws, tenant, "growth")
    _catalogue(aws)
    reapply_catalogue()
    aws["ddb"].update_item(
        TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
        UpdateExpression="SET entitlements.features.guestCrm = :v", ExpressionAttributeValues={":v": {"BOOL": False}})
    reapply_catalogue()
    assert _profile(aws, tenant)["entitlements"]["features"]["guestCrm"] is False


def test_a_dry_run_writes_nothing(aws, tenant):
    from app.tenants import reapply_catalogue
    _plan(aws, tenant, "growth")
    _catalogue(aws)
    assert reapply_catalogue(dry_run=True)["updated"] == [tenant]
    assert "smsPerMonth" not in _profile(aws, tenant)["entitlements"]["limits"]
    assert "catalogue" not in _profile(aws, tenant)["entitlements"]


def test_the_finance_task_runs_it(aws, tenant):
    from app.billing import finance_task
    _plan(aws, tenant, "growth")
    _catalogue(aws)
    assert finance_task({"financeTask": "reapply_catalogue", "dryRun": True}, None)["updated"] == [tenant]
    assert finance_task({"financeTask": "reapply_catalogue"}, None)["updated"] == [tenant]
    assert _profile(aws, tenant)["entitlements"]["limits"]["smsPerMonth"] == 2500
