# Company calendar — design

Date: 2026-12-18
Status: draft, open questions answered; awaiting Jack's approval

## Why

hcs-app holds a lot of dated information — holidays, absences, who is on which
site each day, site start and end dates, vehicle bookings, and things falling
due (MOT, training expiry, reviews). Today each lives on its own list, so
answering "who's off, who's where, what's due, can I approve this holiday?"
means opening four or five pages.

The idea (Jack, 2026-12-18): **one company-wide calendar**, the same page for
everyone, **worn down by permissions**. Each person sees what is happening
when, limited to what they should see:

- Employees don't see other employees' holidays.
- HR sees all employees' holidays.
- Subcontractors don't see any employees.
- Contracts Manager and the like see whether subcontractors are in or not.

## Goals

- One page, `/calendar`, with month, week and day views.
- Every entry comes from a record the viewer may already read; the calendar
  invents no new access to record detail.
- People who plan work can see that someone is **away** without seeing why.
- Adding a new kind of entry later is one entry in a list of sources.

## Non-goals

- Editing from the calendar (drag to move, click empty day to create). Entries
  link to the record page; changes happen there.
- Replacing the existing lists, the weekly flow, or `/tasks/upcoming`.
- The company-holiday tick calendar being built on `feat/company-holiday-calendar`
  (uncommitted, another session): that is an editor for one list; this is a
  read view across many. See "Related work".

## Anti-goals (a failure even if it works)

- Anyone learning a reason for absence (sickness, family leave, an HR case)
  they couldn't learn from the lists today. Absence reasons are health data.
- The calendar showing someone as free when they are away, because their
  leave was hidden rather than masked.
- A second set of permission rules that drifts from the real ones.

## Constraints

- Permissions come from `services/dataScopingService.js` `scopeQuery(req, model)`
  — own records, the user's sites (project-scoped job roles via
  `projectScopeService`), or everything. `null` means no access.
- Server-rendered EJS under `mongoose/views/tailwindcss/`; Tailwind; no new
  front-end library (CSP is strict, and the app draws its own UI).
- Record links go through `services/linkService.js` `linkTo()` (guard test
  blocks hard-coded `/x/read/` links).
- Dates are UK: weeks start Monday, `Europe/London`, en-GB formats.
- New route must be added to RBAC route access, the site map
  (`docs/SITEMAP.md` / `docs/sitemap.json`, test enforces regen) and
  `pageSearchService`.
- No business data in the repo, tests or PR text (fixtures use made-up names).

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | **A list of calendar sources, drawn by the server.** Each source names a model, its date fields, label, colour and link; the page asks every source for the visible range through `scopeQuery`, adds the Away layer, and renders the grid server-side. | Fits how the app already works (global search is registry-driven); one place for permission handling; an .ics feed can reuse it later. Needs our own grid markup. |
| B | Browser calendar library + JSON endpoint. | Free drag/drop and polish, but a large script to allow through CSP, looks unlike the rest of the app, and the permission work is still on the server. |
| C | Separate month grids on each existing page. | Quick per page, but no single company view and the permission handling is repeated in each place — the opposite of the idea. |

Jack picked **A** on 2026-12-18.

## Decided

- **Away layer: yes** (Jack, 2026-12-18). Where a viewer can see a person but
  not that person's leave records, the leave shows as a grey **Away** block —
  no reason, no type, no link.

## Design

### The page

```
 Calendar                              [‹] December 2026 [›]  [Today]
 [Month] [Week] [Day]     Show: (People) (Sites) (Fleet) (Due)
 ┌─────┬─────┬─────┬─────┬─────┬─────┬─────┐
 │ Mon │ Tue │ Wed │ Thu │ Fri │ Sat │ Sun │
 │  14 │  15 │  16 │  17 │  18 │  19 │  20 │
 │ ▬ A. Smith – Holiday (approved)          │
 │     ▬ B. Jones – Away                    │
 │ ▬ Site: Example Rd starts                │
 │           • MOT due – AB12 CDE           │
 │ +3 more                                  │
```

