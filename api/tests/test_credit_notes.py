"""Refunds and credits of Booqy's own invoices (Billing tab): ownership,
the cap at what is left, idempotency (a repeated request never refunds
twice), one invoice failing without hiding the others, and the ledger
agreeing with platform-stripe-webhook (credit_note.created) so nothing
counts twice. Stripe is a fake; DynamoDB is moto."""
from decimal import Decimal

import boto3
import pytest

from conftest import NEW_TENANT, REGION, call
from test_billing import FINANCE_TABLE, finance  # noqa: F401 - the fixture

CUS = "cus_roma"
ROUTE = "POST /platform/tenants/{tenantId}/billing/credit-notes"


def _invoice(inv_id, *, status="paid", lines=(80_000, 20_000), paid_out_of_band=False, customer=CUS):
    ex = sum(lines)
    total = ex + sum(round(a * 0.25) for a in lines)
    return {"id": inv_id, "object": "invoice", "customer": customer, "status": status, "number": f"B-{inv_id[-3:]}",
            "created": 1_800_000_000, "total": total, "total_excluding_tax": ex, "tax": total - ex,
            "amount_paid": total if status == "paid" else 0, "amount_due": total,
            "amount_remaining": 0 if status == "paid" else total, "paid_out_of_band": paid_out_of_band,
            "post_payment_credit_notes_amount": 0, "pre_payment_credit_notes_amount": 0,
            "collection_method": "charge_automatically", "metadata": {"kind": "advance"},
            "status_transitions": {"finalized_at": 1_800_000_000,
                                   "paid_at": 1_800_000_100 if status == "paid" else None},
            "lines": {"data": [{"id": f"il_{inv_id}_{n}", "amount": a} for n, a in enumerate(lines)], "has_more": False}}


@pytest.fixture
def stripe(monkeypatch):
    """Invoices and credit notes: the preview rounds VAT per line like
    Stripe; a repeated idempotency key returns the first answer; Stripe
    refuses a note above what is left."""
    from app import billing
    state = {"invoices": {}, "notes": [], "keys": {}, "posts": 0, "fail": set()}

    def note_of(params):
        inv = state["invoices"][params["invoice"]]
        ex = tax = 0
        n = 0
        while f"lines[{n}][amount]" in params:
            amount = int(params[f"lines[{n}][amount]"])
            assert params[f"lines[{n}][type]"] == "invoice_line_item"
            assert params[f"lines[{n}][invoice_line_item]"].startswith(f"il_{inv['id']}_")
            ex, tax = ex + amount, tax + round(amount * 0.25)
            n += 1
        return {"object": "credit_note", "invoice": inv["id"], "customer": inv["customer"], "total": ex + tax,
                "subtotal": ex, "total_excluding_tax": ex, "created": 1_800_300_000}

    def fake(method, path, params=None, *, account=None, idempotency_key=None):
        params = dict(params or {})
        if method == "GET" and path.startswith("/invoices/"):
            inv_id = path.split("/")[2]
            if inv_id not in state["invoices"]:
                raise billing.ApiError(502, "stripe_error", "Stripe: No such invoice")
            return dict(state["invoices"][inv_id])
        if method == "GET" and path == "/credit_notes/preview":
            return note_of(params)
        if method == "GET" and path == "/credit_notes":
            return {"data": [n for n in state["notes"] if n["invoice"] == params["invoice"]]}
        if method == "POST" and path == "/credit_notes":
            if idempotency_key in state["keys"]:
                stored = state["keys"][idempotency_key]
                if isinstance(stored, Exception):   # Stripe keeps a failed answer under its key too
                    raise stored
                return stored
            if params["invoice"] in state["fail"]:
                state["keys"][idempotency_key] = billing.ApiError(502, "stripe_error", "Stripe: card_declined")
                raise state["keys"][idempotency_key]
            inv = state["invoices"][params["invoice"]]
            note = note_of(params)
            state["posts"] += 1
            left = (inv["amount_paid"] - inv["post_payment_credit_notes_amount"] if inv["status"] == "paid"
                    else inv["amount_remaining"])
            assert note["total"] <= left, "Stripe would refuse: more than left"
            refund = int(params.get("refund_amount") or 0)
            credit = int(params.get("credit_amount") or 0)
            if inv["status"] == "paid":
                assert refund + credit == note["total"]
                inv["post_payment_credit_notes_amount"] += note["total"]
            else:
                assert not refund and not credit
                inv["amount_remaining"] -= note["total"]
                inv["pre_payment_credit_notes_amount"] += note["total"]
            note.update({"id": f"cn_{len(state['notes']) + 1}", "number": f"B-CN-{len(state['notes']) + 1}",
                         "type": "post_payment" if inv["status"] == "paid" else "pre_payment",
                         "post_payment_amount": note["total"] if inv["status"] == "paid" else 0,
                         "refunds": [{"refund": "re_1", "amount_refunded": refund}] if refund else [],
                         "memo": params.get("memo"), "reason": params.get("reason"),
                         "metadata": {k[9:-1]: val for k, val in params.items() if k.startswith("metadata[")}})
            state["notes"].append(note)
            state["keys"][idempotency_key] = note
            return note
        raise AssertionError(f"unexpected Stripe call {method} {path}")

    monkeypatch.setattr(billing, "stripe_request", fake)
    return state


