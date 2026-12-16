"""Small behaviours fixed in the cleanup pass: money text, claims, the operator sub, route merging."""

import logging
from decimal import Decimal

import pytest
from botocore.exceptions import ClientError

from app import billing, core, zones


def test_kr_formats_negative_amounts():
    assert billing._kr(Decimal("-12.50")) == "-12,50 kr"
    assert billing._kr(Decimal("-1234")) == "-1 234 kr"
    assert billing._kr(Decimal("1234.5")) == "1 234,50 kr"
    assert billing._kr(None) == "0 kr"


def test_operator_sub_accepts_only_a_safe_sub():
    class Req:
        def __init__(self, sub):
            self.claims = {"sub": sub}
    assert core.operator_sub(Req("abc-123_X")) == "abc-123_X"
    for bad in (None, "", "a b", "a/b", "x" * 129, "ok\n", 12):
        with pytest.raises(core.ApiError) as e:
            core.operator_sub(Req(bad))
        assert e.value.status == 403 and e.value.message == core.FORBIDDEN_OPERATOR
    assert not core.is_safe_sub("ok\n")


def test_every_module_route_is_merged_without_a_silent_overwrite():
    from app import handler
    for module in (handler.backdrop, handler.avatar, handler.printers, handler.notices, handler.cost_report, handler.drive):
        for key, fn in module.ROUTES.items():
            assert handler.ROUTES[key] is fn
    with pytest.raises(RuntimeError):
        handler.merge_routes(handler.ROUTES, [handler.backdrop])


class _Ddb:
    def __init__(self, code):
        self.code = code

    def delete_item(self, **_):
        raise ClientError({"Error": {"Code": self.code, "Message": "x"}}, "DeleteItem")


def test_release_claim_ignores_a_lost_claim_but_logs_other_failures(monkeypatch, caplog):
    monkeypatch.setenv("TENANT_TABLE_NAME", "t")
    monkeypatch.setattr(zones, "client", lambda _name: _Ddb("ConditionalCheckFailedException"))
    with caplog.at_level(logging.WARNING, logger="platform-tenants"):
        zones._release_claim("t1", "roma.se")
    assert "not released" not in caplog.text
    monkeypatch.setattr(zones, "client", lambda _name: _Ddb("ThrottlingException"))
    with caplog.at_level(logging.WARNING, logger="platform-tenants"):
        zones._release_claim("t1", "roma.se")
    assert "roma.se" in caplog.text and "not released" in caplog.text


def test_credited_from_write_failure_is_reported_not_swallowed(monkeypatch):
    from datetime import date
    row = {"invoiceId": "in_1", "PK": "P", "SK": "S"}

    def boom(*_a, **_k):
        raise ClientError({"Error": {"Code": "ProvisionedThroughputExceededException", "Message": "x"}}, "UpdateItem")
    monkeypatch.setattr(billing, "_mark", boom)
    assert billing._mark_credited_from(row, date(2026, 12, 1)) is False
    assert "creditedFrom" not in row
    monkeypatch.setattr(billing, "_mark", lambda *_a, **_k: None)
    assert billing._mark_credited_from(row, date(2026, 12, 1)) is True
    assert row["creditedFrom"] == "2026-12-01"
