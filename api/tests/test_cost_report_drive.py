"""The cost report PDF in Google Drive (app/drive.py) against a fake Google:
connect and its single-use state, folders and files that are never
duplicated, recovery when someone moves or bins them, the daily task, the
once-a-month failure email, and no secret in an answer or a log."""
import base64
from decimal import Decimal
import hashlib
import json
import logging
import os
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
AWS_PDF = "https://aws-invoices.example/"


NOV_FILES = ["AWS/2026/11/2026-12-02 AWS EUINSE26-509869 25,39 kr.pdf",
             "AWS/2026/11/2026-12-02 AWS EUINSE26-509870 1 856,78 kr.pdf",
             "AWS/2026/11/2026-12-02 AWS IINSE26-19197 59,70 kr.pdf",
             "AWS/2026/11/2026-12-03 AWS AMCSUS-IN-SE-2026-266 24,67 kr.pdf",
             "AWS/2026/11/cost_report_AWS_prod.pdf"]
NOV_NUMBERS = ["EUINSE26-509869", "EUINSE26-509870", "IINSE26-19197", "AMCSUS-IN-SE-2026-266"]


ROLE = "arn:aws:iam::388343452097:role/booqy-invoice-reader"


def listed(month):
    """What AWS lists for a month: the invoices the finance table holds, each issued and charged in SEK."""
    rows = boto3.resource("dynamodb", region_name=REGION).Table(os.environ["FINANCE_TABLE_NAME"]).query(
        KeyConditionExpression="PK = :pk AND begins_with(SK, :m)",
        ExpressionAttributeValues={":pk": "PLATFORM", ":m": f"AWSINVOICE#{month}#"})["Items"]
    return [{"InvoiceId": r["invoiceId"], "InvoiceType": r["invoiceType"], "TaxAuthorityStatus": "ISSUED",
             "BaseCurrencyAmount": {"CurrencyCode": "USD", "TotalAmount": r["usd"]["total"]},
             "PaymentCurrencyAmount": {"CurrencyCode": "SEK", "TotalAmount": r["sek"]["total"]}}
            for r in rows if "sek" in r and not r.get("gone")]


def usd_total(summaries):
    return sum((-1 if s["InvoiceType"] == "CREDIT_MEMO" else 1) * abs(Decimal(s["BaseCurrencyAmount"]["TotalAmount"]))
               for s in summaries)


class CostExplorer:
    def __init__(self, google):
        self.google = google

    def get_cost_and_usage(self, TimePeriod, **_):
        total = usd_total(listed(TimePeriod["Start"][:7])) + self.google.extra_cost
        return {"ResultsByTime": [{"Estimated": self.google.estimated,
                                   "Total": {"UnblendedCost": {"Amount": f"{total + Decimal('0.0004')}"}}}]}


class Invoicing:
    """boto3's invoicing client: the month's invoices and a presigned URL per PDF."""
    def __init__(self, google, kwargs):
        self.google, self.kwargs = google, kwargs

    def list_invoice_summaries(self, Selector, Filter):
        assert Selector == {"ResourceType": "ACCOUNT_ID", "Value": "388343452097"}
        period = Filter["BillingPeriod"]
        out = listed(f"{period['Year']}-{period['Month']:02d}")
        self.google.change(out)
        return {"InvoiceSummaries": out}

    def get_invoice_pdf(self, InvoiceId):
        if self.google.fail == "aws_pdf" or InvoiceId in self.google.no_pdf:
            from botocore.exceptions import ClientError
            raise ClientError({"Error": {"Code": "AccessDeniedException"}}, "GetInvoicePDF")
        return {"InvoicePDF": {"InvoiceId": InvoiceId, "DocumentUrl": AWS_PDF + InvoiceId}}


