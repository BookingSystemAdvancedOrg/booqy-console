"""A customer's sign-in accounts (Cognito tenant pool + user table profile):
the Users tab, where operators manage every owner and staff account.

The first owner is created by the onboarding workflow from the email on the
create form. Everything else uses the restaurant admin's own rules: staff
invites, edits, role changes, disable, enable and removal go to the
manage-user function and a staff user's permissions to tenant-account, both
invoked directly as an owner of the restaurant (application
shared/console_invoke.py). This module adds what only Booqy decides: the last
active owner stays, the customer's contact owner (ownerEmail) follows the
accounts, inviting owners (also while suspended), resending invites, and
the audit rows on the Activity tab."""

import json
import time
from dataclasses import replace

from botocore.exceptions import ClientError

from . import validation as v
from .booqy_access import tell
from .core import (LOCKED_STATUSES, ApiError, add_to_audit, client, env, from_ddb, log, not_found, not_while, now_iso, tenant_table, to_ddb,
                   user_table, write_audit)
from .devtwin import is_twin
from .tenants import get_profile, tenant_users, tkey

OWNER = "owner_user"
STAFF = "staff_user"
SYSTEM_PREFIX = "agent:"            # the phone assistant's account (application shared/tenant.py)
PHONE_HELP = v.PHONE_HELP


def _sign_in(sub: str | None) -> dict:
    """invited: never signed in yet (temporary password unused). twoStep: the
    person turned on two-step login. A failed lookup only hides Resend invite
    and the reset, it never fails the list."""
    user = {}
    if sub:
        try:
            user = client("cognito-idp").admin_get_user(UserPoolId=env("TENANT_USER_POOL_ID"), Username=sub)
        except ClientError:
            pass
    return {"invited": user.get("UserStatus") == "FORCE_CHANGE_PASSWORD",
            "twoStep": "SOFTWARE_TOKEN_MFA" in (user.get("UserMFASettingList") or [])}


def _invited(sub: str | None) -> bool:
    return _sign_in(sub)["invited"]


def _system(u: dict) -> bool:
    """A feature's own account (the phone assistant): no sign-in, no email."""
    return str(u.get("cognitoSub") or "").startswith(SYSTEM_PREFIX) or u.get("status") == "system"


def _role(u: dict) -> str:
    return OWNER if u.get("role") == OWNER else STAFF        # manage-user writes "staff"


SYNC_TRIES = 5                      # manage-user outages before the copy gives up
SYNC_CLAIM_SECONDS = 120            # a list that died mid-copy frees it after this


def _sync_owner_phone(tenant_id: str, profile: dict, users: list[dict], actor: str) -> None:
    """The create form's Owner phone (PROFILE.ownerPhone) onto the owner
    onboarding invited: the workflow creates the sign-in with email and name
    only. Once per customer (ownerPhoneSynced), so a number the owner later
    removes in the admin is not put back; best effort, the list never fails.
    One list copies it: it claims the copy first (ownerPhoneSyncClaim), so
    two operators opening the tab at once make one change and one audit row.
    A number manage-user refuses (or keeps failing on) is given up on
    (ownerPhoneSyncError) instead of being retried on every list.
    Never on a dev twin: its ownerPhone may be the prod owner's real number,
    the twin's seed gives its team login a fiction one (devtwin.OWNER_PHONE).
    In dev only a test customer's or a fiction number is copied, so a twin
    that isn't marked yet can't leak one either."""
    if profile.get("ownerPhoneSynced") or not profile.get("ownerPhone") or profile.get("status") != "active":
        return
    from .devtwin import fiction_phone, is_dev
    if is_twin(profile) or is_dev() and profile.get("siteKind") != "test" and not fiction_phone(profile["ownerPhone"]):
        return
    email = (profile.get("ownerEmail") or "").lower()
    owner = next((u for u in users if _role(u) == OWNER and not _system(u)
                  and (u.get("email") or "").lower() == email), None)
    if owner is None:
        return
    if owner.get("phone"):
        _sync_done(tenant_id)                 # already has one (the admin or the Users tab set it)
        return
    try:
        phone = _phone(profile["ownerPhone"])
    except ApiError:
        _sync_done(tenant_id, "invalid_number")   # an older loose value: the operator adds it on the tab
        return
    if not _sync_claim(tenant_id):
        return                                # another list is copying it right now
    try:
        _call("MANAGE_USER_FUNCTION_ARN", tenant_id, actor, "PUT", f"/users/{owner['cognitoSub']}", {"phone": phone})
    except ApiError as e:
        tries = int(profile.get("ownerPhoneSyncTries") or 0) + 1
        if e.status < 500 or tries >= SYNC_TRIES:
            _sync_done(tenant_id, e.code)
        else:
            _sync_release(tenant_id, tries)
        log.info(json.dumps({"ownerPhoneSync": tenant_id, "status": e.status, "tries": tries}))
        return
    owner["phone"] = phone
    try:
        write_audit(tenant_id, "user_updated", actor, {"target": owner["cognitoSub"], "email": owner.get("email"),
                                                       "fields": ["phone"], "from": "ownerPhone"})
    except ClientError:                       # the number is set: keep the change in the log instead
        log.exception(json.dumps({"auditLost": "user_updated", "tenantId": tenant_id, "target": owner["cognitoSub"],
                                  "by": actor, "fields": ["phone"], "from": "ownerPhone"}))
    _sync_done(tenant_id)


