import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { writeScopeFor, formOptions, parseYMD } from './inductionController.js';
import { loadPlanned, londonToday, dayRange } from '../services/siteDayService.js';
import talks, { ramsText, suggestTalks, parseTalkForm, textChanged, parseAttendees, addStarters } from '../services/toolboxTalkService.js';

/**
 * /toolbox-talks — the talk library and talks given on site (RAMS PR 11).
 *
 *   GET  /toolbox-talks                     the library
 *   GET  /toolbox-talks/new                 write one          ┐ Health & Safety
 *   POST /toolbox-talks/new                                    │ on every site
 *   POST /toolbox-talks/starters            add the starter talks│ (and admins)
 *   GET  /toolbox-talks/:uuid/edit          change one          │
 *   POST /toolbox-talks/:uuid                                   │
 *   POST /toolbox-talks/:uuid/status        publish, retire     ┘
 *   GET  /toolbox-talks/:uuid               read one
 *   GET  /toolbox-talks/give?site=<uuid>    suggested talks for the site, then
 *                                             tick who attended (&talk=<uuid>)
 *   POST /toolbox-talks/give
 *   GET  /toolbox-talks/given?site=<uuid>   talks given, newest first
 *
 * Site Managers and Supervisors (Health & Safety at edit on their own sites)
 * read published talks and give them on their sites: the same scope as the
 * site day card. Writing and publishing the library is company-wide.
 */

const view = (name) => path.join('tailwindcss', 'healthSafety', name);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const inScope = (scope, siteId) => scope === null || scope.siteIds.some((s) => String(s) === String(siteId));
const DAY_MS = 24 * 60 * 60 * 1000;

async function sitesFor(scope) {
  const q = scope === null ? { status: { $ne: 'Completed' } } : { _id: { $in: scope.siteIds }, status: { $ne: 'Completed' } };
  return mdb.INTERNAL.site.find(q).select('_id uuid title').sort({ title: 1 }).lean();
}

async function talkFor(req, scope) {
  const uuid = String(req.params.uuid || '');
  if (!UUID.test(uuid)) return null;
  const talk = await mdb.INTERNAL.toolboxTalk.findOne({ uuid }).lean();
  // Only the library's editors see drafts and retired talks.
  if (!talk || (scope !== null && talk.status !== 'Published')) return null;
  return talk;
}

const editorOnly = (scope, next) => {
  if (scope === null) return false;
  next(fail(403, 'Only Health & Safety can change the talk library.'));
  return true;
};

export const getLibrary = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const q = scope === null ? {} : { status: 'Published' };
    const list = await mdb.INTERNAL.toolboxTalk.find(q).select('uuid title summary status version months matchWords starterKey').sort({ title: 1 }).lean();
    const order = { Published: 0, Draft: 1, Retired: 2 };
    res.render(view('toolboxTalks'), {
      title: 'Toolbox talks',
      talks: list.sort((a, b) => order[a.status] - order[b.status] || a.title.localeCompare(b.title)),
      canEdit: scope === null,
      sites: await sitesFor(scope),
    });
  } catch (err) {
    next(err);
  }
};

const formView = (res, talk, extra = {}) => res.render(view('toolboxTalkForm'), {
  title: talk?.uuid ? `Edit ${talk.title}` : 'New toolbox talk',
  talk: talk || {},
  quillEditor: true,
  ...extra,
});

export const getNew = async (req, res, next) => {
  try {
    if (editorOnly(await writeScopeFor(req), next)) return;
    formView(res, null);
  } catch (err) {
    next(err);
  }
};

export const postNew = async (req, res, next) => {
  try {
    if (editorOnly(await writeScopeFor(req), next)) return;
    const parsed = parseTalkForm(req.body || {});
    if (parsed.error) {
      req.flash('error', parsed.error);
      return res.redirect('/toolbox-talks/new');
    }
    const talk = await new mdb.INTERNAL.toolboxTalk({ ...parsed.fields, status: 'Draft', createdBy: req.user?._id || null, updatedBy: req.user?._id || null }).save();
    logger.info(`[toolboxTalkController] talk ${talk.uuid} added by ${req.user?._id}`);
    req.flash('success', `Saved ${talk.title} as a draft. Publish it when it's ready to give.`);
    return res.redirect(`/toolbox-talks/${talk.uuid}`);
  } catch (err) {
    next(err);
  }
};

export const postStarters = async (req, res, next) => {
  try {
    if (editorOnly(await writeScopeFor(req), next)) return;
    const n = await addStarters(req.user);
    logger.info(`[toolboxTalkController] ${n} starter talk(s) added by ${req.user?._id}`);
    req.flash('success', n
      ? `Added ${n} starter talk${n === 1 ? '' : 's'} as drafts. Read each one, change it to fit how you work, then publish it.`
      : 'The starter talks are in the library already.');
    return res.redirect('/toolbox-talks');
  } catch (err) {
    next(err);
  }
};

export const getEdit = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    if (editorOnly(scope, next)) return;
    const talk = await talkFor(req, scope);
    if (!talk) return next(fail(404, 'Not found.'));
    formView(res, talk);
  } catch (err) {
    next(err);
  }
};

