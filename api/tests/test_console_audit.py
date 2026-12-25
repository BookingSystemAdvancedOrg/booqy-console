"""Regressions from the console audit: the catalogue mark, offboarding that
failed, purged customers, disabled operators, half-made invites, a newsletter
that never started and MRR before an agreement starts."""

import os
from datetime import timedelta

import pytest
from botocore.exceptions import ClientError, ReadTimeoutError

from conftest import NEW_TENANT, call
from test_billing import _profile, _set_billing, finance, mails, ops, stripe  # noqa: F401
from test_mail import _activate, mail  # noqa: F401

PLAN = "PUT /platform/tenants/{tenantId}/plan"
OFFBOARD = "POST /platform/tenants/{tenantId}/offboard"


def _status(aws, tenant_id, status):
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant_id}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET #s = :s", ExpressionAttributeNames={"#s": "status"},
                           ExpressionAttributeValues={":s": {"S": status}})


# ---------------------------------------------------------------- catalogue
def _off_stays_off(aws, tenant_id):
    from app.tenants import reapply_catalogue
    assert reapply_catalogue() == {"updated": [], "failed": [], "dryRun": False}
    assert _profile(aws, tenant_id)["entitlements"]["features"]["catering"] is False


def test_a_new_customer_keeps_a_feature_switched_off(aws):
    status, body = call("POST /platform/tenants", body={**NEW_TENANT, "planId": "growth",
                                                        "overrides": {"features": {"catering": False}}})
    assert status == 202, body
    _off_stays_off(aws, body["tenantId"])


@pytest.mark.parametrize("remove", ["entitlements.catalogue", "entitlements"])   # both write paths of apply_plan
def test_a_plan_change_keeps_a_feature_switched_off(aws, tenant, remove):
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression=f"REMOVE {remove}")
    status, body = call(PLAN, {"tenantId": tenant}, {"planId": "growth", "overrides": {"features": {"catering": False}}})
    assert status == 200, body
    _off_stays_off(aws, tenant)


# -------------------------------------------------------------- offboarding
def _runs(aws):
    machine = os.environ["OFFBOARDING_STATE_MACHINE_ARN"]
    return sorted(e["name"] for e in aws["sfn"].list_executions(stateMachineArn=machine)["executions"])


def _stop(aws, name):
    machine = os.environ["OFFBOARDING_STATE_MACHINE_ARN"]
    aws["sfn"].stop_execution(executionArn=machine.replace(":stateMachine:", ":execution:") + f":{name}")


def test_a_failed_offboarding_runs_again(aws, tenant):
    p, confirm = {"tenantId": tenant}, {"confirmSlug": "pizzeria-roma"}
    _status(aws, tenant, "active")
    assert call(OFFBOARD, p, confirm) == (202, {"status": "offboarding", "subscription": None})
    assert call(OFFBOARD, p, confirm)[1]["alreadyRunning"] is True           # running: left alone
    _stop(aws, f"offboard-{tenant}")
    status, body = call(OFFBOARD, p, confirm)
    assert status == 202 and "alreadyRunning" not in body
    assert _runs(aws) == [f"offboard-{tenant}", f"offboard-{tenant}-a1"]
    assert call(OFFBOARD, p, confirm)[1]["alreadyRunning"] is True           # a double click makes no third run
    _stop(aws, f"offboard-{tenant}-a1")
    assert call(OFFBOARD, p, confirm)[0] == 202
    assert _runs(aws)[-1] == f"offboard-{tenant}-a2"


def _booqys_rows(aws):
    from app.core import from_ddb
    rows = [from_ddb(i) for i in aws["ddb"].query(
        TableName="dev-tenant", KeyConditionExpression="PK = :p AND begins_with(SK, :a)",
        ExpressionAttributeValues={":p": {"S": "TENANT#PLATFORM"}, ":a": {"S": "AUDIT#"}})["Items"]]
    return [(r["action"], r["by"], r["details"]) for r in rows]


