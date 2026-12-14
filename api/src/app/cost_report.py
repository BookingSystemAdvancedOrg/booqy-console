"""The monthly AWS cost report (Booqy Console, "AWS costs"): what AWS
charged for a finished calendar month, for the bookkeeping in Visma.

Reads the rows finance-rollup (application repo) writes in the finance table:
    PLATFORM / COST#<day>   {usd, byServiceUsd, byRecordTypeUsd, usdSek,
                             usdSekDate, updatedAt}   this environment's own account (Cost Explorer)
    PLATFORM / AWSINVOICE#<YYYY-MM>#<InvoiceId>       the AWS invoices of the month, the whole AWS
                             {invoiceId, invoiceType, issuedDate, invoicingEntity, billingEntity,
                              usd{beforeTax,discounts,tax,total}, sek{...}, sekRate, ...}
and writes only
    COSTREPORT / SEEN#<sub>#<month>   the operator has seen the pop-up (and its source)
(Google Drive keeps its own rows under the same key, see drive.py).

Once AWS has issued an invoice in SEK for the month, the report is
"invoiced" (source "invoice"): every total, the voucher and the files are the
exact kronor on the invoices (the whole AWS organization, every account),
summed per invoice, with AWS's own rate. The month is "preliminary" until the
READY_FROM_DAY of the following month and its rows were pulled on or after
that day, then "ready". The services list stays this account's Cost Explorer
figures. Both environments read the same invoices (through the booqy-invoice-reader
role in the management account, which receives every invoice of the organization,
the AWS Inc commercial copies of the Swedish tax documents already dropped), so an
invoiced month is booked from BOOKED_IN only: the
other environment gives no voucher (409 booked_in_prod), its PDF says so.

Before that (source "estimate") the amounts are this account's USD as Cost
Explorer reports them and SEK is an estimate (the Riksbank rate stored on the
month's last day) unless the operator types the SEK total printed on the AWS
invoice (totalSek). A month is "waiting" until every day has a row, then
"preliminary" while its month-end rows (the 1st, where AWS books the tax, and
the last day) were pulled before the 4th of the following month, then
"ready". Months and "today" are Europe/Stockholm.

Routes:
    GET  /platform/cost-report[?month=YYYY-MM]
    POST /platform/cost-report/seen     {month, state, source}  (what the pop-up showed)
    GET  /platform/cost-report/file?month=&format=sie|pdf|csv[&totalSek=]
"""

import base64
import calendar
import csv
import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from . import pdf
from .core import ApiError, client, env, now_iso, query_all, to_ddb_value

STOCKHOLM = ZoneInfo("Europe/Stockholm")
PK = "COSTREPORT"
READY_FROM_DAY = 4              # month-end rows pulled on or after this day of the next month are final
TOP_SERVICES = 8
MAX_TOTAL_SEK = Decimal("10000000")
CENTS = Decimal("0.01")
ZERO = Decimal("0.00")
VAT_RATIO_MIN, VAT_RATIO_MAX = Decimal("0.23"), Decimal("0.27")
REVERSE_VAT = Decimal("0.25")
BOOKED_IN = "prod"              # the one environment that books an invoiced (whole organization) month

# Whose books the files go into, and who sends the invoice. Not secret.
ORG = {"name": "IT Hjälparna Nordic AB", "orgNumber": "559594-8810", "supplier": "Amazon Web Services EMEA SARL"}

ACCOUNTS = {                    # BAS
    "6540": "IT-tjänster",
    "2641": "Debiterad ingående moms",
    "2440": "Leverantörsskulder",
    "2645": "Beräknad ingående moms på förvärv från utlandet",
    "2614": "Utgående moms omvänd skattskyldighet, 25 %",
}
MONTHS_SV = ("januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober",
             "november", "december")
_MONTH = re.compile(r"20\d{2}-(0[1-9]|1[0-2])")
_TOTAL_SEK = re.compile(r"\d{1,9}(\.\d{1,2})?")
_SAFE_SUB = re.compile(r"[A-Za-z0-9_-]{1,128}")
STATES = ("waiting", "preliminary", "ready")
INVOICE_PREFIX = "AWSINVOICE#"
INVOICE_SIGN = {"INVOICE": 1, "CREDIT_MEMO": -1}   # a PAYMENT_RECEIPT is not a cost

ODD_VAT_WARNING = ("The tax AWS reports is not about 25 % of the rest. The voucher books exactly what AWS reports: "
                   "check it against the AWS invoice before you approve it in Visma.")
ODD_VAT_WARNING_SV = "Momsen från AWS är inte cirka 25 %. Kontrollera verifikationen mot AWS fakturan."


# --- months ------------------------------------------------------------------------

def _now() -> datetime:
    return datetime.now(timezone.utc)


