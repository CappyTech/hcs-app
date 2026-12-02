/**
 * Two-stage week approval for attendance (permission groups phase 3b,
 * docs/PERMISSION-GROUPS.md "Two-stage week approval").
 *
 *   planned ──(person confirms)──▶ pending ──(Site Manager)──▶ site-approved ──(Contracts Manager)──▶ approved
 *
 * - `planned` is the weekly sheet's plan. Once the day has come, the person
 *   confirms it (pending), or the Site Manager marks it attended, which is
 *   the same as approving it from pending. Nothing planned for a day still
 *   to come can be approved. "Not attended" turns a planned or pending work
 *   day into Off, pending, for the Contracts Manager to sign off.
 * - The site step belongs to whoever runs the record's site: a Site Ops
 *   approve grant (project scope counts) on a contract that names them in
 *   `siteManagers` (projectScopeService).
 * - The final step needs Site Ops approve over all records (Contracts
 *   Manager). It can't be taken by the person who took the site step.
 * - A record whose site names no site manager (or has no site: sick, holiday,
 *   off) skips the site step: the Contracts Manager approves it from pending.
 * - Admin approves in one step from either state, for cover.
 * - Anyone who could approve the record's current step can reject it; a Site
 *   Manager can also take back a week they site-approved. Rejecting records
 *   who, when and why.
 * - The person is told (personNoticeService) when their days reach the final
 *   approval, are rejected (with the reason) or are marked not attended: one
 *   notice per person per action, never for their own action. The site step
 *   is not told: it is only half way.
 *
 * Payroll reads only `approved` (payrollCalculationService), and holiday
 * accrual runs only on the final step. The final step also saves the
 * employee's current hourly rate on each employee day it approves
 * (attendanceRateService), unless the day already has its pay run rate.
 */
import mdb from './mongooseDatabaseService.js';
import projectScope from './projectScopeService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { matchesFilter } from '../../services/dataScopingService.js';
import personNotices from './personNoticeService.js';
import attendanceRates from './attendanceRateService.js';

export const AWAITING = ['pending', 'site-approved'];
/** Statuses an approver can move on: the plan as well as what's waiting. */
export const APPROVABLE = ['planned', ...AWAITING];
const SITE_TYPES = ['work', 'training'];

/** Whether a record's day has come (on or before today, server time). */
export function isDue(record, now = new Date()) {
  if (!record?.date) return false;
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  return new Date(record.date).getTime() <= end.getTime();
}

/** Whether `user` is the person the record is for (their linked employee or subcontractor). */
export function isOwner(user, record) {
  if (!user || !record) return false;
  const e = refId(record.employeeId);
  const s = refId(record.subcontractorId);
  return (!!e && e === refId(user.employeeId)) || (!!s && s === refId(user.subcontractorId));
}

const refId = (v) => (v && typeof v === 'object' && v._id ? String(v._id) : v ? String(v) : null);
/** A record as a plain object (a mongoose document or already lean). */
const plain = (r) => (r && typeof r.toObject === 'function' ? r.toObject() : r);

/**
 * Which of `records` sit on a site that names a site manager. A record is
 * judged by its contract when it has one, else by its project.
 * @returns {Promise<{contractIds:Set<string>, projectIds:Set<string>}>}
 */
export async function managedSites(records, db = mdb) {
  const contractIds = [...new Set(records.map((r) => refId(r.contractId)).filter(Boolean))];
  const projectIds = [...new Set(records.map((r) => refId(r.projectId)).filter(Boolean))];
  const out = { contractIds: new Set(), projectIds: new Set() };
  if (!contractIds.length && !projectIds.length) return out;
  const or = [];
  if (contractIds.length) or.push({ _id: { $in: contractIds } });
  if (projectIds.length) or.push({ projectId: { $in: projectIds } });
  const contracts = await db.INTERNAL.contract
    .find({ 'siteManagers.0': { $exists: true }, status: { $ne: 'Completed' }, $or: or })
    .select('_id projectId').lean();
  for (const c of contracts) {
    out.contractIds.add(String(c._id));
    if (c.projectId) out.projectIds.add(String(c.projectId));
  }
  return out;
}

export function needsSiteStep(record, managed) {
  const c = refId(record.contractId);
  if (c) return managed.contractIds.has(c);
  const p = refId(record.projectId);
  return !!p && managed.projectIds.has(p);
}

/**
 * Who the viewer is, for these records.
 * @returns {Promise<{userId, admin, all, siteFilter, managed}>}
 */
