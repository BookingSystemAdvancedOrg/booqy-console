"""The monthly cost report PDF in the company's Google Drive:

    AWS / <YYYY> / <MM> / cost_report_AWS_<environment>.pdf

<YYYY>/<MM> is the month the report covers. Only prod writes there
(UPLOADS_FROM): the AWS invoices cover every account, so one PDF a month is
the one to book. Dev shows the same card as a demo: Send now and the daily
task never reach Drive, and the copies dev saved before this went to the
Drive bin on its next daily run. Both use the same Google Cloud project and
Google account (with the drive.file scope an app only sees what it created
itself).

OAuth 2.0 web client, scope drive.file only, offline access, PKCE. The secret
COST_REPORT_DRIVE_SECRET_ARN holds {client_id, client_secret} (filled in by
the owner) and refresh_token (written here on connect). Neither is ever
logged or returned. The same secret holds the bank's two values (banklink.py). The redirect URI is PLATFORM_ADMIN_APP_URL (the console's
own address, https://admin.<platform domain>) + "/costs".

Rows in the finance table (item level only):
    COSTREPORT / OAUTH#<sub>     the operator's pending sign-in: hash of the
                                 state (single use, 10 minutes), PKCE verifier
    COSTREPORT / DRIVE           connectedSince, folders (ids), lastUpload,
                                 error, alertedMonth, busyUntil
    COSTREPORT / UPLOAD#<month>  fileId, url, state, at, fingerprint (what the
                                 PDF showed: the estimate, or which invoices at
                                 what total; rows without one held an estimate),
                                 withdrawnAt (dev: its copy went to the bin)

EventBridge Scheduler runs {"financeTask": "costReportUpload"} on the 10th of
the month and on no other day: the previous month, and the three before it back
to the month before Drive was first connected. A PDF reaches Drive only when
every figure is verified, live, against the issued AWS invoices (_verify):
never an estimate. A month that fails, or a task that cannot run, emails the
operators (ALERT_TOPIC_ARN) and shows on the console's card; a person then
presses Send now, and the next 10th tries again. A changed fingerprint (an
invoice added or corrected) replaces the same file, never duplicates it.

Routes:
    GET  /platform/cost-report/drive
    POST /platform/cost-report/drive/connect     -> {url}
    POST /platform/cost-report/drive/callback    {code, state}
    POST /platform/cost-report/drive/disconnect
    POST /platform/cost-report/drive/upload      {month}, or {statement} from the bank (bank.py)
With {bank: true} the POSTs act on the bank connection instead (banklink.py).
"""

import base64
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
import hashlib
import json
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request

import boto3
from botocore.exceptions import BotoCoreError, ClientError

from . import cost_report as reports
from .core import ApiError, client, env, from_ddb, log, now_iso, operator_sub, query_all, to_ddb, to_ddb_value

SCOPE = "https://www.googleapis.com/auth/drive.file"
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
FILES_URL = "https://www.googleapis.com/drive/v3/files"
UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files"
FOLDER_TYPE = "application/vnd.google-apps.folder"
UPLOADS_FROM = "prod"  # the one environment that writes to Google Drive (uploads_here)
ROOT_FOLDER = "AWS"  # the owner keeps it in IT Hjälparna Nordic AB / Booqy / faktura
STATE_SECONDS = 600
BUSY_SECONDS = 330              # outlives the function's 300 s timeout; released when an upload ends
LOOKBACK_MONTHS = 3             # earlier than the previous month
HTTP_TIMEOUT = 8                # API Gateway cuts a request at 29 s

# code -> what happened and who does what
ERRORS = {
    "drive_access_lost": "Google no longer lets Booqy in. Press Disconnect, then Connect Google Drive again.",
    "drive_client_invalid": "Google doesn't accept the client ID or secret. The account owner checks them in "
                            "AWS Secrets Manager.",
    "drive_api_disabled": "The Google Drive API is switched off. The account owner enables it in the Google Cloud "
                          "project, then press Send now.",
    "drive_storage_full": "Google Drive is full. Free up space in the Google account, then press Send now.",
    "drive_unreachable": "Google didn't answer. Press Send now later.",
    "drive_failed": "Booqy's fault: the upload to Google Drive failed. Press Send now later.",
    "drive_not_connected": "Google Drive isn't connected. Press Connect Google Drive, then Send now.",
    "aws_invoice_pdf_failed": "Booqy's fault: AWS didn't hand over an invoice PDF. Press Send now later.",
    "bill_not_issued": "AWS has not issued every bill for the month. Check Bills in the AWS management account, "
                       "then press Send now.",
    "bill_unverified": "The invoices don't match AWS's bill for the month. Check Bills in the AWS management "
                       "account, then press Send now.",
    "bill_check_failed": "Booqy's fault: AWS didn't answer the invoice check. Press Send now later.",
}