@pytest.fixture
def billed(finance, stripe, aws, tenant):  # noqa: F811 - the fixture
    """A customer with a paid card invoice (1 250 kr incl VAT), a second
    paid one, an open one and one paid outside Stripe, all in the ledger."""
    from app import billing
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET billing = :b",
                           ExpressionAttributeValues={":b": {"M": {"customerId": {"S": CUS}}}})
    for inv in (_invoice("in_paid1"), _invoice("in_paid2", lines=(10_000,)), _invoice("in_open1", status="open"),
                _invoice("in_oob1", paid_out_of_band=True), _invoice("in_other", customer="cus_someone_else")):
        stripe["invoices"][inv["id"]] = inv
        billing.record_invoice(tenant, inv)
    return tenant


def _post(tenant, body, **kw):
    return call(ROUTE, path={"tenantId": tenant}, body={"requestId": "req-1", "reason": "other", **body}, **kw)


def _invoices(tenant):
    status, body = call("GET /platform/tenants/{tenantId}/billing", path={"tenantId": tenant})
    assert status == 200
    return {i["invoiceId"]: i for i in body["invoices"]}


def _fin(pk, sk):
    return boto3.resource("dynamodb", region_name=REGION).Table(FINANCE_TABLE).get_item(
        Key={"PK": pk, "SK": sk}).get("Item") or {}


def _day_total(tenant, field):
    rows = boto3.resource("dynamodb", region_name=REGION).Table(FINANCE_TABLE).query(
        KeyConditionExpression="PK = :p AND begins_with(SK, :d)",
        ExpressionAttributeValues={":p": f"TENANT#{tenant}", ":d": "DAY#"})["Items"]
    return sum((Decimal(r.get(field) or 0) for r in rows), Decimal(0))


def test_operators_only(billed):
    status, _ = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 1}]}, groups="[support]")
    assert status == 403


def test_partial_refund_splits_vat_and_books_once(billed, stripe):
    status, body = _post(billed, {"method": "refund", "memo": "Two days closed",
                                  "items": [{"invoiceId": "in_paid1", "amountSek": "12.50"}]})
    assert status == 200, body
    [res] = body["results"]
    assert res["ok"] and res["totalSek"] == 12.5 and res["refundedSek"] == 12.5 and res["creditedSek"] == 0
    note = stripe["notes"][0]
    assert note["subtotal"] == 1_000 and note["total"] == 1_250       # 10 kr + 25 % VAT
    assert note["metadata"]["booqyMethod"] == "refund" and note["memo"] == "Two days closed"
    inv = _invoices(billed)["in_paid1"]
    assert inv["refundedSek"] == 12.5 and inv["creditableSek"] == 1237.5
    assert _day_total(billed, "refundedSek") == Decimal("10.00")       # collected falls by the ex-VAT part
    assert _day_total(billed, "creditedSek") == Decimal("10.00")


def test_everything_left_and_never_more(billed, stripe):
    _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 250}]})
    status, body = _post(billed, {"requestId": "req-2", "method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 1000}]})
    assert body["results"][0]["ok"] and body["results"][0]["totalSek"] == 1000
    assert _invoices(billed)["in_paid1"]["creditableSek"] == 0
    status, body = _post(billed, {"requestId": "req-3", "method": "refund",
                                  "items": [{"invoiceId": "in_paid1", "amountSek": 1}]})
    assert body["results"][0] == {"invoiceId": "in_paid1", "ok": False, "error": "nothing_left",
                                  "message": "Nothing is left to refund or credit on this invoice."}


def test_more_than_left_is_refused_before_stripe(billed, stripe):
    status, body = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": "1250.01"}]})
    assert body["results"][0]["error"] == "more_than_left" and body["results"][0]["leftSek"] == 1250
    assert stripe["posts"] == 0


def test_repeated_request_refunds_once(billed, stripe):
    body = {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 100}]}
    _, first = _post(billed, body)
    _, again = _post(billed, body)          # double click, or a retry after a timeout
    assert first["results"][0]["creditNoteId"] == again["results"][0]["creditNoteId"]
    assert stripe["posts"] == 1 and len(stripe["notes"]) == 1
    assert _invoices(billed)["in_paid1"]["refundedSek"] == 100
    assert _day_total(billed, "refundedSek") == Decimal("80.00")
    audits = boto3.resource("dynamodb", region_name=REGION).Table("dev-tenant").query(
        KeyConditionExpression="PK = :p", ExpressionAttributeValues={":p": f"TENANT#{billed}"})["Items"]
    assert sum(1 for a in audits if a.get("action") == "invoice_refunded") == 1


def test_idempotency_key_carries_tenant_invoice_amount_and_request(billed, stripe):
    _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 100}]})
    _post(billed, {"requestId": "req-2", "method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 50}]})
    keys = sorted(stripe["keys"])
    assert keys == [f"cn-{billed}-in_paid1-10000-refund-req-1", f"cn-{billed}-in_paid1-5000-refund-req-2"]
    assert _invoices(billed)["in_paid1"]["refundedSek"] == 150


def test_concurrent_request_on_the_same_invoice_is_refused(billed, stripe):
    import time
    from app import billing
    billing.client("dynamodb").put_item(TableName=FINANCE_TABLE, Item={
        "PK": {"S": f"TENANT#{billed}"}, "SK": {"S": "CNLOCK#in_paid1"}, "requestId": {"S": "req-other"},
        "expiresAt": {"N": str(int(time.time()) + 60)}})
    _, body = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 1}]})
    assert body["results"][0]["error"] == "credit_in_progress" and stripe["posts"] == 0
    assert _fin(f"TENANT#{billed}", "CNLOCK#in_paid1")["requestId"] == "req-other"   # not ours to release


