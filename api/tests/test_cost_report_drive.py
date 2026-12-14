"""The cost report PDF in Google Drive (app/drive.py) against a fake Google:
connect and its single-use state, folders and files that are never
duplicated, recovery when someone moves or bins them, the daily task, the
once-a-month failure email, and no secret in an answer or a log."""
import base64
import hashlib
import json
import logging
import re
import urllib.parse

import boto3
import pytest

from conftest import REGION, Ctx, call
from test_billing import finance  # noqa: F401 - fixture
from test_cost_report import clock, invoice, november, seed  # noqa: F401 - fixture

DRIVE = "GET /platform/cost-report/drive"
CONNECT = "POST /platform/cost-report/drive/connect"
CALLBACK = "POST /platform/cost-report/drive/callback"
DISCONNECT = "POST /platform/cost-report/drive/disconnect"
UPLOAD = "POST /platform/cost-report/drive/upload"
CLIENT = {"client_id": "cid.apps.googleusercontent.com", "client_secret": "client-secret-value"}
REFRESH, ACCESS = "refresh-token-value", "access-token-value"
FOLDER = "application/vnd.google-apps.folder"


class Google:
    def __init__(self):
        self.files, self.n, self.token_calls, self.fail = {}, 0, [], None
        self.grant = {"refresh_token": REFRESH, "scope": "https://www.googleapis.com/auth/drive.file"}

    def add(self, name, mime, parents, content=b""):
        self.n += 1
        file_id = f"id{self.n}"
        self.files[file_id] = {"id": file_id, "name": name, "mimeType": mime, "parents": parents or ["my-drive"],
                               "trashed": False, "content": content}
        return file_id

    def path(self, file_id):
        parts = []
        while file_id in self.files:
            parts.append(self.files[file_id]["name"])
            file_id = self.files[file_id]["parents"][0]
        return "/".join(reversed(parts))

    def paths(self):
        return sorted(self.path(i) for i, f in self.files.items() if f["mimeType"] != FOLDER and not f["trashed"])

    def one(self, name):
        (file_id,) = [i for i, f in self.files.items() if f["name"] == name and not f["trashed"]]
        return file_id

    def __call__(self, method, url, headers, data=None):
        parsed = urllib.parse.urlsplit(url)
        query = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        if url.startswith("https://oauth2.googleapis.com/token"):
            form = dict(urllib.parse.parse_qsl(data.decode()))
            self.token_calls.append(form)
            if self.fail == "invalid_grant":
                return 400, b'{"error": "invalid_grant"}'
            grant = self.grant if form["grant_type"] == "authorization_code" else {}
            return 200, json.dumps({"access_token": ACCESS, **grant}).encode()
        assert headers["Authorization"] == f"Bearer {ACCESS}"
        if self.fail == "quota" and method in ("POST", "PATCH"):
            return 403, json.dumps({"error": {"errors": [{"reason": "storageQuotaExceeded"}]}}).encode()
        if parsed.path == "/drive/v3/files" and method == "GET":
            q = query["q"]
            name = re.search(r"name = '([^']*)'", q).group(1)
            folder = f"mimeType = '{FOLDER}'" in q
            parent = re.search(r"'([^']*)' in parents", q)
            hits = [{"id": i} for i, f in self.files.items() if f["name"] == name and not f["trashed"]
                    and (f["mimeType"] == FOLDER) == folder and (not parent or parent.group(1) in f["parents"])]
            return 200, json.dumps({"files": hits[:1]}).encode()
        if parsed.path == "/drive/v3/files" and method == "POST":
            meta = json.loads(data)
            return 200, json.dumps({"id": self.add(meta["name"], meta["mimeType"], meta.get("parents"))}).encode()
        if parsed.path.startswith("/drive/v3/files/"):
            item = self.files.get(parsed.path.rsplit("/", 1)[1])
            if item is None:
                return 404, b"{}"
            if method == "PATCH":
                item.update(json.loads(data))
            return 200, json.dumps({k: item[k] for k in ("id", "trashed", "parents")}).encode()
        if parsed.path == "/upload/drive/v3/files" and method == "POST":
            boundary = headers["Content-Type"].split("boundary=")[1].encode()
            parts = data.split(b"--" + boundary)
            meta = json.loads(parts[1].split(b"\r\n\r\n", 1)[1])
            content = parts[2].split(b"\r\n\r\n", 1)[1][:-2]
            file_id = self.add(meta["name"], meta["mimeType"], meta["parents"], content)
            return 200, json.dumps({"id": file_id, "webViewLink": f"https://drive.google.com/{file_id}"}).encode()
        if parsed.path.startswith("/upload/drive/v3/files/") and method == "PATCH":
            file_id = parsed.path.rsplit("/", 1)[1]
            self.files[file_id]["content"] = data
            return 200, json.dumps({"id": file_id, "webViewLink": f"https://drive.google.com/{file_id}"}).encode()
        raise AssertionError(f"unexpected Google call {method} {url}")


