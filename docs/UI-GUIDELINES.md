# hcs-app UI Guidelines

> **For AI agents:** Read this file before writing any EJS view, partial, or UI change. It is the single source of truth for how pages look and behave in hcs-app.

---

## 1. Core Constraints

### No inline scripts. No `fetch()`.
Helmet enforces a strict CSP. This means:
- **No `<script>` tags in EJS views** (except the narrow exceptions in `layout.ejs` which are `nonce`-gated or hash-allow-listed by the security team).
- **No `fetch()`, `XMLHttpRequest`, or `axios` in the browser**.
- All interactivity must be **HTML forms** — `<form method="GET">` for filtering/search, `<form method="POST">` for mutations.
- The one legitimate exception is Alpine.js, which is loaded globally via a CSP-approved `src=""` attribute. You may use `x-data`, `x-show`, `x-bind`, `x-on` etc. for purely presentational toggles (collapse, tab switching) that require no server round-trip. Do **not** use Alpine to make network requests.
- The one script that does use `fetch()` is `public/js/section-modals.js`, the section editor. It only opens section forms and saves them, sending the CSRF token in `X-CSRF-Token`, and every Edit button it handles is also a plain link to the section's own page, so pages work without it. To make part of a record's page editable, give the model `sections` in its CRUD config and use `partials/section/_edit-button`; don't write new fetch code.
- The other is `public/js/customise.js`, Customise mode's in-page editor. It is loaded only while the company owner has Customise mode on, previews and saves changes through `/customise/*` (CSRF in `X-CSRF-Token`), and works from markers: `data-customise-thing` on a page title, `data-section-card` on a part, `data-customise-field="<key>"` on a detail's name. Put those markers on new record and list pages so they can be customised; don't add fetch code of your own.
- The third is `public/js/learning.js`, learning mode's guide box. It is loaded only while the person has learning mode on, reads `GET /learning/guide` and moves through a job with `/learning/step`, `/learning/stop` and `/learning/tips/:id/dismiss` (CSRF in `X-CSRF-Token`). A step points at the page with `data-learn="<target>"` markers (named in `mongoose/config/learningConfig.js`), which it highlights with the `hcs-learn-target` class. Add markers, not fetch code.

### CSRF
Every POST/PUT/DELETE form must include a CSRF token. Use the partial:
```ejs
<%- include('../partials/csrfHidden') %>
```
or inline when the partial path is inconvenient:
```ejs
<input type="hidden" name="_csrf" value="<%= typeof csrfToken !== 'undefined' ? csrfToken : '' %>">
```
`csrfToken` is always available in `res.locals` — never pass it explicitly from the controller.

### Views are partials, not full pages
Views in `mongoose/views/tailwindcss/` are **injected into** `layout.ejs` — they must **not** contain `<html>`, `<head>`, `<body>`, or `<nav>`. Start directly with a wrapping `<div>`.

---

## 2. Layout & Spacing

### Page wrapper and width
Every page view starts with one wrapper (classes in `assets/tailwind.css`):
```ejs
<div class="hcs-page">                    <%# standard width (max-w-7xl): nearly every page %>
<div class="hcs-page hcs-page-wide">      <%# a wide table that needs the room (max-w-screen-2xl) %>
<div class="hcs-page hcs-page-form">      <%# a page that is a single form (max-w-3xl) %>
```
Don't add horizontal padding: `<main>` in `layout.ejs` already pads. The person's Layout width
(Account Settings) widens or narrows `hcs-page` and `hcs-page-wide`, never `hcs-page-form`.

### Page header
The first thing in the wrapper is the shared header, `partials/_page-header.ejs`: breadcrumb, title,
an intro line, and the page's actions. It is the only place an `<h1>` is written
(`tests/pageFrame.test.js` fails otherwise; stand-alone screens such as sign-in and print documents are listed there).
```ejs
<%- include('../partials/_page-header', { pageHeader: {
  title: 'Bank statements',
  icon: 'bi-bank',                                         // optional
  intro: 'Statements imported from the bank, newest first.', // one plain sentence
  crumbs: [{ label: 'Bank', href: '/bank' }],              // optional, without Home or this page
  actions: [{ href: '/bank/statements/new', label: 'Import', icon: 'bi-upload', kind: 'primary' }],
} }) %>
```
- Leave `crumbs` out for Home › the menu area the page is under. Pages under `/settings` get their trail from the layout.
- `actions` kinds: `primary` (the one main action), `danger`, or secondary (the default). `post: true` makes a one-button POST form.
- For actions with fields or menus, pass `slot: true`, write the markup, then `<%- include('../partials/_page-header-end') %>`.
- `titleHtml` puts status badges beside the title; `customise: true` marks the title for Customise mode.
- Don't put the title inside a card, and don't use the old green accent bar (`h-1.5 bg-gradient-to-r …`).

