/**
 * A tiny in-memory stand-in for the Mongoose models the company calendar
 * reads. It understands the query operators the calendar and scopeQuery
 * build: equality, $in, $nin, $ne, $gte, $gt, $lt, $lte, $and, $or,
 * $not (RegExp), and dotted paths. find() returns a chain with select,
 * populate, sort and lean; findById() and findOne() the same.
 */
const str = (v) => (v && typeof v === 'object' && v._id !== undefined ? String(v._id) : v instanceof Date ? v.toISOString() : String(v));
const get = (rec, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), rec);
const cmp = (a, b) => (a instanceof Date || b instanceof Date ? new Date(a).getTime() - new Date(b).getTime() : a < b ? -1 : a > b ? 1 : 0);
const eq = (val, c) => (Array.isArray(val) ? val.some((v) => str(v) === str(c)) : (val == null ? c == null : str(val) === str(c)));

export function matches(rec, q) {
  return Object.entries(q || {}).every(([k, c]) => {
    if (k === '$and') return c.every((f) => matches(rec, f));
    if (k === '$or') return c.some((f) => matches(rec, f));
    const val = get(rec, k);
    if (c && typeof c === 'object' && !(c instanceof Date) && !Array.isArray(c) && !c._bsontype && Object.keys(c).some((x) => x.startsWith('$'))) {
      return Object.entries(c).every(([op, arg]) => {
        switch (op) {
          case '$in': return arg.some((a) => eq(val, a));
          case '$nin': return !arg.some((a) => eq(val, a));
          case '$ne': return !eq(val, arg);
          case '$gte': return val != null && cmp(val, arg) >= 0;
          case '$gt': return val != null && cmp(val, arg) > 0;
          case '$lt': return val != null && cmp(val, arg) < 0;
          case '$lte': return val != null && cmp(val, arg) <= 0;
          case '$not': return !(typeof val === 'string' && arg.test(val));
          case '$exists': return (val !== undefined) === Boolean(arg);
          default: throw new Error(`fakeCalendarDb: unsupported operator ${op}`);
        }
      });
    }
    return eq(val, c);
  });
}

function chain(result) {
  const c = {
    select() { return c; },
    populate() { return c; },
    sort() { return c; },
    limit() { return c; },
    lean() { return Promise.resolve(result); },
    then(res, rej) { return Promise.resolve(result).then(res, rej); },
  };
  return c;
}

/** A fake model over `rows`; `calls` records every find query. */
export function fakeModel(rows = []) {
  const m = {
    rows,
    calls: [],
    find(q = {}) { m.calls.push(q); return chain(rows.filter((r) => matches(r, q))); },
    findOne(q = {}) { return chain(rows.find((r) => matches(r, q)) || null); },
    findById(id) { return chain(rows.find((r) => str(r._id) === str(id)) || null); },
  };
  return m;
}

/** Point mdb.INTERNAL / mdb.REST at fake models built from `data`. */
export function useFakeDb(mdb, { INTERNAL = {}, REST = {} } = {}) {
  const wrap = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fakeModel(v)]));
  const models = { INTERNAL: wrap(INTERNAL), REST: wrap(REST) };
  // Every INTERNAL model the calendar may touch exists, empty unless given.
  for (const name of ['holidayRequest', 'absenceRecord', 'familyLeave', 'holidayCustom', 'attendance', 'assignment',
    'site', 'vehicleDeployment', 'vehicle', 'trainingRecord', 'induction', 'employeeReview', 'healthSurveillance',
    'rams', 'policyDocument', 'gdprRequest', 'task', 'employee']) {
    if (!models.INTERNAL[name]) models.INTERNAL[name] = fakeModel([]);
  }
  if (!models.REST.supplier) models.REST.supplier = fakeModel([]);
  if (!models.REST.project) models.REST.project = fakeModel([]);
  mdb.INTERNAL = models.INTERNAL;
  mdb.REST = models.REST;
  return models;
}
