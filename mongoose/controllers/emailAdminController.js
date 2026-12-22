import path from 'path';
import { body, validationResult } from 'express-validator';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import emailTypeService from '../services/emailTypeService.js';
import notificationService from '../../services/notificationService.js';
import emailPreferenceService from '../services/emailPreferenceService.js';
import emailBrandingService from '../services/emailBrandingService.js';
import unsubscribeTokenService from '../services/unsubscribeTokenService.js';
import unsubscribeRotationService from '../services/unsubscribeRotationService.js';
import configService from '../../services/configService.js';
import configStore from '../../services/configStoreService.js';
import emailHub from '../services/emailHubService.js';
import documentOutbox from '../services/paperless/documentOutboxService.js';
import { formatRelative } from '../services/jobsPageService.js';

const VIEW = (name) => path.join('tailwindcss', 'settings', name);

function firstError(errors) {
  return errors.array().map((e) => e.msg).join(' ');
}

// ── Hub ───────────────────────────────────────────────────────────────
export const getHub = async (req, res, next) => {
  try {
    const types = await emailTypeService.list();
    const counts = { total: types.length, enabled: types.filter((t) => t.enabled).length };
    const documents = await documentOutbox.hubFigures({ NotificationLog: mdb.PAPERLESS?.NotificationLog });
    const [rotation, stats] = await Promise.all([
      unsubscribeRotationService.getState(),
      emailHub.hubStats({ Notification: mdb.INTERNAL.notification, EmailPreference: mdb.INTERNAL.emailPreference, documents }),
    ]);
    res.render(VIEW('email-hub'), {
      title: 'Email & Notifications',
      types: [...types, documentOutbox.hubType()],
      counts,
      rotation,
      stats,
      ago: (d) => formatRelative(d, new Date()),
      staleDays: emailHub.STALE_DAYS,
      // The managed store wins over compose.env, so nothing locks this any more.
      rotationEnvLocked: false,
    });
  } catch (err) { next(err); }
};

// Enable/disable the automatic unsubscribe-link rotation (persisted to config).
export const postRotationSettings = async (req, res) => {
  try {
    const enabled = req.body.enabled === 'on' || req.body.enabled === 'true';
    await configStore.set('UNSUBSCRIBE_ROTATION_ENABLED', enabled ? 'true' : 'false', req.user?.username || null);
    req.flash('success', `Automatic unsubscribe-link rotation ${enabled ? 'enabled' : 'disabled'}.`);
  } catch (err) {
    req.flash('error', `Could not update rotation setting: ${err.message}`);
  }
  res.redirect('/admin/emails');
};

// Rotate every user's unsubscribe token right now (manual, forced).
export const postRotateNow = async (req, res) => {
  try {
    const result = await unsubscribeRotationService.rotateAll({ force: true, trigger: 'manual' });
    req.flash('success', `Rotated unsubscribe tokens for ${result.rotated || 0} user(s). All existing unsubscribe links are now invalid.`);
  } catch (err) {
    req.flash('error', `Rotation failed: ${err.message}`);
  }
  res.redirect('/admin/emails');
};

// ── Catalog ───────────────────────────────────────────────────────────
export const getTypes = async (req, res, next) => {
  try {
    const types = await emailTypeService.list();
    res.render(VIEW('email-types'), { title: 'Email Types', types, openKey: req.query.edit || null });
  } catch (err) { next(err); }
};

export const validateType = [
  body('key').optional({ checkFalsy: true }).trim()
    .matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).withMessage('Key must be kebab-case (lowercase letters, digits, hyphens).'),
  body('label').trim().notEmpty().withMessage('Label is required.').isLength({ max: 120 }),
  body('senderType').optional().isIn(['system', 'admin']).withMessage('Invalid sender type.'),
];

// Parse the repeatable action-button rows. Label/URL inputs are named
// `actionLabel[]` / `actionUrl[]`, which arrive as index-aligned arrays (empty
// inputs still submit, keeping the pairing intact). Rows missing either half
// are dropped; capped at 5.
function readActions(req) {
  const labels = [].concat(req.body.actionLabel || []);
  const urls = [].concat(req.body.actionUrl || []);
  const out = [];
  for (let i = 0; i < Math.max(labels.length, urls.length); i++) {
    const label = String(labels[i] || '').trim().slice(0, 60);
    const url = String(urls[i] || '').trim().slice(0, 500);
    if (label && url) out.push({ label, url });
  }
  return out.slice(0, 5);
}

