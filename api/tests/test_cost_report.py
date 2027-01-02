"""The monthly AWS cost report (app/cost_report.py): months in Stockholm,
waiting / preliminary / ready, amounts that add up, the pop-up per operator,
the SIE voucher for Visma, the PDF and the CSV."""
import base64
import calendar
import csv
import io
import re
from datetime import datetime, timezone
from decimal import Decimal

import pytest

from conftest import call
from test_billing import finance  # noqa: F401 - fixture

GET = "GET /platform/cost-report"
SEEN = "POST /platform/cost-report/seen"
FILE = "GET /platform/cost-report/file"


@pytest.fixture
def clock(monkeypatch):
    """Sets "now" (UTC) for the report's months; 5 December 2026 unless a test moves it."""
    from app import cost_report

    def at(value: str):
        moment = datetime.fromisoformat(value).replace(tzinfo=timezone.utc)
        monkeypatch.setattr(cost_report, "_now", lambda: moment)

    at("2026-12-05T10:00:00")
    return at


def seed(table, month="2026-11", services=None, types=None, pulled="2026-12-05T04:30:00.000Z", rate="10",
         only=None, tax="25"):
    """One COST# row per day; the month's usage on the 2nd, its tax on the 1st."""
    services = {"AWS Lambda": "60", "Amazon DynamoDB": "40"} if services is None else services
    year, number = int(month[:4]), int(month[5:7])
    for day in range(1, calendar.monthrange(year, number)[1] + 1):
        if only and day not in only:
            continue
        by_service, by_type = {}, {}
        if day == 1 and Decimal(tax):
            by_service["Tax"], by_type["Tax"] = Decimal(tax), Decimal(tax)
        if day == 2:
            by_service.update({k: Decimal(v) for k, v in services.items()})
            for name, amount in (types or {"Usage": sum(map(Decimal, services.values()), Decimal(0))}).items():
                by_type[name] = Decimal(amount)
        date = f"{month}-{day:02d}"
        item = {"PK": "PLATFORM", "SK": f"COST#{date}", "day": date, "usd": sum(by_service.values(), Decimal(0)),
                "byServiceUsd": by_service, "byRecordTypeUsd": by_type, "updatedAt": pulled}
        if rate:
            item.update({"usdSek": Decimal(rate), "usdSekDate": date})
        table.put_item(Item=item)


def get(month=None, sub="sub-1"):
    status, body = call(GET, query={"month": month} if month else None, sub=sub)
    assert status == 200, body
    return body


def download(fmt, month="2026-11", total_sek=None):
    query = {"month": month, "format": fmt, **({"totalSek": total_sek} if total_sek else {})}
    status, body = call(FILE, query=query, sub="sub-1")
    assert status == 200, body
    return body, base64.b64decode(body["base64"])


def see(shown, month="2026-11", sub="sub-1"):
    status, body = call(SEEN, body={"month": month, "state": shown}, sub=sub)
    assert status == 200, body


def vouchers(sie: bytes) -> dict:
    """Every account summed over all the file's vouchers."""
    sums: dict = {}
    for account, amount in re.findall(r"#TRANS (\d{4}) \{\} (-?\d+\.\d{2}) ", sie.decode("cp437")):
        sums[account] = sums.get(account, Decimal("0")) + Decimal(amount)
    return sums


def each_voucher(sie: bytes) -> list:
    """[(text, {account: amount})] per #VER, in order."""
    out = []
    for text, body in re.findall(r'#VER "" "" \d{8} "([^"]*)"\r\n\{\r\n(.*?)\r\n\}', sie.decode("cp437"), re.S):
        out.append((text, {a: Decimal(m) for a, m in re.findall(r"#TRANS (\d{4}) \{\} (-?\d+\.\d{2}) ", body)}))
    return out


