"""Booqy super users: support access to a restaurant's admin
(application/docs/SUPER-ACCESS.md).

A platform owner adds an operator as super user of a restaurant (a grant). To
get in, that operator, and only they, opens a session: a single-use account in
the restaurant pool (group super_user, never owner or staff, no user table
row) with a random temporary password, handed to the admin app in a link's
fragment. The admin replaces the password at once, so the link works once and
nobody ever knows the password. Getting a link takes an operator session, so
Booqy's mandatory operator MFA covers it.

Grants and sessions live on the tenant PROFILE row (`booqyAccess`), which
every restaurant function reads strongly consistent for a super request, so
removing a grant or session, or its expiry, works on the next request.

Money is never open to a super user; that is enforced by the restaurant
functions (application shared/super_access.py), not here.
"""

import base64
import json
import secrets
import string
from datetime import datetime, timedelta, timezone

from botocore.exceptions import ClientError

from . import domain_mail, operators, validation as v
from .core import (LOCKED_STATUSES, ApiError, client, env, from_ddb, log, new_id, not_found, now_iso, query_all, tenant_table,
                   to_ddb_value, write_audit)
from .tenants import get_profile, tkey

ACCOUNT_DOMAIN = "support.booqy.invalid"      # a reserved TLD: the address can never receive mail
DEFAULT_HOURS, MAX_HOURS = 2, 8
MAX_SESSIONS = 20
LOG_ROWS = 100


def access_log_table() -> str:
    return tenant_table() + "-access-log"


def _pool() -> str:
    return env("TENANT_USER_POOL_ID")


def _group() -> str:
    return env("SUPER_GROUP_NAME", "super_user")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(at: datetime) -> str:
    return at.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _parse(value) -> datetime | None:
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None


def _live(session: dict, at: datetime) -> bool:
    expires = _parse(session.get("expiresAt"))
    return bool(expires and expires > at)


def _block(profile: dict) -> dict:
    raw = profile.get("booqyAccess") or {}
    return {"version": int(raw.get("version") or 0), "grants": dict(raw.get("grants") or {}),
            "sessions": dict(raw.get("sessions") or {})}


def _write(tenant_id: str, block: dict) -> None:
    """Stores the block if nobody changed it since it was read."""
    seen = block["version"]
    block = {**block, "version": seen + 1}
    try:
        client("dynamodb").update_item(
            TableName=tenant_table(), Key=tkey(tenant_id),
            UpdateExpression="SET booqyAccess = :b",
            ConditionExpression="attribute_exists(PK) AND (attribute_not_exists(booqyAccess) OR booqyAccess.version = :v)",
            ExpressionAttributeValues={":b": to_ddb_value(block), ":v": to_ddb_value(seen)})
    except ClientError as e:
        if e.response["Error"]["Code"] == "ConditionalCheckFailedException":
            raise ApiError(409, "changed_retry", "Booqy access changed just now. Try again.") from e
        raise


def _close_account(sub: str) -> None:
    """Disable a session's account and end its sign-in. The session row is
    already gone, which is what refuses the token; this stops new tokens."""
    idp = client("cognito-idp")
    for call in (idp.admin_disable_user, idp.admin_user_global_sign_out):
        try:
            call(UserPoolId=_pool(), Username=sub)
        except idp.exceptions.UserNotFoundException:
            return
        except ClientError:
            log.exception(json.dumps({"supportAccountNotClosed": sub}))


def _drop_sessions(block: dict, keep) -> list[str]:
    gone = [sub for sub, s in block["sessions"].items() if not keep(sub, s)]
    for sub in gone:
        del block["sessions"][sub]
    return gone


def _apply(tenant_id: str, profile: dict, change) -> dict:
    """Reads, prunes expired sessions, applies `change(block)`, writes, then
    closes the accounts of every session that went away."""
    block = _block(profile)
    now = _now()
    gone = _drop_sessions(block, lambda _s, session: _live(session, now))
    change(block)
    before = set(_block(profile)["sessions"])
    gone = sorted(set(gone) | (before - set(block["sessions"])))
    _write(tenant_id, block)
    for sub in gone:
        _close_account(sub)
    return block


def _operator(username: str) -> dict:
    op = operators._get(username)
    if not op["enabled"]:
        raise ApiError(409, "operator_disabled", "This operator is disabled. Enable the operator first.")
    return op


def _log_rows(tenant_id: str) -> list[dict]:
    page = client("dynamodb").query(
        TableName=access_log_table(), KeyConditionExpression="PK = :pk",
        ExpressionAttributeValues={":pk": {"S": f"TENANT#{tenant_id}"}}, ScanIndexForward=False, Limit=LOG_ROWS)
    keys = ("at", "operator", "name", "method", "routeKey", "path", "outcome", "reason")
    return [{k: row.get(k) for k in keys} for row in (from_ddb(i) for i in page.get("Items", []))]


