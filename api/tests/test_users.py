"""The Users tab: every sign-in account of a customer, owners and staff.
manage-user and tenant-account are faked here (their own rules are tested in
the application repo); this checks what the console adds: routing, the last
owner guard, the contact owner, system accounts, errors and the audit."""

import io
import json

import pytest

from app import core
from conftest import call

U = "/platform/tenants/{tenantId}/users/{userId}"
LOC = "loc-1"


class FakeFunctions:
    """manage-user and tenant-account answering console calls (as API Gateway responses)."""

    def __init__(self, aws, tenant):
        self.aws, self.tenant, self.calls, self.n = aws, tenant, [], 0
        self.access = {"areas": ["statistik", "bokningar", "personal"], "defaults": ["bokningar"], "users": {}, "version": 3}
        self.fail = None

    def _row(self, sub):
        return self.aws["ddb"].get_item(TableName="dev-user", Key={"PK": {"S": f"USER#{sub}"}, "SK": {"S": "PROFILE"}}).get("Item")

    def _set(self, sub, **fields):
        names = {f"#k{i}": k for i, k in enumerate(fields)}
        values = {f":v{i}": {"S": val} for i, val in enumerate(fields.values())}
        self.aws["ddb"].update_item(TableName="dev-user", Key={"PK": {"S": f"USER#{sub}"}, "SK": {"S": "PROFILE"}},
                                    UpdateExpression="SET " + ", ".join(f"#k{i} = :v{i}" for i in range(len(fields))),
                                    ExpressionAttributeNames=names, ExpressionAttributeValues=values)

    def answer(self, fn, c):
        if self.fail:
            return self.fail
        method, path, body = c["method"], c["path"], c.get("body") or {}
        if fn == "tenant-account":
            if method == "GET":
                return 200, {"staffAccess": self.access}
            self.access = {**self.access, "users": {**self.access["users"], **body["staffAccess"]["users"]},
                           "version": self.access["version"] + 1}
            return 200, {}
        parts = path.strip("/").split("/")
        if parts == ["users", "invite"]:
            self.n += 1
            sub = f"staff-{self.n}"
            item = {"PK": f"USER#{sub}", "SK": "PROFILE", "cognitoSub": sub, "tenantId": self.tenant, "role": "staff",
                    "locationId": body["locationId"], "name": body["name"], "email": body["email"],
                    "phone": body["phone"], "status": "active", "createdAt": "2026-11-18T10:00:00Z"}
            self.aws["ddb"].put_item(TableName="dev-user", Item={k: {"S": val} for k, val in item.items()})
            return 201, item
        sub = parts[1]
        if not self._row(sub):
            return 404, {"error": "user not found"}
        if method == "DELETE":
            self.aws["ddb"].delete_item(TableName="dev-user", Key={"PK": {"S": f"USER#{sub}"}, "SK": {"S": "PROFILE"}})
            return 204, None
        if len(parts) == 3 and parts[2] == "group":
            self._set(sub, role="owner_user" if body["group"] == "owner_user" else "staff", locationId=body["locationId"])
        elif len(parts) == 3:
            self._set(sub, status="disabled" if parts[2] == "deactivate" else "active")
        else:
            self._set(sub, **body)
        return 200, {}

    def invoke(self, **kwargs):
        fn = "tenant-account" if "tenant-account" in kwargs["FunctionName"] else "manage-user"
        c = json.loads(kwargs["Payload"])["booqyConsole"]
        assert c["tenantId"] == self.tenant and c["operator"] == "op-1"
        self.calls.append((fn, c["method"], c["path"], c.get("body")))
        status, body = self.answer(fn, c)
        out = {"statusCode": status, "body": json.dumps(body) if body is not None else ""}
        return {"StatusCode": 200, "Payload": io.BytesIO(json.dumps(out).encode())}


@pytest.fixture
def fns(aws, tenant, monkeypatch):
    monkeypatch.setenv("MANAGE_USER_FUNCTION_ARN", "arn:aws:lambda:eu-north-1:1:function:dev-manage-user:live")
    monkeypatch.setenv("TENANT_ACCOUNT_FUNCTION_ARN", "arn:aws:lambda:eu-north-1:1:function:dev-tenant-account:live")
    fake = FakeFunctions(aws, tenant)
    core._clients["lambda"] = fake
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET #s = :a", ExpressionAttributeNames={"#s": "status"},
                           ExpressionAttributeValues={":a": {"S": "active"}})
    return fake


def _owner(tenant, email, name):
    status, body = call("POST /platform/tenants/{tenantId}/users", {"tenantId": tenant},
                        {"role": "owner_user", "email": email, "name": name})
    assert status == 201, body
    return body["user"]["cognitoSub"]


def _staff(tenant, **extra):
    status, body = call("POST /platform/tenants/{tenantId}/users", {"tenantId": tenant},
                        {"role": "staff_user", "email": "kim@roma.se", "name": "Kim", "phone": "070-123 45 67",
                         "locationId": LOC, **extra})
    assert status == 201, body
    return body["user"]["cognitoSub"]