def test_ownership(billed, stripe, aws):
    _, body = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_other", "amountSek": 1},
                                                           {"invoiceId": "in_nope", "amountSek": 1}]})
    assert [r["error"] for r in body["results"]] == ["not_found", "not_found"]
    status, other = call("POST /platform/tenants", body={**NEW_TENANT, "name": "Annan", "slug": "annan-krog"})
    assert status == 202, other
    _, body = _post(other["tenantId"], {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 1}]})
    assert body["results"][0]["error"] == "not_found" and stripe["posts"] == 0


def test_partial_failure_is_visible(billed, stripe):
    stripe["fail"].add("in_paid2")
    _, body = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 10},
                                                           {"invoiceId": "in_paid2", "amountSek": 125},
                                                           {"invoiceId": "in_open1", "amountSek": 1}]})
    assert [r["ok"] for r in body["results"]] == [True, False, False]
    assert body["results"][1]["error"] == "stripe_error"
    assert body["results"][2]["error"] == "not_paid"
    assert body["ok"] == 1 and body["failed"] == 2 and body["refundedSek"] == 10
    assert _fin(f"TENANT#{billed}", "CNLOCK#in_paid2")["expiresAt"] == 0     # released after the failure
    stripe["fail"].clear()
    # the dialog retries a definite failure as a new attempt: Stripe would answer the same key with the stored error
    _, body = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid2", "amountSek": 125}]})
    assert body["results"][0]["error"] == "stripe_error"
    _, body = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid2", "amountSek": 125, "attempt": 1}]})
    assert body["results"][0]["ok"] and len(stripe["notes"]) == 2
    assert stripe["notes"][1]["metadata"]["booqyKey"] == f"cn-{billed}-in_paid2-12500-refund-req-1-a1"


def test_credit_paid_goes_to_balance_and_open_lowers_what_is_owed(billed, stripe):
    _, body = _post(billed, {"method": "credit", "reason": "order_change",
                             "items": [{"invoiceId": "in_paid2", "amountSek": 125}, {"invoiceId": "in_open1", "amountSek": 250}]})
    assert all(r["ok"] for r in body["results"]), body
    assert body["creditedSek"] == 375 and body["refundedSek"] == 0
    paid_note, open_note = stripe["notes"]
    assert paid_note["reason"] == "order_change"
    invs = _invoices(billed)
    assert invs["in_paid2"]["creditedSek"] == 125 and invs["in_paid2"]["refundedSek"] == 0
    assert invs["in_open1"]["creditedSek"] == 250 and invs["in_open1"]["amountRemainingSek"] == 1000
    assert invs["in_open1"]["creditableSek"] == 1000
    assert _day_total(billed, "refundedSek") == Decimal(0)


def test_paid_outside_stripe_can_only_be_credited(billed, stripe):
    _, body = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_oob1", "amountSek": 1}]})
    assert body["results"][0]["error"] == "paid_out_of_band"
    assert _invoices(billed)["in_oob1"]["refundable"] is False


def test_validation(billed):
    status, body = _post(billed, {"method": "cash", "reason": "because", "items": [
        {"invoiceId": "in_paid1", "amountSek": "1.234"}, {"invoiceId": "in_paid1"}, {"invoiceId": "x"},
        {"invoiceId": "in_paid2", "amountSek": 1, "attempt": -1}]})
    assert status == 400
    assert set(body["fields"]) == {"method", "reason", "items.0.amountSek", "items.1.invoiceId", "items.2.invoiceId",
                                   "items.3.attempt"}
    status, body = _post(billed, {"requestId": None, "method": "refund", "items": []})
    assert status == 400 and set(body["fields"]) == {"requestId", "items"}


def test_webhook_after_the_console_counts_nothing_twice(billed, stripe):
    """credit_note.created arrives after the console recorded the note: the
    same CREDIT# row and flags, so the day rows stay put."""
    from app import billing
    _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 125}]})
    before = (_day_total(billed, "creditedSek"), _day_total(billed, "refundedSek"))
    assert billing.record_credit_note(billed, stripe["notes"][0]) == []
    assert (_day_total(billed, "creditedSek"), _day_total(billed, "refundedSek")) == before == (
        Decimal("100.00"), Decimal("100.00"))


def test_finance_collected_is_net_of_refunds(billed, stripe):
    _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 250}]})
    status, body = call("GET /platform/finance/overview", query={"from": "2027-01-01", "to": "2027-01-31",
                                                                 "tenantId": billed})
    assert status == 200, body
    k = body["kpis"]
    # paid 1 000 + 100 + 1 000 (out of band) + 1 000 (in_other) ex VAT, 200 of it refunded
    assert k["collectedSek"] == 2900 and k["refundedSek"] == 200
    status, body = call("GET /platform/finance/invoices", query={"from": "2027-01-01", "to": "2027-01-31"})
    assert status == 200, body
    assert body["summary"]["collectedSek"] == 2900 and body["summary"]["refundedSek"] == 200


def test_amount_is_always_the_confirmed_one(billed, stripe):
    """No "everything left" without a figure: a ledger that understates
    what is left (a webhook row without postPaymentSek) must never let the
    api refund Stripe's larger figure."""
    status, body = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1"}]})
    assert status == 400 and set(body["fields"]) == {"items.0.amountSek"} and stripe["posts"] == 0


