# Document approval, branded document emails and the wording editor — design

**Date:** 21 December 2026
**Owner decisions:** Jack, in conversation on 21 Dec 2026 (marked *owner*). Everything else is marked as the builder's call.

## Why

Since the H8 cutover (21 Dec 2026) hcs-app, not Paperless, sends the document emails and Discord posts. Three things follow from that:

1. **Approval comes first.** A purchase invoice, subcontractor invoice or supplier statement should be approved by the right person *before* anyone types its details in or it reaches KashFlow (*owner*: "Approve is before Data Entry which is before KashFlow"). Today there is no approval step: the invoice email to John is only a copy sent after data entry.
2. **The emails should be branded and link to hcs-app** (*owner*), not plain text linking to the Paperless web UI (docs.heroncs.co.uk).
3. **The wording should be editable** from settings, with a preview (*owner*, option 1 of the mockup).

## Goals

- A **document preview page** in hcs-app where the approver sees the document and approves it (*owner*).
- The approval email links to that page (*owner*).
- A document that isn't approved is **flagged Rejected inside Needs Approval** (*owner*), with the reason, and can still be approved later.
- Only approved documents reach Needs Data Entry (invoices) or Statements to Review (statements).
- Document emails use the branded hcs-app layout (*owner*).
- No email or Discord post links to the Paperless web UI (*owner*).
- Subject, heading, body and Discord text are editable on the Document notifications settings page with a live preview of the real branded email (*owner*).

## Non-goals

- Changing data entry, the KashFlow draft or the KashFlow send.
- Approving anything other than purchase invoices, subcontractor invoices and supplier statements (bank statements, remittances: no approval).
- Per-person channel choices (notifyService) for document notices.
- Writing HTML in the editor: wording is plain text; the layout styles it.
- A "send a test to me" button: Resend covers it.

## Anti-goals

- Nothing already in the queues today may get stuck behind the new step.
- A wording change must never stop an email going out.
- Approval must not be silently skippable: the only way past it is Approve (or the backfill for existing documents).

## Approaches considered

