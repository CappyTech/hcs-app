/**
 * calendarScope — the calendar asks "what may this person read of model X?"
 * many times while drawing one page (once per source, again for Away). Each
 * answer can cost database reads (the IR35 check for employee-role users), so
 * it is worked out once per request and reused.
 */
import { scopeQuery } from '../../services/dataScopingService.js';

const cache = new WeakMap(); // req → Map(model → Promise<filter|null>)

export function scopeFor(req, model, check = scopeQuery) {
  let byModel = cache.get(req);
  if (!byModel) { byModel = new Map(); cache.set(req, byModel); }
  if (!byModel.has(model)) byModel.set(model, Promise.resolve(check(req, model, 'r')));
  return byModel.get(model);
}

export default { scopeFor };
