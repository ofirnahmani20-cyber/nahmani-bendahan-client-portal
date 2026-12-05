"""
deadlines.py - מועדים חוקיים: קטלוג, אישור וחישוב.

מועד ערר שגוי עלול לגרום ללקוח לאבד זכות. לכן אותו עיקרון כמו
במחשבונים (calculators.py) חל כאן, ובצורה מחמירה יותר:

  * הקוד מגדיר *אילו* מועדים קיימים וממה הם נספרים. אין בו אף
    מספר ימים.
  * עורך דין (מנהל) מזין את מספר הימים ואת המקור בדין, וההזנה
    היא גם האישור. המסד אוכף שמועד מאושר כולל ימים, מקור ומאשר.
  * due_date() מחזיר None לכל מועד שלא אושר. מי שקורא לה, למשל
    סוכן המיילים, יוצר אז משימה "לקבוע מועד ידנית" ולא מנחש.

החישוב הוא ימים קלנדריים מיום המוצא. הוא אינו מזיז מועד שחל בשבת
או בחג. המסך מציג את זה, וההחלטה נשארת בידי עורך הדין.

    python -m server.deadlines      סנכרון הקטלוג לכל המשרדים
"""

import sys
from datetime import date, timedelta

# (קוד, תווית, רשות, ממה נספר)
CATALOG = [
    ("nii.medical_appeal", "ערר על החלטת ועדה רפואית מדרג ראשון", "nii",
     "מיום קבלת ההחלטה"),
    ("nii.labor_court_claim", "תביעה לבית הדין לעבודה על החלטת פקיד התביעות", "nii",
     "מיום קבלת ההחלטה"),
    ("nii.labor_court_appeal", "ערעור לבית הדין לעבודה על החלטת ועדה לעררים", "nii",
     "מיום קבלת ההחלטה"),
    ("mod.appeals_committee", "ערעור לוועדת ערעורים על החלטת קצין התגמולים", "mod",
     "מיום קבלת ההחלטה"),
    ("mod.higher_committee", "ערר לוועדה רפואית עליונה", "mod",
     "מיום קבלת ההחלטה"),
    ("mod.district_court_appeal", "ערעור לבית המשפט המחוזי בשאלה משפטית", "mod",
     "מיום קבלת ההחלטה"),
]

CODES = frozenset(code for code, *_ in CATALOG)

WEEKEND_NOTE = ("המועד מחושב בימים קלנדריים ואינו מוזז כשהוא חל בשבת או בחג. "
                "יש לבדוק ולהקדים לפי הצורך.")


def sync(cur, firm_id) -> int:
    """מוסיף למשרד מועדים חסרים מהקטלוג. אינו נוגע בימים, במקור או באישור
    של מועד קיים. התווית מתעדכנת, כי היא שם בלבד."""
    added = 0
    for code, label, authority, counted_from in CATALOG:
        cur.execute(
            """insert into legal_deadlines (firm_id, code, label, authority, counted_from)
               values (%s, %s, %s, %s, %s)
               on conflict (firm_id, code) do update
                 set label = excluded.label, counted_from = excluded.counted_from
               returning (xmax = 0) as inserted""",
            (firm_id, code, label, authority, counted_from))
        row = cur.fetchone()
        inserted = row["inserted"] if isinstance(row, dict) else row[0]
        added += 1 if inserted else 0
    return added


def sync_all(cur) -> int:
    cur.execute("select id from firms order by created_at")
    firms = [r["id"] if isinstance(r, dict) else r[0] for r in cur.fetchall()]
    return sum(sync(cur, f) for f in firms)


def approved(cur, firm_id, code):
    """השורה המאושרת, או None."""
    cur.execute(
        """select code, label, days, source, counted_from from legal_deadlines
            where firm_id = %s and code = %s and status = 'approved'""",
        (firm_id, code))
    return cur.fetchone()


def add_days(start: date, days: int) -> date:
    return start + timedelta(days=days)


def due_date(cur, firm_id, code, start: date):
    """
    (תאריך, שורה) למועד מאושר, או (None, None).

    None הוא תשובה לגיטימית ולא שגיאה: המשמעות היא שעורך דין עוד
    לא קבע את המועד, ולכן המערכת לא תציע תאריך.
    """
    if code not in CODES:
        raise ValueError("מועד שאינו בקטלוג: %s" % code)
    row = approved(cur, firm_id, code)
    if row is None:
        return None, None
    return add_days(start, row["days"]), row


def main() -> int:
    from .db.connect import MissingKey
    from .db.pool import cursor
    try:
        with cursor(commit=True) as cur:
            added = sync_all(cur)
        print("מועדים שנוספו לקטלוג: %d" % added)
        return 0
    except MissingKey as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
