"""
seed_claim_types.py - סוגי התביעה והמסלולים שלהם, למסד קיים.

seed.py זורע הכול מחדש (TRUNCATE), ולכן אינו מתאים למסד שיש בו
תיקים אמיתיים. הסקריפט הזה מוסיף רק סוג תביעה שעוד אין למשרד,
יחד עם השלבים שלו. סוג שכבר קיים אינו נוגע: ייתכן שהמשרד כבר
התאים את השלבים שלו, ומסלול שנדרס בשקט הוא תיק שמוצג בשלב הלא נכון.

    python -m server.db.seed_claim_types    # גם קטלוג המועדים החוקיים, בלי ימים
    python -m server.db.seed_templates      # ואחריו - המסמכים הנדרשים לסוגים החדשים
"""

import sys

from .. import deadlines
from .connect import MissingKey
from .pool import cursor

# מקור אחד לרשימה - ראה seed_task_types.py.
from .seed import CLAIM_TYPES


def run(cur) -> int:
    added = 0
    cur.execute("select id from firms order by created_at")
    for firm in cur.fetchall():
        for name, code, position, track in CLAIM_TYPES:
            cur.execute(
                "select 1 from claim_types where firm_id = %s and code = %s",
                (firm["id"], code),
            )
            if cur.fetchone():
                continue
            # מיקום אחרי האחרונים, כדי לא להתנגש בסדר שהמשרד קבע
            cur.execute(
                "select coalesce(max(position), 0) as top from claim_types where firm_id = %s",
                (firm["id"],),
            )
            top = cur.fetchone()["top"]
            cur.execute(
                """insert into claim_types (firm_id, name, code, position)
                   values (%s, %s, %s, %s) returning id""",
                (firm["id"], name, code, max(position, top + 1)),
            )
            ct_id = cur.fetchone()["id"]
            for i, (title, desc) in enumerate(track, start=1):
                cur.execute(
                    """insert into stage_templates
                         (firm_id, claim_type_id, position, title, description, is_terminal)
                       values (%s, %s, %s, %s, %s, %s)""",
                    (firm["id"], ct_id, i, title, desc, i == len(track)),
                )
            added += 1
    return added


def main() -> int:
    try:
        with cursor(commit=True) as cur:
            added = run(cur)
            new_deadlines = deadlines.sync_all(cur)
        print("סוגי תביעה שנוספו: %d" % added)
        print("מועדים שנוספו לקטלוג (ללא ימים - לאישור עו\"ד): %d" % new_deadlines)
        return 0
    except MissingKey as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
