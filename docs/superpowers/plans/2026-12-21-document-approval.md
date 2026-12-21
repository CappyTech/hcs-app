# Document Approval (6.227.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Purchase invoices, subcontractor invoices and supplier statements must be approved on a new preview page before data entry or review, with branded approval emails that link to hcs-app.

**Architecture:** A new `approval` sub-document on `OcrDocument` is set at classification (`buildClassifyUpdate`), changed only through `approvalService` (compare-and-set, history), and read by the queues and by guards on every entry action. `documentNotifyService` gains approval kinds, hcs-app links and a branded HTML body. A new preview page (`/paperless/ocr/:id/approve`) reuses the entry screen's PDF viewer.

**Tech Stack:** Node 24, Express, Mongoose 9, EJS + Tailwind, `node --test` (`npm test`), `sift` for queue filter tests.

**Spec:** `docs/superpowers/specs/2026-12-21-document-approval-design.md` (sections 1–3; section 4, the wording editor, is the next release and a separate plan).

## Global Constraints

- Release: hcs-app **6.227.0** (MINOR), `package.json` + `CHANGELOG.md` entry in the final task.
- Approvable types: Purchase Invoice, Subcontractor Invoice, Supplier Statement only. Bank statements, remittances, untyped: `approval` null.
- `approval.status` ∈ `'pending' | 'approved' | 'rejected' | null`; `reason` required for rejected; every decision appended to `processingHistory` with `field: 'approval'`.
- Who may decide: Documents `approve` (`rbac.hasGroup(user, 'documents', 'approve')`) or admin, or a user whose email equals (case-insensitive, comma lists split) `NOTIFY_INVOICE_EMAIL` (invoices) / `NOTIFY_STATEMENT_EMAIL` (statements).
- No notice links to the Paperless UI. `doc_url` = `<BASE_URL>/paperless/ocr/<id>`, `approve_url` = `<BASE_URL>/paperless/ocr/<id>/approve`, `docs_url` = `<BASE_URL>/paperless/queues`; `BASE_URL` unset → relative paths.
- Emails stay on `emailService.sendMail` with the PDF attached and a plain-text part; HTML is `emailLayout.renderDocument` around `notificationService.wrapTemplate` with `resolveBranding` blocks and the automated-message line; no unsubscribe footer.
- Never call live Paperless, KashFlow, email or Discord in tests: `PAPERLESS_URL=mock`, `NOTIFY_MODE=shadow` unless a test injects `deps`.
- UI: follow `docs/UI-GUIDELINES.md` (hcs-card, hcs-btn classes, no inline script). After adding routes run `npm run sitemap` and commit `docs/SITEMAP.md` + `docs/sitemap.json`.
- Every new file must be reachable from `app.js`.
- Don't add a Co-Authored-By trailer to commits.

## Review Focus

- **A document that arrives untyped and is typed later in hcs-app** → becomes `pending` and the approval request goes out at that moment (Task 2 test `typing an untyped upload as an invoice makes it pending and requests approval`).
- **Two approvers pressing at once, or a double-click** → exactly one decision, one history entry, one Discord post; the second gets "Already decided" (Task 1 test `approve is compare-and-set`).
- **Recipient email not configured** → request recorded as skipped, document still `pending`, and a Documents-approve user can still approve it (Task 5 test `approval request with no recipient is skipped, not failed`).
- **A rejected document deleted in Paperless** → leaves Needs Approval (Task 4 test `a deleted rejected document is in no queue`).
- **Supplier names or reasons containing `<`, `&` or quotes** → escaped in the branded HTML, plain in the text part (Task 6 test `branded body escapes fill-ins`).

---

### Task 1: Approval data and rules

**Files:**
- Modify: `mongoose/models/mongoose/PAPERLESS/OcrDocument.js` (add `approval`; add `'approval'` to the history `field` enum at line ~48)
- Create: `mongoose/services/paperless/approvalService.js`
- Test: `tests/documentApproval.test.js`

