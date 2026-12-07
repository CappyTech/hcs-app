/**
 * Customise mode: the company owner shapes the page they are looking at.
 *
 * Loaded only while Customise mode is on (layout.ejs), and only acts on a page
 * with the Customise bar ([data-customise-page], partials/customise/_bar.ejs).
 * It asks GET /customise/page/<model> what can be changed, then:
 *
 *   - the page title ([data-customise-thing]): rename the thing, and its address
 *   - each part ([data-section-card="<key>"]): rename, hide, drag into order,
 *     "+ Add a detail" (some text, a date, a person, yes/no, a number, a list)
 *   - each detail's name ([data-customise-field="<key>"]): rename or hide
 *   - the menu item for this area: rename it
 *   - the bar's tray: everything hidden here, with Show
 *
 * Every change is previewed first (POST /customise/preview: what it would do,
 * counted from the real records, or why the law doesn't allow it), then saved
 * as a new version (POST /customise/change) and the page reloads to show it.
 * Undo and Done are plain forms in the bar. Nothing here shows a field type,
 * a code name, JSON or a pattern: only the words people use.
 *
 * Like section-modals.js, the one other script that uses fetch: CSRF goes in
 * X-CSRF-Token, and everything is served from /resources/js (no inline script).
 */
(function () {
  'use strict';

  var bar = document.querySelector('[data-customise-page]');
  if (!bar || !window.fetch) return;
  var model = bar.getAttribute('data-model');
  var state = null;
  var dialog = null;
  var NOTICE_KEY = 'customise-notice';

  // ── helpers ──────────────────────────────────────────────────────────
  function csrf() {
    var m = document.querySelector('meta[name="csrf-token"]');
    return m ? m.getAttribute('content') : '';
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function button(text, cls, onClick, title) {
    var b = el('button', cls || 'text-xs px-2 py-1 rounded-lg border border-green-400 bg-white dark:bg-gray-900 text-green-800 dark:text-green-200 shadow-sm hover:bg-green-50', text);
    b.type = 'button';
    if (title) { b.title = title; b.setAttribute('aria-label', title); }
    b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); onClick(e); });
    return b;
  }
  function icon(name, label, onClick, extra) {
    var b = button('', 'inline-flex items-center justify-center w-7 h-7 rounded-lg border border-green-400 bg-white dark:bg-gray-900 text-green-700 dark:text-green-300 shadow-sm hover:bg-green-50 dark:hover:bg-gray-800 ' + (extra || ''), onClick, label);
    b.appendChild(el('i', 'bi ' + name));
    return b;
  }
  function post(url, data) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-CSRF-Token': csrf() },
      body: JSON.stringify(data || {}),
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: 'Something went wrong. Nothing was changed.' }; });
    });
  }
  function field(key) {
    for (var i = 0; i < state.fields.length; i++) if (state.fields[i].key === key) return state.fields[i];
    return null;
  }
  function section(key) {
    for (var i = 0; i < state.sections.length; i++) if (state.sections[i].key === key) return state.sections[i];
    return null;
  }

  // ── the dialog: a question, then what it would do, then Save ─────────
  function ensureDialog() {
    if (dialog) return dialog;
    dialog = el('dialog', 'p-0 m-auto w-full max-w-md rounded-2xl bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 shadow-2xl border border-gray-200 dark:border-gray-700 backdrop:bg-black/50');
    dialog.id = 'customise-dialog';
    dialog.setAttribute('aria-labelledby', 'customise-dialog-title');
    dialog.addEventListener('mousedown', function (e) { if (e.target === dialog) dialog.close(); });
    document.body.appendChild(dialog);
    return dialog;
  }

  /**
   * Ask for something, then preview and save the change it makes.
   * build(form) adds the inputs; toChange(form) turns them into a change.
   */
  function ask(title, intro, build, toChange) {
    var d = ensureDialog();
    d.innerHTML = '';
    var form = el('form', 'p-5 space-y-4');
    form.setAttribute('novalidate', '');
    var h = el('h2', 'text-lg font-semibold', title);
    h.id = 'customise-dialog-title';
    form.appendChild(h);
    if (intro) form.appendChild(el('p', 'text-sm text-gray-600 dark:text-gray-400', intro));
    var inputs = el('div', 'space-y-3');
    build(inputs);
    form.appendChild(inputs);
    var result = el('div', 'hidden rounded-xl p-3 text-sm space-y-1');
    result.setAttribute('aria-live', 'polite');
    form.appendChild(result);
    var actions = el('div', 'flex justify-end gap-2');
    var cancel = button('Cancel', 'text-sm px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900', function () { d.close(); });
    var go = el('button', 'text-sm bg-green-600 hover:bg-green-700 text-white px-5 py-2 rounded-lg shadow-sm font-medium', 'Check');
    go.type = 'submit';
    actions.appendChild(cancel);
    actions.appendChild(go);
    form.appendChild(actions);
    d.appendChild(form);

    var checked = null;
    form.addEventListener('input', function () { checked = null; go.textContent = 'Check'; result.classList.add('hidden'); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var change = toChange(form);
      if (!change) return;
      go.disabled = true;
      if (checked) {
        post('/customise/change', change).then(function (r) {
          go.disabled = false;
          if (!r.ok) return show(result, r.error, true);
          try { sessionStorage.setItem(NOTICE_KEY, r.summary); } catch (_) { /* private mode */ }
          window.location.reload();
        });
        return;
      }
      post('/customise/preview', change).then(function (p) {
        go.disabled = false;
        if (p.blocked || p.ok === false) return show(result, p.blocked || p.error, true);
        result.innerHTML = '';
        result.className = 'rounded-xl p-3 text-sm space-y-1 border border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/20';
        result.appendChild(el('p', 'font-medium', p.summary));
        var ul = el('ul', 'list-disc pl-5 space-y-1');
        (p.effects || []).forEach(function (t) { ul.appendChild(el('li', '', t)); });
        result.appendChild(ul);
        checked = change;
        go.textContent = 'Save';
      });
    });
    d.showModal();
    var first = form.querySelector('input, select, textarea');
    if (first) first.focus();
  }

  function show(box, message, isProblem) {
    box.innerHTML = '';
    box.className = 'rounded-xl p-3 text-sm ' + (isProblem
      ? 'border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20'
      : 'border border-blue-300 bg-blue-50');
    if (isProblem) box.appendChild(el('i', 'bi bi-shield-lock text-amber-600 mr-1'));
    box.appendChild(document.createTextNode(message || 'That can’t be changed.'));
  }

  function textInput(parent, label, value, opts) {
    var wrap = el('label', 'block text-sm');
    wrap.appendChild(el('span', 'block font-medium text-gray-700 dark:text-gray-300 mb-1', label));
    var i = el('input', 'w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-sm');
    i.type = 'text';
    i.value = value || '';
    i.maxLength = (opts && opts.max) || 60;
    if (opts && opts.name) i.name = opts.name;
    if (opts && opts.placeholder) i.placeholder = opts.placeholder;
    wrap.appendChild(i);
    if (opts && opts.hint) wrap.appendChild(el('span', 'block text-xs text-gray-500 mt-1', opts.hint));
    parent.appendChild(wrap);
    return i;
  }

  // ── the changes ─────────────────────────────────────────────────────
  function renameThing() {
    var one, many;
    ask('What do you call these?', 'The new name is used everywhere the app names them.', function (box) {
      one = textInput(box, 'One of them', state.names.one, { max: 40 });
      many = textInput(box, 'More than one', state.names.many, { max: 40 });
    }, function () {
      return { op: 'thing-name', model: model, one: one.value.trim(), many: many.value.trim() };
    });
  }

  function changeAddress() {
    var word;
    ask('Where do their pages live?', 'The word at the start of their web addresses. Old links keep working.', function (box) {
      word = textInput(box, 'Address word', state.path || state.usualPath, { max: 40, hint: 'For example “jobs” gives addresses like /jobs/north-yard. Leave empty for the usual one.' });
    }, function () {
      var v = word.value.trim();
      return { op: 'path', model: model, words: v === state.usualPath ? '' : v };
    });
  }

  function renameSection(s) {
    var name;
    ask('Rename “' + s.label + '”', s.codeLabel !== s.label ? 'Its usual name is “' + s.codeLabel + '”. Leave empty to put that back.' : '', function (box) {
      name = textInput(box, 'Name', s.label);
    }, function () {
      var v = name.value.trim();
      return { op: 'section-label', model: model, section: s.key, label: v === s.codeLabel ? '' : v };
    });
  }

  function hideSection(s, hidden) {
    ask((hidden ? 'Hide “' : 'Show “') + s.label + '”', hidden ? 'Nothing is deleted: anything filled in stays stored and comes back if you show it again.' : '', function () {}, function () {
      return { op: 'section-hidden', model: model, section: s.key, hidden: hidden };
    });
  }

  function renameField(f) {
    var name;
    ask('Rename “' + f.label + '”', f.codeLabel && f.codeLabel !== f.label ? 'Its usual name is “' + f.codeLabel + '”. Leave empty to put that back.' : '', function (box) {
      name = textInput(box, 'Name', f.label);
    }, function () {
      var v = name.value.trim();
      return { op: 'field-label', model: model, field: f.key, label: f.codeLabel && v === f.codeLabel ? '' : v };
    });
  }

  function hideField(f, hidden) {
    ask((hidden ? 'Hide “' : 'Show “') + f.label + '”', hidden ? 'Nothing is deleted: anything filled in stays stored and comes back if you show it again.' : '', function () {}, function () {
      return { op: 'field-hidden', model: model, field: f.key, hidden: hidden };
    });
  }

  function addDetail(sectionKey) {
    var name, choices, choiceWrap;
    ask('Add a detail', 'Something else you want to keep on every ' + state.names.one.toLowerCase() + ', like a gate code.', function (box) {
      name = textInput(box, 'What is it called?', '', { placeholder: 'Gate code' });
      var set = el('fieldset', 'space-y-1');
      set.appendChild(el('legend', 'text-sm font-medium text-gray-700 dark:text-gray-300 mb-1', 'What kind of detail is it?'));
      state.detailTypes.forEach(function (t, i) {
        var row = el('label', 'flex items-start gap-2 text-sm rounded-lg px-2 py-1 hover:bg-gray-50 dark:hover:bg-gray-800');
        var r = el('input', 'mt-1');
        r.type = 'radio';
        r.name = 'detailType';
        r.value = t.type;
        if (i === 0) r.checked = true;
        row.appendChild(r);
        var words = el('span', '');
        words.appendChild(el('span', 'font-medium', t.words));
        words.appendChild(el('span', 'block text-xs text-gray-500', t.example));
        row.appendChild(words);
        set.appendChild(row);
      });
      box.appendChild(set);
      choiceWrap = el('label', 'hidden block text-sm');
      choiceWrap.appendChild(el('span', 'block font-medium text-gray-700 dark:text-gray-300 mb-1', 'The choices, one per line'));
      choices = el('textarea', 'w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-sm');
      choices.rows = 4;
      choiceWrap.appendChild(choices);
      box.appendChild(choiceWrap);
      set.addEventListener('change', function () {
        var picked = set.querySelector('input:checked');
        choiceWrap.classList.toggle('hidden', !picked || picked.value !== 'choice');
      });
    }, function (form) {
      var picked = form.querySelector('input[name="detailType"]:checked');
      return {
        op: 'detail-add', model: model, label: name.value.trim(), type: picked ? picked.value : '',
        choices: choices.value.split(/\n/).map(function (s) { return s.trim(); }).filter(Boolean),
        section: sectionKey || undefined,
      };
    });
  }

  function renameMenu(slug, label) {
    var name;
    ask('Rename “' + label + '” in the menu', 'Leave empty to put its usual name back.', function (box) {
      name = textInput(box, 'Menu name', label, { max: 30 });
    }, function () {
      return { op: 'nav-label', slug: slug, label: name.value.trim() };
    });
  }

  function saveOrder(keys) {
    ask('Keep this order?', 'Every ' + state.names.one.toLowerCase() + ' page will show its parts in this order.', function (box) {
      var ol = el('ol', 'list-decimal pl-5 text-sm space-y-0.5');
      keys.forEach(function (k) { var s = section(k); ol.appendChild(el('li', '', s ? s.label : k)); });
      box.appendChild(ol);
    }, function () {
      return { op: 'section-order', model: model, order: keys };
    });
    dialog.addEventListener('close', function once() {
      dialog.removeEventListener('close', once);
      // Not saved: put the page back as it is stored.
      if (!sessionStorage.getItem(NOTICE_KEY)) window.location.reload();
    });
  }

  function explain(title, why) {
    ask(title, null, function (box) {
      var p = el('p', 'text-sm rounded-xl p-3 border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20');
      p.appendChild(el('i', 'bi bi-shield-lock text-amber-600 mr-1'));
      p.appendChild(document.createTextNode(why));
      box.appendChild(p);
      box.appendChild(el('p', 'text-xs text-gray-500', 'You can still rename it or move it.'));
    }, function () { dialog.close(); return null; });
    var go = dialog.querySelector('button[type="submit"]');
    if (go) go.textContent = 'OK';
  }

  // ── drawing the controls onto the page ──────────────────────────────
  function decorateThing() {
    document.querySelectorAll('[data-customise-thing]').forEach(function (h) {
      var tools = el('span', 'inline-flex gap-1 ml-2 align-middle');
      tools.setAttribute('data-customise-tools', '');
      tools.appendChild(icon('bi-pencil', 'Rename these', renameThing));
      tools.appendChild(icon('bi-signpost', 'Change their address', changeAddress));
      h.classList.add('cursor-pointer', 'decoration-dashed', 'underline', 'underline-offset-4', 'decoration-green-500');
      h.addEventListener('click', function (e) { if (e.target === h) renameThing(); });
      h.appendChild(tools);
    });
  }

  function decorateFields() {
    document.querySelectorAll('[data-customise-field]').forEach(function (label) {
      var f = field(label.getAttribute('data-customise-field'));
      if (!f || label.hasAttribute('data-customised')) return;
      label.setAttribute('data-customised', '');
      label.classList.add('cursor-pointer', 'decoration-dashed', 'underline', 'underline-offset-4', 'decoration-green-500');
      label.title = 'Click to rename';
      label.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); renameField(f); });
      var tools = el('span', 'inline-flex gap-1 ml-1 align-middle normal-case');
      tools.setAttribute('data-customise-tools', '');
      if (f.guard) tools.appendChild(icon('bi-lock', 'Why can’t I hide this?', function () { explain('“' + f.label + '” can’t be hidden', f.guard); }, 'w-6 h-6'));
      else tools.appendChild(icon('bi-eye-slash', 'Hide “' + f.label + '”', function () { hideField(f, true); }, 'w-6 h-6'));
      label.parentNode.insertBefore(tools, label.nextSibling);
    });
  }

  function decorateSections() {
    var cards = [];
    document.querySelectorAll('[data-section-card]').forEach(function (card) {
      var s = section(card.getAttribute('data-section-card'));
      if (!s || card.hasAttribute('data-customised')) return;
      card.setAttribute('data-customised', '');
      cards.push(card);
      card.classList.add('ring-2', 'ring-green-300', 'ring-offset-2', 'dark:ring-offset-gray-900');
      card.setAttribute('draggable', 'true');
      var tools = el('div', 'flex flex-wrap items-center gap-1 mb-2');
      tools.setAttribute('data-customise-tools', '');
      var grip = el('span', 'inline-flex items-center justify-center w-7 h-7 rounded-lg text-green-700 cursor-move', null);
      grip.title = 'Drag to move';
      grip.appendChild(el('i', 'bi bi-grip-vertical'));
      tools.appendChild(grip);
      tools.appendChild(el('span', 'text-xs font-semibold text-green-800 dark:text-green-200 mr-1', s.label));
      tools.appendChild(icon('bi-pencil', 'Rename “' + s.label + '”', function () { renameSection(s); }));
      if (s.guard) tools.appendChild(icon('bi-lock', 'Why can’t I hide this?', function () { explain('“' + s.label + '” can’t be hidden', s.guard); }));
      else tools.appendChild(icon('bi-eye-slash', 'Hide “' + s.label + '”', function () { hideSection(s, true); }));
      if (!s.editor && state.customAllowed) tools.appendChild(button('+ Add a detail', null, function () { addDetail(s.key); }));
      card.insertBefore(tools, card.firstChild);
    });
    enableDrag(cards);
  }

  var dragging = null;
  function enableDrag(cards) {
    cards.forEach(function (card) {
      card.addEventListener('dragstart', function (e) {
        dragging = card;
        card.classList.add('opacity-50');
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', card.getAttribute('data-section-card')); }
      });
      card.addEventListener('dragend', function () {
        card.classList.remove('opacity-50');
        if (!dragging) return;
        dragging = null;
        var keys = [];
        document.querySelectorAll('[data-section-card]').forEach(function (c) {
          var k = c.getAttribute('data-section-card');
          if (section(k) && keys.indexOf(k) === -1) keys.push(k);
        });
        var before = state.sections.filter(function (s) { return !s.hidden; }).map(function (s) { return s.key; });
        if (keys.join() !== before.join()) saveOrder(keys);
      });
      card.addEventListener('dragover', function (e) {
        if (!dragging || dragging === card || dragging.parentNode !== card.parentNode) return;
        e.preventDefault();
        var r = card.getBoundingClientRect();
        var after = (e.clientY - r.top) > r.height / 2;
        card.parentNode.insertBefore(dragging, after ? card.nextSibling : card);
      });
    });
  }

  function fillTray() {
    var tray = bar.querySelector('[data-customise-tray]');
    if (!tray) return;
    var hiddenSections = state.sections.filter(function (s) { return s.hidden; });
    var hiddenFields = state.fields.filter(function (f) { return f.hidden; });
    var navSlug = bar.getAttribute('data-nav-slug');
    var navLabel = bar.getAttribute('data-nav-label');
    if (navSlug && navLabel) {
      tray.appendChild(el('span', 'text-green-900 dark:text-green-100', 'Menu:'));
      tray.appendChild(button(navLabel + ' ✎', null, function () { renameMenu(navSlug, navLabel); }, 'Rename this in the menu'));
    }
    if (hiddenSections.length || hiddenFields.length) {
      tray.appendChild(el('span', 'ml-2 text-green-900 dark:text-green-100', 'Hidden here:'));
      hiddenSections.forEach(function (s) { tray.appendChild(button('Show ' + s.label, null, function () { hideSection(s, false); })); });
      hiddenFields.forEach(function (f) { tray.appendChild(button('Show ' + f.label, null, function () { hideField(f, false); })); });
    }
    if (state.customAllowed && !document.querySelector('[data-section-card]')) {
      tray.appendChild(button('+ Add a detail', null, function () { addDetail(null); }));
    }
    if (tray.childNodes.length) tray.classList.remove('hidden');
  }

  function notice() {
    var text = null;
    try { text = sessionStorage.getItem(NOTICE_KEY); sessionStorage.removeItem(NOTICE_KEY); } catch (_) { /* private mode */ }
    if (!text) return;
    var t = el('div', 'fixed bottom-4 left-1/2 -translate-x-1/2 z-50 rounded-xl bg-gray-900 text-white text-sm px-4 py-2 shadow-lg flex items-center gap-3', 'Saved: ' + text);
    t.setAttribute('role', 'status');
    var undo = bar.querySelector('[data-customise-undo]');
    if (undo) t.appendChild(button('Undo', 'text-xs underline text-green-300', function () { undo.click(); }));
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 8000);
  }

  fetch('/customise/page/' + encodeURIComponent(model), { credentials: 'same-origin', headers: { 'Accept': 'application/json' } })
    .then(function (r) { return r.json(); })
    .then(function (s) {
      if (!s || !s.ok) return;
      state = s;
      decorateThing();
      decorateSections();
      decorateFields();
      fillTray();
      notice();
      // A section saved in its modal is drawn again (section-modals.js):
      // give the new card its controls back.
      document.addEventListener('section:redrawn', function () { decorateSections(); decorateFields(); });
    })
    .catch(function () { /* the bar's Undo and Done still work */ });
})();
