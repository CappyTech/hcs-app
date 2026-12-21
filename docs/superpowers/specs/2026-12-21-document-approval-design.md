# Document email wording editor — short design

**Date:** 21 December 2026
**Area:** Settings → How things work → Document notifications (`/settings/how-things-work/document-emails`, config group `document-notifications`)

## Why

Since the H8 cutover (21 Dec 2026) hcs-app sends the document emails and Discord posts itself. Their wording is fixed in `mongoose/services/paperless/documentNotifyService.js` (`KINDS`), copied word for word from the Paperless workflows. The owner wants to change that wording without a code release, and see what an email will look like before it goes out.

## Goals

- Edit the subject and body of each document email, and the text of each Discord post, from the Document notifications page.
- See a preview of the finished email and Discord post using a real document, as you type.
- An empty box means the standard wording (today's text), so nothing changes until someone edits it.
- Go back to the standard wording with one click.
- **Links go to hcs-app, not Paperless** (owner, 21 Dec 2026): no email or Discord post links to the Paperless web UI any more.
- **Branded emails** (owner, 21 Dec 2026): the document emails go out in the same branded layout as the rest of hcs-app's emails, not as bare plain text.

## Non-goals

- Who gets the emails, the mode and the Discord link: unchanged, already on this page.
- Writing HTML: the wording is still typed as plain text; the layout does the styling.
- A "send a test to me" button: Resend already does that for the invoice email.
- Per-person choices of channel (the notifyService system): separate, later.

## Anti-goals

- A wording change must never stop an email going out. A broken or unknown fill-in still sends.
- No change to when notices fire or to whom (the one-shot rules in NotificationLog stay as they are).

## Approaches considered

1. **Boxes on the Document notifications page with a live preview — chosen** (owner, 21 Dec 2026, after seeing the mockup). Smallest build that is still pleasant to use; reuses the config store, so "Saved here", revert and the audit of who saved what come for free.
2. A separate Wording page with one notice open at a time and a test-send button. Tidier for lots of text, but more to build; the test button duplicates Resend.
3. Plain boxes, no preview. Quickest, but a typo in a fill-in only shows up in a real email.

## Design

**Storage.** Fourteen new keys in the `document-notifications` config group, all optional; blank = standard wording:

| Notice | Keys |
|---|---|
| Purchase invoice email (on complete entry and on Resend) | `NOTIFY_TPL_INVOICE_SUBJECT`, `NOTIFY_TPL_INVOICE_HEADING`, `NOTIFY_TPL_INVOICE_BODY` (textarea), `NOTIFY_TPL_INVOICE_DISCORD` |
| Invoice re-sent (Discord) | `NOTIFY_TPL_INVOICE_RESEND_DISCORD` |
| Supplier statement email | `NOTIFY_TPL_STATEMENT_SUBJECT`, `NOTIFY_TPL_STATEMENT_HEADING`, `NOTIFY_TPL_STATEMENT_BODY`, `NOTIFY_TPL_STATEMENT_DISCORD` |
| Credit note email | `NOTIFY_TPL_CREDIT_NOTE_SUBJECT`, `NOTIFY_TPL_CREDIT_NOTE_HEADING`, `NOTIFY_TPL_CREDIT_NOTE_BODY`, `NOTIFY_TPL_CREDIT_NOTE_DISCORD` |
| New document (Discord) | `NOTIFY_TPL_NEW_DOC_DISCORD` |
| Added to KashFlow (Discord) | `NOTIFY_TPL_KASHFLOW_DISCORD` |

The Resend email keeps using the invoice email's subject, heading and body, as today.

**Links.** `{{doc_url}}` becomes the document's page in hcs-app, `<BASE_URL>/paperless/ocr/<paperlessId>` (the details page with the PDF viewer; needs the Documents permission at view level), for both emails and Discord posts, whether or not the template is edited. `{{docs_url}}` becomes `<BASE_URL>/paperless/queues`. `PAPERLESS_UI_URL` is no longer used by notifications (it still drives "Open in Paperless" elsewhere). Without `BASE_URL` the link falls back to the relative path, as `doc_url` already does when Paperless's URL is unset. Recipients must be able to sign in to hcs-app and hold Documents view access, or the button lands on an access-denied page: the owner checks this for the three recipient addresses before release.

**Branded layout.** Each document email is built like hcs-app's other system emails: `emailLayout.renderDocument()` around `notificationService.wrapTemplate({ heading, bodyLines, ctaText, ctaUrl })`, with the company's email header and footer blocks (Settings → Emails → look, via `resolveBranding`) and the standard "automated message" line. Nothing personal is added: no unsubscribe footer, because these go to fixed role addresses, not to a person's own notices (the same as alert emails).
- **Heading:** the big green title. Standard: "New purchase invoice" / "New supplier statement" / "New credit note".
- **Body:** typed as plain text; each blank-line-separated block becomes a paragraph, and single line breaks are kept. Fill-ins are escaped, so a supplier name can't inject HTML.
- **Button:** "Open the document", linking to `{{doc_url}}`. Not editable (keeps the box count down).
- **Standard body** (when the box is empty): today's lines minus the bare link and "Document Attached." (the button and the attachment now say those), i.e. "A new purchase invoice has been added to {{sender}}." then Title / Type / Date. The statement and credit-note bodies say "…has been added to {{sender}}." instead of naming the Paperless web address.
- **Plain-text part:** still sent alongside, as today's text, so text-only mail clients get the same content.
- **Attachment:** the PDF is still attached, as now. Sending stays on `emailService.sendMail` and the existing retry job.

**Sending.** `buildMessages()` takes each template from config when set, otherwise from `KINDS` (the standard wording, unchanged). `fill()` and the fill-in values (`placeholders()`) are unchanged: `{{filename}} {{correspondent}} {{document_type}} {{created}} {{doc_url}} {{docs_url}} {{sender}}` plus the three `*_recipient` names. An unknown fill-in is left as written, as today, so the email still sends.

**Page.** The generic config page draws the fourteen keys as a **Wording** card instead of plain fields when the group is `document-notifications` (the same kind of group-specific extra the Paperless page has for mail rules). Per notice, a folding section with:
- the boxes, each showing the standard wording as its placeholder text, and a badge: "Standard wording" or "Edited";
- the fill-ins it can use, as chips that insert at the cursor;
- a preview of the branded email exactly as it will look (header, heading, body, button, footer), plus a note of the attachment and the Discord post, using a recent real document of the right type (a picker of the last 10). A fill-in the preview doesn't know shows a ⚠ marker so typos are caught before saving;
- "Go back to the standard wording" = the existing per-key revert.

The preview is rendered by the server, so it is the real layout: a new admin-only `POST /admin/config/document-notifications/preview` takes the unsaved boxes plus the chosen document and returns a standalone HTML page with `PREVIEW_CSP`, shown in an iframe (as the existing email-type preview does). A small file under `public/js/` (no inline script) re-posts the form to the iframe a moment after typing stops. Saving is the page's existing Save.

**Builder's calls (not discussed with the owner):**
- The preview uses the same `placeholders()` and the same email builder as the sender, so it matches what is sent.
- Sending stays direct (not through the outbox), because the outbox has no attachments and the document emails already have their own retry.
- Saved values are trimmed by the existing save, so leading and trailing blank lines are dropped.
- A textarea starts empty (not pre-filled with the standard text), so an unedited notice keeps following any future change to the standard wording.

## Release

MINOR (new settings and page section): hcs-app 6.225.0, with a CHANGELOG entry. Run `npm run sitemap` for the new preview route. Tests: links point at BASE_URL + `/paperless/ocr/<id>` and never at the Paperless UI; the template override in `buildMessages`, the blank-means-standard rule, the branded HTML (heading, escaped fill-ins, button, branding blocks, PDF still attached, text part kept), and the preview route (admin only, CSP header).