def _audit(tenant):
    return call("GET /platform/tenants/{tenantId}", {"tenantId": tenant})[1]["audit"]


def _users(tenant):
    return call("GET /platform/tenants/{tenantId}/users", {"tenantId": tenant})[1]


def test_invite_staff_through_manage_user_with_permissions(fns, tenant):
    sub = _staff(tenant, access={"add": ["personal"], "remove": [], "version": 3})
    assert ("manage-user", "POST", "/users/invite",
            {"name": "Kim", "email": "kim@roma.se", "phone": "+46701234567", "group": "staff_user", "locationId": LOC}) in fns.calls
    assert fns.access["users"][sub] == {"add": ["personal"], "remove": []}
    listed = _users(tenant)
    row = next(u for u in listed["users"] if u["cognitoSub"] == sub)
    assert row["role"] == "staff_user" and row["phone"] == "+46701234567"
    assert listed["access"]["version"] == 4
    assert _audit(tenant)[0]["action"] == "user_invited"


def test_edit_staff_name_location_and_permissions(fns, tenant):
    sub = _staff(tenant)
    p = {"tenantId": tenant, "userId": sub}
    status, body = call(f"PATCH {U}", p, {"name": "Kim Berg", "locationId": "loc-2",
                                          "access": {"add": [], "remove": ["bokningar"], "version": 3}})
    assert status == 200, body
    assert ("manage-user", "PUT", f"/users/{sub}", {"name": "Kim Berg", "locationId": "loc-2"}) in fns.calls
    assert fns.access["users"][sub] == {"add": [], "remove": ["bokningar"]}
    entry = _audit(tenant)[0]
    assert entry["action"] == "user_updated" and entry["details"]["fields"] == ["locationId", "name", "access"]
    assert call(f"PATCH {U}", p, {"name": "Kim Berg"})[0] == 400          # nothing changed


def test_promote_staff_to_owner_and_back_keeps_one_owner(fns, tenant):
    sub = _staff(tenant)
    p = {"tenantId": tenant, "userId": sub}
    assert call(f"PATCH {U}", p, {"role": "owner_user"})[0] == 200
    assert ("manage-user", "PUT", f"/users/{sub}/group", {"group": "owner_user", "locationId": ""}) in fns.calls
    # the only active owner can't become staff
    status, body = call(f"PATCH {U}", p, {"role": "staff_user", "locationId": LOC})
    assert status == 409 and body["error"] == "last_owner"
    _owner(tenant, "anna@roma.se", "Anna")
    assert call(f"PATCH {U}", p, {"role": "staff_user", "locationId": LOC})[0] == 200
    entry = _audit(tenant)[0]
    assert entry["action"] == "user_role_changed"
    assert entry["details"] == {"target": sub, "email": "kim@roma.se", "from": "owner_user", "to": "staff_user"}


def test_disable_enable_and_the_last_owner(fns, tenant):
    owner = _owner(tenant, "anna@roma.se", "Anna")
    staff = _staff(tenant)
    assert call(f"POST {U}/disable", {"tenantId": tenant, "userId": owner})[1]["error"] == "last_owner"
    status, body = call(f"POST {U}/disable", {"tenantId": tenant, "userId": staff})
    assert status == 200 and body["user"]["status"] == "disabled"
    assert _audit(tenant)[0]["action"] == "user_disabled"
    assert call(f"POST {U}/enable", {"tenantId": tenant, "userId": staff})[1]["user"]["status"] == "active"
    assert _audit(tenant)[0]["action"] == "user_enabled"


def test_remove_staff_and_owner(fns, tenant):
    first = _owner(tenant, "owner@roma.se", "Maria")
    staff = _staff(tenant, access={"add": ["personal"], "remove": [], "version": 3})
    assert call(f"DELETE {U}", {"tenantId": tenant, "userId": first})[1]["error"] == "last_owner"
    assert call(f"DELETE {U}", {"tenantId": tenant, "userId": staff})[0] == 200
    assert ("manage-user", "DELETE", f"/users/{staff}", None) in fns.calls
    assert fns.access["users"][staff] is None                    # their own permissions cleared
    assert _audit(tenant)[0]["action"] == "user_removed"
    _owner(tenant, "luca@roma.se", "Luca")
    assert call(f"DELETE {U}", {"tenantId": tenant, "userId": first})[0] == 200
    t = call("GET /platform/tenants/{tenantId}", {"tenantId": tenant})[1]["tenant"]
    assert t["ownerEmail"] == "luca@roma.se"                     # the contact owner moved on


