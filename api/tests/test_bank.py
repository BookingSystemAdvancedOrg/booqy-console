"""The bank statement (app/bank.py): SEB's PDF read exactly or not at all, each
charge next to its AWS invoice, and one PDF a month in Google Drive. The
statements here are made up; only the layout is SEB's."""
import base64
import io

import pytest
from pypdf import PdfReader

from conftest import call
from test_billing import finance  # noqa: F401 - fixture
from test_cost_report import clock, invoice, november  # noqa: F401 - fixture
from test_cost_report_drive import DRIVE, UPLOAD, connected, google, secret  # noqa: F401 - fixtures

ROWS = ["2026-12-02 2026-12-02 AMAZON WEB S/26-12-02 -24,67 9 975,33",
        "2026-12-02 2026-12-02 AMAZON WEB S/26-12-02 -59,70 9 915,63",
        "2026-12-02 2026-12-02 AWS EMEA /26-12-02 -1 856,78 8 058,85",
        "2026-12-02 2026-12-02 AWS EMEA /26-12-02 -25,39 8 033,46",
        "2026-12-10 2026-12-10 BG 123 500 INBETALNING 12 1 000,00 9 033,46",
        "2026-12-30 2026-12-30 FÖRSÄKRING 7 -1 500,00 7 533,46"]


def statement(rows=ROWS, period="2026-12-01 - 2026-12-31", opening="10 000,00", closing="7 533,46",
              created="2027-01-02", org="55959488100004", currency="SEK", per_page=30):
    from app import pdf
    lines = ["Kontoutdrag", f"Skapad {created} 06:26", "Kontohavare", "ETT BOLAG AB", org, "Konto", "Företagskonto",
             "1234 56 789 01", "Valuta", currency, period, f"Ingående saldo ({period[:10]}) {opening}",
             "Bokförd Valutadatum Text Belopp Bokfört saldo", *rows, f"Utgående saldo ({period[13:]}) {closing}"]
    pages = []
    for start in range(0, len(lines), per_page):
        page = pdf.Page()
        for i, line in enumerate([*lines[start:start + per_page], "Utdrag från SEB Business Arena Sida 1/1"]):
            page.text(40, 800 - 20 * i, line)
        pages.append(page)
    return pdf.render(pages, "Kontoutdrag")


def send(content, **kw):
    return call(UPLOAD, body={"statement": base64.b64encode(content).decode()}, sub="sub-1", **kw)


def words(content):
    return [" ".join(line.split()) for page in PdfReader(io.BytesIO(content)).pages for line in page.extract_text().splitlines()]


def test_every_charge_is_listed_next_to_its_invoice(connected, google, finance):  # noqa: F811
    november(finance)
    status, body = send(statement())
    assert status == 200, body
    (month,) = body["bank"]
    assert month["month"] == "2026-12" and month["complete"] and month["total"] == "3466.54" and month["missing"] == 1
    assert [(c["amount"], c["invoice"]) for c in month["charges"]] == [
        ("24.67", "AMCSUS-IN-SE-2026-266"), ("59.70", "IINSE26-19197"), ("1856.78", "EUINSE26-509870"),
        ("25.39", "EUINSE26-509869"), ("1500.00", None)]
    assert month["charges"][-1]["text"] == "FÖRSÄKRING 7" and month["notCharged"] == []
    assert google.paths() == ["AWS/2026/12/SEB_2026-12.pdf"]
    shown = " | ".join(words(google.files[google.one("SEB_2026-12.pdf")]["content"]))
    assert "1 856,78" in shown and "EUINSE26-509870" in shown and "Underlag saknas" in shown and "3 466,54" in shown
    assert "INBETALNING" not in shown                                   # money in is not a cost
    assert call(DRIVE, sub="sub-1")[1]["bank"] == body["bank"]


def test_the_same_file_again_replaces_and_never_duplicates(connected, google, finance):  # noqa: F811
    assert send(statement())[0] == 200
    before = google.one("SEB_2026-12.pdf")
    assert send(statement())[0] == 200
    assert google.one("SEB_2026-12.pdf") == before and len(google.paths()) == 1


@pytest.mark.parametrize("broken", [
    {"rows": ROWS[:2] + ROWS[3:]},                                         # a row missing in the middle
    {"rows": ROWS[:-1]},                                                   # the last row missing
    {"rows": [*ROWS[:2], ROWS[2].replace("1 856,78", "1 856,79"), *ROWS[3:]]},
    {"closing": "7 533,47"},
    {"rows": [*ROWS[:-1], ROWS[-1].replace("2026-12-30 2", "2027-12-30 2")]},  # outside the period
])
def test_nothing_is_saved_when_the_balances_do_not_add_up(connected, google, finance, broken):  # noqa: F811
    status, body = send(statement(**broken))
    assert status == 400 and body["error"] == "bank_balance_mismatch"
    assert google.paths() == [] and call(DRIVE, sub="sub-1")[1]["bank"] == []


