// A won job's site record: what its people, inductions, RAMS and briefings
// hang off.
//
//   ensureSite(job)    called by onJobWon: the job gets a site
//   completeSite(job)  called by onJobCompleted: its site is closed
//   makeMissingSites() the Job Register's admin button: every open job
//                      with no site gets one
//
// A job is won before it always has its project number, and onJobWon runs
// again when the number arrives, so ensureSite waits for it: an open job
// (the weekly sheet's choices) always has one. Then:
//   - a job that already has a site only fills in what that site is
//     missing (its KashFlow project and won quote), never overwriting;
//   - an open site already on the job's KashFlow project (made by hand
//     before this) is linked, not duplicated;
//   - otherwise a site is made, Planned, named "<number> <address>", at the
//     job's address, from the job's date, on its KashFlow project and won quote.
// The job is linked with a write that only lands while it still has no
// site, so two saves at once can't leave two sites: the loser's is
// removed.
//
// Completing a job closes its site, unless another job still open uses
// it. Uncompleting a job leaves the site alone.
//
// Each returns notices ({ type, text }) for the save's flash, and never
// throws: a step that fails is logged and said.
import logger from '../../services/loggerService.js';
import mdb from './mongooseDatabaseService.js';
import { jobLabel, isOpenJob, OPEN_JOB_FILTER } from './jobRegisterService.js';

const OPEN = ['Planned', 'In Progress'];

const label = (job) => (job?.projectNumber != null ? `job ${job.projectNumber}` : `job ${job?.uuid || ''}`.trim());
const idOf = (v) => (v && typeof v === 'object' && v._id ? v._id : v) || null;

/** The quote a job was won on: the one marked won, else its only quote. Pure. */
export function wonQuoteNumber(job) {
  const quotes = (job?.quotes || []).filter((q) => q.number != null);
  const q = quotes.find((x) => x.status === 'won') || (quotes.length === 1 ? quotes[0] : null);
  return q ? Number(q.number) : null;
}

/**
 * The site a won job gets: named "<number> <address>", at the job's address,
 * Planned, from the job's date, on the KashFlow project and quote given.
 * Pure.
 */
export function siteFromJob(job, { projectId = null, quoteId = null } = {}) {
  const address = String(job?.site || '').trim();
  const out = {
    title: jobLabel(job).main || address,
    location: address,
    status: 'Planned',
    notes: `Made from the Job Register when ${label(job)} was won.`,
  };
  if (job?.jobDate) out.startDate = job.jobDate;
  if (projectId) out.projectId = projectId;
  if (quoteId) out.quoteId = quoteId;
  return out;
}

/** The synced KashFlow project and won quote for a job: { projectId, quoteId }, either null. */
async function kashflowIds(job) {
  const out = { projectId: null, quoteId: null };
  try {
    if (mdb.REST?.project && job.projectNumber != null) {
      const p = await mdb.REST.project.findOne({ Number: Number(job.projectNumber) }).select('_id').lean();
      out.projectId = p?._id || null;
    }
    const qn = wonQuoteNumber(job);
    if (mdb.REST?.quote && qn != null) {
      const q = await mdb.REST.quote.findOne({ Number: qn }).select('_id').lean();
      out.quoteId = q?._id || null;
    }
  } catch (err) {
    logger.warn(`[jobSite] Couldn't read the KashFlow records for ${label(job)}: ${err.message}`);
  }
  return out;
}

/** Fill in a site's missing KashFlow links; nothing it has is changed. */
async function fillLinks(siteId, ids) {
  const site = await mdb.INTERNAL.site.findOne({ _id: siteId }).select('_id projectId quoteId').lean();
  if (!site) return;
  const $set = {};
  if (!site.projectId && ids.projectId) $set.projectId = ids.projectId;
  if (!site.quoteId && ids.quoteId) $set.quoteId = ids.quoteId;
  if (Object.keys($set).length) await mdb.INTERNAL.site.updateOne({ _id: site._id }, { $set });
}

/** Link the job to a site, only while it has none. True when it landed. */
async function link(job, siteId) {
  const r = await mdb.INTERNAL.jobRegister.updateOne(
    { uuid: String(job.uuid), siteId: { $in: [null] } },
    { $set: { siteId } },
  );
  return (r?.modifiedCount ?? r?.nModified ?? 0) > 0;
}

/**
 * Give a won job its site (see the top of this file). Returns
 * { result: 'made' | 'linked' | 'none', title } and throws on failure.
 */
