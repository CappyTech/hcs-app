import mdb from './mongooseDatabaseService.js';
import projectScope from './projectScopeService.js';

/**
 * The people part of a printed RAMS (Part F) and its briefing status.
 *
 * People come from the site's planned attendance (assignments in the usual
 * window: four weeks back, one week ahead) and from briefings that named a
 * subcontractor's operative. Each person's cards come from their training
 * records: the training the RAMS's tasks need is flagged when missing,
 * expired or never checked, and any card they hold that has expired is
 * flagged too. Everything here but loadPeople is pure, for the tests.
 */

/** Cards that get someone on site (shown for everyone, flagged when none). */
export const SITE_CARDS = ['CSCS card', 'CPCS card', 'NPORS card', 'CISRS card', 'ECS card'];
export const FIRST_AID = ['First Aid at Work', 'Emergency First Aid at Work'];

const uniq = (a) => [...new Set(a.filter(Boolean))];
const id = (v) => (v && v._id ? String(v._id) : v ? String(v) : '');
const fold = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
const ukDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { timeZone: 'Europe/London' }) : '');

/** The training every task on the RAMS needs. */
export const requiredTraining = (tasks = []) => uniq(tasks.flatMap((t) => t.requiredTraining || []));

/**
 * The key a briefing or training record belongs to: e:<employee>,
 * s:<firm> for the firm itself, s:<firm>:<name> for a named operative.
 */
export function personKey({ employeeId, subcontractorId, personName }) {
  if (employeeId) return `e:${id(employeeId)}`;
  if (!subcontractorId) return '';
  const name = fold(personName);
  return name ? `s:${id(subcontractorId)}:${name}` : `s:${id(subcontractorId)}`;
}

/** 'ok' | 'expired' | 'unchecked' for one training record. */
export function cardState(record, now = new Date()) {
  if (record.expiryDate && new Date(record.expiryDate) < now) return 'expired';
  if (!record.checkedDate) return 'unchecked';
  return 'ok';
}

const RANK = { ok: 0, unchecked: 1, expired: 2 };

/**
 * One person's cards against what the RAMS needs.
 * @returns {{ cards: Array, problems: string[], firstAider: boolean }}
 */
export function checkCards(records = [], required = [], now = new Date()) {
  const withState = records.map((r) => ({
    type: r.type, title: r.title || '', cardNumber: r.cardNumber || '', expiryDate: r.expiryDate || null,
    state: cardState(r, now),
  }));
  const best = (type) => withState.filter((c) => c.type === type).sort((a, b) => RANK[a.state] - RANK[b.state])[0];
  const problems = [];
  for (const type of required) {
    const c = best(type);
    if (!c) problems.push(`No ${type} on record`);
    else if (c.state === 'expired') problems.push(`${type} expired ${ukDate(c.expiryDate)}`);
    else if (c.state === 'unchecked') problems.push(`${type} not checked`);
  }
  if (!SITE_CARDS.some((t) => best(t))) problems.push('No site card on record');
  for (const c of withState) {
    if (c.state === 'expired' && !required.includes(c.type) && best(c.type) === c) problems.push(`${c.type} expired ${ukDate(c.expiryDate)}`);
  }
  const shown = new Set([...required, ...SITE_CARDS, ...FIRST_AID]);
  return {
    cards: withState.filter((c) => shown.has(c.type)),
    problems,
    firstAider: FIRST_AID.some((t) => best(t)?.state === 'ok'),
  };
}

/** The training records belonging to a person key. */
function recordsFor(key, records) {
  return records.filter((r) => personKey(r) === key);
}

/**
 * Everyone on the RAMS, with their cards and whether they signed the
 * current version.
 * @param {Object} p
 * @param {Array} p.assignments   assignments with assignedEmployees / assignedSubcontractors populated
 * @param {Array} p.briefings     ramsBriefing rows for this RAMS
 * @param {Array} p.records       training records of those people
 * @param {Object} p.rams         { version, tasks }
 * @param {Map}   [p.firmNames]   subcontractor id → name, for operatives
 */