def test_ready_report_for_the_previous_month(finance, clock):  # noqa: F811
    seed(finance)
    seed(finance, "2026-10")
    seed(finance, "2026-12", only=[1, 2])
    body = get()
    assert body["environment"] == "dev" and body["month"] == "2026-11" and body["state"] == "ready"
    assert body["months"] == ["2026-11", "2026-10"] and body["days"] == 30 and body["daysLoaded"] == 30
    assert body["usd"] == {"costs": "100.00", "credits": "0.00", "vat": "25.00", "total": "125.00"}
    assert body["rate"] == {"usdSek": "10", "date": "2026-11-30"}
    assert body["sek"] == {"total": "1250.00", "vat": "250.00", "net": "1000.00"}
    assert body["services"] == [{"name": "AWS Lambda", "usd": "60.00"}, {"name": "Amazon DynamoDB", "usd": "40.00"}]
    assert body["popup"] is True
    assert get("2026-10")["popup"] is False


@pytest.mark.parametrize("now, month, days", [
    ("2028-03-02T10:00:00", "2028-02", 29), ("2027-03-02T10:00:00", "2027-02", 28),
    ("2027-01-02T10:00:00", "2026-12", 31), ("2026-12-02T10:00:00", "2026-11", 30)])
def test_month_lengths_leap_february_and_the_year_boundary(finance, clock, now, month, days):  # noqa: F811
    clock(now)
    seed(finance, month, only=range(1, days))
    body = get()
    assert (body["month"], body["days"], body["daysLoaded"], body["state"]) == (month, days, days - 1, "waiting")
    seed(finance, month, only=[days])
    assert get()["state"] != "waiting"


@pytest.mark.parametrize("now, previous", [
    ("2026-11-30T22:59:00", "2026-10"), ("2026-11-30T23:00:00", "2026-11"),   # CET, UTC+1
    ("2026-06-30T21:59:00", "2026-05"), ("2026-06-30T22:00:00", "2026-06"),   # CEST, UTC+2
    ("2026-12-31T23:30:00", "2026-12")])
def test_the_month_changes_at_stockholm_midnight(finance, clock, now, previous):  # noqa: F811
    clock(now)
    assert get()["month"] == previous and get()["months"] == [previous]


@pytest.mark.parametrize("month", ["2026-12", "2027-01", "2026-13", "2026-1", "november", "2026-11-01"])
def test_only_finished_months(finance, clock, month):  # noqa: F811
    for route, extra in ((GET, {}), (FILE, {"format": "pdf"})):
        status, body = call(route, query={"month": month, **extra}, sub="sub-1")
        assert status == 400 and body["fields"]["month"]
    assert call(SEEN, body={"month": month}, sub="sub-1")[0] == 400


@pytest.mark.parametrize("pulled, state", [
    ("2026-12-01T04:30:00.000Z", "preliminary"), ("2026-12-03T22:59:00.000Z", "preliminary"),
    ("2026-12-03T23:00:00.000Z", "ready"), ("2026-12-04T04:30:00.000Z", "ready")])
def test_ready_once_the_month_end_was_pulled_on_the_fourth(finance, clock, pulled, state):  # noqa: F811
    seed(finance, pulled=pulled)
    assert get()["state"] == state


def test_waiting_has_no_download(finance, clock):  # noqa: F811
    seed(finance, only=range(1, 30))
    for fmt in ("sie", "pdf", "csv"):
        status, body = call(FILE, query={"month": "2026-11", "format": fmt}, sub="sub-1")
        assert status == 409 and body["error"] == "report_not_ready"


