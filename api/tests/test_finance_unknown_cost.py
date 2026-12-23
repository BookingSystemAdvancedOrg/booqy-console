"""Cost figures that aren't known are null, never zero: before Cost Explorer
has the range, and the cost split of a single location."""
from datetime import datetime, timezone

from conftest import call
from test_billing import finance, stripe  # noqa: F401 - fixtures
from test_finance import no_live_rate, two_tenants  # noqa: F401 - fixtures

COSTS = ("costUsd", "costSplitUsd", "smsCostUsd", "costPerBookingUsd", "costPerOrderUsd", "marginSek", "marginPct")


def test_customer_rows_have_no_margin_before_the_aws_cost_is_loaded(two_tenants):  # noqa: F811
    tenant, _ = two_tenants
    month = datetime.now(timezone.utc).date().isoformat()[:7]
    query = {"from": f"{month}-01", "to": f"{month}-01"}
    status, body = call("GET /platform/finance/overview", query=query)
    assert status == 200 and body["kpis"]["costLoaded"] is False
    assert [t["mrrSek"] > 0 for t in body["tenants"]] == [True, True]
    for row in body["tenants"]:
        assert [row[k] for k in COSTS] == [None] * len(COSTS)
    assert [body["kpis"][k] for k in ("costPerBookingUsd", "costPerOrderUsd", "smsCostUsd")] == [None] * 3
    status, body = call("GET /platform/finance/tenants/{tenantId}", {"tenantId": tenant}, query=query)
    assert status == 200 and [body["tenant"][k] for k in COSTS] == [None] * len(COSTS)


def test_one_location_has_no_cost_split_or_sms_cost(two_tenants):  # noqa: F811
    _, other = two_tenants
    loc = call("GET /platform/tenants/{tenantId}", {"tenantId": other})[1]["locations"][0]["locationId"]
    status, body = call("GET /platform/finance/overview",
                        query={"from": "2026-10-01", "to": "2026-10-02", "tenantId": other, "locationId": loc})
    assert status == 200, body
    assert body["kpis"]["costSplitUsd"] is None and body["kpis"]["smsCostUsd"] is None
    row = body["tenants"][0]
    assert row["costSplitUsd"] is None and row["smsCostUsd"] is None and row["smsParts"] == 0
