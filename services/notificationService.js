import mdb from '../mongoose/services/mongooseDatabaseService.js';
import emailService from './emailService.js';
import smsService from './smsService.js';
import alertSenders from './alertSenders.js';
import logger from './loggerService.js';
import emailTypeService from '../mongoose/services/emailTypeService.js';
import emailPreferenceService from '../mongoose/services/emailPreferenceService.js';
import emailBrandingService from '../mongoose/services/emailBrandingService.js';
import unsubscribeTokenService from '../mongoose/services/unsubscribeTokenService.js';
import emailLayout from './emailLayout.js';
import org from './organisationService.js';

/**
 * Central notification service (email outbox).
 *
 * Usage from any feature:
 *   await notificationService.enqueue({
 *     to, subject,
 *     html: notificationService.wrapTemplate({ heading, bodyLines, ctaText, ctaUrl }),
 *     text, typeKey: 'task-assigned', senderType: 'system',
 *     recipientUserId: user._id, refType: 'task', refId: doc._id,
 *     dedupeKey: 'task-assigned:' + doc.uuid,   // optional idempotency
 *   });
 *
 * enqueue() resolves the recipient and the emailType, then GATES the send:
 *   - a disabled type never sends;
 *   - a subscribable type is skipped when the recipient has unsubscribed;
 *   - any admin-originated email is skipped when the recipient turned off
 *     "allow admins to email me".
 * It then appends the correct unsubscribe footer for the recipient before
 * queueing. Delivery happens asynchronously via the 'notification-outbox' job.
 *
 * SMS: enqueueSms() queues a text message on the same outbox (channel 'sms'),
 * delivered by the same job through smsService with the same retry/backoff and
 * dedupeKey idempotency. It does no preference gating of its own — callers go
 * through notifyService.notifyUsers, which resolves the person's channels.
 */

const BACKOFF_BASE_MS = 5 * 60 * 1000; // 5 min, doubles per attempt
const BACKOFF_MAX_MS = 6 * 60 * 60 * 1000; // cap at 6 h

// Escaping, URL sanitising and the responsive primitives all live in
// emailLayout so emailService can use them without pulling in this module (and
// with it the whole mdb singleton). Re-exported below for existing callers.
const { escapeHtml, buttonRow, note } = emailLayout;

/**
 * The content block of a notification email: heading, body copy, action
 * buttons. `bodyLines` are escaped; pass `bodyHtml` instead to supply raw HTML.
 *
 * Action buttons: pass a single `ctaText`/`ctaUrl` (legacy) and/or an `actions`
 * array of `{ text|label, url }`. All are rendered together, centred, and stack
 * to full width below 600px.
 *
 * This returns a *fragment*, not a document — `emailService.sendMail` wraps the
 * assembled email (branding, body, footers) in the responsive shell exactly
 * once, on the way out.
 */
function wrapTemplate({ heading, bodyLines = [], bodyHtml = '', ctaText, ctaUrl, actions = [] }) {
  const paragraphs = bodyHtml ||
    bodyLines
      .map((line) => `<p style="margin:0 0 14px;">${escapeHtml(line)}</p>`)
      .join('\n      ');
  const allActions = [
    ...(ctaText && ctaUrl ? [{ text: ctaText, url: ctaUrl }] : []),
    ...(Array.isArray(actions) ? actions : []),
  ];
  return `
      <h1 class="email-heading" style="margin:0 0 16px;font-size:24px;line-height:31px;font-weight:700;color:${emailLayout.BRAND};">${escapeHtml(heading)}</h1>
      ${paragraphs}
      ${buttonRow(allActions)}
  `;
}

// Standing "automated message" notice appended below *everything* (body,
// branded footer and the mandatory unsubscribe line) by enqueue() and the
// preview, so it always sits at the very bottom of the email.
const automatedNoticeHtml = () => note(`<p style="margin:0;">This is an automated message from the ${escapeHtml(org.companyShortName())} platform.</p>`);
const automatedNoticeText = () => `\n\n—\nThis is an automated message from the ${org.companyShortName()} platform.`;