# Failures no other month can get past; any other one only stops its own month.
WHOLE_DRIVE = {"drive_access_lost", "drive_client_invalid", "drive_api_disabled", "drive_storage_full",
               "drive_unreachable"}


class DriveError(Exception):
    def __init__(self, code: str, detail: str = ""):
        super().__init__(f"{code} {detail}".strip())
        self.code, self.detail = code, detail


# --- configuration -----------------------------------------------------------------

def _secret_arn() -> str:
    return env("COST_REPORT_DRIVE_SECRET_ARN", "")


def _redirect_uri() -> str:
    base = env("PLATFORM_ADMIN_APP_URL", "").rstrip("/")
    return f"{base}/costs" if base else ""


def _secret_value() -> dict:
    """Everything in the secret: Drive's values and the bank's (banklink.py)."""
    if not _secret_arn():
        return {}
    sm = client("secretsmanager")
    try:
        raw = sm.get_secret_value(SecretId=_secret_arn()).get("SecretString") or ""
    except sm.exceptions.ResourceNotFoundException:      # created empty: no value yet
        return {}
    try:
        value = json.loads(raw or "{}")
    except ValueError:
        log.warning("the Drive secret is not JSON")
        return {}
    return value if isinstance(value, dict) else {}


def _secret() -> dict | None:
    """The secret's content, or None while Drive isn't set up (no ARN, no
    console address, or the owner hasn't filled in the client yet)."""
    if not _redirect_uri():
        return None
    value = _secret_value()
    if not value.get("client_id") or not value.get("client_secret"):
        return None
    return value


def _configured() -> dict:
    secret = _secret()
    if secret is None:
        raise ApiError(409, "drive_not_configured", "Google Drive isn't set up yet. The account owner adds the Google "
                                                    "client ID and secret in AWS Secrets Manager.")
    return secret


def _save_secret(value: dict) -> None:
    client("secretsmanager").put_secret_value(SecretId=_secret_arn(), SecretString=json.dumps(value))


# --- rows --------------------------------------------------------------------------

def _key(sk: str) -> dict:
    return {"PK": {"S": reports.PK}, "SK": {"S": sk}}


def _get(sk: str) -> dict:
    return from_ddb(client("dynamodb").get_item(TableName=reports.finance_table(), Key=_key(sk),
                                                ConsistentRead=True).get("Item")) or {}


def _set(sk: str, values: dict, once: dict | None = None, remove: tuple = ()) -> None:
    """SET values (and `once` only where missing), REMOVE the others."""
    names, bound, sets = {}, {}, []
    for i, (name, value) in enumerate([*values.items(), *(once or {}).items()]):
        names[f"#s{i}"], bound[f":s{i}"] = name, to_ddb_value(value)
        sets.append(f"#s{i} = :s{i}" if i < len(values) else f"#s{i} = if_not_exists(#s{i}, :s{i})")
    for i, name in enumerate(remove):
        names[f"#r{i}"] = name
    parts = ([f"SET {', '.join(sets)}"] if sets else []) + \
            ([f"REMOVE {', '.join(f'#r{i}' for i in range(len(remove)))}"] if remove else [])
    kwargs = {"ExpressionAttributeValues": bound} if bound else {}
    client("dynamodb").update_item(TableName=reports.finance_table(), Key=_key(sk), UpdateExpression=" ".join(parts),
                                   ExpressionAttributeNames=names, **kwargs)


def _claim(sk: str, update: str, condition: str, values: dict) -> bool:
    ddb = client("dynamodb")
    try:
        ddb.update_item(TableName=reports.finance_table(), Key=_key(sk), UpdateExpression=update,
                        ConditionExpression=condition,
                        ExpressionAttributeValues={k: to_ddb_value(v) for k, v in values.items()})
    except ddb.exceptions.ConditionalCheckFailedException:
        return False
    return True


# --- Google ------------------------------------------------------------------------

def _http(method: str, url: str, headers: dict, data: bytes | None = None) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=data, method=method, headers={"User-Agent": "booqy-console", **headers})
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:  # noqa: S310 - fixed https hosts
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except (urllib.error.URLError, OSError) as e:
        raise DriveError("drive_unreachable", str(e)[:200]) from e


def _json(raw: bytes) -> dict:
    try:
        value = json.loads(raw or b"{}")
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def _token(params: dict) -> dict:
    status, raw = _http("POST", TOKEN_URL, {"Content-Type": "application/x-www-form-urlencoded"},
                        urllib.parse.urlencode(params).encode("ascii"))
    body = _json(raw)
    if status == 200 and body.get("access_token"):
        return body
    reason = str(body.get("error") or status)[:60]       # an OAuth error code, never a token
    if reason == "invalid_grant":
        raise DriveError("drive_access_lost", reason)
    if reason in ("invalid_client", "unauthorized_client"):
        raise DriveError("drive_client_invalid", reason)
    raise DriveError("drive_unreachable" if status >= 500 or status == 429 else "drive_failed", reason)


