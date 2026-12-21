# Document notice wording editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin change the wording of the document emails and Discord posts from Settings → Document notifications, with a live preview, and fall back to the standard wording when a box is left unset.

**Architecture:** A `WORDING` table in a new `documentWordingService.js` names each editable notice, its config keys and its standard wording (moved out of `KINDS`). `buildMessages()` takes its wording from that service: stored config value if set, standard otherwise, or explicit overrides for the preview. The keys live in the existing `document-notifications` config group, flagged `wording`, so the generic save and revert keep working; the config page draws them as a Wording card instead of plain fields. A new admin-only `POST /admin/config/document-notifications/preview` renders the unsaved boxes against a chosen document into a sandboxed iframe under `PREVIEW_CSP`.

**Tech Stack:** Node 24 ESM, Express, Mongoose 9, EJS + Tailwind, `node --test` (`npm test`).

**Spec:** `docs/superpowers/specs/2026-12-21-document-approval-design.md`, sections 3 (branded layout) and 4 (wording editor). The owner chose option 1: boxes on the Document notifications page with a server-rendered preview.

## Global Constraints

- Release is **6.228.0** (MINOR) with a `CHANGELOG.md` entry dated 2026-12-21; `package.json` and `package-lock.json` bumped with `npm version 6.228.0 --no-git-tag-version`. No git tags.
- Config keys, exactly: `NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT`, `NOTIFY_TPL_INVOICE_APPROVAL_HEADING`, `NOTIFY_TPL_INVOICE_APPROVAL_BODY`, `NOTIFY_TPL_INVOICE_APPROVAL_DISCORD`; `NOTIFY_TPL_STATEMENT_APPROVAL_SUBJECT`, `_HEADING`, `_BODY`, `_DISCORD`; `NOTIFY_TPL_CREDIT_NOTE_SUBJECT`, `_HEADING`, `_BODY`, `_DISCORD`; `NOTIFY_TPL_NEW_DOC_DISCORD`, `NOTIFY_TPL_KASHFLOW_DISCORD`, `NOTIFY_TPL_APPROVED_DISCORD`, `NOTIFY_TPL_REJECTED_DISCORD`, `NOTIFY_TPL_RESEND_DISCORD`.
- Blank or unset = standard wording. The standard wording is today's text in `KINDS`, unchanged.
- Resends (`approval_request_resend`) reuse the invoice or statement approval request's subject, heading and body; only their Discord line has its own key (`NOTIFY_TPL_RESEND_DISCORD`).
- The legacy kinds `invoice`, `invoice_resend` and `statement` are not editable and keep their wording.
- Fill-ins: `{{filename}} {{correspondent}} {{document_type}} {{created}} {{doc_url}} {{approve_url}} {{docs_url}} {{sender}} {{approver}} {{reason}} {{invoice_recipient}} {{statement_recipient}} {{credit_note_recipient}}`. Unknown fill-ins are left as written and the message still sends. In the preview only, an unknown fill-in is marked ⚠.
- The button text and URL are fixed: "Review and approve" → `{{approve_url}}` on approval requests, "Open the document" → `{{doc_url}}` on the credit note. They are not editable.
- Everything a person typed is HTML-escaped in the email and the preview (subject in `<title>`, heading, body).
- No inline `<script>` and no inline event handlers (`docs/UI-GUIDELINES.md`). The page JS lives in `public/js/document-wording.js`, loaded as `/resources/js/document-wording.js`.
- The preview route is admin only (`authService.ensureRoles('admin')`), sets `Content-Security-Policy: notificationService.PREVIEW_CSP`, and sends nothing (no email, no Discord, no NotificationLog row).
- Never call live Paperless, KashFlow, email or Discord in development or tests (`PAPERLESS_URL=mock`, `NOTIFY_MODE=shadow`).
- No business data (supplier or customer names, invoice numbers, amounts, counts) in code, tests, commits, the CHANGELOG or the PR. Use made-up names like "Example Supplier".
- After adding the route run `npm run sitemap` and commit `docs/SITEMAP.md` and `docs/sitemap.json`.
- Commits have no Co-Authored-By trailer.

## Review Focus