def test_webhook_row_without_post_payment_then_paid_refunds_only_what_was_confirmed(billed, stripe):
    from app import billing
    _post(billed, {"method": "credit", "items": [{"invoiceId": "in_open1", "amountSek": 250}]})
    tbl = boto3.resource("dynamodb", region_name=REGION).Table(FINANCE_TABLE)
    for r in tbl.query(KeyConditionExpression="PK = :p AND begins_with(SK, :c)",
                       ExpressionAttributeValues={":p": f"TENANT#{billed}", ":c": "CREDIT#"})["Items"]:
        tbl.update_item(Key={"PK": r["PK"], "SK": r["SK"]}, UpdateExpression="REMOVE postPaymentSek")
    inv = stripe["invoices"]["in_open1"]
    inv.update({"status": "paid", "amount_paid": inv["amount_remaining"], "amount_remaining": 0,
                "status_transitions": {**inv["status_transitions"], "paid_at": 1_800_400_000}})
    billing.record_invoice(billed, inv)
    shown = _invoices(billed)["in_open1"]["creditableSek"]
    assert shown == 750                      # an old row: the conservative figure
    _, body = _post(billed, {"requestId": "req-2", "method": "refund",
                             "items": [{"invoiceId": "in_open1", "amountSek": shown}]})
    assert body["results"][0]["ok"] and body["results"][0]["refundedSek"] == 750
    # the console met the row again and filled in what the note took from the payment
    assert billing.record_credit_note(billed, stripe["notes"][0]) == []
    assert _invoices(billed)["in_open1"]["creditableSek"] == 250


def _audits(tenant):
    rows = boto3.resource("dynamodb", region_name=REGION).Table("dev-tenant").query(
        KeyConditionExpression="PK = :p", ExpressionAttributeValues={":p": f"TENANT#{tenant}"})["Items"]
    return [a for a in rows if a.get("action") in ("invoice_refunded", "invoice_credited")]


def test_retry_after_a_failure_past_stripe_finds_the_note_and_audits_it(billed, stripe, monkeypatch):
    from app import billing
    real = billing.record_credit_note

    def boom(*a, **k):
        raise RuntimeError("ddb throttled")
    monkeypatch.setattr(billing, "record_credit_note", boom)
    _, first = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 1250}]})
    assert first["results"][0]["error"] == "internal_error" and stripe["posts"] == 1
    monkeypatch.setattr(billing, "record_credit_note", real)
    # the dialog retries a failed invoice with a new attempt (and the operator may even change the amount)
    _, again = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 1250, "attempt": 1}]})
    assert again["results"][0]["ok"] and again["results"][0]["creditNoteId"] == stripe["notes"][0]["id"]
    _, third = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 5, "attempt": 2}]})
    assert third["results"][0]["creditNoteId"] == stripe["notes"][0]["id"]
    assert stripe["posts"] == 1 and len(_audits(billed)) == 1
    assert _invoices(billed)["in_paid1"]["refundedSek"] == 1250


def test_audit_written_by_a_retry_when_the_first_audit_failed(billed, stripe, monkeypatch):
    from app import billing
    real = billing.write_audit
    monkeypatch.setattr(billing, "write_audit", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("down")))
    _, first = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 100}]})
    assert first["results"][0]["error"] == "internal_error"
    monkeypatch.setattr(billing, "write_audit", real)
    _, again = _post(billed, {"method": "refund", "items": [{"invoiceId": "in_paid1", "amountSek": 100, "attempt": 1}]})
    assert again["results"][0]["ok"] and stripe["posts"] == 1 and len(_audits(billed)) == 1


# ------------------------------------------------------------ onto Free after the month was invoiced
def _december(aws, tenant, stripe, *, status, in_stripe=True, **extra):
    """An agreement invoiced for December at 990 kr (1 237,50 kr incl VAT),
    now on Free."""
    from app import billing
    from app.core import to_ddb_value
    billing_map = {"customerId": CUS, "status": "active", "startsAt": "2026-12-01", "cycle": "advance",
                   "paidThrough": "2026-12-31", "pricedThrough": "2026-12-31",
                   "priceHistory": [{"from": "2026-12-01", "monthlySek": 990, "planName": "Starter"}], **extra}
    aws["ddb"].update_item(TableName="dev-tenant", Key={"PK": {"S": f"TENANT#{tenant}"}, "SK": {"S": "PROFILE"}},
                           UpdateExpression="SET billing = :b, planId = :p",
                           ExpressionAttributeValues={":b": to_ddb_value(billing_map), ":p": {"S": "free"}})
    inv = _invoice("in_dec", status=status, lines=(99_000,))
    inv["metadata"] = {"kind": "advance", "periodStart": "2026-12-01", "periodEnd": "2026-12-31"}
    if in_stripe:
        stripe["invoices"][inv["id"]] = inv
    billing.record_invoice(tenant, inv)
    return inv


def _onto_free(tenant, day):
    from app import billing
    from app.tenants import get_plan, get_profile
    return billing.after_plan_change(tenant, get_profile(tenant), get_plan("free"), "ops@booqy.se", exact=True, on=day)


def _audit_rows(aws, tenant, action):
    items = aws["ddb"].query(TableName="dev-tenant", KeyConditionExpression="PK = :p AND begins_with(SK, :a)",
                             ExpressionAttributeValues={":p": {"S": f"TENANT#{tenant}"}, ":a": {"S": "AUDIT#"}})["Items"]
    return [i for i in items if i.get("action", {}).get("S") == action]