export function planPeople({ assignments = [], briefings = [], records = [], rams = {}, firmNames = new Map(), now = new Date() }) {
  const people = new Map();
  const add = (key, name, kind, firm = '') => {
    if (key && !people.has(key)) people.set(key, { key, name, kind, firm });
  };
  for (const a of assignments) {
    for (const e of a.assignedEmployees || []) if (e?._id) add(`e:${e._id}`, e.name || 'Employee', 'employee');
    for (const s of a.assignedSubcontractors || []) if (s?._id) add(`s:${s._id}`, s.Name || s.name || 'Subcontractor', 'subcontractor');
  }
  // Someone briefed but no longer planned still belongs on the record.
  for (const b of briefings) {
    if (b.employeeId) {
      add(personKey(b), b.employeeId.name || 'Employee', 'employee');
    } else if (b.subcontractorId) {
      const firm = firmNames.get(id(b.subcontractorId)) || people.get(`s:${id(b.subcontractorId)}`)?.name || 'Subcontractor';
      if (fold(b.personName)) add(personKey(b), String(b.personName).trim(), 'operative', firm);
      else add(personKey(b), firm, 'subcontractor');
    }
  }
  const version = rams.version || 1;
  const required = requiredTraining(rams.tasks || []);
  const out = [...people.values()].map((p) => {
    const mine = briefings.filter((b) => personKey(b) === p.key).sort((a, b) => new Date(b.date) - new Date(a.date));
    const current = mine.find((b) => (b.ramsVersion || 1) === version);
    return {
      ...p,
      ...checkCards(recordsFor(p.key, records), required, now),
      signed: current ? current.date : null,
      // Confirmed on their own phone (worker sign-off), on any row for this version.
      confirmed: mine.find((b) => (b.ramsVersion || 1) === version && b.confirmedAt)?.confirmedAt || null,
      signedOlder: !current && mine.length ? (mine[0].ramsVersion || 1) : null,
    };
  });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * This RAMS and the versions it replaced, newest first, so briefings on an
 * earlier version show who needs briefing again.
 */
export async function versionIds(rams, db = mdb, max = 20) {
  const ids = [rams._id];
  let prev = rams.supersedes;
  while (prev && ids.length < max && !ids.some((i) => String(i) === String(prev))) {
    ids.push(prev);
    const doc = await db.INTERNAL.rams.findById(prev).select('supersedes').lean();
    prev = doc?.supersedes || null;
  }
  return ids;
}

/** People who haven't signed the current version. */
export const unsignedPeople = (people = []) => people.filter((p) => !p.signed);

/**
 * Load Part F for a RAMS: its site's planned people, briefings and cards.
 * @returns {Promise<{ people: Array, required: string[], firstAiders: string[] }>}
 */
export async function loadPeople(rams, now = new Date(), db = mdb) {
  const [assignments, briefings] = await Promise.all([
    db.INTERNAL.assignment
      .find({
        siteId: rams.siteId,
        weekStart: {
          $gte: new Date(now.getTime() - projectScope.PEOPLE_WINDOW_BACK),
          $lte: new Date(now.getTime() + projectScope.PEOPLE_WINDOW_AHEAD),
        },
      })
      .populate('assignedEmployees', 'name')
      .populate({ path: 'assignedSubcontractors', select: 'Name name', model: db.REST?.supplier })
      .lean(),
    versionIds(rams, db).then((ids) => db.INTERNAL.ramsBriefing.find({ ramsId: { $in: ids } }).populate('employeeId', 'name').lean()),
  ]);
  const employeeIds = uniq([
    ...assignments.flatMap((a) => (a.assignedEmployees || []).map(id)),
    ...briefings.map((b) => id(b.employeeId)),
  ]);
  const subIds = uniq([
    ...assignments.flatMap((a) => (a.assignedSubcontractors || []).map(id)),
    ...briefings.map((b) => id(b.subcontractorId)),
  ]);
  const [records, firms] = await Promise.all([
    employeeIds.length || subIds.length
      ? db.INTERNAL.trainingRecord.find({ $or: [{ employeeId: { $in: employeeIds } }, { subcontractorId: { $in: subIds } }] }).lean()
      : [],
    subIds.length && db.REST?.supplier ? db.REST.supplier.find({ _id: { $in: subIds } }).select('Name').lean() : [],
  ]);
  const firmNames = new Map(firms.map((f) => [String(f._id), f.Name]));
  const people = planPeople({ assignments, briefings, records, rams, firmNames, now });
  return {
    people,
    required: requiredTraining(rams.tasks || []),
    firstAiders: people.filter((p) => p.firstAider).map((p) => p.name),
  };
}

export default { SITE_CARDS, FIRST_AID, requiredTraining, personKey, cardState, checkCards, planPeople, unsignedPeople, versionIds, loadPeople };