/** Crude HTML→text for the plaintext part of branded header/footer blocks. */
function htmlToText(html) {
  return String(html || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|h[1-6]|tr|li)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Resolve the branded header/footer blocks that apply to `type`. Each block is
 * included only when it is globally enabled AND the type opts in (both flags
 * default on). Returns { header, footer } HTML strings (possibly empty).
 */
function resolveBranding(branding, type) {
  const out = { header: '', footer: '' };
  if (!branding) return out;
  const wantsHeader = !type || type.useGlobalHeader !== false;
  const wantsFooter = !type || type.useGlobalFooter !== false;
  if (branding.headerEnabled && branding.headerHtml && wantsHeader) out.header = branding.headerHtml;
  if (branding.footerEnabled && branding.footerHtml && wantsFooter) out.footer = branding.footerHtml;
  return out;
}

function baseUrl() {
  return process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
}

const DASHBOARD_PATH = '/user/account/settings/notifications';

/**
 * Build the unsubscribe footer (html + text) for one recipient. The link always
 * points at a page — never a URL that mutates on load. Returns the four variants
 * the product spec requires, keyed on senderType + subscribable.
 *
 * `token` is a signed unsubscribe token (see unsubscribeTokenService) whose
 * scope is baked in, so the URL needs no `type`/`admin` query params. When no
 * token is supplied (e.g. previews) the link falls back to the dashboard.
 */
function buildFooter({ senderType = 'system', subscribable = false, typeKey = null, token = null }) {
  const root = baseUrl();
  // Deep-link into the recipient's own dashboard (requires their login).
  const dashUrl = `${root}${DASHBOARD_PATH}${typeKey ? `#type-${encodeURIComponent(typeKey)}` : ''}`;
  // Token-scoped confirmation page (works logged-out; read-only until they click).
  const tokenUnsub = () => token
    ? `${root}/notifications/unsubscribe?token=${encodeURIComponent(token)}`
    : dashUrl;

  let sentence;
  let url;
  let linkText = 'unsubscribe here';

  if (senderType === 'admin' && !subscribable) {
    // Direct email from a human admin — cannot unsubscribe from the message,
    // but may stop admins contacting them at all.
    sentence = 'This email was sent by an administrator. You cannot unsubscribe from it — please contact an administrator, or change your notification settings so administrators can no longer contact you.';
    url = tokenUnsub();
    linkText = 'change your notification settings';
  } else if (senderType === 'admin') {
    sentence = 'This is an admin notification email.';
    url = tokenUnsub();
  } else if (senderType === 'user') {
    sentence = 'This is a user notification email.';
    url = tokenUnsub();
  } else if (!subscribable) {
    // Mandatory system message (e.g. security) — no unsubscribe.
    return {
      html: note(
        '<p style="margin:0;">This is a system notification email. It is required for the operation of your account and cannot be unsubscribed from.</p>',
        { rule: true },
      ),
      text: '\n\n—\nThis is a system notification email. It is required for the operation of your account and cannot be unsubscribed from.',
    };
  } else {
    sentence = 'This is a system notification email.';
    url = tokenUnsub();
  }

  const html = note(
    `<p style="margin:0;">${escapeHtml(sentence)} ${emailLayout.link(linkText, url)}.</p>`,
    { rule: true },
  );
  const text = `\n\n—\n${sentence} ${linkText}: ${url}`;
  return { html, text };
}

async function resolveRecipientUser(recipientUserId, to) {
  const User = mdb.INTERNAL?.user;
  if (!User) return null;
  try {
    if (recipientUserId && typeof User.findById === 'function') {
      const byId = await User.findById(recipientUserId).lean();
      if (byId) return byId;
    }
    if (to && typeof User.findOne === 'function') {
      return await User.findOne({ email: String(to).toLowerCase() }).lean();
    }
  } catch (_) { /* best-effort — gating/footer degrade gracefully without a user */ }
  return null;
}

/**
 * Queue a notification. Returns the created doc, or null when skipped
 * (deduplicated, recipient missing, type disabled, or recipient unsubscribed).
 */
async function enqueue({
  to, subject, html, text,
  category = 'system', typeKey = null,
  senderType = 'system', senderUserId = null, recipientUserId = null,
  refType = null, refId = null, dedupeKey = null,
}) {
  const Notification = mdb.INTERNAL?.notification;
  if (!Notification) {
    logger.warn('[notificationService] Notification model unavailable — dropping: ' + subject);
    return null;
  }
  if (!to) {
    logger.warn(`[notificationService] No recipient for "${subject}" (${typeKey || category}) — skipped`);
    return null;
  }

  const key = (typeKey || category) || null;
  const type = key ? await emailTypeService.resolveOrRegister(key) : null;
  const user = await resolveRecipientUser(recipientUserId, to);

  // ── Gating ─────────────────────────────────────────────────────────
  if (type && type.enabled === false) {
    logger.info(`[notificationService] Type "${key}" disabled — "${subject}" to ${to} skipped`);
    return null;
  }
  const subscribable = type ? type.subscribable : false;
  // Any admin-originated email respects the recipient's master switch.
  if (senderType === 'admin' && user && user.allowAdminEmails === false) {
    logger.info(`[notificationService] Recipient blocks admin emails — "${subject}" to ${to} skipped`);
    return null;
  }
  // Subscribable types honour the per-type preference (only when we know the user).
  if (type && subscribable && user) {
    const subscribed = await emailPreferenceService.isSubscribed(user._id, key, type);
    if (!subscribed) {
      logger.info(`[notificationService] Recipient unsubscribed from "${key}" — "${subject}" to ${to} skipped`);
      return null;
    }
  }

  if (dedupeKey) {
    const existing = await Notification.findOne({ dedupeKey }).select('_id').lean();
    if (existing) return null;
  }

  // ── Footer ─────────────────────────────────────────────────────────
  // Mint a signed, expiring, per-recipient unsubscribe token. Its scope
  // (specific type, or the master admin-contact toggle) is baked into the
  // signature, and the user's notificationToken is mixed into the key so
  // rotating it invalidates the link.
  let token = null;
  if (user) {
    const notifToken = await emailPreferenceService.ensureToken(user);
    const scope = (senderType === 'admin' && !subscribable) ? 'admin' : `type:${key}`;
    token = unsubscribeTokenService.sign({ userId: user._id, scope, notificationToken: notifToken });
  }
  const footer = buildFooter({ senderType, subscribable, typeKey: key, token });

  // ── Branded header / footer ────────────────────────────────────────
  // Platform-wide branding blocks wrap the body, gated by both the global
  // switches and this type's per-type opt-in. They sit above the mandatory
  // unsubscribe footer.
  const branding = await emailBrandingService.get();
  const brand = resolveBranding(branding, type);
  // Assembled into the responsive shell here rather than left to sendMail, so
  // the footers can sit *below* the card instead of inside it. sendMail's own
  // wrap is idempotent and leaves a finished document alone.
  const finalHtml = html != null
    ? emailLayout.renderDocument({
        title: subject,
        preheader: type && type.intro ? type.intro : '',
        contentHtml: `${brand.header}${html}${brand.footer}`,
        afterHtml: `${footer.html}${automatedNoticeHtml()}`,
      })
    : html;
  const brandHeaderText = brand.header ? `${htmlToText(brand.header)}\n\n` : '';
  const brandFooterText = brand.footer ? `\n\n${htmlToText(brand.footer)}` : '';
  const finalText = text != null
    ? `${brandHeaderText}${text}${brandFooterText}${footer.text}${automatedNoticeText()}`
    : text;

  const doc = await Notification.create({
    to,
    subject,
    html: finalHtml,
    text: finalText,
    category: key || category,
    typeKey: key,
    senderType,
    senderUserId: senderUserId != null ? String(senderUserId) : null,
    recipientUserId: user ? String(user._id) : (recipientUserId != null ? String(recipientUserId) : null),
    unsubscribable: senderType === 'user' ? true : subscribable,
    refType,
    refId: refId != null ? String(refId) : null,
    dedupeKey,
  });
  return doc;
}

// One SMS segment set is plenty for a notice; Twilio splits longer bodies into
// several billed segments, so cap it.
const SMS_MAX_LENGTH = 320;

/**
 * Queue an SMS on the outbox. Returns the created doc, or null when skipped
 * (no model, no number, empty body, or the dedupeKey was already used).
 * `subject` is not sent; it labels the message in the admin outbox.
 */
async function enqueueSms({
  to, text, subject = null,
  typeKey = null, category = null,
  recipientUserId = null, refType = null, refId = null, dedupeKey = null,
}) {
  const Notification = mdb.INTERNAL?.notification;
  if (!Notification) {
    logger.warn('[notificationService] Notification model unavailable — dropping SMS');
    return null;
  }
  const number = String(to || '').trim();
  const body = String(text || '').trim();
  if (!number || !body) return null;

  if (dedupeKey) {
    const existing = await Notification.findOne({ dedupeKey }).select('_id').lean();
    if (existing) return null;
  }

  const key = typeKey || category || 'system';
  return Notification.create({
    channel: 'sms',
    to: number,
    subject: String(subject || body).slice(0, 300),
    text: body.length > SMS_MAX_LENGTH ? `${body.slice(0, SMS_MAX_LENGTH - 1)}…` : body,
    category: key,
    typeKey: key,
    senderType: 'system',
    recipientUserId: recipientUserId != null ? String(recipientUserId) : null,
    unsubscribable: false,
    refType,
    refId: refId != null ? String(refId) : null,
    dedupeKey,
  });
}

/**
 * Queue an alert for a shared destination. `channel` 'discord' | 'webhook':
 * `payload` is the JSON body and `to` the destination uuid (the URL is looked
 * up and decrypted only at send time). 'email': a shared inbox, sent as a
 * plain system message with no per-person unsubscribe gating or footer, since
 * the inbox is not a person; `payload` is { html, text }. Returns the doc, or
 * null when skipped (no model, used dedupeKey).
 */
async function enqueueAlert({ channel, destinationId, to = null, subject, payload, typeKey = null, dedupeKey = null, refType = null, refId = null }) {
  const Notification = mdb.INTERNAL?.notification;
  if (!Notification) {
    logger.warn('[notificationService] Notification model unavailable — dropping alert: ' + subject);
    return null;
  }
  if (dedupeKey) {
    const existing = await Notification.findOne({ dedupeKey }).select('_id').lean();
    if (existing) return null;
  }
  const isEmail = channel === 'email';
  return Notification.create({
    channel,
    to: isEmail ? to : String(destinationId),
    subject: String(subject).slice(0, 300),
    html: isEmail ? emailLayout.renderDocument({ title: subject, preheader: '', contentHtml: payload.html, afterHtml: automatedNoticeHtml() }) : undefined,
    text: isEmail ? `${payload.text}${automatedNoticeText()}` : JSON.stringify(payload),
    category: typeKey || 'security',
    typeKey,
    senderType: 'system',
    unsubscribable: false,
    refType,
    refId: refId != null ? String(refId) : null,
    dedupeKey,
  });
}

/** The live destination for a discord/webhook row, with its secrets decrypted. */
async function loadDestination(uuid) {
  const dest = await mdb.INTERNAL?.alertDestination?.findOne({ uuid }).lean();
  if (!dest || dest.enabled === false) throw new Error('alert destination missing or turned off');
  // Lazy: encryptionService throws at import when ENCRYPTION_KEY is unset,
  // and this module is imported far and wide (see configStoreService).
  const { default: encryption } = await import('./encryptionService.js');
  return {
    url: encryption.decrypt(dest.target),
    secret: dest.secret ? encryption.decrypt(dest.secret) : null,
  };
}

/** Hand one outbox doc to its channel's sender. Throws on failure (→ retry). */
async function deliver(doc) {
  if (doc.channel === 'discord' || doc.channel === 'webhook') {
    const { url, secret } = await loadDestination(doc.to);
    return alertSenders.post(url, JSON.parse(doc.text || '{}'), { secret: doc.channel === 'webhook' ? secret : null });
  }
  if (doc.channel === 'sms') {
    return smsService.sendSms({ to: doc.to, body: doc.text });
  }
  return emailService.sendMail({
    to: doc.to,
    subject: doc.subject,
    html: doc.html,
    text: doc.text,
  });
}

/**
 * Queue the same notification to every user holding one of `roles`
 * (verified email required). Gating and the per-recipient footer are applied
 * individually inside enqueue().
 */
async function enqueueForRoles(roles, { subject, html, text, category, typeKey, senderType = 'system', senderUserId = null, refType, refId, dedupeKey }) {
  const User = mdb.INTERNAL?.user;
  if (!User) return { queued: 0 };
  const users = await User.find({
    role: { $in: roles },
    email: { $nin: [null, ''] },
    emailVerified: true,
  }).select('email').lean();

  let queued = 0;
  for (const u of users) {
    const doc = await enqueue({
      to: u.email, subject, html, text, category, typeKey,
      senderType, senderUserId, recipientUserId: u._id,
      refType, refId,
      dedupeKey: dedupeKey ? `${dedupeKey}:${u.email}` : null,
    });
    if (doc) queued++;
  }
  return { queued, recipients: users.length };
}

/** Deliver due pending notifications (email and SMS). Runs as the 'notification-outbox' job. */
async function processOutbox({ batchSize = 20 } = {}) {
  const Notification = mdb.INTERNAL?.notification;
  if (!Notification) return { sent: 0, failed: 0 };

  const now = new Date();
  const due = await Notification.find({
    status: 'pending',
    nextAttemptAt: { $lte: now },
  }).sort({ nextAttemptAt: 1 }).limit(batchSize);

  const stats = { sent: 0, retried: 0, failed: 0 };
  for (const doc of due) {
    try {
      await deliver(doc);
      doc.status = 'sent';
      doc.sentAt = new Date();
      doc.attempts += 1;
      doc.lastError = null;
      stats.sent++;
    } catch (err) {
      if (err && err.name === 'RetryAfterError') {
        // Rate limited: wait as long as asked, without using up an attempt.
        doc.lastError = err.message;
        doc.nextAttemptAt = new Date(Date.now() + err.retryAfterMs);
        stats.retried++;
        await doc.save();
        continue;
      }
      doc.attempts += 1;
      doc.lastError = (err.message || String(err)).slice(0, 500);
      if (doc.attempts >= doc.maxAttempts) {
        doc.status = 'failed';
        stats.failed++;
        logger.error(`[notificationService] Giving up on "${doc.subject}" to ${doc.to} after ${doc.attempts} attempts: ${doc.lastError}`);
      } else {
        const backoff = Math.min(BACKOFF_BASE_MS * 2 ** (doc.attempts - 1), BACKOFF_MAX_MS);
        doc.nextAttemptAt = new Date(Date.now() + backoff);
        stats.retried++;
      }
    }
    await doc.save();
  }
  return stats;
}

// CSP for serving an email preview in the browser. Emails style themselves with
// inline `style="..."` attributes, which the app-wide CSP strips — so a preview
// needs one that permits inline styles but forbids scripts/forms to stay safe.
const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; base-uri 'none'; form-action 'none'";

/**
 * Full standalone HTML document previewing how an emailType's message looks.
 * Pass the current `branding` doc to preview the global header/footer as the
 * recipient would see it; the type's own `actions` are shown when configured,
 * otherwise a single example button.
 */
function renderPreviewDocument(type, branding = null) {
  const actions = Array.isArray(type.actions) && type.actions.length
    ? type.actions.map((a) => ({ text: a.label, url: a.url }))
    : [{ text: `Open ${org.companyShortName()}`, url: baseUrl() + '/' }];
  const html = wrapTemplate({
    heading: type.heading || type.label,
    bodyLines: [type.intro || '', type.description || 'Example notification body.'].filter(Boolean),
    actions,
  });
  const footer = buildFooter({
    senderType: type.senderType,
    subscribable: type.subscribable,
    typeKey: type.key,
    token: null,
  });
  const brand = resolveBranding(branding, type);
  // Rendered through the same shell the recipient gets, so the preview shows
  // the real responsive behaviour — resize the pane and it reflows as the email
  // would. Note PREVIEW_CSP allows 'unsafe-inline' styles, which covers both the
  // inline attributes and the shell's <style> block.
  return emailLayout.renderDocument({
    title: `Email preview — ${type.label || ''}`,
    preheader: type.intro || '',
    contentHtml: `${brand.header}${html}${brand.footer}`,
    afterHtml: `${footer.html}${automatedNoticeHtml()}`,
  });
}

export default {
  enqueue,
  enqueueSms,
  enqueueAlert,
  enqueueForRoles,
  processOutbox,
  wrapTemplate,
  buildFooter,
  resolveBranding,
  automatedNoticeHtml,
  baseUrl,
  renderPreviewDocument,
  PREVIEW_CSP,
};

export { enqueue, enqueueSms, enqueueAlert, enqueueForRoles, processOutbox, wrapTemplate, buildFooter, automatedNoticeHtml, resolveBranding, baseUrl, renderPreviewDocument, PREVIEW_CSP };