def test_amounts_add_up_to_the_cent_with_other(finance, clock):  # noqa: F811
    services = {f"Service {i:02d}": f"{20 - i}.005" for i in range(11)}
    services["Dust"] = "0.001"
    seed(finance, services=services, tax="39.1349",
         types={"Usage": "165.0561", "Credit": "-3.3333", "Refund": "-1.6667"})
    body = get()
    usd = {k: Decimal(v) for k, v in body["usd"].items()}
    assert usd["costs"] + usd["credits"] + usd["vat"] == usd["total"]
    assert usd["vat"] == Decimal("39.13") and usd["credits"] == Decimal("-5.00")
    listed = body["services"]
    assert len(listed) == 9 and listed[-1]["name"] == "Other" and "Tax" not in [s["name"] for s in listed]
    assert [s["name"] for s in listed[:2]] == ["Service 00", "Service 01"]
    assert sum(Decimal(s["usd"]) for s in listed) == usd["costs"] + usd["credits"]


def test_rate_falls_back_to_an_earlier_day_or_nothing(finance, clock):  # noqa: F811
    seed(finance, rate=None)
    body = get()
    assert body["rate"] is None and body["sek"] is None
    finance.update_item(Key={"PK": "PLATFORM", "SK": "COST#2026-11-27"},
                        UpdateExpression="SET usdSek = :r, usdSekDate = :d",
                        ExpressionAttributeValues={":r": Decimal("9.5"), ":d": "2026-11-27"})
    assert get()["rate"] == {"usdSek": "9.5", "date": "2026-11-27"}


# --- the pop-up ----------------------------------------------------------------------

def test_seen_is_per_operator_and_idempotent(finance, clock):  # noqa: F811
    seed(finance)
    assert get(sub="sub-1")["popup"] is True
    for _ in range(2):
        see("ready")
    assert get(sub="sub-1")["popup"] is False and get(sub="sub-2")["popup"] is True
    assert get(sub=None)["popup"] is False
    assert call(SEEN, body={"month": "2026-11", "state": "ready"})[0] == 403
    assert call(SEEN, body={}, sub="sub-1")[0] == 400


@pytest.mark.parametrize("shown", [None, "", "done", "Ready", 1, ["ready"]])
def test_seen_needs_the_state_that_was_shown(finance, clock, shown):  # noqa: F811
    seed(finance)
    status, body = call(SEEN, body={"month": "2026-11", **({} if shown is None else {"state": shown})}, sub="sub-1")
    assert status == 400 and body["fields"]["state"]
    assert get()["popup"] is True


def test_seeing_being_prepared_pops_once_more_when_downloadable(finance, clock):  # noqa: F811
    clock("2026-12-01T06:00:00")
    seed(finance, only=range(1, 30))
    assert get()["popup"] is True
    see("waiting")
    assert get()["popup"] is False
    seed(finance, pulled="2026-12-02T04:30:00.000Z")
    assert get()["state"] == "preliminary" and get()["popup"] is True
    see("preliminary")
    assert get()["popup"] is False
    seed(finance)                                      # ready: not a third pop-up
    assert get()["state"] == "ready" and get()["popup"] is False


def test_ok_on_being_prepared_after_the_month_finished_keeps_the_report_coming(finance, clock):  # noqa: F811
    clock("2026-12-01T05:20:00")
    seed(finance, only=range(1, 30))
    assert (get()["state"], get()["popup"]) == ("waiting", True)
    seed(finance, pulled="2026-12-01T05:45:00.000Z")   # the rollup runs while the pop-up is open
    see("waiting")                                     # OK on what is still "being prepared"
    assert (get()["state"], get()["popup"]) == ("preliminary", True)
    see("preliminary")
    assert get()["popup"] is False


def test_a_new_month_pops_up_again(finance, clock):  # noqa: F811
    seed(finance)
    see("ready")
    clock("2027-01-05T10:00:00")
    assert get()["popup"] is True


# --- SIE -----------------------------------------------------------------------------

