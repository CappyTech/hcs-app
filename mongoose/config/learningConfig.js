/**
 * learningConfig — the jobs the /learning pages teach, step by step.
 *
 * Each step is tied to a real GET route (its `route.path` is the sitemap
 * pattern, `open` the link actually followed). `roles` are base role names
 * from docs/sitemap.json (no `+values`), narrowed to the people who do that
 * step; admin always sees every step. `targets` name `data-learn` markers on
 * the page. `offApp` steps happen outside the app and are never guided.
 *
 * Read by mongoose/services/learningService.js. Job text must carry no
 * business data (names, amounts, invoice numbers). Job ids must not be a
 * reserved /learning segment: guide, mode, step, stop, tips.
 */

const WEEKLY_FLOW = { method: 'GET', path: '/weekly-flow/:year?/:week?' };
const JOB_PAGE = { method: 'GET', path: '/job-register/:uuid' };
const DOCUMENT_ENTRY = { method: 'GET', path: '/paperless/ocr/:paperlessId/entry' };

// Who does what, from the routes each step's actions post to.
const PLANNERS = ['admin', 'accountant', 'director', 'contractsManager'];
const NOT_ATTENDED = ['admin', 'director', 'contractsManager'];
const APPROVERS = ['admin', 'director', 'contractsManager'];
const PAYROLL_VIEW = ['admin', 'accountant', 'director', 'payrollHr'];
const COMMERCIAL_EDIT = ['admin', 'director', 'contractsManager', 'quantitySurveyor'];
const DOCUMENTS_EDIT = ['admin', 'director', 'officeManager'];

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
        roles: PLANNERS,
        targets: ['weekly-sheet-grid', 'weekly-sheet-add-person'],
      },
      {
        id: 'sites-and-people',
        title: 'Check the sites and people',
        text: 'Check the sites running this week and who is on each (flow steps 1 and 2). Copy last week where it helps.',
        route: WEEKLY_FLOW,
        open: '/weekly-flow',
        roles: PLANNERS,
        targets: ['flow-sites', 'flow-assignments'],
      },
      {
        id: 'confirm-days',
        title: 'Confirm each day',
        text: 'Once a planned day has come, confirm your own day. A site manager marks a day not attended when someone did not turn up.',
        route: { method: 'GET', path: '/daily/:date?' },
        open: '/daily',
        roles: ['employee', 'subcontractor', ...NOT_ATTENDED],
        targets: ['daily-confirm'],
      },
      {
        id: 'days-worked',
        title: 'Check the days worked',
        text: 'Check the days worked for the week (flow step 3) and correct anything that is wrong.',
        route: WEEKLY_FLOW,
        open: '/weekly-flow',
        roles: PLANNERS,
        targets: ['flow-days'],
      },
      {
        id: 'approve',
        title: 'Approve the week',
        text: 'Approve the week (flow step 4). It has two stages: the Site Manager approves their own sites, then a contracts manager gives final approval. An admin approves in one step.',
        route: WEEKLY_FLOW,
        open: '/weekly-flow',
        roles: APPROVERS,
        targets: ['flow-approve'],
      },
      {
        id: 'staffology',
        title: 'Compare with Staffology',
        text: 'Compare the week with the open Staffology pay run. Use Pull from Staffology to fetch the latest run first.',
        route: WEEKLY_FLOW,
        open: '/weekly-flow',
        roles: PAYROLL_VIEW,
        targets: ['flow-staffology'],
        needs: 'staffologyMode',
      },
      {
        id: 'import',
        title: 'Import a workbook',
        text: 'Import a weekly attendance workbook instead of typing the week in.',
        route: { method: 'GET', path: '/weekly-sheet/import' },
        open: '/weekly-sheet/import',
        roles: ['admin'],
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
        roles: COMMERCIAL_EDIT,
        targets: ['jr-add'],
      },
      {
        id: 'link-client',
        title: 'Link the client',
        text: 'Link the client to a KashFlow customer, so quotes and projects go to the right account.',
        route: { method: 'GET', path: '/job-register/link-clients' },
        open: '/job-register/link-clients',
        roles: COMMERCIAL_EDIT,
        targets: ['jr-link-clients'],
      },
      {
        id: 'open-job',
        title: 'Open the job',
        text: 'Open the job from the list. Add its quotes and invoices on the job page.',
        route: JOB_PAGE,
        open: '/job-register',
        roles: COMMERCIAL_EDIT,
        targets: ['jr-quotes'],
      },
      {
        id: 'kashflow',
        title: 'Create it in KashFlow',
        text: 'From the job page, create the quote and then the project in KashFlow.',
        route: JOB_PAGE,
        roles: COMMERCIAL_EDIT,
        targets: ['jr-kashflow'],
      },
      {
        id: 'won',
        title: 'Mark it won',
        text: 'Edit the job and mark it won. Its contract is made once it has a project number, and saving asks you for its Site Manager.',
        route: { method: 'GET', path: '/job-register/:uuid/edit' },
        roles: COMMERCIAL_EDIT,
        targets: ['jr-won'],
      },
      {
        id: 'files',
        title: 'Use the job folder',
        text: 'Keep the job files in its folder: upload, rename and move them here.',
        route: { method: 'GET', path: '/job-register/:uuid/files' },
        roles: COMMERCIAL_EDIT,
      },
      {
        id: 'import',
        title: 'Import the workbook',
        text: 'Import the Job Register workbook instead of adding jobs one by one.',
        route: { method: 'GET', path: '/job-register/import' },
        open: '/job-register/import',
        roles: ['admin'],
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
        roles: DOCUMENTS_EDIT,
        offApp: true,
      },
      {
        id: 'queue',
        title: 'Open the statement',
        text: 'Open the statement from the statements queue.',
        route: { method: 'GET', path: '/paperless/queues/:queue' },
        open: '/paperless/queues/statements',
        roles: DOCUMENTS_EDIT,
        targets: ['queue-list'],
      },
      {
        id: 'compare',
        title: 'Read the comparison',
        text: 'Read the comparison: lines that matched, lines on the statement only (usually a missing purchase invoice), and lines in KashFlow only.',
        route: DOCUMENT_ENTRY,
        roles: DOCUMENTS_EDIT,
        targets: ['statement-check'],
      },
      {
        id: 'layout',
        title: 'Point out the columns',
        text: 'If the lines were not read, point out the columns once. This is remembered for that supplier.',
        route: DOCUMENT_ENTRY,
        roles: DOCUMENTS_EDIT,
        targets: ['statement-layout'],
      },
      {
        id: 'reviewed',
        title: 'Mark it reviewed',
        text: 'Fix what differs, then press Mark reviewed. That takes it out of the queue and sends the statement email.',
        route: DOCUMENT_ENTRY,
        roles: DOCUMENTS_EDIT,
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
    roles: PLANNERS,
  },
  {
    id: 'copy-previous',
    path: '/weekly-flow/:year?/:week?',
    target: 'copy-previous',
    text: 'Copy last week to start this week from the same sites and people.',
    roles: PLANNERS,
  },
];

export default { AREAS, JOBS, TIPS };
