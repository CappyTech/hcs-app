/**
 * Learning mode: the guide box that walks a person through a job on the pages
 * themselves (docs/superpowers/specs/2026-12-15-learning-design.md, "In-page
 * guide").
 *
 * Loaded only while the person has learning mode on (layout.ejs), and only
 * acts on the empty box from partials/learning/_guide.ejs ([data-learning-guide]).
 * It asks GET /learning/guide?path=<this page> what to show, then:
 *
 *   - the active step: "Step x of y", its title and text, and (handoff) who
 *     the job passes to before it. On the step's own
 *     page each [data-learn="<target>"] gets the hcs-learn-target class and
 *     the first is scrolled into view; with none on the page (say, nothing is
 *     waiting) the text shows on its own. Elsewhere it offers "Go to this step".
 *   - Back, Next, Skip and Stop, which POST /learning/step or /learning/stop and
 *     then go to the step's page (or reload).
 *   - tips for this page, one at a time beside their target, each with Got it
 *     (POST /learning/tips/<id>/dismiss).
 *
 * It never blocks the page: no overlay, no focus trap, and the box collapses
 * to a small button (remembered for this tab in sessionStorage). All text goes
 * in with textContent; highlighting is a class, never an inline style. CSRF
 * goes in X-CSRF-Token, as in customise.js.
 */
