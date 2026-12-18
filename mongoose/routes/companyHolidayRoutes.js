/**
 * companyHolidayRoutes — the quick ways to add company holidays.
 *
 *   GET  /holidaycustom/create (opened as /holidaycustoms/new)   From–To form
 *   POST /holidaycustom                                         one record per day of the run
 *   GET/POST /holidaycustoms/calendar   tick and untick days, two months at a time
 *
 * holidayCustom's CRUD config lists 'create' in customRoutes, so the generic
 * one-date form steps aside and the friendly /holidaycustoms/new address
 * (addressRoutes) opens this one. Editing one record still uses the generic
 * pages (/holidaycustoms/<uuid>/edit).
 */
import express from 'express';
import path from 'path';
import logger from '../../services/loggerService.js';
import { guardsFor, canUseAction } from './CRUDRoutes.js';
import svc from '../services/companyHolidayService.js';

const router = express.Router();
const MODEL = 'holidayCustom';
const view = (name) => path.join('tailwindcss', 'holiday', name);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ── From–To ──────────────────────────────────────────────────────────────
function renderRange(res, form = {}, errors = [], status = 200) {
  return res.status(status).render(view('company-range'), {
    title: 'Add company holidays',
    form: { title: '', from: '', to: '', notes: '', skipWeekends: false, ...form },
    errors,
    maxDays: svc.MAX_DAYS,
  });
}

router.get('/holidaycustom/create', ...guardsFor(MODEL, 'create'), (req, res) => {
  const from = svc.isDayKey(req.query.date) ? req.query.date : '';
  renderRange(res, { from, to: from });
});

router.post('/holidaycustom', ...guardsFor(MODEL, 'create'), async (req, res, next) => {
  const form = {
    title: String(req.body.title || '').trim(),
    from: String(req.body.from || ''),
    to: String(req.body.to || '').trim() || String(req.body.from || ''),
    notes: String(req.body.notes || '').trim(),
    skipWeekends: req.body.skipWeekends === 'on' || req.body.skipWeekends === 'true',
  };
  const errors = [];
  if (!form.title) errors.push('Give the holiday a title.');
  if (!svc.isDayKey(form.from)) errors.push('Choose the first day.');
  else if (!svc.isDayKey(form.to)) errors.push('Choose the last day, or leave it empty for one day.');
  else if (form.to < form.from) errors.push('The last day is before the first day.');
  const days = errors.length ? [] : svc.daysBetween(form.from, form.to, { skipWeekends: form.skipWeekends });
  if (!errors.length && days.length > svc.MAX_DAYS) errors.push(`That is ${days.length} days. Add at most ${svc.MAX_DAYS} at a time.`);
  if (!errors.length && !days.length) errors.push('There are no weekdays between those dates.');
  if (errors.length) return renderRange(res, form, errors, 400);

  try {
    const { created, skipped } = await svc.addDays({ title: form.title, notes: form.notes, days });
    const parts = [];
    if (created.length) parts.push(`Added ${plural(created.length, 'company holiday day')}`);
    if (skipped.length) parts.push(`${plural(skipped.length, 'day')} already had one and ${skipped.length === 1 ? 'was' : 'were'} left as ${skipped.length === 1 ? 'it was' : 'they were'}`);
    req.flash(created.length ? 'success' : 'info', `${parts.join('. ')}.`);
    return res.redirect(`/holidaycustoms/calendar?from=${form.from.slice(0, 7)}`);
  } catch (err) {
    logger.error(`[companyHolidays] add run failed: ${err.message}`);
    return next(err);
  }
});

// ── Calendar ─────────────────────────────────────────────────────────────
function shownMonths(from) {
  const first = svc.isMonthKey(from) ? from : svc.currentMonth();
  return [first, svc.addMonths(first, 1)];
}

router.get('/holidaycustoms/calendar', ...guardsFor(MODEL, 'read'), async (req, res, next) => {
  try {
    const months = shownMonths(req.query.from);
    const grids = months.map((ym) => svc.monthGrid(ym));
    const firstDay = `${months[0]}-01`;
    const lastDay = grids[1].weeks.flat().filter(Boolean).pop().key;
    const { company, bank } = await svc.holidaysBetween(firstDay, lastDay);
    const canEdit = canUseAction(req.user, MODEL, 'create') && canUseAction(req.user, MODEL, 'delete');
    return res.render(view('company-calendar'), {
      title: 'Company holiday calendar',
      grids,
      company: Object.fromEntries([...company].map(([k, list]) => [k, list.map((h) => h.title).join(', ')])),
      bank: Object.fromEntries(bank),
      prev: svc.addMonths(months[0], -1),
      next: svc.addMonths(months[0], 1),
      from: months[0],
      canEdit,
      canAdd: canUseAction(req.user, MODEL, 'create'),
      today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date()),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/holidaycustoms/calendar', ...guardsFor(MODEL, 'create'), ...guardsFor(MODEL, 'delete'), async (req, res, next) => {
  const months = shownMonths(req.body.from);
  const shown = months.flatMap((ym) => svc.monthGrid(ym).weeks.flat().filter(Boolean).map((c) => c.key));
  const ticked = [].concat(req.body.days || []).map(String);
  try {
    const { created, archived } = await svc.saveDays({ shown, ticked, title: req.body.title, user: req.user });
    if (!created.length && !archived.length) req.flash('info', 'Nothing changed.');
    else {
      const parts = [];
      if (created.length) parts.push(`added ${plural(created.length, 'day')}`);
      if (archived.length) parts.push(`removed ${plural(archived.length, 'day')} (archived, so ${archived.length === 1 ? 'it' : 'they'} can be restored)`);
      const text = parts.join(' and ');
      req.flash('success', `Company holidays saved: ${text}.`);
    }
  } catch (err) {
    if (/title/i.test(err.message)) req.flash('error', err.message);
    else {
      logger.error(`[companyHolidays] calendar save failed: ${err.message}`);
      return next(err);
    }
  }
  return res.redirect(`/holidaycustoms/calendar?from=${months[0]}`);
});

export default router;