def today() -> date:
    return _now().astimezone(STOCKHOLM).date()


def environment() -> str:
    return env("ENVIRONMENT", "dev")


def shift(month: str, by: int) -> str:
    year, number = int(month[:4]), int(month[5:7])
    index = year * 12 + number - 1 + by
    return f"{index // 12:04d}-{index % 12 + 1:02d}"


def previous_month() -> str:
    return shift(today().isoformat()[:7], -1)


def days_in(month: str) -> int:
    return calendar.monthrange(int(month[:4]), int(month[5:7]))[1]


def month_name_sv(month: str) -> str:
    return f"{MONTHS_SV[int(month[5:7]) - 1]} {month[:4]}"


def finished_month(value) -> str:
    """The month asked for (default: the previous one); only finished months."""
    if value in (None, ""):
        return previous_month()
    if not isinstance(value, str) or not _MONTH.fullmatch(value):
        raise ApiError(400, "validation_failed", "Pick a month from the list.",
                       fields={"month": "Write a month like 2026-11."})
    if value >= today().isoformat()[:7]:
        raise ApiError(400, "validation_failed", "That month isn't over yet. Pick an earlier month.",
                       fields={"month": "Pick a finished month."})
    return value


# --- figures -----------------------------------------------------------------------

def money(value) -> Decimal:
    # + 0 turns -0.00 into 0.00
    return Decimal(value).quantize(CENTS, rounding=ROUND_HALF_UP) + Decimal(0)


def finance_table() -> str:
    return env("FINANCE_TABLE_NAME")


def _cost_rows(month: str) -> dict:
    """{day: row} of the month's COST# rows."""
    rows = query_all(TableName=finance_table(), KeyConditionExpression="PK = :pk AND begins_with(SK, :m)",
                     ExpressionAttributeValues={":pk": {"S": "PLATFORM"}, ":m": {"S": f"COST#{month}-"}})
    return {r["SK"][5:]: r for r in rows}


def available_months() -> list[str]:
    months = set()
    for prefix in ("COST#", INVOICE_PREFIX):
        rows = query_all(TableName=finance_table(), KeyConditionExpression="PK = :pk AND begins_with(SK, :c)",
                         ExpressionAttributeValues={":pk": {"S": "PLATFORM"}, ":c": {"S": prefix}},
                         ProjectionExpression="SK")
        months |= {r["SK"][len(prefix):len(prefix) + 7] for r in rows}
    current = today().isoformat()[:7]
    return sorted({m for m in months if _MONTH.fullmatch(m) and m < current} | {previous_month()}, reverse=True)


@dataclass
class Invoice:
    """One AWS invoice (or credit memo, its amounts negative). sek is None when
    AWS gave no SEK amount: then sek_estimated holds it at a rate (see load)."""
    number: str
    issuer: str
    billing_entity: str
    issued: str
    type: str
    usd: dict                      # {beforeTax, discounts, tax, total}, discounts negative
    sek: dict | None               # the same in SEK, exact from the invoice
    rate: Decimal | None           # AWS's USD/SEK rate on the invoice
    vat_rate: str | None
    sek_estimated: dict | None = None

    @property
    def kronor(self) -> dict | None:
        return self.sek or self.sek_estimated


def _amount(value) -> Decimal:
    try:
        return money(Decimal(str(value))) if value not in (None, "") else ZERO
    except ArithmeticError:
        return ZERO


def _amounts(raw, sign: int) -> dict | None:
    """The four amounts of a row, signed: a credit memo takes money off the month
    (AWS's sign is not documented, so the size counts and the type sets the sign)."""
    if not isinstance(raw, dict) or raw.get("total") in (None, ""):
        return None
    out = {k: sign * abs(_amount(raw.get(k))) for k in ("beforeTax", "tax", "total")}
    out["discounts"] = -sign * abs(_amount(raw.get("discounts")))
    return {k: v + Decimal(0) for k, v in out.items()}


def _invoices(month: str) -> tuple[list, date | None]:
    """The month's invoices and when the latest of them was pulled (Stockholm date)."""
    rows = query_all(TableName=finance_table(), KeyConditionExpression="PK = :pk AND begins_with(SK, :m)",
                     ExpressionAttributeValues={":pk": {"S": "PLATFORM"}, ":m": {"S": f"{INVOICE_PREFIX}{month}#"}})
    out, pulled = [], None
    for row in rows:
        kind = str(row.get("invoiceType") or "INVOICE")
        if kind not in INVOICE_SIGN or row.get("gone") or row.get("goneAt"):
            continue
        usd = _amounts(row.get("usd"), INVOICE_SIGN[kind])
        if usd is None:
            continue
        at = _pulled_on(row, "pulledAt")
        pulled = max(pulled, at) if pulled and at else (pulled or at)
        try:
            rate = Decimal(str(row["sekRate"])) if row.get("sekRate") not in (None, "") else None
        except ArithmeticError:
            rate = None
        out.append(Invoice(str(row.get("invoiceId") or row["SK"].rsplit("#", 1)[-1]),
                           str(row.get("invoicingEntity") or ""), str(row.get("billingEntity") or ""),
                           str(row.get("issuedDate") or "")[:10], kind, usd,
                           _amounts(row.get("sek"), INVOICE_SIGN[kind]), rate,
                           str(row["vatRate"]) if row.get("vatRate") not in (None, "") else None))
    return sorted(out, key=lambda i: (i.issued, i.number)), pulled


