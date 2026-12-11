# Payroll bank check (piece 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** For every closed Staffology pay run, say whether its wage line is in the KashFlow bank, and warn on the pay runs page, payroll dashboard, bank page and home when it is missing or at a different amount.

**Architecture:** One new service, `mongoose/services/payrollBankCheckService.js`, with pure settle functions and one `loadCheck` reader. Four existing pages ask it for results; nothing is stored and no route is added.

**Tech Stack:** Node 24, ESM, Express, EJS (Tailwind views), Mongoose 9, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-11-payroll-checks-design.md` (section "Piece 1"). Read it before starting.

## Global Constraints

- Work in the worktree `hcs-app-payrollchecks`, branch `feat/payroll-bank-check`. Check the branch before every commit.
- Read-only: no writes to STAFFOLOGY, REST, Staffology or KashFlow. Nothing stored.
- Every bank read spreads `LIVE_BANK_LINE` and identifies a line by `AccountId` and `Id` together (`bankLineKey`), both from `mongoose/services/bankLinkService.js`.
- Everything is Staffology mode only (`isStaffologyMode()` from `services/staffologyModeService.js`).
- No real names, initials, amounts or counts in code, tests, commits, CHANGELOG or PR. Fixtures are made up.
- Views only in `mongoose/views/tailwindcss/`. Read `docs/UI-GUIDELINES.md` before touching EJS. No inline script, style or event handlers.
- No new routes, no new permissions, so no sitemap regeneration. If `npm test` says the sitemap is stale, run `npm run sitemap` and commit it.
- Version 6.206.0 in `package.json` (and `package-lock.json`) with a CHANGELOG entry dated 2026-12-11, in the last task.
- Commits: no Co-Authored-By trailer. No tags. Rebase-merge only; do not merge master in.
- Money is compared in whole pence (`Math.round(n * 100)`), never as floats.
- Days are London day keys (`yyyy-MM-dd`, `formatInTimeZone(..., 'Europe/London', ...)`), compared as strings or as whole-day differences.

## Review Focus

1. A run with entries but no `PaymentDate`: checked against `EndDate` + 2 days and marked `payDateKnown: false`, not thrown on. (Task 1 test.)
2. Bank lines whose `Type` and `Comment` are both missing or null: never wage-like, never a crash. (Task 1 test.)
3. A run of a tax year that reaches across 6 April, or a 90-day range reaching into the previous tax year: still settled together with its neighbours, so a line is not counted twice. (Task 3 test.)
4. A person who may open payroll but not `/bank`: sees the result text with no link to the bank line. (Task 4 test.)
5. STAFFOLOGY or REST not connected, or the check throwing: every page renders as it does today, without the column or panel. (Tasks 4 and 5 tests.)

---

## File Structure

| File | Responsibility |
|---|---|
| Create `mongoose/services/payrollBankCheckService.js` | Pure: group entries into runs, settle runs against lines, pick warnings. Read: `loadCheck`. |
| Create `tests/payrollBankCheck.test.js` | Pure function tests and `loadCheck` with fake models. |
| Modify `mongoose/controllers/staffologyPayrollController.js` | Pass check results to the runs and dashboard views. |
| Modify `mongoose/views/tailwindcss/payroll/staffologyRuns.ejs` | "Bank line" column. |
| Modify `mongoose/views/tailwindcss/payroll/staffologyDashboard.ejs` | Warning line at the top. |
| Create `mongoose/views/tailwindcss/payroll/_bankLineCell.ejs` | The cell for one result (used by the runs table). |
| Modify `mongoose/controllers/bankController.js` (`getOverview`) | Pass `payrollLines` when allowed. |
| Modify `mongoose/views/tailwindcss/bank/index.ejs` | "Payroll lines" panel. |
| Modify `mongoose/services/whatNeedsMeService.js` | New `wagesNotInBank` source. |
| Modify `tests/bankViews.test.js`, `tests/whatNeedsMe.test.js`; create `tests/payrollViews.test.js` | View and source tests. |
| Modify `package.json`, `package-lock.json`, `CHANGELOG.md` | 6.206.0. |

---

### Task 1: Runs and expected lines (pure)

**Files:**
- Create: `mongoose/services/payrollBankCheckService.js`
- Test: `tests/payrollBankCheck.test.js`

**Interfaces:**
- Produces:
  - Constants (exported): `WARN_AFTER_DAYS = 3`, `WARN_RANGE_DAYS = 90`, `CANDIDATE_BEFORE_DAYS = 3`, `CANDIDATE_AFTER_DAYS = 7`, `NEAR_DAYS = 3`, `TOPUP_DAYS = 30`, `NO_PAYDATE_OFFSET_DAYS = 2`.
  - `pence(n): number` — `Math.round(Number(n || 0) * 100)`.
  - `takeHomePence(entry): number` — `pence(Totals.TakeHomePay)` when `Totals.TakeHomePay` is a finite number (including 0), else `pence(Totals.NetPay) − pence(Totals.EmployeePension)`.
  - `isWageLike(line): boolean` — `Type` or `Comment` contains "wage", any case.
  - `groupRuns(entries): Run[]`, oldest pay day first. `Run = { key, TaxYear, PayPeriod, Period, Ordinal, StartDate, EndDate, PaymentDate, closed, payDay, payDateKnown, expectedPence, people: [{ name, payrollCode, takeHomePence }] }`. `key` is `periodKey` from `payrollProviderService.js` (`Ordinal` null counts as 1). `closed` is true only when every entry has `IsClosed === true`. `payDay` is the London day key of the latest `PaymentDate`; with none, latest `EndDate` + 2 days and `payDateKnown: false`. `name` is `entry.EmployeeName || ''`.

- [ ] **Step 1: Write the failing tests** in `tests/payrollBankCheck.test.js`

Shared fixture helpers at the top of the file (used by every later task):

```js
const entry = (o = {}) => ({
  TaxYear: 2026, PayPeriod: 'Weekly', Period: 30, Ordinal: 1, IsClosed: true,
  StartDate: new Date('2026-10-22T00:00:00Z'), EndDate: new Date('2026-10-28T00:00:00Z'),
  PaymentDate: new Date('2026-10-30T00:00:00Z'),
  PayrollCode: 'P1', EmployeeName: 'Alex Example',
  Totals: { NetPay: 500, EmployeePension: 20, TakeHomePay: 480 }, ...o,
});
const line = (o = {}) => ({
  AccountId: 1, Id: 100, Date: new Date('2026-10-30T00:00:00Z'),
  EntityName: 'banktransaction', Type: 'AE BE wages', Comment: '', PaidOut: 480, PaidIn: 0, ...o,
});
```

Tests:
- `takeHomePence` returns 48000 for the default entry; returns 48000 when `TakeHomePay` is undefined (500 − 20); returns 0 when `TakeHomePay` is 0.
- `isWageLike` true for `Type: 'AB wages'`, `Comment: 'Wages Control Net Pay'` with `Type: ''`; false for `Type: 'Loan'`; false when `Type` and `Comment` are null.
- `groupRuns` of two entries in one period (P1 480, P2 300.10) gives one run: `expectedPence` 78010, `people.length` 2, `payDay` `'2026-10-30'`, `payDateKnown` true, `closed` true, `key` `'2026-Weekly-30-1'`.
- one entry `IsClosed: false` in the run makes `closed` false.
- entries with `PaymentDate: null` give `payDay` `'2026-10-30'` (EndDate 28th + 2) and `payDateKnown` false.
- runs come back oldest pay day first.

- [ ] **Step 2: Run** `node --test tests/payrollBankCheck.test.js` — expect FAIL (module not found).
- [ ] **Step 3: Implement** the constants and the four functions. File header comment in the style of `payrollProviderService.js`: what it checks, that it is read-only and stores nothing, the pure/load split.
- [ ] **Step 4: Run** the same command — expect PASS.
- [ ] **Step 5: Commit** `feat(payroll): pay runs and expected wage lines for the bank check`

---

### Task 2: Settling runs against bank lines (pure)

**Files:**
- Modify: `mongoose/services/payrollBankCheckService.js`
- Test: `tests/payrollBankCheck.test.js`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `checkRuns({ entries, lines, today }): Result[]` — one per **closed** run with `expectedPence > 0`, newest pay day first. `today` is a `Date`.
  - `Result = { ...Run, result, lines, differencePence, shortBy, daysSincePay, warns }` where
    - `result`: `'found' | 'found-split' | 'different' | 'missing' | 'not-due'`
    - `lines`: `[{ accountId, id, day, paidOutPence, text }]` the lines the run took (empty for `missing` and `not-due`); `text` is `Type || Comment || ''`
    - `differencePence`: expected − paid, only for `different`, else `null`
    - `shortBy`: the one person's `name` whose `takeHomePence === differencePence`, when exactly one fits and the difference is positive; else `null`
    - `daysSincePay`: whole days from `payDay` to today's London day
    - `warns`: `result` is `missing` or `different` and `daysSincePay > WARN_AFTER_DAYS`
  - `pickWarnings(results): Result[]` — those with `warns` and `daysSincePay <= WARN_RANGE_DAYS`, oldest first.

**Algorithm** (the signature and tests do not fix it; this does):

Usable lines: `EntityName === 'banktransaction'`, `PaidOut > 0`, no `deletedAt`, a non-null `bankLineKey`. A `taken` set of `bankLineKey`s is shared by all passes.

0. Runs with `payDay >= today's day` are `not-due` and take no part.
1. **Exact.** Build every (run, line) pair where the line's pence equals the run's `expectedPence` and the line's day is from `payDay − 3` to `payDay + 7`. Sort pairs by absolute day distance, then run `payDay` ascending, then line day, then `bankLineKey`. Walk the list: if neither the run nor the line is used, the run is `found` and takes the line.
2. **Parts.** For each unsettled run, oldest first: `near` = untaken wage-like lines within `NEAR_DAYS` either side of `payDay` (if more than 8, keep the 8 closest by day); `topUps` = untaken usable lines dated from `payDay` to `payDay + TOPUP_DAYS`, not in `near`, whose pence equals some person's `takeHomePence`. Try every non-empty subset of `near`, alone and then with each single top-up; smallest subset first. The first whose pence sum equals `expectedPence` and holds two or more lines in total settles the run as `found-split` and takes those lines. At least one wage-like line is always required (my call: a lone top-up never settles a run).
3. **Different.** For each unsettled run, oldest first: the closest untaken wage-like line within `NEAR_DAYS` either side. If there is one the run is `different` and takes it.
4. The rest are `missing`.

