import path from 'path';
import views from '../services/savedViewService.js';
import { returnTo } from '../../services/returnToService.js';
import logger from '../../services/loggerService.js';

/**
 * Saved views (savedViewService). Saving, renaming, updating and deleting
 * are forms posted from a list page or /views; opening one redirects to its
 * list, whose own guards and scoping then apply.
 */
const page = path.join('tailwindcss', 'savedViews', 'index');

/** GET /views — every view this person may open, by area. */
export const getViews = async (req, res, next) => {
  try {
    const all = await views.visibleViews(req);
    res.render(page, {
      title: 'Saved views',
      groups: views.groupByArea(all),
      total: all.length,
      canShare: views.canShare(req.user),
    });
  } catch (err) { next(err); }
};

/** GET /views/:uuid — open the view: its list with the stored state. */
export const openView = async (req, res, next) => {
  try {
    const view = await views.forOpening(req, req.params.uuid);
    if (!view) return next();
    return res.redirect(views.hrefFor(view));
  } catch (err) { next(err); }
};

/** POST /views — save the list page's state as a new view. */
export const postView = async (req, res) => {
  try {
    const saved = await views.create(req, req.body);
    req.flash('success', `Saved "${saved.name}". Find it under Saved views, in the area's overview and in the menu search.`);
    return res.redirect(saved.href);
  } catch (err) {
    logger.info(`[savedView] save refused: ${err.message}`);
    req.flash('error', err.message);
    return res.redirect(returnTo(req, '/views'));
  }
};

/** POST /views/:uuid — rename, share, or move to the page's current state. */
export const postUpdate = async (req, res) => {
  try {
    const saved = await views.update(req, req.params.uuid, req.body);
    req.flash('success', `Updated "${saved.name}".`);
    return res.redirect(returnTo(req, saved.href));
  } catch (err) {
    req.flash('error', err.message);
    return res.redirect(returnTo(req, '/views'));
  }
};

/** POST /views/:uuid/delete */
export const postDelete = async (req, res) => {
  try {
    const gone = await views.remove(req, req.params.uuid);
    req.flash('success', `Deleted the view "${gone.name}".`);
  } catch (err) {
    req.flash('error', err.message);
  }
  return res.redirect('/views');
};

export default { getViews, openView, postView, postUpdate, postDelete };
