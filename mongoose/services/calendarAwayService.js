/**
 * calendarAwayService — "Away" on the company calendar.
 *
 * Where a viewer may see a person (they can see where that person works) but
 * not the person's leave, the leave shows as a grey "Away" bar: whole days,
 * no reason, no type, no link. Who may see a person:
 *
 *   - attendance readable in full (Contracts Manager, Director, Office
 *     Manager, Payroll/HR, H&S Advisor): everyone
 *   - attendance at project scope (Site Manager, Supervisor): people
 *     assigned to one of their sites, only in the weeks they're assigned
 *   - anyone else, and accountants and auditors always: nobody
 *
 * Attendance rows marked holiday/sick/leave/off become Away unless the
 * viewer may read the matching leave record for that person.
 * See docs/superpowers/specs/2026-12-18-company-calendar-design.md.
 */
import mdb from './mongooseDatabaseService.js';
import { matchesFilter } from '../../services/dataScopingService.js';
import { scopeFor } from './calendarScope.js';
import rbac from '../config/rolePermissionsConfig.js';
import SOURCES from '../config/calendarSourcesConfig.js';
import { clip, addDays, keyOf } from './calendarDates.js';

const NO_AWAY_ROLES = new Set(['accountant', 'auditor', 'client', 'hmrc', 'none']);
const LEAVE_SOURCES = SOURCES.filter((s) => s.leave);
const LEAVE_TYPES = ['holiday', 'sick', 'leave', 'off'];
const MODEL_FOR_TYPE = Object.fromEntries(LEAVE_SOURCES.map((s) => [s.leave.attendanceType, s.model]));
const DAY_MS = 24 * 60 * 60 * 1000;

const isEmpty = (f) => f && typeof f === 'object' && Object.keys(f).length === 0;
const spanDays = (fromKey, toKey) => {
  const out = [];
  for (let k = fromKey; k <= toKey && out.length < 62; k = addDays(k, 1)) out.push(k); // ranges are at most six weeks
  return out;
};

/** The viewer's own person ids (employee and subcontractor, IR35 included). */
function selfIds(user) {
  return new Set([user?.employeeId, user?.subcontractorId, user?._ir35SupplierId].filter(Boolean).map(String));
}

/**
 * Whose leave this viewer may see as Away, and on which days.
 * @returns {Promise<{ all: boolean, people: Map<string, Set<string>> }>} day keys per person
 */
/** Roles that never get the Away layer (spec: accountants are excluded). */
function noAwayLayer(user) {
  if (!user) return true;
  if (NO_AWAY_ROLES.has(user.role) && !rbac.jobRolesOf(user).length) return true;
  return rbac.rolesOf(user).some((r) => r === 'accountant' || r === 'auditor');
}

export async function awayCoverage(req, range) {
  const none = { all: false, people: new Map() };
  const user = req.user;
  if (noAwayLayer(user)) return none;

  const attendance = await scopeFor(req, 'attendance');
  if (attendance === null) return none;
  if (isEmpty(attendance)) return { all: true, people: new Map() };

  const access = rbac.canAccess(rbac.rolesOf(user), 'attendance', 'r', user.customPermissions || {});
  if (!access.projectScoped) return none;

  const scope = await scopeFor(req, 'assignment');
  const Assignment = mdb.INTERNAL?.assignment;
  if (!scope || isEmpty(scope) || !Assignment) return none;
  const rows = await Assignment.find({
    $and: [scope, { weekStart: { $gte: new Date((range.queryFrom || range.from).getTime() - 6 * DAY_MS), $lt: range.queryTo || range.to } }],
  }).lean();
  const people = new Map();
  for (const a of rows) {
    const span = clip(a.weekStart, addDays(keyOf(a.weekStart), 6), range);
    if (!span) continue;
    for (const id of [...(a.assignedEmployees || []), ...(a.assignedSubcontractors || [])]) {
      const key = String(id);
      if (!people.has(key)) people.set(key, new Set());
      for (const day of spanDays(span.fromKey, span.toKey)) people.get(key).add(day);
    }
  }
  return { all: false, people };
}

/** May the viewer read this kind of leave for this person in full? */
function canReadLeave(type, personId, { filters, self }) {
  if (self.has(personId)) return true;
  if (type === 'off') return isEmpty(filters.absenceRecord);
  const filter = filters[MODEL_FOR_TYPE[type]];
  return filter != null && matchesFilter({ employeeId: personId }, filter);
}