def _view(profile: dict, req) -> dict:
    block = _block(profile)
    now = _now()
    known = {u["username"]: u for u in operators._operators()}
    grants = [{"operator": name, "name": (known.get(name) or {}).get("name") or g.get("name") or name,
               "email": (known.get(name) or {}).get("email"), "grantedBy": g.get("grantedBy"),
               "grantedAt": g.get("grantedAt")} for name, g in block["grants"].items()]
    sessions = [{"sessionId": sub, **{k: s.get(k) for k in ("operator", "name", "reason", "openedAt", "expiresAt")}}
                for sub, s in block["sessions"].items() if _live(s, now)]
    can_manage = operators.is_owner(req)
    addable = [{"operator": u["username"], "name": u["name"] or u["email"], "email": u["email"]}
               for u in known.values() if u["enabled"] and u["username"] not in block["grants"]] if can_manage else []
    return {"me": req.actor, "canManage": can_manage,
            "grants": sorted(grants, key=lambda g: (g["name"] or "").lower()),
            "sessions": sorted(sessions, key=lambda s: s["openedAt"] or "", reverse=True),
            "addable": sorted(addable, key=lambda a: (a["name"] or "").lower())}


def get_access(req) -> tuple[int, dict]:
    tenant_id = req.path["tenantId"]
    return 200, {**_view(get_profile(tenant_id), req), "log": _log_rows(tenant_id)}


def tell(tenant_id: str, to: str | None, subject: str, body: str) -> bool:
    """One Swedish e-mail about who gets into the restaurant's admin. False
    when there is no address or it failed: the change it is about stands."""
    if not to:
        return False
    from . import mail
    try:
        mail._send_one(to, subject, body, mail._load_template())
    except Exception as e:  # noqa: BLE001 - the change stands; the admin shows it too
        log.warning("access mail to tenant %s failed: %s", tenant_id, type(e).__name__)
        return False
    return True


def _tell_restaurant(tenant_id: str, profile: dict, name: str) -> bool:
    restaurant = profile.get("name") or "er restaurang"
    return tell(tenant_id, domain_mail.recipient(profile), "Booqy-personal har fått supportåtkomst", (
        f"Hej!\n\n{name} på Booqy kan nu öppna {restaurant} i Booqy Admin för support och inställningar.\n\n"
        "Åtkomsten är personlig, tidsbegränsad varje gång och loggas. Betalningar, ekonomi och presentkort "
        "går inte att se eller ändra.\n\nNi ser vem som har åtkomst och vad som gjorts under Inställningar, "
        "Booqy-åtkomst."))


def add_grant(req) -> tuple[int, dict]:
    tenant_id = req.path["tenantId"]
    operators._owner_only(req, "Only an owner can add a Booqy super user. Ask an owner to do it.")
    f = v.Fields(req.body)
    username = f.text("operator", required=True, max_len=128)
    f.done()
    profile = get_profile(tenant_id)
    if profile.get("status") in LOCKED_STATUSES:
        raise ApiError(409, "invalid_status", "This customer is being closed. Booqy access can't be added.",
                       currentStatus=profile.get("status"))
    op = _operator(username)
    if username in _block(profile)["grants"]:
        raise ApiError(409, "exists", "This operator already has access.")
    name = op["name"] or op["email"] or username

    def change(block):
        block["grants"][username] = {"name": name, "grantedBy": req.actor, "grantedAt": now_iso()}

    _apply(tenant_id, profile, change)
    write_audit(tenant_id, "booqy_access_granted", req.actor, {"operator": username, "name": name})
    told = _tell_restaurant(tenant_id, profile, name)
    return 201, {**_view(get_profile(tenant_id), req), "restaurantTold": told}


def remove_grant(req) -> tuple[int, dict]:
    tenant_id, username = req.path["tenantId"], req.path["operator"]
    if username != req.actor:
        operators._owner_only(req, "Only an owner can remove another operator's access. Ask an owner to do it.")
    profile = get_profile(tenant_id)
    if username not in _block(profile)["grants"]:
        raise not_found("This operator has no access here. Reload the page.")

    def change(block):
        del block["grants"][username]
        _drop_sessions(block, lambda _s, s: s.get("operator") != username)

    _apply(tenant_id, profile, change)
    write_audit(tenant_id, "booqy_access_removed", req.actor, {"operator": username})
    return 200, _view(get_profile(tenant_id), req)


def _temporary_password() -> str:
    """Meets the restaurant pool's policy; replaced by the admin at first use."""
    alphabet = string.ascii_letters + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(40)) + "aA1!"