def _sync_update(tenant_id: str, expr: str, values: dict, condition: str = "attribute_exists(PK)") -> bool:
    try:
        client("dynamodb").update_item(TableName=tenant_table(), Key=tkey(tenant_id), ConditionExpression=condition,
                                       UpdateExpression=expr, ExpressionAttributeValues=to_ddb(values))
        return True
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            log.info("owner phone copy state of %s not written", tenant_id)
        return False


def _sync_claim(tenant_id: str) -> bool:
    now = time.time()
    return _sync_update(
        tenant_id, "SET ownerPhoneSyncClaim = :now",
        {":now": int(now), ":stale": int(now) - SYNC_CLAIM_SECONDS},
        "attribute_exists(PK) AND attribute_not_exists(ownerPhoneSynced)"
        " AND (attribute_not_exists(ownerPhoneSyncClaim) OR ownerPhoneSyncClaim < :stale)")


def _sync_release(tenant_id: str, tries: int) -> None:
    _sync_update(tenant_id, "SET ownerPhoneSyncTries = :n REMOVE ownerPhoneSyncClaim", {":n": tries})


def _sync_done(tenant_id: str, error: str | None = None) -> None:
    if error:
        _sync_update(tenant_id, "SET ownerPhoneSynced = :t, ownerPhoneSyncError = :e REMOVE ownerPhoneSyncClaim",
                     {":t": True, ":e": error})
    else:
        _sync_update(tenant_id, "SET ownerPhoneSynced = :t REMOVE ownerPhoneSyncClaim", {":t": True})


def list_users(req) -> tuple[int, dict]:
    tenant_id = req.path["tenantId"]
    profile = get_profile(tenant_id)
    users = tenant_users(tenant_id)
    _sync_owner_phone(tenant_id, profile, users, req.actor)
    rows = []
    for u in users:
        row = {k: u.get(k) for k in ("cognitoSub", "email", "name", "phone", "status", "locationId", "createdAt")}
        row["role"] = _role(u)
        if _system(u):
            row["system"] = True
        else:                                   # a few dozen at most: one AdminGetUser each
            row.update(_sign_in(u.get("cognitoSub")))
        rows.append(row)
    access = None
    if profile.get("status") == "active":
        try:
            access = _call("TENANT_ACCOUNT_FUNCTION_ARN", tenant_id, req.actor, "GET", "/tenant").get("staffAccess")
        except ApiError:
            access = None                       # the list still shows; the permissions say they can't load
    return 200, {"users": sorted(rows, key=lambda u: (bool(u.get("system")), u["role"] != OWNER,
                                                      (u.get("name") or u.get("email") or "").lower())),
                 "access": access}


def _contact_owner(tenant_id: str, profile: dict, sub: str | None, email: str) -> str | None:
    """Who hears that `email` becomes an owner: the contact owner as they are
    before the change. None for a restaurant's first owner, for the contact
    owner's own account and on a dev twin (a prod owner's address may be left
    on it)."""
    contact = (profile.get("ownerEmail") or "").lower()
    if is_twin(profile) or contact == email.lower() or not _other_active_owners(tenant_id, sub):
        return None
    return contact


NOT_YOU = ("Stämmer det behöver ni inte göra något. Känner ni inte igen det: svara på det här mejlet så hjälper vi "
           "er direkt.")


def _tell_new_owner(tenant_id: str, profile: dict, to: str, name: str, email: str) -> bool:
    restaurant = profile.get("name") or "er restaurang"
    return tell(tenant_id, to, "Ny ägare i Booqy Admin", (
        f"Hej!\n\n{name or email} ({email}) är nu ägare av {restaurant} i Booqy Admin.\n\n"
        "En ägare kan se och ändra allt, även betalningar och personal. Ni ser alla ägare under Personal i Booqy "
        f"Admin.\n\n{NOT_YOU}"))


