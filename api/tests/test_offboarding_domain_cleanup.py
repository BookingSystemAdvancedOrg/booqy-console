"""Offboarding an own domain: marked removed only when release worked, and
then with the cleanup remove() does (which refuses the order afterwards)."""

import boto3

from conftest import REGION, call
from test_api import _activate
from test_own_domains import _connected_live, _slug, _update, od  # noqa: F401 - od is a fixture
from test_zones import _zone

REMOVE = "DELETE /platform/tenants/{tenantId}/zones/{domain}"


def _offboard(aws, tenant):
    _activate(aws, tenant)
    status, _ = call("POST /platform/tenants/{tenantId}/offboard", {"tenantId": tenant}, {"confirmSlug": "pizzeria-roma"})
    assert status == 202


def test_failed_301_removal_keeps_the_order_so_remove_retries(od, aws, tenant, monkeypatch):  # noqa: F811
    from app import own_domains
    _connected_live(od, aws, tenant)
    real = own_domains.unredirect

    def broken(*args):
        raise RuntimeError("throttled")
    monkeypatch.setattr(own_domains, "unredirect", broken)
    _offboard(aws, tenant)
    assert _zone(aws, tenant, "roma.se")["status"] == "live"
    monkeypatch.setattr(own_domains, "unredirect", real)
    status, _ = call(REMOVE, {"tenantId": tenant, "domain": "roma.se"})
    assert status == 202 and od.kvs.keys == {}


def test_failed_dev_unmount_is_not_recorded_as_done(od, aws, tenant, monkeypatch):  # noqa: F811
    from app import site
    from app.core import ApiError
    _connected_live(od, aws, tenant)
    _update(aws, tenant, "ZONE#roma.se", devStatus="live")

    def broken(payload):
        raise ApiError(502, "site_failed", "no answer")
    monkeypatch.setattr(site, "invoke", broken)
    _offboard(aws, tenant)
    z = _zone(aws, tenant, "roma.se")
    assert z["status"] == "live" and z["devStatus"] == "live"


def test_offboarding_releases_the_claim_of_a_records_domain(od, aws, tenant):  # noqa: F811
    _slug(aws, tenant)
    call("POST /platform/tenants/{tenantId}/domains/records", {"tenantId": tenant}, {"domain": "roma.se"})
    _update(aws, tenant, "ZONE#roma.se", status="live")
    _offboard(aws, tenant)
    assert _zone(aws, tenant, "roma.se")["status"] == "removed"
    assert "Item" not in aws["ddb"].get_item(TableName="dev-tenant", Key={"PK": {"S": "DOMAIN#roma.se"}, "SK": {"S": "TENANT"}})


def test_offboarding_takes_the_site_records_out_of_our_zone(od, aws, tenant):  # noqa: F811
    z = _connected_live(od, aws, tenant)
    _offboard(aws, tenant)
    r53 = boto3.client("route53", region_name=REGION)
    names = {(r["Name"], r["Type"]) for r in r53.list_resource_record_sets(HostedZoneId=z["hostedZoneId"])["ResourceRecordSets"]}
    assert ("roma.se.", "A") not in names and ("www.roma.se.", "CNAME") not in names
    assert ("roma.se.", "NS") in names
