# Open pay run against attendance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fifth step on the weekly attendance flow page that lists the people whose Staffology pay run (or, before the run is opened, their Staffology defaults) differs from attendance, with a button that pulls Staffology now.

**Architecture:** hcs-schemas gains one field so each person's default hours or days are copied. hcs-sync copies it and gains a key-guarded endpoint that runs its existing Staffology sync and waits. hcs-app gains a pure check service, a step on `/weekly-flow`, and a pull route.

**Tech Stack:** hcs-schemas: zero-dependency ESM, `node --test`. hcs-sync: Node, ESM, Express, Mongoose 9, Vitest. hcs-app: Node 24, ESM, Express, EJS, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-11-open-run-attendance-design.md` (hcs-app repo). Read it before starting.

## Global Constraints

- Three repos, in order: **hcs-schemas** (Task 1), **hcs-sync** (Tasks 2–3), **hcs-app** (Tasks 4–7). Each later repo starts only after the earlier one is published or deployed.
- Staffology is read-only. No new Staffology request is added: the pull runs the existing sync.
- Nothing is stored by the check. It is worked out on each page load.
- Versions: hcs-schemas `3.4.0` (MINOR), hcs-sync `0.24.0` (MINOR), hcs-app the next MINOR after master at Task 7. CHANGELOG entry in each.
- hcs-schemas: `npm version minor && git push --follow-tags` publishes; that push needs Jack's word. Then `npm update @cappytech/hcs-schemas` and commit the lockfile in each consumer.
- hcs-sync: fresh worktree from `origin/main`; no force-push; squash-merge with the subject set to the real version; no tags.
- hcs-app: branch from `origin/master` in the `hcs-app-payrollchecks` worktree; rebase-merge only; no tags; check the branch before every commit.
- No Co-Authored-By trailer in any repo. No real names, hours, rates or counts in code, tests, commits, CHANGELOG or PR. Fixtures are made up.
- hcs-app views only in `mongoose/views/tailwindcss/`, no inline script, style or handlers, CSRF hidden field in every POST form, read `docs/UI-GUIDELINES.md` first, `npm run sitemap` after the new route.
- Pushing, PRs, merges and any press of the new button on the live site each wait for Jack's word.

## Review Focus

1. A person with holiday, sickness or other leave in the period: no figure is suggested, the row says check by hand and lists the days. (Task 4.)
2. A period that straddles two hcs-app weeks: attendance is read for the period's own dates, not the page's week. (Tasks 4 and 5.)
3. A person in Staffology on another schedule (monthly), or not linked to an hcs-app employee: never a "change hours" row. (Task 4.)
4. hcs-sync older than 0.24.0, busy, unreachable or slow: the button gives a plain reason and the page still loads. (Task 6.)
5. A default or run figure that is missing or zero: "check by hand", never "change 0 to 40". (Task 4.)

---

## File Structure

| Repo | File | Responsibility |
|---|---|---|
| hcs-schemas | Modify `lib/payrollEmployee.js`, `test/index.test.js` | `PayAmountMultiplier` on the employee. |
| hcs-sync | Modify `src/staffology/normalise.js` | Copy the employee's default multiplier. |
| hcs-sync | Create `src/server/routes/staffologyPull.js`; modify `app.js`, `middleware/auth.js`, `middleware/csrf.js` | `POST /api/staffology/pull`. |
| hcs-app | Create `mongoose/services/openRunCheckService.js` | The pure check and its loader. |
| hcs-app | Modify `mongoose/services/hcsSyncService.js` | `pullStaffology`. |
| hcs-app | Modify `mongoose/controllers/weeklyFlowController.js`, `mongoose/routes/attendanceRoutes.js` | Pass the check to the page; the pull route. |
| hcs-app | Create `mongoose/views/tailwindcss/attendance/_staffologyChanges.ejs`; modify `week-flow.ejs` | Step 5. |

---

## Part 1: hcs-schemas

### Task 1: `PayAmountMultiplier` on the payroll employee

**Files:** Modify `lib/payrollEmployee.js`, `test/index.test.js`, `CHANGELOG.md`, `package.json`.

**Interfaces:** Produces `payrollEmployee.fields.PayAmountMultiplier: Number`.

- [ ] **Step 1:** Update the local checkout to `origin/main` (it is behind) on a branch `feat/employee-pay-multiplier`.
- [ ] **Step 2: Failing test** in `test/index.test.js`: `payrollEmployee.fields.PayAmountMultiplier === Number`.
- [ ] **Step 3:** `npm test` — expect FAIL.
- [ ] **Step 4:** Add the field after `PayAmount`, with the comment `// default hours or days put in a new pay run`.
- [ ] **Step 5:** `npm test` — expect PASS. CHANGELOG `### Added` for 3.4.0.
- [ ] **Step 6:** Commit `feat: default pay multiplier on the payroll employee`. Stop: the version bump, tag and publish wait for Jack's word, and follow the repo's usual PR flow.

