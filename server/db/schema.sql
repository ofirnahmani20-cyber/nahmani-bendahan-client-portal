-- =============================================================
--  schema.sql - אזור הלקוחות Nahmani ben-dahan
--  PostgreSQL 14+
--
--  מיישם את סעיף 2 ב"06 - מודל נתונים ו-API".
--  ההרצה חוזרת על עצמה: אפשר להריץ שוב ושוב על אותו מסד.
--
--  שני עקרונות שקובעים את כל השאר:
--    1. firm_id בכל טבלה מהיום הראשון. להוסיף אותו אחר כך על
--       נתונים חיים זו מיגרציה כואבת - זו ההחלטה החד-כיוונית.
--    2. מה שחייב להיות נכון נאכף כאן ולא רק בקוד. אילוץ שיושב
--       רק בשרת נשבר ברגע שמישהו כותב סקריפט תחזוקה אחד.
-- =============================================================

BEGIN;

-- gen_random_uuid() הוא חלק מהליבה מ-PG13. בגרסה ישנה יותר
-- יש להפעיל את pgcrypto.
CREATE EXTENSION IF NOT EXISTS pgcrypto;


-- -------------------------------------------------------------
--  1. משרד ומשתמשים
-- -------------------------------------------------------------

CREATE TABLE IF NOT EXISTS firms (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text        NOT NULL,
  slug        text        NOT NULL UNIQUE,
  branding    jsonb       NOT NULL DEFAULT '{}'::jsonb,
  timezone    text        NOT NULL DEFAULT 'Asia/Jerusalem',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- צוות המשרד בלבד. לקוחות נמצאים בטבלה נפרדת לחלוטין:
-- טבלה משותפת עם שדה role היא הדרך הקצרה להסלמת הרשאות בגלל באג אחד.
CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id       uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  full_name     text NOT NULL,
  email         text NOT NULL,
  password_hash text NOT NULL,
  totp_secret   text,
  role          text NOT NULL DEFAULT 'staff'
                CHECK (role IN ('staff', 'admin')),
  title         text,
  phone         text,
  status        text NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'disabled')),
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (firm_id, email)
);

-- ללקוחות אין סיסמה. הכניסה היא בקוד חד-פעמי.
--
-- על תעודת הזהות: היא גם מזהה כניסה ולכן חייבת להיות ניתנת
-- לחיפוש, מה שמונע hash עם מלח פר-שורה.
--   national_id_lookup - HMAC עם מפתח שרת. ניתן לאינדוקס,
--                        ולא הפיך בלי המפתח.
--   national_id_enc    - מוצפן, לתצוגה בלבד.
-- אין לשמור תעודת זהות כטקסט גלוי בשום מקום.
CREATE TABLE IF NOT EXISTS clients (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id            uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  full_name          text NOT NULL,
  national_id_lookup bytea NOT NULL,
  national_id_enc    bytea NOT NULL,
  phone              text,
  email              text,
  status             text NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'disabled')),
  privacy_accepted_at timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (firm_id, national_id_lookup)
);


-- -------------------------------------------------------------
--  2. סוגי תביעה ומסלולים
--  המסלול הוא נתון ולא קוד: כל סוג תביעה והשלבים שלו.
--  מחליף את הקבוע CLAIM_STAGES שב-data.js.
-- -------------------------------------------------------------

CREATE TABLE IF NOT EXISTS claim_types (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id   uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  name      text NOT NULL,
  code      text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  position  integer NOT NULL,
  UNIQUE (firm_id, code),
  -- נדרש כמפתח יעד לאילוץ המורכב שמונע ערבוב מסלולים
  UNIQUE (id, firm_id)
);

CREATE TABLE IF NOT EXISTS stage_templates (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id               uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  claim_type_id         uuid NOT NULL REFERENCES claim_types(id) ON DELETE CASCADE,
  position              integer NOT NULL,
  title                 text NOT NULL,
  description           text,
  -- שלב שבו תיק יכול להסתיים באופן לגיטימי. בלי זה "הסתיים
  -- בשלב 6 בלי ערר" נראה כמו תיק תקוע.
  is_terminal           boolean NOT NULL DEFAULT false,
  typical_duration_days integer,
  UNIQUE (claim_type_id, position),
  UNIQUE (id, claim_type_id)
);

CREATE TABLE IF NOT EXISTS required_document_templates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id       uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  claim_type_id uuid NOT NULL REFERENCES claim_types(id) ON DELETE CASCADE,
  name          text NOT NULL,
  guidance      text,
  is_required   boolean NOT NULL DEFAULT true,
  position      integer NOT NULL,
  UNIQUE (claim_type_id, position)
);


-- -------------------------------------------------------------
--  3. תיקים
-- -------------------------------------------------------------

CREATE TABLE IF NOT EXISTS cases (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id          uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  client_id        uuid NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  claim_type_id    uuid NOT NULL,
  case_number      text NOT NULL,
  branch           text,
  opened_at        date NOT NULL,
  closed_at        date,
  status           text NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'closed_accepted',
                                     'closed_rejected', 'frozen')),
  assigned_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  next_hearing_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (firm_id, case_number),
  -- סוג התביעה חייב להיות של אותו משרד
  FOREIGN KEY (claim_type_id, firm_id) REFERENCES claim_types(id, firm_id),
  -- נדרש כמפתח יעד לאילוץ שמוודא שהשלב שייך למסלול של התיק
  UNIQUE (id, claim_type_id)
);

-- מצב התיק הוא יומן אירועים ולא שדה current_stage.
--   השלב הנוכחי  = האירוע בעל occurred_at המאוחר ביותר.
--   "מאז מתי"    = occurred_at של אותו אירוע. אין שדה לתחזק.
--   חזרה אחורה   = פשוט אירוע נוסף. אין מקרה קצה.
-- הרשומות האלה אינן נמחקות; תיקון נעשה באירוע מבטל.
CREATE TABLE IF NOT EXISTS case_stage_events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id            uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id            uuid NOT NULL,
  stage_template_id  uuid NOT NULL,
  -- מוחזק כאן כדי שהמסד יוכל לאכוף ששלב שייך למסלול של התיק
  claim_type_id      uuid NOT NULL,
  occurred_at        timestamptz NOT NULL DEFAULT now(),
  note               text,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (case_id, claim_type_id)           REFERENCES cases(id, claim_type_id),
  FOREIGN KEY (stage_template_id, claim_type_id) REFERENCES stage_templates(id, claim_type_id)
);

CREATE INDEX IF NOT EXISTS idx_stage_events_case
  ON case_stage_events (case_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS case_next_steps (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id     uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id     uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  title       text NOT NULL,
  description text,
  -- טקסט חופשי במכוון ("צפוי בנובמבר 2026") ולא תאריך.
  -- תאריך מדויק נקרא אצל הלקוח כהתחייבות.
  eta_text    text,
  position    integer NOT NULL,
  UNIQUE (case_id, position)
);

-- החלטת הוועדה. אינה באפיון המקורי - נוספה כשהפיצ'ר נבנה.
-- שמורה בטבלה נפרדת ולא בשדה על cases, כי ייתכן יותר מהחלטה
-- אחת בתיק אחד (ועדה, ואז ועדת עררים).
CREATE TABLE IF NOT EXISTS case_decisions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id            uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id            uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  decided_at         date NOT NULL,
  outcome            text NOT NULL
                     CHECK (outcome IN ('below-threshold', 'grant',
                                        'pension', 'rejected')),
  percent            integer CHECK (percent BETWEEN 0 AND 100),
  is_permanent       boolean NOT NULL DEFAULT false,
  -- מוזן ידנית על ידי המשרד ולא מחושב. מועדי ערר תלויים
  -- בנסיבות ואסור לגזור אותם אוטומטית.
  appeal_deadline    date,
  office_note        text,
  recorded_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);