def test_sie_with_vat_balances_in_pc8_with_crlf(finance, clock):  # noqa: F811
    seed(finance, rate="9.4567")
    body, raw = download("sie")
    assert body["filename"] == "cost_report_AWS_dev_2026-11.se" and "warning" not in body
    text = raw.decode("cp437")
    lines = text.split("\r\n")
    assert lines[0] == "#FLAGGA 0" and lines[-1] == "" and "\n" not in text.replace("\r\n", "")
    for line in ('#PROGRAM "Booqy" 1.0', "#FORMAT PC8", "#GEN 20261205", "#SIETYP 4", "#ORGNR 559594-8810",
                 '#FNAMN "IT Hjälparna Nordic AB"', '#KONTO 6540 "IT-tjänster"',
                 '#VER "" "" 20261130 "AWS molnkostnad november 2026 (dev)"'):
        assert line in lines
    assert "ä".encode("cp437") == b"\x84" and b"Hj\x84lparna" in raw and "ä".encode("utf-8") not in raw
    t = vouchers(raw)
    assert set(t) == {"6540", "2641", "2440"} and sum(t.values()) == 0
    assert t["2440"] == Decimal("-1182.09") and t["2641"] == Decimal("236.42") and t["6540"] == Decimal("945.67")


def test_sie_uses_the_invoice_total(finance, clock):  # noqa: F811
    seed(finance)
    _, raw = download("sie", total_sek="1234.57")
    t = vouchers(raw)
    assert t["2440"] == Decimal("-1234.57") and t["2641"] == Decimal("246.91") and sum(t.values()) == 0


def test_reverse_charge_without_tax(finance, clock):  # noqa: F811
    seed(finance, tax="0")
    body, raw = download("sie")
    assert "warning" not in body
    assert vouchers(raw) == {"6540": Decimal("1000.00"), "2440": Decimal("-1000.00"), "2645": Decimal("250.00"),
                             "2614": Decimal("-250.00")}


def test_unusual_vat_is_booked_as_reported_with_a_warning(finance, clock):  # noqa: F811
    seed(finance, tax="10")
    body, raw = download("sie")
    assert "25 %" in body["warning"]
    assert vouchers(raw) == {"6540": Decimal("1000.00"), "2641": Decimal("100.00"), "2440": Decimal("-1100.00")}


def test_nothing_to_book_when_credits_cover_everything(finance, clock):  # noqa: F811
    seed(finance, tax="0", services={"AWS Lambda": "0"}, types={"Usage": "50", "Credit": "-50"})
    for total in (None, "100.00"):
        status, body = call(FILE, query={"month": "2026-11", "format": "sie",
                                         **({"totalSek": total} if total else {})}, sub="sub-1")
        assert status == 409 and body["error"] == "nothing_to_book"
    assert download("pdf")[1].startswith(b"%PDF") and download("csv")[1]


def test_no_rate_needs_the_invoice_total(finance, clock):  # noqa: F811
    seed(finance, rate=None)
    status, body = call(FILE, query={"month": "2026-11", "format": "sie"}, sub="sub-1")
    assert status == 409 and body["error"] == "no_rate" and body["fields"]["totalSek"]
    assert vouchers(download("sie", total_sek="500")[1])["2440"] == Decimal("-500.00")
    assert b"saknas" in download("pdf")[1]


@pytest.mark.parametrize("value", ["0", "-1", "1.234", "12,50", "abc", "100000000", "1e3"])
def test_total_sek_is_checked(finance, clock, value):  # noqa: F811
    seed(finance)
    status, body = call(FILE, query={"month": "2026-11", "format": "sie", "totalSek": value}, sub="sub-1")
    assert status == 400 and body["fields"]["totalSek"]


def test_unknown_format(finance, clock):  # noqa: F811
    assert call(FILE, query={"month": "2026-11", "format": "xlsx"}, sub="sub-1")[0] == 400


# --- PDF and CSV ---------------------------------------------------------------------

