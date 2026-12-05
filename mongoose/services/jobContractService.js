// A won job's contract: the site record its people, inductions, RAMS and
// briefings hang off.
//
//   ensureContract(job)    called by onJobWon: the job gets a contract
//   completeContract(job)  called by onJobCompleted: its contract is closed
//   makeMissingContracts() the Job Register's admin button: every open job
//                          with no contract gets one
//
// A job is won before it always has its project number, and onJobWon runs
// again when the number arrives, so ensureContract waits for it: an open job
// (the weekly sheet's choices) always has one. Then:
//   - a job that already has a contract only fills in what that contract is
//     missing (its KashFlow project and won quote), never overwriting;
//   - an open contract already on the job's KashFlow project (made by hand
//     before this) is linked, not duplicated;
//   - otherwise a contract is made, Planned, named "<number> <site>", at the
//     job's site, from the job's date, on its KashFlow project and won quote.
// The job is linked with a write that only lands while it still has no
// contract, so two saves at once can't leave two contracts: the loser's is
// removed.
//
// Completing a job closes its contract, unless another job still open uses
// it. Uncompleting a job leaves the contract alone.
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
 * The contract a won job gets: named "<number> <site>", at the job's site,
 * Planned, from the job's date, on the KashFlow project and quote given.
 * Pure.
 */
export function contractFromJob(job, { projectId = null, quoteId = null } = {}) {
  const site = String(job?.site || '').trim();
  const out = {
    title: jobLabel(job).main || site,
    location: site,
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
    logger.warn(`[jobContract] Couldn't read the KashFlow records for ${label(job)}: ${err.message}`);
  }
  return out;
}

/** Fill in a contract's missing KashFlow links; nothing it has is changed. */
async function fillLinks(contractId, ids) {
  const contract = await mdb.INTERNAL.contract.findOne({ _id: contractId }).select('_id projectId quoteId').lean();
  if (!contract) return;
  const $set = {};
  if (!contract.projectId && ids.projectId) $set.projectId = ids.projectId;
  if (!contract.quoteId && ids.quoteId) $set.quoteId = ids.quoteId;
  if (Object.keys($set).length) await mdb.INTERNAL.contract.updateOne({ _id: contract._id }, { $set });
}

/** Link the job to a contract, only while it has none. True when it landed. */
async function link(job, contractId) {
  const r = await mdb.INTERNAL.jobRegister.updateOne(
    { uuid: String(job.uuid), contractId: { $in: [null] } },
    { $set: { contractId } },
  );
  return (r?.modifiedCount ?? r?.nModified ?? 0) > 0;
}

/**
 * Give a won job its contract (see the top of this file). Returns
 * { result: 'made' | 'linked' | 'none', title } and throws on failure.
 */
async function ensure(given) {
  const job = (await mdb.INTERNAL.jobRegister.findOne({ uuid: String(given?.uuid || '') }).lean()) || given;
  if (!job?.uuid || job.cancelled || job.projectNumber == null) return { result: 'none' };
  const ids = await kashflowIds(job);

  if (job.contractId) {
    await fillLinks(idOf(job.contractId), ids);
    return { result: 'none' };
  }

  if (ids.projectId) {
    const existing = await mdb.INTERNAL.contract.findOne({ projectId: ids.projectId, status: { $in: OPEN } }).select('_id title').lean();
    if (existing) {
      if (!(await link(job, existing._id))) return { result: 'none' };
      await fillLinks(existing._id, ids);
      logger.info(`[jobContract] Linked ${label(job)} to its project's contract "${existing.title}"`);
      return { result: 'linked', title: existing.title };
    }
  }

  const made = await mdb.INTERNAL.contract.create(contractFromJob(job, ids));
  if (!(await link(job, made._id))) {
    await mdb.INTERNAL.contract.deleteOne({ _id: made._id });
    return { result: 'none' };
  }
  logger.info(`[jobContract] Made contract "${made.title}" for ${label(job)}`);
  return { result: 'made', title: made.title };
}

/** A won job gets its contract, as notices for the save's flash. Never throws. */
export async function ensureContract(given) {
  try {
    const r = await ensure(given);
    if (r.result === 'made') return [{ type: 'success', text: `Made the contract "${r.title}" for the site. Add its Site Manager on the contract.` }];
    if (r.result === 'linked') return [{ type: 'success', text: `Linked the job to the contract "${r.title}".` }];
    return [];
  } catch (err) {
    logger.warn(`[jobContract] Couldn't make the contract for ${label(given)}: ${err.message}`);
    return [{ type: 'error', text: `The contract couldn't be made: ${err.message}` }];
  }
}

/**
 * The Job Register's Make missing contracts (admin): every open job (won,
 * numbered, not cancelled or completed) with no contract gets one, as a win
 * would give it. Jobs won before contracts were made automatically, and
 * imported ones (the import runs no hooks), are the ones it finds. Returns
 * { checked, made, linked, failed }.
 */
export async function makeMissingContracts() {
  const jobs = await mdb.INTERNAL.jobRegister.find({ ...OPEN_JOB_FILTER, contractId: { $in: [null] } })
    .select('uuid projectNumber').sort({ projectNumber: 1 }).lean();
  const out = { checked: jobs.length, made: 0, linked: 0, failed: 0 };
  for (const job of jobs) {
    try {
      const r = await ensure(job);
      if (r.result === 'made') out.made += 1;
      else if (r.result === 'linked') out.linked += 1;
    } catch (err) {
      out.failed += 1;
      logger.warn(`[jobContract] Couldn't make the contract for ${label(job)}: ${err.message}`);
    }
  }
  logger.info(`[jobContract] Missing contracts: ${out.made} made, ${out.linked} linked, ${out.failed} failed of ${out.checked}`);
  return out;
}

/** A completed job closes its contract, unless another open job still uses it. */
export async function completeContract(given) {
  try {
    const job = (await mdb.INTERNAL.jobRegister.findOne({ uuid: String(given?.uuid || '') }).lean()) || given;
    const contractId = idOf(job?.contractId);
    if (!contractId) return [];
    const others = await mdb.INTERNAL.jobRegister.find({ contractId, uuid: { $ne: String(job.uuid) } })
      .select('projectNumber cancelled completed').lean();
    if (others.some(isOpenJob)) return [];
    const r = await mdb.INTERNAL.contract.updateOne({ _id: contractId, status: { $in: OPEN } }, { $set: { status: 'Completed' } });
    if (!((r?.modifiedCount ?? r?.nModified ?? 0) > 0)) return [];
    logger.info(`[jobContract] Completed the contract for ${label(job)}`);
    return [{ type: 'success', text: 'Marked the job\'s contract Completed.' }];
  } catch (err) {
    logger.warn(`[jobContract] Couldn't complete the contract for ${label(given)}: ${err.message}`);
    return [{ type: 'error', text: `The contract couldn't be marked Completed: ${err.message}` }];
  }
}

export default { ensureContract, completeContract, makeMissingContracts, contractFromJob, wonQuoteNumber };
