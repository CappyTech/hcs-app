# Company Calendar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One `/calendar` page (month / week / day) showing dated records from many models, each viewer seeing only what their permissions allow, with other people's leave masked as "Away" where the viewer may see the person but not the leave.

**Architecture:** A list of calendar sources (`calendarSourcesConfig.js`) describes each dated model. `calendarService.entriesFor()` runs every source for the visible range through the existing `scopeQuery`, adds public company holidays and the Away layer, and returns plain entry objects. A thin route renders them with server-side EJS grids.

**Tech Stack:** Node 24 ESM, Express, Mongoose 9, EJS + Tailwind, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-18-company-calendar-design.md` (read it first; this plan does not repeat its reasoning).

## Global Constraints

- Permissions only through `scopeQuery(req, model, 'r')` from `services/dataScopingService.js`. `null` = no access, `{}` = everything, object = limited. Never treat `null` like `{}` (see `tests/attendanceScoping.test.js`).
- In-memory checks against a scope use `matchesFilter(record, filter)` (exported by `dataScopingService.js`).
- Record links only via `linkTo(model, uuid)` from `services/linkService.js`.
- Views only under `mongoose/views/tailwindcss/`; read `docs/UI-GUIDELINES.md` before the view task. No inline `<script>`.
- UK dates: weeks start Monday; day keys `YYYY-MM-DD` at UTC midnight (same as `companyHolidayService`); "today" in `Europe/London`.
- Away entries carry no reason, no type, no link, no colour by type; whole days only.
- Company holidays (`holidayCustom`) show to roles `admin`, `employee`, `subcontractor`, and any user holding a job role; never to `client`, `hmrc`, `accountant`, `auditor`, `none`.
- `accountant` (and `auditor`) never get the Away layer.
- No business data in code, tests, commits or PR text — fixtures use made-up names.
- Release: MINOR bump of `package.json` version + `CHANGELOG.md` entry (next minor above master at merge time; today 6.220.5 → 6.221.0). `npm run sitemap` after adding the route; commit `docs/SITEMAP.md` + `docs/sitemap.json`.
- Run `npm test` before every commit.

## Review Focus

1. **A viewer with a project-scoped role and no sites** (Site Manager not yet named on any site): `scopeQuery` returns a filter with empty `$in` lists — expect an empty calendar and no Away, not everything. → test in Task 3.
2. **Leave that straddles the range edge** (holiday 28 Nov–3 Dec viewed in December): appears, clipped to the range, not dropped. → test in Task 2.
3. **Person is both employee and IR35 subcontractor:** their own leave must show in full to themselves, not as Away. → test in Task 3.
4. **Bad query string** (`?date=2026-13-40`, `?view=year`, `?show=hack`): falls back to today / month / all kinds, no 500. → test in Task 5.
5. **Viewer can read the leave model but only some records** (Office Manager reads holidayRequest unscoped but not absenceRecord): holiday shown in full, absence as Away, the same day never shows both. → test in Task 3.

---

### Task 1: Date helpers and the sources list

**Files:**
- Create: `mongoose/services/calendarDates.js`
- Create: `mongoose/config/calendarSourcesConfig.js`
- Test: `tests/calendarSources.test.js`

**Interfaces:**
- Produces (`calendarDates.js`):
  - `rangeFor(view: 'month'|'week'|'day', dayKey: string) -> { from: Date, to: Date, days: string[] }` — `to` exclusive; month range = Monday on/before the 1st to the Sunday on/after the last day (full grid weeks).
  - `parseView(q) -> 'month'|'week'|'day'` (default `'month'`), `parseDay(q, now?) -> string` (default today London), `parseKinds(q) -> string[]` (subset of `KINDS`, default all).
  - `clip(from: Date, to: Date|null, range) -> { fromKey, toKey } | null` — inclusive day keys within range; `to` null = open-ended → range end.
  - `KINDS = ['people', 'sites', 'fleet', 'due']`.
- Produces (`calendarSourcesConfig.js`): default export `SOURCES: Source[]` where
  `Source = { key, kind, model, start, end?, extraFilter?, person?: { employee?: string, subcontractor?: string }, leave?: { attendanceType: string } , public?: true, openEnd?: 'range'|'expectedReturnDate', label(rec, ctx) -> string, tone: string, populate?: string }`.
  Sources exactly as the spec's table: holidayRequest (extraFilter status in `['approved','pending']`, leave `holiday`), absenceRecord (leave `sick`, openEnd `range`), familyLeave (leave `leave`, openEnd `expectedReturnDate`), holidayCustom (`public: true`, start `date`), attendance (start `date`), assignment (start `weekStart`, 7 days), site (startDate–endDate; plus a second source `site-f10` on `f10Date`), vehicleDeployment (`date`), vehicle ×4 due dates (`insuranceExpiryDate`, `motExpiryDate`, `roadTaxExpiryDate`, `nextServiceDueDate` — inside the `compliance`/service subdocs as the model defines them; use the real dotted paths), trainingRecord + induction (`expiryDate`), employeeReview (`nextReviewDate`), healthSurveillance (`nextDueDate`), rams + policyDocument (`reviewDate`), gdprRequest (`deadline`, real dotted path), task (`dueDate`).

- [ ] **Step 1: Write failing tests** in `tests/calendarSources.test.js`:
  - `rangeFor('month','2026-12-18')` → `days[0] === '2026-11-30'`, `days.at(-1) === '2027-01-03'`, `days.length === 35`.
  - `rangeFor('week','2026-12-18').days` → `['2026-12-14', …, '2026-12-20']`.
  - `parseView({view:'year'}) === 'month'`; `parseDay({date:'2026-13-40'}, new Date('2026-12-18T10:00Z')) === '2026-12-18'`; `parseKinds({show:'people,hack'})` deep-equals `['people']`; `parseKinds({})` equals `KINDS`.
  - `clip(28 Nov, 3 Dec, decemberMonthRange)` → `{ fromKey:'2026-11-30', toKey:'2026-12-03' }`; `clip(x, null, range).toKey === range.days.at(-1)`; fully outside → `null`.
  - Guard: every `SOURCES[i].model` exists in `mdb`'s INTERNAL model files (`mongoose/models/mongoose/INTERNAL/<model>.js`), every non-public source's model is known to `rbac` (`rbac.canAccess('admin', model, 'r').allowed === true`), every `start`/`end` path exists on the schema (`Model.schema.path(p)` truthy — import the model file directly), `kind` ∈ `KINDS`, keys unique.
- [ ] **Step 2:** `npm test -- tests/calendarSources.test.js` → FAIL (modules missing).
- [ ] **Step 3:** Implement both files to the interfaces above.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(calendar): date helpers and sources list`.