function readTypeBody(req) {
  return {
    label: req.body.label,
    description: req.body.description,
    senderType: req.body.senderType,
    subscribable: req.body.subscribable === 'on' || req.body.subscribable === 'true',
    defaultOn: req.body.defaultOn === 'on' || req.body.defaultOn === 'true',
    enabled: req.body.enabled === 'on' || req.body.enabled === 'true',
    heading: req.body.heading,
    intro: req.body.intro,
    useGlobalHeader: req.body.useGlobalHeader === 'on' || req.body.useGlobalHeader === 'true',
    useGlobalFooter: req.body.useGlobalFooter === 'on' || req.body.useGlobalFooter === 'true',
    actions: readActions(req),
  };
}

export const postCreateType = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    req.flash('error', firstError(errors));
    return res.redirect('/admin/emails/types');
  }
  try {
    await emailTypeService.create({ key: req.body.key, ...readTypeBody(req) });
    req.flash('success', `Email type "${req.body.key}" created.`);
  } catch (err) {
    req.flash('error', err.code === 11000 ? 'A type with that key already exists.' : `Could not create type: ${err.message}`);
  }
  res.redirect('/admin/emails/types');
};

export const postUpdateType = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    req.flash('error', firstError(errors));
    return res.redirect('/admin/emails/types');
  }
  try {
    const updated = await emailTypeService.update(req.params.key, readTypeBody(req));
    if (!updated) req.flash('error', 'Type not found.');
    else req.flash('success', `Email type "${req.params.key}" updated.`);
  } catch (err) {
    req.flash('error', `Could not update type: ${err.message}`);
  }
  res.redirect('/admin/emails/types');
};

export const postToggleType = async (req, res) => {
  try {
    const enabled = !(req.body.enabled === 'false' || req.body.enabled === false);
    await emailTypeService.setEnabled(req.params.key, enabled);
    req.flash('success', `Email type "${req.params.key}" ${enabled ? 'enabled' : 'disabled'}.`);
  } catch (err) {
    req.flash('error', `Could not toggle type: ${err.message}`);
  }
  res.redirect('/admin/emails/types');
};

export const postDeleteType = async (req, res) => {
  try {
    const result = await emailTypeService.remove(req.params.key);
    if (result.removed) req.flash('success', `Email type "${req.params.key}" deleted.`);
    else if (result.reason === 'core') req.flash('error', 'Core email types cannot be deleted — disable it instead.');
    else req.flash('error', 'Type not found.');
  } catch (err) {
    req.flash('error', `Could not delete type: ${err.message}`);
  }
  res.redirect('/admin/emails/types');
};

// Admin preview of how a type's email looks (its own route, not the user page).
export const getTypePreview = async (req, res, next) => {
  try {
    const [type, branding] = await Promise.all([
      emailTypeService.get(req.params.key),
      emailBrandingService.get(),
    ]);
    if (!type) return res.status(404).send('Unknown notification type.');
    res.setHeader('Content-Security-Policy', notificationService.PREVIEW_CSP);
    res.type('html').send(notificationService.renderPreviewDocument(type, branding));
  } catch (err) { next(err); }
};

// ── Global header / footer branding ─────────────────────────────────────
export const getBranding = async (req, res, next) => {
  try {
    const branding = await emailBrandingService.get();
    res.render(VIEW('email-branding'), { title: 'Email Header & Footer', branding });
  } catch (err) { next(err); }
};

export const postBranding = async (req, res) => {
  try {
    await emailBrandingService.save({
      headerEnabled: req.body.headerEnabled === 'on' || req.body.headerEnabled === 'true',
      headerHtml: req.body.headerHtml || '',
      footerEnabled: req.body.footerEnabled === 'on' || req.body.footerEnabled === 'true',
      footerHtml: req.body.footerHtml || '',
    });
    req.flash('success', 'Email header & footer saved.');
  } catch (err) {
    req.flash('error', `Could not save branding: ${err.message}`);
  }
  res.redirect('/admin/emails/branding');
};

// ── Compose & send ──────────────────────────────────────────────────────
export const getCompose = async (req, res, next) => {
  try {
    const [users, allTypes] = await Promise.all([
      mdb.INTERNAL.user.find({ email: { $nin: [null, ''] } })
        .select('username email role emailVerified').sort({ username: 1 }).lean(),
      emailTypeService.list(),
    ]);
    const adminTypes = allTypes.filter((t) => t.senderType === 'admin' && t.enabled);
    const roles = ['none', 'subcontractor', 'employee', 'accountant', 'hmrc', 'admin', 'client'];
    res.render(VIEW('email-compose'), { title: 'Compose Email', users, adminTypes, roles });
  } catch (err) { next(err); }
};