def test_owner_email_change_moves_the_contact_and_resends(fns, tenant):
    sub = _owner(tenant, "owner@roma.se", "Maria")
    status, body = call(f"PATCH {U}", {"tenantId": tenant, "userId": sub}, {"email": "Maria@Roma.se"})
    assert status == 200, body
    assert ("manage-user", "PUT", f"/users/{sub}", {"email": "maria@roma.se"}) in fns.calls
    # the fake left Cognito's address as it was; the invite went to the sign-in's own address
    assert body["inviteResent"] is True                           # never signed in
    assert call("GET /platform/tenants/{tenantId}", {"tenantId": tenant})[1]["tenant"]["ownerEmail"] == "maria@roma.se"
    assert _audit(tenant)[0]["details"]["from"] == "owner@roma.se"


def test_resend_invite_for_staff(fns, tenant, aws):
    sub = _staff(tenant)
    status, body = call(f"POST {U}/resend-invite", {"tenantId": tenant, "userId": sub})
    # the fake invite made no Cognito user, so it is "not invited": the plain 409
    assert status == 409 and body["error"] == "already_signed_in_user"


def test_system_account_is_listed_and_untouchable(fns, tenant, aws):
    aws["ddb"].put_item(TableName="dev-user", Item={
        "PK": {"S": "USER#agent:loc-1"}, "SK": {"S": "PROFILE"}, "cognitoSub": {"S": "agent:loc-1"},
        "tenantId": {"S": tenant}, "role": {"S": "staff_user"}, "name": {"S": "Telefonassistent"},
        "status": {"S": "system"}, "locationId": {"S": LOC}})
    row = next(u for u in _users(tenant)["users"] if u["cognitoSub"] == "agent:loc-1")
    assert row["system"] is True and "invited" not in row
    for route, body in ((f"PATCH {U}", {"name": "X"}), (f"DELETE {U}", None), (f"POST {U}/disable", None)):
        status, out = call(route, {"tenantId": tenant, "userId": "agent:loc-1"}, body)
        assert status == 409 and out["error"] == "system_account"
    assert all(fn == "tenant-account" for fn, *_ in fns.calls)        # only the list read the permissions


def test_errors_say_who_acts(fns, tenant):
    fns.fail = (409, {"error": "user already exists"})
    status, body = call("POST /platform/tenants/{tenantId}/users", {"tenantId": tenant},
                        {"role": "staff_user", "email": "kim@roma.se", "name": "Kim", "phone": "0701234567", "locationId": LOC})
    assert status == 409 and body["fields"]["email"]
    fns.fail = (403, {"error": "tenant_inactive"})
    status, body = call("POST /platform/tenants/{tenantId}/users", {"tenantId": tenant},
                        {"role": "staff_user", "email": "k@roma.se", "name": "Kim", "phone": "0701234567", "locationId": LOC})
    assert status == 409 and body["error"] == "customer_not_active"
    status, body = call("POST /platform/tenants/{tenantId}/users", {"tenantId": tenant},
                        {"role": "staff_user", "email": "k@roma.se", "name": "Kim", "phone": "12", "locationId": LOC})
    assert status == 400 and "phone" in body["fields"]


def test_list_without_the_permissions_service_still_lists(aws, tenant):
    _owner(tenant, "owner@roma.se", "Maria")
    out = _users(tenant)
    assert out["access"] is None and out["users"][0]["invited"] is True


def _cognito_phone(aws, sub):
    import os
    attrs = aws["idp"].admin_get_user(UserPoolId=os.environ["TENANT_USER_POOL_ID"], Username=sub)["UserAttributes"]
    return next((a["Value"] for a in attrs if a["Name"] == "phone_number"), None)


def test_invite_owner_with_a_mobile_number(fns, tenant, aws):
    status, body = call("POST /platform/tenants/{tenantId}/users", {"tenantId": tenant},
                        {"role": "owner_user", "email": "anna@roma.se", "name": "Anna", "phone": "070-174 06 05"})
    assert status == 201, body
    sub = body["user"]["cognitoSub"]
    assert body["user"]["phone"] == "+46701740605"
    assert _cognito_phone(aws, sub) == "+46701740605"                # Cognito's phone_number
    row = next(u for u in _users(tenant)["users"] if u["cognitoSub"] == sub)
    assert row["phone"] == "+46701740605"                             # where the Users tab reads it


def test_invite_owner_without_a_number_still_works(fns, tenant, aws):
    sub = _owner(tenant, "anna@roma.se", "Anna")
    assert _cognito_phone(aws, sub) is None
    assert next(u for u in _users(tenant)["users"] if u["cognitoSub"] == sub).get("phone") is None


@pytest.mark.parametrize("raw", ["12", "+46 70", "070-123 45 67 89 01", "+46 0", "07x-123 45 67", "+4612345678901"])
def test_owner_phone_is_validated(fns, tenant, raw):
    status, body = call("POST /platform/tenants/{tenantId}/users", {"tenantId": tenant},
                        {"role": "owner_user", "email": "anna@roma.se", "name": "Anna", "phone": raw})
    assert status == 400 and "phone" in body["fields"], (raw, body)


