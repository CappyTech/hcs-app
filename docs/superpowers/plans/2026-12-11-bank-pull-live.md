# Pull live on the bank page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Pull live from KashFlow" button on the bank pages that fetches the last 60 days of bank lines now, through a new key-guarded pull in hcs-sync.

**Architecture:** hcs-sync gains `POST /api/bank/pull`, which lists recent bank transactions per account from KashFlow and upserts them through the same function the scheduled run uses, never sweeping. hcs-app gains two POST routes that call it through `hcsSyncService`, flash the outcome and note when the button was last used.

**Tech Stack:** hcs-sync: Node, ESM, Express, Mongoose, Vitest. hcs-app: Node 24, ESM, Express, EJS, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-11-bank-pull-live-design.md` (hcs-app repo). Read it before starting.

## Global Constraints

- Two repos, two PRs, **hcs-sync first** (Tasks 1–3), then hcs-app (Tasks 4–6). hcs-app's PR is opened only after hcs-sync's is merged and deployed.
- hcs-sync work happens in a new worktree `hcs-sync-bankpull` on branch `feat/bank-pull-live` from `origin/main` (the local `hcs-sync` checkout is stale; do not build on it). hcs-app work on branch `feat/bank-pull-live` from `origin/master` in the `hcs-app-payrollchecks` worktree.
- KashFlow stays read-only: GET requests only. No new method is added to the KashFlow client.
- The pull never soft-deletes and never touches `missingSince`. `sweepMissingBankTransactions` is not called from it.
- Bank lines are keyed on `{ AccountId, Id }` with `AccountId` stamped from the feed that returned the row, exactly as the scheduled run does.
- Versions: hcs-sync `0.23.0`, hcs-app the next MINOR after whatever master holds when Task 6 runs (6.207.0 if PR 425 has merged as 6.206.1). CHANGELOG entry in each, dated the day of the commit.
- No real names, amounts or counts in code, tests, commits, CHANGELOG or PR.
- hcs-sync: no force-push; if main moves, merge main in; squash-merge with the subject set to the real version. No tags. hcs-app: rebase-merge only, no tags, check the branch before every commit, no Co-Authored-By trailer in either repo.
- hcs-app views only in `mongoose/views/tailwindcss/`, no inline script, style or event handlers, CSRF hidden field in every POST form.

## Review Focus

1. KashFlow ignores or rejects `startdate`: the pull must not silently fetch the whole account as "recent", nor fail every time. (Task 1 confirms the format; Task 2 test on rows older than the cut-off.)
2. A pull overlapping a scheduled run or another pull: refused with 409, nothing written. (Task 3 tests.)
3. A row in the response whose own `AccountId` names a different account (internal transfer): stored under the feed's account. (Task 2 test.)
4. hcs-sync not deployed yet, unreachable, or answering 401/404/409/500: the button flashes a plain reason and the page still loads. (Task 4 tests.)
5. `accountId` in the URL that is not a number: refused without calling hcs-sync. (Task 5 test.)

---

## File Structure

**hcs-sync**

| File | Responsibility |
|---|---|
| Create `src/sync/bankLines.js` | `stampBankLines`, `upsertBankLines` (shared by run and pull), `pullRecentBankLines`. |
| Modify `src/sync/run.js` (`syncBankTransactions`) | Use `upsertBankLines` in place of the inline stamp + `upsertSimpleList`. |
| Create `src/server/routes/bankPull.js` | `POST /api/bank/pull`. |
| Modify `src/server/middleware/auth.js`, `csrf.js` | Exempt `/api/bank/pull` where `/api/pull` is exempt. |
| Modify the router index that mounts `routes/debug.js` | Mount the new router the same way. |
| Create `tests/bankPull.test.js`; modify `tests/server.test.js` | Unit and route tests. |

**hcs-app**

| File | Responsibility |
|---|---|
| Modify `mongoose/services/hcsSyncService.js` | `pullBankLines`. |
| Modify `mongoose/controllers/bankController.js`, `mongoose/routes/bankRoutes.js` | `postPullLive`, two routes, last-pulled note. |
| Modify `mongoose/views/tailwindcss/bank/index.ejs`, `account.ejs`; create `bank/partials/_pullLive.ejs` | The button and note. |
| Create `tests/hcsSyncBankPull.test.js`; modify `tests/bankViews.test.js`, `tests/bankRoutesGuards.test.js` | Tests. |

---

## Part 1: hcs-sync

### Task 1: Confirm the date filter, then share the upsert

**Files:**
- Create: `src/sync/bankLines.js`
- Modify: `src/sync/run.js:375-407`
- Test: `tests/bankPull.test.js`

**Interfaces:**
- Produces:
  - `stampBankLines(rows, accountId): object[]` — sets `AccountId = accountId` on every plain-object row (mutates and returns `rows`), skipping non-objects.
  - `upsertBankLines({ rows, accountId, runId = null, audit = null }): Promise<Upserter>` — stamps, then upserts each row with `createBulkUpserter(BankTransaction, { captureUpserts: true, audit })`, filter `{ AccountId: accountId, Id: row.Id }`, update `buildUpsertUpdate({ keyField: 'Id', keyValue: row.Id, payload: row, runId, model: BankTransaction })`; rows with no `Id` are skipped; flushes; returns the upserter (so the caller can read `getStats()`).

- [ ] **Step 1 (read-only, done by the plan's controller):** find the `startdate` format. Check KashFlow's API reference entry in hcs-app `mongoose/config/apiDocsConfig.js` and how other date query parameters are sent by `src/kashflow/client.js`; then make one GET through hcs-sync's `/debug` page or a local script with the dev credentials **only if they exist locally** — otherwise leave the format as `yyyy-MM-dd` and rely on the Task 2 guard. Record what was found in the ledger. No figures written anywhere. If it is established that KashFlow does not filter by `startdate` at all, Task 2 uses the spec's fallback instead: `listAll` is replaced by paging `kf.bankTransactions.list(accountId, { perpage: 200, page, sortcolumn: 1, order: 'desc' })` until a page holds no row dated on or after `from` (at most 10 pages), and the "ignored the date filter" guard is dropped.
- [ ] **Step 2: Write the failing tests** (mocks as in `tests/pull.test.js`: `dotenv`, logger, `db/mongoose.js`, `db/mongo.js`; spy on `BankTransaction.collection.bulkWrite` or whatever `createBulkUpserter` writes through, read from `src/sync/upsert.js`):
  - `stampBankLines([{ Id: 1, AccountId: 9 }, null, 'x'], 5)` leaves row 0 with `AccountId` 5 and does not throw.
  - `upsertBankLines` with rows `[{ Id: 1, AccountId: 9 }, { Id: 2 }, { Comment: 'no id' }]` and `accountId: 5` writes exactly two upserts, filters `{ AccountId: 5, Id: 1 }` and `{ AccountId: 5, Id: 2 }`, each `upsert: true`, each `$set` carrying `AccountId: 5` (Review Focus 3).
  - the update for row 1 deep-equals `buildUpsertUpdate({ keyField: 'Id', keyValue: 1, payload: { Id: 1, AccountId: 5 }, runId: null, model: BankTransaction })`.
- [ ] **Step 3: Run** `npx vitest run tests/bankPull.test.js` — expect FAIL (module missing).
- [ ] **Step 4: Implement** both functions. Move the long comment about why `AccountId` is stamped from `run.js` to `stampBankLines`.
- [ ] **Step 5: Use it in `syncBankTransactions`:** replace the stamping loop and the `upsertSimpleList` call with `const up = await upsertBankLines({ rows: txs, accountId, runId: ctx.runId, audit: ctx.auditOpts(<collection name from describeEntity(BankTransaction)>) })` followed by `recordUpserterResult(ctx, <summaryKey from describeEntity(BankTransaction)>, up)`. The sweep below it is unchanged.
- [ ] **Step 6: Run** `npm test` — expect all passing, in particular `tests/runPipeline.test.js` and `tests/syncHelpers.test.js` unchanged.
- [ ] **Step 7: Commit** `refactor(bank): one upsert for bank lines, shared by the run and pulls`

### Task 2: `pullRecentBankLines`

**Files:**
- Modify: `src/sync/bankLines.js`
- Test: `tests/bankPull.test.js`

**Interfaces:**
- Consumes: `upsertBankLines` (Task 1); `createClient` from `src/kashflow/client.js` (`kf.bankAccounts.list()`, `kf.bankTransactions.listAll(accountId, params)`); `connectMongoose`, `isMongooseEnabled`.
- Produces:
  - `DEFAULT_PULL_DAYS = 60`, `MAX_PULL_DAYS = 120`.
  - `pullRecentBankLines({ accountId = null, days = DEFAULT_PULL_DAYS, now = new Date() } = {}): Promise<{ ok: boolean, from: string, pulledAt: string, accounts: Array<{ accountId: number, fetched: number, created: number, updated: number, error?: string }> }>`
    - `days`: not a finite number or below 1 → 60; above 120 → 120.
    - `from`: the London day `days` before `now`, `yyyy-MM-dd` (or the format Task 1 found).
    - `accountId` given → that one account, without listing accounts. Otherwise every account from `kf.bankAccounts.list()` (id picked as `run.js` `pickId` does).
    - Per account: `listAll(accountId, { perpage: 200, startdate: from })`. **Guard (Review Focus 1):** rows whose `Date` is before `from` are dropped before upserting, and if more than half the returned rows were dropped the account is reported with `error: 'KashFlow ignored the date filter'` and nothing is written for it.
    - `fetched` is the number of rows kept; `created` and `updated` come from the upserter's `getStats()` (upserted and modified counts).
    - A throwing account gets `{ accountId, fetched: 0, created: 0, updated: 0, error: err.message }` and the rest carry on.
    - `ok` is true when at least one account has no `error`.
    - Throws `Error('MongoDB is not configured')` when Mongoose is off.
    - Never imports or calls `sweepMissingBankTransactions`.

- [ ] **Step 1: Write the failing tests** (`now = new Date('2026-12-11T12:00:00Z')`, made-up rows):
  - one account given: `listAll` called once with `(5, { perpage: 200, startdate: '2026-10-12' })`; `bankAccounts.list` not called; result `from: '2026-10-12'`, `accounts[0]` `{ accountId: 5, fetched: 2, created: 1, updated: 1 }` for a stubbed write of one upserted and one modified.
  - no account: accounts 5 and 6 listed and both pulled.
  - `days: 500` → `startdate` 120 days back; `days: 'x'` and `days: 0` → 60 days back.
  - account 5's `listAll` rejects, account 6 succeeds → `ok: true`, account 5 has `error`, account 6 was written.
  - every account fails → `ok: false`.
  - rows dated before `from` are not written; when 3 of 4 rows are older, the account reports `'KashFlow ignored the date filter'` and nothing is written.
  - the source of `src/sync/bankLines.js` does not contain `sweepMissing` (read the file in the test).
  - Mongoose off → rejects with `MongoDB is not configured`.
- [ ] **Step 2: Run** `npx vitest run tests/bankPull.test.js` — expect the new tests to FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat(bank): pull recent bank lines from KashFlow on demand`

