"""Every charge on the company's bank account, next to its invoice, in Google Drive:

    AWS / <YYYY> / <MM> / SEB_<YYYY>-<MM>.pdf

The charges come from SEB by themselves (banklink.py), or the operator
downloads the account statement (Kontoutdrag, PDF) from SEB Business Arena and
drops it on the console's AWS costs page. <YYYY>/<MM> is the month the bank booked the charge, so the AWS
invoices of November's use (paid 2 December) are in SEB_<year>-12.

Exact or nothing: every row of a statement must carry the account from the balance before it
to the balance printed on it, and the last one must be the closing balance. A
row that is missing or misread breaks that chain, and then nothing is saved.

A charge is matched to an AWS invoice by the exact kronor and the closest date;
any other says "Underlag saknas". Money coming in is only counted, not kept.

Rows in the finance table:
    COSTREPORT / BANK#<month>   from, to, complete, opening, closing, charges
                                [{date, text, amount}], incoming, at, actor,
                                fileId, url, sent (the `at` that Drive has),
                                source (statement, also when missing, or bank),
                                checked (against the bank's balances; without it
                                no opening or closing). No account number.

Routes (drive.py, so the console needs no new address):
    GET  /platform/cost-report/drive          ... bank: [month, newest first]
    POST /platform/cost-report/drive/upload   {statement: base64 PDF}
"""

import base64
import binascii
import io
import json
import re
from datetime import date
from decimal import Decimal
from statistics import median

from pypdf import PdfReader
from pypdf.errors import PyPdfError

from . import cost_report as reports
from . import drive, pdf
from .core import ApiError, log, now_iso, query_all

MAX_BYTES = 3_000_000
MAX_PAGES = 60
MAX_CHARGES = 2000              # a month; the row stays well under DynamoDB's 400 kB
SHOWN_MONTHS = 13
OVERVIEW_MONTHS = 6
INVOICE_MONTHS = 4              # the month charged and the three before it
BEFORE_DAYS, AFTER_DAYS = 3, 45  # a charge may come this long before or after the invoice date

_DATE = r"\d{4}-\d{2}-\d{2}"
_PERIOD = re.compile(rf"^({_DATE}) - ({_DATE})$")
_CREATED = re.compile(rf"^Skapad ({_DATE})")
_BALANCE = re.compile(rf"^(Ingående|Utgående) saldo \({_DATE}\) (-?[\d ]+,\d\d)$")
_ROW = re.compile(rf"^({_DATE}) {_DATE} (.+)$")
_AMOUNT = re.compile(r"-?\d{1,3}( \d{3})*,\d\d")
_AWS = re.compile(r"^(AMAZON WEB S|AWS\b)", re.IGNORECASE)
# What banks write around a supplier's name: "Kortköp 261224 ACME" and "ACME /26-12-24".
_BEFORE = re.compile(r"^(?:kortköp|köp|kortbetalning)\s+(?:\d{6}\s+)?", re.IGNORECASE)
_AFTER = re.compile(r"(?:[\s/,]+(?:(?:20)?\d{2}-\d{2}-\d{2}|\d+))+$")


def _unreadable() -> ApiError:
    return ApiError(400, "bank_file_unreadable", "This isn't an account statement from SEB. In Business Arena open the "
                                                 "account, pick the whole month and download the PDF.")


def _mismatch() -> ApiError:
    return ApiError(400, "bank_balance_mismatch", "The balances in the file don't add up, so a charge could be missing. "
                                                  "Nothing was saved. Download the statement again from SEB.")


# --- reading the statement ------------------------------------------------------------

def _money(text: str) -> Decimal:
    return Decimal(text.replace(" ", "").replace(",", "."))


def _lines(raw: bytes) -> list[str]:
    try:
        reader = PdfReader(io.BytesIO(raw))
        if len(reader.pages) > MAX_PAGES:
            raise _unreadable()
        text = "\n".join(page.extract_text() for page in reader.pages)
    except ApiError:
        raise
    except (PyPdfError, ValueError, KeyError, TypeError, AttributeError, RecursionError) as e:
        raise _unreadable() from e
    return [" ".join(line.replace("\u2212", "-").split()) for line in text.splitlines()]


