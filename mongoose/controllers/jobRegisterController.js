import path from 'path';
import logger from '../../services/loggerService.js';
import jobRegister from '../services/jobRegisterService.js';
import jobImport from '../services/jobRegisterImportService.js';
import kfCreate from '../services/jobRegisterKashflowService.js';
import lifecycle from '../services/jobRegisterLifecycleService.js';
import jobSite from '../services/jobSiteService.js';
import oneDrive from '../../services/oneDriveFolderService.js';
import rbac from '../config/rolePermissionsConfig.js';
import overviewEngine from '../services/overviewEngine.js';
import { getCurrentTaxYear } from '../../services/taxService.js';

const VIEW = (name) => path.join('tailwindcss', 'jobRegister', name);
const jobUrl = (uuid) => `/job-register/${encodeURIComponent(uuid)}`;
const registerCrumbs = (req) => [...overviewEngine.breadcrumbs(req, 'projects'), { label: 'Job Register', href: '/job-register' }];
const canEditRegister = (req) => rbac.hasGroup(req.user, 'commercial', 'edit');

/**
 * ?stage=&client=&year=&q= from the query string. The register is paged by
 * tax year: no year (or junk) means the current one, year=all every year.
 */
export function readFilters(query = {}) {
  const yearRaw = String(query.year ?? '').trim().toLowerCase();
  return {
    stage: String(query.stage || 'all'),
    client: String(query.client || ''),
    year: yearRaw === 'all' ? null : /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : getCurrentTaxYear(),
    q: String(query.q || '').slice(0, 100),
  };
}

/**
 * A 400/404 from a service: flash it and go back to `url` (or, for a 404,
 * `url404`: the register when the job itself has gone). Anything else is
 * the error page.
 */
function backOnError(req, res, next, err, url, url404 = '/job-register') {
  if (err.status === 400 || err.status === 404) {
    req.flash('error', err.message);
    return res.redirect(err.status === 404 ? url404 : url);
  }
  return next(err);
}

async function renderRegister(req, res, filters, fill = null) {
  const data = await jobRegister.loadRegister(filters);
  res.render(VIEW('index'), {
    title: 'Job Register',
    ...data,
    stageLabels: jobRegister.STAGE_LABELS,
    stages: jobRegister.STAGES,
    sites: await jobRegister.siteChoices(),
    customers: await jobRegister.customerChoices(),
    crumbs: overviewEngine.breadcrumbs(req, 'projects'),
    oneDriveOn: oneDrive.isConfigured(),
    thisTaxYear: getCurrentTaxYear(),
    form: fill ? jobRegister.fillNext(fill, data.next) : {},
  });
}

/** GET /job-register */
export const getRegister = async (req, res, next) => {
  try {
    await renderRegister(req, res, readFilters(req.query));
  } catch (err) {
    next(err);
  }
};

/** POST /job-register/next: the add form again, as typed, with KashFlow's next number filled in. */
export const postFillNext = async (req, res, next) => {
  try {
    await renderRegister(req, res, readFilters({}), req.body || {});
  } catch (err) {
    next(err);
  }
};

/** What the lifecycle hooks had to say after a save (KashFlow, OneDrive), as flashes. */
function flashNotices(req, notices = []) {
  for (const n of notices) req.flash(n.type === 'error' ? 'error' : 'success', n.text);
}

/** POST /job-register */
export const postCreate = async (req, res, next) => {
  try {
    const notices = [];
    const doc = await jobRegister.createEntry(req.body, notices);
    logger.info(`[jobRegisterController] Added register job ${doc.uuid}`);
    req.flash('success', `Added ${jobRegister.jobTitle(doc).toLowerCase()}.`);
    flashNotices(req, notices);
    res.redirect(jobUrl(doc.uuid));
  } catch (err) {
    if (err.status === 400) {
      req.flash('error', err.message);
      return res.redirect('/job-register#add');
    }
    next(err);
  }
};