- [ ] **Step 1: Write the failing tests** (`T = new Date('2026-12-11T12:00:00Z')` unless stated; week N = default entry moved by 7-day steps with `Period` changed)

- exact line on the pay day → `found`, `lines[0]` is `{ accountId: 1, id: 100, day: '2026-10-30', paidOutPence: 48000, text: 'AE BE wages' }`
- exact line 1 day before, and 5 days after → `found`; 8 days after → not `found`
- an exact line with a non-wage text still counts as `found`
- two weeks with equal totals and one line each on its own Friday → both `found`, different line ids
- two weeks with equal totals and only the second week's line → first `missing`, second `found`
- a week with no line followed by a week with a wage line of a different amount on its own Friday → first `missing`, second `different`
- two wage-like lines on the pay day adding to the total → `found-split`, two lines
- weekly line for everyone but P2, plus a plain non-wage line for P2's exact pay 17 days later → `found-split`; the same top-up 31 days later → `different`
- a lone non-wage line equal to one person's pay, no wage-like line → `missing`
- wage line 100.00 short, nobody paid 100.00 → `different`, `differencePence` 10000, `shortBy` null
- short by exactly P2's pay, no top-up → `different`, `shortBy` `'Blake Example'`
- short by an amount two people are both paid → `shortBy` null
- wage line over the total → `differencePence` negative, `shortBy` null
- no lines at all → `missing`
- `missing` with today 2 days after pay day → `warns` false; 4 days after → `warns` true
- pay day equal to today, and in the future → `not-due`, `warns` false
- a line with `deletedAt` set, a line with `PaidOut: 0, PaidIn: 480`, and a line with `EntityName: 'purchase'` never count
- a line with `Type: null, Comment: null` at a different amount → run is `missing`, no throw (Review Focus 2)
- a run with no `PaymentDate` → settled against `EndDate + 2`, `payDateKnown` false (Review Focus 1)
- an open run and a run whose expected is 0 give no result
- `pickWarnings`: keeps a `missing` run 10 days old, drops one 91 days old, drops `found`