def open_session(req) -> tuple[int, dict]:
    tenant_id = req.path["tenantId"]
    f = v.Fields(req.body)
    reason = f.text("reason", required=True, max_len=200)
    f.done()
    hours = req.body.get("hours", DEFAULT_HOURS)
    if not isinstance(hours, int) or isinstance(hours, bool) or not 1 <= hours <= MAX_HOURS:
        raise ApiError(400, "invalid", f"Choose 1 to {MAX_HOURS} hours.", fields={"hours": f"1 to {MAX_HOURS}."})
    profile = get_profile(tenant_id)
    if profile.get("status") != "active":
        raise ApiError(409, "invalid_status", "The admin app only opens for an active customer.",
                       currentStatus=profile.get("status"))
    block = _block(profile)
    if req.actor not in block["grants"]:
        raise ApiError(403, "not_granted", "You aren't a super user here. Ask an owner to add you.")
    base = (env("ADMIN_APP_URL", "") or "").rstrip("/")
    if not base:
        raise ApiError(503, "admin_url_missing", "The admin app address isn't set up. This is a Booqy fault.")
    name = block["grants"][req.actor].get("name") or req.actor

    idp, pool = client("cognito-idp"), _pool()
    username, password = f"s-{new_id().lower()}-{secrets.token_hex(4)}@{ACCOUNT_DOMAIN}", _temporary_password()
    user = idp.admin_create_user(
        UserPoolId=pool, Username=username, TemporaryPassword=password, MessageAction="SUPPRESS",
        UserAttributes=[{"Name": "email", "Value": username}, {"Name": "email_verified", "Value": "false"},
                        {"Name": "name", "Value": f"Booqy support ({name})"[:100]},
                        {"Name": "custom:tenant_id", "Value": tenant_id}])["User"]
    sub = next(a["Value"] for a in user["Attributes"] if a["Name"] == "sub")
    expires = _iso(_now() + timedelta(hours=hours))
    try:
        idp.admin_add_user_to_group(UserPoolId=pool, Username=sub, GroupName=_group())

        def change(current):
            if req.actor not in current["grants"]:
                raise ApiError(403, "not_granted", "Your access was just removed.")
            # one open session per operator: a new link replaces the old one
            _drop_sessions(current, lambda _s, s: s.get("operator") != req.actor)
            if len(current["sessions"]) >= MAX_SESSIONS:
                raise ApiError(409, "too_many", "Too many open Booqy sessions here. Close one first.")
            current["sessions"][sub] = {"operator": req.actor, "name": name, "reason": reason,
                                        "openedAt": now_iso(), "expiresAt": expires}

        _apply(tenant_id, get_profile(tenant_id), change)
    except Exception:
        _close_account(sub)
        raise
    write_audit(tenant_id, "booqy_access_opened", req.actor,
                {"sessionId": sub, "reason": reason, "hours": hours})
    fragment = base64.urlsafe_b64encode(json.dumps({"u": username, "p": password}).encode()).decode().rstrip("=")
    # The link holds a one-time password: it is answered once and never logged.
    return 201, {"sessionId": sub, "expiresAt": expires, "link": f"{base}/support#{fragment}"}


def close_session(req) -> tuple[int, dict]:
    tenant_id, sub = req.path["tenantId"], req.path["sessionId"]
    profile = get_profile(tenant_id)
    session = _block(profile)["sessions"].get(sub)
    if not session:
        raise not_found("This session has already ended. Reload the page.")
    if session.get("operator") != req.actor:
        operators._owner_only(req, "Only an owner can end another operator's session. Ask an owner to do it.")

    def change(block):
        block["sessions"].pop(sub, None)

    _apply(tenant_id, profile, change)
    write_audit(tenant_id, "booqy_access_closed", req.actor, {"sessionId": sub, "operator": session.get("operator")})
    return 200, _view(get_profile(tenant_id), req)


def remove_operator(username: str, actor: str) -> int:
    """An operator was disabled or deleted: every grant and open session of
    theirs goes. Returns how many restaurants it touched."""
    rows = query_all(TableName=tenant_table(), IndexName="GSI1", KeyConditionExpression="GSI1PK = :p",
                     ExpressionAttributeValues={":p": {"S": "TENANT"}})
    touched = 0
    for profile in rows:
        block = _block(profile)
        if username not in block["grants"] and \
                all(s.get("operator") != username for s in block["sessions"].values()):
            continue
        tenant_id = profile["PK"].split("#", 1)[1]

        def change(current):
            current["grants"].pop(username, None)
            _drop_sessions(current, lambda _s, s: s.get("operator") != username)

        _apply(tenant_id, get_profile(tenant_id), change)
        write_audit(tenant_id, "booqy_access_removed", actor, {"operator": username, "because": "operator_off"})
        touched += 1
    return touched


ROUTES = {
    "GET /platform/tenants/{tenantId}/booqy-access": get_access,
    "POST /platform/tenants/{tenantId}/booqy-access/grants": add_grant,
    "DELETE /platform/tenants/{tenantId}/booqy-access/grants/{operator}": remove_grant,
    "POST /platform/tenants/{tenantId}/booqy-access/sessions": open_session,
    "DELETE /platform/tenants/{tenantId}/booqy-access/sessions/{sessionId}": close_session,
}
