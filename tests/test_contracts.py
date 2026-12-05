"""
תשתית החוזים - contracts.py ו-api_contracts.py (12.26).

מה ננעל כאן
-----------
1. רק DOCX או PDF, לפי התוכן. DOCX עם מאקרו נדחה.
2. שדות מיזוג: רשימת היתר. שדה שפוצל בין ריצות XML עדיין נמצא;
   סימון לא מוכר חוסם את האישור (גם במסד).
3. רק קובץ שנסרק ונמצא נקי ניתן לאישור ולהורדה. קובץ נגוע אינו נשמר.
4. שם קיים = גרסה חדשה, והישנה נשארת.
5. חוזה בתיק נוצר רק מתבנית מאושרת שמתאימה לסוג התביעה, ומעברי
   הסטטוס מוגבלים. היקף התיקים של איש הצוות נאכף.
6. הקובץ מוצפן באחסון, ולא נמחק בניקוי היתומים.

כל הקבצים כאן סינתטיים ונבנים בבדיקה.
"""

import io
import zipfile

import psycopg
import pytest
from starlette.testclient import TestClient

from server import contracts, maintenance, scan, storage
from server.app import app
from server.db.pool import cursor

from .test_processing import LOCAL, OTHER_STAFF, STAFF, login

PDF = b"%PDF-1.4\n% synthetic contract template for tests\n%%EOF\n"