def _tell_old_address(tenant_id: str, profile: dict, to: str) -> bool:
    restaurant = profile.get("name") or "er restaurang"
    return tell(tenant_id, to, "Er e-postadress i Booqy Admin är bytt", (
        f"Hej!\n\nÄgarkontot för {restaurant} i Booqy Admin har fått en ny e-postadress. Den här adressen går inte "
        f"längre att logga in med.\n\n{NOT_YOU}"))


def _tell_two_step_reset(tenant_id: str, profile: dict, to: str, email: str) -> bool:
    restaurant = profile.get("name") or "er restaurang"
    return tell(tenant_id, to, "Tvåstegsinloggning avstängd i Booqy Admin", (
        f"Hej!\n\nBooqy har stängt av tvåstegsinloggningen för {email} hos {restaurant} och loggat ut kontot överallt. "
        "Nästa inloggning görs med bara lösenordet. Slå gärna på tvåstegsinloggning igen under Mitt konto i Booqy "
        f"Admin.\n\n{NOT_YOU}"))


def invite_owner(req) -> tuple[int, dict]:
    """An owner sign-in; the mobile number is optional (owners need none to
    sign in) and goes to Cognito's phone_number and the profile row, where
    the Users tab and the admin's Personal page read it."""
    tenant_id = req.path["tenantId"]
    f = v.Fields(req.body)
    email = f.email("email", required=True)
    name = f.text("name", required=True, max_len=100)
    raw_phone = f.text("phone", max_len=30)
    f.done()
    phone = _phone(raw_phone)
    profile = get_profile(tenant_id)
    if profile.get("status") in LOCKED_STATUSES:
        raise ApiError(409, "invalid_status", not_while(profile['status']), currentStatus=profile["status"])
    contact = _contact_owner(tenant_id, profile, None, email)

    idp, pool = client("cognito-idp"), env("TENANT_USER_POOL_ID")
    try:
        user = idp.admin_create_user(
            UserPoolId=pool, Username=email, DesiredDeliveryMediums=["EMAIL"],
            UserAttributes=[{"Name": "email", "Value": email}, {"Name": "email_verified", "Value": "true"},
                            {"Name": "name", "Value": name}, {"Name": "custom:tenant_id", "Value": tenant_id},
                            *([{"Name": "phone_number", "Value": phone}] if phone else [])],
        )["User"]
        sub = next(a["Value"] for a in user["Attributes"] if a["Name"] == "sub")
    except idp.exceptions.UsernameExistsException as e:
        # custom:tenant_id is immutable - an existing account can't be moved
        # to another restaurant, so this needs a different email.
        sub = _half_made(tenant_id, email)
        if not sub:
            raise ApiError(409, "user_exists", "This email is already used. Use another email.",
                           fields={"email": "Already used. Use another email."}) from e
        if profile.get("status") != "suspended":
            idp.admin_enable_user(UserPoolId=pool, Username=sub)
    idp.admin_add_user_to_group(UserPoolId=pool, Username=sub, GroupName=env("OWNER_GROUP_NAME"))
    if profile.get("status") == "suspended":
        # A suspended customer's users can't sign in; resume enables this one
        # too (its profile says active).
        idp.admin_disable_user(UserPoolId=pool, Username=sub)
    try:
        client("dynamodb").put_item(
            TableName=user_table(), ConditionExpression="attribute_not_exists(PK)",
            Item=to_ddb({"PK": f"USER#{sub}", "SK": "PROFILE", "cognitoSub": sub, "tenantId": tenant_id,
                         "role": "owner_user", "email": email, "name": name, "status": "active",
                         **({"phone": phone} if phone else {}),
                         "createdBy": req.actor, "createdAt": now_iso()}))
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
    audit = write_audit(tenant_id, "owner_invited", req.actor, {"email": email, **({"phone": True} if phone else {})})
    if contact:
        add_to_audit(audit, told=_tell_new_owner(tenant_id, profile, contact, name, email))
    return 201, {"user": {"cognitoSub": sub, "email": email, "name": name, "role": "owner_user", "status": "active",
                          **({"phone": phone} if phone else {})}}


