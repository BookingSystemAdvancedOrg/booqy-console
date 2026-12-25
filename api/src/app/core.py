"""Shared plumbing: config, AWS clients, DynamoDB (de)serialisation, HTTP
responses, ids and audit rows. Everything else in this package builds on it."""

import base64
import json
import logging
import os
import re
import secrets
import time
from datetime import datetime, timezone
from decimal import Decimal
from zoneinfo import ZoneInfo

import boto3
from boto3.dynamodb.types import TypeDeserializer, TypeSerializer

log = logging.getLogger("platform-tenants")
log.setLevel(logging.INFO)

CENTS = Decimal("0.01")
STOCKHOLM = ZoneInfo("Europe/Stockholm")
# Object-store errors that mean "not there" (S3 answers 403 for a missing key without list rights).
S3_MISSING = frozenset({"404", "NoSuchKey", "NotFound", "403", "AccessDenied", "Forbidden"})
FORBIDDEN_OPERATOR = "Only Booqy operators can do this. Sign in with your operator account."
_SAFE_SUB = re.compile(r"[A-Za-z0-9_-]{1,128}")


# --------------------------------------------------------------------- config
def env(name: str, default: str | None = None) -> str:
    value = os.environ.get(name, default)
    if value is None:
        raise RuntimeError(f"missing environment variable {name}")
    return value


def tenant_table() -> str:
    return env("TENANT_TABLE_NAME")


def location_table() -> str:
    return env("LOCATION_TABLE_NAME")


def user_table() -> str:
    return env("USER_TABLE_NAME")


# -------------------------------------------------------------------- clients
_clients: dict = {}


def client(service: str):
    # Created lazily (and per service) so tests can patch AWS before first use
    # and warm invocations reuse connections.
    if service not in _clients:
        _clients[service] = boto3.client(service)
    return _clients[service]


def regional_client(service: str, region: str, **kwargs):
    """Like client(), pinned to a region - Route 53 Domains only exists in
    us-east-1, and presigned S3 URLs must name the bucket's own region."""
    key = (service, region)
    if key not in _clients:
        _clients[key] = boto3.client(service, region_name=region, **kwargs)
    return _clients[key]


def reset_clients() -> None:
    _clients.clear()


# ------------------------------------------------------------------- dynamodb
_ser, _de = TypeSerializer(), TypeDeserializer()


def to_ddb(item: dict) -> dict:
    """Plain dict -> DynamoDB attribute map. None values are dropped."""
    return {k: _ser.serialize(v) for k, v in item.items() if v is not None}


def to_ddb_value(value):
    return _ser.serialize(value)


def from_ddb(item: dict | None) -> dict | None:
    if item is None:
        return None
    return {k: _de.deserialize(v) for k, v in item.items()}


def query_all(**kwargs) -> list[dict]:
    """Query that follows LastEvaluatedKey - for the small, bounded result sets
    this API lists (tenants, a tenant's locations/users/domains)."""
    items, start = [], None
    while True:
        if start:
            kwargs["ExclusiveStartKey"] = start
        page = client("dynamodb").query(**kwargs)
        items.extend(from_ddb(i) for i in page.get("Items", []))
        start = page.get("LastEvaluatedKey")
        if not start:
            return items


def cancellation_codes(err) -> list[str]:
    """Per-item reasons of a TransactionCanceledException, in request order."""
    reasons = err.response.get("CancellationReasons") or []
    return [r.get("Code", "None") for r in reasons]


# ----------------------------------------------------------------------- http
class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str = "", **extra):
        super().__init__(message or code)
        self.status, self.code, self.message, self.extra = status, code, message, extra


def groups(claims: dict) -> set[str]:
    """The caller's Cognito groups. HTTP API JWT authorizers pass list claims as a string like "[a b]"."""
    raw = claims.get("cognito:groups") or ""
    if isinstance(raw, list):
        return set(raw)
    return {g.strip(" ,\"'") for g in raw.strip("[]").replace(",", " ").split() if g.strip(" ,\"'")}


def not_found(what: str = "We can't find this. It may have been removed. Reload the page.") -> ApiError:
    return ApiError(404, "not_found", what)


def _default(o):
    if isinstance(o, Decimal):
        return int(o) if o == o.to_integral_value() else float(o)
    if isinstance(o, set):
        return sorted(o)
    raise TypeError(f"not JSON serialisable: {type(o)}")


def respond(status: int, body) -> dict:
    if status == 204:
        return {"statusCode": 204, "headers": {"Cache-Control": "no-store"}, "body": ""}
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"},
        "body": json.dumps(body, default=_default),
    }


# Codes whose message carries a provider's or parser's own text (Stripe,
# Route 53, Step Functions, json): the caller gets this instead, the
# original goes to the log (handler.py logs it with the request id).
SAFE_MESSAGES = {
    "invalid_json": "Booqy couldn't read what the page sent. Reload the page and try again.",
    "stripe_error": "Stripe said no. Check the customer's Stripe account, then try again.",
    "stripe_unreachable": "Stripe didn't answer. Try again in a minute.",
    "registration_refused": "The domain couldn't be bought. Check the contact details and that the domain is "
                            "still free.",
    "transfer_refused": "The domain couldn't be moved. Check the transfer code and that the domain is unlocked "
                        "where it is now.",
    "dns_setup_failed": "Booqy couldn't set up the domain. Try again in a minute.",
    "workflow_start_failed": "Setting up the customer didn't start. Try again in a minute.",
    "site_repo_failed": "The website job didn't go through. Try again in a minute.",
}

