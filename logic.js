/* Gemeinsame Rechenlogik – läuft in der App UND im Google-Skript (wird beim Bauen kopiert). */
var Logic = (function () {
  'use strict';

  var INTERVALS = {
    woche: { label: 'wöchentlich', perMonth: 52 / 12 },
    monat: { label: 'monatlich', perMonth: 1 },
    quartal: { label: 'vierteljährlich', perMonth: 1 / 3 },
    halbjahr: { label: 'halbjährlich', perMonth: 1 / 6 },
    jahr: { label: 'jährlich', perMonth: 1 / 12 },
    einmalig: { label: 'einmalig', perMonth: 0 }
  };
  var COLLECTIONS = ['areas', 'contracts', 'bookings', 'reminders'];

  function defaultState() {
    return {
      version: 1,
      settings: { names: ['Papa', 'Mama'], emails: [], reminderDays: [90, 30, 7] },
      areas: [
        { id: 'haus', name: 'Haus & Wohnung', icon: '🏠' },
        { id: 'energie', name: 'Strom, Gas, Wasser', icon: '💡' },
        { id: 'internet', name: 'Internet & Handy', icon: '📱' },
        { id: 'auto', name: 'Auto', icon: '🚗' },
        { id: 'versicherung', name: 'Versicherungen', icon: '🛡️' },
        { id: 'gesundheit', name: 'Zahn & Krankenhaus', icon: '🏥' },
        { id: 'kinder', name: 'Kinder', icon: '🧒' },
        { id: 'immobilien', name: 'Immobilien & Miete', icon: '🏢' }
      ],
      contracts: [], bookings: [], reminders: []
    };
  }

  /* ---------- Datum (immer 'JJJJ-MM-TT', ohne Zeitzonen-Probleme) ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function isDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
    var p = parts(s);
    return p.y >= 1900 && p.m >= 1 && p.m <= 12 && p.d >= 1 && p.d <= lastDay(p.y, p.m);
  }
  function parts(s) { return { y: +s.slice(0, 4), m: +s.slice(5, 7), d: +s.slice(8, 10) }; }
  function fmt(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  function lastDay(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function toUtc(s) { var p = parts(s); return Date.UTC(p.y, p.m - 1, p.d); }
  function fromUtc(t) { var d = new Date(t); return fmt(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
  function addDays(s, n) { return fromUtc(toUtc(s) + n * 86400000); }
  function diffDays(a, b) { return Math.round((toUtc(b) - toUtc(a)) / 86400000); }
  /* Monatsende bleibt Monatsende: 31.12. minus 3 Monate = 30.09. */
  function addMonths(s, n) {
    var p = parts(s);
    var total = p.y * 12 + (p.m - 1) + n;
    var y = Math.floor(total / 12), m = total - y * 12 + 1;
    var end = p.d === lastDay(p.y, p.m);
    return fmt(y, m, end ? lastDay(y, m) : Math.min(p.d, lastDay(y, m)));
  }

  /* ---------- Verträge ---------- */
  function minusNotice(date, c) {
    var v = +c.noticeValue || 0;
    if (c.noticeUnit === 'tage') return addDays(date, -v);
    if (c.noticeUnit === 'wochen') return addDays(date, -7 * v);
    return addMonths(date, -v);
  }

  /* Liefert den Stand eines Vertrags am Tag 'today'. */
  function term(c, today) {
    var res = { end: null, deadline: null, expired: false, monthly: false };
    if (!isDate(c.end)) return res;
    var renew = +c.renewMonths || 0;
    var end = c.end, k = 0;
    if (c.cancelled || renew <= 0) {
      res.end = end;
      res.expired = end < today;
      return res;
    }
    while (end < today && k < 2000) { k++; end = addMonths(c.end, k * renew); }
    res.end = end;
    /* Nach der Mindestlaufzeit monatlich kündbar: keine ständigen Erinnerungen. */
    if (renew === 1 && (c.end < today || minusNotice(c.end, c) < today)) { res.monthly = true; return res; }
    var e = end;
    while (minusNotice(e, c) < today && k < 2000) { k++; e = addMonths(c.end, k * renew); }
    res.deadline = minusNotice(e, c);
    return res;
  }

  function isActive(c, today) {
    if (isDate(c.start) && c.start > today) return false;
    return !term(c, today).expired;
  }

  function monthlyAmount(c) {
    var i = INTERVALS[c.interval] || INTERVALS.monat;
    return (+c.amount || 0) * i.perMonth;
  }

  function totals(state, today) {
    var t = { out: 0, inc: 0, byArea: {}, byPayer: { gemeinsam: 0, p1: 0, p2: 0 } };
    state.contracts.forEach(function (c) {
      if (!isActive(c, today)) return;
      var m = monthlyAmount(c);
      if (c.kind === 'einnahme') { t.inc += m; return; }
      t.out += m;
      t.byArea[c.areaId] = (t.byArea[c.areaId] || 0) + m;
      t.byPayer[c.payer || 'gemeinsam'] += m;
    });
    return t;
  }

  /* Alle Buchungen eines Jahres, inklusive einmaliger Verträge. */
  function yearBookings(state, year) {
    var out = 0, inc = 0, y = String(year);
    var list = state.bookings.concat(state.contracts.filter(function (c) { return c.interval === 'einmalig'; })
      .map(function (c) { return { date: c.start, amount: c.amount, kind: c.kind }; }));
    list.forEach(function (b) {
      if (String(b.date || '').slice(0, 4) !== y) return;
      if (b.kind === 'einnahme') inc += +b.amount || 0; else out += +b.amount || 0;
    });
    return { out: out, inc: inc };
  }

  /* ---------- Fristen und Termine ---------- */
  var REPEAT = { nie: 0, monat: 1, quartal: 3, halbjahr: 6, jahr: 12, zweijahre: 24 };

  function nextOccurrence(r, today) {
    if (!isDate(r.date)) return null;
    var step = REPEAT[r.repeat] || 0;
    if (!step) return r.done ? null : r.date;
    var d = r.date, k = 0;
    while (d < today && k < 3000) { k++; d = addMonths(r.date, k * step); }
    return d;
  }

  /* Nächste Ereignisse, sortiert. Überfällige einmalige Termine bleiben sichtbar. */
  function events(state, today) {
    var list = [];
    state.contracts.forEach(function (c) {
      var t = term(c, today);
      var base = { id: c.id, title: c.title, areaId: c.areaId, remindDays: c.remindDays || [] };
      if (t.deadline) list.push(assign({ type: 'kuendigung', date: t.deadline, end: addEnd(c, t.deadline) }, base));
      else if (t.end && !t.expired && !t.monthly) list.push(assign({ type: 'ende', date: t.end }, base));
    });
    state.reminders.forEach(function (r) {
      var d = nextOccurrence(r, today);
      if (d) list.push({ type: 'termin', date: d, id: r.id, title: r.title, areaId: r.areaId, remindDays: r.remindDays || [], note: r.note });
    });
    list.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return list;
  }
  function addEnd(c, deadline) {
    var renew = +c.renewMonths || 0;
    var k = 0, e = c.end;
    while (minusNotice(e, c) < deadline && k < 2000) { k++; e = addMonths(c.end, k * renew); }
    return e;
  }
  function assign(a, b) { for (var k in b) a[k] = b[k]; return a; }

  function german(s) { var p = parts(s); return pad(p.d) + '.' + pad(p.m) + '.' + p.y; }

  function eventText(e) {
    if (e.type === 'kuendigung') return 'Kündigungsfrist ' + e.title + ': bis ' + german(e.date) + ' kündigen (Vertragsende ' + german(e.end) + ')';
    if (e.type === 'ende') return 'Vertragsende ' + e.title + ' am ' + german(e.date);
    return 'Termin ' + e.title + ' am ' + german(e.date);
  }

  /* Alle Erinnerungen ab heute (für Kalender, E-Mail und Handy-Benachrichtigung). */
  function notifications(state, today, horizonDays) {
    var limit = addDays(today, horizonDays || 400), out = [];
    events(state, today).forEach(function (e) {
      var days = e.remindDays.slice();
      if (days.indexOf(0) < 0) days.push(0);
      days.forEach(function (n) {
        var fire = addDays(e.date, -n);
        if (fire < today || fire > limit) return;
        var head = n === 0 ? 'Heute' : n === 1 ? 'Morgen' : 'In ' + n + ' Tagen';
        var what = e.type === 'kuendigung' ? 'Kündigungsfrist' : e.type === 'ende' ? 'Vertragsende' : 'Termin';
        out.push({
          key: e.type + ':' + e.id + ':' + e.date + ':' + n,
          date: fire,
          title: head + ': ' + what + ' ' + e.title,
          text: eventText(e) + (e.note ? ' – ' + e.note : '')
        });
      });
    });
    out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return out;
  }

  /* ---------- Änderungen anwenden ---------- */
  function applyOp(state, op) {
    if (!op) return state;
    if (op.type === 'settings' && op.value) { assign(state.settings, op.value); return state; }
    if (COLLECTIONS.indexOf(op.coll) < 0) return state;
    var list = state[op.coll];
    var id = op.type === 'save' ? op.item && op.item.id : op.id;
    if (!id) return state;
    var i = -1;
    for (var n = 0; n < list.length; n++) if (list[n].id === id) i = n;
    if (op.type === 'save') { if (i < 0) list.push(op.item); else list[i] = op.item; }
    if (op.type === 'delete' && i >= 0) list.splice(i, 1);
    return state;
  }

  return {
    INTERVALS: INTERVALS, REPEAT: REPEAT, defaultState: defaultState, isDate: isDate, addDays: addDays,
    addMonths: addMonths, diffDays: diffDays, fmt: fmt, german: german, term: term, isActive: isActive,
    monthlyAmount: monthlyAmount, totals: totals, yearBookings: yearBookings, events: events,
    eventText: eventText, notifications: notifications, applyOp: applyOp
  };
})();
if (typeof module !== 'undefined') module.exports = Logic;