def _half_made(tenant_id: str, email: str) -> str | None:
    """An invite that stopped after the sign-in was made: this customer's
    account with no user row yet. It is finished instead of refused. An
    account with a row (any role) is never touched."""
    user = client("cognito-idp").admin_get_user(UserPoolId=env("TENANT_USER_POOL_ID"), Username=email)
    attrs = {a["Name"]: a["Value"] for a in user.get("UserAttributes", [])}
    if attrs.get("custom:tenant_id") != tenant_id or not attrs.get("sub"):
        return None
    row = client("dynamodb").get_item(TableName=user_table(), ConsistentRead=True,
                                      Key={"PK": {"S": f"USER#{attrs['sub']}"}, "SK": {"S": "PROFILE"}})
    return None if row.get("Item") else attrs["sub"]


# ------------------------------------------------- the admin's own functions
def _call(env_name: str, tenant_id: str, actor: str, method: str, path: str, body: dict | None = None) -> dict:
    """manage-user or tenant-account, as an owner of the restaurant
    (shared/console_invoke.py), with their answers turned into console errors."""
    payload = {"booqyConsole": {"operator": actor, "tenantId": tenant_id, "method": method, "path": path,
                                **({"body": body} if body is not None else {})}}
    try:
        response = client("lambda").invoke(FunctionName=env(env_name), InvocationType="RequestResponse",
                                           Payload=json.dumps(payload).encode("utf-8"))
        result = json.loads(response["Payload"].read() or b"null")
    except Exception as e:  # noqa: BLE001 - timeout, throttling, no permission: Booqy's side
        log.exception("%s %s %s failed", env_name, method, path)
        raise ApiError(503, "users_unavailable", "Booqy's user service didn't answer. Try again in a minute.") from e
    if response.get("FunctionError") or not isinstance(result, dict):
        log.error(json.dumps({"usersCallError": path, "function": env_name}))
        raise ApiError(503, "users_unavailable", "Booqy's user service didn't answer. Try again in a minute.")
    status = int(result.get("statusCode") or 500)
    out = json.loads(result.get("body") or "null") if result.get("body") else {}
    if status < 400:
        return out if isinstance(out, dict) else {}
    raise _error(status, (out or {}).get("error") if isinstance(out, dict) else None, path)


def _error(status: int, error, path: str) -> ApiError:
    text = str(error or "")
    log.info(json.dumps({"usersCallStatus": status, "error": text[:200], "path": path}))
    if status == 409 and text == "user already exists":
        return ApiError(409, "user_exists", "This email is already used. Use another email.",
                        fields={"email": "Already used. Use another email."})
    if status == 409 and text == "changed_retry":
        return ApiError(409, "conflict", "Someone changed the permissions just now. Reload the page and try again.")
    if status == 404:
        return not_found("We can't find this account. It may have been removed. Reload the page.")
    if status == 403 and text in ("tenant_inactive", "no_tenant"):
        return ApiError(409, "customer_not_active",
                        "Staff can only be changed while the customer is active. Resume the customer first.")
    if status == 400:
        for field, words, message in (
                ("phone", ("phone",), PHONE_HELP),
                ("email", ("email",), "This email looks wrong. Write it like anna@restaurang.se."),
                ("locationId", ("locationid", "location"), "Pick one of the customer's locations."),
                ("name", ("name",), "Write a name.")):
            if any(w in text.lower() for w in words):
                return ApiError(400, "validation_failed", message, fields={field: message})
        return ApiError(400, "validation_failed", "Something in the form isn't accepted. Check the fields and try again.")
    # 403 forbidden, 409 inconsistent record, 5xx: nothing the operator can fix here.
    return ApiError(502, "users_failed", "Booqy's user service refused this. Reload the page and try again.")


# --------------------------------------------------------------- the account
def _account(tenant_id: str, sub: str) -> dict:
    """The profile row; 404 for someone else's, 409 for a system account."""
    item = from_ddb(client("dynamodb").get_item(
        TableName=user_table(), Key={"PK": {"S": f"USER#{sub}"}, "SK": {"S": "PROFILE"}},
        ConsistentRead=True).get("Item"))
    if not item or item.get("tenantId") != tenant_id:
        raise not_found("We can't find this account. It may have been removed. Reload the page.")
    if _system(item):
        raise ApiError(409, "system_account",
                       "This is the phone assistant's own account. It has no sign-in and follows the phone "
                       "assistant: the restaurant turns it on or off on the Telefon page in the admin app.")
    return item


def _unlocked(profile: dict) -> None:
    if profile.get("status") in LOCKED_STATUSES:
        raise ApiError(409, "invalid_status", not_while(profile["status"]), currentStatus=profile["status"])


