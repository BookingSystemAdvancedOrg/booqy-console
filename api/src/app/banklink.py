"""The company account fetched from SEB by itself, through Enable Banking (the
licensed company between Booqy and the bank). The operator approves with BankID
at SEB; Booqy can only read. Booked charges go into the same month rows and the
same monthly PDF as the statement import (bank.py).

Only booked rows count, in kronor. A card payment the bank lists in another
currency gets the kronor the account's balance moved by, and is refused when the
balances don't prove it. A month never mixes sources: a whole
statement wins over fetched rows, and fetched rows never remove a charge that is
already saved. A month is whole only when fetched after it ended. When the bank
prints a balance on every row, the rows must add up, else nothing is saved.

The Drive secret also holds {bank_app_id, bank_private_key} (filled in by the
owner at Enable Banking's registration). Neither is ever logged or returned, nor
is the session id.

Rows in the finance table:
    COSTREPORT / BANKAUTH#<sub>  the operator's pending approval: hash of the
                                 state (single use, 10 minutes)
    COSTREPORT / BANKLINK        session, until, accounts [{uid, last4}],
                                 account (uid), synced (epoch), fetched, ended,
                                 error, alertedMonth

No routes of its own (drive.py, body {bank: true}):
    connect -> {url}, callback {code, state}, disconnect,
    upload (fetch now; {auto: true} from the page, {account: <n>} picks one)
"""

import base64
import hashlib
import json
import re
import secrets
import textwrap
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation

from botocore.exceptions import BotoCoreError, ClientError

from . import bank, drive
from . import cost_report as reports
from .core import ApiError, client, env, log, now_iso, operator_sub, to_ddb

API = "https://api.enablebanking.com"
HTTP_TIMEOUT = 8
DEADLINE = 16                   # for one fetch's calls; API Gateway cuts a request at 29 s
MAX_PAGES = 50
CONSENT = 180 * 86400           # the longest the law allows; a bank may allow less
WARN_DAYS = 14
REST = 6 * 3600                 # banks allow about four fetches a day when nobody is there
HISTORY_DAYS = 89               # what a bank shows when it won't give more
MONTHS_BACK = 3                 # earlier than the current one
ENDED = {"EXPIRED_SESSION", "CLOSED_SESSION", "REVOKED_SESSION", "SESSION_DOES_NOT_EXIST"}
CENT = Decimal("0.01")

# code -> what happened and who does what
ERRORS = {
    "bank_demo": "Demo: only prod connects to SEB.",
    "bank_not_configured": "The bank connection isn't set up. The account owner adds the Enable Banking values in AWS "
                           "Secrets Manager.",
    "bank_state_invalid": "That approval is too old or was already used. Press Connect SEB again.",
    "bank_connect_failed": "SEB didn't approve. Press Connect SEB and approve with BankID.",
    "bank_seb_missing": "Booqy's fault: Enable Banking lists no SEB for companies.",
    "bank_no_sek_account": "SEB shared no account in kronor. Press Connect SEB and pick the company account.",
    "bank_not_connected": "SEB isn't connected. Press Connect SEB.",
    "bank_pick_account": "Pick the company account first.",
    "bank_consent_ended": "The consent at SEB ended. Press Connect SEB again.",
    "bank_rate_limited": "SEB allows only a few fetches a day. Booqy fetches again later.",
    "bank_unreachable": "SEB didn't answer. Booqy fetches again later, or press Fetch now later.",
    "bank_key_refused": "Enable Banking refuses Booqy's key. The account owner checks the app ID and the private key.",
    "bank_link_mismatch": "SEB's rows don't add up with its balance or with what was saved, so nothing was saved. "
                          "Drop the statement instead.",
    "bank_link_currency": "SEB sent a row that isn't in kronor, so nothing was saved. Drop the statement instead.",
    "bank_link_data": "Booqy's fault: SEB sent a row Booqy can't read, so nothing was saved. Drop the statement "
                      "instead.",
    "bank_link_failed": "Booqy's fault: the bank connection failed.",
}
TRANSIENT = {"bank_rate_limited", "bank_unreachable", "drive_unreachable"}     # nobody has to act


