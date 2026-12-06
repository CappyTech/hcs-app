import path from 'path';
import mongoose from 'mongoose';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { writeScopeFor, formOptions, parseYMD } from './inductionController.js';
import { EXPLAINED_HOW } from '../models/mongoose/INTERNAL/ramsBriefing.js';
import { personKey, versionIds } from '../services/ramsPrintService.js';
import qrcode from 'qrcode';
import { issueLinks, linkUrl, LINK_DAYS } from '../services/ramsSignService.js';

/**
 * /rams/brief — record who was briefed on a RAMS (Health & Safety, phase 5c).
 *
 * Two steps on one page: pick an approved RAMS on one of your sites
 * (?rams=<uuid>), then tick the people assigned to that site who were
 * briefed. Site Managers and Supervisors see only their own sites (the same
 * scope and people window as /inductions/record); admins and Health & Safety
 * on every site see every open site. Everything is checked again on save.
 *
 * Saving also makes a one-time link per person (worker sign-off,
 * ramsSignService), shown once as a QR code for them to scan and confirm on
 * their own phone. The tokens wait in the session until the page shows them;
 * only their hashes are stored. POST /rams/brief/:uuid/link makes a new one.
 */

const view = path.join('tailwindcss', 'healthSafety', 'ramsBrief');
const BACK = '/rams/brief';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Approved RAMS on the sites in `options`. */
async function approvedRams(options, db = mdb) {
  if (!options.sites.length) return [];
  return db.INTERNAL.rams
    .find({ status: 'Approved', siteId: { $in: options.sites.map((c) => c._id) } })
    .select('uuid title reference version siteId reviewDate supersedes')
    .sort({ title: 1 })
    .lean();
}

/**
 * The briefings to save, or { error }. `rams` is the chosen approved RAMS
 * (already limited to the viewer's sites); `options` from formOptions.
 */
