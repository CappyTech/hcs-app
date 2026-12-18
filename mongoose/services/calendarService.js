/**
 * calendarService — the entries on the company calendar for one viewer.
 *
 * Every source in calendarSourcesConfig is read through scopeQuery, so the
 * calendar shows nothing the viewer couldn't already open. Company holidays
 * are the one public source. calendarAwayService then adds "Away" for people
 * the viewer may see but whose leave they may not read.
 *
 * No Express here: a later .ics feed can call entriesFor too.
 *
 * Entry = { key, kind, fromKey, toKey, label, tone, href, personId,
 *           personKind, personName, pending, away, attendanceType }
 */
import mdb from './mongooseDatabaseService.js';
import { scopeFor } from './calendarScope.js';
import rbac from '../config/rolePermissionsConfig.js';
import { linkTo } from '../../services/linkService.js';
import SOURCES from '../config/calendarSourcesConfig.js';
import { clip, addDays, keyToDate, dateToKey, keyOf } from './calendarDates.js';
import { withAway } from './calendarAwayService.js';
import logger from '../../services/loggerService.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const get = (rec, p) => (p ? p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), rec) : undefined);
const idOf = (v) => (v == null ? null : String(v && typeof v === 'object' && v._id !== undefined ? v._id : v));

// Who does not work the days: no company holidays for them.
const NOT_WORKING = new Set(['client', 'hmrc', 'accountant', 'auditor', 'none']);

/** Does this user see company holidays? Everyone who works the days. */
export function canSeeCompanyHolidays(user) {
  if (!user) return false;
  if (rbac.jobRolesOf(user).length) return true;
  return !NOT_WORKING.has(user.role || 'none');
}

/** The date part of a source's query for the range. */
// Bounds are a day wider than the range each side (see rangeFor); clip()
// then keeps only the days shown, by UK day.
function dateQuery(source, range) {
  const { start, end } = source;
  const from = range.queryFrom || range.from;
  const to = range.queryTo || range.to;
  if (source.span) {
    return { [start]: { $gte: new Date(from.getTime() - (source.span - 1) * DAY_MS), $lt: to } };
  }
  if (!end) return { [start]: { $gte: from, $lt: to } };
  const closedNoEnd = { [end]: null, [start]: { $gte: from } };
  const endOk = !source.openEnd
    ? { $or: [{ [end]: { $gte: from } }, closedNoEnd] }
    : !source.openWhile
      ? { $or: [{ [end]: { $gte: from } }, { [end]: null }] }
      : { $or: [{ [end]: { $gte: from } }, closedNoEnd, { [end]: null, ...openWhileQuery(source) }] };
  return { $and: [{ [start]: { $lt: to } }, endOk] };
}

// openWhile { status: ['Completed'] } → { status: { $nin: ['Completed'] } }
function openWhileQuery(source) {
  return Object.fromEntries(Object.entries(source.openWhile).map(([f, vals]) => [f, { $nin: vals }]));
}
const stillOpen = (source, rec) => !source.openWhile
  || Object.entries(source.openWhile).every(([f, vals]) => !vals.includes(get(rec, f)));

/** The end date of a record, as the source reads it. */
function endOf(source, rec) {
  const start = get(rec, source.start);
  if (source.span) return addDays(keyOf(start), source.span - 1); // a UK day key
  if (!source.end) return start;
  const end = get(rec, source.end);
  if (end) return end;
  if (source.openEnd === 'expectedReturnDate' && rec.expectedReturnDate) {
    return addDays(keyOf(rec.expectedReturnDate), -1); // back on that day
  }
  if (source.openEnd && stillOpen(source, rec)) return null; // still going: to the end of the range
  return start;
}

/** The people a record is about: [{ id, kind }]. */
export function peopleOf(source, rec) {
  const out = [];
  if (source.person) {
    const e = idOf(get(rec, source.person.employee));
    const s = idOf(get(rec, source.person.subcontractor));
    if (e) out.push({ id: e, kind: 'employee' });
    if (s) out.push({ id: s, kind: 'subcontractor' });
  }
  if (source.people) {
    for (const v of get(rec, source.people.employees) || []) out.push({ id: idOf(v), kind: 'employee' });
    for (const v of get(rec, source.people.subcontractors) || []) out.push({ id: idOf(v), kind: 'subcontractor' });
  }
  return out;
}

/** The sources this viewer may read, with their scope filters (never null). */
export async function readableSources(req, kinds) {
  const picked = SOURCES.filter((s) => kinds.includes(s.kind));
  const out = await Promise.all(picked.map(async (source) => {
    if (source.public) {
      if (!canSeeCompanyHolidays(req.user)) return null;
      return { source, filter: {}, canOpen: (await scopeFor(req, source.model)) !== null };
    }
    const filter = await scopeFor(req, source.model);
    return filter === null ? null : { source, filter, canOpen: true };
  }));
  return out.filter(Boolean);
}