def test_pdf_is_one_a4_page_with_the_underlag(finance, clock):  # noqa: F811
    seed(finance, pulled="2026-12-01T04:30:00.000Z")
    body, raw = download("pdf")
    assert body["filename"] == "cost_report_AWS_dev_2026-11.pdf" and body["contentType"] == "application/pdf"
    assert raw.startswith(b"%PDF-1.4") and raw.rstrip().endswith(b"%%EOF") and raw.count(b"/Type /Page ") == 1
    assert b"/MediaBox [0 0 595 842]" in raw and b"/WinAnsiEncoding" in raw
    text = raw.decode("cp1252", errors="replace")
    for part in ("Underlag AWS molnkostnad november 2026", "IT Hjälparna Nordic AB", "Amazon Web Services EMEA SARL",
                 "2026-11-01 till 2026-11-30", "Preliminär", "1 250,00", "125,00", "Riksbanken 2026-11-30",
                 "AWS Lambda", "(2641)", "Debiterad ingående moms", "Bifoga den i Visma"):
        assert part in text, part
    # every xref offset points at its object
    start = int(raw.rsplit(b"startxref\n", 1)[1].split(b"\n")[0])
    offsets = [int(m) for m in re.findall(rb"(\d{10}) 00000 n ", raw[start:])]
    assert [raw[o:o + 7] for o in offsets] == [f"{i} 0 obj".encode() for i in range(1, len(offsets) + 1)]


def test_csv_for_swedish_excel_without_formulas(finance, clock):  # noqa: F811
    seed(finance, services={"=cmd|' /C calc'!A1": "60", "Amazon DynamoDB": "40"})
    body, raw = download("csv", total_sek="1000.01")
    assert raw.startswith(b"\xef\xbb\xbf") and body["filename"].endswith(".csv")
    rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig")), delimiter=";"))
    services = [r for r in rows if r[0] == "Tjänst"]
    assert services[0][1].startswith("'=") and services[0][2] == "60,00"
    totals = {r[1]: r[3] for r in rows if r[0] == "Summa"}
    assert totals == {"Kostnader": "800,01", "Krediter": "0,00", "Moms": "200,00", "Totalt": "1000,01"}
    assert sum(Decimal(r[3].replace(",", ".")) for r in services) == Decimal("800.01")


def test_operators_only(finance, clock):  # noqa: F811
    assert call(GET, groups="[]", sub="sub-1")[0] == 403


# --- the AWS invoices (the whole organization, exact SEK) ----------------------------

NOV_INVOICES = (
    # number, issuer, billing entity, issued, usd (before, tax, total), sek (before, tax, total), rate, payment,
    # extra. The four the card was charged for, as finance-rollup stores them after dropping the AWS Inc
    # commercial copies (2945706569, 2945714341) of their Swedish tax documents.
    ("EUINSE26-509869", "Amazon Web Services EMEA SARL", "AWS", "2026-12-02",       # the management account
     ("2.00", "0.50", "2.50"), ("20.31", "5.08", "25.39"), "10.15326259038", "SEK", {"accountId": "388343452097"}),
    ("EUINSE26-509870", "Amazon Web Services EMEA SARL", "AWS", "2026-12-02",
     ("146.30", "36.58", "182.88"), ("1485.42", "371.36", "1856.78"), "10.15326259038", "SEK", {}),
    ("IINSE26-19197", "Amazon Web Services, Inc.", "AWS_MARKETPLACE", "2026-12-02",
     ("4.61", "1.15", "5.76"), ("47.78", "11.92", "59.70"), "10.3652260002", None,
     {"commercialInvoiceId": "2945706569"}),
    ("AMCSUS-IN-SE-2026-266", "Amazon Web Services, Inc.", "AWS", "2026-12-03",
     ("1.90", "0.48", "2.38"), ("19.69", "4.98", "24.67"), None, None, {"commercialInvoiceId": "2945714341"}),
)