def _estimate(usd: dict, rate: Decimal) -> dict:
    """An invoice without a SEK amount, at a rate; the total stays the sum of its parts."""
    out = {k: money(usd[k] * rate) for k in ("beforeTax", "tax", "discounts")}
    out["total"] = out["beforeTax"] + out["tax"]
    return out


def _invoice_state(month: str, pulled: date | None) -> str:
    """Ready from the READY_FROM_DAY, and only when the invoices were pulled on or after it
    (a failing pull, or one before AWS added or corrected an invoice, stays preliminary)."""
    after = shift(month, 1)
    closed_from = date(int(after[:4]), int(after[5:7]), READY_FROM_DAY)
    return "ready" if today() >= closed_from and pulled and pulled >= closed_from else "preliminary"


def _pulled_on(row: dict, key: str = "updatedAt") -> date | None:
    try:
        at = datetime.fromisoformat(str(row.get(key)).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (at if at.tzinfo else at.replace(tzinfo=timezone.utc)).astimezone(STOCKHOLM).date()


def _state(month: str, rows: dict) -> str:
    days = days_in(month)
    wanted = [f"{month}-{d:02d}" for d in range(1, days + 1)]
    if any(d not in rows for d in wanted):
        return "waiting"
    after = shift(month, 1)
    closed_from = date(int(after[:4]), int(after[5:7]), READY_FROM_DAY)
    pulled = [_pulled_on(rows[d]) for d in (wanted[0], wanted[-1])]
    return "ready" if all(p and p >= closed_from for p in pulled) else "preliminary"


@dataclass
class Report:
    month: str
    state: str
    days: int
    days_loaded: int
    total: Decimal
    vat: Decimal
    credits: Decimal
    costs: Decimal
    rate: tuple | None             # (usdSek, date)
    services: list                 # [(name, usd)] every one that is not 0.00, largest first
    services_total: Decimal = ZERO  # what the services add up to (this account's costs + credits)
    invoices: list = field(default_factory=list)   # [Invoice] the month's AWS invoices

    @property
    def invoiced(self) -> bool:
        """At least one invoice gives SEK: the invoices are the figures."""
        return any(i.sek is not None for i in self.invoices)

    @property
    def source(self) -> str:
        return "invoice" if self.invoiced else "estimate"

    @property
    def fingerprint(self) -> str:
        """What a saved PDF showed: an estimate, or these invoices at this total. A changed
        fingerprint uploads again (drive.py), even when the month was already ready."""
        if not self.invoiced:
            return "estimate"
        total = sum((i.kronor["total"] for i in self.invoices if i.kronor), ZERO)
        return f"invoice|{total}|{','.join(sorted(i.number for i in self.invoices))}"

    @property
    def booked_here(self) -> bool:
        """An estimate is this account's own; invoices are the whole organization, booked once."""
        return not self.invoiced or environment() == BOOKED_IN

    @property
    def first_day(self) -> str:
        return f"{self.month}-01"

    @property
    def last_day(self) -> str:
        return f"{self.month}-{self.days:02d}"

    def listed(self, top: int | None = TOP_SERVICES) -> list:
        """The services (at most `top`) plus one "Other", so the list adds up to costs + credits."""
        shown = self.services[:top] if top else list(self.services)
        rest = self.services_total - sum((usd for _n, usd in shown), ZERO)
        return shown + ([("Other", rest)] if rest else [])


def load(month: str) -> Report:
    rows = _cost_rows(month)
    total = vat = credits = Decimal(0)
    services: dict = {}
    for row in rows.values():
        total += Decimal(row.get("usd") or 0)
        types = row.get("byRecordTypeUsd") or {}
        vat += Decimal(types.get("Tax") or 0)
        credits += Decimal(types.get("Credit") or 0) + Decimal(types.get("Refund") or 0)
        for name, usd in (row.get("byServiceUsd") or {}).items():
            if name != "Tax":
                services[name] = services.get(name, Decimal(0)) + Decimal(usd)
    total, vat, credits = money(total), money(vat), money(credits)
    rated = sorted(day for day, row in rows.items() if row.get("usdSek"))
    rate = None
    if rated:
        row = rows[rated[-1]]
        rate = (Decimal(row["usdSek"]), row.get("usdSekDate") or rated[-1])
    listed = sorted(((n, money(u)) for n, u in services.items() if money(u)), key=lambda s: (-s[1], s[0]))
    invoices, pulled = _invoices(month)
    state = _state(month, rows)
    report = Report(month, state, days_in(month), len(rows), total, vat, credits, total - vat - credits, rate, listed,
                    total - vat, invoices)
    if report.invoiced:
        # The invoices: the whole organization, exact. USD from the invoices too.
        # An invoice without SEK (rare): at its own rate, else the Riksbank's, else the other invoices'.
        exact = [i for i in invoices if i.sek is not None and i.usd["total"] > 0]
        fallback = rate[0] if rate else (sum((i.sek["total"] for i in exact), ZERO) /
                                         sum((i.usd["total"] for i in exact), ZERO) if exact else None)
        for invoice in invoices:
            if invoice.sek is None and (invoice.rate or fallback):
                invoice.sek_estimated = _estimate(invoice.usd, invoice.rate or fallback)
        report.total = sum((i.usd["total"] for i in invoices), ZERO)
        report.vat = sum((i.usd["tax"] for i in invoices), ZERO)
        report.credits = sum((i.usd["discounts"] for i in invoices), ZERO)
        report.state = _invoice_state(month, pulled)
    # costs is the remainder, so costs + credits + vat == total to the cent
    report.costs = report.total - report.vat - report.credits
    return report


@dataclass
class Sek:
    total: Decimal
    vat: Decimal
    net: Decimal
    from_invoice: bool
    credits: Decimal | None = None     # exact from the invoices; else in proportion (_totals)


def sek_of(report: Report, total_sek: Decimal | None = None) -> Sek | None:
    """The month in SEK. Invoiced: the sums of the invoices' own kronor (a typed
    total is not used). Else the typed invoice total or the estimate."""
    if report.invoiced:
        amounts = [i.kronor for i in report.invoices if i.kronor]
        total = sum((a["total"] for a in amounts), ZERO)
        vat = sum((a["tax"] for a in amounts), ZERO)
        return Sek(total, vat, total - vat, True, sum((a["discounts"] for a in amounts), ZERO))
    if total_sek is not None and report.total > 0:
        total = money(total_sek)
    elif report.rate:
        total = money(report.total * report.rate[0])
    else:
        return None
    if report.total:
        vat = money(total * report.vat / report.total)
    else:
        vat = money(report.vat * report.rate[0]) if report.rate else ZERO
    return Sek(total, vat, total - vat, total_sek is not None and report.total > 0)


def _in_sek(report: Report, sek: Sek | None, usd: Decimal) -> Decimal | None:
    if sek is None:
        return None
    if report.total > 0:
        return money(usd * sek.total / report.total)
    return money(usd * report.rate[0]) if report.rate else None


def _split_sek(report: Report, sek: Sek | None, listed: list) -> list:
    """The listed services in SEK, adding up exactly to the net (the largest takes the rounding).
    Invoiced, the services are this account only: each at the invoices' average rate, not
    stretched to the organization's net."""
    values = [_in_sek(report, sek, usd) for _n, usd in listed]
    if sek and values and not report.invoiced:
        biggest = max(range(len(values)), key=lambda i: abs(values[i]))
        values[biggest] += sek.net - sum(values, ZERO)
    return values


# --- voucher -----------------------------------------------------------------------

def voucher(report: Report, sek: Sek | None):
    """([(account, amount)] debit positive, adding up to 0.00; odd VAT ratio?).
    Raises when there is nothing to book or no SEK amount."""
    if (sek.total if report.invoiced and sek else report.total) <= 0:
        raise ApiError(409, "nothing_to_book", "Nothing to book this month: AWS charged nothing. "
                                               "The PDF is still there for your records.")
    if not report.booked_here:
        raise ApiError(409, "booked_in_prod", f"Book this month from {BOOKED_IN}: the AWS invoices cover every "
                                              "account, so one voucher is enough. The PDF is still here.")
    if report.invoiced:
        return _invoice_voucher(report)
    if sek is None:
        raise ApiError(409, "no_rate", "There is no exchange rate for this month. Type the amount on the AWS "
                                       "invoice in SEK, then download again.",
                       fields={"totalSek": "Type the SEK total on the AWS invoice."})
    if not report.vat:                                    # reverse charge
        own = money(sek.total * REVERSE_VAT)
        lines = [("6540", sek.total), ("2440", -sek.total), ("2645", own), ("2614", -own)]
        odd = False
    else:
        base = report.total - report.vat
        odd = not (base > 0 and VAT_RATIO_MIN <= report.vat / base <= VAT_RATIO_MAX)
        lines = [("6540", sek.net), ("2641", sek.vat), ("2440", -sek.total)]
    return [(account, amount) for account, amount in lines if amount], odd


def _vat_odd(tax: Decimal, net: Decimal) -> bool:
    return not (abs(net) > 0 and VAT_RATIO_MIN <= abs(tax) / abs(net) <= VAT_RATIO_MAX)


def _invoice_lines(invoice: Invoice):
    """One invoice, exactly its kronor: with VAT 6540 net / 2641 VAT / 2440 total;
    without tax the reverse charge on its amount. ([(account, amount)], odd VAT?)"""
    sek = invoice.kronor
    if not sek or not sek["total"]:
        return [], False
    total, tax = sek["total"], sek["tax"]
    if tax:
        lines = [("6540", total - tax), ("2641", tax), ("2440", -total)]
        return lines, _vat_odd(tax, total - tax)
    own = money(total * REVERSE_VAT)
    return [("6540", total), ("2440", -total), ("2645", own), ("2614", -own)], False


def _invoice_voucher(report: Report):
    """All invoices together, same accounts summed (shown on the page and the PDF)."""
    sums: dict = {account: ZERO for account in ("6540", "2641", "2440", "2645", "2614")}
    odd = False
    for invoice in report.invoices:
        lines, invoice_odd = _invoice_lines(invoice)
        odd = odd or invoice_odd
        for account, amount in lines:
            sums[account] += amount
    return [(account, amount) for account, amount in sums.items() if amount], odd


def invoice_numbers(report: Report) -> list[str]:
    return [i.number for i in report.invoices if i.kronor]


def voucher_text(report: Report) -> str:
    if report.invoiced:
        return f"AWS faktura {month_name_sv(report.month)} {', '.join(invoice_numbers(report))}"
    return f"AWS molnkostnad {month_name_sv(report.month)} ({environment()})"


# --- files -------------------------------------------------------------------------

def sie_bytes(report: Report, sek: Sek | None) -> tuple[bytes, bool]:
    """SIE type 4, the conventions of application shared/accounting_export.py
    (PC8 = codepage 437, CRLF, debit positive). Invoiced: one voucher per AWS
    invoice, so each card charge is its own verifikation with its own PDF;
    otherwise one voucher for the month. Series and number are empty: Visma
    numbers them. No #RAR: the voucher date places it in the fiscal year."""
    lines, odd = voucher(report, sek)
    day = report.last_day.replace("-", "")
    if report.invoiced:
        vouchers = [(f"AWS faktura {i.number} {month_name_sv(report.month)}", _invoice_lines(i)[0])
                    for i in report.invoices]
        vouchers = [(text, ver) for text, ver in vouchers if ver]
    else:
        vouchers = [(voucher_text(report), lines)]
    used = sorted({account for _, ver in vouchers for account, _ in ver})
    out = [
        "#FLAGGA 0",
        '#PROGRAM "Booqy" 1.0',
        "#FORMAT PC8",
        f"#GEN {today().isoformat().replace('-', '')}",
        "#SIETYP 4",
        f"#ORGNR {ORG['orgNumber']}",
        f'#FNAMN "{ORG["name"]}"',
        "#VALUTA SEK",
    ]
    out += [f'#KONTO {account} "{ACCOUNTS[account]}"' for account in used]
    for text, ver in vouchers:
        out += [f'#VER "" "" {day} "{text}"', "{"]
        out += [f'   #TRANS {account} {{}} {amount:.2f} {day} "{text}"' for account, amount in ver]
        out.append("}")
    return ("\r\n".join(out) + "\r\n").encode("cp437", errors="replace"), odd


def kr(value: Decimal | None, unit: str = "") -> str:
    """1 234,56 (Swedish: space for thousands, decimal comma)."""
    if value is None:
        return "saknas"
    text = f"{value:,.2f}".replace(",", " ").replace(".", ",")
    return f"{text} {unit}" if unit else text


def _totals(report: Report, sek: Sek | None) -> list:
    """[(label, usd, sek)]; the SEK column adds up like the USD one."""
    credits = sek.credits if sek and sek.credits is not None else _in_sek(report, sek, report.credits)
    costs = None if sek is None or credits is None else sek.total - sek.vat - credits
    return [("Kostnader", report.costs, costs), ("Krediter", report.credits, credits),
            ("Moms", report.vat, sek.vat if sek else None), ("Totalt", report.total, sek.total if sek else None)]


def _status_sv(report: Report) -> str:
    if report.state == "ready":
        return "Klar"
    return "Preliminär: AWS kan fortfarande ändra moms och sen förbrukning."


def _rate_sv(report: Report, sek: Sek | None) -> str:
    if report.invoiced:
        if any(i.sek is None and i.kronor for i in report.invoices):
            return ("Belopp i SEK: exakt enligt AWS fakturorna. En faktura saknar SEK och är omräknad: "
                    "kontrollera den mot fakturan.")
        return "Belopp i SEK: exakt enligt AWS fakturorna (hela organisationen, AWS kurs per faktura)."
    if sek and sek.from_invoice:
        return "Belopp i SEK: totalbeloppet på AWS fakturan."
    if report.rate:
        return (f"Belopp i SEK är en uppskattning: 1 USD = {str(report.rate[0]).replace('.', ',')} SEK "
                f"(Riksbanken {report.rate[1]}).")
    return "Ingen växelkurs finns för månaden. Se beloppet i SEK på AWS fakturan."


def pdf_bytes(report: Report, sek: Sek | None) -> tuple[bytes, bool]:
    page = pdf.Page()
    left, right, usd_at, sek_at = 50, 545, 420, 545
    env_name = "produktion (prod)" if environment() == "prod" else f"utveckling ({environment()})"
    page.text(left, 790, f"Underlag AWS molnkostnad {month_name_sv(report.month)}", 17, bold=True)
    y = 764
    supplier = ", ".join(dict.fromkeys(i.issuer for i in report.invoices if i.issuer)) or ORG["supplier"]
    scope = ("AWS fakturorna, alla konton i organisationen" if report.invoiced
             else "Uppskattning, endast detta kontos kostnad")
    for label, value in (("Företag", f"{ORG['name']}, org.nr {ORG['orgNumber']}"), ("Leverantör", supplier),
                         ("Miljö", env_name), ("Underlag", scope),
                         ("Period", f"{report.first_day} till {report.last_day}"), ("Status", _status_sv(report))):
        page.text(left, y, label, 10, bold=True)
        page.text(left + 80, y, value, 10)
        y -= 15

    def heading(y, title, second="USD", third="SEK"):
        page.text(left, y, title, 11, bold=True)
        page.right(usd_at, y, second, 10, bold=True)
        page.right(sek_at, y, third, 10, bold=True)
        page.line(left, y - 5, right, y - 5)
        return y - 20

    y = heading(y - 18, "Belopp")
    for label, usd, in_sek in _totals(report, sek):
        total = label == "Totalt"
        page.text(left, y, label, 10, bold=total)
        page.right(usd_at, y, kr(usd), 10, bold=total)
        page.right(sek_at, y, kr(in_sek), 10, bold=total)
        y -= 15
    page.text(left, y - 2, _rate_sv(report, sek), 9)

    if report.invoiced:
        y -= 28
        page.text(left, y, "Fakturor (SEK)", 11, bold=True)
        cols = (300, 360, 425, 485)
        for x, title in zip(cols + (sek_at,), ("Exkl. moms", "Moms", "Totalt", "USD", "Kurs")):
            page.right(x, y, title, 9, bold=True)
        page.line(left, y - 5, right, y - 5)
        y -= 20
        for invoice in report.invoices:
            amounts = invoice.kronor or {}
            page.text(left, y, invoice.number + (" (kreditnota)" if invoice.type == "CREDIT_MEMO" else ""), 9,
                      bold=True)
            for x, value in zip(cols, (amounts.get("beforeTax"), amounts.get("tax"), amounts.get("total"),
                                       invoice.usd["total"])):
                page.right(x, y, kr(value), 9)
            shown_rate = f"{invoice.rate.quantize(Decimal('0.0001'), rounding=ROUND_HALF_UP)}" if invoice.rate else "-"
            page.right(sek_at, y, shown_rate.replace(".", ","), 9)
            issued = f", {invoice.issued}" if invoice.issued else ""
            page.text(left, y - 11, f"{invoice.issuer or 'AWS'}{issued}"
                                    f"{' (SEK omräknat)' if invoice.sek is None else ''}", 8)
            y -= 26

    listed = report.listed()
    y = heading(y - 28 if not report.invoiced else y - 12,
                "Tjänster i detta konto (utan moms)" if report.invoiced else "Tjänster (utan moms)")
    for (name, usd), in_sek in zip(listed, _split_sek(report, sek, listed)):
        name = "Övrigt" if name == "Other" else name
        page.text(left, y, name if len(name) <= 62 else name[:59] + "...", 10)
        page.right(usd_at, y, kr(usd), 10)
        page.right(sek_at, y, kr(in_sek), 10)
        y -= 15
    if not listed:
        page.text(left, y, "Inga tjänster med kostnad.", 10)
        y -= 15

    y = heading(y - 18, f"Verifikation {report.last_day} (SEK)", "Debet", "Kredit")
    odd = False
    try:
        lines, odd = voucher(report, sek)
    except ApiError as e:
        page.text(left, y, {"nothing_to_book": "Inget att bokföra.",
                            "booked_in_prod": f"Bokförs från {BOOKED_IN}: samma AWS fakturor, hela organisationen."}
                  .get(e.code, "Ingen växelkurs: ange fakturans belopp i SEK i Booqy Console."), 10)
        y -= 15
    else:
        for account, amount in lines:
            page.text(left, y, account, 10)
            page.text(left + 40, y, ACCOUNTS[account], 10)
            page.right(usd_at if amount > 0 else sek_at, y, kr(abs(amount)), 10)
            y -= 15
    if odd:
        page.text(left, y - 4, ODD_VAT_WARNING_SV, 9, bold=True)
        y -= 15

    page.line(left, y - 8, right, y - 8)
    page.text(left, y - 24, "AWS fakturan är det juridiska kvittot. Bifoga den i Visma tillsammans med detta underlag.",
              10, bold=True)
    page.text(left, y - 40, f"Skapad {today().isoformat()} i Booqy Console.", 8)
    return page.render(voucher_text(report) if report.invoiced else
                       f"AWS molnkostnad {month_name_sv(report.month)} ({environment()})"), odd


def _cell(text: str) -> str:
    """A text cell a spreadsheet can't read as a formula."""
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def csv_bytes(report: Report, sek: Sek | None) -> tuple[bytes, bool]:
    def amount(value):
        return "" if value is None else f"{value:.2f}".replace(".", ",")

    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=";", lineterminator="\r\n")
    writer.writerow(("Typ", "Namn", "USD", "SEK"))
    listed = report.listed(top=None)
    for (name, usd), in_sek in zip(listed, _split_sek(report, sek, listed)):
        writer.writerow(("Tjänst", _cell("Övrigt" if name == "Other" else name), amount(usd), amount(in_sek)))
    for label, usd, in_sek in _totals(report, sek):
        writer.writerow(("Summa", label, amount(usd), amount(in_sek)))
    writer.writerow(("Uppgift", f"Period {report.first_day} till {report.last_day} ({environment()})", "", ""))
    writer.writerow(("Uppgift", f"Status: {_status_sv(report)}", "", ""))
    writer.writerow(("Uppgift", _rate_sv(report, sek), "", ""))
    for invoice in report.invoices:
        sek_of_invoice = invoice.kronor or {}
        parts = [invoice.number, invoice.issuer, invoice.issued,
                 f"exkl. moms {amount(sek_of_invoice.get('beforeTax'))}", f"moms {amount(sek_of_invoice.get('tax'))}",
                 f"kurs {str(invoice.rate).replace('.', ',')}" if invoice.rate else "",
                 "kreditnota" if invoice.type == "CREDIT_MEMO" else "", "SEK omräknat" if invoice.sek is None else ""]
        writer.writerow(("Faktura", _cell(", ".join(p for p in parts if p)), amount(invoice.usd["total"]),
                         amount(sek_of_invoice.get("total"))))
    odd = False
    try:
        _lines, odd = voucher(report, sek)
    except ApiError:
        pass
    return ("\ufeff" + buf.getvalue()).encode("utf-8"), odd