-- -------------------------------------------------------------
--  4. מסמכים
--  הדרישה למסמך נפרדת מהקובץ: לקוח שדחו לו מסמך מעלה קובץ חדש,
--  ושניהם נשמרים.
-- -------------------------------------------------------------

CREATE TABLE IF NOT EXISTS case_documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id            uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id            uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  name               text NOT NULL,
  guidance           text,
  is_required        boolean NOT NULL DEFAULT true,
  -- cancelled: המשרד סגר את הדרישה. השורה נשארת, ולכן ההיסטוריה
  -- ומי שכבר הועלה תחתיה נשמרים. מחיקה הייתה מוחקת גם אותם.
  status             text NOT NULL DEFAULT 'missing'
                     CHECK (status IN ('missing', 'pending_review',
                                       'approved', 'rejected', 'cancelled')),
  reject_reason      text,
  reviewed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at        timestamptz,
  position           integer NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (case_id, position),
  -- דחייה מחייבת סיבה. הלקוח חייב לדעת למה המסמך לא התקבל,
  -- ולכן זה אילוץ במסד ולא בדיקה בקוד שאפשר לעקוף.
  CONSTRAINT reject_needs_reason
    CHECK (status <> 'rejected' OR (reject_reason IS NOT NULL
                                    AND length(btrim(reject_reason)) >= 5))
);

CREATE TABLE IF NOT EXISTS document_files (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id             uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  document_id         uuid NOT NULL REFERENCES case_documents(id) ON DELETE CASCADE,
  -- מפוצל לפי משרד, בלי שם הקובץ המקורי בנתיב:
  -- firms/{firm_id}/cases/{case_id}/{uuid}
  storage_key         text NOT NULL UNIQUE,
  original_filename   text,
  -- מזוהה בשרת לפי תוכן הקובץ. הסיומת וכותרת Content-Type
  -- הן קלט מהמשתמש ואינן ראיה.
  mime_type           text,
  size_bytes          bigint CHECK (size_bytes >= 0),
  checksum            text,
  scan_status         text NOT NULL DEFAULT 'pending'
                      CHECK (scan_status IN ('pending', 'clean',
                                             'infected', 'failed')),
  is_current          boolean NOT NULL DEFAULT true,
  uploaded_at         timestamptz NOT NULL DEFAULT now(),
  uploaded_by_client_id uuid REFERENCES clients(id) ON DELETE SET NULL
);

-- קובץ נגיש להורדה רק כאשר scan_status = 'clean'.
CREATE INDEX IF NOT EXISTS idx_files_document_current
  ON document_files (document_id) WHERE is_current;

-- תגובת הלקוח על מסמך חסר ("אין לי את המסמך" וכדומה).
CREATE TABLE IF NOT EXISTS document_replies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id     uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  document_id uuid NOT NULL REFERENCES case_documents(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  text        text,
  is_read     boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);


-- -------------------------------------------------------------
--  5. הודעות והתראות
-- -------------------------------------------------------------

CREATE TABLE IF NOT EXISTS messages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id          uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id          uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  title            text NOT NULL,
  body             text NOT NULL,
  is_important     boolean NOT NULL DEFAULT false,
  sent_by_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  sent_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_preferences (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id    uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  client_id  uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  is_enabled boolean NOT NULL DEFAULT true,
  UNIQUE (client_id, event_type)
);

-- יומן שליחה בלבד. הטבלה הזו אינה שומרת את גוף ההודעה ואף
-- לא פרט כלשהו מהתיק - רק את סוג האירוע.
CREATE TABLE IF NOT EXISTS notifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id             uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  client_id           uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  case_id             uuid REFERENCES cases(id) ON DELETE SET NULL,
  event_type          text NOT NULL,
  channel             text NOT NULL CHECK (channel IN ('sms', 'email')),
  status              text NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued', 'sent', 'delivered', 'failed')),
  provider_message_id text,
  error               text,
  sent_at             timestamptz,
  delivered_at        timestamptz
);


-- -------------------------------------------------------------
--  6. אימות וביקורת
-- -------------------------------------------------------------