def invoice(table, number, issuer="Amazon Web Services EMEA SARL", billing="AWS", issued="2026-12-02",
            usd=("100.00", "25.00", "125.00"), sek=("1000.00", "250.00", "1250.00"), rate="10", payment="SEK",
            month="2026-11", kind="INVOICE", discounts="0.00", **extra):
    item = {"PK": "PLATFORM", "SK": f"AWSINVOICE#{month}#{number}", "month": month, "invoiceId": number,
            "invoiceType": kind, "issuedDate": issued, "invoicingEntity": issuer, "billingEntity": billing,
            "accountId": "877653167825", "pulledAt": "2026-12-05T04:30:00.000Z",
            **extra, "usd": {"beforeTax": usd[0], "discounts": discounts, "tax": usd[1], "total": usd[2]}}
    if sek:
        item["sek"] = {"beforeTax": sek[0], "discounts": "0.00", "tax": sek[1], "total": sek[2]}
    if rate:
        item["sekRate"] = rate
    if payment:
        item["paymentCurrency"] = payment
    table.put_item(Item=item)


@pytest.fixture
def prod(monkeypatch):
    """Invoiced months are booked from prod only (BOOKED_IN)."""
    monkeypatch.setenv("ENVIRONMENT", "prod")


def november(table):
    for number, issuer, billing, issued, usd, sek, rate, payment, extra in NOV_INVOICES:
        invoice(table, number, issuer, billing, issued, usd, sek, rate, payment, **extra)


def test_golden_november_2026_is_the_exact_sum_of_the_invoices(finance, clock, prod):  # noqa: F811
    seed(finance, services={"AWS Lambda": "60", "Amazon DynamoDB": "40.67"}, tax="25", rate="10.31")  # dev only
    november(finance)
    body = get()
    assert body["source"] == "invoice" and body["state"] == "ready" and body["bookedIn"] is None
    # the card: 25,39 + 1 856,78 + 59,70 + 24,67
    assert body["sek"] == {"total": "1966.54", "vat": "393.34", "net": "1573.20", "costs": "1573.20",
                           "credits": "0.00"}
    assert body["usd"] == {"costs": "154.81", "credits": "0.00", "vat": "38.71", "total": "193.52"}
    assert [i["number"] for i in body["invoices"]] == ["EUINSE26-509869", "EUINSE26-509870", "IINSE26-19197",
                                                      "AMCSUS-IN-SE-2026-266"]
    assert body["invoices"][1] == {
        "number": "EUINSE26-509870", "issuer": "Amazon Web Services EMEA SARL", "billingEntity": "AWS",
        "issuedDate": "2026-12-02", "type": "INVOICE", "sekEstimated": False,
        "sek": {"beforeTax": "1485.42", "vat": "371.36", "total": "1856.78"}, "usd": {"total": "182.88"},
        "rate": "10.15326259038"}
    # the services stay this account's own (Cost Explorer), with Other only for their own rounding
    assert body["services"] == [{"name": "AWS Lambda", "usd": "60.00"}, {"name": "Amazon DynamoDB", "usd": "40.67"}]

    _, raw = download("sie")
    t = vouchers(raw)
    assert t == {"6540": Decimal("1573.20"), "2641": Decimal("393.34"), "2440": Decimal("-1966.54")}
    assert sum(t.values()) == Decimal("0.00")
    # one verifikation per card charge, each exactly its invoice
    assert each_voucher(raw) == [
        ("AWS faktura EUINSE26-509869 november 2026",
         {"6540": Decimal("20.31"), "2641": Decimal("5.08"), "2440": Decimal("-25.39")}),
        ("AWS faktura EUINSE26-509870 november 2026",
         {"6540": Decimal("1485.42"), "2641": Decimal("371.36"), "2440": Decimal("-1856.78")}),
        ("AWS faktura IINSE26-19197 november 2026",
         {"6540": Decimal("47.78"), "2641": Decimal("11.92"), "2440": Decimal("-59.70")}),
        ("AWS faktura AMCSUS-IN-SE-2026-266 november 2026",
         {"6540": Decimal("19.69"), "2641": Decimal("4.98"), "2440": Decimal("-24.67")}),
    ]

    pdf_text = download("pdf")[1].decode("cp1252", errors="replace")
    for part in ("EUINSE26-509869", "EUINSE26-509870", "IINSE26-19197", "AMCSUS-IN-SE-2026-266", "1 966,54",
                 "393,34", "1 573,20", "25,39", "1 856,78", "371,36", "10,1533", "Amazon Web Services EMEA SARL", "alla konton"):
        assert part in pdf_text, part
    assert "Tjänster" not in pdf_text                          # Cost Explorer figures stay out of an invoiced PDF

    rows = list(csv.reader(io.StringIO(download("csv")[1].decode("utf-8-sig")), delimiter=";"))
    totals = {r[1]: r[3] for r in rows if r[0] == "Summa"}
    assert totals == {"Kostnader": "1573,20", "Krediter": "0,00", "Moms": "393,34", "Totalt": "1966,54"}
    invoices = [r for r in rows if r[0] == "Faktura"]
    assert [r[3] for r in invoices] == ["25,39", "1856,78", "59,70", "24,67"] and [r[2] for r in invoices] == \
        ["2,50", "182,88", "5,76", "2,38"]
    assert invoices[1][1].startswith("EUINSE26-509870, Amazon Web Services EMEA SARL, 2026-12-02, exkl. moms 1485,42")