---

### Task 2: Entries the viewer may read in full

**Files:**
- Create: `mongoose/services/calendarService.js`
- Test: `tests/calendarService.test.js`

**Interfaces:**
- Consumes: Task 1 (`SOURCES`, `rangeFor`, `clip`, `KINDS`).
- Produces: `entriesFor(req, { range, kinds }) -> Promise<Entry[]>` where
  `Entry = { key: string, kind, fromKey, toKey, label, tone, href: string|null, personId: string|null, personName: string|null, pending: boolean, away: boolean }`.
  Also exported for Task 3: `readableSources(req, kinds) -> Promise<Array<{ source, filter }>>` (filter non-null only), `canSeeCompanyHolidays(user) -> boolean`.

Rules: per source, `filter = await scopeQuery(req, source.model, 'r')`; skip on `null`; query `{ $and: [filter, overlap, extraFilter] }` where overlap is `start < range.to` and (`end ≥ range.from` or `end` null for openEnd sources, or `start ≥ range.from` for single-date sources); `.populate()` the person refs for labels; `href = linkTo(source.model, rec.uuid)`; `pending = rec.status === 'pending'`. Public source: no `scopeQuery`; included only when `canSeeCompanyHolidays(req.user)`; `href` only when `scopeQuery` for it is non-null. Run sources with `Promise.all`.