def _api_error(status: int, raw: bytes) -> DriveError:
    error = _json(raw).get("error")
    error = error if isinstance(error, dict) else {}
    reasons = {str(e.get("reason")) for e in error.get("errors") or [] if isinstance(e, dict)}
    detail = f"{status} {' '.join(sorted(reasons))} {str(error.get('message') or '')[:200]}"
    if status == 401:
        return DriveError("drive_access_lost", detail)
    if "storageQuotaExceeded" in reasons:
        return DriveError("drive_storage_full", detail)
    if "accessNotConfigured" in reasons:
        return DriveError("drive_api_disabled", detail)
    if status >= 500 or status == 429 or reasons & {"rateLimitExceeded", "userRateLimitExceeded"}:
        return DriveError("drive_unreachable", detail)
    return DriveError("drive_failed", detail)


class Drive:
    def __init__(self, access_token: str):
        self._auth = {"Authorization": f"Bearer {access_token}"}

    def _call(self, method: str, url: str, content_type: str | None = None, data: bytes | None = None,
              missing_ok: bool = False) -> dict | None:
        headers = {**self._auth, **({"Content-Type": content_type} if content_type else {})}
        status, raw = _http(method, url, headers, data)
        if status == 404 and missing_ok:
            return None
        if not 200 <= status < 300:
            raise _api_error(status, raw)
        return _json(raw)

    def alive(self, file_id: str | None, parent: str | None = None) -> bool:
        """Still there, not in the bin and (with a parent) not moved away."""
        if not file_id:
            return False
        got = self._call("GET", f"{FILES_URL}/{urllib.parse.quote(file_id, safe='')}?fields=id,trashed,parents",
                         missing_ok=True)
        return bool(got) and not got.get("trashed") and (parent is None or parent in (got.get("parents") or []))

    def find(self, name: str, parent: str | None, folder: bool) -> str | None:
        """The oldest one of that name the app can see, so both environments agree on it."""
        quoted = name.replace("\\", "\\\\").replace("'", "\\'")
        query = f"name = '{quoted}' and trashed = false and mimeType {'=' if folder else '!='} '{FOLDER_TYPE}'"
        if parent:
            query += f" and '{parent}' in parents"
        got = self._call("GET", f"{FILES_URL}?" + urllib.parse.urlencode(
            {"q": query, "orderBy": "createdTime", "pageSize": 1, "fields": "files(id)"}))
        files = got.get("files") or []
        return files[0]["id"] if files else None

    def files_in(self, parent: str) -> list[dict]:
        """Every file (not folder) in a folder, oldest first: [{id, name}]."""
        query = f"'{parent}' in parents and trashed = false and mimeType != '{FOLDER_TYPE}'"
        files, page = [], None
        while True:
            got = self._call("GET", f"{FILES_URL}?" + urllib.parse.urlencode(
                {"q": query, "orderBy": "createdTime", "pageSize": 1000, "fields": "nextPageToken,files(id,name)",
                 **({"pageToken": page} if page else {})}))
            files += got.get("files") or []
            page = got.get("nextPageToken")
            if not page:
                return files

    def folder(self, name: str, parent: str | None, known: str | None) -> str:
        # The top folder may be moved anywhere; year and month stay inside it.
        if self.alive(known, parent):
            return known
        found = self.find(name, parent, folder=True)
        if found:
            return found
        metadata = {"name": name, "mimeType": FOLDER_TYPE, **({"parents": [parent]} if parent else {})}
        return self._call("POST", f"{FILES_URL}?fields=id", "application/json",
                          json.dumps(metadata).encode("utf-8"))["id"]

    def trash(self, file_id: str) -> None:
        """To the bin (kept 30 days there), never deleted for good."""
        self._call("PATCH", f"{FILES_URL}/{urllib.parse.quote(file_id, safe='')}?fields=id", "application/json",
                   json.dumps({"trashed": True}).encode("utf-8"), missing_ok=True)

    def put_pdf(self, name: str, parent: str, known: str | None, content: bytes) -> dict:
        """Replaces the file's content, or creates it: {id, webViewLink}."""
        file_id = known if self.alive(known, parent) else self.find(name, parent, folder=False)
        if file_id:
            return self._call("PATCH", f"{UPLOAD_URL}/{urllib.parse.quote(file_id, safe='')}"
                                       "?uploadType=media&fields=id,webViewLink", "application/pdf", content)
        boundary = f"booqy-{secrets.token_hex(16)}"
        metadata = json.dumps({"name": name, "parents": [parent], "mimeType": "application/pdf"})
        body = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n"
                f"--{boundary}\r\nContent-Type: application/pdf\r\n\r\n").encode("utf-8")
        body += content + f"\r\n--{boundary}--\r\n".encode("ascii")
        return self._call("POST", f"{UPLOAD_URL}?uploadType=multipart&fields=id,webViewLink",
                          f"multipart/related; boundary={boundary}", body)


