/* ==========================================================
   api.js - השכבה היחידה שמדברת עם השרת.

   למה קובץ נפרד
   --------------
   עד 13.09 הדפדפן היה מקור האמת: data.js החזיק את כל הלקוחות,
   את הסיסמאות ואת חוקי העסק, ו-CaseStore כתב שינויים ל-
   localStorage. הזהות נקבעה בדפדפן, ולכן אפשר היה להתחזות לכל
   לקוח בשורה אחת בקונסולה.

   עכשיו הדפדפן אינו יודע דבר. הוא שואל את השרת מי המשתמש
   (/api/me), מקבל ממנו נתונים, ושולח אליו פעולות. אין כאן
   מצב מקומי שאפשר לזייף.

   אין fallback
   ------------
   כישלון שרת מציג שגיאה. הוא אינו נופל חזרה ל-localStorage
   ואינו מציג נתונים ישנים - מסך שמראה מידע שגוי על תיק משפטי
   גרוע ממסך שאומר "לא הצלחנו לטעון".
   ========================================================== */
(function (global) {
  'use strict';

  var CSRF_COOKIE = 'portal_csrf';

  function readCookie(name) {
    var parts = ('; ' + document.cookie).split('; ' + name + '=');
    return parts.length === 2 ? parts.pop().split(';').shift() : null;
  }

  /** שגיאה שמגיעה מהשרת, עם הקוד כדי שהקורא יוכל להבחין. */
  function ApiError(status, message) {
    this.name = 'ApiError';
    this.status = status;
    /* detail יכול להיות גם אובייקט {code, message} - למשל אזהרה שדורשת
       אישור מפורש (classification_mismatch). */
    if (message && typeof message === 'object') {
      this.code = message.code || null;
      message = message.message;
    }
    this.message = message || 'הפעולה נכשלה.';
  }
  ApiError.prototype = Object.create(Error.prototype);

  function request(method, path, body, options) {
    options = options || {};
    var init = {
      method: method,
      /* same-origin: ה-cookie של ה-session חייב להישלח, והוא
         HttpOnly ולכן ה-JS אינו רואה אותו ואינו יכול לצרף אותו ידנית. */
      credentials: 'same-origin',
      headers: {},
    };

    if (method !== 'GET') {
      /* טוקן ה-CSRF יושב ב-cookie קריא ונשלח בכותרת. השרת משווה
         בין השניים - תבנית double-submit. */
      var csrf = readCookie(CSRF_COOKIE);
      if (csrf) init.headers['X-CSRF-Token'] = csrf;
    }

    if (body instanceof FormData) {
      init.body = body;               // הדפדפן קובע boundary בעצמו
    } else if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    return fetch(path, init).then(function (response) {
      if (response.status === 204) return null;

      return response.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }

        if (response.ok) return data;

        /* 401 על נתיב מוגן = ה-session נגמר. ההפניה לכניסה היא
           התנהגות נכונה, אך לא כשאנחנו *בתוך* מסך הכניסה. */
        if (response.status === 401 && !options.allowUnauthorized) {
          Api.onUnauthorized();
        }
        throw new ApiError(response.status, (data && data.detail) || null);
      });
    }, function () {
      throw new ApiError(0, 'אין חיבור לשרת. בדוק את החיבור לרשת ונסה שוב.');
    });
  }

  var Api = {
    ApiError: ApiError,

    /** נקרא כשה-session פג. נדרס בדפים שמטפלים בזה בעצמם. */
    onUnauthorized: function () {
      if (location.pathname.indexOf('index.html') === -1) {
        location.replace('index.html');
      }
    },

    get:  function (path, options) { return request('GET', path, undefined, options); },
    post: function (path, body, options) { return request('POST', path, body, options); },

    /* חשוף עבור בקשה שאינה יכולה לעבור דרך request() - כרגע רק
       הניתוח המקצועי, שקורא את התשובה כזרם. */
    csrfToken: function () { return readCookie(CSRF_COOKIE); },

    // ---- זהות ----
    me: function (options) { return Api.get('/api/me', options); },

    // ---- לקוח ----
    requestOtp: function (nationalId) {
      return Api.post('/api/client/auth/request-otp',
                      { national_id: nationalId }, { allowUnauthorized: true });
    },
    verifyOtp: function (nationalId, code) {
      return Api.post('/api/client/auth/verify-otp',
                      { national_id: nationalId, code: code },
                      { allowUnauthorized: true });
    },
    clientLogout: function () { return Api.post('/api/client/auth/logout'); },
    clientCases:  function () { return Api.get('/api/client/cases'); },
    clientCase:   function (id) { return Api.get('/api/client/cases/' + encodeURIComponent(id)); },

    replyToDocument: function (documentId, kind, text) {
      return Api.post('/api/client/documents/' +
                      encodeURIComponent(documentId) + '/replies',
                      { kind: kind, text: text || null });
    },

    uploadFile: function (documentId, file) {
      var form = new FormData();
      form.append('file', file);
      return Api.post('/api/client/documents/' +
                      encodeURIComponent(documentId) + '/files', form);
    },

    // ---- צוות ----
    staffLogin: function (email, password) {
      return Api.post('/api/office/auth/login',
                      { email: email, password: password },
                      { allowUnauthorized: true });
    },
    // אימות דו-שלבי. ticket מגיע מ-staffLogin; בלעדיו - מחובר שמפעיל מיוזמתו.
    mfaVerify: function (ticket, code) {
      return Api.post('/api/office/auth/verify-2fa', { ticket: ticket, code: code },
                      { allowUnauthorized: true });
    },
    mfaEnrollStart: function (ticket) {
      return Api.post('/api/office/auth/mfa/enroll/start', { ticket: ticket || null },
                      { allowUnauthorized: true });
    },
    mfaEnrollConfirm: function (ticket, code) {
      return Api.post('/api/office/auth/mfa/enroll/confirm',
                      { ticket: ticket || null, code: code },
                      { allowUnauthorized: true });
    },
    staffLogout: function () { return Api.post('/api/office/auth/logout'); },

    // ---- פתיחת תיק ועריכה (api_intake.py) ----
    intakeLookup: function (nationalId) {
      return Api.post('/api/office/intake/lookup', { national_id: nationalId });
    },
    createCase: function (body) { return Api.post('/api/office/cases', body); },
    updateClient: function (id, body) {
      return Api.post('/api/office/clients/' + encodeURIComponent(id) + '/update', body);
    },
    updateCase: function (id, body) {
      return Api.post('/api/office/cases/' + encodeURIComponent(id) + '/update', body);
    },
    officeCases: function () { return Api.get('/api/office/cases'); },
    officeCase:  function (id) { return Api.get('/api/office/cases/' + encodeURIComponent(id)); },

    setStage: function (caseId, stageTemplateId, note) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/stage-events',
                      { stage_template_id: stageTemplateId, note: note || null });
    },
    reviewDocument: function (documentId, decision, rejectReason, acknowledgeMismatch) {
      return Api.post('/api/office/documents/' + encodeURIComponent(documentId) + '/review',
                      { decision: decision, reject_reason: rejectReason || null,
                        acknowledge_mismatch: !!acknowledgeMismatch });
    },
    /* סיווג (שלב 4). השרת דורש can_view_medical. */
    classification: function (documentId, fileId) {
      return Api.get('/api/office/documents/' + encodeURIComponent(documentId) +
                     '/files/' + encodeURIComponent(fileId) + '/classification');
    },
    reviewClassification: function (documentId, fileId, action, kind) {
      return Api.post('/api/office/documents/' + encodeURIComponent(documentId) +
                      '/files/' + encodeURIComponent(fileId) + '/classification/review',
                      { action: action, kind: kind || null });
    },
    documentKinds: function () { return Api.get('/api/office/document-kinds'); },
    addDocument: function (caseId, name, guidance, isRequired, templateId) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/documents',
                      { name: name, guidance: guidance, is_required: !!isRequired,
                        template_id: templateId || null });
    },
    sendMessage: function (caseId, title, body, important) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/messages',
                      { title: title, body: body, is_important: !!important });
    },
    recordDecision: function (caseId, decision) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/decisions',
                      decision);
    },
    cancelDocument: function (documentId) {
      return Api.post('/api/office/documents/' +
                      encodeURIComponent(documentId) + '/cancel');
    },
    documentTemplates: function (caseId) {
      return Api.get('/api/office/cases/' + encodeURIComponent(caseId) +
                     '/document-templates');
    },
    /* limit נדרש כי כניסות למערכת נרשמות בתדירות גבוהה, ובלי
       חלון גדול מספיק הן דוחקות את הפעולות המשמעותיות מחוץ
       ל-N האחרונים. השרת מגביל ל-200 ממילא. */
    /* שלב ו': לקוחות, קטלוגים ותיקים שהושלמו. קריאה בלבד. */
    officeClients: function (q) {
      return Api.get('/api/office/clients' +
                     (q ? '?q=' + encodeURIComponent(q) : ''));
    },
    officeCatalogs: function () { return Api.get('/api/office/catalogs'); },
    setAutoDocuments: function (enabled) {
      return Api.post('/api/office/settings/auto-documents', { enabled: !!enabled });
    },
    /* /closed-cases ולא /cases/closed: הנתיב השני נתפס על ידי
       /api/office/cases/{case_id} שרשום לפניו. */
    officeClosedCases: function () { return Api.get('/api/office/closed-cases'); },

    /* קלסר המסמכים: מבט רוחבי, חוצה תיקים. */
    officeDocuments: function (status, limit) {
      var q = [];
      if (status) q.push('status=' + encodeURIComponent(status));
      if (limit)  q.push('limit=' + encodeURIComponent(limit));
      return Api.get('/api/office/documents' + (q.length ? '?' + q.join('&') : ''));
    },

    /* כתובת הורדה, לא קריאה. הדפדפן ניגש אליה ישירות דרך
       href, ולכן היא מחזירה מחרוזת ולא Promise. */
    officeFileUrl: function (documentId, fileId) {
      return '/api/office/documents/' + encodeURIComponent(documentId) +
             '/files/' + encodeURIComponent(fileId);
    },
    officeCleanPdfUrl: function (documentId, fileId) {
      return Api.officeFileUrl(documentId, fileId) + '/clean.pdf';
    },
    mailbox: function () { return Api.get('/api/office/mailbox'); },
    casePayments: function (caseId) {
      return Api.get('/api/office/cases/' + encodeURIComponent(caseId) + '/payments');
    },
    setFeeAgreement: function (caseId, body) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/fee-agreement', body);
    },
    addBenefitPayment: function (caseId, body) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/benefit-payments', body);
    },
    cancelBenefitPayment: function (id) {
      return Api.post('/api/office/benefit-payments/' + encodeURIComponent(id) + '/cancel');
    },
    addFeePayment: function (caseId, body) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/fee-payments', body);
    },
    cancelFeePayment: function (id) {
      return Api.post('/api/office/fee-payments/' + encodeURIComponent(id) + '/cancel');
    },
    clientPayments: function () { return Api.get('/api/client/payments'); },
    clientCalculators: function () { return Api.get('/api/client/calculators'); },
    computeCalculator: function (id, inputs) {
      return Api.post('/api/client/calculators/' + encodeURIComponent(id), { inputs: inputs });
    },
    clientRights: function () { return Api.get('/api/client/rights'); },
    calcParameters: function () { return Api.get('/api/office/calc-parameters'); },
    addCalcParameter: function (body) { return Api.post('/api/office/calc-parameters', body); },
    reviewCalcParameter: function (id, action) {
      return Api.post('/api/office/calc-parameters/' + encodeURIComponent(id) + '/review',
                      { action: action });
    },
    officeRights: function () { return Api.get('/api/office/rights'); },
    addCharge: function (caseId, body) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/charges', body);
    },
    cancelCharge: function (id) {
      return Api.post('/api/office/charges/' + encodeURIComponent(id) + '/cancel');
    },
    receivables: function () { return Api.get('/api/office/receivables'); },
    contractFields: function () { return Api.get('/api/office/contract-fields'); },
    contractTemplates: function () { return Api.get('/api/office/contract-templates'); },
    uploadContractTemplate: function (name, kind, claimCodes, file) {
      var form = new FormData();
      form.append('file', file);
      return Api.post('/api/office/contract-templates?name=' + encodeURIComponent(name) +
                      '&kind=' + encodeURIComponent(kind) +
                      '&claim_codes=' + encodeURIComponent(claimCodes || ''), form);
    },
    setContractTemplateStatus: function (id, status) {
      return Api.post('/api/office/contract-templates/' + encodeURIComponent(id) + '/status',
                      { status: status });
    },
    caseContracts: function (caseId) {
      return Api.get('/api/office/cases/' + encodeURIComponent(caseId) + '/contracts');
    },
    caseContractValues: function (caseId) {
      return Api.get('/api/office/cases/' + encodeURIComponent(caseId) + '/contract-values');
    },
    addCaseContract: function (caseId, templateId) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/contracts',
                      { template_id: templateId });
    },
    setCaseContractStatus: function (id, body) {
      return Api.post('/api/office/case-contracts/' + encodeURIComponent(id) + '/status', body);
    },
    legalDeadlines: function () { return Api.get('/api/office/deadlines'); },
    setLegalDeadline: function (code, days, source) {
      return Api.post('/api/office/deadlines/' + encodeURIComponent(code),
                      { days: days, source: source });
    },
    revokeLegalDeadline: function (code) {
      return Api.post('/api/office/deadlines/' + encodeURIComponent(code) + '/revoke');
    },
    saveRight: function (body) { return Api.post('/api/office/rights', body); },
    setRightStatus: function (id, status) {
      return Api.post('/api/office/rights/' + encodeURIComponent(id) + '/status', { status: status });
    },
    mailboxFileUrl: function (id) {
      return '/api/office/mailbox/' + encodeURIComponent(id) + '/file';
    },
    mailboxAssign: function (id, documentId) {
      return Api.post('/api/office/mailbox/' + encodeURIComponent(id) + '/assign',
                      { document_id: documentId });
    },
    mailboxDiscard: function (id) {
      return Api.post('/api/office/mailbox/' + encodeURIComponent(id) + '/discard');
    },
    officeBinderUrl: function (caseId) {
      return '/api/office/cases/' + encodeURIComponent(caseId) + '/binder.pdf';
    },

    auditLog: function (caseId, limit) {
      var q = [];
      if (caseId) q.push('case_id=' + encodeURIComponent(caseId));
      if (limit)  q.push('limit=' + encodeURIComponent(limit));
      return Api.get('/api/office/audit-log' + (q.length ? '?' + q.join('&') : ''));
    },

    // ---- חיפוש רוחבי ----
    /* kinds הוא רשימה מופרדת בפסיקים לצמצום המקורות. הוא קיים
       כבר עכשיו כדי ששכבת החיפוש בשפה טבעית, כשתגיע, תשתמש
       באותה נקודת קצה ולא תצטרך נתיב משלה. */
    search: function (q, kinds) {
      var parts = ['q=' + encodeURIComponent(q)];
      if (kinds) parts.push('kinds=' + encodeURIComponent(kinds));
      return Api.get('/api/office/search?' + parts.join('&'));
    },
    /* allowUnauthorized חיוני: הקטלוג נטען בזמן אתחול המודול,
       כלומר גם כשמסך הכניסה של הצוות מוצג. בלעדיו ה-401
       מפעיל את onUnauthorized, והדף מועף ל-index.html -
       כלומר אי אפשר להגיע כלל למסך הכניסה של הצוות. */
    searchKinds: function () {
      return Api.get('/api/office/search/kinds', { allowUnauthorized: true });
    },

    // ---- משימות ----
    /* המיון והמדרגות מגיעים מהשרת. הדפדפן אינו מחשב דחיפות
       ואינו ממיין מחדש - אחרת שני מסכים היו יכולים לסטות. */
    officeTasks: function (query) {
      var parts = [];
      query = query || {};
      if (query.assignee) parts.push('assignee=' + encodeURIComponent(query.assignee));
      if (query.status)   parts.push('status=' + encodeURIComponent(query.status));
      if (query.bucket)   parts.push('bucket=' + encodeURIComponent(query.bucket));
      if (query.includeDone) parts.push('include_done=true');
      return Api.get('/api/office/tasks' + (parts.length ? '?' + parts.join('&') : ''));
    },
    caseTasks: function (caseId) {
      return Api.get('/api/office/cases/' + encodeURIComponent(caseId) + '/tasks');
    },
    taskTypes: function () { return Api.get('/api/office/task-types'); },
    officeStaff: function () { return Api.get('/api/office/staff'); },

    createTask: function (caseId, task) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/tasks',
                      task);
    },
    updateTask: function (taskId, task) {
      return Api.post('/api/office/tasks/' + encodeURIComponent(taskId) + '/update',
                      task);
    },
    reassignTask: function (taskId, userId) {
      return Api.post('/api/office/tasks/' + encodeURIComponent(taskId) + '/assignee',
                      { assignee_user_id: userId || null });
    },
    completeTask: function (taskId) {
      return Api.post('/api/office/tasks/' + encodeURIComponent(taskId) + '/complete');
    },
    reopenTask: function (taskId) {
      return Api.post('/api/office/tasks/' + encodeURIComponent(taskId) + '/reopen');
    },

    // ---- דרישות מהלקוח ----
    /* דרישה ומשלוח הם שני דברים. createRequirement יוצרת את מה
       שהלקוח צריך לעשות; sendRequirement היא ניסיון מסירה. */
    requirements: function (caseId) {
      return Api.get('/api/office/cases/' + encodeURIComponent(caseId) + '/requirements');
    },
    createRequirement: function (caseId, body) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/requirements', body);
    },
    updateRequirement: function (id, body) {
      return Api.post('/api/office/requirements/' + encodeURIComponent(id) + '/update', body);
    },
    completeRequirement: function (id) {
      return Api.post('/api/office/requirements/' + encodeURIComponent(id) + '/complete');
    },
    cancelRequirement: function (id) {
      return Api.post('/api/office/requirements/' + encodeURIComponent(id) + '/cancel');
    },
    sendRequirement: function (id, channel) {
      return Api.post('/api/office/requirements/' + encodeURIComponent(id) + '/send',
                      { channel: channel });
    },
    requirementDeliveries: function (id) {
      return Api.get('/api/office/requirements/' + encodeURIComponent(id) + '/deliveries');
    },
    createReminder: function (id, rule) {
      return Api.post('/api/office/requirements/' + encodeURIComponent(id) + '/reminders',
                      rule);
    },
    setReminderState: function (reminderId, isPaused) {
      return Api.post('/api/office/reminders/' + encodeURIComponent(reminderId) + '/state',
                      { is_paused: !!isPaused });
    },

    // ---- שיחה ----
    conversation: function (caseId) {
      return Api.get('/api/office/cases/' + encodeURIComponent(caseId) + '/conversation');
    },
    sendConversation: function (caseId, body, requirementId) {
      return Api.post('/api/office/cases/' + encodeURIComponent(caseId) + '/conversation',
                      { body: body, requirement_id: requirementId || null });
    },
    markConversationRead: function (messageId) {
      return Api.post('/api/office/conversation/' + encodeURIComponent(messageId) + '/read');
    },
    clientConversation: function () { return Api.get('/api/client/conversation'); },
    clientSendMessage: function (body, requirementId) {
      return Api.post('/api/client/conversation',
                      { body: body, requirement_id: requirementId || null });
    },
  };

  global.Api = Api;

})(window);
