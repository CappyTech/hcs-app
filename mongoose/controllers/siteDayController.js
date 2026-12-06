import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { writeScopeFor } from './inductionController.js';
import { parseBrief, stashLinks, takeLinks } from './ramsController.js';
import { issueLinks, LINK_DAYS } from '../services/ramsSignService.js';
import { loadDay, londonToday, dayRange } from '../services/siteDayService.js';

/**
 * /site-day — the site day card (siteDayService): who is on each of your
 * sites today, anyone in red, and what the site needs.
 *
 *   GET  /site-day?date=yyyy-MM-dd&site=<uuid>
 *   POST /site-day/brief   one tap: record an employee briefed on a RAMS
 *
 * Site Managers and Supervisors see their own sites (the same scope as
 * /rams/brief); admins and Health & Safety on every site see every open site.
 * A firm's briefing still goes through /rams/brief, to name who it sent.
 */

const view = path.join('tailwindcss', 'healthSafety', 'siteDay');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const back = (date, site) => `/site-day?date=${date}${site ? `&site=${site}` : ''}`;

/** The day asked for: a valid date no later than today, else today. */
function dayFrom(raw, today) {
  const d = String(raw || '');
  return dayRange(d) && d <= today ? d : today;
}

export const getDay = async (req, res, next) => {
  try {
    const today = londonToday();
    const date = dayFrom(req.query?.date, today);
    const scope = await writeScopeFor(req);
    let cards = await loadDay({ siteIds: scope === null ? null : scope.siteIds, date });
    const only = UUID.test(String(req.query?.site || '')) ? String(req.query.site) : null;
    if (only) cards = cards.filter((c) => c.site.uuid === only);
    // Phone links made by a one-tap briefing wait in the session; show them once.
    for (const c of cards) {
      c.links = (await Promise.all(c.rams.map((r) => takeLinks(req, r)))).flat();
    }
    const busy = cards.filter((c) => c.people.length);
    res.render(view, {
      title: 'Site day',
      date,
      today,
      isToday: date === today,
      busy,
      quiet: cards.filter((c) => !c.people.length),
      only,
      sitesOnly: scope !== null,
      linkDays: LINK_DAYS,
    });
  } catch (err) {
    next(err);
  }
};

export const postBrief = async (req, res, next) => {
  const today = londonToday();
  const date = dayFrom(req.body?.date, today);
  const siteUuid = UUID.test(String(req.body?.site || '')) ? String(req.body.site) : '';
  const to = back(date, siteUuid);
  const fail = (msg) => { req.flash('error', msg); return res.redirect(to); };
  try {
    const scope = await writeScopeFor(req);
    const site = siteUuid ? await mdb.INTERNAL.site.findOne({ uuid: siteUuid }).select('_id').lean() : null;
    if (!site || (scope !== null && !scope.siteIds.some((s) => String(s) === String(site._id)))) return fail("That site isn't one of your sites.");
    const [card] = await loadDay({ siteIds: [site._id], date });
    if (!card) return fail('That site is closed.');

    const ramsUuid = String(req.body?.rams || '');
    const rams = UUID.test(ramsUuid) && card.rams.some((r) => r.uuid === ramsUuid)
      ? await mdb.INTERNAL.rams.findOne({ uuid: ramsUuid, status: 'Approved', siteId: site._id }).lean()
      : null;
    const person = String(req.body?.person || '');
    const planned = card.people.find((p) => p.key === person && p.kind === 'employee');
    if (!planned) return fail("That person isn't planned on this site that day.");

    // Only the planned person may be ticked; parseBrief checks the rest.
    const options = { people: [{ value: planned.key, label: planned.name, siteIds: [String(site._id)] }] };
    const { docs, error } = parseBrief({ people: [planned.key], date }, rams, options, req.user);
    if (error) return fail(error);
    // A second tap (or a slow page tapped twice) must not record them twice.
    const already = await mdb.INTERNAL.ramsBriefing.exists({ ramsId: rams._id, ramsVersion: rams.version || 1, employeeId: docs[0].employeeId });
    if (already) return fail(`${planned.name} is already briefed on ${rams.title} v${rams.version || 1}.`);
    const saved = await mdb.INTERNAL.ramsBriefing.insertMany(docs);
    const rows = saved.map((d) => ({ _id: d._id, uuid: d.uuid, label: planned.name }));
    stashLinks(req, rams, rows, await issueLinks(rows.map((r) => r._id)));
    logger.info(`[siteDayController] briefing on RAMS ${rams.uuid} recorded from the day card by ${req.user?._id}`);
    req.flash('success', `Recorded ${planned.name} briefed on ${rams.title} v${rams.version || 1}. They can scan the code below to confirm on their own phone.`);
    return res.redirect(to);
  } catch (err) {
    next(err);
  }
};

export default { getDay, postBrief };
