/**
 * CDM 2015 on a site: five answers → our role, whether the project is
 * notifiable, and the documents that are due. Pure functions, no database.
 *
 * The rules (Construction (Design and Management) Regulations 2015):
 *  • More than one contractor → the client appoints a principal designer and
 *    a principal contractor in writing (reg 5). One contractor → we are the
 *    sole contractor.
 *  • A domestic client's duties pass to the contractor (one contractor) or
 *    the principal contractor (more than one) (reg 7).
 *  • Notifiable (reg 6): more than 30 working days with more than 20 workers
 *    at the same time, or more than 500 person-days. The client notifies HSE
 *    on an F10 before the construction phase starts; the notice is displayed
 *    on site.
 *  • Every project has a construction phase plan (reg 12 / 15), written by
 *    the principal contractor or the sole contractor.
 *  • More than one contractor → a health and safety file (reg 12), prepared
 *    by the principal designer.
 *  • Welfare (Schedule 2) and site inductions on every project.
 *  • Doing design work brings designer duties (reg 9).
 */

export const CLIENT_TYPES = ['commercial', 'domestic'];
export const CONTRACTOR_COUNTS = ['one', 'more'];
export const PARTIES = ['us', 'other', 'none'];
export const DOC_STATUSES = ['To do', 'Requested', 'Done', 'Not needed'];

export const DOC_KEYS = [
  'pci', 'cpp', 'appointments', 'f10', 'welfare', 'induction', 'ramsToPc', 'hsFile', 'design',
];

export const ROLE_LABELS = {
  sole: 'Sole contractor',
  principal: 'Principal contractor',
  contractor: 'Contractor',
  undecided: 'Not decided yet',
};

const NOTIFY_DAYS = 30;
const NOTIFY_WORKERS = 20;
const NOTIFY_PERSON_DAYS = 500;

const has = (v) => v !== undefined && v !== null && v !== '';
const num = (v) => (has(v) && Number.isFinite(Number(v)) ? Number(v) : null);

/** The questions still unanswered, by label. */
export function missingAnswers(cdm = {}) {
  const missing = [];
  if (!CLIENT_TYPES.includes(cdm.clientType)) missing.push('Is the client domestic or commercial?');
  if (!CONTRACTOR_COUNTS.includes(cdm.contractors)) missing.push('How many contractors will work on the project?');
  if (cdm.contractors === 'more' && !PARTIES.includes(cdm.principalContractor)) missing.push('Who is the principal contractor?');
  if (num(cdm.durationDays) === null) missing.push('How many working days will the work last?');
  if (num(cdm.peakWorkers) === null) missing.push('How many people at most on site at once?');
  if (typeof cdm.weDesign !== 'boolean') missing.push('Are we doing any design work?');
  return missing;
}

/**
 * Notifiable or not. Person-days are taken from the answer when given,
 * otherwise estimated as duration × peak (the most it could be).
 * @returns {{ notifiable: boolean|null, reason: string, estimated: boolean }}
 */
export function notifiability(cdm = {}) {
  const days = num(cdm.durationDays);
  const peak = num(cdm.peakWorkers);
  const given = num(cdm.personDays);
  if (days === null || peak === null) return { notifiable: null, reason: 'Answer the duration and workforce questions.', estimated: false };
  const personDays = given ?? days * peak;
  const estimated = given === null;
  if (days > NOTIFY_DAYS && peak > NOTIFY_WORKERS) {
    return { notifiable: true, reason: `More than ${NOTIFY_DAYS} working days with more than ${NOTIFY_WORKERS} people on site at once.`, estimated: false };
  }
  if (personDays > NOTIFY_PERSON_DAYS) {
    return {
      notifiable: true,
      reason: estimated
        ? `Up to ${personDays} person-days (${days} days × ${peak} people), over ${NOTIFY_PERSON_DAYS}. Enter the expected person-days if it will be fewer.`
        : `${personDays} person-days, over ${NOTIFY_PERSON_DAYS}.`,
      estimated,
    };
  }
  return { notifiable: false, reason: `Not over ${NOTIFY_DAYS} days with over ${NOTIFY_WORKERS} people, and not over ${NOTIFY_PERSON_DAYS} person-days.`, estimated };
}

/** Our role on the project. */
export function roleOf(cdm = {}) {
  if (cdm.contractors === 'one') return 'sole';
  if (cdm.contractors === 'more') {
    if (cdm.principalContractor === 'us') return 'principal';
    if (cdm.principalContractor === 'other') return 'contractor';
  }
  return 'undecided';
}