- **Month view:** day cells, multi-day entries as bars, "+n more" opens the day.
- **Week view:** one row per person the viewer can see (*my call*: people
  with attendance, assignment or a visible leave record in the range; viewers
  with employee read — Payroll/HR — also get every active employee, so nobody
  with no records looks absent from the plan). Names come from the records'
  populated person, not from an employee list the viewer may not be allowed to
  read. Columns Mon–Sun; each
  cell shows where they are (site from attendance/assignment) or Holiday /
  Away / Off. Below the people rows, a strip for sites, fleet and due dates.
  This is the planning view.
- **Day view:** a plain list grouped by kind.
- Filter chips show only the kinds the viewer has at least one source for.
  Chip choice and last view are kept in the query string
  (`/calendar?view=week&date=2026-12-14&show=people,due`).
- Mobile: month view collapses to an agenda list; week view scrolls sideways.

### Sources (`mongoose/config/calendarSourcesConfig.js`)

Each source:

```js
{
  key: 'holidayRequest',
  kind: 'people',            // chip it belongs to
  model: 'holidayRequest',   // INTERNAL model name, as scopeQuery knows it
  start: 'startDate', end: 'endDate',   // end optional (single-day entries)
  extraFilter: { status: { $in: ['approved', 'pending'] } },
  person: 'employeeId',      // who it is about, for the Away layer + week rows
  leave: true,               // eligible to be masked as Away
  label: (rec, ctx) => `${ctx.name(rec.employeeId)} – Holiday${rec.status === 'pending' ? ' (pending)' : ''}`,
  tone: 'green',
}
```

First set of sources:

