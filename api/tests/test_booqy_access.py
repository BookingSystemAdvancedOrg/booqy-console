"""Booqy super users: grants, single-use sessions and what takes them away."""

import base64
import json

import pytest

from conftest import call, tenant  # noqa: F401

OWNER = "[platform_admin platform_owner]"
BASE = "/platform/tenants/{tenantId}/booqy-access"
GET, ADD, REMOVE = f"GET {BASE}", f"POST {BASE}/grants", f"DELETE {BASE}/grants/{{operator}}"
OPEN, CLOSE = f"POST {BASE}/sessions", f"DELETE {BASE}/sessions/{{sessionId}}"


def operator(email, name, owner=False):
    status, body = call("POST /platform/operators", body={"email": email, "name": name})
    assert status == 201, body
    return body["operator"]["username"]


@pytest.fixture
def world(aws, tenant):  # noqa: F811
    aws["idp"].create_group(UserPoolId=aws["ops_pool"], GroupName="platform_owner")
    aws["idp"].create_group(UserPoolId=aws["pool"], GroupName="super_user")
    aws["ddb"].create_table(
        TableName="dev-tenant-access-log", BillingMode="PAY_PER_REQUEST",
        AttributeDefinitions=[{"AttributeName": a, "AttributeType": "S"} for a in ("PK", "SK")],
        KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"}, {"AttributeName": "SK", "KeyType": "RANGE"}])
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET #s = :a", ExpressionAttributeNames={"#s": "status"},
                           ExpressionAttributeValues={":a": {"S": "active"}})
    boss, helper = operator("boss@ithjalparna.se", "Boss"), operator("helper@ithjalparna.se", "Helper")
    aws["idp"].admin_add_user_to_group(UserPoolId=aws["ops_pool"], Username=boss, GroupName="platform_owner")
    return {**aws, "tenant": tenant, "boss": boss, "helper": helper, "path": {"tenantId": tenant}}


def grant(world, who):
    return call(ADD, world["path"], {"operator": who}, groups=OWNER, actor=world["boss"])


def start(world, who, **body):
    return call(OPEN, world["path"], {"reason": "Set up the menu", **body}, actor=who)


def block(world):
    from app.tenants import get_profile
    return get_profile(world["tenant"]).get("booqyAccess")


def account(world, sub):
    return world["idp"].admin_get_user(UserPoolId=world["pool"], Username=sub)


def test_only_an_owner_adds_a_super_user(world):
    status, body = call(ADD, world["path"], {"operator": world["helper"]}, actor=world["helper"])
    assert (status, body["error"]) == (403, "owner_only")
    status, body = grant(world, world["helper"])
    assert status == 201, body
    assert [g["operator"] for g in body["grants"]] == [world["helper"]]
    assert grant(world, world["helper"])[0] == 409
    assert grant(world, "nobody")[0] == 404


def test_only_the_granted_operator_opens_a_session(world):
    status, body = start(world, world["helper"])
    assert (status, body["error"]) == (403, "not_granted")
    grant(world, world["helper"])
    status, body = start(world, world["boss"])               # an owner is not a super user by itself
    assert (status, body["error"]) == (403, "not_granted")
    assert call(OPEN, world["path"], {}, actor=world["helper"])[0] == 400          # a reason is required
    assert start(world, world["helper"], hours=9)[0] == 400


