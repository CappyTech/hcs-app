/**
 * Section modals: edit one part of a record in place.
 *
 * A link marked data-section-edit="<key>" (partials/section/_edit-button.ejs)
 * points at that section's own page (/<model>/<uuid>/section/<key>), which is
 * what it opens without JavaScript. With JavaScript it opens the same form in a
 * <dialog> instead (a bottom sheet on phones), saves it with fetch, swaps the
 * redrawn card(s) into the page and offers "Saved · Undo" for a few seconds.
 *
 * - Esc, the backdrop, the close button, Cancel or Back close it; if anything
 *   was typed it asks before throwing it away.
 * - #edit-<key> in the address opens that section when the page loads.
 * - Never a modal on top of a modal: a second Edit does nothing while one is open.
 * - Focus goes to the first field, and back to the Edit button on close.
 *
 * Served from /resources/js like the other page scripts (no inline script: CSP).
 * The server answers the header X-Section-Request: fragment with HTML.
 */
(function () {
  'use strict';

  var HASH = /^#edit-([a-z][a-z0-9-]*)$/;
  var TOAST_MS = 6000;
  var dialog = null;
  var body = null;
  var opener = null;
  var openKey = null;
  var openHref = null;
  var dirty = false;
  var pushedHash = false;
  var busy = false;

  function csrf() {
    var m = document.querySelector('meta[name="csrf-token"]');
    return m ? m.getAttribute('content') : '';
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.id = 'section-modal';
    dialog.setAttribute('aria-labelledby', 'section-form-title');
    // Phones: a sheet pinned to the bottom. sm and up: a centred card.
    dialog.className = 'section-modal overflow-hidden p-0 m-0 mt-auto w-full max-w-none max-h-[90vh] rounded-t-2xl ' +
      'sm:m-auto sm:max-w-lg sm:rounded-2xl bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 ' +
      'shadow-2xl border border-gray-200 dark:border-gray-700 backdrop:bg-black/50';
    body = document.createElement('div');
    body.className = 'max-h-[90vh] flex flex-col min-h-0';
    dialog.appendChild(body);
    document.body.appendChild(dialog);

    // Esc: the browser fires cancel; ask first if something was typed.
    dialog.addEventListener('cancel', function (e) {
      e.preventDefault();
      requestClose();
    });
    // A click on the backdrop lands on the dialog itself, not its content.
    dialog.addEventListener('mousedown', function (e) {
      if (e.target === dialog) requestClose();
    });
    dialog.addEventListener('input', markDirty);
    dialog.addEventListener('change', markDirty);
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('submit', onSubmit);
    return dialog;
  }

  function markDirty(e) {
    if (e && e.target && e.target.hasAttribute && e.target.hasAttribute('data-reflist-search')) return;
    dirty = true;
  }

  function focusFirst() {
    var target = body.querySelector('[data-section-errors]') ||
      body.querySelector('input:not([type=hidden]):not([hidden]):not(.sr-only), select, textarea') ||
      body.querySelector('input.sr-only') ||
      body.querySelector('button, a[href]');
    if (target) target.focus();
  }

  function setBody(html) {
    body.innerHTML = html;
    enhanceRefLists(body);
    dirty = false;
    focusFirst();
  }

  function setHash(key) {
    var want = '#edit-' + key;
    if (location.hash === want) return;
    history.pushState({ sectionModal: key }, '', location.pathname + location.search + want);
    pushedHash = true;
  }

  function clearHash() {
    if (!HASH.test(location.hash)) return;
    if (pushedHash) {
      pushedHash = false;
      history.back();
    } else {
      history.replaceState(null, '', location.pathname + location.search);
    }
  }

  /** Open a section's form. */
  function open(href, key, from, fromHash) {
    if (busy || (dialog && dialog.open)) return; // never stack
    busy = true;
    ensureDialog();
    opener = from || null;
    openKey = key;
    openHref = href;
    fetch(href, { headers: { 'X-Section-Request': 'fragment', 'Accept': 'text/html' }, credentials: 'same-origin' })
      .then(function (r) { return r.text().then(function (t) { return { ok: r.ok, status: r.status, html: t }; }); })
      .then(function (res) {
        busy = false;
        if (res.status === 401 || /<html/i.test(res.html)) { location.href = href; return; }
        dialog.showModal();
        setBody(res.html);
        if (!fromHash) setHash(key); else pushedHash = false;
      })
      .catch(function () { busy = false; location.href = href; });
  }

  /** Close, asking first if something was typed (unless forced). */
  function requestClose(force) {
    if (!dialog || !dialog.open) return true;
    if (!force && dirty && !window.confirm('Discard your changes?')) return false;
    close();
    return true;
  }

  function close(keepHash) {
    if (!dialog || !dialog.open) return;
    dialog.close();
    body.innerHTML = '';
    dirty = false;
    openKey = null;
    if (!keepHash) clearHash();
    if (opener && document.body.contains(opener)) opener.focus();
    opener = null;
  }

  function onDialogClick(e) {
    var closer = e.target.closest('[data-section-close]');
    if (closer) {
      e.preventDefault();
      requestClose();
      return;
    }
    var reload = e.target.closest('[data-section-reload]');
    if (reload) {
      // Stale edit: open the form again on the latest copy of the record.
      e.preventDefault();
      var href = openHref;
      var key = openKey;
      var from = opener;
      close(true);
      open(href, key, from, true);
    }
  }

  function onSubmit(e) {
    var form = e.target.closest('form[data-section-form]');
    if (!form) return;
    e.preventDefault();
    var btn = form.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;
    var data = new URLSearchParams(new FormData(form));
    fetch(form.action, {
      method: 'POST',
      body: data,
      credentials: 'same-origin',
      headers: { 'X-Section-Request': 'fragment', 'X-CSRF-Token': csrf(), 'Accept': 'text/html' },
    })
      .then(function (r) { return r.text().then(function (t) { return { r: r, html: t }; }); })
      .then(function (res) {
        if (res.r.ok) {
          swapCards(res.html);
          close();
          var undoUrl = res.r.headers.get('X-Section-Undo-Url');
          var undoId = res.r.headers.get('X-Section-Undo-Id');
          toast(res.r.headers.get('X-Section-Changed') ? 'Saved' : 'Nothing changed', undoUrl && undoId ? { url: undoUrl, id: undoId } : null);
          return;
        }
        if (/<html/i.test(res.html)) { form.submit(); return; }
        setBody(res.html);
        dirty = true; // what they typed is still in the form
      })
      .catch(function () {
        if (btn) btn.disabled = false;
        toast('Could not save. Check your connection and try again.');
      });
  }

  /** Put each returned [data-section-card] in place of the page's card with the same key. */
  function swapCards(html) {
    var tpl = document.createElement('template');
    tpl.innerHTML = html;
    var cards = tpl.content.querySelectorAll('[data-section-card]');
    for (var i = 0; i < cards.length; i++) {
      var key = cards[i].getAttribute('data-section-card');
      var current = document.querySelector('[data-section-card="' + key + '"]');
      if (current) current.replaceWith(cards[i]);
    }
    // The company's own details drawn below a card of its own (Customise mode).
    var extras = tpl.content.querySelectorAll('[data-custom-details]');
    for (var j = 0; j < extras.length; j++) {
      var was = document.querySelector('[data-custom-details="' + extras[j].getAttribute('data-custom-details') + '"]');
      if (was) was.replaceWith(extras[j]);
    }
    // Customise mode (customise.js) puts its controls back on the new cards.
    if (cards.length) document.dispatchEvent(new CustomEvent('section:redrawn'));
  }

  var toastEl = null;
  var toastTimer = null;
  function toast(message, undo) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      toastEl.className = 'fixed z-50 bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-3 rounded-xl bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900 px-4 py-3 text-sm shadow-2xl';
      document.body.appendChild(toastEl);
    }
    clearTimeout(toastTimer);
    toastEl.innerHTML = '';
    var text = document.createElement('span');
    text.textContent = message;
    toastEl.appendChild(text);
    if (undo) {
      var dot = document.createElement('span');
      dot.setAttribute('aria-hidden', 'true');
      dot.textContent = '·';
      toastEl.appendChild(dot);
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'font-semibold underline';
      b.textContent = 'Undo';
      b.setAttribute('data-section-undo', '');
      b.addEventListener('click', function () { runUndo(undo, b); });
      toastEl.appendChild(b);
    }
    toastEl.hidden = false;
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, TOAST_MS);
  }

  function runUndo(undo, btn) {
    btn.disabled = true;
    var data = new URLSearchParams();
    data.set('undo', undo.id);
    data.set('_csrf', csrf());
    fetch(undo.url, {
      method: 'POST',
      body: data,
      credentials: 'same-origin',
      headers: { 'X-Section-Request': 'fragment', 'X-CSRF-Token': csrf(), 'Accept': 'text/html' },
    })
      .then(function (r) { return r.text().then(function (t) { return { r: r, html: t }; }); })
      .then(function (res) {
        if (res.r.ok) { swapCards(res.html); toast('Undone'); return; }
        var tpl = document.createElement('template');
        tpl.innerHTML = res.html;
        var msg = tpl.content.querySelector('[data-section-errors]');
        toast(msg ? msg.textContent.trim() : 'Could not undo.');
      })
      .catch(function () { toast('Could not undo. Check your connection and try again.'); });
  }

  // ── People pickers: chips, search to add, suggestions ─────────────────────
  function chipFor(fieldset, value, label) {
    var tpl = fieldset.querySelector('[data-reflist-chosen] [data-reflist-chip]') ||
      fieldset.querySelector('[data-reflist-chip]');
    var name = fieldset.querySelector('[data-reflist-add]').name;
    var chip = document.createElement('label');
    chip.className = tpl ? tpl.className.replace(/\bborder-dashed\b/, '') : 'group inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm';
    chip.setAttribute('data-reflist-chip', value);
    var input = document.createElement('input');
    input.type = 'checkbox';
    input.name = name;
    input.value = value;
    input.checked = true;
    input.className = 'sr-only';
    input.setAttribute('aria-label', label);
    var span = document.createElement('span');
    span.className = 'group-has-[:checked]:no-underline line-through';
    span.textContent = label;
    var x = document.createElement('i');
    x.className = 'bi bi-x-lg text-xs hidden group-has-[:checked]:inline';
    x.setAttribute('aria-hidden', 'true');
    chip.appendChild(input);
    chip.appendChild(span);
    chip.appendChild(x);
    return chip;
  }

  function addChosen(fieldset, chip) {
    var chosen = fieldset.querySelector('[data-reflist-chosen]');
    var none = chosen.querySelector('[data-reflist-none]');
    if (none) none.remove();
    chosen.appendChild(chip);
  }

  function enhanceRefLists(root) {
    var sets = root.querySelectorAll('[data-reflist]');
    for (var i = 0; i < sets.length; i++) enhanceRefList(sets[i]);
  }

  function enhanceRefList(fieldset) {
    var select = fieldset.querySelector('[data-reflist-add]');
    var search = fieldset.querySelector('[data-reflist-search]');
    if (!select) return;
    var filter = function () {};

    // Picking from "+ Add someone…" makes a chip and takes them off the list.
    select.addEventListener('change', function () {
      var opt = select.options[select.selectedIndex];
      if (!opt || !opt.value) return;
      var existing = fieldset.querySelector('[data-reflist-chip="' + opt.value + '"] input');
      if (existing) {
        existing.checked = true;
        addChosen(fieldset, existing.closest('label'));
      } else {
        addChosen(fieldset, chipFor(fieldset, opt.value, opt.textContent));
      }
      opt.remove();
      select.value = '';
      if (search) { search.value = ''; filter(''); search.focus(); }
    });

    // A suggestion ticked moves up beside the chosen people.
    fieldset.addEventListener('change', function (e) {
      var chip = e.target.closest('[data-reflist-suggestion]');
      if (chip && e.target.checked) {
        chip.removeAttribute('data-reflist-suggestion');
        chip.className = chip.className.replace(/\bborder-dashed\b/, '');
        var plus = chip.querySelector('.bi-plus-lg');
        if (plus) plus.remove();
        addChosen(fieldset, chip);
        var box = fieldset.querySelector('[data-reflist-suggested]');
        if (box && !box.querySelector('[data-reflist-chip]')) box.remove();
      }
    });

    // Typing narrows the list to matching names, shown as a short list box.
    if (search && select.options.length > 1) {
      search.hidden = false;
      filter = function (q) {
        q = q.trim().toLowerCase();
        var shown = 0;
        for (var j = 1; j < select.options.length; j++) {
          var o = select.options[j];
          var hit = !q || o.textContent.toLowerCase().indexOf(q) !== -1;
          o.hidden = !hit;
          if (hit) shown++;
        }
        select.options[0].hidden = !!q;
        select.size = q ? Math.max(2, Math.min(6, shown)) : 0;
      };
      search.addEventListener('input', function () { filter(search.value); });
      search.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') { e.preventDefault(); select.focus(); }
        if (e.key === 'Enter') {
          e.preventDefault();
          for (var j = 1; j < select.options.length; j++) {
            if (!select.options[j].hidden) {
              select.selectedIndex = j;
              select.dispatchEvent(new Event('change', { bubbles: true }));
              break;
            }
          }
        }
      });
    }
  }

  // ── Wiring ────────────────────────────────────────────────────────────────
  document.addEventListener('click', function (e) {
    var link = e.target.closest('a[data-section-edit]');
    if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (typeof HTMLDialogElement === 'undefined') return; // old browser: the page form
    e.preventDefault();
    open(link.getAttribute('href'), link.getAttribute('data-section-edit'), link);
  });

  // One-click actions on the record page (the next status step): the form
  // posts just that field to its section; the header and cards are redrawn and
  // "Saved · Undo" shows. Without JavaScript the form posts as a page.
  document.addEventListener('submit', function (e) {
    var form = e.target.closest('form[data-section-quick]');
    if (!form || e.defaultPrevented) return;
    e.preventDefault();
    var btn = form.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;
    fetch(form.action, {
      method: 'POST',
      body: new URLSearchParams(new FormData(form)),
      credentials: 'same-origin',
      headers: { 'X-Section-Request': 'fragment', 'X-CSRF-Token': csrf(), 'Accept': 'text/html' },
    })
      .then(function (r) { return r.text().then(function (t) { return { r: r, html: t }; }); })
      .then(function (res) {
        if (res.r.ok) {
          swapCards(res.html);
          var undoUrl = res.r.headers.get('X-Section-Undo-Url');
          var undoId = res.r.headers.get('X-Section-Undo-Id');
          toast(res.r.headers.get('X-Section-Changed') ? 'Saved' : 'Nothing changed', undoUrl && undoId ? { url: undoUrl, id: undoId } : null);
          return;
        }
        if (btn) btn.disabled = false;
        var tpl = document.createElement('template');
        tpl.innerHTML = res.html;
        var msg = tpl.content.querySelector('[data-section-errors]');
        toast(msg ? msg.textContent.trim().replace(/\s+/g, ' ') : 'Could not save. Reload the page and try again.');
      })
      .catch(function () {
        if (btn) btn.disabled = false;
        toast('Could not save. Check your connection and try again.');
      });
  });

  // Back closes the modal (asking first if something was typed).
  window.addEventListener('popstate', function () {
    if (!dialog || !dialog.open) return;
    if (HASH.test(location.hash)) return;
    pushedHash = false;
    if (dirty && !window.confirm('Discard your changes?')) {
      history.pushState({ sectionModal: openKey }, '', location.pathname + location.search + '#edit-' + openKey);
      pushedHash = true;
      return;
    }
    close(true);
  });

  function openFromHash() {
    var m = HASH.exec(location.hash);
    if (!m) return;
    var link = document.querySelector('a[data-section-edit="' + m[1] + '"]');
    if (link) open(link.getAttribute('href'), m[1], link, true);
  }

  if (typeof HTMLDialogElement !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', openFromHash);
    else openFromHash();
  }
})();