### Section headings inside cards
```ejs
<h2 class="font-semibold text-sm uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-3">Section Name</h2>
```

---

## 3. Cards

### Card
```ejs
<div class="hcs-card p-4"> ... </div>
```
`hcs-card` (`assets/tailwind.css`) is `bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-sm`.
Every page-level box is one. Tiles inside a card are `rounded-xl` with no shadow. Don't use a heavier shadow
(`shadow-md`/`lg`) or a coloured strip across the top (`h-1.5 bg-gradient-to-r …`); only dropdowns, popovers,
modals (`shadow-xl`/`2xl`) and toasts float with a deeper shadow. Sign-in screens keep their own boxed frame.
`tests/uiConsistency.test.js` checks this.

### Coloured callouts
A callout is `rounded-xl` with a coloured border and background and no shadow. Amber is only ever a warning callout, never a button.
- **Success/linked:** `border-green-300 dark:border-green-700 bg-green-50 dark:bg-green-900/20`
- **Warning:** `border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20`
- **Error/mismatch:** `border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20`
- **Info:** `border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/20`

---

## 4. Typography

| Use | Class |
|-----|-------|
| Page title `<h1>` | written only by `partials/_page-header.ejs` (`text-2xl font-bold`) |
| Card section `<h2>` | `font-semibold text-sm uppercase tracking-wide text-gray-500 dark:text-gray-400` |
| Body text | `text-sm text-gray-700 dark:text-gray-300` |
| Muted/label text | `text-sm font-medium text-gray-500 dark:text-gray-400` |
| Mono values (IDs, codes, hashes) | `font-mono text-xs` |
| Danger text | `text-red-700 dark:text-red-400` |
| Success text | `text-green-700 dark:text-green-400` |
| Amber/warning text | `text-amber-700 dark:text-amber-400` |

---

## 5. Buttons

Three kinds, from `assets/tailwind.css`; `tests/uiConsistency.test.js` fails on any other solid colour:

| Kind | Class | Use |
|------|-------|-----|
| Primary | `hcs-btn hcs-btn-primary` (green) | The one main action of a form, section or page |
| Danger | `hcs-btn hcs-btn-danger` (red) | Destructive: delete, remove, reject, revoke |
| Secondary | `hcs-btn hcs-btn-secondary` (bordered) | Everything else: back, export, view, filters, other choices |

Add `hcs-btn-sm` in table rows and toolbars. Keep layout classes such as `w-full` beside them.
```html
<button type="submit" class="hcs-btn hcs-btn-primary">Save</button>
<a href="/path" class="hcs-btn hcs-btn-secondary"><i class="bi bi-arrow-left"></i> Back</a>
<button type="submit" class="hcs-btn hcs-btn-sm hcs-btn-danger">Delete</button>
```
No blue, indigo, violet, orange, amber or grey solid buttons.

## 6. Forms

### Search / filter form (GET — no CSRF needed)
```ejs
<form method="GET" action="/section" class="flex gap-2 flex-wrap">
  <input name="q" value="<%= q %>" placeholder="Search..."
    class="flex-1 min-w-0 text-sm border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2
           bg-white dark:bg-gray-800 text-gray-900 dark:text-white
           focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent" />
  <button type="submit" class="hcs-btn hcs-btn-primary">Search</button>
</form>
```

### Mutation form (POST)
```ejs
<form method="POST" action="/section/<%= item.id %>/action">
  <%- include('../partials/csrfHidden') %>
  <input type="hidden" name="field" value="<%= value %>">
  <button type="submit" class="...">Confirm</button>
</form>
```

### Select / dropdown
```html
<select name="field"
  class="text-sm border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-2
         bg-white dark:bg-gray-800 text-gray-900 dark:text-white
         focus:outline-none focus:ring-2 focus:ring-green-500">
  <option value="">— Choose —</option>
</select>
```

---

## 7. Flash Messages

**Do not render flash inline in views.** Flash partials are included once in `layout.ejs` and render globally as toast notifications:
- Success: bottom-right, green, `role="status"`, auto-dismiss 8 s (paused while hovered or focused)
- Error: top-right, red, `role="alert"`, stays until the user dismisses it (WCAG 2.2.1 / 4.1.3)

In controllers, set flash before redirecting:
```js
req.flash('success', 'Record saved.');
req.flash('error', 'Something went wrong.');
res.redirect('/section');
```