@pytest.fixture
def google(monkeypatch):
    from app import drive
    fake = Google()
    monkeypatch.setattr(drive, "_http", fake)
    return fake


@pytest.fixture
def secret(finance, monkeypatch):  # noqa: F811
    sm = boto3.client("secretsmanager", region_name=REGION)
    arn = sm.create_secret(Name="dev-cost-report/google-drive")["ARN"]      # as Terraform: no value
    monkeypatch.setenv("COST_REPORT_DRIVE_SECRET_ARN", arn)
    monkeypatch.setenv("ENVIRONMENT", "prod")                              # the one that writes to Drive
    monkeypatch.setenv("PLATFORM_ADMIN_APP_URL", "https://admin.example.se")

    class Secret:
        def put(self, value):
            sm.put_secret_value(SecretId=arn, SecretString=json.dumps(value))

        def get(self):
            return json.loads(sm.get_secret_value(SecretId=arn)["SecretString"])

    return Secret()


@pytest.fixture
def mails(monkeypatch):
    topic = boto3.client("sns", region_name=REGION).create_topic(Name="alerts")["TopicArn"]
    monkeypatch.setenv("ALERT_TOPIC_ARN", topic)
    from app import core
    sent = []
    monkeypatch.setattr(core.client("sns"), "publish", lambda **kw: sent.append(kw))
    return sent


@pytest.fixture
def connected(secret, google, clock):  # noqa: F811
    secret.put(CLIENT)
    connect()
    return secret


def connect(sub="sub-1"):
    status, body = call(CONNECT, body={}, sub=sub)
    assert status == 200, body
    query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(body["url"]).query))
    status, body = call(CALLBACK, body={"code": "auth-code", "state": query["state"]}, sub=sub)
    assert status == 200, body
    return query


def run():
    from app.handler import handler
    return handler({"financeTask": "costReportUpload"}, Ctx())


def drive_status():
    status, body = call(DRIVE, sub="sub-1")
    assert status == 200, body
    return body


@pytest.mark.parametrize("arn, url", [("", "https://admin.example.se"), ("keep", "")])
def test_not_configured_without_env(secret, google, monkeypatch, arn, url):
    secret.put(CLIENT)
    if arn == "":
        monkeypatch.delenv("COST_REPORT_DRIVE_SECRET_ARN")
    monkeypatch.setenv("PLATFORM_ADMIN_APP_URL", url)
    assert drive_status() == {"state": "not_configured", "lastUpload": None, "error": None, "demo": False}
    assert run() == {"status": "not_configured"}


@pytest.mark.parametrize("value", [None, {}, {"client_id": "only"}])
def test_not_configured_while_the_secret_is_empty(secret, google, value):
    if value is not None:
        secret.put(value)
    assert drive_status()["state"] == "not_configured"
    for route, body in ((CONNECT, {}), (DISCONNECT, {}), (UPLOAD, {"month": "2026-11"})):
        status, answer = call(route, body=body, sub="sub-1")
        assert status == 409 and answer["error"] == "drive_not_configured"
    assert run()["status"] == "not_configured" and google.token_calls == []


def test_connect_uses_pkce_and_drive_file_only(secret, google, clock):  # noqa: F811
    secret.put(CLIENT)
    assert drive_status()["state"] == "disconnected" and run()["status"] == "disconnected"
    query = connect()
    assert query["scope"] == "https://www.googleapis.com/auth/drive.file"
    assert query["redirect_uri"] == "https://admin.example.se/costs" and query["access_type"] == "offline"
    assert query["response_type"] == "code" and query["code_challenge_method"] == "S256"
    exchange = google.token_calls[-1]
    challenge = base64.urlsafe_b64encode(hashlib.sha256(exchange["code_verifier"].encode()).digest()).rstrip(b"=")
    assert query["code_challenge"] == challenge.decode() and exchange["redirect_uri"] == query["redirect_uri"]
    assert secret.get() == {**CLIENT, "refresh_token": REFRESH}
    assert drive_status() == {"state": "connected", "lastUpload": None, "error": None, "demo": False}