CREATE TABLE IF NOT EXISTS otp_challenges (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  code_hash    text NOT NULL,
  expires_at   timestamptz NOT NULL,
  attempts     integer NOT NULL DEFAULT 0,
  consumed_at  timestamptz,
  requested_ip inet,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_otp_client_live
  ON otp_challenges (client_id, expires_at DESC) WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id      uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  subject_type text NOT NULL CHECK (subject_type IN ('client', 'user')),
  subject_id   uuid NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  ip           inet,
  user_agent   text,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- יומן ביקורת. חובה לרשום גם צפייה ולא רק שינוי - נדרש
-- לחובת החיסיון המקצועית.
-- אין UPDATE ואין DELETE על הטבלה הזו.
-- ⚠️ נכון ל-13.09 זו עדיין הסכמה שלא לגעת ולא אילוץ: הקוד כותב
--    בלבד (server/audit.py), אך אין REVOKE ברמת המסד. grants.sql
--    טרם נכתב - ראה "מצב הפרויקט" ב-README.
CREATE TABLE IF NOT EXISTS audit_log (
  id          bigserial PRIMARY KEY,
  firm_id     uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  actor_type  text NOT NULL CHECK (actor_type IN ('client', 'user', 'system')),
  actor_id    uuid,
  action      text NOT NULL,
  entity_type text,
  entity_id   uuid,
  case_id     uuid,
  ip          inet,
  user_agent  text,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_case ON audit_log (case_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_log (actor_type, actor_id, created_at DESC);


-- -------------------------------------------------------------
--  7. תצוגת עזר: השלב הנוכחי של כל תיק
--  מרכזת את "האירוע האחרון" במקום אחד, כדי ששאילתות לא יחזרו
--  על אותה לוגיקה ויסטו זו מזו.
-- -------------------------------------------------------------

CREATE OR REPLACE VIEW case_current_stage AS
SELECT DISTINCT ON (e.case_id)
       e.case_id,
       e.firm_id,
       e.stage_template_id,
       s.position    AS stage_position,
       s.title       AS stage_title,
       s.description AS stage_description,
       s.is_terminal,
       e.occurred_at AS in_stage_since
FROM   case_stage_events e
JOIN   stage_templates  s ON s.id = e.stage_template_id
ORDER  BY e.case_id, e.occurred_at DESC, e.created_at DESC;


-- -------------------------------------------------------------
--  8. משימות ומועדי גג
--  המשרד עובד לפי זמן, והטבלה הזו היא המקום היחיד שיודע מתי.
--  שתי הערות לפני הקוד:
--
--  א. מועד גג משפטי אינו נגזר כאן ולא בשום מקום אחר. הוא מוזן
--     על ידי איש צוות, עם מקור ועם אישור מפורש, ואילוץ
--     legal_deadline_needs_human למטה אוכף זאת גם על insert
--     ישיר במסד. המערכת מנהלת התראות על מועד - היא אינה
--     ממציאה אותו.
--
--  ב. מועד היעד אינו מוצג ללקוח. ראה ההערה על
--     case_next_steps.eta_text: תאריך מדויק שמוצג ללקוח נקרא
--     כהתחייבות, ולכן המועדים כאן משרתים את המשרד בלבד.
-- -------------------------------------------------------------

-- הטבלאות למטה תולות מפתח זר מורכב ב-cases(id, firm_id), כדי
-- שהמסד עצמו ימנע זיווג של משימה לתיק של משרד אחר. האילוץ
-- המתאים לא היה קיים על cases, וכאן הוא נוסף.
-- הקובץ כולו הוא CREATE ... IF NOT EXISTS ולכן אידמפוטנטי;
-- ALTER אינו כזה, ולכן הוא עטוף בבדיקת קטלוג.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'cases_id_firm_key') THEN
    ALTER TABLE cases ADD CONSTRAINT cases_id_firm_key UNIQUE (id, firm_id);
  END IF;
END $$;

-- קטלוג סוגי המשימות, בדפוס required_document_templates: רשימה
-- סגורה במסד ולא קבוע בקוד, כדי שהמשרד יוכל להרחיב בלי פריסה.
CREATE TABLE IF NOT EXISTS task_types (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id    uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  name       text NOT NULL,
  code       text NOT NULL,
  position   integer NOT NULL,
  is_active  boolean NOT NULL DEFAULT true,
  UNIQUE (firm_id, code),
  -- נדרש כמפתח יעד לאילוץ שמוודא שהסוג שייך לאותו משרד
  UNIQUE (id, firm_id)
);

CREATE TABLE IF NOT EXISTS case_tasks (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id              uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id              uuid NOT NULL,
  task_type_id         uuid NOT NULL,
  title                text NOT NULL,
  description          text,
  assignee_user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  -- timestamptz ולא date, בשונה מ-appeal_deadline: למשימה יש
  -- שעת יעד ("ועדה ב-10:30"), והשעה היא חלק מהמועד.
  due_at               timestamptz NOT NULL,
  -- cancelled: המשימה בוטלה. השורה נשארת, כמו ב-case_documents.
  -- אין DELETE על משימות באף נתיב קוד.
  status               text NOT NULL DEFAULT 'open'
                       CHECK (status IN ('open', 'in_progress',
                                         'waiting_client', 'done',
                                         'cancelled')),
  priority             text NOT NULL DEFAULT 'normal'
                       CHECK (priority IN ('critical', 'high',
                                           'normal', 'low')),
  is_legal_deadline    boolean NOT NULL DEFAULT false,
  deadline_source      text,
  confirmed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  confirmed_at         timestamptz,
  completed_at         timestamptz,
  completed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  -- הזוג הגנרי היחיד בסכמה. בכל מקום אחר זמן השינוי נושא שם
  -- דומיין (reviewed_at, decided_at), אבל משימה נערכת בכמה
  -- אופנים שונים והדרישה היא לדעת מי עדכן לאחרונה.
  updated_by_user_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at           timestamptz,
  -- מועד משפטי מחייב אישור אנושי, מקור מתועד, ושם המאשר.
  -- זהו הגב של הכלל: גם insert שמדלג על ה-API אינו יכול
  -- ליצור מועד משפטי שאיש לא אישר.
  CONSTRAINT legal_deadline_needs_human
    CHECK (NOT is_legal_deadline
           OR (deadline_source IS NOT NULL
               AND length(btrim(deadline_source)) >= 5
               AND confirmed_by_user_id IS NOT NULL
               AND confirmed_at IS NOT NULL)),
  -- "הושלמה" מחייב חתימה. בלעדיה אי אפשר לדעת מי סגר מועד גג.
  CONSTRAINT done_needs_completion
    CHECK (status <> 'done'
           OR (completed_at IS NOT NULL
               AND completed_by_user_id IS NOT NULL)),
  FOREIGN KEY (case_id, firm_id)
    REFERENCES cases(id, firm_id) ON DELETE CASCADE,
  FOREIGN KEY (task_type_id, firm_id)
    REFERENCES task_types(id, firm_id)
);

CREATE INDEX IF NOT EXISTS idx_tasks_case
  ON case_tasks (case_id, due_at);
-- המסך הראשי שואל תמיד "מה פתוח במשרד", ולכן האינדקס חלקי.
CREATE INDEX IF NOT EXISTS idx_tasks_open
  ON case_tasks (firm_id, due_at) WHERE completed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_assignee
  ON case_tasks (assignee_user_id, due_at) WHERE completed_at IS NULL;


-- -------------------------------------------------------------
--  תצוגת עזר: דחיפות המשימה
--  מדרגות המועד והמיון מוגדרים פה פעם אחת, כדי ששתי נקודות
--  קצה לא יחשבו "קריטי" בשתי דרכים שונות ויסטו זו מזו.
--  המדרגות: עבר · 3-1 ימים · 7-4 · 14-8 · מעבר לכך.
-- -------------------------------------------------------------

CREATE OR REPLACE VIEW case_task_urgency AS
SELECT t.id                            AS task_id,
       t.firm_id,
       t.case_id,
       t.due_at,
       t.status,
       t.priority,
       t.is_legal_deadline,
       -- ימים שלמים עד המועד. שלילי = המועד חלף.
       (t.due_at::date - current_date)  AS days_left,
       t.status IN ('done', 'cancelled')                      AS is_closed,
       t.status NOT IN ('done', 'cancelled') AND t.due_at < now()
                                                              AS is_overdue,
       CASE
         WHEN t.status IN ('done', 'cancelled')    THEN 'closed'
         WHEN t.due_at < now()                     THEN 'overdue'
         WHEN t.due_at::date - current_date <= 3   THEN 'critical'
         WHEN t.due_at::date - current_date <= 7   THEN 'warning'
         WHEN t.due_at::date - current_date <= 14  THEN 'normal'
         ELSE 'later'
       END                             AS bucket,
       -- המיון שאושר: באיחור תחילה, אחריו העדיפות שהצוות קבע,
       -- ובתוך אותה עדיפות המועד הקרוב ראשון.
       CASE WHEN t.status NOT IN ('done', 'cancelled')
                 AND t.due_at < now() THEN 0 ELSE 1 END       AS overdue_rank,
       CASE t.priority WHEN 'critical' THEN 0
                       WHEN 'high'     THEN 1
                       WHEN 'normal'   THEN 2
                       ELSE 3 END                             AS priority_rank
FROM   case_tasks t;


-- -------------------------------------------------------------
--  9. דרישות מהלקוח, משלוח ותקשורת
--  ארבע הערות לפני הקוד:
--
--  א. דרישה ≠ משלוח. "מה הלקוח צריך לעשות" הוא דבר אחד, ו"ניסיון
--     לשלוח לו הודעה בערוץ מסוים" הוא דבר אחר. אותה דרישה יכולה
--     להישלח כמה פעמים ובכמה ערוצים בלי ליצור דרישות כפולות.
--
--  ב. דרישת מסמך אינה טבלה מקבילה. כשסוג הדרישה הוא מסמך היא
--     מצביעה על שורת case_documents הקיימת, וכך הקובץ שהועלה
--     הוא אותו קובץ שבקלסר. אין עותק שני.
--
--  ג. גוף ההודעה אינו נשמר ב-message_deliveries - רק template_key.
--     זהו אותו כלל שכבר כתוב על notifications בסעיף 5.
--
--  ד. אין כאן scheduler. הכללים נשמרים והשליחה ידנית, עד
--     שייבחר ספק ותיבנה הרצה מתוזמנת.
-- -------------------------------------------------------------

CREATE TABLE IF NOT EXISTS case_requirements (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id            uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id            uuid NOT NULL,
  kind               text NOT NULL
                     CHECK (kind IN ('document', 'info', 'signature',
                                     'form', 'contact', 'action', 'other')),
  title              text NOT NULL,
  guidance           text,
  due_at             timestamptz,
  priority           text NOT NULL DEFAULT 'normal'
                     CHECK (priority IN ('critical', 'high', 'normal', 'low')),
  -- cancelled ולא מחיקה, כמו בכל שאר המערכת.
  status             text NOT NULL DEFAULT 'open'
                     CHECK (status IN ('open', 'sent', 'completed',
                                       'cancelled')),
  -- כשהסוג מסמך, זו הדרישה הקיימת ב-case_documents ולא חדשה.
  document_id        uuid REFERENCES case_documents(id) ON DELETE SET NULL,
  completed_at       timestamptz,
  completed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at         timestamptz,
  -- דרישת מסמך בלי מסמך היא דרישה שאי אפשר למלא.
  CONSTRAINT requirement_needs_document
    CHECK (kind <> 'document' OR document_id IS NOT NULL),
  CONSTRAINT requirement_done_needs_signature
    CHECK (status <> 'completed'
           OR (completed_at IS NOT NULL AND completed_by_user_id IS NOT NULL)),
  FOREIGN KEY (case_id, firm_id)
    REFERENCES cases(id, firm_id) ON DELETE CASCADE,
  UNIQUE (id, firm_id)
);

CREATE INDEX IF NOT EXISTS idx_requirements_case
  ON case_requirements (case_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requirements_open
  ON case_requirements (firm_id, due_at)
  WHERE status IN ('open', 'sent');


CREATE TABLE IF NOT EXISTS reminder_rules (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id          uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  requirement_id   uuid NOT NULL,
  every_days       integer NOT NULL CHECK (every_days BETWEEN 1 AND 90),
  start_at         timestamptz NOT NULL DEFAULT now(),
  end_at           timestamptz,
  channel          text NOT NULL
                   CHECK (channel IN ('sms', 'whatsapp', 'email', 'portal')),
  -- חלון שעות וימים מותרים לשליחה. ימי אי-שליחה (חגים) ייכנסו
  -- בעתיד כשורות בטבלת חריגים ולא כשינוי מבני כאן.
  hours_from       smallint NOT NULL DEFAULT 9
                   CHECK (hours_from BETWEEN 0 AND 23),
  hours_to         smallint NOT NULL DEFAULT 20
                   CHECK (hours_to BETWEEN 0 AND 23),
  weekdays         text NOT NULL DEFAULT '0,1,2,3,4',
  is_paused        boolean NOT NULL DEFAULT false,
  -- הדרישה הושלמה או בוטלה: התזכורות נעצרות. זו אינה בחירה.
  stop_on_complete boolean NOT NULL DEFAULT true,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reminder_window_is_ordered CHECK (hours_from < hours_to),
  FOREIGN KEY (requirement_id, firm_id)
    REFERENCES case_requirements(id, firm_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_reminders_live
  ON reminder_rules (requirement_id) WHERE NOT is_paused;


CREATE TABLE IF NOT EXISTS message_deliveries (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id             uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  requirement_id      uuid,
  -- פולימורפי כמו sessions: notifications מוגבלת ל-client_id
  -- NOT NULL ולכן אינה יכולה לרשום משלוח לאיש צוות.
  subject_type        text NOT NULL CHECK (subject_type IN ('client', 'user')),
  subject_id          uuid NOT NULL,
  channel             text NOT NULL
                      CHECK (channel IN ('sms', 'whatsapp', 'email', 'portal')),
  -- לאן זה באמת נשלח. בלי זה אי אפשר לשחזר משלוח אחרי שהטלפון
  -- של הלקוח השתנה.
  to_address          text,
  -- מפתח תבנית בלבד. גוף ההודעה אינו נשמר כאן, לעולם.
  template_key        text NOT NULL,
  status              text NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued', 'sent', 'delivered',
                                        'failed', 'skipped')),
  provider_message_id text,
  error               text,
  attempts            integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  scheduled_for       timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz,
  delivered_at        timestamptz,
  created_by_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (requirement_id, firm_id)
    REFERENCES case_requirements(id, firm_id) ON DELETE CASCADE,
  -- מניעת הודעה כפולה: אותה דרישה, אותו ערוץ, אותו מועד מתוכנן -
  -- שורה אחת. זה מה שיאפשר ל-worker עתידי לרוץ שוב בבטחה.
  UNIQUE (requirement_id, channel, scheduled_for)
);

CREATE INDEX IF NOT EXISTS idx_deliveries_requirement
  ON message_deliveries (requirement_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deliveries_pending
  ON message_deliveries (scheduled_for) WHERE status = 'queued';


-- שיחה אגנוסטית לערוץ. תגובה שקשורה לדרישה נושאת requirement_id
-- או document_id; פנייה כללית נושאת case_id בלבד. זו ההפרדה
-- שנדרשה, והיא נאכפת במודל ולא במוסכמה.
CREATE TABLE IF NOT EXISTS case_conversation (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id        uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id        uuid NOT NULL,
  direction      text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  channel        text NOT NULL DEFAULT 'portal'
                 CHECK (channel IN ('sms', 'whatsapp', 'email', 'portal')),
  body           text NOT NULL,
  requirement_id uuid,
  document_id    uuid REFERENCES case_documents(id) ON DELETE SET NULL,
  sent_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  read_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- הודעה יוצאת נשלחת בידי איש צוות; נכנסת מגיעה מהלקוח.
  CONSTRAINT outbound_has_a_sender
    CHECK (direction <> 'outbound' OR sent_by_user_id IS NOT NULL),
  FOREIGN KEY (case_id, firm_id)
    REFERENCES cases(id, firm_id) ON DELETE CASCADE,
  FOREIGN KEY (requirement_id, firm_id)
    REFERENCES case_requirements(id, firm_id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_conversation_case
  ON case_conversation (case_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversation_unread
  ON case_conversation (case_id) WHERE direction = 'inbound' AND read_at IS NULL;


-- קשר דו-כיווני בין דרישת מסמך לשורת המסמך, כדי שאפשר יהיה
-- להגיע משם לכאן בלי לסרוק. האילוץ נוסף ב-ALTER מוגן כי
-- case_documents כבר קיימת.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name = 'case_documents'
                    AND column_name = 'requirement_id') THEN
    ALTER TABLE case_documents ADD COLUMN requirement_id uuid;
  END IF;
END $$;


-- -------------------------------------------------------------
--  10. Document Intelligence (Layer 2) - תשתית העיבוד
--
--  שלושה כללים, וכולם נאכפים כאן ולא רק בקוד:
--    א. אין עיבוד לקובץ שלא נסרק נקי. טריגר מסרב להכניס לתור
--       או להריץ עבודה כזו, וקובץ שהפסיק להיות clean מאבד את
--       כל מה שנגזר ממנו.
--    ב. אין תוכן רפואי גלוי במסד. טקסט עמוד וערך עובדה הם
--       צופן (crypto.py), ו-CHECK מסרב לכל ערך שאינו מתחיל
--       בכותרת ההצפנה.
--    ג. המכונה מציעה, אדם מאשר. עובדה מאושרת חייבת מאשר.
--  הכול נמחק יחד עם הקובץ (CASCADE) - השמירה כמו מסמך המקור.
-- -------------------------------------------------------------

-- הרשאה מפורשת לצפייה בתוכן רפואי מחולץ. ברירת מחדל: לא.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name = 'users' AND column_name = 'can_view_medical') THEN
    ALTER TABLE users ADD COLUMN can_view_medical boolean NOT NULL DEFAULT false;
  END IF;
END $$;

-- יעד למפתחות זרים מורכבים (קובץ + משרד), כמו cases_id_firm_key.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'document_files_id_firm_key') THEN
    ALTER TABLE document_files ADD CONSTRAINT document_files_id_firm_key UNIQUE (id, firm_id);
  END IF;
END $$;

-- תור העבודה. שורה אחת לכל קובץ; ה-worker לוקח עבודה ב-
-- FOR UPDATE SKIP LOCKED, ולכן כמה workers אינם מתנגשים.
CREATE TABLE IF NOT EXISTS document_processing (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id          uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  file_id          uuid NOT NULL UNIQUE,
  status           text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'running', 'done', 'rejected', 'failed')),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts     integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  locked_by        text,
  locked_at        timestamptz,
  -- קוד בלבד. הודעת שגיאה של parser עלולה לצטט תוכן מהקובץ.
  error_code       text CHECK (error_code ~ '^[a-z_]{1,40}$'),
  page_count       integer CHECK (page_count >= 0),
  text_layer_pages integer CHECK (text_layer_pages >= 0),
  ocr_needed_pages integer CHECK (ocr_needed_pages >= 0),
  engine           jsonb NOT NULL DEFAULT '{}'::jsonb,
  duration_ms      integer CHECK (duration_ms >= 0),
  queued_at        timestamptz NOT NULL DEFAULT now(),
  started_at       timestamptz,
  finished_at      timestamptz,
  FOREIGN KEY (file_id, firm_id)
    REFERENCES document_files(id, firm_id) ON DELETE CASCADE,
  CONSTRAINT running_is_locked
    CHECK (status <> 'running' OR (locked_by IS NOT NULL AND locked_at IS NOT NULL)),
  CONSTRAINT terminal_is_finished
    CHECK (status NOT IN ('done', 'rejected', 'failed') OR finished_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_processing_ready
  ON document_processing (next_attempt_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS idx_processing_running
  ON document_processing (locked_at) WHERE status = 'running';

-- טקסט לכל עמוד. אין עמודת טקסט גלוי - רק צופן.
CREATE TABLE IF NOT EXISTS document_pages (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id        uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  file_id        uuid NOT NULL,
  page_no        integer NOT NULL CHECK (page_no >= 1),
  source         text NOT NULL CHECK (source IN ('layer', 'ocr')),
  ocr_confidence numeric(5, 2) CHECK (ocr_confidence BETWEEN 0 AND 100),
  char_count     integer NOT NULL CHECK (char_count >= 0),
  text_enc       bytea NOT NULL
                 CHECK (substring(text_enc FROM 1 FOR 6) = '\x4e42454e4331'::bytea),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id, page_no),
  FOREIGN KEY (file_id, firm_id)
    REFERENCES document_files(id, firm_id) ON DELETE CASCADE
);

-- שלב 3: איזה מנוע הפיק את העמוד, והפריסה שלו - לכל שורה היסט
-- בטקסט, תיבה בעמוד וביטחון. הקישור מכל קטע טקסט למקום שממנו
-- נקרא. מוצפן גם הוא: יחד עם הטקסט הוא משחזר את המסמך.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name = 'document_pages' AND column_name = 'model') THEN
    ALTER TABLE document_pages
      ADD COLUMN model text NOT NULL DEFAULT 'layer'
        CHECK (model IN ('layer', 'fast', 'best', 'fast+best')),
      ADD COLUMN layout_enc bytea
        CHECK (layout_enc IS NULL
               OR substring(layout_enc FROM 1 FOR 6) = '\x4e42454e4331'::bytea);
  END IF;
END $$;

-- סיווג מוצע. code הוא מזהה מרשימה סגורה, לא טקסט חופשי.
CREATE TABLE IF NOT EXISTS document_classifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id             uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  file_id             uuid NOT NULL UNIQUE,
  suggested_type      text NOT NULL CHECK (suggested_type ~ '^[a-z0-9_]{1,40}$'),
  score               integer NOT NULL CHECK (score >= 0),
  margin              integer NOT NULL CHECK (margin >= 0),
  matches_requirement boolean,
  status              text NOT NULL DEFAULT 'suggested'
                      CHECK (status IN ('suggested', 'confirmed', 'rejected')),
  reviewed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at         timestamptz,
  engine              text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (file_id, firm_id)
    REFERENCES document_files(id, firm_id) ON DELETE CASCADE,
  CONSTRAINT classification_review_has_reviewer
    CHECK (status = 'suggested' OR (reviewed_by_user_id IS NOT NULL AND reviewed_at IS NOT NULL))
);

-- עובדות מחולצות, כל אחת עם עוגן. kind ו-category הם מרשימה
-- סגורה וגלויים לסינון; הערך עצמו (אבחנה, שם רופא, אחוז) מוצפן.
CREATE TABLE IF NOT EXISTS document_facts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id             uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  file_id             uuid NOT NULL,
  page_no             integer NOT NULL CHECK (page_no >= 1),
  kind                text NOT NULL
                      CHECK (kind IN ('date', 'icd10', 'percent', 'physician',
                                      'institution', 'test_type')),
  category            text CHECK (category ~ '^[A-Za-z0-9_.-]{1,20}$'),
  value_date          date,
  value_enc           bytea NOT NULL
                      CHECK (substring(value_enc FROM 1 FOR 6) = '\x4e42454e4331'::bytea),
  offset_start        integer NOT NULL CHECK (offset_start >= 0),
  offset_end          integer NOT NULL,
  source              text NOT NULL CHECK (source IN ('layer', 'ocr')),
  confidence          numeric(4, 3) CHECK (confidence BETWEEN 0 AND 1),
  status              text NOT NULL DEFAULT 'suggested'
                      CHECK (status IN ('suggested', 'confirmed', 'rejected')),
  reviewed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at         timestamptz,
  engine              text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (file_id, firm_id)
    REFERENCES document_files(id, firm_id) ON DELETE CASCADE,
  CONSTRAINT fact_anchor_is_a_range CHECK (offset_end > offset_start),
  -- ממצא 1 של ה-spike: OCR קורא 25% כ-75%. עובדה לא מאושרת
  -- בלי שאדם מזוהה עבר עליה.
  CONSTRAINT fact_review_has_reviewer
    CHECK (status = 'suggested' OR (reviewed_by_user_id IS NOT NULL AND reviewed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_facts_file ON document_facts (file_id);
CREATE INDEX IF NOT EXISTS idx_facts_confirmed
  ON document_facts (firm_id, kind, category) WHERE status = 'confirmed';

-- א. אין תור ואין ריצה לקובץ שאינו clean.
CREATE OR REPLACE FUNCTION processing_requires_clean_file() RETURNS trigger AS $$
BEGIN
  IF NEW.status IN ('queued', 'running') AND NOT EXISTS (
       SELECT 1 FROM document_files f
        WHERE f.id = NEW.file_id AND f.firm_id = NEW.firm_id
          AND f.scan_status = 'clean') THEN
    RAISE EXCEPTION 'document_processing: file % is not clean', NEW.file_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_processing_requires_clean ON document_processing;
CREATE TRIGGER trg_processing_requires_clean
  BEFORE INSERT OR UPDATE OF status ON document_processing
  FOR EACH ROW EXECUTE FUNCTION processing_requires_clean_file();

-- קובץ שהפסיק להיות clean (סריקה חוזרת מצאה משהו): כל מה שנגזר
-- ממנו נמחק, והעבודה נסגרת כנדחית.
CREATE OR REPLACE FUNCTION purge_derived_when_not_clean() RETURNS trigger AS $$
BEGIN
  IF OLD.scan_status = 'clean' AND NEW.scan_status <> 'clean' THEN
    DELETE FROM document_pages           WHERE file_id = NEW.id;
    DELETE FROM document_facts           WHERE file_id = NEW.id;
    DELETE FROM document_classifications WHERE file_id = NEW.id;
    UPDATE document_processing
       SET status = 'rejected', error_code = 'not_clean',
           locked_by = NULL, locked_at = NULL, finished_at = now()
     WHERE file_id = NEW.id AND status NOT IN ('rejected', 'failed');
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_purge_derived_when_not_clean ON document_files;
CREATE TRIGGER trg_purge_derived_when_not_clean
  AFTER UPDATE OF scan_status ON document_files
  FOR EACH ROW EXECUTE FUNCTION purge_derived_when_not_clean();


-- -------------------------------------------------------------
--  11. סיווג מסמכים (Layer 2, שלב 4)
--
--  סוג המסמך (מה הוא) נפרד מההתאמה לדרישה (האם הוא מה שביקשנו).
--  שניהם הצעה עד שאדם מאשר, ואף אחד מהם אינו נוגע ב-case_documents.status.
-- -------------------------------------------------------------

-- הרשימה עצמה מגיעה מ-server/doc_taxonomy.py (sync ב-apply.py). כאן
-- היא כדי שהמסד יוכל לאכוף שסוג מאושר הוא סוג קיים, ועבור ממשק
-- מנהל עתידי. סוג שהוסר מסומן active=false ואינו נמחק.
CREATE TABLE IF NOT EXISTS document_kinds (
  code     text PRIMARY KEY CHECK (code ~ '^[a-z_]+(\.[a-z0-9_]+)?$'),
  category text NOT NULL,
  parent   text REFERENCES document_kinds(code),
  label    text NOT NULL,
  active   boolean NOT NULL DEFAULT true
);

-- אילו סוגים מתקבלים בכל דרישה. ריק = הדרישה לא מופתה, וההתאמה
-- מוצגת "לא נבדקה" ולא "לא תואם".
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name = 'required_document_templates'
                    AND column_name = 'accepted_kinds') THEN
    ALTER TABLE required_document_templates
      ADD COLUMN accepted_kinds text[] NOT NULL DEFAULT '{}';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name = 'case_documents' AND column_name = 'accepted_kinds') THEN
    ALTER TABLE case_documents ADD COLUMN accepted_kinds text[] NOT NULL DEFAULT '{}';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION accepted_kinds_exist() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT k FROM unnest(NEW.accepted_kinds) AS k
             EXCEPT SELECT code FROM document_kinds) THEN
    RAISE EXCEPTION 'accepted_kinds: unknown document kind'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_template_kinds ON required_document_templates;
CREATE TRIGGER trg_template_kinds BEFORE INSERT OR UPDATE OF accepted_kinds
  ON required_document_templates FOR EACH ROW EXECUTE FUNCTION accepted_kinds_exist();
DROP TRIGGER IF EXISTS trg_document_kinds ON case_documents;
CREATE TRIGGER trg_document_kinds BEFORE INSERT OR UPDATE OF accepted_kinds
  ON case_documents FOR EACH ROW EXECUTE FUNCTION accepted_kinds_exist();

-- document_classifications מסעיף 10 מורחבת. עד שלב 4 הטבלה ריקה,
-- ולכן השינויים בטוחים; הם עטופים בבדיקת קטלוג כדי לרוץ שוב.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name = 'document_classifications'
                    AND column_name = 'decision') THEN
    ALTER TABLE document_classifications
      DROP CONSTRAINT IF EXISTS document_classifications_suggested_type_check,
      ALTER COLUMN suggested_type DROP NOT NULL,
      ADD CONSTRAINT classification_suggested_kind
        FOREIGN KEY (suggested_type) REFERENCES document_kinds(code),
      DROP COLUMN IF EXISTS matches_requirement,
      ADD COLUMN decision text NOT NULL DEFAULT 'unknown'
        CHECK (decision IN ('clear', 'ambiguous', 'unknown', 'unreadable', 'mixed')),
      ADD COLUMN candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN page_kinds jsonb NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN rules_version text NOT NULL DEFAULT '',
      ADD COLUMN requirement_match text NOT NULL DEFAULT 'unmapped'
        CHECK (requirement_match IN ('match', 'mismatch', 'undetermined', 'unmapped')),
      ADD COLUMN confirmed_type text REFERENCES document_kinds(code),
      -- סיווג מחדש שהגיע לתוצאה אחרת ממה שאדם כבר אישר
      ADD COLUMN differs_from_confirmed boolean NOT NULL DEFAULT false,
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      -- אין בחירה שרירותית: סוג מוצע קיים רק כשההחלטה "ברור"
      ADD CONSTRAINT classification_kind_only_when_clear
        CHECK ((decision = 'clear') = (suggested_type IS NOT NULL)),
      ADD CONSTRAINT classification_confirmed_has_type
        CHECK (status <> 'confirmed' OR confirmed_type IS NOT NULL);
  END IF;