const savedDoc = (cdm, key) => (Array.isArray(cdm.documents) ? cdm.documents.find((d) => d && d.key === key) : null) || {};

/**
 * The full picture for a site's CDM section.
 * @param {Object} cdm   site.cdm (may be empty)
 * @returns {{ complete, missing, role, roleLabel, weHoldClientDuties, notifiable, notifiableReason, notifier,
 *             duties: string[], warnings: string[], documents: Array<{key,label,by,why,status,date,notes,open}> }}
 */
export function assessCdm(cdm = {}) {
  cdm = cdm || {};
  const missing = missingAnswers(cdm);
  const role = roleOf(cdm);
  const more = cdm.contractors === 'more';
  const domestic = cdm.clientType === 'domestic';
  const weLead = role === 'sole' || role === 'principal';
  const weHoldClientDuties = domestic && weLead;
  const { notifiable, reason } = notifiability(cdm);
  const pcName = cdm.principalContractorName || 'the principal contractor';
  const pdName = cdm.principalDesignerName || 'the principal designer';

  let notifier = null;
  if (notifiable) {
    if (!domestic) notifier = 'The client';
    else if (weLead) notifier = 'Us (we hold the domestic client\'s duties)';
    else if (role === 'contractor') notifier = `${pcName} (holds the domestic client's duties)`;
    else notifier = 'Whoever is appointed principal contractor';
  }

  const duties = [];
  if (role === 'sole') duties.push('Plan, manage and monitor the work, and write the construction phase plan (reg 15).');
  if (role === 'principal') duties.push('Write the construction phase plan, coordinate the other contractors, run site inductions and provide welfare (regs 12-14).');
  if (role === 'contractor') duties.push(`Follow ${pcName}'s construction phase plan, give them our RAMS, and cooperate with them (reg 15).`);
  if (weHoldClientDuties) duties.push('Carry the domestic client\'s duties too, including giving pre-construction information and, if notifiable, the F10 (reg 7).');
  if (cdm.weDesign === true) duties.push('As a designer, design out or reduce foreseeable risks and pass on what others need to know (reg 9).');

  const warnings = [];
  if (more && cdm.principalContractor === 'none') {
    warnings.push(domestic
      ? 'No principal contractor appointed. For a domestic client, the contractor in control of the construction phase takes that role until one is appointed in writing (reg 7).'
      : 'No principal contractor appointed. The client must appoint one in writing; until then the client carries those duties (reg 5).');
  }
  if (more && !has(cdm.principalDesignerName)) {
    warnings.push('With more than one contractor a principal designer must be appointed in writing. Record who it is.');
  }
  if (notifiable && !has(cdm.f10Reference)) {
    warnings.push('The project is notifiable and no F10 reference is recorded. It must reach HSE before the construction phase starts.');
  }

  const DEFS = [
    {
      key: 'pci', label: 'Pre-construction information', always: true,
      by: weHoldClientDuties ? 'Us, gathered from the householder' : 'The client',
      why: 'Asbestos survey, drawings, services and known hazards (reg 4).',
    },
    {
      key: 'cpp', label: 'Construction phase plan', always: true,
      by: weLead ? 'Us' : role === 'contractor' ? `${pcName} (we receive a copy)` : 'The principal contractor',
      why: 'Every project needs one before work starts (reg 12 / 15).',
    },
    {
      key: 'appointments', label: 'Written appointments of principal designer and contractor', when: more,
      by: weHoldClientDuties ? 'Us' : 'The client',
      why: 'More than one contractor (reg 5).',
    },
    {
      key: 'f10', label: 'F10 notice to HSE, displayed on site', when: notifiable === true,
      by: notifier || 'The client',
      why: 'The project is notifiable (reg 6).',
    },
    {
      key: 'welfare', label: 'Welfare facilities arranged', always: true,
      by: weLead ? 'Us' : `${pcName}`,
      why: 'Toilets, washing, drinking water and a rest area (Schedule 2).',
    },
    {
      key: 'induction', label: 'Site induction for everyone on site', always: true,
      by: weLead ? 'Us' : `${pcName}, with us making sure our people attend`,
      why: 'Regs 13 and 15.',
    },
    {
      key: 'ramsToPc', label: 'Our RAMS given to the principal contractor', when: role === 'contractor',
      by: 'Us', why: 'They need our risk information for their plan (reg 15).',
    },
    {
      key: 'hsFile', label: 'Health and safety file contribution at handover', when: more,
      by: role === 'principal' ? `Us, passing information to ${pdName}` : `${pdName}`,
      why: 'More than one contractor (reg 12).',
    },
    {
      key: 'design', label: 'Design risk information passed on', when: cdm.weDesign === true,
      by: 'Us', why: 'We are doing design work (reg 9).',
    },
  ];

  const documents = DEFS.filter((d) => d.always || d.when).map((d) => {
    const saved = savedDoc(cdm, d.key);
    const status = DOC_STATUSES.includes(saved.status) ? saved.status : 'To do';
    return {
      key: d.key, label: d.label, by: d.by, why: d.why,
      status, date: saved.date || null, notes: saved.notes || '',
      open: status === 'To do' || status === 'Requested',
    };
  });

  return {
    complete: missing.length === 0,
    missing,
    role,
    roleLabel: ROLE_LABELS[role],
    weHoldClientDuties,
    notifiable,
    notifiableReason: reason,
    notifier,
    duties,
    warnings,
    documents,
  };
}