### Task 3: `POST /api/bank/pull`

**Files:**
- Create: `src/server/routes/bankPull.js`
- Modify: `src/server/middleware/auth.js:142`, `src/server/middleware/csrf.js:38`, the file that mounts `routes/debug.js`
- Modify: `package.json`, `package-lock.json`, `CHANGELOG.md`
- Test: `tests/server.test.js` (next to the `POST /api/pull` block at line 712)

**Interfaces:**
- Consumes: `pullRecentBankLines` (Task 2); `requireSyncApiKey`; `isRunning`, `pushLog` from `src/server/syncController.js`.
- Produces: `POST /api/bank/pull`, JSON body `{ accountId?, days? }`.
  - 401/503 from `requireSyncApiKey` as for `/api/pull`.
  - `accountId` present but not a positive integer → 400 `{ ok: false, message: 'accountId must be a number' }`.
  - a sync run in progress → 409 `{ ok: false, busy: true, message: 'A sync run is in progress' }`; another bank pull in progress (module-level flag, cleared in `finally`) → 409 `{ ok: false, busy: true, message: 'A bank pull is already in progress' }`.
  - success → 200 with the `pullRecentBankLines` result; a throw → 500 `{ ok: false, message }`.
  - rate limit: 6 a minute, JSON message, its own limiter.
  - `pushLog` at start, completion (with per-account counts, no row data) and failure, `meta.via: 'api'`.

