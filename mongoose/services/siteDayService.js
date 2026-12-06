import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import mdb from './mongooseDatabaseService.js';
import { personKey, checkCards, requiredTraining } from './ramsPrintService.js';
import { itemsBySite } from './inspectionService.js';
import { ramsText, suggestTalks, talkDue } from './toolboxTalkService.js';

/**
 * The site day card (/site-day): one screen per site per day.
 *
 * Who is planned on the site that day (planned attendance; the week's
 * assignment when nobody has a day planned there), and anyone in red: no
 * company induction (or one out of date), no valid induction for the site,
 * not briefed on the current version of an
 * approved RAMS there, or a card missing, expired or not checked. Then what
 * the site itself needs that day: a RAMS review due or flagged, no approved
 * RAMS at all, a vehicle on the site with its MOT, insurance or road tax
 * run out, or a weekly inspection (scaffold) missed. Inspections due today
 * and anything out of use are listed too, with All OK a tap away; they are
 * not counted as problems. So is a toolbox talk when none has been given
 * on the site this week: the card suggests one to give.
 *
 * A subcontractor's planned day names the firm, not who it sends, so a firm
 * counts as inducted or briefed when any of its operatives is, and its cards
 * are its operatives' cards together.
 *
 * assessSite is pure, for the tests; loadDay reads the database.
 */

const TZ = 'Europe/London';
const DAY_MS = 24 * 60 * 60 * 1000;
const id = (v) => (v && v._id ? String(v._id) : v ? String(v) : '');
const uniq = (a) => [...new Set(a.filter(Boolean).map(String))];
const ukDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { timeZone: TZ }) : '');

/** Today's London date as yyyy-MM-dd. */
export const londonToday = (now = new Date()) => formatInTimeZone(now, TZ, 'yyyy-MM-dd');

/** The London day as [start, end] instants, or null for a bad date. */
export function dayRange(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ''))) return null;
  const start = fromZonedTime(`${ymd}T00:00:00`, TZ);
  if (Number.isNaN(start.getTime()) || formatInTimeZone(start, TZ, 'yyyy-MM-dd') !== ymd) return null;
  return [start, fromZonedTime(`${ymd}T23:59:59.999`, TZ)];
}

/** A person key matches a record: firms match any of their operatives. */
const belongs = (key, rec) => {
  const k = personKey(rec);
  return k === key || (key.startsWith('s:') && k.startsWith(`${key}:`));
};

const VEHICLE_DATES = [
  ['motExpiryDate', 'MOT'],
  ['insuranceExpiryDate', 'insurance'],
  ['roadTaxExpiryDate', 'road tax'],
];

/**
 * One site's card for the day.
 * @param {Object} p
 * @param {Object} p.site         { _id, uuid, title }
 * @param {Array}  p.planned      [{ key, name, kind, status }] people on the site that day
 * @param {boolean} p.fromWeek    planned came from the week's assignment, not days
 * @param {Array}  p.rams         approved RAMS on the site (with tasks, version, reviewDate, reviewFlags)
 * @param {Array}  p.inductions   inductions on the site
 * @param {Array}  p.companyInductions  company inductions of the planned people
 * @param {Array}  p.briefings    briefings on those RAMS
 * @param {Array}  p.records      training records of the planned people
 * @param {Array}  p.vehicles     vehicles deployed to the site that day
 * @param {Array}  p.inspectionItems  the site's items to inspect, each with `due` (inspectionService.dueState)
 * @param {Array}  p.talks        published toolbox talks
 * @param {Array}  p.talkRecords  toolbox talks given on the site: [{ talkId, date }]
 * @param {Date}   p.day          start of the day
 */