If you must show an inline contextual message (e.g. form validation), use the card colour pattern from §3, not the toast partials.

---

## 8. Tables & Lists

### Standard data table
```ejs
<div class="hcs-card overflow-hidden">
  <table class="min-w-full divide-y divide-gray-200 dark:divide-gray-700 text-sm">
    <thead class="bg-gray-50 dark:bg-gray-800">
      <tr>
        <th class="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
          Column
        </th>
      </tr>
    </thead>
    <tbody class="divide-y divide-gray-100 dark:divide-gray-700 bg-white dark:bg-gray-900">
      <% items.forEach(item => { %>
        <tr class="hover:bg-gray-50 dark:hover:bg-gray-800 transition">
          <td class="px-4 py-3 text-gray-900 dark:text-white"><%= item.field %></td>
        </tr>
      <% }) %>
    </tbody>
  </table>
</div>
```

### Divide-list (no table, card rows)
```ejs
<div class="divide-y divide-gray-100 dark:divide-gray-700">
  <% items.forEach(item => { %>
    <div class="flex items-start gap-4 px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-800">
      ...
    </div>
  <% }) %>
</div>
```

### Empty state
```ejs
<div class="text-sm text-gray-400 dark:text-gray-500 p-6 rounded-2xl border border-dashed
            border-gray-200 dark:border-gray-700 text-center">
  No records found.
</div>
```

---

## 9. Pagination

Standard prev/next link pattern (pass all active filters through):
```ejs
<% if (pages > 1) { %>
  <div class="flex justify-between items-center px-4 py-3 border-t border-gray-100 dark:border-gray-700">
    <% if (page > 1) { %>
      <a href="?q=<%= encodeURIComponent(q) %>&page=<%= page - 1 %>"
         class="text-xs px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700
                bg-white dark:bg-gray-900 hover:bg-green-600 hover:text-white transition">← Prev</a>
    <% } else { %><span></span><% } %>
    <span class="text-xs text-gray-500">Page <%= page %> of <%= pages %></span>
    <% if (page < pages) { %>
      <a href="?q=<%= encodeURIComponent(q) %>&page=<%= page + 1 %>"
         class="text-xs px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700
                bg-white dark:bg-gray-900 hover:bg-green-600 hover:text-white transition">Next →</a>
    <% } else { %><span></span><% } %>
  </div>
<% } %>
```

---

## 10. Badges & Tags

### Status badge (inline pill)
```html
<span class="text-[11px] px-2 py-0.5 rounded-full bg-green-100 text-green-800 border border-green-200
             dark:bg-green-900/40 dark:text-green-300 dark:border-green-700">
  active
</span>
```
Swap green for `amber`, `red`, `blue`, `slate` as appropriate.

### Tag chips (from document tags etc.)
```html
<span class="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200
             dark:bg-slate-900/40 dark:text-slate-300 dark:border-slate-700">
  tag-name
</span>
```

---

## 11. Icons

Bootstrap Icons (`bi bi-*`) are loaded globally. Use them as:
```html
<i class="bi bi-link-45deg"></i>
<i class="bi bi-exclamation-triangle-fill text-amber-600"></i>
<i class="bi bi-check-circle-fill text-green-600"></i>
```
Common icons: `bi-receipt`, `bi-people`, `bi-building`, `bi-cash-coin`, `bi-link-45deg`, `bi-x-lg`, `bi-check2`, `bi-arrow-left`, `bi-box-arrow-up-right`, `bi-exclamation-triangle-fill`, `bi-info-circle`.

---

## 12. Colour System

The brand accent is **green**. Use it for primary actions, active states, and positive indicators.