def test_who_ended_a_customer_outlives_the_customers_own_audit(aws, tenant):
    p, confirm = {"tenantId": tenant}, {"confirmSlug": "pizzeria-roma"}
    customer = {"tenantId": tenant, "slug": "pizzeria-roma", "name": "Pizzeria Roma"}
    _status(aws, tenant, "active")
    assert call(OFFBOARD, p, confirm)[0] == 202 and call(OFFBOARD, p, confirm)[0] == 202
    assert _booqys_rows(aws) == [("tenant_offboarding_requested", "op-1", customer)]
    _status(aws, tenant, "offboarded")
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET purgeAt = :p", ExpressionAttributeValues={":p": {"S": "2027-03-01T00:00:00.000Z"}})
    assert call("POST /platform/tenants/{tenantId}/purge", p, confirm, actor="op-2")[0] == 202
    assert _booqys_rows(aws)[1:] == [("tenant_purge_requested", "op-2",
                                      {**customer, "previousPurgeAt": "2027-03-01T00:00:00.000Z"})]
    # refused: nothing requested
    _status(aws, tenant, "active")
    assert call("POST /platform/tenants/{tenantId}/purge", p, confirm)[0] == 409 and len(_booqys_rows(aws)) == 2


def test_dunning_finishes_an_offboarding_that_stopped_halfway(finance, stripe, mails, ops, aws, tenant):  # noqa: F811
    from app.billing import finance_task
    _status(aws, tenant, "offboarding")
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET billing = :b",
                           ExpressionAttributeValues={":b": {"M": {}}})
    _set_billing(aws, tenant, status="ended", offboardAtEnd=True)
    out = finance_task({"financeTask": "dunning"}, None)
    assert out["offboarded"] == ["Pizzeria Roma"], out
    assert _runs(aws) == [f"offboard-{tenant}"]


def test_dunning_retries_a_failed_run_until_the_offboarding_has_finished(finance, stripe, mails, ops, aws, tenant):  # noqa: F811
    from app.billing import finance_task
    _status(aws, tenant, "active")
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET billing = :b", ExpressionAttributeValues={":b": {"M": {}}})
    _set_billing(aws, tenant, status="ended", offboardAtEnd=True)

    def day():
        out = finance_task({"financeTask": "dunning"}, None)
        assert out["failed"] == [], out
        return out["offboarded"], _profile(aws, tenant)["billing"].get("offboardAtEnd")

    assert day() == (["Pizzeria Roma"], True)
    assert day() == ([], True)                                       # still running: one run, reported once
    assert _runs(aws) == [f"offboard-{tenant}"]
    _stop(aws, f"offboard-{tenant}")                                 # the run failed later
    assert day() == (["Pizzeria Roma"], True)
    assert _runs(aws) == [f"offboard-{tenant}", f"offboard-{tenant}-a1"]
    _status(aws, tenant, "offboarded")                               # what the workflow sets when it is done
    assert day() == ([], None)
    assert len(_runs(aws)) == 2


def test_a_restored_customer_is_not_offboarded_again_by_a_leftover_flag(aws, tenant):
    _status(aws, tenant, "offboarded")
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET billing = :b", ExpressionAttributeValues={":b": {"M": {}}})
    _set_billing(aws, tenant, status="ended", offboardAtEnd=True)
    status, body = call("POST /platform/tenants/{tenantId}/restore", {"tenantId": tenant})
    assert status == 202, body
    assert _profile(aws, tenant)["billing"].get("offboardAtEnd") is None


# ------------------------------------------------------------------- purged
def test_nothing_is_added_to_or_edited_on_a_purged_customer(aws, tenant):
    p = {"tenantId": tenant}
    _status(aws, tenant, "purged")
    attempts = [
        ("POST /platform/tenants/{tenantId}/owners", {"email": "new@roma.se", "name": "New"}),
        ("POST /platform/tenants/{tenantId}/locations", {"name": "Two", "address": "Gatan 2, Stockholm"}),
        ("PATCH /platform/tenants/{tenantId}", {"contactEmail": "new@roma.se"}),
        (PLAN, {"planId": "growth"}),
    ]
    for route, body in attempts:
        status, out = call(route, p, body)
        assert (status, out.get("currentStatus")) == (409, "purged"), (route, out)