**Interfaces:**
- Produces:
  - Schema: `approval: { status: String enum ['pending','approved','rejected',null] default null, by: ActorSchema-like {userId, name}, at: Date, reason: String default null }`, plus index `{ 'approval.status': 1 }`.
  - `isApprovable(doc) -> boolean` (PI, SI or supplier statement).
  - `approvalKindFor(doc) -> 'invoice' | 'statement' | null`.
  - `recipientEmailsFor(doc) -> string[]` (lower-cased, split on commas, from the env keys above).
  - `canDecide(user, doc) -> boolean`.
  - `approvalBlock(doc) -> string | null` — `null` when `!isApprovable(doc)` or `approval?.status === 'approved'`, else `'Approve it first: this document is waiting for approval.'` (or `'…was rejected…'` when rejected).
  - `async decide(OcrDocument, paperlessId, action, actor, { reason = null, now = new Date() }) -> { ok, reason?, message?, from?, to? }` with `action` ∈ `'approve' | 'reject' | 'unapprove'`.
  - `export const APPROVAL_TRANSITIONS = { approve: { from: ['pending','rejected'], to: 'approved' }, reject: { from: ['pending','rejected'], to: 'rejected', needsReason: true }, unapprove: { from: ['approved'], to: 'pending', needsApprove: true } }`.
- Consumes: `actorFromUser`, `isInvoiceDocument` (`documentStateService.js`), `isDocumentType` (`paperlessTypesConfig.js`), `rbac` (`rolePermissionsConfig.js`).

- [ ] **Step 1: Write the failing tests** in `tests/documentApproval.test.js` (use an in-memory fake model like the other `tests/document*.test.js` files, or `sift` for filters):
  - `isApprovable`: true for PI `{id:1}`, SI `{id:3}`, statement `{id:2}`; false for bank `{id:4}` and null type.
  - `canDecide`: true for a user with Documents approve; true for `{ email: 'JOHN@example.test' }` on an invoice when `NOTIFY_INVOICE_EMAIL='a@x.test, john@example.test'`; false for that user on a statement; false for a plain Documents-view user.
  - `decide approve`: pending → approved, sets `by`, `at`, pushes history `{ field: 'approval', from: 'pending', to: 'approved', action: 'approve' }`.
  - `decide reject without reason` → `{ ok: false, reason: 'reason-required' }`; with reason → rejected, `approval.reason` stored.
  - `decide reject` on rejected → stays rejected with the new reason.
  - `approve is compare-and-set`: two `decide(…'approve')` calls in parallel on one pending doc → exactly one `ok: true`, the other `{ ok: false, reason: 'already-decided' }`; one history entry.
  - `unapprove`: refused (`reason: 'forbidden'`) for a non-approve actor; refused (`reason: 'already-entered'`) when the invoice's `processingState` is not `awaiting_entry` or the statement is reviewed; else approved → pending.
  - `decide` on a bank statement → `{ ok: false, reason: 'not-applicable' }`.
  - `approvalBlock` returns null for approved and for non-approvable, a message for pending and rejected.
- [ ] **Step 2:** Run `node --test tests/documentApproval.test.js` — expect FAIL (module not found).
- [ ] **Step 3:** Add the schema field and implement `approvalService.js`. `decide` = one `findOneAndUpdate({ paperlessId, 'approval.status': { $in: rule.from } }, { $set, $push: { processingHistory } }, { returnDocument: 'after' })`; a null result → re-read and return `already-decided` (or `not-applicable` / `not-found`). Permission and the `unapprove` entry check happen before the write.
- [ ] **Step 4:** Run `node --test tests/documentApproval.test.js` — expect PASS.
- [ ] **Step 5:** Commit `feat(documents): approval field and rules`.

### Task 2: Classification sets approval; type changes; tag-following guard

**Files:**
- Modify: `mongoose/services/paperless/documentIngestService.js` (`buildClassifyUpdate` ~L117, `followPaperlessTags` ~L230, `syncDocument` ~L310)
- Modify: `mongoose/services/paperless/documentTypeService.js` (`changeDocumentType` ~L70–112)
- Test: `tests/documentIngest.test.js`, `tests/documentType.test.js`