- [ ] **Step 2: Run** `node --test tests/payrollBankCheck.test.js` — expect the new tests to FAIL.
- [ ] **Step 3: Implement** `checkRuns` and `pickWarnings` as above.
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat(payroll): settle closed pay runs against bank wage lines`

---

### Task 3: Loading (`loadCheck`)

**Files:**
- Modify: `mongoose/services/payrollBankCheckService.js`
- Test: `tests/payrollBankCheck.test.js`

**Interfaces:**
- Consumes: Tasks 1–2; `mdb.STAFFOLOGY?.payrollpayrunentry`, `mdb.REST?.bankTransaction`; `LIVE_BANK_LINE`.
- Produces:
  - `loadCheck({ taxYear, now = new Date(), db = mdb }): Promise<{ results, byKey, warnings } | null>`
    - `null` when either model is missing.
    - Entries read: `{ $or: [{ TaxYear: Number(taxYear) }, { PaymentDate: { $gte: now − (WARN_RANGE_DAYS + 1) days } }] }`, selecting `TaxYear PayPeriod Period Ordinal StartDate EndDate PaymentDate IsClosed PayrollCode EmployeeName Totals`, lean.
    - No entries → `{ results: [], byKey: {}, warnings: [] }` without reading bank lines.
    - Bank lines read: `{ ...LIVE_BANK_LINE, EntityName: 'banktransaction', PaidOut: { $gt: 0 }, Date: { $gte: earliest pay day − 4 days, $lte: latest pay day + 31 days } }`, selecting `AccountId Id Date Type Comment PaidOut EntityName`, lean.
    - `results` = `checkRuns(...)`; `byKey` = plain object `key → Result`; `warnings` = `pickWarnings(results)`.
  - Default export with every function and constant.

- [ ] **Step 1: Write the failing tests** with a fake `db` (`find` records its filter and returns fixed rows through a `select().lean()` chain):
  - no `STAFFOLOGY` → `null`; no `REST.bankTransaction` → `null`
  - the bank filter carries `deletedAt: null`, `EntityName: 'banktransaction'` and `PaidOut: { $gt: 0 }`
  - the entry filter is an `$or` of the tax year and a `PaymentDate` floor (Review Focus 3): with `taxYear: 2027`, `now` 2027-04-20, a 2026 run paid 2 April 2027 and a 2027 run paid 9 April 2027 with equal totals and one line each are both `found` with different lines
  - `byKey['2026-Weekly-30-1'].result === 'found'` for the default fixtures
  - no entries → empty result and the bank model is never asked
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement** `loadCheck` and the default export.
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat(payroll): load the bank check for a tax year`