@pytest.mark.parametrize("raw,e164", [("0701740605", "+46701740605"), ("+46 70 174 06 05", "+46701740605"),
                                      ("+46 070-174 06 05", "+46701740605"), ("0046 8 123 45 67", "+4681234567"),
                                      ("08-123 456 78", "+46812345678"), ("+358 40 123 4567", "+358401234567")])
def test_phone_normalised_to_e164(raw, e164):
    from app.users import _phone
    assert _phone(raw) == e164


def test_operator_edits_an_owners_mobile_number(fns, tenant):
    sub = _owner(tenant, "anna@roma.se", "Anna")
    status, body = call(f"PATCH {U}", {"tenantId": tenant, "userId": sub}, {"phone": "070 174 06 07"})
    assert status == 200, body
    assert ("manage-user", "PUT", f"/users/{sub}", {"phone": "+46701740607"}) in fns.calls
    assert body["user"]["phone"] == "+46701740607"
    entry = _audit(tenant)[0]
    assert entry["action"] == "user_updated" and entry["details"]["fields"] == ["phone"]
    status, body = call(f"PATCH {U}", {"tenantId": tenant, "userId": sub}, {"phone": "12"})
    assert status == 400 and "phone" in body["fields"]


def _onboarded_owner(aws, tenant, phone="070-174 06 08"):
    """What onboarding leaves: an owner row without phone, ownerPhone on the profile."""
    aws["ddb"].put_item(TableName="dev-user", Item={
        "PK": {"S": "USER#owner-1"}, "SK": {"S": "PROFILE"}, "cognitoSub": {"S": "owner-1"},
        "tenantId": {"S": tenant}, "role": {"S": "owner_user"}, "email": {"S": "maria@roma.se"},
        "name": {"S": "Maria"}, "status": {"S": "active"}})
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET ownerEmail = :e, ownerPhone = :p",
                           ExpressionAttributeValues={":e": {"S": "maria@roma.se"}, ":p": {"S": phone}})


def test_create_forms_owner_phone_reaches_the_onboarded_owner_once(fns, tenant, aws):
    _onboarded_owner(aws, tenant)
    row = next(u for u in _users(tenant)["users"] if u["cognitoSub"] == "owner-1")
    assert row["phone"] == "+46701740608"
    assert ("manage-user", "PUT", "/users/owner-1", {"phone": "+46701740608"}) in fns.calls
    # the owner removes it later in the admin: it is not put back
    aws["ddb"].update_item(TableName="dev-user", Key={"PK": {"S": "USER#owner-1"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="REMOVE phone")
    fns.calls.clear()
    assert next(u for u in _users(tenant)["users"] if u["cognitoSub"] == "owner-1").get("phone") is None
    assert not any(fn == "manage-user" for fn, *_ in fns.calls)


def test_owner_phone_sync_never_fails_the_list(fns, tenant, aws):
    _onboarded_owner(aws, tenant)
    fns.fail = (503, {"error": "boom"})
    status, body = call("GET /platform/tenants/{tenantId}/users", {"tenantId": tenant})
    assert status == 200 and body["users"][0].get("phone") is None
    fns.fail = None
    assert next(u for u in _users(tenant)["users"] if u["cognitoSub"] == "owner-1")["phone"] == "+46701740608"


def test_owner_phone_sync_skips_a_dev_twin(fns, tenant, aws):
    _onboarded_owner(aws, tenant, phone="+46705551234")            # a twin may carry prod's real number
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET siteKind = :k", ExpressionAttributeValues={":k": {"S": "prod-link"}})
    assert next(u for u in _users(tenant)["users"] if u["cognitoSub"] == "owner-1").get("phone") is None
    assert not any(fn == "manage-user" for fn, *_ in fns.calls)


def _tenant_row(aws, tenant):
    return aws["ddb"].get_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}})["Item"]


def _owner_phone(tenant):
    return next(u for u in _users(tenant)["users"] if u["cognitoSub"] == "owner-1").get("phone")


def test_owner_phone_copied_when_the_audit_write_fails(fns, tenant, aws, monkeypatch):
    """manage-user already has the number: the list still answers and the copy is done."""
    _onboarded_owner(aws, tenant)
    from app import users

    def no_audit(*a, **k):
        from botocore.exceptions import ClientError
        raise ClientError({"Error": {"Code": "ProvisionedThroughputExceededException"}}, "PutItem")

    monkeypatch.setattr(users, "write_audit", no_audit)
    status, body = call("GET /platform/tenants/{tenantId}/users", {"tenantId": tenant})
    assert status == 200 and body["users"][0]["phone"] == "+46701740608"
    assert _tenant_row(aws, tenant)["ownerPhoneSynced"] == {"BOOL": True}