class Google:
    def __init__(self):
        self.files, self.n, self.token_calls, self.fail, self.aws_pdfs = {}, 0, [], None, []
        self.no_pdf = set()
        self.estimated, self.extra_cost, self.change = False, Decimal(0), lambda summaries: None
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
        if url.startswith(AWS_PDF):                                         # AWS's presigned invoice PDF
            self.aws_pdfs.append(url[len(AWS_PDF):])
            return 200, b"%PDF-1.7 AWS invoice " + url[len(AWS_PDF):].encode()
        assert headers["Authorization"] == f"Bearer {ACCESS}"
        if self.fail == "quota" and method in ("POST", "PATCH"):
            return 403, json.dumps({"error": {"errors": [{"reason": "storageQuotaExceeded"}]}}).encode()
        if parsed.path == "/drive/v3/files" and method == "GET":
            q = query["q"]
            if "name = " not in q:                                          # a folder's listing, oldest first
                parent = re.search(r"'([^']*)' in parents", q).group(1)
                hits = [{"id": i, "name": f["name"]} for i, f in self.files.items() if not f["trashed"]
                        and f["mimeType"] != FOLDER and parent in f["parents"]]
                return 200, json.dumps({"files": hits}).encode()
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
    fake.invoicing = []
    real = drive.boto3.client

    def boto_client(service, **kwargs):
        if service == "ce":
            return CostExplorer(fake)
        if service != "invoicing":
            return real(service, **kwargs)
        fake.invoicing.append(kwargs)
        return Invoicing(fake, kwargs)
    monkeypatch.setattr(drive.boto3, "client", boto_client)
    monkeypatch.setenv("AWS_INVOICE_ROLE_ARN", ROLE)
    from app import core
    fake.assumed = []
    monkeypatch.setattr(core.client("sts"), "assume_role", lambda **kw: fake.assumed.append(kw) or {"Credentials": {
        "AccessKeyId": "AK", "SecretAccessKey": "SK", "SessionToken": "ST"}})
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


def billed(table, month="2026-11", pulled="2026-12-05T04:30:00.000Z"):
    """A month AWS has billed: its daily costs and one invoice (the only kind of month that reaches Drive)."""
    seed(table, month, pulled=pulled)
    invoice(table, f"EUINSE-{month}", month=month)


def run():
    from app.handler import handler
    return handler({"financeTask": "costReportUpload"}, Ctx())


def drive_status():
    status, body = call(DRIVE, sub="sub-1")
    assert status == 200, body
    assert body.pop("bank") == []                                       # test_bank.py
    assert body.pop("overview") == {"months": [], "recurring": []}      # test_bank.py
    assert body.pop("link")["state"] in ("not_configured", "demo")      # test_banklink.py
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


def test_the_task_saves_a_billed_month_once(finance, connected, google, clock):  # noqa: F811
    billed(finance)
    assert run() == {"status": "done", "uploaded": ["2026-11"]}
    file_id = google.one("cost_report_AWS_prod.pdf")
    content = google.files[file_id]["content"]
    assert content.startswith(b"%PDF") and "1 250,00".encode("cp1252") in content
    assert "Preliminär".encode("cp1252") not in content and "Tjänster".encode("cp1252") not in content
    assert run()["uploaded"] == []                                           # verified and saved: not again
    last = drive_status()["lastUpload"]
    assert last["month"] == "2026-11" and last["state"] == "ready" and last["url"].endswith(file_id) and last["at"]
    assert set(last) == {"month", "at", "url", "state"}


def test_an_estimate_never_reaches_drive(finance, connected, google, clock, mails):  # noqa: F811
    seed(finance)                                                            # daily costs, no invoice yet
    assert run() == {"status": "failed", "error": "bill_not_issued", "uploaded": []}
    status, answer = call(UPLOAD, body={"month": "2026-11"}, sub="sub-1")
    assert status == 409 and answer["error"] == "bill_not_issued"
    assert google.files == {} and len(mails) == 1 and "management account" in mails[0]["Message"]
    november(finance)                                                        # the invoices arrive
    assert run()["uploaded"] == ["2026-11"] and drive_status()["error"] is None