// ── The job page ────────────────────────────────────────────────────────

/**
 * What the user may create in KashFlow from this job: the project, and each
 * quote by _id. Never a quote that KashFlow converted to an invoice or
 * deleted (its side in `match`): creating it would duplicate it.
 */
export function createChoices(req, job, match = null) {
  if (!canEditRegister(req)) return { project: false, quotes: {} };
  const gone = (q) => {
    const s = (match?.quotes || []).find((x) => x.id === String(q._id));
    return Boolean(s && (s.state === 'converted' || s.deleted));
  };
  return {
    project: !kfCreate.cannotCreate(job, 'project'),
    quotes: Object.fromEntries((job.quotes || []).map((q) => [String(q._id), !kfCreate.cannotCreate(job, 'quote', q) && !gone(q)])),
  };
}

/** GET /job-register/:uuid: the job, its quotes and its invoices. ?quote=<id> / ?invoice=<id> opens that one's form. */
export const getShow = async (req, res, next) => {
  try {
    const data = await jobRegister.loadJob(req.params.uuid);
    if (!data) return next({ statusCode: 404, message: 'That register entry no longer exists.' });
    const { job } = data;
    const pick = (list, id) => (id ? (list || []).find((x) => String(x._id) === String(id)) || null : null);
    res.render(VIEW('show'), {
      title: jobRegister.jobTitle(job),
      ...data,
      stageLabels: jobRegister.STAGE_LABELS,
      quoteStatuses: jobRegister.QUOTE_STATUSES,
      quoteStatusLabels: jobRegister.QUOTE_STATUS_LABELS,
      canEdit: canEditRegister(req),
      canCreate: createChoices(req, job, data.match),
      oneDriveOn: oneDrive.isConfigured(),
      editQuote: pick(job.quotes, req.query.quote),
      editInvoice: pick(job.invoices, req.query.invoice),
      crumbs: registerCrumbs(req),
    });
  } catch (err) {
    next(err);
  }
};

async function renderEdit(req, res, next, fill = null) {
  const entry = await jobRegister.findEntry(req.params.uuid);
  if (!entry) return next({ statusCode: 404, message: 'That register entry no longer exists.' });
  const data = await jobRegister.loadJob(entry.uuid);
  const title = jobRegister.jobTitle(entry);
  res.render(VIEW('edit'), {
    title: `Edit ${title.toLowerCase()}`,
    entry,
    stage: jobRegister.stageOf(entry),
    stageLabels: jobRegister.STAGE_LABELS,
    next: data?.next || {},
    sites: await jobRegister.siteChoices(entry.siteId?._id),
    customers: await jobRegister.customerChoices(),
    crumbs: [...registerCrumbs(req), { label: title, href: jobUrl(entry.uuid) }],
    form: fill ? { ...entry, ...jobRegister.fillNext(fill, data?.next) } : null,
  });
}

/** GET /job-register/:uuid/edit: the job's own fields. */
export const getEdit = async (req, res, next) => {
  try {
    await renderEdit(req, res, next);
  } catch (err) {
    next(err);
  }
};

/** POST /job-register/:uuid/next: the edit form again, as typed, with KashFlow's next number filled in. */
export const postFillNextEdit = async (req, res, next) => {
  try {
    await renderEdit(req, res, next, req.body || {});
  } catch (err) {
    next(err);
  }
};

/** POST /job-register/:uuid */
export const postUpdate = async (req, res, next) => {
  try {
    const notices = [];
    const doc = await jobRegister.updateEntry(req.params.uuid, req.body, notices);
    req.flash('success', 'Saved.');
    flashNotices(req, notices);
    res.redirect(jobUrl(doc.uuid));
  } catch (err) {
    backOnError(req, res, next, err, `${jobUrl(req.params.uuid)}/edit`);
  }
};

// ── Quotes and invoices ─────────────────────────────────────────────────