def uploads_here() -> bool:
    """Only prod writes to Google Drive: the AWS invoices cover every account, so
    one PDF a month is the one to book. Dev shows the same card as a demo."""
    return reports.environment() == UPLOADS_FROM


def _drive(secret: dict) -> "Drive":
    token = _token({"grant_type": "refresh_token", "refresh_token": secret["refresh_token"],
                    "client_id": secret["client_id"], "client_secret": secret["client_secret"]})
    return Drive(token["access_token"])


# Names Booqy gives the files it saves, so an overwrite bins only its own copies
# and never a document someone else put in the month's folder.
_OWN_FILE = re.compile(r"^(cost_report_AWS_[a-z]+\.pdf|\d{4}-\d{2}-\d{2} AWS( kredit)? \S+ -?[\d\u00a0 ]+,\d{2} kr\.pdf)$")


def month_folder(drive: "Drive", month: str) -> str:
    """AWS / <YYYY> / <MM>, made when missing and remembered."""
    year, number = month[:4], month[5:7]
    folders = dict(_get("DRIVE").get("folders") or {})
    root = folders["root"] = drive.folder(ROOT_FOLDER, None, folders.get("root"))
    in_year = folders[year] = drive.folder(year, root, folders.get(year))
    in_month = folders[month] = drive.folder(number, in_year, folders.get(month))
    _set("DRIVE", {"folders": folders})
    return in_month


def _send(secret: dict, report, overwrite: bool = False) -> None:
    """Uploads (or replaces) the report's PDF and remembers where. With overwrite
    (Send now) every file of the month is written again from AWS, and Booqy's
    older or duplicate copies in that folder go to the bin."""
    drive = _drive(secret)
    in_month = month_folder(drive, report.month)
    content, _odd = reports.pdf_bytes(report, reports.sek_of(report))
    sk = f"UPLOAD#{report.month}"
    saved = _get(sk)
    if overwrite:
        _overwrite(drive, in_month, sk, saved, report, content)
        return
    file = drive.put_pdf(f"cost_report_AWS_{reports.environment()}.pdf", in_month, saved.get("fileId"), content)
    # Each card charge's own document: AWS's PDF of every invoice. An invoice never
    # changes, so it is fetched once; one AWS dropped (cancelled, reissued) goes to the bin.
    invoice_files = dict(saved.get("invoiceFiles") or {})
    wanted = {i.number: i for i in _bookable(report)}
    for number in [n for n in invoice_files if n not in wanted]:
        drive.trash(invoice_files.pop(number))
        _set(sk, {"invoiceFiles": invoice_files})
    pdfs = _InvoicePdfs()
    for number, invoice in wanted.items():
        if drive.alive(invoice_files.get(number), in_month):
            continue
        name = invoice_file_name(invoice)
        file_id = drive.find(name, in_month, folder=False) or \
            drive.put_pdf(name, in_month, None, pdfs.get(number))["id"]
        invoice_files[number] = file_id
        _set(sk, {"invoiceFiles": invoice_files})            # kept per file: a failure resumes there
    _saved(sk, report, file)


def _saved(sk: str, report, file: dict) -> None:
    upload = {"month": report.month, "at": now_iso(), "state": report.state,
              "url": file.get("webViewLink") or f"https://drive.google.com/file/d/{file['id']}/view"}
    _set(sk, {**upload, "fileId": file["id"], "fingerprint": report.fingerprint})
    _set("DRIVE", {"lastUpload": upload}, remove=("error",))