- [ ] **Step 1: Write the failing tests** in `tests/server.test.js`, mocking `../src/sync/bankLines.js` the way the file mocks `pull.js`:
  - no key → 401, `pullRecentBankLines` not called; with the key and no SSO cookie or CSRF token → 200 (the two exemptions work)
  - body `{ accountId: 5 }` → called with `{ accountId: 5, days: undefined }`; `{ accountId: 'abc' }` → 400
  - while `isRunning` is true → 409 with `busy: true`, not called
  - a second request while the first is unresolved → 409; after the first resolves → 200 again
  - the pull throwing → 500 with the message, and the in-progress flag is cleared (next call 200)
- [ ] **Step 2: Run** `npx vitest run tests/server.test.js` — expect the new tests to FAIL.
- [ ] **Step 3: Implement** the router, mount it, and add `/api/bank/pull` to the two exemption checks.
- [ ] **Step 4:** version `0.23.0`; CHANGELOG `### Added`: the endpoint, that it fetches the last 60 days (up to 120), never hides lines, is refused during a run, and is for hcs-app's "Pull live" button.
- [ ] **Step 5: Run** `npm test` — expect all passing.
- [ ] **Step 6: Commit** `feat(bank): POST /api/bank/pull for hcs-app's pull live (0.23.0)`
- [ ] **Step 7:** Stop. Pushing, the PR, the merge and the deploy wait for Jack's word.

