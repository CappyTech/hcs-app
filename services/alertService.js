/**
 * alertService — turn "something happened" into an alert, and send it where
 * Settings → System → Alerts says.
 *
 *   import alertService from './alertService.js';
 *   alertService.raise('alert-account-locked', {
 *     title: 'Account locked', text: 'sam was locked after 5 failed sign-ins.',
 *     fields: [{ name: 'Address', value: ip }], link: '/settings/system/security-events',
 *     groupKey: 'sam',
 *   });
 *
 * raise() is fire-and-forget and never throws: an alert must never break or
 * slow the request that caused it (same rule as auditLogService.record).
 *
 * Folding: the first occurrence for (type, groupKey) is sent and opens a
 * window of ALERT_COOLDOWN_MINUTES. Repeats inside the window are counted, not
 * sent. When the window closes, sweep() (job 'alert-sweep', every minute)
 * sends one "N more since HH:MM" message if there were repeats. `slide: true`
 * keeps the window open while repeats keep coming (failed-login bursts).
 *
 * Routing: a type with an alertRoute whose useDefaults is off goes only to its
 * chosen destinations; otherwise to every enabled destination whose
 * minSeverity the alert meets. Admins (System at manage) also get it on the
 * channels they turned on for that type on their own notifications page.
 *
 * digest(): job 'alert-digest', hourly; at 07:00 London each destination with
 * the daily digest on gets one message counting the last 24 hours' alerts.
 */

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import logger from './loggerService.js';
import notificationService from './notificationService.js';
import notifyService from './notifyService.js';
import alertSenders from './alertSenders.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';
import { alertType, setting, SEVERITY_RANK } from '../mongoose/config/alertTypesConfig.js';

const MINUTE = 60_000;
const LONDON = 'Europe/London';

const londonTime = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: LONDON, hour: '2-digit', minute: '2-digit' }).format(d);
const londonDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: LONDON, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const londonHour = (d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: LONDON, hour: '2-digit', hourCycle: 'h23' }).format(d));

