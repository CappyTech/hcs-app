import path from 'path';
import mongoose from 'mongoose';
import mdb from '../services/mongooseDatabaseService.js';
import rbac from '../config/rolePermissionsConfig.js';
import projectScope from '../services/projectScopeService.js';
import logger from '../../services/loggerService.js';
import { INDUCTION_TOPICS, COMPANY_INDUCTION_TOPICS } from '../models/mongoose/INTERNAL/induction.js';

/**
 * /inductions/record — record an induction (Health & Safety, phase 5b).
 * ?kind=company records the once-only company induction (no site); the
 * default is the short site induction (RAMS PR 9 split them).
 *
 * Site Managers and Supervisors hold Health & Safety at edit on their own
 * sites only. The generic CRUD pages can't check a record's site, so a
 * project-scoped grant gives read/list there; this page is where they write.
 * It offers only their sites, and only people assigned to those
 * sites around now, and checks both again on save. Admins and anyone
 * with Health & Safety on every site see every open site.
 */

const view = path.join('tailwindcss', 'healthSafety', 'recordInduction');
const { PEOPLE_WINDOW_BACK, PEOPLE_WINDOW_AHEAD } = projectScope;
const BACK = '/inductions/record';

export function parseYMD(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return null;
  const [y, m, d] = String(s).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? dt : null;
}

/** null = every site; otherwise the viewer's project scope sets. */
export async function writeScopeFor(req, db = mdb) {
  const user = req.user;
  if (!user) return { siteIds: [] };
  if (user.role === 'admin' || rbac.hasGroup(user, 'healthSafety', 'edit')) return null;
  return projectScope.forRequest(req, db);
}

const inScope = (scope, id) => scope === null || scope.siteIds.some((c) => String(c) === String(id));

/**
 * Sites the viewer may record on, and the people assigned to them (or with
 * days planned there) around now. For a company induction, admins and Health
 * & Safety on every site can also pick any active employee (a new starter may
 * not be on a site yet).
 */
export async function formOptions(scope, now = new Date(), db = mdb, { kind = 'site' } = {}) {
  const sites = await db.INTERNAL.site
    .find(scope === null ? { status: { $ne: 'Completed' } } : { _id: { $in: scope.siteIds } })
    .select('_id title').sort({ title: 1 }).lean();
  const people = new Map();
  if (sites.length) {
    const assignments = await db.INTERNAL.assignment
      .find({
        siteId: { $in: sites.map((c) => c._id) },
        weekStart: { $gte: new Date(now.getTime() - PEOPLE_WINDOW_BACK), $lte: new Date(now.getTime() + PEOPLE_WINDOW_AHEAD) },
      })
      .populate('assignedEmployees', 'name')
      // Suppliers live on the REST connection, so the model has to be named.
      .populate({ path: 'assignedSubcontractors', select: 'Name name', model: db.REST?.supplier })
      .lean();
    const add = (siteId, value, label) => {
      const p = people.get(value) || { value, label, siteIds: [] };
      if (!p.siteIds.includes(String(siteId))) p.siteIds.push(String(siteId));
      people.set(value, p);
    };
    for (const a of assignments) {
      for (const e of a.assignedEmployees || []) if (e?._id) add(a.siteId, `e:${e._id}`, e.name || 'Employee');
      for (const s of a.assignedSubcontractors || []) if (s?._id) add(a.siteId, `s:${s._id}`, s.Name || s.name || 'Subcontractor');
    }
    // A day planned or worked on the site counts too: the site day card
    // lists people from their days, and its Induct and Brief links land here.
    const days = await db.INTERNAL.attendance
      .find({
        siteId: { $in: sites.map((c) => c._id) },
        type: 'work',
        status: { $ne: 'rejected' },
        date: { $gte: new Date(now.getTime() - PEOPLE_WINDOW_BACK), $lte: new Date(now.getTime() + PEOPLE_WINDOW_AHEAD) },
      })
      .select('siteId employeeId subcontractorId')
      .populate('employeeId', 'name')
      .populate({ path: 'subcontractorId', select: 'Name name', model: db.REST?.supplier })
      .lean();
    for (const d of days) {
      if (d.employeeId?._id) add(d.siteId, `e:${d.employeeId._id}`, d.employeeId.name || 'Employee');
      else if (d.subcontractorId?._id) add(d.siteId, `s:${d.subcontractorId._id}`, d.subcontractorId.Name || d.subcontractorId.name || 'Subcontractor');
    }
  }
  if (kind === 'company' && scope === null && db.INTERNAL.employee) {
    for (const e of await db.INTERNAL.employee.find({ status: 'active' }).select('_id name').lean()) {
      const value = `e:${e._id}`;
      if (!people.has(value)) people.set(value, { value, label: e.name || 'Employee', siteIds: [] });
    }
  }
  return { sites, people: [...people.values()].sort((a, b) => a.label.localeCompare(b.label)) };
}

/**
 * Turn the form into an induction, or return { error }. `options` are the
 * viewer's formOptions: the site and the person must both be in them.
 */
