/**
 * Company calendar sources: every kind of dated record the calendar shows.
 *
 * Each source is read through scopeQuery(req, model, 'r'), so a viewer only
 * ever sees records they could already open. The one exception is
 * `public: true` (company holidays), shown to everyone who works the days.
 *
 *   key          unique id
 *   kind         filter chip: people | sites | fleet | due
 *   model        INTERNAL model name, as scopeQuery knows it
 *   start / end  date paths; no end = a single day; `span` = days from start
 *   extraFilter  added to the query
 *   person       { employee, subcontractor } paths naming who it is about
 *   people       { employees, subcontractors } array paths: one entry per person
 *   leave        { attendanceType } — leave that may be shown as "Away"
 *   openEnd      'range' | 'expectedReturnDate' — what a missing end means
 *   openWhile    { field: valuesThatEnd } — with openEnd 'range', a missing end
 *                only means "still going" while field is not one of these
 *   label(rec, ctx)  the entry's text; ctx.person(rec), ctx.site(id), ctx.vehicle(id)
 *   tone         colour token for the view
 *   adminOnly    no role is granted the model; only admins will see it
 *
 * Adding a source: one entry here. tests/calendarSources.test.js checks the
 * model and date paths exist.
 */

const typeWord = (s) => String(s || '').replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const who = (rec, ctx) => ctx.person(rec) || 'Someone';

const ATTENDANCE_WORDS = { holiday: 'Holiday', sick: 'Off sick', leave: 'Leave', off: 'Off', training: 'Training' };