- [ ] **Step 1: Write failing tests** (mock `mdb.INTERNAL.<model>.find` returning chainable `{ populate, select, lean }` like `tests/dataScopingService.test.js`; users built with `role` + `jobRoles` as the RBAC tests do):
  - `employee sees own holiday, not a colleague's` — scope filter passed to `find` contains `employeeId` = own id; no entry for colleague record (the mock applies `matchesFilter`).
  - `payrollHr sees everyone's holiday in full` — two records → two entries with `away:false`, `href` set.
  - `subcontractor sees no employee entries` — no entries with an employee `personId`.
  - `straddling holiday is clipped, not dropped` (Review Focus 2).
  - `company holidays: employee and subcontractor yes; client, hmrc, accountant, auditor no`.
  - `a source whose model the viewer cannot read contributes nothing and is never queried` (`find` mock call count 0).
- [ ] **Step 2:** `npm test -- tests/calendarService.test.js` → FAIL.
- [ ] **Step 3:** Implement `entriesFor` (without the Away layer), `readableSources`, `canSeeCompanyHolidays` in `calendarService.js`.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(calendar): entries through scopeQuery`.

---

### Task 3: The Away layer

**Files:**
- Create: `mongoose/services/calendarAwayService.js`
- Modify: `mongoose/services/calendarService.js` (call it from `entriesFor`, then de-duplicate)
- Test: `tests/calendarAway.test.js`

**Interfaces:**
- Consumes: Task 2 entries; `scopeQuery`, `matchesFilter`.
- Produces: `awayCoverage(req, range) -> Promise<{ all: boolean, people: Map<personId, Array<{fromKey,toKey}>> }>` and `awayEntries(req, range, fullEntries) -> Promise<Entry[]>` (entries with `away:true`, `label:'Away'`, `href:null`, `tone:'away'`, `pending:false`).

Coverage rules (spec "The Away layer"):
- `accountant`, `auditor`, `client`, `hmrc`, `none` → no coverage.
- `scopeQuery(req,'attendance')` is `{}` → `all: true`.
- Otherwise, if the user has a project-scoped siteOps grant: read `assignment` with `scopeQuery(req,'assignment')` + `weekStart` overlapping the range; each `assignedEmployees`/`assignedSubcontractors` id gets the window `[weekStart, weekStart+6]` clipped to the range.
- Otherwise (own-only) → no coverage.

Away entries: for each leave source (`leave` set) read records in range for covered people **without** that source's scope, `select` person + dates + `status` only; drop pending holidays; drop records the viewer could read in full (`matchesFilter(rec, filterForThatSource)` with the Task 2 filter); clip to the person's window; also turn attendance entries whose `type` is `holiday|sick|leave|off` into Away unless the viewer can read the matching leave model per the spec mapping (`off` → Away for everyone except the person themselves and viewers with `{}` on `absenceRecord`). Finally merge: per person per day keep one entry, full beats Away (Review Focus 5); merge consecutive Away days into one bar. Half days count as whole days.

- [ ] **Step 1: Write failing tests:**
  - `contractsManager sees an employee's approved holiday as Away, no label reason, href null`.
  - `contractsManager sees subcontractor attendance in full`.
  - `pending holiday is not Away`.
  - `site manager sees Away only for people assigned to their sites, only in those weeks` — person assigned week of 14 Dec, holiday 14–23 Dec → Away 14–20 only.
  - `site manager with no sites sees nothing` (Review Focus 1).
  - `attendance type sick is Away for a site manager; type is not in any field of the entry`.
  - `open-ended absence runs to the end of the range` and `familyLeave with expectedReturnDate stops there`.
  - `own leave for an IR35 dual-linked worker shows in full, not Away` (Review Focus 3).
  - `officeManager: holiday in full, absence as Away, never both on one day` (Review Focus 5).
  - `accountant gets no Away entries`.
- [ ] **Step 2:** `npm test -- tests/calendarAway.test.js` → FAIL.
- [ ] **Step 3:** Implement `calendarAwayService.js` and wire it into `entriesFor`.
- [ ] **Step 4:** `npm test -- tests/calendarAway.test.js tests/calendarService.test.js` → PASS.
- [ ] **Step 5:** Commit `feat(calendar): Away layer`.

