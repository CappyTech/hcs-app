import crypto from 'crypto';
import mongoose from 'mongoose';

/**
 * A saved view: a list page's state (search, tab, filters, sort, columns)
 * kept under a plain name, e.g. "My live sites" or "Vans due MOT".
 *
 * A view is only an address. Opening one goes to the list page with the
 * stored query, so the list's own route guards and data scoping decide what
 * it shows, exactly as for anyone typing that address (savedViewService).
 *
 * scope:
 *   personal  one person's (ownerId)
 *   shared    everyone in the company who may open the list
 *   builtin   defined in config/savedViewsConfig.js and seeded at startup
 *             (builtInKey); the code is the source of truth
 */
const savedViewSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  description: { type: String, trim: true, maxlength: 200, default: '' },
  // The list's name (an alias list keeps its own, e.g. 'subcontractor'),
  // the model it lists, and the page it lives on.
  list: { type: String, required: true, trim: true, match: /^[A-Za-z][A-Za-z0-9_]{0,63}$/ },
  model: { type: String, required: true, trim: true, match: /^[A-Za-z][A-Za-z0-9_]{0,63}$/ },
  path: { type: String, required: true, trim: true, match: /^\/[A-Za-z0-9/_-]{1,120}$/ },
  // The list's query string, cleaned by savedViewService.cleanQuery.
  query: { type: String, default: '', maxlength: 2000 },
  scope: { type: String, enum: ['personal', 'shared', 'builtin'], required: true, default: 'personal' },
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  builtInKey: { type: String, default: undefined, match: /^[a-z][a-zA-Z0-9-]{0,63}$/ },
  order: { type: Number, default: 100 },
}, {
  timestamps: true,
});

savedViewSchema.index({ builtInKey: 1 }, { unique: true, sparse: true });
savedViewSchema.index({ scope: 1, ownerId: 1 });

export default {
  modelName: 'savedView',
  schema: savedViewSchema,
};