END $$;

-- -------------------------------------------------------------
--  אימות דו-שלבי לצוות (TOTP) - docs/10, 23.10
--
--  totp_secret הייתה עמודה מתה מאז הסכמה הראשונה. עכשיו היא
--  מחזיקה את הסוד מוצפן (Fernet, PORTAL_ID_ENC_KEY): מי שקורא את
--  המסד אינו יכול לייצר קודים.
--
--  totp_pending - סוד שהופק ועוד לא אומת בקוד. רק אימות מוצלח
--  מעביר אותו ל-totp_secret, כך שהרשמה שננטשה באמצע אינה נועלת
--  את המשתמש מחוץ לחשבון.
--
--  totp_last_step - צעד הזמן האחרון שהתקבל. קוד שכבר שימש אינו
--  מתקבל שוב, גם בתוך 30 השניות שלו.
-- -------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending    text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step  bigint;

-- כרטיס בין הסיסמה לקוד. הסיסמה אומתה, ה-session עוד לא נפתח.
-- נשמר hash בלבד, כמו ב-sessions.
CREATE TABLE IF NOT EXISTS mfa_tickets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id     uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ticket_hash text NOT NULL UNIQUE,
  purpose     text NOT NULL CHECK (purpose IN ('verify', 'enroll')),
  attempts    integer NOT NULL DEFAULT 0,
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- קודי גיבוי חד-פעמיים, לטלפון שאבד. hash בלבד; הקוד עצמו מוצג
-- פעם אחת ברגע ההרשמה.
CREATE TABLE IF NOT EXISTS mfa_backup_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mfa_backup_codes_user ON mfa_backup_codes (user_id) WHERE used_at IS NULL;

