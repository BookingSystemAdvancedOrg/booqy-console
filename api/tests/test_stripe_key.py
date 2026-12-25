"""The platform Stripe key was rotated while a container was warm."""
import io
import json
import urllib.error

import pytest

from app import core, stripe_connect


@pytest.fixture
def api(aws, monkeypatch):
    """Stripe accepting only `good`; `seen` = (key, Idempotency-Key) per call."""
    state = {"good": "rk_test_x", "seen": []}

    def urlopen(req, timeout):
        key = req.get_header("Authorization").removeprefix("Bearer ")
        state["seen"].append((key, req.get_header("Idempotency-key")))
        if key != state["good"]:
            raise urllib.error.HTTPError(req.full_url, 401, "Unauthorized", {}, io.BytesIO(b'{"error": {"message": "Invalid API Key"}}'))
        return io.BytesIO(b'{"id": "cus_1"}')

    monkeypatch.setattr(stripe_connect.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(stripe_connect, "_key_cache", {})
    return state


def _rotate(key):
    core.client("secretsmanager").put_secret_value(SecretId="dev-stripe/api-key", SecretString=json.dumps({"apiKey": key}))


def test_a_rotated_key_is_read_again(api):
    assert stripe_connect.stripe_request("GET", "/customers/cus_1") == {"id": "cus_1"}
    _rotate("rk_test_new")
    api.update(good="rk_test_new", seen=[])
    assert stripe_connect.stripe_request("POST", "/customers", {"name": "Roma"}, idempotency_key="k1") == {"id": "cus_1"}
    assert api["seen"] == [("rk_test_x", "k1"), ("rk_test_new", "k1")]
    api["seen"].clear()
    stripe_connect.stripe_request("GET", "/customers/cus_1")
    assert api["seen"] == [("rk_test_new", None)]                      # kept for the next call


@pytest.mark.parametrize("rotated,calls", [(False, 1), (True, 2)])
def test_a_refused_key_is_booqys_error_to_retry(api, rotated, calls, caplog):
    api["good"] = "another"
    stripe_connect._api_key()
    if rotated:
        _rotate("rk_test_new")
    with pytest.raises(core.ApiError) as err:
        stripe_connect.stripe_request("GET", "/customers/cus_1")
    assert (err.value.status, err.value.code, len(api["seen"])) == (503, "stripe_key_refused", calls)
    assert "STRIPE_KEY_REFUSED" in caplog.text and "rk_test" not in caplog.text + err.value.message
    api["good"] = "rk_test_fixed"                                      # repaired in the secret: the next call works
    _rotate("rk_test_fixed")
    assert stripe_connect.stripe_request("GET", "/customers/cus_1") == {"id": "cus_1"}