def test_a_typed_total_is_not_used_once_invoiced(finance, clock, prod):  # noqa: F811
    seed(finance)
    november(finance)
    t = vouchers(download("sie", total_sek="1000.00")[1])
    assert t["2440"] == Decimal("-1966.54")


def test_invoiced_is_preliminary_until_the_fourth_even_without_every_day(finance, clock, prod):  # noqa: F811
    clock("2026-12-02T10:00:00")
    seed(finance, only=[1, 2])
    november(finance)
    body = get()
    assert (body["source"], body["state"]) == ("invoice", "preliminary")
    assert download("sie")[0]["filename"].endswith(".se")
    clock("2026-12-03T23:00:00")                       # 4 December in Stockholm
    assert get()["state"] == "ready"


def test_without_invoices_it_stays_the_estimate(finance, clock):  # noqa: F811
    seed(finance)
    invoice(finance, "IINSE26-1", sek=None, rate=None, payment=None)   # no SEK: not invoiced
    body = get()
    assert body["source"] == "estimate" and body["sek"] == {"total": "1250.00", "vat": "250.00", "net": "1000.00"}
    assert body["invoices"][0]["sekEstimated"] is True


def test_a_credit_memo_and_a_reissued_invoice_are_not_double_counted(finance, clock, prod):  # noqa: F811
    seed(finance)
    invoice(finance, "EUINSE26-1")
    invoice(finance, "EUINSE26-OLD", gone=True)                       # reissued: finance-rollup marked it gone
    invoice(finance, "EUCNSE26-2", kind="CREDIT_MEMO", usd=("10.00", "2.50", "12.50"),
            sek=("100.00", "25.00", "125.00"))
    invoice(finance, "RCPT-3", kind="PAYMENT_RECEIPT")
    body = get()
    assert body["sek"]["total"] == "1125.00" and body["sek"]["vat"] == "225.00"
    assert body["usd"]["total"] == "112.50" and [i["number"] for i in body["invoices"]] == ["EUCNSE26-2", "EUINSE26-1"]
    t = vouchers(download("sie")[1])
    assert t == {"6540": Decimal("900.00"), "2641": Decimal("225.00"), "2440": Decimal("-1125.00")}


