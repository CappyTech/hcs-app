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

## Non-goals

- Who gets the emails, the mode and the Discord link: unchanged, already on this page.
- HTML or the branded email layout: the emails stay plain text, as today. Moving them onto the branded layout is a separate decision.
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

**Storage.** Eleven new keys in the `document-notifications` config group, all optional; blank = standard wording:

| Notice | Keys |
|---|---|
| Purchase invoice email (on complete entry and on Resend) | `NOTIFY_TPL_INVOICE_SUBJECT`, `NOTIFY_TPL_INVOICE_BODY` (textarea), `NOTIFY_TPL_INVOICE_DISCORD` |
| Invoice re-sent (Discord) | `NOTIFY_TPL_INVOICE_RESEND_DISCORD` |
| Supplier statement email | `NOTIFY_TPL_STATEMENT_SUBJECT`, `NOTIFY_TPL_STATEMENT_BODY`, `NOTIFY_TPL_STATEMENT_DISCORD` |
| Credit note email | `NOTIFY_TPL_CREDIT_NOTE_SUBJECT`, `NOTIFY_TPL_CREDIT_NOTE_BODY`, `NOTIFY_TPL_CREDIT_NOTE_DISCORD` |
| New document (Discord) | `NOTIFY_TPL_NEW_DOC_DISCORD` |
| Added to KashFlow (Discord) | `NOTIFY_TPL_KASHFLOW_DISCORD` |

The Resend email keeps using the invoice email's subject and body, as today.

**Sending.** `buildMessages()` takes each template from config when set, otherwise from `KINDS` (the standard wording, unchanged). `fill()` and the fill-in values (`placeholders()`) are unchanged: `{{filename}} {{correspondent}} {{document_type}} {{created}} {{doc_url}} {{docs_url}} {{sender}}` plus the three `*_recipient` names. An unknown fill-in is left as written, as today, so the email still sends.

**Page.** The generic config page draws the eleven keys as a **Wording** card instead of plain fields when the group is `document-notifications` (the same kind of group-specific extra the Paperless page has for mail rules). Per notice, a folding section with:
- the boxes, each showing the standard wording as its placeholder text, and a badge: "Standard wording" or "Edited";
- the fill-ins it can use, as chips that insert at the cursor;
- a preview of subject, body, a note of the attachment, and the Discord post, using a recent real document of the right type (a picker of the last 10). A fill-in the preview doesn't know shows a ⚠ marker so typos are caught before saving;
- "Go back to the standard wording" = the existing per-key revert.

The preview runs in the browser from a separate file under `public/js/` (no inline script), with the documents' fill-in values given to it as JSON by the controller. Saving is the page's existing Save.

**Builder's calls (not discussed with the owner):**
- The values come from the same `placeholders()` the sender uses, so the preview matches what is sent.
- Saved values are trimmed by the existing save, so leading and trailing blank lines are dropped.
- A textarea starts empty (not pre-filled with the standard text), so an unedited notice keeps following any future change to the standard wording.

## Release

MINOR (new settings and page section): hcs-app 6.225.0, with a CHANGELOG entry. Tests: the template override in `buildMessages`, the blank-means-standard rule, and the controller giving the preview its documents.
