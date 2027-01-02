"""The bank connection (app/banklink.py) against a fake Enable Banking: the
single-use approval, booked rows only, nothing twice, a statement winning over
fetched rows, an ended consent, the bank down while the AWS report still goes,
and no secret in an answer or a log. Every name and amount here is made up."""
import base64
import json
import logging
import urllib.parse
from datetime import datetime, timedelta, timezone

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from conftest import call
from test_bank import send, statement, words
from test_billing import finance  # noqa: F401 - fixture
from test_cost_report import clock, november, seed  # noqa: F401 - fixture
from test_cost_report_drive import (CALLBACK, CLIENT, CONNECT, DISCONNECT, DRIVE, REFRESH,  # noqa: F401 - fixtures
                                    UPLOAD, connect, google, mails, run, secret)

KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                        serialization.NoEncryption()).decode()
BANK = {"bank_app_id": "app-id-1", "bank_private_key": PEM}
SESSION = "session-id-secret"
ACCOUNT = {"uid": "uid-1", "currency": "SEK", "account_id": {"iban": "SE00 0000 0000 0000 1234"}}


def money(value):
    return {"currency": "SEK", "amount": value}


def row(day, amount, who="ACME AB", after=None, ref=None, status="BOOK", way="DBIT"):
    return {"booking_date": day, "transaction_amount": money(amount), "credit_debit_indicator": way, "status": status,
            "creditor": {"name": who}, **({"balance_after_transaction": money(after)} if after else {}),
            **({"entry_reference": ref} if ref else {})}


# November to January with a balance after every row, from 1000.00.
CHAIN = [row("2026-11-05", "100.00", after="900.00", ref="a"), row("2026-12-05", "100.00", after="800.00", ref="b"),
         row("2026-12-20", "50.00", who="ONCE AB", after="750.00", ref="c"),
         row("2026-12-20", "500.00", who="GUEST", after="1250.00", ref="d", way="CRDT")]


class Bank:
    def __init__(self):
        self.calls, self.rows, self.balances, self.accounts = [], list(CHAIN), [], [ACCOUNT]
        self.fail = None                  # (path part, status, body)
        self.page = 100
        self.aspsps = [{"name": "Other Bank", "psu_types": ["business"]},
                       {"name": "SEB", "psu_types": ["business", "personal"], "maximum_consent_validity": 7776000}]

    def __call__(self, method, url, headers, data=None, timeout=None):
        parsed = urllib.parse.urlsplit(url)
        query = dict(urllib.parse.parse_qsl(parsed.query))
        body = json.loads(data) if data else None
        self.calls.append((method, parsed.path, query, body, headers))
        if self.fail and self.fail[0] in parsed.path:
            return self.fail[1], json.dumps(self.fail[2]).encode()
        if parsed.path == "/aspsps":
            answer = {"aspsps": self.aspsps}
        elif parsed.path == "/auth":
            answer = {"url": "https://bank.example/approve"}
        elif parsed.path == "/sessions":
            answer = {"session_id": SESSION, "accounts": self.accounts, "access": {"valid_until": body_until(self)}}
        elif method == "DELETE":
            answer = {"message": "OK"}
        elif parsed.path.endswith("/balances"):
            answer = {"balances": self.balances}
        elif parsed.path.endswith("/transactions"):
            rows = [r for r in self.rows if r["booking_date"] >= query["date_from"]]
            at = int(query.get("continuation_key", 0))
            answer = {"transactions": rows[at:at + self.page],
                      "continuation_key": str(at + self.page) if at + self.page < len(rows) else None}
        else:
            raise AssertionError(f"unexpected call {method} {url}")
        return 200, json.dumps(answer).encode()

    def count(self, part):
        return sum(part in c[1] for c in self.calls)


def body_until(bank):
    return next(c[3]["access"]["valid_until"] for c in bank.calls if c[1] == "/auth")


@pytest.fixture
def seb(monkeypatch):
    from app import banklink
    fake = Bank()
    monkeypatch.setattr(banklink, "_http", fake)
    return fake


@pytest.fixture
def ready(secret, google, seb, clock):  # noqa: F811
    """Drive connected and the bank's two values in the secret; today is 2027-01-02."""
    clock("2027-01-02T08:00:00Z")
    secret.put({**CLIENT, **BANK})
    connect()
    return secret


