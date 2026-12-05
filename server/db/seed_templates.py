"""
seed_templates.py - קטלוג המסמכים לפי סוג תביעה.

הקטלוג היה קבוע ב-JavaScript (REQUIRED_DOC_CATALOG ב-data.js).
זה אומר ששינוי בדרישות המשרד חייב שינוי קוד ופריסה, ושהדפדפן
החזיק עותק שיכול לצאת מסנכרון מול המסד.

עכשיו הוא יושב ב-required_document_templates, והוא מקור האמת
היחיד. ההרצה חוזרת על עצמה: מסמך שכבר קיים אינו משוכפל.

    python -m server.db.seed_templates
"""

import sys

from .connect import MissingKey
from .pool import cursor

CATALOG = {
    "נכות כללית": [
        ("צילום תעודת זהות + ספח",       "קריא, כולל הספח המלא", True),
        ("ייפוי כוח חתום",                "חתום בפני עורך דין", True),
        ("טופס ויתור על סודיות רפואית",   "טופס 1811 של המוסד לביטוח לאומי", True),
        ("סיכומי אשפוז",                  "כל האשפוזים משנת 2023 ואילך", True),
        ("חוות דעת רפואית עדכנית",        "מרופא מומחה בתחום הרלוונטי, עד 6 חודשים אחורה", True),
        ("תלושי שכר - 12 חודשים אחרונים", "לחישוב בסיס הגמלה", True),
        ("אישורי מחלה (טופס 100)",        "מקופת החולים, לתקופת אי הכושר", True),
        ("תוצאות בדיקות הדמיה",           "MRI / CT / רנטגן - דיסק או קובץ סרוק", False),
        ("אישור על קצבאות אחרות",         "ככל שמתקבלות קצבאות ממקור אחר", False),
        ("פרוטוקול ועדה רפואית",          "מתקבל מהמוסד לביטוח לאומי לאחר הוועדה", False),
    ],
    "נכות מעבודה": [
        ("צילום תעודת זהות + ספח",        "קריא, כולל הספח המלא", True),
        ("ייפוי כוח חתום",                 "חתום בפני עורך דין", True),
        ("הודעה על פגיעה בעבודה (ב.ל 250)", "חתום על ידי המעסיק", True),
        ("טופס ויתור על סודיות רפואית",    "טופס 1811 של המוסד לביטוח לאומי", True),
        ("אישור על תאונת עבודה מהמעסיק",   "כולל תיאור נסיבות הפגיעה ומועדה", True),
        ("תיעוד חדר מיון",                 "מהפנייה הראשונה לאחר הפגיעה", True),
        ("פרוטוקול ועדה מדרג ראשון",       "התקבל מהמוסד לביטוח לאומי", True),
        ("חוות דעת מומחה מטעמנו",          "לצורך הדיון בוועדת העררים", True),
        ("תיעוד טיפולים פיזיותרפיים",      "מ-2026 ואילך", False),
        ("תצהירי עדים לפגיעה",             "ככל שהיו עדים לאירוע", False),
    ],
    "הכרה כנכה צה\"ל (משרד הביטחון)": [
        ("צילום תעודת זהות + ספח",         "קריא, כולל הספח המלא", True),
        ("ייפוי כוח חתום",                  "חתום בפני עורך דין", True),
        ("טופס תביעה להכרה בנכות",          "טופס התביעה של אגף השיקום, חתום", True),
        ("ויתור על סודיות רפואית - משרד הביטחון", "הטופס של משרד הביטחון, חתום", True),
        ("תיעוד שירות צבאי",                "תעודת שחרור או אישור על תקופות השירות והמילואים", True),
        ("תיק רפואי צבאי",                  "מהמרפאה היחידתית / ארכיון צה\"ל, לתקופת השירות", True),
        ("תצהיר על נסיבות הפגיעה",          "תיאור האירוע בשירות ומועדו", True),
        ("חוות דעת רפואית עדכנית",          "מרופא מומחה בתחום הרלוונטי, עד 6 חודשים אחורה", True),
        ("סיכומי אשפוז",                    "כל האשפוזים הקשורים לפגיעה", False),
        ("תוצאות בדיקות הדמיה",             "MRI / CT / רנטגן - דיסק או קובץ סרוק", False),
        ("החלטת קצין התגמולים",             "מתקבלת ממשרד הביטחון לאחר בירור התביעה", False),
    ],
    "החמרה - משרד הביטחון": [
        ("ייפוי כוח חתום",                  "חתום בפני עורך דין", True),
        ("בקשה לבדיקה מחדש (החמרה)",        "הטופס של אגף השיקום, חתום", True),
        ("פרוטוקול הוועדה הרפואית האחרונה", "הוועדה שקבעה את הדרגה הנוכחית", True),
        ("חוות דעת רפואית עדכנית",          "על השינוי במצב מאז הוועדה האחרונה", True),
        ("סיכומי אשפוז",                    "מאז הוועדה האחרונה", False),
        ("תוצאות בדיקות הדמיה",             "MRI / CT / רנטגן - דיסק או קובץ סרוק", False),
    ],
}