def _other_active_owners(tenant_id: str, sub: str | None) -> list[dict]:
    return sorted((u for u in tenant_users(tenant_id)
                   if u.get("role") == OWNER and u.get("cognitoSub") != sub and (u.get("status") or "active") == "active"),
                  key=lambda u: u.get("createdAt") or "")


def _guard_last_owner(tenant_id: str, account: dict, doing: str) -> list[dict]:
    """The restaurant always keeps one active owner. Returns the others."""
    others = _other_active_owners(tenant_id, account["cognitoSub"])
    if account.get("role") == OWNER and (account.get("status") or "active") == "active" and not others:
        raise ApiError(409, "last_owner",
                       f"This is the restaurant's only active owner. Invite another owner first, then {doing} this one.")
    return others


_KEEP = object()


def _set_primary(tenant_id: str, actor: str, email: str, name: str, phone=_KEEP) -> None:
    """The customer's contact owner (ownerEmail: invoices, news) follows the
    account, and so does Owner phone on the Overview when the account's
    number is given (None removes it): the sign-in is where it is changed
    once the owner is invited, the profile only shows it."""
    sets, values = ["ownerEmail = :e", "ownerName = :n", "updatedAt = :now", "updatedBy = :by"], \
        {":e": email, ":n": name, ":now": now_iso(), ":by": actor}
    removes = []
    if phone is not _KEEP:
        sets.append("ownerPhoneSynced = :t")
        values[":t"] = True
        if phone:
            sets.append("ownerPhone = :p")
            values[":p"] = phone
        else:
            removes.append("ownerPhone")
    client("dynamodb").update_item(
        TableName=tenant_table(), Key=tkey(tenant_id), ConditionExpression="attribute_exists(PK)",
        UpdateExpression="SET " + ", ".join(sets) + (" REMOVE " + ", ".join(removes) if removes else ""),
        ExpressionAttributeValues=to_ddb(values))


def _hand_on_primary(tenant_id: str, actor: str, profile: dict, account: dict, others: list[dict]) -> None:
    if others and (profile.get("ownerEmail") or "").lower() == (account.get("email") or "").lower():
        _set_primary(tenant_id, actor, others[0]["email"], others[0].get("name") or "", others[0].get("phone"))


def _gets_invoices(profile: dict, account: dict) -> bool:
    """The customer's own billing email is this person's: it is never moved
    by itself (it may be a shared mailbox), so the operator is told."""
    email = (account.get("email") or "").lower()
    return bool(email) and (profile.get("billingEmail") or "").lower() == email


def _phone(value) -> str | None:
    """The admin's format (E.164), validation.mobile_e164's rule."""
    try:
        return v.mobile_e164(value)
    except ValueError as e:
        raise ApiError(400, "validation_failed", PHONE_HELP, fields={"phone": PHONE_HELP}) from e


def _areas(f: v.Fields, field: str) -> dict | None:
    """A staff user's own permissions: {"add": [...], "remove": [...], "version": n};
    the areas themselves are checked by tenant-account (shared/staff_access.py)."""
    raw = f.data.get(field)
    if raw is None:
        return None
    ok = isinstance(raw, dict) and all(isinstance(raw.get(k, []), list) and all(isinstance(a, str) for a in raw.get(k, []))
                                       for k in ("add", "remove")) and isinstance(raw.get("version"), int)
    if not ok:
        f.fail(field, "Pick the permissions again.")
        return None
    return {"add": raw.get("add", []), "remove": raw.get("remove", []), "version": raw["version"]}


def _set_access(tenant_id: str, actor: str, sub: str, access: dict | None) -> None:
    """access None: this person's own changes are cleared (back to the group's)."""
    if access is None:
        current = _call("TENANT_ACCOUNT_FUNCTION_ARN", tenant_id, actor, "GET", "/tenant").get("staffAccess") or {}
        if sub not in (current.get("users") or {}):
            return
        version, entry = current.get("version") or 0, None
    else:
        version, entry = access["version"], {"add": access["add"], "remove": access["remove"]}
    _call("TENANT_ACCOUNT_FUNCTION_ARN", tenant_id, actor, "PATCH", "/tenant",
          {"staffAccess": {"version": version, "users": {sub: entry}}})


def _row(sub: str, tenant_id: str) -> dict:
    u = _account(tenant_id, sub)
    return {**{k: u.get(k) for k in ("cognitoSub", "email", "name", "phone", "status", "locationId", "createdAt")},
            "role": _role(u), **_sign_in(sub)}