def state_of(sub="sub-1"):
    status, body = call(CONNECT, body={"bank": True}, sub=sub)
    assert status == 200, body
    return next(c for c in reversed(bank_calls) if c[1] == "/auth")[3]["state"]


bank_calls: list = []


@pytest.fixture(autouse=True)
def _calls(seb):
    global bank_calls
    bank_calls = seb.calls


def approve():
    status, body = call(CALLBACK, body={"bank": True, "code": "bank-code", "state": state_of()}, sub="sub-1")
    assert status == 200, body
    return body


def fetch(**extra):
    return call(UPLOAD, body={"bank": True, **extra}, sub="sub-1")


def look():
    status, body = call(DRIVE, sub="sub-1")
    assert status == 200, body
    return body


def months():
    return {m["month"]: m for m in look()["bank"]}


def rest():
    """As if six hours had passed since the last fetch."""
    from app import drive
    drive._set("BANKLINK", {"synced": 0})


def test_connect_asks_seb_for_a_company_consent(ready, seb):
    assert look()["link"] == {"state": "disconnected"}
    status, body = call(CONNECT, body={"bank": True}, sub="sub-1")
    assert status == 200 and body == {"url": "https://bank.example/approve"}
    listed, auth = seb.calls
    assert listed[2] == {"country": "SE", "psu_type": "business", "service": "AIS"}
    sent = auth[3]
    assert sent["aspsp"] == {"name": "SEB", "country": "SE"} and sent["psu_type"] == "business"
    assert sent["redirect_url"] == "https://admin.example.se/costs/bank"
    until = datetime.fromisoformat(sent["access"]["valid_until"]) - datetime.now(timezone.utc)
    assert timedelta(days=89) < until < timedelta(days=90)                        # what this bank allows
    head, claims, signature = auth[4]["Authorization"].removeprefix("Bearer ").split(".")
    unpad = lambda part: base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))
    assert json.loads(unpad(head)) == {"typ": "JWT", "alg": "RS256", "kid": "app-id-1"}
    assert json.loads(unpad(claims))["aud"] == "api.enablebanking.com"
    KEY.public_key().verify(unpad(signature), f"{head}.{claims}".encode(), padding.PKCS1v15(), hashes.SHA256())


def test_a_key_pasted_without_line_breaks_still_signs(ready, seb):
    ready.put({**ready.get(), "bank_private_key": PEM.replace("\n", " ")})
    assert call(CONNECT, body={"bank": True}, sub="sub-1")[0] == 200


def test_no_clear_seb_entry_is_an_error_not_a_guess(ready, seb):
    seb.aspsps = [{"name": "SEB Kort", "psu_types": ["business"]}, {"name": "SEB Baltic", "psu_types": ["business"]}]
    status, body = call(CONNECT, body={"bank": True}, sub="sub-1")
    assert status == 502 and body["error"] == "bank_seb_missing" and seb.count("/auth") == 0


def test_the_state_is_single_use_bound_to_the_operator_and_expires(ready, seb, monkeypatch):
    def refused(state, sub="sub-1"):
        status, body = call(CALLBACK, body={"bank": True, "code": "c", "state": state}, sub=sub)
        assert status == 400 and body["error"] == "bank_state_invalid"

    state = state_of()
    refused(state, sub="sub-2")
    refused("something-else")
    assert call(CALLBACK, body={"bank": True, "code": "c", "state": state}, sub="sub-1")[0] == 200
    refused(state)
    from app import drive
    late = state_of()
    real = drive.time.time
    monkeypatch.setattr(drive.time, "time", lambda: real() + drive.STATE_SECONDS + 1)
    refused(late)
    assert seb.count("/sessions") == 1


