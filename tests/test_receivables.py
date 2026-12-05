"""
החשבון של הלקוח מול המשרד וגבייה - fees.account, חיובים נוספים
ו-/api/office/receivables (12.26).

מה ננעל כאן
-----------
1. יתרה אחת: שכר טרחה + חיובים שמועדם הגיע - כל מה ששולם.
2. חיוב עתידי (פריסה) הוא "צפוי" ואינו נכנס ליתרה לפני מועדו.
3. ביטול אינו מוחק, והחיוב יוצא מהחישוב.
4. הלקוח רואה את אותו חשבון שהמשרד רואה.
5. מסך הגבייה מכבד את היקף התיקים של איש הצוות, ויתרת זכות של
   לקוח אחד אינה מקטינה את "נשאר לגבות".
6. תיאור החיוב אינו נכנס ליומן הביקורת.
"""

import uuid
from datetime import date

import pytest
from starlette.testclient import TestClient

from server import fees
from server.app import app
from server.db.pool import cursor

from .test_authz import client_login
from .test_processing import LOCAL, OTHER_STAFF, STAFF, login

TODAY = date(2031, 6, 15)


def charge(amount, due=None, kind="expense"):
    return {"id": uuid.uuid4(), "kind": kind, "description": "הוצאה לבדיקה",
            "amount": amount, "due_date": due}


def fee_paid(amount, paid_at=date(2031, 1, 1)):
    return {"amount": amount, "paid_at": paid_at}


def account(agreement=None, payments=(), paid=(), charges=()):
    return fees.compute(agreement, list(payments), list(paid), vat_percent=18,
                        today=TODAY, charges=list(charges))["account"]


# ================================================================
#  החישוב
# ================================================================

def test_no_money_data_is_none():
    assert account()["status"] == "none"


def test_charges_without_an_agreement_still_make_an_account():
    a = account(charges=[charge(500), charge(300)], paid=[fee_paid(200)])
    assert a["totalNow"] == fees.money(800)
    assert a["balance"] == fees.money(600)
    assert a["status"] == "owes"
    assert a["lastPaidAt"] == "2031-01-01"


def test_future_installment_is_expected_not_owed():
    a = account(charges=[charge(1000, due=date(2031, 6, 1), kind="installment"),
                         charge(1000, due=date(2031, 7, 1), kind="installment"),
                         charge(1000, due=date(2031, 8, 1), kind="installment")],
                paid=[fee_paid(1000)])
    assert a["chargesNow"] == fees.money(1000)
    assert a["chargesLater"] == fees.money(2000)
    assert a["balance"] == fees.money(0) and a["status"] == "settled"
    assert a["nextDueDate"] == "2031-07-01"


def test_charge_due_today_is_owed_today():
    a = account(charges=[charge(100, due=TODAY)])
    assert a["chargesNow"] == fees.money(100) and a["chargesLater"] == fees.money(0)


def test_fee_and_charges_share_one_balance():
    agreement = {"percent": 20, "fixed_amount": 0, "applies_to": ["retro"],
                 "monthly_months": None, "vat_included": True, "cap_amount": None}
    retro = {"id": uuid.uuid4(), "kind": "retro", "amount": 10000, "status": "received",
             "period_start": None, "period_end": None, "label": None}
    a = account(agreement, [retro], paid=[fee_paid(1500)], charges=[charge(500)])
    # 20% × 10000 = 2000 (כולל מע"מ) + 500 הוצאה - 1500 ששולמו
    assert (a["feeNow"], a["chargesNow"], a["totalNow"]) == \
        (fees.money(2000), fees.money(500), fees.money(2500))
    assert a["balance"] == fees.money(1000)


def test_overpayment_is_a_credit():
    a = account(charges=[charge(100)], paid=[fee_paid(150)])
    assert a["status"] == "credit" and a["balance"] == fees.money(-50)


# ================================================================
#  ה-API
# ================================================================

def _api(who=STAFF):
    api = TestClient(app, client=LOCAL, base_url="http://127.0.0.1")
    login(api, who)
    api.headers["X-CSRF-Token"] = api.cookies.get("portal_csrf")
    return api


@pytest.fixture
def money_case(temp_case):
    yield temp_case
    with cursor(commit=True) as cur:
        for t in ("client_charges", "fee_payments", "benefit_payments", "fee_agreements"):
            cur.execute("delete from %s where case_id = %%s" % t, (temp_case["case_id"],))


def _recv_row(api, cid):
    rows = api.get("/api/office/receivables").json()["cases"]
    return next((r for r in rows if r["caseId"] == str(cid)), None)