**Where approval lives in the data:**
1. **A separate `approval` field on `OcrDocument` — chosen (builder's call).** Statements have no `processingState`, so a shared field serves invoices and statements alike; the queues gain one filter; the existing invoice state machine (`documentStateService`) is untouched.
2. A new `processingState` value (`awaiting_approval`, `rejected`) before `awaiting_entry`. Fits invoices but not statements, and every transition, query and test that assumes `awaiting_entry` is the first state would change.

**Wording editor** (*owner* chose 1 after a clickable mockup):
1. **Boxes on the Document notifications page with a server-rendered preview — chosen.**
2. A separate Wording page with a test-send button. More to build; the test duplicates Resend.
3. Boxes only, no preview. A typo shows only in a real email.

## Design

### 1. The approval step

**Data.** New field on `OcrDocument` (PAPERLESS namespace):

```
approval: {
  status: 'pending' | 'approved' | 'rejected' | null   // null = not an approvable type, or not classified yet
  by: { userId, name }, at: Date,                       // last decision
  reason: String                                        // required for rejected; kept after a later approve
}
```
Every decision is also appended to `processingHistory` (who, when, from → to, reason), as other changes are.

**When it is set.**
- On classification (ingest webhook or reconciliation, `documentIngestService`): a purchase or subcontractor invoice whose first state is `awaiting_entry`, or a supplier statement that is not yet reviewed, gets `approval.status = 'pending'`. *Builder's call (from the builder check):* a document that arrives already further on according to its Paperless tags (`entered`, `sent`, `manual_kashflow`, or a reviewed statement) is recorded `approved` by the system with reason "Already past approval when it arrived", and an invoice excluded by tag (`excludedReason` set) gets null; neither is sent an approval request.
- **Type changes** (*builder's call*): purchase ↔ subcontractor invoice keeps the approval (same recipient). Invoice ↔ statement resets to `pending` and the new type's recipient is sent a request. Changing to any other type clears it to null.
- **Tag-following** is off live since the cutover (checked 21 Dec 2026). As a guard anyway, `followPaperlessTags` never moves a document whose approval is `pending` or `rejected`.
- **Existing documents** (anything classified before the release): a start-up migration sets `approved`, by the system user, reason "Before approval existed". So the current Needs Data Entry, Ready for KashFlow and Statements to Review contents are unchanged (*anti-goal*). Idempotent: only documents with `approval.status` unset are touched.

**Queues** (`documentQueueService.QUEUES`):
- **New: Needs Approval** — first in the list. Invoices and statements with `approval.status` `pending` or `rejected`, not deleted, oldest first. Rejected rows show a red **Rejected** badge and the reason, and sort after the pending ones (*owner*: "Flag within Needs Approval as Rejected").
- **Needs Data Entry** — adds `approval.status: 'approved'`.
- **Statements to Review** — adds `approval.status: 'approved'`.
- Ready for KashFlow is unchanged (an entered invoice was necessarily approved first).

**Who can approve** (builder's call, proposed to the owner and not objected to): anyone with Documents at `approve` level, plus any user whose email is the recipient for that type (`NOTIFY_INVOICE_EMAIL` for invoices, `NOTIFY_STATEMENT_EMAIL` for statements), compared case-insensitively, with a comma-separated setting split into its addresses. A shared mailbox that matches no user gives nobody the buttons by that route, so the pre-release check confirms John and Bev each match their recipient address or hold Documents approve. Everyone with Documents view sees the page without the buttons. Approving a document you uploaded yourself is allowed (Bev handles statements end to end).

**The preview page** — `GET /paperless/ocr/:paperlessId/approve` (Documents view; the buttons need the rule above):
- Left: the PDF viewer (the same PDF.js viewer and file route as the entry screen).
- Right: what is known before data entry — supplier (correspondent), document type, document date, and what hcs-app has read from the PDF (invoice number, totals, for statements the statement-vs-KashFlow summary), plus the existing checks shown on the entry screen (e.g. "may not be a valid invoice", possible duplicate, type check). The status: Pending / Approved by … at … / Rejected by … at … with reason.
- Buttons: **Approve** (primary) and **Reject** (danger) with a required reason box.
  - Approve: `pending|rejected → approved`. Redirects to the next document in Needs Approval, or to the queue when it is empty.
  - Reject: `pending → rejected` (and `rejected → rejected` to change the reason). Stays in Needs Approval, flagged Rejected, until it is approved or **deleted in Paperless by hand** (*owner*: "They're deleted manually in Paperless"). Deletion is already picked up (`deletedInPaperlessAt`) and every queue leaves deleted documents out, so no new action is needed. The preview page says so under a rejected document: "Delete it in Paperless once it's dealt with."
  - Not for KashFlow does **not** close a rejected document (it stays blocked until approved, like the other entry actions).
  - An approved document can be sent back to pending by an admin or Documents approve ("Undo approval"), only while it has not been entered (invoice `awaiting_entry`, statement not reviewed). Builder's call, so a mis-click is recoverable.
- Every write is compare-and-set on `approval.status`, so two people pressing at once can't both win.
- Routes: `POST /paperless/ocr/:paperlessId/approve`, `/reject`, `/unapprove`. CSRF as usual. Run `npm run sitemap`.
- The entry screen and the details page show the approval status and link to this page.
- **Blocked until approved** (*builder's call*): Complete entry, Mark as credit note, match to a KashFlow purchase, the KashFlow send, and Mark reviewed for statements — each refused with "Approve it first" in the service, not just hidden. **Still allowed before approval:** change type only (a wrongly typed document must be fixed before the right person can approve it). Not for KashFlow is blocked too.

### 2. Which emails go out, and when

| Notice | Before | After |
|---|---|---|
| **Approval request** — purchase *and subcontractor* invoices, to the invoice recipient (John) | (none) — John got a copy after data entry | On classification, once. Button **Review and approve** → the preview page. PDF attached. One-shot kind `approval_request`. |
| **Approval request** — supplier statements, to the statement recipient (Bev) | Statement email after Mark reviewed | On classification, once. Same as above. Bev now approves *before* the statement is reviewed against KashFlow (the order changes). |
| Invoice email after Complete entry (`invoice`) | Sent | **Stopped** — replaced by the approval request (builder's call: John would otherwise get every invoice twice). |
| Statement email after Mark reviewed (`statement`) | Sent | **Stopped** — replaced by the approval request (same reason). |
| Resend (button on entry screen and preview page) | Re-sends the invoice email | Re-sends the approval request, for invoices and statements. |
| Credit note email (`credit_note`) | Sent when flagged | Unchanged. |
| Discord: new document, added to KashFlow, credit note | Sent | Unchanged (links change, see §3). |
| Discord: approved / rejected | — | New: "Approved by {{approver}}: {{filename}}" / "Rejected by {{approver}}: {{filename}} — {{reason}}". Builder's call, so the channel shows the step happening. |

`NOTIFY_MODE` applies to the new kinds as to the old (shadow records only). `NotificationLog` gains the kinds `approval_request_invoice` and `approval_request_statement` (each one-shot, so a document re-typed from invoice to statement still reaches the new recipient), `approval_request_resend`, `approved`, `rejected` (repeatable — a document can be rejected, then approved). Existing documents get no approval request (they are backfilled as approved).

### 3. Links and branding

**Links.** `{{doc_url}}` = `<BASE_URL>/paperless/ocr/<paperlessId>` (the details page); `{{approve_url}}` = `<BASE_URL>/paperless/ocr/<paperlessId>/approve`; `{{docs_url}}` = `<BASE_URL>/paperless/queues`. No notice uses `PAPERLESS_UI_URL` any more (it still drives "Open in Paperless" elsewhere). Without `BASE_URL` they fall back to relative paths. **Recipients must be able to sign in to hcs-app with Documents view access** — the owner checks John and Bev before release.

**Branded layout.** Each email is built like hcs-app's other system emails: `emailLayout.renderDocument()` around `notificationService.wrapTemplate({ heading, bodyLines, ctaText, ctaUrl })`, with the company's email header/footer blocks (`resolveBranding`) and the "automated message" line; no unsubscribe footer (fixed role addresses, as alert emails). A plain-text part is still sent, the PDF is still attached, and sending stays on `emailService.sendMail` with the existing retry job (the outbox has no attachments).
- **Heading** (editable). Standard: "Invoice to approve" / "Statement to approve" / "New credit note".
- **Body** (editable plain text). Blank-line-separated blocks become paragraphs; single line breaks are kept; fill-ins are HTML-escaped. Standard: "A new {{document_type}} from {{correspondent}} needs your approval." then Title / Date.
- **Button** (fixed text): "Review and approve" → `{{approve_url}}` on approval requests; "Open the document" → `{{doc_url}}` on the credit note email.

### 4. Wording editor

**Storage.** Optional keys in the `document-notifications` config group; blank = standard wording:

| Notice | Keys |
|---|---|
| Invoice approval request | `NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT`, `_HEADING`, `_BODY` (textarea), `_DISCORD` |
| Statement approval request | `NOTIFY_TPL_STATEMENT_APPROVAL_SUBJECT`, `_HEADING`, `_BODY`, `_DISCORD` |
| Credit note email | `NOTIFY_TPL_CREDIT_NOTE_SUBJECT`, `_HEADING`, `_BODY`, `_DISCORD` |
| Discord only | `NOTIFY_TPL_NEW_DOC_DISCORD`, `NOTIFY_TPL_KASHFLOW_DISCORD`, `NOTIFY_TPL_APPROVED_DISCORD`, `NOTIFY_TPL_REJECTED_DISCORD`, `NOTIFY_TPL_RESEND_DISCORD` |

Resends reuse the approval request's subject, heading and body. `buildMessages()` reads each key, falling back to the standard wording in `KINDS`. Fill-ins: `{{filename}} {{correspondent}} {{document_type}} {{created}} {{doc_url}} {{approve_url}} {{docs_url}} {{sender}} {{approver}} {{reason}}` and the three `*_recipient` names. Unknown fill-ins are left as written; the email still sends.

**Page.** When the group is `document-notifications`, the generic config page draws these keys as a **Wording** card (like the Paperless page's mail-rules extra). Per notice, a folding section with the boxes (standard wording as placeholder text; a "Standard wording" / "Edited" badge), fill-in chips that insert at the cursor, "Go back to the standard wording" (the existing per-key revert), and a preview:
- `POST /admin/config/document-notifications/preview` (admin) takes the unsaved boxes and a chosen document (picker of the last 10 of that type) and returns a standalone HTML page with `PREVIEW_CSP`, shown in an iframe, plus the Discord line and an attachment note. Unknown fill-ins show a ⚠ marker in the preview only.
- `public/js/document-wording.js` re-posts the form to the iframe shortly after typing stops (no inline script).
- Saving is the page's existing Save (values are trimmed).

## Release order

Two pull requests, each a MINOR bump with a CHANGELOG entry:

1. **6.226.0 — Approval step.** §1, §2, §3 with the standard wording. Includes the backfill migration and the stopped/added kinds. Deploy, then the owner checks the invoice and statement approvers' Documents access and watches the first approval requests.
2. **6.227.0 — Wording editor.** §4.

## Tests (builder)

- Classification sets `pending` for the three types only; type change sets/clears it; backfill marks existing documents approved once and is idempotent.
- Queue filters: Needs Approval holds pending and rejected (rejected last); Needs Data Entry and Statements to Review hold approved only; nothing currently queued moves.
- Approve/reject/undo: permissions (approve level, matching recipient, others refused), reason required, compare-and-set, history entries; Complete entry refused when not approved.
- Notices: approval request fires once on classification for each type, to the right recipient, with `approve_url`; `invoice` and `statement` no longer fire; resend repeats; approved/rejected Discord posts; shadow mode sends nothing.
- Links never contain the Paperless UI host.
- Branded HTML: heading, escaped fill-ins, button URL, branding blocks, text part, PDF attached.
- Wording: config overrides and blank fallback; preview route is admin-only and sets the CSP.

## Left to the builder

File layout inside `mongoose/services/paperless/`, the view structure of the preview page (follow `docs/UI-GUIDELINES.md`; reuse the entry screen's viewer partial), exact standard wording beyond what is written above, and copy on the new queue's empty state.