---

## Part 2: hcs-sync (after schemas 3.4.0 is published)

### Task 2: Copy the default multiplier

**Files:** Modify `src/staffology/normalise.js`, `package.json`, `package-lock.json`; test in the file that covers `normaliseEmployee` (find it with `grep -l normaliseEmployee tests/`).

**Interfaces:** Produces `normaliseEmployee(...).PayAmountMultiplier: number|null` from `emp.payOptions.payAmountMultiplier`.

- [ ] **Step 1:** `npm update @cappytech/hcs-schemas`; confirm 3.4.0 in the lockfile.
- [ ] **Step 2: Failing tests:** an employee with `payOptions: { basis: 'Hourly', payAmountMultiplier: 40 }` normalises to `PayAmountMultiplier: 40`; with no `payAmountMultiplier` it is `null` (as `num()` gives for the other pay options).
- [ ] **Step 3:** Run that test file — expect FAIL.
- [ ] **Step 4:** Add the line next to `PayAmount`.
- [ ] **Step 5:** `npm test` — expect all passing (the employee model takes its fields from the schema package; if a model test lists fields, add this one).
- [ ] **Step 6:** Commit `feat(staffology): copy each employee's default pay multiplier`.

### Task 3: `POST /api/staffology/pull`

**Files:** Create `src/server/routes/staffologyPull.js`; modify `src/server/app.js`, `src/server/middleware/auth.js`, `src/server/middleware/csrf.js`, `CHANGELOG.md`, `package.json`, `package-lock.json`; tests in `tests/server.test.js` beside `POST /api/bank/pull`.

**Interfaces:**
- Consumes: `triggerStaffologySync({ requestedBy })` from `src/staffology/controller.js`, which returns `{ started, reason, promise }`; `promise` resolves to the sync result `{ employees, payRuns, entries, errors: [{ message }] }` or `null`. `requireSyncApiKey`. `pushLog`.
- Produces: `makeStaffologyPullHandler({ trigger = triggerStaffologySync, log = pushLog })` and the route.
  - not started, `reason: 'already-running'` → 409 `{ ok: false, busy: true, message: 'A Staffology sync is already running' }`
  - `reason: 'not-configured'` → 409 `{ ok: false, notConfigured: true, message: 'Staffology is not configured' }`
  - `reason: 'settings-unavailable'` → 503 `{ ok: false, message: 'The Staffology settings could not be read' }`
  - started, result `null` → 500 `{ ok: false, message: 'Staffology sync failed' }`
  - started, result → 200 `{ ok: result.errors.length === 0, pulledAt, employees: result.employees, payRuns: result.payRuns, entries: result.entries, errors: result.errors.map((e) => e.message) }` (counts only, never names)
  - rate limit 4 a minute, JSON message; key checked before the limiter; exempt from the SSO cookie and CSRF at the two places `/api/bank/pull` is.

- [ ] **Step 1: Failing tests** (mock `../src/staffology/controller.js` as the file mocks other modules): no key → 401 and `triggerStaffologySync` not called; key, no cookie or CSRF → 200 with the counts; and, on the handler with a stub `trigger`, one test per bullet above, including that the handler awaits the promise before answering.
- [ ] **Step 2:** `npx vitest run tests/server.test.js` — expect the new tests to FAIL.
- [ ] **Step 3:** Implement, mount, add both exemptions.
- [ ] **Step 4:** Version `0.24.0`; CHANGELOG `### Added`: the employee's default multiplier and the endpoint (what it does, that it runs the existing sync and waits, when it is refused).
- [ ] **Step 5:** `npm test` and `npm audit --omit=dev --audit-level=high` — expect all passing and 0 vulnerabilities.
- [ ] **Step 6:** Commit `feat(staffology): POST /api/staffology/pull for hcs-app (0.24.0)`. Stop for Jack's word before pushing.

---

## Part 3: hcs-app (after hcs-sync 0.24.0 is live)

### Task 4: The check (pure)