export async function contextFor(req, records, db = mdb) {
  const user = req.user;
  const admin = user?.role === 'admin';
  const all = !admin && rbac.hasGroup(user, 'siteOps', 'approve');
  let siteFilter = null;
  if (!admin && rbac.hasGroup(user, 'siteOps', 'approve', { project: true })) {
    siteFilter = projectScope.filterFor('attendance', await projectScope.forRequest(req, db));
  }
  return {
    userId: user?._id ? String(user._id) : null,
    user,
    admin,
    all,
    siteFilter,
    // Viewers who can approve nothing (employees on /daily) skip the lookup
    managed: admin || all || siteFilter
      ? await managedSites(records, db)
      : { contractIds: new Set(), projectIds: new Set() },
  };
}

const inSites = (ctx, record) => !!ctx.siteFilter && matchesFilter(record, ctx.siteFilter);

/**
 * What approving `record` would do for this viewer.
 * @returns {{ok:true, next:'site-approved'|'approved'} | {ok:false, reason:string}}
 */
export function decideApprove(ctx, record, now = new Date()) {
  const status = record.status || 'pending';
  if (!APPROVABLE.includes(status)) return { ok: false, reason: 'This record is not waiting for approval.' };
  if (status === 'planned' && !isDue(record, now)) return { ok: false, reason: "Planned: this day hasn't come yet." };
  if (ctx.admin) return { ok: true, next: 'approved' };
  if (status === 'pending' || status === 'planned') {
    const siteStep = needsSiteStep(record, ctx.managed);
    if (siteStep && inSites(ctx, record)) return { ok: true, next: 'site-approved' };
    if (ctx.all && !siteStep) return { ok: true, next: 'approved' };
    if (ctx.all) return { ok: false, reason: "Waiting for the site manager's approval." };
    return { ok: false, reason: 'This record is not on one of your sites.' };
  }
  // site-approved
  if (!ctx.all) return { ok: false, reason: 'Waiting for a contracts manager to approve.' };
  if (ctx.userId && refId(record.siteApprovedBy) === ctx.userId) {
    return { ok: false, reason: 'You approved this for the site: someone else gives the final approval.' };
  }
  return { ok: true, next: 'approved' };
}

/** Whether this viewer may reject `record`. */
export function decideReject(ctx, record) {
  const status = record.status || 'pending';
  if (!APPROVABLE.includes(status)) return { ok: false, reason: 'This record is not waiting for approval.' };
  if (ctx.admin || ctx.all || inSites(ctx, record)) return { ok: true };
  return { ok: false, reason: 'This record is not on one of your sites.' };
}

/**
 * Whether this viewer may mark `record` not attended: a planned or pending
 * work or training day that has come, on one of their sites.
 */
export function decideNotAttended(ctx, record, now = new Date()) {
  const status = record.status || 'pending';
  if (!['planned', 'pending'].includes(status)) return { ok: false, reason: 'Only a planned or pending day can be marked not attended.' };
  if (!SITE_TYPES.includes(record.type || 'work')) return { ok: false, reason: 'This day is not a work day.' };
  if (!isDue(record, now)) return { ok: false, reason: "This day hasn't come yet." };
  if (ctx.admin || ctx.all || inSites(ctx, record)) return { ok: true };
  return { ok: false, reason: 'This record is not on one of your sites.' };
}

/** Whether this viewer may confirm `record`: their own planned day, once it has come. */
export function decideConfirm(ctx, record, now = new Date()) {
  if ((record.status || 'pending') !== 'planned') return { ok: false, reason: 'This day is not planned.' };
  if (!isOwner(ctx.user, record)) return { ok: false, reason: 'You can only confirm your own days.' };
  if (!isDue(record, now)) return { ok: false, reason: "This day hasn't come yet." };
  return { ok: true };
}

/** The update that moves a record to `next`, stamped with who and when. */
export function approvalUpdate(next, userId, now = new Date()) {
  if (next === 'site-approved') return { status: next, siteApprovedBy: userId, siteApprovedAt: now };
  return { status: 'approved', approvedBy: userId, approvedAt: now };
}

export function rejectionUpdate(userId, reason, now = new Date()) {
  const update = { status: 'rejected', rejectedBy: userId, rejectedAt: now };
  const text = typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
  if (text) update.rejectionReason = text;
  return update;
}

/** The label for the approve button on `record`. */
export function approveLabelFor(record, next) {
  if ((record.status || 'pending') === 'planned') return next === 'site-approved' ? 'Attended (approve for the site)' : 'Attended (approve)';
  return next === 'site-approved' ? 'Approve for the site' : 'Approve';
}