@pytest.mark.parametrize("status", ["offboarding", "offboarded"])
def test_an_offboarded_customer_record_stays_editable(aws, tenant, status):
    _status(aws, tenant, status)
    assert call("PATCH /platform/tenants/{tenantId}", {"tenantId": tenant}, {"notes": "Paid"})[0] == 200


# ----------------------------------------------------------- operator check
def _operator(aws, email="ops@booqy.se", group=True):
    aws["idp"].admin_create_user(UserPoolId=aws["ops_pool"], Username=email)
    name = aws["idp"].admin_get_user(UserPoolId=aws["ops_pool"], Username=email)["Username"]
    if group:
        aws["idp"].admin_add_user_to_group(UserPoolId=aws["ops_pool"], Username=name, GroupName="platform_admin")
    return name


def _write(actor):
    return call("POST /platform/operators", body={"email": "friend@x.se", "name": "Friend"}, actor=actor)


@pytest.mark.real_operator_check
def test_an_enabled_operator_can_change(aws):
    assert _write(_operator(aws))[0] == 201


@pytest.mark.real_operator_check
@pytest.mark.parametrize("how", ["disabled", "deleted", "out of the group"])
def test_a_disabled_or_removed_operator_can_neither_change_nor_read(aws, how):
    actor = _operator(aws, group=how != "out of the group")
    if how == "disabled":
        aws["idp"].admin_disable_user(UserPoolId=aws["ops_pool"], Username=actor)
    elif how == "deleted":
        aws["idp"].admin_delete_user(UserPoolId=aws["ops_pool"], Username=actor)
    status, body = _write(actor)
    assert (status, body["error"]) == (403, "forbidden")
    status, body = call("GET /platform/operators", actor=actor)
    assert (status, body["error"]) == (403, "forbidden")


@pytest.mark.real_operator_check
def test_reading_asks_the_pool_once_a_minute(aws, monkeypatch):
    from app import operators
    actor, clock, asked = _operator(aws), [1000.0], []
    monkeypatch.setattr(operators.time, "monotonic", lambda: clock[0])
    idp = operators.client("cognito-idp")
    real = idp.admin_get_user
    monkeypatch.setattr(idp, "admin_get_user", lambda **kw: (asked.append(kw["Username"]), real(**kw))[1])
    read = lambda: call("GET /platform/tenants", actor=actor)[0]  # noqa: E731
    assert [read(), read(), read()] == [200, 200, 200] and asked == [actor]
    aws["idp"].admin_disable_user(UserPoolId=aws["ops_pool"], Username=actor)
    clock[0] += 59
    assert read() == 200 and asked == [actor]
    clock[0] += 1
    assert read() == 403 and read() == 403 and len(asked) == 3           # a no is never remembered
    aws["idp"].admin_enable_user(UserPoolId=aws["ops_pool"], Username=actor)
    assert read() == 200 and len(asked) == 4
    # a change always asks, and its no ends the reading too
    aws["idp"].admin_disable_user(UserPoolId=aws["ops_pool"], Username=actor)
    assert _write(actor)[0] == 403 and read() == 403


@pytest.mark.real_operator_check
def test_no_change_when_cognito_cannot_be_asked(aws, monkeypatch):
    from app import operators
    actor = _operator(aws)

    def down(**kwargs):
        raise ClientError({"Error": {"Code": "TooManyRequestsException", "Message": "slow"}}, "AdminGetUser")

    monkeypatch.setattr(operators.client("cognito-idp"), "admin_get_user", down)
    status, body = _write(actor)
    assert (status, body["error"]) == (503, "operator_check_failed")


# ----------------------------------------------------------- half-made invites
def _fail_once(monkeypatch, name):
    from app.core import client
    idp = client("cognito-idp")
    real, calls = getattr(idp, name), []

    def once(**kwargs):
        if not calls:
            calls.append(1)
            raise ClientError({"Error": {"Code": "TooManyRequestsException", "Message": "slow"}}, name)
        return real(**kwargs)

    monkeypatch.setattr(idp, name, once)