def test_only_accounts_in_kronor_and_the_operator_picks_among_several(ready, seb):
    seb.accounts = [ACCOUNT, {"uid": "uid-2", "currency": "SEK", "account_id": {"other": {"identification": "555 9999"}}},
                    {"uid": "uid-3", "currency": "EUR"}]
    link = approve()["link"]
    assert link["state"] == "pick" and link["accounts"] == [{"id": 0, "last4": "1234"}, {"id": 1, "last4": "9999"}]
    assert fetch()[1]["error"] == "bank_pick_account" and fetch(account=2)[0] == 400
    status, body = fetch(account=1)
    assert status == 200 and body["link"]["state"] == "connected" and body["link"]["account"] == "9999"
    assert any("/accounts/uid-2/transactions" in c[1] for c in seb.calls)
    assert approve()["link"]["account"] == "9999"                     # a renewed consent keeps the pick


def test_no_account_in_kronor_ends_the_session_again(ready, seb):
    seb.accounts = [{"uid": "uid-3", "currency": "EUR"}]
    status, body = call(CALLBACK, body={"bank": True, "code": "c", "state": state_of()}, sub="sub-1")
    assert status == 409 and body["error"] == "bank_no_sek_account"
    assert seb.calls[-1][:2] == ("DELETE", f"/sessions/{SESSION}") and look()["link"]["state"] == "disconnected"


def test_booked_rows_become_the_months_and_their_pdfs(ready, seb, google):
    seb.rows = [*CHAIN, row("2026-12-28", "999.00", who="RESERVED", status="PDNG")]
    seb.balances = [{"balance_type": "ITBD", "balance_amount": money("1250.00")}]
    seb.page = 2
    assert approve()["link"]["due"] is True
    status, body = fetch(auto=True)
    assert status == 200, body
    got = months()
    assert sorted(got) == ["2026-11", "2026-12"]                   # no history before the first row
    december = got["2026-12"]
    assert december["complete"] and december["source"] == "bank" and december["total"] == "150.00"
    assert [c["text"] for c in december["charges"]] == ["ACME AB", "ONCE AB"]
    assert "RESERVED" not in json.dumps(body)
    assert body["link"]["due"] is False and body["link"]["fetched"] and body["link"]["account"] == "1234"
    assert google.paths() == ["AWS/2026/11/SEB_2026-11.pdf", "AWS/2026/12/SEB_2026-12.pdf"]
    shown = " ".join(words(google.files[google.one("SEB_2026-12.pdf")]["content"]))
    assert "900,00 in, 1 250,00 ut" in shown and "kontrollerad mot bankens saldo" in shown
    assert body["overview"]["months"] == [{"month": "2026-12", "total": "150.00", "change": "50.00"},
                                          {"month": "2026-11", "total": "100.00", "change": None}]
    assert body["overview"]["recurring"] == [{"name": "ACME AB", "amount": "100.00"}]
    assert seb.calls[-1][2]["date_from"] == "2026-10-01"           # three months back


def test_without_balances_the_pdf_does_not_claim_a_check(ready, seb, google):
    seb.rows = [row("2026-12-05", "10.00")]
    approve()
    assert fetch()[0] == 200
    shown = " ".join(words(google.files[google.one("SEB_2026-12.pdf")]["content"]))
    assert "Inte kontrollerat" in shown and "kontrollerad mot bankens saldo" not in shown


def test_the_same_rows_again_add_nothing(ready, seb, google):
    twin = row("2026-12-05", "10.00")
    seb.rows = [twin, dict(twin), row("2026-12-07", "5.00", ref="x"), row("2026-12-07", "5.00", ref="x")]
    approve()
    assert fetch()[0] == 200
    first, paths = months()["2026-12"], google.paths()
    assert [c["amount"] for c in first["charges"]] == ["10.00", "10.00", "5.00"]     # two alike are two
    assert fetch()[0] == 200
    assert months()["2026-12"] == first and google.paths() == paths


def test_unattended_at_most_every_six_hours(ready, seb):
    approve()
    assert fetch(auto=True)[0] == 200 and fetch(auto=True)[0] == 200 and run()["bank"] == "done"
    assert seb.count("/transactions") == 1
    assert fetch()[0] == 200 and seb.count("/transactions") == 2                # Fetch now, someone is there
    rest()
    assert run()["bank"] == "done" and seb.count("/transactions") == 3


