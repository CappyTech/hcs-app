/**
 * Figures for the Email & Notifications hub (/admin/emails): how the outbox
 * is doing, what each email type has sent lately, how many emails gave up and
 * why, and how many people have turned each type off.
 *
 * A notification's type is its typeKey, or its category for older callers
 * that only pass a category (notificationService stores the same key in both).
 */

const DAY = 24 * 60 * 60 * 1000;
const typeOf = { $ifNull: ['$typeKey', '$category'] };

/**
 * An email that gave up more than this many days ago is "old": reminders in
 * it ("due in 7 days") are stale, so Try again leaves it out and Cancel old
 * ones closes it. Resending one on its own is still possible, after a warning.
 */
export const STALE_DAYS = 7;

/** Gave up before this moment = old. (updatedAt is when it gave up.) */
export function staleCutoff(now = new Date()) {
  return new Date(now.getTime() - STALE_DAYS * DAY);
}

/** Query for emails that gave up recently, or long ago. */
export function failedFilter(which, now = new Date()) {
  const cutoff = staleCutoff(now);
  // One with no updatedAt (older records) counts as old, so the recent count
  // and what Try again picks up always agree.
  return which === 'old'
    ? { status: 'failed', $or: [{ updatedAt: { $lt: cutoff } }, { updatedAt: { $exists: false } }, { updatedAt: null }] }
    : { status: 'failed', updatedAt: { $gte: cutoff } };
}

/**
 * Whole days since a failed (or cancelled) email gave up, or null if it is
 * recent. Cancel old ones keeps updatedAt, so a cancelled one still shows its
 * age; one with no updatedAt goes by when it was made.
 */
export function staleAge(n, now = new Date()) {
  if (!n || !['failed', 'cancelled'].includes(n.status)) return null;
  const when = n.updatedAt || n.createdAt;
  if (!when) return null;
  const at = new Date(when);
  return at < staleCutoff(now) ? Math.floor((now.getTime() - at.getTime()) / DAY) : null;
}

/** Shorten an SMTP error so identical failures group together. */
export function errorGroup(message) {
  return String(message || 'Unknown error')
    .replace(/\s+/g, ' ')
    // A display name before <address> is a person's name: drop it.
    .replace(/"[^"]*"\s*(?=<)/g, '')
    // A quoted local part ("bob smith"@x) may hold spaces.
    .replace(/"[^"]*"(?=@)/g, 'x')
    .replace(/<[^>]*(?:@|%40)[^>]*>/gi, '<address>')
    // Any other word holding an @ (or %40 in a URL), whatever its characters
    // or domain: unicode, no dot, IP literal, ' # / = in the local part.
    .replace(/[^\s<>(),;"]*(?:@|%40)[^\s<>(),;"]*/gi, '<address>')
    .trim()
    .slice(0, 160);
}

/**
 * `documents` is documentOutboxService.hubFigures(): the document emails, which
 * have their own log. They count in every total, but not in failedOld or
 * failedRecent, which are what Cancel old ones and Try again act on.
 * @param {{ Notification: object, EmailPreference?: object, documents?: object|null, now?: Date }} deps
 */
export async function hubStats({ Notification, EmailPreference = null, documents = null, now = new Date() }) {
  const since30 = new Date(now.getTime() - 30 * DAY);
  const [pending, sent24h, sent7d, failed, failedOld, byTypeRows, failedRows, optOutRows] = await Promise.all([
    Notification.countDocuments({ status: 'pending' }),
    Notification.countDocuments({ status: 'sent', sentAt: { $gte: new Date(now.getTime() - DAY) } }),
    Notification.countDocuments({ status: 'sent', sentAt: { $gte: new Date(now.getTime() - 7 * DAY) } }),
    Notification.countDocuments({ status: 'failed' }),
    Notification.countDocuments(failedFilter('old', now)),
    Notification.aggregate([
      { $match: { status: 'sent', sentAt: { $gte: since30 } } },
      { $group: { _id: typeOf, sent30: { $sum: 1 }, lastSentAt: { $max: '$sentAt' } } },
    ]),
    Notification.aggregate([
      { $match: { status: 'failed' } },
      { $group: { _id: { type: typeOf, error: '$lastError' }, count: { $sum: 1 }, lastAt: { $max: '$updatedAt' } } },
    ]),
    EmailPreference
      ? EmailPreference.aggregate([
        { $match: { subscribed: false } },
        { $group: { _id: '$typeKey', count: { $sum: 1 } } },
      ])
      : [],
  ]);
  const d = documents || { pending: 0, sent24h: 0, sent7d: 0, failed: 0, byTypeRows: [], failedRows: [] };
  return summarise({
    pending: pending + d.pending,
    sent24h: sent24h + d.sent24h,
    sent7d: sent7d + d.sent7d,
    failed: failed + d.failed,
    failedOld,
    failedRecent: Math.max(0, failed - failedOld),
    failedDocuments: d.failed,
  }, [...byTypeRows, ...d.byTypeRows], [...failedRows, ...d.failedRows], optOutRows);
}

/** Pure: shape the query results. */
export function summarise(outbox, byTypeRows = [], failedRows = [], optOutRows = []) {
  const byType = {};
  const row = (key) => (byType[key || 'other'] ||= { sent30: 0, lastSentAt: null, failed: 0, optedOut: 0 });
  for (const r of byTypeRows) Object.assign(row(r._id), { sent30: r.sent30, lastSentAt: r.lastSentAt });
  for (const r of optOutRows) row(r._id).optedOut = r.count;

  const errors = new Map();
  for (const r of failedRows) {
    row(r._id?.type).failed += r.count;
    const msg = errorGroup(r._id?.error);
    const e = errors.get(msg) || { error: msg, count: 0, types: new Set(), lastAt: null };
    e.count += r.count;
    if (r._id?.type) e.types.add(r._id.type);
    if (r.lastAt && (!e.lastAt || r.lastAt > e.lastAt)) e.lastAt = r.lastAt;
    errors.set(msg, e);
  }
  const topErrors = [...errors.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map((e) => ({ ...e, types: [...e.types].sort() }));

  return { outbox, byType, topErrors };
}

export default { hubStats, summarise, errorGroup, failedFilter, staleCutoff, staleAge, STALE_DAYS };