@pytest.mark.parametrize("status", ["active", "suspended"])
def test_an_owner_invite_that_stopped_halfway_is_finished_on_retry(aws, tenant, monkeypatch, status):
    p, who = {"tenantId": tenant}, {"email": "partner@roma.se", "name": "Luca"}
    _status(aws, tenant, status)
    _fail_once(monkeypatch, "admin_add_user_to_group")
    assert call("POST /platform/tenants/{tenantId}/owners", p, who)[0] == 500
    code, body = call("POST /platform/tenants/{tenantId}/owners", p, who)
    assert code == 201, body
    sub = body["user"]["cognitoSub"]
    groups = aws["idp"].admin_list_groups_for_user(UserPoolId=aws["pool"], Username=sub)["Groups"]
    assert [g["GroupName"] for g in groups] == ["owner_user"]
    assert aws["idp"].admin_get_user(UserPoolId=aws["pool"], Username=sub)["Enabled"] is (status == "active")
    assert [u["email"] for u in call("GET /platform/tenants/{tenantId}/users", p)[1]["users"]] == ["partner@roma.se"]
    # with its row it is an ordinary account again: refused, not re-made
    assert call("POST /platform/tenants/{tenantId}/owners", p, who)[1]["error"] == "user_exists"


def test_another_customers_half_made_account_is_not_taken(aws, tenant):
    aws["idp"].admin_create_user(UserPoolId=aws["pool"], Username="x@other.se",
                                 UserAttributes=[{"Name": "email", "Value": "x@other.se"},
                                                 {"Name": "custom:tenant_id", "Value": "someone-else"}])
    status, body = call("POST /platform/tenants/{tenantId}/owners", {"tenantId": tenant},
                        {"email": "x@other.se", "name": "X"})
    assert (status, body["error"]) == (409, "user_exists")


def test_an_operator_invite_that_stopped_halfway_is_finished_on_retry(aws, monkeypatch):
    _fail_once(monkeypatch, "admin_add_user_to_group")
    assert _write("op-1")[0] == 500
    assert _write("op-1")[0] == 201
    assert [o["email"] for o in call("GET /platform/operators")[1]["operators"]] == ["friend@x.se"]
    assert _write("op-1")[1]["error"] == "user_exists"


# --------------------------------------------------------------- newsletter
NEWS = "POST /platform/mail/newsletters"
ARN = "arn:aws:lambda:eu-north-1:123456789012:function:dev-platform-tenants:live"


def _send_with_arn(body):
    from app import mail as m
    from app.handler import Request
    return m.send(Request(path={}, query={}, body=body, actor="op-1", function_arn=ARN))


def _owner(aws):
    _, created = call("POST /platform/tenants", body=NEW_TENANT)
    _activate(aws, created["tenantId"])


def _only():
    return call("GET /platform/mail/newsletters")[1]["newsletters"][0]


@pytest.mark.parametrize("error", [
    ClientError({"Error": {"Code": "TooManyRequestsException", "Message": "slow"}}, "Invoke"),
    ReadTimeoutError(endpoint_url="https://lambda"),
])
def test_a_send_that_never_started_is_failed(mail, aws, monkeypatch, error):
    from app import mail as m
    from app.core import ApiError
    _owner(aws)

    def refuse(*args):
        raise error

    monkeypatch.setattr(m, "_invoke_self", refuse)
    with pytest.raises(ApiError) as raised:
        _send_with_arn({"subject": "Nyheter", "body": "Hej"})
    assert (raised.value.status, raised.value.code) == (503, "send_not_started")
    assert _only()["status"] == "failed" and _only()["lastError"]