---

### Task 4: Pay runs column and dashboard line

**Files:**
- Modify: `mongoose/controllers/staffologyPayrollController.js` (`renderDashboard`, `renderRuns`)
- Modify: `mongoose/views/tailwindcss/payroll/staffologyRuns.ejs`, `staffologyDashboard.ejs`
- Create: `mongoose/views/tailwindcss/payroll/_bankLineCell.ejs`
- Test: create `tests/payrollViews.test.js`

**Interfaces:**
- Consumes: `loadCheck` (Task 3); `canUserOpenPath` from `mongoose/services/overviewAccess.js`.
- Produces (view locals):
  - runs view: `bankByKey` (object or `null`), `canOpenBank` (boolean)
  - dashboard view: `bankWarnings` (array, `[]` when none or unavailable)
  - a controller helper `bankCheckFor(taxYear)` that returns `loadCheck({ taxYear })` and, on any throw, logs a warning and returns `null`

- [ ] **Step 1: Write the failing view tests** in `tests/payrollViews.test.js`, rendering with `ejs.renderFile` the way `tests/bankViews.test.js` does, with the controller's real `fmtMoney`, `fmtDate`, `taxYearLabel` and `provider.periodKey` as locals:
  - runs view, `bankByKey: null`: no "Bank line" heading; page renders (Review Focus 5)
  - runs view with one run of each result and `canOpenBank: true`:
    - `found` → contains `Found, ` and `href="/bank/lines/1/100"`
    - `found-split` → `Found in parts` and one link per line
    - `different` with `shortBy` → `short` and the person's name followed by `'s pay`; without `shortBy` → `short` and no name; with negative difference → `over`
    - `missing`, `warns: true` → `Not in KashFlow` inside an amber warning badge; `warns: false` → `Not entered yet`
    - `payDateKnown: false` → `payment date not known`
    - open run (no entry in `bankByKey`) and `not-due` → `—`
  - same data with `canOpenBank: false`: the text is there, no `/bank/lines/` anywhere (Review Focus 4)
  - dashboard view, `bankWarnings` of 2 → `2 pay runs` and `href="/payroll/runs"`; of 1 → `1 pay run ` (singular); `[]` → no such line
  - none of the rendered output contains `<script`, `style=` or ` on[a-z]+=`
- [ ] **Step 2: Run** `node --test tests/payrollViews.test.js` — expect FAIL.
- [ ] **Step 3: Implement.**
  - Controller: `renderRuns` adds `bankByKey: (await bankCheckFor(taxYear))?.byKey || null` (skip the call when there are no years) and `canOpenBank: canUserOpenPath(req.user, '/bank')`. `renderDashboard` loads the check for the **current** tax year (`taxService.getCurrentTaxYear()`), in the same `Promise.all`, and passes `bankWarnings`.
  - `_bankLineCell.ejs` takes `check`, `canOpenBank`, `fmtMoney`. Wording, exactly:
    - found: `Found, <d MMM>` (date of the line, linked when `canOpenBank`)
    - found-split: `Found in parts: <d MMM>, <d MMM>` (each linked)
    - different: `£x short` or `£x over` (absolute difference), then ` (<name>'s pay)` when `shortBy`; linked to the line
    - missing: `Not in KashFlow` (amber badge, same classes as the "Open" badge in this view) when `warns`, else grey `Not entered yet`
    - `payDateKnown` false: a second small grey line `payment date not known`
    - anything else: `—`
  - Runs table: a `Bank line` header and cell after `State`, both only when `bankByKey`. Update the locals comment at the top of both views. Change the intro sentence to end "…and see whether each closed run's wage line is in KashFlow." only when `bankByKey`.
  - Dashboard: an amber box (the classes of the existing `summary.unlinked` box) above it: `<n> pay run(s) have/has no matching wage line in KashFlow.` with a `See pay runs` link to `/payroll/runs`.
- [ ] **Step 4: Run** `node --test tests/payrollViews.test.js tests/payrollProvider.test.js` — expect PASS.
- [ ] **Step 5: Commit** `feat(payroll): bank line column on pay runs and warning on the dashboard`

---

### Task 5: Bank page panel and home source

**Files:**
- Modify: `mongoose/controllers/bankController.js` (`getOverview`), `mongoose/views/tailwindcss/bank/index.ejs`
- Modify: `mongoose/services/whatNeedsMeService.js`
- Test: `tests/bankViews.test.js`, `tests/whatNeedsMe.test.js`

**Interfaces:**
- Consumes: `loadCheck`, `isStaffologyMode`, `canUserOpenPath`, `taxService.getCurrentTaxYear`.
- Produces:
  - bank index local `payrollLines`: array of warning `Result`s, or `null` (not Staffology mode, not allowed, unavailable, or failed).
  - `createWhatNeedsMe` gains two injectable deps: `payrollBank = payrollBankCheck` (needs `loadCheck`) and `staffologyOn = isStaffologyMode`; and a source `wagesNotInBank(req, now)` returned from the factory and added to `build`'s `sources` as `['wages', ...]`.
  - Home item shape: `{ id: 'wages:<run.key>', kind: 'gap', bucket: 'waiting', title, detail: '', when: <pay day as Date>, severity: 'warning', action: { label: 'See pay runs', href: '/payroll/runs' } }`. Title: `Wages paid <d MMM> are not in KashFlow` for `missing`, `Wages paid <d MMM> are in KashFlow at a different amount` for `different`.

- [ ] **Step 1: Write the failing tests**
  - `tests/bankViews.test.js`: add `payrollLines` to `CASES.index.full` (one `missing`, one `different` result with made-up figures) and leave it out of `minimal`. New tests: full contains `Payroll lines`, the expected amount formatted, and `Not in KashFlow`; with `payrollLines: null` and with `[]` there is no `Payroll lines` heading.
  - `tests/whatNeedsMe.test.js`, extending `deps()` with `payrollBank`, `staffologyOn` and a per-path `canOpenPath`:
    - allowed and Staffology on, one `missing` and one `different` warning → two `waiting` items with the titles above, `href` `/payroll/runs`
    - `canOpenPath('/payroll/dashboard')` false → none, and `loadCheck` is not called
    - `staffologyOn()` false → none
    - `loadCheck` resolves `null` → none; `loadCheck` rejects → the other sources still show (Review Focus 5)
- [ ] **Step 2: Run** `node --test tests/bankViews.test.js tests/whatNeedsMe.test.js` — expect the new tests to FAIL.
- [ ] **Step 3: Implement.**
  - `getOverview`: when `isStaffologyMode()` and `canUserOpenPath(req.user, '/payroll/dashboard')`, `payrollLines = (await loadCheck({ taxYear: taxService.getCurrentTaxYear() }).catch(logged → null))?.warnings ?? null`; else `null`.
  - `bank/index.ejs`: a card between Totals and Suggestions, only when `payrollLines && payrollLines.length`. Heading `Payroll lines`; sentence `Closed pay runs whose wage line is missing from KashFlow or entered at a different amount.`; a small table: Pay run (`<PayPeriod> <Period>`), Paid on, Expected (`formatCurrency(expectedPence / 100)`), State (`Not in KashFlow`, or `£x short` / `£x over` linked to the line at `/bank/lines/<accountId>/<id>`); a `See pay runs` link to `/payroll/runs`.
  - `whatNeedsMeService.js`: `wagesNotInBank` returns `[]` unless `staffologyOn()` and `canOpenPath(req.user, '/payroll/dashboard')`; then `loadCheck({ taxYear: taxService.getCurrentTaxYear(), now })` and maps `warnings`. Add a line for it to the header comment's `waiting` list.
- [ ] **Step 4: Run** the same command — expect PASS.
- [ ] **Step 5: Commit** `feat(bank): payroll lines panel and a home line for wages not in KashFlow`

---

### Task 6: Version, full test run, live figure check

**Files:**
- Modify: `package.json`, `package-lock.json` (version `6.206.0`), `CHANGELOG.md`

- [ ] **Step 1:** Bump to 6.206.0 (`npm version 6.206.0 --no-git-tag-version`).
- [ ] **Step 2:** CHANGELOG entry `## [6.206.0] - 2026-12-11`, `### Added`, in plain words and with no figures: the Bank line column on pay runs; the warning on the payroll dashboard; the Payroll lines panel on the bank page; the home line; that it is worked out each time, stores nothing and writes nothing to Staffology or KashFlow; warns from 3 days after the payment date, for runs paid in the last 90 days.
- [ ] **Step 3:** Run `npm test`. Expected: all pass. A stale sitemap failure means a route changed by mistake; find out why before regenerating.
- [ ] **Step 4:** `git status` clean apart from the intended files; trace `payrollBankCheckService.js` back to `app.js` (through `staffologyPayrollController.js` → `payrollRoutes.js`).
- [ ] **Step 5:** Commit `chore: 6.206.0 payroll bank check` (include the spec and this plan under `docs/superpowers/`).
- [ ] **Step 6 (controller of the plan, not a subagent; read-only, through Claude in Brave):** on the live site, for one closed run that has a wage line, add up each person's take-home on their payroll page and compare with the bank line. Equal: nothing to do. Not equal but net less employee pension is: change `takeHomePence` to always use `NetPay − EmployeePension`, update its tests, and say so in the PR. Also note which of `Type` and `Comment` holds the typed text. Write no figures down anywhere in the repo.
- [ ] **Step 7:** Stop. Pushing and opening the PR wait for Jack's word.
