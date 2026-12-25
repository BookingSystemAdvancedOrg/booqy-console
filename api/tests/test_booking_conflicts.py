"""Booking an invoice while the Stripe webhook books on the same rows: tried
again, never dropped, never twice."""
from decimal import Decimal

import pytest
from botocore.exceptions import ClientError

from conftest import call
from test_billing import _accept_terms, _activate, _ago, _fee_invoices, _ledger, _row, _start, finance, mails, ops, stripe  # noqa: F401

DAY = "2026-12-01"
INVOICE = {"id": "in_1", "status": "open", "customer": "cus_1", "currency": "sek", "total": 123750, "tax": 24750,
           "total_excluding_tax": 99000, "amount_due": 123750, "amount_paid": 0, "amount_remaining": 123750,
           "created": 1796083200, "status_transitions": {"finalized_at": 1796083200}}


@pytest.fixture
def conflicts(finance, tenant, monkeypatch):  # noqa: F811
    """The next `left` bookings meet another transaction on the same rows."""
    from app import billing
    ddb = billing.client("dynamodb")
    real, state = ddb.transact_write_items, {"left": 0, "calls": 0, "codes": ["None", "TransactionConflict"]}

    def write(**kwargs):
        state["calls"] += 1
        if state["left"]:
            state["left"] -= 1
            raise ClientError({"Error": {"Code": "TransactionCanceledException", "Message": "x"},
                               "CancellationReasons": [{"Code": c} for c in state["codes"]]}, "TransactWriteItems")
        return real(**kwargs)

    monkeypatch.setattr(ddb, "transact_write_items", write)
    monkeypatch.setattr(billing.time, "sleep", lambda _s: None)
    return state


def _invoiced(table, tenant):
    return table.get_item(Key={"PK": f"TENANT#{tenant}", "SK": f"DAY#{DAY}"}).get("Item", {}).get("invoicedSek")


def test_a_conflict_is_tried_again_and_books_once(finance, conflicts, tenant):  # noqa: F811
    from app.billing import record_invoice
    conflicts["left"] = 2
    assert record_invoice(tenant, INVOICE) == ["invoiced"]
    assert conflicts["calls"] == 3 and _invoiced(finance, tenant) == Decimal("990")
    assert record_invoice(tenant, INVOICE) == []                      # booked already
    assert conflicts["calls"] == 4 and _invoiced(finance, tenant) == Decimal("990")


def test_a_lasting_conflict_is_an_error_to_retry(finance, conflicts, stripe, aws, tenant):  # noqa: F811
    from app import core
    from app.billing import record_invoice
    from app.tenants import tkey
    conflicts["left"] = 5
    with pytest.raises(core.ApiError) as err:
        record_invoice(tenant, INVOICE)
    assert (err.value.status, err.value.code, conflicts["calls"]) == (503, "booking_conflict", 5)
    # Import from Stripe says so, and the next import books it
    aws["ddb"].update_item(TableName="dev-tenant", Key=tkey(tenant), UpdateExpression="SET billing = :b",
                           ExpressionAttributeValues={":b": {"M": {"customerId": {"S": "cus_1"}}}})
    stripe["invoices"] = [INVOICE]
    conflicts["left"] = 5
    status, body = call("POST /platform/finance/stripe-sync")
    assert status == 200 and body["sync"]["booked"] == 0 and "books were busy" in body["sync"]["errors"][0]
    status, body = call("POST /platform/finance/stripe-sync")
    assert body["sync"]["booked"] == 1 and body["sync"]["errors"] == [] and _invoiced(finance, tenant) == Decimal("990")


@pytest.mark.parametrize("codes,answer", [(["ConditionalCheckFailed", "None"], False),
                                          (["ConditionalCheckFailed", "TransactionConflict"], False),
                                          (["None", "ThrottlingError"], ClientError)])
def test_only_a_booked_row_means_booked(finance, conflicts, tenant, codes, answer):  # noqa: F811
    from app.billing import _book
    conflicts.update(left=1, codes=codes)
    key = {"PK": f"TENANT#{tenant}", "SK": f"INVOICE#{DAY}#in_1"}
    if answer is False:
        assert _book(key, "bookedInvoiced", tenant, DAY, "invoicedSek", Decimal("990")) is False
    else:
        with pytest.raises(answer):
            _book(key, "bookedInvoiced", tenant, DAY, "invoicedSek", Decimal("990"))
    assert conflicts["calls"] == 1


def test_a_month_that_could_not_be_booked_is_booked_by_the_next_run(finance, conflicts, stripe, aws, tenant):  # noqa: F811
    from app.billing import list_invoices, run_invoicing
    _activate(aws, tenant)
    _start(tenant)
    conflicts["left"] = 5
    out = run_invoicing("invoicing", only=tenant)
    assert out["invoices"] == [] and "books were busy" in out["errors"][0]["error"]
    (row,) = [r for r in finance.scan()["Items"] if r["SK"].startswith("INVOICE#")]
    assert "bookedInvoiced" not in row and row["feeSek"] == row["subtotalSek"]      # the rest of the row is complete
    out = run_invoicing("invoicing", only=tenant)
    assert out["errors"] == [] and len(stripe["oneoff"]) == 1                       # one invoice, now booked
    (row,) = [r for r in finance.scan()["Items"] if r["SK"].startswith("INVOICE#")]
    days = [r for r in finance.scan()["Items"] if r["SK"].startswith("DAY#")]
    assert row["bookedInvoiced"] and sum(d.get("invoicedSek", 0) for d in days) == row["subtotalSek"]
    run_invoicing("invoicing", only=tenant)
    assert len(stripe["oneoff"]) == 1 and len(list_invoices(tenant)) == 1


def test_a_fee_that_could_not_be_booked_is_never_invoiced_again(finance, conflicts, stripe, aws, tenant, mails, ops):  # noqa: F811
    from app.handler import handler
    _activate(aws, tenant)
    _start(tenant)
    _accept_terms(aws, tenant)
    _ledger(finance, tenant, "in_b", status="open", dueDate=_ago(3))
    conflicts["left"] = 5
    handler({"financeTask": "dunning"}, None)
    assert conflicts["left"] == 0 and len(_fee_invoices(stripe)) == 1
    assert _row(finance, tenant, "in_b")["reminderFeeSek"] == 60
    stripe["keys"].clear()                                                          # Stripe forgets a key after a day
    handler({"financeTask": "dunning"}, None)
    assert len(_fee_invoices(stripe)) == 1
