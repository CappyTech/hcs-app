/**
 * Starter and leaver checklists: ticking the steps the app cannot work out.
 * Also the one HR stage action that is a button, not a form: a family
 * leave's keeping-in-touch day.
 * Everything else about a checklist is the generic record page and
 * checklistService.
 */
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { linkTo } from '../../services/linkService.js';
import { scopeQuery } from '../../services/dataScopingService.js';
import checklists from '../services/checklistService.js';
import { addKitDay } from '../services/hrStageService.js';

/** POST /employeechecklists/:uuid/steps/:step  (done=1 ticks, done=0 unticks) */
async function postStep(req, res, next) {
  try {
    const Checklist = mdb.INTERNAL.employeeChecklist;
    const scope = await scopeQuery(req, 'employeeChecklist', 'u');
    const doc = scope === null ? null : await Checklist.findOne({ ...scope, uuid: String(req.params.uuid) });
    if (!doc) return res.status(404).render('tailwindcss/error', { title: '404 - Not Found', error: { title: '404 - Not Found', message: 'Checklist not found.' } });
    const back = linkTo('employeeChecklist', doc.uuid);
    if (doc.completedDate) {
      req.flash('error', 'This checklist is finished and can no longer be changed.');
      return res.redirect(back);
    }
    try {
      checklists.tickStep(doc, String(req.params.step), String(req.body?.done) === '1', req.user);
    } catch (err) {
      req.flash('error', err.message);
      return res.redirect(back);
    }
    doc.markModified('ticks');
    await doc.save();
    const { progress } = await checklists.describe(doc);
    if (progress.complete) req.flash('success', 'Every step is done: the checklist is finished.');
    return res.redirect(`${back}#card-checklist-steps`);
  } catch (err) {
    logger.error(`[checklistController] ${err.message}`);
    return next(err);
  }
}

/** POST /familyleaves/:uuid/kit-day : one more keeping-in-touch day, up to the type's limit. */
async function postKitDay(req, res, next) {
  try {
    const scope = await scopeQuery(req, 'familyLeave', 'u');
    const doc = scope === null ? null : await mdb.INTERNAL.familyLeave.findOne({ ...scope, uuid: String(req.params.uuid) });
    if (!doc) return res.status(404).render('tailwindcss/error', { title: '404 - Not Found', error: { title: '404 - Not Found', message: 'Family leave not found.' } });
    try {
      addKitDay(doc);
      await doc.save();
      req.flash('success', `Keeping-in-touch day added: ${doc.kitDaysUsed} used.`);
    } catch (err) {
      req.flash('error', err.message);
    }
    return res.redirect(linkTo('familyLeave', doc.uuid));
  } catch (err) {
    logger.error(`[checklistController] ${err.message}`);
    return next(err);
  }
}

export default { postStep, postKitDay };