FORMATS = {
    "sie": (sie_bytes, "se", "application/octet-stream"),
    "pdf": (pdf_bytes, "pdf", "application/pdf"),
    "csv": (csv_bytes, "csv", "text/csv; charset=utf-8"),
}


def downloadable(month: str) -> Report:
    report = load(month)
    if report.state == "waiting":
        raise ApiError(409, "report_not_ready", f"The report is still being prepared: {report.days_loaded} of "
                                                f"{report.days} days are in. Booqy adds them every night; "
                                                "try again tomorrow.")
    return report


def _total_sek(value) -> Decimal | None:
    if value in (None, ""):
        return None
    if not _TOTAL_SEK.fullmatch(str(value)) or not 0 < Decimal(str(value)) <= MAX_TOTAL_SEK:
        raise ApiError(400, "validation_failed", "Check the amount on the AWS invoice.",
                       fields={"totalSek": "Write the SEK total like 1234.56."})
    return money(str(value))


# --- seen (the pop-up) -------------------------------------------------------------

def _sub(req) -> str | None:
    sub = (req.claims or {}).get("sub")
    return sub if isinstance(sub, str) and _SAFE_SUB.fullmatch(sub) else None


def operator_sub(req) -> str:
    sub = _sub(req)
    if not sub:
        raise ApiError(403, "forbidden", "Only Booqy operators can do this. Sign in with your operator account.")
    return sub