def test_a_saved_estimate_is_replaced_by_the_invoices(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    november(finance)
    folder = google.add("11", FOLDER, [google.add("2026", FOLDER, [google.add("AWS", FOLDER, None)])])
    old = google.add("cost_report_AWS_prod.pdf", "application/pdf", [folder], b"%PDF estimate")
    finance.put_item(Item={"PK": "COSTREPORT", "SK": "UPLOAD#2026-11", "month": "2026-11", "fileId": old,
                           "state": "preliminary", "fingerprint": "estimate", "at": "2026-12-01"})
    assert run()["uploaded"] == ["2026-11"]
    assert google.one("cost_report_AWS_prod.pdf") == old
    assert "1 966,54".encode("cp1252") in google.files[old]["content"]


def _summary(number, **changes):
    def change(summaries):
        for summary in summaries:
            if summary["InvoiceId"] == number:
                summary.update(changes)
    return change


@pytest.mark.parametrize("wrong, code", [
    (lambda g: setattr(g, "change", _summary("IINSE26-19197", TaxAuthorityStatus="PENDING")), "bill_not_issued"),
    (lambda g: setattr(g, "change", _summary("IINSE26-19197", TaxAuthorityStatus=None)), "bill_not_issued"),
    (lambda g: setattr(g, "estimated", True), "bill_not_issued"),
    (lambda g: setattr(g, "change", _summary("IINSE26-19197", PaymentCurrencyAmount=None)), "bill_unverified"),
    (lambda g: setattr(g, "change", _summary("IINSE26-19197", PaymentCurrencyAmount={
        "CurrencyCode": "SEK", "TotalAmount": "59.71"})), "bill_unverified"),
    (lambda g: setattr(g, "change", lambda listed: listed.pop()), "bill_unverified"),
    (lambda g: setattr(g, "extra_cost", Decimal("2.50")), "bill_unverified"),              # one invoice still to come
    (lambda g: setattr(g, "change", _summary("IINSE26-19197", BaseCurrencyAmount=None)), "bill_check_failed"),
])
def test_nothing_is_saved_when_a_figure_cannot_be_verified(finance, connected, google, clock, mails,  # noqa: F811
                                                           wrong, code):
    seed(finance)
    november(finance)
    wrong(google)
    assert run() == {"status": "failed", "error": code, "uploaded": []}
    assert google.files == {} and len(mails) == 1 and drive_status()["error"]["code"] == code


def test_the_commercial_copy_of_an_invoice_counts_once(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    november(finance)

    def with_copy(summaries):
        tax = next(s for s in summaries if s["InvoiceId"] == "IINSE26-19197")
        summaries.append({**tax, "InvoiceId": "2945706569"})
        tax["CommercialInvoiceId"] = "2945706569"
        del tax["PaymentCurrencyAmount"]                                    # only the commercial one says what is paid
    google.change = with_copy
    assert run()["uploaded"] == ["2026-11"]


def test_a_disconnected_drive_is_reported_once_it_has_been_connected(finance, connected, google, clock,  # noqa: F811
                                                                     mails):
    call(DISCONNECT, body={}, sub="sub-1")
    assert run() == {"status": "disconnected"}
    assert len(mails) == 1 and "Connect Google Drive" in mails[0]["Message"]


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
    assert google.files[dev_file]["trashed"] and google.paths() == NOV_FILES
    assert run() == {"status": "demo", "withdrawn": []} and len(google.files) == before
    body = send_now()                                                        # the demo: answered, nothing sent
    assert body["demo"] is True and body["lastUpload"] is None
    assert google.paths() == NOV_FILES and len(google.files) == before
    monkeypatch.setenv("ENVIRONMENT", "prod")
    assert drive_status()["demo"] is False


def test_each_card_charge_gets_its_own_aws_invoice_pdf(finance, connected, google, clock, monkeypatch):  # noqa: F811
    seed(finance)
    november(finance)
    google.fail = "aws_pdf"                                                  # AWS refuses: told, nothing half-booked
    assert run() == {"status": "failed", "error": "aws_invoice_pdf_failed", "uploaded": []}
    assert drive_status()["error"]["code"] == "aws_invoice_pdf_failed"
    google.fail = None
    assert run()["uploaded"] == ["2026-11"]
    assert google.paths() == NOV_FILES                                       # the summary and one PDF per charge
    pdf = google.files[google.one("2026-12-02 AWS EUINSE26-509870 1 856,78 kr.pdf")]["content"]
    assert pdf == b"%PDF-1.7 AWS invoice EUINSE26-509870"
    assert {a["RoleArn"] for a in google.assumed} == {ROLE}
    assert {k["aws_session_token"] for k in google.invoicing} == {"ST"}
    fetched = len(google.aws_pdfs)
    assert run()["uploaded"] == [] and len(google.aws_pdfs) == fetched      # an invoice is saved once
    invoice(finance, "EUINSE26-1", usd=("1.00", "0.25", "1.25"), sek=("10.00", "2.50", "12.50"),
            kind="CREDIT_MEMO")                                              # a credit note arrives later
    assert run()["uploaded"] == ["2026-11"] and google.aws_pdfs[fetched:] == ["EUINSE26-1"]
    assert "AWS/2026/11/2026-12-02 AWS kredit EUINSE26-1 -12,50 kr.pdf" in google.paths()


def test_invoice_pdfs_follow_aws_and_survive_drive_mistakes(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    november(finance)
    assert run()["uploaded"] == ["2026-11"] and google.paths() == NOV_FILES
    # someone bins one invoice PDF in Drive: Send now puts it back, the others stay as they are
    lost = google.one("2026-12-02 AWS IINSE26-19197 59,70 kr.pdf")
    google.files[lost]["trashed"] = True
    fetched = len(google.aws_pdfs)
    send_now()                                                               # Send now writes every file anew
    assert google.paths() == NOV_FILES and sorted(google.aws_pdfs[fetched:]) == sorted(NOV_NUMBERS)
    # AWS cancels an invoice: its PDF goes to the bin with the next upload
    finance.update_item(Key={"PK": "PLATFORM", "SK": "AWSINVOICE#2026-11#IINSE26-19197"},
                        UpdateExpression="SET gone = :t", ExpressionAttributeValues={":t": True})
    assert run()["uploaded"] == ["2026-11"]
    assert "AWS/2026/11/2026-12-02 AWS IINSE26-19197 59,70 kr.pdf" not in google.paths()
    assert len(google.paths()) == len(NOV_FILES) - 1


def test_a_month_aws_has_no_pdf_for_does_not_hold_up_the_next(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    november(finance)
    google.no_pdf = {"EUINSE26-509869"}
    clock("2027-01-05T10:00:00")
    seed(finance, "2026-12", pulled="2027-01-05T04:30:00.000Z")
    invoice(finance, "EUINSE26-DEC", month="2026-12", issued="2027-01-02")
    result = run()
    assert result["status"] == "failed" and result["error"] == "aws_invoice_pdf_failed"
    assert result["uploaded"] == ["2026-12"]                                 # December still saved
    assert "AWS/2026/12/2027-01-02 AWS EUINSE26-DEC 1 250,00 kr.pdf" in google.paths()


def test_an_aws_download_that_times_out_is_aws_not_google(finance, connected, google, clock, monkeypatch):  # noqa: F811
    from app import drive
    seed(finance)
    november(finance)
    real = drive._http

    def flaky(method, url, headers, data=None):
        if url.startswith(AWS_PDF):
            raise drive.DriveError("drive_unreachable", "timed out")
        return real(method, url, headers, data)
    monkeypatch.setattr(drive, "_http", flaky)
    assert run()["error"] == "aws_invoice_pdf_failed"


def send_now(month="2026-11"):
    status, body = call(UPLOAD, body={"month": month}, sub="sub-1")
    assert status == 200, body
    return body


def test_send_now_never_duplicates_and_recovers(finance, connected, google, clock):  # noqa: F811
    billed(finance)
    send_now()
    send_now()
    assert len(google.files) == 5
    google.files[google.one("11")]["trashed"] = True                 # month folder binned: anew
    google.files[google.one("cost_report_AWS_prod.pdf")]["trashed"] = True
    send_now()
    assert google.paths().count("AWS/2026/11/cost_report_AWS_prod.pdf") == 1
    google.files[google.one("2026")]["parents"] = ["somewhere-else"]  # year folder moved out: anew
    send_now()
    assert "AWS/2026/11/cost_report_AWS_prod.pdf" in google.paths()
    root = google.one("AWS")
    google.files[root]["parents"] = [google.add("Bokföring", FOLDER, None)]   # top folder moved: followed
    before = len(google.files)
    send_now()
    assert len(google.files) == before


def test_send_now_overwrites_the_months_files_and_bins_only_booqys_old_copies(finance, connected, google,  # noqa: F811
                                                                             clock):
    seed(finance)
    november(finance)
    assert run()["uploaded"] == ["2026-11"] and google.paths() == NOV_FILES
    big = "2026-12-02 AWS EUINSE26-509870 1 856,78 kr.pdf"
    kept = {name: google.one(name) for name in [p.rsplit("/", 1)[1] for p in NOV_FILES]}
    month = google.files[kept[big]]["parents"]
    for file_id in kept.values():
        google.files[file_id]["content"] = b"stale"
    extra = [google.add(big, "application/pdf", month),                       # a second copy of an invoice
             google.add("cost_report_AWS_prod.pdf", "application/pdf", month),  # and of the summary
             google.add("cost_report_AWS_dev.pdf", "application/pdf", month),   # dev's old copy
             google.add("2026-12-02 AWS EUINSE26-509870 1 800,00 kr.pdf", "application/pdf", month)]  # old amount
    own = google.add("Kvitto bank.pdf", "application/pdf", month)            # the owner's own file stays
    fetched = len(google.aws_pdfs)
    send_now()
    assert google.paths() == sorted(NOV_FILES + ["AWS/2026/11/Kvitto bank.pdf"])
    assert all(google.files[i]["trashed"] for i in extra) and not google.files[own]["trashed"]
    assert {name: google.one(name) for name in kept} == kept                  # same files, same links
    assert all(google.files[i]["content"] != b"stale" for i in kept.values())
    assert google.files[kept[big]]["content"] == b"%PDF-1.7 AWS invoice EUINSE26-509870"
    assert sorted(google.aws_pdfs[fetched:]) == sorted(NOV_NUMBERS)
    saved = drive_status()["lastUpload"]
    assert saved["month"] == "2026-11"


def test_send_now_writes_over_files_the_accountant_renamed(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    november(finance)
    assert run()["uploaded"] == ["2026-11"] and google.paths() == NOV_FILES
    big = google.one("2026-12-02 AWS EUINSE26-509870 1 856,78 kr.pdf")
    summary = google.one("cost_report_AWS_prod.pdf")
    google.files[big].update(name="2026-12-02 AWS EUINSE26-509870 1 856,78 kr BOKFÖRD.pdf", content=b"stale")
    google.files[summary].update(name="cost_report_AWS_prod BOKFÖRD.pdf", content=b"stale")
    before = len(google.files)
    send_now()
    assert len(google.files) == before                                       # nothing new created
    assert not google.files[big]["trashed"] and not google.files[summary]["trashed"]
    assert google.files[big]["name"].endswith("BOKFÖRD.pdf")                 # the rename stays
    assert google.files[big]["content"] == b"%PDF-1.7 AWS invoice EUINSE26-509870"
    assert google.files[summary]["content"] not in (b"stale", b"")
    renamed = ["AWS/2026/11/2026-12-02 AWS EUINSE26-509870 1 856,78 kr BOKFÖRD.pdf",
               "AWS/2026/11/cost_report_AWS_prod BOKFÖRD.pdf"]
    assert google.paths() == sorted([p for p in NOV_FILES if "509870" not in p and "cost_report" not in p] + renamed)
    saved = finance.get_item(Key={"PK": "COSTREPORT", "SK": "UPLOAD#2026-11"})["Item"]
    assert saved["invoiceFiles"]["EUINSE26-509870"] == big and saved["fileId"] == summary
    assert summary in drive_status()["lastUpload"]["url"]


def test_send_now_bins_a_renamed_invoice_aws_dropped(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    november(finance)
    assert run()["uploaded"] == ["2026-11"]
    dropped = google.one("2026-12-02 AWS IINSE26-19197 59,70 kr.pdf")
    google.files[dropped]["name"] = "IINSE26-19197 BOKFÖRD.pdf"
    finance.update_item(Key={"PK": "PLATFORM", "SK": "AWSINVOICE#2026-11#IINSE26-19197"},
                        UpdateExpression="SET gone = :t", ExpressionAttributeValues={":t": True})
    send_now()
    assert google.files[dropped]["trashed"]
    assert google.paths() == [p for p in NOV_FILES if "IINSE26-19197" not in p]


def test_send_now_changes_nothing_when_aws_holds_back_a_pdf(finance, connected, google, clock):  # noqa: F811
    seed(finance)
    november(finance)
    assert run()["uploaded"] == ["2026-11"]
    dup = google.add("cost_report_AWS_dev.pdf", "application/pdf",
                     google.files[google.one("cost_report_AWS_prod.pdf")]["parents"])
    before = {i: dict(f) for i, f in google.files.items()}
    google.no_pdf = {"IINSE26-19197"}
    status, body = call(UPLOAD, body={"month": "2026-11"}, sub="sub-1")
    assert status == 502 and body["error"] == "aws_invoice_pdf_failed"
    assert google.files == before and not google.files[dup]["trashed"]


def test_a_remembered_file_that_vanished_is_found_by_name(finance, connected, google, clock):  # noqa: F811
    billed(finance)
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
        billed(finance, month, pulled="2027-03-05T04:30:00.000Z")
    # connected 5 December: November on, never October
    assert run()["uploaded"] == ["2026-11"]
    # nothing ran until March: January, February and December, oldest first, three back at most
    clock("2027-04-05T10:00:00")
    billed(finance, "2027-03", pulled="2027-04-05T04:30:00.000Z")
    assert run()["uploaded"] == ["2026-12", "2027-01", "2027-02", "2027-03"]
    assert drive_status()["lastUpload"]["month"] == "2027-03"
    assert "AWS/2027/01/cost_report_AWS_prod.pdf" in google.paths()
    assert not [p for p in google.paths() if "/2026/10/" in p]


def test_reconnecting_keeps_the_first_connection_date(finance, connected, google, clock):  # noqa: F811
    call(DISCONNECT, body={}, sub="sub-1")
    clock("2027-02-05T10:00:00")
    connect()
    for month in ("2026-11", "2026-12", "2027-01"):
        billed(finance, month, pulled="2027-02-05T04:30:00.000Z")
    assert run()["uploaded"] == ["2026-11", "2026-12", "2027-01"]


def test_failure_mails_once_a_month_and_shows_who_acts(finance, connected, google, clock, mails):  # noqa: F811
    billed(finance)
    google.fail = "invalid_grant"
    assert run() == {"status": "failed", "error": "drive_access_lost", "uploaded": []}
    run()
    assert len(mails) == 1 and "Disconnect" in mails[0]["Message"] and "https://admin.example.se/costs" in mails[0]["Message"]
    body = drive_status()
    assert body["state"] == "connected" and body["error"]["code"] == "drive_access_lost" and body["error"]["message"]
    clock("2027-01-05T10:00:00")
    billed(finance, "2026-12", pulled="2027-01-05T04:30:00.000Z")
    run()
    assert len(mails) == 2
    google.fail = None
    assert run()["uploaded"] == ["2026-11", "2026-12"]
    assert drive_status()["error"] is None


def test_send_now_failure_is_answered_and_shown(finance, connected, google, clock, mails):  # noqa: F811
    billed(finance)
    google.fail = "quota"
    status, body = call(UPLOAD, body={"month": "2026-11"}, sub="sub-1")
    assert status == 502 and body["error"] == "drive_storage_full" and "Free up space" in body["message"]
    assert drive_status()["error"]["code"] == "drive_storage_full" and mails == []
    google.fail = None
    assert send_now()["error"] is None                      # the lock was released


def test_a_running_upload_blocks_a_second_one(finance, connected, google, clock):  # noqa: F811
    billed(finance)
    from app import drive
    with drive._Busy() as free:
        assert free and run() == {"status": "busy"}
        status, body = call(UPLOAD, body={"month": "2026-11"}, sub="sub-1")
        assert status == 409 and body["error"] == "drive_busy"
    assert run()["uploaded"] == ["2026-11"]


def test_the_lock_outlives_the_function_and_is_released_after_a_crash(finance, connected, google, clock,  # noqa: F811
                                                                      monkeypatch):
    billed(finance)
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
    billed(finance)
    connect()
    answers = [drive_status(), send_now(), run()]
    google.fail = "invalid_grant"
    billed(finance, "2026-10")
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


def test_send_now_saves_where_the_files_are_before_binning(finance, connected, google, clock, monkeypatch):  # noqa: F811
    from app import drive
    seed(finance)
    november(finance)
    assert run()["uploaded"] == ["2026-11"]
    summary = google.one("cost_report_AWS_prod.pdf")
    google.add("cost_report_AWS_prod.pdf", "application/pdf", google.files[summary]["parents"])   # a newer copy

    def busy(self, file_id):
        raise drive.DriveError("drive_unreachable", "429")
    monkeypatch.setattr(drive.Drive, "trash", busy)
    status, _ = call(UPLOAD, body={"month": "2026-11"}, sub="sub-1")
    assert status == 502
    assert drive._get("UPLOAD#2026-11")["fileId"] == summary and not google.files[summary]["trashed"]