# אילו סוגי מסמכים (server/doc_taxonomy.py) מתקבלים בכל דרישה.
# הפרדה מכוונת: הסיווג אומר *מה* המסמך; המיפוי הזה אומר מה *ביקשנו*.
# "imaging" מקבל כל בדיקת דימות; "nii_form.250" מקבל רק טופס 250.
KINDS_BY_NAME = {
    "צילום תעודת זהות + ספח":          ["id_card"],
    "ייפוי כוח חתום":                  ["power_of_attorney"],
    "טופס ויתור על סודיות רפואית":     ["nii_form.1811"],
    "סיכומי אשפוז":                    ["hospital_discharge"],
    "חוות דעת רפואית עדכנית":          ["expert_opinion", "treating_opinion"],
    "תלושי שכר - 12 חודשים אחרונים":   ["payslip"],
    "אישורי מחלה (טופס 100)":          ["sick_leave"],
    "תוצאות בדיקות הדמיה":             ["imaging"],
    "אישור על קצבאות אחרות":           ["benefits_confirmation"],
    "פרוטוקול ועדה רפואית":            ["nii_committee"],
    "הודעה על פגיעה בעבודה (ב.ל 250)": ["nii_form.250"],
    "אישור על תאונת עבודה מהמעסיק":    ["employer_accident_report"],
    "תיעוד חדר מיון":                  ["er_record"],
    "פרוטוקול ועדה מדרג ראשון":        ["nii_committee.first_instance"],
    "חוות דעת מומחה מטעמנו":           ["expert_opinion"],
    "תיעוד טיפולים פיזיותרפיים":       ["physiotherapy"],
    "תצהירי עדים לפגיעה":              ["affidavit"],
    # משרד הביטחון
    "טופס תביעה להכרה בנכות":             ["mod_form.claim"],
    "ויתור על סודיות רפואית - משרד הביטחון": ["mod_form.waiver"],
    "תיעוד שירות צבאי":                   ["military_service"],
    "תיק רפואי צבאי":                     ["idf_medical_record"],
    "תצהיר על נסיבות הפגיעה":             ["affidavit"],
    "החלטת קצין התגמולים":                ["mod_decision"],
    "בקשה לבדיקה מחדש (החמרה)":           ["mod_form.aggravation"],
    "פרוטוקול הוועדה הרפואית האחרונה":    ["mod_committee"],
}


def backfill_kinds(cur) -> int:
    """
    ממלא accepted_kinds לתבניות ולדרישות קיימות לפי השם - רק היכן שעוד
    ריק, כדי לא לדרוס מיפוי שנקבע ידנית. מחזיר כמה שורות עודכנו.
    """
    updated = 0
    for name, kinds in KINDS_BY_NAME.items():
        for table in ("required_document_templates", "case_documents"):
            cur.execute("update %s set accepted_kinds = %%s"
                        " where name = %%s and accepted_kinds = '{}'" % table, (kinds, name))
            updated += cur.rowcount
    return updated


def run(cur) -> int:
    added = 0
    for claim_name, rows in CATALOG.items():
        cur.execute(
            "select id, firm_id from claim_types where name = %s", (claim_name,)
        )
        for claim in cur.fetchall():
            for position, (name, guidance, required) in enumerate(rows, start=1):
                cur.execute(
                    """select 1 from required_document_templates
                        where claim_type_id = %s and name = %s""",
                    (claim["id"], name),
                )
                if cur.fetchone():
                    continue
                cur.execute(
                    """insert into required_document_templates
                         (firm_id, claim_type_id, name, guidance, is_required, position)
                       values (%s, %s, %s, %s, %s, %s)
                       on conflict (claim_type_id, position) do nothing""",
                    (claim["firm_id"], claim["id"], name, guidance,
                     required, position),
                )
                added += cur.rowcount
    backfill_kinds(cur)
    return added


def main() -> int:
    try:
        with cursor(commit=True) as cur:
            added = run(cur)
        print("תבניות מסמכים שנוספו: %d" % added)
        return 0
    except MissingKey as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