export const validateCompose = [
  body('subject').trim().notEmpty().withMessage('Subject is required.').isLength({ max: 300 }),
  body('message').trim().notEmpty().withMessage('Message body is required.'),
  body('recipientType').isIn(['user', 'role']).withMessage('Choose a recipient.'),
];

export const postCompose = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    req.flash('error', firstError(errors));
    return res.redirect('/admin/emails/compose');
  }
  try {
    const { subject, message, recipientType, userId, role } = req.body;
    const typeKey = req.body.typeKey || 'admin-message';
    const type = await emailTypeService.get(typeKey);
    const senderUserId = req.session.user && req.session.user.id;

    const html = notificationService.wrapTemplate({
      heading: (type && type.heading) || subject,
      bodyLines: [
        ...(type && type.intro ? [type.intro] : []),
        ...String(message).split(/\n{2,}/).map((s) => s.trim()).filter(Boolean),
      ],
      actions: (type && Array.isArray(type.actions)) ? type.actions : [],
    });
    const text = String(message);

    let queued = 0;
    if (recipientType === 'role') {
      const result = await notificationService.enqueueForRoles([role], {
        subject, html, text, typeKey, senderType: 'admin', senderUserId,
      });
      queued = result.queued;
    } else {
      const target = await mdb.INTERNAL.user.findById(userId).select('email').lean();
      if (!target || !target.email) {
        req.flash('error', 'Selected user has no email address.');
        return res.redirect('/admin/emails/compose');
      }
      const doc = await notificationService.enqueue({
        to: target.email, subject, html, text, typeKey,
        senderType: 'admin', senderUserId, recipientUserId: userId,
      });
      queued = doc ? 1 : 0;
    }

    if (queued > 0) req.flash('success', `Email queued to ${queued} recipient${queued === 1 ? '' : 's'}.`);
    else req.flash('error', 'Nothing was queued — the recipient(s) may have unsubscribed or blocked admin emails.');
  } catch (err) {
    logger.error(`[emailAdminController] compose failed: ${err.message}`);
    req.flash('error', `Could not send: ${err.message}`);
  }
  res.redirect('/admin/emails/compose');
};

const OUTBOX_STATUSES = ['pending', 'sent', 'failed', 'cancelled'];

// The document emails are sent and logged by documentNotifyService, so they are
// read from its log and merged in by date (documentOutboxService).
// ── Outbox ──────────────────────────────────────────────────────────────
export const getOutbox = async (req, res, next) => {
  try {
    // ?status= and ?type= narrow the list (the hub links to ?status=failed).
    const status = OUTBOX_STATUSES.includes(req.query.status) ? req.query.status : '';
    const type = /^[\w-]{1,60}$/.test(String(req.query.type || '')) ? String(req.query.type) : '';
    const filter = {};
    if (status) filter.status = status;
    if (type) filter.$or = [{ typeKey: type }, { typeKey: null, category: type }];
    const now = new Date();
    const documents = !type || type === documentOutbox.TYPE_KEY;
    const { NotificationLog, OcrDocument } = mdb.PAPERLESS || {};
    const [queued, failedCount, statusCounts, failedOld, types, documentRows, documentCounts] = await Promise.all([
      mdb.INTERNAL.notification.find(filter)
        .sort({ createdAt: -1 }).limit(100).lean(),
      mdb.INTERNAL.notification.countDocuments({ status: 'failed' }),
      mdb.INTERNAL.notification.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      mdb.INTERNAL.notification.countDocuments(emailHub.failedFilter('old', now)),
      emailTypeService.list(),
      documents ? documentOutbox.list({ NotificationLog, OcrDocument, status, limit: 100 }) : [],
      documentOutbox.counts({ NotificationLog }),
    ]);
    const notifications = [...queued, ...documentRows]
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
      .slice(0, 100);
    const totals = Object.fromEntries(statusCounts.map((r) => [r._id, r.count]));
    for (const [k, n] of Object.entries(documentCounts)) totals[k] = (totals[k] || 0) + n;
    res.render(VIEW('email-outbox'), {
      title: 'Email Outbox',
      notifications,
      failedCount,
      status,
      type,
      statusCounts: totals,
      types: [...types, { key: documentOutbox.TYPE_KEY, label: documentOutbox.TYPE_LABEL }],
      failedOld,
      staleDays: emailHub.STALE_DAYS,
      staleAge: (n) => emailHub.staleAge(n, now),
    });
  } catch (err) { next(err); }
};

