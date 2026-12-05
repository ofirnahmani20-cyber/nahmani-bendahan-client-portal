"""
api_contracts.py - תבניות חוזים וחוזים בתיק (server/contracts.py).

תבניות (קריאה - כל הצוות; העלאה ואישור - מנהל):
    GET  /api/office/contract-fields                     רשימת שדות המיזוג
    GET  /api/office/contract-templates
    POST /api/office/contract-templates?name=&kind=&claim_codes=a,b   (multipart, file)
                                                         שם קיים = גרסה חדשה
    POST /api/office/contract-templates/{id}/status      approved / retired
    GET  /api/office/contract-templates/{id}/file

חוזה בתיק (בהיקף התיקים של איש הצוות):
    GET  /api/office/cases/{id}/contract-values          הערכים לכל שדה, ומה חסר
    GET  /api/office/cases/{id}/contracts
    POST /api/office/cases/{id}/contracts                { template_id } - מתבנית מאושרת
    POST /api/office/case-contracts/{id}/status          sent / signed / cancelled
"""

import hashlib
import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from . import audit, contracts, crypto, scan, storage, upload_stream
from .auth import case_scope, require_admin, require_csrf, require_staff
from .db.pool import cursor

router = APIRouter()


def _uuid(value, what="הפריט"):
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        raise HTTPException(status_code=404, detail="%s לא נמצא." % what)


def _template_out(t):
    return {"id": str(t["id"]), "name": t["name"], "kind": t["kind"],
            "kindLabel": contracts.KINDS.get(t["kind"], t["kind"]),
            "claimCodes": list(t["claim_codes"]), "version": t["version"],
            "filename": t["original_filename"], "mime": t["mime_type"],
            "sizeBytes": t["size_bytes"], "scanStatus": t["scan_status"],
            "fields": list(t["fields"]), "unknownFields": list(t["unknown_fields"]),
            "status": t["status"],
            "approvedAt": t["approved_at"].isoformat() if t["approved_at"] else None,
            "approvedBy": t.get("approved_by"),
            "createdAt": t["created_at"].isoformat()}


# ================================================================
#  תבניות
# ================================================================

@router.get("/api/office/contract-fields")
def contract_fields(identity=Depends(require_staff)):
    return {"fields": [{"name": n, "label": l, "placeholder": "{{%s}}" % n}
                       for n, l in contracts.FIELDS],
            "kinds": [{"code": k, "label": l} for k, l in contracts.KINDS.items()]}


@router.get("/api/office/contract-templates")
def list_templates(identity=Depends(require_staff)):
    with cursor() as cur:
        cur.execute("""select t.*, u.full_name as approved_by from contract_templates t
                         left join users u on u.id = t.approved_by_user_id
                        where t.firm_id = %s
                        order by t.name, t.version desc""", (identity.firm_id,))
        return {"templates": [_template_out(t) for t in cur.fetchall()]}