def _overwrite(drive: "Drive", in_month: str, sk: str, saved: dict, report, content: bytes) -> None:
    """Send now: the month's folder ends up holding exactly the current summary
    and one fresh AWS PDF per invoice. Each is written over the file Booqy
    remembers for it while that is still in the folder (even renamed, say by the
    accountant), else over the oldest file of its name, so links stay the same.
    Every other copy Booqy made there (duplicates, another environment's
    summary, an invoice AWS dropped or renamed) goes to the bin, which keeps it
    30 days. Files with other names are left alone. All PDFs are fetched before
    anything is written or binned, so a failed download changes nothing in Drive."""
    bookable = _bookable(report)
    summary = f"cost_report_AWS_{reports.environment()}.pdf"
    bodies = _InvoicePdfs().get_all([i.number for i in bookable])
    # (name, remembered id, content) per wanted file
    wanted = [(invoice_file_name(i), (saved.get("invoiceFiles") or {}).get(i.number), body)
              for i, body in zip(bookable, bodies)]
    wanted.append((summary, saved.get("fileId"), content))
    oldest: dict[str, str] = {}
    for f in drive.files_in(in_month):
        oldest.setdefault(f["name"], f["id"])
    targets = [known if drive.alive(known, in_month) else oldest.get(name) for name, known, _ in wanted]
    written = [drive.put_pdf(name, in_month, target, body)
               for (name, _, body), target in zip(wanted, targets)]
    # Saved before anything is binned: should binning fail, the console still
    # points at the files just written, never at a copy in the bin.
    _set(sk, {"invoiceFiles": {i.number: f["id"] for i, f in zip(bookable, written)}})
    _saved(sk, report, written[-1])
    keep = {f["id"] for f in written}
    numbers = {i.number for i in bookable}
    for number, file_id in (saved.get("invoiceFiles") or {}).items():
        if number not in numbers and file_id not in keep and drive.alive(file_id, in_month):
            drive.trash(file_id)                                # AWS dropped it, whatever its name now
    for f in drive.files_in(in_month):
        if f["id"] not in keep and _OWN_FILE.match(f["name"]):
            drive.trash(f["id"])


def _bookable(report) -> list:
    return [i for i in report.invoices if i.kronor] if report.invoiced else []


def invoice_file_name(invoice) -> str:
    """2026-12-02 AWS EUINSE26-509870 1 856,78 kr.pdf: the date and amount on the
    card statement, so each bank line finds its document."""
    kind = " kredit" if invoice.type == "CREDIT_MEMO" else ""
    return f"{invoice.issued} AWS{kind} {invoice.number} {reports.kr(invoice.kronor['total'])} kr.pdf"


def _management(service: str):
    """A us-east-1 client in the management account, which receives every invoice
    of the organization, through its read-only role (AWS_INVOICE_ROLE_ARN)."""
    role = env("AWS_INVOICE_ROLE_ARN", "")
    if not role:
        return boto3.client(service, region_name="us-east-1")
    creds = client("sts").assume_role(RoleArn=role, RoleSessionName="booqy-cost-report-drive",
                                      DurationSeconds=900)["Credentials"]
    return boto3.client(service, region_name="us-east-1", aws_access_key_id=creds["AccessKeyId"],
                        aws_secret_access_key=creds["SecretAccessKey"], aws_session_token=creds["SessionToken"])


def _listed_invoices(account: str, month: str) -> list[dict]:
    invoicing, out, token = _management("invoicing"), [], None
    while True:
        page = invoicing.list_invoice_summaries(
            Selector={"ResourceType": "ACCOUNT_ID", "Value": account},
            Filter={"BillingPeriod": {"Month": int(month[5:7]), "Year": int(month[:4])}},
            **({"NextToken": token} if token else {}))
        out += page.get("InvoiceSummaries") or []
        token = page.get("NextToken")
        if not token:
            return [s for s in out if s.get("InvoiceType") != "PAYMENT_RECEIPT"]