def _row(rest: str, before: Decimal) -> tuple[str, Decimal, Decimal] | None:
    """"AWS EMEA /26-12-02 -1 856,78 25 665,95" -> (text, amount, balance). Digits that end
    the text look like part of the amount, so the split that fits the balance is the one."""
    words = rest.split(" ")
    for b in range(len(words) - 1, 1, -1):
        balance = " ".join(words[b:])
        if not _AMOUNT.fullmatch(balance):
            continue
        for a in range(b - 1, 0, -1):
            amount = " ".join(words[a:b])
            if _AMOUNT.fullmatch(amount) and before + _money(amount) == _money(balance):
                return " ".join(words[:a]), _money(amount), _money(balance)
    return None


def parse(raw: bytes) -> dict:
    """{from, to, created, opening, closing, rows: [(date, text, amount, balance)]}"""
    lines = _lines(raw)
    created = next((m[1] for line in lines if (m := _CREATED.match(line))), None)
    period = next((m for line in lines if (m := _PERIOD.match(line))), None)
    balances = {m[1]: _money(m[2]) for line in lines if (m := _BALANCE.match(line))}
    if not created or not period or "Kontoutdrag" not in lines or set(balances) != {"Ingående", "Utgående"}:
        raise _unreadable()
    own = reports.ORG["orgNumber"].replace("-", "")
    if not any(re.fullmatch(rf"{own}\d{{0,4}}", line) for line in lines) or "SEK" not in lines:
        raise ApiError(400, "bank_wrong_account", f"This statement isn't for {reports.ORG['name']}'s account in SEK.")
    rows, balance = [], balances["Ingående"]
    for line in lines:
        m = _ROW.match(line)
        if not m:
            continue
        found = _row(m[2], balance)
        if not found or not period[1] <= m[1] <= period[2]:
            raise _mismatch()
        text, amount, balance = found
        rows.append((m[1], text, amount, balance))
    if balance != balances["Utgående"]:
        raise _mismatch()
    return {"from": period[1], "to": period[2], "created": created, "opening": balances["Ingående"],
            "closing": balance, "rows": rows}


def by_month(statement: dict) -> list[dict]:
    """The statement cut into calendar months, each with its own balances."""
    out, balance = [], statement["opening"]
    month = statement["from"][:7]
    while month <= statement["to"][:7]:
        rows = [r for r in statement["rows"] if r[0][:7] == month]
        first, last = f"{month}-01", f"{month}-{reports.days_in(month):02d}"
        opening, balance = balance, rows[-1][3] if rows else balance
        out.append({
            "month": month, "from": max(first, statement["from"]), "to": min(last, statement["to"]),
            "complete": statement["from"] <= first and last <= statement["to"] and statement["created"] > last,
            "opening": str(opening), "closing": str(balance), "source": "statement", "checked": True,
            "charges": [{"date": d, "text": t, "amount": str(-a)} for d, t, a, _b in rows if a < 0],
            "incoming": sum(1 for r in rows if r[2] > 0),
        })
        month = reports.shift(month, 1)
    return out


# --- invoices -------------------------------------------------------------------------

def matched(row: dict) -> tuple[list[dict], list]:
    """([{date, text, amount, invoice}], AWS invoices issued in the period without a charge)."""
    invoices = [i for back in range(INVOICE_MONTHS) for i in reports.invoices_of(reports.shift(row["month"], -back))
                if i.sek and i.sek["total"] > 0 and i.issued]
    left, out = {i.number: i for i in invoices}, []
    for charge in row["charges"]:
        best = None
        if _AWS.match(charge["text"]):
            day = date.fromisoformat(charge["date"])
            near = [(abs(gap), i.number) for i in left.values() if i.sek["total"] == Decimal(charge["amount"])
                    and -BEFORE_DAYS <= (gap := (day - date.fromisoformat(i.issued)).days) <= AFTER_DAYS]
            best = min(near)[1] if near else None
            left.pop(best, None)
        out.append({**charge, "invoice": best})
    return out, [i for i in left.values() if row["from"] <= i.issued <= row["to"]]


# --- the PDF --------------------------------------------------------------------------