def test_onto_free_credits_the_invoiced_days_on_an_open_invoice(finance, stripe, aws, tenant):  # noqa: F811
    """Onto Free on 21 Dec, December invoiced at 990 kr: 21 to 31 Dec (11
    of 31 days, 351,29 kr ex VAT) is credited on the open invoice, which
    then owes that much less; off Free again on 28 Dec, 28 to 31 Dec is
    invoiced again."""
    from datetime import date
    from app.tenants import get_plan, get_profile
    from app import billing
    _december(aws, tenant, stripe, status="open")
    out = _onto_free(tenant, date(2026, 12, 21))
    credit = out["credit"]
    assert credit["failed"] == [] and credit["creditedSek"] == Decimal("351.29")
    (note,) = stripe["notes"]
    assert note["invoice"] == "in_dec" and note["total"] == 43911 and note["type"] == "pre_payment"
    assert "21 dec till 31 dec 2026 krediteras" in note["memo"] and note["reason"] == "order_change"
    assert stripe["invoices"]["in_dec"]["amount_remaining"] == 123750 - 43911
    b = get_profile(tenant)["billing"]
    assert b["paidThrough"] == "2026-12-31" and b["pricedThrough"] == "2026-12-20"
    assert _audit_rows(aws, tenant, "billing_free_days_credited") and _audit_rows(aws, tenant, "invoice_credited")
    # a rerun never credits twice
    assert _onto_free(tenant, date(2026, 12, 21)).get("credit") is None and len(stripe["notes"]) == 1
    # off Free on 28 Dec: 28 to 31 Dec (4 of 31 days) is invoiced again, the Free days are not
    billing.after_plan_change(tenant, get_profile(tenant), get_plan("starter"), "ops@booqy.se", exact=True,
                              on=date(2026, 12, 28))
    profile = get_profile(tenant)
    ((start, end),) = billing.pending_advance(profile["billing"], date(2026, 12, 28))
    assert end == date(2026, 12, 31) and start <= date(2026, 12, 28)
    assert billing.plan_for_range(profile, start, end)["feeSek"] == Decimal("127.74")


def test_onto_free_after_a_paid_invoice_leaves_a_credit_on_the_balance(finance, stripe, aws, tenant):  # noqa: F811
    """Free until a date (a later invoice takes the balance): credited."""
    from datetime import date
    _december(aws, tenant, stripe, status="paid", freeUntil="2027-03-31")
    out = _onto_free(tenant, date(2026, 12, 1))       # the whole month, after the run
    assert out["credit"]["creditedSek"] == Decimal("990.00")
    (note,) = stripe["notes"]
    assert note["total"] == 123750 and note["type"] == "post_payment" and note["refunds"] == []
    assert out["credit"]["credited"][0]["method"] == "credit"


@pytest.mark.parametrize("extra", [{}, {"freeUntil": "2027-03-31", "endsAt": "2027-01-31"}])
def test_onto_free_with_no_later_invoice_refunds_a_paid_one(finance, stripe, aws, tenant, extra):  # noqa: F811
    """Free with no end date, or the agreement ending: no later invoice
    would take a balance, so the Free days are refunded to the card."""
    from datetime import date
    _december(aws, tenant, stripe, status="paid", **extra)
    out = _onto_free(tenant, date(2026, 12, 21))
    (credited,) = out["credit"]["credited"]
    assert credited["method"] == "refund" and out["credit"]["failed"] == []
    (note,) = stripe["notes"]
    assert note["refunds"] == [{"refund": "re_1", "amount_refunded": 43911}] and "återbetalas" in note["memo"]


def test_onto_free_never_refunds_an_invoice_paid_outside_stripe(finance, stripe, aws, tenant):  # noqa: F811
    from datetime import date
    inv = _december(aws, tenant, stripe, status="paid")
    inv["paid_out_of_band"] = True
    from app import billing
    billing.record_invoice(tenant, inv)
    out = _onto_free(tenant, date(2026, 12, 21))
    assert out["credit"]["credited"][0]["method"] == "credit" and stripe["notes"][0]["refunds"] == []


def test_onto_free_never_fails_when_the_credit_does(finance, stripe, aws, tenant):  # noqa: F811
    """Stripe can't find the invoice: the plan change goes through, the
    amount is audited and returned for the operator."""
    from datetime import date
    from app.tenants import get_profile
    _december(aws, tenant, stripe, status="open", in_stripe=False)
    out = _onto_free(tenant, date(2026, 12, 21))
    (failed,) = out["credit"]["failed"]
    assert failed["invoiceId"] == "in_dec" and failed["amountSek"] == Decimal("351.29") and failed["totalSek"] == Decimal("439.11")
    assert out["credit"]["notCreditedSek"] == Decimal("351.29") and stripe["notes"] == []
    # not credited: still priced and pending for the operator
    b = get_profile(tenant)["billing"]
    assert b["pricedThrough"] == "2026-12-31" and b["paidThrough"] == "2026-12-31"
    (pending,) = b["creditPending"]
    assert pending["from"] == "2026-12-21" and pending["invoiceId"] == "in_dec"
    assert _audit_rows(aws, tenant, "billing_free_days_credit_failed")
    from app import billing
    from app.tenants import get_plan
    # off Free again on 28 Dec: 28 to 31 Dec stays charged on December's
    # invoice (never invoiced twice) and the hand credit shrinks to 21 to
    # 27 Dec (7 of 31 days of 990 kr)
    billing.after_plan_change(tenant, get_profile(tenant), get_plan("starter"), "ops@booqy.se", exact=True,
                              on=date(2026, 12, 28))
    b = get_profile(tenant)["billing"]
    assert b["paidThrough"] == "2026-12-31"
    assert billing.pending_advance(b, date(2026, 12, 28)) == []
    (pending,) = b["creditPending"]
    assert pending["periodEnd"] == "2026-12-27" and Decimal(pending["amountSek"]) == Decimal("223.55")
    assert Decimal(pending["totalSek"]) == Decimal("279.44")
    assert _audit_rows(aws, tenant, "billing_free_days_credit_reduced")