@pytest.mark.parametrize("rows, balances, code", [
    ([CHAIN[0], CHAIN[2]], [], "bank_link_mismatch"),                          # a row missing
    (CHAIN, [{"balance_type": "ITBD", "balance_amount": money("1251.00")}], "bank_link_mismatch"),
    ([{**CHAIN[0], "transaction_amount": {"currency": "EUR", "amount": "1.00"}}], [], "bank_link_currency"),
    ([{**CHAIN[0], "booking_date": "2026-12-01", "transaction_amount": money("1.005")}], [], "bank_link_data"),
])
def test_rows_that_cannot_be_trusted_are_not_saved(ready, seb, rows, balances, code):
    seb.rows, seb.balances = rows, balances
    approve()
    status, body = fetch()
    assert status == 502 and body["error"] == code
    assert look()["bank"] == [] and look()["link"]["error"]["code"] == code


@pytest.mark.parametrize("unnamed", [{"currency": "XXX"}, {"currency": ""}, {}])
def test_balances_without_a_currency_are_the_accounts_kronor(ready, seb, google, unnamed):
    """SEB sends XXX on the balance after each row (seen in prod 2027-01-02)."""
    def bare(value):
        return {"amount": value, **unnamed}
    seb.rows = [{**r, "balance_after_transaction": bare(r["balance_after_transaction"]["amount"])} for r in CHAIN]
    seb.balances = [{"balance_type": "ITBD", "balance_amount": bare("1250.00")}]
    approve()
    status, body = fetch()
    assert status == 200, body
    assert months()["2026-12"]["total"] == "150.00"
    shown = " ".join(words(google.files[google.one("SEB_2026-12.pdf")]["content"]))
    assert "900,00 in, 1 250,00 ut" in shown and "kontrollerad mot bankens saldo" in shown
    seb.balances = [{"balance_type": "ITBD", "balance_amount": bare("1251.00")}]       # still has to add up
    status, body = fetch()
    assert status == 502 and body["error"] == "bank_link_mismatch"


@pytest.mark.parametrize("filler", [{"currency": "XXX", "amount": "0.00"}, {"currency": "XXX", "amount": None}])
def test_a_filler_for_a_balance_is_no_check_and_the_pdf_says_so(ready, seb, google, filler):
    seb.rows = [{**r, "balance_after_transaction": filler} for r in CHAIN]
    approve()
    status, body = fetch()
    assert status == 200, body
    assert months()["2026-12"]["total"] == "150.00"
    shown = " ".join(words(google.files[google.one("SEB_2026-12.pdf")]["content"]))
    assert "Inte kontrollerat" in shown


def dollars(line, amount="10.00"):
    return {**line, "transaction_amount": {"currency": "USD", "amount": amount}}


ABROAD = [CHAIN[0], dollars(CHAIN[1]), dollars(CHAIN[2], "5.00"), CHAIN[3]]


@pytest.mark.parametrize("rows", [ABROAD, ABROAD[::-1], [*ABROAD[:2], ABROAD[3], ABROAD[2]]])
def test_a_card_payment_in_dollars_gets_the_kronor_the_balance_moved_by(ready, seb, rows):
    seb.rows = rows
    seb.balances = [{"balance_type": "ITBD", "balance_amount": money("1250.00")}]
    approve()
    status, body = fetch()
    assert status == 200, body
    december = months()["2026-12"]
    assert sorted(c["amount"] for c in december["charges"]) == ["100.00", "50.00"] and december["total"] == "150.00"


@pytest.mark.parametrize("rows", [
    [CHAIN[0], dollars({k: v for k, v in CHAIN[1].items() if k != "balance_after_transaction"}), *CHAIN[2:]],
    [dollars(CHAIN[0]), *CHAIN[1:]],                            # nothing before it to compare with
    [CHAIN[0], dollars(CHAIN[1]), CHAIN[3]],                    # a row missing further on
    [CHAIN[0], dollars({**CHAIN[1], "credit_debit_indicator": "CRDT"}), *CHAIN[2:]],   # money the wrong way
    [CHAIN[0], {**CHAIN[1], "balance_after_transaction": {"currency": "USD", "amount": "80.00"}}],
])
def test_a_row_in_dollars_the_balances_do_not_prove_is_refused(ready, seb, rows, caplog):
    seb.rows = rows
    approve()
    status, body = fetch()
    assert status == 502 and body["error"] == "bank_link_currency" and look()["bank"] == []
    said = next(r.getMessage() for r in caplog.records if "bank fetch failed" in r.getMessage())
    assert "USD" in said and not any(x in said for x in ("ACME", "GUEST", "10.00", "80.00"))