**Interfaces:**
- Consumes: `isApprovable` (Task 1).
- Produces: `buildClassifyUpdate(...).result.approval` ∈ `'pending' | 'approved' | null`. After a classification whose result is `pending`, `syncDocument` and `changeDocumentType` call `notify('approval_request_invoice' | 'approval_request_statement', id, { source: 'app' })` through their injectable `notify` (`notifySafely` by default). Those kinds are added to `KINDS` in Task 5; until then the call is only exercised through the injected spy in tests, and `notifySafely` logs rather than throws in production.

- [ ] **Step 1: Write the failing tests:**
  - `a fresh invoice classifies as pending` (PI, no tags) → `$set['approval.status'] === 'pending'`.
  - `a fresh statement classifies as pending`.
  - `an invoice arriving tagged data entry done is approved by the system` → `approval.status 'approved'`, `approval.reason === 'Already past approval when it arrived'`, `by.name === 'system'`; same for `added`+link (`sent`), credit note (`manual_kashflow`) and a statement tagged `notified/admin-statement`.
  - `an excluded invoice gets no approval` (tag `original/multiple invoice one pdf`) → `approval` unset/null.
  - `a bank statement gets no approval`.
  - `followPaperlessTags never moves an unapproved document`: pending PI tagged `data entry done`, `PAPERLESS_FOLLOW_TAGS` unset → returns `[]`, state still `awaiting_entry`.
  - `typing an untyped upload as an invoice makes it pending and requests approval` (`changeDocumentType` with an injected `notify` spy) → spy called once with `'approval_request_invoice'`.
  - `changing PI to SI keeps the approval` (approved stays approved, no request).
  - `changing an approved invoice to a statement resets to pending and requests the statement approval`.
  - `changing a statement to a bank statement clears approval to null`.
- [ ] **Step 2:** Run `node --test tests/documentIngest.test.js tests/documentType.test.js` — expect the new tests to FAIL.
- [ ] **Step 3:** Implement. In `buildClassifyUpdate`, compute `approval` from `plan`: approvable and (invoice `awaiting_entry` without `excludedReason`, or statement not reviewed) → `pending`; approvable, not excluded, further on → `approved` with the system actor and reason; else none. Add it to both the invoice and the statement `$set` and history. In `changeDocumentType`'s `!keepsState` branch also `$set: { approval: null }` (history entry when it had one) so reclassification sets it afresh. In `followPaperlessTags` return `[]` when `doc.approval?.status` is `pending` or `rejected` (add `approval` to its `.select`). In `syncDocument` and `changeDocumentType`, after a classification whose `result.approval === 'pending'`, call `notify(approvalKind, id, { source: 'app' })`.
- [ ] **Step 4:** Run the two test files — expect PASS (Task 5 kinds may be stubbed by the injected `notify`).
- [ ] **Step 5:** Commit `feat(documents): new invoices and statements start pending approval`.

### Task 3: Backfill existing documents as approved

**Files:**
- Create: `mongoose/services/paperless/approvalBackfillMigration.js`
- Modify: `app.js` (import next to the other migrations ~L45–51; call after `__plainTextDecodeMigration` ~L620, same try/catch shape, log `[migration] Approval backfill failed`)
- Test: `tests/documentApproval.test.js`

**Interfaces:**
- Produces: `async backfillApprovals(OcrDocument = mdb.PAPERLESS?.OcrDocument, { now = new Date() }) -> { approved: number }`.