export const postEdit = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    if (editorOnly(scope, next)) return;
    const talk = await talkFor(req, scope);
    if (!talk) return next(fail(404, 'Not found.'));
    const parsed = parseTalkForm(req.body || {});
    if (parsed.error) {
      req.flash('error', parsed.error);
      return res.redirect(`/toolbox-talks/${talk.uuid}/edit`);
    }
    // Once given, a talk's records point at the version given; changing the
    // words of a published talk, or of one given at this version and since
    // put back to draft or retired, makes the next version.
    const bump = textChanged(talk, parsed.fields) && (talk.status === 'Published'
      || !!(await mdb.INTERNAL.toolboxTalkRecord.exists({ talkId: talk._id, talkVersion: talk.version || 1 })));
    await mdb.INTERNAL.toolboxTalk.updateOne({ _id: talk._id }, {
      $set: { ...parsed.fields, updatedBy: req.user?._id || null, ...(bump ? { version: (talk.version || 1) + 1 } : {}) },
    });
    logger.info(`[toolboxTalkController] talk ${talk.uuid} saved${bump ? ' (new version)' : ''} by ${req.user?._id}`);
    req.flash('success', bump ? `Saved ${parsed.fields.title} as version ${(talk.version || 1) + 1}.` : `Saved ${parsed.fields.title}.`);
    return res.redirect(`/toolbox-talks/${talk.uuid}`);
  } catch (err) {
    next(err);
  }
};

export const postStatus = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    if (editorOnly(scope, next)) return;
    const talk = await talkFor(req, scope);
    if (!talk) return next(fail(404, 'Not found.'));
    const to = String(req.body?.status || '');
    if (!['Draft', 'Published', 'Retired'].includes(to)) return next(fail(400, 'Choose publish, retire or back to draft.'));
    if (to === 'Published' && !(talk.contentHtml || '').replace(/<[^>]*>/g, '').trim() && !(talk.keyPoints || []).length) {
      req.flash('error', 'Write what the talk says before publishing it.');
      return res.redirect(`/toolbox-talks/${talk.uuid}`);
    }
    await mdb.INTERNAL.toolboxTalk.updateOne({ _id: talk._id }, { $set: { status: to, updatedBy: req.user?._id || null } });
    logger.info(`[toolboxTalkController] talk ${talk.uuid} ${talk.status} -> ${to} by ${req.user?._id}`);
    const said = { Published: 'published: it can be suggested and given on site', Retired: 'retired: it won\'t be suggested again', Draft: 'back to draft' };
    req.flash('success', `${talk.title} is ${said[to]}.`);
    return res.redirect(`/toolbox-talks/${talk.uuid}`);
  } catch (err) {
    next(err);
  }
};

export const getTalk = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const talk = await talkFor(req, scope);
    if (!talk) return next(fail(404, 'Not found.'));
    const given = await mdb.INTERNAL.toolboxTalkRecord.countDocuments({ talkId: talk._id, ...(scope === null ? {} : { siteId: { $in: scope.siteIds } }) });
    res.render(view('toolboxTalkRead'), {
      title: talk.title,
      talk,
      canEdit: scope === null,
      given,
      site: UUID.test(String(req.query?.site || '')) ? String(req.query.site) : '',
    });
  } catch (err) {
    next(err);
  }
};

/** The give page's data for one site, or null when it isn't the viewer's. */
async function giveData(scope, siteUuid, date) {
  const site = UUID.test(siteUuid) ? await mdb.INTERNAL.site.findOne({ uuid: siteUuid, status: { $ne: 'Completed' } }).select('_id uuid title').lean() : null;
  if (!site || !inScope(scope, site._id)) return null;
  const range = dayRange(date);
  const [published, rams, records, options, planned] = await Promise.all([
    mdb.INTERNAL.toolboxTalk.find({ status: 'Published' }).select('uuid title summary status matchWords months version').lean(),
    mdb.INTERNAL.rams.find({ status: 'Approved', siteId: site._id }).select('title scope hazards plantOther linkedAssessments tasks hazardRows plant').lean(),
    mdb.INTERNAL.toolboxTalkRecord.find({ siteId: site._id }).select('talkId date').sort({ date: -1 }).limit(500).lean(),
    formOptions(scope),
    range ? loadPlanned([site._id], range[0], range[1]) : new Map(),
  ]);
  const plannedHere = planned.get(String(site._id));
  const plannedKeys = new Set(plannedHere ? [...plannedHere.planned.keys()] : []);
  // Planned that day first, then anyone else on the site around now.
  const people = new Map();
  for (const p of plannedHere ? plannedHere.planned.values() : []) people.set(p.key, { value: p.key, label: p.name });
  for (const p of options.people) if (p.siteIds.includes(String(site._id)) && !people.has(p.value)) people.set(p.value, { value: p.value, label: p.label });
  return {
    site,
    suggestions: suggestTalks({ talks: published, text: ramsText(rams), records, today: range ? range[0] : new Date() }),
    noRams: !rams.length,
    people: [...people.values()].map((p) => ({ ...p, planned: plannedKeys.has(p.value) }))
      .sort((a, b) => Number(b.planned) - Number(a.planned) || a.label.localeCompare(b.label)),
  };
}

