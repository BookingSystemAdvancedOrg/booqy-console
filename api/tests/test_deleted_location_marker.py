"""Deleting a location keeps its id in a DELETEDLOCATION# row, so guest
export, erasure, retention and the purge (application repo) still reach its
data. The console never shows the marker as a location."""
import boto3

from conftest import REGION, call


def test_delete_leaves_a_marker_that_is_not_listed(aws, tenant):
    p = {"tenantId": tenant}
    loc = call("GET /platform/tenants/{tenantId}/locations", p)[1]["locations"][0]["locationId"]
    assert call("DELETE /platform/tenants/{tenantId}/locations/{locationId}", {**p, "locationId": loc})[0] == 200
    table = boto3.resource("dynamodb", region_name=REGION).Table("dev-location")
    rows = {r["SK"]: r for r in table.scan()["Items"] if r["PK"] == f"TENANT#{tenant}"}
    marker = rows[f"DELETEDLOCATION#{loc}"]
    assert marker["deletedAt"] and "locationId" not in marker      # byLocationId must not resolve it
    assert f"LOCATION#{loc}" not in rows
    assert call("GET /platform/tenants/{tenantId}/locations", p)[1]["locations"] == []
    assert call("GET /platform/tenants/{tenantId}", p)[1]["locations"] == []
    assert call("DELETE /platform/tenants/{tenantId}/locations/{locationId}", {**p, "locationId": loc})[0] == 404
