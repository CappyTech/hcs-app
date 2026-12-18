# Alert Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn security events and job failures into alerts routed by configuration to shared destinations (Discord, email, SMS, webhook) and to opted-in people.

**Architecture:** Alert types are `emailType` rows (`alert-*`), so people opt in via the existing preferences page. A new `alertService` folds repeats per group and routes to `alertDestination`s by explicit route or by each destination's `minSeverity`. Delivery goes through the existing outbox, which gains `discord` and `webhook` channels.

**Tech Stack:** Node 20 ESM, Express, Mongoose 9, EJS/Tailwind, node:test.

**Spec:** `docs/superpowers/specs/2026-12-18-alert-notifications-design.md`

## Global Constraints

- Raising an alert never throws and never awaits on the request path (fire-and-forget like `auditLogService.record`).
- Webhook URLs and signing secrets encrypted with `encryptionService.encrypt`; never logged, never rendered back (write-only field).
- Discord/webhook payloads carry username, IP, event type only — never email, phone, codes.
- No live Discord/Twilio/SMTP in tests: `fetch`, `smsService`, `emailService` mocked.
- Every new file reachable from `app.js`; new routes → `npm run sitemap`.
- Version 6.221.0 + CHANGELOG; no business data anywhere.
- Admin-only: pages guarded `ensureGroup('system','manage')`.

## Review Focus

1. Brute force of 200 failed logins in 5 min → at most one burst alert + one closing total per destination.
2. Proxy-hidden IP (`172.18.0.5`, `127.0.0.1`, `unknown`) → no burst/new-IP alert.
3. Discord returns 429 with `retry_after` → outbox retries after that delay, not marked failed.
4. Editing a destination with an empty URL field keeps the stored URL.
5. A job failing every run for hours → one alert, one reminder per 6 h, one "recovered".

---

### Task 1: Catalogue, models, settings keys, seed

**Files:**
- Create: `mongoose/config/alertTypesConfig.js`, `mongoose/models/mongoose/INTERNAL/alertDestination.js`, `.../alertRoute.js`, `.../alert.js`
- Modify: `mongoose/services/emailTypesSeedService.js`, `services/configRegistry.js` (group `alerts`), `mongoose/config/settingsAreasConfig.js`, `mongoose/config/listControllerConfig.js` (deny generic pages), `mongoose/services/mongooseDatabaseService.js` (CUSTOM_EXCLUDE `alert`, `alertRoute`, `alertDestination`)
- Test: `tests/alerts.test.js`

**Interfaces — Produces:**
- `ALERT_TYPES`: array of `{ key, label, description, severity: 'info'|'warning'|'critical' }` for keys `alert-account-locked`(warning), `alert-login-burst`(critical), `alert-new-ip-sign-in`(info), `alert-2fa-removed`(warning), `alert-admin-granted`(critical), `alert-sso-denied`(warning), `alert-job-failed`(warning), `alert-test`(info); `SEVERITY_RANK = { info:0, warning:1, critical:2 }`; `alertType(key)`.
- `alertDestination`: `uuid, name, kind enum discord|email|sms|webhook, target (encrypted for discord/webhook), secret (encrypted, optional, webhook), enabled, minSeverity, digest enum off|daily, lastDigestAt, lastTestAt, lastTestResult`.
- `alertRoute`: `uuid, typeKey unique, useDefaults (bool, default true), destinationIds [String]`.
- `alert`: `uuid, typeKey, severity, groupKey, title, text, fields [{name,value}], link, count, firstAt, lastAt, sentAt, windowEndsAt, foldedSince (count not yet reported), open (bool), deliveredTo [String], refType, refId`; index `{ typeKey:1, groupKey:1, open:1 }`, `{ createdAt:-1 }`.
- configRegistry group `alerts` keys: `ALERT_COOLDOWN_MINUTES`(15), `ALERT_BURST_COUNT`(10), `ALERT_BURST_MINUTES`(10), `ALERT_NEW_IP_DAYS`(90), `ALERT_JOB_REMINDER_HOURS`(6); read via `process.env` with these defaults.

- [ ] Test: each ALERT_TYPES key is in the seed DEFAULT_TYPES with `channels ['email','sms','inApp']`, `defaultOn:false`, `smsDefaultOn:false`, `inAppDefaultOn:false`, `isCore:true`; every alert model denies `c,r,u,d` generically; `tests/settingsAreas.test.js` still passes with the `alerts` group homed.
- [ ] Implement, run `node --test tests/alerts.test.js tests/settingsAreas.test.js tests/noUuidModels.test.js`, commit.