-- -------------------------------------------------------------
--  שירות ההתראות (server/notifier.py) - docs/10, 23.10
--
--  message_deliveries משמשת לכל משלוח, ולא רק לתזכורת על דרישה.
--  case_id    - לאיזה תיק המשלוח שייך (עדכון, ועדה).
--  dedupe_key - מפתח שמונע משלוח כפול של אותו אירוע, גם כשהשירות
--               רץ פעמיים או נפל באמצע. NULL מותר וחוזר על עצמו
--               (משלוח ידני מהממשק).
-- -------------------------------------------------------------
ALTER TABLE message_deliveries ADD COLUMN IF NOT EXISTS case_id    uuid;
ALTER TABLE message_deliveries ADD COLUMN IF NOT EXISTS dedupe_key text;
CREATE UNIQUE INDEX IF NOT EXISTS message_deliveries_dedupe
  ON message_deliveries (firm_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS message_deliveries_subject_sent
  ON message_deliveries (subject_type, subject_id, template_key, sent_at DESC);

-- -------------------------------------------------------------
--  החלטה אוטומטית על מסמך (server/doc_decision.py) - docs/10, 23.10
--
--  auto_document_decisions - המשרד יכול לכבות. ברירת המחדל: מופעל,
--  לפי החלטת המוצר ("המערכת מאשרת כשהיא בטוחה, ספק - לאדם").
--  decided_by_system - מה המערכת החליטה לבד, אם בכלל. NULL = אדם
--  החליט, או שאיש עוד לא החליט. החלטת אדם מאוחרת מנקה אותו.
-- -------------------------------------------------------------
ALTER TABLE firms ADD COLUMN IF NOT EXISTS auto_document_decisions boolean NOT NULL DEFAULT true;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS decided_by_system text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'decided_by_system_values') THEN
    ALTER TABLE case_documents ADD CONSTRAINT decided_by_system_values
      CHECK (decided_by_system IS NULL OR decided_by_system IN ('approved', 'unreadable'));
  END IF;
