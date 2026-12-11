# Payroll checks: Staffology against attendance and the KashFlow bank

Date: 2026-12-11
Status: approved by Jack 2026-12-11

## Intent

hcs-app is the checking mechanism for the whole company's operations. For
payroll that means it **assists** payroll and never **does** payroll. Payroll
is run in Staffology. Money is entered in KashFlow by hand. hcs-app reads both
and says what does not line up, so a person can fix it in the system that owns
it.

Three checks follow from that:

1. **Open pay run against attendance.** On Weekly Attendance, show what
   Staffology has for the open run and say which people and pay options need
   changing, given the attendance or the lack of it.
2. **Closed pay run against the bank.** For each closed run, say which KashFlow
   bank lines are needed and whether they are already there. Warn when one is
   missing.
3. **Pull live.** The bank page gets a button that fetches bank lines from
   KashFlow now, so a line entered in KashFlow can be pulled and checked
   straight away.

The monthly payroll lines (HMRC, employer's NI, pension, CIS) are checked too,
each in the place it belongs.

## Goals

- A closed pay run with no wage line in KashFlow is visible on the pay runs
  page and raises a warning without anybody having to go looking.
- A wage line at a different amount says by how much, and names the person
  when the difference is exactly one person's pay.
- Nothing is stored: every answer is worked out from the Staffology copy and
  the KashFlow bank lines at the time of asking.

## Non-goals

- Writing to Staffology or KashFlow. Both stay read-only for these checks.
- Storing expected payments or matches, confirming them, or signing them off.
  That can be added later on top of the same expected lines (see Approaches).
- Changing the in-house pay run engine. It stays switched off in Staffology
  mode.

## Anti-goals

- A warning that cries wolf. A line that is one day late, or a run that is not
  closed yet, must not warn.
- One bank line being counted for two pay runs. Consecutive weeks often have
  the same total.
- Real names, amounts or initials in code, tests, commits or this document.
  Fixtures are made up.

## What the live data shows

Read on 2026-12-11 through hcs-app's own pages (read-only), tax year to date.

- Wages are entered in KashFlow as **one bank line per weekly run**, on the
  run's payment date (a Friday), on the main current account.
- The line is a plain bank transaction: `EntityName` is `banktransaction`, it
  has no `ResourceNumber`, and its text is the staff initials plus "wages"
  (once, KashFlow's own "Wages Control Net Pay").
- Its amount is the run's net pay less the employee pension. The gap between
  Staffology's net total and the bank line, over a month, adds up to that
  month's employee pension line. `Totals.TakeHomePay` is expected to be this
  figure; the builder confirms it (see Left to the builder).
- Exceptions appear as extra lines: a person left out of the weekly total and
  paid separately later, and a one-off refund paid next to the weekly total.
- The two most recent closed runs had no wage line at all at the time of
  reading. This is the case the warning exists for.
- Monthly, between the 13th and the 23rd: two HMRC payments described by tax
  month number (one of them CIS), an employer's NI line usually cancelled by an
  equal Employment Allowance line coming back, and two pension lines (employee
  contributions and the employer's cost).

## Constraints

- Staffology data is in the STAFFOLOGY namespace (`payrollPayRunEntry`,
  `payrollEmployee`), written only by hcs-sync. hcs-app only reads it.
- Bank lines are `mdb.REST.bankTransaction`, written only by hcs-sync. Every
  read must spread `LIVE_BANK_LINE` (`bankLinkService`) so soft-deleted lines
  never count, and must identify a line by account and id together
  (`bankLineKey`), because a transfer is two lines sharing one id.
- Bank lines arrive on hcs-sync's scheduled run, so they can be hours old.
  Until piece 2 exists there is no way to refresh them from hcs-app.
- Staffology pay periods run Thursday to Wednesday; hcs-app payroll weeks run
  Saturday to Friday. A run is always handled by its own dates.
- All of this exists only in Staffology mode (`isStaffologyMode()`).
- hcs-app rules: views in `mongoose/views/tailwindcss/`, links through
  `linkService.linkTo()`, a version bump and CHANGELOG entry with every change,
  rebase-merge only, no stacked PRs.

## Approaches

**A. Work it out each time (chosen).** One service reads the pay runs and the
bank lines and returns, for each run, the line that should exist and what was
found. Each page asks for its own slice. Nothing is stored, so nothing drifts
when a run is reopened or re-synced. Chosen by Jack on 2026-12-11.

**B. Store an expected payment per run and match it** through the bank page's
existing suggest, confirm and sign-off steps. Gives a signed-off trail and
takes wage lines out of the "awaiting review" pile, but stored records need
repairing whenever Staffology changes. Not now; A's expected lines are exactly
what B would store, so it can be added later.

**C. Extend the bank rules.** A rule only labels a line that exists. It cannot
warn about one that is missing, so it does not do the job.

## Order of work

Four pieces, each its own PR, built one at a time:

1. Closed run against the Friday wage line, with missing-line warnings.
2. Pull live on the bank page (hcs-sync and hcs-app).
3. Open run against attendance on Weekly Attendance, with a Staffology pull.
4. Monthly lines in their places.

Piece 1 is designed in full below. Pieces 2 to 4 are outlined; each gets its
own short design before it is built.

---

## Piece 1: closed run against the wage line

### The check

New service `mongoose/services/payrollBankCheckService.js`. The comparing
functions are pure (everything passed in) and the `load*` functions do the
reads, the same split as `payrollProviderService.js`.

For each **closed** pay run (grouped as `listRuns` groups them: tax year, pay
period, period, ordinal):

- **Expected line.** Date: the run's `PaymentDate`. Amount: the sum of
  `Totals.TakeHomePay` over the run's entries; when an entry has no
  `TakeHomePay`, `NetPay − EmployeePension` for that entry. A run whose
  expected amount is zero or less expects no line.
- **Candidate lines.** Live bank lines on any account with `EntityName`
  `banktransaction`, `PaidOut` greater than zero, dated from 3 days before the
  payment date to 7 days after it.
- **Wage-like.** A candidate whose `Type` or `Comment` contains "wage" (any
  case). Used only for the "different amount" result.

Results, first that applies:

| Result | When |
|---|---|
| `found` | A candidate's `PaidOut` equals the expected amount to the penny. |
| `found-split` | Several lines add up to the expected amount (pass 2 below). |
| `different` | No exact line, but a wage-like line sits close to the payment date (pass 3 below). Carries the difference (expected − paid). When the difference equals one person's take-home pay in that run, to the penny, and only one person fits, carries that person's name. |
| `missing` | No exact line and no wage-like candidate. |
| `not-due` | The run is closed but its payment date is today or later. |

**One line, one run.** A bank line used by one run is never offered to
another. Settling is done in passes over every closed run of the tax year
being checked (plus the 90-day warning range when that reaches into the year
before), so the pay runs page and the warnings always agree on which run owns
a line (all of this is my call, after the builder check):

1. **Exact.** Every run, oldest payment date first, takes the exact-amount
   candidate dated closest to its payment date. Where two runs want the same
   line, the one whose payment date is closer gets it.
2. **Parts.** Runs still unsettled look, among lines nobody has taken, for
   wage-like lines dated within 3 days either side of the payment date, plus
   at most one top-up line: any plain bank transaction paid out, dated up to
   30 days after the payment date, whose amount is exactly one person's
   take-home pay in that run. If these add up to the expected amount the run
   is `found-split` and takes them. The top-up is how a person left out of
   the weekly total and paid later is recognised.
3. **Different.** A run still unsettled is `different` only when an untaken
   wage-like line is dated within 3 days either side of its payment date. It
   takes that line, so the next run cannot also be judged against it.
4. Everything else that is due is `missing`.

The narrow 3-day range in passes 2 and 3 is what stops a week with no line
being judged against the following Friday's line.

**No dismissing.** Nothing is stored, so a `different` run that was settled in
a way the check cannot see keeps warning until it drops out of the 90 days.
Accepted for now (my call); being able to mark a run as settled belongs with
approach B.

**When it warns.** A `missing` or `different` run is a warning once its
payment date is more than 3 days ago. Before that it shows on the pay runs
page as "not entered yet" without warning. The 3 days are a constant in the
service, not a setting (my call: wages are entered by hand, usually on the day).

**How far back.** The pay runs page checks every run of the tax year it is
showing. Warnings cover runs paid in the last 90 days only, so an old gap that
was settled some other way does not nag for ever.

### Where it shows

- **Pay runs (`/payroll/runs`, Staffology mode).** A new "Bank line" column:
  - Found: the date and a link to the line (`/bank/lines/<account>/<id>`).
  - Found in parts: the same, one link per line.
  - Different amount: the difference, and "short by <name>'s pay" when one
    person fits. Links to the nearest wage-like line.
  - Missing: "Not in KashFlow", in the warning colour once it warns.
  - Open runs and not-due runs: a dash.

```
Pay run    Period            Paid on   People  ...  Net       Bank line
Weekly 35  26 Nov to 2 Dec   4 Dec     8            £x,xxx    Not in KashFlow
Weekly 34  19 Nov to 25 Nov  27 Nov    8            £x,xxx    Not in KashFlow
Weekly 33  12 Nov to 18 Nov  20 Nov    8            £x,xxx    Found, 20 Nov
Weekly 30  22 Oct to 28 Oct  30 Oct    8            £x,xxx    £xxx short (one person's pay)
```

- **Payroll dashboard (`/payroll/dashboard`, Staffology mode).** One line at
  the top when there are warnings: "2 pay runs have no wage line in KashFlow",
  linking to the pay runs page.
- **Bank page (`/bank`).** A "Payroll lines" panel listing the runs that warn,
  with the expected date and amount, so the person entering the bank sees what
  is owed. Shown only in Staffology mode and only to someone who may also open
  the payroll dashboard, because it shows pay totals.
- **Home, "What needs me" (`whatNeedsMeService`).** A new source in the
  `waiting` list: one line per warning run, "Wages paid <date> are not in
  KashFlow" or "Wages paid <date> are in KashFlow at a different amount",
  linking to the pay runs page. Only for people who may open
  `/payroll/dashboard` (the same check the other sources use,
  `canUserOpenPath`). Best-effort and time-limited like every other source.

### Access

No new routes and no new permissions. The column rides on the existing pay
runs page guard (payroll view, admin, accountant). The bank panel needs both
the bank guard and payroll view.

### Errors

- STAFFOLOGY or REST not connected: the column and panels are left out and the
  page renders as it does today. The home source drops out, logged.
- A run with entries but no `PaymentDate`: checked against its `EndDate` plus
  2 days (my call, from the Thursday-to-Wednesday period paid on Friday), and
  marked "payment date not known" on the pay runs page.

### Tests

`tests/payrollBankCheck.test.js`, `node --test`, pure functions only, made-up
figures:

- exact line found; line a day early and a few days late still found
- two equal weeks each get their own line
- split across two wage-like lines; weekly total plus a later top-up equal to
  one person's pay
- a week with no line followed by a week entered correctly: the first is
  missing, the second found, neither judged against the other's line
- different amount; short by exactly one person; short by an amount two people
  both fit (no name)
- missing; missing but inside the 3 days (no warning); not due
- a soft-deleted line and a paid-in line never count
- an entry with no `TakeHomePay` falls back to net less pension
- the home source only appears for someone who may open the payroll dashboard

### Version

MINOR (a new check on existing pages): 6.206.0, with a CHANGELOG entry.
Regenerate the sitemap only if the route list changes (it should not).

### Left to the builder

- Confirm against the live Staffology copy, read-only, that `TakeHomePay` is
  net pay less employee pension. If it is not, use `NetPay − EmployeePension`
  throughout and say so in the PR.
- Confirm which of `Type` and `Comment` carries the hand-typed text on a plain
  bank transaction; the wage-like test reads both either way.
- Exact wording and colours, following `docs/UI-GUIDELINES.md`.
- How the bank panel and the pay runs page share one load, so the check runs
  once per request.

---

## Piece 2: pull live (outline)

- hcs-sync: a bank pull that re-fetches one account's transactions (or all
  accounts) outside the scheduled run and upserts them the same way the run
  does, including the missing-line sweep's safety rules. Reached with
  `X-Sync-Api-Key`, like the existing `/api/pull`.
- hcs-app: a "Pull live from KashFlow" button on `/bank` and on each account
  page, calling it through `hcsSyncService`, then reloading so the payroll
  lines panel and the worklist show the new lines. Rate limited like
  "Generate suggestions".
- Shows when the bank lines were last fetched.

## Piece 3: open run against attendance (outline)

- On Weekly Attendance, a panel for each open Staffology run that overlaps the
  week, shown by the run's own dates.
- Compares each person's pay options in the open run with attendance for the
  run's dates, counting planned and confirmed days as well as approved ones,
  because the run is fixed before approval finishes.
- Lists what to change in Staffology: in the run with no attendance, has
  attendance but not in the run, and hours, days or rate that differ.
- A "Pull from Staffology" button, since open-run data is only as fresh as the
  last sync.

## Piece 4: monthly lines (outline)

- Payroll dashboard, by tax month: the HMRC PAYE and NI payment, employer's NI
  with Employment Allowance, and both pension lines, each as expected amount
  against what is in the bank.
- CIS monthly return page: the CIS payment against that month's deductions.
- Each raises a warning when missing a set number of days after its due date.
- Harder than the weekly line: each covers four or five runs, and how the HMRC
  payments split between PAYE and CIS needs working out from the data first.