export const getGive = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const sites = await sitesFor(scope);
    const siteUuid = String(req.query?.site || (sites.length === 1 ? sites[0].uuid : ''));
    const today = londonToday();
    const data = siteUuid ? await giveData(scope, siteUuid, today) : null;
    const talkUuid = String(req.query?.talk || '');
    const chosen = data && UUID.test(talkUuid) ? data.suggestions.find((s) => s.talk.uuid === talkUuid) : null;
    res.render(view('toolboxTalkGive'), {
      title: 'Give a toolbox talk',
      sites,
      sitesOnly: scope !== null,
      data,
      chosen,
      today,
      from: req.query?.from === 'site-day' ? 'site-day' : '',
    });
  } catch (err) {
    next(err);
  }
};

export const postGive = async (req, res, next) => {
  const siteUuid = String(req.body?.site || '');
  const talkUuid = String(req.body?.talk || '');
  const from = req.body?.from === 'site-day' ? 'site-day' : '';
  const again = `/toolbox-talks/give?site=${UUID.test(siteUuid) ? siteUuid : ''}${UUID.test(talkUuid) ? `&talk=${talkUuid}` : ''}${from ? '&from=site-day' : ''}`;
  try {
    const scope = await writeScopeFor(req);
    const today = londonToday();
    const ymd = parseYMD(req.body?.date) ? String(req.body.date) : null;
    if (!ymd || ymd > today) {
      req.flash('error', 'Enter the date it was given (today or earlier).');
      return res.redirect(again);
    }
    const data = await giveData(scope, siteUuid, ymd);
    if (!data) {
      req.flash('error', 'Choose one of your open sites.');
      return res.redirect('/toolbox-talks/give');
    }
    const talk = UUID.test(talkUuid) ? await mdb.INTERNAL.toolboxTalk.findOne({ uuid: talkUuid, status: 'Published' }).lean() : null;
    if (!talk) {
      req.flash('error', 'Choose a published talk.');
      return res.redirect(`/toolbox-talks/give?site=${data.site.uuid}`);
    }
    const parsed = parseAttendees(req.body || {}, data.people);
    if (parsed.error) {
      req.flash('error', parsed.error);
      return res.redirect(again);
    }
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 1000) : '';
    const rec = await new mdb.INTERNAL.toolboxTalkRecord({
      talkId: talk._id,
      talkVersion: talk.version || 1,
      talkTitle: talk.title,
      siteId: data.site._id,
      date: dayRange(ymd)[0],
      givenBy: req.user?._id || null,
      givenByName: req.user?.name || req.user?.username || '',
      attendees: parsed.attendees,
      ...(notes ? { notes } : {}),
    }).save();
    const count = parsed.attendees.reduce((n, a) => n + Math.max(1, (a.operatives || []).length), 0);
    logger.info(`[toolboxTalkController] talk ${talk.uuid} given on site ${data.site._id} (${rec.uuid}) by ${req.user?._id}`);
    req.flash('success', `Recorded ${talk.title} on ${data.site.title}, with ${count} ${count === 1 ? 'person' : 'people'}.`);
    return res.redirect(from === 'site-day' ? `/site-day?site=${data.site.uuid}` : `/toolbox-talks/given?site=${data.site.uuid}`);
  } catch (err) {
    if (err.name === 'ValidationError' || /Tick who/.test(err.message || '')) {
      req.flash('error', err.message);
      return res.redirect(again);
    }
    next(err);
  }
};

export const getGiven = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const sites = await sitesFor(scope);
    const only = UUID.test(String(req.query?.site || '')) ? String(req.query.site) : null;
    const shown = only ? sites.filter((s) => s.uuid === only) : sites;
    const ids = scope === null && !only ? null : shown.map((s) => s._id);
    const rows = await mdb.INTERNAL.toolboxTalkRecord
      .find(ids === null ? { date: { $gte: new Date(Date.now() - 365 * DAY_MS) } } : { siteId: { $in: ids } })
      .sort({ date: -1, createdAt: -1 }).limit(300).lean();
    const talkUuids = new Map((await mdb.INTERNAL.toolboxTalk.find({ _id: { $in: [...new Set(rows.map((r) => String(r.talkId)))] } }).select('uuid').lean())
      .map((t) => [String(t._id), t.uuid]));
    const siteById = new Map(sites.map((s) => [String(s._id), s]));
    res.render(view('toolboxTalkGiven'), {
      title: 'Toolbox talks given',
      rows: rows.map((r) => ({ ...r, talkUuid: talkUuids.get(String(r.talkId)), site: siteById.get(String(r.siteId)) })),
      sites,
      only,
    });
  } catch (err) {
    next(err);
  }
};

export default { getLibrary, getNew, postNew, postStarters, getEdit, postEdit, postStatus, getTalk, getGive, postGive, getGiven, talks };