---

## Part 2: hcs-app (after hcs-sync 0.23.0 is live)

### Task 4: `hcsSyncService.pullBankLines`

**Files:**
- Modify: `mongoose/services/hcsSyncService.js`
- Test: `tests/hcsSyncBankPull.test.js`

**Interfaces:**
- Produces: `pullBankLines({ accountId = null } = {}, { http = axios } = {}): Promise<{ ok: true, from, pulledAt, accounts, fetched, created, updated, failed } | { ok: false, reason: 'not-configured' | 'busy' | 'unavailable' | 'failed', message: string }>`
  - Never throws.
  - Missing `HCS_SYNC_API_KEY` or `HCS_SYNC_BASE_URL` → `not-configured`, message `hcs-sync is not set up, so bank lines cannot be pulled.`
  - POST `${base}/api/bank/pull` with `{ accountId }` (omitted when null), header `X-Sync-Api-Key`, timeout 60000.
  - 409 → `busy`, `hcs-sync is busy with a sync. Try again in a minute.`
  - 404 → `unavailable`, `This hcs-sync does not have pull live yet. It needs updating.`
  - no response (network, timeout) → `unavailable`, `hcs-sync could not be reached.`
  - any other error status, or a 200 whose body has `ok: false` → `failed`, with hcs-sync's `message` when it sent one, else `The pull failed.`
  - success: `fetched`, `created`, `updated` are sums over accounts without an `error`; `failed` is the number of accounts with one.
  - Add to the default export.