/** Per-record buttons for a page: { [uuid]: { approve, approveLabel, reject, notAttended, confirm, waiting } }. */
export function actionsFor(ctx, records, now = new Date()) {
  const out = {};
  for (const r of records) {
    const a = decideApprove(ctx, r, now);
    const j = decideReject(ctx, r);
    const n = decideNotAttended(ctx, r, now);
    const c = decideConfirm(ctx, r, now);
    if (!a.ok && !j.ok && !c.ok) continue;
    out[r.uuid] = {
      approve: a.ok,
      approveLabel: a.ok ? approveLabelFor(r, a.next) : 'Approve',
      reject: j.ok,
      notAttended: n.ok,
      confirm: c.ok,
      waiting: a.ok || c.ok ? null : a.reason,
    };
  }
  return out;
}

/**
 * Write side for the routes. Re-checks the status in the update itself, so
 * two approvers racing can't both move the same record.
 */
export async function approveOne(req, uuid, db = mdb) {
  const record = await db.INTERNAL.attendance.findOne({ uuid }).lean();
  if (!record) return { ok: false, reason: 'Attendance record not found.', status: 404 };
  const ctx = await contextFor(req, [record], db);
  const d = decideApprove(ctx, record);
  if (!d.ok) return { ...d, status: 403 };
  const updated = await db.INTERNAL.attendance.findOneAndUpdate(
    { _id: record._id, status: record.status || 'pending' },
    approvalUpdate(d.next, req.user._id),
    { new: true },
  );
  if (!updated) return { ok: false, reason: 'Someone else changed this record. Refresh and try again.', status: 409 };
  if (d.next === 'approved') {
    await attendanceRates.stampApproved([updated], db);
    await personNotices.attendanceDecided({ action: 'approved', records: [plain(updated)], actorId: req.user._id, db });
  }
  return { ok: true, next: d.next, record: updated };
}

export async function rejectOne(req, uuid, reason, db = mdb) {
  const record = await db.INTERNAL.attendance.findOne({ uuid }).lean();
  if (!record) return { ok: false, reason: 'Attendance record not found.', status: 404 };
  const ctx = await contextFor(req, [record], db);
  const d = decideReject(ctx, record);
  if (!d.ok) return { ...d, status: 403 };
  const updated = await db.INTERNAL.attendance.findOneAndUpdate(
    { _id: record._id, status: record.status || 'pending' },
    rejectionUpdate(req.user._id, reason),
    { new: true },
  );
  if (!updated) return { ok: false, reason: 'Someone else changed this record. Refresh and try again.', status: 409 };
  await personNotices.attendanceDecided({ action: 'rejected', records: [plain(updated)], actorId: req.user._id, db });
  return { ok: true, record: updated };
}

/** The update that turns a day into a not-attended Off day, pending the final step. */
export function notAttendedUpdate(record, userId, now = new Date()) {
  const note = `Not attended (marked ${now.toISOString().slice(0, 10)})`;
  const notes = record.notes ? `${record.notes}\n${note}`.slice(0, 2000) : note;
  return {
    $set: { type: 'off', status: 'pending', notes },
    $unset: {
      contractId: 1, locationId: 1, projectId: 1, jobRegisterId: 1, contractAssignmentId: 1,
      hoursWorked: 1, dayRate: 1,
      siteApprovedBy: 1, siteApprovedAt: 1,
    },
  };
}

export async function notAttendedOne(req, uuid, db = mdb) {
  const record = await db.INTERNAL.attendance.findOne({ uuid }).lean();
  if (!record) return { ok: false, reason: 'Attendance record not found.', status: 404 };
  const ctx = await contextFor(req, [record], db);
  const d = decideNotAttended(ctx, record);
  if (!d.ok) return { ...d, status: 403 };
  const updated = await db.INTERNAL.attendance.findOneAndUpdate(
    { _id: record._id, status: record.status || 'pending' },
    notAttendedUpdate(record, req.user._id),
    { new: true },
  );
  if (!updated) return { ok: false, reason: 'Someone else changed this record. Refresh and try again.', status: 409 };
  await personNotices.attendanceDecided({ action: 'not-attended', records: [plain(updated)], actorId: req.user._id, db });
  return { ok: true, record: updated };
}

export async function confirmOne(req, uuid, db = mdb) {
  const record = await db.INTERNAL.attendance.findOne({ uuid }).lean();
  if (!record) return { ok: false, reason: 'Attendance record not found.', status: 404 };
  const d = decideConfirm({ user: req.user }, record);
  if (!d.ok) return { ...d, status: 403 };
  const updated = await db.INTERNAL.attendance.findOneAndUpdate(
    { _id: record._id, status: 'planned' },
    { status: 'pending' },
    { new: true },
  );
  if (!updated) return { ok: false, reason: 'Someone else changed this record. Refresh and try again.', status: 409 };
  return { ok: true, record: updated };
}