def test_a_stalled_send_resumes_from_its_cursor(mail, aws, monkeypatch):
    from app import mail as m
    _owner(aws)
    handed = []
    monkeypatch.setattr(m, "_invoke_self", lambda arn, payload: handed.append(payload))
    _send_with_arn({"subject": "Nyheter", "body": "Hej"})          # the task is lost
    newsletter = _only()
    assert newsletter["status"] == "sending" and newsletter["stalled"] is False
    resume = {"resume": newsletter["newsletterId"]}
    status, body = call(NEWS, body=resume)
    assert (status, body["error"]) == (409, "not_stalled")          # just sent: still on its way

    monkeypatch.setattr(m, "STALL_MINUTES", -1)
    status, body = call(NEWS, body=resume)                          # no function ARN in tests: sends here
    assert status == 202 and body["newsletter"]["status"] == "sent" and body["newsletter"]["sentCount"] == 1
    assert m._send_task(handed[0], None) == {"status": "skipped"}   # the lost task turning up late
    assert call(NEWS, body=resume)[1]["error"] == "not_stalled"


# ---------------------------------------------------------------------- MRR
@pytest.mark.parametrize("start,end,mrr", [
    (-30, None, 4695), (-30, 0, 4695), (0, None, 4695),
    (30, None, 0),          # not started yet
    (30, 0, 0),             # offboarded before the start
    (-60, -1, 0),           # past its end date
])
def test_mrr_counts_only_an_agreement_that_runs_today(aws, start, end, mrr):
    from app.finance import _mrr
    from app.website import stockholm_today
    day = lambda n: (stockholm_today() + timedelta(days=n)).isoformat()      # noqa: E731
    billing = {"status": "active", "startsAt": day(start), "priceSek": 4695,
               **({"endsAt": day(end)} if end is not None else {})}
    assert _mrr({"planId": "starter", "billing": billing}) == mrr


# ---------------------------------------------------------------- activity
def _audits(aws, tenant_id, count):
    for n in range(count):
        aws["ddb"].put_item(TableName="dev-tenant", Item={
            "PK": {"S": f"TENANT#{tenant_id}"}, "SK": {"S": f"AUDIT#2026-01-01T00:00:00.{n:03d}Z#x"},
            "action": {"S": f"step_{n}"}, "by": {"S": "op-1"}, "at": {"S": f"2026-01-01T00:00:00.{n:03d}Z"}})


def test_the_whole_activity_is_reachable_page_by_page(aws, tenant):
    route, p = "GET /platform/tenants/{tenantId}", {"tenantId": tenant}
    first = call(route, p)[1]
    assert first["auditNext"] is None                                      # everything fits on the first page
    own = len(first["audit"])
    _audits(aws, tenant, 125 - own)                                        # older than the customer's own rows
    first = call(route, p)[1]
    assert len(first["audit"]) == 25 and first["auditNext"].startswith("AUDIT#")
    pages, cursor = [first["audit"]], first["auditNext"]
    while cursor:
        status, body = call(route, p, query={"auditBefore": cursor})
        assert status == 200 and set(body) == {"audit", "auditNext"}
        pages.append(body["audit"])
        cursor = body["auditNext"]
    assert [len(page) for page in pages] == [25, 50, 50]                   # exactly full: no empty last page
    at = [row["at"] for page in pages for row in page]
    assert at == sorted(at, reverse=True) and len(at) == 125 and pages[-1][-1]["action"] == "step_0"


@pytest.mark.parametrize("cursor", ["", "PROFILE", "DOMAIN#roma.se", "AUDIT#" + "x" * 2000])
def test_a_cursor_outside_the_activity_is_refused(aws, tenant, cursor):
    status, body = call("GET /platform/tenants/{tenantId}", {"tenantId": tenant}, query={"auditBefore": cursor})
    assert (status, body["error"]) == (400, "invalid_cursor")


def test_the_operators_page_shows_booqys_own_activity(aws):
    assert call("GET /platform/operators")[1]["audit"] == []
    _audits(aws, "PLATFORM", 51)
    assert _write("op-1")[0] == 201
    audit = call("GET /platform/operators")[1]["audit"]
    assert len(audit) == 50 and audit[0]["action"] == "operator_created" and audit[1]["action"] == "step_50"
