/**
 * customiseConfig — the fixed vocabulary of Customise mode.
 *
 * Company owners shape the app in plain words. Everything they can pick from
 * lives here, in code: the kinds of detail they can add, the days a reminder
 * can run on, the gaps a reminder can look for, and the legal guardrails that
 * say what may be renamed but never hidden.
 *
 * Pure on purpose (no models, no database): the config service, the editor
 * and the tests all import it.
 */

// ── Details an owner can add ─────────────────────────────────────────────
// The words they choose from, in the order the picker shows them, and what
// each becomes underneath. Nobody ever sees `kind`.
export const DETAIL_TYPES = Object.freeze([
  { type: 'text', words: 'Some text', example: 'A gate code, a key safe number', kind: 'text', display: 'text', schemaType: 'String' },
  { type: 'date', words: 'A date', example: 'When the scaffold is due down', kind: 'date', display: 'date', schemaType: 'Date' },
  { type: 'person', words: 'A person', example: 'Who holds the keys', kind: 'ref', display: 'link', schemaType: 'ObjectId', ref: 'user' },
  { type: 'yesno', words: 'Yes or no', example: 'Parking on site?', kind: 'boolean', display: 'yesno', schemaType: 'Boolean' },
  { type: 'number', words: 'A number', example: 'Number of floors', kind: 'number', display: 'number', schemaType: 'Number' },
  { type: 'choice', words: 'One from a list', example: 'Access: front, rear or side', kind: 'enum', display: 'text', schemaType: 'String' },
]);
export const DETAIL_TYPE = Object.freeze(Object.fromEntries(DETAIL_TYPES.map((t) => [t.type, t])));

// Where a company's own details are stored on a record. One sub-document, so
// adding a detail never adds a column to anyone's schema.
export const CUSTOM_PATH = 'customDetails';

// ── Reminder sentences ───────────────────────────────────────────────────
// "When a [site] has no [site manager], remind [Office Manager] every [Monday]."
export const REMINDER_DAYS = Object.freeze([
  { value: 'day', words: 'every day' },
  { value: 'mon', words: 'every Monday', weekday: 1 },
  { value: 'tue', words: 'every Tuesday', weekday: 2 },
  { value: 'wed', words: 'every Wednesday', weekday: 3 },
  { value: 'thu', words: 'every Thursday', weekday: 4 },
  { value: 'fri', words: 'every Friday', weekday: 5 },
  { value: 'month', words: 'on the 1st of each month' },
]);
export const REMINDER_DAY = Object.freeze(Object.fromEntries(REMINDER_DAYS.map((d) => [d.value, d])));

/**
 * The things a reminder can watch, and which of them still matter: a finished
 * site or a sold van never needs reminding about. `live` is a fixed filter in
 * code, never something an owner writes. `name` says how a task names one.
 */
export const REMINDER_THINGS = Object.freeze({
  site: { live: { status: { $ne: 'Completed' } }, liveWords: 'that isn’t finished', name: (d) => d.title },
  employee: { live: { status: { $ne: 'inactive' } }, liveWords: 'still working here', name: (d) => d.name },
  vehicle: { live: { availabilityStatus: { $ne: 'Disposed' } }, liveWords: 'still on the fleet', name: (d) => d.registrationNumber },
  location: { live: {}, liveWords: '', name: (d) => d.name },
});

