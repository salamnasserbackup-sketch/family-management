(function () {
  'use strict';
  var L = Logic;
  var ANDROID = window.AndroidBridge || null;
  var $root = document.getElementById('root');

  /* ---------- kleine Helfer ---------- */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    for (var k in attrs || {}) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'selected') el[k] = true;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(function (x) { add(el, x); });
    else el.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }
  var money = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
  function eur(n) { return money.format(n || 0); }
  function today() { var d = new Date(); return L.fmt(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function num(v) {
    var s = String(v).trim().replace(/[€\s]/g, '');
    if (s.indexOf(',') >= 0) s = s.replace(/\./g, '').replace(',', '.');
    var n = Number(s);
    return isFinite(n) ? n : NaN;
  }
  function load(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function drop(k) { try { localStorage.removeItem(k); } catch (e) { } }
  function toast(msg) {
    var old = document.querySelector('.toast'); if (old) old.remove();
    var t = h('div', { class: 'toast', role: 'status' }, msg);
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 4500);
  }

  /* ---------- Daten und Synchronisation ---------- */
  var cfg = load('uh.cfg', null);          // {url,key} oder {demo:true}
  var state = null, queue = [], syncing = false, status = '', statusBad = false;

  function initData() {
    if (!cfg) return;
    state = load('uh.state', null) || (cfg.demo ? demoState() : L.defaultState());
    queue = cfg.demo ? [] : load('uh.queue', []);
    queue.forEach(function (op) { L.applyOp(state, JSON.parse(JSON.stringify(op))); });
  }

  function api(action, body, config) {
    var c = config || cfg;
    var payload = { key: c.key, action: action };
    for (var k in body || {}) payload[k] = body[k];
    /* text/plain vermeidet eine Vorab-Anfrage, die Apps Script nicht beantwortet. */
    return fetch(c.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json(); }, function () { throw new Error('Keine Verbindung.'); })
      .then(function (j) { if (!j.ok) throw new Error(j.error || 'Fehler'); return j; },
        function (e) { throw new Error(e.message === 'Keine Verbindung.' ? e.message : 'Unerwartete Antwort. Bitte Adresse und Freigabe des Skripts prüfen.'); });
  }

  function setStatus(text, bad) {
    status = text; statusBad = !!bad;
    var el = document.getElementById('status');
    if (el) { el.textContent = text; el.className = 'status' + (bad ? ' bad' : ''); }
  }

  function commit(ops) {
    ops.forEach(function (op) {
      L.applyOp(state, op);
      if (!cfg.demo) queue.push(JSON.parse(JSON.stringify(op)));
    });
    save('uh.state', state);
    if (!cfg.demo) { save('uh.queue', queue); sync(); }
    pushNative();
    render();
  }
  function saveItem(coll, item) { item.updatedAt = new Date().toISOString(); commit([{ type: 'save', coll: coll, item: item }]); }
  function deleteItem(coll, id) { commit([{ type: 'delete', coll: coll, id: id }]); }

  function sync() {
    if (!cfg || cfg.demo || syncing) return;
    syncing = true;
    var sent = queue.slice(0, 50), used = cfg;
    setStatus(sent.length ? 'Speichert …' : 'Lädt …');
    api('sync', { ops: sent }).then(function (r) {
      syncing = false;
      if (cfg !== used) return;
      queue = queue.slice(sent.length);
      var before = JSON.stringify(state);
      state = r.state;
      queue.forEach(function (op) { L.applyOp(state, JSON.parse(JSON.stringify(op))); });
      save('uh.state', state); save('uh.queue', queue);
      setStatus('✓ Gespeichert');
      if (r.warning) toast(r.warning);
      if (JSON.stringify(state) !== before) { pushNative(); if (!sheetOpen()) render(); }
      if (queue.length) sync();
    }).catch(function (e) {
      syncing = false;
      setStatus(queue.length && e.message === 'Keine Verbindung.' ? 'Offline – wird später gesendet' : e.message, true);
    });
  }

  function pushNative() {
    if (!ANDROID) return;
    try {
      ANDROID.setServer(cfg && !cfg.demo ? cfg.url : '', cfg && !cfg.demo ? cfg.key : '');
      ANDROID.setReminders(JSON.stringify(cfg && !cfg.demo ? L.notifications(state, today(), 400).slice(0, 60) : []));
    } catch (e) { }
  }

  function connect(url, key) {
    url = url.trim(); key = key.trim();
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) return Promise.reject(new Error('Die Adresse muss mit https://script.google.com/ beginnen und auf /exec enden.'));
    var c = { url: url, key: key };
    return api('sync', { ops: [] }, c).then(function (r) {
      cfg = c; state = r.state; queue = [];
      save('uh.cfg', cfg); save('uh.state', state); drop('uh.queue');
      pushNative(); location.hash = '#start'; render(); setStatus('✓ Verbunden');
      if (ANDROID) try { ANDROID.askNotifications(); } catch (e) { }
    });
  }
  function disconnect() {
    drop('uh.cfg'); drop('uh.state'); drop('uh.queue');
    cfg = null; state = null; queue = [];
    pushNative(); location.hash = ''; render();
  }

  /* Verbindungscode für das zweite Gerät. */
  function makeCode() { return 'FM1.' + btoa(JSON.stringify([cfg.url, cfg.key])); }
  function readCode(s) {
    try { var a = JSON.parse(atob(s.trim().replace(/^(FM1|UH1)\./, ''))); return { url: a[0], key: a[1] }; }
    catch (e) { return null; }
  }

  /* ---------- Formulare ---------- */
  var sheetClose = null;
  function sheetOpen() { return !!sheetClose; }
  function openSheet(title, body) {
    closeSheet(true);
    var overlay = h('div', { class: 'overlay', onclick: function (e) { if (e.target === overlay && !body.querySelector('input,textarea')) closeSheet(); } },
      h('div', { class: 'sheet', role: 'dialog', 'aria-label': title },
        h('div', { class: 'top' }, h('h1', null, title), h('button', { class: 'iconbtn', 'aria-label': 'Schließen', onclick: function () { closeSheet(); } }, '✕')),
        body));
    document.body.appendChild(overlay);
    if (!(history.state && history.state.sheet)) history.pushState({ sheet: true }, '');
    sheetClose = function () { overlay.remove(); sheetClose = null; };
  }
  function closeSheet(keepHistory) {
    if (!sheetClose) return;
    sheetClose();
    if (!keepHistory && history.state && history.state.sheet) history.back();
  }
  window.addEventListener('popstate', function () { if (sheetClose) sheetClose(); render(); });

  function field(label, input) { return h('label', null, label, input); }
  function input(name, value, attrs) {
    var a = { name: name, value: value === undefined || value === null ? '' : value, type: 'text' };
    for (var k in attrs || {}) a[k] = attrs[k];
    return h('input', a);
  }
  function select(name, value, options) {
    var el = h('select', { name: name }, options.map(function (o) { return h('option', { value: o[0] }, o[1]); }));
    el.value = value;
    return el;
  }
  function form(fields, onSubmit, extra) {
    return h('form', {
      novalidate: true,
      onsubmit: function (e) {
        e.preventDefault();
        var data = {};
        Array.prototype.forEach.call(e.target.elements, function (el) {
          if (!el.name) return;
          if (el.type === 'checkbox') { data[el.name] = data[el.name] || []; if (el.checked) data[el.name].push(el.value); }
          else data[el.name] = el.value.trim();
        });
        var error = onSubmit(data);
        if (error) toast(error); else closeSheet();
      }
    }, fields, h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'submit' }, 'Speichern'), extra));
  }
  function deleteButton(label, fn) {
    return h('button', { class: 'btn danger', type: 'button', onclick: function () { if (confirm(label + ' wirklich löschen?')) { closeSheet(); fn(); } } }, 'Löschen');
  }

  function remindChecks(selected) {
    var values = [180, 90, 60, 30, 14, 7, 1];
    (selected || []).forEach(function (v) { if (values.indexOf(v) < 0 && v !== 0) values.push(v); });
    values.sort(function (a, b) { return b - a; });
    return h('fieldset', null, h('label', null, 'Erinnern vorher (am Tag selbst immer)'),
      h('div', { class: 'checks' }, values.map(function (v) {
        return h('label', null, h('input', { type: 'checkbox', name: 'remind', value: v, checked: (selected || []).indexOf(v) >= 0 }), v === 1 ? '1 Tag' : v + ' Tage');
      })));
  }
  function areaOptions() { return state.areas.map(function (a) { return [a.id, a.icon + ' ' + a.name]; }); }
  function payerOptions() { var n = state.settings.names; return [['gemeinsam', 'Gemeinsam'], ['p1', n[0]], ['p2', n[1]]]; }
  function payerName(p) { var n = state.settings.names; return p === 'p1' ? n[0] : p === 'p2' ? n[1] : 'Gemeinsam'; }
  function areaOf(id) { return state.areas.filter(function (a) { return a.id === id; })[0] || { id: id, name: 'Ohne Bereich', icon: '📁' }; }

  function editContract(c, areaId) {
    var isNew = !c;
    c = c || { id: uid(), areaId: areaId || state.areas[0].id, kind: 'ausgabe', interval: 'monat', payer: 'gemeinsam', noticeValue: 3, noticeUnit: 'monate', renewMonths: 12, remindDays: state.settings.reminderDays.slice() };
    openSheet(isNew ? 'Neuer Vertrag' : 'Vertrag ändern', form([
      field('Bezeichnung *', input('title', c.title, { placeholder: 'z. B. Kfz-Versicherung' })),
      h('div', { class: 'two' },
        field('Bereich', select('areaId', c.areaId, areaOptions())),
        field('Anbieter', input('provider', c.provider))),
      h('div', { class: 'two' },
        field('Art', select('kind', c.kind, [['ausgabe', 'Ausgabe'], ['einnahme', 'Einnahme (z. B. Miete)']])),
        field('Wer zahlt / bekommt', select('payer', c.payer, payerOptions()))),
      h('div', { class: 'two' },
        field('Betrag in € *', input('amount', c.amount === undefined ? '' : String(c.amount).replace('.', ','), { inputmode: 'decimal' })),
        field('Zahlung', select('interval', c.interval, Object.keys(L.INTERVALS).map(function (k) { return [k, L.INTERVALS[k].label]; })))),
      h('fieldset', null, h('legend', null, 'Laufzeit und Kündigung'),
        h('div', { class: 'two' },
          field('Beginn', input('start', c.start, { type: 'date' })),
          field('Vertragsende', input('end', c.end, { type: 'date' }))),
        h('div', { class: 'two' },
          field('Kündigungsfrist', input('noticeValue', c.noticeValue, { type: 'number', min: 0 })),
          field('Einheit', select('noticeUnit', c.noticeUnit, [['tage', 'Tage'], ['wochen', 'Wochen'], ['monate', 'Monate']]))),
        field('Ohne Kündigung …', select('renewMonths', String(c.renewMonths || 0), [['0', 'endet der Vertrag automatisch'], ['1', 'verlängert er sich monatlich'], ['3', 'verlängert er sich um 3 Monate'], ['6', 'verlängert er sich um 6 Monate'], ['12', 'verlängert er sich um 1 Jahr'], ['24', 'verlängert er sich um 2 Jahre']])),
        h('div', { class: 'checks' }, h('label', null, h('input', { type: 'checkbox', name: 'cancelled', value: '1', checked: c.cancelled }), 'Schon gekündigt')),
        remindChecks(c.remindDays)),
      h('fieldset', null, h('legend', null, 'Kontakt und Vertragsdaten'),
        h('div', { class: 'two' },
          field('Vertrags-/Kundennummer', input('contractNo', c.contractNo)),
          field('Ansprechpartner', input('contactName', c.contactName))),
        h('div', { class: 'two' },
          field('Telefon', input('phone', c.phone, { type: 'tel' })),
          field('E-Mail', input('email', c.email, { type: 'email' }))),
        field('Webseite / Kundenportal', input('website', c.website, { type: 'url' })),
        field('Anschrift', input('address', c.address)),
        field('Notizen', h('textarea', { name: 'notes', value: c.notes || '' })))
    ], function (d) {
      var amount = num(d.amount);
      if (!d.title) return 'Bitte eine Bezeichnung eingeben.';
      if (!d.amount || isNaN(amount) || amount < 0) return 'Bitte den Betrag als Zahl eingeben, z. B. 49,90.';
      if (d.start && d.end && d.end < d.start) return 'Das Vertragsende liegt vor dem Beginn.';
      var item = {};
      for (var k in c) item[k] = c[k];
      for (var f in d) if (f !== 'remind' && f !== 'cancelled') item[f] = d[f];
      item.amount = amount;
      item.noticeValue = Math.max(0, Number(d.noticeValue) || 0);
      item.renewMonths = Number(d.renewMonths);
      item.cancelled = !!(d.cancelled && d.cancelled.length);
      item.remindDays = (d.remind || []).map(Number);
      saveItem('contracts', item);
    }, isNew ? null : deleteButton(c.title, function () { deleteItem('contracts', c.id); location.hash = '#vertraege'; })));
  }

  function editBooking(b, areaId) {
    var isNew = !b;
    b = b || { id: uid(), areaId: areaId || state.areas[0].id, kind: 'ausgabe', payer: 'gemeinsam', date: today() };
    openSheet(isNew ? 'Neue Buchung' : 'Buchung ändern', form([
      field('Wofür *', input('title', b.title, { placeholder: 'z. B. Zahnarzt-Rechnung' })),
      h('div', { class: 'two' },
        field('Betrag in € *', input('amount', b.amount === undefined ? '' : String(b.amount).replace('.', ','), { inputmode: 'decimal' })),
        field('Datum', input('date', b.date, { type: 'date' }))),
      h('div', { class: 'two' },
        field('Art', select('kind', b.kind, [['ausgabe', 'Ausgabe'], ['einnahme', 'Einnahme']])),
        field('Wer zahlt / bekommt', select('payer', b.payer, payerOptions()))),
      field('Bereich', select('areaId', b.areaId, areaOptions())),
      field('Notiz', h('textarea', { name: 'notes', value: b.notes || '' }))
    ], function (d) {
      var amount = num(d.amount);
      if (!d.title) return 'Bitte eintragen, wofür die Buchung ist.';
      if (!d.amount || isNaN(amount) || amount < 0) return 'Bitte den Betrag als Zahl eingeben, z. B. 49,90.';
      if (!L.isDate(d.date)) return 'Bitte ein Datum wählen.';
      var item = { id: b.id }; for (var f in d) item[f] = d[f];
      item.amount = amount;
      saveItem('bookings', item);
    }, isNew ? null : deleteButton(b.title, function () { deleteItem('bookings', b.id); })));
  }

  function editReminder(r, areaId) {
    var isNew = !r;
    r = r || { id: uid(), areaId: areaId || state.areas[0].id, repeat: 'nie', remindDays: [7, 1] };
    openSheet(isNew ? 'Neuer Termin' : 'Termin ändern', form([
      field('Woran erinnern? *', input('title', r.title, { placeholder: 'z. B. TÜV Auto, U-Untersuchung' })),
      h('div', { class: 'two' },
        field('Datum *', input('date', r.date, { type: 'date' })),
        field('Wiederholen', select('repeat', r.repeat, [['nie', 'nicht'], ['monat', 'jeden Monat'], ['quartal', 'alle 3 Monate'], ['halbjahr', 'alle 6 Monate'], ['jahr', 'jedes Jahr'], ['zweijahre', 'alle 2 Jahre']]))),
      field('Bereich', select('areaId', r.areaId, areaOptions())),
      field('Notiz', h('textarea', { name: 'note', value: r.note || '' })),
      remindChecks(r.remindDays),
      isNew ? null : h('div', { class: 'checks' }, h('label', null, h('input', { type: 'checkbox', name: 'done', value: '1', checked: r.done }), 'Erledigt'))
    ], function (d) {
      if (!d.title) return 'Bitte einen Titel eingeben.';
      if (!L.isDate(d.date)) return 'Bitte ein Datum wählen.';
      saveItem('reminders', { id: r.id, title: d.title, date: d.date, repeat: d.repeat, areaId: d.areaId, note: d.note, remindDays: (d.remind || []).map(Number), done: !!(d.done && d.done.length) });
    }, isNew ? null : deleteButton(r.title, function () { deleteItem('reminders', r.id); })));
  }

  function editArea(a) {
    var isNew = !a;
    a = a || { id: uid(), icon: '📁' };
    var icons = ['🏠', '💡', '📱', '🚗', '🛡️', '🏥', '🦷', '🧒', '👶', '🎓', '🏢', '💶', '🏦', '🐾', '✈️', '⚽', '📁'];
    if (icons.indexOf(a.icon) < 0) icons.push(a.icon);
    var used = ['contracts', 'bookings', 'reminders'].some(function (c) { return state[c].some(function (x) { return x.areaId === a.id; }); });
    openSheet(isNew ? 'Neuer Bereich' : 'Bereich ändern', form([
      field('Name *', input('name', a.name, { placeholder: 'z. B. Auto von Mama, Kind Sara' })),
      field('Symbol', select('icon', a.icon, icons.map(function (i) { return [i, i]; })))
    ], function (d) {
      if (!d.name) return 'Bitte einen Namen eingeben.';
      saveItem('areas', { id: a.id, name: d.name, icon: d.icon });
    }, isNew || state.areas.length < 2 ? null : used
      ? h('span', { class: 'muted' }, 'Löschen geht, wenn der Bereich leer ist.')
      : deleteButton(a.name, function () { deleteItem('areas', a.id); location.hash = '#start'; })));
  }

  /* ---------- Listenzeilen ---------- */
  function row(icon, title, sub, end, onclick) {
    return h(onclick ? 'button' : 'div', { class: 'row', type: onclick ? 'button' : null, onclick: onclick },
      h('span', { class: 'ic' }, icon), h('span', { class: 'mid' }, h('b', null, title), sub ? h('small', null, sub) : null),
      end ? h('span', { class: 'end' }, end) : null);
  }
  function listOr(rows, emptyText) { return h('div', { class: 'list' }, rows.length ? rows : h('div', { class: 'empty' }, emptyText)); }
  function amountSpan(x) { return h('span', { class: x.kind === 'einnahme' ? 'in' : '' }, (x.kind === 'einnahme' ? '+' : '') + eur(x.amount)); }

  function contractRow(c) {
    var t = L.term(c, today()), sub = [c.provider];
    if (t.expired) sub.push('beendet am ' + L.german(t.end));
    else if (c.cancelled) sub.push('gekündigt' + (t.end ? ' zum ' + L.german(t.end) : ''));
    else if (t.deadline) sub.push('kündigen bis ' + L.german(t.deadline));
    else if (t.monthly) sub.push('monatlich kündbar');
    else if (t.end) sub.push('endet am ' + L.german(t.end));
    return row(areaOf(c.areaId).icon, c.title, sub.filter(Boolean).join(' · '),
      [amountSpan(c), h('br'), h('small', { class: 'muted' }, L.INTERVALS[c.interval].label)],
      function () { location.hash = '#vertrag/' + c.id; });
  }
  function bookingRow(b) {
    return row(areaOf(b.areaId).icon, b.title, L.german(b.date) + ' · ' + payerName(b.payer), amountSpan(b), function () { editBooking(b); });
  }
  function eventRow(e) {
    var days = L.diffDays(today(), e.date);
    var label = days < 0 ? 'überfällig' : days === 0 ? 'heute' : days === 1 ? 'morgen' : 'in ' + days + ' Tagen';
    var what = e.type === 'kuendigung' ? 'Kündigen bis ' : e.type === 'ende' ? 'Vertragsende ' : 'Termin ';
    return row(areaOf(e.areaId).icon, e.title, what + L.german(e.date),
      h('span', { class: 'badge' + (days <= 14 ? ' urgent' : days <= 60 ? ' soon' : '') }, label),
      function () {
        if (e.type === 'termin') editReminder(state.reminders.filter(function (r) { return r.id === e.id; })[0]);
        else location.hash = '#vertrag/' + e.id;
      });
  }

  /* ---------- Seiten ---------- */
  function fab(label, fn) { return h('button', { class: 'btn primary fab', type: 'button', onclick: fn }, '+ ' + label); }

  function viewStart() {
    var t = L.totals(state, today()), year = new Date().getFullYear(), y = L.yearBookings(state, year);
    var saldo = t.inc - t.out;
    var next = L.events(state, today()).filter(function (e) { return L.diffDays(today(), e.date) <= 120; }).slice(0, 8);
    var max = Math.max.apply(null, [1].concat(state.areas.map(function (a) { return t.byArea[a.id] || 0; })));
    return [
      h('div', { class: 'tiles' },
        h('div', { class: 'tile' }, h('small', null, 'Fixkosten / Monat'), h('b', { class: 'out' }, eur(t.out))),
        h('div', { class: 'tile' }, h('small', null, 'Einnahmen / Monat'), h('b', { class: 'in' }, eur(t.inc))),
        h('div', { class: 'tile' }, h('small', null, 'Saldo / Monat'), h('b', { class: saldo < 0 ? 'out' : 'in' }, eur(saldo)))),
      h('p', { class: 'muted' }, 'Buchungen ' + year + ': ' + eur(y.out) + ' Ausgaben, ' + eur(y.inc) + ' Einnahmen · Fixkosten pro Jahr: ' + eur(t.out * 12)),
      h('h2', null, 'Nächste Fristen und Termine'),
      listOr(next.map(eventRow), 'In den nächsten 120 Tagen steht nichts an.'),
      h('h2', null, 'Bereiche', h('button', { class: 'btn small', onclick: function () { editArea(); } }, '+ Bereich')),
      h('div', { class: 'grid' }, state.areas.map(function (a) {
        var sum = t.byArea[a.id] || 0;
        var n = state.contracts.filter(function (c) { return c.areaId === a.id; }).length;
        return h('button', { class: 'area', type: 'button', onclick: function () { location.hash = '#bereich/' + a.id; } },
          h('span', { class: 'ic' }, a.icon), h('b', null, a.name),
          h('small', null, eur(sum) + ' / Monat'), h('small', null, n === 1 ? '1 Vertrag' : n + ' Verträge'),
          h('div', { class: 'bar' }, h('i', { style: 'width:' + Math.round(100 * sum / max) + '%' })));
      })),
      h('h2', null, 'Wer zahlt die Fixkosten?'),
      h('div', { class: 'list' }, ['gemeinsam', 'p1', 'p2'].map(function (p) {
        return row(p === 'gemeinsam' ? '👫' : '👤', payerName(p), '', eur(t.byPayer[p]) + ' / Monat');
      })),
      fab('Vertrag', function () { editContract(); })
    ];
  }

  function viewArea(id) {
    var a = areaOf(id);
    var cs = state.contracts.filter(function (c) { return c.areaId === id; });
    var bs = state.bookings.filter(function (b) { return b.areaId === id; }).sort(byDateDesc);
    var rs = L.events(state, today()).filter(function (e) { return e.areaId === id && e.type === 'termin'; });
    return [
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: function () { editArea(a); } }, '✏️ Bereich ändern'),
        h('button', { class: 'btn', onclick: function () { openDocs([a.name]); } }, '📂 Dokumente')),
      h('h2', null, 'Verträge', h('button', { class: 'btn small', onclick: function () { editContract(null, id); } }, '+ Vertrag')),
      listOr(cs.map(contractRow), 'Noch kein Vertrag.'),
      h('h2', null, 'Buchungen', h('button', { class: 'btn small', onclick: function () { editBooking(null, id); } }, '+ Buchung')),
      listOr(bs.map(bookingRow), 'Noch keine Buchung.'),
      h('h2', null, 'Termine', h('button', { class: 'btn small', onclick: function () { editReminder(null, id); } }, '+ Termin')),
      listOr(rs.map(eventRow), 'Kein Termin.')
    ];
  }

  var contractFilter = '', contractSearch = '';
  function viewContracts() {
    var holder = h('div');
    function fill() {
      var q = contractSearch.toLowerCase();
      var cs = state.contracts.filter(function (c) {
        return (!contractFilter || c.areaId === contractFilter) &&
          (!q || [c.title, c.provider, c.contractNo, c.contactName, c.notes].join(' ').toLowerCase().indexOf(q) >= 0);
      }).sort(function (a, b) { return a.title.localeCompare(b.title, 'de'); });
      holder.textContent = '';
      holder.appendChild(listOr(cs.map(contractRow), 'Keine Verträge gefunden.'));
    }
    fill();
    return [
      h('input', { type: 'search', placeholder: 'Suchen: Name, Anbieter, Vertragsnummer …', 'aria-label': 'Verträge suchen', value: contractSearch, oninput: function (e) { contractSearch = e.target.value; fill(); } }),
      h('p'),
      h('div', { class: 'chips' }, [{ id: '', name: 'Alle', icon: '' }].concat(state.areas).map(function (a) {
        return h('button', { class: contractFilter === a.id ? 'on' : '', onclick: function () { contractFilter = a.id; render(); } }, (a.icon + ' ' + a.name).trim());
      })),
      holder,
      fab('Vertrag', function () { editContract(null, contractFilter); })
    ];
  }

  function viewContract(id) {
    var c = state.contracts.filter(function (x) { return x.id === id; })[0];
    if (!c) return [h('div', { class: 'empty' }, 'Diesen Vertrag gibt es nicht mehr.')];
    var t = L.term(c, today()), a = areaOf(c.areaId);
    var units = { tage: ['Tag', 'Tage'], wochen: ['Woche', 'Wochen'], monate: ['Monat', 'Monate'] }[c.noticeUnit] || ['Monat', 'Monate'];
    var site = c.website ? (/^https?:\/\//i.test(c.website) ? c.website : 'https://' + c.website) : '';
    var pairs = [
      ['Bereich', a.icon + ' ' + a.name], ['Anbieter', c.provider],
      ['Betrag', eur(c.amount) + ' ' + L.INTERVALS[c.interval].label + (c.interval !== 'monat' && c.interval !== 'einmalig' ? ' (' + eur(L.monthlyAmount(c)) + ' / Monat)' : '')],
      ['Wer zahlt', payerName(c.payer)],
      ['Beginn', c.start && L.german(c.start)],
      ['Vertragsende', t.end && L.german(t.end)],
      ['Kündigungsfrist', c.noticeValue ? c.noticeValue + ' ' + units[c.noticeValue === 1 ? 0 : 1] : ''],
      ['Kündigen bis', t.deadline ? L.german(t.deadline) : t.monthly ? 'monatlich kündbar' : ''],
      ['Status', t.expired ? 'beendet' : c.cancelled ? 'gekündigt' : 'aktiv'],
      ['Vertragsnr.', c.contractNo], ['Ansprechpartner', c.contactName],
      ['Telefon', c.phone && h('a', { href: 'tel:' + c.phone.replace(/[^\d+]/g, '') }, c.phone)],
      ['E-Mail', c.email && h('a', { href: 'mailto:' + c.email }, c.email)],
      ['Webseite', site && h('a', { href: site, target: '_blank', rel: 'noopener' }, c.website)],
      ['Anschrift', c.address], ['Notizen', c.notes]
    ];
    return [
      h('h2', null, c.title),
      h('dl', { class: 'kv' }, pairs.filter(function (p) { return p[1]; }).map(function (p) { return [h('dt', null, p[0]), h('dd', null, p[1])]; })),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', onclick: function () { editContract(c); } }, '✏️ Ändern'),
        h('button', { class: 'btn', onclick: function () { openDocs([a.name, c.title], c); } }, '📎 Dokumente zum Vertrag'))
    ];
  }

  function byDateDesc(a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; }
  function viewBookings() {
    var months = {}, order = [];
    state.bookings.slice().sort(byDateDesc).forEach(function (b) {
      var m = b.date.slice(0, 7);
      if (!months[m]) { months[m] = []; order.push(m); }
      months[m].push(b);
    });
    var names = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
    return [
      h('p', { class: 'muted' }, 'Einzelne Ausgaben und Einnahmen, z. B. Arzt, Werkstatt, Reparaturen. Regelmäßige Kosten gehören zu den Verträgen.'),
      order.length ? order.map(function (m) {
        var sum = months[m].reduce(function (s, b) { return s + (b.kind === 'einnahme' ? b.amount : -b.amount); }, 0);
        return [h('h2', null, names[+m.slice(5) - 1] + ' ' + m.slice(0, 4), h('span', { class: sum < 0 ? 'out' : 'in' }, eur(sum))), h('div', { class: 'list' }, months[m].map(bookingRow))];
      }) : h('div', { class: 'list' }, h('div', { class: 'empty' }, 'Noch keine Buchungen.')),
      fab('Buchung', function () { editBooking(); })
    ];
  }

  function viewDates() {
    var done = state.reminders.filter(function (r) { return r.done && r.repeat === 'nie'; });
    return [
      ANDROID ? null : h('p', { class: 'muted' }, 'Erinnerungen kommen über den Google-Kalender „Family Management“ und per E-Mail.'),
      listOr(L.events(state, today()).map(eventRow), 'Keine Fristen oder Termine.'),
      done.length ? [h('h2', null, 'Erledigt'), h('div', { class: 'list' }, done.map(function (r) {
        return row('✔️', r.title, L.german(r.date), null, function () { editReminder(r); });
      }))] : null,
      fab('Termin', function () { editReminder(); })
    ];
  }

  /* ---------- Dokumente ---------- */
  var docs = { id: '', data: null, loading: false, error: '' };
  var demoDrive = { root: { name: 'Dokumente', parent: null } }, demoFiles = [];

  function drive(action, body) {
    if (!cfg.demo) return api(action, body);
    return Promise.resolve().then(function () {
      var fid = body.folderId || 'root';
      if (action === 'list') {
        var path = [], i = fid;
        while (i) { path.unshift({ id: i, name: demoDrive[i].name }); i = demoDrive[i].parent; }
        return {
          folder: { id: fid, name: demoDrive[fid].name }, path: path,
          folders: Object.keys(demoDrive).filter(function (k) { return demoDrive[k].parent === fid; }).map(function (k) { return { id: k, name: demoDrive[k].name }; }),
          files: demoFiles.filter(function (f) { return f.parent === fid; })
        };
      }
      if (action === 'mkdir') { var n = uid(); demoDrive[n] = { name: body.name, parent: fid }; return { id: n }; }
      if (action === 'folderfor') {
        var cur = 'root';
        body.names.forEach(function (name) {
          var found = Object.keys(demoDrive).filter(function (k) { return demoDrive[k].parent === cur && demoDrive[k].name === name; })[0];
          if (!found) { found = uid(); demoDrive[found] = { name: name, parent: cur }; }
          cur = found;
        });
        return { id: cur };
      }
      if (action === 'upload') { demoFiles.push({ id: uid(), parent: fid, name: body.name, size: Math.round(body.data.length * 0.75), date: today() }); return {}; }
      if (action === 'trash') {
        if (body.isFolder) delete demoDrive[body.id];
        else demoFiles = demoFiles.filter(function (f) { return f.id !== body.id; });
        return {};
      }
      return {};
    });
  }

  function loadFolder(id) {
    docs.id = id; docs.loading = true; docs.error = ''; docs.data = null;
    render();
    drive('list', { folderId: id }).then(function (r) {
      if (docs.id !== id) return;
      docs.loading = false; docs.data = r; render();
    }).catch(function (e) {
      if (docs.id !== id) return;
      docs.loading = false; docs.error = e.message; render();
    });
  }
  function openDocs(names, contract) {
    setStatus('Öffnet Ordner …');
    var create = function () {
      return drive('folderfor', { names: names }).then(function (r) {
        if (contract) saveItem('contracts', Object.assign({}, contract, { folderId: r.id }));
        return r.id;
      });
    };
    /* Gemerkten Ordner benutzen, auch wenn der Vertrag umbenannt wurde. */
    var found = contract && contract.folderId
      ? drive('list', { folderId: contract.folderId }).then(function () { return contract.folderId; }, create)
      : create();
    found.then(function (id) {
      setStatus('');
      docs.data = null; docs.error = ''; docs.id = null;
      location.hash = '#dokumente/' + id;
    }).catch(function (e) { toast(e.message); setStatus(''); });
  }

  function newFolder() {
    openSheet('Neuer Ordner', form([field('Name des Ordners', input('name', '', { placeholder: 'z. B. Rechnungen 2027' }))], function (d) {
      if (!d.name) return 'Bitte einen Namen eingeben.';
      var parent = docs.id;
      drive('mkdir', { folderId: parent, name: d.name }).then(function () { loadFolder(docs.id); }).catch(function (e) { toast(e.message); });
    }));
  }

  function uploadFiles(files) {
    var list = Array.prototype.slice.call(files), folder = docs.id, i = 0;
    function next() {
      if (i >= list.length) { toast(list.length === 1 ? 'Datei hochgeladen.' : list.length + ' Dateien hochgeladen.'); if (docs.id === folder) loadFolder(folder); return; }
      var f = list[i++];
      if (f.size > 15 * 1024 * 1024) { toast(f.name + ' ist größer als 15 MB.'); return; }
      toast('Lädt hoch: ' + f.name);
      var reader = new FileReader();
      reader.onload = function () {
        drive('upload', { folderId: folder, name: f.name, mime: f.type, data: String(reader.result).split(',')[1] || '' })
          .then(next).catch(function (e) { toast(e.message); });
      };
      reader.onerror = function () { toast('Datei konnte nicht gelesen werden.'); };
      reader.readAsDataURL(f);
    }
    next();
  }

  function trash(item, isFolder) {
    if (!confirm(item.name + (isFolder ? ' mit allem Inhalt' : '') + ' in den Papierkorb legen?')) return;
    drive('trash', { id: item.id, isFolder: isFolder }).then(function () { loadFolder(docs.id); }).catch(function (e) { toast(e.message); });
  }

  function viewDocs() {
    if (docs.error) return [h('div', { class: 'warnbox' }, docs.error), h('button', { class: 'btn', onclick: function () { loadFolder(docs.id); } }, 'Erneut versuchen')];
    if (!docs.data) return [h('div', { class: 'empty' }, 'Lädt …')];
    var d = docs.data;
    var picker = h('input', { type: 'file', multiple: true, style: 'display:none', onchange: function (e) { uploadFiles(e.target.files); } });
    var trashBtn = function (item, isFolder) { return h('button', { class: 'iconbtn', 'aria-label': item.name + ' löschen', onclick: function () { trash(item, isFolder); } }, '🗑️'); };
    var rows = d.folders.map(function (f) {
      return h('div', { class: 'row' }, h('button', { class: 'row', style: 'padding:0;border:0', onclick: function () { location.hash = '#dokumente/' + f.id; } },
        h('span', { class: 'ic' }, '📁'), h('span', { class: 'mid' }, h('b', null, f.name))), trashBtn(f, true));
    }).concat(d.files.map(function (f) {
      var size = f.size > 1048576 ? (f.size / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB';
      return h('div', { class: 'row' }, h('span', { class: 'ic' }, '📄'),
        h('span', { class: 'mid' }, f.url ? h('a', { href: f.url, target: '_blank', rel: 'noopener' }, f.name) : h('b', null, f.name), h('small', null, size + ' · ' + L.german(f.date))),
        trashBtn(f, false));
    }));
    return [
      h('p', { class: 'muted' }, d.path.map(function (p, i) {
        return [i ? ' › ' : '', i === d.path.length - 1 ? h('b', null, p.name) : h('a', { href: '#dokumente/' + (i ? p.id : '') }, p.name)];
      })),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: newFolder }, '📁 Neuer Ordner'),
        h('button', { class: 'btn primary', onclick: function () { picker.click(); } }, '⬆️ Datei / Foto hochladen'), picker),
      listOr(rows, 'Dieser Ordner ist leer.'),
      cfg.demo ? h('p', { class: 'muted' }, 'Demo: Dateien werden hier nicht wirklich gespeichert.') : h('p', { class: 'muted' }, 'Die Ordner liegen in Google Drive unter „Family Management / Dokumente“.')
    ];
  }

  /* ---------- Einstellungen ---------- */
  function csv() {
    var head = ['Bereich', 'Bezeichnung', 'Anbieter', 'Art', 'Betrag', 'Zahlung', 'Wer', 'Beginn', 'Ende', 'Kündigen bis', 'Vertragsnummer', 'Ansprechpartner', 'Telefon', 'E-Mail'];
    var cell = function (v) {
      var s = String(v === undefined || v === null ? '' : v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };
    var lines = [head].concat(state.contracts.map(function (c) {
      return [areaOf(c.areaId).name, c.title, c.provider, c.kind, String(c.amount).replace('.', ','), L.INTERVALS[c.interval].label, payerName(c.payer), c.start, c.end, L.term(c, today()).deadline, c.contractNo, c.contactName, c.phone, c.email];
    }));
    return '\ufeff' + lines.map(function (l) { return l.map(cell).join(';'); }).join('\r\n');
  }
  function exportCsv() {
    var name = 'Vertraege ' + today() + '.csv', text = csv();
    if (cfg.demo && ANDROID) { toast('In der Demo geht das nur in der Web-Version.'); return; }
    if (cfg.demo) {
      var a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name });
      document.body.appendChild(a); a.click(); a.remove();
      return;
    }
    var bytes = new TextEncoder().encode(text), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    api('folderfor', { names: ['Export'] }).then(function (r) { return api('upload', { folderId: r.id, name: name, mime: 'text/csv', data: btoa(bin) }); })
      .then(function () { toast('Gespeichert in Dokumente › Export.'); }).catch(function (e) { toast(e.message); });
  }

  function viewSettings() {
    var s = state.settings;
    var code = h('input', { readonly: true, type: 'password', 'aria-label': 'Verbindungscode', value: cfg.demo ? '' : makeCode() });
    return [
      h('h2', null, 'Familie'),
      form([
        h('div', { class: 'two' }, field('Name 1', input('n1', s.names[0])), field('Name 2', input('n2', s.names[1]))),
        field('E-Mail-Adressen für Erinnerungen (mit Komma getrennt)', input('emails', s.emails.join(', '), { placeholder: 'papa@…, mama@…' })),
        remindChecks(s.reminderDays),
        h('p', { class: 'muted' }, 'Diese Auswahl gilt als Vorschlag für neue Verträge.')
      ], function (d) {
        var mails = d.emails.split(/[,;\s]+/).filter(Boolean);
        if (mails.some(function (m) { return !/^[^@]+@[^@]+\.[^@]+$/.test(m); })) return 'Eine E-Mail-Adresse ist nicht gültig.';
        commit([{ type: 'settings', value: { names: [d.n1 || 'Papa', d.n2 || 'Mama'], emails: mails, reminderDays: (d.remind || []).map(Number) } }]);
        toast('Gespeichert.');
      }),
      h('h2', null, 'Daten'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: exportCsv }, '📊 Verträge als Tabelle (CSV)'),
        cfg.demo ? null : h('button', { class: 'btn', onclick: function () { api('testmail').then(function (r) { toast('Test-E-Mail gesendet an ' + r.to); }).catch(function (e) { toast(e.message); }); } }, '✉️ Test-E-Mail senden'),
        ANDROID ? h('button', { class: 'btn', onclick: function () { ANDROID.testNotification(); } }, '🔔 Test-Benachrichtigung') : null),
      cfg.demo ? null : [
        h('h2', null, 'Zweites Gerät verbinden'),
        h('p', { class: 'muted' }, 'Diesen Code auf dem anderen Gerät bei „Verbindungscode“ einfügen. Wer den Code hat, sieht alle Daten – nur an die Familie weitergeben.'),
        code,
        h('div', { class: 'actions' }, h('button', {
          class: 'btn', onclick: function () {
            if (navigator.clipboard) navigator.clipboard.writeText(code.value).then(function () { toast('Code kopiert.'); }, fallback); else fallback();
            function fallback() { code.type = 'text'; code.select(); toast('Code markieren und kopieren.'); }
          }
        }, '📋 Code kopieren'))
      ],
      h('div', { class: 'actions' }, h('button', { class: 'btn danger', onclick: function () {
        var msg = cfg.demo ? 'Demo beenden?' : queue.length ? 'Es gibt Änderungen, die noch nicht gesendet wurden. Trotzdem trennen?' : 'Dieses Gerät trennen? Die Daten in Drive bleiben erhalten.';
        if (confirm(msg)) disconnect();
      } }, cfg.demo ? 'Demo beenden und verbinden' : 'Gerät trennen'))
    ];
  }

  /* ---------- Startbildschirm ---------- */
  function welcome() {
    var err = h('p', { class: 'out', role: 'alert' });
    var url = input('url', '', { placeholder: 'https://script.google.com/macros/s/…/exec', type: 'url', autocomplete: 'off' });
    var key = input('key', '', { type: 'password', autocomplete: 'off' });
    var code = input('code', '', { placeholder: 'FM1.…', autocomplete: 'off' });
    var btn = h('button', { class: 'btn primary', type: 'submit' }, 'Verbinden');
    return h('div', { class: 'welcome' },
      h('img', { src: 'icons/icon-192.png', alt: '' }),
      h('h1', null, 'Family Management'),
      h('p', null, 'Verträge, Ausgaben, Einnahmen, Fristen und Dokumente – gemeinsam für beide, gespeichert in eurem Google Drive.'),
      h('form', {
        onsubmit: function (e) {
          e.preventDefault();
          var c = code.value.trim() ? readCode(code.value) : { url: url.value, key: key.value };
          if (!c) { err.textContent = 'Der Verbindungscode ist nicht vollständig.'; return; }
          err.textContent = ''; btn.disabled = true; btn.textContent = 'Verbindet …';
          connect(c.url, c.key).catch(function (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Verbinden'; });
        }
      },
        field('Verbindungscode (vom ersten Gerät)', code),
        h('p', { class: 'muted' }, 'Oder beim ersten Gerät beides eintragen (siehe Anleitung):'),
        field('Adresse des Google-Skripts', url),
        field('Geheimer Schlüssel', key),
        err, btn),
      h('button', { class: 'btn', onclick: function () { cfg = { demo: true }; save('uh.cfg', cfg); drop('uh.state'); initData(); location.hash = '#start'; render(); } }, '👀 Demo mit Beispieldaten ansehen'));
  }

  /* ---------- Aufbau ---------- */
  var TABS = [['start', '📊', 'Übersicht'], ['vertraege', '📄', 'Verträge'], ['buchungen', '💶', 'Buchungen'], ['termine', '⏰', 'Termine'], ['dokumente', '📂', 'Dokumente']];
  var lastRoute = '';
  function render() {
    if (!cfg) { $root.textContent = ''; $root.appendChild(welcome()); return; }
    var parts = location.hash.replace(/^#/, '').split('/'), page = parts[0] || 'start', arg = parts[1] || '';
    var view, title, tab = page;
    if (page === 'dokumente') {
      if (docs.id !== arg || (!docs.data && !docs.loading && !docs.error) || lastRoute !== location.hash && !docs.loading && docs.data) {
        lastRoute = location.hash; loadFolder(arg); return;
      }
    }
    lastRoute = location.hash;
    if (page === 'vertraege') { view = viewContracts(); title = 'Verträge'; }
    else if (page === 'vertrag') { view = viewContract(arg); title = 'Vertrag'; tab = 'vertraege'; }
    else if (page === 'bereich') { view = viewArea(arg); title = areaOf(arg).icon + ' ' + areaOf(arg).name; tab = 'start'; }
    else if (page === 'buchungen') { view = viewBookings(); title = 'Buchungen'; }
    else if (page === 'termine') { view = viewDates(); title = 'Fristen & Termine'; }
    else if (page === 'dokumente') { view = viewDocs(); title = 'Dokumente'; }
    else if (page === 'einstellungen') { view = viewSettings(); title = 'Einstellungen'; }
    else { view = viewStart(); title = 'Family Management'; tab = 'start'; }
    var scroll = window.scrollY;
    $root.textContent = '';
    add($root, [
      h('header', null,
        page !== tab || page === 'einstellungen' ? h('button', { class: 'iconbtn', 'aria-label': 'Zurück', onclick: function () { history.back(); } }, '←') : null,
        page === 'start' ? h('img', { class: 'logo', src: 'icons/icon-192.png', alt: '' }) : null,
        h('h1', null, title),
        h('span', { id: 'status', class: 'status' + (statusBad ? ' bad' : '') }, cfg.demo ? 'Demo' : status),
        cfg.demo ? null : h('button', { class: 'iconbtn', 'aria-label': 'Neu laden', onclick: function () { sync(); if (page === 'dokumente') loadFolder(docs.id); } }, '🔄'),
        h('button', { class: 'iconbtn', 'aria-label': 'Einstellungen', onclick: function () { location.hash = '#einstellungen'; } }, '⚙️')),
      h('main', null, view),
      h('nav', null, TABS.map(function (t) {
        return h('a', { href: '#' + t[0], class: tab === t[0] ? 'on' : '' }, h('span', null, t[1]), t[2]);
      }))
    ]);
    window.scrollTo(0, scroll);
  }

  window.addEventListener('hashchange', function () { if (sheetClose) sheetClose(); window.scrollTo(0, 0); render(); window.scrollTo(0, 0); });
  window.addEventListener('online', sync);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) sync(); });
  setInterval(function () { if (!document.hidden && !sheetOpen()) sync(); }, 60000);

  /* ---------- Demo ---------- */
  function demoState() {
    var s = L.defaultState(), t = today();
    var d = function (n) { return L.addDays(t, n); };
    var c = function (areaId, title, provider, amount, interval, extra) {
      var x = { id: uid(), areaId: areaId, title: title, provider: provider, amount: amount, interval: interval, kind: 'ausgabe', payer: 'gemeinsam', noticeValue: 1, noticeUnit: 'monate', renewMonths: 12, remindDays: [30, 7] };
      for (var k in extra || {}) x[k] = extra[k];
      s.contracts.push(x);
    };
    c('haus', 'Kredit Haus', 'Musterbank', 1150, 'monat', { renewMonths: 0 });
    c('haus', 'Wohngebäudeversicherung', 'Muster Versicherung', 420, 'jahr', { end: d(130), noticeValue: 3 });
    c('energie', 'Strom', 'Stadtwerke Muster', 96, 'monat', { end: d(75), payer: 'p1' });
    c('energie', 'Gas', 'Stadtwerke Muster', 140, 'monat', { end: d(200) });
    c('energie', 'Wasser', 'Wasserwerk Muster', 135, 'quartal', {});
    c('internet', 'Internet zu Hause', 'Beispielnetz', 44.99, 'monat', { end: d(48), phone: '0800 000000', contractNo: 'K-123456' });
    c('internet', 'Handy Mama', 'Beispielfunk', 19.99, 'monat', { payer: 'p2', renewMonths: 1, end: d(-40) });
    c('internet', 'Handy Papa', 'Beispielfunk', 29.99, 'monat', { payer: 'p1', end: d(310) });
    c('auto', 'Kfz-Versicherung', 'Muster Versicherung', 684, 'jahr', { end: d(95), noticeValue: 1 });
    c('versicherung', 'Privathaftpflicht', 'Muster Versicherung', 78, 'jahr', { end: d(240), noticeValue: 3 });
    c('gesundheit', 'Zahnzusatzversicherung', 'Beispiel Kranken', 24.5, 'monat', {});
    c('kinder', 'Kinder-Unfallversicherung', 'Muster Versicherung', 11.8, 'monat', {});
    c('immobilien', 'Miete Wohnung Lindenweg', 'Mieter', 720, 'monat', { kind: 'einnahme', renewMonths: 0 });
    s.bookings.push({ id: uid(), areaId: 'gesundheit', title: 'Zahnarzt Rechnung', amount: 186.4, date: d(-12), kind: 'ausgabe', payer: 'p2' });
    s.bookings.push({ id: uid(), areaId: 'auto', title: 'Werkstatt Bremsen', amount: 340, date: d(-35), kind: 'ausgabe', payer: 'p1' });
    s.reminders.push({ id: uid(), areaId: 'auto', title: 'TÜV Auto', date: d(21), repeat: 'zweijahre', remindDays: [14, 1] });
    s.reminders.push({ id: uid(), areaId: 'kinder', title: 'Kinderarzt Vorsorge', date: d(9), repeat: 'nie', remindDays: [1] });
    return s;
  }

  initData();
  render();
  if (cfg && !cfg.demo) { pushNative(); sync(); }
  if (!ANDROID && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () { });
})();