def _state(sub="sub-1"):
    _, body = call(CONNECT, body={}, sub=sub)
    return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(body["url"]).query))["state"]


def test_state_is_bound_single_use_and_expires(secret, google, clock, monkeypatch):  # noqa: F811
    secret.put(CLIENT)

    def refused(state, sub="sub-1"):
        status, body = call(CALLBACK, body={"code": "c", "state": state}, sub=sub)
        assert status == 400 and body["error"] == "drive_state_invalid"

    state = _state()
    refused(state, sub="sub-2")                      # another operator
    refused("something-else")
    assert call(CALLBACK, body={"code": "c", "state": state}, sub="sub-1")[0] == 200
    refused(state)                                   # used
    older, newer = _state(), _state()
    refused(older)                                   # replaced by a newer sign-in
    from app import drive
    real = drive.time.time
    monkeypatch.setattr(drive.time, "time", lambda: real() + drive.STATE_SECONDS + 1)
    refused(newer)                                   # expired
    assert len(google.token_calls) == 1


def test_connect_without_the_permission_stores_nothing(secret, google, clock):  # noqa: F811
    secret.put(CLIENT)
    google.grant = {"refresh_token": REFRESH, "scope": "openid"}
    status, body = call(CALLBACK, body={"code": "c", "state": _state()}, sub="sub-1")
    assert status == 400 and body["error"] == "drive_permission_missing" and secret.get() == CLIENT


def test_disconnect_forgets_only_the_token(connected):
    status, body = call(DISCONNECT, body={}, sub="sub-1")
    assert status == 200 and body["state"] == "disconnected" and connected.get() == CLIENT


def test_task_uploads_once_then_replaces_the_same_file_when_ready(finance, connected, google, clock):  # noqa: F811
    seed(finance, only=range(1, 30))
    assert run() == {"status": "done", "uploaded": []}                       # waiting: nothing
    assert google.files == {}
    seed(finance, pulled="2026-12-02T04:30:00.000Z")
    assert run()["uploaded"] == ["2026-11"]
    assert google.paths() == ["AWS/2026/11/cost_report_AWS_prod.pdf"]
    file_id = google.one("cost_report_AWS_prod.pdf")
    assert google.files[file_id]["content"].startswith(b"%PDF") and "Preliminär".encode("cp1252") in \
        google.files[file_id]["content"]
    assert run()["uploaded"] == []                                           # same state: not again
    seed(finance)
    assert run()["uploaded"] == ["2026-11"] and run()["uploaded"] == []
    assert google.one("cost_report_AWS_prod.pdf") == file_id and len(google.files) == 4
    assert "Preliminär".encode("cp1252") not in google.files[file_id]["content"]
    last = drive_status()["lastUpload"]
    assert last["month"] == "2026-11" and last["state"] == "ready" and last["url"].endswith(file_id) and last["at"]
    assert set(last) == {"month", "at", "url", "state"}


def test_a_ready_estimate_is_replaced_by_the_invoices(finance, connected, google, clock, monkeypatch):  # noqa: F811
    monkeypatch.setenv("ENVIRONMENT", "prod")
    seed(finance)
    assert run()["uploaded"] == ["2026-11"]
    file_id = google.one("cost_report_AWS_prod.pdf")
    finance.update_item(Key={"PK": "COSTREPORT", "SK": "UPLOAD#2026-11"},   # saved before fingerprints
                        UpdateExpression="REMOVE fingerprint")
    assert run()["uploaded"] == []                                           # it held the estimate
    november(finance)                                                        # the invoices arrive after ready
    assert run()["uploaded"] == ["2026-11"] and run()["uploaded"] == []
    content = google.files[google.one("cost_report_AWS_prod.pdf")]["content"]
    assert google.one("cost_report_AWS_prod.pdf") == file_id and "1 966,54".encode("cp1252") in content