def test_a_session_is_a_single_use_support_account_of_this_restaurant(world):
    grant(world, world["helper"])
    status, body = start(world, world["helper"], hours=1)
    assert status == 201, body
    base, fragment = body["link"].split("#")
    assert base == "https://app.example.se/support"
    login = json.loads(base64.urlsafe_b64decode(fragment + "=" * (-len(fragment) % 4)))
    assert login["u"].endswith("@support.booqy.invalid") and len(login["p"]) >= 20
    user = account(world, body["sessionId"])
    attrs = {a["Name"]: a["Value"] for a in user["UserAttributes"]}
    assert attrs["custom:tenant_id"] == world["tenant"] and attrs["email_verified"] == "false"
    groups = world["idp"].admin_list_groups_for_user(UserPoolId=world["pool"], Username=body["sessionId"])["Groups"]
    assert [g["GroupName"] for g in groups] == ["super_user"]
    assert body["sessionId"] in block(world)["sessions"]
    # never a user of the restaurant
    users = world["ddb"].get_item(TableName="dev-user",
                                  Key={"PK": {"S": f"USER#{body['sessionId']}"}, "SK": {"S": "PROFILE"}})
    assert "Item" not in users
    # the password is nowhere in what is stored
    assert login["p"] not in json.dumps(block(world), default=str)


def test_a_new_session_replaces_the_operators_old_one(world):
    grant(world, world["helper"])
    first = start(world, world["helper"])[1]["sessionId"]
    second = start(world, world["helper"])[1]["sessionId"]
    assert set(block(world)["sessions"]) == {second}
    assert account(world, first)["Enabled"] is False


def test_removing_access_ends_the_sessions(world):
    grant(world, world["helper"])
    sub = start(world, world["helper"])[1]["sessionId"]
    status, body = call(REMOVE, {**world["path"], "operator": world["helper"]}, actor=world["boss"], groups=OWNER)
    assert status == 200 and body["grants"] == [] and body["sessions"] == []
    assert block(world)["sessions"] == {} and account(world, sub)["Enabled"] is False


def test_closing_a_session(world):
    grant(world, world["helper"])
    sub = start(world, world["helper"])[1]["sessionId"]
    other = operator("other@ithjalparna.se", "Other")
    assert call(CLOSE, {**world["path"], "sessionId": sub}, actor=other)[0] == 403
    assert call(CLOSE, {**world["path"], "sessionId": sub}, actor=world["helper"])[0] == 200
    assert account(world, sub)["Enabled"] is False
    assert call(CLOSE, {**world["path"], "sessionId": sub}, actor=world["helper"])[0] == 404


@pytest.mark.parametrize("how", ["disable", "delete"])
def test_an_operator_who_is_turned_off_loses_every_grant(world, how):
    grant(world, world["helper"])
    sub = start(world, world["helper"])[1]["sessionId"]
    if how == "disable":
        status, body = call("PATCH /platform/operators/{username}", {"username": world["helper"]},
                            {"enabled": False}, actor=world["boss"], groups=OWNER)
    else:
        status, body = call("DELETE /platform/operators/{username}", {"username": world["helper"]},
                            actor=world["boss"], groups=OWNER)
    assert status == 200, body
    assert block(world)["grants"] == {} and block(world)["sessions"] == {}
    assert account(world, sub)["Enabled"] is False


def test_the_view_shows_the_log_and_never_a_password(world):
    grant(world, world["helper"])
    start(world, world["helper"])
    world["ddb"].put_item(TableName="dev-tenant-access-log", Item={
        "PK": {"S": f"TENANT#{world['tenant']}"}, "SK": {"S": "2026-12-06T10:00:00.000Z#a"},
        "at": {"S": "2026-12-06T10:00:00.000Z"}, "operator": {"S": world["helper"]},
        "routeKey": {"S": "GET /tenant"}, "outcome": {"S": "allowed"}})
    status, body = call(GET, world["path"], actor=world["helper"])
    assert status == 200 and body["canManage"] is False and body["addable"] == []
    assert body["log"][0]["routeKey"] == "GET /tenant" and len(body["sessions"]) == 1
    assert "password" not in json.dumps(body).lower()


def test_the_tenant_view_does_not_carry_the_block(world):
    grant(world, world["helper"])
    status, body = call("GET /platform/tenants/{tenantId}", world["path"])
    assert status == 200 and "booqyAccess" not in body["tenant"]
    assert any(a["action"] == "booqy_access_granted" for a in body["audit"])