1. **Clearing a box.** `postGroup` treats a blank field as "leave as it is", so emptying a box and saving changes nothing. The way back is the per-box "Go back to the standard wording" button (the existing revert). The box must say so in its help text. After a revert, the standard wording is sent again. Test in Task 4.
2. **A typo in a fill-in** (`{{filenme}}`). The real email still sends with the text as written, and the preview shows the ⚠ marker beside it. Tests in Task 1 and Task 3.
3. **HTML or `<script>` typed into a box.** It is escaped in the subject, heading and body of both the sent email and the preview, and never runs. Tests in Task 1 and Task 3.
4. **A Discord line too long for Discord** (over 2000 characters, Discord's limit). Cut it to 2000 so the post doesn't fail. Test in Task 1.
5. **No documents of that type yet, or a document id that doesn't exist.** The preview uses a made-up sample document rather than erroring. Test in Task 3.

---

### Task 1: Wording table and `buildMessages()` reading it

**Files:**
- Create: `mongoose/services/paperless/documentWordingService.js`
- Modify: `mongoose/services/paperless/documentNotifyService.js` (KINDS strings move out; `buildMessages` reads wording; header comment notes 6.228.0)
- Test: `tests/documentWording.test.js` (new). Update `tests/documentNotify.test.js` only if an import moves.

**Interfaces:**
- Produces:
  - `WORDING`: an ordered object keyed by notice id: `invoice_approval`, `statement_approval`, `credit_note`, `new_doc`, `kashflow`, `approved`, `rejected`, `resend`. Each entry is `{ label, kinds: string[], fields: { subject?, heading?, body?, discord? } }`, where each field is `{ key: 'NOTIFY_TPL_…', standard: string }`. The email notices have all four fields; the other five have `discord` only. Labels: "Invoice approval request", "Statement approval request", "Credit note email", "New document (Discord)", "Added to KashFlow (Discord)", "Approved (Discord)", "Rejected (Discord)", "Approval request re-sent (Discord)".
  - `FILL_INS`: the 13 fill-in names from Global Constraints, in that order.
  - `wordingKeys(): string[]`: every config key in `WORDING`.
  - `resolve(noticeId, field, overrides = null): string`: uses `overrides[key]` when overrides is given and the trimmed value is non-blank; otherwise `configService.get(key, '')` trimmed when non-blank; otherwise the standard. Pass overrides only for the preview.
  - `isEdited(noticeId, field): boolean`: true when the stored value is non-blank and differs from the standard.
  - `unknownFillIns(text): string[]`: the `{{name}}` names in `text` that are not in `FILL_INS`.
  - `DISCORD_MAX = 2000`.
  - `buildMessages(kind, doc, { extra = {}, wording = null } = {})` in documentNotifyService. `wording` is a map of key to value passed through as overrides to `resolve`. The return shape is unchanged.

- [ ] **Step 1: Write the failing tests** in `tests/documentWording.test.js`, with `configService` mocked through `mock.module`, as the existing config tests do:
  - `standard wording when nothing is stored`: `buildMessages('approval_request_invoice', doc)` gives subject `Approve: <title> from <correspondent>`, heading `Invoice to approve`, and the Discord line starting `Sent `. These are the same strings as before.
  - `stored wording wins`: with `NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT = 'Please check {{filename}}'` stored, the subject is `Please check <title>`. With `NOTIFY_TPL_INVOICE_APPROVAL_BODY` stored, the text and the HTML both use it.
  - `blank stored value falls back`: a stored `'   '` gives the standard wording.
  - `resend reuses the request wording`: with the invoice approval subject stored, `approval_request_resend` on an invoice uses it and on a statement uses the statement one. `NOTIFY_TPL_RESEND_DISCORD` changes only the resend Discord line.
  - `each Discord key drives its kind`: new_doc, kashflow, approved, rejected.
  - `overrides beat stored`: `buildMessages(kind, doc, { wording: { KEY: 'x' } })` uses `x`.
  - `unknown fill-in left as written`: the body `Hi {{filenme}}` sends `Hi {{filenme}}`, and `unknownFillIns('Hi {{filenme}} {{filename}}')` deep-equals `['filenme']`.
  - `typed HTML is escaped`: with heading `<script>x</script>` and body `<b>hi</b>` stored, the HTML contains `&lt;script&gt;` and `&lt;b&gt;` and no `<script>` or `<b>`.
  - `Discord line capped`: a 2500-character stored Discord wording gives content of length 2000.
  - `legacy kinds unchanged`: `invoice` and `statement` still produce their old subjects whatever is stored.
  - `wordingKeys()` deep-equals the 17 keys in Global Constraints.

- [ ] **Step 2: Run the tests.** Run `node --test tests/documentWording.test.js`. They should fail because the module is not found.

- [ ] **Step 3: Implement** `documentWordingService.js`, then change `KINDS` and `buildMessages`.
  - Move the standard strings into `WORDING`. The approval body is the current `approvalEmail` body; the headings are "Invoice to approve" and "Statement to approve".
  - The `KINDS` entries for the editable kinds name their notice id, e.g. `wording: 'invoice_approval'`, instead of holding strings. Keep `to` and `button` in `KINDS`.
  - The resend picks `invoice_approval` or `statement_approval` with `approvalKindFor(doc)`.
  - Cut the Discord content with `.slice(0, DISCORD_MAX)` after filling.
  - Leave `fill`, `placeholders` and `bodyToParagraphsHtml` as they are.

- [ ] **Step 4: Run the tests.** Run `node --test tests/documentWording.test.js tests/documentNotify.test.js tests/documentApproval*.test.js`. All should pass.

- [ ] **Step 5: Commit.**
```bash
git add mongoose/services/paperless/documentWordingService.js mongoose/services/paperless/documentNotifyService.js tests/documentWording.test.js
git commit -m "feat: document notice wording read from settings, standard wording as fallback"
```

### Task 2: The settings keys

**Files:**
- Modify: `services/configRegistry.js` (the `document-notifications` group)
- Test: add to `tests/documentWording.test.js`

**Interfaces:**
- Consumes: `WORDING` and `wordingKeys()` from Task 1.
- Produces: every wording key in the group's `keys` with `wording: '<notice id>'` and `field: 'subject'|'heading'|'body'|'discord'`. `body` is `type: 'textarea'` and the rest are `type: 'text'`. Labels are e.g. "Invoice approval request: subject".

- [ ] **Step 1: Write the failing tests.**
  - `every wording key is in the document-notifications group`: for each key in `wordingKeys()`, `registry.findKey(key)` exists, its group is `document-notifications`, and `.wording` names a `WORDING` id.
  - `help text says how approval works now`: the help for `NOTIFY_INVOICE_EMAIL` contains `approval` and does not contain `data entry is complete`. Likewise `NOTIFY_STATEMENT_EMAIL` does not contain `marked reviewed`.

- [ ] **Step 2: Run** `node --test tests/documentWording.test.js`. It should fail.

- [ ] **Step 3: Add the keys.**
  - Build them from `WORDING`, so there is one list. If importing the service into the registry would create an import cycle, write the 17 entries out by hand, and the Step 1 test keeps them in step.
  - Each key's help text: "Blank uses the standard wording. To go back to it after saving, use Go back to the standard wording."
  - Rewrite the stale help for the three recipient emails:
    - invoice: "Gets each purchase and subcontractor invoice to approve, PDF attached, when it arrives, and again on Resend."
    - statement: "Gets each supplier statement to approve, PDF attached, when it arrives, and again on Resend."
    - credit note: unchanged.
  - Update the group `description` to drop "(migration H6)" and the shadow-only wording. New text: "The emails and Discord posts for documents, who gets them and what they say."

- [ ] **Step 4: Run** `node --test tests/documentWording.test.js tests/config*.test.js tests/settingsAreas.test.js`. All should pass.

- [ ] **Step 5: Commit.** Message: `feat: document notice wording settings keys`.

### Task 3: The preview route

**Files:**
- Create: `mongoose/controllers/documentWordingController.js`
- Modify: `mongoose/routes/settingsRoutes.js`. Register `router.post('/admin/config/document-notifications/preview', authService.ensureRoles('admin'), documentWording.postPreview)` **before** `router.post('/admin/config/:group', …)`.
- Modify: `mongoose/services/paperless/documentWordingService.js` (add `sampleDocument`, `previewHtml`)
- Test: `tests/documentWordingPreview.test.js` (new)

**Interfaces:**
- Consumes: `buildMessages(kind, doc, { wording })` (Task 1), `notificationService.resolveBranding`, `automatedNoticeHtml`, `PREVIEW_CSP`, `emailLayout.renderDocument`, and `emailBrandingService.get()`.
- Produces:
  - `sampleDocument(noticeId)` gives a made-up document: title "Example invoice.pdf" or "Example statement.pdf", correspondent "Example Supplier", the matching document type name, today's date, `paperlessId: 0`.
  - `previewHtml({ noticeId, doc, wording, branding })` gives the standalone HTML string:
    - For email notices: the same document shell that `deliver()` builds, with branded header and footer and the automated line.
    - Above the email, a small box showing To (the configured address, or "(not set)"), Subject, "PDF attached: <filename>", and the Discord line.
    - Discord-only notices: the box with the Discord line only.
    - Each unknown fill-in is listed as `⚠ {{name}} isn't a fill-in, so it will be sent as written`. The list goes in the box and is not substituted into the email.
    - The approver and reason use samples, "Example Approver" and "Example reason", so the approved and rejected lines read sensibly.
  - `postPreview(req, res, next)` reads:
    - `req.body.notice`, which must be a `WORDING` id; otherwise 400 with plain text.
    - `req.body['paperlessId__' + notice]`, an optional number (each notice has its own picker); it looks up `mdb.PAPERLESS.OcrDocument.findOne({ paperlessId, deleted: { $ne: true } }).lean()` and uses `sampleDocument` when that finds nothing.
    - the wording keys of that notice from `req.body`.
  - It sets `Content-Security-Policy: PREVIEW_CSP` and sends `res.type('html')`.
  - Refactor `deliver()` so the document shell has one builder, `emailDocumentHtml(messages, branding)`, used by both `deliver()` and the preview. The sent email and the preview must not drift apart.

- [ ] **Step 1: Write the failing tests.**
  - `admin only`: the route stack for this path includes the `ensureRoles('admin')` guard. Follow how `tests/navLinkRoutes` or another existing route test inspects guards.
  - `unsaved wording shows`: posting `{ notice: 'invoice_approval', NOTIFY_TPL_INVOICE_APPROVAL_HEADING: 'Check this one' }` gives a page containing `Check this one` with the CSP header equal to `PREVIEW_CSP`.
  - `unknown fill-in flagged`: a body with `{{filenme}}` gives a page containing `⚠` and `filenme`.
  - `escaped`: heading `<script>alert(1)</script>` appears as `&lt;script&gt;`.
  - `sample when no document`: no `paperlessId` (or an unknown one) uses `Example Supplier`.
  - `Discord-only notice`: `notice: 'approved'` shows `Approved by Example Approver`.
  - `bad notice`: `notice: 'nope'` gives 400.
  - `sends nothing`: with `sendMail`, `postDiscord` and `NotificationLog` mocked, none of them is called.
  - `deliver still builds the same email`: the existing `documentNotify` tests still pass after the refactor.

- [ ] **Step 2: Run** `node --test tests/documentWordingPreview.test.js`. It should fail.

- [ ] **Step 3: Implement** the service functions, the controller, the route and the `deliver()` refactor.

- [ ] **Step 4: Run** `node --test tests/documentWordingPreview.test.js tests/documentNotify.test.js tests/documentWording.test.js`. All should pass.

- [ ] **Step 5: Regenerate the sitemap and commit.** Run `npm run sitemap`. Message: `feat: preview for document notice wording`. Include `docs/SITEMAP.md` and `docs/sitemap.json`.

### Task 4: The Wording card on the settings page

**Files:**
- Modify: `mongoose/controllers/appConfigController.js` (`getGroup` passes `wording` when `group.id === 'document-notifications'`)
- Modify: `mongoose/views/tailwindcss/admin/configGroup.ejs` (the generic field loop and the "stored" revert list skip `f.wording`; include the new partial)
- Create: `mongoose/views/tailwindcss/admin/_documentWording.ejs`
- Create: `public/js/document-wording.js`
- Test: `tests/documentWordingPage.test.js` (new)

**Interfaces:**
- Consumes: `WORDING`, `FILL_INS`, `resolve`, `isEdited` (Task 1), and the preview route (Task 3).
- Produces: the `getGroup` local `wording`, an array with one entry per notice: `{ id, label, edited, fields: [{ key, field, label, type, value, standard, stored }], documents: [{ paperlessId, title }] }`.
  - `value` is the stored value, or `''`.
  - `documents` holds the last 10 non-deleted documents of the notice's type, newest `added` first, with `title` falling back to `Document <id>`. The types:
    - invoice approval and credit note: purchase and subcontractor invoices (`isInvoiceDocument` types)
    - statement approval: supplier statements
    - Discord-only notices: any type
  - A failed lookup gives `[]`.

How the page works:
- The Wording card sits **inside the existing settings form**, so the page's Save saves the boxes. Forms can't be nested, so every other button in the card is a submit button of that form with `formaction`:
  - "Go back to the standard wording" (per stored key): `formaction="/admin/config/document-notifications/revert" name="key" value="<KEY>"`. Show it only when `stored`.
  - "Preview" (per notice): `formaction="/admin/config/document-notifications/preview" formtarget="wording-preview" name="notice" value="<id>"`. Each notice has its own picker, `<select name="paperlessId__<id>">`, with the first option "A made-up example" (blank value). The preview reads the picker that matches the pressed button's `notice`, so the picker needs no JS.
- One `<iframe name="wording-preview" sandbox title="Preview">` sits beside the sections on wide screens and below them on narrow ones. Follow `docs/UI-GUIDELINES.md` for card classes and buttons.
- Each notice is a `<details>` section. Its summary shows the label and a badge: "Edited" (amber) when `edited`, else "Standard wording" (grey).
- Each box shows its value, with the standard wording as its `placeholder`. The body is a textarea showing the standard wording, line breaks included.
- Fill-in chips: one `<button type="button" data-fill-in="filename">` per `FILL_INS` name, under each section. The JS inserts `{{name}}` at the cursor of the box that last had focus in that section.
- `document-wording.js`:
  - It does the chip insertion.
  - About 600 ms after typing stops in a section, and when a section opens, it calls `form.requestSubmit(thatSectionsPreviewButton)`.
  - Without JS, the Preview buttons still work.

- [ ] **Step 1: Write the failing tests** (render the view with `ejs`, as `configEmailPicker.test.js` does):
  - `wording keys are not drawn as plain fields`: the rendered page has exactly one `name="NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT"` input, and it is inside the Wording card.
  - `standard wording is the placeholder`: the invoice approval heading input has `placeholder="Invoice to approve"`.
  - `edited badge`: with the subject stored as a different value, that section shows "Edited"; the others show "Standard wording".
  - `revert button only when stored`: the "Go back to the standard wording" button has `formaction=".../revert"` and `value="NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT"`, and it is present only when that key is stored.
  - `revert brings the standard back`: `postRevert` on a wording key calls `configStore.unset` with that key. Then `buildMessages` gives the standard subject.
  - `preview wiring`: the iframe has `name="wording-preview"` and `sandbox`; each Preview button has the right `formaction`, `formtarget` and `value`.
  - `no inline script`: the rendered page has no `<script>` without `src`, and no `on[a-z]+=` attributes in the card.
  - `document picker`: two mocked recent invoices appear as options under invoice approval, after "A made-up example".
  - `other groups unchanged`: rendering the `paperless` group shows no Wording card.

- [ ] **Step 2: Run** `node --test tests/documentWordingPage.test.js`. It should fail.

- [ ] **Step 3: Implement** the `getGroup` local, the partial, the template skips and the JS.
  - Add the script tag `<script type="module" src="/resources/js/document-wording.js"></script>` only when `locals.wording`.
  - If Tailwind classes are new, rebuild CSS the way the project does for other views (check `package.json` scripts).

- [ ] **Step 4: Run** `npm test`. Expect 0 failures.

- [ ] **Step 5: Commit.** Message: `feat: Wording card with preview on the Document notifications settings page`.

### Task 5: Release

**Files:**
- Modify: `package.json`, `package-lock.json` (`npm version 6.228.0 --no-git-tag-version`)
- Modify: `CHANGELOG.md` (a `## [6.228.0] - 2026-12-21` entry under Added, plus Changed for the help text)
- Modify: `PAPERLESS-MIGRATION.md` (§0a: add one line saying the document notice wording is editable from 6.228.0)
- Modify: the header comment in `documentNotifyService.js`, if Task 1 didn't already do it

- [ ] **Step 1:** Bump the version, write the CHANGELOG entry in plain words, and add the migration note.
- [ ] **Step 2:** Run `npm test`. Expect 0 failures. Run `npm run sitemap` and confirm `git status` shows no sitemap change (line-ending-only changes get reverted).
- [ ] **Step 3: Commit.** Message: `chore: release 6.228.0 (document notice wording editor)`. Then `git status` should be clean.