def _seen_key(sub: str, month: str) -> dict:
    return {"PK": {"S": PK}, "SK": {"S": f"SEEN#{sub}#{month}"}}


def _popup(sub: str | None, report: Report) -> bool:
    """Only the previous month pops up. Having seen "being prepared" does not
    silence the finished report: it pops up once more when downloadable."""
    if not sub or report.month != previous_month():
        return False
    row = client("dynamodb").get_item(TableName=finance_table(), Key=_seen_key(sub, report.month),
                                      ConsistentRead=True).get("Item") or {}
    if "reportSeenAt" in row:
        # seen as an estimate: the exact invoices pop up once more
        return report.source == "invoice" and row.get("reportSeenSource", {}).get("S") != "invoice"
    return report.state != "waiting" or "waitingSeenAt" not in row


# --- routes ------------------------------------------------------------------------

def _sek_json(report: Report, sek: Sek | None) -> dict | None:
    if sek is None:
        return None
    out = {"total": str(sek.total), "vat": str(sek.vat), "net": str(sek.net)}
    if report.invoiced:
        costs, credits = _totals(report, sek)[0][2], sek.credits
        out.update({"costs": str(costs), "credits": str(credits)})
    return out


def _invoice_json(invoice: Invoice) -> dict:
    sek = invoice.kronor
    return {"number": invoice.number, "issuer": invoice.issuer, "billingEntity": invoice.billing_entity,
            "issuedDate": invoice.issued or None, "type": invoice.type,
            "sek": {"beforeTax": str(sek["beforeTax"]), "vat": str(sek["tax"]), "total": str(sek["total"])}
            if sek else None,
            "sekEstimated": invoice.sek is None,
            "usd": {"total": str(invoice.usd["total"])},
            "rate": str(invoice.rate) if invoice.rate else None}