export function assessSite({ site, planned = [], fromWeek = false, rams = [], inductions = [], companyInductions = [], briefings = [], records = [], vehicles = [], inspectionItems = [], talks = [], talkRecords = [], day = new Date() }) {
  const required = requiredTraining(rams.flatMap((r) => r.tasks || []));
  // Only what had happened by the end of the day shown counts (a past card, or a record dated ahead).
  const upTo = new Date(day).getTime() + 24 * 60 * 60 * 1000;
  const byThen = (x) => !x.date || new Date(x.date).getTime() < upTo;
  inductions = inductions.filter(byThen);
  companyInductions = companyInductions.filter(byThen);
  briefings = briefings.filter(byThen);
  const people = planned.map((p) => {
    const flags = [];
    // Company induction: once per person, any site (lapses only if given a date).
    const company = companyInductions.filter((i) => belongs(p.key, i));
    if (!company.some((i) => !i.expiryDate || new Date(i.expiryDate) >= day)) {
      flags.push({ type: 'company-induction', text: company.length ? 'Company induction out of date' : 'No company induction' });
    }
    const inducted = inductions.some((i) => belongs(p.key, i) && (!i.expiryDate || new Date(i.expiryDate) >= day));
    if (!inducted) {
      const lapsed = inductions.filter((i) => belongs(p.key, i)).sort((a, b) => new Date(b.expiryDate) - new Date(a.expiryDate))[0];
      flags.push({ type: 'induction', text: lapsed ? `Re-induction was due ${ukDate(lapsed.expiryDate)}` : 'No site induction' });
    }
    for (const r of rams) {
      const version = r.version || 1;
      const signed = briefings.some((b) => String(b.ramsId) === String(r._id) && (b.ramsVersion || 1) === version && belongs(p.key, b));
      if (!signed) flags.push({ type: 'briefing', text: `Not briefed on ${r.title} v${version}`, rams: r.uuid });
    }
    const mine = records.filter((rec) => belongs(p.key, rec));
    for (const text of checkCards(mine, required, day).problems) flags.push({ type: 'card', text });
    return { ...p, flags };
  });

  const due = [];
  if (planned.length && !rams.length) due.push({ type: 'no-rams', text: 'No approved RAMS on this site' });
  for (const r of rams) {
    const name = `${r.title} v${r.version || 1}`;
    if ((r.reviewFlags || []).length) due.push({ type: 'rams-review', text: `RAMS needs review: ${name}`, rams: r.uuid });
    else if (r.reviewDate && new Date(r.reviewDate) < new Date(day.getTime() + DAY_MS)) {
      due.push({ type: 'rams-review', text: `RAMS review due ${ukDate(r.reviewDate)}: ${name}`, rams: r.uuid });
    }
  }
  for (const v of vehicles) {
    for (const [field, label] of VEHICLE_DATES) {
      if (v[field] && new Date(v[field]) < day) {
        due.push({ type: 'vehicle', text: `${v.registrationNumber || 'Vehicle'}: ${label} ran out ${ukDate(v[field])}`, vehicle: v.uuid });
      }
    }
  }

  // A weekly inspection missed while people are on: they may be using it.
  if (planned.length) {
    for (const it of inspectionItems.filter((i) => i.due?.state === 'overdue')) {
      due.push({ type: 'inspection', text: `${it.typeLabel} inspection overdue since ${ukDate(`${it.due.since}T12:00:00Z`)}: ${it.label}`, item: it.uuid });
    }
  }
  const inspections = inspectionItems
    .filter((i) => ['due', 'out-of-use'].includes(i.due?.state))
    .map((i) => ({ uuid: i.uuid, label: i.label, typeLabel: i.typeLabel, state: i.due.state }));

  // A toolbox talk when people are on and none was given this week.
  let talk = null;
  const dueTalk = planned.length && talks.length ? talkDue(talkRecords, day) : null;
  if (dueTalk) {
    const best = suggestTalks({ talks, text: ramsText(rams), records: talkRecords, today: day })[0];
    if (best) talk = { lastGiven: dueTalk.lastGiven, uuid: best.talk.uuid, title: best.talk.title, reasons: best.reasons };
  }

  const red = people.filter((p) => p.flags.length).length;
  return {
    site: { _id: site._id, uuid: site.uuid, title: site.title },
    people: people.sort((a, b) => b.flags.length - a.flags.length || a.name.localeCompare(b.name)),
    fromWeek,
    rams: rams.map((r) => ({ uuid: r.uuid, title: r.title, version: r.version || 1 })),
    due,
    inspections,
    talk,
    red,
    exceptions: red + due.length,
  };
}

/** The lines a digest email lists for one site's card. */
export function digestLines(card) {
  const lines = [];
  for (const p of card.people) for (const f of p.flags) lines.push(`${card.site.title}: ${p.name} — ${f.text}`);
  for (const d of card.due) lines.push(`${card.site.title}: ${d.text}`);
  return lines;
}

/** Planned people per site for the day: days first, else the week's assignment. */
export async function loadPlanned(siteIds, start, end, db = mdb) {
  const days = await db.INTERNAL.attendance
    .find({ siteId: { $in: siteIds }, date: { $gte: start, $lte: end }, type: 'work', status: { $ne: 'rejected' } })
    .select('siteId employeeId subcontractorId status')
    .populate('employeeId', 'name')
    .populate({ path: 'subcontractorId', select: 'Name', model: db.REST?.supplier })
    .lean();
  const out = new Map(siteIds.map((s) => [String(s), { planned: new Map(), fromWeek: false }]));
  for (const a of days) {
    const entry = out.get(String(a.siteId));
    if (a.employeeId?._id) entry.planned.set(`e:${a.employeeId._id}`, { key: `e:${a.employeeId._id}`, name: a.employeeId.name || 'Employee', kind: 'employee', status: a.status });
    else if (a.subcontractorId?._id) entry.planned.set(`s:${a.subcontractorId._id}`, { key: `s:${a.subcontractorId._id}`, name: a.subcontractorId.Name || 'Subcontractor', kind: 'subcontractor', status: a.status });
  }
  const empty = siteIds.filter((s) => !out.get(String(s)).planned.size);
  if (empty.length) {
    const weeks = await db.INTERNAL.assignment
      .find({ siteId: { $in: empty }, weekStart: { $gt: new Date(start.getTime() - 7 * DAY_MS), $lte: end } })
      .populate('assignedEmployees', 'name')
      .populate({ path: 'assignedSubcontractors', select: 'Name name', model: db.REST?.supplier })
      .lean();
    for (const a of weeks) {
      const entry = out.get(String(a.siteId));
      entry.fromWeek = true;
      for (const e of a.assignedEmployees || []) if (e?._id) entry.planned.set(`e:${e._id}`, { key: `e:${e._id}`, name: e.name || 'Employee', kind: 'employee', status: null });
      for (const s of a.assignedSubcontractors || []) if (s?._id) entry.planned.set(`s:${s._id}`, { key: `s:${s._id}`, name: s.Name || s.name || 'Subcontractor', kind: 'subcontractor', status: null });
    }
  }
  return out;
}