/** A POST handler for one quote/invoice action, back to the job page. */
const lineAction = (run, done, anchor) => async (req, res, next) => {
  const back = `${jobUrl(req.params.uuid)}#${anchor}`;
  try {
    const notices = [];
    const r = await run(req, notices);
    req.flash('success', done(r));
    flashNotices(req, notices);
    res.redirect(back);
  } catch (err) {
    const retry = req.params.id ? `${jobUrl(req.params.uuid)}?${anchor === 'quotes' ? 'quote' : 'invoice'}=${encodeURIComponent(req.params.id)}#${anchor}` : back;
    // A quote or invoice that's gone: back to its job; the job gone: the register
    const gone = /register entry no longer exists/.test(err.message);
    backOnError(req, res, next, err, retry, gone ? '/job-register' : back);
  }
};
const named = (kind, line) => (line?.number != null ? `${kind} ${line.number}` : `the ${kind.toLowerCase()}`);

/** POST /job-register/:uuid/quotes */
export const postAddQuote = lineAction((req, notices) => jobRegister.addQuote(req.params.uuid, req.body || {}, notices), (r) => `Added ${named('quote', r.quote)}.`, 'quotes');
/** POST /job-register/:uuid/quotes/:id */
export const postUpdateQuote = lineAction((req, notices) => jobRegister.updateQuote(req.params.uuid, req.params.id, req.body || {}, notices), (r) => `Saved ${named('quote', r.quote)}.`, 'quotes');
/** POST /job-register/:uuid/quotes/:id/delete */
export const postRemoveQuote = lineAction((req, notices) => jobRegister.removeQuote(req.params.uuid, req.params.id, notices), (r) => `Removed ${named('quote', r.quote)} from the job.`, 'quotes');
/** POST /job-register/:uuid/invoices */
export const postAddInvoice = lineAction((req, notices) => jobRegister.addInvoice(req.params.uuid, req.body || {}, notices), (r) => `Added ${named('invoice', r.invoice)}.`, 'invoices');
/** POST /job-register/:uuid/invoices/:id */
export const postUpdateInvoice = lineAction((req) => jobRegister.updateInvoice(req.params.uuid, req.params.id, req.body || {}), (r) => `Saved ${named('invoice', r.invoice)}.`, 'invoices');
/** POST /job-register/:uuid/invoices/:id/delete */
export const postRemoveInvoice = lineAction((req, notices) => jobRegister.removeInvoice(req.params.uuid, req.params.id, notices), (r) => `Removed ${named('invoice', r.invoice)} from the job.`, 'invoices');

/** POST /job-register/:uuid/kashflow-add: a KashFlow quote or invoice on this job in KashFlow, onto the job here. */
export const postAddFromKashflow = async (req, res, next) => {
  const back = `${jobUrl(req.params.uuid)}#kashflow-extras`;
  try {
    const r = await jobRegister.addFromKashflow(req.params.uuid, req.body || {});
    const line = r.kind === 'quote' ? r.quote : r.invoice;
    req.flash('success', `Added ${named(r.kind, line)} from KashFlow.`);
    res.redirect(`${jobUrl(req.params.uuid)}#${r.kind === 'quote' ? 'quotes' : 'invoices'}`);
  } catch (err) {
    backOnError(req, res, next, err, back);
  }
};

// ── Linking clients ─────────────────────────────────────────────────────

/** GET /job-register/link-clients: jobs whose client isn't a KashFlow customer yet, by client. */
export const getLinkClients = async (req, res, next) => {
  try {
    const data = await jobImport.loadUnlinked();
    res.render(VIEW('link-clients'), {
      title: 'Link clients to KashFlow customers',
      ...data,
      crumbs: registerCrumbs(req),
    });
  } catch (err) {
    next(err);
  }
};