**Files:** Create `mongoose/services/openRunCheckService.js`, `tests/openRunCheck.test.js`.

**Interfaces:**
- Consumes from `payrollProviderService.js`: `employeesByPayrollCode(employees)`, `payrollName(pe)`. Day keys are London `yyyy-MM-dd`.
- Produces:
  - `HOURS_TOLERANCE = 0.25`, `RATE_TOLERANCE = 0.01`, `COUNTED_STATUSES = ['planned', 'pending', 'site-approved', 'approved']`, `UNSORTED_STATUSES = ['planned', 'pending']`, `WORK_TYPES = ['work', 'training']`, `LEAVE_TYPES = ['holiday', 'sick', 'leave']`.
  - `pickPeriod({ entries, weekDays, schedule = 'Weekly' })` → `{ from, to, state: 'open' | 'preview', key } | null`. `entries` are pay run entries on `schedule`. An open run (any entry `IsClosed !== true`) whose `StartDate`–`EndDate` overlaps `weekDays[0]`–`weekDays[6]` wins (the latest by start when two do). Otherwise the day after the latest run's `EndDate`, seven days long, when that overlaps the week and no run already covers it → `preview`. Otherwise `null`.
  - `checkPeriod({ period, entries, payrollEmployees, employees, attendance, schedule = 'Weekly' })` → `{ period, rows, counts: { change, check, total }, lastSyncedAt }`.
    - Subjects: `open` → the period's entries; `preview` → payroll employees with `Status === 'Current'` and `PayPeriod === schedule`. Plus any hcs-app employee with counted attendance in the period who is not already a subject and is not on another schedule in Staffology.
    - Per subject: `basis` from `PayBasis` (`Hourly` → hours, `Daily` → days, anything else → none); `theirs` = `PayAmountMultiplier`; `rateTheirs` = `BaseHourlyRate` or `BaseDailyRate` by basis; `ours` = sum of `hoursWorked` (hours) or count of days (days) over work and training records with a counted status in the period; `rateOurs` = the employee's `hourlyRate` or `dailyRate` by basis.
    - Row kinds, first that applies: `unlinked` (no hcs-app employee for the payroll code) → check; `leave` (any leave-type record in the period that is not rejected; `leaveDays: [{ day, type }]`) → check; `no-basis` (basis none, or `theirs` missing or ≤ 0) → check; `not-in-run` (attendance, no entry or no current weekly Staffology employee) → change; `no-attendance` (`ours` is 0) → change; `change-hours` / `change-days` (`|theirs − ours|` above tolerance; days compare exactly) → change with `from: theirs, to: ours`.
    - `rateDiffers: { from: rateTheirs, to: rateOurs }` is added to a row, or makes a `rate` row of its own (kind `rate`, change), when both rates are positive and differ by more than `RATE_TOLERANCE`.
    - `unsorted: number` on a row: how many of its counted days are planned or pending.
    - A subject with none of the above produces no row.
    - Row shape: `{ kind, action: 'change' | 'check', name, payrollCode, employeeUuid, basis, from, to, rateDiffers, leaveDays, unsorted }`. Sorted: change rows before check rows, then by name.
    - `lastSyncedAt`: the latest `SyncedAt` over the entries (open) or payroll employees (preview), or `null`.

- [ ] **Step 1: Failing tests**, made-up people, period `2026-12-03`–`2026-12-09`:
  - `pickPeriod`: open run overlapping the week → `open` with its dates; only closed runs, latest ending `2026-12-02`, week `2026-12-05`–`2026-12-11` → `preview` `2026-12-03`–`2026-12-09`; latest run ending three weeks before → `null`; entries on another schedule are ignored.
  - hourly person, run 40, attendance 32 hours across four days → one `change-hours` row `from: 40, to: 32`; attendance 40 → no row; 39.9 → no row (tolerance).
  - daily person, run 5, four days → `change-days` `from: 5, to: 4`.
  - attendance outside the period's dates but inside the page's week is not counted (Review Focus 2).
  - a rejected day is not counted; a planned day is counted and the row has `unsorted: 1`.
  - a holiday day in the period → kind `leave`, action `check`, `leaveDays` lists it, no `from`/`to` (Review Focus 1); a rejected holiday record does not trigger it.
  - in the run, no attendance → `no-attendance`; attendance, no entry → `not-in-run`; the same person on a Monthly schedule in Staffology → no row (Review Focus 3).
  - payroll code with no hcs-app employee → `unlinked`, action `check`.
  - `PayAmountMultiplier` null or 0, or `PayBasis` `Monthly` → `no-basis`, never `change-hours` (Review Focus 5).
  - run rate and employee rate differ by more than a penny → `rateDiffers` on the row; equal hours with a different rate → a `rate` row.
  - `preview` state uses payroll employees: a `Former` one is not a subject; a current weekly one with default 40 and 32 hours → `change-hours`.
  - sorting and `counts`.
