"""
משרד הביטחון כתחום מלא, ומועדים חוקיים
(docs/10 - קידום לפי תוכנית הסוכנים, שלב 1).

מה ננעל כאן
-----------
1. לכל סוג תביעה של משהב"ט מסלול משלו, ולא מסלול ביטוח לאומי.
   הסקריפט האידמפוטנטי אינו משכפל ואינו נוגע במסלול קיים.
2. הסיווג מבחין בין מכתבי משהב"ט למכתבי ב"ל, למרות שהם חולקים
   אוצר מילים ("ועדה רפואית", "תביעתך").
3. אין מועד חוקי בלי ימים, מקור ומאשר. המסד אוכף. מועד שלא אושר
   אינו מחושב - due_date מחזיר None ולא מנחש.
4. רק מנהל קובע מועד, והיומן רושם *איזה* מועד ולא את הערכים.

הכול על טקסט סינתטי.
"""

from datetime import date

import psycopg
import pytest
from starlette.testclient import TestClient

from server import classify, deadlines, doc_taxonomy
from server.app import app
from server.db import seed, seed_claim_types, seed_templates
from server.db.pool import cursor

from .test_processing import LOCAL, OTHER_STAFF, STAFF, login

STAMP = "\nמסמך סינתטי לבדיקה בלבד - אינו מסמך אמיתי"
MOD_CODES = ("mod-recognition", "mod-aggravation")


def decide(text):
    return classify.classify_document(
        [{"page": 1, "text": text + STAMP, "source": "layer", "confidence": None}])


def _firm():
    with cursor() as cur:
        cur.execute("select id from firms where slug = %s", (seed.FIRM_SLUG,))
        return cur.fetchone()["id"]


# ================================================================
#  סוגי תביעה ומסלולים
# ================================================================

def test_mod_claim_types_have_their_own_tracks():
    with cursor() as cur:
        for code, track in (("mod-recognition", seed.MOD_RECOGNITION_STAGES),
                            ("mod-aggravation", seed.MOD_AGGRAVATION_STAGES)):
            cur.execute("""select s.title, s.is_terminal from stage_templates s
                             join claim_types ct on ct.id = s.claim_type_id
                            where ct.code = %s and ct.firm_id = %s order by s.position""",
                        (code, _firm()))
            rows = cur.fetchall()
            assert [r["title"] for r in rows] == [t for t, _ in track]
            # רק השלב האחרון סופי
            assert [r["is_terminal"] for r in rows] == [False] * (len(track) - 1) + [True]


def test_mod_track_separates_the_two_appeal_channels():
    titles = [t for t, _ in seed.MOD_RECOGNITION_STAGES]
    # על הכרה - ועדת ערעורים; על דרגה - ועדה רפואית עליונה. לא אותו ערוץ.
    assert any("ועדת ערעורים" in t for t in titles)
    assert any("ועדה רפואית עליונה" in t for t in titles)
    assert titles.index("החלטת קצין התגמולים") < titles.index("ועדה רפואית")


def test_seed_claim_types_is_idempotent_and_leaves_existing_tracks_alone():
    firm = _firm()
    with cursor(commit=True) as cur:
        cur.execute("""select s.id, s.title from stage_templates s
                         join claim_types ct on ct.id = s.claim_type_id
                        where ct.code = 'mod-recognition' and ct.firm_id = %s
                        order by s.position limit 1""", (firm,))
        first = cur.fetchone()
        # המשרד התאים את שם השלב - הסקריפט לא ידרוס
        cur.execute("update stage_templates set title = 'שם שהמשרד קבע' where id = %s",
                    (first["id"],))
        try:
            assert seed_claim_types.run(cur) == 0
            cur.execute("select count(*) as n from claim_types where firm_id = %s and code = any(%s)",
                        (firm, list(MOD_CODES)))
            assert cur.fetchone()["n"] == 2
            cur.execute("select title from stage_templates where id = %s", (first["id"],))
            assert cur.fetchone()["title"] == "שם שהמשרד קבע"
        finally:
            cur.execute("update stage_templates set title = %s where id = %s",
                        (first["title"], first["id"]))