def _verify(report) -> None:
    """Raises unless the saved figures are what AWS has billed, asked now:
    every invoice of the month is Issued, the SEK amounts are the ones AWS
    charges the card (its payment currency), and the invoices add up to the
    organization's whole cost of the month, so none is still to come."""
    month = report.month
    if not report.invoiced:
        raise DriveError("bill_not_issued", f"{month} no invoice in SEK")
    account = env("AWS_INVOICE_ROLE_ARN", "").split(":")[4:5]
    if not account:
        raise DriveError("bill_check_failed", "no AWS_INVOICE_ROLE_ARN")
    try:
        listed = _listed_invoices(account[0], month)
        cost = _management("ce").get_cost_and_usage(
            TimePeriod={"Start": f"{month}-01", "End": f"{reports.shift(month, 1)}-01"},
            Granularity="MONTHLY", Metrics=["UnblendedCost"])["ResultsByTime"][0]
        by_id = {s["InvoiceId"]: s for s in listed}
        # An AWS Inc invoice is listed twice (commercial invoice and tax document): count the tax document.
        copied = {s.get("CommercialInvoiceId") for s in listed if s.get("CommercialInvoiceId") != s["InvoiceId"]}
        billed = [s for s in listed if s["InvoiceId"] not in copied]
        if not billed or cost.get("Estimated") or any(s.get("TaxAuthorityStatus") != "ISSUED" for s in listed):
            raise DriveError("bill_not_issued", f"{month} not issued")
        saved = {i.number: i for i in report.invoices}
        if set(saved) != {s["InvoiceId"] for s in billed}:
            raise DriveError("bill_unverified", f"{month} saved invoices differ from AWS's list")
        usd = Decimal(0)
        for summary in billed:
            number = summary["InvoiceId"]
            paid = summary.get("PaymentCurrencyAmount") or \
                by_id.get(summary.get("CommercialInvoiceId"), {}).get("PaymentCurrencyAmount") or {}
            kept = saved[number].sek
            if paid.get("CurrencyCode") != "SEK" or kept is None \
                    or abs(Decimal(paid["TotalAmount"])) != abs(kept["total"]):
                raise DriveError("bill_unverified", f"{month} {number} SEK amount")
            base = abs(Decimal(summary["BaseCurrencyAmount"]["TotalAmount"]))
            usd += -base if summary.get("InvoiceType") == "CREDIT_MEMO" else base
        # Each invoice is rounded to the cent, Cost Explorer is not: a cent each.
        if abs(Decimal(cost["Total"]["UnblendedCost"]["Amount"]) - usd) > Decimal("0.01") * (len(billed) + 1):
            raise DriveError("bill_unverified", f"{month} invoices {usd} USD differ from Cost Explorer")
    except (ClientError, BotoCoreError, KeyError, IndexError, TypeError, ArithmeticError) as e:
        raise DriveError("bill_check_failed", f"{month} {type(e).__name__}") from e
    report.state = "ready"                                  # verified now, whatever day it is


class _InvoicePdfs:
    """AWS's own PDF of an invoice (the VAT invoice to book), the role assumed
    once per upload and only when a PDF is needed."""

    def __init__(self):
        self._client = None

    def _invoicing(self):
        if self._client is None:
            self._client = _management("invoicing")
        return self._client

    def get_all(self, numbers: list[str]) -> list[bytes]:
        """Every PDF at once, so Send now stays well inside the API's 29 s."""
        if not numbers:
            return []
        self._invoicing()                                     # role assumed once, before the threads
        with ThreadPoolExecutor(max_workers=min(8, len(numbers))) as pool:
            return list(pool.map(self.get, numbers))

    def get(self, number: str) -> bytes:
        try:
            url = self._invoicing().get_invoice_pdf(InvoiceId=number)["InvoicePDF"]["DocumentUrl"]
        except (ClientError, BotoCoreError, KeyError) as e:
            raise DriveError("aws_invoice_pdf_failed", f"{number} {type(e).__name__}") from e
        if not str(url).startswith("https://"):
            raise DriveError("aws_invoice_pdf_failed", f"{number} no https url")
        try:
            status, raw = _http("GET", url, {})
        except DriveError as e:                               # AWS's download, not Google, did not answer
            raise DriveError("aws_invoice_pdf_failed", f"{number} {e.detail}") from e
        if status != 200 or not raw.startswith(b"%PDF"):
            raise DriveError("aws_invoice_pdf_failed", f"{number} {status}")
        return raw


def _record_error(error: DriveError) -> None:
    log.warning("Google Drive upload failed: %s %s", error.code, error.detail)
    _set("DRIVE", {"error": {"code": error.code, "at": now_iso()}})


class _Busy:
    """One upload at a time, so two never create the same folder or file."""

    def __enter__(self) -> bool:
        now = int(time.time())
        self.held = _claim("DRIVE", "SET busyUntil = :until", "attribute_not_exists(busyUntil) OR busyUntil < :now",
                           {":until": now + BUSY_SECONDS, ":now": now})
        return self.held

    def __exit__(self, *exc) -> None:
        if self.held:
            _set("DRIVE", {}, remove=("busyUntil",))


# --- the daily task ------------------------------------------------------------------

def _due_months(connected_since: str) -> list[str]:
    """Oldest first: the previous month and up to three before it, none older
    than the report that was current when Drive was first connected."""
    previous = reports.previous_month()
    floor = reports.shift(connected_since[:7], -1)
    months = [reports.shift(previous, -back) for back in range(LOOKBACK_MONTHS, 0, -1)]
    return [m for m in months if m >= floor] + [previous]


def _alert(error: DriveError, month: str) -> None:
    """At most one email to the operators per calendar month."""
    topic = env("ALERT_TOPIC_ARN", "")
    this_month = reports.today().isoformat()[:7]
    if not topic or not _claim("DRIVE", "SET alertedMonth = :m",
                               "attribute_not_exists(alertedMonth) OR alertedMonth <> :m", {":m": this_month}):
        return
    environment = reports.environment()
    try:
        client("sns").publish(
            TopicArn=topic,
            Subject=f"[{environment}] Booqy: AWS cost report not saved to Google Drive"[:100],
            Message="\n".join([f"The AWS cost report for {month} ({environment}) did not reach Google Drive.", "",
                               ERRORS[error.code], "",
                               f"Booqy Console: {_redirect_uri()}",
                               "Booqy does not try again by itself before the 10th of next month."]))
    except (ClientError, BotoCoreError):
        log.warning("Drive failure email not sent", exc_info=True)
        _set("DRIVE", {}, remove=("alertedMonth",))


