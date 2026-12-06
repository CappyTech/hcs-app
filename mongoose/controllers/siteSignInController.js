import path from 'path';
import { format } from 'date-fns';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import approval from '../services/attendanceApprovalService.js';
import { needsFor, hasNeeds, signAll } from '../services/siteSignInService.js';

/**
 * Sign-in on confirm (siteSignInService): the page between a person's
 * Confirm button and their confirmed day, when there is something for them
 * to sign or to know about on that site.
 *
 *   GET  /attendance/:uuid/sign-in
 *   POST /attendance/:uuid/sign-in   sign everything listed, and confirm
 *                                    the day if it is planned and has come
 *
 * Only the person the day is for. A day already confirmed or recorded by
 * them (self-submitted) shows the same page to sign, without confirming.
 */

const view = path.join('tailwindcss', 'attendance', 'signIn');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const dailyFor = (record) => `/daily/${format(new Date(record.date), 'yyyy-MM-dd')}`;

/** The user's own record, or { error }. */
async function ownRecord(req) {
  const uuid = String(req.params.uuid || '');
  const record = UUID.test(uuid) ? await mdb.INTERNAL.attendance.findOne({ uuid }).lean() : null;
  if (!record) return { error: 'Attendance record not found.' };
  if (!approval.isOwner(req.user, record)) return { error: 'You can only sign in for your own days.' };
  if (record.status === 'rejected') return { error: 'This day was rejected.' };
  if (!approval.isDue(record)) return { error: "This day hasn't come yet." };
  return { record };
}

/** Whether this visit confirms the day as well (a planned day of theirs that has come). */
const confirms = (req, record) => approval.decideConfirm({ user: req.user }, record).ok;

export const getSignIn = async (req, res, next) => {
  try {
    const { record, error } = await ownRecord(req);
    if (error) {
      req.flash('error', error);
      return res.redirect('/daily');
    }
    const needs = await needsFor(record);
    const confirming = confirms(req, record);
    if (!hasNeeds(needs) && !confirming) {
      req.flash('success', 'Nothing to sign for this site.');
      return res.redirect(dailyFor(record));
    }
    res.render(view, {
      title: confirming ? 'Confirm your day' : 'Sign in to site',
      record,
      day: format(new Date(record.date), 'EEEE d MMMM yyyy'),
      back: dailyFor(record),
      confirming,
      ...needs,
    });
  } catch (err) {
    next(err);
  }
};

export const postSignIn = async (req, res, next) => {
  try {
    const { record, error } = await ownRecord(req);
    if (error) {
      req.flash('error', error);
      return res.redirect('/daily');
    }
    const here = `/attendance/${record.uuid}/sign-in`;
    const needs = await needsFor(record);
    if (needs.sign.length && req.body?.understood !== 'yes') {
      req.flash('error', 'Tick the box to sign for the inductions and RAMS listed.');
      return res.redirect(here);
    }
    const signed = needs.sign.length ? await signAll(record, req.user) : 0;
    if (signed) logger.info(`[siteSignIn] ${signed} signed by user ${req.user?._id} for attendance ${record.uuid}`);

    if (confirms(req, record)) {
      const result = await approval.confirmOne(req, record.uuid);
      if (!result.ok) {
        req.flash('error', result.reason);
        return res.redirect(dailyFor(record));
      }
      logger.info(`[siteSignIn] attendance ${record.uuid} confirmed by ${req.user?._id}`);
      req.flash('success', signed
        ? `Signed in: ${signed} signed, and your day is confirmed. It's pending until the week is approved.`
        : "Confirmed. It's pending until the week is approved.");
    } else {
      req.flash('success', signed ? `Signed: ${signed}.` : 'Nothing left to sign.');
    }
    return res.redirect(dailyFor(record));
  } catch (err) {
    next(err);
  }
};

export default { getSignIn, postSignIn };
