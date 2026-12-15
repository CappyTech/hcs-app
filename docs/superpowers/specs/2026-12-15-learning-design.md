# Learning: step-by-step jobs and a per-person learning mode

Date: 2026-12-15
Status: approved by Jack 2026-12-15

## Intent

Help (`/help`) explains features one by one. It does not tell someone new how
to get a piece of work done from start to finish, and its steps are free text
that nothing checks, so they drift as routes change.

`/learning` teaches the application by job: "do the weekly attendance",
"add a job to the Job Register", "deal with a supplier's month-end
statement". Each job is a short list of steps, and every step points at a
real page in the app. A test keeps the steps honest against the routes.

On top of that, each person can switch **learning mode** on. While it is on,
the app guides them through a job on the pages themselves (a small guide box,
the next button highlighted) and shows one-off tips. Turning it off makes all
of it disappear.

I think it is for getting new staff working without someone sat next to them,
and it also serves the white-label direction: another company has to be able
to learn the system on its own.

## Goals

- `/learning`: an index of jobs grouped by area, filtered to what the person's
  roles and job roles can open, plus one page per job.
- Jobs are config, not prose. Each step names the route it happens on.
- A test fails when a step's route is missing from `docs/sitemap.json`, or
  when someone the job is offered to cannot open a step's page.
- Learning mode per person: on or off, plus which job they are on, which step,
  and which tips they have dismissed. Off by default.
- In learning mode: "Start this job" on a job page, a guide box on every page
  that is part of the job (step x of y, what to do here, Back / Next / Skip /
  Stop), the target button or field highlighted when it is on the page.
- One-off tips on individual pages, shown in learning mode until dismissed.
- First three jobs, written and verified: **Weekly attendance**, **Job
  Register**, **Supplier month-end statements**.

## Non-goals

- Writing all ~40 jobs now. They follow in batches once the frame works.
- Replacing `/help`. Help stays the feature reference; learning pages link to
  Help articles where one already explains a screen.
- Any new feature for requesting statements from suppliers. Suppliers send
  them unprompted; the statement job starts when one arrives.
- Tracking or reporting who has completed training. Progress is for the
  person, not a manager dashboard (could come later).

## Anti-goals (would make it a failure even if it works)

- Steps that point at pages that no longer exist, or at pages the person
  cannot open.
- Popups that appear when learning mode is off, or that block the page (no
  full-screen overlays, nothing that stops someone saving a form).
- A guide that breaks the CSP: no inline scripts or inline styles, no outside
  tour library.
- Business data in the job text (names, amounts, invoice numbers).

## Constraints

- CSP: scripts from `/resources/js` only, Alpine CSP build, nonce'd inline
  blocks only where the layout already uses them. The global XSS sanitiser
  strips inline `style`, so highlighting uses classes.
- RBAC: a job lists the roles / job-role groups it is for; the index and job
  pages filter by the same `authService` rules the routes use.
- Per-person state follows the existing preference pattern
  (`navPreference`, `layoutPreference`): one INTERNAL document per user.
- Every change bumps `package.json` and adds a `CHANGELOG.md` entry. New
  routes must appear in `docs/sitemap.json` (the sitemap test enforces regen).

## Approaches considered

1. **Config-driven jobs + own small guide script (picked).** Jobs live in
   `mongoose/config/learningConfig.js`; one script in `public/js/learning.js`
   reads the person's current step from the page and draws the guide box.
   Fits the CSP and Alpine setup, and the same config feeds the pages, the
   guide and the route test.
2. **Outside tour library (Shepherd, driver.js).** Quicker to look polished,
   but adds a dependency, injects inline styles the CSP and sanitiser fight,
   and still needs our own config and route test.
3. **Pages only, no in-page guide.** Cheapest, but misses the point Jack
   asked for: hints and popups that guide someone through the work.

Jack handed over the how; option 1 is my call.

## Design

### Jobs config

`mongoose/config/learningConfig.js` exports areas and jobs:

```
{
  id: 'weekly-attendance',
  area: 'site-ops',
  title: 'Do the weekly attendance',
  who: 'Office and site managers',
  why: 'Pay runs and job costs come from approved attendance.',
  access: { roles: ['admin', 'accountant'], groups: [{ group: 'siteOps', level: 'edit' }] },
  done: 'The week is approved and matches the Staffology run.',
  steps: [
    {
      id: 'plan',
      title: 'Plan the week',
      route: { method: 'GET', path: '/weekly-sheet/:monday?' },
      open: '/weekly-sheet',          // the link actually followed
      text: 'Who is going where each day ...',
      target: 'weekly-sheet-grid',    // optional data-learn anchor on the page
      helpArticle: 'weekly-sheet',    // optional link into /help#...
      adminOnly: false,               // optional: step shown only to admins
    },
    ...
  ],
  tips: [ { id: 'copy-day', route: '/weekly-sheet/:monday?', target: 'copy-day', text: '...' } ],
}
```

`route` is the sitemap pattern the step is checked against; `open` is the
concrete URL followed. A page is "part of a step" when the current request's
matched route pattern equals the step's `route.path`.

### First three jobs (to be verified against the code while writing)

**Weekly attendance**
1. Plan the week on the weekly sheet (`/weekly-sheet/:monday?`), add or remove
   people, copy a day.
2. Each day is confirmed: attended or not attended (site day card / daily
   attendance).