def test_onto_free_saved_again_retries_a_failed_credit(finance, stripe, aws, tenant):  # noqa: F811
    from datetime import date
    from app.tenants import get_profile
    from app import billing
    inv = _december(aws, tenant, stripe, status="open")
    billing._mark(billing._invoice_row(tenant, inv), prices=[{"from": "2026-12-01", "monthlySek": 990, "planName": "Starter"}])
    stripe["fail"].add(inv["id"])
    assert _onto_free(tenant, date(2026, 12, 21))["credit"]["failed"]
    stripe["fail"].discard(inv["id"])
    stripe["keys"].clear()
    out = _onto_free(tenant, date(2026, 12, 21))
    assert out["credit"]["failed"] == [] and out["credit"]["creditedSek"] == Decimal("351.29")
    b = get_profile(tenant)["billing"]
    assert b["pricedThrough"] == "2026-12-20" and "creditPending" not in b


def test_onto_free_credits_what_the_invoice_charged_after_history_was_trimmed(finance, stripe, aws, tenant):  # noqa: F811
    """The price history no longer holds December's price (only a later
    one): the credit still takes back what December's invoice charged, from
    the prices kept on its ledger row."""
    from datetime import date
    from app import billing
    inv = _december(aws, tenant, stripe, status="open")
    row = billing._invoice_row(tenant, inv)
    billing._mark(row, prices=[{"from": "2026-12-01", "monthlySek": 990, "planName": "Starter"}])
    billing._write_billing(tenant, {"priceHistory": [{"from": "2027-01-01", "monthlySek": 1990, "planName": "Growth"}]})
    out = _onto_free(tenant, date(2026, 12, 21))
    assert out["credit"]["creditedSek"] == Decimal("351.29") and out["credit"]["failed"] == []


def test_onto_free_skips_an_invoice_with_too_little_left(finance, stripe, aws, tenant):  # noqa: F811
    """Two invoices hold the day: the newest has too little left (mostly
    credited already), so the credit goes on the one that still has it."""
    from datetime import date
    from app import billing
    _december(aws, tenant, stripe, status="open")
    inv = _invoice("in_small", status="open", lines=(99_000,))
    inv["metadata"] = {"kind": "advance", "periodStart": "2026-12-10", "periodEnd": "2026-12-31"}
    inv["created"] = 1_800_100_000
    inv["amount_remaining"] = 1_000
    stripe["invoices"][inv["id"]] = inv
    billing.record_invoice(tenant, inv)
    out = _onto_free(tenant, date(2026, 12, 21))
    (credited,) = out["credit"]["credited"]
    assert credited["invoiceId"] == "in_dec" and out["credit"]["failed"] == []


def test_onto_free_when_stripe_cannot_say_if_the_note_was_made(finance, stripe, aws, tenant, monkeypatch):  # noqa: F811
    """The credit failed and Stripe can't be asked whether a note was made:
    reported to check Stripe first, never as a plain hand credit."""
    from datetime import date
    from app import billing
    inv = _december(aws, tenant, stripe, status="open")
    stripe["fail"].add(inv["id"])
    monkeypatch.setattr(billing, "_existing_note", lambda *a, **k: (_ for _ in ()).throw(billing.ApiError(
        502, "stripe_error", "Stripe: timeout")))
    (failed,) = _onto_free(tenant, date(2026, 12, 21))["credit"]["failed"]
    assert failed["error"] == "check_stripe" and failed["requestId"] in failed["message"]


def test_onto_free_after_a_change_on_the_first_credits_what_december_charged(finance, stripe, aws, tenant):  # noqa: F811
    """Growth recorded from 1 Jan before the 1 Dec run: December was
    invoiced at Starter's 990 kr, so onto Free on 21 Dec credits 11 days of
    990 kr, not of Growth's price; January is not billed at Growth."""
    from datetime import date
    from app import billing
    from app.tenants import get_profile
    _december(aws, tenant, stripe, status="open")
    b = get_profile(tenant)["billing"]
    b["priceHistory"] = [{"from": "2026-11-01", "monthlySek": 790, "planName": "Starter"},
                         {"from": "2026-12-01", "monthlySek": 990, "planName": "Starter"},
                         {"from": "2027-01-01", "monthlySek": 1990, "planName": "Growth"}]
    billing._write_billing(tenant, billing._invoiced_through(b, date(2026, 12, 31), priced=True, start=date(2026, 12, 1)))
    out = _onto_free(tenant, date(2026, 12, 21))
    assert out["credit"]["creditedSek"] == Decimal("351.29") and out["credit"]["failed"] == []
    history = get_profile(tenant)["billing"]["priceHistory"]
    assert [(h["from"], h["monthlySek"]) for h in history] == [("2026-12-01", 990), ("2026-12-21", 0)]