- [ ] **Step 2:** `node --test tests/openRunCheck.test.js` — expect FAIL (module missing).
- [ ] **Step 3:** Implement both functions.
- [ ] **Step 4:** Run — expect PASS.
- [ ] **Step 5:** Commit `feat(payroll): work out what to change in the Staffology run from attendance`.

### Task 5: The loader

**Files:** Modify `mongoose/services/openRunCheckService.js`, `tests/openRunCheck.test.js`.

**Interfaces:**
- Consumes: `pickPeriod`, `checkPeriod`; `isStaffologyMode()`; `payFrequency()` from `payrollProviderService.js`; `mdb.STAFFOLOGY.payrollpayrunentry` / `payrollemployee`, `mdb.INTERNAL.employee` / `attendance`; `dayStart`, `dayEnd` from `weeklyFlowService.js`.
- Produces: `loadForWeek({ weekDays, db = mdb, staffologyOn = isStaffologyMode })` → the `checkPeriod` result, `{ period: null, rows: [], counts, lastSyncedAt: null }` when no period applies, or `null` when not in Staffology mode or the STAFFOLOGY models are missing. Reads: entries on the schedule with `EndDate` within 21 days either side of the week; all payroll employees (`PayrollCode PayBasis PayPeriod Status BaseHourlyRate BaseDailyRate PayAmountMultiplier FirstName LastName SyncedAt`); employees (`name uuid status hourlyRate dailyRate payroll.payrollId`); attendance with `employeeId` set between `dayStart(period.from)` and `dayEnd(period.to)` (`employeeId date type status hoursWorked`). Never throws to the page: a failed read is logged and returns `null`.

- [ ] **Step 1: Failing tests** with a fake `db` (arrays behind `find().select().lean()`, as `tests/payrollBankCheck.test.js` does): not in Staffology mode → `null` and nothing read; the attendance query's date range is the period's, not the week's (Review Focus 2); a throwing model → `null`; a happy path returns rows.
- [ ] **Step 2:** Run — expect FAIL.
- [ ] **Step 3:** Implement; add both to the default export.
- [ ] **Step 4:** Run — expect PASS.
- [ ] **Step 5:** Commit `feat(payroll): load the Staffology changes for a week`.

### Task 6: `hcsSyncService.pullStaffology`

**Files:** Modify `mongoose/services/hcsSyncService.js`; create `tests/hcsSyncStaffologyPull.test.js`.

**Interfaces:**
- Produces: `pullStaffology({ http = axios } = {})` → `{ ok: true, pulledAt, employees, payRuns, entries, problems: number } | { ok: false, reason, message }`, never throws, timeout `PULL_LIVE_TIMEOUT_MS` (45 s). Shares its failure mapping with `pullBankLines` through one private helper, so the two cannot drift. Messages: not set up; `hcs-sync is already syncing Staffology. Try again in a minute.` (409 busy); `Staffology is not set up in hcs-sync.` (409 `notConfigured`); `hcs-sync is still syncing Staffology. Reload this page in a minute.` (timeout); `This hcs-sync does not have the Staffology pull yet. It needs updating.` (404, or 401 with no message); key refused; not reached; invalid address; otherwise hcs-sync's message, capped at 200 characters. A 200 with `ok: false` is a success with `problems` = the number of errors.
  - `staffologyPullMessage(result)` → `Pulled from Staffology.` plus ` 2 steps had problems; some figures may be old.` when `problems` > 0.

- [ ] **Step 1: Failing tests:** URL, key header and timeout; one test per message above (Review Focus 4); `problems` counted; `staffologyPullMessage` both ways; the existing `tests/hcsSyncBankPull.test.js` still passes unchanged after the helper is shared.
- [ ] **Step 2:** Run both files — expect the new one to FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run both — expect PASS.
- [ ] **Step 5:** Commit `feat(payroll): ask hcs-sync to pull Staffology now`.

### Task 7: Step 5 on the weekly flow, the pull route, release