export function parseBrief(body, rams, options, user) {
  if (!rams) return { error: 'Choose an approved RAMS on one of your sites.' };
  const site = String(rams.siteId);
  const date = parseYMD(body.date);
  if (!date) return { error: 'Enter the date of the briefing.' };
  const notOnSite = "Someone ticked isn't assigned to this site in the last four weeks or the coming week.";
  const onSite = (value) => {
    const p = options.people.find((x) => x.value === value);
    return p && p.siteIds.includes(site);
  };

  // Shared by every row: how it was explained, and notes.
  const common = { ramsId: rams._id, siteId: rams.siteId, ramsVersion: rams.version || 1, date, briefedBy: user?._id || null };
  const how = EXPLAINED_HOW.filter((h) => [].concat(body.explainedHow || []).map(String).includes(h));
  if (how.length) common.explainedHow = how;
  const note = typeof body.explainedNote === 'string' ? body.explainedNote.trim().slice(0, 200) : '';
  if (note) common.explainedNote = note;
  if (typeof body.notes === 'string' && body.notes.trim()) common.notes = body.notes.trim().slice(0, 1000);

  const docs = [];
  for (const value of [...new Set([].concat(body.people || []).map(String))]) {
    const [kind, id] = value.split(':');
    if (!['e', 's'].includes(kind) || !mongoose.Types.ObjectId.isValid(id) || !onSite(value)) return { error: notOnSite };
    docs.push({ ...common, [kind === 'e' ? 'employeeId' : 'subcontractorId']: id });
  }

  // A subcontractor's operatives, named: one firm and one name per row.
  const firms = [].concat(body.operativeFirm ?? []).map(String);
  const names = [].concat(body.operativeName ?? []).map((n) => String(n).replace(/\s+/g, ' ').trim().slice(0, 120));
  const seen = new Set();
  for (let i = 0; i < Math.max(firms.length, names.length); i++) {
    const firm = firms[i] || '';
    const name = names[i] || '';
    if (!name && !firm) continue;
    if (!name) return { error: 'Give the name of each operative.' };
    const [kind, id] = firm.split(':');
    if (kind !== 's' || !mongoose.Types.ObjectId.isValid(id)) return { error: `Choose the subcontractor ${name} works for.` };
    if (!onSite(firm)) return { error: `The subcontractor ${name} works for isn't assigned to this site in the last four weeks or the coming week.` };
    const key = `${id}:${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    docs.push({ ...common, subcontractorId: id, personName: name });
  }

  if (!docs.length) return { error: 'Tick who was briefed, or name the operatives.' };
  return { docs };
}

/**
 * Who on the site hasn't signed this version: the people planned there, and
 * operatives named on an earlier briefing (`briefed` rows, newest first,
 * subcontractor names in subName).
 */
export function unsignedOnSite(people, briefed, version) {
  const signed = new Set(briefed.filter((b) => (b.ramsVersion || 1) === version).map(personKey));
  const out = people.filter((p) => !signed.has(p.value)).map((p) => ({ key: p.value, label: p.label }));
  const named = new Set();
  for (const b of briefed) {
    const key = personKey(b);
    if (!b.personName || !b.subcontractorId || signed.has(key) || named.has(key)) continue;
    named.add(key);
    out.push({ key, label: `${b.personName} (${b.subName || 'subcontractor'})` });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

/** Who a briefing row is, from the form's people list. */
function briefingLabel(b, people) {
  const label = (v) => people.find((p) => p.value === v)?.label;
  if (b.employeeId) return label(`e:${b.employeeId}`) || 'Employee';
  const firm = label(`s:${b.subcontractorId}`) || 'Subcontractor';
  return b.personName ? `${b.personName} (${firm})` : firm;
}

const SESSION_KEY = 'ramsSignLinks';

/** Hold new one-time links in the session until /rams/brief shows them. */
export function stashLinks(req, rams, rows, tokens) {
  if (!req.session) return;
  const replaced = new Set(rows.map((r) => r.uuid));
  const keep = (req.session[SESSION_KEY] || []).filter((l) => !replaced.has(l.briefing));
  for (const r of rows) {
    const token = tokens.get(String(r._id));
    if (token) keep.push({ rams: rams.uuid, briefing: r.uuid, label: r.label, token });
  }
  req.session[SESSION_KEY] = keep.slice(-60);
}

/** Take this RAMS's waiting links out of the session, with their QR codes. */
export async function takeLinks(req, rams) {
  const all = req.session?.[SESSION_KEY] || [];
  const mine = all.filter((l) => l.rams === rams.uuid);
  if (!mine.length) return [];
  req.session[SESSION_KEY] = all.filter((l) => l.rams !== rams.uuid);
  const base = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
  return Promise.all(mine.map(async (l) => {
    const url = linkUrl(base, l.token);
    return { label: l.label, url, qr: await qrcode.toDataURL(url, { margin: 1, width: 220 }) };
  }));
}

async function load(req) {
  const scope = await writeScopeFor(req);
  const options = await formOptions(scope);
  const ramsList = await approvedRams(options);
  const wanted = String(req.query?.rams || req.body?.rams || '');
  const rams = UUID.test(wanted) ? ramsList.find((r) => r.uuid === wanted) || null : null;
  return { scope, options, ramsList, rams };
}

export const getBrief = async (req, res, next) => {
  try {
    const { scope, options, ramsList, rams } = await load(req);
    const site = rams ? String(rams.siteId) : null;
    let briefed = [];
    if (rams) {
      // Earlier versions too: their people show as needing briefing again.
      const ids = await versionIds(rams);
      briefed = await mdb.INTERNAL.ramsBriefing.find({ ramsId: { $in: ids } })
        .sort({ date: -1 }).limit(1000)
        .populate('employeeId', 'name')
        .lean();
      const subIds = briefed.filter((b) => b.subcontractorId).map((b) => b.subcontractorId);
      if (subIds.length && mdb.REST?.supplier) {
        const names = new Map((await mdb.REST.supplier.find({ _id: { $in: subIds } }).select('Name').lean())
          .map((s) => [String(s._id), s.Name]));
        for (const b of briefed) if (b.subcontractorId) b.subName = names.get(String(b.subcontractorId));
      }
    }
    const people = site ? options.people.filter((p) => p.siteIds.includes(site)) : [];
    res.render(view, {
      title: 'RAMS briefing',
      sites: options.sites,
      ramsList,
      rams,
      people,
      firms: people.filter((p) => p.value.startsWith('s:')),
      unsigned: rams ? unsignedOnSite(people, briefed, rams.version || 1) : [],
      explainedHow: EXPLAINED_HOW,
      briefed,
      sitesOnly: scope !== null,
      today: new Date().toISOString().slice(0, 10),
      links: rams ? await takeLinks(req, rams) : [],
      linkDays: LINK_DAYS,
      confirmedCount: rams ? briefed.filter((b) => b.confirmedAt && (b.ramsVersion || 1) === (rams.version || 1)).length : 0,
    });
  } catch (err) {
    next(err);
  }
};

export const postBrief = async (req, res, next) => {
  try {
    const { options, rams } = await load(req);
    const back = rams ? `${BACK}?rams=${rams.uuid}` : BACK;
    const { docs, error } = parseBrief(req.body || {}, rams, options, req.user);
    if (error) {
      req.flash('error', error);
      return res.redirect(back);
    }
    const saved = await mdb.INTERNAL.ramsBriefing.insertMany(docs);
    logger.info(`[ramsController] ${docs.length} briefing(s) recorded on RAMS ${rams.uuid} by ${req.user?._id}`);
    const rows = saved.map((d) => ({ _id: d._id, uuid: d.uuid, label: briefingLabel(d, options.people) }));
    stashLinks(req, rams, rows, await issueLinks(rows.map((r) => r._id)));
    req.flash('success', `Recorded ${docs.length} ${docs.length === 1 ? 'person' : 'people'} briefed. Each can scan their code below to confirm on their own phone.`);
    return res.redirect(back);
  } catch (err) {
    if (err.name === 'ValidationError') {
      req.flash('error', err.message);
      return res.redirect(BACK);
    }
    next(err);
  }
};

/**
 * POST /rams/brief/:uuid/link — a new one-time link for someone briefed on
 * the current version who hasn't confirmed (lost it, or it ran out). Any
 * earlier link for them stops working.
 */
export const postNewLink = async (req, res, next) => {
  try {
    const { options, rams } = await load(req);
    if (!rams) {
      req.flash('error', 'Choose an approved RAMS on one of your sites.');
      return res.redirect(BACK);
    }
    const back = `${BACK}?rams=${rams.uuid}`;
    const uuid = String(req.params.uuid || '');
    const b = UUID.test(uuid)
      ? await mdb.INTERNAL.ramsBriefing.findOne({ uuid, ramsId: rams._id, ramsVersion: rams.version || 1, confirmedAt: null }).lean()
      : null;
    if (!b) {
      req.flash('error', 'That briefing is confirmed already, or is for an older version.');
      return res.redirect(back);
    }
    const row = { _id: b._id, uuid: b.uuid, label: briefingLabel(b, options.people) };
    stashLinks(req, rams, [row], await issueLinks([b._id]));
    logger.info(`[ramsController] new sign-off link for briefing ${b.uuid} by ${req.user?._id}`);
    return res.redirect(back);
  } catch (err) {
    next(err);
  }
};

export default { getBrief, postBrief, parseBrief, unsignedOnSite, postNewLink };