| Kind | Source | Dates | Notes |
|---|---|---|---|
| People | holidayRequest | start–end | approved + pending (pending shown hatched) |
| People | absenceRecord | start–end (open = to today) | leave; label "Off sick" only for full readers |
| People | familyLeave | start–end | leave |
| People | holidayCustom (company holidays) | date | **public source**: skips `scopeQuery` (it is HR-only in RBAC, `accessGroupsConfig.js` HR group), shown as a plain day label with no link for viewers without read. The guard test allows sources marked `public: true`. Shown to everyone who would need to know (Jack, 2026-12-18): staff and job roles, employees and subcontractors. Not shown to `client`, `hmrc`, `accountant` or `none` (they don't work the days). |
| People | attendance | date | where someone is/was; `type` holiday/sick/leave/off are leave |
| People | assignment | weekStart (7 days) | who is planned on which site; feeds week-view rows and the Site Manager Away list |
| Sites | site | startDate–endDate | plus F10 date |
| Fleet | vehicleDeployment | date | vehicle + driver |
| Due | vehicle | MOT / insurance / road tax / service due | |
| Due | trainingRecord, induction | expiryDate | |
| Due | employeeReview, healthSurveillance | nextReviewDate / nextDueDate | |
| Due | rams, policyDocument | reviewDate | |
| Due | gdprRequest | deadline | |
| Due | task | dueDate | `scopeQuery` already hides others' HR/health reminders |

### How an entry gets on someone's calendar

For each source in the visible range:

1. `filter = await scopeQuery(req, source.model, 'r')`.
2. If `filter` is not `null`: fetch records matching `filter` + date overlap +
   `extraFilter`, render them in full, linked with `linkTo()`.
3. If the source is `leave` and the viewer did **not** get full access in step 1
   (filter `null`, or a filter that excludes some people): run the **Away
   query** below.

### The Away layer

Who may see a person as Away: anyone who can already see where that person
works. Concretely:

- **Unscoped siteOps readers** (Contracts Manager, Director, Office Manager,
  Payroll/HR, H&S Advisor): everyone. The `accountant` role also has unscoped attendance read but
  is **excluded** from the Away layer (*my call*: they don't plan work).
- **Site Manager / Supervisor** (project-scoped): *my call* — people assigned
  (INTERNAL.assignment) to one of the viewer's sites in a week that overlaps
  the visible range, and Away is shown **only in those assignment weeks**.
  This is computed for the range being viewed, not the "now" people window in
  `projectScopeService` (that window is relative to today and would leak
  leave outside the weeks the person was on the manager's site). Attendance
  scope itself is by site (`accessGroupsConfig.js` `PROJECT_SCOPE_FIELDS`), so
  the person list has to come from assignments.
- Employees and subcontractors: only themselves (already full detail), so no
  Away for colleagues — employees never see other employees, subcontractors
  never see employees.

Away query: for the people the viewer's attendance scope covers, read leave
sources **without** the leave scope, select only `person`, `startDate`,
`endDate`, and emit `{ personId, from, to, label: 'Away' }`. Records the
viewer could already read in full are not doubled up.

Masking rules:

- Away is whole days only. Half-day holidays show as a whole Away day.
- Attendance rows of a non-working type render as **Away** unless the viewer
  can read the matching leave model (today a Site Manager can see
  `type: 'sick'` on attendance — the calendar must not repeat that). Mapping,
  *my call*:
  - `holiday` → `holidayRequest`
  - `sick` → `absenceRecord`
  - `leave` → `familyLeave`
  - `off` → no model: always shown as **Away** to anyone but the person and
    full HR readers (keeps every non-working day looking the same, so the type
    can't be inferred). The week-view state "Off" in the sketch is therefore
    only seen by the person and HR.
- Open-ended leave (*my call*, from the "looks free when away" anti-goal):
  `absenceRecord` with no `endDate` runs to the end of the visible range;
  `familyLeave` with no `endDate` runs to `expectedReturnDate`, else to the
  end of the visible range.
- Pending holiday requests do not show as Away (not certain yet); approved do.
- No link, no tooltip, no colour by type.

### Code shape

- `mongoose/config/calendarSourcesConfig.js` — the sources list.
- `mongoose/services/calendarService.js` — `entriesFor(req, { from, to, kinds })`:
  runs sources in parallel, applies the Away layer, returns plain entries
  `{ key, kind, from, to, label, tone, href|null, personId|null, pending }`.
  No Express in it, so the later .ics feed can call it.
- `mongoose/routes/calendarRoutes.js` — `GET /calendar`, mounted in `app.js`.
- `mongoose/views/tailwindcss/calendar/index.ejs` + `_month.ejs`, `_week.ejs`,
  `_day.ejs` partials.
- Route access: every signed-in role except `none` and `hmrc`; what they see
  is decided per source.
- Nav: a Calendar link in the header for everyone with access; page search
  entry; site map regen.

### Tests

- `tests/calendarService.test.js` with the existing mock-DB style:
  - employee sees own holiday, not a colleague's, no Away for colleagues;
  - HR (payrollHr) sees everyone's holiday in full;
  - subcontractor sees no employee entries at all;
  - Contracts Manager sees subcontractor attendance and employees as Away
    (no reason, no link);
  - Site Manager sees Away only for people assigned to their sites, only in those weeks;
  - an open-ended absence runs to the end of the range (person never looks free);
  - attendance `type: 'sick'` renders as Away for a Site Manager;
  - pending holiday is not Away;
  - a source whose model the viewer can't read contributes nothing.
- Guard test: every source's `model` exists and has a `scopeQuery` mapping.

## Related work

- `feat/company-holiday-calendar` (uncommitted, another session) adds a month
  tick-grid for company holidays and day-key helpers in
  `companyHolidayService.js` (`isDayKey`, `currentMonth`, `addMonths`). If it
  lands first, reuse those helpers; otherwise move them to a shared date
  helper when the second one lands.
- Later, not in this piece: personal .ics feed (`/calendar/feed/<token>.ics`)
  built on `calendarService.entriesFor`, per-user token, same filtering.

## Left to the builder

- Exact colours/tones and bar layout within the app's existing tokens.
- How many entries before "+n more".
- Query batching (one query per source per range is fine at this company size).

## Versioning

New page → MINOR bump of hcs-app with a CHANGELOG entry.