def test_seed_claim_types_adds_a_missing_type_with_its_track():
    firm = _firm()
    with cursor(commit=True) as cur:
        cur.execute("""insert into firms (name, slug, timezone)
                       values ('משרד בדיקה', 'test-mod-seed', 'Asia/Jerusalem') returning id""")
        other = cur.fetchone()["id"]
        try:
            assert seed_claim_types.run(cur) == len(seed.CLAIM_TYPES)
            cur.execute("""select count(*) as n from stage_templates s
                             join claim_types ct on ct.id = s.claim_type_id
                            where ct.firm_id = %s and ct.code = 'mod-aggravation'""", (other,))
            assert cur.fetchone()["n"] == len(seed.MOD_AGGRAVATION_STAGES)
            assert seed_claim_types.run(cur) == 0
        finally:
            cur.execute("delete from claim_types where firm_id = %s", (other,))
            cur.execute("delete from firms where id = %s", (other,))
    assert firm != other


def test_mod_requirements_are_catalogued_and_mapped():
    for claim in ("הכרה כנכה צה\"ל (משרד הביטחון)", "החמרה - משרד הביטחון"):
        assert claim in seed_templates.CATALOG
        for name, _guidance, _required in seed_templates.CATALOG[claim]:
            # כל דרישה ממופה לסוג מסמך, כדי שההתאמה לדרישה תיבדק
            assert name in seed_templates.KINDS_BY_NAME, name
    with cursor() as cur:
        cur.execute("""select count(*) as n from required_document_templates t
                         join claim_types ct on ct.id = t.claim_type_id
                        where ct.code = 'mod-recognition' and t.accepted_kinds = '{}'""")
        assert cur.fetchone()["n"] == 0


def test_idf_calculator_is_offered_to_mod_claims():
    from server import calculators
    assert set(calculators.CALCULATORS["mod.idf_disability"]["claims"]) == set(MOD_CODES)


# ================================================================
#  סיווג
# ================================================================

MOD_REJECTION = ("החלטת קצין התגמולים\nמשרד הביטחון - אגף השיקום\n"
                 "לאחר בחינת התביעה לפי חוק הנכים, לא הוכח קשר סיבתי בין הפגיעה לתקופת השירות.\n"
                 "תביעתך נדחתה. ניתן לערער לוועדת ערעורים.")
MOD_HIGHER = ("פרוטוקול ועדה רפואית עליונה\nמשרד הביטחון - אגף השיקום\n"
              "הוועדה קבעה דרגת נכות לפי חוק הנכים. יו\"ר הוועדה חתם.")
NII_COMMITTEE = ("פרוטוקול ועדה רפואית\nהמוסד לביטוח לאומי\n"
                 "ועדה רפואית מדרג ראשון. הוועדה קבעה נכות רפואית משוקללת. ניתן להגיש ערר.")
NII_DECISION = ("הודעה על החלטה\nהמוסד לביטוח לאומי\n"
                "פקיד התביעות בחן את תביעתך. תביעתך נדחתה. ניתן לערער לבית הדין לעבודה.")
SERVICE = ("תעודת שחרור\nצבא הגנה לישראל\n"
           "מספר אישי: 0000000 תאריך גיוס: 1/1/2000 תאריך שחרור: 1/1/2003. שירות סדיר.")


@pytest.mark.parametrize("text,kind", [
    (MOD_REJECTION, "mod_decision.rejection"),
    (MOD_HIGHER, "mod_committee.higher"),
    (SERVICE, "military_service"),
])
def test_mod_documents_are_recognised(text, kind):
    r = decide(text)
    assert r["decision"] == "clear", r
    assert r["kind"] == kind


@pytest.mark.parametrize("text,prefix", [
    (NII_COMMITTEE, "nii_committee"),
    (NII_DECISION, "nii_decision"),
])
def test_nii_letters_are_not_taken_for_mod(text, prefix):
    r = decide(text)
    assert r["decision"] == "clear", r
    assert r["kind"].startswith(prefix)


def test_mod_has_a_fallback_kind_and_a_category():
    assert doc_taxonomy.CATEGORY_LABELS["mod"] == "משרד הביטחון"
    assert doc_taxonomy.ALL["mod_other"]["category"] == "mod"


# ================================================================
#  מועדים חוקיים
# ================================================================