class BankError(Exception):
    def __init__(self, code: str, detail: str = ""):
        super().__init__(f"{code} {detail}".strip())
        self.code, self.detail = code, detail


def _refused(e: BankError) -> ApiError:
    status = {"bank_rate_limited": 429, "bank_consent_ended": 409}.get(e.code, 502)
    return ApiError(status, e.code, ERRORS[e.code])


def _error(code: str, status: int = 409) -> ApiError:
    return ApiError(status, code, ERRORS[code])


# --- Enable Banking ---------------------------------------------------------------

def _http(method: str, url: str, headers: dict, data: bytes | None = None,
          timeout: float = HTTP_TIMEOUT) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=data, method=method, headers={"User-Agent": "booqy-console", **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 - fixed https host
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except (urllib.error.URLError, OSError) as e:
        raise BankError("bank_unreachable", type(e).__name__) from e


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _token(secret: dict) -> str:
    """A short-lived JWT, signed (RS256) with the application's private key."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    now = int(time.time())
    head = {"typ": "JWT", "alg": "RS256", "kid": str(secret["bank_app_id"]).strip()}
    claims = {"iss": "enablebanking.com", "aud": "api.enablebanking.com", "iat": now, "exp": now + 600}
    signed = ".".join(_b64(json.dumps(part).encode("utf-8")) for part in (head, claims))
    try:
        # A pasted key may have lost its line breaks (a one-line field), so they are made anew.
        label, body = re.search(r"-----BEGIN ([A-Z ]+)-----(.*?)-----END \1-----",
                                str(secret["bank_private_key"]).replace("\\n", "\n"), re.DOTALL).groups()
        pem = "\n".join([f"-----BEGIN {label}-----", *textwrap.wrap("".join(body.split()), 64),
                         f"-----END {label}-----", ""])
        key = serialization.load_pem_private_key(pem.encode("ascii"), None)
        signature = key.sign(signed.encode("ascii"), padding.PKCS1v15(), hashes.SHA256())
    except Exception as e:                   # never the key in an error or a log
        raise BankError("bank_key_refused", type(e).__name__) from None
    return f"{signed}.{_b64(signature)}"


def _ask(secret: dict, method: str, path: str, body: dict | None = None, timeout: float = HTTP_TIMEOUT) -> dict:
    headers = {"Authorization": f"Bearer {_token(secret)}", "Content-Type": "application/json",
               "Accept": "application/json"}
    status, raw = _http(method, API + path, headers,
                        None if body is None else json.dumps(body).encode("utf-8"), timeout)
    answer = drive._json(raw)
    if 200 <= status < 300:
        return answer
    reason = str(answer.get("error") or "")
    reason = reason if re.fullmatch(r"[A-Z_]{1,60}", reason) else str(status)     # a code, never their text
    if reason in ENDED or (method == "DELETE" and status == 404):
        raise BankError("bank_consent_ended", reason)
    if reason == "ASPSP_RATE_LIMIT_EXCEEDED" or status == 429:
        raise BankError("bank_rate_limited", reason)
    if reason == "WRONG_TRANSACTIONS_PERIOD":
        raise BankError("bank_link_failed", reason)
    if reason.startswith("ASPSP_") or status >= 500:
        raise BankError("bank_unreachable", reason)
    if status in (401, 403):
        raise BankError("bank_key_refused", reason)
    raise BankError("bank_link_failed", reason)


def _close(secret: dict, session: str) -> None:
    try:
        _ask(secret, "DELETE", f"/sessions/{urllib.parse.quote(session, safe='')}")
    except BankError as e:
        if e.code != "bank_consent_ended":
            raise


# --- the link ----------------------------------------------------------------------

def _configured(secret: dict) -> bool:
    return bool(secret.get("bank_app_id") and secret.get("bank_private_key") and drive._redirect_uri())


def _ready() -> dict:
    if not drive.uploads_here():
        raise _error("bank_demo")
    secret = drive._secret_value()
    if not _configured(secret):
        raise _error("bank_not_configured")
    return secret


def _redirect_url() -> str:
    return f"{drive._redirect_uri()}/bank"


def _until(row: dict) -> datetime:
    try:
        until = datetime.fromisoformat(row.get("until") or "")
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)
    return until if until.tzinfo else until.replace(tzinfo=timezone.utc)


def _ended(row: dict) -> bool:
    return bool(row.get("ended")) or _until(row) <= datetime.now(timezone.utc)


def status() -> dict:
    """What the console shows. Never the session, an account id or a key."""
    if not drive.uploads_here():
        return {"state": "demo"}
    if not _configured(drive._secret_value()):
        return {"state": "not_configured"}
    row = drive._get("BANKLINK")
    if not row.get("session"):
        return {"state": "disconnected"}
    until = _until(row).astimezone(reports.STOCKHOLM).date()
    chosen = next((a for a in row["accounts"] if a["uid"] == row.get("account")), None)
    state = "ended" if _ended(row) else "connected" if chosen else "pick"
    error = row.get("error") if state == "connected" else None
    return {
        "state": state,
        "until": until.isoformat(),
        "soon": state != "ended" and (until - reports.today()).days <= WARN_DAYS,
        "account": chosen["last4"] if chosen else None,
        "accounts": [{"id": i, "last4": a["last4"]} for i, a in enumerate(row["accounts"])] if state == "pick" else [],
        "fetched": row.get("fetched"),
        "due": state == "connected" and int(row.get("synced") or 0) <= time.time() - REST,
        "error": {"code": error["code"], "message": ERRORS.get(error["code"], ERRORS["bank_link_failed"])}
        if error else None,
    }


def _seb(banks: list) -> dict:
    """SEB's entry for companies in Enable Banking's list."""
    business = [b for b in banks if "business" in (b.get("psu_types") or ["business"])]
    named = [b for b in business if str(b.get("name", "")).upper() == "SEB"] or \
        [b for b in business if re.search(r"\bSEB\b", str(b.get("name", "")))]
    if len(named) != 1:
        raise BankError("bank_seb_missing", f"{len(named)} entries")
    return named[0]


def connect(req):
    sub = operator_sub(req)
    secret = _ready()
    try:
        query = urllib.parse.urlencode({"country": "SE", "psu_type": "business", "service": "AIS"})
        found = _seb(_ask(secret, "GET", f"/aspsps?{query}").get("aspsps") or [])
        seconds = min(CONSENT, int(found.get("maximum_consent_validity") or CONSENT)) - 60
        until = (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat(timespec="seconds")
        state = secrets.token_urlsafe(32)
        client("dynamodb").put_item(TableName=reports.finance_table(), Item=to_ddb({
            "PK": reports.PK, "SK": f"BANKAUTH#{sub}", "stateHash": hashlib.sha256(state.encode()).hexdigest(),
            "until": until, "expiresAt": int(time.time()) + drive.STATE_SECONDS}))
        answer = _ask(secret, "POST", "/auth", {
            "access": {"valid_until": until}, "aspsp": {"name": found["name"], "country": "SE"}, "state": state,
            "redirect_url": _redirect_url(), "psu_type": "business", "language": "en"})
        if not str(answer.get("url", "")).startswith("https://"):
            raise BankError("bank_link_failed", "no https url")
    except BankError as e:
        log.warning("bank connect failed: %s %s", e.code, e.detail)
        raise _refused(e) from e
    return 200, {"url": answer["url"]}


def _account(account: dict) -> dict:
    number = account.get("account_id") or {}
    text = str(number.get("iban") or (number.get("other") or {}).get("identification") or "")
    return {"uid": account["uid"], "last4": re.sub(r"\D", "", text)[-4:]}


def callback(req):
    """Back from SEB. The state works once, for the operator who started."""
    sub = operator_sub(req)
    secret = _ready()
    code, state = (req.body or {}).get("code"), (req.body or {}).get("state")
    expired = _error("bank_state_invalid", 400)
    if not isinstance(code, str) or not isinstance(state, str) or not 0 < len(code) <= 2048 or len(state) > 200:
        raise expired
    pending = drive._get(f"BANKAUTH#{sub}")
    if not drive._claim(f"BANKAUTH#{sub}", "REMOVE stateHash", "stateHash = :h AND expiresAt > :now",
                        {":h": hashlib.sha256(state.encode()).hexdigest(), ":now": int(time.time())}):
        raise expired
    try:
        session = _ask(secret, "POST", "/sessions", {"code": code})
    except BankError as e:
        log.warning("bank connect failed: %s %s", e.code, e.detail)
        raise (_error("bank_connect_failed", 400) if e.code == "bank_link_failed" else _refused(e)) from e
    accounts = [_account(a) for a in session.get("accounts") or [] if a.get("uid") and a.get("currency") == "SEK"]
    old = drive._get("BANKLINK")
    if not accounts:
        try:
            _close(secret, session["session_id"])
        except BankError as e:
            log.warning("bank session not closed: %s %s", e.code, e.detail)
        raise _error("bank_no_sek_account")
    # A renewed consent keeps the account picked before.
    before = next((a["last4"] for a in old.get("accounts") or [] if a["uid"] == old.get("account")), None)
    same = [a for a in accounts if before and a["last4"] == before]
    chosen = accounts[0] if len(accounts) == 1 else same[0] if len(same) == 1 else None
    drive._set("BANKLINK", {"session": session["session_id"], "accounts": accounts,
                            "until": (session.get("access") or {}).get("valid_until") or pending["until"],
                            **({"account": chosen["uid"]} if chosen else {})},
               remove=("ended", "error", "synced", *(() if chosen else ("account",))))
    if old.get("session") and old["session"] != session["session_id"]:
        try:
            _close(secret, old["session"])
        except BankError as e:
            log.warning("old bank session not closed: %s %s", e.code, e.detail)
    log.info(json.dumps({"bank": "connected", "actor": req.actor}))


def disconnect(req):
    """Ends the consent at Enable Banking. What was imported stays."""
    secret = _ready()
    session = drive._get("BANKLINK").get("session")
    if not session:
        return
    try:
        _close(secret, session)
    except BankError as e:
        log.warning("bank disconnect failed: %s %s", e.code, e.detail)
        raise _refused(e) from e
    drive._set("BANKLINK", {}, remove=("session", "until", "accounts", "account", "ended", "error", "synced", "fetched"))
    log.info(json.dumps({"bank": "disconnected", "actor": req.actor}))


# --- fetching ------------------------------------------------------------------------

def _currency(value) -> str:
    """The currency code for a log; never anything else the bank wrote."""
    code = str(value.get("currency") or "") if isinstance(value, dict) else ""
    return code if re.fullmatch(r"[A-Z]{3}", code) else "none"


def _decimal(value, what: str) -> Decimal:
    """An exact amount in kronor from {amount, currency}."""
    try:
        currency, amount = value.get("currency"), Decimal(str(value["amount"]))
    except (KeyError, TypeError, AttributeError, InvalidOperation) as e:
        raise BankError("bank_link_data", type(e).__name__) from e
    if currency != "SEK":
        raise BankError("bank_link_currency", f"{what} in {_currency(value)}")
    if not amount.is_finite() or amount != amount.quantize(CENT):
        raise BankError("bank_link_data", "amount")
    return amount.quantize(CENT)


def _text(row: dict) -> str:
    said = " ".join(str(line) for line in row.get("remittance_information") or [] if line)
    text = str((row.get("creditor") or {}).get("name") or "") or said \
        or str((row.get("bank_transaction_code") or {}).get("description") or "")
    return " ".join(text.replace("\u2212", "-").split())[:120] or "Betalning"


def _balance(value: dict, what: str) -> Decimal:
    """A balance of the account, which is in kronor: SEB names no currency on it
    (XXX, ISO 4217's "no currency"). Any other currency is still refused."""
    if value.get("currency") in (None, "", "XXX"):
        value = {**value, "currency": "SEK"}
    return _decimal(value, what)


def _shape(row: dict) -> str:
    """Which fields say what currency, for the log: no amount, name or text."""
    rate = row.get("exchange_rate") or {}
    return (f"amount in {_currency(row.get('transaction_amount'))}, balance in "
            f"{_currency(row.get('balance_after_transaction'))}, instructed in {_currency(rate.get('instructed_amount'))}, "
            f"rate {'given' if rate.get('exchange_rate') else 'missing'}")


def _in_kronor(rows: list[dict]) -> list[dict]:
    """Rows in another currency get the kronor the balance moved by. That takes a
    balance on every row, and every row in kronor must fit the same chain."""
    foreign = [r for r in rows if r["amount"] is None]
    if not foreign:
        return rows
    newest_first = sorted(reversed(rows), key=lambda r: r["date"])      # the order within a day may be either
    for order in (rows, newest_first):
        if order[0]["amount"] is None or any(r["after"] is None for r in order):
            continue
        moved = [order[0]["amount"], *(r["after"] - before["after"] for before, r in zip(order, order[1:]))]
        if all(m == r["amount"] if r["amount"] is not None else m * r["sign"] > 0 for m, r in zip(moved, order)):
            return [{**r, "amount": m} for m, r in zip(moved, order)]
    raise BankError("bank_link_currency", f"{len(foreign)} of {len(rows)} rows, first at {rows.index(foreign[0])}, "
                                          f"{sum(r['after'] is not None for r in rows)} balances: {foreign[0]['shape']}")


def _booked(rows: list) -> list[dict]:
    """The booked rows, signed (money out is negative), oldest first. Reserved ones are left out."""
    out, seen = [], set()
    for row in rows:
        if row.get("status") != "BOOK":
            continue
        try:
            sign = {"CRDT": 1, "DBIT": -1}[row["credit_debit_indicator"]]
            paid, after = row["transaction_amount"], row.get("balance_after_transaction")
            kronor = paid.get("currency") == "SEK"
            amount = _decimal(paid, "amount") if kronor else None
            if kronor and amount < 0:
                raise BankError("bank_link_data", "negative amount")
            if after and after.get("currency") not in (None, "", "XXX", "SEK"):
                raise BankError("bank_link_currency", _shape(row))
            item = {"date": date.fromisoformat(row["booking_date"]).isoformat(), "sign": sign,
                    "amount": sign * amount if kronor else None, "shape": _shape(row),
                    "after": _balance(after, "balance") if after and after.get("amount") else None, "text": _text(row)}
        except (KeyError, TypeError, ValueError, AttributeError) as e:
            raise BankError("bank_link_data", type(e).__name__) from e
        if reference := row.get("entry_reference"):        # the same row on two pages
            key = (reference, item["date"], item["amount"], item["after"], item["shape"])
            if key in seen:
                continue
            seen.add(key)
        out.append(item)
    if out and out[0]["date"] > out[-1]["date"]:            # newest first
        out.reverse()
    # The same balance after every row is a filler, not a balance: then nothing can be checked.
    if len(out) > 1 and len({r["after"] for r in out}) == 1 and all(r["amount"] for r in out):
        out = [{**r, "after": None} for r in out]
    return _in_kronor(sorted(out, key=lambda r: r["date"]))


def _opening(rows: list[dict], balances: list) -> Decimal | None:
    """The balance before the first row, when the bank prints one after every row
    and they add up (to each other and to its booked balance); None when it
    prints none, so nothing can be checked."""
    if not rows or any(r["after"] is None for r in rows):
        return None
    before = Counter(r["after"] - r["amount"] for r in rows)
    after = Counter(r["after"] for r in rows)
    heads, tails = list((before - after).elements()), list((after - before).elements())
    if len(heads) != len(tails) or len(heads) > 1:
        raise BankError("bank_link_mismatch", f"{len(rows)} rows in {max(len(heads), len(tails))} pieces")
    opening = heads[0] if heads else rows[0]["after"] - rows[0]["amount"]
    closing = opening + sum(r["amount"] for r in rows)
    fits = []
    for balance in balances:
        if balance.get("balance_type") not in ("ITBD", "CLBD"):
            continue
        amount, day = _balance(balance.get("balance_amount") or {}, "account balance"), balance.get("reference_date")
        then = opening + sum(r["amount"] for r in rows if r["date"] <= day) if day else closing
        fits.append(amount in (closing, then))
    if fits and not any(fits):
        raise BankError("bank_link_mismatch", "balance")
    return opening


def _transactions(secret: dict, uid: str, start: str, deadline: float) -> list:
    rows, query = [], {"date_from": start}
    for _ in range(MAX_PAGES):
        left = deadline - time.monotonic()
        if left < 1:
            break
        answer = _ask(secret, "GET", f"/accounts/{urllib.parse.quote(uid, safe='')}/transactions?"
                                     f"{urllib.parse.urlencode(query)}", timeout=min(left, HTTP_TIMEOUT))
        rows += answer.get("transactions") or []
        if not answer.get("continuation_key"):
            return rows
        query["continuation_key"] = answer["continuation_key"]
    raise BankError("bank_unreachable", "too many pages")   # half a list is never saved


def _months(rows: list[dict], start: str, opening: Decimal | None) -> list[dict]:
    """The month rows to write. Nothing is written when any month is refused."""
    today, out = reports.today().isoformat(), []
    month = start[:7]
    while month <= today[:7]:
        first, last = f"{month}-01", f"{month}-{reports.days_in(month):02d}"
        mine = [r for r in rows if first <= r["date"] <= min(last, today)]
        had = drive._get(f"BANK#{month}")
        current, month = month, reports.shift(month, 1)
        # Before the bank's first row there may be no history rather than no charges,
        # and the running month gets a row once something is booked in it.
        if not had and not mine and (not rows or current < rows[0]["date"][:7] or current == today[:7]):
            continue
        new = {"month": current, "from": first, "to": min(last, today), "complete": last < today, "source": "bank",
               "checked": opening is not None, "incoming": sum(1 for r in mine if r["amount"] > 0),
               "charges": [{"date": r["date"], "text": r["text"], "amount": str(-r["amount"])}
                           for r in mine if r["amount"] < 0]}
        if opening is not None:
            new["opening"] = str(opening + sum(r["amount"] for r in rows if r["date"] < first))
            new["closing"] = str(Decimal(new["opening"]) + sum(r["amount"] for r in mine))
        if had:
            statement = had.get("source") != "bank"
            if statement and had["complete"]:
                continue
            gone = Counter((c["date"], Decimal(c["amount"])) for c in had["charges"]) \
                - Counter((c["date"], Decimal(c["amount"])) for c in new["charges"])
            if gone or new["to"] < had["to"]:
                if statement:                            # the statement keeps its month
                    continue
                raise BankError("bank_link_mismatch", "a saved charge is gone")
            if not statement and all(had.get(k) == new.get(k)
                                     for k in ("to", "complete", "checked", "incoming", "charges")):
                continue
        out.append(new)
    return out


def _fetch(secret: dict, link: dict, actor: str) -> None:
    deadline = time.monotonic() + DEADLINE
    today = reports.today()
    current = today.isoformat()[:7]
    wanted = [reports.shift(current, -back) for back in range(MONTHS_BACK, -1, -1)]
    start = f"{next((m for m in wanted if not drive._get(f'BANK#{m}').get('complete')), current)}-01"
    uid = link["account"]
    balances = _ask(secret, "GET", f"/accounts/{urllib.parse.quote(uid, safe='')}/balances").get("balances") or []
    try:
        raw = _transactions(secret, uid, start, deadline)
    except BankError as e:
        if e.detail != "WRONG_TRANSACTIONS_PERIOD":
            raise
        oldest = today - timedelta(days=HISTORY_DAYS)       # whole months only
        month = oldest.isoformat()[:7]
        start = f"{month if oldest.day == 1 else reports.shift(month, 1)}-01"
        raw = _transactions(secret, uid, start, deadline)
    rows = _booked(raw)
    changed = _months(rows, start, _opening(rows, balances))
    for row in changed:
        unchecked = () if row["checked"] else ("opening", "closing")
        drive._set(f"BANK#{row['month']}", {**row, "at": now_iso(), "actor": actor}, remove=unchecked)
    drive._set("BANKLINK", {"fetched": now_iso()}, remove=("error",))
    log.info(json.dumps({"bank": "fetched", "months": [r["month"] for r in changed], "actor": actor}))


def _to_drive(secret: dict) -> None:
    """The PDF of every fetched month that Drive doesn't have in its latest form."""
    if not all(secret.get(k) for k in ("client_id", "client_secret", "refresh_token")):
        return
    rows = [r for r in bank.rows() if r.get("source") == "bank" and r.get("sent") != r.get("at")]
    if rows:
        bank.put(secret, rows)


def _run(secret: dict, link: dict, actor: str, unattended: bool) -> bool:
    """Fetches (unattended: at most every REST) and sends the PDFs. False while another upload runs."""
    with drive._Busy() as free:
        if not free:
            return False
        now = int(time.time())
        rested = drive._claim("BANKLINK", "SET synced = :now",
                              "attribute_not_exists(synced) OR synced <= :before",
                              {":now": now, ":before": now - (REST if unattended else 0)})
        if rested:
            try:
                _fetch(secret, link, actor)
            except BankError as e:
                log.warning("bank fetch failed: %s %s", e.code, e.detail)
                ended = {"ended": True} if e.code == "bank_consent_ended" else {}
                drive._set("BANKLINK", {"error": {"code": e.code, "at": now_iso()}, **ended})
                raise
        try:
            _to_drive(secret)
        except drive.DriveError as e:
            drive._record_error(e)
            raise
    return True


def fetch_now(req):
    secret = _ready()
    body = req.body or {}
    link = drive._get("BANKLINK")
    if not link.get("session"):
        raise _error("bank_not_connected")
    auto = body.get("auto") is True
    if "account" in body:
        picked = body["account"]
        if type(picked) is not int or not 0 <= picked < len(link["accounts"]):
            raise _error("bank_pick_account", 400)
        link["account"] = link["accounts"][picked]["uid"]
        drive._set("BANKLINK", {"account": link["account"]})
    if _ended(link) or not link.get("account"):
        if auto:
            return
        raise _error("bank_consent_ended" if _ended(link) else "bank_pick_account")
    try:
        if not _run(secret, link, req.actor, auto) and not auto:
            raise ApiError(409, "drive_busy", "An upload is already running. Try again in a few minutes.")
    except BankError as e:
        if not auto:                                        # the page shows it from the status
            raise _refused(e) from e
    except drive.DriveError as e:
        if not auto:
            raise ApiError(502, e.code, drive.ERRORS[e.code]) from e


# --- the scheduled task -------------------------------------------------------------

def _alert(code: str) -> None:
    """One email to the operators per calendar month, only when a person must act."""
    topic = env("ALERT_TOPIC_ARN", "")
    month = reports.today().isoformat()[:7]
    if code in TRANSIENT or not topic or not drive._claim(
            "BANKLINK", "SET alertedMonth = :m", "attribute_not_exists(alertedMonth) OR alertedMonth <> :m",
            {":m": month}):
        return
    try:
        client("sns").publish(
            TopicArn=topic,
            Subject=f"[{reports.environment()}] Booqy: the bank connection needs you"[:100],
            Message="\n".join([ERRORS.get(code) or drive.ERRORS[code], "", f"Booqy Console: {drive._redirect_uri()}",
                               "This email comes at most once a month."]))
    except (ClientError, BotoCoreError):
        log.warning("bank failure email not sent", exc_info=True)
        drive._set("BANKLINK", {}, remove=("alertedMonth",))


def task() -> str | None:
    """Part of the upload task on the 10th. Never raises: the AWS report must not depend on the bank."""
    try:
        if not drive.uploads_here():
            return None
        secret = drive._secret_value()
        link = drive._get("BANKLINK") if _configured(secret) else {}
        if not link.get("session"):
            return None
        if _ended(link):
            _alert("bank_consent_ended")
            return "bank_consent_ended"
        if not link.get("account"):
            return "bank_pick_account"
        return "done" if _run(secret, link, "task", True) else "busy"
    except (BankError, drive.DriveError) as e:
        code = e.code
    except Exception as e:                                   # noqa: BLE001 - the task goes on
        log.warning("bank task failed: %s", type(e).__name__)
        code = "bank_link_failed"
    try:
        _alert(code)
    except Exception as e:                                   # noqa: BLE001
        log.warning("bank failure email failed: %s", type(e).__name__)
    return code