# ------------------------------------------------------------------- routes
def create_user(req) -> tuple[int, dict]:
    """POST .../users: an owner (as invite_owner) or a staff user (manage-user)."""
    role = (req.body or {}).get("role")
    if role == OWNER:
        body = {k: val for k, val in (req.body or {}).items() if k in ("email", "name", "phone")}
        return invite_owner(replace(req, body=body))
    tenant_id = req.path["tenantId"]
    f = v.Fields({k: val for k, val in (req.body or {}).items() if k != "role"})
    if role != STAFF:
        f.fail("role", "Pick Owner or Staff.")
    email = f.email("email", required=True)
    name = f.text("name", required=True, max_len=100)
    raw_phone = f.text("phone", required=True, max_len=30)
    location_id = f.text("locationId", required=True, max_len=64)
    access = _areas(f, "access")
    f.done()
    profile = get_profile(tenant_id)
    _unlocked(profile)
    phone = _phone(raw_phone)
    user = _call("MANAGE_USER_FUNCTION_ARN", tenant_id, req.actor, "POST", "/users/invite",
                 {"name": name, "email": email, "phone": phone, "group": STAFF, "locationId": location_id})
    sub = user["cognitoSub"]
    write_audit(tenant_id, "user_invited", req.actor, {"target": sub, "email": email, "role": STAFF,
                                                        "locationId": location_id})
    if access and (access["add"] or access["remove"]):
        _set_access(tenant_id, req.actor, sub, access)
    return 201, {"user": _row(sub, tenant_id)}


def update_user(req) -> tuple[int, dict]:
    tenant_id, sub = req.path["tenantId"], req.path["userId"]
    f = v.Fields(req.body)
    name = f.text("name", max_len=100)
    email = f.email("email")
    raw_phone = f.text("phone", max_len=30)
    role = f.text("role", max_len=20)
    location_id = f.text("locationId", max_len=64)
    access = _areas(f, "access")
    if role is not None and role not in (OWNER, STAFF):
        f.fail("role", "Pick Owner or Staff.")
    f.done()
    phone = _phone(raw_phone)
    profile = get_profile(tenant_id)
    _unlocked(profile)
    account = _account(tenant_id, sub)
    old_role, old_email, old_name = _role(account), (account.get("email") or "").lower(), account.get("name") or ""
    new_role = role if role and role != old_role else None

    if new_role:
        others = _guard_last_owner(tenant_id, account, "make staff of") if new_role == STAFF else []
        if new_role == STAFF and not (location_id or account.get("locationId")):
            raise ApiError(400, "validation_failed", "Pick the location this staff user works at.",
                           fields={"locationId": "Pick a location."})
        contact = _contact_owner(tenant_id, profile, sub, old_email) if new_role == OWNER else None
        _revoke_tokens(tenant_id, sub)
        _call("MANAGE_USER_FUNCTION_ARN", tenant_id, req.actor, "PUT", f"/users/{sub}/group",
              {"group": new_role, "locationId": (location_id or account.get("locationId") or "") if new_role == STAFF else ""})
        audit = write_audit(tenant_id, "user_role_changed", req.actor,
                            {"target": sub, "email": old_email, "from": old_role, "to": new_role})
        if contact:
            add_to_audit(audit, told=_tell_new_owner(tenant_id, profile, contact, old_name, old_email))
        if new_role == OWNER:
            _set_access(tenant_id, req.actor, sub, None)       # an owner has every area
        else:
            _hand_on_primary(tenant_id, req.actor, profile, account, others)

    final_role = new_role or old_role
    profile_patch = {}
    if name is not None and name != old_name:
        profile_patch["name"] = name
    if email and email != old_email:
        profile_patch["email"] = email
    if phone is not None and phone != (account.get("phone") or ""):
        profile_patch["phone"] = phone
    if final_role == STAFF and not new_role and location_id and location_id != account.get("locationId"):
        profile_patch["locationId"] = location_id
    if profile_patch:
        _call("MANAGE_USER_FUNCTION_ARN", tenant_id, req.actor, "PUT", f"/users/{sub}", profile_patch)
    final_email = profile_patch.get("email", old_email)
    details = {"target": sub, "email": final_email, "fields": sorted(profile_patch)}
    if "email" in profile_patch:
        details.update({"from": old_email, "to": final_email})
    audit = write_audit(tenant_id, "user_updated", req.actor, details) if profile_patch else None
    if "email" in profile_patch and OWNER in (old_role, final_role) and not is_twin(profile):
        add_to_audit(audit, told=_tell_old_address(tenant_id, profile, old_email))

    if access is not None and final_role == STAFF:
        _set_access(tenant_id, req.actor, sub, access)
        fields = [*sorted(profile_patch), "access"]
        if audit:
            add_to_audit(audit, fields=fields)
        else:
            audit = write_audit(tenant_id, "user_updated", req.actor, {**details, "fields": fields})
    if not new_role and not audit:
        raise ApiError(400, "validation_failed", "Nothing was changed. Change a field, then save.")

    if final_role == OWNER and {"email", "name", "phone"} & set(profile_patch) \
            and (profile.get("ownerEmail") or "").lower() == old_email:
        _set_primary(tenant_id, req.actor, final_email, profile_patch.get("name", old_name),
                     profile_patch.get("phone", account.get("phone")))
    resent = False
    if "email" in profile_patch and _invited(sub):
        # The temporary password went to the old address: send it to the new one.
        resent = _resend(sub)
    if resent:
        add_to_audit(audit, inviteResent=True)
    return 200, {"user": _row(sub, tenant_id), "inviteResent": resent}


