/* ==========================================================
   admin-contracts.js - תבניות חוזים וחוזים בתיק (12.26)
   ----------------------------------------------------------
   הנוסחים נכתבים מחוץ למערכת ומועלים כאן. כל הצוות רואה; רק
   מנהל מעלה ומאשר (השרת אוכף). בתיק: חוזה נוצר רק מתבנית מאושרת,
   ועובר טיוטה -> נשלח -> נחתם.
   ========================================================== */

(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var isAdmin = false;

  var STATUS = { draft: 'טיוטה', approved: 'מאושרת', retired: 'הוצאה משימוש' };
  var SCAN = { clean: 'נסרק ונמצא נקי', pending: 'טרם נסרק', failed: 'הסריקה נכשלה' };
  var CSTATUS = { draft: 'טיוטה', sent: 'נשלח ללקוח', signed: 'נחתם', cancelled: 'בוטל' };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function errorBox() {
    var b = el('p', 'alert alert-error');
    b.setAttribute('role', 'alert');
    b.hidden = true;
    return b;
  }

  function fail(box, err) {
    var msg = err && err.message;
    box.textContent = (typeof msg === 'string' && msg) || 'הפעולה נכשלה.';
    box.hidden = false;
  }

  function field(labelText, ctl) {
    var wrap = el('div', 'field');
    var id = 'ac' + Math.random().toString(36).slice(2, 9);
    var label = el('label', null, labelText);
    label.htmlFor = id;
    ctl.id = id;
    wrap.appendChild(label);
    wrap.appendChild(ctl);
    return wrap;
  }

  function btn(cls, text, onClick) {
    var b = el('button', 'btn ' + cls + ' btn-sm', text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function dateText(iso) {
    return iso ? new Date(iso).toLocaleDateString('he-IL') : '';
  }

  /* ---------------- תבניות (הגדרות) ---------------- */

  function templateRow(t, reload) {
    var li = el('li', 'right-row');
    li.appendChild(el('h4', null, t.name + ' · גרסה ' + t.version));
    li.appendChild(el('p', 'item-note', t.kindLabel + ' · ' + (STATUS[t.status] || t.status) +
      ' · ' + (SCAN[t.scanStatus] || t.scanStatus) + ' · ' + t.filename +
      (t.claimCodes.length ? ' · לסוגי תביעה: ' + t.claimCodes.join(', ') : ' · לכל סוגי התביעה')));
    if (t.approvedAt) {
      li.appendChild(el('p', 'item-note', 'אושרה' + (t.approvedBy ? ' על ידי ' + t.approvedBy : '') +
        ' ב-' + dateText(t.approvedAt)));
    }
    if (t.fields.length) li.appendChild(el('p', 'item-note', 'שדות בתבנית: ' + t.fields.join(', ')));
    if (t.unknownFields.length) {
      li.appendChild(el('p', 'alert alert-error', 'שדות לא מוכרים: ' + t.unknownFields.join(', ') +
        '. יש לתקן בקובץ ולהעלות גרסה חדשה.'));
    }
    var acts = el('div', 'binder-acts');
    if (t.scanStatus === 'clean') {
      var a = el('a', 'btn btn-outline btn-sm', 'הורדה');
      a.href = '/api/office/contract-templates/' + encodeURIComponent(t.id) + '/file';
      acts.appendChild(a);
    }
    if (isAdmin && t.status === 'draft') {
      acts.appendChild(btn('btn-primary', 'אישור', function () {
        if (!confirm('לאשר את "' + t.name + '" גרסה ' + t.version + '? הצוות יוכל להפיק ממנה חוזים, ושמך יירשם כמאשר.')) return;
        Api.setContractTemplateStatus(t.id, 'approved').then(reload, function (x) { alert(x.message); });
      }));
    }
    if (isAdmin && t.status !== 'retired') {
      acts.appendChild(btn('btn-quiet', 'הוצאה משימוש', function () {
        if (!confirm('להוציא משימוש? חוזים קיימים נשארים, אבל לא יופקו ממנה חדשים.')) return;
        Api.setContractTemplateStatus(t.id, 'retired').then(reload, function (x) { alert(x.message); });
      }));
    }
    li.appendChild(acts);
    return li;
  }

  function uploadForm(meta, reload) {
    var form = el('form', 'money-form');
    form.noValidate = true;
    var name = el('input'); name.type = 'text'; name.maxLength = 120;
    var kind = el('select');
    meta.kinds.forEach(function (k) {
      var o = el('option', null, k.label); o.value = k.code; kind.appendChild(o);
    });
    var codes = el('input'); codes.type = 'text'; codes.dir = 'ltr';
    codes.placeholder = 'general-disability, mod-recognition';
    var file = el('input'); file.type = 'file'; file.accept = '.docx,.pdf';
    var box = errorBox();
    form.appendChild(field('שם התבנית (שם קיים = גרסה חדשה)', name));
    form.appendChild(field('סוג', kind));
    form.appendChild(field('קודי סוגי תביעה (ריק = לכולם)', codes));
    form.appendChild(field('קובץ DOCX או PDF', file));
    var send = el('button', 'btn btn-primary btn-sm', 'העלאה');
    send.type = 'submit';
    form.appendChild(send);
    form.appendChild(box);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      box.hidden = true;
      if (name.value.trim().length < 2 || !file.files.length) {
        fail(box, { message: 'צריך שם וקובץ.' });
        return;
      }
      Api.uploadContractTemplate(name.value.trim(), kind.value, codes.value.trim(), file.files[0])
        .then(function (r) {
          if (r.unknownFields && r.unknownFields.length) {
            alert('הקובץ נשמר כטיוטה, אבל יש בו שדות לא מוכרים: ' + r.unknownFields.join(', '));
          }
          return reload();
        }, function (x) { fail(box, x); });
    });
    return form;
  }

  function loadTemplates() {
    var host = $('contractTemplatesBody');
    if (!host) return Promise.resolve();
    function reload() { return loadTemplates(); }
    return Promise.all([Api.contractFields(), Api.contractTemplates()]).then(function (res) {
      var meta = res[0];
      host.textContent = '';
      var ul = el('ul', 'plain-list');
      res[1].templates.forEach(function (t) { ul.appendChild(templateRow(t, reload)); });
      if (!res[1].templates.length) ul.appendChild(el('li', 'item-note', 'עוד לא הועלו תבניות.'));
      host.appendChild(ul);

      var details = el('details');
      details.appendChild(el('summary', null, 'השדות שאפשר לשים בתבנית Word'));
      details.appendChild(el('p', 'item-note',
        'מקלידים בקובץ את השדה כפי שהוא, כולל הסוגריים. המערכת מזהה אותם בהעלאה, ' +
        'ושדה שאינו ברשימה חוסם את האישור.'));
      var fl = el('ul', 'plain-list');
      meta.fields.forEach(function (f) {
        var li = el('li');
        var code = el('code', null, f.placeholder);
        code.dir = 'ltr';
        li.appendChild(code);
        li.appendChild(document.createTextNode(' - ' + f.label));
        fl.appendChild(li);
      });
      details.appendChild(fl);
      host.appendChild(details);

      if (isAdmin) {
        host.appendChild(el('h3', null, 'העלאת תבנית'));
        host.appendChild(uploadForm(meta, reload));
      }
    });
  }

  /* ---------------- חוזים בתיק ---------------- */

  function contractRow(caseId, k) {
    var li = el('li', 'money-row');
    var text = k.name + ' (גרסה ' + k.version + ') · ' + (CSTATUS[k.status] || k.status);
    if (k.status === 'signed' && k.signedAt) text += ' ב-' + dateText(k.signedAt);
    else if (k.status === 'sent' && k.sentAt) text += ' ב-' + dateText(k.sentAt);
    li.appendChild(el('span', null, text));
    var reload = function () { return loadCase(caseId); };
    var err = function (x) { alert(x.message); };
    if (k.status === 'draft') {
      li.appendChild(btn('btn-outline', 'סימון כנשלח', function () {
        Api.setCaseContractStatus(k.id, { status: 'sent' }).then(reload, err);
      }));
    }
    if (k.status === 'draft' || k.status === 'sent') {
      li.appendChild(btn('btn-primary', 'נחתם', function () {
        var d = prompt('תאריך החתימה (YYYY-MM-DD):', new Date().toISOString().slice(0, 10));
        if (!d) return;
        Api.setCaseContractStatus(k.id, { status: 'signed', signed_at: d }).then(reload, err);
      }));
    }
    if (k.status !== 'cancelled') {
      li.appendChild(btn('btn-quiet', 'ביטול', function () {
        if (!confirm('לבטל את החוזה? הרישום יישאר בהיסטוריה.')) return;
        Api.setCaseContractStatus(k.id, { status: 'cancelled' }).then(reload, err);
      }));
    }
    return li;
  }

  function loadCase(caseId) {
    var host = $('caseContractsBody');
    if (!host || !caseId) return Promise.resolve();
    return Api.caseContracts(caseId).then(function (data) {
      host.textContent = '';
      var ul = el('ul', 'plain-list');
      data.contracts.forEach(function (k) { ul.appendChild(contractRow(caseId, k)); });
      if (!data.contracts.length) ul.appendChild(el('li', 'item-note', 'אין חוזים בתיק.'));
      host.appendChild(ul);

      if (!data.available.length) {
        host.appendChild(el('p', 'item-note', 'אין תבנית מאושרת לסוג התביעה הזה. ' +
          'תבניות מעלים ומאשרים במסך ההגדרות.'));
        return;
      }
      var form = el('form', 'money-form');
      form.noValidate = true;
      var sel = el('select');
      data.available.forEach(function (t) {
        var o = el('option', null, t.name + ' (גרסה ' + t.version + ')');
        o.value = t.id;
        sel.appendChild(o);
      });
      form.appendChild(field('חוזה חדש מתבנית', sel));
      var add = el('button', 'btn btn-primary btn-sm', 'יצירה');
      add.type = 'submit';
      form.appendChild(add);
      var box = errorBox();
      form.appendChild(box);
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        Api.addCaseContract(caseId, sel.value).then(function () { return loadCase(caseId); },
                                                    function (x) { fail(box, x); });
      });
      host.appendChild(form);

      /* מה ייכנס לשדות, ומה חסר בתיק */
      var details = el('details');
      details.appendChild(el('summary', null, 'נתוני התיק לשדות החוזה'));
      details.addEventListener('toggle', function once() {
        if (!details.open || details.dataset.loaded) return;
        details.dataset.loaded = '1';
        Api.caseContractValues(caseId).then(function (v) {
          var dl = el('dl', 'money-sum');
          v.values.forEach(function (f) {
            dl.appendChild(el('dt', null, f.label));
            dl.appendChild(el('dd', f.value ? null : 'item-note', f.value || 'חסר בתיק'));
          });
          details.appendChild(dl);
        }, function (x) { details.appendChild(el('p', 'alert alert-error', x.message)); });
      });
      host.appendChild(details);
    });
  }

  window.AdminContracts = {
    loadTemplates: function (staff) {
      isAdmin = !!(staff && staff.role === 'admin');
      return loadTemplates();
    },
    loadCase: loadCase
  };
})();