/** POST /job-register/link-clients */
export const postLinkClients = async (req, res, next) => {
  try {
    const r = await jobImport.linkClients(req.body || {});
    req.flash('success', r.rows ? `Linked ${r.rows} row${r.rows === 1 ? '' : 's'} (${r.clients} client${r.clients === 1 ? '' : 's'}) to KashFlow customers.` : 'Nothing was linked: choose a customer for at least one client.');
    res.redirect('/job-register/link-clients');
  } catch (err) {
    next(err);
  }
};

/** POST /job-register/link-clients/kashflow: link jobs to the customer on their own KashFlow quote/project/invoice. */
export const postLinkFromKashflow = async (req, res, next) => {
  try {
    const r = await jobImport.linkFromKashflow();
    req.flash('success', r.rows ? `Linked ${r.rows} row${r.rows === 1 ? '' : 's'} to ${r.customers} KashFlow customer${r.customers === 1 ? '' : 's'}, from their quotes, projects and invoices.` : 'No unlinked rows have a quote, project or invoice in KashFlow.');
    res.redirect('/job-register/link-clients');
  } catch (err) {
    next(err);
  }
};

// ── Create in KashFlow ──────────────────────────────────────────────────

async function renderQuoteForm(req, res, next, values = null, errors = {}) {
  const entry = await jobRegister.findEntry(req.params.uuid);
  if (!entry) return next({ statusCode: 404, message: 'That register entry no longer exists.' });
  const quote = kfCreate.findQuote(entry, req.params.quoteId);
  const why = kfCreate.cannotCreate(entry, 'quote', quote) || await kfCreate.quoteGoneReason(entry, quote);
  if (why) {
    req.flash('error', why);
    return res.redirect(jobUrl(entry.uuid));
  }
  const { nominals, defaultCode } = await kfCreate.nominalChoices();
  const form = values || kfCreate.quoteFormDefaults(entry, quote, { nominal: defaultCode });
  const parsed = kfCreate.parseQuoteForm(form);
  res.render(VIEW('kashflow-quote'), {
    title: `Create quote ${quote.number} in KashFlow`,
    entry,
    quote,
    values: form,
    errors,
    totals: kfCreate.quoteTotals(parsed.lines),
    nominals,
    defaultNominal: defaultCode,
    vatChoices: kfCreate.VAT_CHOICES,
    crumbs: [...registerCrumbs(req), { label: jobRegister.jobTitle(entry), href: jobUrl(entry.uuid) }],
  });
}

