"""
contracts.py - תשתית לחוזים: תבניות, שדות מיזוג וחוזה בתיק.

המשרד בונה את נוסחי החוזים מחוץ למערכת (הסכם שכר טרחה, ייפוי כוח,
מכתבים). כאן מוכן כל מה שמסביב, כדי שכשהנוסחים יגיעו תישאר רק
ההעלאה:

  * תבנית היא קובץ DOCX או PDF, בגרסאות. גרסה חדשה לא דורסת: חוזה
    שכבר נחתם מצביע על הגרסה שלפיה נחתם.
  * בתבנית DOCX מסמנים שדות כך: {{client.full_name}}. רשימת השדות
    המותרים - FIELDS כאן, וזו רשימת היתר: שדה שאינו בה חוסם את
    אישור התבנית, כדי ששגיאת כתיב לא תגיע ללקוח כ"{{clent.name}}".
  * רק תבנית מאושרת בידי מנהל משמשת לחוזה בתיק.
  * חוזה בתיק עובר טיוטה -> נשלח -> נחתם (או בוטל). העותק החתום הוא
    מסמך רגיל בתיק (case_documents), ולכן עובר את אותה סריקה, הצפנה
    והרשאות כמו כל מסמך.

מה *עוד לא* כאן, במכוון: מילוי הקובץ עצמו. הוא ייכתב מול הנוסחים
האמיתיים, כשיגיעו - מנוע מילוי שנבנה מול קובץ דמה נשבר על הקובץ
האמיתי הראשון. values() כבר מחזיר את הערכים לכל שדה בתיק, כך
שהמילוי יהיה החלפה בלבד.
"""

import io
import re
import zipfile

from .db.connect import id_decrypt

KINDS = {
    "fee_agreement": "הסכם שכר טרחה",
    "power_of_attorney": "ייפוי כוח",
    "letter": "מכתב",
    "other": "אחר",
}

# (שדה, תווית). הערכים - values().
FIELDS = [
    ("today", "תאריך היום"),
    ("firm.name", "שם המשרד"),
    ("lawyer.full_name", "עורך הדין האחראי"),
    ("lawyer.title", "תפקיד עורך הדין"),
    ("client.full_name", "שם הלקוח"),
    ("client.national_id", "ת\"ז הלקוח"),
    ("client.phone", "טלפון הלקוח"),
    ("client.email", "דוא\"ל הלקוח"),
    ("case.number", "מספר תיק"),
    ("case.claim_type", "סוג התביעה"),
    ("case.opened_at", "תאריך פתיחת התיק"),
    ("fee.percent", "אחוז שכר הטרחה"),
    ("fee.fixed_amount", "סכום קבוע"),
    ("fee.vat", "מע\"מ (כלול / בנוסף)"),
    ("fee.cap_amount", "תקרת שכר הטרחה"),
    ("fee.applies_to", "על אילו תשלומים חל האחוז"),
    ("fee.monthly_months", "מספר חודשי קצבה שהאחוז חל עליהם"),
]
FIELD_NAMES = frozenset(name for name, _ in FIELDS)

PLACEHOLDER = re.compile(r"\{\{\s*([a-z_]+(?:\.[a-z_]+)?)\s*\}\}")
# כל {{...}}, גם כזה שאינו שם תקין - כדי לדווח עליו ולא להתעלם
ANY_PLACEHOLDER = re.compile(r"\{\{(.{0,80}?)\}\}", re.S)

DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PDF_MIME = "application/pdf"

# גבולות לפענוח DOCX - קובץ zip הוא קלט שיכול להתנפח
MAX_ZIP_ENTRIES = 300
MAX_XML_BYTES = 5 * 1024 * 1024
TEXT_PARTS = re.compile(r"^word/(document|header\d*|footer\d*)\.xml$")


class BadTemplate(ValueError):
    """התבנית נדחתה. ההודעה מוצגת למשרד."""


def sniff(data: bytes) -> str:
    """DOCX או PDF לפי התוכן, לא לפי הסיומת. כל השאר - נדחה."""
    if data.startswith(b"%PDF-"):
        return PDF_MIME
    if data.startswith(b"PK\x03\x04"):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                names = z.namelist()
        except zipfile.BadZipFile:
            raise BadTemplate("הקובץ פגום.")
        if len(names) > MAX_ZIP_ENTRIES:
            raise BadTemplate("הקובץ מכיל יותר מדי רכיבים.")
        if "word/document.xml" not in names:
            raise BadTemplate("זה אינו קובץ Word (DOCX).")
        if any(n.lower().endswith("vbaproject.bin") for n in names):
            # DOCM: מאקרו בתבנית שתישלח ללקוחות - לא
            raise BadTemplate("קובץ עם מאקרו אינו מתקבל. שמור כ-DOCX רגיל.")
        return DOCX_MIME
    raise BadTemplate("אפשר להעלות תבנית DOCX או PDF בלבד.")