3. Check the week on the weekly flow (`/weekly-flow/:year?/:week?`), copy
   last week's plan where it helps.
4. Approve the week.
5. Compare it with the open Staffology run (step 5 on the weekly flow).
Optional admin step: import a weekly sheet workbook (`/weekly-sheet/import`).

**Job Register**
1. Add the job (`/job-register`).
2. Link the client to a KashFlow customer (`/job-register/link-clients`).
3. Create the quote and the project in KashFlow from the job.
4. Add quotes and invoices to the job.
5. Use the job's files folder (`/job-register/:uuid/files`).
6. Mark it won: its site is made and linked.
Optional admin step: import the Job Register workbook
(`/job-register/import`).

**Supplier month-end statements** (suppliers send them unprompted)
1. The statement arrives by email and lands in Paperless as a supplier
   statement.
2. Open it in the documents queue; the app has read it and set it against
   that supplier's KashFlow purchases: matched, statement only, KashFlow only.
3. If the layout was not read, point out the columns once
   (`statement-layout`); it is remembered for that supplier.
4. Chase what differs: a "statement only" invoice usually means a missing
   purchase invoice.
5. Mark the statement reviewed (this sends the statement email).

(Checked against the code: `/accountant/statements` is bank statement
imports, not supplier statements, so it is not a step of this job.)

Each step's exact route, text and permission get checked against the code as
they are written; where the code differs from the outline above, the code
wins and the step is rewritten.

### Pages

- `GET /learning`: index. Areas down the side (like Help), job cards with
  who / why / number of steps, the person's progress on each, and the
  learning mode switch at the top.
- `GET /learning/:jobId`: the job page: who, why, what done looks like, the
  steps in order with "Open this page" links and Help links, and "Start this
  job" when learning mode is on. 404 when the job does not exist or the
  person may not see it.
- `POST /learning/mode`: switch learning mode on / off.
- `POST /learning/:jobId/start`, `POST /learning/step` (next / back / skip),
  `POST /learning/stop`, `POST /learning/tips/:tipId/dismiss`: progress.
  JSON for the guide script, redirect for plain forms. CSRF as everywhere.
- Linked from Help (a "Learn by job" card) and the user menu.

### Per-person state

New INTERNAL model `learningPreference`: `userId` (unique), `enabled`
(default false), `activeJob`, `activeStep`, `completedJobs[]`,
`dismissedTips[]`, timestamps. A person with no document has learning off.
Admins can switch it on for someone from the user edit page.

### In-page guide

- A middleware puts `learning` on `res.locals` for signed-in users with
  learning mode on: active job and step, whether this page is that step's
  page, and any undismissed tips for this route. Nothing is added when it is
  off, so the guide costs nothing for everyone else.
- `layout.ejs` includes `partials/learning/_guide.ejs` and
  `/resources/js/learning.js` only when `learning` is set.
- The guide box sits bottom-right, can be collapsed, and never covers the
  page. It shows step x of y, the text, and Back / Next / Skip / Stop. When
  the step's page is not the current page it says "Go to <step>" instead.
- Targets are `data-learn="<name>"` attributes added to views. When present
  the element gets a highlight class and is scrolled into view; when missing
  the box still shows the text.
- Tips show one at a time beside their target, with Got it.

### The route test

`tests/learning.test.js`:
- every job and step has the fields it needs, ids unique;
- every step's `route` exists in `docs/sitemap.json` with that method;
- every legacy role a job lists can open each non-admin step's route (from
  the sitemap's resolved roles); admin-only steps are marked `adminOnly`;
- every `target` used is present as `data-learn="..."` in some view;
- the learning routes themselves are in the sitemap.

## Calls made after the builder check (mine, for Jack to check)

- **A job can span several people.** Each step may carry its own `who` and
  `access` (roles / groups, including project-scoped ones such as a Site
  Manager approving their own sites). A job is shown to anyone who can do at
  least one of its steps. On the job page every step is listed; steps the
  person cannot do say who does them ("A contracts manager gives the final
  approval"). The guide counts only the person's own steps and says when the
  job passes to someone else. The route test checks each step's page against
  that step's own access.
- **Jobs and steps follow the module switches and modes.** Each job and step
  may name a `module` (from `moduleService`) and a `mode` (for example
  Staffology payroll mode). When it is off the job or step is hidden, so a
  company without KashFlow never sees the KashFlow steps.
- **Steps without a page are allowed.** A step may have `offApp: true` and no
  route (for example "the supplier emails the statement"). It shows as text
  only; the guide skips to the next step that has a page.
- **Tips are their own top-level list,** not inside jobs. A tip shows to
  anyone in learning mode who can open its page, once, until dismissed.

## Left to the builder

- Wording of each step (plain, second person, short).
- Exact look of the guide box and job cards, within the existing tokens.
- How job-role group access is checked in the test when the sitemap only
  resolves legacy roles (extend the generator or check at runtime).
- Whether "matched route pattern" comes from `req.route.path` with the
  router's mount prefix or from a lookup against the sitemap.

## Version

New routes, model and UI: MINOR bump (6.219.0 if nothing lands first).

## Jack's answers (2026-12-15)

- **Jobs are a fixed config file for now.** They are shown or hidden by the
  company's modules and starter pack (a General company never sees the Job
  Register). Company editing of jobs comes later.
- **The statement job ships in the first release.** Adding `data-learn`
  markers to the document queue and statement views is approved; the markers
  change no behaviour on those pages.
