"""
api_deadlines.py - מועדים חוקיים (server/deadlines.py).

משרד (קריאה - כל הצוות; קביעה ואישור - מנהל):
    GET  /api/office/deadlines                       הקטלוג, ומה נקבע בו
    POST /api/office/deadlines/{code}                ימים + מקור = אישור
    POST /api/office/deadlines/{code}/revoke         חזרה לטיוטה: המועד מפסיק להיות מחושב
    GET  /api/office/deadlines/{code}/due?start=...  חישוב מועד, או null אם לא אושר
"""

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from . import audit, deadlines
from .auth import require_admin, require_csrf, require_staff
from .db.pool import cursor

router = APIRouter()


def _known(code: str) -> str:
    if code not in deadlines.CODES:
        raise HTTPException(status_code=404, detail="מועד לא מוכר.")
    return code


@router.get("/api/office/deadlines")
def list_deadlines(request: Request, identity=Depends(require_staff)):
    with cursor(commit=True) as cur:
        # משרד שנוצר לפני הקטלוג מקבל אותו בקריאה הראשונה, בלי ימים
        deadlines.sync(cur, identity.firm_id)
        cur.execute(
            """select d.code, d.label, d.authority, d.counted_from, d.days, d.source,
                      d.status, d.approved_at, u.full_name as approved_by
                 from legal_deadlines d
                 left join users u on u.id = d.approved_by_user_id
                where d.firm_id = %s
                order by d.authority, d.code""",
            (identity.firm_id,))
        rows = cur.fetchall()
    return {
        "note": deadlines.WEEKEND_NOTE,
        "deadlines": [{
            "code": r["code"], "label": r["label"], "authority": r["authority"],
            "countedFrom": r["counted_from"], "days": r["days"], "source": r["source"],
            "status": r["status"],
            "approvedAt": r["approved_at"].isoformat() if r["approved_at"] else None,
            "approvedBy": r["approved_by"],
        } for r in rows],
    }


class DeadlineValue(BaseModel):
    days: int = Field(ge=1, le=3650)
    source: str = Field(min_length=3, max_length=300)


@router.post("/api/office/deadlines/{code}")
def set_deadline(code: str, body: DeadlineValue, request: Request,
                 identity=Depends(require_admin)):
    require_csrf(request)
    _known(code)
    source = body.source.strip()
    if len(source) < 3:
        raise HTTPException(status_code=400, detail="יש לציין את המקור בדין.")
    with cursor(commit=True) as cur:
        deadlines.sync(cur, identity.firm_id)
        cur.execute(
            """update legal_deadlines
                  set days = %s, source = %s, status = 'approved',
                      approved_by_user_id = %s, approved_at = now(), updated_at = now()
                where firm_id = %s and code = %s""",
            (body.days, source, identity.subject_id, identity.firm_id, code))
    audit.record(identity, "office.legal_deadline_set", request=request,
                 metadata={"kind": code})
    return {"ok": True}


@router.post("/api/office/deadlines/{code}/revoke")
def revoke_deadline(code: str, request: Request, identity=Depends(require_admin)):
    require_csrf(request)
    _known(code)
    with cursor(commit=True) as cur:
        cur.execute(
            """update legal_deadlines
                  set status = 'draft', approved_by_user_id = null, approved_at = null,
                      updated_at = now()
                where firm_id = %s and code = %s and status = 'approved'""",
            (identity.firm_id, code))
        changed = cur.rowcount
    if not changed:
        raise HTTPException(status_code=404, detail="אין מועד מאושר כזה.")
    audit.record(identity, "office.legal_deadline_revoked", request=request,
                 metadata={"kind": code})
    return {"ok": True}


@router.get("/api/office/deadlines/{code}/due")
def compute_due(code: str, start: str, identity=Depends(require_staff)):
    _known(code)
    try:
        start_date = date.fromisoformat(start)
    except ValueError:
        raise HTTPException(status_code=400, detail="תאריך המוצא אינו תקין.")
    with cursor() as cur:
        due, row = deadlines.due_date(cur, identity.firm_id, code, start_date)
    if due is None:
        return {"due": None, "reason": "המועד טרם נקבע ואושר על ידי עורך דין."}
    return {"due": due.isoformat(), "days": row["days"], "source": row["source"],
            "note": deadlines.WEEKEND_NOTE}