// Bulk re-queue the emails that gave up in the last STALE_DAYS days. Older
// ones carry stale reminders ("due in 7 days" from months ago), so they are
// left out: Cancel old ones closes them, or Resend sends one deliberately.
export const postRetryAllFailed = async (req, res) => {
  try {
    const now = new Date();
    const [result, old] = await Promise.all([
      mdb.INTERNAL.notification.updateMany(
        emailHub.failedFilter('recent', now),
        { status: 'pending', attempts: 0, nextAttemptAt: new Date(), lastError: null },
      ),
      mdb.INTERNAL.notification.countDocuments(emailHub.failedFilter('old', now)),
    ]);
    const n = result.modifiedCount || 0;
    const oldNote = old
      ? ` ${old} older than ${emailHub.STALE_DAYS} days ${old === 1 ? 'was' : 'were'} left alone.`
      : '';
    req.flash(
      n > 0 ? 'success' : 'info',
      (n > 0 ? `Trying ${n} email${n === 1 ? '' : 's'} again.` : `No emails gave up in the last ${emailHub.STALE_DAYS} days.`) + oldNote,
    );
  } catch (err) {
    req.flash('error', `Could not retry failed notifications: ${err.message}`);
  }
  res.redirect(req.body.back === 'hub' ? '/admin/emails' : '/admin/emails/outbox');
};

// Close the emails that gave up more than STALE_DAYS days ago: marked
// cancelled (kept in the outbox, never sent), so they stop counting as failed.
export const postCancelOldFailed = async (req, res) => {
  try {
    const result = await mdb.INTERNAL.notification.updateMany(
      emailHub.failedFilter('old', new Date()),
      { status: 'cancelled' },
      // Keep updatedAt (when it gave up), so Resend still knows it is old.
      { timestamps: false },
    );
    const n = result.modifiedCount || 0;
    req.flash(
      n > 0 ? 'success' : 'info',
      n > 0
        ? `Cancelled ${n} old email${n === 1 ? '' : 's'}. ${n === 1 ? 'It stays' : 'They stay'} in the outbox under Cancelled.`
        : `No emails gave up more than ${emailHub.STALE_DAYS} days ago.`,
    );
  } catch (err) {
    req.flash('error', `Could not cancel old emails: ${err.message}`);
  }
  res.redirect(req.body.back === 'hub' ? '/admin/emails' : '/admin/emails/outbox');
};

export const postResend = async (req, res) => {
  try {
    const r = await mdb.INTERNAL.notification.updateOne(
      { uuid: String(req.params.uuid) },
      { status: 'pending', attempts: 0, nextAttemptAt: new Date(), lastError: null },
    );
    if (r.matchedCount) req.flash('success', 'Notification re-queued for delivery.');
    else req.flash('error', 'That email is no longer in the outbox.');
  } catch (err) {
    req.flash('error', `Could not resend: ${err.message}`);
  }
  res.redirect('/admin/emails/outbox');
};

export const postCancel = async (req, res) => {
  try {
    const r = await mdb.INTERNAL.notification.updateOne(
      { uuid: String(req.params.uuid), status: 'pending' },
      { status: 'cancelled' },
    );
    if (r.matchedCount) req.flash('success', 'Pending notification cancelled.');
    else req.flash('error', 'That email is no longer waiting to be sent, so there was nothing to cancel.');
  } catch (err) {
    req.flash('error', `Could not cancel: ${err.message}`);
  }
  res.redirect('/admin/emails/outbox');
};

// ── Public token-scoped unsubscribe (no login, hostile-safe) ─────────────
function maskEmail(email) {
  const value = String(email || '').trim();
  const at = value.indexOf('@');
  if (at <= 0) return '***';
  return `${value.slice(0, 2)}***@${value.slice(at + 1)}`;
}

/**
 * Resolve who + what an unsubscribe request targets. Prefers a signed token
 * (scope authoritative from the signature — form fields are ignored). Falls
 * back to the legacy static per-user token for links sent by 6.11.0, reading
 * scope from the query/body. Returns { user, mode, type } or null.
 */