@pytest.fixture
def clean_deadlines():
    firm = _firm()
    with cursor(commit=True) as cur:
        cur.execute("update legal_deadlines set status = 'draft', days = null, source = null,"
                    " approved_by_user_id = null, approved_at = null where firm_id = %s", (firm,))
    yield firm
    with cursor(commit=True) as cur:
        cur.execute("update legal_deadlines set status = 'draft', days = null, source = null,"
                    " approved_by_user_id = null, approved_at = null where firm_id = %s", (firm,))


def _office(who=STAFF):
    api = TestClient(app, client=LOCAL, base_url="http://127.0.0.1")
    login(api, who)
    api.headers["X-CSRF-Token"] = api.cookies.get("portal_csrf")
    return api


def test_catalog_has_no_numbers():
    # הקטלוג אומר אילו מועדים יש. מספר ימים בקוד הוא ניחוש שמגיע לייצור.
    for row in deadlines.CATALOG:
        assert not any(isinstance(v, int) for v in row)


def test_unapproved_deadline_is_never_computed(clean_deadlines):
    with cursor() as cur:
        assert deadlines.due_date(cur, clean_deadlines, "mod.higher_committee",
                                  date(2026, 1, 1)) == (None, None)
    with pytest.raises(ValueError):
        with cursor() as cur:
            deadlines.due_date(cur, clean_deadlines, "made.up", date(2026, 1, 1))


def test_db_refuses_an_approved_deadline_without_source_or_approver(clean_deadlines):
    for sets in ("status = 'approved', days = 10",
                 "status = 'approved', days = 10, source = 'x', approved_at = now()"):
        with pytest.raises(psycopg.errors.CheckViolation):
            with cursor(commit=True) as cur:
                cur.execute("update legal_deadlines set %s where firm_id = %%s and code = %%s"
                            % sets, (clean_deadlines, "mod.higher_committee"))


def test_admin_approves_and_the_due_date_follows(clean_deadlines):
    office = _office()
    listing = office.get("/api/office/deadlines").json()
    assert {d["code"] for d in listing["deadlines"]} == deadlines.CODES
    assert all(d["status"] == "draft" and d["days"] is None for d in listing["deadlines"])
    assert "שבת" in listing["note"]

    r = office.get("/api/office/deadlines/mod.higher_committee/due?start=2026-03-01")
    assert r.status_code == 200 and r.json()["due"] is None

    # 30 הוא מספר סינתטי לבדיקה, לא המועד בדין
    r = office.post("/api/office/deadlines/mod.higher_committee",
                    json={"days": 30, "source": "מקור סינתטי לבדיקה"})
    assert r.status_code == 200, r.text
    r = office.get("/api/office/deadlines/mod.higher_committee/due?start=2026-03-01")
    assert r.json()["due"] == "2026-03-31" and r.json()["source"] == "מקור סינתטי לבדיקה"

    assert office.post("/api/office/deadlines/mod.higher_committee/revoke").status_code == 200
    r = office.get("/api/office/deadlines/mod.higher_committee/due?start=2026-03-01")
    assert r.json()["due"] is None


def test_only_admin_sets_deadlines_and_input_is_checked(clean_deadlines):
    body = {"days": 30, "source": "מקור סינתטי"}
    assert _office(OTHER_STAFF).post("/api/office/deadlines/mod.higher_committee",
                                     json=body).status_code == 403
    assert _office(OTHER_STAFF).get("/api/office/deadlines").status_code == 200
    office = _office()
    assert office.post("/api/office/deadlines/made.up", json=body).status_code == 404
    assert office.post("/api/office/deadlines/mod.higher_committee",
                       json={"days": 0, "source": "מקור"}).status_code == 422
    assert office.post("/api/office/deadlines/mod.higher_committee",
                       json={"days": 30, "source": "   "}).status_code in (400, 422)
    assert office.post("/api/office/deadlines/mod.higher_committee/revoke").status_code == 404
    assert TestClient(app, client=LOCAL, base_url="http://127.0.0.1") \
        .get("/api/office/deadlines").status_code == 401


def test_audit_records_which_deadline_not_its_values(clean_deadlines):
    office = _office()
    office.post("/api/office/deadlines/nii.medical_appeal",
                json={"days": 45, "source": "מקור סינתטי ייחודי"})
    with cursor() as cur:
        cur.execute("""select metadata from audit_log where action = 'office.legal_deadline_set'
                        order by created_at desc limit 1""")
        meta = cur.fetchone()["metadata"]
    assert meta == {"kind": "nii.medical_appeal"}