def test_owner_phone_copy_gives_up_on_a_number_manage_user_refuses(fns, tenant, aws):
    _onboarded_owner(aws, tenant)
    fns.fail = (400, {"error": "invalid phone"})
    assert _owner_phone(tenant) is None
    row = _tenant_row(aws, tenant)
    assert row["ownerPhoneSynced"] == {"BOOL": True} and row["ownerPhoneSyncError"] == {"S": "validation_failed"}
    fns.calls.clear()
    _users(tenant)
    assert not any(fn == "manage-user" for fn, *_ in fns.calls)


def test_owner_phone_copy_gives_up_after_repeated_outages(fns, tenant, aws):
    from app.users import SYNC_TRIES
    _onboarded_owner(aws, tenant)
    fns.fail = (503, {"error": "boom"})
    for _ in range(SYNC_TRIES):
        _users(tenant)
    assert _tenant_row(aws, tenant)["ownerPhoneSyncError"] == {"S": "users_failed"}
    fns.calls.clear()
    _users(tenant)
    assert not any(fn == "manage-user" for fn, *_ in fns.calls)


def test_owner_phone_with_an_older_loose_value_is_not_retried(fns, tenant, aws):
    _onboarded_owner(aws, tenant, phone="12345678")              # the create form's old, looser rule
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET siteKind = :k", ExpressionAttributeValues={":k": {"S": "test"}})
    assert _owner_phone(tenant) is None
    assert _tenant_row(aws, tenant)["ownerPhoneSyncError"] == {"S": "invalid_number"}
    assert not any(fn == "manage-user" for fn, *_ in fns.calls)


def test_owner_phone_copied_by_one_list_at_a_time(fns, tenant, aws):
    """Another list holds the copy: this one leaves it (one PUT, one audit row)."""
    import time
    _onboarded_owner(aws, tenant)
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET ownerPhoneSyncClaim = :c",
                           ExpressionAttributeValues={":c": {"N": str(int(time.time()))}})
    assert _owner_phone(tenant) is None
    assert not any(fn == "manage-user" for fn, *_ in fns.calls)
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET ownerPhoneSyncClaim = :c",
                           ExpressionAttributeValues={":c": {"N": str(int(time.time()) - 600)}})
    assert _owner_phone(tenant) == "+46701740608"                 # a stale claim (a list that died) is taken over
    assert [a["action"] for a in _audit(tenant)].count("user_updated") == 1
    assert "ownerPhoneSyncClaim" not in _tenant_row(aws, tenant)


def test_owner_phone_in_dev_only_a_test_customers_or_a_fiction_number(fns, tenant, aws):
    """A twin not marked yet may carry prod's real number."""
    _onboarded_owner(aws, tenant, phone="070-555 12 34")
    assert _owner_phone(tenant) is None
    assert not any(fn == "manage-user" for fn, *_ in fns.calls)
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET siteKind = :k", ExpressionAttributeValues={":k": {"S": "test"}})
    assert _owner_phone(tenant) == "+46705551234"


def test_contact_owners_number_follows_onto_the_overview(fns, tenant, aws):
    """Once invited, the sign-in holds the owner's number; Owner phone shows it."""
    _onboarded_owner(aws, tenant)
    _users(tenant)
    status, body = call(f"PATCH {U}", {"tenantId": tenant, "userId": "owner-1"}, {"phone": "070-174 06 09"})
    assert status == 200, body
    assert _tenant_row(aws, tenant)["ownerPhone"] == {"S": "+46701740609"}
    # a second owner takes over as contact owner: the overview shows their number
    other = _owner(tenant, "anna@roma.se", "Anna")
    fns._set(other, phone="+46701740610")
    status, body = call(f"PATCH {U}", {"tenantId": tenant, "userId": "owner-1"}, {"role": "staff_user", "locationId": LOC})
    assert status == 200, body
    row = _tenant_row(aws, tenant)
    assert row["ownerEmail"] == {"S": "anna@roma.se"} and row["ownerPhone"] == {"S": "+46701740610"}


# --------------------------------------------- tokens a person already holds
def _revoked(aws, tenant):
    from app.core import from_ddb
    return (from_ddb(_tenant_row(aws, tenant)).get("revokedSubs") or {})


@pytest.mark.parametrize("route,body", [(f"POST {U}/disable", None), (f"DELETE {U}", None),
                                        (f"PATCH {U}", {"role": "owner_user"})])
def test_tokens_are_refused_before_the_account_changes(fns, tenant, aws, route, body):
    import time
    sub, seen = _staff(tenant), []
    real = fns.answer

    def answer(fn, c):
        if fn == "manage-user":
            seen.append(_revoked(aws, tenant).get(sub))
        return real(fn, c)

    fns.answer = answer
    before = int(time.time())
    assert call(route, {"tenantId": tenant, "userId": sub}, body)[0] == 200
    assert len(seen) == 1 and before <= seen[0] <= time.time()
    assert "revokedSubs" not in call("GET /platform/tenants/{tenantId}", {"tenantId": tenant})[1]["tenant"]