- [ ] **Step 1: Write the failing tests:** `backfill approves every classified approvable document without an approval` (PI with `processingState`, statement with `classifiedAt`) → `approval.status 'approved'`, reason `'Before approval existed'`, by system; `backfill leaves bank statements, unclassified documents and documents that already have an approval alone`; `backfill is idempotent` (second run returns `{ approved: 0 }`).
- [ ] **Step 2:** Run — expect FAIL.
- [ ] **Step 3:** Implement with `updateMany` on approvable types (PI, SI, statement), filter `{ $and: [ { $or: [{ approval: null }, { approval: { $exists: false } }] }, { $or: [{ processingState: { $ne: null } }, { classifiedAt: { $ne: null } }] } ] }`, setting the approved sub-document and pushing one history entry; return `{ approved: modifiedCount }`.
- [ ] **Step 4:** Run — expect PASS.
- [ ] **Step 5:** Commit `feat(documents): existing documents count as approved`.

### Task 4: Needs Approval queue and gated queues

**Files:**
- Modify: `mongoose/services/paperless/documentQueueService.js` (`QUEUES` ~L26, `loadQueue` ~L115)
- Modify: `mongoose/views/tailwindcss/paperless/queue.ejs` (Rejected badge + reason; row link to `/paperless/ocr/<id>/approve` for this queue)
- Test: `tests/documentQueue.test.js`

**Interfaces:**
- Produces: `QUEUES['needs-approval']` first in key order: `{ label: 'Needs Approval', icon: 'bi-check2-square', description: 'Invoices and statements waiting for someone to approve them before data entry. Rejected ones stay here, flagged, until they are approved or deleted in Paperless.', empty: 'Nothing is waiting for approval.', filter: () => ({ $or: [...approvable types], 'approval.status': { $in: ['pending','rejected'] }, deletedInPaperlessAt: null }), sort: { 'approval.status': 1, added: 1, paperlessId: 1 } }` (`'pending' < 'rejected'` alphabetically, so rejected sorts last). `loadQueue` uses `QUEUES[key].sort` when set and the `sort` option is the default.

- [ ] **Step 1: Write the failing tests** (sift fixtures): `Needs Approval holds pending and rejected invoices and statements`; `Needs Data Entry only holds approved invoices`; `Statements to Review only holds approved statements`; `a deleted rejected document is in no queue`; `Needs Approval lists pending before rejected` (call `loadQueue` with a fake model capturing `.sort()` args, or assert `QUEUES['needs-approval'].sort`); `QUEUE_KEYS[0] === 'needs-approval'`.
- [ ] **Step 2:** Run `node --test tests/documentQueue.test.js` — expect FAIL.
- [ ] **Step 3:** Implement: add `'approval.status': 'approved'` to `needs-entry` and `statements` filters; add the new queue; queue view shows `<span class="… bg-red-100 text-red-800 …">Rejected</span>` and the reason under the title when `doc.approval?.status === 'rejected'`.
- [ ] **Step 4:** Run — expect PASS. Also run `node --test tests/documentsNavigation.test.js tests/documentsOverviewState.test.js` and fix any count/nav expectations the new queue changes.
- [ ] **Step 5:** Commit `feat(documents): Needs Approval queue`.

### Task 5: Approval notices, hcs-app links, stopped kinds, entry guards

**Files:**
- Modify: `mongoose/models/mongoose/PAPERLESS/NotificationLog.js` (kinds)
- Modify: `mongoose/services/paperless/documentNotifyService.js` (`KINDS`, `placeholders`, `notify` opts)
- Modify: `mongoose/services/paperless/documentEntryService.js` (`completeEntry` L740, `setCreditNote` L763, `setNotForKashflow` L786, `resendInvoice` L847, `markReviewed` L871)
- Modify: `mongoose/services/paperless/documentIngestService.js` (`STEP_NOTIFICATION`)
- Modify: `mongoose/controllers/paperlessController.js` (`sendDraftToKashflow` L837, `postMatchPurchase` L1894 and its GET `getMatchPurchase`)
- Test: `tests/documentNotify.test.js`, `tests/documentEntry.test.js`

