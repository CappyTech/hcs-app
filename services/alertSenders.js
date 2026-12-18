import crypto from 'node:crypto';

/**
 * alertSenders — the message shapes and the HTTP post for alerts sent to a
 * Discord channel webhook or a generic https webhook. Delivery runs from the
 * notification outbox (notificationService.processOutbox); these functions
 * only build and post.
 *
 * Payloads carry what an admin needs to act (title, text, fields such as the
 * username and internet address, a link back to the app) and never email
 * addresses, phone numbers or codes: Discord is a third party.
 */

const COLOURS = { info: 0x3B82F6, warning: 0xF59E0B, critical: 0xDC2626 };
const TIMEOUT_MS = 10_000;
const MAX_TEXT = 1800;

class RetryAfterError extends Error {
  constructor(retryAfterMs) {
    super(`rate limited, retry after ${Math.round(retryAfterMs / 1000)}s`);
    this.name = 'RetryAfterError';
    this.retryAfterMs = retryAfterMs;
  }
}

const clip = (s, n) => {
  const v = String(s ?? '');
  return v.length > n ? `${v.slice(0, n - 1)}…` : v;
};

function titleWithCount(title, count) {
  return count > 1 ? `${title} (×${count})` : String(title);
}

// Email addresses and phone numbers (starting + or 0) never go to a shared
// destination. Dates and internet addresses are left alone.
const EMAIL_RE = /[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+\.[a-z]{2,}/gi;
const PHONE_RE = /(?:\+|\b0)\d[\d ]{8,}\d\b/g;
function redact(v) {
  return String(v ?? '').replace(EMAIL_RE, '[email hidden]').replace(PHONE_RE, '[number hidden]');
}

/** A copy of an alert message with emails and phone numbers hidden. */
function redactMessage(msg) {
  return {
    ...msg,
    title: redact(msg.title),
    text: redact(msg.text),
    fields: (msg.fields || []).map((f) => ({ name: redact(f.name), value: redact(f.value) })),
  };
}

// Discord renders markdown in embeds, so typed text could become a link.
const mdEscape = (v) => String(v ?? '').replace(/([\\`*_~|>[\]()#])/g, '\\$1');

/** Discord webhook body: one embed, coloured by severity, no @mentions. */
function discordPayload({ title, text, severity = 'info', fields = [], link = null, count = 1, at = new Date() }) {
  const embed = {
    title: clip(mdEscape(titleWithCount(title, count)), 250),
    description: clip(mdEscape(text), MAX_TEXT),
    color: COLOURS[severity] ?? COLOURS.info,
    fields: (fields || []).slice(0, 10).map((f) => ({ name: clip(mdEscape(f.name), 250), value: clip(mdEscape(f.value || '-'), 1000), inline: true })),
    timestamp: new Date(at).toISOString(),
  };
  if (link && /^https?:\/\//.test(link)) embed.url = link;
  return { content: '', embeds: [embed], allowed_mentions: { parse: [] } };
}

/** Generic webhook body. */
function webhookBody({ typeKey = null, title, text, severity = 'info', fields = [], link = null, count = 1, at = new Date() }) {
  return {
    type: typeKey,
    severity,
    title: String(title),
    text: String(text || ''),
    fields: (fields || []).map((f) => ({ name: String(f.name), value: String(f.value ?? '') })),
    link,
    count,
    at: new Date(at).toISOString(),
  };
}

function retryAfterMs(res, bodyText) {
  try {
    const j = JSON.parse(bodyText);
    if (Number.isFinite(Number(j.retry_after))) return Math.ceil(Number(j.retry_after) * 1000);
  } catch { /* not JSON */ }
  const h = Number(res.headers?.get?.('retry-after'));
  return Number.isFinite(h) && h > 0 ? h * 1000 : 60_000;
}

/**
 * POST `body` as JSON to `url`. With `secret`, adds
 * X-HCS-Signature: sha256=<hex HMAC of the exact body>. Resolves on 2xx;
 * throws RetryAfterError on 429, Error otherwise.
 */
async function post(url, body, { secret = null } = {}) {
  const raw = JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json', 'User-Agent': 'hcs-app-alerts' };
  if (secret) headers['X-HCS-Signature'] = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const res = await fetch(url, { method: 'POST', headers, body: raw, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  if (res.status === 429) throw new RetryAfterError(retryAfterMs(res, text));
  throw new Error(`webhook answered ${res.status}${text ? `: ${clip(text, 200)}` : ''}`);
}

export default { discordPayload, webhookBody, post, RetryAfterError, COLOURS, redact, redactMessage };
export { discordPayload, webhookBody, post, RetryAfterError };