@pytest.mark.parametrize("content, code", [
    (b"%PDF-1.4 broken", "bank_file_unreadable"), (b"not a pdf", "bank_file_unreadable"), (b"", "bank_file_unreadable"),
    ({"org": "55666677770004"}, "bank_wrong_account"), ({"currency": "EUR"}, "bank_wrong_account"),
])
def test_other_files_are_refused(connected, google, finance, content, code):  # noqa: F811
    status, body = send(statement(**content) if isinstance(content, dict) else content)
    assert status == 400 and body["error"] == code


@pytest.mark.parametrize("value", [None, 5, "***", ["x"]])
def test_a_statement_that_is_not_base64_is_refused(connected, google, finance, value):  # noqa: F811
    status, body = call(UPLOAD, body={"statement": value}, sub="sub-1")
    assert status == 400 and body["error"] == "bank_file_unreadable"


def test_a_long_statement_over_two_months_and_many_pages(connected, google, finance):  # noqa: F811
    rows, balance = [], 100_000
    for i in range(120):
        balance -= 10
        day = f"2026-11-{i % 30 + 1:02d}" if i < 60 else f"2026-12-{i % 31 + 1:02d}"
        rows.append((day, balance))
    rows.sort(key=lambda r: -r[1])
    text = [f"{d} {d} KORT {i} -10,00 {b:,}".replace(",", " ") + ",00" for i, (d, b) in enumerate(rows)]
    text = [t.replace("-10 00", "-10,00") for t in text]
    status, body = send(statement(text, "2026-11-01 - 2026-12-31", "100 000,00", "98 800,00"))
    assert status == 200, body
    assert [(m["month"], m["total"], len(m["charges"])) for m in body["bank"]] == [
        ("2026-12", "600.00", 60), ("2026-11", "600.00", 60)]
    saved = google.files[google.one("SEB_2026-12.pdf")]["content"]
    assert len(PdfReader(io.BytesIO(saved)).pages) == 2
    assert sum(line.startswith("2026-12-") and "10,00" in line for line in words(saved)) == 60


def test_part_of_a_month_says_so_and_never_replaces_the_whole(connected, google, finance):  # noqa: F811
    part = statement(ROWS[:4], "2026-12-01 - 2026-12-15", closing="8 033,46", created="2026-12-15")
    assert send(part)[1]["bank"][0]["complete"] is False
    assert send(statement())[1]["bank"][0]["complete"] is True
    status, body = send(part)
    assert status == 409 and body["error"] == "bank_older_file"
    assert len(call(DRIVE, sub="sub-1")[1]["bank"][0]["charges"]) == 5


def test_an_invoice_pays_for_one_charge_and_one_not_charged_is_named(connected, google, finance):  # noqa: F811
    invoice(finance, "A1", issued="2026-12-02", sek=("80.00", "20.00", "100.00"))
    invoice(finance, "A2", issued="2026-12-03", sek=("40.00", "10.00", "50.00"))
    rows = ["2026-12-02 2026-12-02 AWS EMEA -100,00 900,00", "2026-12-04 2026-12-04 AWS EMEA -100,00 800,00",
            "2026-12-05 2026-12-05 LUNCH -50,00 750,00"]
    (month,) = send(statement(rows, opening="1 000,00", closing="750,00"))[1]["bank"]
    assert [c["invoice"] for c in month["charges"]] == ["A1", None, None]
    assert month["notCharged"] == [{"number": "A2", "total": "50.00"}]


def test_dev_reads_it_but_sends_nothing(connected, google, finance, monkeypatch):  # noqa: F811
    monkeypatch.setenv("ENVIRONMENT", "dev")
    status, body = send(statement())
    assert status == 200 and body["demo"] and len(body["bank"]) == 1 and google.paths() == []


def test_google_failing_keeps_the_reading_and_says_who_acts(connected, google, finance):  # noqa: F811
    google.fail = "quota"
    status, body = send(statement())
    assert status == 502 and body["error"] == "drive_storage_full"
    google.fail = None
    assert send(statement())[0] == 200 and google.paths() == ["AWS/2026/12/SEB_2026-12.pdf"]


def test_a_charge_links_to_aws_own_invoice_in_drive(connected, google, finance):  # noqa: F811
    november(finance)
    assert send(statement())[1]["bank"][0]["charges"][0]["invoiceUrl"] is None        # the AWS report isn't saved yet
    finance.put_item(Item={"PK": "COSTREPORT", "SK": "UPLOAD#2026-11", "month": "2026-11",
                           "invoiceFiles": {"AMCSUS-IN-SE-2026-266": "file-1"}})
    charges = call(DRIVE, sub="sub-1")[1]["bank"][0]["charges"]
    assert charges[0]["invoiceUrl"] == "https://drive.google.com/file/d/file-1/view"
    assert charges[1]["invoiceUrl"] is None and charges[-1]["invoiceUrl"] is None