---

### Task 4: Week-view people rows

**Files:**
- Modify: `mongoose/services/calendarService.js`
- Test: `tests/calendarService.test.js` (add cases)

**Interfaces:**
- Produces: `peopleRows(req, range, entries) -> Promise<Array<{ personId, name, kind: 'employee'|'subcontractor', days: Record<dayKey, Entry[]> }>>`, sorted by name.

Rows = every distinct `personId` in `entries` (attendance, assignment, leave, Away); plus, when `scopeQuery(req,'employee')` is `{}`, every active employee (`employee.find({ ...filter, leaver/active flag as the model defines })`). Names from `entry.personName` (Task 2), or from the employee query.

- [ ] **Step 1: Failing tests:** `payrollHr gets a row for an employee with no records`; `contractsManager gets rows only for people with entries`; `rows are sorted by name and each day holds that person's entries`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5:** Commit `feat(calendar): week view people rows`.

---

### Task 5: Page, views, nav, release

**Files:**
- Create: `mongoose/routes/calendarRoutes.js`, `mongoose/controllers/calendarController.js`
- Create: `mongoose/views/tailwindcss/calendar/index.ejs`, `_month.ejs`, `_week.ejs`, `_day.ejs`
- Modify: `app.js` (import + `appRouter.use('/', __calendarRoutes)` next to `__searchRoutes`, ~line 1009)
- Modify: `mongoose/views/tailwindcss/partials/nav/_shared.ejs` (Calendar icon link beside Search, `bi-calendar3`, `data-nav-label="calendar"`)
- Modify: `mongoose/services/pageSearchService.js` (a `CALENDAR_PAGE` entry like `SITE_MAP_PAGE`: title "Calendar", subtitle "Who's away, who's where and what's due.", keywords "calendar diary holidays away schedule due")
- Modify: `docs/SITEMAP.md`, `docs/sitemap.json` (via `npm run sitemap`), `package.json`, `CHANGELOG.md`
- Test: `tests/calendarRoutes.test.js`

**Interfaces:**
- Consumes: `parseView`, `parseDay`, `parseKinds`, `rangeFor` (Task 1); `entriesFor`, `peopleRows` (Tasks 2–4).
- Produces: `GET /calendar?view=&date=&show=` → 200 HTML; 403 for roles `none` and `hmrc`.

Page per the spec sketch: prev/next/today links (pure links, keep `view` and `show`), view switch, kind chips (only kinds with ≥1 readable source; toggling is a link), month grid with bars and "+n more" linking to the day view, week grid with people rows then a strip for sites/fleet/due, day list grouped by kind. Away bars grey, no link, `title` absent. Pending holidays hatched. Mobile: month renders as an agenda list below `md`.

- [ ] **Step 1: Failing tests** (`supertest`-free style used by other route tests — call the controller with fake `req`/`res`, or read sources as `tests/searchRoutes*` do):
  - `GET /calendar is mounted in app.js and guarded by ensureAuthenticated` (source check).
  - `role none and hmrc get 403`.
  - `bad query falls back` — `?date=2026-13-40&view=year&show=hack` renders month of today with all kinds (Review Focus 4).
  - `an Away entry renders without a link or reason` — rendered HTML for a fake Away entry has no `<a` inside the bar and the text `Away` only.
  - `page search finds "calendar"`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Implement routes, controller, views, nav link, page search entry.
- [ ] **Step 4:** `npm run sitemap` then `npm test` (full suite) → PASS.
- [ ] **Step 5:** Bump `package.json` to the next minor and add the CHANGELOG entry (`### Added` — company calendar at /calendar, permission-filtered, Away layer). Run `npm test` again.
- [ ] **Step 6:** Check by hand on the local featuretest stack (port 3100, `127.0.0.1`): as admin, as an employee, as a Contracts Manager, as a Site Manager — compare to the spec's role list. Screenshot month and week views.
- [ ] **Step 7:** Commit `6.221.0: company calendar` with all files, `git status` clean.
