# Open pay run against attendance: short design

Date: 2026-12-11
Status: approved by Jack 2026-12-11
Parent: `2026-12-11-payroll-checks-design.md`, piece 3

## Intent

Payroll is run in Staffology. On Friday, once the week's attendance is sorted,
the pay run is opened there and arrives already filled in with each person's
defaults (40 hours and so on). The work is to find the people whose week was
not the default and change only those.

hcs-app already knows the attendance. It should say who needs changing and to
what, so nobody has to compare two screens by eye. hcs-app assists; Staffology
is still where the change is made.

## Goals

- On the weekly attendance flow page, a "Changes to make in Staffology" panel
  that lists only the people who differ, each with the figure to change to.
- It works before the run is opened (against each person's Staffology
  defaults) and after (against the open run itself).
- After correcting the run in Staffology, one button pulls it and the list
  shrinks. An empty list means the run agrees with attendance.

## Non-goals

- Writing to Staffology. Read-only.
- Working out leave pay. Holiday, sickness and other leave are pointed out, not
  calculated.
- Storing the list, ticking rows off, or signing it off. Worked out each time.
- Closed runs. The existing Staffology comparison page and piece 1 cover those.
- Monthly-paid people. The panel is for the weekly schedule.

## Anti-goals

- A suggested figure that is wrong. Where hcs-app cannot be sure (leave in the
  period, no pay basis, a person not linked), the row says "check by hand" and
  gives no figure.
- A list full of people who are fine. A person whose run figure equals their
  attendance does not appear.
- Real names, hours or rates in code, tests, commits or this document.

## What exists

- hcs-sync copies every pay run entry, open ones included, and re-fetches open
  runs on each Staffology sync (which follows the hourly KashFlow sync). An
  entry carries `PayBasis`, `BaseHourlyRate`, `BaseDailyRate`, `PayAmount`,
  `PayAmountMultiplier` (the hours or days), `PayLines`, `IsClosed` and its own
  `StartDate` and `EndDate`.
- A Staffology employee is copied with `PayBasis`, `PayPeriod`, the two rates
  and `PayAmount`, but **not** the default multiplier. The preview needs it.
- hcs-sync's "sync Staffology now" is a button on its own dashboard only.
- `payrollProviderService.comparePeriod` compares gross pay with approved
  attendance. It is left as it is: it answers a different question, in pounds.
- People are linked by `PayrollCode` = `employee.payroll.payrollId`.
- Staffology periods run Thursday to Wednesday; the flow page shows one hcs-app
  payroll week (Saturday to Friday).

## Approaches

**A. A changes panel on the weekly flow page, against the open run.** Chosen.

**B. Stretch the existing comparison page.** It compares pounds, not hours or
days, and sits away from attendance. Not chosen.

**C. A, plus a preview against each person's defaults before the run is
opened.** Chosen as well, by Jack on 2026-12-11. It needs the default
multiplier copied, which is a small schema and hcs-sync addition.

## Design

Three repos, in this order.

### hcs-schemas (MINOR)

`payrollEmployee` gains `PayAmountMultiplier: Number`, the default hours or
days Staffology puts in a new run. Publish, then update both consumers.

### hcs-sync (MINOR)

- `normaliseEmployee` copies `payOptions.payAmountMultiplier`.
- `POST /api/staffology/pull`, guarded by the sync API key and exempt from the
  cookie and CSRF checks exactly as `/api/bank/pull` is, with its own rate
  limit. It runs the existing Staffology sync (`triggerStaffologySync`) and
  **waits for it**, answering with the sync's own result. 409 when a Staffology
  sync is already running; a plain message when Staffology is not configured.
  Nothing new is fetched or written beyond what that sync already does.

### hcs-app (MINOR)

**The check**, a new pure service beside `payrollProviderService`:

- **The period.** For the week on the page: the open run whose dates overlap
  it. When there is none, the next period worked out from the latest run on the
  weekly schedule (the day after its end date, seven days long), if it overlaps
  the week. Always shown with its own dates in the heading.
- **Who.** Everyone on the weekly schedule who is in the open run, or (preview)
  is a current Staffology employee, plus anyone with attendance in the period.
- **Attendance.** Work and training days in the period with status planned,
  pending, site-approved or approved. Rejected days do not count. Days and
  hours are totalled per person.
- **What Staffology has.** After: the entry's `PayAmountMultiplier` and rate.
  Before: the employee's default multiplier and rate. Hourly basis is compared
  in hours, daily basis in days.
- **Rows**, only for people who differ:
  - *Change hours* or *Change days*: from the Staffology figure to the
    attendance figure.
  - *Rate differs*: the run's rate against the rate hcs-app holds.
  - *No attendance*: in the run (or expected in it) with nothing recorded.
    Says "take out, or check".
  - *Not in the run*: has attendance but no entry. Preview: not a current
    weekly employee in Staffology.
  - *Check by hand*: has leave in the period (the days and kinds are listed),
    has no pay basis, or is not linked to an hcs-app employee.
  - *Not sorted yet* is a note on any row whose attendance includes days still
    planned or pending.
- The heading says which state it is in: "Before the run is opened, against
  Staffology's defaults" or "Against the open run", and when Staffology was
  last synced.

**The page.** A fifth step on `/weekly-flow`, "5. Changes to make in
Staffology", shown only in Staffology mode. A table of the rows above, a count
in the step strip, and "Nothing to change" when the list is empty.

**The pull.** `hcsSyncService.pullStaffology()` and `POST
/weekly-flow/:year/:week/staffology-pull`, with the page's own guard, CSRF and
a rate limit. Redirects back to step 5 with a flash, with the same plain
reasons as the bank pull (busy, still running, needs updating, not reached,
key refused, not set up).

**Tests.** The check's pure function with made-up people: each row kind, hours
and days bases, a period straddling two weeks, leave, rejected days, a person
on another schedule, the predicted period. The pull's messages. The view with
rows, with none, and outside Staffology mode. Route guards. Sitemap.

## Changed while building

- **Which period a week shows.** The one period that ends in the week, not
  every period that overlaps it. When that period's run is closed the step
  says so and lists nothing. The preview is the period after the latest run,
  only when it ends in the week.
- **Leave** is read from approved holiday requests, sickness records and family
  leave as well as attendance rows.
- **Bank holidays and company days** in the period turn differences into
  "check by hand" rows that still show both figures.
- **Not listed at all:** salaried people (a pay basis that is neither hourly
  nor daily), and an entry the latest sync did not see again.
- **Check by hand, added:** a counted day with no hours; more than one entry
  for a person; one payroll ID on two hcs-app employees.
- **Who sees the step:** payroll view, admin and accountant.

## Left to the builder

- Whether the predicted next period should also be offered when the latest run
  is still open (two periods on one page). Default: the open run only.
- Tolerance when comparing hours (a quarter hour) and rates (a penny).
- Whether a pull is written to the audit log, as the bank pull is.

## Not yet proven

- What Staffology returns for `payOptions.payAmountMultiplier` on an employee,
  and whether a daily-basis person's default is in days. Read on the first
  sync after the hcs-sync change; the preview says "check by hand" for anyone
  whose default is missing.
- How long a Staffology sync takes when asked to wait. If it runs past the
  time hcs-app will wait, the button says it is still running and to reload.