/**
 * Add Away to the viewer's full entries and drop what they may not see.
 * @param {Object} req
 * @param {Object} range
 * @param {Object[]} entries  full entries from calendarService.fullEntries
 * @param {Object} helpers  { dateQuery, endOf, peopleOf } from calendarService
 * @returns {Promise<Object[]>}
 */
export async function withAway(req, range, entries, { dateQuery, endOf, peopleOf }) {
  const self = selfIds(req.user);
  const filters = {};
  for (const s of LEAVE_SOURCES) filters[s.model] = await scopeFor(req, s.model);
  const ctx = { filters, self };

  // Away days per person.
  const awayDays = new Map();
  const addAway = (personId, kind, days) => {
    if (!awayDays.has(personId)) awayDays.set(personId, { kind, days: new Set() });
    for (const day of days) awayDays.get(personId).days.add(day);
  };

  // Accountants, auditors and the like have no Away layer: their attendance
  // shows as the attendance lists already show it to them.
  if (noAwayLayer(req.user)) return entries;

  // 1. Attendance marked as leave the viewer may not read becomes Away.
  const kept = [];
  for (const e of entries) {
    if (e.key === 'attendance' && e.personId && LEAVE_TYPES.includes(e.attendanceType)
      && !canReadLeave(e.attendanceType, e.personId, ctx)) {
      addAway(e.personId, e.personKind, spanDays(e.fromKey, e.toKey));
      continue;
    }
    kept.push(e);
  }

  // 2. Leave records of covered people the viewer may not read in full.
  const coverage = await awayCoverage(req, range);
  if (coverage.all || coverage.people.size) {
    const ids = coverage.all ? null : [...coverage.people.keys()];
    for (const source of LEAVE_SOURCES) {
      const Model = mdb.INTERNAL?.[source.model];
      if (!Model) continue;
      const personPath = source.person.employee;
      const parts = [dateQuery(source, range), { ...(source.extraFilter || {}), ...(source.model === 'holidayRequest' ? { status: 'approved' } : {}) }];
      if (ids) parts.push({ [personPath]: { $in: ids } });
      const recs = await Model.find({ $and: parts })
        .select(`${personPath} ${source.start} ${source.end || ''} expectedReturnDate status`)
        .lean();
      for (const rec of recs) {
        const filter = filters[source.model];
        if (filter != null && matchesFilter(rec, filter)) continue; // already shown in full
        const span = clip(rec[source.start], endOf(source, rec), range);
        if (!span) continue;
        for (const p of peopleOf(source, rec)) {
          if (self.has(p.id)) continue;
          const allowed = coverage.all ? null : coverage.people.get(p.id);
          const days = spanDays(span.fromKey, span.toKey).filter((day) => !allowed || allowed.has(day));
          if (days.length) addAway(p.id, p.kind, days);
        }
      }
    }
  }

  // 3. A day with leave shown in full is not also Away. A pending request
  //    does not count: it would make a day that is definitely off look maybe.
  const fullLeaveKeys = new Set(LEAVE_SOURCES.map((s) => s.key));
  for (const e of kept) {
    const isLeave = fullLeaveKeys.has(e.key) || (e.key === 'attendance' && LEAVE_TYPES.includes(e.attendanceType));
    if (!isLeave || e.pending || !awayDays.has(e.personId)) continue;
    for (const day of spanDays(e.fromKey, e.toKey)) awayDays.get(e.personId).days.delete(day);
  }

  // 4. Consecutive Away days become one bar.
  const names = new Map(entries.filter((e) => e.personId).map((e) => [e.personId, e.personName]));
  const bars = [];
  for (const [personId, { kind, days }] of awayDays) {
    const sorted = [...days].sort();
    let start = null;
    let prev = null;
    const flush = () => {
      if (start) {
        bars.push({
          key: 'away', kind: 'people', fromKey: start, toKey: prev, label: 'Away', tone: 'away', href: null,
          personId, personKind: kind, personName: names.get(personId) || null,
          pending: false, away: true, attendanceType: null, recordId: null,
        });
      }
    };
    for (const day of sorted) {
      if (prev && addDays(prev, 1) === day) { prev = day; continue; }
      flush();
      start = day;
      prev = day;
    }
    flush();
  }
  return [...kept, ...bars];
}

export default { awayCoverage, withAway };