// ── Legal guardrails ─────────────────────────────────────────────────────
// What the law (or the audit trail) depends on. These can be renamed and
// moved, never hidden, switched off or changed in substance, and the editor
// says why in these words. `fields` and `sections` match a key or anything
// under it ('cdm' covers 'cdm.principalDesigner'); `all` covers the model.
export const GUARDRAILS = Object.freeze({
  site: {
    sections: ['cdm', 'emergency'],
    fields: ['cdm', 'emergency'],
    why: 'CDM 2015 makes the client, designers and contractors responsible for planning and recording health and safety on every construction site. These details are how the app shows you have done it, so they can be renamed or moved but not hidden.',
  },
  accidentReport: {
    all: true,
    why: 'The law requires accident book entries to be kept, complete, for at least three years (RIDDOR and the Social Security regulations). Nothing in them can be hidden; you can still rename things.',
  },
  auditLog: { all: true, why: 'The audit trail is the record of who changed what. Hiding any of it would make that record incomplete, so it can’t be changed.' },
  supplier: {
    fields: ['CISRate', 'CISNumber', 'IsSubcontractor', 'Subcontractor', 'WithholdingTaxRate', 'ApplyWithholdingTax', 'WithholdingTaxReferences', 'UTR', 'utr', 'verificationNumber'],
    why: 'HMRC’s Construction Industry Scheme needs these details to work out the right deduction and fill in your monthly return. They can be renamed but not hidden.',
  },
  purchase: {
    fields: ['CISRCNetAmount', 'CISRCVatAmount', 'IsCISReverseCharge', 'IsWhtDeductionToBeApplied', 'LineItems'],
    why: 'These are the figures the CIS deduction and the VAT reverse charge are worked out from. Hiding them would hide the sums HMRC can ask you to explain.',
  },
  payrollEntry: { all: true, why: 'Payroll figures are what HMRC is told. They can’t be hidden.' },
  payrollRun: { all: true, why: 'Payroll figures are what HMRC is told. They can’t be hidden.' },
  payrollSubmission: { all: true, why: 'Submissions to HMRC have to be kept exactly as sent.' },
  induction: { fields: ['kind', 'siteId', 'employeeId', 'subcontractorId', 'personName', 'date', 'topics', 'acknowledged', 'acknowledgedAt', 'acknowledgedBy'], why: 'CDM 2015 requires everyone on site to have a site induction, and this is the record of it.' },
  inspection: { all: true, why: 'Statutory inspections (scaffolds, excavations, lifting gear) have to be recorded in full and kept.' },
  healthSurveillance: { all: true, why: 'Health surveillance records must be kept for 40 years under COSHH and the noise and vibration regulations.' },
  trainingRecord: { fields: ['type', 'expiryDate', 'issuedDate', 'cardNumber'], why: 'Training expiry dates drive the reminders that keep people legal on site.' },
});

export const SYSTEM_WHY = 'The app needs this to keep records linked and its history straight, so it can’t be hidden.';
export const REQUIRED_WHY = 'Every record must have this, so it can’t be hidden. You can still rename it.';

/** Does `key` sit at or under one of `list`? */
export function under(key, list) {
  for (const p of list || []) {
    if (key === p || String(key).startsWith(`${p}.`)) return true;
  }
  return false;
}

/** Why this model's field may not be hidden, or '' when it may. */
export function fieldGuard(model, key) {
  const g = GUARDRAILS[model];
  if (g && (g.all || under(key, g.fields))) return g.why;
  return '';
}

/** Why this model's section may not be hidden, or '' when it may. */
export function sectionGuard(model, key) {
  const g = GUARDRAILS[model];
  if (g && (g.all || (g.sections || []).includes(key))) return g.why;
  return '';
}

// ── Plain words in, safe names out ───────────────────────────────────────

/** "Gate code" → "gateCode". The owner never sees it. */
export function codeName(words) {
  const parts = String(words || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6);
  if (!parts.length) return '';
  const name = parts
    .map((p, i) => (i === 0 ? p.toLowerCase() : p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()))
    .join('');
  return /^[a-z]/.test(name) ? name.slice(0, 40) : `d${name}`.slice(0, 40);
}

/** "Jobs" → "jobs"; '' when nothing usable is left. */
export function pathWord(words) {
  return String(words || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

/** Labels are short plain text: trimmed, single-line, at most 60 characters. */
export function cleanLabel(v, max = 60) {
  const s = String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || s.length > max) return null;
  if (/[<>{}]/.test(s)) return null;
  return s;
}

// Path words no company can take: the app's own top-level pages.
export const RESERVED_PATHS = Object.freeze(new Set([
  'admin', 'api', 'settings', 'setup', 'login', 'logout', 'register', 'help', 'search', 'tasks',
  'home', 'overview', 'overviews', 'customise', 'public', 'css', 'js', 'img', 'images', 'fonts',
  'uploads', 'files', 'file', 'sso', 'auth', '2fa', 'healthz', 'health', 'logs', 'jobs-admin',
  'user', 'users', 'profile', 'account', 'notifications', 'sitemap', 'privacy', 'terms', 'legal',
  'new', 'edit', 'delete', 'create', 'read', 'update', 'section', 'manifest.json', 'favicon.ico',
]));

export default {
  DETAIL_TYPES, DETAIL_TYPE, CUSTOM_PATH, REMINDER_DAYS, REMINDER_DAY, REMINDER_THINGS, GUARDRAILS,
  SYSTEM_WHY, REQUIRED_WHY, under, fieldGuard, sectionGuard, codeName, pathWord, cleanLabel, RESERVED_PATHS,
};