def docx(body_xml, extra=None):
    """DOCX מינימלי. body_xml הוא תוכן <w:body>."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml",
                   '<w:document xmlns:w="w"><w:body>%s</w:body></w:document>' % body_xml)
        for name, content in (extra or {}).items():
            z.writestr(name, content)
    return buf.getvalue()


def para(*runs):
    return "<w:p>%s</w:p>" % "".join("<w:r><w:t>%s</w:t></w:r>" % r for r in runs)


GOOD = docx(para("הסכם שכר טרחה בין ", "{{client.full_name}}", " לבין ", "{{firm.name}}")
            # שדה שפוצל בין שלוש ריצות - כך Word שומר לעתים
            + para("אחוז: ", "{{fee.", "per", "cent}}"))
BAD_FIELD = docx(para("שלום {{clent.name}} ו-{{client.full_name}}"))


class CleanScanner(scan.Scanner):
    production_safe = True

    def scan(self, data):
        return scan.Result("clean")


class InfectedScanner(scan.Scanner):
    def scan(self, data):
        return scan.Result("infected", "Synthetic-Test-Signature")


@pytest.fixture
def clean(monkeypatch):
    monkeypatch.setattr(scan, "get_scanner", lambda: CleanScanner())


@pytest.fixture
def cleanup():
    yield
    with cursor(commit=True) as cur:
        cur.execute("select storage_key from contract_templates where name like 'בדיקה-%%'")
        keys = [r["storage_key"] for r in cur.fetchall()]
        cur.execute("""delete from case_contracts where template_id in
                         (select id from contract_templates where name like 'בדיקה-%%')""")
        cur.execute("delete from contract_templates where name like 'בדיקה-%%'")
    for k in keys:
        storage.delete(k)


def _api(who=STAFF):
    api = TestClient(app, client=LOCAL, base_url="http://127.0.0.1")
    login(api, who)
    api.headers["X-CSRF-Token"] = api.cookies.get("portal_csrf")
    return api


def upload(api, data, name="בדיקה-הסכם", kind="fee_agreement", codes="", filename="t.docx"):
    return api.post("/api/office/contract-templates",
                    params={"name": name, "kind": kind, "claim_codes": codes},
                    files={"file": (filename, data, "application/octet-stream")})


# ================================================================
#  הקובץ ושדות המיזוג
# ================================================================

def test_fields_are_found_even_when_split_across_runs():
    known, unknown = contracts.scan_fields(GOOD, contracts.sniff(GOOD))
    assert known == ["client.full_name", "fee.percent", "firm.name"]
    assert unknown == []


def test_unknown_placeholders_are_reported():
    known, unknown = contracts.scan_fields(BAD_FIELD, contracts.DOCX_MIME)
    assert known == ["client.full_name"] and unknown == ["clent.name"]


def test_only_docx_and_pdf_by_content():
    assert contracts.sniff(PDF) == contracts.PDF_MIME
    assert contracts.sniff(GOOD) == contracts.DOCX_MIME
    for bad in (b"\x89PNG\r\n\x1a\n....", b"plain text", docx(para("x"), {"word/vbaProject.bin": "x"})):
        with pytest.raises(contracts.BadTemplate):
            contracts.sniff(bad)
    # zip שאינו Word
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("a.txt", "x")
    with pytest.raises(contracts.BadTemplate):
        contracts.sniff(buf.getvalue())


def test_every_field_has_a_value_slot(temp_case):
    with cursor() as cur:
        vals = contracts.values(cur, temp_case["firm_id"], temp_case["case_id"],
                                __import__("datetime").date(2031, 1, 2))
    assert set(vals) == contracts.FIELD_NAMES
    assert vals["today"] == "02/01/2031"
    assert vals["fee.percent"] is None          # אין הסכם - חסר, לא ניחוש


# ================================================================
#  תבניות דרך ה-API
# ================================================================

def test_admin_uploads_approves_and_versions(clean, cleanup):
    api = _api()
    r = upload(api, GOOD)
    assert r.status_code == 200, r.text
    first = r.json()
    assert first["version"] == 1 and first["scanStatus"] == "clean"
    assert api.post("/api/office/contract-templates/%s/status" % first["id"],
                    json={"status": "approved"}).status_code == 200

    second = upload(api, GOOD).json()
    assert second["version"] == 2
    listed = [t for t in api.get("/api/office/contract-templates").json()["templates"]
              if t["name"] == "בדיקה-הסכם"]
    assert [(t["version"], t["status"]) for t in listed] == [(2, "draft"), (1, "approved")]

    f = api.get("/api/office/contract-templates/%s/file" % first["id"])
    assert f.status_code == 200 and f.content == GOOD
    assert f.headers["x-content-type-options"] == "nosniff"


def test_file_is_encrypted_at_rest_and_survives_the_orphan_sweep(clean, cleanup):
    api = _api()
    tid = upload(api, GOOD).json()["id"]
    with cursor() as cur:
        cur.execute("select storage_key from contract_templates where id = %s", (tid,))
        key = cur.fetchone()["storage_key"]
    raw = storage._path_for(key).read_bytes()
    assert raw != GOOD and b"client.full_name" not in raw
    assert key in maintenance._known_keys()


def test_unknown_field_blocks_approval(clean, cleanup):
    api = _api()
    tid = upload(api, BAD_FIELD).json()["id"]
    r = api.post("/api/office/contract-templates/%s/status" % tid, json={"status": "approved"})
    assert r.status_code == 409 and "clent.name" in r.json()["detail"]
    # והמסד אוכף גם בלי ה-API
    with pytest.raises(psycopg.errors.CheckViolation):
        with cursor(commit=True) as cur:
            cur.execute("""update contract_templates set status = 'approved',
                                  approved_by_user_id = created_by_user_id, approved_at = now()
                            where id = %s""", (tid,))


def test_unscanned_template_cannot_be_approved_or_downloaded(cleanup):
    # בלי מנוע סריקה (ברירת המחדל בבדיקות) הקובץ נשאר pending
    api = _api()
    tid = upload(api, PDF, filename="t.pdf").json()["id"]
    assert api.post("/api/office/contract-templates/%s/status" % tid,
                    json={"status": "approved"}).status_code == 409
    assert api.get("/api/office/contract-templates/%s/file" % tid).status_code == 409


def test_infected_file_is_not_stored(monkeypatch, cleanup):
    monkeypatch.setattr(scan, "get_scanner", lambda: InfectedScanner())
    api = _api()
    assert upload(api, GOOD).status_code == 400
    with cursor() as cur:
        cur.execute("select count(*) as n from contract_templates where name like 'בדיקה-%%'")
        assert cur.fetchone()["n"] == 0


def test_only_admin_uploads_and_input_is_checked(clean, cleanup):
    assert upload(_api(OTHER_STAFF), GOOD).status_code == 403
    assert _api(OTHER_STAFF).get("/api/office/contract-templates").status_code == 200
    api = _api()
    assert upload(api, GOOD, kind="made_up").status_code == 400
    assert upload(api, GOOD, name="x").status_code == 400
    assert upload(api, GOOD, codes="no-such-claim").status_code == 400
    assert upload(api, b"not a document").status_code == 400
    assert api.get("/api/office/contract-templates/not-a-uuid/file").status_code == 404


# ================================================================
#  חוזה בתיק
# ================================================================

def _approved(api, **kw):
    tid = upload(api, GOOD, **kw).json()["id"]
    assert api.post("/api/office/contract-templates/%s/status" % tid,
                    json={"status": "approved"}).status_code == 200
    return tid


def test_case_contract_lifecycle(clean, cleanup, temp_case):
    api = _api()
    cid = temp_case["case_id"]
    draft = upload(api, GOOD, name="בדיקה-טיוטה").json()["id"]
    assert api.post("/api/office/cases/%s/contracts" % cid,
                    json={"template_id": draft}).status_code == 409
    tid = _approved(api)
    listing = api.get("/api/office/cases/%s/contracts" % cid).json()
    assert tid in [t["id"] for t in listing["available"]]
    assert draft not in [t["id"] for t in listing["available"]]

    kid = api.post("/api/office/cases/%s/contracts" % cid, json={"template_id": tid}).json()["id"]
    st = "/api/office/case-contracts/%s/status" % kid
    assert api.post(st, json={"status": "signed"}).status_code == 400          # בלי תאריך
    assert api.post(st, json={"status": "sent"}).status_code == 200
    assert api.post(st, json={"status": "signed", "signed_at": "2031-02-01"}).status_code == 200
    assert api.post(st, json={"status": "sent"}).status_code == 409             # לא חוזרים אחורה
    row = api.get("/api/office/cases/%s/contracts" % cid).json()["contracts"][0]
    assert (row["status"], row["signedAt"], row["version"]) == ("signed", "2031-02-01", 1)
    assert row["sentAt"] is not None


def test_template_for_another_claim_type_is_refused(clean, cleanup, temp_case):
    api = _api()
    with cursor() as cur:
        cur.execute("""select ct.code from claim_types ct join cases c on c.claim_type_id = ct.id
                        where c.id = %s""", (temp_case["case_id"],))
        mine = cur.fetchone()["code"]
        cur.execute("select code from claim_types where firm_id = %s and code <> %s limit 1",
                    (temp_case["firm_id"], mine))
        other = cur.fetchone()["code"]
    tid = _approved(api, name="בדיקה-אחר", codes=other)
    assert api.post("/api/office/cases/%s/contracts" % temp_case["case_id"],
                    json={"template_id": tid}).status_code == 409


def test_case_contracts_respect_case_scope(clean, cleanup, temp_case):
    tid = _approved(_api())
    other = _api(OTHER_STAFF)
    cid = temp_case["case_id"]
    # תיק זמני בלי אחראי - גלוי למנהל בלבד
    assert other.get("/api/office/cases/%s/contracts" % cid).status_code == 404
    assert other.get("/api/office/cases/%s/contract-values" % cid).status_code == 404
    assert other.post("/api/office/cases/%s/contracts" % cid,
                      json={"template_id": tid}).status_code == 404


def test_contract_values_show_what_is_missing_and_are_audited(temp_case):
    api = _api()
    body = api.get("/api/office/cases/%s/contract-values" % temp_case["case_id"]).json()
    assert {v["name"] for v in body["values"]} == contracts.FIELD_NAMES
    assert "fee.percent" in body["missing"]
    with cursor() as cur:
        cur.execute("""select metadata from audit_log where action = 'office.contract_values_viewed'
                        order by created_at desc limit 1""")
        assert cur.fetchone()["metadata"] == {}