function absolute(link) {
  if (!link) return null;
  if (/^https?:\/\//.test(link)) return link;
  return link.startsWith('/') ? `${notificationService.baseUrl()}${link}` : null;
}

async function typeEnabled(typeKey) {
  const row = await mdb.INTERNAL?.emailType?.findOne({ key: typeKey }).lean();
  // Not seeded yet (first start): the catalogue entry is enough.
  return !row || row.enabled !== false;
}

/** The enabled destinations an alert of `typeKey` / `severity` goes to. */
async function resolveDestinations(typeKey, severity) {
  const Dest = mdb.INTERNAL?.alertDestination;
  if (!Dest) return [];
  const route = await mdb.INTERNAL?.alertRoute?.findOne({ typeKey }).lean();
  const all = (await Dest.find({ enabled: true }).lean()) || [];
  if (route && route.useDefaults === false) {
    const ids = new Set((route.destinationIds || []).map(String));
    return all.filter((d) => ids.has(String(d.uuid)));
  }
  const rank = SEVERITY_RANK[severity] ?? 0;
  return all.filter((d) => (SEVERITY_RANK[d.minSeverity] ?? 1) <= rank);
}

/** People who hold System at manage: they may opt in to alerts for themselves. */
async function adminUserIds() {
  const User = mdb.INTERNAL?.user;
  if (!User) return [];
  const users = (await User.find({}).select('_id role roles canSeeValues').lean()) || [];
  return users.filter((u) => {
    try { return rbac.hasGroup(u, 'system', 'manage'); } catch { return false; }
  }).map((u) => u._id);
}

/**
 * Queue `msg` for one destination. msg: { typeKey, severity, title, text,
 * fields, link, count, at }. Returns a promise of the queued row (or null).
 */
function toDestination(dest, raw, dedupeKey) {
  // Shared destinations are third parties: never pass on an email address or
  // phone number that reached the alert text (typed usernames, job errors).
  const msg = alertSenders.redactMessage(raw);
  const subject = msg.count > 1 ? `${msg.title} (×${msg.count})` : msg.title;
  const link = absolute(msg.link);
  switch (dest.kind) {
    case 'discord':
      return notificationService.enqueueAlert({ channel: 'discord', destinationId: dest.uuid, subject, typeKey: msg.typeKey, dedupeKey,
        payload: alertSenders.discordPayload({ ...msg, link }) });
    case 'webhook':
      return notificationService.enqueueAlert({ channel: 'webhook', destinationId: dest.uuid, subject, typeKey: msg.typeKey, dedupeKey,
        payload: alertSenders.webhookBody({ ...msg, link }) });
    case 'email': {
      const lines = [msg.text, ...(msg.fields || []).map((f) => `${f.name}: ${f.value}`)].filter(Boolean);
      return notificationService.enqueueAlert({ channel: 'email', to: dest.target, subject: `[${msg.severity}] ${subject}`, typeKey: msg.typeKey, dedupeKey,
        payload: {
          html: notificationService.wrapTemplate({ heading: subject, bodyLines: lines, ...(link ? { ctaText: 'Open', ctaUrl: link } : {}) }),
          text: `${lines.join('\n')}${link ? `\n\n${link}` : ''}`,
        } });
    }
    case 'sms':
      return notificationService.enqueueSms({ to: dest.target, subject, typeKey: msg.typeKey, dedupeKey,
        text: `[${msg.severity.toUpperCase()}] ${subject}${msg.text ? `: ${msg.text}` : ''}` });
    default:
      return Promise.resolve(null);
  }
}

/** Send `msg` to every destination and opted-in admin; returns names reached. */
async function dispatch(msg, dedupeBase) {
  const reached = [];
  const dests = await resolveDestinations(msg.typeKey, msg.severity);
  for (const dest of dests) {
    try {
      const row = await toDestination(dest, msg, `${dedupeBase}:${dest.uuid}`);
      if (row) reached.push(dest.name);
    } catch (err) {
      logger.error(`[alertService] queueing "${msg.title}" for ${dest.name} failed: ${err.message}`);
    }
  }
  try {
    const userIds = await adminUserIds();
    if (userIds.length) {
      const text = [msg.text, ...(msg.fields || []).map((f) => `${f.name}: ${f.value}`)].filter(Boolean).join('\n\n');
      await notifyService.notifyUsers({ userIds, type: msg.typeKey, subject: msg.count > 1 ? `${msg.title} (×${msg.count})` : msg.title,
        text, link: msg.link && msg.link.startsWith('/') ? msg.link : null, dedupeKey: dedupeBase });
    }
  } catch (err) {
    logger.error(`[alertService] notifying people of "${msg.title}" failed: ${err.message}`);
  }
  return reached;
}

const asMsg = (alert, extra = {}) => ({
  typeKey: alert.typeKey, severity: alert.severity, title: alert.title, text: alert.text,
  fields: alert.fields || [], link: alert.link, count: 1, at: alert.lastAt, ...extra,
});

/**
 * Close a group whose window has ended, reporting folded repeats. Atomic: the
 * close and the read of `foldedSince` are one findOneAndUpdate, so a sweep and
 * a raise closing the same group report its repeats exactly once, and a
 * repeat folded just before the close is counted in it.
 */
async function closeGroup(alert, now) {
  const Alert = mdb.INTERNAL.alert;
  const before = await Alert.findOneAndUpdate(
    { _id: alert._id, open: true },
    { $set: { open: false, foldedSince: 0 } },
    { returnDocument: 'before' },
  );
  if (!before || !(before.foldedSince > 0)) return;
  const n = before.foldedSince;
  const msg = asMsg(before, {
    title: `${before.title}: ${n} more since ${londonTime(before.firstAt)}`,
    text: `${before.count} in all between ${londonTime(before.firstAt)} and ${londonTime(before.lastAt)}.`,
    count: 1, at: now,
  });
  const reached = await dispatch(msg, `alert:${before.uuid}:more:${before.count}`);
  if (reached.length) {
    await Alert.updateOne({ _id: before._id }, { $set: { deliveredTo: [...new Set([...(before.deliveredTo || []), ...reached])] } });
  }
}

/** The awaitable body of raise(); exported for tests. Never rejects. */
async function _raise(typeKey, { title, text = '', fields = [], link = null, groupKey = null, refType = null, refId = null, slide = false } = {}, now = new Date()) {
  try {
    const type = alertType(typeKey);
    const Alert = mdb.INTERNAL?.alert;
    if (!type || !Alert || !title) return null;
    if (!(await typeEnabled(typeKey))) return null;

    const group = String(groupKey || typeKey).slice(0, 200);
    const cooldownMs = setting('ALERT_COOLDOWN_MINUTES') * MINUTE;
    // Fold into the open group atomically ($inc), so parallel repeats are all
    // counted and none of them sends.
    const fold = () => Alert.findOneAndUpdate(
      { typeKey, groupKey: group, open: true, windowEndsAt: { $gt: now } },
      { $inc: { count: 1, foldedSince: 1 }, $set: { lastAt: now, ...(slide ? { windowEndsAt: new Date(now.getTime() + cooldownMs) } : {}) } },
      { returnDocument: 'after' },
    );
    const folded = await fold();
    if (folded) return folded;

    // An open group whose window ended but the sweep hasn't closed yet.
    const stale = await Alert.findOne({ typeKey, groupKey: group, open: true }).lean();
    if (stale) await closeGroup(stale, now);

    let alert;
    try {
      alert = await Alert.create({
        typeKey, severity: type.severity, groupKey: group, title: String(title).slice(0, 300), text: String(text || '').slice(0, 2000),
        fields: (fields || []).map((f) => ({ name: String(f.name), value: String(f.value ?? '') })),
        link, count: 1, foldedSince: 0, firstAt: now, lastAt: now,
        windowEndsAt: new Date(now.getTime() + cooldownMs), open: true,
        refType, refId: refId != null ? String(refId) : null,
      });
    } catch (err) {
      // Another raise opened the group a moment ago (unique index on open
      // groups): count this one in it instead.
      if (err && err.code === 11000) return await fold();
      throw err;
    }
    const reached = await dispatch(asMsg(alert, { at: now }), `alert:${alert.uuid}`);
    if (reached.length) await Alert.updateOne({ _id: alert._id }, { $set: { deliveredTo: reached } });
    return alert;
  } catch (err) {
    logger.error(`[alertService] raising ${typeKey} failed: ${err.message}`);
    return null;
  }
}

/** Raise an alert. Fire-and-forget: returns nothing and never throws. */
function raise(typeKey, details = {}) {
  try {
    _raise(typeKey, details).catch(() => {});
  } catch { /* never */ }
}

/** Job 'alert-sweep': close groups whose window has ended. */
async function sweep(now = new Date()) {
  const Alert = mdb.INTERNAL?.alert;
  if (!Alert) return { closed: 0 };
  const due = (await Alert.find({ open: true, windowEndsAt: { $lte: now } }).limit(200).lean()) || [];
  let closed = 0;
  for (const alert of due) {
    try { await closeGroup(alert, now); closed++; } catch (err) { logger.error(`[alertService] sweep: ${err.message}`); }
  }
  return { closed };
}

/** Job 'alert-digest': once a day at 07:00 London. */
async function digest(now = new Date()) {
  if (londonHour(now) !== 7) return { sent: 0, skipped: 'not 7am' };
  const Dest = mdb.INTERNAL?.alertDestination;
  const Alert = mdb.INTERNAL?.alert;
  if (!Dest || !Alert) return { sent: 0 };
  const today = londonDate(now);
  const due = ((await Dest.find({ enabled: true, digest: 'daily' }).lean()) || [])
    .filter((d) => !d.lastDigestAt || londonDate(new Date(d.lastDigestAt)) !== today);
  if (!due.length) return { sent: 0 };

  const since = new Date(now.getTime() - 24 * 60 * MINUTE);
  const recent = (await Alert.find({ lastAt: { $gte: since } }).lean()) || [];
  if (!recent.length) return { sent: 0, skipped: 'nothing to report' };
  const counts = new Map();
  for (const a of recent) counts.set(a.typeKey, (counts.get(a.typeKey) || 0) + (a.count || 1));
  const lines = [...counts.entries()].sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${(alertType(k)?.label || k).replace(/^Alert: /, '')}: ${n}`);
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const msg = { typeKey: 'alert-digest', severity: 'info', title: `Alerts in the last 24 hours: ${total}`,
    text: lines.join('\n'), fields: [], link: '/settings/system/alerts/history', count: 1, at: now };

  let sent = 0;
  for (const dest of due) {
    try {
      await toDestination(dest, msg, `alert-digest:${today}:${dest.uuid}`);
      await Dest.updateOne({ uuid: dest.uuid }, { $set: { lastDigestAt: now } });
      sent++;
    } catch (err) {
      logger.error(`[alertService] digest to ${dest.name} failed: ${err.message}`);
    }
  }
  return { sent };
}

/**
 * Send a test message to one destination straight away (not via the outbox),
 * so the page can say at once whether it worked. Records the result.
 */
async function sendTest(destinationUuid, { now = new Date() } = {}) {
  const Dest = mdb.INTERNAL?.alertDestination;
  const dest = Dest ? await Dest.findOne({ uuid: destinationUuid }).lean() : null;
  if (!dest) return { ok: false, error: 'Destination not found.' };
  const msg = { typeKey: 'alert-test', severity: 'info', title: 'Test alert', text: `A test from Settings → System → Alerts for "${dest.name}".`,
    fields: [], link: absolute('/settings/system/alerts'), count: 1, at: now };
  let result = { ok: true, error: null };
  try {
    const decrypt = async (v) => (await import('./encryptionService.js')).default.decrypt(v);
    if (dest.kind === 'discord') {
      await alertSenders.post(await decrypt(dest.target), alertSenders.discordPayload(msg));
    } else if (dest.kind === 'webhook') {
      await alertSenders.post(await decrypt(dest.target), alertSenders.webhookBody(msg), { secret: dest.secret ? await decrypt(dest.secret) : null });
    } else if (dest.kind === 'email') {
      const { default: emailService } = await import('./emailService.js');
      await emailService.sendMail({ to: dest.target, subject: msg.title, text: msg.text,
        html: notificationService.wrapTemplate({ heading: msg.title, bodyLines: [msg.text] }) });
    } else if (dest.kind === 'sms') {
      if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) {
        throw new Error('text messages are not set up (Settings → Your company → Connections → SMS), so nothing was sent');
      }
      const { default: smsService } = await import('./smsService.js');
      await smsService.sendSms({ to: dest.target, body: `${msg.title}: ${msg.text}` });
    }
  } catch (err) {
    result = { ok: false, error: String(err.message || err).slice(0, 300) };
  }
  await Dest.updateOne({ uuid: dest.uuid }, { $set: { lastTestAt: now, lastTestResult: result.ok ? 'ok' : result.error } });
  return result;
}

export default { raise, _raise, sweep, digest, sendTest, resolveDestinations };
export { raise, sweep, digest, sendTest, resolveDestinations };