/** True once any question has been answered (the section has been started). */
export const cdmStarted = (cdm) => Boolean(cdm && (cdm.clientType || cdm.contractors || has(cdm.durationDays) || typeof cdm.weDesign === 'boolean'));

/** A yyyy-MM-dd date as UTC midnight, or null: 2026-02-30 is refused, not rolled into March. */
function strictDate(v) {
  const str = String(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
  const d = new Date(`${str}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str ? d : null;
}

/**
 * The site's CDM answers from a submitted form, or { error }. Documents are
 * kept for every key the form sent, so a document that drops out of the list
 * (e.g. the F10 once not notifiable) keeps its status if it comes back.
 */
export function parseCdmForm(body = {}, previous = {}) {
  const pick = (v, list) => (list.includes(v) ? v : null);
  const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : '');
  const whole = (v, label) => {
    if (!has(v)) return { value: null };
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 100000) return { error: `${label} must be a whole number.` };
    return { value: n };
  };

  const durationDays = whole(body.durationDays, 'Working days');
  const peakWorkers = whole(body.peakWorkers, 'People on site at once');
  const personDays = whole(body.personDays, 'Person-days');
  const err = durationDays.error || peakWorkers.error || personDays.error;
  if (err) return { error: err };

  let f10Date = null;
  if (has(body.f10Date)) {
    f10Date = strictDate(body.f10Date);
    if (!f10Date) return { error: 'The F10 date is not a valid date.' };
  }

  const contractors = pick(body.contractors, CONTRACTOR_COUNTS);
  const cdm = {
    clientType: pick(body.clientType, CLIENT_TYPES),
    contractors,
    principalContractor: contractors === 'more' ? pick(body.principalContractor, PARTIES) : null,
    principalContractorName: contractors === 'more' && body.principalContractor === 'other' ? text(body.principalContractorName, 120) : '',
    principalDesignerName: contractors === 'more' ? text(body.principalDesignerName, 120) : '',
    durationDays: durationDays.value,
    peakWorkers: peakWorkers.value,
    personDays: personDays.value,
    weDesign: body.weDesign === 'yes' ? true : body.weDesign === 'no' ? false : null,
    f10Reference: text(body.f10Reference, 60),
    f10Date,
    notes: text(body.notes, 2000),
  };

  const byKey = new Map((Array.isArray(previous.documents) ? previous.documents : []).filter((d) => d && d.key).map((d) => [d.key, d]));
  for (const key of DOC_KEYS) {
    const status = body[`doc_${key}_status`];
    if (status === undefined) continue;
    let date = null;
    const rawDate = body[`doc_${key}_date`];
    if (has(rawDate)) {
      date = strictDate(rawDate);
      if (!date) return { error: 'A document date is not a valid date.' };
    }
    byKey.set(key, {
      key,
      status: DOC_STATUSES.includes(status) ? status : 'To do',
      date,
      notes: text(body[`doc_${key}_notes`], 300),
    });
  }
  cdm.documents = [...byKey.values()];
  return { cdm };
}

export default { assessCdm, missingAnswers, notifiability, roleOf, parseCdmForm, cdmStarted, ROLE_LABELS, DOC_STATUSES };