def test_a_failed_change_leaves_access_closed_and_old_entries_go(fns, tenant, aws):
    import time
    now = int(time.time())
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET revokedSubs = :r", ExpressionAttributeValues={
                               ":r": {"M": {"old": {"N": str(now - 3 * 3600)}, "recent": {"N": str(now - 3600)}}}})
    sub = _staff(tenant)
    fns.fail = (500, {"error": "boom"})
    assert call(f"POST {U}/disable", {"tenantId": tenant, "userId": sub})[0] == 502
    assert set(_revoked(aws, tenant)) == {"recent", sub}


def test_a_name_change_keeps_the_sessions(fns, tenant, aws):
    sub = _staff(tenant)
    assert call(f"PATCH {U}", {"tenantId": tenant, "userId": sub}, {"name": "Kim Berg"})[0] == 200
    assert _revoked(aws, tenant) == {}


# ------------------------------------------------- a change that stops halfway
def _fail_on(fns, function, method, path, answer):
    real = fns.answer
    fns.answer = lambda fn, c: answer if (fn, c["method"], c["path"]) == (function, method, path) else real(fn, c)


def _actions(tenant):
    return [a["action"] for a in _audit(tenant)]


def test_a_role_change_is_logged_when_the_email_after_it_is_taken(fns, tenant):
    sub = _staff(tenant)
    _fail_on(fns, "manage-user", "PUT", f"/users/{sub}", (409, {"error": "user already exists"}))
    status, body = call(f"PATCH {U}", {"tenantId": tenant, "userId": sub}, {"role": "owner_user", "email": "anna@roma.se"})
    assert status == 409 and body["error"] == "user_exists"
    entry = _audit(tenant)[0]
    assert entry["action"] == "user_role_changed" and "user_updated" not in _actions(tenant)
    assert entry["details"] == {"target": sub, "email": "kim@roma.se", "from": "staff_user", "to": "owner_user"}


def test_a_change_is_logged_when_the_permissions_fail(fns, tenant):
    _fail_on(fns, "tenant-account", "PATCH", "/tenant", (500, {"error": "boom"}))
    access = {"add": ["personal"], "remove": [], "version": 3}
    status, _ = call("POST /platform/tenants/{tenantId}/users", {"tenantId": tenant},
                     {"role": "staff_user", "email": "kim@roma.se", "name": "Kim", "phone": "070-123 45 67",
                      "locationId": LOC, "access": access})
    assert status == 502 and _audit(tenant)[0]["action"] == "user_invited"
    sub = _audit(tenant)[0]["details"]["target"]
    assert call(f"PATCH {U}", {"tenantId": tenant, "userId": sub}, {"name": "Kim Berg", "access": access})[0] == 502
    entry = _audit(tenant)[0]
    assert entry["action"] == "user_updated" and entry["details"]["fields"] == ["name"]
    assert call(f"PATCH {U}", {"tenantId": tenant, "userId": sub}, {"access": access})[0] == 502
    assert _audit(tenant)[0] == entry                                   # nothing changed, nothing logged


def test_every_change_is_logged_once(fns, tenant):
    sub = _staff(tenant)
    p = {"tenantId": tenant, "userId": sub}
    assert call(f"PATCH {U}", p, {"role": "owner_user"})[0] == 200
    assert _actions(tenant)[:2] == ["user_role_changed", "user_invited"]          # the role only: no user_updated
    _owner(tenant, "anna@roma.se", "Anna")
    assert call(f"PATCH {U}", p, {"role": "staff_user", "locationId": LOC, "name": "Kim Berg",
                                  "access": {"add": ["personal"], "remove": [], "version": 3}})[0] == 200
    assert _actions(tenant)[:3] == ["user_updated", "user_role_changed", "owner_invited"]
    details = _audit(tenant)[0]["details"]
    assert details["fields"] == ["name", "access"] and not {"roleFrom", "roleTo"} & set(details)


# ------------------------------------------------- who is told about an owner
@pytest.fixture
def sent(monkeypatch):
    from app import mail
    out = []
    monkeypatch.setattr(mail, "_send_one", lambda to, subject, body, template: out.append((to, subject, body)))
    return out


def _told(tenant, action):
    return next(a["details"] for a in _audit(tenant) if a["action"] == action).get("told")


def test_the_contact_owner_hears_about_a_new_owner_but_not_the_first(fns, tenant, sent):
    _owner(tenant, "owner@roma.se", "Maria")                          # the first one
    assert sent == [] and _told(tenant, "owner_invited") is None
    _owner(tenant, "luca@roma.se", "Luca")
    ((to, subject, body),) = sent
    assert to == "owner@roma.se" and subject == "Ny ägare i Booqy Admin"
    assert "Luca (luca@roma.se) är nu ägare av Pizzeria Roma" in body
    assert _told(tenant, "owner_invited") is True