def test_onto_free_again_credits_the_invoice_made_off_free(finance, stripe, aws, tenant):  # noqa: F811
    """Free on 5 Dec (credited on December's invoice), off Free on 10 Dec
    (10 to 31 Dec invoiced again), Free again on 15 Dec: 15 to 31 Dec is
    credited on the invoice from 10 Dec, the one that charged them."""
    from datetime import date
    from app import billing
    from app.tenants import get_plan, get_profile
    _december(aws, tenant, stripe, status="open")
    _onto_free(tenant, date(2026, 12, 5))
    billing.after_plan_change(tenant, get_profile(tenant), get_plan("starter"), "ops@booqy.se", exact=True,
                              on=date(2026, 12, 10))
    inv = _invoice("in_b10", status="open", lines=(70_258,))      # 22 of 31 days of 990 kr
    inv["metadata"] = {"kind": "advance", "periodStart": "2026-12-10", "periodEnd": "2026-12-31"}
    inv["created"] = 1_800_100_000
    stripe["invoices"][inv["id"]] = inv
    billing.record_invoice(tenant, inv)
    billing._write_billing(tenant, {"paidThrough": "2026-12-31", "pricedThrough": "2026-12-31"})
    out = _onto_free(tenant, date(2026, 12, 15))
    (credited,) = out["credit"]["credited"]
    assert credited["invoiceId"] == "in_b10" and out["credit"]["failed"] == []
    assert credited["amountSek"] == Decimal("542.90")                # 17 of 31 days of 990 kr
    assert [n["invoice"] for n in stripe["notes"]] == ["in_dec", "in_b10"]


def test_onto_free_with_the_note_made_but_bookkeeping_failed_is_not_for_hand_crediting(
        finance, stripe, aws, tenant, monkeypatch):  # noqa: F811
    from datetime import date
    from app import billing

    def boom(*a, **k):
        raise RuntimeError("ddb throttled")
    _december(aws, tenant, stripe, status="open")
    monkeypatch.setattr(billing, "record_credit_note", boom)
    out = _onto_free(tenant, date(2026, 12, 21))
    (credited,) = out["credit"]["credited"]
    assert out["credit"]["failed"] == [] and credited["creditNoteId"] == stripe["notes"][0]["id"]
    assert "ddb throttled" in credited["warning"] and credited["createdNotRecorded"] is True
    assert not _audit_rows(aws, tenant, "billing_free_days_credit_failed")


def test_onto_free_note_made_and_recorded_on_the_second_try(finance, stripe, aws, tenant, monkeypatch):  # noqa: F811
    from datetime import date
    from app import billing
    real, calls = billing.record_credit_note, []

    def once(*a, **k):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("ddb throttled")
        return real(*a, **k)
    _december(aws, tenant, stripe, status="open")
    monkeypatch.setattr(billing, "record_credit_note", once)
    (credited,) = _onto_free(tenant, date(2026, 12, 21))["credit"]["credited"]
    assert credited["createdNotRecorded"] is False and len(calls) == 2
    assert billing.credits_by_invoice(tenant)["in_dec"]["creditedSek"] == Decimal("439.11")


# ------------------------------------------------------------ a failed Free credit, credited by hand
def _failed_free_credit(aws, tenant, stripe):
    """December (990 kr) open; onto Free on 21 Dec, the credit fails:
    439,11 kr incl VAT pending for the operator."""
    from datetime import date
    inv = _december(aws, tenant, stripe, status="open")
    stripe["fail"].add(inv["id"])
    (failed,) = _onto_free(tenant, date(2026, 12, 21))["credit"]["failed"]
    stripe["fail"].discard(inv["id"])
    assert failed["totalSek"] == Decimal("439.11")
    return inv


def _off_free(tenant, day):
    from app import billing
    from app.tenants import get_plan, get_profile
    billing.after_plan_change(tenant, get_profile(tenant), get_plan("starter"), "ops@booqy.se", exact=True, on=day)
    return get_profile(tenant)["billing"]


def test_a_hand_credit_in_the_console_settles_the_failed_free_credit(finance, stripe, aws, tenant):  # noqa: F811
    """The operator credits the pending 439,11 kr on the Billing tab: no
    longer pending, the Free days are no longer priced, so off Free on 28
    Dec, 28 to 31 Dec is invoiced again (never given away)."""
    from datetime import date
    from app import billing
    from app.tenants import get_profile
    _failed_free_credit(aws, tenant, stripe)
    status, body = _post(tenant, {"method": "credit", "items": [{"invoiceId": "in_dec", "amountSek": "439.11"}]})
    assert status == 200 and body["ok"] == 1
    b = get_profile(tenant)["billing"]
    assert "creditPending" not in b and b["pricedThrough"] == "2026-12-20" and b["paidThrough"] == "2026-12-31"
    assert _audit_rows(aws, tenant, "billing_free_days_credit_settled")
    b = _off_free(tenant, date(2026, 12, 28))
    assert b["paidThrough"] == "2026-12-27"
    ((start, end),) = billing.pending_advance(b, date(2026, 12, 28))
    assert (start, end) == (date(2026, 12, 28), date(2026, 12, 31))
    assert billing.plan_for_range(get_profile(tenant), start, end)["feeSek"] == Decimal("127.74")