**Interfaces:**
- Consumes: `approvalBlock`, `approvalKindFor` (Task 1).
- Produces:
  - `ONE_SHOT_KINDS` adds `'approval_request_invoice', 'approval_request_statement'`; `REPEATABLE_KINDS` adds `'approval_request_resend', 'approved', 'rejected'`. `'invoice'` and `'statement'` stay in the enums (history) but nothing fires them.
  - `notify(kind, paperlessId, { actor, source, deps, mode, extra = {} })` — `extra` merges into the fill-in values (`approver`, `reason`).
  - `placeholders(doc)` returns `doc_url`, `approve_url`, `docs_url` built from `process.env.BASE_URL` (trim trailing `/`; unset → relative) and no longer reads `PAPERLESS_UI_URL`; adds `approver: ''`, `reason: ''` defaults.
  - KINDS (standard wording):
    - `approval_request_invoice`: appliesTo PI or SI; email to `NOTIFY_INVOICE_EMAIL`; subject `'Approve: {{filename}} from {{correspondent}}'`; heading `'Invoice to approve'`; body `'A new {{document_type}} from {{correspondent}} needs your approval.\n\nTitle: {{filename}}\nDate: {{created}}'`; button `{ text: 'Review and approve', url: '{{approve_url}}' }`; discord `'Sent {{document_type}} to {{invoice_recipient}} for approval: {{filename}} - {{approve_url}}'`.
    - `approval_request_statement`: same shape, statement recipient, heading `'Statement to approve'`, discord uses `{{statement_recipient}}`.
    - `approval_request_resend`: appliesTo approvable; picks the invoice or statement spec by `approvalKindFor(doc)`; discord `'Re-sent {{document_type}} for approval: {{filename}} - {{approve_url}}'`.
    - `approved`: discord only `'Approved by {{approver}}: {{filename}} - {{doc_url}}'`. `rejected`: discord only `'Rejected by {{approver}}: {{filename}} — {{reason}} - {{doc_url}}'`.
    - `credit_note`: heading `'New credit note'`, body `'A new credit note has been added to {{sender}}.\n\nTitle: {{filename}}\nType: {{document_type}}\nDate: {{created}}'`, button `{ text: 'Open the document', url: '{{doc_url}}' }`.
    - `new_doc`, `kashflow`: unchanged text (links now hcs-app via `doc_url`).
  - Spec email shape gains `heading` and `button`; `buildMessages` returns `email.heading`, `email.button = { text, url }` (filled) for Task 6.
  - `resendInvoice` → renamed behaviour: fires `approval_request_resend` for any approvable doc and no longer adds the Paperless `notify` tag (keep the export name; add `export const resendApprovalRequest = resendInvoice`).
  - Guards: `completeEntry`, `setCreditNote(flag=true)`, `setNotForKashflow(flag=true)`, `markReviewed` return `{ ok: false, reason: 'not-approved', message: approvalBlock(doc) }` before any write; `sendDraftToKashflow` and `postMatchPurchase`/`getMatchPurchase` flash that message and redirect to `/paperless/ocr/:id/approve`.
  - `completeEntry` no longer fires `'invoice'`; `markReviewed` no longer fires `'statement'`; `STEP_NOTIFICATION` drops `complete_entry` and `mark_reviewed`.

- [ ] **Step 1: Write the failing tests:**
  - `approval request for an invoice goes to the invoice recipient with the approve link` → `buildMessages('approval_request_invoice', PIdoc)` has `email.to 'john@example.test'`, `email.button.url === 'https://app.example.test/paperless/ocr/1/approve'` with `BASE_URL='https://app.example.test'`.
  - `subcontractor invoices get the approval request too`.
  - `statement approval request goes to the statement recipient`.
  - `approval request fires once` (second `notify` → `reason 'already-sent'`).
  - `approval request with no recipient is skipped, not failed` (live mode, `NOTIFY_INVOICE_EMAIL` unset, injected deps) → email channel `skipped`.
  - `no link points at the Paperless UI` → with `PAPERLESS_UI_URL='https://docs.heroncs.co.uk'`, every KINDS message for a fixture contains no `docs.heroncs.co.uk`.
  - `rejected post carries approver and reason` via `extra`.
  - `complete entry no longer sends the invoice email`; `mark reviewed no longer sends the statement email` (injected notify spy not called with those kinds).
  - `entry actions are refused before approval`: `completeEntry`, `setCreditNote(true)`, `setNotForKashflow(true)`, `markReviewed` on pending → `reason 'not-approved'`, no write.
  - `resend repeats the approval request and adds no Paperless tag` (mock client `modifyTags` not called).
  - Update existing tests that assert `invoice`/`statement` firing or Paperless-UI links to the new behaviour.