def test_yesterdays_booked_balance_is_checked_on_its_day(ready, seb):
    seb.balances = [{"balance_type": "CLBD", "balance_amount": money("800.00"), "reference_date": "2026-12-19"}]
    approve()
    assert fetch()[0] == 200


def test_a_whole_statement_wins_and_stays(ready, seb):
    seb.rows = [row("2026-12-05", "100.00")]
    approve()
    assert fetch()[0] == 200 and months()["2026-12"]["source"] == "bank"
    assert send(statement())[0] == 200
    saved = months()["2026-12"]
    assert saved["source"] == "statement" and len(saved["charges"]) == 5
    assert fetch()[0] == 200 and months()["2026-12"] == saved


def test_fetched_rows_never_remove_what_a_part_statement_showed(ready, seb):
    part = statement(["2026-12-02 2026-12-02 LUNCH -50,00 950,00"], "2026-12-01 - 2026-12-15", "1 000,00", "950,00",
                     created="2026-12-15")
    assert send(part)[0] == 200
    seb.rows = [row("2026-12-05", "10.00")]                                    # the lunch isn't there
    approve()
    assert fetch()[0] == 200
    assert [c["text"] for c in months()["2026-12"]["charges"]] == ["LUNCH"]
    seb.rows = [row("2026-12-02", "50.00"), row("2026-12-20", "10.00")]        # now everything is
    assert fetch()[0] == 200
    december = months()["2026-12"]
    assert december["source"] == "bank" and december["complete"] and december["total"] == "60.00"


def test_a_charge_that_disappears_from_the_bank_is_reported(ready, seb):
    seb.rows = [row("2026-12-05", "10.00"), row("2027-01-01", "20.00")]
    approve()
    assert fetch()[0] == 200
    seb.rows = [row("2027-01-02", "5.00")]
    status, body = fetch()
    assert status == 502 and body["error"] == "bank_link_mismatch"
    assert months()["2027-01"]["total"] == "20.00" and not months()["2027-01"]["complete"]


def test_a_bank_that_gives_less_history_is_asked_for_whole_months(ready, seb):
    seen = []

    def short(method, url, headers, data=None, timeout=None):
        if "date_from=2026-10-01" in url:
            seen.append(url)
            return 422, b'{"error": "WRONG_TRANSACTIONS_PERIOD"}'
        return seb(method, url, headers, data, timeout)

    from app import banklink
    approve()
    banklink._http = short                     # the seb fixture's patch is undone after the test
    assert fetch()[0] == 200 and len(seen) == 1
    assert seb.calls[-1][2]["date_from"] == "2026-11-01"


def bank_mails(mails):
    """The AWS report has its own email (test_cost_report_drive.py)."""
    return [m for m in mails if "bank connection" in m["Subject"]]


def test_an_ended_consent_says_so_and_mails_once(ready, seb, mails):  # noqa: F811
    approve()
    seb.fail = ("/balances", 401, {"error": "EXPIRED_SESSION"})
    status, body = fetch()
    assert status == 409 and body["error"] == "bank_consent_ended" and look()["link"]["state"] == "ended"
    before = len(seb.calls)
    assert run()["bank"] == "bank_consent_ended" and run()["bank"] == "bank_consent_ended"
    assert len(seb.calls) == before and len(bank_mails(mails)) == 1
    assert "Connect SEB again" in bank_mails(mails)[0]["Message"]
    assert fetch()[1]["error"] == "bank_consent_ended" and fetch(auto=True)[0] == 200


def test_the_consent_warns_fourteen_days_before(ready, seb, clock):  # noqa: F811
    seb.aspsps[1]["maximum_consent_validity"] = 180 * 86400
    assert approve()["link"]["soon"] is False
    until = look()["link"]["until"]
    day = datetime.fromisoformat(until).date() - timedelta(days=14)
    clock(f"{day}T10:00:00Z")
    assert look()["link"]["soon"] is True