def _withdraw_earlier(secret: dict) -> list[str]:
    """Dev uploaded its own copy before only prod did: those go to the bin, once."""
    rows = query_all(TableName=reports.finance_table(), KeyConditionExpression="PK = :pk AND begins_with(SK, :u)",
                     ExpressionAttributeValues={":pk": {"S": reports.PK}, ":u": {"S": "UPLOAD#"}})
    rows = [r for r in rows if r.get("fileId")]
    if not rows:
        return []
    drive = _drive(secret)
    for row in rows:
        drive.trash(row["fileId"])
        _set(row["SK"], {"withdrawnAt": now_iso()}, remove=("fileId", "url", "fingerprint"))
    _set("DRIVE", {}, remove=("lastUpload",))
    return sorted(r["month"] for r in rows)


def upload_task(event: dict) -> dict:
    """The AWS report, then the bank (banklink.py): neither stops the other."""
    from . import banklink
    try:
        result = _upload_reports()
    finally:
        fetched = banklink.task()
    return {**result, "bank": fetched} if fetched else result


def _upload_reports() -> dict:
    secret = _secret()
    if secret is None:
        return {"status": "not_configured"}
    if not secret.get("refresh_token"):
        if uploads_here() and _get("DRIVE").get("connectedSince"):
            _alert(DriveError("drive_not_connected"), reports.previous_month())
        return {"status": "disconnected"}
    if not uploads_here():
        try:
            return {"status": "demo", "withdrawn": _withdraw_earlier(secret)}
        except DriveError as e:
            _record_error(e)
            return {"status": "failed", "error": e.code, "uploaded": []}
    uploaded, failed, failed_month = [], None, reports.previous_month()
    with _Busy() as free:
        if not free:
            return {"status": "busy"}
        for month in _due_months(_get("DRIVE").get("connectedSince") or reports.today().isoformat()):
            try:
                report = reports.load(month)
                saved = _get(f"UPLOAD#{month}")
                same = (saved.get("fingerprint") or "estimate") == report.fingerprint \
                    and {i.number for i in _bookable(report)} <= set(saved.get("invoiceFiles") or {})
                if report.invoiced and same and saved.get("state") == "ready":
                    continue
                _verify(report)
                _send(secret, report)
                uploaded.append(month)
            except DriveError as e:
                failed, failed_month = (failed, failed_month) if failed else (e, month)
            except (KeyError, TypeError) as e:               # an answer from Google without what it must hold
                failed, failed_month = (failed, failed_month) if failed else \
                    (DriveError("drive_failed", repr(e)[:200]), month)
            if failed and failed.code in WHOLE_DRIVE:        # every month would fail the same way
                break
        if failed:
            _record_error(failed)
            _alert(failed, failed_month)
            return {"status": "failed", "error": failed.code, "uploaded": uploaded}
    return {"status": "done", "uploaded": uploaded}


# --- routes ------------------------------------------------------------------------

def status() -> dict:
    secret = _secret()
    if secret is None:
        return {"state": "not_configured", "lastUpload": None, "error": None, "demo": not uploads_here()}
    row = _get("DRIVE")
    connected = bool(secret.get("refresh_token"))
    last = row.get("lastUpload")
    error = row.get("error") if connected else None
    return {
        "state": "connected" if connected else "disconnected",
        "lastUpload": {k: last.get(k) for k in ("month", "at", "url", "state")} if last else None,
        "error": {"code": error["code"], "message": ERRORS.get(error["code"], ERRORS["drive_failed"])}
        if error else None,
        "demo": not uploads_here(),
    }


def get_status(req):
    from . import bank, banklink                # both build on this module
    rows = bank.rows()
    return 200, {**status(), "bank": bank.months(rows), "overview": bank.overview(rows), "link": banklink.status()}


def _for_bank(req) -> bool:
    """The bank connection shares these routes: API Gateway lists them one by one."""
    return (req.body or {}).get("bank") is True