def pdf_bytes(row: dict) -> bytes:
    charges, unpaid = matched(row)
    left, amount_at, invoice_at, right = 50, 375, 395, 545
    pages = [pdf.Page()]
    pages[0].text(left, 790, f"Kostnader på bankkontot {reports.month_name_sv(row['month'])}", 17, bold=True)
    y = 764
    later = "resten hämtas från banken" if row.get("source") == "bank" else \
        "ladda upp kontoutdraget igen när månaden är slut"
    status = "Hela månaden" if row["complete"] else f"Del av månaden: {later}"
    balance = (f"{reports.kr(Decimal(row['opening']))} in, {reports.kr(Decimal(row['closing']))} ut. "
               "Varje rad är kontrollerad mot bankens saldo.") if row.get("checked", True) else \
        "Inte kontrollerat: banken lämnade inget saldo att räkna raderna mot."
    for label, value in (("Företag", f"{reports.ORG['name']}, org.nr {reports.ORG['orgNumber']}"),
                         ("Bank", "SEB, företagskonto (SEK)"), ("Period", f"{row['from']} till {row['to']}"),
                         ("Status", status), ("Saldo", balance)):
        pages[0].text(left, y, label, 10, bold=True)
        pages[0].text(left + 80, y, value, 10)
        y -= 15

    def heading(y):
        page = pages[-1]
        page.text(left, y, "Datum", 10, bold=True)
        page.text(left + 70, y, "Text", 10, bold=True)
        page.right(amount_at, y, "SEK", 10, bold=True)
        page.text(invoice_at, y, "Underlag", 10, bold=True)
        page.line(left, y - 5, right, y - 5)
        return y - 20

    def room(y, need=15):
        if y - need >= 50:
            return y
        pages.append(pdf.Page())
        return heading(790)

    y = heading(y - 18)
    for charge in charges:
        y = room(y)
        page, text = pages[-1], charge["text"]
        page.text(left, y, charge["date"], 10)
        page.text(left + 70, y, text if len(text) <= 38 else text[:35] + "...", 10)
        page.right(amount_at, y, reports.kr(Decimal(charge["amount"])), 10)
        page.text(invoice_at, y, charge["invoice"] or "Underlag saknas", 9 if charge["invoice"] else 10,
                  bold=not charge["invoice"])
        y -= 15
    if not charges:
        pages[-1].text(left, y, "Inga kostnader i perioden.", 10)
        y -= 15
    y = room(y, 30)
    pages[-1].line(left, y + 10, right, y + 10)
    pages[-1].text(left, y - 5, "Totalt", 10, bold=True)
    pages[-1].right(amount_at, y - 5, reports.kr(total(row)), 10, bold=True)
    y -= 35
    if any(c["invoice"] for c in charges):
        y = room(y)
        pages[-1].text(left, y, "AWS egna fakturor ligger som PDF i Google Drive: AWS / år / månaden de gäller.", 9)
        y -= 14
    for invoice in unpaid:
        y = room(y)
        pages[-1].text(left, y, f"AWS faktura {invoice.number} ({invoice.issued}, {reports.kr(invoice.sek['total'])} kr) "
                                "syns inte på kontot.", 9)
        y -= 14
    return pdf.render(pages, f"Bankkostnader {row['month']}")


def total(row: dict) -> Decimal:
    return sum((Decimal(c["amount"]) for c in row["charges"]), reports.ZERO)


# --- saving ---------------------------------------------------------------------------

def _key(month: str) -> str:
    return f"BANK#{month}"


def _keep(row: dict, actor: str) -> dict:
    """Saves the month. A file that shows less of it than the one before is refused:
    charges already in the bookkeeping would silently disappear. A statement of
    the whole month always replaces what was fetched from the bank."""
    had = drive._get(_key(row["month"]))
    wins = had.get("source") == "bank" and row["complete"]
    if had and not wins and (row["from"] > had["from"] or row["to"] < had["to"]):
        raise ApiError(409, "bank_older_file", f"An earlier file covers more of {row['month']} "
                                               f"({had['from']} to {had['to']}). Download the whole month from SEB.")
    saved = {**row, "at": now_iso(), "actor": actor}
    drive._set(_key(row["month"]), saved)
    return {**had, **saved}


def _proofs() -> dict:
    """{invoice number: AWS's own PDF of it in Drive}, as the AWS report saved them (drive.py)."""
    saved = query_all(TableName=reports.finance_table(), KeyConditionExpression="PK = :pk AND begins_with(SK, :u)",
                      ExpressionAttributeValues={":pk": {"S": reports.PK}, ":u": {"S": "UPLOAD#"}})
    return {number: f"https://drive.google.com/file/d/{file_id}/view"
            for row in saved for number, file_id in (row.get("invoiceFiles") or {}).items()}