def test_the_bank_down_never_stops_the_aws_report(finance, ready, seb, google, mails):  # noqa: F811
    seed(finance)
    november(finance)
    from app import drive
    drive._set("DRIVE", {"connectedSince": "2026-12-01"})                      # November is due
    approve()
    seb.fail = ("/balances", 503, {"error": "ASPSP_ERROR"})
    result = run()
    assert result["bank"] == "bank_unreachable" and result["uploaded"] == ["2026-11"]   # December has no invoice here
    assert "AWS/2026/11/cost_report_AWS_prod.pdf" in google.paths() and bank_mails(mails) == []


def test_the_aws_report_failing_never_stops_the_bank(finance, ready, seb, google, monkeypatch):  # noqa: F811
    approve()
    from app import drive

    def broken():
        raise RuntimeError("report broke")

    monkeypatch.setattr(drive, "_upload_reports", broken)
    with pytest.raises(RuntimeError):
        drive.upload_task({})
    assert "AWS/2026/12/SEB_2026-12.pdf" in google.paths()


def test_a_refused_key_mails_the_owner(ready, seb, mails):  # noqa: F811
    approve()
    ready.put({**ready.get(), "bank_private_key": "not a key"})
    assert run()["bank"] == "bank_key_refused" and len(bank_mails(mails)) == 1
    assert all("not a key" not in m["Message"] for m in mails)


def test_drive_down_keeps_the_rows_and_sends_them_later(ready, seb, google):
    approve()
    google.fail = "quota"
    status, body = fetch()
    assert status == 502 and body["error"] == "drive_storage_full" and len(months()) == 2
    google.fail = None
    assert run()["bank"] == "done" and len(google.paths()) == 2


def test_disconnect_ends_the_session_and_keeps_the_months(ready, seb):
    approve()
    assert fetch()[0] == 200
    seb.fail = ("/sessions/", 503, {})
    assert call(DISCONNECT, body={"bank": True}, sub="sub-1")[1]["error"] == "bank_unreachable"
    assert look()["link"]["state"] == "connected"
    seb.fail = None
    status, body = call(DISCONNECT, body={"bank": True}, sub="sub-1")
    assert status == 200 and body["link"] == {"state": "disconnected"} and len(body["bank"]) == 2
    assert seb.calls[-1][:2] == ("DELETE", f"/sessions/{SESSION}")
    assert body["state"] == "connected" and ready.get()["refresh_token"] == REFRESH        # Drive stays


def test_drive_connect_and_disconnect_keep_the_banks_values(ready):
    assert ready.get() == {**CLIENT, **BANK, "refresh_token": REFRESH}
    assert call(DISCONNECT, body={}, sub="sub-1")[0] == 200
    assert ready.get() == {**CLIENT, **BANK}


def test_without_the_values_the_bank_is_not_set_up(secret, google, seb, clock):  # noqa: F811
    secret.put(CLIENT)
    assert look()["link"] == {"state": "not_configured"}
    status, body = call(CONNECT, body={"bank": True}, sub="sub-1")
    assert status == 409 and body["error"] == "bank_not_configured" and seb.calls == []
    assert "bank" not in run()


def test_dev_is_a_demo_and_never_calls_a_bank(ready, seb, monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "dev")
    assert look()["link"] == {"state": "demo"}
    for route, body in ((CONNECT, {}), (CALLBACK, {"code": "c", "state": "s"}), (UPLOAD, {}), (DISCONNECT, {})):
        status, answer = call(route, body={"bank": True, **body}, sub="sub-1")
        assert status == 409 and answer["error"] == "bank_demo"
    assert "bank" not in run() and seb.calls == []


def test_no_secret_or_session_in_an_answer_or_a_log(ready, seb, caplog):
    caplog.set_level(logging.INFO)
    seen = [approve(), fetch()[1], look()]
    seb.fail = ("/balances", 400, {"error": "something " + SESSION, "message": SESSION})
    seen.append(fetch()[1])
    seen.append(call(DISCONNECT, body={"bank": True}, sub="sub-1")[1])
    text = json.dumps(seen) + caplog.text
    body = "".join(PEM.splitlines()[1:-1])
    for hidden in (SESSION, "uid-1", "app-id-1", body[:40], "bank-code", "Bearer "):
        assert hidden not in text, hidden