/**
 * The person's planned record on `day`, if there's exactly one, for a
 * submission or a recorded day to confirm instead of adding a second record.
 * who: { employeeId } or { subcontractorId }.
 */
export async function plannedFor(who, day, db = mdb) {
  const start = new Date(day); start.setHours(0, 0, 0, 0);
  const end = new Date(day); end.setHours(23, 59, 59, 999);
  const found = await db.INTERNAL.attendance.find({ ...who, date: { $gte: start, $lte: end }, status: 'planned' }).limit(2);
  return found.length === 1 ? found[0] : null;
}

/**
 * Approve what this viewer can in a date range. Returns the counts and the
 * records that reached `approved` (for holiday accrual).
 */
export async function approveRange(req, start, end, db = mdb) {
  const records = await db.INTERNAL.attendance
    .find({ date: { $gte: start, $lte: end }, status: { $in: APPROVABLE } }).lean();
  return approveRecords(req, records, db);
}

/**
 * Approve what this viewer can among the records ticked on the list page
 * (POST /attendance/approve-selected). Same rules as approveRange; `skipped`
 * is every ticked record that didn't move (not waiting, already approved,
 * not this viewer's step, a day still to come, or gone).
 */
export async function approveSelected(req, uuids, db = mdb) {
  const records = uuids.length
    ? await db.INTERNAL.attendance.find({ uuid: { $in: uuids }, status: { $in: APPROVABLE } }).lean()
    : [];
  const { counts, approved } = await approveRecords(req, records, db);
  const skipped = uuids.length - counts.approved - counts['site-approved'];
  return { counts: { ...counts, skipped }, approved };
}

/**
 * Approve what this viewer can across every attendance record waiting for
 * approval, any date ("Approve all" on the /attendances list). Same rules as
 * approveRange; `waiting` counts what's left for another approver.
 */
export async function approveAll(req, db = mdb) {
  const records = await db.INTERNAL.attendance.find({ status: { $in: APPROVABLE } }).lean();
  return approveRecords(req, records, db);
}

async function approveRecords(req, records, db) {
  const ctx = await contextFor(req, records, db);
  const now = new Date();
  const moves = new Map(); // `${from}>${next}` -> [_id]
  let waiting = 0;
  for (const r of records) {
    const d = decideApprove(ctx, r, now);
    if (!d.ok) {
      // Only count what the viewer could see but not move yet (not days still to come)
      if ((ctx.admin || ctx.all || inSites(ctx, r)) && (r.status !== 'planned' || isDue(r, now))) waiting++;
      continue;
    }
    const key = `${r.status || 'pending'}>${d.next}`;
    (moves.get(key) || moves.set(key, []).get(key)).push(r._id);
  }
  const counts = { 'site-approved': 0, approved: 0, waiting };
  const approvedIds = [];
  for (const [key, ids] of moves) {
    const [from, next] = key.split('>');
    const res = await db.INTERNAL.attendance.updateMany(
      { _id: { $in: ids }, status: from },
      approvalUpdate(next, req.user._id),
    );
    counts[next] += res.modifiedCount || 0;
    if (next === 'approved') approvedIds.push(...ids);
  }
  const approved = approvedIds.length
    ? await db.INTERNAL.attendance.find({ _id: { $in: approvedIds }, status: 'approved' })
    : [];
  // Save each employee day's rate as it is approved
  if (approved.length) await attendanceRates.stampApproved(approved, db);
  // One notice per person for everything this approval moved to approved
  if (approved.length) {
    await personNotices.attendanceDecided({ action: 'approved', records: approved.map(plain), actorId: req.user._id, db });
  }
  return { counts, approved };
}

/**
 * Write scope for recording attendance. null = any record (admin,
 * accountant, Site Ops edit over all records); otherwise the viewer's site
 * sets, and a write must land on one of their contracts.
 */
export async function writeScopeFor(req, db = mdb) {
  const user = req.user;
  if (!user) return { contractIds: [], projectIds: [] };
  if (['admin', 'accountant'].includes(user.role) || rbac.hasGroup(user, 'siteOps', 'edit')) return null;
  return projectScope.forRequest(req, db);
}

export function contractInScope(scope, contractId) {
  if (scope === null) return true;
  const c = refId(contractId);
  return !!c && scope.contractIds.some((x) => String(x) === c);
}

export default {
  AWAITING, APPROVABLE, isDue, isOwner, managedSites, needsSiteStep, contextFor, decideApprove, decideReject,
  decideNotAttended, decideConfirm, approveLabelFor, notAttendedUpdate, notAttendedOne, confirmOne, plannedFor,
  approvalUpdate, rejectionUpdate, actionsFor, approveOne, rejectOne, approveRange, approveSelected, approveAll,
  writeScopeFor, contractInScope,
};