def _resend(sub: str) -> bool:
    """A new temporary password to the sign-in's current address (read from
    Cognito, so an email change made a moment ago is the one used)."""
    idp, pool = client("cognito-idp"), env("TENANT_USER_POOL_ID")
    try:
        user = idp.admin_get_user(UserPoolId=pool, Username=sub)
    except idp.exceptions.UserNotFoundException:
        return False
    email = next((a["Value"] for a in user.get("UserAttributes", []) if a["Name"] == "email"), None)
    if not email:
        return False
    idp.admin_create_user(UserPoolId=pool, Username=email, MessageAction="RESEND", DesiredDeliveryMediums=["EMAIL"])
    return True


# Access tokens live one hour, so an older entry stops nothing.
REVOKED_KEEP_SECONDS = 2 * 60 * 60


def _revoke_tokens(tenant_id: str, sub: str) -> None:
    """Refuse the access tokens this person already holds: `revokedSubs.<sub>`
    = now on the PROFILE row, which the restaurant functions compare with the
    token's issue time (application shared/tenant.py revoke_tokens, the same
    format). Before the Cognito change, so a failure there leaves access
    closed; a new sign-in is not affected."""
    ddb, key = client("dynamodb"), {"TableName": tenant_table(), "Key": tkey(tenant_id)}
    now = int(time.time())
    revoked = get_profile(tenant_id).get("revokedSubs")
    if revoked is None:
        ddb.update_item(**key, UpdateExpression="SET revokedSubs = if_not_exists(revokedSubs, :empty)",
                        ConditionExpression="attribute_exists(PK)", ExpressionAttributeValues=to_ddb({":empty": {}}))
    ddb.update_item(**key, UpdateExpression="SET revokedSubs.#sub = :now", ConditionExpression="attribute_exists(PK)",
                    ExpressionAttributeNames={"#sub": sub}, ExpressionAttributeValues=to_ddb({":now": now}))
    old = [(s, at) for s, at in (revoked or {}).items() if s != sub and at < now - REVOKED_KEEP_SECONDS][:25]
    if not old:
        return
    try:
        ddb.update_item(
            **key, UpdateExpression="REMOVE " + ", ".join(f"revokedSubs.#s{i}" for i in range(len(old))),
            # Unchanged since the read: someone revoked again meanwhile stays revoked.
            ConditionExpression=" AND ".join(f"revokedSubs.#s{i} = :at{i}" for i in range(len(old))),
            ExpressionAttributeNames={f"#s{i}": s for i, (s, _) in enumerate(old)},
            ExpressionAttributeValues=to_ddb({f":at{i}": at for i, (_, at) in enumerate(old)}))
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise


def _sign_out(sub: str) -> None:
    idp = client("cognito-idp")
    try:
        idp.admin_user_global_sign_out(UserPoolId=env("TENANT_USER_POOL_ID"), Username=sub)
    except ClientError:
        log.info("sign-out of %s skipped", sub)


def disable_user(req) -> tuple[int, dict]:
    tenant_id, sub = req.path["tenantId"], req.path["userId"]
    profile = get_profile(tenant_id)
    _unlocked(profile)
    account = _account(tenant_id, sub)
    others = _guard_last_owner(tenant_id, account, "disable")
    _revoke_tokens(tenant_id, sub)
    _call("MANAGE_USER_FUNCTION_ARN", tenant_id, req.actor, "POST", f"/users/{sub}/deactivate")
    _sign_out(sub)                                   # end open sessions now, not when the token runs out
    if _role(account) == OWNER:
        _hand_on_primary(tenant_id, req.actor, profile, account, others)
    write_audit(tenant_id, "user_disabled", req.actor, {"target": sub, "email": account.get("email"), "role": _role(account)})
    return 200, {"user": _row(sub, tenant_id), "getsInvoices": _gets_invoices(profile, account)}