async function resolveUnsubscribe(req) {
  const token = req.query.token || req.body.token;

  const signed = await unsubscribeTokenService.verify(token);
  if (signed.ok) {
    const parsed = unsubscribeTokenService.parseScope(signed.scope);
    if (parsed.kind === 'admin-contact') return { user: signed.user, mode: 'admin-contact', type: '' };
    if (parsed.kind === 'type') return { user: signed.user, mode: 'type', type: parsed.typeKey };
    return { status: 'invalid' };
  }

  // A structurally-valid token that no longer validates ⇒ it was rotated for
  // security (or timed out). Surface the friendly "please log in" page.
  if (signed.reason === 'expired' || signed.reason === 'bad-signature') {
    return { status: 'rotated' };
  }

  // Legacy static token (pre-6.11.1). Scope comes from the untrusted query/body,
  // which is acceptable: the endpoint is opt-out-only, so the worst a scope
  // choice can do is unsubscribe the same user from a different type.
  const user = await emailPreferenceService.resolveByToken(token);
  if (user) {
    const type = req.query.type || req.body.type;
    const isAdmin = req.query.admin || req.body.mode === 'admin-contact' || !type;
    return isAdmin ? { user, mode: 'admin-contact', type: '' } : { user, mode: 'type', type };
  }

  // A token was supplied but resolves to nobody — most likely a rotated legacy
  // link. Treat as rotated rather than a hard error. No token at all ⇒ invalid.
  if (token) return { status: 'rotated' };
  return { status: 'invalid' };
}

function renderUnsubscribeOutcome(res, resolved) {
  if (resolved.status === 'rotated') {
    return res.status(410).render(path.join('tailwindcss', 'notifications', 'unsubscribe-expired'), {
      title: 'Unsubscribe link expired',
    });
  }
  return res.status(400).render(path.join('tailwindcss', 'notifications', 'unsubscribed'), {
    title: 'Unsubscribe', ok: false,
    message: 'This unsubscribe link is invalid or has expired.',
  });
}

// GET is READ-ONLY: it only renders a confirmation page. Email link-scanners /
// prefetchers issuing a GET change nothing.
export const getUnsubscribe = async (req, res) => {
  const resolved = await resolveUnsubscribe(req);
  if (!resolved.user) return renderUnsubscribeOutcome(res, resolved);
  const { user, mode, type } = resolved;
  const typeDoc = mode === 'type' ? await emailTypeService.get(type) : null;
  res.render(path.join('tailwindcss', 'notifications', 'unsubscribe-confirm'), {
    title: 'Confirm unsubscribe',
    token: req.query.token || '',
    mode,
    type: type || '',
    typeDoc,
    maskedEmail: maskEmail(user.email),
  });
};

// POST performs the change — only after the explicit button press. Scope is
// re-derived from the token (not trusted from the form) for signed tokens.
export const postUnsubscribe = async (req, res) => {
  const resolved = await resolveUnsubscribe(req);
  if (!resolved.user) return renderUnsubscribeOutcome(res, resolved);
  const { user, mode, type } = resolved;
  try {
    if (mode === 'admin-contact') {
      await emailPreferenceService.setAllowAdminEmails(user._id, false);
      return res.render(path.join('tailwindcss', 'notifications', 'unsubscribed'), {
        title: 'Unsubscribed', ok: true,
        message: 'Administrators can no longer contact you by email. You can re-enable this anytime from your notification settings.',
      });
    }
    const done = await emailPreferenceService.setPreference(user._id, type, false);
    const typeDoc = await emailTypeService.get(type);
    return res.render(path.join('tailwindcss', 'notifications', 'unsubscribed'), {
      title: 'Unsubscribed', ok: done,
      message: done
        ? `You have been unsubscribed from "${typeDoc ? typeDoc.label : type}" emails.`
        : 'This notification type cannot be unsubscribed from.',
    });
  } catch (err) {
    logger.error(`[emailAdminController] unsubscribe failed: ${err.message}`);
    return res.status(500).render(path.join('tailwindcss', 'notifications', 'unsubscribed'), {
      title: 'Unsubscribe', ok: false, message: 'Something went wrong. Please try again later.',
    });
  }
};

export default { getHub, postRotationSettings, postRotateNow, getTypes, validateType, postCreateType, postUpdateType, postToggleType, postDeleteType, getTypePreview, getBranding, postBranding, getCompose, validateCompose, postCompose, getOutbox, postResend, postRetryAllFailed, postCancelOldFailed, postCancel, getUnsubscribe, postUnsubscribe };