**Files:** Modify `mongoose/controllers/weeklyFlowController.js`, `mongoose/routes/attendanceRoutes.js`, `mongoose/views/tailwindcss/attendance/week-flow.ejs`, `mongoose/models/mongoose/INTERNAL/securityEvent.js`, `docs/SITEMAP.md`, `docs/sitemap.json`, `CHANGELOG.md`, `package.json`, `package-lock.json`; create `mongoose/views/tailwindcss/attendance/_staffologyChanges.ejs`, `tests/weeklyFlowStaffology.test.js`.

**Interfaces:**
- Consumes: `openRunCheck.loadForWeek({ weekDays: week.days })`; `hcsSync.pullStaffology()`, `staffologyPullMessage`; `linkService.linkTo` for the employee link; `auditLog.record`.
- Produces:
  - `getWeekFlow` passes `staffologyChanges` (the loader's result, or `null`) and `canPullStaffology` (the user passes the POST route's guard).
  - `router.post('/weekly-flow/:year/:week/staffology-pull', <guard>, staffologyPullLimiter, flow.postStaffologyPull)`; guard `ensureGroup([{ group: 'payroll', level: 'edit' }], null, 'admin', 'accountant')` in the form the file already uses for a single group; limiter 5 in 5 minutes by client IP.
  - `postStaffologyPull`: calls `pullStaffology`, flashes `staffologyPullMessage` or the failure message, records audit event `staffology_pulled_live` on success (add it to the `securityEvent` enum), redirects to `back(req, 'step-5')`.
  - `_staffologyChanges.ejs` (locals `staffologyChanges`, `canPullStaffology`, `week`): section `id="step-5"`, heading `5. Changes to make in Staffology`; a line saying which state and dates (`Against the open run, 3 Dec to 9 Dec` / `Before the run is opened, against Staffology's defaults, 3 Dec to 9 Dec`) and `Staffology last synced <time>`; the pull form (CSRF, secondary button `Pull from Staffology`) when `canPullStaffology`; a table with columns Person, What to change, In Staffology, From attendance; `Nothing to change. The run agrees with attendance.` when there are no rows; `No Staffology pay period covers this week yet.` when `period` is null. Row wording:
    - change-hours: `Change hours` · `40` · `32`
    - change-days: `Change days` · `5` · `4`
    - no-attendance: `No attendance recorded. Take out, or check.`
    - not-in-run: `Has attendance but is not in the run.` (preview: `…but is not a current weekly employee in Staffology.`)
    - leave: `Check by hand: has leave this period` and the days with their kinds
    - no-basis: `Check by hand: no hours or days set in Staffology`
    - unlinked: `Check by hand: not linked to an hcs-app employee`
    - rate: `Rate differs` · theirs · ours, formatted as money
    - an `unsorted` note: `2 days not sorted yet`
  - `week-flow.ejs` includes the partial after step 4 only when `staffologyChanges` is not null, and the step strip gains a fifth tile (`Staffology`, summary `3 to change` / `Nothing to change`) under the same condition.

- [ ] **Step 1: Failing tests** in `tests/weeklyFlowStaffology.test.js`: render `week-flow` (reuse the locals builder of `tests/weeklyFlow.test.js` if it renders the view; otherwise render the partial alone) with `staffologyChanges` null → no `step-5`; with rows of every kind → each wording above appears, the form posts to `/weekly-flow/<year>/<week>/staffology-pull` and carries the CSRF field, and there is no inline script or style; with no rows → `Nothing to change`; `canPullStaffology: false` → no form. The route file declares the POST with a guard and the limiter. `postStaffologyPull` with stubs: success flashes and audits, failure flashes the reason and does not audit, both redirect to `#step-5`.
- [ ] **Step 2:** Run — expect FAIL.
- [ ] **Step 3:** Implement. Read `docs/UI-GUIDELINES.md` first.
- [ ] **Step 4:** Run — expect PASS. `npm run sitemap`.
- [ ] **Step 5:** Bump to the next MINOR; CHANGELOG `### Added`: the step, what each row means, the preview before the run is opened, the pull button and its messages, that it needs hcs-sync 0.24.0 and schemas 3.4.0 (`npm update @cappytech/hcs-schemas`, commit the lockfile).
- [ ] **Step 6:** `npm test` — expect all passing.
- [ ] **Step 7:** Commit `chore: <version> changes to make in Staffology on the weekly flow`, including the spec and this plan. Stop for Jack's word before pushing.