@router.post("/api/office/contract-templates")
async def upload_template(request: Request, name: str, kind: str, claim_codes: str = "",
                          identity=Depends(require_admin)):
    require_csrf(request)
    name = " ".join((name or "").split())
    if not 2 <= len(name) <= 120:
        raise HTTPException(status_code=400, detail="צריך שם לתבנית (2-120 תווים).")
    if kind not in contracts.KINDS:
        raise HTTPException(status_code=400, detail="סוג תבנית לא מוכר.")
    codes = sorted({c.strip() for c in claim_codes.split(",") if c.strip()})

    try:
        data, filename = await upload_stream.read_single_file(
            request, field="file", max_bytes=storage.MAX_BYTES)
        if not data:
            raise HTTPException(status_code=400, detail="הקובץ ריק.")
        mime = contracts.sniff(data)
        fields, unknown = contracts.scan_fields(data, mime)
    except upload_stream.TooLarge:
        raise HTTPException(status_code=400, detail="הקובץ גדול מ-%d מגה-בייט."
                            % (storage.MAX_BYTES // (1024 * 1024)))
    except (upload_stream.UploadError, contracts.BadTemplate) as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    # סריקה לפני שמירה. קובץ נגוע אינו נשמר כלל.
    result = scan.get_scanner().scan(data)
    if result.status == "infected":
        audit.record(identity, "office.contract_template_rejected", request=request,
                     metadata={"scan_status": "infected", "scan_signature": result.detail})
        raise HTTPException(status_code=400, detail="הקובץ נחסם בסריקת האבטחה ולא נשמר.")

    with cursor(commit=True) as cur:
        if codes:
            cur.execute("select code from claim_types where firm_id = %s and code = any(%s)",
                        (identity.firm_id, codes))
            if len(cur.fetchall()) != len(codes):
                raise HTTPException(status_code=400, detail="סוג תביעה לא מוכר.")
        # נעילה על המשרד: שתי העלאות במקביל של אותו שם לא יקבלו אותה גרסה
        cur.execute("select id from firms where id = %s for update", (identity.firm_id,))
        cur.execute("""select coalesce(max(version), 0) + 1 as v from contract_templates
                        where firm_id = %s and name = %s""", (identity.firm_id, name))
        version = cur.fetchone()["v"]
        key = "firms/%s/contracts/%s" % (identity.firm_id, uuid.uuid4())
        try:
            storage.store_encrypted(data, key)
        except crypto.KeysUnavailable:
            raise HTTPException(status_code=503,
                                detail="אחסון מוצפן אינו מוגדר. העלאת קבצים מושבתת.")
        try:
            cur.execute(
                """insert into contract_templates
                     (firm_id, name, kind, claim_codes, version, storage_key, original_filename,
                      mime_type, size_bytes, checksum, scan_status, fields, unknown_fields,
                      created_by_user_id)
                   values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) returning id""",
                (identity.firm_id, name, kind, codes, version, key,
                 storage.safe_filename(filename), mime, len(data),
                 hashlib.sha256(data).hexdigest(),
                 "failed" if result.status == "failed" else result.status,
                 fields, unknown, identity.subject_id))
        except Exception:
            storage.delete(key)          # פעולה מפצה: בלי שורה אין לקובץ בעלים
            raise
        tid = cur.fetchone()["id"]
    audit.record(identity, "office.contract_template_uploaded", request=request,
                 metadata={"kind": kind, "mime_type": mime, "size_bytes": len(data),
                           "scan_status": result.status, "fields": len(fields)})
    return {"ok": True, "id": str(tid), "version": version, "fields": fields,
            "unknownFields": unknown, "scanStatus": result.status}


class TemplateStatus(BaseModel):
    status: str = Field(pattern="^(approved|retired)$")


@router.post("/api/office/contract-templates/{template_id}/status")
def set_template_status(template_id: str, body: TemplateStatus, request: Request,
                        identity=Depends(require_admin)):
    require_csrf(request)
    template_id = _uuid(template_id, "התבנית")
    with cursor(commit=True) as cur:
        cur.execute("select * from contract_templates where id = %s and firm_id = %s",
                    (template_id, identity.firm_id))
        t = cur.fetchone()
        if t is None:
            raise HTTPException(status_code=404, detail="התבנית לא נמצאה.")
        if body.status == "approved":
            if not scan.usable(t["scan_status"]):
                raise HTTPException(status_code=409,
                                    detail="הקובץ טרם נסרק ונמצא נקי, ולכן אי אפשר לאשר אותו.")
            if t["unknown_fields"]:
                raise HTTPException(status_code=409, detail="בתבנית יש שדות לא מוכרים: %s. "
                                    "יש לתקן ולהעלות גרסה חדשה." % ", ".join(t["unknown_fields"]))
            cur.execute("""update contract_templates set status = 'approved',
                                  approved_by_user_id = %s, approved_at = now()
                            where id = %s""", (identity.subject_id, template_id))
        else:
            cur.execute("update contract_templates set status = 'retired' where id = %s",
                        (template_id,))
    audit.record(identity, "office.contract_template_status", request=request,
                 metadata={"kind": t["kind"], "to_status": body.status})
    return {"ok": True}


@router.get("/api/office/contract-templates/{template_id}/file")
def template_file(template_id: str, request: Request, identity=Depends(require_staff)):
    template_id = _uuid(template_id, "התבנית")
    with cursor() as cur:
        cur.execute("""select storage_key, original_filename, mime_type, scan_status, kind
                         from contract_templates where id = %s and firm_id = %s""",
                    (template_id, identity.firm_id))
        t = cur.fetchone()
    if t is None:
        raise HTTPException(status_code=404, detail="התבנית לא נמצאה.")
    if not scan.usable(t["scan_status"]):
        raise HTTPException(status_code=409, detail="הקובץ טרם נסרק ונמצא נקי.")
    data = storage.read(t["storage_key"])
    audit.record(identity, "office.contract_template_downloaded", request=request,
                 metadata={"kind": t["kind"]})
    return Response(content=data, media_type=t["mime_type"], headers={
        "Content-Disposition": storage.content_disposition(t["original_filename"]),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
    })


# ================================================================
#  חוזה בתיק
# ================================================================

def _case(cur, case_id, identity):
    case_id = _uuid(case_id, "התיק")
    cur.execute("select c.id, ct.code as claim_code from cases c"
                " join claim_types ct on ct.id = c.claim_type_id"
                " where c.id = %s and c.firm_id = %s and " + case_scope(identity),
                (case_id, identity.firm_id))
    row = cur.fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="התיק לא נמצא.")
    return row


@router.get("/api/office/cases/{case_id}/contract-values")
def contract_values(case_id: str, request: Request, identity=Depends(require_staff)):
    with cursor() as cur:
        c = _case(cur, case_id, identity)
        vals = contracts.values(cur, identity.firm_id, c["id"], date.today())
    # ת"ז מפוענחת - הגישה נרשמת, כמו כל צפייה בפרט מזהה מלא
    audit.record(identity, "office.contract_values_viewed", entity_type="case",
                 entity_id=str(c["id"]), case_id=str(c["id"]), request=request)
    labels = dict(contracts.FIELDS)
    return {"values": [{"name": n, "label": labels[n], "value": vals[n]}
                       for n, _ in contracts.FIELDS],
            "missing": [n for n, _ in contracts.FIELDS if vals[n] is None]}


def _contract_out(r):
    return {"id": str(r["id"]), "templateId": str(r["template_id"]),
            "name": r["name"], "kind": r["kind"], "version": r["version"],
            "status": r["status"],
            "sentAt": r["sent_at"].isoformat() if r["sent_at"] else None,
            "signedAt": r["signed_at"].isoformat() if r["signed_at"] else None,
            "signedDocumentId": str(r["signed_document_id"]) if r["signed_document_id"] else None,
            "createdAt": r["created_at"].isoformat()}


@router.get("/api/office/cases/{case_id}/contracts")
def case_contracts(case_id: str, identity=Depends(require_staff)):
    with cursor() as cur:
        c = _case(cur, case_id, identity)
        cur.execute("""select k.*, t.name, t.kind, t.version from case_contracts k
                         join contract_templates t on t.id = k.template_id
                        where k.case_id = %s order by k.created_at desc""", (c["id"],))
        rows = cur.fetchall()
        # התבניות שאפשר להפיק מהן לתיק הזה: מאושרות, ומתאימות לסוג התביעה
        cur.execute("""select id, name, kind, version from contract_templates
                        where firm_id = %s and status = 'approved'
                          and (claim_codes = '{}' or %s = any(claim_codes))
                        order by name, version desc""", (identity.firm_id, c["claim_code"]))
        available = [{"id": str(t["id"]), "name": t["name"], "kind": t["kind"],
                      "version": t["version"]} for t in cur.fetchall()]
    return {"contracts": [_contract_out(r) for r in rows], "available": available}


class NewContract(BaseModel):
    template_id: str


@router.post("/api/office/cases/{case_id}/contracts")
def add_contract(case_id: str, body: NewContract, request: Request,
                 identity=Depends(require_staff)):
    require_csrf(request)
    template_id = _uuid(body.template_id, "התבנית")
    with cursor(commit=True) as cur:
        c = _case(cur, case_id, identity)
        cur.execute("""select id, kind, claim_codes from contract_templates
                        where id = %s and firm_id = %s and status = 'approved'""",
                    (template_id, identity.firm_id))
        t = cur.fetchone()
        if t is None:
            raise HTTPException(status_code=409, detail="אפשר להשתמש רק בתבנית מאושרת.")
        if t["claim_codes"] and c["claim_code"] not in t["claim_codes"]:
            raise HTTPException(status_code=409, detail="התבנית אינה מיועדת לסוג התביעה הזה.")
        cur.execute("""insert into case_contracts (firm_id, case_id, template_id, created_by_user_id)
                       values (%s, %s, %s, %s) returning id""",
                    (identity.firm_id, c["id"], template_id, identity.subject_id))
        kid = cur.fetchone()["id"]
    audit.record(identity, "office.contract_created", entity_type="case",
                 entity_id=str(c["id"]), case_id=str(c["id"]), request=request,
                 metadata={"kind": t["kind"]})
    return {"ok": True, "id": str(kid)}


class ContractStatus(BaseModel):
    status: str = Field(pattern="^(sent|signed|cancelled)$")
    signed_at: str | None = None
    signed_document_id: str | None = None


# מעברים מותרים. חוזה חתום אינו חוזר לטיוטה; ביטול חוזה חתום הוא
# פעולה מכוונת שנרשמת, והחוזה נשאר בהיסטוריה.
TRANSITIONS = {
    "draft": {"sent", "signed", "cancelled"},
    "sent": {"signed", "cancelled"},
    "signed": {"cancelled"},
    "cancelled": set(),
}


@router.post("/api/office/case-contracts/{contract_id}/status")
def set_contract_status(contract_id: str, body: ContractStatus, request: Request,
                        identity=Depends(require_staff)):
    require_csrf(request)
    contract_id = _uuid(contract_id, "החוזה")
    signed_at = None
    if body.status == "signed":
        try:
            signed_at = date.fromisoformat(body.signed_at or "")
        except ValueError:
            raise HTTPException(status_code=400, detail="צריך תאריך חתימה.")
    with cursor(commit=True) as cur:
        cur.execute("select k.id, k.case_id, k.status, t.kind from case_contracts k"
                    " join contract_templates t on t.id = k.template_id"
                    " join cases c on c.id = k.case_id"
                    " where k.id = %s and k.firm_id = %s and " + case_scope(identity),
                    (contract_id, identity.firm_id))
        k = cur.fetchone()
        if k is None:
            raise HTTPException(status_code=404, detail="החוזה לא נמצא.")
        if body.status not in TRANSITIONS[k["status"]]:
            raise HTTPException(status_code=409, detail="אי אפשר לעבור מהמצב הנוכחי למצב הזה.")
        doc_id = None
        if body.signed_document_id:
            doc_id = _uuid(body.signed_document_id, "המסמך")
            cur.execute("select 1 from case_documents where id = %s and case_id = %s",
                        (doc_id, k["case_id"]))
            if cur.fetchone() is None:
                raise HTTPException(status_code=400, detail="המסמך החתום אינו בתיק הזה.")
        cur.execute(
            """update case_contracts set status = %s, updated_at = now(),
                      sent_at = case when %s = 'sent' then now() else sent_at end,
                      signed_at = coalesce(%s, signed_at),
                      signed_document_id = coalesce(%s, signed_document_id)
                where id = %s""",
            (body.status, body.status, signed_at, doc_id, contract_id))
    audit.record(identity, "office.contract_status", entity_type="case",
                 entity_id=str(k["case_id"]), case_id=str(k["case_id"]), request=request,
                 metadata={"kind": k["kind"], "from_status": k["status"],
                           "to_status": body.status})
    return {"ok": True}