### Task 2: Outbox channels discord + webhook

**Files:** Create `services/alertSenders.js`; Modify `mongoose/models/mongoose/INTERNAL/notification.js` (CHANNELS), `services/notificationService.js` (`enqueueAlert`, `deliver`).

**Interfaces — Produces:**
- `alertSenders.discordPayload({ title, text, severity, fields, link, count, at }) → { content:'', embeds:[{ title, description, color, fields:[{name,value,inline:true}], timestamp, url? }], allowed_mentions:{ parse:[] } }`, colours info `0x3B82F6`, warning `0xF59E0B`, critical `0xDC2626`.
- `alertSenders.webhookBody(alert) → { type, severity, title, text, fields, link, count, at }`.
- `alertSenders.post(url, body, { secret }) → Promise<void>`; 10 s timeout (`AbortSignal.timeout`); 2xx ok; 429 throws `RetryAfterError` with `retryAfterMs` from JSON `retry_after` (seconds) or `Retry-After` header; other non-2xx throws with status. With a secret, header `X-HCS-Signature: sha256=<hex hmac of raw body>`.
- `notificationService.enqueueAlert({ channel:'discord'|'webhook', destinationId, subject, payload, typeKey, dedupeKey }) → doc|null`; stores `to = destinationId`, `text = JSON.stringify(payload)`.
- `deliver()` for discord/webhook: load destination by uuid, skip (throw `destination missing or disabled`) if absent, decrypt target/secret, `post`. `processOutbox` on `RetryAfterError` sets `nextAttemptAt = now + retryAfterMs` without consuming the backoff ladder.

- [ ] Tests: payload shape + colour + no mentions; signature header matches HMAC; 429 → retry at `retry_after`; missing destination → retried then failed; mocked `globalThis.fetch`.
- [ ] Implement, run tests, commit.

### Task 3: alertService (raise, fold, route, sweep, digest, test)

**Files:** Create `services/alertService.js`.

**Interfaces — Consumes:** Task 1 models/catalogue, Task 2 `enqueueAlert`, `notificationService.enqueue/enqueueSms`, `notifyService.notifyUsers`.
**Produces:**
- `raise(typeKey, { title, text, fields=[], link=null, groupKey=null, refType, refId, slide=false }) → void` (fire-and-forget; internally `_raise` returns a Promise for tests).
- `_raise`: type disabled (emailType.enabled false) → nothing. Find open `alert` for `(typeKey, groupKey||typeKey)`. If open and `now < windowEndsAt`: `count++`, `foldedSince++`, `lastAt=now`; if `slide` push `windowEndsAt = now + cooldown`; save; return. Else create alert (`count 1, foldedSince 0, open true, windowEndsAt = now+cooldown`), `dispatch(alert)`.
- `resolveDestinations(typeKey, severity) → destination[]`: route with `useDefaults:false` → its enabled destinations; otherwise all enabled destinations whose `SEVERITY_RANK[minSeverity] <= SEVERITY_RANK[severity]`.
- `dispatch(alert, { titleSuffix })`: per destination — discord/webhook → `enqueueAlert`; email → `enqueue` with `senderType 'system'`, `skipGating: true` (add this option to `enqueue`: bypasses unsubscribe and admin-contact gates and footer unsubscribe link); sms → `enqueueSms` with `"[SEVERITY] title — text"`. People: `notifyUsers({ type: typeKey, userIds: <users with system:manage>, subject, text, link, dedupeKey: 'alert:'+alert.uuid })`. Record `deliveredTo` names.
- `sweep(now)`: open alerts with `windowEndsAt <= now`: if `foldedSince > 0` dispatch summary "×N more since HH:MM (Europe/London)"; set `open=false`. Runs as job `alert-sweep` every minute.
- `digest(now)`: when London hour is 7, for destinations with `digest:'daily'` and `lastDigestAt` not today: counts by type over last 24 h (`sum(count)`), skip if zero, send one message, set `lastDigestAt`. Job `alert-digest` hourly.
- `sendTest(destinationUuid) → { ok, error }`: delivers immediately (not via outbox) a `alert-test` message; records `lastTestAt/lastTestResult`.

- [ ] Tests (fake collections): repeats inside window fold, no second dispatch; sweep sends one "×N more" then closes; zero-fold sweep sends nothing; routing by minSeverity vs explicit route; disabled destination skipped; disabled type sends nothing; digest only at hour 7 once per day; raise never throws when mdb is empty.
- [ ] Implement, run, commit.