/** Look up display names for the people, sites and vehicles in `records`. */
async function namesFor(rows) {
  const ids = { employee: new Set(), subcontractor: new Set(), site: new Set(), vehicle: new Set() };
  for (const { source, rec } of rows) {
    for (const p of peopleOf(source, rec)) ids[p.kind].add(p.id);
    if (rec.siteId) ids.site.add(idOf(rec.siteId));
    if (rec.vehicleId) ids.vehicle.add(idOf(rec.vehicleId));
  }
  const load = async (model, set, field) => {
    if (!model || !set.size) return new Map();
    const docs = await model.find({ _id: { $in: [...set] } }).select(field).lean();
    return new Map(docs.map((x) => [String(x._id), x[field]]));
  };
  const [employee, subcontractor, site, vehicle] = await Promise.all([
    load(mdb.INTERNAL?.employee, ids.employee, 'name'),
    load(mdb.REST?.supplier, ids.subcontractor, 'Name'),
    load(mdb.INTERNAL?.site, ids.site, 'title'),
    load(mdb.INTERNAL?.vehicle, ids.vehicle, 'registrationNumber'),
  ]);
  return { employee, subcontractor, site, vehicle };
}

/** Turn one record into its entries (one per person for `people` sources). */
function toEntries({ source, rec, canOpen }, names, range) {
  const span = clip(get(rec, source.start), endOf(source, rec), range);
  if (!span) return [];
  const persons = source.people ? peopleOf(source, rec) : [peopleOf(source, rec)[0] || null];
  return persons.map((p) => {
    const personName = p ? (names[p.kind].get(p.id) || null) : null;
    const ctx = {
      person: () => personName,
      site: (id) => (id ? names.site.get(idOf(id)) || null : null),
      vehicle: (id) => (id ? names.vehicle.get(idOf(id)) || null : null),
    };
    return {
      key: source.key,
      kind: source.kind,
      fromKey: span.fromKey,
      toKey: span.toKey,
      // The record's own first and last day, before clipping (null: still going).
      startKey: keyOf(get(rec, source.start)),
      endKey: (() => { const end = endOf(source, rec); return end ? keyOf(end) : null; })(),
      label: source.label(rec, ctx),
      tone: source.tone,
      href: canOpen && rec.uuid ? linkTo(source.model, rec.uuid) : null,
      personId: p ? p.id : null,
      personKind: p ? p.kind : null,
      personName,
      pending: rec.status === 'pending' || rec.status === 'planned',
      away: false,
      attendanceType: source.model === 'attendance' ? rec.type || null : null,
      recordId: String(rec._id),
    };
  });
}

/**
 * Everything this viewer may see in full, for the range.
 * @param {Object} req  Express request with req.user
 * @param {{ range: {from: Date, to: Date, days: string[]}, kinds: string[] }} opts
 * @returns {Promise<Object[]>} entries
 */
export async function fullEntries(req, { range, kinds }) {
  const readable = await readableSources(req, kinds);
  const rows = (await Promise.all(readable.map(async ({ source, filter, canOpen }) => {
    const Model = mdb.INTERNAL?.[source.model];
    if (!Model) return [];
    const parts = [filter, dateQuery(source, range), source.extraFilter].filter((p) => p && Object.keys(p).length);
    try {
      const recs = await Model.find(parts.length > 1 ? { $and: parts } : parts[0] || {}).lean();
      return recs.map((rec) => ({ source, rec, canOpen, filter }));
    } catch (err) {
      logger.warn(`calendar: ${source.key} could not be read: ${err.message}`);
      return [];
    }
  }))).flat();
  const names = await namesFor(rows);
  return { entries: rows.flatMap((row) => toEntries(row, names, range)), readable, names };
}

/**
 * The calendar's entries for this viewer: what they may read in full, plus
 * "Away" for people they may see but whose leave they may not read.
 */
export async function entriesFor(req, { range, kinds }) {
  const { entries } = await fullEntries(req, { range, kinds });
  if (!kinds.includes('people')) return entries;
  const out = await withAway(req, range, entries, { dateQuery, endOf, peopleOf });
  // Away bars for people with nothing else on screen still need a name.
  const unnamed = out.filter((e) => e.away && !e.personName);
  if (unnamed.length) {
    const names = await namesFor(unnamed.map((e) => ({
      source: { person: { [e.personKind]: 'id' } },
      rec: { id: e.personId },
    })));
    for (const e of unnamed) e.personName = names[e.personKind]?.get(e.personId) || null;
  }
  return out;
}

/**
 * Week view: one row per person, each day holding that person's entries.
 * Rows are the people on screen; viewers who may read every employee
 * (Payroll / HR) also get employees with nothing on, so nobody looks absent
 * from the plan.
 * @returns {Promise<Array<{ personId, name, kind, days: Object<string, Object[]> }>>}
 */
export async function peopleRows(req, range, entries) {
  const rows = new Map();
  const ensure = (personId, kind, name) => {
    if (!rows.has(personId)) {
      rows.set(personId, { personId, name: name || 'Unnamed', kind, days: Object.fromEntries(range.days.map((k) => [k, []])) });
    }
    return rows.get(personId);
  };
  for (const e of entries) {
    if (!e.personId || e.kind !== 'people') continue;
    const row = ensure(e.personId, e.personKind, e.personName);
    for (const day of range.days) if (day >= e.fromKey && day <= e.toKey) row.days[day].push(e);
  }
  const employees = await scopeFor(req, 'employee');
  if (employees && Object.keys(employees).length === 0 && mdb.INTERNAL?.employee) {
    const all = await mdb.INTERNAL.employee.find({ status: { $ne: 'inactive' } }).select('name').lean();
    for (const emp of all) ensure(String(emp._id), 'employee', emp.name);
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export { dateQuery, endOf, addDays, keyToDate, dateToKey };
export default { entriesFor, fullEntries, readableSources, canSeeCompanyHolidays, peopleOf, peopleRows };
