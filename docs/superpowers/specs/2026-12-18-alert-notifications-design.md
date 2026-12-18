# Alert notifications — design

Date: 2026-12-18 · Target release: hcs-app 6.221.0 (MINOR)

## Intent

hcs-app records security events (failed logins, lockouts, 2FA removed, role
changes, SSO refusals) but nobody is told when they happen; they sit in the
`securityEvent` collection until someone opens Settings → System → Security
events. Background jobs fail silently into the scheduler's in-memory status.

We want one place where "something happened" becomes an **alert**, and
configuration — not code — decides where each alert goes: shared channels
(Discord now; email inbox, SMS number, generic webhook) and/or named people
who opt in. It is also the base later checks plug into (Trivy image scans,
CISA KEV matches), and it should be reusable by any deployment (single-tenant
config direction: each company controls its own setup).

## Goals

- Turn chosen security events and job failures into alerts with a severity.
- Detect two patterns, not just single events: a failed-login burst from one
  IP, and a successful sign-in from an IP that user has never used before.
- Configurable **destinations** (shared channels) with a test-send.
- Configurable **routing**: per alert type, which destinations; severity
  defaults for types without their own choice.
- Named people can also receive alerts through the existing preferences page
  (email / SMS / in-app), because each alert type is also a notification type.
- Noise control: repeats within a cooldown fold into one message.
- Optional daily digest per destination.
- Alert history page.
- Delivery through the existing outbox, so a Discord or SMTP outage retries
  instead of losing the alert.

## Non-goals

- No SIEM, no log shipping, no server/container-level detection (CrowdSec,
  Trivy, KEV come later as new alert *sources*).
- No Slack/Teams/ntfy-specific channels in this release; the generic webhook
  covers them until asked for.
- No change to how Paperless document Discord posts work
  (`DISCORD_WEBHOOK_URL` stays theirs).
- No escalation / on-call / acknowledgement workflow.

## Anti-goals (failure even if it works)

- An alert path that can break or slow a login. Raising an alert must be
  fire-and-forget and never throw, exactly like `auditLogService.record`.
- Alert floods: a brute-force run must not produce hundreds of Discord posts
  or SMS charges.
- Secrets (webhook URLs, which are bearer credentials) shown in clear or
  written to logs.
- Personal data beyond need in third-party channels: Discord messages carry
  username, IP and event type, never email addresses, phone numbers, or
  passwords/codes.

## Constraints

- Node 20, ESM, Mongoose 9, EJS + Tailwind views in `mongoose/views/tailwindcss/`.
- Every new file must be reachable from `app.js`.
- Version bump + CHANGELOG entry; `npm test` passes; no business data in
  repo, tests or changelog.
- Settings pages live under the Settings areas (`settingsAreasConfig.js`);
  this belongs in **System → Security** and is admin-only (`system:manage`).
- Webhook URLs encrypted at rest with `encryptionService`.

## Approaches considered

1. **Extend the existing notification stack (chosen).** Alert types are rows
   in the `emailType` catalogue (so the preferences page and enable/disable
   already work for people). Add `discord` and `webhook` channels to the
   outbox, plus a small `alertService` that applies rules, cooldown and
   routing to shared destinations. Reuses retry/backoff, outbox UI, Twilio,
   SMTP/Graph, preferences. Cost: the outbox gains two channels.
2. **Separate alerting module with its own senders and queue.** Cleaner
   isolation but duplicates retry, SMS and email sending, and people would
   need a second preferences page.
3. **Only post to Discord from `auditLogService.record`.** Smallest, but no
   routing, no other channels, no cooldown — not what was asked.

Picked 1 (Jack: "Both, as designed", 2026-12-18).

## Design

### Alert types

A code-side catalogue `mongoose/config/alertTypesConfig.js`, each entry:
`{ key, label, description, severity, source }`. Keys are kebab-case and
prefixed `alert-` so they live in the `emailType` catalogue without clashing
(seeded as core types by the existing seed path, channels
`['email','sms','inApp']`, all defaults off for people — people opt in).

First set:

