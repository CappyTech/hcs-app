import crypto from 'crypto';
import mdb from './mongooseDatabaseService.js';

/**
 * Worker sign-off: each person briefed on a RAMS confirms on their own phone
 * that they read and understood it. Two ways in:
 *   • signed in: /my-rams lists the briefings recorded for the user's linked
 *     employee (or, for a subcontractor account, the firm itself)
 *   • a one-time link (/sign-rams?t=…), shown as a QR code to the briefer
 *     straight after the briefing is recorded, for anyone without an account
 *     (named operatives most of all). Only the token's sha256 is stored; it
 *     lasts LINK_DAYS and is cleared once used.
 * The confirmation is written on the briefing row with the time and how it
 * was given. A confirmation counts only for the version briefed while that
 * version is the approved one. The briefer's record stays valid without it.
 */

export const LINK_DAYS = 7;

const words = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The statement the person agrees to (also the sign-on sheet's, Part L). */
export const statement = (rams) =>
  `I have been briefed on this RAMS (${rams.title}, version ${rams.version || 1}), I understand it, and I will work to it. I will stop and tell the supervisor if the work or the site changes.`;

export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

/** A fresh one-time link: the token (shown once), its hash and expiry. */
export function newLink(now = new Date()) {
  const token = crypto.randomBytes(24).toString('base64url');
  return { token, hash: hashToken(token), expires: new Date(now.getTime() + LINK_DAYS * 86400000) };
}

/** Tokens are base64url, 32 characters: anything else is not looked up. */
export const looksLikeToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{32}$/.test(t);

export const linkUrl = (base, token) => `${String(base || '').replace(/\/+$/, '')}/sign-rams?t=${encodeURIComponent(token)}`;

/**
 * Why this briefing can't be confirmed now, or null. `rams` is its RAMS
 * (lean, with status and version).
 */
export function confirmProblem(briefing, rams) {
  if (!briefing || !rams) return 'This RAMS is no longer on file. Ask your supervisor.';
  if (briefing.confirmedAt) return null;
  if (rams.status !== 'Approved' || (rams.version || 1) !== (briefing.ramsVersion || 1)) {
    return 'This RAMS has changed since you were briefed. Ask your supervisor to brief you on the new version.';
  }
  return null;
}

/** The confirm form: { fields } to $set, or { error }. A link needs the typed name. */
export function parseConfirm(body = {}, { via = 'account', user = null, now = new Date() } = {}) {
  if (body.understood !== 'yes') return { error: 'Tick the box to confirm you understood the RAMS and will work to it.' };
  const fields = { confirmedAt: now, confirmedVia: via, confirmedBy: via === 'account' ? user?._id || null : null };
  if (via === 'link') {
    const name = words(body.name, 120);
    if (name.length < 2) return { error: 'Type your full name as your signature.' };
    fields.confirmedName = name;
  }
  return { fields };
}

/** The briefings that are the user's own: their linked employee, or their firm (not its named operatives). */
export function mineFilter(user) {
  if (user?.employeeId) return { employeeId: user.employeeId };
  if (user?.subcontractorId) return { subcontractorId: user.subcontractorId, personName: { $in: [null, ''] } };
  return null;
}

/**
 * The user's briefings, split: `waiting` (the approved version they were
 * briefed on, not yet confirmed; one per RAMS) and `done` (confirmed).
 */
export async function briefingsFor(user, db = mdb) {
  const filter = mineFilter(user);
  if (!filter) return { linked: false, waiting: [], done: [] };
  const rows = await db.INTERNAL.ramsBriefing.find(filter)
    .sort({ date: -1 }).limit(200)
    .populate('ramsId', 'uuid title reference version status siteId')
    .populate('siteId', 'title')
    .lean();
  const waiting = [];
  const seen = new Set();
  for (const b of rows) {
    if (b.confirmedAt || !b.ramsId || confirmProblem(b, b.ramsId)) continue;
    const key = String(b.ramsId._id);
    if (seen.has(key)) continue;
    seen.add(key);
    waiting.push(b);
  }
  // Already confirmed this version on another briefing row: not waiting.
  const confirmed = new Set(rows.filter((b) => b.confirmedAt && b.ramsId).map((b) => `${b.ramsId._id}:${b.ramsVersion || 1}`));
  return {
    linked: true,
    waiting: waiting.filter((b) => !confirmed.has(`${b.ramsId._id}:${b.ramsVersion || 1}`)),
    done: rows.filter((b) => b.confirmedAt).slice(0, 50),
  };
}

/** The briefing behind a live one-time link, or null. */
export async function findByToken(token, db = mdb, now = new Date()) {
  if (!looksLikeToken(token)) return null;
  return db.INTERNAL.ramsBriefing
    .findOne({ signTokenHash: hashToken(token), signTokenExpires: { $gt: now } })
    .lean();
}

/** Write the confirmation, once; any link is spent. @returns {Promise<boolean>} */
export async function confirm(briefing, fields, db = mdb) {
  const r = await db.INTERNAL.ramsBriefing.updateOne(
    { _id: briefing._id, confirmedAt: null },
    { $set: fields, $unset: { signTokenHash: 1, signTokenExpires: 1 } },
  );
  return (r?.modifiedCount || 0) > 0;
}

/**
 * New one-time links for these briefing ids (any earlier link stops working).
 * @returns {Promise<Map<string, string>>} briefing id → token
 */
export async function issueLinks(ids, db = mdb, now = new Date()) {
  const out = new Map();
  for (const id of ids) {
    const { token, hash, expires } = newLink(now);
    const r = await db.INTERNAL.ramsBriefing.updateOne(
      { _id: id, confirmedAt: null },
      { $set: { signTokenHash: hash, signTokenExpires: expires } },
    );
    if (r?.modifiedCount) out.set(String(id), token);
  }
  return out;
}

export default {
  LINK_DAYS, statement, hashToken, newLink, looksLikeToken, linkUrl, confirmProblem, parseConfirm,
  mineFilter, briefingsFor, findByToken, confirm, issueLinks,
};