def enable_user(req) -> tuple[int, dict]:
    tenant_id, sub = req.path["tenantId"], req.path["userId"]
    profile = get_profile(tenant_id)
    _unlocked(profile)
    account = _account(tenant_id, sub)
    _call("MANAGE_USER_FUNCTION_ARN", tenant_id, req.actor, "POST", f"/users/{sub}/reactivate")
    write_audit(tenant_id, "user_enabled", req.actor, {"target": sub, "email": account.get("email"), "role": _role(account)})
    return 200, {"user": _row(sub, tenant_id)}


def reset_two_step(req) -> tuple[int, dict]:
    """The way back in for someone who lost the phone with the authenticator
    app: two-step login goes off and every session ends, so the next sign-in
    needs only the password. The person and the contact owner are told, in
    case it was not they who asked."""
    tenant_id, sub = req.path["tenantId"], req.path["userId"]
    profile = get_profile(tenant_id)
    _unlocked(profile)
    account = _account(tenant_id, sub)
    if (account.get("status") or "active") != "active":
        raise ApiError(409, "account_disabled", "This account is disabled. Enable it first, then reset two-step login.")
    if not _sign_in(sub)["twoStep"]:
        raise ApiError(409, "two_step_off", "Two-step login isn't on for this account. Reload the page.")
    _revoke_tokens(tenant_id, sub)
    # Signed out first, and a failure stops here: two-step login is then still
    # on, the button still there, and nothing was turned off without a trace.
    idp, who = client("cognito-idp"), {"UserPoolId": env("TENANT_USER_POOL_ID"), "Username": sub}
    idp.admin_user_global_sign_out(**who)
    idp.admin_set_user_mfa_preference(**who, SoftwareTokenMfaSettings={"Enabled": False, "PreferredMfa": False})
    email = (account.get("email") or "").lower()
    audit = write_audit(tenant_id, "user_two_step_reset", req.actor,
                        {"target": sub, "email": account.get("email"), "role": _role(account)})
    if not is_twin(profile):
        to = sorted({email, (profile.get("ownerEmail") or "").lower()} - {""})
        add_to_audit(audit, told=all([_tell_two_step_reset(tenant_id, profile, address, email) for address in to]))
    return 200, {"user": _row(sub, tenant_id)}


def delete_user(req) -> tuple[int, dict]:
    tenant_id, sub = req.path["tenantId"], req.path["userId"]
    profile = get_profile(tenant_id)
    _unlocked(profile)
    account = _account(tenant_id, sub)
    others = _guard_last_owner(tenant_id, account, "remove")
    _revoke_tokens(tenant_id, sub)
    _sign_out(sub)
    # manage-user deletes the sign-in, the profile row and their pictures.
    _call("MANAGE_USER_FUNCTION_ARN", tenant_id, req.actor, "DELETE", f"/users/{sub}")
    if _role(account) == STAFF and profile.get("status") == "active":
        try:
            _set_access(tenant_id, req.actor, sub, None)
        except ApiError:
            log.info("permissions of removed user %s left for later", sub)   # unused without the account
    if _role(account) == OWNER:
        _hand_on_primary(tenant_id, req.actor, profile, account, others)
    write_audit(tenant_id, "user_removed", req.actor, {"target": sub, "email": account.get("email"),
                                                        "name": account.get("name"), "role": _role(account)})
    return 200, {"deleted": sub, "getsInvoices": _gets_invoices(profile, account)}


def resend_invite(req) -> tuple[int, dict]:
    tenant_id, sub = req.path["tenantId"], req.path["userId"]
    _unlocked(get_profile(tenant_id))
    account = _account(tenant_id, sub)
    if not _invited(sub):
        raise ApiError(409, "already_signed_in_user",
                       "This person has already signed in. They reset their password with "
                       "Glömt lösenord on the admin sign-in page.")
    if not _resend(sub):
        raise not_found("We can't find this account's sign-in. Reload the page.")
    write_audit(tenant_id, "user_invite_resent", req.actor, {"target": sub, "email": account["email"]})
    return 200, {"resent": sub}
