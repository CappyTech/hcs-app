/**
 * offline-outbox.js — send the site forms kept on this phone (RAMS PR 13).
 *
 * When a site form can't reach the server, the service worker keeps it in
 * IndexedDB (hcs-outbox) and shows "Saved on this phone". This script, on
 * every page of the app:
 *
 *   • stamps each site form with whose it is (a hidden _outboxUser field),
 *     so a kept form is only ever sent for the person who filled it in, even
 *     if someone else signs in on the same phone;
 *   • sends this person's kept forms when there's signal: on load, when the
 *     phone comes back online, and every 30 seconds while any are waiting.
 *     Each goes to the same address as before, with this page's CSRF token
 *     and X-Offline-Replay, and the server answers JSON (offlineReplayService);
 *   • shows a bar with what's waiting, what was sent, and anything the server
 *     refused (with the reason, and Remove).
 *
 * Keep ROUTES in step with OUTBOX_ROUTES in public/service-worker.js.
 */
(function () {
  'use strict';
  if (!('indexedDB' in window) || !('serviceWorker' in navigator)) return;

  var ROUTES = [
    /^\/site-day\/brief$/,
    /^\/inspect\/items$/,
    /^\/inspect\/[0-9a-f-]{36}$/,
    /^\/attendance\/[0-9a-f-]{36}\/sign-in$/,
    /^\/my-rams\/[0-9a-f-]{36}$/,
    /^\/sign-rams$/,
    /^\/accident-report$/,
    /^\/accident-report\/quick$/,
    /^\/toolbox-talks\/give$/,
  ];
  var DB = 'hcs-outbox';
  var STORE = 'items';
  var EVERY_MS = 30000;

  var meta = function (name) {
    var el = document.querySelector('meta[name="' + name + '"]');
    return el ? el.getAttribute('content') || '' : '';
  };
  var user = meta('outbox-user');

  function isSiteForm(form) {
    if ((form.getAttribute('method') || 'get').toLowerCase() !== 'post') return false;
    try {
      var url = new URL(form.getAttribute('action') || window.location.href, window.location.href);
      return url.origin === window.location.origin && ROUTES.some(function (r) { return r.test(url.pathname); });
    } catch (_) {
      return false;
    }
  }

  function stampForms() {
    document.querySelectorAll('form').forEach(function (form) {
      if (!isSiteForm(form) || form.querySelector('input[name="_outboxUser"]')) return;
      var input = document.createElement('input');
      input.type = 'hidden';
      input.name = '_outboxUser';
      input.value = user;
      form.appendChild(input);
    });
  }

  function open() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(STORE, { keyPath: 'id' }); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function tx(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(STORE, mode);
        var out = fn(t.objectStore(STORE));
        t.oncomplete = function () { db.close(); resolve(out && out.result !== undefined ? out.result : out); };
        t.onerror = function () { db.close(); reject(t.error); };
      });
    });
  }

  var all = function () { return tx('readonly', function (s) { return s.getAll(); }); };
  var put = function (item) { return tx('readwrite', function (s) { s.put(item); }); };
  var remove = function (id) { return tx('readwrite', function (s) { s.delete(id); }); };

  /** This person's forms (and signed-out ones, such as a RAMS sign-off link). */
  var mine = function (item) { return item.user === user || item.user === ''; };

  function body(item) {
    var form = new FormData();
    var csrf = meta('csrf-token');
    item.fields.forEach(function (f) {
      var name = f[0];
      var value = f[1];
      if (name === '_outboxUser') return;
      // The session's current token: the one saved with the form may be stale.
      if (name === '_csrf' && csrf) value = csrf;
      if (value && typeof value === 'object' && value.file) form.append(name, value.file, value.name || 'photo.jpg');
      else form.append(name, value);
    });
    if (item.multipart) return form;
    var params = new URLSearchParams();
    form.forEach(function (v, k) { if (typeof v === 'string') params.append(k, v); });
    return params;
  }

  var sent = [];
  var signInNeeded = false;

  function send(item) {
    return fetch(item.url, {
      method: 'POST',
      body: body(item),
      credentials: 'same-origin',
      headers: { 'X-Offline-Replay': '1', 'X-Offline-Id': item.id, Accept: 'application/json' },
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (answer) {
        if (res.ok && answer.ok !== false) {
          sent.push(item.label + (answer.message ? ': ' + answer.message : ''));
          return remove(item.id);
        }
        if (res.status === 401 || answer.signIn) { signInNeeded = true; return null; }
        if (res.status >= 500) return null; // the server's trouble: try again later
        item.status = 'failed';
        item.error = answer.message || (res.status === 403
          ? 'The page had been open too long. Do it again.'
          : 'It was refused (' + res.status + '). Do it again.');
        return put(item);
      });
    }).catch(function () { return null; }); // still no signal
  }

  var busy = false;
  function flush() {
    if (busy || !navigator.onLine) return Promise.resolve(render());
    busy = true;
    signInNeeded = false;
    var run = function () {
      return all().then(function (items) {
        var waiting = items.filter(function (i) { return mine(i) && i.status === 'waiting'; });
        return waiting.reduce(function (p, item) { return p.then(function () { return send(item); }); }, Promise.resolve());
      });
    };
    // One tab at a time sends, so nothing goes twice.
    var go = navigator.locks ? navigator.locks.request('hcs-outbox', run) : run();
    return go.catch(function () {}).then(function () { busy = false; return render(); });
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function render() {
    return all().then(function (items) {
      var own = items.filter(mine);
      var waiting = own.filter(function (i) { return i.status === 'waiting'; });
      var failed = own.filter(function (i) { return i.status === 'failed'; });
      var others = items.length - own.length;
      var bar = document.getElementById('outbox-bar');
      if (!waiting.length && !failed.length && !sent.length && !others) {
        if (bar) bar.remove();
        return;
      }
      if (!bar) {
        bar = el('div', 'fixed bottom-3 inset-x-3 sm:left-auto sm:right-4 sm:max-w-sm z-50 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-xl shadow-lg p-3 text-sm text-gray-800 dark:text-gray-100 space-y-2 print:hidden');
        bar.id = 'outbox-bar';
        bar.setAttribute('role', 'status');
        document.body.appendChild(bar);
      }
      bar.textContent = '';
      if (waiting.length) {
        var row = el('div', 'flex items-center justify-between gap-3');
        row.appendChild(el('span', '', '☁ ' + waiting.length + ' saved on this phone, ' + (signInNeeded ? 'waiting for you to sign in' : navigator.onLine ? 'sending…' : 'waiting for signal')));
        var now = el('button', 'outbox-send text-xs font-medium text-green-700 dark:text-green-400 underline', 'Send now');
        now.type = 'button';
        now.addEventListener('click', flush);
        row.appendChild(now);
        bar.appendChild(row);
      }
      sent.splice(0).forEach(function (s) {
        bar.appendChild(el('p', 'outbox-sent text-green-700 dark:text-green-400', '✓ Sent: ' + s));
      });
      failed.forEach(function (i) {
        var row = el('div', 'outbox-failed flex items-start justify-between gap-3 text-red-700 dark:text-red-400');
        row.appendChild(el('span', '', 'Not sent: ' + i.label + '. ' + (i.error || '')));
        var x = el('button', 'text-xs font-medium underline shrink-0', 'Remove');
        x.type = 'button';
        x.addEventListener('click', function () { remove(i.id).then(render); });
        row.appendChild(x);
        bar.appendChild(row);
      });
      if (others) {
        bar.appendChild(el('p', 'text-xs text-gray-500 dark:text-gray-400', others + ' saved here by someone else: they go when that person signs in on this phone.'));
      }
    }).catch(function () {});
  }

  document.addEventListener('DOMContentLoaded', function () {
    stampForms();
    navigator.serviceWorker.ready.then(function (reg) {
      if (reg.active) reg.active.postMessage({ type: 'outbox-user', user: user });
    }).catch(function () {});
    flush();
    window.addEventListener('online', flush);
    window.addEventListener('offline', render);
    setInterval(function () {
      all().then(function (items) { if (items.some(function (i) { return mine(i) && i.status === 'waiting'; })) flush(); }).catch(function () {});
    }, EVERY_MS);
  });
})();
