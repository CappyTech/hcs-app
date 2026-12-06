import mdb from './mongooseDatabaseService.js';
import { confirm as confirmBriefing, confirmProblem, parseConfirm } from './ramsSignService.js';

/**
 * Sign-in on confirm (RAMS PR 9): confirming a planned day is the site
 * sign-in. Before the day is confirmed, the person sees what they haven't
 * signed for that site, and signs it in the same step:
 *
 *   • their company induction (once, any site)
 *   • the site induction for this site, while it is in date
 *   • each approved RAMS on the site, on the version they were briefed on
 *
 * What they can't sign themselves is listed too, so they know to ask:
 * no company or site induction on record (or one out of date), or a RAMS
 * they haven't been briefed on. Those don't stop the day being confirmed:
 * the day happened either way, and the site day card shows them in red.
 *
 * A returning worker with everything signed and in date sees nothing and
 * confirms in one tap, as before.
 *
 * The person is the record's: their linked employee, or for a subcontractor
 * account the firm itself (not the operatives it names), as on /my-rams.
 */

const SIGN_TYPES = ['work'];

const id = (v) => (v?._id ? String(v._id) : v ? String(v) : '');

/** The record's person, as a filter on inductions and briefings, or null. */
export function personFilter(record) {
  if (record?.employeeId) return { employeeId: record.employeeId?._id || record.employeeId };
  if (record?.subcontractorId) return { subcontractorId: record.subcontractorId?._id || record.subcontractorId, personName: { $in: [null, ''] } };
  return null;
}

/** Whether an induction still holds on `day`. */
const inDate = (ind, day) => (!ind.expiryDate || new Date(ind.expiryDate).getTime() >= new Date(day).setHours(0, 0, 0, 0))
  && (!ind.date || new Date(ind.date).getTime() <= new Date(day).setHours(23, 59, 59, 999));

const latest = (rows) => [...rows].sort((a, b) => new Date(b.date) - new Date(a.date))[0];

/** One kind of induction: fine (null), one to sign, or missing. */
function inductionNeed(rows, day, what, siteTitle) {
  const live = rows.filter((i) => inDate(i, day));
  if (live.some((i) => i.acknowledged)) return null;
  if (live.length) {
    const i = latest(live);
    return { sign: { type: what, uuid: i.uuid, date: i.date, topics: i.topics || [], text: what === 'company-induction' ? 'Company induction' : `Site induction: ${siteTitle}` } };
  }
  const lapsed = rows.length > 0;
  const text = what === 'company-induction'
    ? (lapsed ? 'Your company induction is out of date' : 'No company induction on record')
    : (lapsed ? `Your site induction for ${siteTitle} is out of date` : `No site induction for ${siteTitle}`);
  return { missing: { type: what, text, ask: 'Ask the site manager to go through it with you.' } };
}

/**
 * What the person has to sign, and what is missing, for one day on one
 * site. Pure, for the tests: every list is already the person's own.
 */
export function assess({ site, day, inductions = [], rams = [], briefings = [] }) {
  const out = { sign: [], missing: [] };
  const title = site?.title || 'this site';
  const company = inductions.filter((i) => i.kind === 'company');
  const here = inductions.filter((i) => (i.kind || 'site') === 'site' && id(i.siteId) === id(site?._id));
  for (const need of [inductionNeed(company, day, 'company-induction', title), inductionNeed(here, day, 'site-induction', title)]) {
    if (need?.sign) out.sign.push(need.sign);
    if (need?.missing) out.missing.push(need.missing);
  }
  for (const r of rams) {
    const v = r.version || 1;
    const mine = briefings.filter((b) => id(b.ramsId) === id(r._id) && (b.ramsVersion || 1) === v);
    if (mine.some((b) => b.confirmedAt)) continue;
    const label = `RAMS: ${r.title} v${v}`;
    if (mine.length) out.sign.push({ type: 'rams', uuid: latest(mine).uuid, ramsUuid: r.uuid, text: label });
    else out.missing.push({ type: 'rams', text: `Not briefed on ${r.title} v${v}`, ask: 'Ask the site manager or supervisor to brief you before you start that work.' });
  }
  return out;
}

/** Load and assess one attendance record (lean). Nothing for a day off site. */
export async function needsFor(record, db = mdb) {
  const empty = { sign: [], missing: [], site: null };
  const who = personFilter(record);
  if (!record?.siteId || !SIGN_TYPES.includes(record.type || 'work') || !who) return empty;
  const siteId = record.siteId?._id || record.siteId;
  const I = db.INTERNAL;
  const [site, inductions, rams, briefings] = await Promise.all([
    I.site.findById(siteId).select('_id uuid title').lean(),
    I.induction.find({ ...who, $or: [{ kind: 'company' }, { siteId }] }).lean(),
    I.rams.find({ siteId, status: 'Approved' }).select('_id uuid title version').lean(),
    I.ramsBriefing.find({ ...who, siteId }).select('_id uuid ramsId ramsVersion date confirmedAt').lean(),
  ]);
  if (!site) return empty;
  return { ...assess({ site, day: record.date, inductions, rams, briefings }), site };
}

/** Whether the page has anything to show. */
export const hasNeeds = (n) => !!(n && (n.sign.length || n.missing.length));

/**
 * Sign everything on the list for the person. Worked out again here from
 * the record, so nothing from the form decides what is signed.
 * @returns {Promise<number>} how many were signed
 */
export async function signAll(record, user, db = mdb, now = new Date()) {
  const { sign } = await needsFor(record, db);
  const who = personFilter(record);
  let signed = 0;
  for (const item of sign) {
    if (item.type === 'rams') {
      const briefing = await db.INTERNAL.ramsBriefing.findOne({ uuid: item.uuid, ...who }).lean();
      const rams = briefing ? await db.INTERNAL.rams.findById(briefing.ramsId).select('status version').lean() : null;
      if (!briefing || confirmProblem(briefing, rams)) continue;
      const { fields } = parseConfirm({ understood: 'yes' }, { via: 'account', user, now });
      if (await confirmBriefing(briefing, fields, db)) signed++;
    } else {
      const r = await db.INTERNAL.induction.updateOne(
        { uuid: item.uuid, ...who, acknowledged: { $ne: true } },
        { $set: { acknowledged: true, acknowledgedAt: now, acknowledgedVia: 'account', acknowledgedBy: user?._id || null } },
      );
      if (r?.modifiedCount) signed++;
    }
  }
  return signed;
}

export default { personFilter, assess, needsFor, hasNeeds, signAll };