| key | severity | trigger |
|---|---|---|
| `alert-account-locked` | warning | securityEvent `account_locked` |
| `alert-login-burst` | critical | ≥ N `login_failed` from one IP within M minutes (defaults 10 / 10) |
| `alert-new-ip-sign-in` | info | `login_success` from an IP not seen for that user in the last 90 days (skip the user's first-ever sign-in) |
| `alert-2fa-removed` | warning | `totp_disabled` |
| `alert-admin-granted` | critical | `role_changed` where the new roles include `admin` |
| `alert-sso-denied` | warning | `sso_token_denied` |
| `alert-job-failed` | warning | a scheduler job run throws |
| `alert-test` | info | the test button |

Thresholds N/M and the new-IP lookback are settings with defaults.

### Raising alerts

`services/alertService.js` exposes `raise(typeKey, { title, text, fields,
link, groupKey })` — fire-and-forget, never throws, returns nothing useful to
callers. Sources:

- `auditLogService.record` calls a tiny hook after writing the event
  (`alertRules.onSecurityEvent(doc)`), which maps event types to alerts and
  runs the burst / new-IP checks (count queries on `securityEvent`, indexed
  by type + ip + createdAt; add an index if missing).
- `jobSchedulerService.execute` calls `alertService.raise('alert-job-failed', …)`
  in its catch, skipping the outbox job itself to avoid loops.

### Noise control

`groupKey` (default: type key + the main subject, e.g. IP or job name).
An `alert` record is upserted per group: if an open group exists within the
type's cooldown (default 15 min), increment `count` and `lastAt` and send
nothing; when the cooldown expires, the next occurrence sends with
"×N since HH:MM". Login-burst re-arms only after the window is quiet.

### Destinations

New model `alertDestination` (INTERNAL): `uuid, name, kind
('discord'|'email'|'sms'|'webhook'), target` (encrypted for discord/webhook;
plain for email/phone), `enabled, minSeverity, digest ('off'|'daily'),
lastTestAt, lastTestResult`.

### Routing

New model `alertRoute` (or a field on a single alert-settings document —
builder's call): per alert type, list of destination uuids, plus
"use severity defaults". Severity defaults map severity → destinations.
A destination also filters by its own `minSeverity`.

People: `notifyService.notifyUsers` with `type = alert key` and
`userIds` = users holding `system:manage` (admins). Their own preferences
decide whether they get anything (defaults off).

### Delivery

- `notification.CHANNELS` gains `discord` and `webhook`. `to` holds the
  destination uuid (never the URL); `deliver()` looks up and decrypts the
  target at send time. Discord body: `{ content, embeds: [{ title,
  description, color by severity, fields, timestamp, url }] }`,
  `allowed_mentions: { parse: [] }`. Generic webhook: JSON `{ type,
  severity, title, text, fields, link, count, at }`. 10 s timeout; 429 honours
  `retry_after` via `nextAttemptAt`.
- email/sms destinations go through `enqueue`/`enqueueSms` as system,
  non-unsubscribable (it is a shared inbox, not a person).
- Outbox list shows the destination name, not the uuid.

### Daily digest

Job `alert-digest`, daily 07:00 Europe/London: per destination with digest on,
one message listing counts by type for the previous 24 h (including folded
repeats). Skipped when there were none.

### Pages (System → Security → Alerts, `/settings/system/alerts`)

- **Destinations:** list, add/edit (URL field write-only: shows "saved — enter
  a new one to replace"), enable toggle, Send test.
- **Rules:** table of alert types: severity, on/off (the emailType `enabled`
  flag), destinations (checkboxes) or "severity default", cooldown, and the
  threshold settings for burst / new IP.
- **History:** recent alerts (type, severity, group, count, first/last,
  delivered to), filter by type/severity; links to the security event.

All admin-only, CSRF on every POST, server-side validation (Discord URL must
be `https://discord.com/api/webhooks/…` or `discordapp.com`; webhook must be
https).

## Calls made after the builder check (Claude's, for Jack to check)

1. **Digest is on top of live alerts, not instead.** A destination that
   should stay quiet sets `minSeverity: critical` and turns the digest on:
   it gets critical alerts live and everything else once a day.
2. **Job failures alert once per failing streak.** The first failure of a
   job sends `alert-job-failed`; further failures of that job send nothing
   until it succeeds, which sends a short "recovered after N failures"
   message (new success hook in the scheduler). If still failing after 6 h,
   one reminder per 6 h. Grouped per job; the outbox job itself is excluded.
3. **Folded repeats get a trailing summary.** The cooldown window starts at
   the message that was sent (fixed window, default 15 min). When it closes
   with folded repeats, a sweep (run by the outbox job each minute) sends one
   "×N more since HH:MM" message. Login-burst is the exception: it stays
   open while failures keep arriving and closes after a quiet window, then
   sends its total.
4. **Proxy IPs are guarded.** The burst and new-IP checks skip events whose
   `ip` is private, loopback or `unknown` (meaning the proxy chain hid the
   client), and log a warning once a day, so a bad proxy setting can never
   make every failed login look like one attacker. Whether live rows hold
   real client IPs is checked read-only during the live check after deploy.
5. Shared-inbox email destinations bypass the per-person unsubscribe gate
   (they are not a person); daily 07:00 London digest is done by an hourly
   job that sends when the London hour is 7 and it has not sent today;
   "admin granted" is detected from both `role_changed` meta shapes; the
   generic webhook carries an `X-HCS-Signature` HMAC-SHA256 header when the
   destination has a signing secret.

## Decided by Jack

- Both shared channels and named people. (2026-12-18)
- Design as proposed. (2026-12-18)

## Left to the builder

- Exact model shapes and whether routing is its own model or a settings doc.
- Index additions on `securityEvent`.
- Page layout within existing settings page patterns.
- Test strategy details (unit tests for rules, cooldown, Discord payload,
  routing; mocked fetch).