- [ ] **Step 2:** Run `node --test tests/documentNotify.test.js tests/documentEntry.test.js` — expect FAIL.
- [ ] **Step 3:** Implement the interfaces above.
- [ ] **Step 4:** Run the two files plus `tests/documentIngest.test.js tests/documentType.test.js tests/documentApproval.test.js` — expect PASS.
- [ ] **Step 5:** Commit `feat(documents): approval emails link to hcs-app; entry waits for approval`.

### Task 6: Branded document emails

**Files:**
- Modify: `mongoose/services/paperless/documentNotifyService.js` (`buildMessages`, `deliver`, `defaultDeps`)
- Test: `tests/documentNotify.test.js`

**Interfaces:**
- Consumes: `notificationService.wrapTemplate`, `resolveBranding`; `emailLayout.renderDocument`, `escapeHtml`; `emailBrandingService.get`.
- Produces: `export function bodyToParagraphsHtml(text) -> string` (blank-line-separated blocks → `<p style="margin:0 0 14px;">…</p>`, single newlines → `<br>`, every block HTML-escaped); `buildMessages(kind, doc, opts)` email adds `html` (content fragment: `wrapTemplate({ heading, bodyHtml: bodyToParagraphsHtml(text), ctaText, ctaUrl })`); `deliver` wraps it with `renderDocument({ title: subject, contentHtml: brand.header + html + brand.footer, afterHtml: automated-message note })` using `defaultDeps().getBranding` (= `emailBrandingService.get`, injectable) and passes `html` + `text` + attachment to `sendMail`. Plain text = the filled body plus, when there is a button, a blank line and `'{{button text}}: {{url}}'`.

- [ ] **Step 1: Write the failing tests:** `branded email has the heading, body and button`; `branded body escapes fill-ins` (correspondent `'A & B <Ltd>'` → `A &amp; B &lt;Ltd&gt;` in html, raw in text); `branding header and footer are included when enabled` (injected `getBranding` → `{ headerEnabled: true, headerHtml: '<p>HDR</p>', footerEnabled: true, footerHtml: '<p>FTR</p>' }`); `the PDF is still attached and a text part is sent` (spy `sendMail` sees `attachments.length === 1`, `text` set, `html` starts with `<!DOCTYPE`); `no unsubscribe footer`.
- [ ] **Step 2:** Run `node --test tests/documentNotify.test.js` — expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run — expect PASS.
- [ ] **Step 5:** Commit `feat(documents): branded document emails`.

### Task 7: The approval preview page

**Files:**
- Create: `mongoose/controllers/documentApprovalController.js`
- Create: `mongoose/views/tailwindcss/paperless/approve.ejs`
- Create: `mongoose/views/tailwindcss/partials/_pdfViewer.ejs` (move the viewer block from `paperless/entry.ejs` ~L360–380 incl. the `#pdf-viewer` element and toolbar; include it back in `entry.ejs` unchanged in behaviour)
- Modify: `mongoose/routes/paperlessRoutes.js` (after L69)
- Modify: `mongoose/views/tailwindcss/paperless/entry.ejs`, `paperless/read.ejs` (approval status line + link "Approval page"; Resend button label "Resend approval request", shown for statements too)
- Modify: `docs/SITEMAP.md`, `docs/sitemap.json` (via `npm run sitemap`)
- Test: `tests/documentApprovalPage.test.js`