/**
 * Every card for the day on the given sites (open sites by default).
 * @param {Object} p
 * @param {Array|null} p.siteIds  null = every open site
 * @param {string} p.date          yyyy-MM-dd (London)
 */
export async function loadDay({ siteIds = null, date, db = mdb }) {
  const range = dayRange(date);
  if (!range) return [];
  const [start, end] = range;
  const sites = await db.INTERNAL.site
    .find(siteIds === null ? { status: { $ne: 'Completed' } } : { _id: { $in: siteIds }, status: { $ne: 'Completed' } })
    .select('_id uuid title siteManagers').sort({ title: 1 }).lean();
  if (!sites.length) return [];
  const ids = sites.map((s) => s._id);

  const [planned, rams, inductions, vehicleDays] = await Promise.all([
    loadPlanned(ids, start, end, db),
    db.INTERNAL.rams.find({ status: 'Approved', siteId: { $in: ids } })
      .select('uuid title version siteId tasks reviewDate reviewFlags scope hazards plantOther linkedAssessments hazardRows plant').lean(),
    db.INTERNAL.induction.find({ siteId: { $in: ids } }).select('siteId employeeId subcontractorId personName expiryDate').lean(),
    db.INTERNAL.vehicleDeployment
      ? db.INTERNAL.vehicleDeployment.find({ siteId: { $in: ids }, date: { $gte: start, $lte: end } }).select('siteId vehicleId').lean()
      : [],
  ]);
  const people = [...planned.values()].flatMap((p) => [...p.planned.values()]);
  const employeeIds = uniq(people.filter((p) => p.key.startsWith('e:')).map((p) => p.key.slice(2)));
  const subIds = uniq(people.filter((p) => p.key.startsWith('s:')).map((p) => p.key.slice(2)));
  const vehicleIds = uniq(vehicleDays.map((v) => id(v.vehicleId)));
  const [briefings, records, vehicles, companyInductions] = await Promise.all([
    rams.length
      ? db.INTERNAL.ramsBriefing.find({ ramsId: { $in: rams.map((r) => r._id) } }).select('ramsId ramsVersion employeeId subcontractorId personName').lean()
      : [],
    employeeIds.length || subIds.length
      ? db.INTERNAL.trainingRecord.find({ $or: [{ employeeId: { $in: employeeIds } }, { subcontractorId: { $in: subIds } }] }).lean()
      : [],
    vehicleIds.length && db.INTERNAL.vehicle
      ? db.INTERNAL.vehicle.find({ _id: { $in: vehicleIds } }).select('uuid registrationNumber motExpiryDate insuranceExpiryDate roadTaxExpiryDate').lean()
      : [],
    employeeIds.length || subIds.length
      ? db.INTERNAL.induction.find({ kind: 'company', $or: [{ employeeId: { $in: employeeIds } }, { subcontractorId: { $in: subIds } }] })
        .select('employeeId subcontractorId personName expiryDate').lean()
      : [],
  ]);
  const vehicleById = new Map(vehicles.map((v) => [String(v._id), v]));
  const items = await itemsBySite(ids, date, db);
  const [talks, talkRecords] = db.INTERNAL.toolboxTalk ? await Promise.all([
    db.INTERNAL.toolboxTalk.find({ status: 'Published' }).select('uuid title status matchWords months').lean(),
    db.INTERNAL.toolboxTalkRecord.find({ siteId: { $in: ids }, date: { $gte: new Date(start.getTime() - 120 * DAY_MS) } }).select('siteId talkId date').lean(),
  ]) : [[], []];

  return sites.map((site) => {
    const s = String(site._id);
    const p = planned.get(s);
    const card = assessSite({
      site,
      planned: [...p.planned.values()],
      fromWeek: p.fromWeek,
      rams: rams.filter((r) => String(r.siteId) === s),
      inductions: inductions.filter((i) => String(i.siteId) === s),
      companyInductions,
      inspectionItems: items.get(s) || [],
      talks,
      talkRecords: talkRecords.filter((r) => String(r.siteId) === s),
      briefings,
      records,
      vehicles: uniq(vehicleDays.filter((v) => String(v.siteId) === s).map((v) => id(v.vehicleId))).map((v) => vehicleById.get(v)).filter(Boolean),
      day: start,
    });
    return { ...card, siteManagers: site.siteManagers || [] };
  });
}

export default { londonToday, dayRange, assessSite, digestLines, loadDay, loadPlanned };