def test_the_contact_owner_hears_about_staff_made_owner(fns, tenant, sent):
    sub = _staff(tenant)
    p = {"tenantId": tenant, "userId": sub}
    _owner(tenant, "owner@roma.se", "Maria")
    assert call(f"PATCH {U}", p, {"role": "owner_user"})[0] == 200
    assert [m[0] for m in sent] == ["owner@roma.se"] and "Kim (kim@roma.se)" in sent[0][2]
    assert _told(tenant, "user_role_changed") is True
    assert call(f"PATCH {U}", p, {"role": "staff_user", "locationId": LOC})[0] == 200
    assert len(sent) == 1 and _told(tenant, "user_role_changed") is None       # back to staff: nobody is mailed


def test_staff_made_the_first_owner_is_silent(fns, tenant, sent):
    assert call(f"PATCH {U}", {"tenantId": tenant, "userId": _staff(tenant)}, {"role": "owner_user"})[0] == 200
    assert sent == []


def test_an_owners_old_address_hears_about_the_new_one(fns, tenant, sent):
    sub, staff = _owner(tenant, "owner@roma.se", "Maria"), _staff(tenant)
    assert call(f"PATCH {U}", {"tenantId": tenant, "userId": sub}, {"email": "maria@roma.se"})[0] == 200
    ((to, _subject, body),) = sent
    assert to == "owner@roma.se" and "maria@roma.se" not in body
    assert _told(tenant, "user_updated") is True
    assert call(f"PATCH {U}", {"tenantId": tenant, "userId": staff}, {"email": "kim2@roma.se"})[0] == 200
    assert len(sent) == 1 and _told(tenant, "user_updated") is None            # staff: nobody is mailed


def test_a_mail_that_fails_never_stops_the_change(fns, tenant, monkeypatch):
    from app import mail

    def broken(*_a):
        raise RuntimeError("ses down")

    monkeypatch.setattr(mail, "_send_one", broken)
    first = _owner(tenant, "owner@roma.se", "Maria")
    _owner(tenant, "luca@roma.se", "Luca")
    assert _told(tenant, "owner_invited") is False
    assert call(f"PATCH {U}", {"tenantId": tenant, "userId": first}, {"email": "maria@roma.se"})[0] == 200
    assert _told(tenant, "user_updated") is False


def test_a_dev_twin_never_mails_the_prod_owner(fns, tenant, aws, sent):
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET twinOf = :t", ExpressionAttributeValues={":t": {"S": "prod-1"}})
    sub = _owner(tenant, "a@roma.se", "A")
    _owner(tenant, "b@roma.se", "B")
    assert call(f"PATCH {U}", {"tenantId": tenant, "userId": sub}, {"email": "c@roma.se"})[0] == 200
    assert sent == []


# ------------------------------------------- two-step login, the phone is lost
class _Cognito:
    """The real (moto) client, with two-step login on and the calls noted."""

    def __init__(self, idp, on=True):
        self.idp, self.on, self.calls = idp, on, []

    def __getattr__(self, name):
        return getattr(self.idp, name)

    def admin_get_user(self, **kw):
        return {**self.idp.admin_get_user(**kw), **({"UserMFASettingList": ["SOFTWARE_TOKEN_MFA"]} if self.on else {})}

    def admin_set_user_mfa_preference(self, **kw):
        self.calls.append(("mfa", kw))
        self.on = False

    def admin_user_global_sign_out(self, **kw):
        self.calls.append(("sign_out", kw))


@pytest.fixture
def cognito(aws, monkeypatch):
    fake = _Cognito(core.client("cognito-idp"))
    from app import users
    real = users.client
    monkeypatch.setattr(users, "client", lambda name: fake if name == "cognito-idp" else real(name))
    return fake


def test_the_list_says_who_has_two_step_login(fns, tenant, cognito):
    _owner(tenant, "owner@roma.se", "Maria")
    assert _users(tenant)["users"][0]["twoStep"] is True
    cognito.on = False
    assert _users(tenant)["users"][0]["twoStep"] is False


def test_reset_two_step_signs_out_logs_and_tells(fns, tenant, cognito, sent):
    sub = _owner(tenant, "owner@roma.se", "Maria")
    status, body = call(f"POST {U}/reset-two-step", {"tenantId": tenant, "userId": sub})
    assert status == 200 and body["user"]["twoStep"] is False
    pool = core.env("TENANT_USER_POOL_ID")
    assert cognito.calls == [
        ("sign_out", {"UserPoolId": pool, "Username": sub}),
        ("mfa", {"UserPoolId": pool, "Username": sub,
                 "SoftwareTokenMfaSettings": {"Enabled": False, "PreferredMfa": False}})]
    entry = _audit(tenant)[0]
    assert entry["action"] == "user_two_step_reset"
    assert entry["details"] == {"target": sub, "email": "owner@roma.se", "role": "owner_user", "told": True}
    ((to, subject, body),) = sent
    assert to == "owner@roma.se" and subject == "Tvåstegsinloggning avstängd i Booqy Admin"
    assert "Pizzeria Roma" in body and "svara på det här mejlet" in body
    # Tokens already handed out are refused by the restaurant's functions.
    assert sub in core.from_ddb(core.client("dynamodb").get_item(
        TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}})["Item"])["revokedSubs"]