END $$;

-- -------------------------------------------------------------
--  עמודים נקיים (server/cleanpage.py) - docs/10, 23.10
--
--  לכל עמוד של קובץ שעובד: תמונה בגווני אפור, מיושרת, עם תאורה
--  אחידה, ב-JPEG מוצפן באחסון (אותו מנגנון של הקובץ המקורי). מהם
--  נבנים ה-PDF הנקי והקלסר - בלי לפענח את הקובץ המקורי שוב.
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_clean_pages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id     uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  file_id     uuid NOT NULL REFERENCES document_files(id) ON DELETE CASCADE,
  page_no     integer NOT NULL CHECK (page_no >= 1),
  storage_key text NOT NULL UNIQUE,
  width       integer NOT NULL CHECK (width > 0),
  height      integer NOT NULL CHECK (height > 0),
  size_bytes  integer NOT NULL CHECK (size_bytes > 0),
  -- הזווית שבה יושר העמוד, במעלות. 0 = לא נדרש יישור.
  deskew_deg  real NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id, page_no)
);

-- -------------------------------------------------------------
--  קליטת מסמכים ממייל (server/mail_intake.py) - docs/10, 23.10
--
--  כל קובץ מצורף שעבר בדיקת סוג וסריקה - שורה כאן, והקובץ מוצפן
--  באחסון (firms/{firm}/intake/{uuid}). השולח והתיק הם *הצעה*:
--  כתובת שולח קלה לזיוף, ולכן אדם משייך כל פריט לדרישה, ורק אז
--  הוא נכנס לתיק ולעיבוד.
--
--  נושא ההודעה וגופה אינם נשמרים. "בדיקת MRI של רוחמה" בשורת
--  נושא היא מידע רפואי מזוהה, ואין בו צורך כדי לשייך קובץ.
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS intake_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id           uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  received_at       timestamptz NOT NULL DEFAULT now(),
  from_address      text,
  -- hash של Message-ID + מספר הקובץ: הודעה שנקראה פעמיים לא נכנסת פעמיים
  dedupe_hash       text NOT NULL,
  matched_client_id uuid REFERENCES clients(id) ON DELETE SET NULL,
  matched_case_id   uuid REFERENCES cases(id) ON DELETE SET NULL,
  storage_key       text NOT NULL UNIQUE,
  original_filename text,
  mime_type         text NOT NULL,
  size_bytes        bigint NOT NULL CHECK (size_bytes > 0),
  checksum          text NOT NULL,
  scan_status       text NOT NULL CHECK (scan_status IN ('pending', 'clean', 'failed')),
  status            text NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new', 'assigned', 'discarded')),
  assigned_file_id  uuid REFERENCES document_files(id) ON DELETE SET NULL,
  handled_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  handled_at        timestamptz,
  UNIQUE (firm_id, dedupe_hash),
  CONSTRAINT intake_handled_has_handler
    CHECK (status = 'new' OR (handled_by_user_id IS NOT NULL AND handled_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS intake_items_new ON intake_items (firm_id, received_at) WHERE status = 'new';

-- מאיפה הגיע קובץ: הפורטל (הלקוח) או מייל ששויך בידי הצוות.
ALTER TABLE document_files ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'portal';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'document_files_source_values') THEN
    ALTER TABLE document_files ADD CONSTRAINT document_files_source_values
      CHECK (source IN ('portal', 'email', 'office'));
  END IF;
END $$;

-- -------------------------------------------------------------
--  תשלומים ושכר טרחה (server/fees.py, api_payments.py) - docs/10, 23.10
--
--  שלוש טבלאות, וחישוב אחד שמשרת את שני הצדדים:
--    fee_agreements   - הסכם שכר הטרחה של התיק (אחד לתיק)
--    benefit_payments - מה הגוף משלם ללקוח: רטרו, מענק, קצבה חודשית
--    fee_payments     - מה הלקוח שילם למשרד
--
--  אין כאן תקרה חוקית קבועה בקוד. תקרה, אם חלה, מוזנת בהסכם בידי
--  עורך הדין - המערכת אינה ממציאה מספרים משפטיים.
--
--  רישום כספי אינו נמחק: תשלום שגוי מבוטל (cancelled_at) ונשאר.
-- -------------------------------------------------------------
ALTER TABLE firms ADD COLUMN IF NOT EXISTS vat_percent numeric(5,2) NOT NULL DEFAULT 18
  CHECK (vat_percent BETWEEN 0 AND 50);

CREATE TABLE IF NOT EXISTS fee_agreements (
  case_id        uuid PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
  firm_id        uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  percent        numeric(5,2) NOT NULL DEFAULT 0 CHECK (percent BETWEEN 0 AND 100),
  fixed_amount   numeric(12,2) NOT NULL DEFAULT 0 CHECK (fixed_amount >= 0),
  -- על אילו תשלומים חל האחוז
  applies_to     text[] NOT NULL DEFAULT '{retro,grant}'
                 CHECK (applies_to <@ ARRAY['retro', 'grant', 'monthly', 'other']::text[]),
  -- קצבה חודשית: האחוז חל על N החודשים הראשונים בלבד
  monthly_months integer CHECK (monthly_months BETWEEN 1 AND 120),
  vat_included   boolean NOT NULL DEFAULT false,
  -- תקרה כוללת (כולל מע"מ), אם הוסכם או אם חלה על התיק
  cap_amount     numeric(12,2) CHECK (cap_amount > 0),
  signed_at      date,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fee_has_a_basis CHECK (percent > 0 OR fixed_amount > 0),
  CONSTRAINT monthly_needs_months CHECK (NOT ('monthly' = ANY(applies_to)) OR monthly_months IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS benefit_payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id       uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id       uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('retro', 'grant', 'monthly', 'other')),
  payer         text NOT NULL DEFAULT 'nii'
                CHECK (payer IN ('nii', 'mod', 'insurer', 'pension_fund', 'other')),
  -- חד-פעמי: הסכום. חודשי: הסכום לחודש.
  amount        numeric(12,2) NOT NULL CHECK (amount > 0),
  -- expected = נקבע, טרם שולם. received = שולם (חודשי: התחיל להשתלם).
  status        text NOT NULL DEFAULT 'expected'
                CHECK (status IN ('expected', 'received')),
  expected_date date,
  received_date date,
  -- חודשי בלבד
  period_start  date,
  period_end    date,
  label         text,
  cancelled_at  timestamptz,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT monthly_has_start CHECK (kind <> 'monthly' OR period_start IS NOT NULL),
  CONSTRAINT received_has_date CHECK (status <> 'received' OR received_date IS NOT NULL),
  CONSTRAINT period_is_ordered CHECK (period_end IS NULL OR period_end >= period_start)
);
CREATE INDEX IF NOT EXISTS benefit_payments_case ON benefit_payments (case_id) WHERE cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS fee_payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id       uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id       uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  amount        numeric(12,2) NOT NULL CHECK (amount > 0),
  paid_at       date NOT NULL,
  method        text NOT NULL DEFAULT 'transfer'
                CHECK (method IN ('transfer', 'check', 'cash', 'card', 'offset', 'other')),
  reference     text,
  cancelled_at  timestamptz,
  recorded_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fee_payments_case ON fee_payments (case_id) WHERE cancelled_at IS NULL;

-- -------------------------------------------------------------
--  מחשבונים וזכויות (server/calculators.py, rates_watch.py) - docs/10, 23.10
--
--  calc_parameters - כל מספר שמחשבון צריך (סכום קצבה, אחוז, סף),
--  עם תאריך תחולה ומקור. שינוי = שורה חדשה, לעולם לא דריסה: אפשר
--  לדעת איזה מספר הוצג ללקוח בכל יום.
--    status 'pending' - עדכון אוטומטי שנעצר (שינוי חריג, או שהדף
--    לא נקרא) ומחכה לאדם. אינו משמש בחישוב עד שאושר.
--
--  אין כאן מספרים בזרע. מחשבון בלי פרמטרים מציג "טרם הוגדר" -
--  מספר שגוי מול לקוח גרוע מהיעדר מספר.
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS calc_parameters (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id        uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  calculator     text NOT NULL,
  key            text NOT NULL,
  label          text,
  value          numeric(14,4) NOT NULL,
  effective_from date NOT NULL,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'rejected')),
  source_url     text,
  -- ביטוי רגולרי שקבוצה 1 שלו היא המספר בדף המקור (rates_watch.py)
  extract_pattern text,
  origin         text NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'auto')),
  created_by_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  last_checked_at timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT source_is_https CHECK (source_url IS NULL OR source_url LIKE 'https://%%')
);
CREATE INDEX IF NOT EXISTS calc_parameters_lookup
  ON calc_parameters (firm_id, calculator, key, effective_from DESC) WHERE status = 'active';