const SOURCES = [
  // ── People ──────────────────────────────────────────────────────────
  {
    key: 'holidayRequest', kind: 'people', model: 'holidayRequest',
    start: 'startDate', end: 'endDate',
    extraFilter: { status: { $in: ['approved', 'pending'] } },
    person: { employee: 'employeeId' },
    leave: { attendanceType: 'holiday' },
    label: (r, ctx) => `${who(r, ctx)} – Holiday${r.status === 'pending' ? ' (pending)' : ''}`,
    tone: 'green',
  },
  {
    key: 'absenceRecord', kind: 'people', model: 'absenceRecord',
    start: 'startDate', end: 'endDate', openEnd: 'range',
    person: { employee: 'employeeId' },
    leave: { attendanceType: 'sick' },
    label: (r, ctx) => `${who(r, ctx)} – Off sick`,
    tone: 'red',
  },
  {
    key: 'familyLeave', kind: 'people', model: 'familyLeave',
    start: 'startDate', end: 'endDate', openEnd: 'expectedReturnDate',
    person: { employee: 'employeeId' },
    leave: { attendanceType: 'leave' },
    label: (r, ctx) => `${who(r, ctx)} – ${typeWord(r.type)} leave`,
    tone: 'purple',
  },
  {
    key: 'holidayCustom', kind: 'people', model: 'holidayCustom',
    start: 'date', public: true,
    label: (r) => r.title || 'Company holiday',
    tone: 'amber',
  },
  {
    key: 'attendance', kind: 'people', model: 'attendance',
    start: 'date',
    extraFilter: { status: { $ne: 'rejected' } },
    person: { employee: 'employeeId', subcontractor: 'subcontractorId' },
    label: (r, ctx) => {
      const word = ATTENDANCE_WORDS[r.type];
      if (word) return `${who(r, ctx)} – ${word}`;
      const where = ctx.site(r.siteId);
      return `${who(r, ctx)}${where ? ` – ${where}` : ''}${r.status === 'planned' ? ' (planned)' : ''}`;
    },
    tone: 'blue',
  },
  {
    key: 'assignment', kind: 'people', model: 'assignment',
    start: 'weekStart', span: 7,
    people: { employees: 'assignedEmployees', subcontractors: 'assignedSubcontractors' },
    label: (r, ctx) => `${who(r, ctx)} – ${ctx.site(r.siteId) || 'Assigned'}`,
    tone: 'sky',
  },

  // ── Sites ───────────────────────────────────────────────────────────
  {
    key: 'site', kind: 'sites', model: 'site',
    start: 'startDate', end: 'endDate', openEnd: 'range', openWhile: { status: ['Completed'] },
    label: (r) => `${r.title || 'Site'}`,
    tone: 'teal',
  },
  {
    key: 'site-f10', kind: 'sites', model: 'site',
    start: 'cdm.f10Date',
    label: (r) => `F10 – ${r.title || 'Site'}`,
    tone: 'teal',
  },

  // ── Fleet ───────────────────────────────────────────────────────────
  {
    key: 'vehicleDeployment', kind: 'fleet', model: 'vehicleDeployment',
    start: 'date',
    person: { employee: 'driverEmployeeId', subcontractor: 'driverSubcontractorId' },
    label: (r, ctx) => `${ctx.vehicle(r.vehicleId) || 'Vehicle'}${ctx.person(r) ? ` – ${ctx.person(r)}` : ''}`,
    tone: 'slate',
  },

  // ── Due dates ───────────────────────────────────────────────────────
  ...[
    ['vehicle-insurance', 'insuranceExpiryDate', 'Insurance due'],
    ['vehicle-mot', 'motExpiryDate', 'MOT due'],
    ['vehicle-tax', 'roadTaxExpiryDate', 'Road tax due'],
    ['vehicle-service', 'nextServiceDueDate', 'Service due'],
  ].map(([key, start, word]) => ({
    key, kind: 'due', model: 'vehicle', start,
    label: (r) => `${word} – ${r.registrationNumber || 'vehicle'}`,
    tone: 'orange',
  })),
  {
    key: 'trainingRecord', kind: 'due', model: 'trainingRecord',
    start: 'expiryDate',
    person: { employee: 'employeeId', subcontractor: 'subcontractorId' },
    label: (r, ctx) => `${r.title || typeWord(r.type)} expires – ${who(r, ctx)}`,
    tone: 'orange',
  },
  {
    key: 'induction', kind: 'due', model: 'induction',
    start: 'expiryDate',
    person: { employee: 'employeeId', subcontractor: 'subcontractorId' },
    label: (r, ctx) => `Induction expires – ${who(r, ctx)}`,
    tone: 'orange',
  },
  {
    key: 'employeeReview', kind: 'due', model: 'employeeReview',
    start: 'nextReviewDate',
    person: { employee: 'employeeId' },
    label: (r, ctx) => `Review due – ${who(r, ctx)}`,
    tone: 'orange',
  },
  {
    key: 'healthSurveillance', kind: 'due', model: 'healthSurveillance',
    start: 'nextDueDate',
    person: { employee: 'employeeId' },
    label: (r, ctx) => `Health check due – ${who(r, ctx)}`,
    tone: 'orange',
  },
  {
    key: 'rams', kind: 'due', model: 'rams',
    start: 'reviewDate',
    label: (r) => `RAMS review – ${r.title || r.reference || 'RAMS'}`,
    tone: 'orange',
  },
  {
    key: 'policyDocument', kind: 'due', model: 'policyDocument',
    start: 'reviewDate', adminOnly: true, // no role is granted policies; admins only
    label: (r) => `Policy review – ${r.title || 'policy'}`,
    tone: 'orange',
  },
  {
    key: 'gdprRequest', kind: 'due', model: 'gdprRequest', adminOnly: true, // GDPR requests are admin-only
    start: 'deadline',
    extraFilter: { status: { $nin: ['completed', 'rejected', 'withdrawn'] } },
    label: (r) => `GDPR request deadline – ${typeWord(r.type)}`,
    tone: 'orange',
  },
  {
    key: 'task', kind: 'due', model: 'task',
    start: 'dueDate',
    extraFilter: { completed: { $ne: true } },
    label: (r) => `Task – ${r.title || 'task'}`,
    tone: 'orange',
  },
];

export default SOURCES;

// Bar colours by tone. Written out in full so Tailwind keeps them.
// Away is grey whatever the reason; pending entries add a dashed border.
export const TONE_CLASSES = {
  green: 'bg-green-100 text-green-800 border-green-200 dark:bg-green-900/40 dark:text-green-300 dark:border-green-700',
  red: 'bg-red-100 text-red-800 border-red-200 dark:bg-red-900/40 dark:text-red-300 dark:border-red-700',
  purple: 'bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-900/40 dark:text-purple-300 dark:border-purple-700',
  amber: 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/40 dark:text-amber-300 dark:border-amber-700',
  blue: 'bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-900/40 dark:text-blue-300 dark:border-blue-700',
  sky: 'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-900/40 dark:text-sky-300 dark:border-sky-700',
  teal: 'bg-teal-100 text-teal-800 border-teal-200 dark:bg-teal-900/40 dark:text-teal-300 dark:border-teal-700',
  slate: 'bg-slate-100 text-slate-800 border-slate-200 dark:bg-slate-900/40 dark:text-slate-300 dark:border-slate-700',
  orange: 'bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-900/40 dark:text-orange-300 dark:border-orange-700',
  away: 'bg-gray-100 text-gray-600 border-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-700',
};

export const KIND_LABELS = { people: 'People', sites: 'Sites', fleet: 'Fleet', due: 'Due dates' };