**Accessibility (WCAG 2.2 AA).** `tailwind.config.js` remaps `green-600/700/800` one shade darker
and reads `gray-400`/`gray-500` from CSS variables in `assets/tailwind.css`, so the classes below
meet 4.5:1 text contrast in both themes. Keep using the class names as written; don't hard-code
Tailwind's default hex values. Other rules every view follows:
- Every input has a visible `<label for>` (or an `aria-label` when there's no room for one, such as a toolbar search box).
- An icon-only link or button needs an `aria-label`. Icons (`<i class="bi …">`) are decorative: `ui-helpers.js` hides them from screen readers.
- Mark the selected tab, chip, page or toggle with `aria-current`, and sorted `<th>` with `aria-sort`.
- Don't remove the focus outline (`focus:outline-none`) without adding a `focus-visible:ring-*` in its place.
- `red/amber/yellow/orange` -500/-600 are also remapped one shade darker, so they pass as text. Don't put white text on any `-400`/`-500` background; use `-600` or darker.
- Targets are at least 24×24px. Wrap a bare checkbox in a `w-6 h-6` label; give a small standalone text link `inline-block py-1 -my-1`. A label wrapping a checkbox gets a 24px minimum height automatically.
- Validation errors: generic CRUD forms receive `fieldErrors` (path → message) from `describeValidationError` in `CRUDController.js`; `_formField.ejs` shows each one under its input with `aria-invalid`/`aria-describedby`, and `form-create`/`form-update` list them in a focused summary. A custom form should do the same.
- Modals opened with `data-modal-open` get `role="dialog"`, focus moves in, Tab stays inside, and Escape closes and returns focus (`ui-helpers.js`). Give each modal a heading.
- The accessibility statement is `/legal/accessibility`: update its `lastReviewed` date in `legalRoutes.js` after each audit.

| Role | Light | Dark |
|------|-------|------|
| Primary action / accent | `green-600` | `green-500` |
| Primary hover | `green-700` | `green-600` |
| Links / back nav | `text-green-700` | `dark:text-green-400` |
| Success state | `green-50` bg, `green-300` border | `green-900/20` bg, `green-700` border |
| Warning | `amber-50` bg, `amber-300` border | `amber-900/20` bg, `amber-700` border |
| Error / danger | `red-50` bg, `red-300` border | `red-900/20` bg, `red-700` border |
| Info | `blue-50` bg, `blue-300` border | `blue-900/20` bg, `blue-700` border |
| Page background | `bg-gray-50` | `dark:bg-gray-900` |
| Card background | `bg-white` | `dark:bg-gray-900` |
| Card border | `border-gray-200` | `dark:border-gray-700` |
| Subtle row hover | `hover:bg-gray-50` | `dark:hover:bg-gray-800` |

---

## 13. Grid Layouts

### Two-column (detail + side panel)
```html
<div class="grid md:grid-cols-2 gap-4"> ... </div>
```

### Asymmetric (e.g. 2/5 detail + 3/5 search)
```html
<div class="grid lg:grid-cols-5 gap-6">
  <div class="lg:col-span-2"> ... </div>
  <div class="lg:col-span-3"> ... </div>
</div>
```

### Three-column dashboard tiles
```html
<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"> ... </div>
```

---

## 14. Available Partials

| Path | Purpose |
|------|---------|
| `partials/_page-header` | The page header: breadcrumb, title, intro, actions (§2) |
| `partials/_page-header-end` | Closes a `_page-header` opened with `slot: true` |
| `partials/csrfHidden` | `<input type="hidden" name="_csrf" ...>` |
| `partials/errorAlert` | Red toast for `flash.error[]` (rendered by layout) |
| `partials/successAlert` | Green toast for `flash.success[]` (rendered by layout) |
| `partials/footer` | Page footer |
| `partials/_formField` | Labelled form field row |
| `partials/form-create` | Generic create form shell |
| `partials/form-update` | Generic update form shell |
| `partials/listTable` | Generic paginated list table |
| `partials/nav/*` | The five header styles (`tabs`, `grouped`, `two-tier`, `command`, `sidebar`); `layout.ejs` includes the one in `res.locals.navStyle`. They draw from `res.locals.nav` (`services/navigationService.js`), never from `departmentsConfig` directly. Dropdowns use the `navMenu` Alpine component, Jump to uses `navJump` (both in `public/js/alpine-components.js`). |

---

## 15. Date & Currency Formatting

Always format in EJS with locale helpers — never rely on raw ISO strings:
```ejs
<%= new Date(item.date).toLocaleDateString('en-GB') %>   <%# DD/MM/YYYY %>
<%= new Date(item.date).toLocaleString('en-GB') %>       <%# DD/MM/YYYY, HH:MM:SS %>
<%= (amount ?? 0).toFixed(2) %>                          <%# 2 decimal places %>
```
Currency values are stored as plain numbers; prefix `£` in the template.

---

## 16. Do Not

- Do not add `<style>` blocks to views (use Tailwind classes; one-off CSS belongs in `assets/tailwind.css`).
- Do not add `<script>` blocks to views.
- Do not use inline `onclick=`, `onsubmit=`, or any HTML event attributes.
- Do not link to `mongoose/views/mongoose/` — that folder is unused.
- Do not duplicate flash message rendering — the layout handles it.
- Do not use `!important` in class strings unless absolutely necessary.
- Do not use arbitrary Tailwind values (e.g. `w-[347px]`) unless the exact pixel value is genuinely required; prefer named scale values.