/** GET /job-register/:uuid/kashflow-quote/:quoteId: the lines for the new KashFlow quote. */
export const getKashflowQuote = async (req, res, next) => {
  try {
    await renderQuoteForm(req, res, next);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /job-register/:uuid/kashflow-quote/:quoteId. action=addLine or totals
 * shows the form again (with a blank line, or the totals worked out); create
 * sends it.
 */
export const postKashflowQuote = async (req, res, next) => {
  try {
    const body = req.body || {};
    const action = ['addLine', 'totals', 'create'].includes(body.action) ? body.action : 'totals';
    if (action !== 'create') {
      const { values } = kfCreate.parseQuoteForm(body);
      // parseQuoteForm drops blank lines; keep the date and reference as typed
      if (action === 'addLine') values.lines.push({ description: '', quantity: '', rate: '', vat: '20', nominal: String(body.defaultNominal || '') });
      return await renderQuoteForm(req, res, next, values);
    }
    const r = await kfCreate.createQuote(req.params.uuid, req.params.quoteId, body);
    flashCreated(req, 'Quote', r);
    res.redirect(`${jobUrl(req.params.uuid)}#quotes`);
  } catch (err) {
    if (err.status === 400 && err.form) {
      return renderQuoteForm(req, res, next, err.form.values, err.form.errors).catch(next);
    }
    backOnError(req, res, next, err, jobUrl(req.params.uuid), /register entry no longer exists/.test(err.message) ? '/job-register' : jobUrl(req.params.uuid));
  }
};

/** POST /job-register/:uuid/kashflow-project */
export const postKashflowProject = async (req, res, next) => {
  try {
    const r = await kfCreate.createProject(req.params.uuid);
    flashCreated(req, 'Project', r);
    res.redirect(jobUrl(req.params.uuid));
  } catch (err) {
    backOnError(req, res, next, err, jobUrl(req.params.uuid), /register entry no longer exists/.test(err.message) ? '/job-register' : jobUrl(req.params.uuid));
  }
};

// ── OneDrive folder ─────────────────────────────────────────────────────

const ONEDRIVE_OFF = 'OneDrive job folders are switched off or not set up (Admin → Config → OneDrive).';

/** What Sync folder did, in a sentence. Pure. */
export function syncFlash(r) {
  const f = r.folder;
  const where = f.path || f.name;
  if (f.created) return `Made the OneDrive folder: ${where}.`;
  const did = [];
  if (r.linked) did.push('Found');
  if (f.moved) did.push('moved');
  else if (f.renamed) did.push('renamed');
  if (!did.length) return `The OneDrive folder is already where it should be: ${where}.${f.note ? ` ${f.note}` : ''}`;
  const verb = did.join(' and ');
  const text = `${verb[0].toUpperCase()}${verb.slice(1)} the OneDrive folder: ${where}.`;
  return f.note ? `${text} ${f.note}` : text;
}

/**
 * POST /job-register/:uuid/onedrive-folder: Sync folder. Find the job's
 * folder (or make it), put it where the job's stage says and keep it.
 */
export const postSyncFolder = async (req, res, next) => {
  const back = jobUrl(req.params.uuid);
  try {
    const r = await lifecycle.syncFolder(req.params.uuid);
    if (r.skipped) req.flash('error', ONEDRIVE_OFF);
    else if (r.folder) req.flash('success', syncFlash(r));
    else if (r.cancelled) req.flash('error', 'No OneDrive folder was found for this cancelled job, and none is made for a cancelled job.');
    else req.flash('error', 'No OneDrive folder was found for this job, and it has no quote or project number to make one with.');
    res.redirect(back);
  } catch (err) {
    if (err.status === 404) return backOnError(req, res, next, err, back);
    logger.warn(`[jobRegisterController] Sync folder for ${req.params.uuid} failed: ${err.message}`);
    req.flash('error', `The OneDrive folder couldn't be synced: ${err.message}`);
    res.redirect(back);
  }
};

/**
 * POST /job-register/onedrive-folders: link every job with no folder to its
 * folder in OneDrive (nothing is created or moved). Admin only.
 */
export const postLinkFolders = async (req, res) => {
  try {
    const r = await lifecycle.linkAllFolders();
    if (r.skipped) req.flash('error', ONEDRIVE_OFF);
    else if (!r.checked) req.flash('success', 'Every job already has its OneDrive folder.');
    else {
      const s = (n) => (n === 1 ? '' : 's');
      req.flash('success', `Linked ${r.linked} of ${r.checked} job${s(r.checked)} without a folder to their OneDrive folders.${r.notFound ? ` ${r.notFound} had no folder in OneDrive; Sync folder on the job page makes one.` : ''}`);
    }
  } catch (err) {
    logger.warn(`[jobRegisterController] Link OneDrive folders failed: ${err.message}`);
    req.flash('error', `The OneDrive folders couldn't be linked: ${err.message}`);
  }
  res.redirect('/job-register');
};

/**
 * POST /job-register/onedrive-folders/make: give every job without a folder
 * one (linked where it's there, made where it isn't), in the background, as
 * it can take minutes. Admin only.
 */
export const postMakeFolders = async (req, res) => {
  const r = lifecycle.startMakeAllFolders();
  if (r.skipped) req.flash('error', ONEDRIVE_OFF);
  else if (r.running) req.flash('info', 'OneDrive folders are already being made. Refresh in a few minutes.');
  else req.flash('success', 'Making OneDrive folders for every job without one, in the background. A folder already in OneDrive is linked; the rest are made where each job\'s stage puts it (a cancelled job\'s in Cancelled). It takes a few minutes: refresh to see the folders on the jobs, and Security events shows what it did when it has finished.');
  res.redirect('/job-register');
};

/**
 * POST /job-register/sites: every open job with no site gets one, as
 * winning it would (jobSiteService.makeMissingSites). Admin only.
 */
export const postMakeSites = async (req, res) => {
  try {
    const r = await jobSite.makeMissingSites();
    const s = (n) => (n === 1 ? '' : 's');
    if (!r.checked) req.flash('success', 'Every open job already has its site.');
    else {
      const parts = [];
      if (r.made) parts.push(`made ${r.made} site${s(r.made)}`);
      if (r.linked) parts.push(`linked ${r.linked} job${s(r.linked)} to ${r.linked === 1 ? 'a site' : 'sites'} already on ${r.linked === 1 ? 'its' : 'their'} KashFlow project`);
      const did = parts.length ? `${parts.join(' and ')}.` : 'nothing to do.';
      req.flash(r.failed ? 'error' : 'success', `Open jobs without a site: ${r.checked}. ${did.charAt(0).toUpperCase()}${did.slice(1)}${r.made ? ` Add ${r.made === 1 ? 'its' : "each one's"} Site Manager on the site.` : ''}${r.failed ? ` ${r.failed} couldn't be made; see the log.` : ''}`);
    }
  } catch (err) {
    logger.warn(`[jobRegisterController] Make missing sites failed: ${err.message}`);
    req.flash('error', `The missing sites couldn't be made: ${err.message}`);
  }
  res.redirect('/job-register');
};

/** GET /job-register/split-later-quotes: the quotes Split would move, before anything changes. */
export const getSplitLaterQuotes = async (req, res, next) => {
  try {
    res.render(VIEW('split-later-quotes'), {
      title: 'Split later quotes',
      plan: await jobRegister.previewSplitLaterQuotes(),
      crumbs: registerCrumbs(req),
    });
  } catch (err) {
    next(err);
  }
};

/** POST /job-register/split-later-quotes: move each later quote onto its own entry. */
export const postSplitLaterQuotes = async (req, res) => {
  try {
    const r = await jobRegister.splitLaterQuotes();
    const s = (n) => (n === 1 ? '' : 's');
    if (!r.split.length && !r.failed.length) req.flash('success', 'No won job has a quote dated after it. Nothing to split.');
    else {
      const done = r.split.length ? `Split ${r.split.length} quote${s(r.split.length)} onto ${r.split.length === 1 ? 'its own entry' : 'entries of their own'}.` : '';
      const bad = r.failed.length ? ` ${r.failed.length} couldn't be split (quote ${r.failed.map((f) => f.quoteNumber).join(', ')}); see the log.` : '';
      req.flash(r.failed.length ? 'error' : 'success', `${done}${bad}`.trim());
    }
  } catch (err) {
    logger.warn(`[jobRegisterController] Split later quotes failed: ${err.message}`);
    req.flash('error', `The quotes couldn't be split: ${err.message}`);
  }
  res.redirect('/job-register');
};

function flashCreated(req, label, r) {
  flashNotices(req, [kfCreate.createdNotice(label, r)]);
}

export default {
  getKashflowQuote, postKashflowQuote, postKashflowProject, postSyncFolder, postLinkFolders, postMakeFolders, postMakeSites, getSplitLaterQuotes, postSplitLaterQuotes, getLinkClients, postLinkClients, postLinkFromKashflow,
  getRegister, postFillNext, postFillNextEdit, postCreate, getShow, getEdit, postUpdate,
  postAddQuote, postUpdateQuote, postRemoveQuote, postAddInvoice, postUpdateInvoice, postRemoveInvoice, postAddFromKashflow, readFilters,
};