def test_a_hand_credit_made_outside_the_console_is_found_off_free(finance, stripe, aws, tenant):  # noqa: F811
    """Credited in Stripe (the webhook wrote the CREDIT# row): off Free on 28
    Dec it counts as the credit that failed, 28 to 31 Dec is invoiced again."""
    from datetime import date
    from app import billing
    _failed_free_credit(aws, tenant, stripe)
    finance.put_item(Item={"PK": f"TENANT#{tenant}", "SK": "CREDIT#2026-12-22#cn_hand", "creditNoteId": "cn_hand",
                           "invoiceId": "in_dec", "totalSek": Decimal("439.11"), "amountSek": Decimal("351.29"),
                           "refundedSek": Decimal(0), "createdAt": "2026-12-22T09:00:00Z"})
    b = _off_free(tenant, date(2026, 12, 28))
    assert "creditPending" not in b and b["pricedThrough"] == "2026-12-20" and b["paidThrough"] == "2026-12-27"
    assert billing.pending_advance(b, date(2026, 12, 28)) == [(date(2026, 12, 28), date(2026, 12, 31))]
    assert not _audit_rows(aws, tenant, "billing_free_days_credit_reduced")


def test_a_hand_credit_from_before_the_failure_does_not_count(finance, stripe, aws, tenant):  # noqa: F811
    from datetime import date
    _failed_free_credit(aws, tenant, stripe)
    finance.put_item(Item={"PK": f"TENANT#{tenant}", "SK": "CREDIT#2026-12-10#cn_old", "creditNoteId": "cn_old",
                           "invoiceId": "in_dec", "totalSek": Decimal("500.00"), "amountSek": Decimal("400.00"),
                           "refundedSek": Decimal(0), "createdAt": "2026-12-10T09:00:00Z"})
    b = _off_free(tenant, date(2026, 12, 28))
    assert b["paidThrough"] == "2026-12-31" and b["creditPending"][0]["periodEnd"] == "2026-12-27"


def test_a_hand_credit_after_the_move_off_free_only_clears_the_list(finance, stripe, aws, tenant):  # noqa: F811
    """Off Free first (the pending credit shrinks to 21 to 27 Dec, 279,44
    kr), then credited by hand: dropped, 28 to 31 Dec stays charged."""
    from datetime import date
    from app.tenants import get_profile
    _failed_free_credit(aws, tenant, stripe)
    b = _off_free(tenant, date(2026, 12, 28))
    assert b["creditPending"][0]["offFrom"] == "2026-12-28"
    status, body = _post(tenant, {"method": "credit", "items": [{"invoiceId": "in_dec", "amountSek": "279.44"}]})
    assert status == 200 and body["ok"] == 1
    b = get_profile(tenant)["billing"]
    assert "creditPending" not in b and b["pricedThrough"] == "2026-12-31" and b["paidThrough"] == "2026-12-31"


def test_a_smaller_hand_credit_leaves_the_free_credit_pending(finance, stripe, aws, tenant):  # noqa: F811
    from app.tenants import get_profile
    _failed_free_credit(aws, tenant, stripe)
    status, body = _post(tenant, {"method": "credit", "items": [{"invoiceId": "in_dec", "amountSek": "100"}]})
    assert status == 200 and body["ok"] == 1
    b = get_profile(tenant)["billing"]
    assert b["creditPending"] and b["pricedThrough"] == "2026-12-31"


# ------------------------------------------------------------ off, on and off Free the same day
def test_an_invoice_credited_from_its_first_day_no_longer_invoices_it(finance, stripe, aws, tenant, monkeypatch):  # noqa: F811
    """Free from 1 Dec (December's invoice credited from its first day), off
    Free the same day: December is invoiced anew, with its own keys, never
    matched to the credited invoice."""
    from datetime import date
    from app import billing
    from app.tenants import get_profile
    monkeypatch.setenv("BILLING_TAX_RATE_ID", "txr_vat25")
    inv = _december(aws, tenant, stripe, status="open", freeUntil="2027-03-31")
    inv["metadata"].update({"tenantId": tenant})
    _onto_free(tenant, date(2026, 12, 1))
    row = billing._invoice_row(tenant, inv)
    assert billing._ledger(tenant)[0]["creditedFrom"] == "2026-12-01"
    assert billing._invoices_for(tenant, "advance", date(2026, 12, 1)) == (False, ["in_dec"])
    b = _off_free(tenant, date(2026, 12, 1))
    assert b["paidThrough"] == "2026-11-30"
    assert billing.pending_advance(b, date(2026, 12, 1)) == [(date(2026, 12, 1), date(2026, 12, 31))]
    fake, made = billing.stripe_request, []

    class Made(Exception):
        pass

    def wrapper(method, path, params=None, **kw):
        if method == "GET" and path == "/invoices":
            return {"data": [inv]}                       # Stripe still lists the credited one
        if method == "GET" and path.startswith("/customers/"):
            return {}
        if method == "POST" and path == "/invoices":
            made.append(kw.get("idempotency_key"))
            raise Made()
        return fake(method, path, params, **kw)
    monkeypatch.setattr(billing, "stripe_request", wrapper)
    monkeypatch.setattr(billing, "compliance_params", lambda: {})
    profile = get_profile(tenant)
    with pytest.raises(Made):
        billing.build_invoice(tenant, profile, date(2026, 12, 1), date(2026, 12, 31), billing.plan_of(profile), "invoicing")
    assert made == [f"inv-advance-{tenant}-2026-12-01-r1"]
    # an invoice credited from a later day still invoices its stretch
    billing._mark(row, creditedFrom="2026-12-05")
    assert billing._invoices_for(tenant, "advance", date(2026, 12, 1)) == (True, [])