def test_office_flow_charges_payments_and_receivables(money_case):
    api = _api()
    cid = money_case["case_id"]
    assert _recv_row(api, cid) is None              # בלי נתון כספי - לא בגבייה
    r = api.post("/api/office/cases/%s/charges" % cid,
                 json={"kind": "expense", "description": "חוות דעת מומחה", "amount": 1200})
    assert r.status_code == 200, r.text
    api.post("/api/office/cases/%s/charges" % cid,
             json={"kind": "installment", "description": "תשלום 2 מתוך 2", "amount": 800,
                   "due_date": "2099-01-01"})
    api.post("/api/office/cases/%s/fee-payments" % cid,
             json={"amount": 200, "paid_at": "2031-01-20"})

    acc = api.get("/api/office/cases/%s/payments" % cid).json()["calc"]["account"]
    assert (acc["totalNow"], acc["paid"], acc["balance"], acc["totalLater"]) == \
        ("1200.00", "200.00", "1000.00", "800.00")
    assert acc["nextDueDate"] == "2099-01-01"

    row = _recv_row(api, cid)
    assert row["status"] == "owes" and row["balance"] == "1000.00"
    body = api.get("/api/office/receivables").json()
    assert body["owing"] >= 1
    assert float(body["totals"]["balance"]) >= 1000


def test_cancelled_charge_stays_on_record_and_leaves_the_balance(money_case):
    api = _api()
    cid = money_case["case_id"]
    ch = api.post("/api/office/cases/%s/charges" % cid,
                  json={"description": "אגרה", "amount": 300}).json()["id"]
    assert api.post("/api/office/charges/%s/cancel" % ch).status_code == 200
    acc = api.get("/api/office/cases/%s/payments" % cid).json()["calc"]["account"]
    assert acc["status"] == "none" and acc["charges"] == []
    with cursor() as cur:
        cur.execute("select cancelled_at from client_charges where id = %s", (ch,))
        assert cur.fetchone()["cancelled_at"] is not None
    assert api.post("/api/office/charges/%s/cancel" % ch).status_code == 404


def test_client_sees_the_same_account(money_case):
    api = _api()
    cid = money_case["case_id"]
    api.post("/api/office/cases/%s/charges" % cid, json={"description": "צילום תיק", "amount": 90})
    api.post("/api/office/cases/%s/fee-payments" % cid,
             json={"amount": 40, "paid_at": "2031-01-20", "reference": "אסמכתא-פנימית-91"})
    office = api.get("/api/office/cases/%s/payments" % cid).json()["calc"]
    with cursor() as cur:
        cur.execute("select client_id, case_number from cases where id = %s", (cid,))
        row = cur.fetchone()
    portal = TestClient(app, client=LOCAL, base_url="http://127.0.0.1")
    client_login(portal, row["client_id"])
    mine = [c for c in portal.get("/api/client/payments").json()["cases"]
            if c["caseNumber"] == row["case_number"]][0]
    assert mine["calc"] == office
    assert mine["calc"]["account"]["balance"] == "50.00"
    assert "אסמכתא-פנימית-91" not in str(mine)


@pytest.mark.parametrize("body", [
    {"description": "x", "amount": 10},
    {"description": "תיאור", "amount": 0},
    {"description": "תיאור", "amount": 10, "kind": "made_up"},
    {"description": "תיאור", "amount": 10, "due_date": "not-a-date"},
])
def test_invalid_charges_are_refused(money_case, body):
    r = _api().post("/api/office/cases/%s/charges" % money_case["case_id"], json=body)
    assert r.status_code in (400, 422)


def test_charges_and_receivables_respect_case_scope(money_case):
    cid = money_case["case_id"]
    _api().post("/api/office/cases/%s/charges" % cid, json={"description": "הוצאה", "amount": 10})
    other = _api(OTHER_STAFF)
    # תיק זמני בלי אחראי - גלוי למנהל בלבד
    assert other.post("/api/office/cases/%s/charges" % cid,
                      json={"description": "הוצאה", "amount": 10}).status_code == 404
    assert _recv_row(other, cid) is None
    assert TestClient(app, client=LOCAL, base_url="http://127.0.0.1") \
        .get("/api/office/receivables").status_code == 401


def test_credit_does_not_reduce_what_others_owe(money_case):
    api = _api()
    cid = money_case["case_id"]
    before = float(api.get("/api/office/receivables").json()["totals"]["balance"])
    api.post("/api/office/cases/%s/fee-payments" % cid,
             json={"amount": 5000, "paid_at": "2031-01-20"})       # מקדמה בלי חיוב
    body = api.get("/api/office/receivables").json()
    assert _recv_row(api, cid)["status"] == "credit"
    assert float(body["totals"]["balance"]) == before


def test_charge_description_is_not_in_the_audit_log(money_case):
    api = _api()
    api.post("/api/office/cases/%s/charges" % money_case["case_id"],
             json={"description": "חוות דעת אורתופד ייחודית-4471", "amount": 10})
    with cursor() as cur:
        cur.execute("""select metadata from audit_log where action = 'office.charge_added'
                        order by created_at desc limit 1""")
        meta = cur.fetchone()["metadata"]
    assert meta == {"kind": "expense"}
    assert "4471" not in str(meta)