def get_report(req):
    report = load(finished_month((req.query or {}).get("month")))
    sek = sek_of(report)
    return 200, {
        "environment": environment(),
        "month": report.month,
        "months": available_months(),
        "days": report.days,
        "daysLoaded": report.days_loaded,
        "state": report.state,
        "usd": {"costs": str(report.costs), "credits": str(report.credits), "vat": str(report.vat),
                "total": str(report.total)},
        "rate": {"usdSek": str(report.rate[0]), "date": report.rate[1]} if report.rate else None,
        "sek": _sek_json(report, sek),
        "source": report.source,
        "invoices": [_invoice_json(i) for i in report.invoices],
        "bookedIn": None if report.booked_here else BOOKED_IN,
        "services": [{"name": name, "usd": str(usd)} for name, usd in report.listed()],
        "popup": _popup(_sub(req), report),
    }


def mark_seen(req):
    """Acknowledges what the operator saw, never the state at the time of the
    POST: the month can finish while "being prepared" is still on screen."""
    sub = operator_sub(req)
    body = req.body or {}
    if not body.get("month"):
        raise ApiError(400, "validation_failed", "Pick a month from the list.", fields={"month": "Pick a month."})
    month = finished_month(body["month"])
    shown = body.get("state")
    if shown not in STATES:
        raise ApiError(400, "validation_failed", "Reload the page and close the message again.",
                       fields={"state": "Use waiting, preliminary or ready."})
    source = body.get("source") or "estimate"            # older pages send none: they showed an estimate
    if source not in ("invoice", "estimate"):
        raise ApiError(400, "validation_failed", "Reload the page and close the message again.",
                       fields={"source": "Use invoice or estimate."})
    field = "waitingSeenAt" if shown == "waiting" else "reportSeenAt"
    update, values = f"SET {field} = if_not_exists({field}, :at)", {":at": to_ddb_value(now_iso())}
    if field == "reportSeenAt":
        # once the invoices were seen, a stale estimate tab never takes that back
        update += ", reportSeenSource = :s" if source == "invoice" else \
            ", reportSeenSource = if_not_exists(reportSeenSource, :s)"
        values[":s"] = to_ddb_value(source)
    client("dynamodb").update_item(TableName=finance_table(), Key=_seen_key(sub, month),
                                   UpdateExpression=update, ExpressionAttributeValues=values)
    return 200, {"month": month, "popup": False}


def get_file(req):
    query = req.query or {}
    fmt = query.get("format")
    if fmt not in FORMATS:
        raise ApiError(400, "validation_failed", "Pick SIE, PDF or CSV.", fields={"format": "Use sie, pdf or csv."})
    total_sek = _total_sek(query.get("totalSek"))
    report = downloadable(finished_month(query.get("month")))
    build, extension, content_type = FORMATS[fmt]
    content, odd = build(report, sek_of(report, total_sek))
    body = {"filename": f"cost_report_AWS_{environment()}_{report.month}.{extension}", "contentType": content_type,
            "base64": base64.b64encode(content).decode("ascii")}
    if odd:
        body["warning"] = ODD_VAT_WARNING
    return 200, body


ROUTES = {
    "GET /platform/cost-report": get_report,
    "POST /platform/cost-report/seen": mark_seen,
    "GET /platform/cost-report/file": get_file,
}