def test_the_contact_owner_hears_about_a_reset_for_someone_else(fns, tenant, cognito, sent):
    _owner(tenant, "owner@roma.se", "Maria")
    luca = _owner(tenant, "luca@roma.se", "Luca")
    sent.clear()
    assert call(f"POST {U}/reset-two-step", {"tenantId": tenant, "userId": luca})[0] == 200
    assert sorted(m[0] for m in sent) == ["luca@roma.se", "owner@roma.se"]


@pytest.mark.parametrize(("why", "error"), [("disabled", "account_disabled"), ("off", "two_step_off")])
def test_reset_two_step_is_refused(fns, tenant, cognito, sent, why, error):
    _owner(tenant, "owner@roma.se", "Maria")
    luca = _owner(tenant, "luca@roma.se", "Luca")
    p = {"tenantId": tenant, "userId": luca}
    if why == "disabled":
        assert call(f"POST {U}/disable", p)[0] == 200
    else:
        cognito.on = False
    cognito.calls.clear()
    sent.clear()
    status, body = call(f"POST {U}/reset-two-step", p)
    assert (status, body["error"]) == (409, error)
    assert cognito.calls == [] and sent == [] and _audit(tenant)[0]["action"] != "user_two_step_reset"


def test_a_failed_sign_out_leaves_two_step_login_on_to_try_again(fns, tenant, cognito, sent, monkeypatch):
    sub = _owner(tenant, "owner@roma.se", "Maria")
    works = cognito.admin_user_global_sign_out

    def throttled(**kw):
        raise ClientError({"Error": {"Code": "TooManyRequestsException", "Message": "x"}}, "AdminUserGlobalSignOut")
    monkeypatch.setattr(cognito, "admin_user_global_sign_out", throttled, raising=False)
    assert call(f"POST {U}/reset-two-step", {"tenantId": tenant, "userId": sub})[0] >= 429
    assert cognito.on and cognito.calls == [] and sent == []
    monkeypatch.setattr(cognito, "admin_user_global_sign_out", works, raising=False)
    assert call(f"POST {U}/reset-two-step", {"tenantId": tenant, "userId": sub})[0] == 200
    assert not cognito.on


def test_reset_two_step_never_reaches_another_customers_account(fns, tenant, cognito):
    assert call(f"POST {U}/reset-two-step", {"tenantId": tenant, "userId": "someone-else"})[0] == 404
    assert cognito.calls == []


# ------------------------------------------------- the contact owner is never a disabled account
def _tenant(aws, tenant):
    from app.core import from_ddb
    return from_ddb(aws["ddb"].get_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}})["Item"])


def test_disabling_the_contact_owner_hands_on_to_the_other_owner(fns, aws, tenant):
    first, second = _owner(tenant, "owner@roma.se", "Maria Rossi"), _owner(tenant, "anna@roma.se", "Anna")
    assert _tenant(aws, tenant)["ownerEmail"] == "owner@roma.se"
    # someone else is disabled: the contact owner stays
    assert call(f"POST {U}/disable", {"tenantId": tenant, "userId": second})[0] == 200
    assert _tenant(aws, tenant)["ownerEmail"] == "owner@roma.se"
    assert call(f"POST {U}/enable", {"tenantId": tenant, "userId": second})[0] == 200
    status, body = call(f"POST {U}/disable", {"tenantId": tenant, "userId": first})
    assert status == 200 and body["user"]["status"] == "disabled" and body["getsInvoices"] is False
    profile = _tenant(aws, tenant)
    assert (profile["ownerEmail"], profile["ownerName"]) == ("anna@roma.se", "Anna")
    from app.billing import billing_email_of
    assert billing_email_of(profile) == "anna@roma.se"
    # enabled again: an owner, the contact stays with the other one
    assert call(f"POST {U}/enable", {"tenantId": tenant, "userId": first})[0] == 200
    assert _tenant(aws, tenant)["ownerEmail"] == "anna@roma.se"


@pytest.mark.parametrize("method,answer", [("POST", 200), ("DELETE", 200)])
def test_the_operator_hears_that_invoices_still_go_to_the_person(fns, aws, tenant, method, answer):
    first = _owner(tenant, "owner@roma.se", "Maria Rossi")
    _owner(tenant, "anna@roma.se", "Anna")
    assert call("PATCH /platform/tenants/{tenantId}", {"tenantId": tenant}, {"billingEmail": "Owner@Roma.se"})[0] == 200
    status, body = call(f"{method} {U}" + ("/disable" if method == "POST" else ""), {"tenantId": tenant, "userId": first})
    assert status == answer and body["getsInvoices"] is True
    profile = _tenant(aws, tenant)
    assert profile["ownerEmail"] == "anna@roma.se" and profile["billingEmail"].lower() == "owner@roma.se"      # never moved by itself
