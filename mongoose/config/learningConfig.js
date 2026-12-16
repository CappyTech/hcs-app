/**
 * learningConfig — the jobs the /learning pages teach, step by step.
 *
 * Each step is tied to a real GET route (its `route.path` is the sitemap
 * pattern, `open` the link actually followed). `access` is who does the
 * step, in the route guard's own terms: primary roles (`roles`) and
 * permission-group grants (`groups`, with `project` where the guard has it),
 * a subset of what the step's route lets in. Job roles are never named here,
 * so a company that edits or adds job roles (/admin/job-roles) is offered the
 * steps its roles can do. Optional `actions` ({ method, path } sitemap
 * patterns) are the routes the step's work posts to: a person is offered the
 * step only when the global route table lets them open its page and at least
 * one of its actions. Admin always sees every step. `targets` name
 * `data-learn` markers on the page. A step whose page needs a record's own
 * address (no `open`) gives `wayIn`: the page it's reached from
 * (`route`) and the markers there that lead to it (`targets`), highlighted
 * while the person is on that page. `offApp` steps happen outside the app
 * and are never guided.
 *
 * Read by mongoose/services/learningService.js. Job text must carry no
 * business data (names, amounts, invoice numbers). Job ids must not be a
 * reserved /learning segment: guide, mode, step, stop, tips.
 */

const WEEKLY_FLOW = { method: 'GET', path: '/weekly-flow/:year?/:week?' };
const JOB_PAGE = { method: 'GET', path: '/job-register/:uuid' };
const DOCUMENT_ENTRY = { method: 'GET', path: '/paperless/ocr/:paperlessId/entry' };

// Who does what, from the guards of the routes each step's actions post to.
// Plan the week: Site Ops edit (weekly-sheet and weekly-flow POSTs).
const SITE_PLAN = { roles: ['admin', 'accountant'], groups: [{ group: 'siteOps', level: 'edit' }] };
// Confirm a day: the person confirms their own (POST /attendance/:uuid/confirm,
// behind the global /attendance route entry).
const CONFIRM_DAY = { roles: ['admin', 'employee', 'subcontractor'] };
// Approve or mark not attended on /daily: Site Ops approve, a Site Manager on
// their own sites (POST /attendance/:uuid/approve and /not-attended).
const SITE_DAY_APPROVE = { roles: ['admin'], groups: [{ group: 'siteOps', level: 'approve', project: true }] };
// The approve step on /weekly-flow needs Site Ops approve (weeklyFlowController).
const WEEK_APPROVE = { roles: ['admin'], groups: [{ group: 'siteOps', level: 'approve' }] };
// The Staffology comparison shows to payroll view (canSeeStaffologyChanges).
const PAYROLL_VIEW = { roles: ['admin', 'accountant'], groups: [{ group: 'payroll', level: 'view' }] };
const COMMERCIAL_EDIT = { roles: ['admin'], groups: [{ group: 'commercial', level: 'edit' }] };
const DOCUMENTS_EDIT = { roles: ['admin'], groups: [{ group: 'documents', level: 'edit' }] };
const ADMIN_ONLY = { roles: ['admin'] };

export const AREAS = [
  { id: 'site-ops', title: 'Site work', icon: 'bi-cone-striped' },
  { id: 'commercial', title: 'Jobs and quotes', icon: 'bi-briefcase' },
  { id: 'documents', title: 'Documents', icon: 'bi-file-earmark-text' },
];

