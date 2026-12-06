/**
 * Alpine.js CSP-safe component registrations.
 * This file MUST be loaded before alpine-csp.min.js so that
 * Alpine.data() calls are registered before Alpine.start().
 */
document.addEventListener('alpine:init', function () {

  /**
   * profileTabs â€“ tabbed panel switcher used on the user profile page.
   * Usage:  <div x-data="profileTabs">
   *           <button x-bind="tab('employee')">â€¦</button>
   *           <div x-bind="panel('employee')">â€¦</div>
   *         </div>
   *
   * The first tab declared in the markup is auto-activated on init.
   */
  Alpine.data('profileTabs', function () {
    return {
      activeTab: '',

      init: function () {
        // Auto-select the first tab button found inside this component
        var first = this.$el.querySelector('[data-tab]');
        if (first) this.activeTab = first.getAttribute('data-tab');
      },

      /** Bind helper for tab buttons */
      tab: function (name) {
        var self = this;
        return {
          ['@click']: function () { self.activeTab = name; },
          [':class']: function () {
            return self.activeTab === name
              ? 'border-green-500 text-green-600 dark:text-green-400'
              : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 hover:border-gray-300';
          },
          [':aria-selected']: function () { return self.activeTab === name; }
        };
      },

      /** Bind helper for tab panels */
      panel: function (name) {
        var self = this;
        return {
          ['x-show']: function () { return self.activeTab === name; }
        };
      }
    };
  });

  /**
   * navMenu – a dropdown or drawer in the navigation (partials/nav/*.ejs).
   * Usage:  <div x-data="navMenu">
   *           <button x-bind="trigger" aria-expanded="false">…</button>
   *           <div x-bind="panel" x-cloak>…links…</div>        (dropdown)
   *           <aside x-bind="drawer" class="-translate-x-full lg:translate-x-0">… (sidebar drawer)
   *           <div x-bind="backdrop" x-cloak>…</div>
   *         </div>
   *
   * Keyboard: Escape closes and returns focus to the trigger; ArrowDown on the
   * trigger opens and focuses the first link; ArrowUp/ArrowDown move between
   * the links. Clicking outside closes. aria-expanded follows the state.
   */
  Alpine.data('navMenu', function () {
    var wideQuery = window.matchMedia ? window.matchMedia('(min-width: 1024px)') : null;
    return {
      open: false,
      // lg+ shows the sidebar drawer permanently; below lg it is off-screen until opened.
      wide: wideQuery ? wideQuery.matches : true,

      init: function () {
        var self = this;
        if (wideQuery && wideQuery.addEventListener) {
          wideQuery.addEventListener('change', function (e) { self.wide = e.matches; });
        }
      },

      links: function () {
        return Array.prototype.slice.call(this.$root.querySelectorAll('[x-bind="panel"] a, [x-bind="drawer"] a'));
      },
      focusLink: function (index) {
        var links = this.links();
        if (!links.length) return;
        links[(index + links.length) % links.length].focus();
      },
      toggle: function () { this.open = !this.open; },
      close: function (refocus) {
        if (!this.open) return;
        this.open = false;
        if (refocus) {
          var trigger = this.$root.querySelector('[x-bind="trigger"]');
          if (trigger) trigger.focus();
        }
      },
      next: function () { this.focusLink(this.links().indexOf(document.activeElement) + 1); },
      prev: function () { this.focusLink(this.links().indexOf(document.activeElement) - 1); },

      trigger: {
        ['@click']: function () {
          var self = this;
          this.toggle();
          // Opening the off-screen drawer moves focus into it, so keyboard users
          // don't have to tab past the header to reach what they just opened.
          if (this.open && !this.wide && this.$root.querySelector('[x-bind="drawer"]')) {
            this.$nextTick(function () { self.focusLink(0); });
          }
        },
        // Escape anywhere on the page closes an open menu (focus is usually on
        // the trigger itself, which is outside the panel).
        ['@keydown.escape.window']: function () { this.close(true); },
        ['@keydown.arrow-down.prevent']: function () {
          var self = this;
          this.open = true;
          this.$nextTick(function () { self.focusLink(0); });
        },
        [':aria-expanded']: function () { return this.open ? 'true' : 'false'; }
      },
      panel: {
        ['x-show']: function () { return this.open; },
        ['@click.outside']: function () { this.close(false); },
        ['@keydown.escape.prevent.stop']: function () { this.close(true); },
        ['@keydown.arrow-down.prevent']: function () { this.next(); },
        ['@keydown.arrow-up.prevent']: function () { this.prev(); }
      },
      // The sidebar drawer stays in the DOM (lg+ always shows it) and only
      // slides in and out below lg, so it toggles a class instead of x-show.
      drawer: {
        // Object form, so the markup's static -translate-x-full is removed on
        // open (a string binding only ever adds classes, leaving both in place).
        [':class']: function () { return { 'translate-x-0': this.open, '-translate-x-full': !this.open }; },
        // Closed and off-screen (below lg), its links must not take keyboard focus:
        // they would be invisible (WCAG 2.4.7 / 2.4.11). inert also hides them from
        // screen readers until the drawer is opened.
        ['x-effect']: function () {
          if (!this.open && !this.wide) this.$el.setAttribute('inert', '');
          else this.$el.removeAttribute('inert');
        },
        // Unlike a hidden panel, the drawer always has a size, so Alpine reports
        // the opening click on the toggle as "outside": ignore that one.
        ['@click.outside']: function (e) {
          if (e.target && e.target.closest && e.target.closest('[x-bind="trigger"]')) return;
          this.close(false);
        },
        ['@keydown.escape.prevent.stop']: function () { this.close(true); },
        ['@keydown.arrow-down.prevent']: function () { this.next(); },
        ['@keydown.arrow-up.prevent']: function () { this.prev(); }
      },
      backdrop: {
        ['x-show']: function () { return this.open; },
        ['@click']: function () { this.close(false); }
      }
    };
  });

  /**
   * navJump – the search box in the navigation. The box is a GET form to
   * /search, so Enter runs the real search; on top of that this filters the
   * nav's own links client-side as you type and shows them as suggestions.
   * Escape clears, Ctrl+K (or Cmd+K) focuses the box from anywhere.
   * Usage:  <form method="GET" action="/search" x-data="navJump">
   *           <input x-bind="input" role="combobox">
   *           <ul x-bind="results">
   *             <li data-jump-item data-jump-text="…" class="hidden"><a>…</a></li>…
   *             <li data-jump-empty class="hidden">Nothing matches.</li>
   *           </ul>
   *         </form>
   */
  Alpine.data('navJump', function () {
    return {
      q: '',
      open: false,
      keepClosed: false,

      init: function () {
        var self = this;
        document.addEventListener('keydown', function (e) {
          if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key).toLowerCase() === 'k') {
            var input = self.$root.querySelector('input');
            if (!input || input.offsetParent === null) return; // hidden at this width
            e.preventDefault();
            input.focus();
            input.select();
          }
        });
      },
      visibleLinks: function () {
        return Array.prototype.slice.call(this.$root.querySelectorAll('[data-jump-item]:not(.hidden) a'));
      },
      filter: function () {
        var q = this.q.toLowerCase().trim();
        var count = 0;
        this.$root.querySelectorAll('[data-jump-item]').forEach(function (li) {
          var hit = !!q && (li.getAttribute('data-jump-text') || '').indexOf(q) !== -1;
          li.classList.toggle('hidden', !hit);
          if (hit) count++;
        });
        var empty = this.$root.querySelector('[data-jump-empty]');
        if (empty) empty.classList.toggle('hidden', !q || count > 0);
        this.open = !!q;
      },
      clear: function () {
        this.q = '';
        var input = this.$root.querySelector('input');
        if (input) input.value = '';
        this.filter();
      },
      move: function (step) {
        var links = this.visibleLinks();
        if (!links.length) return;
        var i = links.indexOf(document.activeElement);
        links[(i + step + links.length) % links.length].focus();
      },

      input: {
        ['@input']: function (e) { this.q = e.target.value; this.filter(); },
        ['@focus']: function () {
          if (this.keepClosed) { this.keepClosed = false; return; }
          if (this.q) this.open = true;
        },
        // Escape closes the suggestions, then a second Escape clears the box. Focus
        // stays in the box either way, so keyboard users keep their place (WCAG 2.4.3).
        ['@keydown.escape.prevent']: function () {
          if (this.open) { this.open = false; return; }
          this.clear();
          this.open = false;
        },
        ['@keydown.arrow-down.prevent']: function () { this.move(1); },
        [':aria-expanded']: function () { return this.open ? 'true' : 'false'; }
      },
      results: {
        ['x-show']: function () { return this.open; },
        ['@click.outside']: function () { this.open = false; },
        ['@keydown.escape.prevent']: function () {
          this.open = false;
          this.keepClosed = true; // returning focus must not reopen the list
          var input = this.$root.querySelector('input');
          if (input) input.focus();
        },
        ['@keydown.arrow-down.prevent']: function () { this.move(1); },
        ['@keydown.arrow-up.prevent']: function () { this.move(-1); }
      }
    };
  });

  /**
   * siteMap – the filter box on /sitemap. Hides the pages (and whole areas)
   * that don't contain what's typed; an area whose name matches keeps all its
   * pages. Escape clears. No network: the page already holds every link.
   * Usage:  <div x-data="siteMap">
   *           <input x-bind="filterInput">
   *           <section data-sitemap-section>
   *             <h2 data-sitemap-text="area">…</h2>
   *             <li data-sitemap-item data-sitemap-text="page words">…</li>
   *           </section>
   *           <p data-sitemap-empty class="hidden">No page matches.</p>
   *         </div>
   */
  Alpine.data('siteMap', function () {
    return {
      q: '',
      filter: function () {
        var q = this.q.toLowerCase().trim();
        var shown = 0;
        this.$root.querySelectorAll('[data-sitemap-section]').forEach(function (section) {
          var heading = section.querySelector('h2[data-sitemap-text]');
          var areaHit = !q || (heading && (heading.getAttribute('data-sitemap-text') || '').indexOf(q) !== -1);
          var pagesShown = 0;
          section.querySelectorAll('[data-sitemap-item]').forEach(function (li) {
            var hit = areaHit || (li.getAttribute('data-sitemap-text') || '').indexOf(q) !== -1;
            li.classList.toggle('hidden', !hit);
            if (hit) pagesShown++;
          });
          var visible = areaHit || pagesShown > 0;
          section.classList.toggle('hidden', !visible);
          if (visible) shown++;
        });
        var empty = this.$root.querySelector('[data-sitemap-empty]');
        if (empty) {
          empty.classList.toggle('hidden', shown > 0);
          var link = empty.querySelector('[data-sitemap-search]');
          if (link) link.setAttribute('href', '/search' + (q ? '?q=' + encodeURIComponent(q) : ''));
        }
      },
      filterInput: {
        ['@input']: function (e) { this.q = e.target.value; this.filter(); },
        ['@keydown.escape.prevent']: function (e) { e.target.value = ''; this.q = ''; this.filter(); }
      }
    };
  });

  /**
   * emailPicker – settings field of type 'email' (configGroup.ejs): a dropdown
   * of user emails plus "Other…", which reveals and requires a typed address.
   * Usage:  <div x-data="emailPicker">
   *           <select x-bind="picker">…<option value="__other__">Other…</option></select>
   *           <div x-bind="otherBox"><input type="email"></div>
   *         </div>
   */
  Alpine.data('emailPicker', function () {
    return {
      other: false,
      picker: {
        ['@change']: function (e) { this.other = e.target.value === '__other__'; }
      },
      otherBox: {
        ['x-show']: function () { return this.other; },
        ['x-effect']: function () {
          var input = this.$el.querySelector('input');
          if (input) input.required = this.other;
        }
      }
    };
  });

  /**
   * helpDocs â€“ search + active-link highlighting for /help
   */
  Alpine.data('helpDocs', function () {
    return {
      q: '',
      noResults: false,

      search: function () {
        var q = this.q.toLowerCase().trim();
        var anyVisible = false;

        var sections = document.querySelectorAll('[data-help-section]');
        sections.forEach(function (section) {
          var sectionVisible = false;
          var articles = section.querySelectorAll('[data-help-article]');
          articles.forEach(function (article) {
            var text = article.getAttribute('data-search-text') || '';
            var visible = !q || text.indexOf(q) !== -1;
            article.style.display = visible ? '' : 'none';
            if (visible) {
              sectionVisible = true;
              anyVisible = true;
            }
          });
          section.style.display = sectionVisible ? '' : 'none';
          var navCat = document.querySelector('[data-nav-cat="' + section.getAttribute('data-help-section') + '"]');
          if (navCat) navCat.style.display = sectionVisible ? '' : 'none';
        });

        var navArts = document.querySelectorAll('[data-nav-art]');
        navArts.forEach(function (navArt) {
          var id = navArt.getAttribute('data-nav-art');
          var article = document.getElementById(id);
          navArt.style.display = (!article || article.style.display === 'none') ? 'none' : '';
        });

        this.noResults = !anyVisible && q.length > 0;
      },

      highlightActive: function (id) {
        document.querySelectorAll('[data-nav-art] a').forEach(function (a) {
          a.classList.remove('text-green-600', 'dark:text-green-400', 'bg-green-50', 'dark:bg-green-900/20', 'font-medium');
        });
        var link = document.querySelector('[data-nav-art="' + id + '"] a');
        if (link) {
          link.classList.add('text-green-600', 'font-medium', 'bg-green-50');
        }
        var article = document.getElementById(id);
        if (article) {
          article.classList.add('ring-2', 'ring-green-400', 'ring-offset-2', 'dark:ring-offset-gray-950');
          setTimeout(function () {
            article.classList.remove('ring-2', 'ring-green-400', 'ring-offset-2', 'dark:ring-offset-gray-950');
          }, 800);
        }
      }
    };
  });

  /**
   * attendanceCell â€“ inline Excel-like cell editor for the weekly attendance grid.
   *
   * Usage: <td x-data="attendanceCell({...props})">
   *
   * Props (all passed as plain JS object from the EJS template):
   *   uuid          {string|null}  â€” existing attendance UUID, null for new records
   *   isNew         {boolean}      â€” true when the cell is currently empty (create mode)
   *   isPending     {boolean}      â€” true when the record status is 'pending'
   *   isSubcontractor {boolean}    â€” true for subcontractor rows (no hours or day rate)
   *   employeeId    {string|null}  â€” mongo ObjectId string, for new records
   *   subcontractorId {string|null}
   *   date          {string}       â€” YYYY-MM-DD
   *   initType      {string}       â€” initial type value
   *   initHours     {number|null}
   *   initDayRate   {number|null}
   *   initLocationId {string|null}
   *   initSiteId  {string|null}
   *
   * REVERT: remove this component and the x-data attributes from weeklyTable-excel.ejs.
   */
  Alpine.data('attendanceCell', function (props) {
    return {
      editing: false,
      saving: false,
      error: null,

      // Live display values (updated after a successful save)
      displayType: props.initType || 'work',
      displayHours: props.initHours || null,
      displayDayRate: props.initDayRate || null,
      displayLocationId: props.initLocationId || null,
      displaySiteId: props.initSiteId || null,

      // Form scratch state while editing
      form: {
        type: props.initType || 'work',
        hours: props.initHours || '',
        dayRate: props.initDayRate || '',
        locationId: props.initLocationId || '',
        siteId: props.initSiteId || '',
      },

      // Reference data loaded once from embedded JSON blobs
      locations: [],
      sites: [],

      // Persisted server state for cancel/rollback
      _saved: null,

      init: function () {
        // Load location/project options from CSP-safe JSON blobs
        try {
          var locEl = document.getElementById('attendance-locations-json');
          if (locEl) this.locations = JSON.parse(locEl.textContent) || [];
        } catch (e) { /* ignore */ }
        try {
          var siteEl = document.getElementById('attendance-sites-json');
          if (siteEl) this.sites = JSON.parse(siteEl.textContent) || [];
        } catch (e) { /* ignore */ }

        // Snapshot initial form state for cancel
        this._saved = Object.assign({}, this.form);
      },

      get needsLocationProject() {
        return this.form.type === 'work' || this.form.type === 'training';
      },

      get locationName() {
        var loc = this.locations.find(function (l) {
          return String(l._id) === this.displayLocationId;
        }.bind(this));
        return loc ? loc.name : '';
      },

      startEdit: function () {
        if (!props.isPending && !props.isNew) return; // read-only guard
        // Sync form to current display values before opening
        this.form.type = this.displayType;
        this.form.hours = this.displayHours != null ? this.displayHours : '';
        this.form.dayRate = this.displayDayRate != null ? this.displayDayRate : '';
        this.form.locationId = this.displayLocationId || '';
        this.form.siteId = this.displaySiteId || '';
        this.error = null;
        this.editing = true;
        var self = this;
        this.$nextTick(function () {
          var first = self.$el.querySelector('select, input');
          if (first) first.focus();
        });
      },

      cancel: function () {
        // Rollback form to last-saved snapshot
        this.form = Object.assign({}, this._saved);
        this.editing = false;
        this.error = null;
      },

      handleKey: function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.save();
        } else if (e.key === 'Escape') {
          this.cancel();
        }
      },

      _unchanged: function () {
        return (
          this.form.type === this._saved.type &&
          String(this.form.hours) === String(this._saved.hours || '') &&
          String(this.form.dayRate) === String(this._saved.dayRate || '') &&
          String(this.form.locationId) === String(this._saved.locationId || '') &&
          String(this.form.siteId) === String(this._saved.siteId || '')
        );
      },

      save: function () {
        if (this._unchanged() && !props.isNew) {
          this.editing = false;
          return;
        }
        this.saving = true;
        this.error = null;

        var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
        var self = this;

        if (props.isNew) {
          // â”€â”€ CREATE â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
          var body = {
            date: props.date,
            type: self.form.type,
          };
          if (props.employeeId) body.employeeId = props.employeeId;
          if (props.subcontractorId) body.subcontractorId = props.subcontractorId;
          // Subcontractors record where and when only: no hours or day rate
          if (!props.isSubcontractor && self.form.hours !== '') body.hoursWorked = Number(self.form.hours);
          if (self.form.locationId) body.locationId = self.form.locationId;
          if (self.form.siteId) body.siteId = self.form.siteId;

          fetch('/attendance/inline', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify(body),
          })
            .then(function (r) { return r.json(); })
            .then(function (data) {
              self.saving = false;
              if (!data.success) {
                self.error = data.error || 'Save failed.';
                return;
              }
              // Update display + props for subsequent edits
              self._applyServerRecord(data.record);
              props.isNew = false;
              props.isPending = true;
              props.uuid = data.record.uuid;
              self._saved = Object.assign({}, self.form);
              self.editing = false;
              // Reload page so row totals, headcount etc. reflect the new record
              window.location.reload();
            })
            .catch(function (err) {
              self.saving = false;
              self.error = 'Network error. Please try again.';
            });
        } else {
          // â”€â”€ UPDATE â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
          var updateBody = { type: self.form.type };
          if (!props.isSubcontractor) {
            updateBody.hoursWorked = self.form.hours !== '' ? Number(self.form.hours) : null;
          }
          updateBody.locationId = self.form.locationId || null;
          updateBody.siteId = self.form.siteId || null;

          fetch('/attendance/' + props.uuid, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify(updateBody),
          })
            .then(function (r) { return r.json(); })
            .then(function (data) {
              self.saving = false;
              if (!data.success) {
                self.error = data.error || 'Save failed.';
                return;
              }
              self._applyServerRecord(data.record);
              self._saved = Object.assign({}, self.form);
              self.editing = false;
            })
            .catch(function (err) {
              self.saving = false;
              self.error = 'Network error. Please try again.';
            });
        }
      },

      _applyServerRecord: function (rec) {
        this.displayType = rec.type;
        this.displayHours = rec.hoursWorked;
        this.displayDayRate = rec.dayRate;
        this.displayLocationId = rec.locationId;
        this.displaySiteId = rec.siteId;
        this.form.type = rec.type;
        this.form.hours = rec.hoursWorked != null ? rec.hoursWorked : '';
        this.form.dayRate = rec.dayRate != null ? rec.dayRate : '';
        this.form.locationId = rec.locationId || '';
        this.form.siteId = rec.siteId || '';
      },
    };
  });

  /**
   * bulkSelect – the checkboxes on an INTERNAL list page (listTable.ejs) that
   * pick records for "Delete selected…" (and "Approve selected" on
   * /attendances). Purely presentational: it keeps the
   * count, ticks every row from the header box and disables the button while
   * nothing is ticked. The form posts normally; the server confirms the count.
   * Usage:  <div x-data="bulkSelect">
   *           <span x-bind="countText"></span> <button x-bind="submitBtn">
   *           <input type="checkbox" x-bind="allBox">
   *           <input type="checkbox" data-bulk-row x-bind="rowBox">
   *         </div>
   */
  Alpine.data('bulkSelect', function () {
    return {
      count: 0,
      _rows: function () {
        return Array.prototype.slice.call(this.$root.querySelectorAll('input[data-bulk-row]'));
      },
      _recount: function () {
        this.count = this._rows().filter(function (b) { return b.checked; }).length;
      },
      init: function () { this._recount(); },
      rowBox: {
        ['@change']: function () { this._recount(); }
      },
      allBox: {
        ['@change']: function (e) {
          var on = e.target.checked;
          this._rows().forEach(function (b) { b.checked = on; });
          this._recount();
        }
      },
      countText: {
        ['x-text']: function () { return this.count + ' selected'; }
      },
      submitBtn: {
        [':disabled']: function () { return this.count === 0; }
      }
    };
  });

  /**
   * riskPair - live risk band beside a likelihood and a severity select
   * (RAMS task editor). Usage:
   *   <div x-data="riskPair">
   *     <select data-risk="l">...</select> <select data-risk="s">...</select>
   *     <span x-text="label" x-bind:class="cls"></span>
   *   </div>
   * Bands: 1-4 Low, 5-9 Medium, 10-16 High, 20-25 Very high (ramsTaskService).
   */
  Alpine.data('riskPair', function () {
    return {
      label: 'Not scored',
      cls: 'text-gray-500 dark:text-gray-400',
      init: function () {
        var self = this;
        var update = function () {
          var l = Number((self.$el.querySelector('[data-risk="l"]') || {}).value);
          var s = Number((self.$el.querySelector('[data-risk="s"]') || {}).value);
          if (!(l >= 1 && l <= 5 && s >= 1 && s <= 5)) {
            self.label = 'Not scored';
            self.cls = 'text-gray-500 dark:text-gray-400';
            return;
          }
          var v = l * s;
          if (v <= 4) { self.label = v + ' Low'; self.cls = 'text-green-700 dark:text-green-400'; }
          else if (v <= 9) { self.label = v + ' Medium'; self.cls = 'text-amber-700 dark:text-amber-400'; }
          else if (v <= 16) { self.label = v + ' High'; self.cls = 'text-orange-700 dark:text-orange-400'; }
          else { self.label = v + ' Very high'; self.cls = 'text-red-700 dark:text-red-400'; }
        };
        this.$el.addEventListener('change', update);
        update();
      }
    };
  });


  // Print / Save PDF button on printable pages (e.g. /rams/:uuid/print).
  // Prints in light mode, then puts dark mode back.
  Alpine.data('printPage', function () {
    return {
      print: function () {
        var root = document.documentElement;
        var wasDark = root.classList.contains('dark');
        if (wasDark) root.classList.remove('dark');
        window.print();
        if (wasDark) root.classList.add('dark');
      }
    };
  });

});