async function ensure(given) {
  const job = (await mdb.INTERNAL.jobRegister.findOne({ uuid: String(given?.uuid || '') }).lean()) || given;
  // A completed job needs no site: numbering one after it finished (the
  // project number added late) used to make a new Planned site.
  if (!job?.uuid || job.cancelled || job.completed || job.projectNumber == null) return { result: 'none' };
  const ids = await kashflowIds(job);

  if (job.siteId) {
    // A deleted site leaves the job pointing at nothing: unlink it, so the
    // job gets a site again instead of "every open job already has its site".
    const there = await mdb.INTERNAL.site.exists({ _id: idOf(job.siteId) });
    if (there) {
      await fillLinks(idOf(job.siteId), ids);
      return { result: 'none' };
    }
    await mdb.INTERNAL.jobRegister.updateOne({ uuid: String(job.uuid), siteId: job.siteId }, { $set: { siteId: null } });
    job.siteId = null;
  }

  if (ids.projectId) {
    const existing = await mdb.INTERNAL.site.findOne({ projectId: ids.projectId, status: { $in: OPEN } }).select('_id title').lean();
    if (existing) {
      if (!(await link(job, existing._id))) return { result: 'none' };
      await fillLinks(existing._id, ids);
      logger.info(`[jobSite] Linked ${label(job)} to its project's site "${existing.title}"`);
      return { result: 'linked', title: existing.title };
    }
  }

  const made = await mdb.INTERNAL.site.create(siteFromJob(job, ids));
  if (!(await link(job, made._id))) {
    await mdb.INTERNAL.site.deleteOne({ _id: made._id });
    return { result: 'none' };
  }
  logger.info(`[jobSite] Made site "${made.title}" for ${label(job)}`);
  return { result: 'made', title: made.title };
}

/** A won job gets its site, as notices for the save's flash. Never throws. */
export async function ensureSite(given) {
  try {
    const r = await ensure(given);
    if (r.result === 'made') return [{ type: 'success', text: `Made the site "${r.title}". Add its Site Manager on the site.` }];
    if (r.result === 'linked') return [{ type: 'success', text: `Linked the job to the site "${r.title}".` }];
    return [];
  } catch (err) {
    logger.warn(`[jobSite] Couldn't make the site for ${label(given)}: ${err.message}`);
    return [{ type: 'error', text: `The site couldn't be made: ${err.message}` }];
  }
}

/**
 * The Job Register's Make missing sites (admin): every open job (won,
 * numbered, not cancelled or completed) with no site gets one, as a win
 * would give it. Jobs won before sites were made automatically, and
 * imported ones (the import runs no hooks), are the ones it finds. Returns
 * { checked, made, linked, failed }.
 */
export async function makeMissingSites() {
  const open = await mdb.INTERNAL.jobRegister.find(OPEN_JOB_FILTER)
    .select('uuid projectNumber siteId').sort({ projectNumber: 1 }).lean();
  // No site, or a site that has since been deleted.
  const linkedIds = [...new Set(open.filter((j) => j.siteId).map((j) => String(idOf(j.siteId))))];
  const alive = new Set(linkedIds.length
    ? (await mdb.INTERNAL.site.find({ _id: { $in: linkedIds } }).select('_id').lean()).map((s) => String(s._id))
    : []);
  const jobs = open.filter((j) => !j.siteId || !alive.has(String(idOf(j.siteId))));
  const out = { checked: jobs.length, made: 0, linked: 0, failed: 0 };
  for (const job of jobs) {
    try {
      const r = await ensure(job);
      if (r.result === 'made') out.made += 1;
      else if (r.result === 'linked') out.linked += 1;
    } catch (err) {
      out.failed += 1;
      logger.warn(`[jobSite] Couldn't make the site for ${label(job)}: ${err.message}`);
    }
  }
  logger.info(`[jobSite] Missing sites: ${out.made} made, ${out.linked} linked, ${out.failed} failed of ${out.checked}`);
  return out;
}

/** A completed job closes its site, unless another open job still uses it. */
export async function completeSite(given) {
  try {
    const job = (await mdb.INTERNAL.jobRegister.findOne({ uuid: String(given?.uuid || '') }).lean()) || given;
    const siteId = idOf(job?.siteId);
    if (!siteId) return [];
    const others = await mdb.INTERNAL.jobRegister.find({ siteId, uuid: { $ne: String(job.uuid) } })
      .select('projectNumber cancelled completed').lean();
    if (others.some(isOpenJob)) return [];
    const r = await mdb.INTERNAL.site.updateOne({ _id: siteId, status: { $in: OPEN } }, { $set: { status: 'Completed' } });
    if (!((r?.modifiedCount ?? r?.nModified ?? 0) > 0)) return [];
    logger.info(`[jobSite] Completed the site for ${label(job)}`);
    return [{ type: 'success', text: 'Marked the job\'s site Completed.' }];
  } catch (err) {
    logger.warn(`[jobSite] Couldn't complete the site for ${label(given)}: ${err.message}`);
    return [{ type: 'error', text: `The site couldn't be marked Completed: ${err.message}` }];
  }
}

export default { ensureSite, completeSite, makeMissingSites, siteFromJob, wonQuoteNumber };