export const JOBS = [
  {
    id: 'weekly-attendance',
    area: 'site-ops',
    title: 'Do the weekly attendance',
    why: 'Pay runs and job costs come from approved attendance.',
    done: 'The week is approved. In Staffology mode, it also matches the open pay run.',
    steps: [
      {
        id: 'plan',
        title: 'Plan the week',
        text: 'Fill in who is where each day. Add or remove people, and use the copy-day button to repeat a day.',
        route: { method: 'GET', path: '/weekly-sheet/:monday?' },
        open: '/weekly-sheet',
        access: SITE_PLAN,
        targets: ['weekly-sheet-grid', 'weekly-sheet-add-person'],
      },
      {
        id: 'sites-and-people',
        title: 'Check the sites and people',
        text: 'Check the sites running this week and who is on each (flow steps 1 and 2). Copy last week where it helps.',
        route: WEEKLY_FLOW,
        open: '/weekly-flow',
        access: SITE_PLAN,
        targets: ['flow-sites', 'flow-assignments'],
      },
      {
        id: 'confirm-days',
        title: 'Confirm each day',
        text: 'Once a planned day has come, confirm your own day.',
        route: { method: 'GET', path: '/daily/:date?' },
        open: '/daily',
        access: CONFIRM_DAY,
        actions: [{ method: 'POST', path: '/attendance/:uuid/confirm' }],
        targets: ['daily-confirm'],
      },
      {
        id: 'site-approve',
        title: 'Approve the days on your sites',
        text: 'On the daily page, approve each day worked on your sites, or mark a day not attended if someone did not turn up. Days a site manager approves still need the final approval on the weekly flow.',
        route: { method: 'GET', path: '/daily/:date?' },
        open: '/daily',
        access: SITE_DAY_APPROVE,
        actions: [
          { method: 'POST', path: '/attendance/:uuid/approve' },
          { method: 'POST', path: '/attendance/:uuid/not-attended' },
        ],
        targets: ['daily-approve'],
      },
      {
        id: 'days-worked',
        title: 'Check the days worked',
        text: 'Check the days worked for the week (flow step 3) and correct anything that is wrong.',
        route: WEEKLY_FLOW,
        open: '/weekly-flow',
        access: SITE_PLAN,
        targets: ['flow-days'],
      },
      {
        id: 'approve',
        title: 'Approve the week',
        text: 'Give the week its final approval (flow step 4), including days already approved for their site on the daily page. An admin approves in one step.',
        route: WEEKLY_FLOW,
        open: '/weekly-flow',
        access: WEEK_APPROVE,
        actions: [{ method: 'POST', path: '/attendance/bulk-approve' }],
        targets: ['flow-approve'],
      },
      {
        id: 'staffology',
        title: 'Compare with Staffology',
        text: 'Compare the week with the open Staffology pay run. Use Pull from Staffology to fetch the latest run first.',
        route: WEEKLY_FLOW,
        open: '/weekly-flow',
        access: PAYROLL_VIEW,
        targets: ['flow-staffology'],
        needs: 'staffologyMode',
      },
      {
        id: 'import',
        title: 'Import a workbook',
        text: 'Import a weekly attendance workbook instead of typing the week in.',
        route: { method: 'GET', path: '/weekly-sheet/import' },
        open: '/weekly-sheet/import',
        access: ADMIN_ONLY,
        targets: ['workbook-upload'],
        adminOnly: true,
      },
    ],
  },
  {
    id: 'job-register',
    area: 'commercial',
    title: 'Run a job through the Job Register',
    why: 'Every job and quote is tracked in one place and kept in step with KashFlow.',
    done: 'The job is won, its contract is made, and its quote and project are in KashFlow.',
    steps: [
      {
        id: 'add',
        title: 'Add the job',
        text: 'Add the job to the register.',
        route: { method: 'GET', path: '/job-register' },
        open: '/job-register',
        access: COMMERCIAL_EDIT,
        targets: ['jr-add'],
      },
      {
        id: 'link-client',
        title: 'Link the client',
        text: 'Link the client to a KashFlow customer, so quotes and projects go to the right account.',
        route: { method: 'GET', path: '/job-register/link-clients' },
        open: '/job-register/link-clients',
        access: COMMERCIAL_EDIT,
        targets: ['jr-link-clients'],
      },
      {
        id: 'open-job',
        title: 'Open the job',
        text: 'Open the job from the list: its number (or Enquiry) in the Job column. Add its quotes and invoices on the job page.',
        route: JOB_PAGE,
        open: '/job-register',
        access: COMMERCIAL_EDIT,
        targets: ['jr-quotes'],
        wayIn: { route: { method: 'GET', path: '/job-register' }, targets: ['jr-open-job'] },
      },
      {
        id: 'kashflow',
        title: 'Create it in KashFlow',
        text: 'From the job page, create the quote and then the project in KashFlow.',
        route: JOB_PAGE,
        access: COMMERCIAL_EDIT,
        targets: ['jr-kashflow'],
      },
      {
        id: 'won',
        title: 'Mark it won',
        text: 'Edit the job and mark it won. Its contract is made once it has a project number, and saving asks you for its Site Manager.',
        route: { method: 'GET', path: '/job-register/:uuid/edit' },
        access: COMMERCIAL_EDIT,
        targets: ['jr-won'],
        wayIn: { route: JOB_PAGE, targets: ['jr-edit-job'] },
      },
      {
        id: 'files',
        title: 'Use the job folder',
        text: 'Keep the job files in its folder: upload, rename and move them here.',
        route: { method: 'GET', path: '/job-register/:uuid/files' },
        access: COMMERCIAL_EDIT,
        targets: ['jr-files'],
        wayIn: { route: JOB_PAGE, targets: ['jr-files-open'] },
      },
      {
        id: 'import',
        title: 'Import the workbook',
        text: 'Import the Job Register workbook instead of adding jobs one by one.',
        route: { method: 'GET', path: '/job-register/import' },
        open: '/job-register/import',
        access: ADMIN_ONLY,
        targets: ['workbook-upload'],
        adminOnly: true,
      },
    ],
  },
  {
    id: 'statements',
    area: 'documents',
    title: 'Check a supplier statement',
    why: 'A supplier statement shows what they think we owe. Checking it catches missing or wrong purchase invoices.',
    done: 'The statement is marked reviewed.',
    steps: [
      {
        id: 'arrives',
        title: 'The statement arrives',
        text: 'The supplier emails it, and it lands in Paperless as a supplier statement. Nobody has to ask for it.',
        access: DOCUMENTS_EDIT,
        offApp: true,
      },
      {
        id: 'queue',
        title: 'Open the statement',
        text: 'Open the statement from the statements queue.',
        route: { method: 'GET', path: '/paperless/queues/:queue' },
        open: '/paperless/queues/statements',
        access: DOCUMENTS_EDIT,
        targets: ['queue-list'],
      },
      {
        id: 'compare',
        title: 'Read the comparison',
        text: 'Read the comparison: lines that matched, lines on the statement only (usually a missing purchase invoice), and lines in KashFlow only.',
        route: DOCUMENT_ENTRY,
        access: DOCUMENTS_EDIT,
        targets: ['statement-check'],
        wayIn: { route: { method: 'GET', path: '/paperless/queues/:queue' }, targets: ['queue-list'] },
      },
      {
        id: 'layout',
        title: 'Point out the columns',
        text: 'If the lines were not read, point out the columns once. This is remembered for that supplier.',
        route: DOCUMENT_ENTRY,
        access: DOCUMENTS_EDIT,
        targets: ['statement-layout'],
      },
      {
        id: 'reviewed',
        title: 'Mark it reviewed',
        text: 'Fix what differs, then press Mark reviewed. That takes it out of the queue and sends the statement email.',
        route: DOCUMENT_ENTRY,
        access: DOCUMENTS_EDIT,
        targets: ['statement-reviewed'],
      },
    ],
  },
];

export const TIPS = [
  {
    id: 'copy-day',
    path: '/weekly-sheet/:monday?',
    target: 'copy-day',
    text: 'Copy a day to repeat who is where, instead of filling it in again.',
    access: SITE_PLAN,
  },
  {
    id: 'copy-previous',
    path: '/weekly-flow/:year?/:week?',
    target: 'copy-previous',
    text: 'Copy last week to start this week from the same sites and people.',
    access: SITE_PLAN,
  },
];

export default { AREAS, JOBS, TIPS };
