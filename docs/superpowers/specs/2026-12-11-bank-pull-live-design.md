# Pull live on the bank page (payroll checks, piece 2)

Date: 2026-12-11
Status: approved by Jack 2026-12-11
Parent: `2026-12-11-payroll-checks-design.md` (piece 2 outline)

## Intent

Bank lines reach hcs-app only on hcs-sync's scheduled run, so a line entered in
KashFlow can be up to an hour away. Someone who has just entered the wages
wants to see the "Payroll lines" warning clear now. A button on the bank page
fetches the recent bank lines from KashFlow straight away.

## Goals

- Press the button, wait a few seconds, and the page reloads with any line
  entered in KashFlow in the last 60 days on it.
- The payroll lines panel, the worklist and every other reader see the pulled
  lines with no further step, because they land in the same place the scheduled
  run writes to.

## Non-goals

- Writing to KashFlow. The pull is GET only, like the scheduled run.
- Hiding lines deleted in KashFlow. That stays with the scheduled run and its
  wait-before-hiding rule.
- Refreshing anything but bank lines (no invoices, purchases, reconciliations).

## Anti-goals

- A pull that hides or deletes a real line. A partial fetch must never be read
  as "the rest are gone".
- Two writers fighting: a pull while the scheduled run is in its bank stage.
- A button that can be held down to hammer KashFlow.

## Approaches

**A. Recent lines only (chosen by Jack, 2026-12-11).** Ask KashFlow for lines
dated in the last 60 days, per account, and upsert them as the scheduled run
does. A few pages per account, so the request can wait for it. Never sweeps.

**B. Whole account.** Same as the scheduled run for one account, including the
sweep. About 40 requests for the main account, so it needs a background job
and a "still pulling" state. More to build and not real time.

**C. Trigger a full sync run.** Re-fetches everything to get one bank line.
Rejected.

## Design

Two pull requests, hcs-sync first. hcs-app's button fails politely until
hcs-sync is deployed.

### hcs-sync (MINOR, 0.23.0)

- `POST /api/bank/pull`, guarded by `requireSyncApiKey` (the same
  `X-Sync-Api-Key` as `/api/pull`), exempt from the SSO cookie and CSRF in the
  same two places `/api/pull` is, with its own rate limit (6 a minute).
- Body: `{ accountId?: number, days?: number }`. No `accountId` means every
  account. `days` defaults to 60 and is capped at 120.
- For each account: `kf.bankTransactions.listAll(accountId, { perpage: 200,
  startdate })`, stamp each row's `AccountId` with the feed's account exactly
  as `syncBankTransactions` does, and upsert through the same
  `buildUpsertUpdate` path keyed on `{ AccountId, Id }`. **No sweep**, and no
  `missingSince` changes: a date-limited fetch says nothing about older lines.
- The stamp-and-upsert step is taken out of `syncBankTransactions` into one
  shared function, so the run and the pull cannot drift apart.
- Refused with 409 and a plain message while a sync run is in progress
  (`isRunning`). A pull in progress refuses a second pull the same way.
- One account failing does not stop the others; it is reported.
- Answer: `{ ok, from, pulledAt, accounts: [{ accountId, fetched, created,
  updated, error? }] }`. Logged to the dashboard log like other pulls.
- **To confirm first, read-only:** the exact form KashFlow wants for
  `startdate` (the API reference lists the parameter but hcs-sync has never
  sent it). If the filter turns out not to work, fall back to newest-first
  (`sortcolumn=1&order=desc`) and stop paging at the first page wholly older
  than the cut-off.
- Tests (Vitest): key required; upserts with the feed's account id; never
  calls the sweep; refused during a run; one failing account reported and the
  rest pulled; `days` capped.

### hcs-app (MINOR)

- `hcsSyncService.pullBankLines({ accountId })` calling the endpoint, timeout
  60 seconds.
- `POST /bank/pull` (all accounts) and `POST /bank/accounts/:accountId/pull`,
  behind `bankGuard`, CSRF, and a limiter of 5 in 5 minutes like "Generate
  suggestions". Then redirect back to the page with a flash: "Pulled 12 bank
  lines from KashFlow (2 new)", or the reason it could not ("hcs-sync is busy
  with a scheduled sync, try again in a minute", "hcs-sync is not set up").
- A "Pull live from KashFlow" button on `/bank` (next to the payroll lines
  panel and the suggestions card) and on each account page. Plain form post,
  no script.
- Under the button: "Last pulled live <time> by <name>", kept in the existing
  job state store (`jobStateService`, name `bank-pull-live`). This is the one
  thing stored, and only as a note of when the button was last used (my call:
  hcs-app has no record of when the scheduled run last fetched bank lines, so
  it does not claim to show that).
- Route list changes: regenerate the sitemap and add the two paths wherever
  `/bank/generate` is listed for route access.
- Tests (`node --test`): the service call and its error messages; the routes'
  guards; the views render with and without a last-pulled note.

## Left to the builder

- Wording and placement of the button per `docs/UI-GUIDELINES.md`.
- Whether the audit log records a pull (it should if "Generate suggestions"
  does).