(function () {
  'use strict';

  var box = document.querySelector('[data-learning-guide]');
  if (!box || !window.fetch) return;
  var COLLAPSED_KEY = 'learning-guide-collapsed';
  var TARGET_CLASS = 'hcs-learn-target';
  var state = null;
  var scrolled = false;
  var tipIndex = 0;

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
  function button(text, cls, onClick, label) {
    var b = el('button', cls, text);
    b.type = 'button';
    if (label) { b.title = label; b.setAttribute('aria-label', label); }
    b.addEventListener('click', function (e) { e.preventDefault(); onClick(b); });
    return b;
  }
  function withIcon(node, icon) {
    var i = el('i', 'bi ' + icon);
    i.setAttribute('aria-hidden', 'true');
    node.insertBefore(i, node.firstChild);
    return node;
  }
  function post(url, data) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': csrf(),
      },
      body: JSON.stringify(data || {}),
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  function collapsed() {
    try { return window.sessionStorage.getItem(COLLAPSED_KEY) === '1'; } catch (_) { return false; }
  }
  function setCollapsed(on) {
    try {
      if (on) window.sessionStorage.setItem(COLLAPSED_KEY, '1');
      else window.sessionStorage.removeItem(COLLAPSED_KEY);
    } catch (_) { /* private mode: just not remembered */ }
    draw();
  }
  function find(target) {
    var name = window.CSS && CSS.escape ? CSS.escape(target) : String(target).replace(/["\\]/g, '\\$&');
    return Array.prototype.slice.call(document.querySelectorAll('[data-learn="' + name + '"]'));
  }
  function samePage(href) {
    try {
      var u = new URL(href, location.href);
      return u.pathname === location.pathname && u.search === location.search;
    } catch (_) { return false; }
  }
  function go(open) {
    if (open && !samePage(open)) location.assign(open);
    else location.reload();
  }
  function hide() {
    box.textContent = '';
    box.classList.add('hidden');
  }
  function clearHighlights() {
    var on = document.querySelectorAll('.' + TARGET_CLASS);
    for (var i = 0; i < on.length; i++) on[i].classList.remove(TARGET_CLASS);
  }
  function reducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  // ── the step's targets ───────────────────────────────────────────────
  function highlight(step) {
    clearHighlights();
    if (!step || !(step.here || step.way)) return;
    var first = null;
    (step.targets || []).forEach(function (t) {
      find(t).forEach(function (node) {
        node.classList.add(TARGET_CLASS);
        if (!first) first = node;
      });
    });
    if (first && !scrolled) {
      scrolled = true;
      first.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
  }

  // ── tips: one at a time, beside their target ─────────────────────────
  // A tip goes just after its target, unless that would break a table or a
  // list (or the target is missing); then it shows in the guide box instead.
  // That's anywhere inside one too: a button in a table cell would push the
  // card into the cell and stretch the whole row and column.
  var NO_SIBLING = /^(TR|TD|TH|THEAD|TBODY|TFOOT|LI|OPTION|SELECT|DT|DD)$/;
  var NO_TIP_INSIDE = 'table, ul, ol, dl, select';
  var tipNode = null;

  function tipCard(tip) {
    var card = el('div', 'mt-2 rounded-xl border border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/20 p-3 text-sm text-blue-900 dark:text-blue-100 print:hidden');
    card.setAttribute('data-learning-tip', tip.id);
    card.setAttribute('role', 'note');
    var p = withIcon(el('p', 'flex gap-2'), 'bi-lightbulb text-blue-600 dark:text-blue-400');
    p.appendChild(el('span', null, tip.text));
    card.appendChild(p);
    var row = el('div', 'mt-2 flex justify-end');
    row.appendChild(button('Got it', 'hcs-btn hcs-btn-sm hcs-btn-secondary', function (b) {
      b.disabled = true;
      post('/learning/tips/' + encodeURIComponent(tip.id) + '/dismiss').then(function () {
        tipIndex += 1;
        draw();
      }).catch(function () {
        b.disabled = false;
        b.textContent = 'Try again';
      });
    }));
    card.appendChild(row);
    return card;
  }

  /** Puts the current tip beside its target; returns the tip to show in the box instead, if any. */
  function placeTip() {
    if (tipNode && tipNode.parentNode) tipNode.parentNode.removeChild(tipNode);
    tipNode = null;
    var tips = (state && state.tips) || [];
    var tip = tips[tipIndex];
    if (!tip) return null;
    var target = tip.target ? find(tip.target)[0] : null;
    if (!target || NO_SIBLING.test(target.tagName) || !target.parentNode) return tip;
    if (target.parentNode.closest && target.parentNode.closest(NO_TIP_INSIDE)) return tip;
    tipNode = tipCard(tip);
    target.parentNode.insertBefore(tipNode, target.nextSibling);
    return null;
  }

  // ── the box ──────────────────────────────────────────────────────────
  function stepButtons(step) {
    var row = el('div', 'mt-3 flex flex-wrap items-center gap-2');
    // The first click disables the whole row, so Next then Skip sends one move.
    function lockRow() {
      var all = row.querySelectorAll('button');
      for (var i = 0; i < all.length; i++) all[i].disabled = true;
    }
    function move(dir) {
      return function () {
        lockRow();
        post('/learning/step', { dir: dir }).then(function (res) {
          if (res.done) return go(null);
          go(res.open);
        }).catch(function () { location.reload(); });
      };
    }
    var back = button('Back', 'hcs-btn hcs-btn-sm hcs-btn-secondary', move('back'), 'Back to the step before');
    if (step.index <= 1) back.disabled = true;
    row.appendChild(withIcon(back, 'bi-arrow-left'));
    row.appendChild(button('Next', 'hcs-btn hcs-btn-sm hcs-btn-primary', move('next'), 'Done: on to the next step'));
    row.appendChild(button('Skip', 'hcs-btn hcs-btn-sm hcs-btn-secondary', move('skip'), 'Skip this step'));
    row.appendChild(button('Stop', 'hcs-btn hcs-btn-sm hcs-btn-secondary ml-auto', function () {
      lockRow();
      post('/learning/stop').then(function () {
        clearHighlights();
        state.job = null;
        state.step = null;
        draw();
      }).catch(function () { location.reload(); });
    }, 'Stop this job'));
    return row;
  }

  function draw() {
    if (!state || !state.on) { clearHighlights(); hide(); return; }
    highlight(state.step);
    var boxTip = placeTip();
    if (!state.step && !boxTip) { hide(); return; }

    box.textContent = '';
    box.classList.remove('hidden');

    if (collapsed()) {
      var wrap = el('div', 'flex justify-end');
      wrap.appendChild(withIcon(button(' Learning', 'hcs-btn hcs-btn-sm hcs-btn-secondary shadow-xl', function () {
        setCollapsed(false);
      }, 'Show the learning guide'), 'bi-mortarboard'));
      box.appendChild(wrap);
      return;
    }

    var card = el('div', 'hcs-card shadow-xl p-4 text-sm text-gray-700 dark:text-gray-300');
    var head = el('div', 'flex items-start gap-2');
    var heading = el('div', 'flex-1 min-w-0');
    heading.appendChild(withIcon(el('p', 'flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400', state.job ? ' ' + state.job.title : ' Tip'), 'bi-mortarboard'));
    head.appendChild(heading);
    head.appendChild(withIcon(button('', 'inline-flex items-center justify-center w-7 h-7 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 focus-visible:ring-2 focus-visible:ring-green-500', function () {
      setCollapsed(true);
    }, 'Hide the learning guide'), 'bi-chevron-down'));
    card.appendChild(head);

    var step = state.step;
    if (step) {
      if (step.ofMine) card.appendChild(el('p', 'mt-1 text-xs text-gray-500 dark:text-gray-400', 'Step ' + step.index + ' of ' + step.ofMine));
      card.appendChild(el('h2', 'mt-1 font-semibold text-gray-900 dark:text-gray-100', step.title));
      if (step.text) card.appendChild(el('p', 'mt-1 leading-relaxed', step.text));
      if (step.handoff) card.appendChild(withIcon(el('p', 'mt-2 flex gap-1.5 text-xs text-gray-500 dark:text-gray-400', ' ' + step.handoff), 'bi-people'));
      if (step.way) card.appendChild(withIcon(el('p', 'mt-2 flex gap-1.5 text-xs text-gray-500 dark:text-gray-400', ' Start it with the highlighted button on this page.'), 'bi-hand-index'));
      if (!step.here && !step.way && step.open) {
        var link = el('a', 'hcs-btn hcs-btn-sm hcs-btn-primary mt-3', 'Go to this step ');
        link.href = step.open;
        var arrow = el('i', 'bi bi-arrow-right');
        arrow.setAttribute('aria-hidden', 'true');
        link.appendChild(arrow);
        card.appendChild(link);
      }
      card.appendChild(stepButtons(step));
    }
    if (boxTip) card.appendChild(tipCard(boxTip));
    box.appendChild(card);
  }

  fetch('/learning/guide?path=' + encodeURIComponent(location.pathname), {
    credentials: 'same-origin',
    headers: { 'Accept': 'application/json' },
  }).then(function (r) {
    return r.ok ? r.json() : null;
  }).then(function (data) {
    state = data;
    draw();
  }).catch(function () { hide(); });
})();