export function parseForm(body, options, user, now = new Date()) {
  const { person, siteId } = body;
  const company = body.inductionKind === 'company';
  const [kind, personId] = String(person || '').split(':');
  if (!['e', 's'].includes(kind) || !mongoose.Types.ObjectId.isValid(personId)) return { error: 'Choose who was inducted.' };
  const p = options.people.find((x) => x.value === `${kind}:${personId}`);
  if (company) {
    if (!p) return { error: "That person isn't on one of your sites in the last four weeks or the coming week." };
  } else {
    if (!mongoose.Types.ObjectId.isValid(siteId)) return { error: 'Choose the site.' };
    if (!options.sites.some((c) => String(c._id) === String(siteId))) return { error: "That site isn't one of your sites." };
    if (!p || !p.siteIds.includes(String(siteId))) return { error: "That person isn't assigned to this site in the last four weeks or the coming week." };
  }

  const date = parseYMD(body.date);
  if (!date) return { error: 'Enter the date of the induction.' };
  if (date.getTime() > now.getTime()) return { error: "The induction date can't be in the future." };
  let expiryDate = null;
  if (body.expiryDate && !company) {
    expiryDate = parseYMD(body.expiryDate);
    if (!expiryDate) return { error: 'The re-induction date is not a valid date.' };
    if (expiryDate < date) return { error: 'The re-induction date is before the induction.' };
  }
  const picked = [].concat(body.topics || []).map(String);
  const topics = (company ? COMPANY_INDUCTION_TOPICS : INDUCTION_TOPICS).filter((t) => picked.includes(t));
  if (!topics.length) return { error: 'Tick at least one topic covered.' };

  const doc = {
    kind: company ? 'company' : 'site',
    siteId: company ? null : siteId, date, expiryDate, topics,
    acknowledged: body.acknowledged === 'on' || body.acknowledged === 'true',
    inductedBy: user?._id || null,
  };
  if (kind === 'e') doc.employeeId = personId; else doc.subcontractorId = personId;
  const name = typeof body.personName === 'string' ? body.personName.trim().slice(0, 120) : '';
  if (name) {
    if (kind === 'e') return { error: 'An operative name is only for someone a subcontractor sends.' };
    doc.personName = name;
  }
  if (typeof body.notes === 'string' && body.notes.trim()) doc.notes = body.notes.trim().slice(0, 2000);
  return { doc };
}

async function recent(scope, user, db = mdb) {
  // Scoped viewers: their sites' inductions, and company inductions they gave.
  const q = scope === null ? {} : { $or: [{ siteId: { $in: scope.siteIds } }, { kind: 'company', inductedBy: user?._id || null }] };
  const rows = await db.INTERNAL.induction.find(q).sort({ date: -1 }).limit(20)
    .populate('siteId', 'title')
    .populate('employeeId', 'name')
    .lean();
  const subIds = rows.filter((r) => r.subcontractorId).map((r) => r.subcontractorId);
  const subs = new Map();
  if (subIds.length && db.REST?.supplier) {
    for (const s of await db.REST.supplier.find({ _id: { $in: subIds } }).select('Name').lean()) subs.set(String(s._id), s.Name);
  }
  return rows.map((r) => ({
    uuid: r.uuid,
    date: r.date,
    site: r.kind === 'company' ? 'Company induction' : r.siteId?.title || '',
    who: r.employeeId?.name
      || [r.personName, subs.get(String(r.subcontractorId))].filter(Boolean).join(' — ')
      || 'Unknown',
    acknowledged: !!r.acknowledged,
    expiryDate: r.expiryDate,
  }));
}

const backFor = (company) => (company ? `${BACK}?kind=company` : BACK);

export const getRecord = async (req, res, next) => {
  try {
    const company = req.query?.kind === 'company';
    const scope = await writeScopeFor(req);
    const options = await formOptions(scope, new Date(), mdb, { kind: company ? 'company' : 'site' });
    res.render(view, {
      title: company ? 'Record a company induction' : 'Record a site induction',
      ...options,
      company,
      topics: company ? COMPANY_INDUCTION_TOPICS : INDUCTION_TOPICS,
      sitesOnly: scope !== null,
      recent: await recent(scope, req.user),
      today: new Date().toISOString().slice(0, 10),
      // Pre-picked from the site day card's Induct link.
      selectedSite: String(req.query?.site || ''),
      selectedPerson: String(req.query?.person || ''),
    });
  } catch (err) {
    next(err);
  }
};

export const postRecord = async (req, res, next) => {
  const company = req.body?.inductionKind === 'company';
  const back = backFor(company);
  try {
    const scope = await writeScopeFor(req);
    if (!company && !inScope(scope, req.body.siteId)) {
      req.flash('error', "That site isn't one of your sites.");
      return res.redirect(back);
    }
    const options = await formOptions(scope, new Date(), mdb, { kind: company ? 'company' : 'site' });
    const { doc, error } = parseForm(req.body || {}, options, req.user);
    if (error) {
      req.flash('error', error);
      return res.redirect(back);
    }
    await new mdb.INTERNAL.induction(doc).save();
    logger.info(`[inductionController] ${company ? 'Company induction' : `Induction on site ${doc.siteId}`} recorded by ${req.user?._id}`);
    req.flash('success', company ? 'Company induction recorded.' : 'Site induction recorded.');
    return res.redirect(back);
  } catch (err) {
    if (err.name === 'ValidationError' || /induction/i.test(err.message || '')) {
      req.flash('error', err.message);
      return res.redirect(back);
    }
    next(err);
  }
};

export default { getRecord, postRecord, parseForm, formOptions, writeScopeFor, parseYMD };