**Interfaces:**
- Consumes: `decide`, `canDecide`, `approvalKindFor` (Task 1); `notifySafely` (Task 5) for `'approved'` / `'rejected'` with `extra: { approver: actor.name, reason }`; existing `invoiceProblems`, `documentVatNumbers`, type-check and statement summary data the entry controller already loads (reuse its loader, don't duplicate queries).
- Produces routes:
  - `GET /paperless/ocr/:paperlessId/approve` — `...docs("view")`, `getApprove`
  - `POST /paperless/ocr/:paperlessId/approve` — `...docs("view")`, `postApprove` (controller enforces `canDecide`, 403 flash otherwise)
  - `POST /paperless/ocr/:paperlessId/reject` — `...docs("view")`, `postReject` (body `reason`, required)
  - `POST /paperless/ocr/:paperlessId/unapprove` — `...docs("approve")`, `postUnapprove`
- Page content (right column): status (Pending / Approved by X at Y / Rejected by X at Y: reason, with "Delete it in Paperless once it's dealt with."), supplier, type, document date, what was read (invoice number, totals) or the statement summary, the existing checks; buttons Approve (`hcs-btn hcs-btn-primary`) and Reject (`hcs-btn hcs-btn-danger`) with a required `<textarea name="reason">` and visible label, only when `canDecide`; Undo approval (`hcs-btn-secondary`) for approve-level users when allowed. Left column: `_pdfViewer`. Scripts: `/resources/js/document-viewer.js` only.
- A **Resend approval request** button (`hcs-btn-secondary`, Documents `manage`) posting to the existing `/paperless/ocr/:paperlessId/resend-invoice` route.
- After Approve: redirect to the oldest document still in Needs Approval (excluding this one), else `/paperless/queues/needs-approval`, with flash `'Approved.'`.

- [ ] **Step 1: Write the failing tests** (handler-level, fake req/res as other controller tests do): `GET approve renders for a Documents-view user without buttons` (`canDecide` false in locals); `POST approve by the invoice recipient approves and posts to Discord` (spy notify called with `'approved'`); `POST approve by a view-only user is refused` (403/flash, status unchanged); `POST reject needs a reason`; `POST reject stores the reason and posts`; `approve moves on to the next waiting document`; `routes are registered with the documents guard` (parse `paperlessRoutes.js` like `tests/paperlessBackLinks.test.js` does).
- [ ] **Step 2:** Run `node --test tests/documentApprovalPage.test.js` — expect FAIL.
- [ ] **Step 3:** Implement controller, routes, view and the viewer partial; run `npm run sitemap`.
- [ ] **Step 4:** Run `node --test tests/documentApprovalPage.test.js tests/documentDetailsNav.test.js tests/paperlessBackLinks.test.js` — expect PASS.
- [ ] **Step 5:** Commit `feat(documents): approval preview page`.

### Task 8: Release

**Files:**
- Modify: `package.json` (`"version": "6.227.0"`), `package-lock.json` (version field), `CHANGELOG.md`
- Modify: `PAPERLESS-MIGRATION.md` (§0a: add a short "Approval step (6.227.0)" decision note pointing at the spec)

- [ ] **Step 1:** Add the CHANGELOG entry at the top:
  ```
  ## [6.227.0] - 2026-12-21

  ### Added
  - Approval step for purchase invoices, subcontractor invoices and supplier statements: a Needs Approval queue and an approval page with Approve and Reject (with a reason). Rejected documents stay in Needs Approval, flagged, until approved or deleted in Paperless.
  - Branded approval emails, sent when a document arrives, with a Review and approve button; approvals and rejections are posted to Discord.

  ### Changed
  - Data entry, credit-note flagging, Not for KashFlow, matching, sending to KashFlow and statement review wait until the document is approved. Existing documents count as approved.
  - Document emails and Discord posts link to hcs-app instead of the Paperless web UI, and the document emails use the branded layout.
  - The invoice email after data entry and the statement email after review are replaced by the approval request; Resend re-sends the approval request.
  ```
- [ ] **Step 2:** Run `npm test` — expect all tests to pass (fix any failures before continuing).
- [ ] **Step 3:** Run `git status` — expect only the intended files; commit `chore: release 6.227.0`.
