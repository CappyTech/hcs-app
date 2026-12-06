import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { printLocals } from './ramsPrintController.js';
import {
  statement, confirmProblem, parseConfirm, mineFilter, briefingsFor, findByToken, confirm, looksLikeToken,
} from '../services/ramsSignService.js';

/**
 * Worker sign-off (ramsSignService): the person briefed reads the RAMS on
 * their own phone and confirms they understood it.
 *
 *   GET  /my-rams              signed in: RAMS waiting for me, and confirmed
 *   GET  /my-rams/:uuid        my copy of the RAMS for this briefing + confirm
 *   POST /my-rams/:uuid
 *   GET  /sign-rams?t=…        one-time link, no sign-in (public path)
 *   POST /sign-rams
 *
 * The worker's copy leaves out the people, cards and sign-on sheet: it is
 * the RAMS itself, not the site's records.
 */

const listView = path.join('tailwindcss', 'healthSafety', 'myRams');
const docView = path.join('tailwindcss', 'healthSafety', 'ramsPrint');
const doneView = path.join('tailwindcss', 'healthSafety', 'ramsSignDone');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

const LOGO_MIME = /^image\/(png|jpe?g|gif|webp)$/;

/**
 * The letterhead logo inline: its own route needs sign-in and access to
 * the company documents, which a worker may not have. Dropped if it isn't
 * a plain image.
 */
export async function inlineLogo(db = mdb) {
  const l = await db.INTERNAL.letterhead.findOne().select('logoData logoMime').lean();
  if (!l?.logoData || !LOGO_MIME.test(l.logoMime || '')) return '';
  const bytes = Buffer.isBuffer(l.logoData) ? l.logoData : Buffer.from(l.logoData.buffer || l.logoData);
  return bytes.length ? `data:${l.logoMime};base64,${bytes.toString('base64')}` : '';
}

/** The RAMS document for a worker: no people, cards or sign-on sheet in the locals at all. */
async function workerLocals(rams, worker) {
  const [locals, logo] = await Promise.all([printLocals(rams), inlineLogo()]);
  return {
    ...locals,
    people: [],
    letterhead: { ...locals.letterhead, logoPath: logo },
    worker: { statement: statement(rams), ...worker },
  };
}

async function myBriefing(req) {
  const uuid = String(req.params.uuid || '');
  const filter = mineFilter(req.user);
  if (!UUID.test(uuid) || !filter) return null;
  const briefing = await mdb.INTERNAL.ramsBriefing.findOne({ uuid, ...filter }).lean();
  if (!briefing) return null;
  const rams = await mdb.INTERNAL.rams.findById(briefing.ramsId).lean();
  return rams ? { briefing, rams } : null;
}

export const getMine = async (req, res, next) => {
  try {
    const { linked, waiting, done } = await briefingsFor(req.user);
    res.render(listView, { title: 'My RAMS', linked, waiting, done });
  } catch (err) {
    next(err);
  }
};

export const getMineOne = async (req, res, next) => {
  try {
    const found = await myBriefing(req);
    if (!found) return next(fail(404, 'Briefing not found.'));
    const { briefing, rams } = found;
    res.render(docView, await workerLocals(rams, {
      action: `/my-rams/${briefing.uuid}`,
      back: '/my-rams',
      needName: false,
      confirmedAt: briefing.confirmedAt,
      problem: confirmProblem(briefing, rams),
    }));
  } catch (err) {
    next(err);
  }
};

export const postMineOne = async (req, res, next) => {
  try {
    const found = await myBriefing(req);
    if (!found) return next(fail(404, 'Briefing not found.'));
    const { briefing, rams } = found;
    const back = `/my-rams/${briefing.uuid}`;
    if (briefing.confirmedAt) return res.redirect(back);
    const problem = confirmProblem(briefing, rams);
    const { fields, error } = problem ? { error: problem } : parseConfirm(req.body || {}, { via: 'account', user: req.user });
    if (error) {
      req.flash('error', error);
      return res.redirect(back);
    }
    await confirm(briefing, fields);
    logger.info(`[ramsSign] briefing ${briefing.uuid} confirmed by user ${req.user?._id} (RAMS ${rams.uuid} v${briefing.ramsVersion || 1})`);
    req.flash('success', `Confirmed: ${rams.title}, version ${rams.version || 1}.`);
    return res.redirect('/my-rams');
  } catch (err) {
    next(err);
  }
};

const gone = (res) => res.status(410).render(doneView, {
  title: 'RAMS link',
  ok: false,
  message: 'This link has been used or has run out. Ask the person who briefed you for a new one.',
});

export const getLink = async (req, res, next) => {
  try {
    const token = String(req.query?.t || '');
    const briefing = await findByToken(token);
    if (!briefing) return gone(res);
    const rams = await mdb.INTERNAL.rams.findById(briefing.ramsId).lean();
    if (!rams) return gone(res);
    res.render(docView, await workerLocals(rams, {
      action: '/sign-rams',
      token,
      needName: true,
      problem: confirmProblem(briefing, rams),
    }));
  } catch (err) {
    next(err);
  }
};

export const postLink = async (req, res, next) => {
  try {
    const token = String(req.body?.t || '');
    const briefing = await findByToken(token);
    if (!briefing) return gone(res);
    const rams = await mdb.INTERNAL.rams.findById(briefing.ramsId).lean();
    const problem = confirmProblem(briefing, rams);
    const { fields, error } = problem ? { error: problem } : parseConfirm(req.body || {}, { via: 'link' });
    if (error) {
      req.flash('error', error);
      return res.redirect(looksLikeToken(token) ? `/sign-rams?t=${encodeURIComponent(token)}` : '/sign-rams');
    }
    if (!(await confirm(briefing, fields))) return gone(res);
    logger.info(`[ramsSign] briefing ${briefing.uuid} confirmed by one-time link (RAMS ${rams.uuid} v${briefing.ramsVersion || 1})`);
    return res.render(doneView, {
      title: 'RAMS confirmed',
      ok: true,
      message: `Thank you, ${fields.confirmedName}. You have confirmed ${rams.title}, version ${rams.version || 1}.`,
    });
  } catch (err) {
    next(err);
  }
};

export default { getMine, getMineOne, postMineOne, getLink, postLink };
