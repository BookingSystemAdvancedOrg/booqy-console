"""Booking an invoice while the Stripe webhook books on the same rows: tried
again, never dropped, never twice."""
from decimal import Decimal

import pytest
from botocore.exceptions import ClientError

from conftest import call
from test_billing import finance, stripe  # noqa: F401 - fixtures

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