def docx_text(data: bytes) -> str:
    """
    הטקסט של המסמך, הכותרות העליונות והתחתונות. Word מפצל לעתים
    שדה אחד בין כמה "ריצות" XML, ולכן מסירים תגיות לפני החיפוש -
    אחרת {{client.full_name}} שפוצל לא היה נמצא.
    """
    out = []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            if not TEXT_PARTS.match(info.filename):
                continue
            if info.file_size > MAX_XML_BYTES:
                raise BadTemplate("המסמך גדול מדי לבדיקה.")
            with z.open(info) as fh:
                xml = fh.read(MAX_XML_BYTES + 1).decode("utf-8", "replace")
            out.append(re.sub(r"<[^>]+>", "", xml))
    return "\n".join(out)


def scan_fields(data: bytes, mime: str):
    """(שדות מוכרים, סימונים לא מוכרים). PDF - אין שדות."""
    if mime != DOCX_MIME:
        return [], []
    text = docx_text(data)
    known, unknown = set(), set()
    for raw in ANY_PLACEHOLDER.findall(text):
        m = PLACEHOLDER.fullmatch("{{%s}}" % raw)
        if m and m.group(1) in FIELD_NAMES:
            known.add(m.group(1))
        else:
            unknown.add(raw.strip()[:80])
    return sorted(known), sorted(unknown)


# ----------------------------------------------------------------
#  הערכים לתיק
# ----------------------------------------------------------------

APPLIES_LABEL = {"retro": "רטרו", "grant": "מענק", "monthly": "קצבה חודשית", "other": "תשלומים אחרים"}


def _date(d):
    return d.strftime("%d/%m/%Y") if d else None


def _money(v):
    return None if v is None else "%s ₪" % format(v, ",.2f")


def values(cur, firm_id, case_id, today):
    """
    {שדה: ערך או None} לתיק. None = חסר בתיק, והמסך מראה מה חסר
    לפני שמפיקים חוזה. מחזיר None אם התיק אינו של המשרד.
    """
    cur.execute(
        """select c.case_number, c.opened_at, ct.name as claim_type,
                  cl.full_name, cl.national_id_enc, cl.phone, cl.email,
                  u.full_name as lawyer, u.title as lawyer_title, f.name as firm
             from cases c
             join clients cl on cl.id = c.client_id
             join claim_types ct on ct.id = c.claim_type_id
             join firms f on f.id = c.firm_id
             left join users u on u.id = c.assigned_user_id
            where c.id = %s and c.firm_id = %s""", (case_id, firm_id))
    c = cur.fetchone()
    if c is None:
        return None
    cur.execute("select * from fee_agreements where case_id = %s", (case_id,))
    a = cur.fetchone()
    national_id = None
    if c["national_id_enc"]:
        try:
            national_id = id_decrypt(bytes(c["national_id_enc"]))
        except Exception:
            national_id = None
    out = {
        "today": _date(today),
        "firm.name": c["firm"],
        "lawyer.full_name": c["lawyer"],
        "lawyer.title": c["lawyer_title"],
        "client.full_name": c["full_name"],
        "client.national_id": national_id,
        "client.phone": c["phone"],
        "client.email": c["email"],
        "case.number": c["case_number"],
        "case.claim_type": c["claim_type"],
        "case.opened_at": _date(c["opened_at"]),
        "fee.percent": None, "fee.fixed_amount": None, "fee.vat": None,
        "fee.cap_amount": None, "fee.applies_to": None, "fee.monthly_months": None,
    }
    if a:
        out.update({
            "fee.percent": "%s%%" % format(a["percent"].normalize(), "f"),
            "fee.fixed_amount": _money(a["fixed_amount"]) if a["fixed_amount"] else None,
            "fee.vat": "כולל מע\"מ" if a["vat_included"] else "בתוספת מע\"מ כחוק",
            "fee.cap_amount": _money(a["cap_amount"]),
            "fee.applies_to": ", ".join(APPLIES_LABEL.get(k, k) for k in a["applies_to"]),
            "fee.monthly_months": str(a["monthly_months"]) if a["monthly_months"] else None,
        })
    assert set(out) == FIELD_NAMES
    return out
