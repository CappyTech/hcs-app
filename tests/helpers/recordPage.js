/**
 * Draw a record page (partials/record/page.ejs) the way the read handler does,
 * from a model's real config, with no database: models are registered on an
 * unopened connection and their queries answer from the rows given here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const VIEWS = path.join(root, 'mongoose', 'views');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);

export const chain = (rows) => {
  const c = { select: () => c, sort: () => c, limit: () => c, skip: () => c, populate: () => c, lean: async () => rows, then: (ok, ko) => Promise.resolve(rows).then(ok, ko) };
  return c;
};

let loaded = null;

/** Register every model (REST and INTERNAL) with empty queries; once per process. */
export async function loadModels() {
  if (loaded) return loaded;
  const mdb = (await imp('mongoose/services/mongooseDatabaseService.js')).default;
  for (const ns of ['REST', 'INTERNAL']) {
    const conn = mongoose.createConnection();
    const dir = path.join(root, 'mongoose/models/mongoose', ns);
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
      const { modelName, schema } = (await import(pathToFileURL(path.join(dir, f)).href)).default;
      if (!mdb[ns][modelName]) mdb[ns][modelName] = conn.model(modelName, schema);
      mdb[ns][modelName].find = () => chain([]);
      mdb[ns][modelName].findOne = () => chain(null);
    }
  }
  const page = await imp('mongoose/services/recordPageService.js');
  const sections = await imp('mongoose/services/sectionService.js');
  const fm = await imp('mongoose/services/fieldModelService.js');
  loaded = { mdb, page, sections, fm };
  return loaded;
}

/**
 * Section entries as pageSections would give them: everything editable
 * (`canEdit`), nothing (`false`), or a list of section keys.
 */
export function entriesFor(sections, Model, config, model, item, canEdit = true) {
  const out = {};
  for (const s of sections.sectionsOf(Model, config)) {
    const yes = canEdit === true || (Array.isArray(canEdit) && canEdit.includes(s.key));
    out[s.key] = {
      key: s.key, label: s.label, icon: s.icon, canEdit: yes,
      editHref: yes ? sections.editHrefFor(model, item, s) : null,
      modal: yes && !s.editor, editor: !!s.editor,
      writable: yes && !s.editor ? sections.sectionFieldKeys(Model, config, s) : [],
      implied: s.implied,
    };
  }
  return out;
}

/**
 * Render a model's record page. Returns { html, recordPage }.
 *   user      the viewer ({ role })
 *   canEdit   true | false | [section keys]
 *   locals    the model's readLocals (and anything else)
 */
export async function renderRecordPage(model, item, { user = { role: 'admin' }, canEdit = true, canUpdate = true, canDelete = true, locals = {}, archive = null, config: override } = {}) {
  const { mdb, page, sections, fm } = await loadModels();
  const Model = mdb.INTERNAL[model] || mdb.REST[model];
  const config = override || fm.mergedConfigFor(model);
  const entries = entriesFor(sections, Model, config, model, item, (config.deny || []).includes('u') ? false : canEdit);
  const schema = fm.formSchema(Model, config);
  const req = { user };
  const base = {
    isAuthenticated: true, isAdmin: user.role === 'admin', csrfToken: 'tok',
    slimDateTime: (d) => (d ? 'a date' : ''), formatCurrency: (n) => `£${Number(n).toFixed(2)}`,
    canRoute: () => true, linkTo: (await imp('services/linkService.js')).linkTo,
  };
  const recordPage = await page.recordPageLocals({
    req, model, Model, config, item, schema, entries,
    locals: { ...base, ...locals, canUpdate, canDelete },
    archive,
    singular: model,
  });
  const section = (a, b) => entries[typeof a === 'string' ? a : b] || null;
  const html = await ejs.renderFile(path.join(VIEWS, 'tailwindcss', 'partials', 'record', 'page.ejs'), {
    ...base, ...locals, item, basePath: model, listPath: `/${model}s`, config, schema, referenceData: {},
    recordPage, pageSections: entries, section, canUpdate, canDelete,
  }, { views: [VIEWS] });
  return { html, recordPage, entries };
}