def test_an_invoice_added_or_corrected_after_ready_uploads_again(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    invoice(finance, "EUINSE26-1")
    assert run()["uploaded"] == ["2026-11"] and run()["uploaded"] == []
    file_id = google.one("cost_report_AWS_prod.pdf")
    invoice(finance, "IINSE26-2", usd=("5.00", "1.25", "6.25"), sek=("50.00", "12.50", "62.50"))
    assert run()["uploaded"] == ["2026-11"]
    invoice(finance, "IINSE26-2", usd=("5.00", "1.25", "6.25"), sek=("40.00", "10.00", "50.00"))   # corrected
    assert run()["uploaded"] == ["2026-11"] and run()["uploaded"] == []
    assert google.one("cost_report_AWS_prod.pdf") == file_id
    assert "1 300,00".encode("cp1252") in google.files[file_id]["content"]


def test_dev_is_a_demo_and_bins_its_earlier_copies(finance, connected, google, clock, monkeypatch):  # noqa: F811
    seed(finance)
    november(finance)
    assert run()["uploaded"] == ["2026-11"]                                  # prod's file
    prod_file = google.one("cost_report_AWS_prod.pdf")
    # dev has its own table: a copy it saved before only prod uploaded
    finance.delete_item(Key={"PK": "COSTREPORT", "SK": "UPLOAD#2026-11"})
    monkeypatch.setenv("ENVIRONMENT", "dev")
    parent = google.files[prod_file]["parents"]
    dev_file = google.add("cost_report_AWS_dev.pdf", "application/pdf", parent, b"%PDF")
    finance.put_item(Item={"PK": "COSTREPORT", "SK": "UPLOAD#2026-11", "month": "2026-11", "fileId": dev_file,
                           "url": f"https://drive.google.com/{dev_file}", "state": "ready", "at": "2026-12-02"})
    before = len(google.files)
    assert run() == {"status": "demo", "withdrawn": ["2026-11"]}
    assert google.files[dev_file]["trashed"] and google.paths() == ["AWS/2026/11/cost_report_AWS_prod.pdf"]
    assert run() == {"status": "demo", "withdrawn": []} and len(google.files) == before
    body = send_now()                                                        # the demo: answered, nothing sent
    assert body["demo"] is True and body["lastUpload"] is None
    assert google.paths() == ["AWS/2026/11/cost_report_AWS_prod.pdf"] and len(google.files) == before
    monkeypatch.setenv("ENVIRONMENT", "prod")
    assert drive_status()["demo"] is False


def send_now(month="2026-11"):
    status, body = call(UPLOAD, body={"month": month}, sub="sub-1")
    assert status == 200, body
    return body


def test_send_now_never_duplicates_and_recovers(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    send_now()
    send_now()
    assert len(google.files) == 4
    google.files[google.one("11")]["trashed"] = True                 # month folder binned: anew
    google.files[google.one("cost_report_AWS_prod.pdf")]["trashed"] = True
    send_now()
    assert google.paths() == ["AWS/2026/11/cost_report_AWS_prod.pdf"]
    google.files[google.one("2026")]["parents"] = ["somewhere-else"]  # year folder moved out: anew
    send_now()
    assert "AWS/2026/11/cost_report_AWS_prod.pdf" in google.paths()
    root = google.one("AWS")
    google.files[root]["parents"] = [google.add("Bokföring", FOLDER, None)]   # top folder moved: followed
    before = len(google.files)
    send_now()
    assert len(google.files) == before


def test_a_remembered_file_that_vanished_is_found_by_name(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    send_now()
    old = google.one("cost_report_AWS_prod.pdf")
    copy = google.add("cost_report_AWS_prod.pdf", "application/pdf", google.files[old]["parents"])
    del google.files[old]
    send_now()
    assert google.one("cost_report_AWS_prod.pdf") == copy


def test_send_now_needs_a_report_and_a_connection(finance, connected, google, clock):  # noqa: F811
    status, body = call(UPLOAD, body={"month": "2026-11"}, sub="sub-1")
    assert status == 409 and body["error"] == "report_not_ready"
    assert call(UPLOAD, body={"month": "2026-12"}, sub="sub-1")[0] == 400
    assert call(UPLOAD, body={}, sub="sub-1")[0] == 400
    call(DISCONNECT, body={}, sub="sub-1")
    status, body = call(UPLOAD, body={"month": "2026-11"}, sub="sub-1")
    assert status == 409 and body["error"] == "drive_not_connected"


def test_catches_up_missed_months_since_the_connection_only(finance, connected, google, clock):  # noqa: F811
    for month in ("2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02"):
        seed(finance, month, pulled="2027-03-05T04:30:00.000Z")
    # connected 5 December: November on, never October
    assert run()["uploaded"] == ["2026-11"]
    # nothing ran until March: January, February and December, oldest first, three back at most
    clock("2027-04-05T10:00:00")
    seed(finance, "2027-03", pulled="2027-04-05T04:30:00.000Z")
    assert run()["uploaded"] == ["2026-12", "2027-01", "2027-02", "2027-03"]
    assert drive_status()["lastUpload"]["month"] == "2027-03"
    assert "AWS/2027/01/cost_report_AWS_prod.pdf" in google.paths()
    assert not [p for p in google.paths() if "/2026/10/" in p]


def test_reconnecting_keeps_the_first_connection_date(finance, connected, google, clock):  # noqa: F811
    call(DISCONNECT, body={}, sub="sub-1")
    clock("2027-02-05T10:00:00")
    connect()
    for month in ("2026-11", "2026-12", "2027-01"):
        seed(finance, month, pulled="2027-02-05T04:30:00.000Z")
    assert run()["uploaded"] == ["2026-11", "2026-12", "2027-01"]


def test_failure_mails_once_a_month_and_shows_who_acts(finance, connected, google, clock, mails):  # noqa: F811
    seed(finance)
    google.fail = "invalid_grant"
    assert run() == {"status": "failed", "error": "drive_access_lost", "uploaded": []}
    run()
    assert len(mails) == 1 and "Disconnect" in mails[0]["Message"] and "https://admin.example.se/costs" in mails[0]["Message"]
    body = drive_status()
    assert body["state"] == "connected" and body["error"]["code"] == "drive_access_lost" and body["error"]["message"]
    clock("2027-01-05T10:00:00")
    seed(finance, "2026-12", pulled="2027-01-05T04:30:00.000Z")
    run()
    assert len(mails) == 2
    google.fail = None
    assert run()["uploaded"] == ["2026-11", "2026-12"]
    assert drive_status()["error"] is None


def test_send_now_failure_is_answered_and_shown(finance, connected, google, clock, mails):  # noqa: F811
    seed(finance)
    google.fail = "quota"
    status, body = call(UPLOAD, body={"month": "2026-11"}, sub="sub-1")
    assert status == 502 and body["error"] == "drive_storage_full" and "Free up space" in body["message"]
    assert drive_status()["error"]["code"] == "drive_storage_full" and mails == []
    google.fail = None
    assert send_now()["error"] is None                      # the lock was released


def test_a_running_upload_blocks_a_second_one(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    from app import drive
    with drive._Busy() as free:
        assert free and run() == {"status": "busy"}
        status, body = call(UPLOAD, body={"month": "2026-11"}, sub="sub-1")
        assert status == 409 and body["error"] == "drive_busy"
    assert run()["uploaded"] == ["2026-11"]


def test_the_lock_outlives_the_function_and_is_released_after_a_crash(finance, connected, google, clock,  # noqa: F811
                                                                      monkeypatch):
    seed(finance)
    from app import drive
    started = drive.time.time()
    monkeypatch.setattr(drive.time, "time", lambda: started)
    with drive._Busy():
        monkeypatch.setattr(drive.time, "time", lambda: started + 300)      # the function's timeout
        assert run() == {"status": "busy"}
    assert "busyUntil" not in drive._get("DRIVE")

    def crash(*args):
        raise RuntimeError("boom")

    with monkeypatch.context() as m:
        m.setattr(drive, "_send", crash)
        with pytest.raises(RuntimeError):
            run()
    assert "busyUntil" not in drive._get("DRIVE")
    assert run()["uploaded"] == ["2026-11"]
    assert "busyUntil" not in drive._get("DRIVE")


def test_secrets_are_never_answered_or_logged(finance, secret, google, clock, mails, caplog):  # noqa: F811
    caplog.set_level(logging.DEBUG, logger="platform-tenants")
    secret.put(CLIENT)
    seed(finance)
    connect()
    answers = [drive_status(), send_now(), run()]
    google.fail = "invalid_grant"
    seed(finance, "2026-10")
    answers += [call(UPLOAD, body={"month": "2026-10"}, sub="sub-1")[1], run()]
    answers.append(call(DISCONNECT, body={}, sub="sub-1")[1])
    seen = json.dumps(answers) + caplog.text + json.dumps(mails)
    for value in (REFRESH, ACCESS, CLIENT["client_secret"], "auth-code"):
        assert value not in seen


def test_http_returns_error_answers_and_names_an_unreachable_google(monkeypatch):
    import io
    import urllib.error

    from app import drive

    def refused(req, timeout):
        raise urllib.error.HTTPError(req.full_url, 404, "no", {}, io.BytesIO(b"{}"))

    monkeypatch.setattr(drive.urllib.request, "urlopen", refused)
    assert drive._http("GET", "https://www.googleapis.com/x", {}) == (404, b"{}")

    def down(req, timeout):
        raise urllib.error.URLError("down")

    monkeypatch.setattr(drive.urllib.request, "urlopen", down)
    with pytest.raises(drive.DriveError) as e:
        drive._http("GET", "https://www.googleapis.com/x", {})
    assert e.value.code == "drive_unreachable"