# Customer statuses in words an operator reads in a sentence (tenant
# statuses: provisioning, provisioning_failed, active, suspended,
# offboarding, offboarded, purged).
STATUS_WORDS = {
    "provisioning": "still being set up",
    "provisioning_failed": "stuck in setup",
    "active": "active",
    "suspended": "paused",
    "offboarding": "being offboarded",
    "offboarded": "offboarded",
    "purged": "deleted",
}

# Offboarding and after: the customer's accounts, locations, printers and
# access are frozen. "purged" has no personal data left and gets none again.
LOCKED_STATUSES = ("offboarding", "offboarded", "purged")

# What the operator does next, per status.
STATUS_NEXT = {
    "provisioning": "Wait until setup has finished, then try again.",
    "provisioning_failed": "Press Retry setup first.",
    "suspended": "Press Resume customer first.",
    "offboarding": "Wait until offboarding has finished.",
    "offboarded": "Restore the customer first.",
    "purged": "Nothing more can be done for this customer.",
}


def status_words(status) -> str:
    return STATUS_WORDS.get(status or "", "in its current state")


def not_while(status) -> str:
    """'Not possible while the customer is paused. Press Resume customer first.'"""
    nxt = STATUS_NEXT.get(status or "", "Reload the page to see the customer's current state.")
    return f"Not possible while the customer is {status_words(status)}. {nxt}"


def _fallback_message(err: ApiError) -> str:
    """For an error raised with a code only (a feature's answer): never the bare code."""
    if err.status >= 500:
        return "Something broke on Booqy's side. Try again in a minute."
    if err.extra.get("fields"):
        return "A field needs a change. Fix the marked field and save again."
    return "This wasn't accepted. Check what you entered and try again."


def error_body(err: ApiError) -> dict:
    body = {"error": err.code, "message": SAFE_MESSAGES.get(err.code) or err.message or _fallback_message(err)}
    body.update(err.extra)
    return body


def parse_body(event: dict) -> dict:
    raw = event.get("body")
    if not raw:
        return {}
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8")
    try:
        # Decimal for every number: DynamoDB rejects floats.
        body = json.loads(raw, parse_float=Decimal)
    except json.JSONDecodeError as e:
        raise ApiError(400, "invalid_json", str(e)) from e
    if not isinstance(body, dict):
        raise ApiError(400, "invalid_json", "body must be a JSON object")
    return body


# ------------------------------------------------------------------ ids, time
_CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz"


def new_id() -> str:
    """Lowercase ULID (26 chars of [0-9a-z]): sortable by creation time, and
    safe as an S3 prefix and inside CloudFront / Step Functions names."""
    value = (int(time.time() * 1000) << 80) | secrets.randbits(80)
    out = []
    for _ in range(26):
        out.append(_CROCKFORD[value & 31])
        value >>= 5
    return "".join(reversed(out))


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# ---------------------------------------------------------------------- audit
def audit_put(tenant_id: str, action: str, actor: str, details: dict | None = None) -> dict:
    """A TransactItems entry that appends one AUDIT# row to the tenant."""
    at = now_iso()
    return {
        "Put": {
            "TableName": tenant_table(),
            "Item": to_ddb({
                "PK": f"TENANT#{tenant_id}",
                "SK": f"AUDIT#{at}#{new_id()}",
                "action": action,
                "by": actor,
                "at": at,
                "details": details or {},
            }),
        }
    }


def write_audit(tenant_id: str, action: str, actor: str, details: dict | None = None) -> dict:
    """Appends the row; the answer is its key, for add_to_audit."""
    put = audit_put(tenant_id, action, actor, details)["Put"]
    client("dynamodb").put_item(TableName=put["TableName"], Item=put["Item"])
    return {k: put["Item"][k] for k in ("PK", "SK")}


def add_to_audit(key: dict, **details) -> None:
    """What a later step of the same request adds to its own row. The row is
    written right after the change itself, so a step that fails never hides it."""
    client("dynamodb").update_item(
        TableName=tenant_table(), Key=key,
        UpdateExpression="SET " + ", ".join(f"details.#k{i} = :v{i}" for i in range(len(details))),
        ExpressionAttributeNames={f"#k{i}": k for i, k in enumerate(details)},
        ExpressionAttributeValues=to_ddb({f":v{i}": val for i, val in enumerate(details.values())}))


def audit_rows(tenant_id: str, limit: int, before: str | None = None) -> tuple[list[dict], str | None]:
    """The newest rows (older than the cursor `before`), and the cursor for
    the rows after them; None on the last page."""
    start = {"ExclusiveStartKey": {"PK": {"S": f"TENANT#{tenant_id}"}, "SK": {"S": before}}} if before else {}
    rows = [from_ddb(i) for i in client("dynamodb").query(
        TableName=tenant_table(), KeyConditionExpression="PK = :pk AND begins_with(SK, :a)",
        ExpressionAttributeValues={":pk": {"S": f"TENANT#{tenant_id}"}, ":a": {"S": "AUDIT#"}},
        ScanIndexForward=False, Limit=limit + 1, **start).get("Items", [])]
    return ([{k: r.get(k) for k in ("action", "by", "at", "details")} for r in rows[:limit]],
            rows[limit - 1]["SK"] if len(rows) > limit else None)


def is_safe_sub(sub) -> bool:
    return isinstance(sub, str) and bool(_SAFE_SUB.fullmatch(sub))


def operator_sub(req) -> str:
    """The signed-in operator's Cognito sub, or 403 when the token has none."""
    sub = (req.claims or {}).get("sub")
    if not is_safe_sub(sub):
        raise ApiError(403, "forbidden", FORBIDDEN_OPERATOR)
    return sub
