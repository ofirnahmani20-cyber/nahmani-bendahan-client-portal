/* ==========================================================
   admin.js - ממשק הניהול הפנימי
   ----------------------------------------------------------
   שלושה דברים שהצוות עושה כאן:
     1. מעדכן את השלב שבו נמצא התיק
     2. מאשר או דוחה מסמכים שהלקוח העלה (דחייה מחייבת סיבה)
     3. שולח עדכון ללקוח
   כל פעולה נרשמת ביומן הפעולות.
   ========================================================== */

(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var staff  = null;   // הצוות המחובר
  var openId = null;   // ת״ז הלקוח שהתיק שלו פתוח כרגע

  /* ================= כניסת צוות ================= */

  var loginForm = $('staffLoginForm');
  var loginErr  = $('loginError');

  loginForm.addEventListener('submit', function (e) {
    e.preventDefault();

    var u = $('staffUser').value.trim();
    var p = $('staffPass').value;

    loginErr.hidden = true;

    if (!u || !p) {
      return loginFail('צריך להזין אימייל וסיסמה.');
    }

    /* ההשוואה בשרת, מול bcrypt. הדפדפן אינו מחזיק סיסמאות. */
    Api.staffLogin(u, p)
       .then(function (res) {
         /* 23.10: סיסמה נכונה עשויה להחזיר כרטיס במקום session -
            השלב השני של האימות. ראו server/mfa.py. */
         if (res && res.mfa === 'verify') return showMfaVerify(res.ticket);
         if (res && res.mfa === 'enroll') return showMfaEnroll(res.ticket);
         start();
       })
       .catch(function (err) {
         loginFail(err.status === 429
           ? 'יותר מדי ניסיונות. נסה שוב מאוחר יותר.'
           : 'האימייל או הסיסמה אינם נכונים.');
       });
  });

  function loginFail(msg, focusId) {
    loginErr.textContent = msg;
    loginErr.hidden = false;
    $(focusId || 'staffUser').focus();
  }

  /* ================= אימות דו-שלבי ================= */

  var mfaTicket = null;

  function onlyStep(id) {
    ['staffLoginForm', 'mfaVerifyForm', 'mfaEnrollForm', 'mfaBackupView']
      .forEach(function (x) { $(x).hidden = x !== id; });
    loginErr.hidden = true;
  }

  /* כרטיס שפג (5 דקות לאימות, 15 להרשמה) - חוזרים לסיסמה. */
  function mfaExpired() {
    mfaTicket = null;
    onlyStep('staffLoginForm');
    $('staffPass').value = '';
    loginFail('עבר יותר מדי זמן. צריך להתחבר מחדש.', 'staffPass');
  }

  function showMfaVerify(ticket) {
    mfaTicket = ticket;
    onlyStep('mfaVerifyForm');
    $('mfaCode').value = '';
    $('mfaCode').focus();
  }

  $('mfaVerifyForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var code = $('mfaCode').value.trim();
    if (!code) return loginFail('צריך להזין את הקוד.', 'mfaCode');
    Api.mfaVerify(mfaTicket, code)
       .then(function (res) {
         if (res && res.backupCodesLeft !== undefined && res.backupCodesLeft <= 3) {
           alert('נכנסת עם קוד גיבוי. נותרו ' + res.backupCodesLeft +
                 ' קודים. כדאי לבקש ממנהל איפוס והרשמה מחדש.');
         }
         start();
       })
       .catch(function (err) {
         /* אותה הודעה לקוד שגוי ולכרטיס שפג - השרת אינו מבדיל
            ביניהם, בכוונה. נשארים במסך הקוד, וההודעה אומרת מה
            לעשות אם זה חוזר. */
         loginFail(err.status === 429
           ? 'יותר מדי ניסיונות. נסה שוב מאוחר יותר.'
           : 'הקוד שגוי או שפג תוקפו. אם זה חוזר - התחבר מחדש.', 'mfaCode');
       });
  });

  function showMfaEnroll(ticket) {
    mfaTicket = ticket;
    onlyStep('mfaEnrollForm');
    $('mfaQr').innerHTML = '';
    $('mfaSecret').textContent = '';
    Api.mfaEnrollStart(ticket)
       .then(function (res) {
         /* SVG שנוצר בשרת שלנו - לא קלט משתמש. */
         $('mfaQr').innerHTML = res.qrSvg;
         $('mfaSecret').textContent = res.secret;
         $('mfaEnrollCode').focus();
       })
       .catch(function (err) {
         if (err.status === 401) return mfaExpired();
         loginFail('לא הצלחנו להתחיל את ההרשמה. נסה שוב.', 'mfaEnrollCode');
       });
  }

  $('mfaEnrollForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var code = $('mfaEnrollCode').value.trim();
    if (!code) return loginFail('צריך להזין את הקוד מהאפליקציה.', 'mfaEnrollCode');
    Api.mfaEnrollConfirm(mfaTicket, code)
       .then(function (res) { showBackupCodes(res.backupCodes || []); })
       .catch(function (err) {
         if (err.status === 401) return mfaExpired();
         loginFail(err.status === 429
           ? 'יותר מדי ניסיונות. נסה שוב מאוחר יותר.'
           : 'הקוד אינו תואם. ודא שהשעון בטלפון מכוון ונסה את הקוד הבא.',
           'mfaEnrollCode');
       });
  });

  function showBackupCodes(codes) {
    onlyStep('mfaBackupView');
    var ul = $('mfaCodes');
    ul.innerHTML = '';
    codes.forEach(function (c) {
      var li = document.createElement('li');
      li.textContent = c;
      ul.appendChild(li);
    });
    $('mfaBackupDone').focus();
  }

  $('mfaBackupDone').addEventListener('click', function () {
    mfaTicket = null;
    start();
  });

  $('staffLogout').addEventListener('click', function () {
    Api.staffLogout().then(reloadPage, reloadPage);
  });

  function reloadPage() { location.reload(); }

  /* ================= הפעלה ================= */

  /* התיק הפתוח, כפי שהתקבל מהשרת. אין מצב מקומי שנכתב אליו -
     כל שינוי נשלח לשרת ואז נטען מחדש ממנו. */
  var currentCase = null;

  function start() {
    return Api.me()
      .then(function (who) {
        if (who.type !== 'user') { location.replace('index.html'); return; }
        staff = who;
        $('loginView').hidden = true;
        $('appView').hidden   = false;
        /* הפוטר שייך למסך הכניסה. עד 18.09 הוא נשאר גלוי גם
           אחרי התחברות והופיע מעל הבאנר. */
        var foot = document.querySelector('.sitefoot');
        if (foot) foot.hidden = true;
        $('staffName').textContent = who.name + (who.role ? ' · ' + who.role : '');
        return route(location.hash.slice(1));
      });
  }


  /* ================= ניווט =================
     שני מפלסים על אותו מנוע: שמונת האזורים, ושש הלשוניות
     שבתוך תיק. הוספת אזור או לשונית בעתיד היא שורה במפה. */

  var TOP_VIEWS = {
    dashboard: { el: 'view-dashboard', title: 'דשבורד' },
    tasks:     { el: 'view-tasks',     title: 'ניהול משימות' },
    cases:     { el: 'view-cases',     title: 'תיקי המשרד' },
    closed:    { el: 'view-closed',    title: 'תיקים שהושלמו ושכר טרחה' },
    receivables: { el: 'view-receivables', title: 'גבייה' },
    documents: { el: 'view-documents', title: 'מסמכים' },
    clients:   { el: 'view-clients',   title: 'לקוחות' },
    reports:   { el: 'view-reports',   title: 'דוחות' },
    settings:  { el: 'view-settings',  title: 'הגדרות' }
  };

  var CASE_VIEWS = {
    state:      { el: 'case-view-state',      title: 'מצב התיק' },
    comms:      { el: 'case-view-comms',      title: 'דרישות ותקשורת עם הלקוח' },
    docs:       { el: 'case-view-docs',       title: 'מסמכי התיק' },
    committees: { el: 'case-view-committees', title: 'ועדות, החלטות ומועדים' },
    tasks:      { el: 'case-view-tasks',      title: 'משימות' },
    money:      { el: 'case-view-money',      title: 'כספים' },
    history:    { el: 'case-view-history',    title: 'היסטוריה' }
  };

  var drawer = ViewNav.drawer({
    button: 'menuBtn', panel: 'drawer',
    overlay: 'drawerOverlay', close: 'drawerClose',
    inert: ['#main', '.topbar']
  });

  var topNav = ViewNav.create({
    views: TOP_VIEWS,
    links: '.sitenav a[data-view], .drawer-link[data-view], #view-dashboard a[data-view]',
    announce: 'adminAnnounce',
    titleSel: '.view-title',
    /* מרכז הפיקוד הוא מסך הפתיחה: כניסה בלי hash נוחתת בו
       ולא ברשימת התיקים. */
    fallback: 'dashboard',
    onLink: function () { drawer.close(false); },
    onShow: function (name) {
      /* תיק פתוח ובחרו אזור עליון - יוצאים מסביבת התיק. */
      if (openId) {
        openId = null;
        currentCase = null;
        $('caseWorkspace').hidden = true;
        $('topLevel').hidden      = false;
        $('backBtn').hidden       = true;
      }
      setHash(name);
      loadTopView(name);
    }
  });

  var caseNav = ViewNav.create({
    views: CASE_VIEWS,
    links: '.case-tabs a[data-view]',
    announce: 'adminAnnounce',
    /* הכותרת בתוך לשונית מוסתרת חזותית, ולכן המיקוד נשאר על
       הלשונית שנלחצה. ההכרזה היא מה שמוסר את המידע לקורא מסך. */
    focusTitle: false,
    fallback: 'state',
    onShow: function (name) {
      if (!openId) return;
      setHash('cases/' + openId + '/' + name);
      /* הודעות מסומנות כנקראו רק כשנכנסים ללשונית שמציגה אותן. */
      if (name === 'comms') loadConversation();
      if (name === 'money') loadMoney();
    }
  });

  /* ---- הדשבורד ----
     מודול נפרד שמקבל את תלויותיו במפורש, בדפוס של viewnav.
     admin.js אינו חושף דבר ל-global בשבילו. */
  DsDashboard.init({
    Api: Api,
    el: el,
    describe: describe,
    dayLabel: dayLabel,
    clockOf: clockOf,
    timeLeft: timeLeft,
    announce: announce,
    topNav: topNav,
    openCase: function (id, tab) { return openCase(id, tab); },
    staffInfo: function () { return staff; }
  });

  /** הקנבס הבהיר של שפת העיצוב חל רק על הדשבורד.
      שבעת האזורים האחרים וסביבת התיק נשארים על הגרפיט,
      ולכן כל הכללים שקובעים טקסט בהיר על כהה ממשיכים לחול
      עליהם בדיוק כפי שחלו עד כה. */
  function setGround(on) {
    document.body.classList.toggle('ds-on', !!on);
  }

  /** כל אזור טוען את מה ששייך לו, ורק כשנכנסים אליו.
      הבאנר הוא היוצא מן הכלל: הוא נטען בכל אזור, כי מועד
      קריטי לא אמור להיעלם רק כי עברת למסך אחר. */
  function loadTopView(name) {
    setGround(name === 'dashboard');
    if (name !== 'tasks') loadBanner();
    if (name === 'dashboard') return DsDashboard.load();
    if (name === 'cases')   return showList();
    if (name === 'tasks')   return loadAttention();
    if (name === 'documents') return loadBinder();
    if (name === 'clients')   return loadClients();
    if (name === 'settings') {
      if (window.AdminBenefits) window.AdminBenefits.load(staff);
      if (window.AdminContracts) window.AdminContracts.loadTemplates(staff);
      return loadCatalogs();
    }
    if (name === 'closed')    return loadClosed();
    if (name === 'receivables') return loadReceivables();
    if (name === 'reports') return renderLog(null, 'firmLogList');
    return Promise.resolve();
  }

  var settingHash = false;
  function setHash(value) {
    if (location.hash.slice(1) === value) return;
    settingHash = true;
    history.replaceState(null, '', '#' + value);
    settingHash = false;
  }

  /** #cases/<id>/<tab> פותח תיק ולשונית; אחרת אזור עליון. */
  function route(hash) {
    var parts = (hash || '').split('/');

    if (parts[0] === 'cases' && parts[1]) {
      topNav.show('cases', false);
      return openCase(parts[1], caseNav.has(parts[2]) ? parts[2] : 'state');
    }

    var name = topNav.has(parts[0]) ? parts[0] : 'dashboard';
    topNav.show(name, false);
    return loadTopView(name);
  }

  window.addEventListener('hashchange', function () {
    if (settingHash) return;
    route(location.hash.slice(1));
  });

  var drawerOut = $('drawerLogout');
  if (drawerOut) {
    drawerOut.addEventListener('click', function () { $('staffLogout').click(); });
  }


  /* ================= החלטת הוועדה ================= */

  var OUTCOMES = [
    ['below-threshold', 'נקבעו אחוזים מתחת לסף הזכאות'],
    ['grant',           'מענק חד-פעמי'],
    ['pension',         'קצבה חודשית'],
    ['rejected',        'התביעה נדחתה'],
  ];

  var decForm = $('decForm');
  var decErr  = $('decError');

  function renderDecisionForm(file) {
    var sel = $('decOutcome');
    if (!sel.options.length) {
      OUTCOMES.forEach(function (pair) {
        var opt = document.createElement('option');
        opt.value = pair[0];
        opt.textContent = pair[1];
        sel.appendChild(opt);
      });
    }
    var d = file.decision;
    $('decisionNow').textContent = d
      ? 'נרשמה החלטה מ-' + formatDate(d.date) +
        (d.percent != null ? ' · ' + d.percent + '% נכות' : '') +
        '. רישום חדש יתווסף לצידה ולא ידרוס אותה.'
      : 'טרם נרשמה החלטה בתיק.';
  }

  decForm.addEventListener('submit', function (e) {
    e.preventDefault();
    decErr.hidden = true;

    var date = $('decDate').value;
    if (!date) return decFail('צריך תאריך החלטה.', $('decDate'));

    var percent = $('decPercent').value;
    if (percent === '') return decFail('צריך להזין אחוזי נכות.', $('decPercent'));

    Api.recordDecision(openId, {
      decided_at:      date,
      outcome:         $('decOutcome').value,
      percent:         parseInt(percent, 10),
      is_permanent:    $('decPermanent').checked,
      appeal_deadline: $('decDeadline').value || null,
      office_note:     $('decNote').value.trim() || null,
    }).then(function () { return renderCase(); })
      .then(function () {
        decForm.reset();
        toast('ההחלטה נרשמה והלקוח יראה אותה.');
      })
      .catch(function (err) { decFail(err.message || 'רישום ההחלטה נכשל.'); });
  });

  function decFail(text, focusOn) {
    decErr.textContent = text;
    decErr.hidden = false;
    if (focusOn) focusOn.focus();
  }

  /* ================= קטלוג המסמכים ================= */

  /* הקטלוג מגיע מ-required_document_templates במסד. עד 13.09 הוא
     היה קבוע ב-data.js, כלומר עותק בדפדפן שיכול לסטות מהמסד. */
  var templates = [];

  function renderCatalog(file) {
    var sel = $('reqPick');
    sel.textContent = '';
    var first = document.createElement('option');
    first.value = '';
    first.textContent = 'בחירה מהקטלוג…';
    sel.appendChild(first);

    return Api.documentTemplates(file.id).then(function (data) {
      templates = data.templates;
      var have = {};
      (file.documents || []).forEach(function (d) { have[d.name] = true; });

      templates.forEach(function (t, i) {
        var opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = t.name + (have[t.name] ? ' (כבר בתיק)' : '');
        opt.disabled = !!have[t.name];
        sel.appendChild(opt);
      });
    }).catch(function () {
      first.textContent = 'לא הצלחנו לטעון את הקטלוג';
    });
  }

  /* התבנית שנבחרה. הדרישה יורשת ממנה את סוגי המסמכים המתקבלים - רק
     אם השם לא נערך, כי דרישה שנערכה ידנית אינה בהכרח אותה דרישה. */
  var pickedTemplate = null;
  $('reqPick').addEventListener('change', function () {
    var t = templates[parseInt(this.value, 10)];
    pickedTemplate = t || null;
    if (!t) return;
    $('reqName').value = t.name;
    $('reqNote').value = t.guidance || '';
    $('reqRequired').checked = !!t.required;
  });

  /* ================= יומן הפעולות ================= */

  var ACTION_LABELS = {
    'office.stage_changed':      'עודכן שלב',
    'office.document_reviewed':  'נבדק מסמך',
    'office.document_requested': 'נדרש מסמך',
    'office.document_cancelled': 'נסגרה דרישה',
    'office.decision_recorded':  'נרשמה החלטה',
    'office.message_sent':       'נשלח עדכון',
    'office.case_viewed':        'צפייה בתיק',
    'office.file_downloaded':    'הצוות פתח קובץ',
    'office.ai_invoked':         'הופעל ניתוח',
    'client.file_uploaded':      'הלקוח העלה מסמך',
    'client.file_rejected':      'קובץ נחסם בסריקת אבטחה',
    'system.file_rescanned':     'קובץ נסרק מחדש',
    'system.document_processed': 'מסמך עובד אוטומטית',
    'office.document_text_viewed': 'צפייה בטקסט שחולץ ממסמך',
    'office.classification_viewed': 'צפייה בסיווג מסמך',
    'office.classification_reviewed': 'נבדק סיווג מסמך',
    'client.document_replied':   'הלקוח הגיב',
    'client.case_viewed':        'הלקוח צפה בתיק',
    'client.file_downloaded':    'הלקוח הוריד מסמך',
    'office.task_created':          'נוצרה משימה',
    'office.task_updated':          'עודכנה משימה',
    'office.task_reassigned':       'הוחלף אחראי',
    'office.task_completed':        'הושלמה משימה',
    'office.task_reopened':         'נפתחה משימה מחדש',
    'office.task_deadline_changed': 'הוזז מועד יעד',
    /* אלה מופיעות רק ביומן כלל-המשרד; לתיק אין להן case_id. */
    'staff.login_success':       'כניסת צוות למערכת',
    'staff.login_failed':        'ניסיון כניסה שנכשל',
    'client.login_success':      'הלקוח נכנס לאזור האישי',
    'client.login_failed':       'ניסיון כניסה של לקוח שנכשל',
    'client.otp_requested':      'נשלח קוד כניסה ללקוח',
    'office.requirement_created':   'נוצרה דרישה מהלקוח',
    'office.requirement_updated':   'עודכנה דרישה',
    'office.requirement_completed': 'דרישה הושלמה',
    'office.requirement_cancelled': 'דרישה בוטלה',
    'office.requirement_sent':      'נשלחה דרישה ללקוח',
    'office.reminder_created':      'הוגדרה תזכורת',
    'office.reminder_paused':       'תזכורת הושהתה',
    'office.reminder_resumed':      'תזכורת חודשה',
    'office.conversation_sent':     'נשלחה הודעה ללקוח',
    'client.conversation_sent':     'הלקוח שלח הודעה',
    /* 23.10 - פתיחת תיק, עריכה, אימות דו-שלבי, החלטה אוטומטית */
    'office.case_created':          'נפתח תיק',
    'office.case_updated':          'עודכנו פרטי התיק',
    'office.client_updated':        'עודכנו פרטי הלקוח',
    'office.client_lookup':         'נבדקה תעודת זהות בפתיחת תיק',
    'office.mfa_reset':             'אופס אימות דו-שלבי לאיש צוות',
    'office.auto_documents_changed': 'שונתה הגדרת האישור האוטומטי',
    'staff.mfa_challenged':         'סיסמה נכונה - נדרש קוד אימות',
    'staff.mfa_failed':             'קוד אימות שגוי',
    'staff.mfa_enrolled':           'הופעל אימות דו-שלבי',
    'system.document_auto_decided': 'המערכת החליטה על מסמך לבד',
    'office.clean_pdf_downloaded':  'הורד עותק נקי של מסמך',
    'office.binder_downloaded':     'הופק קלסר להגשה',
    'office.mailbox_assigned':      'קובץ שהגיע במייל שויך למסמך',
    'office.mailbox_discarded':     'קובץ שהגיע במייל נמחק',
    'office.mailbox_file_viewed':   'נפתח קובץ שהגיע במייל',
    'office.fee_agreement_set':         'עודכן הסכם שכר הטרחה',
    'office.benefit_payment_added':     'נרשם תשלום מהגוף ללקוח',
    'office.benefit_payment_updated':   'עודכן תשלום מהגוף',
    'office.benefit_payment_cancelled': 'בוטל תשלום מהגוף',
    'office.fee_payment_recorded':      'נרשם תשלום שכר טרחה',
    'office.fee_payment_cancelled':     'בוטל תשלום שכר טרחה',
    'office.charge_added':              'נוסף חיוב ללקוח',
    'office.charge_cancelled':          'בוטל חיוב ללקוח',
    'office.receivables_viewed':        'נצפה מסך הגבייה',
    'office.legal_deadline_set':        'נקבע ואושר מועד חוקי',
    'office.legal_deadline_revoked':    'בוטל אישור של מועד חוקי',
    'office.contract_template_uploaded': 'הועלתה תבנית חוזה',
    'office.contract_template_rejected': 'נחסמה תבנית חוזה בסריקה',
    'office.contract_template_status':  'שונה מצב של תבנית חוזה',
    'office.contract_template_downloaded': 'הורדה תבנית חוזה',
    'office.contract_values_viewed':    'נצפו נתוני התיק לחוזה',
    'office.contract_created':          'נוצר חוזה בתיק',
    'office.contract_status':           'שונה מצב של חוזה בתיק',
    'client.payments_viewed':           'הלקוח צפה בתשלומים',
    'client.calculator_used':           'הלקוח השתמש במחשבון',
    'office.calc_parameter_set':        'עודכן נתון של מחשבון',
    'office.calc_parameter_reviewed':   'נבדק עדכון אוטומטי של מחשבון',
    'office.right_saved':               'נשמרה זכות בקטלוג',
    'office.right_status_changed':      'שונה מצב של זכות בקטלוג',
    'system.calc_parameter_auto':       'נתון מחשבון עודכן אוטומטית',
    'system.calc_parameter_held':       'עדכון אוטומטי של מחשבון נעצר לבדיקה',
  };

  /** caseId=null מביא את יומן כל המשרד, לאזור "דוחות". */
  /** ניסוח אנושי לפעולה, מועשר מה-metadata שכבר חוזר מהשרת. */
  var DESCRIBE = {
    'office.stage_changed': function (m) {
      return 'עודכן שלב התיק' + (m.to_stage ? ' לשלב ' + m.to_stage : '');
    },
    'office.document_reviewed': function (m) {
      if (m.decision === 'approve') return 'מסמך אושר';
      if (m.decision === 'reject')  return 'מסמך נדחה' +
        (m.reason_given ? ' עם סיבה שנשלחה ללקוח' : '');
      return 'מסמך נבדק';
    },
    'office.decision_recorded': function (m) {
      var by = { 'grant': 'מענק חד-פעמי', 'pension': 'קצבה חודשית',
                 'rejected': 'דחייה', 'below-threshold': 'מתחת לסף' };
      return 'נרשמה החלטת ועדה' + (by[m.outcome] ? ' · ' + by[m.outcome] : '');
    },
    'office.task_updated': function (m) {
      if (m.due_changed) return 'משימה עודכנה, כולל שינוי מועד היעד';
      if (m.assignee_changed) return 'משימה עודכנה, כולל החלפת אחראי';
      return 'משימה עודכנה';
    },
    'office.task_deadline_changed': function (m) {
      return (m.is_legal_deadline ? 'מועד משפטי מחייב הוזז' : 'מועד יעד של משימה הוזז');
    },
    'office.task_created': function (m) {
      return m.is_legal_deadline ? 'נוצר מועד משפטי מחייב' : 'נוצרה משימה חדשה';
    }
  };

  /* ניסוח כללי ובטוח לכל מה שאין לו תיאור. מפתח טכני לעולם
     אינו מוצג למשתמש. */
  var FALLBACK_BY_SURFACE = {
    'office': 'פעולה של המשרד בתיק',
    'client': 'פעולה של הלקוח',
    'staff':  'פעולה של הצוות במערכת'
  };

  function describe(entry) {
    var meta = entry.metadata || {};
    if (DESCRIBE[entry.action]) return DESCRIBE[entry.action](meta);
    if (ACTION_LABELS[entry.action]) return ACTION_LABELS[entry.action];
    var surface = String(entry.action || '').split('.')[0];
    return FALLBACK_BY_SURFACE[surface] || 'פעולה במערכת';
  }

  /** 18.09.2026 -> "היום" / "אתמול" / התאריך */
  function dayLabel(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';

    var that = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var diff = Math.round((that - today) / 86400000);

    if (diff === 0)  return 'היום';
    if (diff === -1) return 'אתמול';
    return pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + '.' + d.getFullYear();
  }

  function clockOf(iso) {
    var d = new Date(iso);
    return isNaN(d.getTime()) ? ''
      : pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  /* ---- שני צירים ביומן המשרד ----
     1066 מתוך 1277 שורות האודיט הן התחברויות - 83%. ברשימה
     אחת הן מציפות את הפעולות בתיקים, ובחלון של 200 שורות
     נשארות מהן בודדות.

     ACCESS הוא אירוע גישה: מי נכנס, מתי, והאם הצליח. זו
     רשומת אבטחה אמיתית ולכן היא נשארת ומוצגת - אבל בציר
     הצדדי ולא במרכז.

     NOISE נרשם בכל פתיחת תיק ואינו פעילות כלל.

     החלוקה היא בתצוגה בלבד. אין מחיקה, אין סינון בשרת,
     ואין שינוי בסמנטיקת האודיט. הסטים זהים לאלה שב-
     ds-dashboard.js - אותה הגדרה משמשת את שני המסכים. */
  var ACCESS = {
    'staff.login_success': true, 'staff.login_failed': true,
    'staff.logout': true, 'client.logout': true,
    'client.login_success': true, 'client.login_failed': true,
    'client.otp_requested': true
  };
  var NOISE = {
    'office.case_viewed': true, 'client.case_viewed': true
  };

  /* תווית לכל סוג אירוע גישה. משמשת רק כשאין שם - ראה
     ההערה ב-renderAccess. */
  var ACCESS_LABEL = {
    'staff.login_success':  'כניסת צוות',
    'staff.login_failed':   'כניסת צוות',
    'staff.logout':         'יציאת צוות',
    'client.login_success': 'כניסת לקוח',
    'client.login_failed':  'כניסת לקוח',
    'client.logout':        'יציאת לקוח',
    'client.otp_requested': 'לקוח ביקש קוד'
  };

  function renderLog(caseId, listId) {
    var list = $(listId || 'logList');
    if (!list) return Promise.resolve();

    /* הפיצול חל על יומן המשרד בלבד. בהיסטוריה של תיק בודד
       אין אירועי גישה מלכתחילה, ואין מה לפצל. */
    var isFirm = listId === 'firmLogList';

    /* בברירת המחדל של 50 שורות נמדדו 46 התחברויות ושתי
       פעולות בתיקים. כלומר היומן של המשרד הראה כמעט כלום.
       200 היא תקרת השרת, ולא ערך שנבחר כאן. */
    return Api.auditLog(caseId, isFirm ? 200 : undefined).then(function (data) {
      list.textContent = '';

      var entries = data.entries;
      if (isFirm) {
        renderAccess(entries);
        entries = entries.filter(function (e) {
          return !ACCESS[e.action] && !NOISE[e.action];
        });
        var intro = $('firmLogIntro');
        if (intro) {
          intro.textContent = entries.length
            ? entries.length + ' פעולות בתיקים. כניסות הצוות מופיעות בצד.'
            : 'אין עדיין פעולות בתיקים.';
        }
      }

      if (!entries.length) {
        list.appendChild(el('li', 'item-note', 'אין עדיין פעולות רשומות.'));
        return;
      }
      var lastDay = null;
      entries.forEach(function (entry) {
        var day = dayLabel(entry.at);
        if (day !== lastDay) {
          list.appendChild(el('li', 'log-day', day));
          lastDay = day;
        }
        var li = el('li', 'log-row');
        li.appendChild(el('span', 'log-clock num', clockOf(entry.at)));
        var body = el('div', 'log-body');
        body.appendChild(el('p', 'log-what', describe(entry)));
        /* ביומן כלל-המשרד השורה לא אמרה על מי מדובר, ולכן
           "הלקוח העלה מסמך" היה חסר ערך. שם הלקוח קודם, כי
           הוא ההקשר; שם איש הצוות אחריו, כשיש. */
        var who = [];
        if (entry.client) who.push(entry.client);
        /* מספר התיק מגיע מהשרת מ-27.09. בלעדיו שורה כמו
           "נשלחה הודעה ללקוח" הצריכה לזכור בעל פה באיזה תיק
           מדובר, כשללקוח יש יותר מאחד. */
        if (entry.caseNumber) who.push(entry.caseNumber);
        if (entry.actor)  who.push(entry.actor);
        body.appendChild(el('p', 'item-note', who.join(' · ') || 'המערכת'));
        li.appendChild(body);
        list.appendChild(li);
      });
    }).catch(function () {
      list.textContent = '';
      list.appendChild(el('li', 'item-note', 'לא הצלחנו לטעון את היומן.'));
    });
  }

  /* ---- הציר הצדדי: מי נכנס למערכת ----
     מקובץ לפי איש צוות ולפי יום. עורך דין שנכנס אחת-עשרה
     פעמים ביום הוא שורה אחת שאומרת אחת-עשרה, ולא אחת-עשרה
     שורות זהות.

     ניסיון כושל אינו מתאחד לעולם. הוא האירוע היחיד כאן
     שדורש מבט, ולכן הוא יושב בראש עם השעה המדויקת. */
  function renderAccess(entries) {
    var list  = $('firmAccessList');
    var intro = $('firmAccessIntro');
    if (!list) return;

    list.textContent = '';

    var ok = [], failed = [];
    entries.forEach(function (e) {
      if (!ACCESS[e.action]) return;
      (/_failed$/.test(e.action) ? failed : ok).push(e);
    });

    if (!ok.length && !failed.length) {
      if (intro) intro.textContent = 'אין אירועי גישה בחלון הזה.';
      list.appendChild(el('li', 'item-note', 'אין אירועי גישה.'));
      return;
    }

    if (intro) {
      intro.textContent = failed.length
        ? (failed.length === 1 ? 'ניסיון כניסה אחד נכשל.'
                               : failed.length + ' ניסיונות כניסה נכשלו.')
        : 'כל הכניסות בחלון הזה הצליחו.';
    }

    /* הכישלונות קודם, כל אחד בנפרד */
    failed.forEach(function (e) {
      var li = el('li', 'access-row access-fail');
      li.appendChild(el('span', 'access-when num',
        dayLabel(e.at) + ' ' + clockOf(e.at)));
      li.appendChild(el('span', 'access-who',
        (e.actor || ACCESS_LABEL[e.action] || 'ניסיון כניסה') + ' - נכשל'));
      list.appendChild(li);
    });

    /* ואז המוצלחות, מאוחדות לפי מי ומתי.

       שם איש הצוות אינו זמין: api_auth.py רושם את
       staff.login_success דרך record_anonymous, ולכן השורה
       נשמרת עם actor_type='system' ו-actor_id ריק. נמדד על
       המסד: 1963 שורות התחברות, כולן בלי מזהה משתמש.

       במקום להמציא שם, השורה אומרת איזה סוג כניסה זו. ברגע
       שהרישום יישא מזהה - e.actor יתמלא לבדו והשם יופיע כאן
       בלי שינוי נוסף בקוד הזה. */
    var seen = {}, order = [];
    ok.forEach(function (e) {
      var who = e.actor || ACCESS_LABEL[e.action] || 'כניסה למערכת';
      var day = dayLabel(e.at);
      var key = who + '|' + day;
      if (!seen[key]) {
        seen[key] = { who: who, day: day, n: 0, last: e.at };
        order.push(key);
      }
      seen[key].n++;
      if (e.at > seen[key].last) seen[key].last = e.at;
    });

    order.forEach(function (key) {
      var g = seen[key];
      var li = el('li', 'access-row');
      li.appendChild(el('span', 'access-when num',
        g.day + ' ' + clockOf(g.last)));
      var who = el('span', 'access-who', g.who);
      li.appendChild(who);
      if (g.n > 1) {
        li.appendChild(el('span', 'access-n', '×' + g.n));
      }
      list.appendChild(li);
    });
  }


  /* ================= רשימת התיקים ================= */

  /* ---- סינון לפי אחראי ----
     המסך נקרא עד 29.09 "התיקים בטיפולי" והציג את כל תיקי
     המשרד. הכותרת תוקנה ל"תיקי המשרד", ו"שלי" הוא סינון
     בתוכו - כי שתי השאלות אמיתיות: "מה מוטל עליי" ו"מה
     קורה במשרד".

     הסינון בצד הלקוח על רשימה שכבר נטענה, ולא קריאה
     נוספת: שלושה עשר תיקים אינם מצדיקים סיבוב לשרת. */
  var caseFilter = 'mine';

  function caseInFilter(c) {
    if (caseFilter === 'all')   return true;
    if (caseFilter === 'mine')  return c.mine;
    if (caseFilter === 'other') return !c.mine && !c.unassigned;
    if (caseFilter === 'none')  return c.unassigned;
    return true;
  }

  function renderCaseChips(cases) {
    var wrap = $('caseChips');
    if (!wrap) return;
    wrap.textContent = '';

    var n = {
      all:   cases.length,
      mine:  cases.filter(function (c) { return c.mine; }).length,
      other: cases.filter(function (c) { return !c.mine && !c.unassigned; }).length,
      none:  cases.filter(function (c) { return c.unassigned; }).length
    };

    [['mine', 'שלי'], ['other', 'של עורך דין אחר'],
     ['none', 'לא שויכו'], ['all', 'כל תיקי המשרד']].forEach(function (pair) {
      var key = pair[0];
      var on  = caseFilter === key;
      var b   = el('button', 'chip' + (n[key] ? '' : ' chip-zero'));
      b.type  = 'button';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.appendChild(el('span', null, pair[1]));
      b.appendChild(el('span', 'chip-n', String(n[key])));
      b.addEventListener('click', function () {
        if (caseFilter === key) return;
        caseFilter = key;
        showList();
      });
      wrap.appendChild(b);
    });
  }

  function showList() {
    return Api.officeCases().then(function (data) {
      var cases   = data.cases;
      /* שורת הפקודה מסננת את הרשימה שכבר נטענה, ולכן היא
         מתעדכנת מכאן ואינה יורה קריאה משלה. */
      DsDashboard.setCases(cases);
      var waiting = cases.reduce(function (n, c) { return n + c.awaitingReview; }, 0);

      /* "פעילים" ו"מוקפאים" אינם אותו דבר, ומשפט אחד שסופר
         את שניהם יחד אומר מספר שאינו נכון לאף אחד מהם. */
      var frozen = cases.filter(function (c) { return c.status === 'frozen'; }).length;
      var live   = cases.length - frozen;

      var parts = [live === 1 ? 'תיק פעיל אחד' : live + ' תיקים פעילים'];
      if (frozen) parts.push(frozen === 1 ? 'אחד מוקפא' : frozen + ' מוקפאים');
      parts.push(waiting === 0
        ? 'אין מסמכים שממתינים לבדיקה'
        : (waiting === 1 ? 'מסמך אחד ממתין' : waiting + ' מסמכים ממתינים') +
          ' לבדיקת המשרד');
      var shown = cases.filter(caseInFilter).length;
      if (caseFilter !== 'all') {
        parts.unshift(shown === 1 ? 'תיק אחד מוצג' : shown + ' תיקים מוצגים');
      }
      $('listSummary').textContent = parts.join(' · ') + '.';

      renderCaseChips(cases);

      var rows = $('caseRows');
      rows.textContent = '';

      cases.filter(caseInFilter).forEach(function (c) {
        var tr = document.createElement('tr');

        var who = document.createElement('td');
        who.appendChild(el('div', 'client', c.clientName));
        var sub = el('div', 'sub num', c.caseNumber);
        who.appendChild(sub);
        if (c.status === 'frozen') {
          who.appendChild(el('div', 'sub case-frozen-tag', 'מוקפא'));
        }
        tr.appendChild(who);

        tr.appendChild(cell(c.caseNumber, 'num'));

        /* מי אחראי. "אני" ולא השם שלי - השם מופיע בסרגל
           העליון, וחזרה עליו בכל שורה אינה מוסיפה דבר.
           תיק בלי אחראי הוא המצב שדורש פעולה, ולכן הוא
           נאמר במילים ולא מושאר ריק. */
        var own = document.createElement('td');
        if (c.mine) {
          own.appendChild(el('span', 'own-mine', 'אני'));
        } else if (c.unassigned) {
          own.appendChild(el('span', 'own-none', 'לא שויך'));
        } else {
          own.appendChild(el('span', 'own-other', c.assignee || '-'));
        }
        tr.appendChild(own);

        tr.appendChild(cell(c.claimType));

        var stage = document.createElement('td');
        stage.appendChild(el('div', null, (c.currentStage || '-') + ''));
        stage.appendChild(el('div', 'sub', c.stageTitle || ''));
        tr.appendChild(stage);

        /* תיק מוקפא נשאר ברשימה - הוא באחריות עורך הדין -
           אבל הוא אינו מתנהל, וזה חייב להיאמר בשורה עצמה. */
        if (c.status === 'frozen') tr.className = 'case-frozen';

        tr.appendChild(countCell(c.awaitingReview, 'hot'));
        tr.appendChild(countCell(c.openForClient, 'calm'));

        var act = document.createElement('td');
        var open = el('button', 'btn btn-outline btn-sm', 'פתיחת התיק');
        open.type = 'button';
        open.addEventListener('click', function () { openCase(c.id); });
        act.appendChild(open);
        tr.appendChild(act);

        rows.appendChild(tr);
      });
    }).catch(function (err) {
      $('listSummary').textContent =
        err.message || 'לא הצלחנו לטעון את רשימת התיקים.';
    });
  }

  function cell(text, cls) {
    var td = document.createElement('td');
    if (cls) td.className = cls;
    td.textContent = text == null ? '' : text;
    return td;
  }

  function countCell(n, tone) {
    var td = document.createElement('td');
    var box = el('span', 'count' + (n ? ' ' + tone : ''), String(n || 0));
    td.appendChild(box);
    return td;
  }

  /* ================= פתיחת תיק (23.10) =================
     לקוח נוצר רק יחד עם תיק - ראו server/api_intake.py.
     ת"ז קיימת: הלקוח הקיים משמש ושדות הלקוח מוסתרים, כי
     השרת ממילא אינו דורס את פרטיו מכאן. */

  var ncLoaded = false;
  var ncExisting = false;

  function ncError(msg, focusId) {
    var box = $('newCaseError');
    box.textContent = msg;
    box.hidden = !msg;
    if (msg && focusId) $(focusId).focus();
  }

  function ncToggle(open) {
    $('newCaseBlock').hidden = !open;
    $('newCaseToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) { $('newCaseToggle').focus(); return Promise.resolve(); }
    ncError('');
    return ncLoadOptions().then(function () { $('ncId').focus(); });
  }

  /* סוגי התביעה מהקטלוג, ואנשי הצוות - רק למנהל, שרק הוא
     רשאי לשייך תיק לאחר. כל אחד אחר פותח לעצמו. */
  function ncLoadOptions() {
    if (ncLoaded) return Promise.resolve();
    var isAdmin = staff && staff.role === 'admin';
    return Promise.all([Api.officeCatalogs(), isAdmin ? Api.officeStaff() : null])
      .then(function (res) {
        var sel = $('ncType');
        sel.textContent = '';
        res[0].claimTypes.filter(function (t) { return t.active && t.stages.length; })
          .forEach(function (t) {
            var o = el('option', null, t.name);
            o.value = t.id;
            sel.appendChild(o);
          });
        if (isAdmin) {
          var who = $('ncAssignee');
          who.textContent = '';
          var none = el('option', null, 'בלי אחראי בינתיים');
          none.value = '';
          who.appendChild(none);
          res[1].staff.forEach(function (s) {
            var o = el('option', null, s.name + (s.title ? ' · ' + s.title : ''));
            o.value = s.id;
            if (s.id === staff.id) o.selected = true;
            who.appendChild(o);
          });
          $('ncAssigneeField').hidden = false;
        }
        $('ncOpened').value = new Date().toISOString().slice(0, 10);
        ncLoaded = true;
      });
  }

  $('newCaseToggle').addEventListener('click', function () {
    ncToggle($('newCaseBlock').hidden).catch(function (err) {
      ncError(err.message || 'לא הצלחנו לטעון את הטופס.');
    });
  });
  $('newCaseCancel').addEventListener('click', function () { ncToggle(false); });

  /* בדיקת ת"ז ביציאה מהשדה. השם מוחזר רק אם הלקוח בתיקים
     שלך - אחרת רק "קיים", כדי לא לפתוח כפילות. */
  $('ncId').addEventListener('change', function () {
    var value = $('ncId').value.replace(/\D/g, '');
    var hint = $('ncIdHint');
    ncExisting = false;
    $('ncClientFields').hidden = false;
    if (value.length < 5) { hint.textContent = '9 ספרות. נבדק מול לקוחות המשרד.'; return; }
    Api.intakeLookup(value).then(function (res) {
      ncExisting = res.exists;
      $('ncClientFields').hidden = res.exists;
      hint.textContent = !res.exists
        ? 'לקוח חדש - יש למלא את פרטיו.'
        : (res.name ? 'לקוח קיים: ' + res.name + '. התיק ייפתח תחתיו.'
                    : 'הלקוח כבר קיים במשרד. התיק ייפתח תחתיו.');
    }).catch(function (err) {
      hint.textContent = err.message || 'לא הצלחנו לבדוק את תעודת הזהות.';
    });
  });

  $('newCaseForm').addEventListener('submit', function (e) {
    e.preventDefault();
    ncError('');
    var body = {
      national_id:   $('ncId').value.trim(),
      claim_type_id: $('ncType').value,
      branch:        $('ncBranch').value.trim() || null,
      opened_at:     $('ncOpened').value || null
    };
    if (!body.national_id) return ncError('צריך להזין תעודת זהות.', 'ncId');
    if (!ncExisting) {
      body.full_name = $('ncName').value.trim();
      body.phone     = $('ncPhone').value.trim();
      body.email     = $('ncEmail').value.trim() || null;
      if (!body.full_name) return ncError('לקוח חדש - צריך שם מלא.', 'ncName');
      if (!body.phone)     return ncError('לקוח חדש - צריך טלפון נייד.', 'ncPhone');
    }
    if (!$('ncAssigneeField').hidden) body.assigned_user_id = $('ncAssignee').value || null;

    Api.createCase(body).then(function (res) {
      $('newCaseForm').reset();
      $('ncClientFields').hidden = false;
      ncExisting = false;
      $('newCaseBlock').hidden = true;
      $('newCaseToggle').setAttribute('aria-expanded', 'false');
      announce('תיק ' + res.caseNumber + ' נפתח' +
               (res.clientNew ? ' עם לקוח חדש.' : ' ללקוח קיים.'));
      /* תיק בלי אחראי אינו גלוי לאף אחד מלבד המנהל - ובכל זאת
         הוא נפתח למי שפתח אותו, כי רק מנהל יכול ליצור כזה. */
      return openCase(res.caseId, 'state');
    }).catch(function (err) {
      ncError(err.message || 'פתיחת התיק נכשלה.');
    });
  });


  /* ================= כספים (23.10) =================
     החישוב בשרת (server/fees.py). כאן רק תצוגה וטפסים - אין חשבון
     בדפדפן, כדי שהמשרד והלקוח יראו את אותו מספר בדיוק. */

  var KIND_LABEL  = { retro: 'רטרו', grant: 'מענק', monthly: 'קצבה חודשית', other: 'אחר' };
  var PAYER_LABEL = { nii: 'ביטוח לאומי', mod: 'משרד הביטחון', insurer: 'חברת ביטוח',
                      pension_fund: 'קרן פנסיה', other: 'אחר' };
  var METHOD_LABEL = { transfer: 'העברה', check: "צ'ק", card: 'אשראי', cash: 'מזומן',
                       offset: 'קיזוז', other: 'אחר' };

  /** סכום מהשרת (מחרוזת עם שתי ספרות) בתצוגה עברית. */
  function shekel(v) {
    var n = Number(v || 0);
    return '₪' + n.toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function sumRow(dl, label, value, strong) {
    var dt = el('dt', null, label);
    var dd = el('dd', strong ? 'num money-strong' : 'num', value);
    dl.appendChild(dt);
    dl.appendChild(dd);
  }

  function moneyError(id, err) {
    var box = $(id);
    box.textContent = err ? (err.message || 'הפעולה נכשלה.') : '';
    box.hidden = !err;
  }

  function loadMoney() {
    if (!openId) return Promise.resolve();
    var caseId = openId;
    return Api.casePayments(caseId).then(function (data) {
      if (caseId !== openId) return;
      renderMoneySum(data.calc);
      renderBenefits(data.payments);
      renderAgreement(data.agreement);
      renderFeePayments(data.feePayments);
      renderAccount(data.calc.account);
      if (window.AdminContracts) window.AdminContracts.loadCase(caseId);
    }).catch(function (err) { moneyError('benefitError', err); });
  }

  /* ---- החשבון המלא וחיובים נוספים (12.26) ---- */

  var CHARGE_LABEL = { expense: 'הוצאה', fee: 'שכר טרחה קבוע', installment: 'תשלום בפריסה',
                       other: 'אחר' };

  function accountRows(dl, a) {
    sumRow(dl, 'שכר טרחה שמגיע עכשיו', shekel(a.feeNow));
    sumRow(dl, 'חיובים נוספים לתשלום', shekel(a.chargesNow));
    sumRow(dl, 'סה"כ לתשלום עד היום', shekel(a.totalNow));
    sumRow(dl, 'שולם', shekel(a.paid));
    sumRow(dl, Number(a.balance) < 0 ? 'יתרת זכות ללקוח' : 'נשאר לשלם',
           shekel(Math.abs(Number(a.balance))), true);
    if (Number(a.totalLater)) {
      sumRow(dl, 'צפוי בהמשך', shekel(a.totalLater) +
             (a.nextDueDate ? ' (החיוב הבא ' + formatDate(a.nextDueDate) + ')' : ''));
    }
  }

  function renderAccount(a) {
    var dl = $('accountSum');
    dl.textContent = '';
    accountRows(dl, a);
    var ul = $('chargeList');
    ul.textContent = '';
    if (!a.charges.length) { ul.appendChild(el('li', 'item-note', 'אין חיובים נוספים.')); return; }
    a.charges.forEach(function (c) {
      var li = el('li', 'money-row');
      var text = (CHARGE_LABEL[c.kind] || c.kind) + ' · ' + c.description + ' · ' + shekel(c.amount) +
                 (c.dueDate ? ' · לתשלום עד ' + formatDate(c.dueDate) : ' · לתשלום מיד') +
                 (c.now ? '' : ' (צפוי)');
      li.appendChild(el('span', null, text));
      var x = el('button', 'btn btn-quiet btn-sm', 'ביטול');
      x.type = 'button';
      x.setAttribute('aria-label', 'ביטול החיוב ' + text);
      x.addEventListener('click', function () {
        if (!confirm('לבטל את החיוב? הרישום יישאר בהיסטוריה.')) return;
        Api.cancelCharge(c.chargeId).then(loadMoney, function (e) { moneyError('chargeError', e); });
      });
      li.appendChild(x);
      ul.appendChild(li);
    });
  }

  $('chargeForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var body = { kind: $('chKind').value, description: $('chDesc').value.trim(),
                 amount: Number($('chAmount').value), due_date: $('chDue').value || null };
    if (!(body.amount > 0) || body.description.length < 2) {
      return moneyError('chargeError', { message: 'צריך תיאור וסכום.' });
    }
    Api.addCharge(openId, body).then(function () {
      moneyError('chargeError', null);
      $('chargeForm').reset();
      announce('החיוב נרשם.');
      return loadMoney();
    }, function (err) { moneyError('chargeError', err); });
  });

  /* ---- גבייה: כל התיקים (12.26) ---- */

  var recvData = null;

  function renderReceivables() {
    var ul = $('recvList');
    ul.textContent = '';
    var owingOnly = $('recvOwingOnly').checked;
    var rows = recvData.cases.filter(function (r) { return !owingOnly || r.status === 'owes'; });
    if (!rows.length) {
      ul.appendChild(el('li', 'item-note', owingOnly ? 'אין לקוחות עם יתרה לתשלום.'
                                                      : 'אין עדיין נתונים כספיים בתיקים.'));
      return;
    }
    rows.forEach(function (r) {
      var li = el('li', 'right-row');
      li.appendChild(el('h4', null, r.client + ' · ' + r.caseNumber));
      li.appendChild(el('p', 'item-note', r.claimType + (r.assignee ? ' · ' + r.assignee : '')));
      var dl = el('dl', 'money-sum');
      sumRow(dl, 'לתשלום עד היום', shekel(r.totalNow));
      sumRow(dl, 'שולם', shekel(r.paid) + (r.lastPaidAt ? ' (אחרון ' + formatDate(r.lastPaidAt) + ')' : ''));
      sumRow(dl, Number(r.balance) < 0 ? 'יתרת זכות' : 'נשאר לשלם',
             shekel(Math.abs(Number(r.balance))), true);
      if (Number(r.totalLater)) {
        sumRow(dl, 'צפוי בהמשך', shekel(r.totalLater) +
               (r.nextDueDate ? ' (הבא ' + formatDate(r.nextDueDate) + ')' : ''));
      }
      li.appendChild(dl);
      var go = el('button', 'btn btn-outline btn-sm', 'לכספי התיק');
      go.type = 'button';
      go.addEventListener('click', function () { openCase(r.caseId, 'money'); });
      li.appendChild(go);
      ul.appendChild(li);
    });
  }

  function loadReceivables() {
    return Api.receivables().then(function (data) {
      recvData = data;
      var dl = $('recvSum');
      dl.textContent = '';
      sumRow(dl, 'לקוחות עם יתרה', String(data.owing));
      sumRow(dl, 'סה"כ לתשלום עד היום', shekel(data.totals.totalNow));
      sumRow(dl, 'סה"כ שולם', shekel(data.totals.paid));
      sumRow(dl, 'סה"כ נשאר לגבות', shekel(data.totals.balance), true);
      sumRow(dl, 'צפוי בהמשך', shekel(data.totals.totalLater));
      moneyError('recvError', null);
      renderReceivables();
    }).catch(function (err) { moneyError('recvError', err); });
  }

  $('recvOwingOnly').addEventListener('change', function () {
    if (recvData) renderReceivables();
  });

  function renderMoneySum(calc) {
    var dl = $('moneySum');
    dl.textContent = '';
    var b = calc.benefits;
    sumRow(dl, 'הלקוח קיבל עד היום', shekel(b.received));
    if (Number(b.expected)) sumRow(dl, 'צפוי ללקוח (חד-פעמי)', shekel(b.expected));
    if (Number(b.monthly)) sumRow(dl, 'קצבה חודשית פעילה', shekel(b.monthly) + ' לחודש');
    if (Number(b.monthlyExpected)) sumRow(dl, 'קצבה שנקבעה וטרם החלה', shekel(b.monthlyExpected) + ' לחודש');

    var lines = $('moneyLines');
    lines.textContent = '';
    var f = calc.fee;
    if (!f) {
      sumRow(dl, 'שכר טרחה', 'לא הוזן הסכם');
      return;
    }
    sumRow(dl, 'שכר טרחה שמגיע עכשיו', shekel(f.dueNow), true);
    if (Number(f.dueLater)) sumRow(dl, 'שכר טרחה צפוי בהמשך', shekel(f.dueLater));
    sumRow(dl, 'שולם למשרד', shekel(f.paid));
    sumRow(dl, Number(f.balance) < 0 ? 'יתרת זכות ללקוח' : 'יתרה לתשלום',
           shekel(Math.abs(Number(f.balance))), true);

    /* פירוט החישוב - אותו פירוט שהלקוח רואה */
    f.lines.forEach(function (l) {
      lines.appendChild(el('li', 'item-note',
        (KIND_LABEL[l.kind] || l.kind) + (l.label ? ' · ' + l.label : '') + ': ' + l.basis +
        ' → עכשיו ' + shekel(l.now) + (Number(l.later) ? ', בהמשך ' + shekel(l.later) : '')));
    });
    lines.appendChild(el('li', 'item-note',
      f.percent + '% מהבסיס' + (Number(f.fixed) ? ' + ' + shekel(f.fixed) + ' קבוע' : '') +
      (f.vatIncluded ? ' (כולל מע"מ)' : ' + מע"מ ' + f.vatPercent + '%') +
      (f.capped ? ' · הוגבל לתקרה של ' + shekel(f.cap) : '')));
  }

  function renderBenefits(list) {
    var ul = $('benefitList');
    ul.textContent = '';
    if (!list.length) { ul.appendChild(el('li', 'item-note', 'לא נרשמו תשלומים.')); return; }
    list.forEach(function (p) {
      var li = el('li', 'money-row');
      var text = (KIND_LABEL[p.kind] || p.kind) + ' · ' + (PAYER_LABEL[p.payer] || p.payer) +
                 ' · ' + shekel(p.amount) + (p.kind === 'monthly' ? ' לחודש' : '');
      if (p.label) text += ' · ' + p.label;
      if (p.kind === 'monthly') {
        text += ' · מ-' + formatDate(p.periodStart) + (p.periodEnd ? ' עד ' + formatDate(p.periodEnd) : '');
      }
      text += p.status === 'received'
        ? ' · שולם' + (p.receivedDate && p.kind !== 'monthly' ? ' ' + formatDate(p.receivedDate) : '')
        : ' · צפוי' + (p.expectedDate ? ' ' + formatDate(p.expectedDate) : '');
      li.appendChild(el('span', null, text));
      var x = el('button', 'btn btn-quiet btn-sm', 'ביטול');
      x.type = 'button';
      x.setAttribute('aria-label', 'ביטול התשלום ' + text);
      x.addEventListener('click', function () {
        if (!confirm('לבטל את התשלום? הרישום יישאר בהיסטוריה.')) return;
        Api.cancelBenefitPayment(p.id).then(loadMoney, function (e) { moneyError('benefitError', e); });
      });
      li.appendChild(x);
      ul.appendChild(li);
    });
  }

  function renderAgreement(a) {
    moneyError('agreementError', null);
    var applies = a ? a.appliesTo : ['retro', 'grant'];
    $('agPercent').value = a ? a.percent : '';
    $('agFixed').value = a && Number(a.fixed) ? a.fixed : '';
    $('agRetro').checked = applies.indexOf('retro') !== -1;
    $('agGrant').checked = applies.indexOf('grant') !== -1;
    $('agMonthly').checked = applies.indexOf('monthly') !== -1;
    $('agOther').checked = applies.indexOf('other') !== -1;
    $('agMonths').value = a && a.monthlyMonths ? a.monthlyMonths : '';
    $('agMonthsField').hidden = !$('agMonthly').checked;
    $('agVatIncl').checked = !!(a && a.vatIncluded);
    $('agCap').value = a && a.cap ? a.cap : '';
    $('agSigned').value = a && a.signedAt ? a.signedAt : '';
  }

  function renderFeePayments(list) {
    var ul = $('feePayList');
    ul.textContent = '';
    if (!list.length) { ul.appendChild(el('li', 'item-note', 'לא נרשמו תשלומים.')); return; }
    list.forEach(function (f) {
      var li = el('li', 'money-row');
      var text = formatDate(f.paidAt) + ' · ' + shekel(f.amount) + ' · ' +
                 (METHOD_LABEL[f.method] || f.method) + (f.reference ? ' · ' + f.reference : '');
      li.appendChild(el('span', null, text));
      var x = el('button', 'btn btn-quiet btn-sm', 'ביטול');
      x.type = 'button';
      x.setAttribute('aria-label', 'ביטול התשלום ' + text);
      x.addEventListener('click', function () {
        if (!confirm('לבטל את רישום התשלום? הרישום יישאר בהיסטוריה.')) return;
        Api.cancelFeePayment(f.id).then(loadMoney, function (e) { moneyError('feePayError', e); });
      });
      li.appendChild(x);
      ul.appendChild(li);
    });
  }

  $('bfKind').addEventListener('change', function () {
    $('bfPeriod').hidden = $('bfKind').value !== 'monthly';
  });
  $('agMonthly').addEventListener('change', function () {
    $('agMonthsField').hidden = !$('agMonthly').checked;
  });

  $('benefitForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var kind = $('bfKind').value, status = $('bfStatus').value, d = $('bfDate').value || null;
    var body = { kind: kind, payer: $('bfPayer').value, amount: Number($('bfAmount').value),
                 status: status, label: $('bfLabel').value.trim() || null };
    if (status === 'received') body.received_date = d; else body.expected_date = d;
    if (kind === 'monthly') {
      body.period_start = $('bfStart').value || null;
      body.period_end = $('bfEnd').value || null;
    }
    if (!(body.amount > 0)) return moneyError('benefitError', { message: 'צריך סכום.' });
    Api.addBenefitPayment(openId, body).then(function () {
      moneyError('benefitError', null);
      $('benefitForm').reset();
      $('bfPeriod').hidden = true;
      announce('התשלום נרשם.');
      return loadMoney();
    }, function (err) { moneyError('benefitError', err); });
  });

  $('agreementForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var applies = [];
    if ($('agRetro').checked) applies.push('retro');
    if ($('agGrant').checked) applies.push('grant');
    if ($('agMonthly').checked) applies.push('monthly');
    if ($('agOther').checked) applies.push('other');
    var body = {
      percent: Number($('agPercent').value || 0),
      fixed_amount: Number($('agFixed').value || 0),
      applies_to: applies,
      monthly_months: $('agMonthly').checked ? Number($('agMonths').value || 0) || null : null,
      vat_included: $('agVatIncl').checked,
      cap_amount: $('agCap').value ? Number($('agCap').value) : null,
      signed_at: $('agSigned').value || null
    };
    Api.setFeeAgreement(openId, body).then(function () {
      announce('הסכם שכר הטרחה נשמר.');
      return loadMoney();
    }, function (err) { moneyError('agreementError', err); });
  });

  $('feePayForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var body = { amount: Number($('fpAmount').value), paid_at: $('fpDate').value,
                 method: $('fpMethod').value, reference: $('fpRef').value.trim() || null };
    if (!(body.amount > 0) || !body.paid_at) {
      return moneyError('feePayError', { message: 'צריך סכום ותאריך.' });
    }
    Api.addFeePayment(openId, body).then(function () {
      moneyError('feePayError', null);
      $('feePayForm').reset();
      announce('התשלום נרשם.');
      return loadMoney();
    }, function (err) { moneyError('feePayError', err); });
  });


  /* ================= תיק בודד ================= */

  function openCase(caseId, tab) {
    openId = caseId;
    wasNew = {};
    /* סביבת התיק לא עוצבה מחדש בסבב הזה, ולכן היא חוזרת
       לקנבס הגרפיט שכל הצבעים שלה מכוילים אליו. */
    setGround(false);

    /* הניתוח שייך לתיק - אסור שיישאר על המסך כשעוברים לתיק אחר */
    assistHistory = [];
    $('assistInput').value = '';
    assistEmptyState();

    $('topLevel').hidden     = true;
    $('caseWorkspace').hidden = false;
    $('backBtn').hidden      = false;

    caseNav.show(tab || 'state', false);
    setHash('cases/' + caseId + '/' + caseNav.current());

    return renderCase().then(function () { $('caseClient').focus(); });
  }

  /** יוצא מהתיק וחוזר לרשימה. */
  function closeCase() {
    openId = null;
    currentCase = null;
    $('caseWorkspace').hidden = true;
    $('topLevel').hidden      = false;
    $('backBtn').hidden       = true;
    topNav.show('cases', true);
    setHash('cases');
    return showList();
  }

  $('backBtn').addEventListener('click', closeCase);

  /* ארבעת מצבי התיק שבאילוץ CHECK על cases.status. הערך הגולמי
     לעולם אינו מוצג למשתמש. */
  var CASE_STATUS = {
    'active':          'פעיל',
    'closed_accepted': 'הסתיים בקבלה',
    'closed_rejected': 'הסתיים בדחייה',
    'frozen':          'מוקפא'
  };

  /** הכותרת הקבועה של התיק - נשארת זהה בכל שש הלשוניות. */
  function renderCaseHead(file) {
    var facts = [
      ['מספר תיק',  file.caseNumber, true],
      ['סוג התביעה', file.claimType],
      ['שלב נוכחי',  (file.currentStage || '-') +
                     (file.stageTitle ? ' · ' + file.stageTitle : '')],
      ['סטטוס',      CASE_STATUS[file.status] || 'לא ידוע'],
      ['אחראי',      file.assignee || 'לא שויך']
    ];
    /* הסניף נשאר מחוץ לכותרת הקבועה במכוון: הוא הוסיף שורה
       שלישית לפרטים ואינו נדרש בכל לשונית. הוא מופיע בפרטי
       התיק עצמם. */
    var dl = $('caseFacts');
    dl.textContent = '';
    facts.forEach(function (f) {
      var wrap = el('div', 'case-fact');
      wrap.appendChild(el('dt', null, f[0]));
      wrap.appendChild(el('dd', f[2] ? 'num' : null, f[1] || '-'));
      dl.appendChild(wrap);
    });

    renderRoad(file);
  }

  /* ---- מסלול התביעה ----
     "שלב 4" לבדו אינו אומר איפה התיק עומד. הוא אומר את זה רק
     מול המסלול כולו: מה כבר נסגר ומה עוד לפניו.

     הנתונים כבר בתשובה - stageOptions נשלף ממילא עבור הבורר
     בלשונית הוועדות, ו-currentStage כבר מוצג בכותרת. אין כאן
     קריאה נוספת, שדה חדש או שינוי חוזה.

     המסלול יושב בכותרת הקבועה ולכן נראה בכל שש הלשוניות.
     הוא מחוון ולא פקד: מעבר שלב נעשה בלשונית "ועדות, החלטות
     ומועדים" בלבד, שם יש אישור ורישום אודיט.

     המצב אינו נשען על צבע: הקו משנה גם עובי, ולקורא המסך
     נאמר במילים. */
  function renderRoad(file) {
    var road = $('caseRoad');
    if (!road) return;

    road.textContent = '';

    var stages = file.stageOptions || [];
    var now    = file.currentStage || 0;

    /* תיק שטרם נרשם לו שלב הוא מצב חוקי, לא תקלה. בלי הענף
       הזה המסלול היה מציג שמונה שלבים "עתידיים" בלי עוגן,
       וזה קורא כאילו לא קרה דבר. */
    if (!stages.length) {
      road.hidden = true;
      return;
    }
    road.hidden = false;
    road.setAttribute('aria-label', now
      ? 'מסלול התביעה. התיק בשלב ' + now + ' מתוך ' + stages.length + '.'
      : 'מסלול התביעה. טרם נרשם שלב לתיק.');

    stages.forEach(function (st) {
      var done = now && st.position <  now;
      var here = now && st.position === now;

      var cell = el('li', 'ds-road-step ' +
        (done ? 'is-done' : here ? 'is-now' : 'is-next'));
      if (here) cell.setAttribute('aria-current', 'step');

      /* title נותן את השם המלא בריחוף גם כשהתא צר.
         הוא תוספת ולא תחליף: השם עצמו נמצא בטקסט. */
      cell.setAttribute('title', st.position + '. ' + st.title);

      cell.appendChild(el('span', 'ds-road-rule', '', true));

      var top = el('p', 'ds-road-head');
      top.appendChild(el('span', 'ds-road-n',
        (st.position < 10 ? '0' : '') + st.position));
      top.appendChild(el('span', 'visually-hidden',
        done ? ' הושלם: ' : here ? ' השלב הנוכחי: ' : ' טרם החל: '));
      cell.appendChild(top);

      cell.appendChild(el('p', 'ds-road-t', st.title));
      road.appendChild(cell);
    });
  }

  /* ================= דרישות ותקשורת =================
     דרישה ומשלוח הם שני דברים. הדרישה יציבה; המשלוח חוזר.
     אין כאן scheduler - השליחה יזומה, והמסך אומר זאת. */

  var REQ_KINDS = {
    'document':  'העלאת מסמך',
    'info':      'מסירת מידע',
    'signature': 'חתימה',
    'form':      'השלמת טופס',
    'contact':   'יצירת קשר',
    'action':    'ביצוע פעולה',
    'other':     'אחר'
  };

  var REQ_STATUS = {
    'open':      { tag: 'tag-wait', mark: '●', text: 'טרם נשלחה' },
    'sent':      { tag: 'tag-warn', mark: '→', text: 'נשלחה ללקוח' },
    'completed': { tag: 'tag-ok',   mark: '✓', text: 'הושלמה' },
    'cancelled': { tag: 'tag-wait', mark: '–', text: 'בוטלה' }
  };

  var CHANNEL_LABEL = {
    'sms': 'SMS', 'whatsapp': 'WhatsApp', 'email': 'אימייל', 'portal': 'פורטל'
  };

  var caseRequirements = [];

  function loadRequirements() {
    if (!openId) return Promise.resolve([]);
    return Api.requirements(openId).then(function (data) {
      caseRequirements = data.requirements;
      paintRequirements();
      return caseRequirements;
    }).catch(function (err) {
      $('reqList').textContent = '';
      $('reqList').appendChild(el('li', 'item-note',
        err.message || 'לא הצלחנו לטעון את הדרישות.'));
      return [];
    });
  }

  function paintRequirements() {
    var list = $('reqList');
    list.textContent = '';

    var live = caseRequirements.filter(function (r) {
      return r.status === 'open' || r.status === 'sent';
    });
    $('reqCount').textContent = live.length ? ' · ' + live.length : '';
    $('reqIntro').textContent = caseRequirements.length === 0
      ? 'אין דרישות פתוחות מהלקוח.'
      : (live.length === 1 ? 'דרישה אחת פתוחה. '
                           : live.length + ' דרישות פתוחות. ') +
        'דרישות שנסגרו נשמרות בהיסטוריה.';

    if (!caseRequirements.length) return;
    caseRequirements.forEach(function (r) { list.appendChild(requirementRow(r)); });
  }

  function requirementRow(r) {
    var closed = r.status === 'completed' || r.status === 'cancelled';
    var li = el('li', 'req-row' + (closed ? ' req-closed' : ''));

    var tags = el('div', 'task-tags');
    tags.appendChild(statusTag(REQ_STATUS[r.status] ||
      { tag: 'tag-wait', mark: '?', text: r.status }));
    tags.appendChild(el('span', 'req-kind', REQ_KINDS[r.kind] || r.kind));
    if (r.kind === 'document' && r.documentStatus) {
      tags.appendChild(statusTag(reviewStatus(r.documentStatus)));
    }
    li.appendChild(tags);

    li.appendChild(el('p', 'task-title', r.title));
    if (r.guidance) li.appendChild(el('p', 'task-desc', r.guidance));

    var meta = el('p', 'task-where');
    var bits = [];
    if (r.dueAt) bits.push('יעד ' + stamp(r.dueAt));
    bits.push(r.deliveryCount
      ? r.deliveryCount + ' משלוחים · אחרון ' + stamp(r.lastDeliveryAt)
      : 'טרם נשלחה הודעה');
    if (r.activeReminders) bits.push('תזכורת פעילה');
    /* מושהית נאמרת במפורש. "אין תזכורת" ו"יש תזכורת שאינה
       רצה" נראו עד כה זהים, וההפרש ביניהם הוא אם הלקוח
       נרדף בכלל. */
    if (r.pausedReminders) bits.push(r.pausedReminders === 1
      ? 'תזכורת מושהית' : r.pausedReminders + ' תזכורות מושהות');
    if (r.completedAt) bits.push('הושלמה ' + stamp(r.completedAt) +
                                 ' בידי ' + (r.completedBy || '-'));
    meta.textContent = bits.join(' · ');
    li.appendChild(meta);

    if (r.deliveryCount || r.activeReminders || r.pausedReminders) {
      li.appendChild(deliveryLog(r));
    }

    if (!closed) li.appendChild(requirementActions(r));
    return li;
  }

  /* ---- היסטוריית המשלוח ----
     הנקודה /deliveries קיימת מאז שכבת המשלוח נבנתה, והיא
     מחזירה גם ערוץ, גם סטטוס וגם את סיבת הכישלון - אבל שום
     מסך לא קרא לה. השורה אמרה "5 משלוחים" ותו לא, ולכן
     הודעה שלא הגיעה ללקוח הייתה בלתי נראית לחלוטין.

     זו בדיוק המידע שעורך דין חייב: לא כמה פעמים שלחנו,
     אלא אם זה הגיע.

     נטען בפתיחה ולא מראש - חמש דרישות בתיק היו חמש קריאות
     שאיש לא ביקש. */
  var DELIVERY_STATUS = {
    'queued':    { tag: 'tag-wait', mark: '○', text: 'בהמתנה' },
    'sent':      { tag: 'tag-warn', mark: '→', text: 'נשלח' },
    'delivered': { tag: 'tag-ok',   mark: '✓', text: 'נמסר' },
    'failed':    { tag: 'tag-stop', mark: '✗', text: 'נכשל' },
    'skipped':   { tag: 'tag-wait', mark: '–', text: 'דולג' }
  };

  function deliveryLog(r) {
    var box  = el('details', 'delivery-log');
    var head = el('summary', null, r.deliveryCount
      ? 'היסטוריית המשלוח והתזכורות (' + r.deliveryCount + ')'
      : 'התזכורות');
    box.appendChild(head);

    var body = el('div', 'delivery-body');
    body.appendChild(el('p', 'item-note', 'טוען...'));
    box.appendChild(body);

    var loaded = false;
    box.addEventListener('toggle', function () {
      if (!box.open || loaded) return;
      loaded = true;
      Api.requirementDeliveries(r.id).then(function (data) {
        body.textContent = '';
        var rows  = data.deliveries || [];
        var rules = data.reminders || [];

        if (rules.length) {
          body.appendChild(el('h4', 'delivery-head', 'תזכורות'));
          var rl = el('ul', 'plain-list');
          rules.forEach(function (x) { rl.appendChild(reminderRow(x)); });
          body.appendChild(rl);
        }

        if (!rows.length) {
          body.appendChild(el('p', 'item-note', 'טרם נשלחה הודעה בדרישה הזאת.'));
          return;
        }
        body.appendChild(el('h4', 'delivery-head', 'משלוחים'));
        var ul = el('ul', 'plain-list');
        rows.forEach(function (d) { ul.appendChild(deliveryRow(d)); });
        body.appendChild(ul);
      }).catch(function (err) {
        body.textContent = '';
        body.appendChild(el('p', 'item-note',
          err.message || 'לא הצלחנו לטעון את היסטוריית המשלוח.'));
      });
    });
    return box;
  }

  /** שורת תזכורת.

      תזכורת מושהית היא המצב שחייב להיראות: הצוות מניח
      שהלקוח נרדף, ובפועל לא נשלח אליו דבר. עד כה השורה
      אמרה "תזכורת פעילה" רק כשהייתה פעילה, ומושהית לא
      הופיעה כלל - כלומר היא נראתה כאילו אין תזכורת. */
  function reminderRow(x) {
    var li = el('li', 'delivery-row' + (x.isPaused ? ' delivery-paused' : ''));

    li.appendChild(statusTag(x.isPaused
      ? { tag: 'tag-wait', mark: '⏸', text: 'מושהית' }
      : { tag: 'tag-ok',   mark: '↻', text: 'פעילה' }));

    li.appendChild(el('span', 'delivery-chan',
      CHANNEL_LABEL[x.channel] || x.channel));
    li.appendChild(el('span', 'delivery-when',
      'כל ' + (x.everyDays === 1 ? 'יום' : x.everyDays + ' ימים') +
      ' · בין ' + x.hoursFrom + ':00 ל-' + x.hoursTo + ':00'));

    if (x.isPaused) {
      li.appendChild(el('p', 'delivery-error',
        'התזכורת מושהית. הלקוח אינו מקבל תזכורות בדרישה הזאת.'));
    }
    return li;
  }

  function deliveryRow(d) {
    var st = DELIVERY_STATUS[d.status] ||
             { tag: 'tag-wait', mark: '?', text: d.status || 'לא ידוע' };
    var li = el('li', 'delivery-row' + (d.status === 'failed' ? ' delivery-failed' : ''));

    li.appendChild(statusTag(st));
    li.appendChild(el('span', 'delivery-chan',
      CHANNEL_LABEL[d.channel] || d.channel));
    if (d.to) li.appendChild(el('span', 'delivery-to num', d.to));

    var when = d.sentAt || d.createdAt;
    if (when) li.appendChild(el('span', 'delivery-when', stamp(when)));

    /* ההסבר בשורה משלה. זה מה שאומר לצוות מה לעשות עכשיו -
       מספר שגוי הוא פעולה אחרת ממספר שאינו בוואטסאפ.

       אוכמנית רק לכישלון אמיתי. גם "דולג" נושא הסבר, אבל
       הוא תוצאה תקינה ("הלקוח כבר קרא בפורטל"), וצביעה
       שלו באדום הייתה קוראת לתשומת לב שאינה נדרשת. */
    if (d.error) {
      li.appendChild(el('p', d.status === 'failed'
        ? 'delivery-error' : 'delivery-why', d.error));
    }
    return li;
  }

  function requirementActions(r) {
    var box = el('div', 'task-actions');

    var chan = document.createElement('select');
    chan.className = 'req-channel';
    chan.setAttribute('aria-label', 'ערוץ שליחה עבור ' + r.title);
    ['sms', 'whatsapp', 'email', 'portal'].forEach(function (c) {
      var o = el('option', null, CHANNEL_LABEL[c]);
      o.value = c;
      chan.appendChild(o);
    });
    box.appendChild(chan);

    var send = el('button', 'btn btn-outline btn-sm', 'שליחה ללקוח');
    send.type = 'button';
    send.setAttribute('aria-label', 'שליחת הדרישה ' + r.title);
    send.addEventListener('click', function () {
      send.disabled = true;
      Api.sendRequirement(r.id, chan.value)
        .then(function (res) {
          return refreshComms().then(function () {
            /* אין ספק מוגדר. כישלון אינו שגיאה אלא מצב ידוע,
               ולכן הוא נאמר במפורש ולא מוצג כתקלה. */
            toast(res.ok ? 'נרשם משלוח בערוץ ' + CHANNEL_LABEL[chan.value] + '.'
                         : 'המשלוח נרשם אך לא יצא: ' + (res.reason || 'אין ספק מוגדר.'));
          });
        })
        .catch(function (err) {
          send.disabled = false;
          toast(err.message || 'השליחה נכשלה.');
        });
    });
    box.appendChild(send);

    var remind = el('button', 'btn btn-outline btn-sm',
      r.activeReminders ? 'תזכורת פעילה' : 'תזכורת כל 3 ימים');
    remind.type = 'button';
    remind.disabled = !!r.activeReminders;
    remind.setAttribute('aria-label', 'הגדרת תזכורת לדרישה ' + r.title);
    remind.addEventListener('click', function () {
      remind.disabled = true;
      Api.createReminder(r.id, { every_days: 3, channel: chan.value })
        .then(refreshComms)
        .then(function () {
          toast('התזכורת נשמרה. היא תיעצר אוטומטית כשהדרישה תושלם. ' +
                'אין כרגע מנגנון שליחה אוטומטי - השליחה ידנית.');
        })
        .catch(function (err) {
          remind.disabled = false;
          toast(err.message || 'הגדרת התזכורת נכשלה.');
        });
    });
    box.appendChild(remind);

    box.appendChild(reqButton('סימון שהושלמה', 'btn-ok', r,
      function () { return Api.completeRequirement(r.id); },
      'הדרישה סומנה כהושלמה והתזכורות נעצרו.'));
    box.appendChild(reqButton('ביטול', 'btn-stop', r,
      function () { return Api.cancelRequirement(r.id); },
      'הדרישה בוטלה והתזכורות נעצרו.'));
    return box;
  }

  function reqButton(label, kind, r, action, okMessage) {
    var btn = el('button', 'btn ' + kind + ' btn-sm', label);
    btn.type = 'button';
    btn.setAttribute('aria-label', label + ' · ' + r.title);
    btn.addEventListener('click', function () {
      btn.disabled = true;
      action().then(refreshComms).then(function () { toast(okMessage); })
        .catch(function (err) {
          btn.disabled = false;
          toast(err.message || 'הפעולה נכשלה.');
        });
    });
    return btn;
  }

  /* ---- השיחה ----
     wasNew זוכר אילו הודעות היו חדשות כשנכנסנו לתיק, ומתאפס
     בפתיחת תיק אחר.

     בלעדיו התג נעלם לפני שאפשר לראות אותו: renderCase קורא
     ל-refreshComms, ו-onShow של לשונית "דרישות ותקשורת" קורא
     ל-loadConversation בנפרד. שניהם מסמנים נקרא, והרינדור השני
     כבר מקבל readAt מלא ומוחק את התג אחרי מילישניות ספורות -
     כלומר עורך הדין לעולם לא רואה איזו הודעה חדשה.

     "חדשה" פירושה עכשיו: חדשה מאז שפתחת את התיק. בכניסה הבאה
     היא כבר לא חדשה, וזה בדיוק מה שצריך. */

  var wasNew = {};

  function loadConversation() {
    if (!openId) return Promise.resolve();
    return Api.conversation(openId).then(function (data) {
      var thread = $('chatThread');
      thread.textContent = '';

      /* נרשם לפני הציור, כדי שגם הספירה וגם התגים יראו אותו מצב */
      data.messages.forEach(function (m) {
        if (m.direction === 'inbound' && !m.readAt) wasNew[m.id] = true;
      });

      var fresh = data.messages.filter(function (m) {
        return m.direction === 'inbound' && wasNew[m.id];
      }).length;

      $('chatUnread').textContent = fresh ? ' · ' + fresh + ' חדשות' : '';
      $('chatIntro').textContent = data.messages.length
        ? 'ההודעות בתיק, נכנסות ויוצאות.'
        : 'אין עדיין הודעות בתיק הזה.';

      data.messages.forEach(function (m) {
        var li = el('li', 'chat-msg chat-' + m.direction);
        var head = el('p', 'chat-head');
        head.appendChild(el('span', 'chat-who',
          m.direction === 'inbound' ? 'הלקוח' : (m.sender || 'המשרד')));
        head.appendChild(el('span', 'chat-when num', stamp(m.at)));
        head.appendChild(el('span', 'chat-chan', CHANNEL_LABEL[m.channel] || m.channel));
        if (m.direction === 'inbound' && wasNew[m.id]) {
          head.appendChild(statusTag({ tag: 'tag-warn', mark: '●', text: 'חדשה' }));
        }
        li.appendChild(head);
        li.appendChild(el('p', 'chat-body', m.body));
        if (m.requirementTitle) {
          li.appendChild(el('p', 'chat-link', 'בקשר ל: ' + m.requirementTitle));
        }
        thread.appendChild(li);
      });

      /* סימון נקרא רק כשהלשונית באמת מוצגת - אחרת "נקרא" היה
         נרשם על הודעות שאיש לא ראה. */
      if (caseNav.current() === 'comms') {
        data.messages.forEach(function (m) {
          if (m.direction === 'inbound' && !m.readAt) {
            Api.markConversationRead(m.id).catch(function () {});
          }
        });
      }
    }).catch(function (err) {
      $('chatIntro').textContent = err.message || 'לא הצלחנו לטעון את השיחה.';
    });
  }

  function refreshComms() {
    return loadRequirements().then(loadConversation);
  }

  /* ---- טופס דרישה חדשה ---- */

  var reqNewForm = $('reqNewForm');

  $('reqNew').addEventListener('click', function () {
    var opening = reqNewForm.hidden;
    reqNewForm.hidden = !opening;
    $('reqNew').setAttribute('aria-expanded', String(opening));
    if (opening) $('reqTitle').focus();
  });

  $('reqNewCancel').addEventListener('click', function () {
    reqNewForm.reset();
    reqNewForm.hidden = true;
    $('reqNew').setAttribute('aria-expanded', 'false');
    $('reqNew').focus();
  });

  reqNewForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var err = $('reqNewError');
    err.hidden = true;

    var title = $('reqTitle').value.trim();
    if (title.length < 2) {
      err.textContent = 'צריך כותרת לדרישה.';
      err.hidden = false;
      return $('reqTitle').focus();
    }

    /* נקרא לפני ה-reset. קריאה אחריו מחזירה את ברירת המחדל
       של ה-select ולא את מה שנבחר. */
    var kind = $('reqKind').value;

    Api.createRequirement(openId, {
      kind: kind,
      title: title,
      guidance: $('reqGuidance').value.trim() || null,
      due_at: $('reqDue').value || null,
      priority: $('reqPriority').value
    }).then(function () {
      reqNewForm.reset();
      reqNewForm.hidden = true;
      $('reqNew').setAttribute('aria-expanded', 'false');
      return refreshComms();
    }).then(function () {
      /* דרישת מסמך יוצרת גם שורת מסמך - אותה שורה שתופיע
         בקלסר. זה נאמר כדי שלא ייווצר רושם של כפילות. */
      toast(kind === 'document'
        ? 'הדרישה נוצרה, והמסמך נוסף לרשימת המסמכים של התיק.'
        : 'הדרישה נוצרה.');
      return renderCase();
    }).catch(function (e2) {
      err.textContent = e2.message || 'יצירת הדרישה נכשלה.';
      err.hidden = false;
      $('reqTitle').focus();
    });
  });

  $('chatForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var err = $('chatError');
    err.hidden = true;

    var body = $('chatBody').value.trim();
    if (!body) {
      err.textContent = 'אי אפשר לשלוח הודעה ריקה.';
      err.hidden = false;
      return $('chatBody').focus();
    }

    Api.sendConversation(openId, body)
      .then(function () {
        $('chatBody').value = '';
        return loadConversation();
      })
      .then(function () { toast('ההודעה נשלחה ללקוח.'); })
      .catch(function (e2) {
        err.textContent = e2.message || 'השליחה נכשלה.';
        err.hidden = false;
      });
  });


  /* ================= מצב התיק =================
     מסך שאפשר להבין ממנו את התיק בשניות. הוא אינו מחזיק נתון
     משלו: הכול נגזר מ-currentCase וממשימות התיק שכבר נטענו.
     מה שכבר בכותרת הקבועה אינו חוזר כאן. */

  var TASK_STATUS_LABEL = {
    'open': 'פתוחה', 'in_progress': 'בטיפול',
    'waiting_client': 'ממתין ללקוח'
  };

  /** המשימות הפתוחות של התיק, ממוינות כפי שהשרת החזיר. */
  function openTasksOf(tasks) {
    return (tasks || []).filter(function (t) {
      return t.status !== 'done' && t.status !== 'cancelled';
    });
  }

  function renderCaseState(file, tasks) {
    var open = openTasksOf(tasks);

    /* ---- שורה אחת: איפה התיק עומד ---- */
    var host = $('gapBody');
    host.textContent = '';

    var stage = el('p', 'state-line');
    if (file.currentStage) {
      stage.appendChild(el('span', 'state-num',
        pad2(file.currentStage) + '/' + pad2(file.totalStages || 8), true));
      stage.appendChild(el('span', 'state-stage', file.stageTitle || ''));
      if (file.stageEnteredAt) {
        stage.appendChild(el('span', 'state-since',
          'בשלב הזה מאז ' + stamp(file.stageEnteredAt).split(' בשעה')[0]));
      }
      if (file.isTerminal) {
        stage.appendChild(statusTag({ tag: 'tag-ok', mark: '✓',
                                      text: 'שלב מסיים' }));
      }
    } else {
      stage.appendChild(el('span', 'state-stage', 'טרם נרשם שלב בתיק.'));
    }
    host.appendChild(stage);

    /* ---- מה הלאה: שלושה דברים נפרדים ---- */
    var next = $('nextBody');
    next.textContent = '';

    /* 1. השלב הבא במסלול התביעה. */
    var options = file.stageOptions || [];
    var upcoming = null;
    for (var i = 0; i < options.length; i++) {
      if (options[i].position === (file.currentStage || 0) + 1) upcoming = options[i];
    }
    next.appendChild(nextCard('שלב בתביעה',
      file.isTerminal ? 'התיק הגיע לשלב המסיים.'
                      : (upcoming ? upcoming.title : 'אין שלב נוסף במסלול.'),
      null));

    /* 2. המשימה המשרדית הקרובה - מה שהמשרד צריך לעשות. */
    var task = null;
    open.forEach(function (t) {
      if (!t.isLegalDeadline && (!task || t.dueAt < task.dueAt)) task = t;
    });
    next.appendChild(nextCard('משימה משרדית',
      task ? task.title : 'אין משימה פתוחה.',
      task ? timeLeft(task) + ' · ' + (task.assignee || 'ללא אחראי') : null,
      task ? task.bucket : null));

    /* 3. המועד המשפטי המחייב הקרוב. במכוון שדה נפרד: מועד
          משפטי אינו משימה, והמערכת אינה קובעת אותו בעצמה. */
    var legal = null;
    open.forEach(function (t) {
      if (t.isLegalDeadline && (!legal || t.dueAt < legal.dueAt)) legal = t;
    });
    next.appendChild(nextCard('מועד משפטי מחייב',
      legal ? legal.title : 'אין מועד משפטי פתוח.',
      legal ? timeLeft(legal) + ' · אושר בידי ' + (legal.confirmedBy || '-') : null,
      legal ? legal.bucket : null));

    renderAttention2(file, open);
  }

  /** כרטיס אחד ב"מה הלאה". label הוא סוג הדבר, ולא כותרת כללית. */
  function nextCard(label, title, note, bucket) {
    var box = el('div', 'next-card' + (bucket ? ' b-' + bucket : ''));
    box.appendChild(el('p', 'next-label', label));
    box.appendChild(el('p', 'next-title', title));
    if (note) box.appendChild(el('p', 'next-note', note));
    return box;
  }

  /** "דורש תשומת לב" - צבירה מהמקורות, לא טבלה משלה. */
  function renderAttention2(file, open) {
    var list = $('attnBody');
    list.textContent = '';
    var items = [];

    open.forEach(function (t) {
      if (t.isOverdue) {
        items.push({ mark: '✗', tag: 'tag-overdue',
          text: (t.isLegalDeadline ? 'מועד משפטי באיחור' : 'משימה באיחור') +
                ': ' + t.title, note: timeLeft(t), go: 'tasks' });
      } else if (t.daysLeft <= 3) {
        /* קרוב = באמת קרוב. פריט שסומן קריטי אך מועדו רחוק הוא
           "בעדיפות קריטית", ולקרוא לו "קרוב" היה מטעה. */
        items.push({ mark: '!', tag: 'tag-stop',
          text: (t.isLegalDeadline ? 'מועד משפטי קרוב' : 'משימה דחופה') +
                ': ' + t.title, note: timeLeft(t), go: 'tasks' });
      } else if (t.priority === 'critical') {
        items.push({ mark: '!', tag: 'tag-warn',
          text: (t.isLegalDeadline ? 'מועד משפטי בעדיפות קריטית'
                                   : 'משימה בעדיפות קריטית') +
                ': ' + t.title, note: timeLeft(t), go: 'tasks' });
      }
    });

    var docs = file.documents || [];
    var waiting = docs.filter(function (d) { return d.status === 'pending_review'; });
    var missing = docs.filter(function (d) {
      return d.status === 'missing' || d.status === 'rejected';
    });

    if (waiting.length) {
      items.push({ mark: '●', tag: 'tag-warn',
        text: waiting.length === 1 ? 'מסמך אחד ממתין לבדיקה שלך'
                                   : waiting.length + ' מסמכים ממתינים לבדיקה שלך',
        note: waiting.map(function (d) { return d.name; }).join(' · '),
        go: 'docs' });
    }
    if (missing.length) {
      items.push({ mark: '!', tag: 'tag-wait',
        text: missing.length === 1 ? 'מסמך אחד חסר מהלקוח'
                                   : missing.length + ' מסמכים חסרים מהלקוח',
        note: missing.map(function (d) { return d.name; }).join(' · '),
        go: 'comms' });
    }

    $('attnCount').textContent = items.length ? ' · ' + items.length : '';

    if (!items.length) {
      list.appendChild(el('li', 'item-note',
        'אין כרגע דבר שדורש טיפול מיידי בתיק הזה.'));
      return;
    }

    /* המסך אמור להיקרא בשניות. חמישה פריטים הם הגבול שבו רשימה
       עדיין נסרקת במבט; השאר נספרים ומפנים ללשונית המלאה, ולכן
       שום דבר לא נעלם. */
    var CAP = 5;
    var rest = items.length - CAP;
    items.slice(0, CAP).forEach(function (it) {
      var li = el('li', 'attn-row');
      var main = el('div', 'attn-main');
      main.appendChild(statusTag({ tag: it.tag, mark: it.mark, text: it.note }));
      main.appendChild(el('p', 'attn-text', it.text));
      li.appendChild(main);

      var go = el('button', 'btn btn-outline btn-sm', 'מעבר');
      go.type = 'button';
      go.setAttribute('aria-label', 'מעבר ל' + CASE_VIEWS[it.go].title);
      go.addEventListener('click', function () { caseNav.show(it.go, true); });
      li.appendChild(go);
      list.appendChild(li);
    });

    if (rest > 0) {
      var more = el('li', 'attn-more');
      var btn = el('button', 'btn btn-outline btn-sm',
        'ועוד ' + rest + (rest === 1 ? ' פריט' : ' פריטים') + ' — למשימות');
      btn.type = 'button';
      btn.addEventListener('click', function () { caseNav.show('tasks', true); });
      more.appendChild(btn);
      list.appendChild(more);
    }
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }


  /** טוען את התיק מהשרת ומצייר. מוחזר Promise כדי שפעולות
      יוכלו להמתין לרענון לפני שהן מודיעות שהצליחו. */
  function renderCase() {
    return Api.officeCase(openId).then(function (file) {
      currentCase = file;

      $('caseClient').textContent = file.clientName;
      renderCaseHead(file);

      /* הפרטים יושבים בכותרת הקבועה. #caseMeta נשאר ריק בהצלחה
         ומשמש רק להודעת שגיאה, ולכן הוא מוסתר כשהוא ריק. */
      $('caseMeta').textContent = '';

      renderCaseMeta(file);
      $('binderLink').href = Api.officeBinderUrl(file.id);
      renderStage(file);
      renderDecisionForm(file);
      renderCatalog(file);
      renderReview(file);
      /* מצב התיק נגזר גם מהמשימות, ולכן הוא מחכה להן.
         אין כאן קריאה נוספת לשרת - אותה תשובה בדיוק. */
      renderCaseTasks().then(function (tasks) {
        renderCaseState(file, tasks);
      });
      refreshComms();
      renderLog(openId);
      /* הבאנר חייב להישאר גם כאן: מועד קריטי בתיק אחר לא
         אמור להיעלם רק כי נפתח תיק. */
      loadBanner();
    }).catch(function (err) {
      $('caseMeta').textContent = err.message || 'לא הצלחנו לטעון את התיק.';
    });
  }

  /* ---- פרטי התיק (23.10) ----
     מועד הוועדה, סטטוס, סניף, ואחראי - האחרון למנהל בלבד, כי
     איש צוות שמעביר תיק לאחר מאבד אליו גישה באותו רגע. */

  var cmStaffLoaded = false;

  /* datetime-local מצפה לשעון מקומי בלי אזור זמן. */
  function toLocalInput(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
           'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function renderCaseMeta(file) {
    $('cmError').hidden = true;
    $('cmHearing').value = toLocalInput(file.nextHearing);
    $('cmStatus').value  = file.status;
    $('cmBranch').value  = file.branch || '';

    if (!(staff && staff.role === 'admin')) return;
    $('cmAssigneeField').hidden = false;
    var fill = cmStaffLoaded ? Promise.resolve() : Api.officeStaff().then(function (res) {
      var sel = $('cmAssignee');
      sel.textContent = '';
      var none = el('option', null, 'בלי אחראי');
      none.value = '';
      sel.appendChild(none);
      res.staff.forEach(function (s) {
        var o = el('option', null, s.name);
        o.value = s.id;
        sel.appendChild(o);
      });
      cmStaffLoaded = true;
    });
    fill.then(function () { $('cmAssignee').value = file.assigneeId || ''; });
  }

  $('caseMetaForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var f = currentCase;
    if (!f) return;
    var errBox = $('cmError');
    errBox.hidden = true;

    /* רק מה שהשתנה, כדי שהיומן ירשום את מה שבאמת שונה. */
    var body = {};
    var hearing = $('cmHearing').value;
    if (hearing !== toLocalInput(f.nextHearing)) {
      if (hearing) body.next_hearing_at = new Date(hearing).toISOString();
      else body.clear_next_hearing = true;
    }
    if ($('cmStatus').value !== f.status) body.status = $('cmStatus').value;
    if ($('cmBranch').value.trim() !== (f.branch || '')) body.branch = $('cmBranch').value.trim();
    if (!$('cmAssigneeField').hidden && $('cmAssignee').value !== (f.assigneeId || '')) {
      if ($('cmAssignee').value) body.assigned_user_id = $('cmAssignee').value;
      else body.unassign = true;
    }
    if (!Object.keys(body).length) { announce('אין שינוי לשמור.'); return; }
    if (body.status && body.status.indexOf('closed') === 0 &&
        !confirm('לסגור את התיק? הוא יעבור לאזור "תיקים שהושלמו".')) return;

    Api.updateCase(f.id, body).then(function () {
      announce('פרטי התיק נשמרו.');
      return renderCase();
    }).catch(function (err) {
      errBox.textContent = err.message || 'השמירה נכשלה.';
      errBox.hidden = false;
    });
  });

  /* ---- מצב טכני: מה חוסם ומה חסר ---- */


  /* השלבים מגיעים מהשרת (stage_templates של סוג התביעה של התיק)
     ולא מקבוע מקומי. כך תיק נכות מעבודה מקבל את המסלול שלו ולא
     את זה של נכות כללית - הפער שתועד ב-"05 - אפיון מוצר". */
  function renderStage(file) {
    var stages = file.stageOptions || [];

    $('stageNow').textContent = file.currentStage
      ? 'כרגע: שלב ' + file.currentStage + ' מתוך ' + stages.length +
        (file.stageTitle ? ' - ' + file.stageTitle : '') + '.'
      : 'טרם נרשם שלב לתיק.';

    var sel = $('stageSelect');
    sel.textContent = '';

    stages.forEach(function (stage) {
      var opt = document.createElement('option');
      /* הערך הוא המזהה מהמסד, לא מספר סידורי. */
      opt.value = stage.id;
      opt.textContent = stage.position + '. ' + stage.title;
      if (stage.position === file.currentStage) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  $('stageSave').addEventListener('click', function () {
    var select = $('stageSelect');
    var stage  = select.options[select.selectedIndex];
    if (!stage || !stage.value) return;

    /* המזהה הוא stage_template_id מהשרת, לא מספר סידורי מקומי.
       השרת מוודא שהשלב שייך למסלול של התיק. */
    Api.setStage(openId, stage.value, null)
       .then(function () { return renderCase(); })
       .then(function () { toast('התיק עודכן ל' + stage.textContent + '.'); })
       .catch(function (err) { toast(err.message || 'עדכון השלב נכשל.'); });
  });


  var reqForm = $('reqForm');
  var reqErr  = $('reqError');

  reqForm.addEventListener('submit', function (e) {
    e.preventDefault();

    var name = $('reqName').value.trim();
    var note = $('reqNote').value.trim();

    reqErr.hidden = true;

    if (!name) return reqFail('צריך שם למסמך.', $('reqName'));
    if (note.length < 5) {
      return reqFail('ההנחיה קצרה מדי. בלי הנחיה ברורה הלקוח יעלה את המסמך הלא נכון.', $('reqNote'));
    }

    if (currentCase && currentCase.documents.some(function (d) { return d.name === name; })) {
      return reqFail('המסמך "' + name + '" כבר קיים בתיק.', $('reqName'));
    }

    var templateId = pickedTemplate && pickedTemplate.name === name ? pickedTemplate.id : null;
    Api.addDocument(openId, name, note, $('reqRequired').checked, templateId)
       .then(function () { return renderCase(); })
       .then(function () { toast('הדרישה נוספה והלקוח יראה אותה.'); })
       .catch(function (err) { toast(err.message || 'הוספת הדרישה נכשלה.'); });

    reqForm.reset();
    pickedTemplate = null;
    $('reqRequired').checked = true;
  });

  function reqFail(text, focusOn) {
    reqErr.textContent = text;
    reqErr.hidden = false;
    focusOn.focus();
  }

  /* ---- בדיקת מסמכים ---- */

  /* המפתחות הם ערכי המסד (pending_review עם קו תחתון), כפי
     שממשק הניהול מקבל אותם מ-/api/office. עד 13.09 הם היו
     הערכים של data.js עם מקף. */
  var REVIEW_STATUS = {
    'approved':       { tag: 'tag-ok',   mark: '✓', text: 'אושר' },
    'pending_review': { tag: 'tag-warn', mark: '●', text: 'ממתין לבדיקה' },
    'missing':        { tag: 'tag-wait', mark: '!', text: 'הלקוח עוד לא העלה' },
    'rejected':       { tag: 'tag-stop', mark: '✗', text: 'נדחה - הלקוח התבקש להעלות מחדש' },
    'cancelled':      { tag: 'tag-wait', mark: '–', text: 'הדרישה נסגרה' }
  };

  function reviewStatus(value) {
    return REVIEW_STATUS[value] ||
           { tag: 'tag-wait', mark: '?', text: value || 'לא ידוע' };
  }

  /* ================= לקוחות =================
     קריאה בלבד. תעודת הזהות אינה מוחזרת מהשרת כלל - היא
     שמורה מוצפנת ומשמשת כמפתח ההתחברות של הלקוח, ואין לה
     שום שימוש במסך רשימה. */

  var clientQuery = '';
  var clientTimer = null;

  function loadClients() {
    var list = $('clientList');
    if (!list) return Promise.resolve();

    return Api.officeClients(clientQuery).then(function (data) {
      var rows  = data.clients;
      var intro = $('clientsIntro');
      if (intro) {
        intro.textContent = !rows.length
          ? (clientQuery ? 'אין לקוח שתואם את החיפוש.' : 'אין עדיין לקוחות במשרד.')
          : (rows.length === 1 ? 'לקוח אחד' : rows.length + ' לקוחות') + '.';
      }

      list.textContent = '';
      if (!rows.length) {
        list.appendChild(el('li', 'item-note',
          clientQuery ? 'אפשר לנקות את החיפוש כדי לראות את כולם.'
                      : 'לקוח נוצר היום דרך פתיחת תיק.'));
        return;
      }
      rows.forEach(function (c) { list.appendChild(clientRow(c)); });
    }).catch(function (err) {
      list.textContent = '';
      list.appendChild(el('li', 'item-note',
        err.message || 'לא הצלחנו לטעון את רשימת הלקוחות.'));
    });
  }

  /* חיפוש עם השהיה: הקלדה מלאה אינה שולחת בקשה לכל תו.

     ההאזנה נרשמת בהגנה - #clientSearch הוא אלמנט חדש, ואם
     הוא ייעלם מה-HTML בעתיד, הרישום ברמת המודול היה מפיל
     את כל מה שמתחתיו ב-IIFE. */
  var clientSearchBox = $('clientSearch');
  if (clientSearchBox) {
    clientSearchBox.addEventListener('input', function () {
      var value = clientSearchBox.value.trim();
      if (clientTimer) clearTimeout(clientTimer);
      clientTimer = setTimeout(function () {
        clientQuery = value.length >= 2 ? value : '';
        loadClients();
      }, 250);
    });
  }

  function clientRow(c) {
    var li = el('li', 'client-row');

    li.appendChild(el('h3', 'client-name', c.name));

    var meta = el('p', 'client-meta');
    if (c.phone) meta.appendChild(el('span', 'num', c.phone));
    if (c.email) meta.appendChild(el('span', null, c.email));
    if (c.status !== 'active') meta.appendChild(el('span', 'client-off', 'מושבת'));
    if (meta.childNodes.length) li.appendChild(meta);

    /* שני מספרים ולא אחד: "שלושה תיקים" ו"אחד מהם פעיל"
       הם שתי עובדות שונות, ואיחוד שלהן מסתיר את השנייה. */
    var n = el('p', 'client-cases');
    n.appendChild(el('span', null,
      c.totalCases === 1 ? 'תיק אחד' : c.totalCases + ' תיקים'));
    n.appendChild(el('span', null,
      c.activeCases === 0 ? 'אין תיק פעיל'
        : c.activeCases === 1 ? 'אחד פעיל' : c.activeCases + ' פעילים'));
    li.appendChild(n);

    li.appendChild(clientEditor(c));
    return li;
  }

  /* עריכת פרטי קשר וסטטוס (23.10). ת"ז אינה כאן: היא מפתח
     ההתחברות של הלקוח, ושינוי שלה הוא החלפת זהות ולא עריכה. */
  function clientEditor(c) {
    var wrap = el('div', 'client-edit');
    var open = el('button', 'btn btn-outline btn-sm', 'עריכת פרטים');
    open.type = 'button';
    open.setAttribute('aria-expanded', 'false');
    wrap.appendChild(open);

    var form = el('form', 'client-edit-form');
    form.hidden = true;
    form.noValidate = true;
    var uid = 'ce' + c.id.slice(0, 8);

    function field(label, id, value, type) {
      var f = el('div', 'field');
      var l = el('label', null, label);
      l.htmlFor = uid + id;
      var input = el('input');
      input.id = uid + id;
      input.type = type || 'text';
      input.value = value || '';
      if (type === 'tel' || type === 'email') input.dir = 'ltr';
      f.appendChild(l);
      f.appendChild(input);
      form.appendChild(f);
      return input;
    }
    var name  = field('שם מלא', 'n', c.name);
    var phone = field('טלפון נייד', 'p', c.phone, 'tel');
    var email = field('אימייל', 'e', c.email, 'email');

    var st = el('div', 'field');
    var stl = el('label', null, 'גישה לאתר');
    stl.htmlFor = uid + 's';
    var sel = el('select');
    sel.id = uid + 's';
    [['active', 'פעילה'], ['disabled', 'מושבתת - הלקוח לא יוכל להיכנס']].forEach(function (o) {
      var opt = el('option', null, o[1]);
      opt.value = o[0];
      if (c.status === o[0]) opt.selected = true;
      sel.appendChild(opt);
    });
    st.appendChild(stl);
    st.appendChild(sel);
    form.appendChild(st);

    var err = el('p', 'alert alert-error');
    err.setAttribute('role', 'alert');
    err.hidden = true;
    form.appendChild(err);

    var save = el('button', 'btn btn-primary btn-sm', 'שמירה');
    save.type = 'submit';
    form.appendChild(save);
    wrap.appendChild(form);

    open.addEventListener('click', function () {
      form.hidden = !form.hidden;
      open.setAttribute('aria-expanded', form.hidden ? 'false' : 'true');
      if (!form.hidden) name.focus();
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      err.hidden = true;
      /* רק מה שהשתנה נשלח - והיומן ירשום בדיוק את השדות האלה. */
      var body = {};
      if (name.value.trim() !== (c.name || ''))   body.full_name = name.value.trim();
      if (phone.value.trim() !== (c.phone || '')) body.phone = phone.value.trim();
      if (email.value.trim() !== (c.email || '')) body.email = email.value.trim();
      if (sel.value !== c.status)                 body.status = sel.value;
      if (!Object.keys(body).length) { form.hidden = true; return; }
      if (body.status === 'disabled' &&
          !confirm('להשבית את הגישה של ' + c.name + ' לאתר? הוא ינותק מיד.')) return;

      Api.updateClient(c.id, body).then(function () {
        announce('פרטי הלקוח עודכנו.');
        return loadClients();
      }).catch(function (x) {
        err.textContent = x.message || 'העדכון נכשל.';
        err.hidden = false;
      });
    });

    return wrap;
  }


  /* ================= הקטלוגים =================
     סוגי תביעה, מסלולי השלבים, קטלוג המסמכים וסוגי המשימות.

     הם כבר מניעים התנהגות: המסלול קובע מה הלקוח רואה
     ב"מפת ההליך", והקטלוג קובע מה נדרש ממנו. עד כה לא
     הייתה שום דרך לראות אותם מהממשק, וכל שינוי חייב גישה
     ישירה למסד. */

  $('autoDocs').addEventListener('change', function () {
    var box = $('autoDocs');
    var on = box.checked;
    if (!on && !confirm('לכבות? כל מסמך שיועלה יחכה לבדיקת אדם.')) { box.checked = true; return; }
    Api.setAutoDocuments(on).then(function () {
      announce(on ? 'אישור ודחייה אוטומטיים הופעלו.' : 'אישור ודחייה אוטומטיים כובו.');
    }).catch(function (err) {
      box.checked = !on;
      announce(err.message || 'השינוי לא נשמר.');
    });
  });

  function loadCatalogs() {
    var host = $('catalogBody');
    if (!host) return Promise.resolve();

    host.textContent = '';
    host.appendChild(el('p', 'item-note', 'טוען...'));

    return Api.officeCatalogs().then(function (data) {
      host.textContent = '';

      var intro = $('catalogIntro');
      if (intro) {
        intro.textContent = data.claimTypes.length +
          ' סוגי תביעה · ' + data.taskTypes.length + ' סוגי משימה.';
      }

      data.claimTypes.forEach(function (t) {
        host.appendChild(claimTypeBlock(t));
      });

      host.appendChild(taskTypesBlock(data.taskTypes));

      if (!data.editable) host.appendChild(catalogGap());

      var auto = $('autoDocs');
      auto.checked  = !!data.autoDocuments;
      auto.disabled = !(staff && staff.role === 'admin');
    }).catch(function (err) {
      host.textContent = '';
      host.appendChild(el('p', 'item-note',
        err.message || 'לא הצלחנו לטעון את הקטלוגים.'));
    });
  }

  function claimTypeBlock(t) {
    var sec = el('section', 'block');

    var head = el('div', 'catalog-head');
    var h2 = el('h2', null, t.name);
    head.appendChild(h2);
    var meta = el('p', 'item-note');
    meta.appendChild(el('span', null,
      t.cases === 1 ? 'תיק אחד' : t.cases + ' תיקים'));
    if (!t.active) meta.appendChild(el('span', 'client-off', 'לא פעיל'));
    head.appendChild(meta);
    sec.appendChild(head);

    sec.appendChild(el('h3', null, 'מסלול השלבים'));
    if (!t.stages.length) {
      sec.appendChild(el('p', 'item-note', 'לא הוגדר מסלול לסוג הזה.'));
    } else {
      var ol = el('ol', 'catalog-stages');
      t.stages.forEach(function (st) {
        var li = el('li');
        li.appendChild(el('span', 'catalog-n num', pad2(st.position)));
        var body = el('div');
        var title = el('p', 'catalog-title', st.title);
        if (st.isTerminal) title.appendChild(el('span', 'catalog-flag', 'שלב סיום'));
        body.appendChild(title);
        if (st.desc) body.appendChild(el('p', 'item-note', st.desc));
        li.appendChild(body);
        ol.appendChild(li);
      });
      sec.appendChild(ol);
    }

    sec.appendChild(el('h3', null, 'קטלוג המסמכים'));
    if (!t.documents.length) {
      sec.appendChild(el('p', 'item-note',
        'לא הוגדר קטלוג מסמכים לסוג הזה. תיק חדש ייפתח בלי דרישות.'));
    } else {
      var ul = el('ul', 'catalog-docs');
      t.documents.forEach(function (d) {
        var li = el('li');
        li.appendChild(el('span', 'catalog-title',
          d.name + (d.required ? '' : ' (לא חובה)')));
        if (d.guidance) li.appendChild(el('span', 'item-note', d.guidance));
        ul.appendChild(li);
      });
      sec.appendChild(ul);
    }

    return sec;
  }

  function taskTypesBlock(types) {
    var sec = el('section', 'block');
    sec.appendChild(el('h2', null, 'סוגי משימה'));
    if (!types.length) {
      sec.appendChild(el('p', 'item-note', 'לא הוגדרו סוגי משימה.'));
      return sec;
    }
    var ul = el('ul', 'catalog-tasks');
    types.forEach(function (t) {
      var li = el('li');
      li.appendChild(el('span', 'catalog-title', t.name));
      if (!t.active) li.appendChild(el('span', 'client-off', 'לא פעיל'));
      ul.appendChild(li);
    });
    sec.appendChild(ul);
    return sec;
  }

  /** מה שאין: עריכה מהממשק. נאמר, ולא מוסתר מאחורי מסך
      שנראה שלם. */
  function catalogGap() {
    var p = el('p', 'catalog-gap');
    p.textContent = 'הקטלוגים מוצגים לקריאה בלבד. עריכה מהממשק ' +
      'טרם נבנתה - שינוי משפיע על תיקים חיים, ולכן הוא דורש ' +
      'החלטה על מה קורה לתיק שכבר רץ במסלול הישן. בינתיים ' +
      'השינוי נעשה במסד.';
    return p;
  }


  /* ================= תיקים שהושלמו =================
     התוצאה מוצגת מההחלטה שכבר רשומה. שכר טרחה אינו קיים
     במסד - אין טבלה, אין עמודה, ואין דרך לגזור אותו - ולכן
     הוא נאמר כחסר ואינו מומצא. */

  /* התוויות נגזרות מ-OUTCOMES ולא נכתבות מחדש. אוצר המילים
     האמיתי הוא below-threshold / grant / pension / rejected -
     אותו אחד שהסכמה אוכפת ושהטופס משתמש בו. מפה שנייה הייתה
     יכולה להיפרד ממנו בשקט. */
  function outcomeLabel(code) {
    for (var i = 0; i < OUTCOMES.length; i++) {
      if (OUTCOMES[i][0] === code) return OUTCOMES[i][1];
    }
    return 'התקבלה החלטה';
  }

  /* שני מצבי סגירה, והם נושאים את התוצאה גם בלי החלטה רשומה. */
  var CLOSED_LABEL = {
    'closed_accepted': 'הסתיים בקבלה',
    'closed_rejected': 'הסתיים בדחייה'
  };

  function loadClosed() {
    var list = $('closedList');
    if (!list) return Promise.resolve();

    return Api.officeClosedCases().then(function (data) {
      var rows  = data.cases;
      var intro = $('closedIntro');
      if (intro) {
        intro.textContent = !rows.length
          ? 'אין עדיין תיק שהסתיים.'
          : (rows.length === 1 ? 'תיק אחד הסתיים' : rows.length + ' תיקים הסתיימו') + '.';
      }

      list.textContent = '';
      if (!rows.length) {
        list.appendChild(el('li', 'item-note',
          'תיק עובר למצב "סגור" כשהמשרד מסמן זאת. כרגע אין ' +
          'במערכת נתיב לסגירת תיק מהממשק, ולכן הרשימה ריקה ' +
          'גם אם בפועל הסתיימו תיקים.'));
      } else {
        rows.forEach(function (c) { list.appendChild(closedRow(c)); });
      }

      renderFeesGap(data.feesAvailable);
    }).catch(function (err) {
      list.textContent = '';
      list.appendChild(el('li', 'item-note',
        err.message || 'לא הצלחנו לטעון את התיקים שהושלמו.'));
    });
  }

  function closedRow(c) {
    var li = el('li', 'closed-row');

    li.appendChild(el('h3', 'closed-name', c.clientName));

    var meta = el('p', 'closed-meta');
    meta.appendChild(el('span', 'num', c.caseNumber));
    if (c.claimType) meta.appendChild(el('span', null, c.claimType));
    /* הסטטוס נאמר גם כשיש החלטה: הוא התשובה לשאלה "איך
       התיק נסגר", וההחלטה היא התשובה ל"מה נקבע". */
    if (CLOSED_LABEL[c.status]) {
      meta.appendChild(el('span', 'closed-how', CLOSED_LABEL[c.status]));
    }
    li.appendChild(meta);

    if (c.decision) {
      var d = el('p', 'closed-outcome');
      d.appendChild(el('span', null, outcomeLabel(c.decision.outcome)));
      /* אחוזים רק כשיש להם מה לומר. בתביעה שנדחתה "0%" אינו
         נתון אלא היעדר נתון, והוא קורא כאילו נקבע משהו. */
      if (c.decision.percent != null && c.decision.outcome !== 'rejected') {
        d.appendChild(el('span', 'num', c.decision.percent + '%'));
      }
      if (c.decision.permanent) d.appendChild(el('span', null, 'נכות קבועה'));
      d.appendChild(el('span', 'num', formatDate(c.decision.date)));
      li.appendChild(d);
    } else {
      li.appendChild(el('p', 'item-note',
        'התיק סגור אך לא נרשמה לו החלטה.'));
    }

    var go = el('button', 'btn btn-outline btn-sm', 'פתיחת התיק ←');
    go.type = 'button';
    go.setAttribute('aria-label', 'פתיחת התיק ' + c.caseNumber);
    go.addEventListener('click', function () { openCase(c.id, 'state'); });
    li.appendChild(go);

    return li;
  }

  function renderFeesGap(available) {
    var host = $('feesGap');
    if (!host) return;
    host.textContent = '';
    if (available) return;

    host.appendChild(el('h2', null, 'שכר טרחה'));
    host.appendChild(el('p', 'catalog-gap',
      'אין במערכת מודל שכר טרחה. לא טבלה, לא עמודה, ואין נתון ' +
      'קיים שאפשר לגזור ממנו סכום. המסך אינו מציג מספר משוער ' +
      'במכוון - נתון כספי שגוי גרוע מנתון חסר. הוספת המודל ' +
      'דורשת החלטה על שיטת החישוב, על מע"מ ועל מה קורה בתיק ' +
      'שנדחה.'));
  }


  /* ================= קלסר המסמכים =================
     מבט רוחבי על כל מסמכי המשרד, חוצה תיקים.

     עד כה מסמך היה נגיש דרך התיק בלבד, ולכן השאלה "מה
     ממתין לבדיקה השבוע" חייבה לפתוח תיקים אחד אחד - ובפועל
     איש לא שאל אותה.

     המונים מגיעים מהשרת ולא מספירה של הדף שהוחזר. אחרת
     השבב היה אומר "8 ממתינים" כשיש 40 והרשימה נחתכה. */

  var BINDER_LABEL = {
    'pending_review': 'ממתינים לבדיקה',
    'missing':        'הלקוח טרם העלה',
    'rejected':       'נדחו',
    'approved':       'אושרו',
    'cancelled':      'דרישות שנסגרו'
  };
  var BINDER_ORDER = ['pending_review', 'missing', 'rejected',
                      'approved', 'cancelled'];

  /* ברירת המחדל היא העבודה הפתוחה, ולא הכול. מסמך שאושר
     אינו משימה, והוא מסתיר את מה שכן. */
  var binderFilter = 'pending_review';

  /* ---- הגיע במייל (23.10) ----
     כל פריט: הקובץ, ממי ומתי, התיק שהמערכת מציעה, ובחירת דרישה.
     בלי תיק מוצע (רק מנהל רואה כאלה) - בוחרים קודם תיק. */

  function loadMailbox() {
    var block = $('mailboxBlock');
    return Api.mailbox().then(function (data) {
      var items = data.items;
      block.hidden = !items.length;
      if (!items.length) return;
      $('mailboxIntro').textContent = (items.length === 1 ? 'קובץ אחד' : items.length + ' קבצים') +
        ' מחכים לשיוך. ההתאמה לתיק היא הצעה לפי כתובת השולח - כדאי לוודא.';
      var list = $('mailboxList');
      list.textContent = '';
      items.forEach(function (it) { list.appendChild(mailboxRow(it)); });
    }).catch(function () { block.hidden = true; });
  }

  function mailboxRow(it) {
    var li = el('li', 'mailbox-row');
    li.appendChild(el('h3', 'client-name', it.name || 'קובץ'));
    var meta = el('p', 'client-meta');
    meta.appendChild(el('span', null, 'התקבל ' + formatDate(it.at)));
    if (it.from) meta.appendChild(el('span', null, 'מאת ' + it.from));
    meta.appendChild(el('span', null, it.caseNumber
      ? 'מוצע: ' + it.clientName + ' · ' + it.caseNumber
      : 'לא זוהה תיק'));
    li.appendChild(meta);

    if (it.ready) {
      var open = el('a', 'btn btn-outline btn-sm', 'צפייה בקובץ');
      open.href = Api.mailboxFileUrl(it.id);
      open.setAttribute('download', it.name || '');
      li.appendChild(open);
    } else {
      li.appendChild(el('span', 'file-blocked', 'ממתין לסריקת אבטחה.'));
    }

    var uid = 'mb' + it.id.slice(0, 8);
    var caseField = el('div', 'field');
    var cl = el('label', null, 'תיק');
    cl.htmlFor = uid + 'c';
    var caseSel = el('select');
    caseSel.id = uid + 'c';
    caseField.appendChild(cl);
    caseField.appendChild(caseSel);

    var docField = el('div', 'field');
    var dl = el('label', null, 'לאיזו דרישה בתיק');
    dl.htmlFor = uid + 'd';
    var docSel = el('select');
    docSel.id = uid + 'd';
    docField.appendChild(dl);
    docField.appendChild(docSel);

    var err = el('p', 'alert alert-error');
    err.setAttribute('role', 'alert');
    err.hidden = true;

    function fillDocs(caseId) {
      docSel.textContent = '';
      if (!caseId) return;
      Api.officeCase(caseId).then(function (file) {
        file.documents.filter(function (d) { return d.status !== 'cancelled'; })
          .forEach(function (d) {
            var o = el('option', null, d.name + (d.status === 'approved' ? ' (כבר אושר)' : ''));
            o.value = d.id;
            docSel.appendChild(o);
          });
      });
    }

    Api.officeCases().then(function (data) {
      var none = el('option', null, 'בחר תיק');
      none.value = '';
      caseSel.appendChild(none);
      data.cases.forEach(function (c) {
        var o = el('option', null, c.clientName + ' · ' + c.caseNumber);
        o.value = c.id;
        if (c.id === it.caseId) o.selected = true;
        caseSel.appendChild(o);
      });
      fillDocs(caseSel.value);
    });
    caseSel.addEventListener('change', function () { fillDocs(caseSel.value); });

    li.appendChild(caseField);
    li.appendChild(docField);
    li.appendChild(err);

    var acts = el('div', 'binder-acts');
    var go = el('button', 'btn btn-primary btn-sm', 'שיוך');
    go.type = 'button';
    go.addEventListener('click', function () {
      err.hidden = true;
      if (!docSel.value) { err.textContent = 'צריך לבחור תיק ודרישה.'; err.hidden = false; return; }
      Api.mailboxAssign(it.id, docSel.value).then(function () {
        announce('הקובץ שויך ונכנס לבדיקה.');
        return Promise.all([loadMailbox(), loadBinder()]);
      }).catch(function (x) { err.textContent = x.message || 'השיוך נכשל.'; err.hidden = false; });
    });
    var drop = el('button', 'btn btn-quiet btn-sm', 'לא רלוונטי - מחיקה');
    drop.type = 'button';
    drop.addEventListener('click', function () {
      if (!confirm('למחוק את הקובץ? לא יהיה אפשר לשחזר אותו.')) return;
      Api.mailboxDiscard(it.id).then(function () {
        announce('הקובץ נמחק.');
        return loadMailbox();
      }).catch(function (x) { err.textContent = x.message || 'המחיקה נכשלה.'; err.hidden = false; });
    });
    acts.appendChild(go);
    acts.appendChild(drop);
    li.appendChild(acts);
    return li;
  }

  function loadBinder() {
    loadMailbox();
    var list  = $('binderList');
    var intro = $('binderIntro');
    if (!list) return Promise.resolve();

    list.textContent = '';
    list.appendChild(el('li', 'item-note', 'טוען...'));

    return Api.officeDocuments(binderFilter, 300).then(function (data) {
      renderBinderChips(data.counts, data.total);
      renderBinderList(data, list, intro);
    }).catch(function (err) {
      list.textContent = '';
      list.appendChild(el('li', 'item-note',
        err.message || 'לא הצלחנו לטעון את הקלסר.'));
    });
  }

  function renderBinderChips(counts, total) {
    var wrap = $('binderChips');
    if (!wrap) return;
    wrap.textContent = '';

    /* "הכול" ראשון, ואז מצב אחד לכל שבב. אפס נשאר לחיץ
       אבל שקט - הוא אומר "אין כאן כלום", לא "אין כזה דבר". */
    addBinderChip(wrap, '', 'הכול', total);
    BINDER_ORDER.forEach(function (st) {
      addBinderChip(wrap, st, BINDER_LABEL[st], counts[st] || 0);
    });
  }

  function addBinderChip(wrap, value, label, n) {
    var on  = binderFilter === value;
    var b   = el('button', 'chip' + (n ? '' : ' chip-zero'));
    b.type  = 'button';
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.appendChild(el('span', null, label));
    b.appendChild(el('span', 'chip-n', String(n)));
    b.addEventListener('click', function () {
      if (binderFilter === value) return;
      binderFilter = value;
      loadBinder();
    });
    wrap.appendChild(b);
  }

  function renderBinderList(data, list, intro) {
    var docs = data.documents;

    if (intro) {
      intro.textContent = !docs.length
        ? 'אין מסמכים במצב הזה.'
        : (docs.length === 1 ? 'מסמך אחד' : docs.length + ' מסמכים') +
          (data.truncated ? ' (מוצגים הראשונים)' : '') + '.';
    }

    list.textContent = '';
    if (!docs.length) {
      list.appendChild(el('li', 'item-note',
        'אין מסמכים במצב הזה. אפשר לעבור לשבב אחר.'));
      return;
    }

    docs.forEach(function (doc) { list.appendChild(binderRow(doc)); });
  }

  /** שורת מסמך בקלסר.
      שלוש רמות: מה המסמך · של מי ובאיזה תיק · מה אפשר לעשות. */
  function binderRow(doc) {
    var s  = reviewStatus(doc.status);
    var li = el('li', 'binder-row');

    var tag = el('span', 'tag ' + s.tag);
    tag.appendChild(el('span', null, s.mark, true));
    tag.appendChild(document.createTextNode(s.text));
    li.appendChild(tag);

    li.appendChild(el('h3', 'binder-name',
      doc.name + (doc.required ? '' : ' (לא חובה)')));

    var who = el('p', 'binder-who');
    who.appendChild(el('span', null, doc.clientName));
    who.appendChild(el('span', 'num', doc.caseNumber));
    if (doc.claimType) who.appendChild(el('span', null, doc.claimType));
    li.appendChild(who);

    if (doc.status === 'rejected' && doc.rejectReason) {
      li.appendChild(el('p', 'reject-note',
        'סיבת הדחייה שנמסרה ללקוח: ' + doc.rejectReason));
    }

    var acts = el('div', 'binder-acts');
    if (doc.file) acts.appendChild(fileLink(doc.id, doc.file));

    /* פתיחת התיק בלשונית המסמכים. שם יושבים כפתורי האישור
       והדחייה - הם לא משוכפלים לכאן, כדי שלא יהיו שני
       מקומות שמבצעים את אותה פעולה. */
    var go = el('button', 'btn btn-outline btn-sm', 'פתיחת התיק ←');
    go.type = 'button';
    go.setAttribute('aria-label', 'פתיחת התיק ' + doc.caseNumber +
                                  ' בלשונית המסמכים');
    go.addEventListener('click', function () { openCase(doc.caseId, 'docs'); });
    acts.appendChild(go);

    li.appendChild(acts);
    return li;
  }

  /** קישור לקובץ, או אמירה מפורשת למה אי אפשר לפתוח אותו.

      סריקה שטרם הסתיימה אינה כישלון ואינה הדבקה, ושלושתם
      אינם אותו מצב. שורה שאומרת רק "לא זמין" שולחת את הצוות
      לנחש. */
  function fileLink(documentId, f) {
    if (f.ready) {
      var a = el('a', 'btn btn-outline btn-sm', 'פתיחת הקובץ');
      a.href = Api.officeFileUrl(documentId, f.id);
      a.setAttribute('download', f.name || '');
      a.setAttribute('aria-label', 'הורדת הקובץ ' + (f.name || 'שהלקוח העלה'));
      if (!f.clean) return a;
      /* 23.10: עותק נקי - מיושר, בגווני אפור, PDF אחד (api_binder.py) */
      var wrap = el('span', 'file-links');
      wrap.appendChild(a);
      var c = el('a', 'btn btn-outline btn-sm', 'PDF נקי');
      c.href = Api.officeCleanPdfUrl(documentId, f.id);
      c.setAttribute('download', '');
      c.setAttribute('aria-label', 'הורדת עותק נקי של ' + (f.name || 'הקובץ'));
      wrap.appendChild(c);
      return wrap;
    }
    var why = f.scan === 'infected'
      ? 'הקובץ נמצא נגוע בסריקה ואינו ניתן לפתיחה.'
      : f.scan === 'failed'
        ? 'סריקת האבטחה נכשלה. הקובץ אינו ניתן לפתיחה.'
        : 'הקובץ ממתין לסריקת אבטחה ויהיה זמין בסיומה.';
    return el('span', 'file-blocked', why);
  }


  /** גודל קובץ בשפה של אדם. */
  function fileSize(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return bytes + ' בייט';
    var kb = bytes / 1024;
    if (kb < 1024) return Math.round(kb) + ' KB';
    return (Math.round(kb / 102.4) / 10) + ' MB';
  }

  function renderReview(file) {
    // מה שממתין לבדיקה קודם - זו העבודה הפתוחה של הצוות
    var order = { 'pending_review': 0, 'rejected': 1, 'missing': 2,
                  'approved': 3, 'cancelled': 4 };
    var docs  = file.documents.slice().sort(function (a, b) {
      return order[a.status] - order[b.status];
    });

    var waiting = docs.filter(function (d) { return d.status === 'pending_review'; }).length;
    $('reviewIntro').textContent = waiting === 0
      ? 'אין מסמכים שממתינים לבדיקה בתיק הזה.'
      : (waiting === 1 ? 'מסמך אחד ממתין' : waiting + ' מסמכים ממתינים') + ' לבדיקה שלך.';

    var list = $('reviewList');
    list.textContent = '';

    docs.forEach(function (doc) {
      var s  = reviewStatus(doc.status);
      var li = el('li');

      var tag = el('span', 'tag ' + s.tag);
      tag.appendChild(el('span', null, s.mark, true));
      tag.appendChild(document.createTextNode(s.text));
      li.appendChild(tag);
      /* 23.10: החלטה שהמערכת קיבלה לבד (doc_decision.py). גלויה,
         ואפשר להפוך אותה בכפתורי האישור והדחייה הרגילים. */
      if (doc.auto) {
        li.appendChild(el('span', 'tag tag-auto',
          doc.auto === 'approved' ? 'אוטומטי · אפשר לבטל' : 'אוטומטי · לא קריא'));
      }

      li.appendChild(el('h3', null, doc.name + (doc.required ? '' : ' (לא חובה)')));
      li.appendChild(el('p', 'item-note', doc.note));

      /* הקבצים שהלקוח העלה.

         עד 27.09 השורה כאן בדקה doc.file - שדה שהשרת מעולם
         לא החזיר. כלומר עורך הדין התבקש לאשר או לדחות מסמך
         בלי לראות את שם הקובץ ובלי שום דרך לפתוח אותו.
         הביקורת הייתה עיוורת. */
      (doc.files || []).forEach(function (f) {
        var row = el('div', 'doc-file');
        var name = el('span', 'file-name', f.name || 'קובץ ללא שם');
        row.appendChild(name);
        if (f.at) row.appendChild(el('span', 'file-when num', formatDate(f.at)));
        if (f.size) row.appendChild(el('span', 'file-size', fileSize(f.size)));
        row.appendChild(fileLink(doc.id, f));
        li.appendChild(row);
        /* סיווג אוטומטי (שלב 4): רק למי שמורשה לתוכן רפואי, ורק לקובץ
           שעבר סריקה. השרת אוכף את שניהם בעצמו. */
        if (staff && staff.canViewMedical && f.ready) {
          li.appendChild(classificationPanel(doc, f));
        }
      });
      if (doc.status === 'rejected' && doc.rejectReason) {
        li.appendChild(el('p', 'reject-note', 'סיבת הדחייה שנמסרה ללקוח: ' + doc.rejectReason));
      }
      if (doc.status === 'pending_review') {
        li.appendChild(reviewControls(doc));
      }

      /* סגירת דרישה שהלקוח טרם מילא. השורה נשארת במסד עם סטטוס
         cancelled - מחיקה הייתה מוחקת בקסקייד גם קבצים שכבר
         הועלו תחתיה. */
      if (doc.status === 'missing' || doc.status === 'rejected') {
        var cancel = el('button', 'btn btn-outline btn-sm doc-actions', 'סגירת הדרישה');
        cancel.type = 'button';
        cancel.setAttribute('aria-label', 'סגירת הדרישה למסמך ' + doc.name);
        cancel.addEventListener('click', function () {
          cancel.disabled = true;
          Api.cancelDocument(doc.id)
             .then(function () { return renderCase(); })
             .then(function () { toast('הדרישה למסמך "' + doc.name + '" נסגרה.'); })
             .catch(function (err) {
               cancel.disabled = false;
               toast(err.message || 'סגירת הדרישה נכשלה.');
             });
        });
        li.appendChild(cancel);
      }

      list.appendChild(li);
    });
  }

  /* ================= סיווג אוטומטי (שלב 4) =================
     ההצעה, הנימוק שלה, וההתאמה לדרישה - ושלוש פעולות: אישור הסיווג,
     בחירת סוג אחר, דחיית ההצעה. אף אחת מהן אינה מאשרת את המסמך או
     משלימה את הדרישה; זה נשאר בכפתורי הבדיקה הרגילים.
     אין כאן טקסט מהמסמך - רק ביטויים מהמילון, מיקום ומשקל. */

  var DECISION_TEXT = {
    'clear':      { tag: 'tag-wait', text: 'הוצע סוג' },
    'ambiguous':  { tag: 'tag-warn', text: 'נדרשת הכרעה' },
    'unknown':    { tag: 'tag-warn', text: 'לא זוהה סוג' },
    'unreadable': { tag: 'tag-warn', text: 'לא ניתן לסווג' },
    'mixed':      { tag: 'tag-warn', text: 'הקובץ מכיל כמה מסמכים' }
  };
  var MATCH_TEXT = {
    'match':        'תואם לדרישה',
    'mismatch':     'אינו תואם לדרישה',
    'undetermined': 'לא ניתן לקבוע התאמה - נדרשת בדיקה',
    'unmapped':     'לדרישה הזו לא הוגדרו סוגי מסמכים - ההתאמה לא נבדקה'
  };
  var kindsCache = null;

  /* תפקיד הסימן, ולא רק האזור: ביטוי תומך בשורה 3 אינו "כותרת", וביטוי
     כותרת באמצע שורה הוא אזכור. (נמצא בבדיקה החזותית של שלב 4.) */
  function reasonRole(r) {
    var role = (r.rule || '').split(':')[1];
    if (role === 'title') return r.zone === 'header' ? 'כותרת' : 'אזכור, לא ככותרת';
    if (role === 'negative') return 'ביטוי שולל';
    if (role === 'number') return 'מספר טופס (תומך בלבד)';
    return 'ביטוי תומך';
  }

  function classificationPanel(doc, f) {
    var box = el('section', 'classify-panel');
    box.setAttribute('aria-label', 'סיווג אוטומטי של הקובץ ' + (f.name || ''));
    box.appendChild(el('h4', null, 'סיווג אוטומטי - הצעה בלבד'));
    var body = el('div', 'classify-body', 'טוען…');
    box.appendChild(body);

    function load() {
      return Api.classification(doc.id, f.id).then(function (c) { draw(c); })
        .catch(function (err) { body.textContent = err.message || 'טעינת הסיווג נכשלה.'; });
    }

    function draw(c) {
      body.textContent = '';
      if (c.status === 'none') {
        body.appendChild(el('p', 'item-note', 'הקובץ טרם עובד. הסיווג יופיע בסיום העיבוד.'));
        return;
      }
      var d = DECISION_TEXT[c.decision] || DECISION_TEXT.unknown;
      var tag = el('span', 'tag ' + (c.status === 'confirmed' ? 'tag-ok' : d.tag),
                   c.status === 'confirmed' ? 'סיווג אושר' :
                   c.status === 'rejected' ? 'ההצעה נדחתה' : d.text);
      body.appendChild(tag);

      if (c.status === 'confirmed' && c.confirmed) {
        body.appendChild(el('p', 'classify-kind', 'סוג המסמך: ' + c.confirmed.label));
        if (c.differsFromConfirmed) {
          body.appendChild(el('p', 'classify-note',
            'עיבוד חוזר הציע סוג אחר. הסיווג המאושר לא שונה - כדאי לבדוק שוב.'));
        }
      } else if (c.decision === 'clear' && c.suggested) {
        body.appendChild(el('p', 'classify-kind', 'הוצע: ' + c.suggested.label));
      } else if (c.decision === 'ambiguous') {
        body.appendChild(el('p', 'classify-kind', 'שני סוגים קרובים: ' +
          c.candidates.slice(0, 2).map(function (k) { return k.label; }).join(' או ') +
          '. המערכת אינה בוחרת ביניהם.'));
      } else if (c.decision === 'mixed') {
        var pages = el('ul', 'classify-pages');
        c.pages.forEach(function (p) {
          pages.appendChild(el('li', null, 'עמוד ' + p.page + ': ' +
            (p.kind ? p.kind.label + (p.decision === 'continuation' ? ' (המשך)' : '')
                    : (DECISION_TEXT[p.decision] || DECISION_TEXT.unknown).text)));
        });
        body.appendChild(pages);
        body.appendChild(el('p', 'classify-note',
          'הקובץ לא פוצל. כל עמוד מוצג עם הסוג המוצע שלו.'));
      } else if (c.decision === 'unreadable') {
        body.appendChild(el('p', 'classify-kind', 'הטקסט שחולץ קצר מדי או לא ודאי - ' +
          'כנראה בעיית קריאות. כדאי לפתוח את הקובץ.'));
      }

      var req = c.requirement || {};
      var match = el('p', 'classify-match match-' + req.match,
        MATCH_TEXT[req.match] || '');
      if (req.match === 'mismatch' && req.accepted && req.accepted.length) {
        match.textContent += ' - הדרישה: ' +
          req.accepted.map(function (k) { return k.label; }).join(' / ');
      }
      body.appendChild(match);

      if (c.reasons && c.reasons.length) {
        var why = el('details', 'classify-why');
        why.appendChild(el('summary', null, 'מדוע?'));
        var list = el('ul');
        c.reasons.forEach(function (r) {
          list.appendChild(el('li', null,
            '"' + r.phrase + '" → ' + r.kindLabel +
            ' · ' + reasonRole(r) +
            ' · עמוד ' + r.page + ', שורה ' + r.line +
            ' · משקל ' + (r.weight > 0 ? '+' : '') + r.weight +
            (r.approximate ? ' · התאמה חלקית (OCR)' : '')));
        });
        why.appendChild(list);
        why.appendChild(el('p', 'item-note', 'כללים בגרסה ' + c.rulesVersion + '.'));
        body.appendChild(why);
      }

      body.appendChild(actionsFor(c));
    }

    function actionsFor(c) {
      var act = el('div', 'classify-actions');
      act.appendChild(el('p', 'item-note',
        'אישור הסיווג אינו מאשר את המסמך ואינו משלים את הדרישה.'));

      function send(action, kind) {
        return Api.reviewClassification(doc.id, f.id, action, kind)
          .then(function () { toast('הסיווג עודכן.'); return load(); })
          .catch(function (err) { toast(err.message || 'עדכון הסיווג נכשל.'); });
      }

      if (c.decision === 'clear' && c.status !== 'confirmed') {
        var yes = el('button', 'btn btn-ok btn-sm', 'אישור הסיווג');
        yes.type = 'button';
        yes.addEventListener('click', function () { send('confirm'); });
        act.appendChild(yes);
      }

      var pickId = 'kind-' + f.id;
      var pickLabel = el('label', null, 'סוג אחר:');
      pickLabel.setAttribute('for', pickId);
      var pick = document.createElement('select');
      pick.id = pickId;
      pick.appendChild(new Option('בחירה מהרשימה…', ''));
      var choose = el('button', 'btn btn-outline btn-sm', 'קביעת הסוג');
      choose.type = 'button';
      choose.addEventListener('click', function () {
        if (!pick.value) { pick.focus(); return toast('יש לבחור סוג מהרשימה.'); }
        send('choose', pick.value);
      });
      (kindsCache ? Promise.resolve(kindsCache) : Api.documentKinds())
        .then(function (k) {
          kindsCache = k;
          k.categories.forEach(function (cat) {
            var group = document.createElement('optgroup');
            group.label = cat.label;
            k.kinds.filter(function (x) { return x.category === cat.label; })
                   .forEach(function (x) { group.appendChild(new Option(x.label, x.code)); });
            pick.appendChild(group);
          });
        });
      act.appendChild(pickLabel);
      act.appendChild(pick);
      act.appendChild(choose);

      if (c.status !== 'rejected') {
        var reject = el('button', 'btn btn-outline btn-sm', 'דחיית ההצעה');
        reject.type = 'button';
        reject.addEventListener('click', function () { send('reject'); });
        act.appendChild(reject);
      }
      return act;
    }

    load();
    return box;
  }

  /** כפתורי אישור/דחייה + טופס סיבת הדחייה שנפתח מתחתיהם */
  function reviewControls(doc) {
    var wrap    = el('div');
    var actions = el('div', 'review-actions');

    var ok = el('button', 'btn btn-ok btn-sm', 'אישור המסמך');
    ok.type = 'button';
    ok.setAttribute('aria-label', 'אישור המסמך ' + doc.name);
    /* אזהרת אי-התאמה בין סיווג המסמך לדרישה. אינה חוסמת - עורך הדין
       רשאי לאשר - אבל האישור הוא פעולה נפרדת ומפורשת, ולא אותה לחיצה. */
    var warn = el('div', 'mismatch-warning');
    warn.hidden = true;
    warn.setAttribute('role', 'alert');

    function approve(acknowledge) {
      return Api.reviewDocument(doc.id, 'approve', null, acknowledge)
         .then(function () { return renderCase(); })
         .then(function () { toast('המסמך "' + doc.name + '" אושר.'); })
         .catch(function (err) {
           if (err.status === 409 && err.code === 'classification_mismatch') {
             warn.textContent = '';
             warn.appendChild(el('p', null, err.message));
             var anyway = el('button', 'btn btn-outline btn-sm',
                             'אישור המסמך למרות אי-ההתאמה');
             anyway.type = 'button';
             anyway.addEventListener('click', function () { approve(true); });
             warn.appendChild(anyway);
             warn.hidden = false;
             anyway.focus();
             return;
           }
           toast(err.message || 'האישור נכשל.');
         });
    }
    ok.addEventListener('click', function () { approve(false); });

    var no = el('button', 'btn btn-stop btn-sm', 'דחייה');
    no.type = 'button';
    no.setAttribute('aria-expanded', 'false');
    no.setAttribute('aria-label', 'דחיית המסמך ' + doc.name);

    actions.appendChild(ok);
    actions.appendChild(no);
    wrap.appendChild(actions);
    wrap.appendChild(warn);

    // הדחייה מחייבת סיבה - הלקוח צריך לדעת מה לתקן
    var form = el('div', 'reject-form');
    form.hidden = true;

    var fieldId = 'reason-' + doc.id;
    var field   = el('div', 'field');
    var label   = el('label', null, 'סיבת הדחייה - תוצג ללקוח כפי שהיא');
    label.setAttribute('for', fieldId);

    var input = document.createElement('input');
    input.type        = 'text';
    input.id          = fieldId;
    input.maxLength   = 140;
    input.placeholder = 'לדוגמה: הצילום לא קריא, נא לצלם שוב באור טוב';

    field.appendChild(label);
    field.appendChild(input);
    form.appendChild(field);

    var send = el('button', 'btn btn-stop btn-sm', 'דחייה ושליחת הסיבה ללקוח');
    send.type = 'button';
    send.addEventListener('click', function () {
      var reason = input.value.trim();
      if (reason.length < 5) {
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return toast('צריך לכתוב סיבת דחייה ברורה - הלקוח רואה אותה.');
      }
      Api.reviewDocument(doc.id, 'reject', reason)
         .then(function () { return renderCase(); })
         .then(function () { toast('המסמך "' + doc.name + '" נדחה והלקוח יעודכן.'); })
         .catch(function (err) { toast(err.message || 'הדחייה נכשלה.'); });
    });
    form.appendChild(send);
    wrap.appendChild(form);

    no.addEventListener('click', function () {
      var opening = form.hidden;
      form.hidden = !opening;
      no.setAttribute('aria-expanded', String(opening));
      if (opening) input.focus();
    });

    return wrap;
  }

  /* ---- פניות מהלקוח ---- */

  var msgForm = $('msgForm');
  var msgErr  = $('msgError');

  msgForm.addEventListener('submit', function (e) {
    e.preventDefault();

    var title = $('msgTitle').value.trim();
    var body  = $('msgBody').value.trim();

    msgErr.hidden = true;

    if (!title)           return msgFail('צריך כותרת להודעה.', $('msgTitle'));
    if (body.length < 10) return msgFail('תוכן ההודעה קצר מדי.', $('msgBody'));

    Api.sendMessage(openId, title, body, $('msgImportant').checked)
       .then(function () { return renderCase(); })
       .then(function () { toast('העדכון נשלח ללקוח.'); })
       .catch(function (err) { toast(err.message || 'שליחת העדכון נכשלה.'); });

    msgForm.reset();
  });

  function msgFail(text, focusOn) {
    msgErr.textContent = text;
    msgErr.hidden = false;
    focusOn.focus();
  }


  /* ================= ניתוח מקצועי ================= */

  var assistHistory = [];
  var assistBusy    = false;

  /**
   * בונה את הקשר התיק לשליחה.
   * נשלחת מטא-דאטה בלבד - בלי שם, תעודת זהות, טלפון או שם קובץ.
   * השרת מצמצם ובודק שוב (server/policy.py); הצמצום כאן הוא
   * השכבה הראשונה, לא היחידה.
   */
  function assistContext() {
    var file = currentCase || {};

    return {
      claimType:      file.claimType,
      branch:         file.branch,
      currentStage:   file.currentStage,
      totalStages:    (file.stageOptions || []).length,
      stageTitle:     file.stageTitle,
      stageEnteredAt: null,
      openedAt:       null,
      nextHearing:    file.nextHearing,
      documents:      file.documents.map(function (d) {
        return {
          name:         d.name,
          note:         d.note,
          required:     d.required,
          status:       d.status,
          rejectReason: d.rejectReason || null,
          file:         d.file            // השרת ממיר ל-hasFile בלבד
        };
      }),
    };
  }

  /** כל עוד לא הופעל ניתוח, הבלוק אומר זאת במפורש - ולא נראה
      כאילו כבר יש ניתוח שממתין לקריאה. */
  function assistEmptyState() {
    var log = $('assistLog');
    log.textContent = '';
    assistHistory = [];
    var box = el('div', 'assist-empty');
    box.appendChild(el('p', null, 'טרם הופעל ניתוח מקצועי בתיק הזה.'));
    box.appendChild(el('p', 'item-note',
      'בחר אחת מהשאלות המוכנות או כתוב שאלה משלך. הניתוח נוצר ' +
      'לפי בקשה ואינו רץ מעצמו.'));
    log.appendChild(box);
  }

  /** נועל את הכפתורים בזמן ניתוח, כדי שברור למה לחיצה לא עושה דבר */
  function setAssistBusy(busy) {
    assistBusy = busy;
    var controls = document.querySelectorAll(
      '.assist-actions [data-ask], #assistSend, #assistInput');
    Array.prototype.forEach.call(controls, function (c) { c.disabled = busy; });
  }

  function askAssist(preset, question) {
    if (assistBusy) return;
    setAssistBusy(true);

    var log  = $('assistLog');
    /* המצב הריק יורד ברגע שמתחיל ניתוח אמיתי */
    var empty = log.querySelector('.assist-empty');
    if (empty) log.removeChild(empty);
    var turn = el('div', 'assist-turn');

    var label = preset === 'next'    ? 'מה השלב הבא בתיק'
              : preset === 'say'     ? 'מה כדאי לומר ללקוח'
              : preset === 'medical' ? 'אילו השלמות רפואיות חסרות'
              : question;

    turn.appendChild(el('p', 'assist-q', label));
    var answer = el('div', 'assist-a pending', 'מנתח את התיק...');
    turn.appendChild(answer);
    log.appendChild(turn);
    turn.scrollIntoView({ block: 'nearest' });

    // בקשה שנתקעת חייבת להשתחרר מעצמה - אחרת הצ'אט מת בשקט
    var abort = new AbortController();
    var timer = setTimeout(function () { abort.abort(); }, 120000);

    /* הבקשה הזו אינה עוברת דרך Api.request כי היא קוראת את
       התשובה כזרם, ולכן טוקן ה-CSRF חייב להיצרף כאן ידנית.
       בלעדיו השרת מחזיר 403 וכל הפאנל לא עבד. */
    fetch('/api/office/assist', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': Api.csrfToken() || ''
      },
      signal: abort.signal,
      body: JSON.stringify({
        case:     assistContext(),
        preset:   preset || '',
        question: question || '',
        history:  assistHistory
      })
    }).then(function (res) {
      var reader  = res.body.getReader();
      var decoder = new TextDecoder();
      var text    = '';
      answer.className = 'assist-a' + (res.ok ? '' : ' error');
      answer.textContent = '';

      function pump() {
        return reader.read().then(function (chunk) {
          if (chunk.done) {
            clearTimeout(timer);
            finishAssist(turn, answer, label, text, res.ok);
            return;
          }
          text += decoder.decode(chunk.value, { stream: true });
          answer.textContent = text;
          return pump();
        });
      }
      return pump();
    }).catch(function (err) {
      clearTimeout(timer);
      answer.className = 'assist-a error';
      answer.textContent = err && err.name === 'AbortError'
        ? 'הניתוח לקח יותר מדי זמן והופסק. אפשר לנסות שוב.'
        : 'לא ניתן להגיע לשרת הניתוח. ודא שהשרת פועל (uvicorn server.app:app).';
      setAssistBusy(false);
    });
  }

  function finishAssist(turn, answer, label, text, ok) {
    setAssistBusy(false);
    if (!ok || !text) return;

    assistHistory.push({ role: 'user',      text: label });
    assistHistory.push({ role: 'assistant', text: text });

    // המודל לעולם לא שולח ללקוח. הוא רק ממלא טיוטה שעורך הדין עורך.
    var copy = el('button', 'btn btn-outline btn-sm assist-copy', 'העתקה לטיוטת הודעה');
    copy.type = 'button';
    copy.addEventListener('click', function () {
      $('msgBody').value = text;
      if (!$('msgTitle').value) $('msgTitle').value = 'עדכון בתיק שלך';
      $('msgTitle').focus();
      $('msgTitle').scrollIntoView({ block: 'center' });
      toast('הטיוטה הועתקה. יש לערוך ולשלוח ידנית.');
    });
    turn.appendChild(copy);
  }

  Array.prototype.forEach.call(
    document.querySelectorAll('.assist-actions [data-ask]'),
    function (btn) {
      btn.addEventListener('click', function () {
        askAssist(btn.getAttribute('data-ask'), '');
      });
    }
  );

  $('assistForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var q = $('assistInput').value.trim();
    if (!q) return;
    $('assistInput').value = '';
    askAssist('', q);
  });

  /* ================= משימות ומועדי גג =================
     המיון, המדרגות והמונים מגיעים מהשרת. הדפדפן אינו מחשב
     דחיפות ואינו ממיין מחדש - אחרת מסך "דורש טיפול" ומסך
     התיק היו יכולים לסטות זה מזה.

     כל מדרגה וכל דחיפות נושאות סמל *וטקסט*. הסמל aria-hidden,
     והמילים הן המידע. ==================================== */

  var BUCKETS = {
    'overdue':  { tag: 'tag-overdue', mark: '✗', text: 'באיחור' },
    'critical': { tag: 'tag-stop',    mark: '!', text: 'קריטי' },
    'warning':  { tag: 'tag-warn',    mark: '●', text: 'אזהרה' },
    'normal':   { tag: 'tag-wait',    mark: '●', text: 'רגיל' },
    'later':    { tag: 'tag-wait',    mark: '○', text: 'בהמשך' },
    'closed':   { tag: 'tag-ok',      mark: '✓', text: 'נסגרה' }
  };

  var PRIORITIES = {
    'critical': { tag: 'tag-stop', mark: '!', text: 'דחיפות קריטית' },
    'high':     { tag: 'tag-warn', mark: '▲', text: 'דחיפות גבוהה' },
    'normal':   { tag: 'tag-wait', mark: '●', text: 'דחיפות רגילה' },
    'low':      { tag: 'tag-wait', mark: '▽', text: 'דחיפות נמוכה' }
  };

  var TASK_STATUS = {
    'open':           'פתוחה',
    'in_progress':    'בטיפול',
    'waiting_client': 'ממתין ללקוח',
    'done':           'הושלמה',
    'cancelled':      'בוטלה'
  };

  /* חמשת השבבים. count הוא המפתח במונים שהשרת מחזיר, ו-match
     מסנן את המערך שכבר נטען - בלי קריאה חדשה לשרת. */
  var CHIPS = [
    { key: 'critical', label: 'קריטי', count: 'critical',
      match: function (t) {
        return t.bucket !== 'closed' &&
               (t.priority === 'critical' || t.daysLeft <= 3);
      } },
    { key: 'today', label: 'להיום', count: 'today',
      match: function (t) { return t.bucket !== 'closed' && t.daysLeft === 0; } },
    { key: 'week', label: 'השבוע', count: 'week',
      match: function (t) {
        return t.bucket !== 'closed' && t.daysLeft >= 0 && t.daysLeft <= 7;
      } },
    { key: 'waiting', label: 'ממתין ללקוח', count: 'waitingClient',
      match: function (t) { return t.status === 'waiting_client'; } },
    { key: 'overdue', label: 'באיחור', count: 'overdue',
      match: function (t) { return t.isOverdue; } }
  ];

  var bannerOpen  = false;  /* הבאנר נפתח בלחיצה ונשאר פתוח */
  var attention   = null;   /* התשובה האחרונה מהשרת */
  var chipFilter  = null;   /* השבב הנבחר, או null */
  var taskCatalog = null;   /* סוגי המשימות, נטענים פעם אחת */
  var staffList   = null;   /* אנשי הצוות, לבחירת אחראי */
  var editingTask = null;   /* המשימה שבעריכה, או null ליצירה */

  function bucketOf(value) {
    return BUCKETS[value] || { tag: 'tag-wait', mark: '?', text: value || 'לא ידוע' };
  }

  function priorityOf(value) {
    return PRIORITIES[value] ||
           { tag: 'tag-wait', mark: '?', text: value || 'לא ידוע' };
  }

  /** תג סטטוס: סמל aria-hidden ולצידו טקסט גלוי. */
  function statusTag(spec) {
    var tag = el('span', 'tag ' + spec.tag);
    tag.appendChild(el('span', null, spec.mark, true));
    tag.appendChild(document.createTextNode(spec.text));
    return tag;
  }

  /** כמה זמן נותר, במילים. שלילי = המועד חלף. */
  function timeLeft(t) {
    var d = t.daysLeft;
    if (t.isOverdue) {
      if (d === 0)  return 'המועד חלף היום';
      if (d === -1) return 'באיחור של יום אחד';
      return 'באיחור של ' + (-d) + ' ימים';
    }
    if (d === 0) return 'המועד היום';
    if (d === 1) return 'נותר יום אחד';
    return 'נותרו ' + d + ' ימים';
  }

  function loadLookups() {
    if (taskCatalog && staffList) return Promise.resolve();
    return Promise.all([Api.taskTypes(), Api.officeStaff()])
      .then(function (res) {
        taskCatalog = res[0].taskTypes;
        staffList   = res[1].staff;

        var type = $('taskType');
        type.textContent = '';
        taskCatalog.forEach(function (tt) {
          var o = el('option', null, tt.name);
          o.value = tt.id;
          type.appendChild(o);
        });

        [$('taskAssignee'), $('attentionAssignee')].forEach(function (sel) {
          /* האפשרות הראשונה נשמרת מה-HTML: "ללא אחראי" בטופס,
             "כל המשרד" בסינון. */
          while (sel.options.length > 1) sel.remove(1);
          staffList.forEach(function (s) {
            var o = el('option', null, s.name);
            o.value = s.id;
            sel.appendChild(o);
          });
        });
      });
  }

  /* ---- "דורש טיפול" ---- */

  function loadAttention() {
    return loadLookups().then(function () {
      return Api.officeTasks({
        assignee: $('attentionAssignee').value || null,
        includeDone: $('attentionDone').checked
      });
    }).then(function (data) {
      attention = data;
      renderChips(data.counts);
      renderAttention();
      renderBanner(data.banner);
    }).catch(function (err) {
      attention = null;
      var list = $('attentionList');
      list.textContent = '';
      list.appendChild(el('li', 'item-note',
        err.message || 'לא הצלחנו לטעון את המשימות.'));
      $('attentionScope').textContent = '';
    });
  }

  function renderChips(counts) {
    var box = $('attentionChips');
    box.textContent = '';
    CHIPS.forEach(function (chip) {
      var n = counts[chip.count] || 0;
      var btn = el('button', 'chip' + (n ? '' : ' chip-zero'));
      btn.type = 'button';
      btn.setAttribute('data-chip', chip.key);
      btn.appendChild(document.createTextNode(chip.label));
      btn.appendChild(el('span', 'chip-n', String(n)));
      btn.addEventListener('click', function () {
        chipFilter = (chipFilter === chip.key) ? null : chip.key;
        syncChips();
        renderAttention();
      });
      box.appendChild(btn);
    });
    syncChips();
  }

  /** מסמן את השבב הנבחר בלי לבנות את הכפתורים מחדש.
      בנייה מחדש הייתה מוחקת את הכפתור שנלחץ, וכל הפעלה
      מהמקלדת הייתה מאבדת את המיקוד לתוך ה-body. */
  function syncChips() {
    var chips = $('attentionChips').querySelectorAll('.chip');
    Array.prototype.forEach.call(chips, function (btn) {
      btn.setAttribute('aria-pressed',
        String(btn.getAttribute('data-chip') === chipFilter));
    });
  }

  function renderAttention() {
    var list = $('attentionList');
    list.textContent = '';
    if (!attention) return;

    var chip  = null;
    var i;
    for (i = 0; i < CHIPS.length; i++) {
      if (CHIPS[i].key === chipFilter) chip = CHIPS[i];
    }
    var shown = chip ? attention.tasks.filter(chip.match) : attention.tasks;

    var who = $('attentionAssignee');
    var scope = who.value
      ? 'האחראי: ' + who.options[who.selectedIndex].text
      : 'כל המשרד';
    $('attentionScope').textContent = shown.length === 0
      ? scope + ' · אין משימות בתצוגה'
      : scope + ' · ' + (shown.length === 1 ? 'משימה אחת' :
                         shown.length + ' משימות') +
        (chip ? ' בסינון "' + chip.label + '"' : '');

    if (!shown.length) {
      list.appendChild(el('li', 'item-note', chip
        ? 'אין משימות בקטגוריה "' + chip.label + '".'
        : 'אין משימות פתוחות. כל המועדים מטופלים.'));
      announce('אין משימות בתצוגה.');
      return;
    }

    shown.forEach(function (t) { list.appendChild(taskRow(t, false)); });
    announce((chip ? 'סינון ' + chip.label + ': ' : '') +
             shown.length + ' משימות בתצוגה.');
  }

  /* ---- הבאנר ---- */

  function loadBanner() {
    return Api.officeTasks().then(function (data) {
      renderBanner(data.banner);
    }).catch(function () { /* הבאנר אינו חוסם את תצוגת התיק */ });
  }

  function renderBanner(items) {
    var box  = $('deadlineBanner');
    var body = $('bannerBody');
    body.textContent = '';

    if (!items || !items.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;

    /* הראשון הוא הדחוף ביותר - המיון כבר נעשה בשרת.
       החלקים מופרדים ב-"·" ולא נתפרים למשפט אחד, כי כותרת
       משימה היא טקסט חופשי שהצוות מקליד ולא בהכרח נסמכת. */
    var top = items[0];

    /* השורה הסגורה: מה הכי דחוף וכמה יש. הבאנר מופיע בכל מסך,
       ולכן במצב סגור הוא שורה ולא בלוק. */
    var bar  = el('div', 'banner-bar');
    var lead = el('p', 'banner-lead');
    lead.appendChild(el('span', 'banner-mark',
                        top.isOverdue ? '✗' : '!', true));
    lead.appendChild(document.createTextNode(
      top.isOverdue ? 'באיחור' : 'דחוף'));
    lead.appendChild(el('span', 'banner-when', '— ' + timeLeft(top)));
    lead.appendChild(el('span', 'banner-text', '· ' + top.title));
    lead.appendChild(el('span', 'banner-text', '· ' + top.clientName));
    bar.appendChild(lead);

    var details = el('div', 'banner-details');
    details.id = 'bannerDetails';
    details.hidden = !bannerOpen;

    var toggle = el('button', 'banner-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(bannerOpen));
    toggle.setAttribute('aria-controls', 'bannerDetails');
    var label = items.length === 1
      ? 'פרטים'
      : 'עוד ' + (items.length - 1);
    toggle.appendChild(document.createTextNode(
      (bannerOpen ? 'סגירה' : label)));
    toggle.appendChild(el('span', 'caret', '▾', true));
    toggle.addEventListener('click', function () {
      bannerOpen = !bannerOpen;
      renderBanner(items);
      /* הכפתור נבנה מחדש, ולכן המיקוד מוחזר אליו במפורש -
         אחרת הפעלה מהמקלדת הייתה נזרקת ל-body. */
      var again = document.querySelector('.banner-toggle');
      if (again) again.focus();
      announce(bannerOpen ? 'פרטי המועדים נפתחו.' : 'פרטי המועדים נסגרו.');
    });
    bar.appendChild(toggle);
    body.appendChild(bar);

    if (top.isLegalDeadline) {
      details.appendChild(el('p', 'task-legal-note',
        'מועד משפטי מחייב · מקור: ' + (top.deadlineSource || '-')));
    }

    if (items.length > 1) {
      var more = el('div', 'banner-more');
      more.appendChild(el('p', null, items.length === 2
        ? 'מועד קריטי נוסף:'
        : 'עוד ' + (items.length - 1) + ' מועדים קריטיים:'));
      var ul = document.createElement('ul');
      items.slice(1).forEach(function (t) {
        ul.appendChild(el('li', null,
          timeLeft(t) + ' · ' + t.title + ' · ' + t.clientName));
      });
      more.appendChild(ul);
      details.appendChild(more);
    }

    var go = el('div', 'banner-go');
    var btn = el('button', 'btn btn-primary btn-sm', 'פתיחת התיק הדחוף');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'פתיחת התיק של ' + top.clientName);
    btn.addEventListener('click', function () { openCase(top.caseId); });
    go.appendChild(btn);
    details.appendChild(go);

    body.appendChild(details);
  }

  /* ---- שורת משימה ---- */

  function taskRow(t, allowEdit) {
    var li = el('li');
    var bar = el('div', 'task-bar b-' + t.bucket);
    var row = el('div', 'task-row');

    var main = el('div', 'task-main');
    var tags = el('div', 'task-tags');
    tags.appendChild(statusTag(bucketOf(t.bucket)));
    tags.appendChild(statusTag(priorityOf(t.priority)));
    if (t.isLegalDeadline) {
      tags.appendChild(statusTag({ tag: 'tag-legal', mark: '§',
                                   text: 'מועד משפטי' }));
    }
    main.appendChild(tags);

    main.appendChild(el('p', 'task-title' +
      (t.bucket === 'closed' ? ' task-closed' : ''), t.title));

    var where = el('p', 'task-where');
    where.appendChild(document.createTextNode(t.taskType + ' · ' +
                                              t.clientName + ' · '));
    where.appendChild(el('span', 'num', t.caseNumber));
    where.appendChild(document.createTextNode(' · ' +
      (TASK_STATUS[t.status] || t.status) +
      ' · ' + (t.assignee || 'ללא אחראי')));
    main.appendChild(where);

    if (t.description) {
      main.appendChild(el('p', 'task-desc', t.description));
    }

    var when = el('p', 'task-when');
    when.appendChild(el('span', 'num', stamp(t.dueAt)));
    when.appendChild(document.createTextNode(' · ' + timeLeft(t)));
    main.appendChild(when);

    if (t.isLegalDeadline && t.deadlineSource) {
      main.appendChild(el('p', 'task-legal-note',
        'מקור המועד: ' + t.deadlineSource +
        (t.confirmedBy ? ' · אושר בידי ' + t.confirmedBy : '')));
    }
    if (t.completedAt) {
      main.appendChild(el('p', 'task-legal-note',
        'הושלמה ' + stamp(t.completedAt) +
        (t.completedBy ? ' בידי ' + t.completedBy : '')));
    }

    row.appendChild(main);

    var side = el('div', 'task-side');
    var actions = el('div', 'task-actions');

    if (t.status === 'done' || t.status === 'cancelled') {
      actions.appendChild(taskButton('פתיחה מחדש', 'btn-outline', t,
        'פתיחה מחדש של המשימה ' + t.title,
        function () { return Api.reopenTask(t.id); },
        'המשימה נפתחה מחדש.'));
    } else {
      actions.appendChild(taskButton('סימון הושלמה', 'btn-ok', t,
        'סימון המשימה ' + t.title + ' כהושלמה',
        function () { return Api.completeTask(t.id); },
        'המשימה סומנה כהושלמה ונשמרה בהיסטוריה.'));
    }

    if (allowEdit) {
      var edit = el('button', 'btn btn-outline btn-sm', 'עריכה');
      edit.type = 'button';
      edit.setAttribute('aria-label', 'עריכת המשימה ' + t.title);
      edit.addEventListener('click', function () { openTaskForm(t); });
      actions.appendChild(edit);
    } else {
      var open = el('button', 'btn btn-outline btn-sm', 'פתיחת התיק');
      open.type = 'button';
      open.setAttribute('aria-label', 'פתיחת התיק של ' + t.clientName);
      open.addEventListener('click', function () { openCase(t.caseId); });
      actions.appendChild(open);
    }

    side.appendChild(actions);
    row.appendChild(side);
    bar.appendChild(row);
    li.appendChild(bar);
    return li;
  }

  /** כפתור פעולה שמרענן את המסך שממנו נלחץ. */
  function taskButton(label, kind, t, aria, action, okMessage) {
    var btn = el('button', 'btn ' + kind + ' btn-sm', label);
    btn.type = 'button';
    btn.setAttribute('aria-label', aria);
    btn.addEventListener('click', function () {
      btn.disabled = true;
      action()
        .then(function () { return refreshTasks(); })
        .then(function () { toast(okMessage); })
        .catch(function (err) {
          btn.disabled = false;
          toast(err.message || 'הפעולה נכשלה.');
        });
    });
    return btn;
  }

  /** מרענן את מה שמוצג כרגע: רשימת התיק, או "דורש טיפול".
      גם היומן מתרענן - פעולת משימה נרשמת בו, ואם הוא לא ייטען
      מחדש הוא יציג מצב שכבר אינו נכון. */
  function refreshTasks() {
    if (openId) {
      return renderCaseTasks()
        .then(function (tasks) {
          if (currentCase) renderCaseState(currentCase, tasks);
        })
        .then(loadBanner)
        .then(function () { return renderLog(openId); });
    }
    return loadAttention();
  }

  /* ---- משימות התיק ---- */

  /* משימות התיק. הסינון פועל על המערך שכבר נטען - אין קריאה
     חדשה לשרת, בדיוק כמו השבבים במסך "ניהול משימות". */
  var caseTaskList   = [];
  var caseTaskFilter = 'open';   /* open | overdue | urgent | legal | done | all */

  var CASE_CHIPS = [
    { key: 'open',    label: 'פתוחות',
      match: function (t) { return t.status !== 'done' && t.status !== 'cancelled'; } },
    { key: 'overdue', label: 'באיחור',
      match: function (t) { return t.isOverdue; } },
    { key: 'urgent',  label: 'דחופות',
      match: function (t) {
        return t.bucket !== 'closed' && (t.priority === 'critical' || t.daysLeft <= 3);
      } },
    { key: 'legal',   label: 'מועד משפטי',
      match: function (t) { return t.isLegalDeadline; } },
    { key: 'done',    label: 'הושלמו',
      match: function (t) { return t.status === 'done' || t.status === 'cancelled'; } },
    { key: 'all',     label: 'הכול', match: function () { return true; } }
  ];

  function renderCaseTasks() {
    var list = $('taskList');
    if (!openId) return Promise.resolve();
    return loadLookups().then(function () {
      return Api.caseTasks(openId);
    }).then(function (data) {
      caseTaskList = data.tasks;
      fillCaseAssignees();
      paintCaseTasks();
      return caseTaskList;
    }).catch(function (err) {
      list.textContent = '';
      list.appendChild(el('li', 'item-note',
        err.message || 'לא הצלחנו לטעון את משימות התיק.'));
      return [];
    });
  }

  /** בוחר האחראי מוגבל למי שבאמת מופיע במשימות התיק. */
  function fillCaseAssignees() {
    var sel = $('taskFilterAssignee');
    var seen = {};
    caseTaskList.forEach(function (t) {
      if (t.assigneeId) seen[t.assigneeId] = t.assignee;
    });
    var keep = sel.value;
    while (sel.options.length > 1) sel.remove(1);
    Object.keys(seen).forEach(function (id) {
      var o = el('option', null, seen[id]);
      o.value = id;
      sel.appendChild(o);
    });
    sel.value = seen[keep] ? keep : '';
  }

  function paintCaseTasks() {
    var list = $('taskList');
    var who  = $('taskFilterAssignee').value;

    var chip = CASE_CHIPS[0];
    CASE_CHIPS.forEach(function (c) { if (c.key === caseTaskFilter) chip = c; });

    var shown = caseTaskList.filter(chip.match).filter(function (t) {
      return !who || t.assigneeId === who;
    });

    /* השבבים נושאים מונה, כדי שיהיה מיד ברור מה באיחור ומה דחוף
       בלי להיכנס לכל סינון בנפרד. */
    var box = $('taskChips');
    box.textContent = '';
    CASE_CHIPS.forEach(function (c) {
      var n = caseTaskList.filter(c.match).length;
      var btn = el('button', 'chip' + (n ? '' : ' chip-zero'));
      btn.type = 'button';
      btn.setAttribute('data-chip', c.key);
      btn.setAttribute('aria-pressed', String(c.key === caseTaskFilter));
      btn.appendChild(document.createTextNode(c.label));
      btn.appendChild(el('span', 'chip-n', String(n)));
      btn.addEventListener('click', function () {
        caseTaskFilter = c.key;
        paintCaseTasks();
        announce(c.label + ': ' + shownCount(c) + ' משימות.');
      });
      box.appendChild(btn);
    });

    var total = caseTaskList.length;
    var openN = openTasksOf(caseTaskList).length;
    $('taskIntro').textContent = total === 0
      ? 'אין משימות בתיק הזה.'
      : (openN === 0 ? 'כל המשימות בתיק טופלו. '
                     : (openN === 1 ? 'משימה אחת פתוחה. '
                                    : openN + ' משימות פתוחות. ')) +
        'ההיסטוריה נשמרת במלואה.';

    list.textContent = '';
    if (!shown.length) {
      list.appendChild(el('li', 'item-note',
        'אין משימות בסינון "' + chip.label + '".'));
      return;
    }
    shown.forEach(function (t) { list.appendChild(taskRow(t, true)); });
  }

  function shownCount(chip) {
    var who = $('taskFilterAssignee').value;
    return caseTaskList.filter(chip.match).filter(function (t) {
      return !who || t.assigneeId === who;
    }).length;
  }

  $('taskFilterAssignee').addEventListener('change', paintCaseTasks);

  /* ---- הטופס ---- */

  var taskForm = $('taskForm');

  function taskFail(text, focusOn) {
    var box = $('taskError');
    box.textContent = text;
    box.hidden = false;
    if (focusOn) focusOn.focus();
  }

  function setLegalPanel(on) {
    $('taskLegalPanel').hidden = !on;
    $('taskLegal').setAttribute('aria-expanded', String(on));
  }

  function openTaskForm(t) {
    editingTask = t || null;
    $('taskError').hidden = true;
    taskForm.hidden = false;
    $('taskNew').setAttribute('aria-expanded', 'true');
    $('taskSave').textContent = t ? 'שמירת השינויים' : 'יצירת המשימה';

    $('taskTitle').value    = t ? t.title : '';
    $('taskDesc').value     = t && t.description ? t.description : '';
    /* dueAt חוזר עם אזור זמן; datetime-local רוצה זמן מקומי בלי
       אזור, וזה בדיוק 16 התווים הראשונים. */
    $('taskDue').value      = t ? t.dueAt.slice(0, 16) : '';
    $('taskPriority').value = t ? t.priority : 'normal';
    $('taskStatus').value   = t && t.status !== 'done' ? t.status : 'open';
    $('taskType').value     = t ? t.taskTypeId :
                              (taskCatalog.length ? taskCatalog[0].id : '');
    $('taskAssignee').value = t && t.assigneeId ? t.assigneeId : '';

    $('taskLegal').checked  = !!(t && t.isLegalDeadline);
    $('taskSource').value   = t && t.deadlineSource ? t.deadlineSource : '';
    /* אישור לעולם אינו מסומן מראש. מועד משפטי נשמר רק כשאדם
       מסמן את התיבה באותו מסך, גם בעריכה של מועד שאושר קודם. */
    $('taskConfirm').checked = false;
    setLegalPanel($('taskLegal').checked);

    $('taskTitle').focus();
  }

  function closeTaskForm() {
    editingTask = null;
    taskForm.reset();
    taskForm.hidden = true;
    setLegalPanel(false);
    $('taskError').hidden = true;
    $('taskNew').setAttribute('aria-expanded', 'false');
    $('taskNew').focus();
  }

  $('taskNew').addEventListener('click', function () {
    if (taskForm.hidden) openTaskForm(null);
    else closeTaskForm();
  });

  $('taskCancel').addEventListener('click', closeTaskForm);

  $('taskLegal').addEventListener('change', function () {
    setLegalPanel($('taskLegal').checked);
    if ($('taskLegal').checked) $('taskSource').focus();
  });

  taskForm.addEventListener('submit', function (e) {
    e.preventDefault();
    $('taskError').hidden = true;

    var title = $('taskTitle').value.trim();
    var due   = $('taskDue').value;
    var legal = $('taskLegal').checked;

    if (title.length < 2) return taskFail('צריך כותרת למשימה.', $('taskTitle'));
    if (!due)             return taskFail('צריך תאריך ושעת יעד.', $('taskDue'));
    if (!$('taskType').value) {
      return taskFail('צריך לבחור סוג משימה.', $('taskType'));
    }
    /* אותן שתי בדיקות נאכפות גם בשרת וגם באילוץ במסד. כאן הן
       רק כדי שההודעה תגיע מיד ובלי סבב לשרת. */
    if (legal && $('taskSource').value.trim().length < 5) {
      return taskFail('מועד משפטי מחייב ציון מקור - מאיזה מכתב או ' +
                      'החלטה נגזר התאריך.', $('taskSource'));
    }
    if (legal && !$('taskConfirm').checked) {
      return taskFail('מועד משפטי מחייב אישור מפורש. המערכת אינה ' +
                      'קובעת מועדים משפטיים בעצמה.', $('taskConfirm'));
    }

    var body = {
      task_type_id: $('taskType').value,
      title: title,
      description: $('taskDesc').value.trim() || null,
      due_at: due,
      priority: $('taskPriority').value,
      status: $('taskStatus').value,
      assignee_user_id: $('taskAssignee').value || null,
      is_legal_deadline: legal,
      deadline_source: legal ? $('taskSource').value.trim() : null,
      confirm_legal_deadline: legal && $('taskConfirm').checked
    };

    var saving = editingTask
      ? Api.updateTask(editingTask.id, body)
      : Api.createTask(openId, body);
    var isEdit = !!editingTask;

    saving
      .then(function (res) {
        closeTaskForm();
        return refreshTasks().then(function () {
          toast(isEdit
            ? (res && res.dueChanged
                ? 'המשימה עודכנה. הזזת המועד נרשמה ביומן.'
                : 'המשימה עודכנה.')
            : 'המשימה נוצרה.');
        });
      })
      .catch(function (err) {
        taskFail(err.message || 'שמירת המשימה נכשלה.', $('taskTitle'));
      });
  });

  $('attentionAssignee').addEventListener('change', loadAttention);
  $('attentionDone').addEventListener('change', loadAttention);


  /* ================= עזרים ================= */

  /** ממיר 2026-09-22 ל-22.09.2026 */
  function formatDate(iso) {
    if (!iso) return '';
    /* רק החלק של התאריך. זמן העלאת קובץ מגיע כחותמת ISO מלאה, ועד
       2026-10-02 הוא הוצג כ-"02T13:12:22...+03:00.10.2026". */
    var p = String(iso).slice(0, 10).split('-');
    return p[2] + '.' + p[1] + '.' + p[0];
  }

  /** חותמת זמן מלאה ליומן הפעולות */
  function stamp(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() +
           ' בשעה ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  /** הכרזה לקורא מסך, בדפוס #viewAnnounce שבאזור הלקוח.
      שינוי סינון אינו מזיז מיקוד, ולכן בלעדיה הוא היה שקט. */
  function announce(msg) {
    var box = $('adminAnnounce');
    if (box) box.textContent = msg;
  }

  var toastTimer = null;
  function toast(msg) {
    var box = $('toast');
    box.textContent = msg;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.hidden = true; }, 5000);
  }

  function el(tag, className, text, decorative) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    if (decorative) node.setAttribute('aria-hidden', 'true');
    return node;
  }

  /* ---- מי שכבר מחובר נכנס ישירות ----
     השרת מחליט, לא הדפדפן. 401 פשוט משאיר את מסך הכניסה. */
  Api.me({ allowUnauthorized: true })
     .then(function (who) { if (who && who.type === 'user') start(); })
     .catch(function () { /* לא מחובר */ });
})();