- [ ] **Step 1: Write the failing tests** with a fake `http.post` and `process.env` set and restored per test: one test per bullet above (Review Focus 4), plus: the request URL, header and timeout; `accountId: 5` is in the body and `null` leaves it out; sums over two good accounts and one failed one.
- [ ] **Step 2: Run** `node --test tests/hcsSyncBankPull.test.js` — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat(bank): ask hcs-sync for recent bank lines`

### Task 5: Routes, controller and the button

**Files:**
- Modify: `mongoose/routes/bankRoutes.js`, `mongoose/controllers/bankController.js`
- Create: `mongoose/views/tailwindcss/bank/partials/_pullLive.ejs`
- Modify: `mongoose/views/tailwindcss/bank/index.ejs`, `account.ejs`
- Test: `tests/bankViews.test.js`, `tests/bankRoutesGuards.test.js`, `tests/hcsSyncBankPull.test.js`

**Interfaces:**
- Consumes: `hcsSync.pullBankLines` (Task 4); `jobStateService.get(name)` / `.record(name, { outcome, result, error })`; `backTo(req, fallback)` and `auditLog` already in `bankController.js`.
- Produces:
  - Routes: `router.post('/bank/pull', ...bankGuard, pullLimiter, ctrl.postPullLive)` and `router.post('/bank/accounts/:accountId/pull', ...bankGuard, pullLimiter, ctrl.postPullLive)`. `pullLimiter`: 5 in 5 minutes, keyed by client IP, like `generateLimiter` but its own counter.
  - `postPullLive(req, res, next)`: `:accountId` present and not a positive integer → flash error `That account id is not valid.` and redirect to `/bank`, hcs-sync not called (Review Focus 5). Otherwise call `pullBankLines`, then:
    - success → `jobStateService.record('bank-pull-live', { outcome: 'ok', result: { at, by: <user's name or username>, accountId, fetched, created } })`, an audit entry if `postGenerate` writes one, flash success built by `pullLiveMessage(result)`, redirect `backTo(req, '/bank')`.
    - failure → flash error with the result's `message`, same redirect, nothing recorded.
  - `pullLiveMessage(result): string` (exported, pure): `Pulled 12 bank lines from KashFlow (2 new).`; singular `1 bank line`; `No bank lines dated in the last 60 days were found in KashFlow.` when `fetched` is 0; appends ` 1 account could not be read.` / ` 2 accounts could not be read.` when `failed` > 0.
  - `getOverview` and `getAccount` pass `pullLive: { last: <the recorded result or null> }`, read with `jobStateService.get('bank-pull-live')` and tolerant of it failing (`null`).
  - `_pullLive.ejs` locals: `action` (the POST path), `pullLive`. Renders a POST form with the CSRF and return-to partials, a secondary button `Pull live from KashFlow` (`bi-cloud-download`), one grey line `Fetches bank lines dated in the last 60 days. Lines deleted in KashFlow clear on the next scheduled sync.`, and when `pullLive.last` a line `Last pulled live <date and time> by <name>`.
  - `index.ejs` includes it in its own card between the payroll lines panel and Suggestions with `action: '/bank/pull'`; `account.ejs` includes it near the top actions with `action: '/bank/accounts/<id>/pull'`.

- [ ] **Step 1: Write the failing tests**
  - `tests/hcsSyncBankPull.test.js`: `pullLiveMessage` for 12/2, 1/0, 0/0, and with `failed` 1 and 2.
  - `tests/bankRoutesGuards.test.js`: `/bank/pull` and `/bank/accounts/:accountId/pull` are in the expected surface, are POST, and use `bankGuard`.
  - `tests/bankViews.test.js`: `index` and `account` full cases gain `pullLive: { last: { at: new Date(), by: 'Test Admin', fetched: 3, created: 1 } }`, minimal cases leave `pullLive` out. Assert: full `index` contains `action="/bank/pull"`, `Pull live from KashFlow`, `Last pulled live` and `Test Admin`; full `account` contains `action="/bank/accounts/611594/pull"`; minimal renders the button without `Last pulled live`. The existing CSRF-in-every-POST-form and no-inline-script tests must still pass.
- [ ] **Step 2: Run** `node --test tests/hcsSyncBankPull.test.js tests/bankRoutesGuards.test.js tests/bankViews.test.js` — expect the new tests to FAIL.
- [ ] **Step 3: Implement.** Read `docs/UI-GUIDELINES.md` first.
- [ ] **Step 4: Run** the same command — expect PASS.
- [ ] **Step 5: Commit** `feat(bank): Pull live from KashFlow button on the bank pages`

### Task 6: Sitemap, version, full run

**Files:**
- Modify: `docs/SITEMAP.md`, `docs/sitemap.json`, `package.json`, `package-lock.json`, `CHANGELOG.md`

- [ ] **Step 1:** `npm run sitemap`; the two new POST routes appear with `admin, accountant`.
- [ ] **Step 2:** Bump to the next MINOR; CHANGELOG `### Added`: the button and where it is, what it fetches, that it never hides lines, the messages it gives when hcs-sync is busy or not updated, the last-pulled note, and that it needs hcs-sync 0.23.0.
- [ ] **Step 3:** `npm test` — expect all passing.
- [ ] **Step 4:** Commit `chore: <version> pull live on the bank pages` including the spec and this plan.
- [ ] **Step 5:** Stop. Push and PR wait for Jack's word. After deploy, the live check is: press the button on `/bank` once, read the flash and the last-pulled note. This is the first press against live KashFlow; tell Jack before pressing.