-- זכויות מחוץ למשרד (פטור ממס, הנחות, תו נכה...). טקסט משפטי-מידעי,
-- ולכן מוצג ללקוח רק אחרי שעורך דין אישר (status = published).
CREATE TABLE IF NOT EXISTS rights_catalog (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id     uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  title       text NOT NULL,
  summary     text NOT NULL,
  provider    text,
  link_url    text CHECK (link_url IS NULL OR link_url LIKE 'https://%%'),
  -- תנאים: {"min_percent": 90, "claim_codes": ["general-disability"], "needs_monthly": true}
  conditions  jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  position    integer NOT NULL DEFAULT 100,
  approved_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT published_needs_approver
    CHECK (status <> 'published' OR (approved_by_user_id IS NOT NULL AND approved_at IS NOT NULL))
);

-- הגבלת קצב (server/throttle.py). בלי firm_id בכוונה: ניסיון
-- התחברות קודם לזיהוי המשרד. key הוא HMAC - אין כאן IP, אימייל
-- או ת"ז, והשורות נמחקות אחרי יממה לכל היותר.
CREATE TABLE IF NOT EXISTS rate_limit_hits (
  id      bigserial PRIMARY KEY,
  key     text NOT NULL,
  hit_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_limit_hits_key ON rate_limit_hits (key, hit_at);
CREATE INDEX IF NOT EXISTS rate_limit_hits_age ON rate_limit_hits (hit_at);



-- -------------------------------------------------------------
--  חיובים נוספים ללקוח (fees.py - "account")
--  כל מה שהלקוח חייב למשרד מעבר לנוסחת שכר הטרחה: הוצאות (חוות
--  דעת, אגרות, צילומים), תשלום קבוע נוסף, או תשלום לפי פריסה.
--  amount הוא הסכום הסופי לתשלום, כולל מע"מ אם חל - כפי שהוא
--  מוצג ללקוח. התיאור מוצג ללקוח.
--  due_date ריק = לתשלום מיד. תאריך עתידי = "צפוי", לא "חייב".
--  רישום כספי אינו נמחק: חיוב שגוי מבוטל ונשאר.
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS client_charges (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id       uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id       uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'expense'
                CHECK (kind IN ('expense', 'fee', 'installment', 'other')),
  description   text NOT NULL CHECK (length(trim(description)) BETWEEN 2 AND 200),
  amount        numeric(12,2) NOT NULL CHECK (amount > 0),
  due_date      date,
  cancelled_at  timestamptz,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_charges_case ON client_charges (case_id) WHERE cancelled_at IS NULL;


-- -------------------------------------------------------------
--  חוזים (server/contracts.py) - 12.26
--  התבניות נכתבות מחוץ למערכת ומועלות כאן. גרסה חדשה היא שורה
--  חדשה: חוזה שנחתם מצביע על הגרסה שלפיה נחתם. הקובץ מוצפן כמו
--  כל קובץ (storage.store_encrypted), ונסרק לפני שמירה.
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS contract_templates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id       uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  name          text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  kind          text NOT NULL CHECK (kind IN ('fee_agreement', 'power_of_attorney', 'letter', 'other')),
  -- לאילו סוגי תביעה (claim_types.code). ריק = לכולם.
  claim_codes   text[] NOT NULL DEFAULT '{}',
  version       integer NOT NULL CHECK (version >= 1),
  storage_key   text NOT NULL UNIQUE,
  original_filename text NOT NULL,
  mime_type     text NOT NULL CHECK (mime_type IN (
                  'application/pdf',
                  'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  size_bytes    integer NOT NULL,
  checksum      text NOT NULL,
  scan_status   text NOT NULL CHECK (scan_status IN ('pending', 'clean', 'failed')),
  -- שדות המיזוג שנמצאו בקובץ, וסימונים שאינם ברשימת ההיתר
  fields        text[] NOT NULL DEFAULT '{}',
  unknown_fields text[] NOT NULL DEFAULT '{}',
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  approved_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at   timestamptz,
  created_by_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (firm_id, name, version),
  CONSTRAINT approved_is_clean_and_complete CHECK (status <> 'approved' OR (
    scan_status = 'clean' AND unknown_fields = '{}'
    AND approved_by_user_id IS NOT NULL AND approved_at IS NOT NULL))
);

-- חוזה בתיק. העותק החתום הוא מסמך רגיל בתיק (signed_document_id),
-- ולכן עובר את אותה סריקה, הצפנה והרשאות.
CREATE TABLE IF NOT EXISTS case_contracts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id       uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  case_id       uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  template_id   uuid NOT NULL REFERENCES contract_templates(id) ON DELETE RESTRICT,
  status        text NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft', 'sent', 'signed', 'cancelled')),
  sent_at       timestamptz,
  signed_at     date,
  signed_document_id uuid REFERENCES case_documents(id) ON DELETE SET NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT signed_has_date CHECK (status <> 'signed' OR signed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS case_contracts_case ON case_contracts (case_id);

-- -------------------------------------------------------------
--  מועדים חוקיים (docs/10, משרד הביטחון וסוכן המיילים)
--  מועד ערר שגוי עלול לגרום לאובדן זכות. לכן אין כאן מספרים
--  בזרע: הקטלוג (server/deadlines.py) מגדיר *אילו* מועדים יש,
--  ועורך דין מזין את מספר הימים ואת המקור בדין. מועד בלי
--  מספר, מקור ומאשר אינו מחושב בשום מקום במערכת.
-- -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS legal_deadlines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id      uuid NOT NULL REFERENCES firms(id) ON DELETE RESTRICT,
  code         text NOT NULL CHECK (code ~ '^[a-z]+\.[a-z_]+$'),
  label        text NOT NULL,
  authority    text NOT NULL CHECK (authority IN ('nii', 'mod')),
  counted_from text NOT NULL,
  days         integer CHECK (days IS NULL OR days BETWEEN 1 AND 3650),
  source       text,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  approved_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at  timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (firm_id, code),
  CONSTRAINT approved_is_complete CHECK (status <> 'approved' OR (
    days IS NOT NULL AND source IS NOT NULL AND length(trim(source)) > 0
    AND approved_by_user_id IS NOT NULL AND approved_at IS NOT NULL))
);

COMMIT;