def test_an_invoice_without_tax_is_reverse_charged_on_its_own_kronor(finance, clock, prod):  # noqa: F811
    seed(finance)
    invoice(finance, "EUINSE26-1")
    invoice(finance, "IINSE26-2", usd=("5.00", "0.00", "5.00"), sek=("51.11", "0.00", "51.11"))
    t = vouchers(download("sie")[1])
    assert t == {"6540": Decimal("1051.11"), "2641": Decimal("250.00"), "2440": Decimal("-1301.11"),
                 "2645": Decimal("12.78"), "2614": Decimal("-12.78")}
    assert sum(t.values()) == 0


def test_discounts_are_credits_and_add_up(finance, clock):  # noqa: F811
    seed(finance)
    invoice(finance, "EUINSE26-1", discounts="20.00")
    body = get()
    usd = {k: Decimal(v) for k, v in body["usd"].items()}
    assert usd["credits"] == Decimal("-20.00") and usd["costs"] == Decimal("120.00")
    assert usd["costs"] + usd["credits"] + usd["vat"] == usd["total"]


def test_an_invoice_without_sek_beside_one_with_sek_is_converted_and_flagged(finance, clock, prod):  # noqa: F811
    seed(finance, rate=None)
    invoice(finance, "EUINSE26-1")                                    # 10 SEK/USD
    invoice(finance, "IINSE26-2", usd=("4.00", "1.00", "5.00"), sek=None, rate=None, payment=None)
    body = get()
    assert body["sek"]["total"] == "1300.00" and body["invoices"][1]["sekEstimated"] is True
    assert sum(vouchers(download("sie")[1]).values()) == 0
    assert "omräknad" in download("pdf")[1].decode("cp1252", errors="replace")


def test_invoice_months_are_listed(finance, clock):  # noqa: F811
    invoice(finance, "EUINSE26-433270", month="2026-10")
    assert get()["months"] == ["2026-11", "2026-10"]


def test_an_invoiced_month_is_booked_from_prod_only(finance, clock):  # noqa: F811
    seed(finance)
    november(finance)
    body = get()                                                       # dev: the same invoices, no voucher
    assert body["bookedIn"] == "prod" and body["sek"]["total"] == "1966.54"
    status, answer = call(FILE, query={"month": "2026-11", "format": "sie"}, sub="sub-1")
    assert status == 409 and answer["error"] == "booked_in_prod"
    pdf_text = download("pdf")[1].decode("cp1252", errors="replace")
    assert "Bokförs från prod" in pdf_text and "Leverantörsskulder" not in pdf_text and "1 966,54" in pdf_text
    assert download("csv")[0]["filename"].endswith(".csv")


def test_an_estimate_is_booked_in_every_environment(finance, clock):  # noqa: F811
    seed(finance)                                                      # dev: its own account only
    assert get()["bookedIn"] is None and vouchers(download("sie")[1])["2440"] == Decimal("-1250.00")


def test_invoices_pulled_before_the_fourth_stay_preliminary(finance, clock, prod):  # noqa: F811
    seed(finance)
    invoice(finance, "EUINSE26-1", pulledAt="2026-12-02T04:30:00.000Z")
    assert get()["state"] == "preliminary"                             # the 5th, but pulled on the 2nd
    invoice(finance, "EUINSE26-2", pulledAt="2026-12-04T04:30:00.000Z")
    assert get()["state"] == "ready"                                   # the latest pull counts


def test_seen_as_an_estimate_pops_up_once_more_with_the_invoices(finance, clock):  # noqa: F811
    seed(finance)
    see("ready")                                                       # an older page sends no source
    assert get()["popup"] is False
    november(finance)
    assert get()["popup"] is True
    status, _ = call(SEEN, body={"month": "2026-11", "state": "ready", "source": "invoice"}, sub="sub-1")
    assert status == 200 and get()["popup"] is False
    call(SEEN, body={"month": "2026-11", "state": "ready", "source": "estimate"}, sub="sub-1")   # a stale tab
    assert get()["popup"] is False
    assert call(SEEN, body={"month": "2026-11", "state": "ready", "source": "bill"}, sub="sub-1")[0] == 400