### Task 4: Rules and hooks

**Files:** Create `services/alertRules.js`; Modify `services/auditLogService.js`, `mongoose/services/jobSchedulerService.js`, `mongoose/services/jobRegistry.js`, `mongoose/models/mongoose/INTERNAL/securityEvent.js` (index `{ type:1, ip:1, createdAt:-1 }`, `{ userId:1, type:1, ip:1 }` if absent).

**Interfaces — Produces:**
- `alertRules.isPublicIp(ip) → boolean` (false for private, loopback, link-local, CGNAT 100.64/10, `unknown`, empty).
- `alertRules.onSecurityEvent(doc) → Promise<void>` (never rejects): `account_locked`, `totp_disabled`, `sso_token_denied` → raise mapped type, groupKey username; `role_changed` → `alert-admin-granted` when new roles include `admin` (check `meta.to`, `meta.roles`, `meta.newRoles`, `meta.role` — read `userRolesController.js` lines ~45–60 for the real shapes); `login_failed` with public IP → count `login_failed` from that IP within `ALERT_BURST_MINUTES`; when `>= ALERT_BURST_COUNT` raise `alert-login-burst` groupKey ip, `slide:true`; `login_success` with public IP and userId → if user has earlier `login_success` and none from this IP within `ALERT_NEW_IP_DAYS` (excluding this event) raise `alert-new-ip-sign-in`.
- `auditLogService.record`: after create resolves, `alertRules.onSecurityEvent(createdDoc)` (import lazily to avoid cycles).
- `jobSchedulerService.setRunListener(fn)`; `execute` calls `fn({ name, ok, error })` in try/catch. `alertRules.onJobRun({ name, ok, error, now })`: in-memory streak map; first failure → raise `alert-job-failed` (groupKey name, fields job/error); further failures → reminder raise only when `ALERT_JOB_REMINDER_HOURS` passed since last; ok after streak → raise `alert-job-failed` titled "recovered after N failures" with groupKey `name:recovered`; ignore `notification-outbox`, `alert-sweep`.
- jobRegistry registers `alert-sweep` (1 min) and `alert-digest` (1 h) and calls `scheduler.setRunListener(alertRules.onJobRun)`.

- [ ] Tests: burst fires at the 10th failure not 9th; private IPs ignored; new-IP skips first-ever sign-in; admin-granted from both meta shapes; job streak: fail,fail,fail → 1 alert; ok → recovered; reminder after 6 h.
- [ ] Implement, run, commit.

### Task 5: Settings → Alerts pages

**Files:** Create `mongoose/controllers/alertsController.js`, `mongoose/routes/alertRoutes.js`, views `mongoose/views/tailwindcss/admin/alerts/{index,destinationForm,history}.ejs`; Modify `app.js` (mount), `settingsAreasConfig.js` (Security: `alerts` page `from:'/admin/alerts'`, `href:'/settings/system/alerts'`, extra for history; `alert-settings` → `cfg('alerts')`), `docs/SITEMAP.md`, `docs/sitemap.json`.

**Routes (all `ensureGroup('system','manage')`, CSRF on POST):** `GET /admin/alerts` (destinations + rules), `GET /admin/alerts/destinations/new`, `GET /admin/alerts/destinations/:uuid/edit`, `POST /admin/alerts/destinations` (create), `POST /admin/alerts/destinations/:uuid` (update; blank target/secret keep stored), `POST /admin/alerts/destinations/:uuid/delete`, `POST /admin/alerts/destinations/:uuid/test`, `POST /admin/alerts/rules` (per type: enabled, useDefaults, destinationIds), `GET /admin/alerts/history` (last 200, filter `type`, `severity`).

**Validation:** discord target `^https://(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)/api/webhooks/\d+/[\w-]+$`; webhook `https://` only; email via validator `isEmail`; sms E.164 `^\+[1-9]\d{7,14}$`. Read `docs/UI-GUIDELINES.md` first; no inline scripts.

- [ ] Tests: controller validation rejects http/odd Discord URLs; update with blank target keeps encrypted value; rules post writes alertRoute; views render with ejs (no secret in HTML).
- [ ] `npm run sitemap`, run full `npm test`, commit.

### Task 6: Release

- [ ] `package.json` → 6.221.0; CHANGELOG `## [6.221.0] - 2026-12-18` Added section; `npm test` green; commit; push branch; open PR.