def _view(row: dict, proofs: dict) -> dict:
    charges, unpaid = matched(row)
    charges = [{**c, "invoiceUrl": proofs.get(c["invoice"])} for c in charges]
    return {**{k: row.get(k) for k in ("month", "from", "to", "complete", "at", "url")},
            "source": row.get("source") or "statement",
            "total": str(total(row)), "charges": charges, "missing": sum(1 for c in charges if not c["invoice"]),
            "notCharged": [{"number": i.number, "total": str(i.sek["total"])} for i in unpaid]}


def rows() -> list[dict]:
    """The saved months, newest first."""
    found = query_all(TableName=reports.finance_table(), KeyConditionExpression="PK = :pk AND begins_with(SK, :b)",
                      ExpressionAttributeValues={":pk": {"S": reports.PK}, ":b": {"S": "BANK#"}})
    return sorted(found, key=lambda r: r["month"], reverse=True)


def months(saved: list[dict]) -> list[dict]:
    proofs = _proofs() if saved else {}
    return [_view(r, proofs) for r in saved[:SHOWN_MONTHS]]


def supplier(text: str) -> str:
    """The name without what changes from one charge to the next (date, number)."""
    return _AFTER.sub("", _BEFORE.sub("", text)).strip() or text


def overview(saved: list[dict]) -> dict:
    """{months: [{month, total, change}], recurring: [{name, amount}]}, newest month
    first. A change is only told between two whole months next to each other.
    Recurring: charged in at least 2 of the last 3 whole months; the usual amount
    is the middle one of its monthly sums."""
    by_month = {r["month"]: r for r in saved}
    shown = []
    for row in saved[:OVERVIEW_MONTHS]:
        before = by_month.get(reports.shift(row["month"], -1))
        comparable = before and row["complete"] and before["complete"]
        shown.append({"month": row["month"], "total": str(total(row)),
                      "change": str(total(row) - total(before)) if comparable else None})
    names, sums = {}, {}
    for row in [r for r in saved if r["complete"]][:3]:
        for charge in row["charges"]:
            name = supplier(charge["text"])
            names.setdefault(name.casefold(), name)
            month = sums.setdefault(name.casefold(), {})
            month[row["month"]] = month.get(row["month"], reports.ZERO) + Decimal(charge["amount"])
    recurring = [(names[key], Decimal(median(per.values())).quantize(Decimal("0.01")))
                 for key, per in sums.items() if len(per) >= 2]
    return {"months": shown, "recurring": [{"name": n, "amount": str(a)}
                                           for n, a in sorted(recurring, key=lambda r: (-r[1], r[0]))]}


def put(secret: dict, changed: list[dict]) -> None:
    """Each month's PDF into Drive, over the one already there."""
    there = drive._drive(secret)
    for row in changed:
        file = there.put_pdf(f"SEB_{row['month']}.pdf", drive.month_folder(there, row["month"]),
                             row.get("fileId"), pdf_bytes(row))
        drive._set(_key(row["month"]), {"fileId": file["id"], "sent": row["at"], "url": file.get("webViewLink")
                                        or f"https://drive.google.com/file/d/{file['id']}/view"})


def receive(req, secret: dict) -> None:
    """A statement from the console: read, checked, saved, and its months' PDFs put in Drive."""
    raw = (req.body or {}).get("statement")
    try:
        content = base64.b64decode(raw, validate=True) if isinstance(raw, str) and len(raw) <= MAX_BYTES * 4 // 3 + 4 \
            else b""
    except (binascii.Error, ValueError):
        content = b""
    if not content.startswith(b"%PDF"):
        raise _unreadable()
    cut = by_month(parse(content))
    if len(cut) > SHOWN_MONTHS or any(len(r["charges"]) > MAX_CHARGES for r in cut):
        raise ApiError(400, "bank_file_too_long", "The file covers too much. Download at most a year at a time from SEB.")
    with drive._Busy() as free:
        if not free:
            raise ApiError(409, "drive_busy", "An upload is already running. Try again in a few minutes.")
        saved = [_keep(row, req.actor) for row in cut]
        log.info(json.dumps({"bank": "statement", "months": [r["month"] for r in saved], "actor": req.actor}))
        if not drive.uploads_here():
            return                                       # dev: read and shown, nothing reaches Drive
        try:
            put(secret, saved)
        except drive.DriveError as e:
            drive._record_error(e)
            raise ApiError(502, e.code, drive.ERRORS[e.code]) from e