def connect(req):
    if _for_bank(req):
        from . import banklink
        return banklink.connect(req)
    sub = operator_sub(req)
    secret = _configured()
    state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)
    client("dynamodb").put_item(TableName=reports.finance_table(), Item=to_ddb({
        "PK": reports.PK, "SK": f"OAUTH#{sub}", "stateHash": hashlib.sha256(state.encode()).hexdigest(),
        "verifier": verifier, "expiresAt": int(time.time()) + STATE_SECONDS}))
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode("ascii")
    return 200, {"url": f"{AUTH_URL}?" + urllib.parse.urlencode({
        "client_id": secret["client_id"], "redirect_uri": _redirect_uri(), "response_type": "code", "scope": SCOPE,
        "access_type": "offline", "prompt": "consent", "state": state, "code_challenge": challenge,
        "code_challenge_method": "S256"})}


def callback(req):
    if _for_bank(req):
        from . import banklink
        banklink.callback(req)
        return get_status(req)
    sub = operator_sub(req)
    secret = _configured()
    code, state = (req.body or {}).get("code"), (req.body or {}).get("state")
    expired = ApiError(400, "drive_state_invalid", "That Google sign-in is too old or was already used. "
                                                   "Press Connect Google Drive again.")
    if not isinstance(code, str) or not isinstance(state, str) or not 0 < len(code) <= 2048 or len(state) > 200:
        raise expired
    pending = _get(f"OAUTH#{sub}")
    if not _claim(f"OAUTH#{sub}", "REMOVE stateHash", "stateHash = :h AND expiresAt > :now",
                  {":h": hashlib.sha256(state.encode()).hexdigest(), ":now": int(time.time())}):
        raise expired
    try:
        token = _token({"grant_type": "authorization_code", "code": code, "code_verifier": pending["verifier"],
                        "client_id": secret["client_id"], "client_secret": secret["client_secret"],
                        "redirect_uri": _redirect_uri()})
    except DriveError as e:
        log.warning("Google Drive connect failed: %s %s", e.code, e.detail)
        if e.code == "drive_access_lost":       # here invalid_grant means the code was refused
            raise expired from e
        raise ApiError(502, e.code, ERRORS[e.code]) from e
    if not token.get("refresh_token") or SCOPE not in str(token.get("scope", SCOPE)).split():
        raise ApiError(400, "drive_permission_missing", "Google didn't give Booqy access to Drive. Press Connect "
                                                        "Google Drive again and allow the access it asks for.")
    _save_secret({**secret, "refresh_token": token["refresh_token"]})
    _set("DRIVE", {}, once={"connectedSince": reports.today().isoformat()}, remove=("error",))
    log.info(json.dumps({"drive": "connected", "actor": req.actor}))
    return 200, status()


def disconnect(req):
    """Forgets the token. Not revoked at Google: that would also cut off the
    other environment, which shares the Google project."""
    if _for_bank(req):
        from . import banklink
        banklink.disconnect(req)
        return get_status(req)
    secret = _configured()
    if secret.get("refresh_token"):
        _save_secret({k: v for k, v in secret.items() if k != "refresh_token"})
        log.info(json.dumps({"drive": "disconnected", "actor": req.actor}))
    _set("DRIVE", {}, remove=("error",))
    return 200, status()


def upload_now(req):
    if _for_bank(req):
        from . import banklink
        banklink.fetch_now(req)
        return get_status(req)
    secret = _configured()
    month = (req.body or {}).get("month")
    statement = "statement" in (req.body or {})
    if not month and not statement:
        raise ApiError(400, "validation_failed", "Pick a month from the list.", fields={"month": "Pick a month."})
    month = None if statement else reports.finished_month(month)
    if not secret.get("refresh_token"):
        raise ApiError(409, "drive_not_connected", "Google Drive isn't connected. Press Connect Google Drive first.")
    if statement:
        from . import bank
        bank.receive(req, secret)
        return get_status(req)
    report = reports.downloadable(month)
    if not uploads_here():
        log.info(json.dumps({"drive": "demo", "month": report.month, "actor": req.actor}))
        return 200, status()                         # dev: the demo goes this far, nothing reaches Drive
    with _Busy() as free:
        if not free:
            raise ApiError(409, "drive_busy", "An upload is already running. Try again in a few minutes.")
        try:
            try:
                _verify(report)
                _send(secret, report, overwrite=True)
            except (KeyError, TypeError) as e:
                raise DriveError("drive_failed", repr(e)[:200]) from e
        except DriveError as e:
            _record_error(e)
            log.warning("Send now refused: %s %s", e.code, e.detail)
            raise ApiError(409 if e.code.startswith("bill_") else 502, e.code, ERRORS[e.code]) from e
    return 200, status()


ROUTES = {
    "GET /platform/cost-report/drive": get_status,
    "POST /platform/cost-report/drive/connect": connect,
    "POST /platform/cost-report/drive/callback": callback,
    "POST /platform/cost-report/drive/disconnect": disconnect,
    "POST /platform/cost-report/drive/upload": upload_now,
}
