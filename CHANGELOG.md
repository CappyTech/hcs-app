# Changelog

All notable changes to hcs-app will be documented here. Format follows [Keep a Changelog](https://keepachangelog.com/). Versioning follows [Semantic Versioning](https://semver.org/).

## [6.231.3] - 2026-12-29

### Fixed
- The KashFlow draft reads a line's VAT as a percentage only, never as an amount in pounds. It used to guess, and on some line totals guessed wrong: 20% on a line of about £364 to £444 came out as 5%, and on a line of £4,000 or more as 0%, so the draft said the lines didn't add up and refused a correct invoice. A line VAT that isn't 0, 5 or 20 is now left out, so the draft asks for it to be corrected.

## [6.231.2] - 2026-12-29

### Fixed
- The entry screen warns when lines have no VAT % and the invoice charges VAT that the lines leave out, and names the lines. Before, a blank VAT % switched the VAT check off, so an entry could be saved and completed without a warning and was only refused on the KashFlow draft.

## [6.231.1] - 2026-12-29

### Fixed
- A brief failure to look up the Paperless address (DNS) no longer fails a background job and sends an alert. The lookup is tried up to three more times, waiting about 10 seconds in all. A longer outage still fails and alerts, and an address that doesn't exist still fails at once.

## [6.231.0] - 2026-12-29

### Added
- hcs-app can be told when a document changes in Paperless, not only when one is added. Taking the "original/multiple invoice one pdf" tag off a split copy then puts it in Needs Approval within seconds instead of at the next 15-minute refresh. It needs one new workflow in Paperless, "hcs-app: Document updated", added after this version is live (PAPERLESS-MIGRATION.md, section 0b).

### Changed
- The Paperless webhook announces a document as new only if it was added to Paperless in the last 48 hours (`PAPERLESS_RECONCILE_LOOKBACK_HOURS`), as the 15-minute refresh already does. A change to an older document no longer counts as a new one.
- A supplier statement that has been reviewed keeps the KashFlow comparison its reviewer saw when the document changes in Paperless.

## [6.230.0] - 2026-12-22

### Added
- The Email hub's figures include the document emails: waiting, sent in the last 24 hours and 7 days, gave up and why. "Document emails (Paperless)" has its own row in the type table, linking to its wording and recipients. Try again and Cancel old ones still cover only the other emails, and the page says so when a document email has given up.

## [6.229.0] - 2026-12-22

### Added
- The Email outbox lists the document emails (invoice and statement approval requests, credit notes) with everything else: who each went to, the subject, whether it was sent, is being retried or gave up, and a link to the document. The status counts include them, and "Document emails (Paperless)" is in the Type filter. A document email with nobody set to receive it shows under Gave up.
- A When column on the Email outbox.

### Changed
- The subject of each document email is recorded when it is sent. Older ones show the kind of email and the document's name instead. How document emails are sent and retried has not changed.

## [6.228.1] - 2026-12-21

### Fixed
- Going back to the standard wording now says so in plain words ("Invoice approval request: subject is back to the standard wording.") instead of naming the setting's internal key.
- Settings → How things work names the page "Document emails and their wording" and describes the approval emails, rather than emails sent once a document has been processed.
- Wording that comes from the server's settings file is marked "Set on the server", without a Go back button that couldn't change it.
- The wording preview loads once when the page opens, not twice.
- A message box saved with exactly the standard wording no longer shows as Edited because of how browsers send line breaks.

## [6.228.0] - 2026-12-21

### Added
- Wording for the document emails and Discord posts on Settings → Document notifications. Each approval request, the credit note email and each Discord post has its own boxes (subject, heading, message, Discord post), with the standard wording shown in grey, buttons to add fill-ins like {{filename}}, an Edited badge and "Go back to the standard wording".
- A preview beside the boxes that shows the unsaved wording on a recent document or a made-up one, as the email would arrive, with who it goes to, the attachment and the Discord post. A fill-in that doesn't exist is marked ⚠ there. Nothing is sent.

### Changed
- The help on the Document notifications page now describes the approval emails rather than the emails sent after data entry and review.
- A Discord post longer than Discord allows is cut short instead of failing.

## [6.227.1] - 2026-12-21

### Removed
- The registered office and "Registered in" wording added to the website footer in 6.226.0. The footer is back to VAT and company number only. Every email still ends with the company's legal details.

## [6.227.0] - 2026-12-21

### Added
- Approval step for purchase invoices, subcontractor invoices and supplier statements: a Needs Approval queue and an approval page with Approve and Reject (with a reason). Rejected documents stay in Needs Approval, flagged, until approved or deleted in Paperless.
- Branded approval emails, sent when a document arrives, with a Review and approve button; approvals and rejections are posted to Discord.

### Changed
- Data entry, credit-note flagging, Not for KashFlow, matching, sending to KashFlow and statement review wait until the document is approved. Existing documents count as approved.
- Document emails and Discord posts link to hcs-app instead of the Paperless web UI, and the document emails use the branded layout.
- The invoice email after data entry and the statement email after review are replaced by the approval request; Resend re-sends the approval request.
- An invoice that was excluded when it arrived (original/multiple, manually added, Not for KashFlow) is sent for approval once the exclusion is removed. Rejection reasons are limited to 500 characters, Discord posts no longer ping anyone, and Resend says when no email went out because no recipient is set.

## [6.226.0] - 2026-12-21

### Added
- **Every email carries the company's legal details.** UK company law (Companies Act 2006 s.82 and the Trading Disclosures Regulations 2015) requires the registered name, where the company is registered, its company number and its registered office on every business email. The email shell (`emailLayout.renderDocument`) now ends every message with one line built from the Organisation settings, for example "Example LTD is registered in England and Wales, company number 01234567. Registered office: 1 Example Street, Town, AB1 2CD." It is part of the shell, not the admin-edited branded footer, so no notification type can opt out and no sender can miss it: alerts, password resets, email checks, document notices and project alerts, which skip the branded footer, get it too. The plain-text part gets the same line (`withLegalText`), once, so an outbox replay doesn't repeat it. A fresh install with no company name shows nothing.
- **Registered office address** (`COMPANY_REGISTERED_OFFICE`) and **Registered in** (`COMPANY_REGISTERED_IN`: England and Wales, Scotland or Northern Ireland) on Settings → Your company → Company details. Unset, the registered office uses the postal address, and where the company is registered is worked out from the company number (SC… Scotland, NI… Northern Ireland, anything else England and Wales); with no number it is left out rather than guessed.

### Changed
- The website footer now says where the company is registered next to its company number, and shows the registered office, as the same law requires on a company's website.

## [6.225.0] - 2026-12-21

### Added
- **Public `GET /health` for an outside uptime monitor.** Answers `{ "status": "ok" | "degraded", "checks": { ... } }` with only booleans and counts: database connections up, job scheduler started, how many jobs' last run failed, how many are stuck, and whether the notification outbox is behind (an item due more than `ALERT_OUTBOX_LATE_MINUTES`, default 30, still pending). It answers 503 only when the app itself is down or wedged (a database down, the scheduler not started, a job stuck, or the outbox behind); a job whose last run failed is counted but stays 200, because it raises its own alert and a monitor shouldn't page for a one-off feed error. No job names, hosts, versions or error text. Answered before the request blocklist, session and rate limiter, and cached for 30 seconds. `/healthz` is unchanged (loopback only, used by the Docker healthcheck).
- **Licence alerts** (`alert-licence`, on Settings → System → Alerts): sent once when the licence runs out within 30 days, once when it has run out and is in its grace period, and once when the system becomes read-only. A new `licence-alerts` job checks every 6 hours and saves the last stage sent, so a restart never repeats one; a renewed licence starts again. Nothing is sent where licensing is off.
- Alert thresholds `ALERT_OUTBOX_LATE_MINUTES` (default 30) and `ALERT_STAFFOLOGY_STALE_HOURS` (default 24).

### Fixed
- **A hung background job now alerts.** A run still going after 3× its interval (at least 15 minutes, at most 6 hours) counts as a failure once, raising the usual "background job failing" alert, and as stuck on `/health`; when it finally finishes the alert says it recovered. A one-minute watchdog catches it even for daily jobs.
- **Jobs that reported ok while failing now fail and alert:** `licence-check-in` when hcs-control is set up but can't be reached (the Licence page note is kept); `paperless-mail-rules` and `bank-statement-grab` when Paperless is set up but can't be read; `session-cleanup` on a database error; `staffology-rate-sync` in Staffology payroll mode when the copy of Staffology is missing, empty or not refreshed for `ALERT_STAFFOLOGY_STALE_HOURS` (rates are still copied first). Where the feature isn't set up, the module is off or the app isn't in Staffology mode, they still skip quietly.

## [6.224.0] - 2026-12-21

### Added
- The tabs header style has the same search box as the other styles (beside the tabs on wide screens, a Search tab below that), and the sidebar style gets the search icon on narrow screens like the rest.
- An overview area button can be shown by permission group (`permission: { group, level }`), for pages such as Settings that are guarded by a group rather than a route rule.
- Tests that render every header style for every primary role and job role and check each link against `docs/sitemap.json`. A header link with no page behind it, or one the person's own roles would be refused at, fails `npm test`. Further tests check that a department given to one person opens its link, that no two header items share an icon, and that each overview button is guarded by the page it opens.

### Changed
- The header's "Accountant" item is now "Bank reconciliation", the name of the page it opens, with the bank icon, so it no longer shares an icon with Projects.
- The tabs style says "Saved views" and shows the person's name on the account link, as the other styles do.

### Fixed
- A department given to one person on their account now opens that department's page. Before, the header showed the link but the page answered 403. The accountant portal's guard is now the department check alone; it lets in the same roles as before.
- The Admin overview's Settings button is shown to whoever can open Settings (System view), not only to those who can open the old `/admin/config` address.

## [6.223.7] - 2026-12-21

### Fixed
- **Invoice lines with two column headings printed as one piece of text.** A heading like "Price/Rate VAT %" spanning the price and VAT columns left every line without a price or VAT rate. The reader now splits it into the two columns. A description that ends with its own quantity and price again ("… 2 £12.50") loses that repeat. Reader version 18, so documents already read are read again.

## [6.223.6] - 2026-12-21

### Changed
- Holiday notice: a failed dismiss is shown on the page under the button instead of in a browser pop-up.

## [6.223.5] - 2026-12-21

### Fixed
- "Dismiss Holiday Notice" did nothing: the button sent no CSRF token, the holiday check answered the dismiss request with the notice instead of letting it reach its route, and bank holidays had no id to record the dismissal against. All three fixed; the page reloads without the notice once dismissed.

## [6.223.4] - 2026-12-21

### Fixed
- Holiday notice showed "Invalid date" for the period and return day: it re-read the holiday's dates, which already come as words ("21st December 2026"), as dates. It now prints them as they are, and the holiday service gives the day you're back as well.

## [6.223.3] - 2026-12-18

### Fixed
- Calendar month view: sites running through a day are shown as one "N sites running" line (opening that day's sites) instead of filling the day; a site still shows by name on the day it starts and the day it ends. People are listed above sites, fleet and due dates. Week and day views still list every running site.

## [6.223.2] - 2026-12-18

### Fixed
- Calendar: a site with no end date shows on every day until it is marked Completed, instead of only on its start day.
- Calendar: Away bars come first in a month-view day, so a busy day never hides them under "+n more".
- Calendar: a pending holiday request no longer hides the Away bar for days the person is already off.
- Page search offers the Calendar only to people the page lets in (one shared rule), so a leftover job role no longer shows a link that refuses.

### Changed
- Calendar: each permission check runs once per page instead of several times.

## [6.223.1] - 2026-12-18

### Fixed
- Calendar week view: a workday with no site now says "Work" in the person's own row instead of repeating their name.

## [6.223.0] - 2026-12-18

### Added
- Company calendar at `/calendar` (Calendar icon in the header, and in page search): month, week and day views of holidays, absences, family leave, company holidays, attendance, site assignments, site dates, vehicle bookings and due dates (MOT, insurance, road tax, service, training and induction expiry, reviews, health checks, RAMS and policy reviews, GDPR deadlines, tasks). One page for everyone; each record is read through `scopeQuery`, so a person only sees what they could already open. Sources are listed in `mongoose/config/calendarSourcesConfig.js`.
- "Away" on the calendar: where someone may see a person but not their leave, the leave shows as a grey Away bar with no reason, type or link. Roles that see attendance for everyone see everyone; Site Managers and Supervisors see people assigned to their sites, only in those weeks; employees, subcontractors, accountants and auditors see no Away for others. Attendance marked holiday, sick, leave or off shows as Away unless the viewer may read that leave.
- Company holidays show on the calendar to everyone who works the days (not clients, HMRC, accountants or auditors).

### Security
- The calendar refuses dates outside 1970–2100 and never builds more than six weeks of days, so a crafted `?date=` cannot hang the server.

## [6.222.0] - 2026-12-18

### Added
- Alerts: Settings → System → Alerts (`/settings/system/alerts`). Security and system events become alerts, sent to shared destinations (a Discord channel webhook, an email inbox, a phone number by text, or a generic https webhook) and to admins who turn them on for themselves on their notifications page. Each destination has a "Send test" button, a minimum seriousness and an optional 07:00 daily summary; each alert type can be switched off or sent only to chosen destinations. History at `/settings/system/alerts/history`.
- First alerts: account locked, many failed sign-ins from one internet address (default 10 in 10 minutes), sign-in from an address the account hasn't used in 90 days, two-factor sign-in removed, admin role given, sync dashboard sign-in refused, and a background job failing (once per failing streak, a reminder every 6 hours, and "recovered").
- Repeats of an alert within 15 minutes are counted on one alert and reported as one "N more" message when the time is up, so a password-guessing run doesn't flood Discord or cost a text per attempt.
- Alert thresholds (`/settings/system/alert-thresholds`): `ALERT_COOLDOWN_MINUTES`, `ALERT_BURST_COUNT`, `ALERT_BURST_MINUTES`, `ALERT_NEW_IP_DAYS`, `ALERT_JOB_REMINDER_HOURS`, all optional with the defaults above.
- Background jobs `alert-sweep` (every minute) and `alert-digest` (hourly, sends at 07:00 London).

### Changed
- The notification outbox also delivers `discord` and `webhook` rows, with the same retry and backoff; a Discord rate limit waits as long as Discord asks without using up an attempt.
- Security events gain two indexes (failed sign-ins per address; a person's sign-ins per address).

### Security
- Webhook addresses and signing secrets are stored encrypted, never shown again on the page, and never logged; outbox rows hold the destination's id, not its address.
- Nothing sent to a shared destination carries an email address or phone number, and an unknown account is never named by what was typed. Discord markdown in alert text is escaped.
- Sign-ins from a private or hidden address skip the failed sign-in and new address checks, with a daily warning in the log, so a proxy that hides client addresses can't make everyone look like one attacker.

## [6.221.0] - 2026-12-18

### Added
- Company holiday calendar (`/holidaycustoms/calendar`): two months at a time, a tick box per day. Tick the days the company is closed, untick any that are not, give new days a title, and save. Bank holidays (England and Wales) show on their days. Unticking archives the day, so it can be restored from the list's Archived view.
- Add company holidays as a From–To run: `/holidaycustoms/new` (the list's New button) now takes a title, a first and last day, and an option to leave out weekends, and saves one company holiday per day. Days that already have one are left as they are; at most 62 days at a time. Editing one day still uses the record's own edit page.
- `companyHolidayService` (runs of days, month layout, saving the calendar) and its tests.

### Changed
- The Company Holidays list has a Calendar button and lists the newest day first (it was sorted by title, which mixed a shutdown's days).
- holidayCustom's CRUD config hands `create` to `companyHolidayRoutes` (`customRoutes: ['create']`).

## [6.220.5] - 2026-12-18

### Changed
- Company holidays now come only from the Company Holidays list (`INTERNAL.holidayCustom`). `holidayService` no longer keeps its own hard-coded copy (the 2024 Christmas shutdown, now entered in the list as one record per day). The holiday notice (`isDateHoliday`) and the home page's next holiday (`getNextHoliday`) read the list, and join next-door days with the same title into one run, so a shutdown entered day by day shows as "21st December to 5th January" and one dismissal covers all of it.

### Removed
- `holidayService.addCustomHoliday`, `removeCustomHoliday`, `getCustomHolidays` and `isTodayHoliday`: unused, and only worked on the in-memory copy.

## [6.220.4] - 2026-12-18

### Fixed
- The Holiday overview (`/overview/holiday`) links to every list filed under it again: Holiday requests, Holiday records, Bank holidays and Company holidays. Since the page became generated (6.64.0), Company holidays had no link anywhere on it and could only be reached by search or the site map. Generated overviews now show a "Lists in …" row of links to the nodes filed under them, each shown only to people who may open it (`overviewEngine.childLinks`).

## [6.220.3] - 2026-12-18

### Added
- `docs/CIS300-HMRC-SUBMISSION.md`: how hcs-app could file the CIS300 monthly return to HMRC itself. Covers the one route open to in-house software (XML through the Transaction Engine), what to ask HMRC for first, what the return and its IRmark contain, the submit, poll and delete steps, testing, what the app already has and lacks, and a build in steps. Research and proposal only; no behaviour changes.

## [6.220.2] - 2026-12-16

### Fixed
- **Learning: "Open the job" shows which link to press.** Its "Go to this step" link opens the Job Register list, which highlighted nothing, so pressing it seemed to do nothing. On the list, each job's number (or Enquiry) in the Job column is now highlighted, and the step says to open the job from there. The config test now fails when a step's link opens a different page from the step itself and nothing there is highlighted.

## [6.220.1] - 2026-12-16

### Fixed
- **Learning: every step now highlights something.** A step whose page needs a particular record (mark the job won, use the job folder, read a statement's comparison) had no link to it and highlighted nothing on the page before. Now, on the page it's reached from, the guide highlights the way in (Edit job or Files on the job page, the statements list on the queue) and says to start there. The job folder step highlights the upload and new-folder bar, and both workbook import steps highlight the upload form. A test fails if a step has no targets, or has no link and no way in.
- **Learning tips no longer land inside a table or list.** A tip whose target sits in a table cell (the weekly sheet's copy-day button) was put in the cell, stretching the whole row and column. Those tips now show in the guide box.

## [6.220.0] - 2026-12-16

### Added
- **Split later quotes** (Job Register → Tools, admin). It lists every won job with a quote dated after the job, and on **Split** moves each such quote off its job onto a new entry of its own: same site and client, the quote's own description, and a note saying which job it came from. The job keeps its project number, attendance, site, OneDrive folder and invoices, and nothing is sent to KashFlow or OneDrive. If a new entry can't be made, the quote goes back on its job. The red "dated after the job" note on the register links to it.

## [6.219.2] - 2026-12-16

### Fixed
- **Job Register import no longer joins a quote to a job just because they share an address.** An address can have several jobs and quotes, and each workbook row is its own. A quote is matched to a job only if it's dated on or before the job; a later quote at the same address is never matched or even offered. The "same site, different value" suggestions are still offered on the check page but none is ticked to begin with.
- **The register points out quotes already joined by mistake.** A won job with a quote dated after the job shows a red note in the KashFlow column ("Quote N is dated after the job: another job at this address?") so it can be taken off and added as its own job. Nothing is changed automatically.

## [6.219.1] - 2026-12-16

### Fixed
- **A Site Manager can approve, reject and mark days not attended on their sites again.** The buttons on the daily page posted to `/attendance/<id>/approve`, `/reject` and `/not-attended`, but the app-wide route check matched those to the Attendance dashboard's entry, which lists only employees and subcontractors, so someone who held only the Site Manager job role was refused before the approval rules ran. "Approve selected" and "Approve all" on the attendance list had the same problem. Each action now has its own entry, reached through Site Ops approve (for a Site Manager, on their own sites only, as the approval service already checks). The two-stage approval (Site Manager for the site, then a Contracts Manager) works for them as designed.
- **The route check understands `:id` segments.** An entry such as `/attendance/:uuid/approve` now covers `/attendance/<id>/approve`. Before, the 31 entries written this way never matched anything. All but one already matched what applied by prefix; the Staffology payslip page now also joins the Payroll group's pages, so directors and Payroll/HR keep the access its own guard gives them.

### Changed
- **Learning: weekly attendance has a "Approve the days on your sites" step** on the daily page, for Site Managers (and anyone who approves attendance), covering approving and marking days not attended. Confirming a day is now only about your own day, and the weekly-flow approval says it is the final one.
- The permission tests now also check every job role with no primary role, which is how this was missed: with `employee` as the primary role, the dashboard entry let the test users through.

## [6.219.0] - 2026-12-15

### Added
- **Learn the app job by job at `/learning`.** Jobs are grouped by area, starting with three: doing the weekly attendance, running a job through the Job Register, and checking a supplier statement. Each step is tied to a real page in the app, and a test checks every step against the site map and the page's markers. People see the jobs their roles can do; steps done by someone else are shown with who does them.
- **Learning mode, per person (off by default).** When it is on, a guide box follows the person through a job on the pages themselves, highlights the part of the page each step is about, and shows one-off tips they can dismiss. People switch it on from **Learn by job** on Help; admins can switch it on or off for someone on their user page. With it off, pages load nothing extra.

### Fixed
- **The site map now lists the job roles let in by permission-group, model and department guards,** not only those named in a route's role list.

## [6.218.0] - 2026-12-15

### Added
- **"No invoice yet" in the Job Register's KashFlow column.** A won or completed job that KashFlow has no invoice for now says so under its project and quotes, so the column covers invoicing too. It isn't shown once the job has an invoice, a quote of it is seen to have become one, or KashFlow has an invoice on the job's project that isn't on the job yet (that one is already listed in red). The legend explains it.

## [6.217.0] - 2026-12-15

### Changed
- **The Job Register shows one tax year at a time, starting on this one.** The tax years are pages along the top of the list (each with its job count, plus **All years**). Opening `/job-register` shows the current tax year; `?year=all` shows every year, including jobs with no date.
- **Year, stage, client and search are one panel above the list,** ending with a line that says what's shown ("Showing N jobs: tax year 2026/27 · Won") and that the totals and list are for those jobs. The Filter button is now **Show jobs**.
- **Header tools in one menu.** Import workbook, Make missing sites, Link OneDrive folders and Make OneDrive folders sit in a **Tools** menu beside Add a job, instead of four buttons across the top. Same actions, same admin-only and OneDrive-on rules.
- The "clients typed in" warning moved to the bottom of the page.
- **Add a job opens as a pop-up** over the register instead of a card at the bottom. It stays open after **Next** fills a number, and a save that fails comes back with it open. Pages can now open a modal from the address (`data-modal-open-on-hash`, e.g. `/job-register#add`); closing it drops the hash.

## [6.216.0] - 2026-12-15

### Fixed
- **Payments on invoice and purchase pages show the method's name.** The Method column showed KashFlow's bare Id for the payment method. hcs-sync 0.25.0 now copies KashFlow's sales and purchase payment-method lists into REST (`paymentmethods`, `@cappytech/hcs-schemas` 3.5.0). The payments card looks each line's Method up in the record's own list. An Id that isn't in the list yet shows "Unknown method", never the number.

### Added
- A read-only **Payment Methods** list at `/paymentmethods` (finance; admin and accountant), like Quote Categories.

## [6.215.1] - 2026-12-15

### Fixed
- **Job page: Edit on a quote or invoice now puts keyboard focus in its modal.** The Edit links ended in `#quotes` / `#invoices`, and the browser's jump to that section after the page loaded took focus back out of the modal.

## [6.215.0] - 2026-12-15

### Added
- **A Files page for each job** (`/job-register/<job>/files`), so a job's OneDrive folder is worked on from inside the app, without going to OneDrive. It lists what is in the job's folder, folders first, and opens subfolders with a trail back up. People who read the Job Register can open and download files; PDFs, pictures and plain text open in the browser, Word and Excel files have an Office button that opens them in Microsoft 365. People who edit the register can also upload files (up to 10 at a time, 50 MB each; a name already there gets a number added rather than replacing it), make folders, and rename, move and delete files and folders. Deleting puts the item in OneDrive's recycle bin for 93 days. Everything stays inside the job's own folder: an item from anywhere else in the drive is refused. Each change is a security event (`onedrive_file_uploaded`, `onedrive_folder_created`, `onedrive_item_renamed`, `onedrive_item_moved`, `onedrive_item_deleted`).

### Changed
- The job page's OneDrive folder link is now a **Files** button that opens the Files page, instead of a link out to OneDrive.

## [6.214.1] - 2026-12-15

### Changed
- **Job page: adding or editing a quote or invoice now opens in a modal** instead of a form card always shown under each table. Add quote / Add invoice open an empty one; Edit on a row opens that one's modal (Cancel or the close button goes back to the job). A server-rendered modal can now start open with `data-modal-open-on-load` (`ui-helpers.js`).

## [6.214.0] - 2026-12-15

### Changed
- **Buttons mean one thing.** Green is the page's main action, red is for deleting or other destructive steps, and every other button is the plain bordered one. The blue, indigo, purple, teal, amber, grey and other coloured buttons across bank, payroll, CIS, Paperless, overviews, health and safety, attendance, settings and admin pages, and on the shared list, form and record pages, now follow this. They come from three classes in the stylesheet (`hcs-btn-primary`, `hcs-btn-danger`, `hcs-btn-secondary`, plus `hcs-btn-sm`), so they are the same height and shape everywhere.
- **One card style.** Every page-level box is the same white card with rounded corners and a light shadow (`hcs-card`), in place of the mix of heavy shadows and smaller corners. The coloured strips across the top of cards are gone, except on the sign-in screens. Modals, menus and pop-ups keep their deeper shadow.
- **The UI component board** (Settings › System › UI component board) opens with the rules for page headers, width, buttons and cards, and its button and card examples use the shared classes.
- Extra buttons in a list page's header ("Edit CIS Details", "Open the settings page") are plain buttons now; the green New button stays the main action.

### Fixed
- The summary tiles on the Deleted items page had a broken class attribute that printed stray characters into the page.

### Added
- A test fails if a view gives a button a colour other than green, red or the plain style, puts a coloured strip across a card, or gives a page card a heavy shadow.

## [6.213.0] - 2026-12-15

### Changed
- **Every page has the same header.** Each page now opens with one shared header (`partials/_page-header.ejs`): a breadcrumb, the title, one line on what the page is for, and the page's buttons on the right. Older pages that had a small, centred, extra-large or boxed-in title (bank, CIS, payroll, Paperless, company documents, admin and settings pages, the website editor, daily attendance and others), and the shared list, form, delete, upload and record pages, all use it. The old green strip across the top of cards that held a title is gone.
- **The CIS return page is redone.** Its title says which return it is, for example "CIS return — month 9 (6 Dec 2026 – 5 Jan 2027)", with the tax year under it and small Month 8 / Month 10 buttons beside it, in place of the big green buttons and the "9, 2026" heading. The figures, subcontractor table, purchases and submission-date forms are unchanged, laid out in the standard cards.
- **One page width rule.** Pages are the standard width (as the overviews are), a wide table gets more room, and a page that is just one form is narrower. The Layout width in Account Settings still widens or narrows them.
- **Breadcrumbs everywhere.** A page without its own trail shows Home › the menu area it is under. Settings pages show Settings › area, then the page they were opened from (for example Email hub › Email outbox), which brings back the links to the parent page that some settings pages had lost.
- A test now fails if a page writes its own title instead of using the shared header (sign-in screens, error screens and printed documents are listed as exceptions).

## [6.212.0] - 2026-12-15

### Added
- **Changing a OneDrive folder name renames the folders already there.** Saving a new quotes, live jobs, Completed or Cancelled folder name in the OneDrive settings (or reverting one) now renames the matching folders in OneDrive to the new name, keeping the year and everything inside, so nobody has to rename them by hand. Job folders stay linked, since jobs keep them by id. A folder whose new name is already taken is left alone and the page says so. Nothing is renamed when the owner or top folder changes in the same save. Each rename is an `onedrive_folder_renamed` security event (step `settings`).

## [6.211.1] - 2026-12-15

### Fixed
- **OneDrive live jobs folder default back to "1.1 LIVE JOBS {year}".** 6.210.1 changed it to "1.1 QUOTES {year}" by mistake; won jobs' year folders are the live jobs folders, not quotes.

## [6.211.0] - 2026-12-15

### Changed
- **Make OneDrive folders now makes cancelled jobs' folders too**, instead of skipping them. Each goes in the Cancelled folder of its year: inside the live jobs folder for the year it was won if it has a project number, otherwise inside the quotes folder for its quote's year. The `cancelled` count in the `onedrive_folders_bulk_made` event now says how many of the folders made were for cancelled jobs. Cancelling a job that has no folder still doesn't make one.

## [6.210.1] - 2026-12-15

### Fixed
- **OneDrive live jobs folder default.** Left blank, the live jobs folder name now defaults to "1.1 QUOTES {year}", the company's own naming for won jobs, instead of "1.1 LIVE JOBS {year}". A saved setting is unchanged.

## [6.210.0] - 2026-12-15

### Added
- **Make OneDrive folders on the Job Register (admins).** One button gives every job without a OneDrive folder one. It first reads the whole folder structure once and links any job whose folder is already there (as Link OneDrive folders does), then makes the rest where each job's stage puts it, named "<number> <site>": quotes in that year's quotes folder, won jobs in the live jobs folder for the year they were won, completed and invoiced jobs in its Completed Jobs. Cancelled jobs are skipped, and jobs that already have a folder are left alone; nothing is moved or renamed. A job won with no won date, or a quote with no date, goes under this year's folder.
- It runs in the background, as it can take minutes: the page says it has started, and a second press while it runs says so. One job failing is recorded and the rest carry on; three failures in a row stop it. When it finishes, an `onedrive_folders_bulk_made` security event says how many were linked, made, skipped and failed, alongside the usual event for each folder made.

## [6.209.0] - 2026-12-14

### Changed
- **Fewer repeat emails.** The same unfinished item was emailed every day until it was done. Now:
- **Task reminders** go out only when something is new: a task due in the next 24 hours, or one that went overdue in the last 24. A task overdue for longer is not listed again every day. The Monday reminder lists every overdue task, and on other days an email that goes out anyway says how many older overdue tasks there are. A day with nothing new sends no task reminder.
- **Policy reviews** email admins only when a policy comes into its warning window or reaches its review date, plus a Monday email listing every policy still due. Before, the same list went out every day.
- **HR, fleet and Health & Safety alerts** no longer email everyone (or, for H&S, the card holder again) when a still-open reminder is only copied to someone newly given the role. They still email when a reminder is new, escalates (expiring → expired) or, for HR records, opens again.

## [6.208.2] - 2026-12-14

### Fixed
- **An HR reminder could be ticked off without the work being done, and then never came back.** HR record reminders (written statement of terms, fit note, return-to-work, probation and other reviews, hearings, overdue checklists) say "this task closes itself" once the record is updated, but they still had a Mark done button. Ticking one closed every copy and the job then treated it as dealt with for good, even though the record still needed updating. The written statement reminder for a new starter was closed this way on 14 December with no issued date recorded.
- These reminders no longer offer Mark done on the home page, in What needs me, or in the task list; they show "Closes itself" and the link to the record instead. Completing one some other way is refused with a message saying to update the record.
- A reminder of this kind that was ticked by hand before this change opens again on the next HR records run while the record still needs it, and is in that day's HR email. A written statement reminder ticked by hand stays raised past the 90-day new-starter window, as an open one does.
- Other system reminders (vehicle MOT, insurance and road tax; contract and right-to-work dates; training and H&S) are unchanged: ticking one still means "dealt with".

## [6.208.1] - 2026-12-14

### Changed
- On an employee's Right to work section, "Expiry date" is now "Right to work expires (leave blank if unlimited)". The date is when the person's permission to work ends and a follow-up check is due (a visa, eVisa or share code), not when the document runs out. Leave it blank for a British or Irish passport: that right has no end date, and an expired British passport still counts.

## [6.208.0] - 2026-12-11

### Added
- Weekly attendance has a fifth step in Staffology mode, "Changes to make in Staffology". A new pay run arrives in Staffology filled in with each person's defaults; this step lists only the people whose attendance says otherwise, with the figure to change to. Someone paid by the hour is compared in hours, someone paid by the day in days, over the pay period's own dates (shown in the heading), not the week on the page. A week shows the one pay period that ends in it; once that run is closed the step says so and lists nothing. Planned, pending and site-approved days count as well as approved ones, and a row says how many of its days are not sorted yet.
- The rows: change hours, change days, rate differs, no attendance recorded, has attendance but is not in the run. Where a figure cannot be trusted the row says "check by hand" and suggests nothing: leave in the period (the days are listed; approved holiday requests, sickness records and family leave count as well as attendance marked as leave), no hours or days set in Staffology, a day with no hours recorded, more than one entry for a person, or a person not linked to an hcs-app employee. When the period includes a bank holiday or company day, differences are shown to check, not as changes to make, because attendance does not say how that day is paid. Salaried people are not listed. Someone whose run agrees with attendance is not listed, and an empty list says so.
- Before the run is opened, the same list is worked out against each person's Staffology defaults for the next pay period, so it is ready on the day.
- "Pull from Staffology" on that step asks hcs-sync to sync Staffology now and waits, so the list reflects the run as it stands. Payroll edit, admin and accountant. The step itself is shown to payroll view, admin and accountant only, since it shows hours and rates. Each pull is written to the audit log. When it cannot be done the page says why: already syncing, still running, hcs-sync not reached or needing an update, key not accepted, Staffology not set up.
- Nothing is stored and nothing is written to Staffology. Weekly pay schedules only.
- Needs hcs-sync 0.24.0 for the pull and for the defaults (the list before the run is opened says "check by hand" for anyone whose default has not been copied yet).

## [6.207.1] - 2026-12-11

### Fixed
- **hcs-sync could not be reached when its address was saved without `https://`.** An address such as `sync.example.com` in Settings (hcs-sync base URL) is not a URL on its own, so every request to hcs-sync failed before it was sent: "Pull live from KashFlow" said hcs-sync could not be reached, and the per-item re-sync failed the same way. A bare host is now taken as `https://`.
- An address that is still not a web address now says so, rather than "could not be reached".

## [6.207.0] - 2026-12-11

### Added
- **Pull live from KashFlow on the bank pages.** A button on the bank overview (every account) and on each account page (that account) fetches the bank lines dated in the last 60 days now, instead of waiting for the next scheduled sync. The page reloads with a line saying how many were pulled and how many are new.
- A pull only adds and updates lines. It never hides one: lines deleted in KashFlow still clear on the next scheduled sync. Nothing is written to KashFlow.
- Plain messages when it cannot run: hcs-sync is busy with a sync, is still pulling after 45 seconds, has not been updated yet, cannot be reached, does not accept this app's key, or is not set up.
- Under the button, "Last pulled live" with the time and who pressed it. Each pull is also written to the audit log.
- Needs hcs-sync 0.23.0 or later (`POST /api/bank/pull`).
## [6.206.1] - 2026-12-11

### Fixed
- **The Record menu on a record page was cut off after its first item.** The header card clipped anything that dropped below it, so on an employee only "Record sickness" could be seen. The menu now opens in full over the cards below.

## [6.206.0] - 2026-12-11

### Added
- **Pay runs checked against the KashFlow bank** (payroll run in Staffology). For each closed pay run hcs-app works out the wage line KashFlow should hold (what the staff took home, on the payment date) and looks for it in the bank lines.
- **A "Bank line" column on the pay runs page.** It says Found (with a link to the line), Found in parts, how much a line is short or over (and whose pay it is, when the gap is exactly one person's pay), Not in KashFlow, or Not entered yet.
- **A warning on the payroll dashboard** when closed pay runs have no matching wage line, and a **"Payroll lines" panel on the bank page** listing them with the date and amount to enter. The panel is only for people who may also open the payroll dashboard.
- **A line in "What needs me" on the home page** for each pay run whose wages are not in KashFlow or are there at a different amount.
- A missing or different line warns from 3 days after the payment date, for runs paid in the last 90 days. One bank line is never counted for two pay runs.
- Worked out each time from the synced data: nothing is stored, and nothing is written to Staffology or KashFlow.

## [6.205.0] - 2026-12-11

### Added
- **Short start forms for HR records.** Recording sickness asks for the person, first day off, reason and whether it is work-related. Family leave asks for person, type, from and expected back. Opening a case asks for person, type, date raised and summary. Reviews and health checks are shortened the same way.
- **Named next steps on each record's page.** Sickness: Add fit note, Mark as back, Record return-to-work conversation. Family leave: Set statutory pay, Record notice received, Add a keeping-in-touch day, Mark as back. Cases: Record investigation, Arrange hearing, Record outcome, Record appeal, Close. Reviews: Set next review. Health checks: Set next due date, Add restrictions. Each opens a short form for that stage only, and each stage has its own card on the page.
- **A reminder for a case hearing in the next 14 days**, for the people who may open cases.
- Record pages can show next steps worked out from the record (`page.steps`), and a form can narrow a field's choices to those that fit the record (`choicesFor`).

### Changed
- **A case's status is worked out, not picked**: Raised, Investigating, Hearing arranged, Outcome given, Appeal or Closed, from what has been recorded. Closing a case is recording its closed date.
- **Self-certified is worked out** from the length of the absence and whether a fit note is in. The sickness page says "Off sick" or "Back", and "Self-certified", "Fit note needed" or "Fit note received".
- **Choices depend on type.** A disciplinary or capability case offers warnings and dismissal; a grievance offers upheld, partly upheld and not upheld. Family leave offers only the statutory pay that fits its type, written in full. A review offers Passed, Extended and Failed only for probation. A choice that does not fit is refused.
- HR reminders name the record to open, and in "what needs me" they open that record or the section to fill in.
- "Add fit note" and "Mark as back" on a person's HR card open their own short forms.

### Fixed
- The emergency contact fields on an employee's Personal form read "Emergency contact name" and "Emergency contact phone". Since 6.204.0 the form showed them as "Contact Name" and "Contact Number".

## [6.204.0] - 2026-12-11

### Added
- **Starter and leaver checklists fill themselves in.** Ten of the eighteen steps are now worked out from the app's own records: written statement, right to work, starter details to payroll, emergency contact, company induction, cards and training, app account, notice recorded, vehicle returned and account disabled. Each done step says where the answer came from; each open one links to where it gets done.
- **A checklist page** listing the steps and how many are done. The eight steps the app cannot see (pension assessment, policies acknowledged, PPE, final pay, holiday settled, P45, kit returned, exit conversation) are ticked there by hand, and each tick keeps who made it and when.
- **Adding an employee on the form starts their starter checklist**, dated to their contract start date or hire date. Existing staff and people brought in by an import do not get one; "Start a checklist" on the person covers them.
- **Emergency contact name and phone** are back on the employee's Personal card.
- **Reminders for checklists past their date.** The daily HR check raises a task naming the open steps, with a link to the checklist, and closes it when every step is done. It shows in the upcoming system tasks preview too.
- The vehicle list can be narrowed to one person (`f_employeeId`).

### Changed
- A checklist is finished when every step for its type is done, and then stays finished. The checklist record stores hand ticks only; the old yes/no step fields are no longer read.
- The form for starting a checklist asks only for the person, the type and the date.
- The HR card on a person's page counts checklist progress from the records.

## [6.203.0] - 2026-12-11

### Added
- **A "Record" menu on each employee's page.** Record sickness, Record family leave, Record a review, Open a case, Record a health check and Start a checklist, each opening its form with the person already chosen and coming back to their page after saving. Only the records the viewer may create are listed.
- **"Start leaving" on the employee page.** It asks for notice given, last working day and reason, now a "Leaving" card of their own. Saving a last working day for the first time starts the person's leaver checklist, unless one is already open.
- **A live HR card on the employee page** in place of the list of counts. It shows what is open for the person now, each with its next step: off sick (add fit note, mark as back), back with no return-to-work conversation, leave that is running or booked, cases not yet closed, checklists and how far along they are, and a probation review due within 30 days. The history lists sit underneath.
- Record pages can have a header menu (`page.menus`).

### Changed
- HR history links from a person narrow the list by the person's public id (`f_employeeId`), not their database id, and the list says it is showing one person only.
- The Create page names HR links by their action ("Record sickness", "Open a case"). Starter and leaver checklists are no longer on it: they start from the person's page.
- A create form opened with a `returnTo` path goes back to that page after saving (same-site paths only).

## [6.202.3] - 2026-12-11

### Changed
- **Plainer generic forms.** Fields that may be left empty are no longer marked "(optional)"; only required fields carry the asterisk. Labels no longer print "(default: ...)": a field nobody has answered yet starts on its default instead, and a value that was cleared stays cleared.
- **Yes/no questions are tick boxes.** A yes/no field with a default is a tick box on the generic create and edit forms, not a True/False dropdown. An unticked box saves "no". A yes/no field with no default keeps a three-way choice, worded Yes and No.
- **HR forms are titled by what you are doing.** "Record sickness", "Record family leave", "Open a case", "Record a review", "Start a checklist" and "Record a health check" replace "Create Sickness Absence" and the like. Any model can set its own wording with `createTitle`.

### Added
- Tests that guard the form wording: no "(optional)", no printed defaults, no True/False dropdown.

## [6.202.2] - 2026-12-11

### Security
- **Database driver upgraded to clear two critical advisories.** Mongoose moves from 8 to 9 (MongoDB driver 6.20 to 7.9) and the session store connect-mongo from 5 to 6. This fixes GHSA-qmhq-mh7j-xr7c (SRV address validation) and GHSA-77w5-j825-v4qm (a timed-out request could be handed another request's reply). The first has no fix on the old driver line.
- **`unzipper` pinned to 0.12.5** (used by the spreadsheet reader through exceljs) for GHSA-2756-j7rr-9464, a zip path check that could be bypassed.
- `npm audit --omit=dev --audit-level=high` passes again, which unblocks the build.

### Changed
- Model rules that ran before validating or saving (31 hooks across 28 models) no longer use a `next` callback, which Mongoose 9 removed; they throw the same messages instead.
- Updates that returned the saved record with `new: true` now ask for `returnDocument: 'after'`, the non-deprecated form.
- The form field model and list-field splitting read a list's choices from `embeddedSchemaType`, the new name for `caster`.

## [6.202.1] - 2026-12-07

### Fixed
- **Log rows open their entry.** The audit log, security event, KashFlow, Paperless and Staffology API log lists showed rows that opened nothing, because these logs have no uuid. Each row now opens a read-only page for that one entry (found by its database id): every stored field in plain words, the person linked where the entry names one, and on an audit entry an "Open the record" button for the record it changed (not for a deletion). The pages keep each list's permission (admin, or a job role granted it), and the logs can't be made, edited or removed from the generic pages.

### Security
- **No generic page for sign-in sessions.** A session record's id is the session id itself and it holds the CSRF token and sign-in state, so its generic read and delete pages (admin only, linked from nowhere) are removed. People still sign out everywhere from their account page.
- The KashFlow, Paperless and Staffology API logs no longer have generic delete pages; these rolling logs are only read.

### Added
- The no-uuid guard test now requires every uuid-less list to link its rows to a settings page or a log entry, or to say why its rows stay unlinked.

## [6.202.0] - 2026-12-07

### Removed
- The inbound mail filtering log (/mail), its dashboard tile, help entry and permission. Company email moved to Microsoft 365 and the collector that fed the page has been retired.
- The read-only mailsiem mount from docker-compose.yml and MAILSIEM_EVENTS_DIR / MAILSIEM_HOST_DIR from the env examples and README.

### Changed
- Records of processing: dropped the inbound mail filtering activity and its filtering processor, since that processing no longer happens.

## [6.201.2] - 2026-12-07

### Fixed
- **Settings lists no longer offer records that can't be opened.** App icon, email branding, letterheads, home layouts, job-role changes, overview changes, Customise versions, and navigation and layout preferences have no uuid. Their generic lists showed rows that linked nowhere, and a record made from their generic form could never be opened, edited or deleted again. Each is saved only by its own page, so their generic create, read, edit, archive and section pages are now turned off. Each list row opens the page that edits it, at its `/settings/...` address where it has one (a job role, an overview area or node, a role's home layout, the logo, email look or letterhead page), and the list header links to that page. A person's own home layout and preferences have no admin page, so their rows stay unlinked.
- The Staffology API log can no longer be created or edited through the generic form, matching the KashFlow and Paperless API logs.

### Added
- A test that fails if any INTERNAL model without a uuid offers the generic create.

## [6.201.1] - 2026-12-07

### Fixed
- CIS dashboard: the Totals "Worked out" cell reads "—", like its rows, when no supplier has a worked-out figure (was £0.00).
- Edit CIS Details from a supplier page goes straight to that supplier's form instead of stopping at the picker.

## [6.201.0] - 2026-12-07

### Added
- **"View all" opens the filtered list.**
  - From a customer: their invoices, quotes and projects (`?f_customer=<code>`).
  - From a supplier: their purchases (`?f_supplier=<code>`).
  - From a project: its invoices, purchases, quotes and sites (`?f_project=<job number>`).
  - This uses a new `key` list filter. It looks the parent up once and matches rows by its code or id, so a purchase that only carries the supplier's code is found too. Like `ref` filters, it stays out of the filter panel and shows a "Showing one … only" note. `linkToList(model, query)` builds these links.
- **The project page shows its invoices, purchases and quotes**, by job number (on the record or on one of its lines), next to its sites.

### Fixed
- **Project status reads in words.** KashFlow can send a project's `Status` as a number with `StatusName` beside it. The record badge, the customer's Projects table, list cells, tabs and the Status filter now all read it through one mapping (`mongoose/services/restStatusService.js`): `StatusName`, then the number's word. Tabs and the filter find either form; the number is matched with `$expr`, because the schema would otherwise cast it to text. Nothing is written to the synced records.
- **The Outstanding tab is now Unpaid.** KashFlow stores Unpaid, Overdue and Paid on invoices and purchases, never "Outstanding", so that tab and filter were always empty. Unpaid also finds part-paid records.
- **Invoice and quote line items name their project and nominal** and link to the project, as purchase lines already did. They share `lineItemRefs` (`mongoose/services/lineItemRefsService.js`).
- **Money reads £1,234.50.**
  - `formatCurrency` now uses en-GB formatting, so negatives read -£50.10.
  - The local `£…toFixed(2)` copies now use it too: returns, job register checks, project financials, payment and payroll messages, the paperless match page, weekly tables and the attendance flow.
- **Edit CIS Details from a supplier page** opens the form with that supplier already picked, and saving returns to the supplier's page. It writes the same fields as before.
- **A supplier's and a purchase's links use Code as well as Id.** The supplier page's purchases, and a purchase's supplier, are now found by either, because newer KashFlow purchases carry only the code.

## [6.200.0] - 2026-12-07

### Changed
- **A supplier's CIS rate and references now stay as you set them.** Edit CIS Details (`/supplier/change/:uuid`) stamps `CISDetailsSetAt` and `CISDetailsSetBy` (hcs-schemas 3.3.0). hcs-sync 0.22.0 keeps `WithholdingTaxRate` and `WithholdingTaxReferences` on any supplier with that marker. Before this, the next sync could replace an edit with the accounting system's values. Suppliers nobody has edited here still take their values from the accounting system, so today's CIS figures don't change.
- The form says where the values come from. Once they're set here, a "Use the accounting system's values again" box clears the marker, and the next sync replaces them.
- The API reference no longer claims `WithholdingTaxRate` was always protected from sync.

## [6.199.6] - 2026-12-07

### Fixed
- **Admin is no longer offered the employee-only Submit Attendance page.** The site map, global search and the dashboards now share one check (`mongoose/services/tileAccessService.js`). Page search used to keep its own copy that let admin through everything. That copy ignored `hideFromAdmin` and the routeAccess rule that keeps `/attendance/submit` for employees and subcontractors, so admin got a link that answered 403. A routeAccess list without `admin` now means admin may not open the page, unless they also hold one of the listed roles.
- **A user's "Accessible Pages" only links pages the viewer can open.** The list shows the pages *that* user can open. Pages the person looking at it can't open are now shown as plain text instead of a link to a 403.
- New `tests/tileAccess.test.js` keeps the dashboard and page search answers in step.

## [6.199.5] - 2026-12-07

### Fixed
- **The last inline styles in the views are classes now.** The CSP blocks inline `style` attributes, so they never applied. The rich-text editor on the policy and website forms now gets its 260px minimum height from `min-h-[260px]`. The quantity, unit price and VAT inputs on the document line table get their minimum widths from `min-w-[4rem]`, `min-w-[6rem]` and `min-w-[5rem]`.
- The guard test is now `tests/inlineStyle.test.js` and fails on any inline `style="..."` attribute in a view, not just `display`.

## [6.199.4] - 2026-12-07

### Fixed
- **Synced records with a malformed uuid open again.** A supplier with a malformed uuid could not be opened: its links fell back to the list and its address found nothing. The app still never rewrites a synced record, because hcs-sync owns them. Instead, `linkTo` now links a KashFlow record by its natural key when its uuid isn't a real one: Code for suppliers, customers and nominals, Number for invoices, quotes, purchases and projects. Failing that it uses `_id`. The address router (`slugService.findByRef`) and the read page find the record the same way. The generic read route now accepts that key or an `_id` as well as a uuid. Every other CRUD route still needs a uuid. Links to synced records now pass the row, not just its uuid, so the fallback is available everywhere (lists, search, overviews, the job register, attendance, CIS and the Paperless pages).
- **Stored values read as plain words everywhere.** Before, raw codes still showed in many places:
  - the record header's status pill and badges (`active` and `full-time` now read "Active" and "Full time");
  - the Details card and related-record tables, such as a holiday request's `pending`;
  - list cells (`Full-Time` now reads "Full time");
  - the user page's permission pills (admin's `crudl` and `_wildcard`).

  All of these now go through the field's choice labels (`optionLabels`), the same path as the pop-ups. Where a status has no choice list, it goes through the same plain-words rule (`plainValue` in views, from the new `services/plainWordsService.js`). The colour still comes from the stored value. Permission codes become one pill per word: Create, Read, Update, Delete, List; "All records" for full access.
- New test: `tests/restRefsAndBadges.test.js`. It also fails if a view links a synced record by its uuid alone.

## [6.199.3] - 2026-12-07

### Fixed
- **Hidden parts of the weekly attendance sheet stay hidden.** The CSP blocks inline `style` attributes, so `style="display:none"` hid nothing. On the weekly sheet, each assignment's edit row and the "add" rows showed from the start, and their toggle buttons worked backwards (the first click hid them). The empty error lines showed too. They now use the `hidden` class and the scripts toggle it. Help's "no results" notice uses `x-cloak` instead.
- New test `tests/inlineDisplayStyle.test.js` fails if a view hides something with an inline `style="display:..."`.

## [6.199.2] - 2026-12-07

### Fixed
- **Section cards show the name given in Customise mode.** The site cards (Details, Linked records, Site managers / supervisors, Emergency and welfare, CDM 2015) and the vehicle's Who has it card wrote their headings out, so a renamed section kept its old heading while the chip and history showed the new one. They now take the section's label. A new test (`tests/sectionHeadings.test.js`) fails if any section card writes its heading out.
- **No CSP report on list pages.** The arrow on the list's Show select was an inline `style`, which the CSP's `style-src-attr` blocks (so the arrow never showed). It is now the `hcs-select-arrow` class. The `style-src-elem` reports seen on record pages and the jobs page came from the in-app browser pane, not the app: a plain browser shows none there.

## [6.199.1] - 2026-12-07

### Fixed
- **Plain labels in section pop-ups, cards and forms.** A nested field reads as its own part ("Expiry Date", not "Right To Work.Expiry Date"), common short forms read in capitals ("MOT Certificate Number", "VAT", "NI", "PAYE"), and fixed choices stored as codes read as words ("Birth certificate", "Share code", "Zero hours"). A config can name its choices with the new `optionLabels` key; the employee's Right to work section uses "Document type", "Date checked" and "Expiry date". Stored values are unchanged.
- **Records whose stored uuid isn't a uuid** no longer get broken links or "Route not found" pages. `linkTo` goes by the record's slug, then its `_id`, else to the list, and never builds an address from control characters. The address router also finds a record by `_id` and encodes the uuid it hands on.
- **A record's uploaded documents now show on its page.** The page listed them from the old `public/` folder, but uploads have gone to the file store (`FILE_STORAGE_DIR`) since documents were moved out of public view. A record with nothing uploaded no longer logs a warning.

### Migration
- At startup, any app record whose `uuid` is missing or isn't a valid uuid gets a fresh one. The old value is logged next to the new one, and a document folder under the old value moves with it. It is idempotent and does nothing once the data is clean. Synced (REST) records are left to the sync service.

## [6.199.0] - 2026-12-07

Beyond CRUD, phase 2b: every record is drawn by the one record page template.

### Changed
- **The last nine custom read pages now use the record page** (`recordPageService` + `partials/record/page.ejs`): customer, supplier, invoice, quote, purchase, project, user account, RAMS and RAMS task. They get the same header, section cards, related records, timeline and Customise mode as every other record, and nothing the old pages showed or offered is lost.
  - **Synced KashFlow records** (customer, supplier, invoice, quote, purchase, project) stay read only: no Edit, Update or Archive. Their own actions sit in the header: Open in KashFlow (new tab), View Document on a purchase with a Paperless scan, and Attendance and Edit CIS Details on a CIS subcontractor. Line items, payments and the supplier's CIS calendars are custom cards; a customer's invoices, quotes and projects, a supplier's purchases and a project's sites are related lists.
  - **RAMS:** the builder's summary, versions, review, approval, tasks, checklist, hazards and method are custom cards. A hand-written RAMS edits its details and hand-written content in section pop-ups; a built one keeps the builder for that. Archive shows for drafts, hand-written RAMS and archived ones.
  - **RAMS task:** Edit draft, Delete draft, Make a new version and Retire are header actions; its details open the task editor.
  - **User account:** an admin sees badges, a Sign-in details section (editable in a pop-up), linked records and permissions. A user's own profile (`/user/profile`) keeps its page and shares those two cards.
- A customer's telephone number now shows on the record (it was hidden everywhere, not only on the list). Rates such as WHT and discount show as percentages.

### Added
- Record page header actions can post a form (`post: true`) or open a new tab (`external: true`); a page can turn off its full-edit link (`page.fullEdit`) or Archive (`page.archive`), either outright or per record.
- `displayHints` in list or CRUD config sets how a field is shown (`percent`, `currency`, `date`, …) when its name doesn't say.

### Removed
- The old read templates (`customer/`, `supplier/`, `invoice/`, `quote/`, `purchase/`, `project/` and `user/read.ejs`, `healthSafety/ramsRead.ejs`, `healthSafety/ramsTaskRead.ejs`) and `partials/read/_party-card.ejs`, which only they used. No config names a `readView` any more; a test keeps it that way.

## [6.198.0] - 2026-12-07

Beyond CRUD, phase 4c: starter packs, so a new company starts from a working app.

### Added
- **Starter packs** (`config/starterPacksConfig.js`): versioned, ready-made company setups in the "starter pack" layer of the company config (code < starter pack < company). A pack can set module switches, names and addresses, sections and their order, custom details, reminder rules, which ready-made views are offered, and job role names or whether a role is offered. Packs declare what they need (`requires`), and that is switched on with them. A company has one kind of company and any add-ons.
  - **Construction**: sites with CDM 2015, RAMS and emergency details, inductions, toolbox talks, inspections, CIS, fleet and attendance. This is exactly how the app already works by default. It brings the **Site safety (CDM 2015)** and **Construction Industry Scheme** add-ons with it.
  - **General business**: people, HR, holiday, attendance, tasks and fleet. CIS, CDM, Health & Safety and the Job Register are off, sites are called jobs, the site-only views and job roles aren't offered, and there is a "vehicle with no driver" reminder.
- **Settings › Starter packs** replaces the placeholder. It explains each pack in plain words, previews what it sets up and what would change from now, and applies it. It also shows what the company has changed since. Applying, re-applying or updating a pack never overwrites the company's own changes. Where the two disagree, the page shows "yours" next to "the pack's" and keeps yours unless you tick to use the pack's. Every apply is one config version, so it can be undone from the page or from the Customise history. A newer pack version is offered as an update, with a plain diff.
- **The setup page** (`/setup`, fresh installs only) asks what kind of company you are and switches on that pack.
- **CDM 2015 module** (`MODULE_CDM`): the CDM part of each site, so a company that does no construction work can switch it off. It is on unless switched off.

### Changed
- Module switches: the company's own setting (`MODULE_<ID>`) wins, then the starter pack's, and a module is on when neither says. A module switched off by a pack shows "off, from your starter pack" on the Modules settings page and "Off (starter pack)" on the licence page.

### Migration
- At startup, an install that was in use before starter packs is recorded as on the Construction pack. This is one config version, written once, and the company layer is kept exactly as it is. Tests check that the effective setup before and after is identical. A fresh install (no users yet) is left for the setup page.

## [6.197.0] - 2026-12-07

### Added
- **Customise mode.** A company owner (admin or Director) can shape the app on its own pages, in plain words, with no deploy:
  - **"Customise this page"** appears on record and list pages. Click a name to rename it, hide or show parts and details, drag parts into order, or "+ Add a detail". A detail can be some text, a date, a person, yes or no, a number, or one from a list. Menu names and a thing's address can be changed too, e.g. `/jobs/…`, and the old address redirects. The editor never shows slugs, field types, JSON or patterns.
  - **Preview before saving:** each change is checked first and says what it would do, with real counts ("6 people see Sites", "All 11 jobs get an empty Gate code", "3 jobs already have something filled in here").
  - **Every change is a version** with who and when. The page has "Undo last change", and *Settings › How things work › Names, details and the order of things* has "Go back to how it was then" for any earlier version.
  - **Your own reminders** are written as sentences ("When a job has no site manager, remind the Office Manager every Monday"). They become tasks until the gap is filled, run in the job scheduler ("Your own reminders"), and show on the upcoming tasks list. Set them on *Settings › How things work › Your own reminders*.
  - **Guardrails:** some details can be renamed or moved but never hidden, and the editor says why in plain words. These are CIS figures, CDM duties and emergency arrangements, the accident book, inspections, health surveillance, training, payroll, the audit log, and required and system details.
- **Layered company config:** code < starter pack < company, stored as append-only versions (`companyConfigVersion`).
  - The field model, sections, record page, lists, navigation, write checks and friendly addresses all read the merged config.
  - The company's own details are stored under `customDetails` on each record.

### Fixed
- In Customise mode, a section saved in its pop-up keeps its controls on the redrawn card.

## [6.196.0] - 2026-12-07

Beyond CRUD, phase 3: lists become views you look things up in, and home becomes "what needs me".

### Added
- **Saved views.** Any list's state (search, tab, filters, sort and columns) can be saved under a plain name with **Save view** on the list page, for yourself or, with the new `/views/share` permission (admin by default, grantable), shared with the company. A view only stores the list's address, so opening one runs the list's own guards and data scoping: each person sees only the records they may. Views appear on the area's overview and the model overview, in the header's search-or-jump box and a new bookmark button, on a new **Saved views** page (`/views`, rename, share or delete your own), and in search results. A list showing a view says so, and offers to update the view when you have changed it.
- **Ready-made views per area** (`config/savedViewsConfig.js`), seeded at start-up and kept in step with the config: My live sites, Sites with nobody in charge, Sites past their end date, Vans due MOT, Vehicles off the road, My open tasks, Right to work checks due, Leave waiting for a decision, Overdue invoices, Purchases due this week, Training expired, Open accident reports and Users without two-step sign-in. New overview figures back three of them: `site.mine`, `vehicle.motDue` and `task.mine`.
- **Columns on any list.** A Columns menu chooses and keeps the columns shown (`?cols=`), so a view can carry its own columns.
- **"What needs me" at the top of home**: Today, This week and Waiting on me. It lists your tasks due, the compliance reminders that become tasks this week (for whoever may open Upcoming system tasks), approvals waiting on you (attendance days you can approve, leave to decide, your own planned days to confirm) and gaps in records you can change (a site with nobody in charge or past its end date, a vehicle with no MOT date, an employee with no right to work check). Each line is an action that opens the record at the section that needs doing, such as "has nobody in charge → Name someone". Every query is limited to your data scope and to records you may edit, so an employee sees their own things, a site manager their sites and an admin everything.

### Changed
- **Home keeps everyone's own layout.** "What needs me" sits above the pinned figures, lists and tiles and is on by default, including for layouts saved before it existed; Customise home has a switch to turn it off.
## [6.195.0] - 2026-12-07

### Added
- **One record page for every record.** Records without a page of their own, and now the site, employee, vehicle and assignment pages, are drawn from config by one template (`partials/record/page.ejs`, `recordPageService`):
  - **Header:** name, status pill, badges and a subtitle line. The next status step is one click with Undo, e.g. a site's "Start work" / "Mark completed" or an assignment's "Start" / "Mark done".
  - **Section cards,** each with its own Edit that opens its pop-up. An empty section shows a button ("Assign someone", "Add a note", "Fill in …"), and blank fields are listed under the card with a Fill in link.
  - **History** from the audit trail ("Sam changed site managers · Tue"). It names only fields the page shows and never shows values, except the status already on the page. Admins get a Full history link.
  - **Related records** tables (a site's assignments, an employee's vehicles and holidays, a vehicle's service, fuel and mileage logs) and documents.
  - **Special cards become card types,** not whole pages: CDM, emergency and welfare, and health and safety on a site; HR records and policies on an employee; who has a vehicle.
- A model sets this up with `page` in its config (title, subtitle, status flow, badges, actions, cards, related, timeline). A model without one gets a header, one Details section with every field, and History.

### Changed
- **Archive and Restore (6.193.0) sit in the record page header**, in place of Delete, and stay there when a section save redraws the header.
- **The header's Update button is gone wherever the sections cover every field.** "Edit every field on one page" stays at the foot of the page as a fallback. Models whose sections leave fields out keep Update.
- **The site, employee, vehicle and assignment pages now show everything their old pages did, plus more.** The employee page adds Personal, Contract, Holiday policy and Right to work cards; Payroll stays hidden from anyone who can't edit it. The vehicle page adds Identifiers and Notes.
- **Labels and history read more naturally.** Inside a card, a nested field is labelled by its own name ("Entitlement Value" rather than "Holiday Policy.Entitlement Value"). A holiday entitlement is shown as a number, not money. History names the parts of an address or contract that changed, not the blanks a save filled in.

### Removed
- `partials/form-read.ejs`, `partials/_detail-actions.ejs`, and the hand-built `site`, `employee`, `vehicle` and `assignment` read pages. Customer, supplier, invoice, quote, purchase, project, user, RAMS and RAMS task keep their own pages for now.

## [6.194.0] - 2026-12-07

Settings, part 1 (Phase 4a of "beyond CRUD"): the 30-odd admin and settings pages are sorted into four plain areas for company owners, plus a System area for whoever runs the hosting.

### Added
- **Settings home (`/settings`)** with one card per area, and a Settings item in every navigation style for admins and anyone with System view (a Director):
  - **Your company**: company details, logo, colours and layout, data protection (GDPR), and the connections (KashFlow, Staffology, pensions, Paperless, sending email, Microsoft 365 email, text messages, sign in with Microsoft, OneDrive).
  - **People and access**: users, job roles ("who can see what") and the guide to what each role means.
  - **How things work**: parts of the app you use (module switches), health and safety standards, the reminders the app will create, emails and notifications, who gets processed documents, and what each overview shows.
  - **Starter packs**: a placeholder until the packs exist.
  - **System**: logs (and the KashFlow, Paperless and Staffology call logs), background jobs, data check, deleted items, security events, the audit log, sign-in protection, sessions, audit trail settings, the licence, maintenance, every stored setting, the KashFlow API reference and the UI component board.
- Every page in an area has a one-line "what this does".
- **The System area has its own permission: System at manage.** Only the admin role holds it (a job role can be given System at view at most), so a Director sees the four company areas but never System. The four areas show only the pages each person's own access would open.

### Changed
- **The pages moved under `/settings/<area>/…`, and every old address answers 301 to its new one**, query kept (`/admin/branding`, `/admin/config` and each of its groups, `/admin/job-roles…`, `/admin/emails…`, `/admin/overviews…`, `/admin/gdpr…`, `/logs…`, `/admin/jobs`, `/audit`, `/admin/security-events`, `/admin/maintenance`, `/admin/data-check`, `/admin/deleted-items`, `/admin/ui-guidelines`). A new address opens the old route, so the guards and pages are unchanged; forms still post to the old addresses.
- **The licence keeps its address (`/admin/licence`)**: the read-only mode lets it through and the banner links there. It is listed under System.
- Settings pages opened from a company area use plain words: no setting ids, "Set on the server" instead of `compose.env`. The System copies keep the ids.
- The job role editor never shows a role's identifier (typing "Site Manager" makes one; existing ones are unchanged), and levels show as "Sees", "Works on", "Approves", "Manages" without their ids.
- Dashboard tiles, the Admin overview's cards and links inside the admin pages point at the new addresses. The "Configuration" tile and Admin overview link are now "Settings".

## [6.193.0] - 2026-12-07

Beyond CRUD, phase 5: nothing you do to an app record is permanent by accident.

### Added
- **Archive replaces Delete on app records.** Archive hides a record from lists, search, pickers, dashboards and counts but keeps it. A toast says "archived" with an **Undo** button for a few seconds, and the record's page shows an "Archived · Restore" banner. It applies to every record that the generic engine could delete before. The same people can archive it as could delete it. Restoring also goes through the write check.
- **An "Archived" view on every list.** It shows only archived records, keeps your search, tabs and filters, and has "Restore selected". "Delete selected…" is now "Archive selected…".
- **Delete permanently, for administrators only.** It sits on an archived record's page, is clearly separated and labelled, needs a tick-box to confirm, and is meant for GDPR erasure.

### Changed
- One shared filter (`archiveService`, a plugin on app models) hides archived records. A lookup by address (`_id` or `uuid`) still finds them, so old records keep their links and labels. Synced accounting records are never archived and work as before. So do the audit log, sessions, imports, notifications, and models whose delete or update is turned off or handled by their own pages.
- An archived user account is signed out and can't sign in, as a deleted one was. Your own account can't be archived.
- Edit forms keep an archived record that a field already points at, so saving the form doesn't clear it.

## [6.192.1] - 2026-12-07

Found by attacking 6.168–6.175 (HR records, sites, Fix Now, the email hub, jobs and upcoming tasks pages) on the local Docker test.

### Security
- **HR and health reminders are only seen by the people they are for.** Anyone who could see every task (an Office Manager, with HR at edit) could list, open and edit other people's "Fit note needed", "Return-to-work conversation" and health check reminders, which name the person and say they are off sick. Tasks under `hr:` and `surveillance:` now show only to their own holder (and admins) on the task list, the record page and the edit and delete pages.
- **People who lose HR approve (or Health & Safety) stop holding those reminders.** The HR and health surveillance reminders now close the copies of anyone no longer entitled to them, and open them again if they are.
- **The HR Records card no longer shows another person's counts.** Someone with an employee role and a job role could see how many sickness, family leave and health surveillance records a colleague had. The card now only shows rows the viewer can list for that person.
- **The email hub hides every address in failure reasons.** Unicode addresses, ones without a dotted domain, IP literals, `%40` in a URL, quoted local parts and characters such as `'` or `#` came through, and a display name before `<address>` was kept. All of them now show as `<address>`.
- **The audit trail also hides a case's outcome and who sat on it, and a family leave's type and due date.**

### Fixed
- **HR records keep their own rules on edit.** Edits skipped the checks that create runs (end after start, statutory leave lengths, keeping-in-touch days, a written warning's expiry, a probation extension's next review), and a checklist ticked off on edit never marked itself complete. They now save the same way as create.
- **Employees can list their own sickness absence, family leave, reviews and health surveillance.** The lists answered 403, so every link on their own HR Records card was a dead end. Each list shows only their own records.
- **The probation outcome comes from the latest review by date.** Entering an older review afterwards overwrote a later "Passed".
- **A sickness spell with an expected end date counts as off sick and asks for a fit note** once it passes 7 days, and so does a long spell that has ended with no fit note recorded.
- **Family leave length counts both ends** (2 weeks' paternity leave let a 15th day through), and is checked against the expected return when there is no end date.
- **A refused read is no longer logged as a read** of a sensitive record, and opening an edit form logs one read, not several.
- **A reminder that closed itself comes back when it applies again.** A renewed MOT or a recorded fit note closes its reminder; if the date was then put back or cleared, the reminder never returned, and Upcoming system tasks said "Completed; not raised again". Only a person completing a reminder now stops it.
- **Fix Now never moves a stale link to a different invoice.** Two purchases with different supplier references are two invoices, even on the same day with the same supplier and total. The date only counts when one of them has no reference. Fix Now also leaves a document, and Paperless, alone if it was re-linked while the sweep ran, and only one sweep runs at a time, whether started from the Documents overview or the jobs page.
- **A completed job no longer gets a new Planned site** when its project number is added afterwards.
- **A job whose site was deleted gets a site again** from Make missing sites or its next save, instead of "every open job already has its site".
- **A pinned "sites without assignments" panel survives the rename**, and the rename of stored settings runs once only: it was renaming every `contract` value in overview overrides at each start-up, including ones meaning an employee's contract. Migrated custom routes are de-duplicated.
- **Old links in any case**, such as `/Contracts`, and `/overview/contracts`, reach the site pages.
- **VIN, engine and policy numbers, costs, load and service mileage and notes can be entered on a vehicle again**, as can a service's notes and references, fuel and mileage log notes and an assignment's description. Hiding a field from a list also took it off the forms and dropped it on save; such fields now use `listOnlyHideFields`, which hides them from the list only.
- **Unticking every tick box saves no choices.** It kept the old ones.
- **Info and warning messages show.** Messages such as "No emails gave up in the last 7 days" were dropped because the layout only showed success and error.
- **A confirm on a form asks once**, not twice (Rotate now, Try again, Cancel old ones, an old email's Resend).
- **An email cancelled by Cancel old ones still asks before it is resent**, and keeps the date it gave up. A failed email with no date counts as old, so the Try again count and what it re-sends agree.
- **Resend and Cancel on an email that is gone say so**, instead of reporting success.
- **Run on a job whose module is off says so**, instead of "already running".
- **A malformed hcs-sync row no longer breaks the Staffology log page**, and a negative `limit` on the log JSON returns rows.
- **An error page shown while the database is down no longer fails in the footer.**

## [6.192.0] - 2026-12-07

### Added
- **Records have friendly addresses that name the thing, not the operation.** A site is now at `/sites/<its name>`, an employee at `/employees/<name>`, a vehicle at `/vehicles/<registration>`, and every other record at `/<plural>/<uuid>`. Adding one is `/<plural>/new`, editing is `/<plural>/<ref>/edit`, and `/<plural>/<ref>/edit/<section>` opens one section's editor (the record page with `#edit-<section>` opens it as a pop-up). The section save and undo endpoints keep their paths. Lists stay at `/sites` and so on. `linkTo` builds the new addresses everywhere.
- **Readable slugs for sites, employees and vehicles.** Each gets a slug made from its title, name or registration, unique per model (a clash gets `-2`, `-3`…). When the name changes the slug follows it and the old one is kept, so links with the old name still arrive. Existing records get theirs at start-up (runs itself, safe to repeat). A uuid still opens any record and moves to the slug.
- **Record address names are configurable.** The new `RECORD_ADDRESSES` setting (Settings → Organisation) renames the first word per model, e.g. `site=jobs` puts sites at `/jobs/<name>`; the old addresses redirect. Takes effect on restart.

### Changed
- **Every old address keeps working.** `/<model>/read/<uuid>`, `/<model>/update/<uuid>` and `/<model>/create` (and a renamed list) answer with a permanent redirect to the new address, so emails, bookmarks and tasks still land. Forms still post to the same paths and delete is unchanged, so nothing about CSRF or methods moves.
- The friendly addresses hand each request to the existing routes and controllers, so the same role guards, job-role grants and own-record scoping apply; a test asks every role the same question at the old and new address. A redirect only names a record to someone the page would let in.
- The sitemap lists the new addresses (and which internal page each opens) and marks the old ones as redirects.

## [6.191.0] - 2026-12-07

### Added
- **Edit one part of a record at a time.** A record's page can now be split into sections, each with its own Edit button that opens a small form for just that part, instead of one Update form for the whole record. The site page is the first: Details, Linked records and Site managers each have their own Edit, the header's Update is now "Edit details", and the amber "Nobody named" warning has a "Name a site manager" button. Emergency and welfare and CDM keep their own editors.
- The form opens as a pop-up (a sheet from the bottom on phones). Esc, a click outside, Cancel or Back close it, and it asks first only if you typed something. Saving redraws the card in place, so the warning goes away as soon as someone is named, and "Saved · Undo" shows for a few seconds. Without JavaScript the Edit button opens the same form on a page of its own.
- Picking people works with chips: × to remove someone, a search to add someone, and one-click suggestions (for site managers: people with a site job role who are on the site's attendance this week).
- Sections are set in each model's config (`sections`): their fields, who may edit them, cards to redraw after a save, suggestions, or a custom editor. A model without sections gets one section with every field its form shows.
- One section endpoint for every model: `/<model>/<uuid>/section/<key>` (built by `linkTo(…, 'section')`). It saves only what the write check allows for that section, refuses a save made to an older copy of the record ("Someone changed this since you opened it") instead of overwriting, and offers Undo from the audit trail (your own change, for 30 minutes, only while nobody has changed it since). The pop-up gets the redrawn card, `Accept: application/json` gets JSON, and a plain browser gets a page and a redirect back.

## [6.190.0] - 2026-12-07

### Added
- **One field model and one write check behind every generic save.** A new field model (`fieldModelService`) describes each model's fields once and keeps it cached: label, kind (text, long text, number, money, date, yes/no, choice, status, linked record, list of people or records, nested), choices and a display hint. The create and edit forms draw from it. A new write check (`writeCheckService.writableFields`) is now the only place that decides which fields a save may write. It covers system fields, read-only, hidden and body-denied fields, fields locked on the record, fields the server sets for this user, clear-when-blank, the model's access guards (roles, job roles, custom permissions), and an optional section of fields for the section editors coming next. The full create and update forms now keep only what it allows. Nothing looks different.
- `afterUpdate` hooks now also get `changed`, the list of fields the save actually changed. Existing hooks work as before.

### Fixed
- **An employee's holiday policy saves again.** The employee edit form shows the holiday policy fields (entitlement, accrual, carry-over), but since 6.95.1 a save quietly threw them away, because the list page hides the policy group. The form and the save now agree on what is hidden.
- Saving a record that no longer exists shows "not found" instead of a success message.

### Security
- **Sub-document lists can no longer be overwritten through the generic forms.** The forms show them read-only, but a hand-made request could still replace them: bank rule conditions and actions, a job role's permission grants, a GDPR request's evidence log, bank match lines, a job's quotes and invoices, email type actions, toolbox talk attendees and an inspection's photo. Those pages' own editors are unchanged.
- **Made-up fields are dropped.** A few synced models accept any field (bank reconciliations, bank transactions, products, purchase orders), so a hand-made request could store fields the model doesn't have. Only real fields of the model are written now.
- Create now applies the same body-deny list as update (on users: job roles, value visibility, custom permissions). Create also drops the fields hidden from this user's form before the model's own rules run, for example on an employee's own holiday request.

## [6.189.8] - 2026-12-07

### Changed
- **Every link to a record page is built in one place.** Links to a record's page, its edit and delete pages and the create page (in pages, lists, search, overviews, the home tasks card, redirects after saving and the document suggestions) now come from one helper, `services/linkService.js`, available to every page as `linkTo`. The addresses are the same as before, so nothing looks or behaves differently; this is groundwork so the address scheme can later change in that one file. A test now fails if a page, controller, service or config file writes a `/<model>/read/…`, `/update/…`, `/delete/…` or `/<model>/create` link by hand.

## [6.189.7] - 2026-12-07

### Fixed
- **Test connection and task Done buttons bring you back to the page you were on.** The connection test on the settings pages and the Done button on task cards and task lists went back by the Referer header, which the app never receives, so they always landed on the settings overview or the home page. Those forms now say which page they came from, like the attendance and bank buttons. A test now fails if any controller goes back by the Referer again.

## [6.189.6] - 2026-12-07

### Fixed
- **Bank buttons bring you back to the page you were on.** Confirm, Reject and Undo on a bank match, Confirm all on an account and Find matches went back by the Referer header, which the app never receives, so they always landed on the bank overview (or the account page). Those forms now say which page they came from, the same way the attendance buttons do since 6.189.5.

## [6.189.5] - 2026-12-07

### Fixed
- **Attendance buttons bring you back to the page you were on.** Approve, Reject, Confirm and Not attended on the daily page and the weekly table, Approve week on the weekly and week-flow pages, and adding or removing a statement purchase on the weekly page all used to land on the home page afterwards, with their message shown there. The app sends no Referer header, so "go back" had nowhere to go. Each of those forms now says which page it came from, and only a path on this site is followed; otherwise you go to the daily or weekly page.

## [6.189.4] - 2026-12-06

### Security
- **glob updated to 15.0.2** (Dependabot alert: an absolute `ignore` pattern could be bypassed when the path contains braces). glob only comes in through exceljs, whose newest release still asks for glob 7, so it is pinned with an npm override. The two packages that use it (archiver-utils for spreadsheet zips, rimraf) were checked against the new version.

## [6.189.3] - 2026-12-06

### Fixed
- **Text with `<`, `>` or `&` shows as typed.** Plain form fields (site emergency details, CDM, standards, notes and the rest) were encoded when saved and encoded again when shown, so "barrier < 2.1m" appeared as "barrier &lt; 2.1m" on screen, in the RAMS print and in emails. Plain text is now saved exactly as typed and escaped once, when it is shown. Quill rich text and the branded email header/footer are still filtered as before.
- Records saved with the old encoding are put back to what was typed, once, at start-up. History (the audit log, API logs, security events, queued emails) and the data the sync services own are left alone.

### Security
- Pages that printed saved text without escaping it, and relied on the old encoding, now escape it themselves: the employee details on profile pages, the site and location lists on weekly attendance, the CIS print footer, and the CIS debug panels. A test flags any new page that prints a bare saved value unescaped.

## [6.189.2] - 2026-12-06

### Fixed
- **The card check task now closes itself.** Once every card from an upload link has been checked or removed on /cards/check, the "Check N cards uploaded by …" task closes for everyone it was given to. Before, it stayed open after the cards were dealt with.

## [6.189.1] - 2026-12-06

### Security
- **CSRF check could be skipped by sending a request as multipart.** Any POST whose Content-Type merely contained `multipart/form-data` (even inside a parameter of an ordinary form post) skipped the token check, so body-less actions such as cancelling a card upload link or confirming a RAMS could be triggered without a token. Only the upload routes that check the token after reading the file now defer it, and only for a genuine multipart request; a test fails if an upload route is added without listing it.
- **The site day email only goes to people who can open the site day card.** Someone still named as a site's manager after losing that access no longer gets the daily list of names and gaps.

### Fixed
- **RAMS and task library: two clicks at once could leave two versions in use.** New-version and approve now refuse a second draft or a second approved version of the same RAMS or library task (unique indexes), and a new RAMS version can't be approved once the version it replaces is no longer the one in use.
- **Second-person approval counts everyone who saved the draft**, not only the person who started it, for both RAMS and library tasks.
- **A built RAMS keeps at least one library hazard for each of its tasks** before it can be approved.
- **Toolbox talks:** pressing Add starter talks twice at once no longer gives an error page; changing the words of a talk that was given and then put back to draft makes a new version, so earlier records still point at what was said; crafted form fields no longer save an operative as "[object Object]".
- **A form sent again from the phone's outbox while the first copy is still saving runs once**, not once per copy.
- **Inductions can't be dated in the future**, and the site day card and sign-in only count inductions and briefings dated by the day shown.
- **CDM dates such as 30 February are refused** instead of rolling into March. **Quick reports refuse times such as 24:00 or 12:60.**
- **Briefed on the site day card twice no longer records two briefings.**
- **A photo that fails to decode gets the plain "not a photo this app can read" message**, not the image library's error. **A too-large inspection photo returns to the inspection page**, not the home page.
- **A RAMS sign-off or card upload link page refused for an expired form goes back to the same link** to try again, not to the login page (those people have no account).

## [6.189.0] - 2026-12-06

### Added
- **Offline capture for the site forms.** When there's no signal, Briefed and All OK on the site day card, inspections, site sign-in, RAMS sign-off, accident reports, quick reports and toolbox talks are kept on the phone instead of failing, with a Saved on this phone page. They send by themselves the next time the app is open with signal, through the normal routes and checks, and a bar shows what is waiting, what was sent and anything refused, with the reason. A kept form is only sent for the person who filled it in, and the same form is never saved twice. Pages themselves are still never stored on the phone.

## [6.188.0] - 2026-12-06

### Added
- **Quick report** (/accident-report/quick). A near miss, injury, damage or dangerous occurrence in thirty seconds: one line, an optional photo (re-encoded, location removed), and the site filled in from where the reporter is planned today. For an injury it asks who was hurt and offers the RIDDOR prompts (specified injuries, over 7 days off, a member of the public taken to hospital). It goes into the accident book like the full form: Health & Safety are emailed, with a note when a RIDDOR prompt was ticked, and the site's RAMS are flagged for review. The entry shows what was ticked, the HSE deadline and the photo. Report a near miss is on each site day card.
- **Card upload links** (/cards/links). Make a one-time link for a subcontractor firm, shown once as a link and a QR code, valid for 7 days. The firm uploads each operative's card (name, card, number, expiry, photo) without an account. The cards become the firm's training records, not checked, and whoever made the link and Health & Safety get a task.
- **Check uploaded cards** (/cards/check). Compare each photo with what was typed, correct it and press Checked, or remove a card that isn't right.

## [6.187.0] - 2026-12-06

### Added
- **Toolbox talks** (/toolbox-talks). A talk library written like company policies, in the same editor: a summary, the text, key points to read out at the end, words that make it suggested where a site's RAMS mention them, and months it is in season. Talks go Draft, Published, Retired; changing the words of a published talk makes a new version, and talks already given keep the version they were given at. Add the starter talks puts a set of common talks (working at height, ladders, excavations, buried services, plant, dust, noise and vibration, cold weather, sun and heat and more) in as drafts, once each, for Health & Safety to check and publish.
- **Give a talk.** For each site, published talks are suggested from its approved RAMS and the time of year, each saying why; one given there in the last four weeks moves down. Tick who attended: people planned on the site that day are ticked already, and subcontractors' operatives can be named. Talks given lists who heard which talk, where and when.
- **Toolbox talk on the site day card.** When people are planned on a site and no talk has been given there for 7 days, the card suggests one with Give it. It isn't counted as a problem.

## [6.186.0] - 2026-12-06

### Added
- **Inspections** (/inspect). Add what needs inspecting on each site: scaffolds (every 7 days), excavations, ladders, MEWPs and plant (each day they're used), each with the checklist and the law behind it. All OK records a pass in one tap. Something wrong ticks what failed, says what's wrong, takes an optional photo (shrunk, re-encoded and stripped of location), takes the item out of use unless unticked, and raises a task for the site's site managers. A pass puts it back in use. Each item's history is its inspection report: when, who (name and job), what failed, what was done, and the photo.
- **Inspections on the site day card.** Inspections due today and anything out of use are listed, with All OK on the card. A scaffold past its 7 days counts as a problem, and goes in the morning email, when people are planned on the site.

## [6.185.0] - 2026-12-06

### Added
- **Sign-in on confirm.** Confirming a planned day is now the site sign-in. When there's something for that site the person hasn't signed, Confirm opens a short page (/attendance/:uuid/sign-in) listing it: their company induction, the site induction, and each approved RAMS on the site they were briefed on but haven't signed (with a link to read it). One tick signs them all and confirms the day. Anything they can't sign themselves (no company or site induction, one out of date, or a RAMS they haven't been briefed on) is listed to ask about and doesn't stop the day being confirmed. A returning worker with everything signed and in date confirms in one tap, as before. Submitting your own day for a site shows the same page afterwards.
- **Company inductions.** An induction is now a company induction (once per person, no site, its own topics: policy, reporting, drugs and alcohol, stopping unsafe work and so on) or a short site induction. /inductions/record has a Company induction tab; admins and Health & Safety can pick any active employee there. A worker's own signature on an induction is stamped with when and how they gave it.
- **The site day card flags a missing company induction.** Someone planned on a site with no company induction (or one out of date) shows in red, with Induct opening the company induction form with them picked. It goes in the morning digest like the other flags.

### Changed
- Site Inductions is now Inductions, with an Induction column for the kind. Existing records are site inductions.
- A site induction's re-induction date is when a returning worker is asked again; until then they aren't.

## [6.184.0] - 2026-12-06

### Added
- Site day card (`/site-day`): one phone screen per site per day showing who is planned on and anyone in red (no valid site induction, not briefed on the current version of an approved RAMS, or a card missing, expired or not checked), plus what the site needs (a RAMS review due or flagged, no approved RAMS, a vehicle on site with MOT, insurance or road tax run out). Site Managers and Supervisors see their own sites; admins and Health & Safety see every open site.
- One tap on the day card records an employee as briefed on a RAMS and shows their QR code for confirming on their own phone. Induct opens the induction form with the site and person already picked.
- Site day digest (`site-day` email type, `site-day-digest` job): from 6am, one email a day listing the day card's problems to each Site Manager (their sites) and each admin or Health & Safety person (every site). Nothing is sent when all is in order.
- Links to the day card from the daily attendance page and the Health & Safety overview, and a help section.

## [6.183.2] - 2026-12-06

### Fixed
- **CIS return deadline is the 19th.** The CIS dashboard and the overview's return months counted down to the 11th of the month after the period. HMRC's deadline for the monthly return is the 19th.
- **VAT levels are only ever 0, 5 or 20.** A VAT figure read from an invoice snapped to the nearest 5%, so it could become 10% or 15%, which aren't UK rates. A whole-pound VAT amount (such as £8 on £40) was also taken as a percentage and rewritten (to 10%, £4). A whole number now counts as a percentage only when it is a UK rate and doesn't already work out as one of the line's net; the KashFlow payload snaps to the UK rates when no KashFlow rates are passed.
- **Two identical bank statement lines on the same day both import.** They used to share one line hash, so the unique index dropped the second. Repeats within a statement now get their own hash; the first keeps the old one, so existing lines still dedupe on re-import.

## [6.183.1] - 2026-12-06

### Fixed
- Tests that could not fail now test the real code. Each was checked by breaking the code it guards and seeing it fail.
  - **Copied logic:** the HMRC RTI helpers and gateway response parser, the People's Pension CSV, and the purchase-to-statement map were tested as copies inside the test files. The real helpers are now exported (`parseGatewayResponse`, `toHmrcTaxYear`, `splitPayeRef`, `csvCell`/`csvRow`, `attendanceService.buildPurchaseStatementMap`) and tested; behaviour is unchanged.
  - **Swallowed refusals:** the auth middleware's "allows" tests passed even when access was refused.
  - **Missing or tautological assertions:** flash "only once", session extend, encryption tamper, HR/vehicle compliance "no admins", holiday accrual, policy review cleanup, shadow notification retry, bulk payment "without calling KashFlow".
  - **Fakes that ignored the query:** task reminders, vehicle compliance, rate limiting, data check, and the week's statements now check the real filter (including a BST week).

## [6.183.0] - 2026-12-06

### Added
- **Worker sign-off on their own phone.** After a RAMS briefing is saved on /rams/brief, each person briefed gets a QR code. They scan it, read the RAMS, type their name and confirm they understood it and will work to it. Each code works once, for 7 days, and is shown only once. "New link" beside an unconfirmed name makes a new one, and the old one stops working.
- **My RAMS** (/my-rams, with a home page tile): anyone signed in with an account linked to an employee, or a subcontractor account for its own firm, sees the RAMS they were briefed on, reads them and confirms there.
- The briefing records the confirmation: when it was given, and whether it came from the person's account or a one-time link (with the name they typed). It only counts for the version briefed while that version is the approved one.
- The worker's copy is the RAMS itself, set out for a phone. It leaves out the people and cards (Part F) and the sign-on sheet (Part L).
- The briefing page shows how many people have confirmed the current version on their own phone. The printed RAMS marks them in Part F and on the sign-on sheet.

### Changed
- The briefer's record still counts as signed for anyone without a phone. Who still needs briefing is worked out the same way as before.

### Security
- /sign-rams is a public path with its own rate limit. The token is the only key, it opens one briefing, and only its sha256 is stored. The generic pages never read it.

## [6.182.0] - 2026-12-06

### Added
- **RAMS review triggers.** An approved RAMS is flagged "Review needed", with the reason, when:
  - a library task it uses gets a new approved version, or is retired (a RAMS approved on a task that has already moved on is flagged as it is approved)
  - an accident or near miss is reported on its site. The flag gives only the category and date, never the injury or the person.
  - someone who can build RAMS for the site presses "Review needed" because the work, plant, team or conditions changed, or the client or principal contractor asked
- Flagged RAMS raise a Health & Safety task for the H&S people and the site's managers ("RAMS needs review"). It closes itself once the review is dealt with.
- The RAMS page shows the flags, who is planned on the site but not briefed on this version, and three actions:
  - **New version:** a draft copy at the next version, with library tasks brought up to date and each task to be checked for the site again. The old version stays in use until the new one is approved, which supersedes it (by the builder or the generic form) and means everyone is briefed again.
  - **Record review:** reviewed with no change, with a note and an optional next review date (Health & Safety at approve). Clears the flags; nobody needs re-briefing.
  - **Review needed:** the manual flag.
- Each RAMS page links to the version it replaces and to any version written since.
- Briefings on earlier versions count towards "who needs briefing again": people briefed on version 1, named operatives included, show as unbriefed on version 2 (RAMS page, briefing page and printout).

## [6.181.0] - 2026-12-06

### Added
- **Printable RAMS** (`/rams/:uuid/print`, and a Print button on every RAMS). One A4 document, saved as PDF from the browser, laid out as Parts A–L:
  - A: the job, client, dates, CDM role, principal contractor and designer, F10, who prepared and approved it (with the reason if the author approved it), review date and the competent person
  - B: site checklist; C: risk scoring matrix; D: hazards and controls; E: other assessments, substances and rescue plan
  - F: people and cards. Everyone planned on the site in the usual window, anyone briefed, and named operatives, with their cards. Training the tasks need is flagged when missing, expired or never checked; so is no site card, or any card held that has expired. First aiders are worked out from in-date certificates.
  - G: plant; H: sequence of work; I: PPE
  - J: emergencies (the site's A&E, access, what3words, first aid and assembly point, with the company emergency procedure); K: welfare (the site's facilities and the company standard)
  - L: a sign-on sheet with everyone's name and card number filled in, plus blank rows
  - The company policy statement prints after Part A. A draft or superseded RAMS prints marked "not for use". Hand-written RAMS print their own scope, hazards and controls in place of the builder parts.
- **RAMS briefing**:
  - Name a subcontractor's operatives who have no record of their own, against the firm.
  - Record how it was explained (read through together, demonstration, interpreter, translated copy, pictures) and the language or the interpreter's name.
  - The page lists who on the site hasn't signed the current version, and links to the printout.

## [6.180.0] - 2026-12-06

### Added
- **RAMS builder** (`/rams/build`). Pick a site and tick the kinds of work from the task library. The RAMS fills itself in: each task's hazards, controls and scores, its steps between the company's standard opening and closing steps, the PPE and assessments it needs, and its plant and hazardous substances. Site details, dates and the CDM role and F10 come from the site.
  - **What makes it the site's RAMS:**
    - a "Checked for this site" tick and an "Extra hazards here" box on each task
    - the site checklist (overhead lines, buried services, asbestos, public nearby, access, ground and water, protected trees or wildlife, lone working, young or expectant workers). A Yes needs a note and adds a site hazard row to score.
    - extra site hazard rows and steps
    - vehicles booked onto the site, picked as plant
  - PPE the tasks need can be added to but not removed. Tasks can be added or taken off later; taking one off removes its library rows and unchanged steps.
  - Who can build: admins and Health & Safety at edit on any site, and Site Managers and Supervisors on their own sites.
- **Approval of a built RAMS** on its page, by Health & Safety at approve. It is refused until:
  - every task is checked for the site, and every checklist question is answered, with a note on each Yes
  - every hazard is scored and has controls, and none is still Very high
  - there is a sequence of work
  - there is a rescue plan for work at height or in a confined space
  - the site's emergency details are filled in

  A second person approves by default. An admin can approve their own RAMS by giving a reason, which is kept on the RAMS. The review date is the site's end date or 12 months, whichever comes first.

### Changed
- The RAMS page now shows a built RAMS in full (tasks, checklist, hazards with their source, sequence, PPE, assessments and plant), and a hand-written one as before. The Health & Safety overview's "Write a RAMS" is now "Build a RAMS".
- A built RAMS can't be edited or approved through the generic form; that form stays for RAMS written by hand.

### Fixed
- Page titles no longer cut the S off acronyms: "RAMS details", not "RAM details".

## [6.179.1] - 2026-12-06

### Removed
- **Weekly Attendance (Management) page (`/weekly-management`).** It was the `/weekly` grid with the pay hidden, and everyone who could open it could already open `/weekly`. Its dashboard tile, its access entries and its line on the Help page are gone. Old links and bookmarks now go to `/weekly` for the same week.
- With it go the extras only that view drew: the headcount and approval-rate cards, the activity breakdown, employees split by department, the holiday-balance column (holiday days left are on the weekly sheet) and the paid-on-the-day purchase markers.
- The old read-only weekly grid templates (`attendance/weekly.ejs`, `partials/weeklyTable.ejs`), which nothing drew any more.

## [6.179.0] - 2026-12-06

### Added
- **Emergency and welfare details on each site.** A new page at `/site/:uuid/emergency` records the nearest A&E (name, address and phone), how emergency services get onto the site, what3words or an OS grid reference, where the welfare facilities and first aid kit are, the assembly point, and any other notes. what3words and grid references are checked and tidied as they are saved. A card on the site page shows them and lists what is still blank. The same people who can edit the CDM section can edit these: admins and Health & Safety at edit on any site, and Site Managers and Supervisors on their own sites.
- **Company health and safety standards.** A new page at `/health-safety/standards` holds the texts that are the same on every job: the policy statement, the emergency and accident procedure, the welfare standard, and the competent person for health and safety advice. Health & Safety at view can read them; Health & Safety at manage and admins can change them. They are kept as settings (Configuration → Health & Safety standards, locked to this page) and will print on every RAMS. Linked from the Health & Safety overview.

## [6.178.1] - 2026-12-06

### Fixed
- **Vehicle deployment dialog.** The Driver, Location and Site lists showed `"” None "”` instead of `— None —` (the dash had been saved with the wrong text encoding), and a long driver or site name pushed the dialog wider than its box so it scrolled sideways. The dashes are fixed, the lists now shrink to fit, and the gap between Start and End mileage shows a dash again. The same broken dash is fixed in comments in the sites and weekly attendance tables.

## [6.178.0] - 2026-12-06

### Added
- **RAMS task library.** Health & Safety can write a generic risk assessment and method statement once for each kind of work, then reuse it on site RAMS (from PR 3). Each task has a scope, a hazard table (who is at risk, likelihood and severity before and after controls on the 5×5 matrix, and the controls), numbered method steps, PPE, required cards and training, the other assessments it needs (COSHH, lift plan, rescue plan, ...), plant and substances. The risk band shows as you pick the scores. The editor saves drafts and always offers three blank hazard rows, with "Save and add more rows" for more.
- **Approval and versions.** A task is approved by Health & Safety at approve, and only if every hazard is scored before and after, has controls, there are method steps, and no hazard is still Very high (20–25) after controls. Approval needs a second person by default. An admin can approve their own task by writing a reason, which is recorded and shown on the task. An approved task isn't edited: "Make a new version" drafts a copy, and approving the copy supersedes the version before. Approved tasks can be retired. Only drafts can be deleted.
- **Yearly review.** Approving sets a review date (12 months unless one is given). "Reviewed, no changes" moves it on without a new version. Review dates feed the Health & Safety reminders and Upcoming system tasks.
- Task library tile on the Health & Safety overview, and a RAMS Task Library guide on the Help page.

### Changed
- A model's CRUD config can now list `customRoutes` (create, update, delete) to turn off those generic routes when its own routes handle them. A model with its own delete gets no bulk delete either.

## [6.177.0] - 2026-12-06

### Added
- **Site map page (`/sitemap`).** Lists every page the signed-in person can open, one card per area in the overview order, with a filter box. It uses the same page list as the search box, so the two always agree on what someone can reach. Dashboard tiles are filed by their first department: under the matching area, or under Attendance & holiday, Website or Your account. Linked from the footer, from the search page's Pages group ("All pages"), and from the "Nothing matches" message.
- **Search finds the site map.** "sitemap" and "site map" both list it under Pages. Pages can now carry search keywords alongside their description.

## [6.176.0] - 2026-12-06

### Added
- **CDM section on each site.** A new page at `/site/:uuid/cdm` asks five questions: business or householder client, one contractor or more, who is principal contractor and principal designer, expected working days and most people on site at once, and whether we do design work. From those it shows our CDM 2015 role (sole contractor, principal contractor or contractor), whether the project is notifiable and who sends the F10, our duties, and the documents and arrangements due, each with who provides it and a status, date and note. The F10 reference and date are recorded there too. Admins and Health & Safety at edit can fill it in on any site; Site Managers and Supervisors on the sites they are named on.
- **CDM card on the site page.** Shows the role, notifiable status (with the F10 reference), how many documents are still to do, any warnings, and a link to answer or edit.
- **CDM reminders.** The Health & Safety reminders job now raises tasks, dated by the site's start date, for a planned site whose CDM questions aren't answered, a notifiable project with no F10 reference, and a construction phase plan not marked done. They go to the Health & Safety people and the site's managers, close themselves once sorted, and show on Upcoming system tasks.

### Changed
- The CDM answers are kept out of the generic site form and list, so a site edit never overwrites them.

## [6.175.3] - 2026-12-06

### Fixed
- **Every list opens its records.** Lists link a row to its record through the title column, so a list whose model has no title (email types, payroll runs, products, bank rules and about 20 more) showed rows that couldn't be opened or edited from the table. The first column now links instead. Found by creating every model from the UI on the local Docker test.
- **A list of fixed choices gets tick boxes.** A field holding several values from a set (an email type's channels) showed a bare text box, and anything typed failed with "must be one of the listed options". The create and edit forms now offer one tick box per choice.
- **A plain list typed as "a, b" is saved as two entries.** Text boxes for lists of values (home layout areas, weekly sheet added/removed) saved "a, b" as one entry. Commas and new lines now separate entries, and the form says so.
- **Pattern-checked fields say what they expect.** Job role slugs, overview keys, weekly sheet Mondays and home/nav pins only answered a wrong value with "is invalid". Each now shows its format under the field.

## [6.175.2] - 2026-12-06

### Fixed
- **A second vehicle without a VIN can be created again.** Creating one failed with "vin is already used by another record" because a vehicle already had an empty VIN saved, and the unique check counts an empty value as a VIN. At start-up, empty VINs, engine numbers and insurance policy numbers are now removed from vehicles, and any of those unique indexes the database holds without `sparse` are rebuilt. A blank one is saved as no value from now on.

## [6.175.1] - 2026-12-06

### Fixed
- **A missing written statement of terms no longer closes itself after 90 days.** The HR records check only looks at people hired in the last 90 days, so once a starter passed that mark their open "[MISSING] Written statement of terms" task was closed as stale while the statement was still missing. Now the window only decides when a reminder is first raised. Once it's open, it stays open until the issued date is recorded on the employee or someone completes the task. People hired more than 90 days before the check started are still not flagged. Found with the Upcoming system tasks page.

### Changed
- On Upcoming system tasks, the "Will close themselves" note now also says an item can close because it has moved out of the check's range, not only because the record was updated or the person or vehicle is no longer active.

## [6.175.0] - 2026-12-06

### Added
- **Cancel old ones** for emails that gave up more than 7 days ago (`POST /admin/emails/outbox/cancel-old-failed`, on the hub and the outbox). They are marked cancelled: kept in the outbox under Cancelled, never sent, and no longer counted as failed.

### Changed
- **Try again only re-sends emails that gave up in the last 7 days.** Older ones hold reminders that are now wrong ("due in 7 days" from months ago); the button used to re-queue every one of them. It now leaves them out and says how many it left. The hub shows how many failures are older than 7 days and explains why.
- Resending a single email that gave up more than 7 days ago asks first, saying how old it is.

## [6.174.4] - 2026-12-06

### Fixed
- **Employee day and week rates from Staffology.** The Staffology rate sync copied only the hourly rate, and the employee's other rates are worked out from contract hours, so anyone without contract hours showed £0.00 daily and weekly rates on `/employees`. When Staffology has a day rate too, the sync now copies it and works the weekly (day × working days per week), monthly and yearly rates out from it. Staffology's day rate wins over one worked out from contract hours. Runs hourly and from **Update rates from Staffology**.

## [6.174.2] - 2026-12-06

### Changed
- **Email & Notifications hub shows delivery** (`/admin/emails`). It listed types and a rotation setting but said nothing about whether emails arrived; the emails that gave up only showed on the jobs page. Now:
  - A Delivery card: waiting, sent in the last 24 h and 7 days, and gave up, each linking to the matching outbox list. When emails have given up, the three most common reasons (grouped so the same SMTP error for different addresses counts once, addresses hidden), which types they hit, and Try all again.
  - The types table adds, per type: sent in the last 30 days, when it was last sent, how many gave up, and how many people have turned it off. Off types are dimmed; types that can't be turned off say so.
  - The page links are a compact row, and the unsubscribe-link setting moved to a Settings card at the bottom, in plainer words.
- **Outbox filters** (`/admin/emails/outbox`): status chips with counts (All, Waiting, Sent, Gave up, Cancelled) and a type picker, as `?status=` and `?type=`.

### Fixed
- **Rotate now** on the hub and **Delete** on Email types used inline `onsubmit` confirms, which the CSP blocks, so they ran with no warning (Rotate now breaks every unsubscribe link already sent; Delete cannot be undone). Both now ask first via `data-confirm`, as does Retry all failed.

## [6.174.1] - 2026-12-06

### Changed
- **Background Jobs page rebuilt** (`/admin/jobs`). It was one card per job in registration order, about ten screens long, with raw JSON results (long ones cut mid-word). Now:
  - Jobs sit in sections (Documents, Bank, People & pay, Reminders & compliance, System) with a jump bar, and each has a plain-English title beside its name (`mongoose/config/jobGroupsConfig.js`; a test fails if a registered job is missing).
  - One compact row per job: status, how often, last run ("4 min ago", with duration) and next run. Open a row for the description, last error and what the last run found, shown as labelled figures (non-zero ones highlighted) with the raw JSON one click away.
  - Jobs that failed their last run are listed first with their error and a Try again button.
  - A summary counts failed, running, not-yet-run, manual-only and module-off jobs. The email outbox card links to the outbox, where the given-up emails can be resent.
  - Manual-only jobs ask before running; Run buttons show they're working while the job runs.
- `data-submit-once` uses the button that was pressed, so it also works for a button outside its form (`form="…"`).

## [6.174.0] - 2026-12-05

### Added
- **Upcoming system tasks** at `/tasks/upcoming` (admin), linked from the Tasks overview and Background Jobs. It shows what the compliance jobs (fleet, HR contracts and right to work, HR records, Health & Safety) will do, as of the next run or 7, 30 or 90 days ahead, if no record changes first: which tasks will be created (on the next run, or from the date each comes into range), which open ones get new wording (EXPIRING → EXPIRED) or are added for more people, which close themselves, and which are already open or completed. It also gives each task's due date, priority and how many people get it. Nothing is created from the page. A job whose module is switched off, or that has nobody to give tasks to, says so. If a check fails, its error is shown and nothing it would close is listed.

### Changed
- Each compliance scan now works out its reminders in a read-only step (`collectReminders`, `collectExpiryReminders`, `collectHrRecordReminders`) before writing tasks. The preview uses the same step, so it can't drift from the jobs. The jobs behave as before. They also take a `now` option, and their daily summary emails are dated by it.

## [6.173.1] - 2026-12-05

### Changed
- **Admin page sorted into sections.** `/admin` was 18 tiles in one unordered list with titles only. They now sit under People & access, Settings, Health & logs, Data & privacy and Reference, each with its one-line description, under a short intro. Departments can opt in to tile descriptions (`describeTiles`) and an intro line (`intro`) in `departmentsConfig.js`, and set a heading order in `tileGroupOrder`.
- Data Check, Overview Settings, Job Roles, Licence and Branding have their own icons instead of the generic table icon.
- The Users tile says what the page is for instead of "View all Users records in a table".

### Added
- **Maintenance Mode** becomes a highlighted card while maintenance is on, and **Background Jobs** shows how many jobs failed their last run. Both are read live, not cached.

## [6.173.0] - 2026-12-05

### Added
- **Staffology API log** at `/logs/staffology` (admin), linked from App Logs beside KashFlow and Paperless. It merges hcs-app's own Staffology calls (connection Test, employer lookup, payslips), stored in a new capped `staffologyApiLog` INTERNAL collection, with hcs-sync's sync calls read from `staffologyapilogs` in the Staffology database (hcs-sync 0.21.0+). Each row shows where it came from, the path, status, duration and error; hcs-sync rows also show the run ID, trigger, attempt and whether it was retried. Response bodies are payroll data, so only their shape is kept, and the API key is never logged. JSON at `/logs/staffology/data`.

## [6.172.1] - 2026-12-05

Found by attacking the licence check (6.170.0) on a local deployment with licensing switched on.

### Security
- An admin could undo a cancellation or downgrade: revert the licence key on the Configuration page, then paste back an older licence under Admin → Licence. The "older than the one installed" check had nothing left to compare against. The Configuration page also saved any licence pasted there with no checks at all, including one issued to another company. The licence key is now locked to Admin → Licence: Configuration shows it but can't save, revert or adopt it.
- New optional `LICENCE_DEPLOYMENT_ID` (set by whoever runs the deployment, not on the Configuration page): when set, a licence whose deployment id differs is invalid. Every deployment checks against the same public key, so without it a valid licence issued to another company was accepted too.

### Fixed
- Revert on the Configuration page now only takes a key from the group it was posted to.
- In `compose.env.example`, a `\n` in the licence notes had become a real line break, leaving a line that wasn't commented out.

## [6.172.0] - 2026-12-05

### Added
- **Sickness absence** (`absenceRecord`, `/absenceRecords`): one record per spell, with the dates, reason, whether it was self-certified or work-related, the fit note (received date, "not fit" or "may be fit", valid until, adjustments advised) and the return-to-work conversation. The overview shows who is off now, spells over 7 days with no fit note, and people back at work with no return-to-work recorded. The model also has helpers for calendar days, "needs a fit note" and the Bradford factor.
- **Family leave** (`familyLeave`, `/familyLeaves`): maternity, paternity, adoption, shared parental, unpaid parental, neonatal care, carer's and bereavement leave. Records the due or placement date, when notice arrived, the dates, keeping-in-touch days and which statutory pay applies. Statutory maximum lengths and KIT-day limits are checked.
- **Disciplinary and grievance cases** (`hrCase`, `/hrCases`): disciplinary, grievance and capability cases through the Acas stages (raised, investigation, hearing with companion, outcome, appeal, closed). A written warning needs its expiry date. The overview shows open cases, hearings in the next 14 days and live warnings.
- **Reviews** (`employeeReview`, `/employeeReviews`): probation reviews, appraisals, one-to-ones and return-from-leave reviews, with objectives and the next review date. A probation review's outcome is copied onto the employee; an extension moves the probation end date to the next review.
- **Starter and leaver checklists** (`employeeChecklist`, `/employeeChecklists`): a tick per step (written statement, right to work, payroll details, pension assessment, policies, induction, PPE and accounts for a starter; notice, final pay, holiday, P45, kit, vehicle, accounts and exit conversation for a leaver). A checklist marks itself complete when every step for its type is ticked.
- **Health surveillance** (`healthSurveillance`, `/healthSurveillances`, Health & Safety): HAVS, skin, hearing, lung function and night worker checks, with the outcome, restrictions, provider and next due date.
- **Employee record fields**: date of birth (for the minimum wage age band), home address, probation end date and outcome, the dates the written statement of terms was issued and signed, and leaving details (notice given, last working day, reason). The Employees overview adds "No written statement recorded", "Probation ending in 30 days" and "No date of birth".
- **HR Records card** on the employee page: each HR record type the viewer can list, with this person's count and a link to their records.
- **Daily HR reminders** (new `hr-records` job): tasks and one daily email for probation reviews due within 30 days, new starters (last 90 days) with no written statement, sickness over 7 days with no fit note, return-to-work conversations not recorded, and reviews due within 14 days. They go to admins and job roles with HR at approve, and close themselves once the record is updated. Titles name the person and what to do, never an absence reason.
- The `training-expiry` job also reminds before health surveillance checks are due. These go only to admins and Health & Safety at approve, in a separate email, and never give the outcome. The person gets their own reminder.
- Records of processing: new activities for employment records (absence, leave, reviews, cases) and health surveillance.

### Security
- New `approveModels` on a permission group: models that open only from approve up, never at view or edit or on a project scope. Sickness absence, family leave and HR cases are HR `approveModels` (Payroll / HR Officer, Director). Health surveillance is a Health & Safety one. An Office Manager (HR at edit) gets reviews and checklists but not health, pregnancy or conduct records.
- Employees read their own absence, family leave, reviews and health surveillance. They don't see HR cases or checklists.
- Health and confidential fields of the new records are stored as "[redacted]" in the audit trail, and single-record reads of absence, family leave, cases and health surveillance are logged.

## [6.171.1] - 2026-12-05

### Added
- **Sitemap generator.** `npm run sitemap` writes `docs/SITEMAP.md` and `docs/sitemap.json`. They list every route the app serves: method, path, which roles can open it, and the route file it comes from. It reads Express's own route tables, so the generated list and record routes are included, and it needs no database. `npm run sitemap -- --check` fails if the committed files are out of date, and `tests/sitemap.test.js` runs that check.

### Changed
- The role guards in `authService` (`ensureRoles`, `ensureRole`, `ensureAnyRole`, `ensureModelAccess`, `ensureDepartment`) now carry an `__access` label that says what they check. This is for the sitemap only; what they allow is unchanged.
- The sitemap lists the database wizard and the first-run page as conditional (they are never served together), and builds the wizard's router from its factory. It lists primary roles only: access that job roles get through permission groups isn't shown. Today it covers 997 routes. After adding, removing or re-guarding a route, run `npm run sitemap` and commit the result, or `npm test` fails.

## [6.171.0] - 2026-12-05

### Changed
- **Contracts are now Sites.** The site record (title, address, dates, Site Managers, and what attendance, inductions, RAMS, briefings, accidents, tasks and vehicle deployments hang off) was called a contract. It is now a site everywhere: the model (`site`), its collection (`sites`), the `siteId` and `siteAssignmentId` fields, the pages (`/sites`, `/site/read/…`, `/overview/site`), menus, overviews, search, help, flash messages, and the permission and module settings.
- A site's own address field is labelled "Address" (it was "Site or area").
- On a job, the link to its site is labelled "Site record", since "Site" is the job's address.
- An employee's employment contract (terms, hours, contract dates and expiry alerts), the Contracts Manager job role, subcontractors and the CIS help on construction contracts keep their names.

### Added
- A start-up migration moves stored data across once:
  - renames the `contracts` collection to `sites` (it leaves both alone if `sites` already holds records);
  - drops the indexes keyed on the old fields before moving them, renames `contractId` and `contractAssignmentId` on every record, and rebuilds the indexes;
  - renames users' custom permissions, home page pins and overview overrides that named the old model or pages.
  The audit log is left as it was.
- Old addresses (`/contract/…`, `/contracts…`, `/overview/contract`) redirect to the new ones, so links in emails, tasks and bookmarks keep working.

## [6.170.0] - 2026-12-05

### Added
- Licensing for managed deployments. When the deployment sets `LICENCE_PUBLIC_KEY` (hcs-control's Ed25519 public key), the app checks a signed licence (`LICENCE_KEY`, kept in the config store) that lists the paid add-ons and the paid-up date. Finance and Payroll are now paid add-ons: where licensing is enforced they are off unless the licence includes them, and CIS, Bank and Job Register follow Finance. A page that is off because of the licence says so instead of pointing to Configuration. Without `LICENCE_PUBLIC_KEY` nothing changes: every module is available and the app is never read-only.
- Read-only mode when the licence lapses. After the paid-up date there is a grace period (14 days unless the licence says otherwise), with a banner for admins. After it, or when the licence is missing or fails its checks, signed-in people can still view and export everything, but every change answers 403 with an explanation. Signing in and out, keeping a session alive and installing a licence still work. Admins see a warning banner from 30 days before the paid-up date.
- Admin → Licence (`/admin/licence`): the licence's company, plan, paid-up and read-only dates, which modules it covers and whether each is on, the last check-in, a Check in now button and a box to paste a licence key. A pasted licence must pass the same checks, be for the same deployment, and be no older than the installed one.
- A daily `licence-check-in` job for deployments with `CONTROL_PLANE_URL` and `CONTROL_PLANE_TOKEN` set. It reports the version, licence state, modules in use and user count to hcs-control and installs the licence sent back. If hcs-control can't be reached, the app keeps its current licence.

## [6.169.0] - 2026-12-05

Stale KashFlow links on the Documents overview were nearly all duplicates. The same invoice was already in KashFlow, keyed by hand, when the document was sent, and someone later deleted the app's copy. They only appeared from 27 November, once hcs-sync started marking purchases deleted in KashFlow.

### Changed
- **Clear Now is now Fix Now.** A stale link moves to the surviving purchase when there is exactly one clear match: same supplier and total, the same reference or issue date, and not linked to another document. The move is written to the Paperless fields and the document's history. The rest are cleared as before. The document's state isn't changed, so a deleted duplicate is never offered for sending again.
- The stale panel shows what Fix Now will do to each document ("move to #…", "clear", or "wait" while held).

### Fixed
- Clearing a stale link now also clears the KashFlow fields in Paperless and in hcs-app's copy of them. Before, the next ingest read the dead purchase number back from Paperless and linked it again, and the overview counted the leftover fields as drift.
- Linking a document from its Paperless KashFlow purchase number, and the Match Purchase search and confirm, skip purchases deleted in KashFlow.

## [6.168.3] - 2026-12-05

### Fixed
- Opening a record from a list (a purchase, an invoice, an employee, any model) showed "Page Not Found" since 6.166.9. That release had the dashboard import a helper from the CRUD routes file, which loaded the routes before the database connected, so no read, edit, create or delete pages were made. The CRUD routes now add any that are missing once the models have loaded, whenever the file was first imported.

## [6.168.2] - 2026-12-05

Found by running the reader over every saved reading fixture and comparing its guesses with what was entered, then throwing made-up documents at it. Header fields read correctly went from 86–95% to 92–100%. Reader version 17, so documents are read again.

### Fixed
- Labels with a word before them ("Copy Invoice No."), "Invoice / Tax Date", "Goods Value", "VAT @ 20%" and "Total inc VAT" are now read.
- A receipt with only "Amount: £100.00" fills the goods with the amount and the VAT with nothing, but only when VAT isn't mentioned anywhere except a VAT number. "VAT included at 20%" leaves both for the person.
- "£275.00p" reads as £275.00.
- A figure printed a little lower than its label now goes with that label, not the row underneath.
- When the only total is a generic "Total Amount" and there's a separate VAT figure, the total counts as the goods.
- A date with the time in front of it ("21:02 30/11/2026") is read. The box drawn around a date that has a time is now in the right place.
- Shadow report: changing a document's type to Supplier Statement in hcs-app made Paperless email the statement (WF2) straight away, but hcs-app recorded no send. The report then listed it as "Paperless sent, hcs-app recorded nothing". When the statement already has Paperless's emailed tag after the change, hcs-app now records Paperless's send, the same way it does when it follows a tag.

## [6.168.1] - 2026-12-05

### Changed
- When a document prints no VAT and goods are the total, the Total VAT hint now says "None on the document, so 0" instead of "Matches the document". Nothing is printed for it to match.

## [6.168.0] - 2026-12-05

### Added
- Winning a job makes its contract, the site record its people, inductions, RAMS and briefings hang off. It waits for the job's project number (winning a job without one makes the contract when the number is added). The contract is named "<project number> <site>", is Planned, starts on the job date, and is on the job's KashFlow project and won quote. The save says it was made and asks for its Site Manager.
- An open contract already on the job's KashFlow project (one made by hand) is linked instead of a second being made. A job that already has a contract only gets that contract's missing KashFlow links filled in, never overwritten.
- Completing a job marks its contract Completed, unless another open job still uses it.
- The job page links to its contract.
- "Make missing contracts" on the Job Register (admins) gives every open job with no contract its contract, by the same rules as a win. This covers jobs won before this release and imported ones, since the workbook import doesn't make contracts. Completed and cancelled jobs are left alone.

### Changed
- The weekly sheet's "Jobs for allocation" lists won jobs nobody is booked on yet, whether or not they have a contract, since every won job now gets one.

## [6.166.9] - 2026-12-05

Found by breaking a local Docker run on purpose (stopping and freezing the database, restarting the app, ending a session mid-form, sending bad posts, hitting the rate limit) and watching what a signed-in employee saw.

### Fixed
- A stopped or frozen database showed a page that kept loading for 30 seconds to over a minute before the "temporarily unavailable" page. Driver timeouts now notice it within about 5 to 10 seconds. They can be changed with `MONGO_SERVER_SELECTION_TIMEOUT_MS`, `MONGO_HEARTBEAT_FREQUENCY_MS`, `MONGO_CONNECT_TIMEOUT_MS` and `MONGO_SOCKET_TIMEOUT_MS`.
- When a form was sent while the database was down, the "temporarily unavailable" page retried the form's address as a page and, once the app was back, showed "Page Not Found". It now says what was sent wasn't saved, and goes back to the page the form was on.
- A form sent after its session had ended (12-hour lifetime, or signed out in another tab) gave a blank page reading "Forbidden (CSRF)". The person now goes back to the page, or to sign in when the session is gone, with a message that nothing was saved. Scripts get JSON.
- If MongoDB wasn't reachable when the app started, the app showed the maintenance page until someone restarted the container. It now tries again every 10 seconds (`MONGO_STARTUP_RETRY_SECONDS`).
- A post the app couldn't read, or one too large to accept, showed "400 - SyntaxError: Expected property name…" or "413 - PayloadTooLargeError" as bare text with no way back. These errors now show a plain explanation on a page with a Go back button. An unexpected crash says "Something went wrong" instead of showing the code's internal error. The detail is still logged.
- Hitting the rate limit showed a bare line of text. Browsers now get the app's error page, and scripts get JSON.
- The home page's Tasks card offered View all, New Task and a link on each task to people who can't open those pages, so every one of them ended in "Access Denied". The links now appear only for people the task pages let in.
- "Frequently Visited" counted pages that failed: 404s, 403s and form addresses, so it showed dead links. It also kept every URL a person typed in their session. It now counts only pages that opened, and keeps a short list.
- The security log recorded the wrong actor for a sign-in made in a browser that was still signed in as someone else.

### Security
- The database setup wizard at `/setup` needs no sign-in. It appeared whenever the app started without being able to reach a database, including a restart of a working deployment that relies on the default host names. Anyone who reached the site then could point the app at their own database, or use the wizard's connection test to probe the internal network. The wizard now appears only on a fresh install. A deployment that has used a database waits for it instead.
- A failure while explaining a refused CSRF token can no longer let the request through. It stays refused.
## [6.166.8] - 2026-12-05

### Fixed
- The invoice reader reads a receipt's "Date and Time: 30/11/2026 21:02" as the invoice date (MerseyFlow). A date with a time after it is read as the date wherever it's printed.

### Changed
- When a document prints no VAT and its goods are its total (a MerseyFlow top-up receipt), the reader gives total VAT as £0.00, shown as worked out rather than found on the page.
- When a document has no lines to read, the entry screen offers one line for the whole of total goods ("Fill one line for the whole amount"), quantity 1, at the invoice's VAT rate. The description is left for you to type.

## [6.166.7] - 2026-12-05

### Fixed
- The invoice reader reads the items table in a Toolstation order email: quantities printed as "x1" count, so each line is read with its description, code, price and total.
- "VAT" on one row and "Total" on the row under it are no longer read as one "VAT Total" label, which put the invoice total in Total VAT.
- When the subtotal already includes VAT (it equals the total), total goods is the total less VAT, shown as worked out rather than found on the page. The VAT-inclusive line prices then become net, so goods + VAT add up to the total.

## [6.166.6] - 2026-12-05

Found by driving every generic create, edit and read page in a local Docker run.

### Fixed
- A record a model's own rule refuses (an IR35 employee with no supplier, a GDPR request reviewed by its requester, an accident report naming both an employee and a subcontractor, a task that recurs with no due date, and the like) no longer shows a server error page. The form comes back with the rule's message and keeps what was typed.
- A value that must be unique and is already taken (a phone number another user has, a job's project number) now says so beside the field instead of showing a server error page.
- Read pages no longer fail with a server error for a record holding a list of words or rows that aren't payment lines (bank matches, email types, payroll submissions, statement imports).
- Pickers for links to Payroll Run, Payroll Entry and Statement Import now list those records. The form offered a text box that could only fail with "isn't a valid objectid".
- Sub-records with no form control of their own (bank rule conditions, bank lines, a job's quotes and invoices) are shown read-only instead of as a text box that always failed with "isn't a valid embedded".
- A text box whose default is worked out by code no longer shows that code as its placeholder ("Default: () => ({})").
- A rejected item in a list is named by its field ("Pinned is invalid") rather than its position ("0 is invalid"), and the message sits beside the field.
- The profile page's list of pages a person can open no longer links to My pay when payroll isn't in Staffology mode (it answered with a 404), or to a page in a module the company has switched off.
- Models with no configured title read as words: "Create Bank Rule" and "Bank Matches" rather than "Create BankRule" and "BankMatchs".

### Security
- Mongoose updated to 8.24.12 for two advisories: a `sanitizeFilter` bypass through internal query operators, and `sanitizeProjection` letting a query include fields marked `select: false`.
- Audit log and security event records can no longer be created, edited or deleted through the generic pages. They stay listable and readable; only the app writes them. KashFlow and Paperless API logs and workbook imports can no longer be created or edited there either.
- The generic App Config pages are gone. They listed the encrypted form of secret settings and let any key, the session secret included, be overwritten or deleted without the checks at Admin → Configuration, which stays the place to change settings.

## [6.166.5] - 2026-12-03

### Fixed
- Submitting a work or training day with no location or project no longer shows a server error page. The form says under Location that the day needs a location or a project, and keeps what was typed. When the company has no projects or locations yet, the form says so, and says that sick, holiday, leave and off days don't need one.
- An employee raising their own holiday request no longer sees Employee, Status or Review Notes on the form. The server already set who the request is for and kept it pending. It now also drops review notes an employee sends, since those are the approver's. Hiding Employee also keeps the list of every active colleague off the employee's page. Admins, and employees whose job role gives HR edit, keep every field. The generic create form takes a new per-request `formHideFields(req)` option for this.
- Employees can find holiday requests: Request holiday and Your holiday requests now appear on the Attendance and User pages, for employees only (a new `onlyRoles` option on custom tiles). The Holiday Requests list sits in Human Resources, which employees can't open, so nothing they could open linked to it before.

## [6.166.4] - 2026-12-02

### Fixed
- Record a site induction (`/inductions/record`), the daily attendance page on a day with subcontractors assigned, and the RAMS briefing form no longer fail with a server error. Subcontractors (suppliers) are stored on the REST connection, and these lookups now name that model instead of searching the internal database. A new test flags any lookup of a REST record from another connection that leaves the model out.
- The notifications bell opens your own notifications again. The email outbox list had taken the same address, `/notifications`, so admins saw the outbox and everyone else got "access denied". The outbox list now lives at `/admin/notifications`.
- The Contract Assignment link on an attendance record opens the assignment (`/assignment/read/…`) instead of a missing page.
- On the Accountant page, each account's progress bar shows how much is agreed. The Content-Security-Policy blocked the bar's inline width, so every bar showed as full. It is now a native progress bar.
- An employee or subcontractor not linked to their own record no longer sees attendance tiles that only send them back to Home. Tiles for lists that show only the user's own records no longer show a company-wide count (an employee saw "Attendances 150").
- "Home", the first item in the top navigation, is no longer cut off at the left edge when the menu is wider than the screen.
- The config check no longer warns about `listPath` on 19 list configs. It is a valid key.

## [6.166.3] - 2026-12-02

### Fixed
- The offline page (shown when the app can't reach the server) is styled again. The service worker kept the page together with the app-wide Content-Security-Policy, whose per-request nonce blocked the page's own styles. `/offline.html` now sends its own policy, which allows only that page's style block (by SHA-256 hash), images from the app itself, and no scripts. The service worker cache moves to v5, so devices drop the old copy.
- The offline page no longer logs a failed favicon fetch: it links the precached `/brand/icon-192.png` instead of the missing `/resources/images/favicon.ico`. When an image or the offline page is neither reachable nor cached, the service worker now fails it as a normal network error instead of throwing "Failed to convert value to 'Response'".

## [6.166.2] - 2026-12-02

### Changed
- On the Delete selected confirmation for attendance, each day now shows who and where first: the employee or subcontractor, then the site (the day's job from the Job Register, else its contract, project or location), then the type, status and hours, such as "Alex Smith · 41010 1 Test St · Work · Approved · Hours worked: 8". Other lists keep showing their columns in list order. Plain values read as words ("Work", "Approved") rather than as stored.

## [6.166.1] - 2026-12-02

### Fixed
- The Delete selected confirmation page lists records you can recognise instead of their ids. A record whose list links on a date (attendance) is labelled with the date, such as "Mon 5 Jan 2026", and each record shows its other list columns beneath, with people, sites and projects by name as on the list page, such as "work · approved · Alex Smith · Hours worked: 8".

## [6.166.0] - 2026-12-02

### Changed
- Days imported from the weekly attendance workbook (`/weekly-sheet/import`) are approved straight away, by the admin who ran the import, instead of waiting as pending for the two-stage approval. As with any final approval, each employee day gets its current hourly rate saved and holiday accrual runs. The notice each person gets now says the days were recorded and approved, and to tell the office if any are wrong. Days imported before this release are unchanged: use Approve all on `/attendances` for those.

## [6.165.1] - 2026-12-02

### Security
- minimatch 11.0.4 → 11.0.10 (via ejs → jake → filelist) for GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4 and GHSA-hqmv-qgp3-jx75: slow compiles of long wildcard patterns, `escape()` output that doesn't match the literal input, and a pattern cache that can exhaust memory.
- ws 8.21.0 → 8.23.1 (via socket.io-adapter 2.5.9) for GHSA-37g9-w4hg-h9qr, a memory exhaustion from unbounded automatic pong responses.

## [6.165.0] - 2026-12-02

### Added
- **Approve selected** on the Attendances list (`/attendances`). Tick records, as for Delete selected, and each one moves as far as you may take it: approved for the site by its Site Manager, the final approval by a Contracts Manager (not the one who approved it for the site), or approved in one step by admin. Planned days that haven't come yet are left alone. The message counts what was approved and how many ticked records weren't. Up to 100 at a time (`POST /attendance/approve-selected`).
- **Approve all…** beside it approves every attendance record waiting for your approval, on any date and any page, after a confirmation (`POST /attendance/approve-all`). It follows the same rules, and the message counts what's left for another approver.
- Both buttons show to anyone with Site Ops approve (project scope counts); the server checks each record. Records reaching the final approval get their rate saved, holiday accrual and a notice to the person, as with the week's bulk approve.

## [6.164.2] - 2026-12-01

### Fixed
- A supplier statement's matched lines are compared with the invoice total, not only KashFlow's gross. When a credit was netted into a line in KashFlow, the purchase's gross is lower than the invoice, so a line the statement prints at the invoice total was flagged as a different amount. The matcher now takes the total entered from the invoice the purchase was sent from (or linked to), and a line agrees with either that or KashFlow's gross. The Matched table's column is now "Invoice total", with KashFlow's gross beneath it when the two differ. Statement readings are redone (reader version 5) the next time each statement is opened.

### Security
- engine.io 6.6.11 → 6.6.13 (via socket.io) for GHSA-v775-f652-7rv6, a denial of service from an unhandled upgrade error.

## [6.164.1] - 2026-11-30

### Fixed
- Supplier statements marked reviewed in hcs-app are emailed again. Until cutover, hcs-app only records the statement email (`NOTIFY_MODE=shadow`), and Paperless's WF2 really sends it when the statement is updated in Paperless. Review has moved to hcs-app, so nothing updated the statement in Paperless and no email went out. The first Mark reviewed now takes the `inbox` tag off in Paperless, as Complete entry does for invoices. That update fires WF2, which sends the email and adds tag 21. If Paperless can't be reached, the statement is still marked reviewed and the page says to save it in Paperless by hand.

## [6.164.0] - 2026-11-30

### Added
- **KashFlow check** (`/paperless/kashflow-check`, Documents, admins). It lists every document linked to a KashFlow purchase whose purchase net or VAT doesn't come to the totals entered from the invoice, biggest difference first. It uses hcs-app's synced copy of the purchases and never calls KashFlow. Lines with a quantity other than 1 whose rate is one of the invoice's line totals are marked "looks like quantity × line total". Before 6.111.7, that's how a line with no unit price was sent (bricks per thousand, ties per hundred). Each row links to the document's Correct the lines in KashFlow page. A purchase with payments or on a VAT return says to correct it in KashFlow instead. The page also counts documents with no invoice totals and purchases not yet synced. It's linked from the Documents overview and has a dashboard tile.

### Fixed
- `/paperless/ocr/:paperlessId/kashflow-update` (6.163.0) is now in the route access list, like the other document routes.

## [6.163.1] - 2026-11-30

### Changed
- The document details page (`/paperless/ocr/:id`) shows the PDF itself, with zoom, through hcs-app's own file route, as the entry screen does. The OCR text moves into a section below it that starts closed. When the document has been deleted in Paperless, there is no PDF to show, so the OCR text section starts open instead.

## [6.163.0] - 2026-11-30

### Added
- **Correct a purchase's lines in KashFlow.** A document linked to a KashFlow purchase has a new **Correct the lines in KashFlow** button (Documents manage). The page fetches the purchase from KashFlow and shows each line with boxes for its description, quantity, rate and VAT. The invoice's own line is shown beside each one when the line counts match. **Check the totals** shows what the corrected lines come to. **Update KashFlow**, with the confirm box ticked, sends the purchase back to KashFlow. New routes `GET` and `POST /paperless/ocr/:paperlessId/kashflow-update`.
- The corrected lines must come to the invoice's typed totals to the penny, as for a send. Everything else stays as KashFlow has it: the supplier, dates, reference, currency, and each line's nominal code, project and VAT rate. A line whose net changes and has no VAT typed gets its VAT worked out again at its rate.
- It refuses a purchase on a submitted VAT return, because KashFlow won't change those. It also refuses a purchase with payments against it: KashFlow's update replaces the whole purchase, and sending payments back hasn't been tried. Whoever entered the invoice can't change the purchase, the same rule as sending it.
- Each update is recorded in the document's audit log ("Updated in KashFlow", with each line's old and new quantity × rate). hcs-sync is then asked to pull the purchase, so hcs-app shows the new lines straight away.

## [6.162.0] - 2026-11-30

### Added
- **The invoice reader understands discounts.** A line with a discount now reads with its net price per unit, so the entry screen no longer warns that quantity × price isn't the line total. It reads a discount from a Disc / Discount column (a percentage, an amount off the line, or an amount off each unit, whichever makes the total), and a negative percentage printed beside the unit ("ea -15.00%" under "Per"). The printed price and the discount are kept on the read line. Invoices already read are read again.

### Fixed
- A column headed just "Rate" to the right of the VAT column is read as the VAT rate, not as a second price column.

## [6.161.1] - 2026-11-28

### Fixed
- Read-only reference fields (such as an attendance day's Location) no longer show the record id's raw bytes. A reference to a deleted record now reads "Not found (deleted)", and a reference that does resolve shows its name even when the field has no link.

## [6.161.0] - 2026-11-27

### Added
- **Pay rates from Staffology.** When payroll is run in Staffology, each linked employee now takes their pay rate from Staffology instead of the rate typed into hcs-app. Each employee gets their Staffology hourly rate, or their day rate when Staffology has no hourly rate for them. The other rates (daily, weekly, monthly, yearly) are worked out from it as before. So Job Register labour, the pay vs attendance check and attendance pay use the same rate as payroll.
- The rate is copied when an employee is linked or their Payroll ID changes, and every hour after that (new background job `staffology-rate-sync`, part of the Payroll module).
- **Update rates from Staffology** button on Staffology employees (`/payroll/staffology/employees`, admins). It copies every linked employee's rate straight away and says how many were checked and updated. New route `POST /payroll/staffology/employees/sync-rates`.
- **Each attendance day keeps its own rate.** When an employee's day is approved, their hourly rate at that moment is saved on the day. A later pay rise no longer changes what past days cost. Subcontractor days get no rate, because they are paid on their invoices.
- **Rates from closed pay runs.** Once Staffology has closed a pay run, the hourly rate it actually paid is saved on that person's days in the pay period. This replaces the rate saved at approval, and approving again never overwrites it. If two pay runs cover the same day with different rates, the day is left alone and counted as a conflict. This runs every hour with `staffology-rate-sync` and from the Update rates from Staffology button. It needs a newer hcs-sync that copies the pay run's basic rate. Until then, nothing changes.
- **Rate backfill** (`attendance-rate-backfill`, run by hand from Admin → Jobs). It gives past employee days a saved rate: days in a closed pay run get the rate paid, and every other approved day gets the employee's current rate, marked as estimated. It reports how many days it stamped, how many came from pay runs, how many are estimated, plus conflicts and skips. Safe to run again.

### Changed
- Job Register labour, the pay vs attendance check, payroll gross pay and the weekly attendance pay cost an hourly day at its saved rate. A day with no saved rate still uses the employee's current rate. Day-rate days are unchanged. The job page notes how many days are costed at an estimated rate.
- Admins correcting a day, even in a closed week, keep its saved rate. The rate can't be typed into the attendance form.
- On the employee edit form, a linked employee's rate fields are read-only and marked "From Staffology", and a hand-typed rate is never saved. Unlinked employees stay editable. The employee page shows "From Staffology" next to the rates once they have been copied.
- Only rates that differ are changed. If Staffology has no rate for someone (for example a leaver), their hcs-app rate is left alone and stays editable. A zero in Staffology never replaces a real rate.

## [6.160.0] - 2026-11-27

### Added
- **Pay frequency setting** (`PAYROLL_PAY_FREQUENCY`, Settings → Connections → Staffology): Weekly, Fortnightly, Four-weekly or Monthly. Unset means Weekly.

### Changed
- The Staffology payroll dashboard breaks pay down by the pay frequency (tax weeks from 6 April by default) instead of always by tax month. It is still grouped by payment date.
- The dashboard's latest pay run and the pay vs attendance page now open on the latest run of the configured frequency, falling back to the latest of any kind.

## [6.159.0] - 2026-11-27

### Added
- **Pick-list to link Staffology employees** (`/payroll/staffology/employees`, admins). Each unlinked Staffology person gets a list of the hcs-app employees without a Payroll ID: the suggested match first, then active before inactive. Pick one and press Link to set that Payroll ID. New route `POST /payroll/staffology/employees/link`, which takes the employee from the form. The existing checks still apply: the code must be in the Staffology data and must not already be on another employee.

### Changed
- **Better link suggestions.** hcs-app names are often just a first name or a short form, so a suggestion now also comes from the first name matching or being a prefix of it (3+ letters, so Dan suggests Daniel). It is only made when exactly one unlinked employee fits and that employee isn't also the likely match for someone else. An exact full-name match still wins.

## [6.158.0] - 2026-11-27

### Added
- **Staffology payroll mode.** Payroll switches to Staffology when a Staffology API key is saved **and** the Test button on Settings → Connections → Staffology last passed for that key and employer. The test stores a one-way fingerprint of the two, so changing either turns the mode off until the test passes again. In Staffology mode:
  - `/payroll/dashboard` shows Staffology instead: tax-year totals (gross, tax, NI, pensions, net, total cost), the latest pay run against approved attendance, a tax-month breakdown, recent pay runs, and a note when current Staffology employees aren't linked.
  - `/payroll/runs` lists every Staffology pay run, with dates, people, totals and open/closed state. Each run opens the pay vs attendance comparison.
  - `/payroll/employee/:uuid` shows the person's Staffology record and their pay by tax year, with payslips. Only the Payroll ID (the link to Staffology) can be edited.
  - The in-house pay-run tools are hidden and redirect to their Staffology counterparts: run detail, create, calculate, override, lock/unlock, KashFlow journal, FPS/EPS, pension, the submissions log, payroll settings and tax rates. Their generic pages, overview cards and help articles are hidden too. Nothing is deleted; switching the mode off brings them back.
  - Attendance in a pay period Staffology has closed is locked for everyone except admins, as it was for locked hcs-app runs.
- **Payslips** from Staffology's payslip report, fetched live per pay entry and streamed back. They are never stored. Linked from the pay vs attendance page, the employee payroll page and My pay. Each view is audit-logged.
- **My pay** (`/my-pay`, Staffology mode only): a signed-in person's own pay by tax year with year-to-date totals and payslips, through their linked employee's Payroll ID. Anyone else's payslip answers 404. There is a My pay tile on the personal dashboard and a help article.
- Payroll overview actions for the payroll dashboard and pay runs.

## [6.157.0] - 2026-11-27

### Added
- **Staffology pay vs attendance** (`/payroll/staffology`). Payroll is run in Staffology; hcs-sync now copies its employees and pay runs into their own `staffology` database, and this page lines each pay entry up against the approved attendance for the same dates. Each person shows paid gross, tax, NI, net and total cost next to approved days and hours and the expected gross. A row is flagged when:
  - they were paid with no approved attendance
  - they have approved attendance but no pay
  - paid gross differs from expected by more than £1
  - days in the period are still waiting for approval
  - attendance changed after the pay run closed
  - the Staffology employee isn't linked to an hcs-app employee
- **Staffology employees** (`/payroll/staffology/employees`): each Staffology employee and the hcs-app employee it matches. Matching is by payroll code against the employee's Payroll ID; no NI numbers are used. Admins can link an unmatched person to a name-matched employee, which sets that Payroll ID. Refused when the code is already on someone else.
- Recent Staffology pay on the employee's Payroll settings page, and links from the Payroll overview and a dashboard tile.
- **Staffology settings** (Settings → Connections → Staffology): the API key (stored encrypted) and an optional employer ID, plus a Test button that checks the key against Staffology and says which employer it will use. hcs-sync reads them from the new machine endpoint `GET /api/sync/staffology-config`, which accepts only the shared `X-Sync-Api-Key` and returns `{ apiKey, employerId }` uncached. So the key is entered here once rather than in hcs-sync's environment.
- New `STAFFOLOGY` database namespace, `MONGO_DBNAME_STAFFOLOGY` (default `staffology`), also on the setup page. Read-only here; it must match hcs-sync's `STAFFOLOGY_DB_NAME`, and the Mongo user needs read on it.

## [6.156.0] - 2026-11-27

### Added
- **Module switches** (Admin → Configuration → Modules). A company can switch off the parts of the app it doesn't use. Each module is on until it is set to false, so an existing install changes nothing. The modules are:
  - Finance
  - Construction Industry Scheme
  - Bank reconciliation and payments
  - Job Register
  - Payroll
  - Fleet
  - Health & Safety
  - Documents (Paperless)
  - Website
- CIS, Bank and the Job Register need Finance, and are off whenever Finance is.
- People and HR, attendance, holiday, tasks, contracts and projects, policies, users and admin are core and always on.
- A new Help article, "Switching Modules Off", explains this.

### Changed
- **A module that is off is off for everyone, admins included.** Nothing is deleted, and switching it back on restores it.
  - Its pages answer 404 with the reason. Its APIs and webhooks get a JSON 404, ahead of sign-in.
  - It disappears from the navigation, home, overviews, dashboard tiles, lists, the create menu, search and Help.
  - Its background jobs skip their runs and show "Module off" on Background Jobs.
- `mongoose/config/modulesConfig.js` lists what each module owns: paths, models, departments, help and jobs.
- `services/moduleService.js` answers for the whole app. The shared access checks in `rolePermissionsConfig` (`canAccess`, `canAccessRoute`, `canAccessDepartment`, `getDepartmentsForRole`, `getListableModels`) and `canUserOpenPath` consult it first.

## [6.155.0] - 2026-11-26

### Added
- **Admin → Branding: upload the app icon.** One square image (PNG, JPEG or WebP, up to 2 MB) becomes the icon in the browser tab, the header and footer, an installed app and the offline page. Every upload is re-encoded to a 512×512 PNG and kept in the database (`INTERNAL.appIcon`), so it survives a redeploy. Uploading or removing it is recorded as `app_icon_changed`. With no upload, the app draws a plain mark in the brand colour.
- **Brand colour** (Configuration → Appearance → `BRAND_COLOUR`): green (the default, unchanged), emerald, teal, cyan, sky, blue, indigo or violet. Tailwind's `green-*` classes now read `--brand-*` CSS variables, and `/brand/palette.css` sets them, so the colour changes without a rebuild. Red, amber and similar aren't offered, because green is also how the app shows "approved" and "done".
- New settings for values that used to be one company's IDs written into the code:
  - `PAPERLESS_BANK_CORRESPONDENTS` (Paperless-ngx group): which KashFlow bank account each Paperless bank correspondent is.
  - `CIS_CHARGE_TYPE_MATERIALS`, `CIS_CHARGE_TYPE_LABOUR` and `CIS_CHARGE_TYPE_DEDUCTION` (KashFlow group): the account's ChargeType IDs for subcontractor purchase lines.

### Changed
- **The web app manifest and offline page are generated from configuration.** They use the company name, brand colour and icon. `public/manifest/manifest.json` is removed. Icons are served from `/brand/icon-<size>.png` and `/brand/maskable-512.png`, and the service worker cache moves to v4.
- **No company's IDs or hostnames ship as defaults any more.**
  - The Paperless bank-correspondent map and the CIS ChargeType IDs come only from the new settings. With none set, bank statements wait for someone to choose the account, and CIS lines are split by nominal code alone.
  - `HCS_SYNC_BASE_URL` has no default. "Pull from KashFlow" says it isn't configured until it's set.
  - `HCS_SSO_RETURN_HOSTS` falls back to the host of `HCS_SYNC_BASE_URL`, and to nothing when both are unset.
  - Both are read on each use, so a saved setting applies without a restart.
- Help pages no longer say "we" and "us" for the company.
- The no-company-name test now also covers `app.js`, the offline page and the service worker, and has no exceptions left.

### Upgrade notes
- Before or straight after deploying, an existing install that relied on the old built-in values must set them under Admin → Configuration:
  - `HCS_SYNC_BASE_URL` (Sessions & SSO)
  - `PAPERLESS_BANK_CORRESPONDENTS` (Paperless-ngx)
  - the three `CIS_CHARGE_TYPE_*` settings (KashFlow)

  Then upload its icon on Admin → Branding.
## [6.154.4] - 2026-11-26

### Fixed
- **Line VAT rates are read properly from a "VAT" or "Tax" column that holds the rate.** These columns often print the rate ("20%", "20.0%", or "20.00"), but the reader took it as a VAT amount and divided it by the line's net. That gave rates like 96% or 168% on many invoices. A figure with "%" is now a rate. So is a standard rate (0, 5 or 20) when amount ÷ net isn't one. Anything else gives no rate, so the invoice's own rate from its totals is used instead.
- **More line tables are read:**
  - "Net Subtotal" counts as the amount column.
  - "Description of goods" (or works or services) counts as the description heading, so item codes stay out of the description.
  - A table with no amount column at all (Quantity / Details / Unit Price / VAT) is read, with each total worked out as quantity × price.
  - Descriptions set flush left, starting under the Quantity heading, are kept as the description, so the line is no longer dropped.
- **Items set over two rows no longer cut the table short.** A gap of more than 4.5 lines used to end the table. A row further down still counts when it has a line's figures (a quantity or price, and an amount), up to 8 lines down. A VAT summary under the table has no quantity or price, so it isn't taken for another line.
- Checked against every saved invoice before release: more line totals and VAT rates match what was saved, and none read worse.

## [6.154.3] - 2026-11-26

### Fixed
- **The document reader now finds line items under an amount column headed "Value ex VAT".** It only knew the plain names ("Value", "Net", "Amount"), so a heading with "ex VAT" on the end had no amount column. The whole table was then skipped, and the entry screen offered no lines to fill. "ex VAT", "exc VAT", "excl. VAT" and "excluding VAT" now mean net, the same as the plain name. "inc VAT" / "incl. VAT" on an amount heading mean the line's gross.
## [6.154.2] - 2026-11-26

### Fixed
- **The KashFlow send result page now links back properly.** It had one "Back to document" link and a "Back to draft" button, even after a successful send. It now has the same link row as the draft screen: back to Ready for KashFlow, Queues, All documents and the document's details. After a successful send its buttons are "View document" and "Next to send". "Back to draft" now only shows when the send failed. The "Open in KashFlow" link now opens with `rel="noopener noreferrer"`.
- **Opening `/paperless/ocr/:id/send` directly no longer gives a 404.** The result page shows at the send form's POST address, so a refresh, bookmark or shared link asked for it as a GET, and there was no GET route. It now redirects to the document's details.

## [6.154.1] - 2026-11-26

### Security
- **The hcs-sync sign-in form no longer lets a passkey-only account in with a password alone.** That form sends a username and password to `POST /api/sso/token`. It already asked for the authenticator code when one is set up, but it didn't know about passkeys. A passkey can't be used on the sync site's own form, because the browser only offers it on this app's address. So an account with passkeys and no authenticator app is now refused there (`passkey_required`, recorded as `sso_token_denied`) and told to use "Sign in with a passkey". That signs in through this app's handoff (`GET /sso/hcs-sync`), where the passkey works. The handoff is hcs-sync's default sign-in, so most people won't notice anything. Accounts with an authenticator app still give its code on the form, as before.

## [6.154.0] - 2026-11-26

### Added
- **Passkeys.** Sign in with your fingerprint, face or device PIN. Account Settings has a new Passkeys card, above the authenticator-app card, where you add, name and remove passkeys. Removing one asks for your password.
  - **Sign in with a passkey** sits at the top of the login page. It needs no username, password or code.
  - **Passkey autofill.** In browsers that support it (Chrome, Safari, Edge), passkeys saved in the browser or a password manager are listed in the username box's dropdown, like saved passwords. Picking one signs you in. The button stays for browsers without autofill.
  - **A passkey comes before the authenticator code.** Signing in with a password on an account that has a passkey now goes to the two-factor step, which offers "Use your passkey" first, with the authenticator or backup code below it if one is set up. A password alone no longer gets into an account that has a passkey.
  - A passkey counts as two-factor sign-in, because it always asks for the device's own unlock. A role that requires 2FA is satisfied by a passkey or an authenticator app.
  - Passkeys are tied to this app's address (`BASE_URL`, else the address the browser used). Moving the app to a new domain means adding passkeys again.
  - New security events `passkey_added` and `passkey_removed` at /admin/security-events.
- **Admins can clear someone's two-factor sign-in.** For a person who has lost their phone or security key, the user edit page has a new Two-factor sign-in card. It shows their passkeys and whether an authenticator app is set up. Tick passkeys, the authenticator app (with its backup codes), or both, and confirm with your own password. Their password is left as it is. If a role they hold requires 2FA, they're asked to set it up again when they next sign in. Each clear is recorded at /admin/security-events with the admin's name.

### Changed
- `Permissions-Policy` now allows `publickey-credentials-create` and `publickey-credentials-get` for this site (both were denied), which passkeys need.

## [6.153.0] - 2026-11-26

### Added
- **"Take VAT off the lines" on the entry screen.** When the lines add up to goods + VAT instead of goods (the line totals include VAT), the "These don’t add up yet" box now has a button that makes every line net at its VAT rate. Before, the warning said to divide each line by 1.2 by hand. The button uses the same sums as the document reader: each total is divided by 1 + its rate, any penny of rounding goes on the biggest line so the lines add up to total goods, the price becomes the net total ÷ qty, and a blank VAT % is filled in from the totals. Nothing is stored until you save. The button doesn't show when a line has no total and no qty × price to go on.

## [6.152.1] - 2026-11-26

### Fixed
- **Toolstation receipts found 5 lines instead of 3, so the line prices stayed VAT-inclusive.** The "Company Information" and "VAT Analysis" boxes sit a couple of rows under the lines. The reader read on into them, so the last line's description picked up the box titles and the VAT analysis rows became two extra lines. Those extra lines meant the lines no longer added up to goods + VAT, which is how the reader spots VAT-inclusive totals, so the prices weren't made net. The entry screen then warned "Lines add up to … which is goods + VAT". Now the lines table ends at a "VAT Analysis" (or "VAT Summary", "Order Summary") title anywhere on the row, or at a row that is another table's headings ("Band Rate Net VAT Total"). The three lines add up to goods + VAT again and are filled in net.
  - `READER_VERSION` 13, so stored readings are read again. Entries already saved keep their lines. Use "Replace with the 3 lines on the document" to swap them for the net ones.

## [6.152.0] - 2026-11-25

### Added
- **Remove a line from an invoice entry with one click.** Each line on the entry form has an × next to its number. Before, the only way to drop a line was to empty all five of its boxes and save, which was easy to miss. The × takes the line off the form and numbers the rest again, and the live checks update. The last line left is emptied rather than removed, so there is always one to type into. As with every other change on the form, nothing is stored until you save. The × doesn't show on an invoice that is already in KashFlow.

## [6.151.2] - 2026-11-25

### Changed
- **The purchase draft page goes back to the queues.** A draft for an invoice already in KashFlow, or a credit note, isn't in any queue. Its back link used to be "← All documents". It is now "← Queues", as on the entry screen, with All documents beside it. A draft for an invoice in Needs Data Entry or Ready for KashFlow still goes back to that queue.

## [6.151.1] - 2026-11-25

### Fixed
- **Screwfix/Electricfix invoices with more than a couple of lines read the gross as total goods and found no VAT.** Their totals table has "VAT" over "Applied" with the "Product … Gross Net" heading row set between the two. On a longer invoice the reader walks up the column past the lines to find the heading. It stopped at that in-between row, so the VAT column was never named. With no VAT figure, goods + VAT = total couldn't pick Net over the gross "Sub total". Now the walk carries on past a heading row with nothing in that column, as long as it sits within a couple of lines.
  - That also stops a supplier layout taught on a shorter invoice from winning. On a longer invoice its saved total spots land on a line or on "Total Paid", but totals that add up now beat them.
  - `READER_VERSION` 12, so stored readings are read again. Entries already saved keep their figures.

## [6.151.0] - 2026-11-25

### Added
- **Clear entry button on the invoice entry screen.** It sits next to Add line and empties every box (invoice number, dates, totals and every line's description, quantity, price, total and VAT %), so an invoice read wrongly can be typed in again from scratch. It also forgets the spots picked on the PDF. Nothing changes until you save, and blank lines are dropped then. Reloading the page brings the saved entry back. The line labour/materials choice is left as it is.

## [6.150.1] - 2026-11-25

### Fixed
- **Every Documents page links back to where it was opened from.**
  - All documents (`/paperless/ocr`) has "← Documents", and the Ingest tracker has "← All documents" (in place of its "OCR documents" link). Before, neither had a way back.
  - A supplier's reading page opened from a document's entry screen ("How it's read", or the due date arrangement link) shows "← Back to document #N". The link stays after switching invoices or saving label words, forget or a due date arrangement. Opened from Reading accuracy, it still goes back there.
  - "Where to send documents" says "← Queues", like the other pages under the queues.

## [6.150.0] - 2026-11-25

### Added
- **OneDrive folders follow a job backwards and sideways too.** A job moved back a stage now has its folder moved back with it: a completed job back to its live jobs folder, a won job back to the quotes folder (named from its quote again). A cancelled job, or one whose quotes were all lost, has its folder moved into a "Cancelled" folder inside the year folder it's in, and back out if it's uncancelled. Changing a job's site, project number or quote number renames its folder to match, and a flash says what moved or was renamed. Jobs without a folder are left alone. The Cancelled folder's name can be changed in Admin → Config → OneDrive (job folders).
- **Sync folder on the job page.** A job with a folder now has a Sync folder button. It checks the folder is still there (finding it again by number if it was deleted or moved somewhere unexpected), moves it to where the job belongs, renames it "<number> <site>" and refreshes the link. On a job with no folder, Find folder now does the same, and makes the folder if none is found (never for a cancelled job).
- **Link OneDrive folders on the Job Register (admins).** One button links every job that has no folder to its folder in OneDrive: by project number in the live jobs folders (Completed Jobs and Cancelled included), otherwise by quote number in the quotes folders. It reads the whole folder structure once rather than job by job, and doesn't create, move or rename anything. The flash says how many were linked and how many had no folder. It is recorded as an `onedrive_folders_bulk_linked` security event.
- A folder renamed without being moved is recorded as an `onedrive_folder_renamed` security event.

### Fixed
- **OneDrive steps no longer fail on a passing hiccup.** When Microsoft Graph throttles the app (429) or has a brief fault (502, 503, 504, or a dropped connection), the step is tried again up to three times, waiting as long as Graph asks (at most 30 seconds). If Graph stops accepting the access token, a new one is fetched and the step is tried once more.
- **A job completed from Cancelled or straight from quotes goes to the right Completed Jobs folder.** Its folder used to get a "Completed Jobs" folder made inside the Cancelled or quotes folder it was in. It now goes into Completed Jobs in the live jobs folder.
- Find folder (and the automatic moves) now also look inside Cancelled folders.

## [6.149.6] - 2026-11-25

### Fixed
- **The document reader got invoices whose line totals include VAT wrong.** Some layouts print the price and line total with VAT and give the net only in a VAT analysis. The lines were taken as net, so they added up to the invoice total, not total goods, and the entry screen showed two mismatches.
  - When the line totals add up to goods + VAT rather than goods, each line's total and price are now made net at its VAT rate. Any penny of rounding goes on the biggest line, so the lines add up to total goods (`netOfVat` in `invoice-line-finder.js`, used by the server reading and the entry screen).
  - A "Totals" column heading is now read as the line total.
  - The live check on the entry screen now says when the lines add up to goods + VAT: the line totals include VAT and need entering without it. Before, it reported the lines and the line-rate VAT as two separate mismatches.
  - `READER_VERSION` 11, so stored readings are read again. Lines already saved on an entry aren't changed.

## [6.149.5] - 2026-11-25

### Fixed
- **The Unlinked Documents panel's "have a KF number — resolvable" note counted documents the panel doesn't list.** It counted every unlinked document with a KashFlow number, including statements, credit notes and other excluded documents. So it could say "1 have a KF number" when none of the listed rows had one. It now counts only the documents in the panel (`hasNumberNoIdEligible`, using `UNLINKED_ELIGIBLE_MATCH`) and says "1 has". The "Has KF# (no ID)" badge and the Resolve Numbers button still use the all-documents count, because Resolve Numbers works on every document.

## [6.149.4] - 2026-11-25

### Fixed
- **The entry screen's back link only names a queue the document is in.** A document already in KashFlow, a credit note or a reviewed statement showed "← Needs Data Entry" (and linked there). They now go back to "← Queues".

## [6.149.2] - 2026-11-25

### Changed
- **Entry screen header and rail match the redesigned details page.** The header shows the title, then the Paperless ID, supplier, type and date on one line, then the status and KashFlow purchase badges, with KashFlow draft, Details and Open in Paperless on the right. The back link names the queue the document is in (for example "← Ready for KashFlow") and sits next to an All documents link. The rail's Progress, Supplier, Checks, Also and Notifications sections are now separate cards with readable headings.

## [6.149.1] - 2026-11-25

### Changed
- **Document details page redesigned** (`/paperless/ocr/:id`). The header now shows the document's status, its KashFlow purchase number and all the actions (Data entry, Purchase Draft, Match Purchase, Open in Paperless) together. Warnings (deleted in Paperless, not for KashFlow, missing or out-of-sync KashFlow link, possible re-upload) sit together under the header. The OCR text and custom fields fill the main column. A side column holds the KashFlow link, document details with tags shown as chips, and the ingest record. Unlink now sits under "Wrong purchase?".

### Fixed
- **The linked KashFlow box on the document details page is no longer bright pale green in dark mode.**
- **Remove record on a deleted document asks for confirmation through `data-confirm`.** The inline `onsubmit` handler it used before is blocked by the CSP.

## [6.149.0] - 2026-11-25

### Added
- **A document's Audit log shows what KashFlow changed on its purchase.** Once a document is linked to a KashFlow purchase, each sync that changed that purchase appears as a purple "KashFlow sync" row, in words: status, totals, dates, payments added or removed and line changes (the first six, then "and N more"). The first sync of the purchase shows as "First synced from KashFlow". Read from hcs-sync's `audit_log`; single-record pulls aren't recorded there, so they don't appear.

## [6.148.10] - 2026-11-25

### Changed
- **Each box on an entry screen line has a small heading** (Description, Qty, Price £, Total £, VAT %), so the numbers can be told apart once they are filled in and the placeholders are gone. Lines added with Add line get them too.

## [6.148.9] - 2026-11-24

### Fixed
- **Documents overview arrows stay beside their headings.** On a phone, the ▼ on Never Sent to KashFlow (and on Document Errors, Ingest Errors and Stale KashFlow Links) had dropped onto its own line.

## [6.148.8] - 2026-11-24

### Fixed
- **CIS dashboard header on desktop and phone.** 6.148.7 put the Next button on its own row on desktop; the header is back on one row. On a phone, Previous and Next now sit side by side under the month heading.

## [6.148.7] - 2026-11-24

### Fixed
- **CIS dashboard month heading fits a phone.** On a phone, the month and its 6th-to-5th period were squeezed between the Previous and Next buttons, one word per line. They now sit above the buttons.

## [6.148.6] - 2026-11-24

### Fixed
- **Documents overview reads properly on a phone.** On a phone, the Unlinked Documents explanation was squeezed into a column one word wide, with the Resolve Numbers and Match References buttons on top of it. The buttons now go below the text. Long titles under Recently Added end with "…" instead of being cut off at the edge.

## [6.148.5] - 2026-11-24

### Fixed
- **Three more pages fit a small phone.** On a 320px screen, the Documents overview section headers, the OCR documents page buttons and the management weekly attendance week buttons now wrap instead of making the page scroll sideways.

## [6.148.4] - 2026-11-24

### Fixed
- **Phones no longer zoom in when you tap a form field.** On iPhones, tapping a box with small text zoomed the page and left it zoomed. Form fields now use 16px text on small screens.
- **Fewer pages scroll sideways on a phone.** Lists with a link that opens in a new tab (such as the OCR documents list) were stretched wide by hidden screen-reader text. The Documents overview buttons, the document queues header, the bank statements account filter, weekly attendance's week buttons and the weekly flow's "Copy last week's assignments" button now wrap or shrink to fit. Long document titles and job descriptions wrap.
- **Easier to read and tap the footer on a phone.** Footer text is 12px instead of under 10px, and its links have more room to tap. The menu's section headings are slightly larger.
- **Breadcrumb links are easier to tap.** Each one now has more room above and below.

### Security
- **Updated a library used by Excel exports.** `exceljs` relied on an old version of `uuid` with a known moderate-severity flaw (GitHub alert 55). It now uses `uuid` 11.1.1. Excel exports work as before.

## [6.148.3] - 2026-11-24

### Fixed
- **Overview dates no longer show a day early in summer.** Dates in overview lists, such as KashFlow purchase dates, contract end dates and upcoming holidays, could show the day before between April and October. They now use UK time.

## [6.148.2] - 2026-11-24

### Fixed
- **CIS monthly returns show the right start dates.** Summer months showed the 5th instead of the 6th. Each month's status now also says how many days are left until the return is due.

## [6.148.1] - 2026-11-24

### Fixed
- **A busy image mirror no longer stops a release.** Builds used to fail when `mirror.gcr.io` refused to hand over the Docker build image (6.146.1 and 6.148.0 both had to be re-run). The build now waits briefly and fetches the same image from Docker Hub, then public ECR.

## [6.148.0] - 2026-11-24

### Added
- **Monthly CIS returns at a glance.** The CIS returns overview lists this tax month and the five before it, with each month's period, the date to submit by and how many days are left. Each month opens that month on the CIS dashboard.

### Changed
- **CIS is now an overview.** Opening CIS goes to the Construction Industry Scheme overview: subcontractors (active, not verified with HMRC, deducted at 30%) and the monthly returns, with buttons for the CIS dashboard, returns reports and editing CIS details. Subcontractors still see their own returns page as before.
- **One CIS link in the menu.** The separate Subcontractors and CIS links are now a single CIS link. If you had CIS pinned, it stays pinned.

## [6.147.0] - 2026-11-24

### Added
- **A warning before you're signed out.** Sessions last 8 hours. Two minutes before the end, a dialog offers **Stay signed in**, so nobody loses a half-filled form. If the time runs out, it says you've been signed out.
- **Search on a phone in every menu style.** The command, two-tier and grouped menus show a search icon wherever the search box doesn't fit.

### Changed
- **Form problems say which field and what to do.**
  - Payroll runs, attendance, bank statements and rules, bulk payments, account details and the settings pages all name the field concerned and how to fix it. For example: "Payment Date and Tax Year are required." or "Tax Month must be a number from 1 to 12 (1 is April)."
  - On the attendance form, the settings pages, company policies and new website items, the message is also shown under the field itself and screen readers announce the field as invalid.
- **A wrong date or number no longer ends on the error page** when adding attendance, creating a payroll run, or saving a company policy or website item. You go back to the form with what you typed.

### Fixed
- **Screen readers read the account button as "Jack, your account",** matching the name shown on screen (it was "Your account").
- **The weekly sheet no longer makes the whole page scroll sideways** when zoomed in. Only the grid scrolls.
- **Multi-select tick lists** (assigned employees, subcontractors, site managers) are labelled correctly for screen readers.

## [6.146.1] - 2026-11-24

### Fixed
- **Search works on a phone.** Below 640px wide the header has no room for the search box, so it was missing; the side menu now has a search field at the top.
- **The "+" on the vehicle deployment grid is readable,** and the dots between links on the Daily attendance page are no longer read out by screen readers.

## [6.146.0] - 2026-11-24

### Added
- **Accessibility statement** at `/legal/accessibility`, linked from the footer. It says how accessible the app is (partially compliant with WCAG 2.2 AA), lists the known issues, and tells people how to get help.

### Changed
- **Form problems are shown beside the field.** When a create or edit form is rejected, a summary at the top says how many problems there are and links to each field. Each field shows its own message underneath, in plain words such as "Name is required." or "Hire Date isn't a valid date." The field gets a red border, and screen readers announce it as invalid.
- **Editing a record no longer loses what you typed when something is wrong.** A rejected edit used to show the error page; it now returns to the form with your changes and the problems marked.
- **Page titles name one record.** For example "Create Employee", "Update Employee" and "Employee details", not "Create Employees".
- **Status colours are easier to read.** Amber, yellow, orange and red text (counts, badges, "Delete", "Is Archived") and the light-grey text in table headers are one shade darker, and white buttons that were on light green or amber are on a darker shade. Grey badges are lighter in dark mode.
- **HTTPS is remembered for a year** (`Strict-Transport-Security` max-age 31536000, was 180 days).

### Fixed
- **Keyboard:**
  - Closed on a phone or narrow window, the side menu's links no longer take keyboard focus while hidden off-screen. Opening the menu moves focus into it.
  - Pop-up dialogs (`data-modal-open`) move focus inside when they open and keep Tab inside. Escape closes them, and focus goes back to the button that opened them.
  - Escape in the search box closes the suggestions without losing your place. Pressing it again clears the box.
- **Small click targets:**
  - The list checkboxes, the weekly sheet's "copy day" buttons, and the small "View all" and "Customise home" links are at least 24 pixels.
  - A checkbox's label is at least 24 pixels tall, so it is easy to tick.
- **Fields labelled for screen readers** on about 50 pages, including:
  - the filter bars on bank accounts, statements, payroll runs, audit, mail, media and help;
  - the weekly attendance and assignment editors;
  - the website settings (offices, opening hours, gallery);
  - payroll submissions and settings, and setup;
  - the email and KashFlow settings.
- **One main heading per page** on Account settings (was five) and Edit CIS details (was none).
- **Screen readers say when a link opens a new tab.**

## [6.145.1] - 2026-11-24

### Fixed
- **The Table/List view switch on list pages is full size again.** In 6.145.0 a typo in its markup dropped its styling, so the two buttons shrank to a sliver and the selected one was no longer highlighted.
- **More text is readable in dark mode and on coloured backgrounds.** The links in the footer (commit, company website, Companies House) are lighter in dark mode. The initials on the employee list's avatars are on a darker green. The red asterisk beside "Required fields" is darker in light mode.

## [6.145.0] - 2026-11-24

### Changed
- **Easier-to-read colours (WCAG 2.2 AA).** The green used for buttons, links and the active menu item is one shade darker, and light-grey helper text is darker, so text is readable against its background (at least 4.5:1). In dark mode the dimmest grey text is a little lighter for the same reason.
- **Error messages stay until you close them.** They used to vanish after 5 seconds. Success messages now last 8 seconds and stay while the mouse or keyboard is on them.
- **Motion is reduced when your device asks for it.** With "reduce motion" switched on in Windows, macOS, iOS or Android, the app's slide-in and fade animations are switched off.

### Fixed
- **Keyboard users can skip the menu.** Pressing Tab on any page first shows **Skip to main content**, which jumps past the sidebar.
- **Screen readers announce error and success messages.** They also now say which form fields are required, which column a list is sorted by, which status tab, page and Table/List view is selected, and whether the Filters panel is open. List search boxes and the "+ create" buttons beside form fields have names, and icons are no longer read out as stray characters.
- **Email, phone and postcode fields can be autofilled** by the browser.
- **The top bar fits on a narrow phone.** At 320px wide the theme switch and account button were cut off; below the small-screen breakpoint the company name is now hidden from view (screen readers still read it).

## [6.144.1] - 2026-11-18

### Fixed
- **A page you may not open says "Access Denied" again.** Most refused pages (the overviews, `/daily` and others the route check guards) showed "The application is starting" and retried every 10 seconds, because the error page broke before it had what its footer needs. They now show Access Denied with a 403.
- **A list you may only see your own records in, when you're linked to none, is refused rather than an error.** For example an employee user with no Employee record opening `/employees` or `/vehicles` got a 500; it's now Access Denied.
- **More than one user can be created without a phone number.** The second one failed with a database error (`duplicate key … phoneNumber: null`). A blank number is now stored as none, and on start-up any user already saved with an empty number has it removed.
- **The account page's two-factor notice names the role that needs it.** A Director whose primary role is Employee was told "Your role (Employee) requires two-factor authentication"; it now says Director.

## [6.144.0] - 2026-11-18

### Added
- **Bulk delete on INTERNAL list pages.** Lists such as employees, vehicles, tasks, contracts, assignments, locations, users and attendance have a tick box on each row, a box to tick the whole page, and **Delete selected…**. That opens a page listing the ticked records and saying how many will be deleted; nothing is deleted until you confirm there.
  - Anyone who can delete one record of that kind can delete several, and nobody else: it uses the same permission check as the single delete.
  - Each record is deleted just as a single delete does it, and the audit log records every one.
  - Up to 100 records at a time. Your own user account is never deleted, even if ticked.
  - It isn't offered for KashFlow (REST) or Paperless records, nor for the audit log, sessions or API logs.

## [6.143.1] - 2026-11-18

### Fixed
- **Search finds a list page by its name.** Searching "locations" (or "vehicles", "contracts" and so on) said nothing matched, because those lists have no overview or dashboard tile. Each kind of record you can search now also shows its list page under Pages, if you may open it.

## [6.143.0] - 2026-11-18

### Fixed
- **The Job Register no longer says an invoice "isn't on a job in KashFlow" when KashFlow has the job on its lines.** KashFlow often puts an invoice's job on its lines rather than its header. The check, the "In KashFlow on this job, not here" card and Add to job now look at both. An invoice split across jobs is valued by its lines on this job, both when it's checked and when it's added.
- **A KashFlow project used for another job is flagged.** The job's KashFlow project card now says "Name in KashFlow is …" when the project's name shares no word with the job's site, as well as "Client in KashFlow is …" when the client differs. The name check is lenient, because KashFlow names are typed by hand.
- **A KashFlow quote or invoice for a different client can't be added to a job.** On the job page it shows "Not <client>" and "Different client: fix it in KashFlow" in place of Add to job, and the list page names the other client. Adding one is refused.

## [6.142.0] - 2026-11-18

### Added
- **Attendance by person** (`/attendance/person`): one employee's or subcontractor's days across weeks. Each week shows its days with the date, type, site, hours (employees only; subcontractors are paid on their CIS invoices), approval status and notes, plus the week's totals. The period totals are days worked, hours, approved, and waiting for approval (with planned and rejected), and a count by type. The period is the last 4 weeks, the last 13 weeks (the default) or this tax year, or any from/to range. Each date links to its daily page to approve or reject.
  - `/attendance/person` lists everyone with attendance in the period, with days, approved and waiting counts. An employee or subcontractor goes straight to their own page.
  - It's scoped like `/daily`. Admin, the accountant and all-records Site Ops grants see everyone, a Site Manager or Supervisor sees days on their sites, and a person sees their own.
  - It's linked from an Attendance button on employee records and CIS subcontractor records, and from an Attendance by Person tile on the Attendance, Payroll and HR dashboards.

### Changed
- **The Admin overview (`/overview/admin`) shows the system's health in cards, beside Users:**
  - **Security events:** failed sign-ins and lockouts in the last 7 days, two-factor turned off, and role changes.
  - **Background jobs:** jobs whose last run failed, or that haven't run for a day.
  - **Notifications:** emails given up on, waiting over an hour, waiting, and sent this week.
  - **Audit log:** changes in the last 24 hours, deletions and sensitive reads.
  - **GDPR requests:** open, past the 30-day deadline, and completed recently.
  - Each card opens its admin page and shows only to those who can open it. The header keeps Admin dashboard and Configuration. Audit log, Security events and Background jobs moved onto their cards.

## [6.141.0] - 2026-11-18

### Changed
- **Weekly is no longer in the People group of the nav.** The weekly attendance overview (`/overview/weekly`) is still a home tile, and is reached in the nav through Projects. On its page the nav lights up Projects. An area can now be left out of the nav with `nav: false`.

## [6.140.0] - 2026-11-18

### Added
- **The Admin overview (`/overview/admin`) links to the admin dashboard and its most-used tools:** Admin dashboard (`/admin`), Configuration (`/admin/config`), Audit log (`/audit`), Security events (`/admin/security-events`) and Background jobs (`/admin/jobs`). Each button shows only to those who can open its page.

## [6.139.0] - 2026-11-18

### Added
- **What the app does in OneDrive is now in Admin → Security events.** Each folder it creates (including year folders and Completed Jobs) is an `onedrive_folder_created` event with its path, and each folder it moves is an `onedrive_folder_moved` event with where it moved from and to. A Find folder that links a job's folder is `onedrive_folder_linked`, a folder step that fails is `onedrive_folder_failed` (shown in red, with the job, the step and the error), and each Test connection is `onedrive_connection_tested`, passed or failed. Every event says who did it and from which IP address, and gives the OneDrive owner. The client secret is never recorded.

### Changed
- **Security events recorded deep inside a request now say who did it.** When the code recording an event has no request to hand, the user and IP address come from the request being served.
## [6.138.0] - 2026-11-18

### Added
- **A quote that KashFlow converted to an invoice now shows as converted.** KashFlow deletes a quote when it converts it, and the invoice doesn't say which quote it came from. The Job Register now matches a quote that's gone from KashFlow to the invoice it became, and shows "Quote 51770 → Invoice 1776" with a green tick in the KashFlow column and on the job page, where the invoice is linked. A match needs the same customer, the invoice on the same job (on its header or any line), issued on or after the quote, and the same net value. A quote with no value matches on its line descriptions instead. Each invoice explains at most one quote. If the invoice isn't on the job in the register yet, it's offered with Add to job, labelled with the quote it came from. This needs hcs-sync 0.17.0, which marks quotes that disappear from KashFlow as deleted.

### Changed
- **A quote deleted in KashFlow with no matching invoice shows as deleted** ("Quote N deleted"), not as live or still to be entered.
- **A quote that isn't in KashFlow at all** now explains it may not be entered yet, or was deleted or converted before it was synced.
- **Create quote is no longer offered, and is refused, for a quote that was converted or deleted in KashFlow**, and adding quotes to KashFlow automatically skips them, so a converted quote is never created again.
- **Deleted KashFlow quotes no longer show as "on this job in KashFlow, not here"**, or in the list of KashFlow quotes not in the register.

## [6.137.0] - 2026-11-18

### Changed
- **A job's Costs are now Materials + Labour.** Each purchase invoice line on a job is sorted into materials or labour the same way the CIS returns sort a subcontractor's invoice: by its charge type, then its nominal code, then its nominal name or description. A line none of those decide counts as labour from a CIS subcontractor and as materials from anyone else. Labour is employees' approved days at payroll rates plus the labour invoiced on the job. Margin is invoiced (or the agreed value while nothing is invoiced) less Costs, so subcontractors are still counted once.
- **The job page shows Materials, Labour, Costs and Margin tiles.** Each purchase line is tagged Materials or Labour, and the purchase table totals each. The Labour table shows each subcontractor's invoiced labour, any labour invoiced by suppliers with no days on the job, and a Labour total. KashFlow's own project purchases figure is shown beside the purchase total.
- **The Job Register shows Materials, Labour, Costs and Margin columns and tiles**, with each tax year's line reading "materials + labour = costs".

### Fixed
- **CIS deduction lines on a purchase invoice no longer lower a job's costs.** The deduction is paid to HMRC, so it's left out of both materials and labour and shown on its own under the purchase table.

## [6.136.0] - 2026-11-17

### Added
- **Job Register folders follow the job in OneDrive.** With OneDrive job folders set up, a job's first quote gets its folder in the quotes folder, a won job's folder moves to the live jobs folder, and a completed job's moves to Completed Jobs. The job page links to the folder, and a Find folder button looks it up for jobs that don't have one yet. If a folder can't be created or moved, the job is still saved and a message says why.

## [6.135.0] - 2026-11-17

### Added
- **Job Register quotes and jobs can go into KashFlow on their own.** With "Add Job Register quotes and jobs to KashFlow automatically" switched on (Admin → Config → KashFlow, off by default), adding a quote creates it in KashFlow with one line at its net value, 20% VAT and the usual sales nominal. Winning a job creates its KashFlow job and puts its quotes on it. If anything doesn't happen, the job is still saved, a message says what and why, and the Create quote and Create project buttons are still there to try again.

## [6.134.0] - 2026-11-17

### Added
- **The job page now shows what a job has cost and what's left.** It lists the purchase invoice lines on the job (number, date, supplier, lines and net, with a total) and the people who worked on it from attendance. Employees show days, hours and cost at payroll rates (the day rate, else hours × hourly rate) on approved days, with days not yet approved shown separately as an estimate. Subcontractors show their days and their purchase invoices on the job ("£x over N days"), which are already in the purchases and aren't counted twice. New tiles show Costs, Labour and Margin (invoiced, or the agreed value while nothing is invoiced, less purchases and employee labour), with KashFlow's own job figures as a cross-check. Older attendance with no job is counted by the job's contract or KashFlow job.
- **The Job Register gains Costs, Labour and Margin columns**, with totals for each tax year and overall. If the purchase data can't be read, the register and job pages still show without them.

## [6.133.0] - 2026-11-17

### Added
- **The job page lists KashFlow quotes and invoices that are on the job in KashFlow but not on the job here.** Each has an Add to job button that puts it on the job with its number, date and net value from KashFlow. A number that's already on another job is refused, with a link to that job.

### Changed
- **Each quote on a job is now checked to be on that job in KashFlow.** A quote on another job, or on none, is flagged, for example "Quote 51234 isn't on job 41012 in KashFlow". Invoices use the same wording, and an invoice that isn't on any job in KashFlow is now flagged too. Quotes on enquiries aren't checked.
- **"Doesn't match KashFlow" on the Job Register now includes jobs with KashFlow quotes or invoices missing from them**, so they're easy to find.

## [6.132.0] - 2026-11-17

### Added
- **Each job in the Job Register has its own page.** Click a job to see its KashFlow job, what it's quoted and invoiced, and tables of its quotes and invoices, each checked against KashFlow. From there you can add a quote (a variation) or an invoice (a stage payment), change or remove one, and create any quote in KashFlow. A won job's new quote goes on its KashFlow job.
- **A job can hold several quotes and several invoices.** A job with stage payments stays Won and shows how much of it has been invoiced, for example "£500.00 of £1,250.00", until it's marked completed.

### Changed
- **The Job Register lists one row per job.** The columns are Job, Quotes, Site / Client, Stage, Quoted, Invoiced and KashFlow, and the totals are Quoted, Won and Invoiced. An enquiry is a job with a quote and no job number yet. Winning it keeps it the same job, so anyone booked on it stays booked.
- **Existing register rows become jobs on start-up.** Each row's quote, invoice and their KashFlow links move onto the job, and every row keeps its stage.
- **Editing a job changes the job's own details only.** Its quotes and invoices are changed on the job's page.
- **The Job Reg import adds to jobs instead of overwriting rows.** A quote or invoice on the sheet is added to its job if it isn't there already, and nothing is ever taken off.
- **The weekly sheet offers a job until it's marked completed.** A job with a stage payment invoiced is still offered.

## [6.131.0] - 2026-11-17

### Added
- **The app can now create and move job folders in OneDrive.** A new "OneDrive (job folders)" section in Admin → Config takes the Microsoft app registration details (it needs the Microsoft Graph application permission Files.ReadWrite.All with admin consent), the account whose OneDrive holds the folders, and the folder names. When it is turned on, a quote gets a "<quote no> <site>" folder in that year's quotes folder, a won job's folder moves to that year's live jobs folder and is renamed "<job no> <site>", and a completed job's folder moves into Completed Jobs. Missing year folders are created when first needed. Test connection checks the details by reading the top folder only. Nothing is linked to the Job Register yet.

## [6.130.0] - 2026-11-17

### Added
- **Groundwork for showing what each job has cost in purchases.** The app can now add up the net cost of the supplier invoices on each job from the synced KashFlow purchases. It counts only the lines on that job, so an invoice split across several jobs is shared out correctly. Credit notes count against the total and deleted purchases are left out. It can also list a job's purchases newest first and fetch KashFlow's own job totals to check against. Nothing shows this yet; the Job Register will use it next.

## [6.129.0] - 2026-11-17

### Added
- **People can be booked on Job Register jobs from the weekly sheet.** Each day now offers the jobs that are won and not yet completed, shown as the job number and site with the description, client and contact in brackets, alongside saved locations, Off and Sick. Choosing a job also links the day to the job's contract and KashFlow job where it has them, so site approval works as before. The daily page and the weekly attendance table show a job day by its number and site.

### Changed
- **The weekly sheet no longer offers contracts.** A day already on a contract still shows and is left as it is when the week is saved.
- **Jobs for allocation leaves out jobs someone is already booked on.** It lists won jobs with no contract and nobody booked on them yet.
- **The weekly sheet import matches sites to saved locations or open jobs, and no longer adds locations.** It suggests a location with the same name, then a job whose number is in the text, then the one job whose site matches. Anything else is skipped. Uploads saved earlier with a contract or "new location" show the new suggestion instead.

## [6.128.0] - 2026-11-17

### Changed
- **Payroll pays attendance from hours and the employee's hourly rate, or the day's day rate.** A day's own pay rate and overtime are no longer read. Nothing in the app let anyone enter them, so pay is unchanged unless a record was given them another way.
- **Subcontractor attendance records only where and when they worked.** Subcontractors are paid on their CIS invoices, so their days no longer hold hours or a day rate. The weekly grid no longer asks for a subcontractor's day rate, the daily page shows "Day worked", and the weekly view counts their days worked instead of adding day rates to pay. Saving a subcontractor's day clears any hours or day rate left on it.
- **Editing an attendance record from the admin list now runs the same checks as everywhere else.** A record with no location, job or contract, or with both or neither of an employee and a subcontractor, is refused instead of saved.

### Removed
- **Break minutes, overtime hours, overtime rate and pay rate are gone from attendance**, along with the OT column on the daily page and the attendance list. On start-up, any of these that are empty (and any empty hours or day rate on a subcontractor's day) are cleared from existing records. A record holding a real figure is left as it is, and the start-up log warns how many there are for each field.

## [6.127.0] - 2026-11-17

### Added
- **Employees and subcontractors are now told about changes that affect them, on the channels they chose.** When the weekly sheet or its import plans or changes someone's days, they get one notice listing those days, linked to their week. When their days get final approval, are rejected (with the reason) or are marked not attended, they get one notice for that action. Nobody is told about a change they made themselves.
- **When a payroll run is locked, each employee in it is told their pay is settled**, and told again if their pay changes after that. The notice gives the period and payment date, never amounts.
- **Publishing a policy, or giving a published one a new version, tells the people it applies to:** the employee for their own document, with a link to it, or everyone linked to an active employee for a company policy.

## [6.126.0] - 2026-11-17

### Added
- **People can now be told about things by email, text message and in the app.** On Notification Settings each kind of notice now has an Email, SMS and In app column, so you can choose how you hear about it. Text messages go to the phone number on your account; if there isn't one, the page says so. Required notices, such as security alerts, still can't be turned off.
- **A new Notifications page lists your in-app notifications, newest first.** A bell in the header shows how many are unread. You can open a notification, mark it as read, or mark them all as read.
- **Three new notification types: Your weekly attendance, Payroll and Policy documents.** Each is on by default by email and in the app, and text messages are off until you turn them on. Nothing sends them yet; that comes in a later release.

### Changed
- **The notification outbox now sends text messages as well as emails.** Text messages get the same retries as emails when sending fails. Your existing email choices are kept exactly as they were.

## [6.125.2] - 2026-11-17

### Fixed
- **Importing the Job Reg workbook again no longer undoes a quote and job you paired by hand.** If a suggested pair was ticked on one import and not on the next, the quote and the job came in separately and both matched the one register row. The quote then put its own value back over the job's, and cleared the row's Completed and Entered in KashFlow, and the job cleared Won. A quote on its own now only fills in a row that has a project number, and only a job can take Completed or Entered in KashFlow off a row (only a quote can take Won off).

## [6.125.1] - 2026-11-17

### Fixed
- **The test suite passes again from 17 November 2026.** A workbook import test gave its upload a fixed expiry of 17 November 2026, so from that date the upload counted as expired and CI failed, which stopped 6.125.0 from being published. The test's upload now expires a day after the test runs. No change to the app.

## [6.125.0] - 2026-11-17

### Added
- **The Job Reg import reads the row colours.** On the Quotes sheet, a white row is "to survey / quote", grey or black is "quoted, awaiting an answer", and yellow is won. On the Job Reg sheet, yellow is a live job, green is completed and an orange project number means it has been entered in KashFlow. Other colours are kept as a note on the row. The import preview shows each row's colour and the stage it gives. A colour moves a row on (to quote → quoted → won → completed) even if the row was edited by hand. Taking a colour off on the sheet only changes a row the import may overwrite.
- **Two new Job Register stages: To survey / quote and Completed**, each with its own filter. A won quote no longer needs a project number to show as Won. The edit form has a Quote status (to survey / quote, quoted) and Won, Entered in KashFlow and Completed ticks.

### Changed
- **Completed jobs are no longer offered as jobs for allocation on the weekly sheet**, even before they are invoiced.

## [6.124.2] - 2026-11-16

### Fixed
- **The entry screen no longer suggests the invoice total for Total goods and Total VAT on longer invoices with a Gross / Net / VAT totals table.** The reader only looked a few lines up from the "Sub total" row for the column headings. With more lines in between, it didn't find them, so "Sub total" gave the gross as goods, and the VAT came from where this supplier's earlier, shorter invoices printed it, which is now where the total is. It now follows the column up past the lines to the headings. Stored readings are redone (reader version 10).

## [6.124.1] - 2026-11-16

### Fixed
- **Invoices from suppliers whose prices include VAT no longer get stuck at send.** Working each line's VAT out as Net x 20% can leave the lines a penny a line short of the invoice's VAT (the supplier takes VAT as Gross - Net). Edit entry allowed a penny a line, but the draft only took up 2p and the send check wants an exact match, so an invoice with three or more such lines passed entry and was then refused. The draft now takes up a penny a line (at least 2p), a penny on each of the lines that rounded the other way, so the lines match the invoice. Bigger gaps are still refused.

## [6.124.0] - 2026-11-16

### Added
- **Due date arrangements per supplier.** A supplier's reading page (Paperless → reading → supplier) has a Due date arrangement card: end of next month, N days from the invoice date, N days after the end of the invoice month, or a day of next month. Once set, it gives the due date for that supplier's invoices on the entry screen and in the stored reading, over any payment terms the invoice prints, and their invoices still being entered are read again. The entry screen links to it under Due date. Clearing it goes back to reading the invoice; "Forget everything" keeps it.
- Payment terms printed as "end of next month" or "end of the following month" are read (reader version 9).

## [6.123.2] - 2026-11-16

### Fixed
- **Invoice data entry learns a supplier's layout from where you picked each value.** Clicking a value on the PDF, or using a suggestion, now sends that spot with the save, and the supplier's layout is learned from it (checked against the document's text). Before, the save looked for the first place the saved value appeared, so on a one-line invoice, where the line, the goods and the total show the same amount, the line item's position could be learned as the total.
- With nothing picked, a value that appears more than once is learned from where the reader found it by its label, or for amounts from the lowest copy that isn't on a line item, instead of the first one in the text.
- Month-first dates ("November 11, 2026", "Nov 11 2026") are read and can be clicked to fill a date field; they were refused with "That isn't a Invoice date". Stored readings are redone (reader version 8).

## [6.123.1] - 2026-11-16

### Fixed
- The employee page lost its vehicles, holiday entitlements, holiday requests, manager and linked supplier in 6.123.0, and the new Policies card didn't show: the employee page has its own view and read locals, which the new CRUD-config read locals replaced. The policies lookup now sits alongside the others and the card is on the employee view.

## [6.123.0] - 2026-11-16

### Added
- **Policies card on the employee page.** `/employee/read/:uuid` now lists the documents assigned to that employee in Company Docs (contract, onboarding pack and so on), with View and, for Documents editors, Edit links and a New document button that preselects the employee. Documents viewers also see draft/published status and review warnings.
- The employee themself sees their own published documents on their page and can open (print) them; drafts, other people's documents and company-wide policies stay behind Documents view.

## [6.122.0] - 2026-11-16

### Added
- Employees have an Overhead tick box for people whose work is never costed to a job (office, yard, management). Shown as a badge on the employee page.

### Changed
- Weekly flow: work by overhead people is listed as "Overhead days", a grey note that doesn't hold up the Review & approve step. Their days no longer raise "Work recorded without a contract" or "Attendance from people not on any assignment". Everyone else is still flagged, and the no-contract check links to the employee record.

## [6.121.0] - 2026-11-16

### Added
- **Planned attendance.** A new `planned` status comes before `pending`. The weekly sheet now writes planned days, so a plan is no longer in the approval queue before it has happened.
- **Confirm button for the person.** On `/daily`, an employee or subcontractor confirms their own planned day once it has come (planned → pending). Submitting the same day through `/attendance/submit` confirms and corrects the plan instead of adding a second record.
- **Attended / Not attended for the Site Manager.** Approving a planned day that has come marks it attended and takes it straight to the site step. A new Not attended button (`POST /attendance/:uuid/not-attended`) turns a planned or pending work day into an Off day, pending, for the Contracts Manager to sign off.
- **Planned counts** on the weekly views, the weekly flow (step 4 waits for them) and the attendance overview (planned days that have passed and aren't confirmed).

### Changed
- Nothing planned for a day still to come can be approved or confirmed, by anyone. Week approval moves planned days that have come and leaves future ones alone.
- Recording a day on `/daily` for someone with a planned day records over the plan.
- Weekly sheet: a confirmed (pending) day stays pending when changed; a new or rejected day goes (back) to planned. Confirmed days show "Confirmed".

### Fixed
- Weekly views counted any status other than pending, site-approved or rejected as approved; planned days are now counted separately.
## [6.120.2] - 2026-11-16

### Changed
- **Weekly sheet: This week is always shown.** On the current week it's greyed out instead of hidden, so Previous week and Next week stay in the same place as you move between weeks.

## [6.120.1] - 2026-11-16

### Changed
- **Inactive employees are left out where they don't belong.** Every form's employee picker (assignments, vehicles, training, inductions, accidents, managers, user links and the rest) now hides inactive employees unless the model sets its own filter. Editing a record keeps whoever it already points at, even if they've since left.
- **Policy assignment** lists only current employees, plus the policy's existing assignee when editing.
- **Holiday balances panel** no longer lists leavers.
- **Health & Safety expiry reminders** skip leavers' training cards and inductions, and close any already raised for them. RIDDOR accident reminders are unchanged.

## [6.120.0] - 2026-11-16

### Added
- **Weekly sheet: copy from yesterday, per person.** Each person's cell from Tuesday to Sunday has a small ↳ button that puts their place from the day before into that day. It works from the sheet as it is on screen (changes not yet saved included), marks the copied cell, and says so above the sheet; nothing is saved until **Save week**. A signed-off day before still copies its place; days that can't be changed (signed off, holiday, locked payroll) aren't copied onto.

## [6.119.1] - 2026-11-16

### Changed
- **Weekly sheet: Import workbook moved to the bottom of the page.** It sat next to Next week, so it was easy to hit by mistake.

## [6.119.0] - 2026-11-16

### Added
- **Weekly sheet: choose who's on it.** Each week starts with the people of the week before.
  - **Add someone**: any employee (former employees too) or CIS subcontractor not on the sheet, from one list. Replaces the "add a subcontractor" row, which only lasted until the page was left.
  - **Remove** (the × by a name) takes someone off. It's part of the week's form, so any days changed on the sheet are saved first.
  - Either change applies to that week and the weeks after it (a later week changed on its own keeps its own list). Anyone with days recorded in a week always shows that week.
  - Stored per week in a new `weeklySheetPeople` collection (the changes from the usual list of active employees and recent subcontractors).

## [6.118.1] - 2026-11-16

### Fixed
- **Two employees at the same location on the same day no longer clash.** The attendance duplicate-prevention indexes were `sparse`, which on a compound index still includes a record without the person field (as null). So every employee's record was also in the subcontractor index with subcontractorId null, and a second employee at one location on one day was refused as a duplicate (E11000 on `unique_subcontractor_day_location_project`). The same applied to subcontractors on the employee indexes. This failed 754 days of the weekly sheet import, and would refuse the same on the weekly sheet page. The four indexes now cover only their own kind of record (`partialFilterExpression` on employeeId / subcontractorId); on start-up the old ones are dropped and recreated.
- **A weekly sheet upload with days that couldn't be saved can be imported again.** Its page says how many failed and offers **Import the missing days**, with the matches used last time; days already imported are skipped, so only the missing ones are added. The upload list says "N days not saved". Each import now records the matches it used.

## [6.118.0] - 2026-11-16

### Added
- **Job Register: Create in KashFlow.** A row's KashFlow cards now offer an optional button to create the missing record in KashFlow, so it no longer has to be typed twice. Commercial edit and admin only, the same people who edit the register. Nothing is written to KashFlow unless the button is pressed.
  - **Quote:** opens a Create quote page with the lines to send. It starts with one line (description and site at the row's net value), and lines can be added, changed or cleared. Each line has a quantity, net price, VAT (20%, 5%, 0% or reverse charge) and nominal, which defaults to the one most used on the synced quotes. The page shows the register value next to the lines' net, VAT and total, and warns when they don't agree. Add line and Update totals post the form back; there's no script.
  - **Project:** a won row's button creates the project with its number, the site as its name, the row's customer, the job date as the start date, and the description and client's reference.
  - **If the number is taken** in KashFlow by another customer, KashFlow picks the next number and the row changes to match. If it's taken by the same customer, it's taken to be this job entered there by hand, so nothing is created. If another register row already has the number KashFlow picks, the row keeps its number and the message says so.
  - The row records when each was created (`quoteSentAt`, `projectSentAt`), so it isn't offered again, and holds a claim while sending, so a double press can't create two. hcs-sync is then asked to pull the new record, so the row shows as matched straight away when it can be reached.
- API reference: notes on how the Job Register uses the quote and project creates.

## [6.117.0] - 2026-11-16

### Added
- **Job Register: the client comes from KashFlow when the quote or job is there.** A row's own KashFlow project, quote or invoice (in that order) names its customer, so that's used instead of matching names:
  - **Link clients** first offers **Link from KashFlow** for every unlinked row whose number is in KashFlow, listed by customer. Only the rows that aren't in KashFlow are left to link by client name.
  - **Job Reg import:** rows whose number is in KashFlow take that customer; the "Clients on the sheet" list only asks about the rest.
  - **Add/edit form:** the client can be left blank when the quote or project is in KashFlow, and the customer is taken from it.

## [6.116.0] - 2026-11-16

### Changed
- **Job Register: the client is a KashFlow customer.** The add and edit forms pick the client from the synced KashFlow customers instead of free text. The row keeps the customer's code (new `customerCode` field) and its name as `client`. A row from before this keeps its typed client on show until a customer is picked, and saving it needs one.
- The KashFlow checks compare the client by customer code where both sides have one (so a renamed customer still matches), and by name otherwise.
- **Link clients to KashFlow customers** (`/job-register/link-clients`, Commercial edit). For rows already in the register with a typed client: each client is listed with a suggested customer, and linking sets the code and KashFlow name on every row with that client. The register shows a banner while any row is unlinked.
- **The register is shown by tax year**: one table per tax year, newest first, each with its row count and net, won and invoiced totals, and links to jump between years.
- **Job Reg import: clients on the sheet are matched to KashFlow customers.** The check page lists each client written on the sheets with the suggested customer: the same name, or a name it starts or is started by ("… MAJ" → the customer without it). Each can be changed, or set to "Don't import these rows", which leaves those rows out. Imported rows get the customer's code and KashFlow name. The choices are kept by Save for later.
- **Imported rows are marked, and a re-import updates them.** A row records the upload that created it (`importId`, `importedAt`), and saving a row from the form records `editedAt`. Importing again updates an imported row nobody has edited since to match the sheet; a row entered or edited by hand still only has its empty fields filled in, and a blank on the sheet never clears a field. On start-up, rows from an import made before this are marked from that upload while it's still kept, and any changed since they were created count as edited.

## [6.115.0] - 2026-11-16

### Added
- **Save an import for later.** The check pages for both workbook imports have a **Save for later** button. It keeps what you've chosen (the weekly sheet's name and site matches, the Job Reg's ticked pairs) and stops the upload expiring, so you can come back and finish. Opening it again shows your saved choices, and you can save again as often as you like.
- Saved uploads appear on the upload page as **Saved**, with **Carry on**, and are kept until they're imported or deleted. Once imported, an upload expires a day later.
- **Delete an upload** from the upload page or its check page. This removes only the parked upload and its choices, never what an import wrote.

### Changed
- Upload expiry moved from a TTL on `createdAt` to a new `expiresAt` field (cleared while saved). On start-up the old TTL index is dropped and uploads from before the change are given an `expiresAt` a day after they were made.

## [6.114.0] - 2026-11-16

### Added
- **The workbook import pages list the uploads from the last day** (`/job-register/import`, `/weekly-sheet/import`). Each shows the file, when and by whom it was uploaded, and whether it has been imported (with what it added) or is still waiting, with the time it expires. A waiting upload can be opened to check and import it without uploading the file again.

## [6.113.2] - 2026-11-16

### Changed
- **Job Register: Today buttons on the date fields.** Quote date, job date and invoice date each have a Today button beside them, like the Next buttons on the numbers, on both the add and edit forms. Today is the UK date.

## [6.113.1] - 2026-11-16

### Fixed
- **The Import workbook button shows for admins** on the Job Register and the weekly sheet. It checked a `user` the pages aren't given, so it never appeared; it now uses `isAdmin`, as the layout provides. The import pages themselves were reachable by URL.

## [6.113.0] - 2026-11-16

### Added
- **Import the Job Reg workbook into the Job Register** (`/job-register/import`, admin). Upload the .xlsx, check what will happen, then import. Reads the Quotes and Job Reg sheets; the pre-numbered blank rows are skipped.
  - A job is matched to the quote it was copied from by site, client and value, and the two become one register row. Jobs that only nearly match a quote (same site and client at a different value, or same client and value at a site written differently) are listed with tick boxes; the likely ones are ticked.
  - Text in a number or date column ("Cancelled", "INV done", a name) isn't lost: "Cancelled" marks the row cancelled, anything else goes into its notes.
  - Rows already in the register are never overwritten, only their empty fields filled in, so uploading the same workbook again adds only what's new. A quote and job that are already separate rows are listed to check by hand.
- **Import the WEEKLY ATTENDANCE workbook into attendance** (`/weekly-sheet/import`, admin). Upload the .xlsx, match every name on the sheet to an employee or subcontractor and every site to a contract or saved location (each comes with a suggestion; unmatched sites default to a new location with the sheet's name), then import.
  - Every tab with a week of dates over MON … SAT is read, Monday to Saturday; the Sunday column (hours and pay) isn't. Sites become work days, OFF off and Sick/SSP sick. Holidays aren't imported: approved holiday requests are the record of leave, as on the weekly sheet page.
  - Every record is pending, with the sheet's text in its notes. Days that already have attendance for that person, days in a locked payroll period and days after today are left alone.
- An **Import workbook** button on the Job Register and the weekly sheet, for admins.
- Uploads wait a day for their import (`workbookImport`, not audited; the records the import writes are).

### Changed
- New dependency `exceljs` to read .xlsx uploads.

## [6.112.0] - 2026-11-16

### Added
- **Supplier statements are read column by column from the PDF.** The reader used to work on Paperless's flattened OCR text, where a branch code, a figure or dotted date in the details and the amount are just words on a line, so one column could be read as another. It now finds the statement's heading row in the PDF's own text layer (the positioned text the invoice reader already uses) and reads each line by where its words sit: the reference from under Reference or Document No, the branch from under Branch, the amount from under Value or Debit (a Credit column's figures are negative), and what's owed from under Outstanding or Balance. Headings PDF.js joins into one text item are split back into their columns, and a page that repeats the headings is read from below them. The OCR text is still read when the PDF has no text layer or no heading row it can use. The PDF text is fetched once and kept with the invoice reader's.
- **Statement lines are boxed on the PDF** on the entry screen: green where a line matched a purchase, amber where the amount differs, red where it isn't in KashFlow. Hovering a row of the reconciliation lights up its line. The Highlights button turns the boxes off and on, as it does for invoices.
- **Pointing out a supplier's statement columns.** A Columns panel under Against KashFlow says how the lines were read and which heading each column came from. Pick Reference, Amount or Outstanding / balance column, then click its heading (or any value in it) on the PDF, and say whether the supplier's statements list open items only or everything with a running balance. It is saved for the correspondent (new `SupplierLayout.statement`), the statement is checked again with it straight away, and their next statements are read with it ahead of the guess. It can be forgotten from the same panel. New route `POST /paperless/ocr/:paperlessId/statement-layout`.

### Changed
- Stored statement readings are redone (statement reader version 4), and now record whether they came from the PDF or the OCR text, the columns used, and each line's place on the page.

## [6.111.7] - 2026-11-16

### Fixed
- **Purchases reached KashFlow for a different amount from the invoice.** KashFlow ignores the totals it's sent and works a purchase out from its lines (quantity × rate, plus each line's VAT). Three things let the lines differ from what the invoice says:
  - **A line whose printed total isn't quantity × price** (a discount, or a price kept to 4 places on a large quantity) was sent as quantity × price. The draft even "corrected" the typed line total to match. Such a line now goes to KashFlow as 1 × the printed line total, with the printed quantity and price kept in the description (e.g. "Bricks (5000 × 0.7945)"). A quantity with no price no longer goes as quantity × line total.
  - **The send check compared the lines with the draft's own totals.** When the typed totals were missing or didn't add up, those totals were replaced with the line sums, so the check compared the lines with themselves and always passed. It now checks the lines against the totals typed from the invoice.
  - **The check allowed a penny of VAT a line.** It now works out what KashFlow will make of the payload it is about to be sent and requires net, VAT and invoice total to match to the penny. A draft with no invoice totals entered is refused.
- **The draft page shows the same check as the send.** The line totals are now the KashFlow figures, compared with the typed totals, and a red banner says why a send will be refused.

## [6.111.6] - 2026-11-16

### Fixed
- **Attendance list shows the project's name instead of "[Object]".** The project column looks a project up by its record id or its KashFlow number. The record ids couldn't be read as numbers, so the whole lookup failed and the raw id was shown. Each lookup field is now only asked for the values it can hold. This fixes every list column that looks records up by more than one field.

## [6.111.5] - 2026-11-12

### Fixed
- **Purchases list: searching a supplier's name finds their purchases.** The list only searched the purchase number and supplier reference, so a supplier's name found nothing there, even from "Open in list" on a search that had found them. It now also searches the supplier's name and code.
- **Every list search matches what the global search matches.** A list with no search fields of its own now uses the global search's fields for its model (invoices and quotes by customer name, projects by name and customer, and so on) instead of only its link field.
- **A search no field can match finds nothing.** Words typed into a list that only searches number fields were ignored, so the list showed every record as if nothing had been typed.

## [6.111.4] - 2026-11-12

### Fixed
- **Invoice checks: "VAT is charged but there's no VAT number on it" no longer fires when the VAT number is in the OCR text.** The check only used the VAT numbers read from the PDF's text layer, so a footer drawn as an image or outlines (seen on screen and OCR'd by Paperless, but with no text in the PDF) counted as no VAT number. The supplier's VAT number is now also looked for in the OCR text, by the same rules (a line that says VAT or a GB prefix, not an EORI number, not our own). The subcontractor VAT case uses the same list, so it no longer calls a VAT-registered subcontractor unregistered for this reason.
  - When the PDF couldn't be read at all, the warning says the VAT number couldn't be checked rather than that the invoice has none.

## [6.111.3] - 2026-11-12

### Fixed
- **Supplier statements: the reference is read from the document column, not a branch code.** On a statement laid out as Date, Branch, Document Reference, Value, Payment Date, Outstanding, every line's reference came out as the branch code, so every line matched the same purchase by reference (flagged as a different amount) and the purchases really on the statement were listed under "In KashFlow, not on the statement".
  - The line table's heading row now says which column is the reference: Reference, Document, Doc No or Invoice No over a Branch, Depot or Account column. The code column is kept as the line's prefix. With no headings, a code repeated on most lines is taken as the branch.
  - A statement reference matches a KashFlow reference that ends with it after a separator (`<branch>/<number>` and `<number>`), either way round, and a branch and number printed in separate columns match the two together. Exact matches are made first, then these, then one inside the other, so a loose match never takes a purchase another line names exactly.
  - Lines sharing a reference are only taken as one invoice printed in parts when that shared reference is itself what matched, so a branch code on every line no longer ties them all to one purchase.
  - "Cre" type lines, and invoice lines with a negative value, are read as credits.
  - **Statement date** is read from a header box ("Account Date Page" over the values), and the **balance** from an ageing table whose headings end in Total, which was also counted as an unread line.
  - **Open-item statements** (a per-line Outstanding column, no Balance column, settled invoices not listed): the last figure on a line is read as what is still outstanding on it, not a running balance. Payments are no longer compared there, because a statement that leaves out settled invoices leaves out their payments too, which showed as a false difference. The panel says the statement lists only open items, and the balance is the check that counts.
  - **Balance owed** is also read from an ageing table whose headings end in Total Payable (and Amount Payable, Balance Payable and similar).
  - **A dotted date in a line's details** (`03.09.26`) is no longer read as the line's amount, and neither is a dotted number like `1.2.34`. Such a line had matched its purchase by reference but showed "amount differs".
  - Stored readings are redone (reader version 3).

## [6.111.1] - 2026-11-11

### Fixed
- **Date fields: the calendar icon opens the date picker again** (Job Register and every other date field). The layout drew its own calendar icon in the field's right padding and hid the browser's real one, which sat to its left, so clicking the visible icon did nothing. The browser's own icon is shown instead, lit for dark mode.

## [6.111.0] - 2026-11-11

### Added
- **Job Register: next numbers from KashFlow.** The next quote and project numbers are now asked of KashFlow itself (`GET /nextavailablequotenumber` and `/nextavailableprojectnumber`) instead of worked out from the last sync, so a quote or project made in KashFlow since the last sync is counted.
  - If the register already holds that number or a later one (entered here before KashFlow), the suggestion is one past the register's highest, so two rows aren't given the same number.
  - If KashFlow doesn't answer within 5 seconds, the page falls back to one past the highest of the register and the synced copy, and says so.
  - A **Next** button beside the quote and project number fields, on the add form and on an entry's page, fills the field in with a number asked of KashFlow at that moment. It's a form button (`POST /job-register/next`, `POST /job-register/:uuid/next`): the form comes back with everything typed kept and nothing saved.

## [6.110.0] - 2026-11-11

### Changed
- The navigation bar is now the overview areas (the hierarchy at `/admin/overviews`): HR, Fleet, Finance, Projects, Weekly, Subcontractors, Payroll, Documents, Policies, Health & Safety and Admin, each shown to those who can open it, in hierarchy order. Changes made in the overview editor (labels, icons, order, hidden or added areas) show in the nav straight away.
  - The HR, Finance, Payroll, Documents, Admin and Maintenance dashboard links give way to their area; the dashboards still open at their addresses and light up the area in the nav. Someone who can open a dashboard but not its area keeps the dashboard link.
  - CIS, Management, Accountant, Attendance, Website, Create and the account link have no area and stay as they were.
  - A child overview (e.g. `/overview/employee`) lights up its area.
  - Pinned items on the command rail that were a replaced department now pin its area.

## [6.109.0] - 2026-11-11

### Added
- **Job Register** (`/job-register`): the Job Reg workbook as a page, and the plan of what will be in KashFlow, kept as double entry. One row per quote or job, with the workbook's columns: quote number, job (project) number, dates, site, client, contact, net value, description, invoice number and date, client order ref and notes.
  - The stage follows from the numbers: quoted, won (has a project number), invoiced (has an invoice number), or cancelled.
  - Each number is checked against the synced KashFlow quote, project and invoice: a tick when it agrees, "not in KashFlow yet", or what differs (value, client, or an invoice on another project).
  - The other side of the double entry: KashFlow quotes and projects in the tax year with no register row are listed under the table.
  - Filters: stage (including "Not in KashFlow yet" and "Doesn't match KashFlow"), client (spellings such as "Plus Dane" and "Plus dane" count as one), tax year, and a search. Totals for the rows shown.
  - Adding suggests the next quote and project numbers after the highest in the register or KashFlow. A row can be linked to the contract that runs it on site.
  - Commercial view or Finance view reads it (admin and accountant by role); Commercial edit or admin changes it. Nothing is written to KashFlow.
- **Weekly sheet** (`/weekly-sheet/:monday?`): the WEEKLY ATTENDANCE spreadsheet as one page. One row per person, Monday to Sunday, grouped Office, Landscaping, Other staff and Sub-contract, with a filter for each group. Each cell picks a site (an open contract), a saved location such as Office, Off or Sick, and Save week writes pending attendance, so the weekly flow and payroll see the same days.
  - Shows approved holiday requests and bank holidays, each employee's holiday left this year, and alongside, as on the spreadsheet: the contracts running this week, jobs for allocation (won in the Job Register with no contract yet), and vehicle tax, MOT, insurance and breakdown dates, red when past due and amber within 30 days.
  - Leaves alone anything signed off, days with more than one record, approved holiday, and days in a locked payroll period (except for an admin). A cell changed by someone else since the page was opened is skipped, not overwritten.
  - Subcontractors with attendance in the last four weeks are listed; others can be added to the week.
  - Same access as the weekly flow. The Projects and Weekly attendance overviews link to both new pages.

## [6.108.0] - 2026-11-09

### Added
- Data Check (`/admin/data-check`, admin only): finds records that are listed but whose page won't open, because their id is missing, in the wrong format, or shared with another record. Read only, and says so if any records couldn't be checked.

## [6.107.4] - 2026-11-11

### Fixed
- Site managers and "Nobody named" show in the default view of `/contracts`. 6.107.2 reordered the list config, but the overview columns set the order.

## [6.107.3] - 2026-11-11

### Fixed
- The weekly page (`/weekly`, `/weekly-management`) gave "500 – Failed to fetch weekly attendance" for any week with a subcontractor's attendance in it.
  - Attendance is in INTERNAL, but suppliers and projects are REST models. Populating `subcontractorId` (and `projectId` on the daily view) looked for them on the INTERNAL connection and threw "Schema hasn't been registered for model supplier". Those populates now name the REST model.
  - The same bug dropped assignments and vehicle deployments with a subcontractor from the week without any error. They show again.

## [6.107.2] - 2026-11-09

### Fixed
- "1 days" and "1 hours" on the weekly page: 6.107.1 changed a template it does not render.
- Site managers and "Nobody named" now show in the default rows view of `/contracts`, not just the table view.
- Documents on projects and employees: uploading, viewing and deleting all returned 404, because the access check looked for the model in the wrong place.
- Accessible Pages on a user's record page lists only addresses that open, as the profile already does.
- The create-first-run link on the payroll overview went to a form-only address; it now opens the payroll runs page.

## [6.107.1] - 2026-11-09

### Fixed
- Dead links: Cancel and Back on the subcontractor form, vehicles on the weekly page, and Back links and post-save redirects on models with irregular list addresses (Countries, Currencies, RAMS and others).
- Submit Attendance no longer shows to admins, who can't open it.
- Accessible Pages on the profile lists only addresses that open in a browser.
- Field labels: links to a record read as the record ("Contract", not "Contract Id"), and stored ids as "ID".
- Nominal tabs have spaces ("Cost Of Sale"), and sync bookkeeping (run ids, sync dates) no longer shows on the Nominal and VAT Rate lists.
- "1 days" and "1 hours" on the weekly page.

## [6.107.0] - 2026-11-09

### Added
- Contract page: the site managers and supervisors named on it, and a Health & Safety panel (inductions, RAMS and briefings for that site, with links), shown to those who can read those records. Accident reports stay out of it.
- Quote on the contract form.
- `/contracts` shows site managers, with "Nobody named" on open contracts, and the contract overview has a figure for open contracts with no site manager.
- List pages can be filtered to one record's items from a link (`type: 'ref'` filters); inductions, RAMS and briefings use it for one site.

### Changed
- New under Assignments on a contract page opens the form with that contract chosen.
- Contract form: clearer labels ("Site or area", "Saved location", "Project"), a singular heading, and multi-line notes.
- The site managers picker explains why it's empty and links to where job roles are set, and no longer offers +, which opened a form that can't set them.

### Fixed
- A contract's end date can no longer be before its start date.
- Blank contract fields now clear on save. Before, a saved date, link or note couldn't be removed, and the last site manager couldn't be unticked, so they kept their access.
- A failed form-level check on a generic create form re-rendered as an update form that posted to the wrong address.
## [6.106.1] - 2026-11-09

### Changed
- Maintenance moves from the System group to the Work group in the grouped, command and sidebar navigation styles.

## [6.106.0] - 2026-11-09

### Added
- Search finds pages as well as records: a word that names a place in the app, such as "weekly", lists the overviews, workflows and dashboard pages you can open, in a Pages group above the results.

## [6.105.0] - 2026-11-09

### Added
- Health & Safety in the navigation, opening the Health & Safety overview. Shown to admins and job roles holding Health & Safety on every site; Site Managers and Supervisors keep working from the daily attendance page. No change to what anyone can open.
- Health & Safety on the signed-out home page's feature list. Companies that don't use it can hide it with the `safety` id in `PUBLIC_HOME_HIDDEN`.

## [6.104.0] - 2026-11-09

### Added
- Site Managers and Supervisors can read the training records of the people assigned to their sites (from four weeks ago to a week ahead), from Training on your sites on the daily attendance page or `/trainingrecords`. Read only; Health & Safety still records training.
- Project scope now includes the employees and subcontractors assigned to a user's sites, so person-based records can be scoped to a site.

### Changed
- The induction form and project scope share one definition of who is on a site.

## [6.103.0] - 2026-11-08

### Added
- Health & Safety, phase 5d: the accident book (`accidentReport`). Anyone working for the company reports injuries, near misses, dangerous occurrences, ill health and damage at `/accident-report`, and sees a summary of their own reports at `/accident-report/mine`.
- `/accidents`: the book itself, with filters, and each entry's investigation (status, findings, actions, RIDDOR decision, HSE reference and date). Admins and Health & Safety at Approves only.
- New reports email Health & Safety with a link and no details. RIDDOR-reportable entries not yet reported get a reminder task 15 days after the incident, for book readers only.
- Accident book on the Health & Safety overview (open, RIDDOR to report or undecided, recent, last year's injuries and near misses), shown only to those who can open the book.
- Audit trail fields can be redacted per model (`auditRedact`); the accident book's health fields are recorded as `[redacted]`, and opening an entry is logged.
- Help: an Accident Book article.

### Changed
- The Health & Safety Advisor holds Health & Safety at Approves (was Works on), so they can read and investigate the accident book.

## [6.102.0] - 2026-11-08

### Added
- Health & Safety, phase 5c: RAMS (`rams`). A risk assessment and method statement per piece of work on a site: scope, hazards, controls, PPE, document link, version, status (Draft / Approved / Superseded) and review date. List at `/rams`; RAMS on the Health & Safety overview (approved, drafts, review overdue / due, no review date).
- RAMS briefings (`ramsBriefing`) and `/rams/brief`: Site Managers and Supervisors tick who on their site was briefed on an approved RAMS; each briefing records the RAMS version. Linked from the daily attendance page.
- Approved RAMS due for review within 30 days get a reminder task for Health & Safety and the site's site managers.
- Help: a RAMS and Briefings article.

### Fixed
- Employees and subcontractors couldn't open the list of their own training records or inductions (the list page only let admins and job roles in). They can now, and the same goes for their RAMS briefings.

## [6.101.0] - 2026-11-08

### Added
- Health & Safety, phase 5b: Site Inductions (`induction`). Record who was inducted onto which site, what was covered, whether they signed, and when a re-induction is due. List at `/inductions`; Site inductions on the Health & Safety overview (recent, overdue, due soon, unsigned).
- `/inductions/record`: Site Managers and Supervisors record inductions for the people assigned to their own sites; Health & Safety records them on any site. Linked from the daily attendance page.
- Re-inductions due within 30 days get the same reminders as training, and the task also goes to the contract's site managers.
- Help: a Site Inductions article.

### Changed
- Site Manager's Health & Safety access goes from view to edit on their own sites, and Supervisors get the same; employees and subcontractors can see their own inductions.
- The Health & Safety reminder job covers inductions as well as training; its summary email links to the Health & Safety overview.

## [6.100.0] - 2026-11-08

### Added
- Health & Safety, phase 5a: Training & Cards. Record the site cards, plant tickets, first aid certificates and courses that employees and subcontractors hold (`trainingRecord`), with issue, expiry and checked dates. List at `/trainingrecords`; new Health & Safety overview area with expired, expiring and unchecked figures.
- Daily `training-expiry` job: cards and training expired or expiring within 30 days create a task for admins and Health & Safety job roles (completing one completes all, closing itself once the date is updated), one summary email, and an email to the holder.
- Help: a Health & Safety section with a Training & Cards article.

### Changed
- The Health & Safety permission group now covers training records: the Health & Safety Advisor records them, and employees and subcontractors can see their own.

## [6.99.0] - 2026-11-08

### Added
- Permission groups, phase 4: a job role editor at Admin → Job Roles (`/admin/job-roles`, admin only). Change any job role's name, description, money rule and the level it holds on each area (with own-sites scope and the money-bearing flag), turn a role off, reset a built-in role, or add your own job roles. Changes apply from everyone's next page.
- `jobRoleConfig` (INTERNAL) stores each changed or added role; `jobRoleConfigService` validates, stores and applies them, loaded at startup. Changes go to the audit log.
- Help: a Job Role Settings article, and the job roles article mentions the editor.

### Changed
- Job role definitions in code are now the defaults, rebuilt in place with a company's changes; the compiled permission tables are rebuilt on every change.
- `user.roles` checks the slug format instead of a fixed list, since job roles can be added; assigning still saves only roles that are on.
- The public Roles page shows the written notes for a job role only while it is as shipped.
- Any job role given manage on the money areas falls under the two-person rule, as Director does.

### Fixed
- Bank reconciliation's security-log events (match confirmed, rejected or reversed, rules, statement imports, sign-off and reopen) were refused by the security event list and never stored; they are now accepted, as are the job role editor's.

## [6.98.0] - 2026-11-08

### Added
- Permission groups, decision 3 (self-approval): the Director job role now holds **manage** on Finance, CIS, Payroll and Documents, so a Director can send to KashFlow, pay suppliers in bulk, reconcile and sign off the bank, submit FPS, EPS and pension, post the payroll journal and unlock a run.
- Separation of duties: a Director always needs a second person. They can't send to KashFlow an invoice they entered, pay a purchase they entered, sign off a bank period in which they confirmed a match, or submit or post a payroll run they locked. The admin and accountant roles are unaffected.
- A payroll run records who locked it and when.
- Blocked steps are shown, not just refused: whoever locked a payroll run sees Post Journal, Submit FPS and Submit Pension disabled with the reason; whoever entered an invoice gets a locked dry run on the KashFlow draft; in bulk payments the purchases you entered can't be ticked; and bank sign-off states the rule up front.

### Changed
- Bank and bulk payment routes are guarded by Finance manage (admin, accountant, Director) instead of the admin and accountant roles. Reversing a confirmation, reopening a signed period and auto-confirm rules stay admin-only.
- Help: job roles, sending to KashFlow, bank reconciliation, bulk payments, payroll runs and HMRC submissions describe who can act and the two-person rule; the bank, payments and sending articles now show to Directors.
- Roles page: the Admin "Sends to KashFlow and HMRC" note and the Director card describe Director manage and the second-person rule.

## [6.97.0] - 2026-11-08

### Added
- Public Roles page at `/roles`: an article on each account role (admin, accountant, employee, subcontractor, client, HMRC, auditor, no role yet) and each job role, covering who holds it and how they use the app day to day. Employee, subcontractor and client each get a "What's in it for you" note.
- Job-role cards take their label, description, areas and money visibility from `accessGroupsConfig`, so the page follows the grants with no extra edit; `rolesGuideConfig` holds only the prose.
- Link from the signed-out home page, under the login form.

## [6.96.0] - 2026-11-07

### Added
- Permission groups, phase 3b: two-stage week approval. Attendance now goes **pending → site approved → approved**. The Site Manager named on a contract approves its records for the site; a Contracts Manager then gives the final approval. Each step records who approved and when, and a rejection records who, when and (optionally) why. Admin can still approve in one step.
- Records on a site that names no site manager, and records with no site (sick, holiday, off), skip the site step: a Contracts Manager approves them directly.
- The person who approved a record for the site can't also give its final approval.
- Site Managers and Supervisors can record attendance on their sites from a new **Record a day** form on the daily page, offering the people assigned to their contracts that week. The inline attendance editor also takes them, limited to their sites. Neither lets them set a day rate unless they can see values.
- Daily page buttons now show per record what the viewer can do (approve for the site, approve, reject) and why a record is waiting. The attendance overview has an "Approved for the site, awaiting final approval" figure.

### Changed
- Bulk approve moves each record in the week as far as the viewer may take it, and says how many were approved, approved for the site, or are waiting for someone else.
- The weekly flow's review step is done only when nothing is pending or site approved; the weekly views count site-approved records as awaiting approval.
- A project-scoped grant now counts at its full level on routes that check each record against the viewer's sites. The generic create, update and delete routes still give it read and list only.
- Help: attendance statuses, Site Managers & Supervisors and the weekly attendance flow describe the two-stage approval and the Record a day form.

### Fixed
- A non-admin with Site Ops edit could create an attendance record through the generic form with any status (including approved), skipping approval. It now always starts pending, without approval stamps.

## [6.95.4] - 2026-11-07

### Added
- Help articles for features added since the help was last brought up to date: job roles and permission groups, site managers and supervisors, personalising the app (navigation style, page width, customise home), email preferences, the weekly attendance flow, and holiday requests.
- Documents help rewritten around the current workflow: how documents arrive, where to send them, the five document queues, entering an invoice and its checks, subcontractor invoices, teaching HCS a supplier's layout, sending to KashFlow, credit notes and other exceptions, and supplier statements.
- Finance help for bank reconciliation, bulk supplier payments and the accountant portal; a new Payroll section for runs, HMRC submissions and pensions; Administration help for Configuration, Email & Notifications, the audit trail and security events, the inbound mail log and the website editor. Overview Dashboards now lists the Payroll, Holiday, Weekly attendance and Policies overviews.
- A help article can name permission groups (`groups: [[group, level]]`), so job roles holding them see it as well as the roles its badge names.

### Changed
- The Navigation article no longer says labels hide on small screens, and mentions the header search and Ctrl+K.
- Holiday help describes holiday requests instead of recording holiday as attendance.

## [6.95.3] - 2026-11-07

### Changed
- Help sidebar article links show their full title in a hover tooltip, so names cut off with an ellipsis can still be read.

## [6.95.2] - 2026-11-06

### Fixed
- The OCR Documents tile's "unlinked" badge counts only purchase invoices that still need a KashFlow link. It had been counting every document without one, including supplier statements, credit notes, excluded invoices and "original/multiple invoice one pdf" originals, which never get a link. It now matches Unlinked on `/overview/documents`, and the Review link (`/paperless/ocr?unlinked=1`) lists the same documents.

## [6.95.1] - 2026-11-06

### Security
- Generic create, read, edit and delete pages are no longer open to every signed-in account. A model or action with no guard in its config (36 models, 249 routes, among them app config, payroll runs and entries, audit and security logs, GDPR requests and bank rules) now allows only what the role permissions matrix grants: admins everywhere, and accountants on the bank, statement, assignment and vehicle deployment records they already have. Anyone else gets a 403.

### Fixed
- Edit forms now honour each model's read-only fields, which they had been ignoring. UUID, created and updated times, KashFlow `Id`, `Permalink`, `CreatedDate`, `LastUpdatedDate` and sync stamps show as plain text on every model and are never saved from a form. Create forms leave them out.
- Fields the app calculates are read-only: a user's login attempts and lock time (a lockout still expires on its own), holiday accrued, taken and bank-holiday totals and the carry-over stamp, and a vehicle's last mileage update. A user's unsubscribe token is no longer shown at all.
- Sessions and sync records can no longer be created or edited through the generic form. Admins can still view and end sessions.

## [6.95.0] - 2026-11-06

### Added
- Permission groups, phase 3a: project scope. A contract can name its **Site managers / supervisors** (a new picker on the contract form, offering people who hold either role). A project-scoped job role sees only the records on contracts that name them and aren't Completed: the contracts themselves, their projects, quotes and locations, the weekly assignments, attendance, vehicle deployments, and purchases booked to the project.
- Site Manager and Supervisor can now be assigned on the user's **Job roles** card. In this release they can read and list their sites, and use the daily attendance view filtered to their sites. Recording and approving attendance on site comes with the two-stage week approval (phase 3b). Contracts, projects, quotes and purchases carry money, so they show only to a Site Manager or Supervisor with **Can see values** ticked.
- Profile and user pages mark site-limited permissions "(their sites)".

### Changed
- Scope filters can now be compound (own records OR sites), so the generic read check and the daily attendance filter use one matcher (`matchesFilter`) instead of comparing fields one by one. The weekly view keeps own-records scoping only, because it groups by person and can't filter per site; project-scoped roles don't reach it.

## [6.94.1] - 2026-11-06

### Fixed
- Saving a user from the edit page (`/user/:uuid`) no longer fails with a 500 "Iterator value [ is not an entry object". The form was showing the user's custom model permissions as a text box and posting it back as text, which could not be saved. Generic forms now skip map-type fields, and the user form no longer reads or writes custom permissions.

## [6.94.0] - 2026-11-06

### Added
- Permission groups, phase 2d: System view opens the audit trail and the security events log, read-only. In practice, a Director can now read both.

### Changed
- Changing a receipt's submission or a purchase is guarded at Finance manage. No job role holds it, so it stays admin-only.
- Creating attendance through the generic form: someone with Site Ops edit (a Director or Contracts Manager) can record it for anyone, not only themselves. The pay fields are kept only if they can see values, and the payroll lock still applies. Before, a job role whose primary role was employee was forced to their own record.
- A holiday request is no longer forced to the requester when they hold HR edit (Office Manager, Payroll / HR Officer), so they can raise one for someone else.
- Search finds records a job role can read, the same as the CRUD pages it links to. Before, search looked at the primary role only.
- Help articles follow every role a user holds.
- A purchase links to its Paperless document for anyone with Documents view, not only admin.
- The account page's "2FA required" notice follows every role held, the same rule login uses.

### Fixed
- 2FA would not have applied to a Site Manager or Supervisor with **Can see values** ticked, once those roles can be assigned: their role resolves to `<slug>+values`, which wasn't on the 2FA list.

## [6.93.1] - 2026-11-06

### Fixed
- Bulk supplier payments left out unpaid purchases. The screen trusted `DueAmount`, which reads 0 on unpaid purchases, so they were missing from the list and the supplier filter, and the live check before paying would have refused them as "already settled".
  - A purchase now counts as outstanding unless it's Paid or Cancelled and nothing is left owing. A 0 or missing `DueAmount` falls back to gross minus paid; a positive `DueAmount` is still used as it stands.
  - The list and the live check share one calculation, so part-paid purchases are capped at what's left and purchases paid in full stay blocked.
  - Purchases soft-deleted by the sync no longer appear in the list.

## [6.93.0] - 2026-11-06

### Added
- Layout section on Account Settings (`/user/account#layout`): choose how wide the main content runs. Narrow (about 1024px), Standard (each page as designed, up to about 1280px), Wide (about 1536px) or Full width. It applies from the next page load, and "Use the company default" clears your choice.
- `CONTENT_WIDTH_DEFAULT` in the Appearance group at `/admin/config`, the page width everyone gets until they choose their own. Resolution is own choice → company default → Standard.
- `INTERNAL.layoutPreference` holds each person's choice. Only page containers (`max-w-5xl` to `max-w-7xl`) inside main change width; forms, dialogs and other narrow containers keep theirs.

## [6.92.0] - 2026-11-06

### Added
- Permission groups, phase 2c: Documents and Website. Documents view opens the document queues, documents, files, reading reports, the mail rules guide, the ingest tracker and the documents overview. Documents edit opens data entry, and setting a document's type, supplier and flags, plus letterhead and policies. Documents approve opens reopening a finished entry, undoing a credit note or Not for KashFlow, linking a document to a KashFlow purchase, and deleting a policy. In practice, an Office Manager can now do data entry, and a Director can sign off.
- Website edit opens drafting content and media. Website approve opens publishing, unpublishing and deleting. In practice, a Director can now publish to the website.

### Changed
- Anything that writes to KashFlow (sending a purchase, creating a supplier), sends email (re-sending an invoice), or repairs, re-ingests, unlinks, reassigns or deletes a document is now guarded at Documents manage. Website settings are at Website manage. No job role holds manage, so all of these stay admin-only, and data entry and sending to KashFlow stay with different people.
- Reopening an entry and undoing a credit note need Documents approve, both at the route and in the document state rules. Before, the state rules allowed admin only.
- Document pages only show the actions the viewer can use: unlink, re-ingest, sync, remove, reassign, the reading fixture, the repair tools and re-sending an invoice show at manage only.
- Links to the mail rules guide follow every role a user holds.

## [6.91.0] - 2026-11-06

### Added
- Permission groups, phase 2b: Payroll and CIS. Payroll view opens the payroll dashboard, runs, submissions log and the FPS, EPS and pension downloads. Payroll edit opens creating and calculating runs, overriding an entry, and the employee pay form. Payroll approve opens locking a run. In practice, a Payroll / HR Officer can now run payroll up to the lock, and a Director can too.
- CIS approve opens the CIS dashboard and the monthly and yearly returns, for a Director.

### Changed
- These stay admin-only: unlocking a run, posting the payroll journal to KashFlow, and submitting the FPS, EPS or pension file, along with assigning a subcontractor and changing a purchase's supplier. Each is now guarded at its group's manage level, which no job role holds, until the separation-of-duties decision is made.
- The payroll run, dashboard, runs and submissions pages only show the buttons the viewer can use. Before, an accountant saw Calculate, Lock, Unlock, Post Journal and Submit buttons that returned 403. The payroll settings link only shows to admin.

## [6.90.0] - 2026-11-06

### Added
- Permission groups, phase 2a: Site Ops. Job roles now reach the attendance pages their groups list. Site Ops view opens the daily and weekly views. Site Ops edit opens the weekly attendance flow and inline attendance, assignment and vehicle deployment edits. Site Ops approve opens attendance approve, reject and bulk approve, and the management weekly view. In practice, Directors and Contracts Managers can now approve attendance, in one step for now (the two-stage approval comes with project scoping). Payroll view opens the weekly flow read-only.
- `authService.ensureGroup(group, level, ...roles)`: a route guard that admits admin, the named legacy roles and any job role holding the group at that level. This is how an admin-only route is opened to job roles, one route at a time.
- `rbac.hasGroup(user, group, level)`, and `canGroup(group, level)` and `viewerSeesValues` in every view.

### Changed
- Pay figures on the weekly attendance view are hidden by `rbac.canSeeValues(user)` instead of "admin or accountant". Admin and accountant see the same as before; a job role that sees values now sees them too.
- Approve, reject and bulk approve buttons on the daily and weekly attendance views only show to people who can use them. Before, an employee or subcontractor saw buttons that returned 403.
- The weekly flow's approve step shows to anyone with Site Ops approve, not only admin.

### Fixed
- The approve and reject buttons on the daily attendance view had no CSRF token, so strict CSRF refused them.

## [6.89.0] - 2026-11-06

### Added
- Permission groups and job roles, phase 1 (design in `docs/PERMISSION-GROUPS.md`). Eleven groups (Site Ops, Commercial, Finance, CIS, Payroll, HR, Fleet, Health & Safety, Documents, Website, System) are granted at a level (view, edit, approve, manage). Job roles are named sets of group grants: Director, Contracts Manager, Quantity Surveyor / Estimator, Office Manager, Payroll / HR Officer, Health & Safety Advisor and Fleet / Plant Manager. Site Manager and Supervisor are defined but can't be assigned until project scoping lands.
- A user can hold several job roles on top of their primary role (`user.roles[]`), and gets the combined access of all of them. Admins tick them on the user's edit page, under **Job roles**. Each change is recorded in the security audit log.
- Every job role requires two-factor authentication by default.
- **Can see values** (`user.canSeeValues`) on the Job roles card decides, per person, whether a Site Manager or Supervisor sees day rates, costs, and purchase and project values. Every other job role has a fixed answer (Director, Contracts Manager, QS and Payroll/HR always do; Office Manager, H&S and Fleet never do). `rbac.canSeeValues(user)` gives the answer to code that hides figures.

### Changed
- The RBAC helpers accept one role or a list, and access checks use every role a user holds. Nothing changes for a user with no job roles.
- A job role never gets past a guard that names admin alone, unless that guard names a model or department grant. Bank reconciliation and bulk payments stay with admin and accountant.

### Security
- `roles[]` only accepts job role names, so it can't be used to grant admin or any other primary role. The generic user form can't write it or `canSeeValues`; both change only through their own audited route.

## [6.88.0] - 2026-11-06

### Added
- Signed-out pages have a header: the company name (home), Theme and Log In. Before, they had no navigation, only a fixed bottom bar holding the theme button and footer.
- The signed-out home page is the sign-in page: the login form sits on it, so nobody is sent to a second page to log in. The form is one shared partial (`partials/loginForm.ejs`) used by the home page and `/user/login`.

### Changed
- The signed-out home page is two matching cards across the full width (same accent bar, header row and padding): sign-in on the left (stays in view), and the feature list on the right in balanced columns (up to 4 from 1280px, 5 from 1536px). Headings are small now the form is on the page, and the company name appears once, in the header.
- The login form: labels without colons, a full-width Log in button, and "Forgot your password?" and "Create an account" as links under the form instead of a large button. The header leaves its Log In button off on home and the login page, which already show the form.
- Feature cards are more compact, with the icon beside the title.
- Signed-out pages no longer leave an empty band at the top for a header that wasn't drawn, and the footer sits at the bottom of the page instead of a fixed bar over the content.

## [6.87.0] - 2026-11-06

### Added
- The signed-out home page lists everything the app does, grouped into People, Money, Work, Everyday and Security & privacy, instead of six highlight cards that left out payroll, bank reconciliation, policies, the website, search and more.
- The list lives in `publicFeaturesConfig.js`; a test fails if any department is missing from it.
- New setting **Leave off the public home page** (`PUBLIC_HOME_HIDDEN`, Admin → Configuration → Organisation) hides modules a company doesn't use. Website only appears when a company website is set, and Microsoft sign-in is only mentioned when it is switched on.

### Changed
- Public wording no longer names internal tooling (admin logs, background jobs, maintenance mode, the accounting integration).

## [6.86.2] - 2026-11-02

### Fixed
- Setting a supplier statement against KashFlow gave false differences on statements laid out with a nil opening balance and an ageing table.
  - Lines sharing a reference that one purchase answers are one invoice printed in parts. Their sum is compared with the purchase, instead of one part showing as a different amount and the other as missing from KashFlow.
  - "KashFlow unpaid" read £0.00 because it trusted `DueAmount`, which the sync leaves at 0 on unpaid purchases. It's now gross minus paid, as it stood on the statement date. "In KashFlow, not on the statement" uses the same figure, so unpaid purchases the supplier leaves out now show there.
  - A statement date printed as "Date …" beside the address is read, and the closing balance is read from the row below an ageing table's "Amount Due" heading, which used to count as an unread line.
  - A statement with no printed period that starts from nothing no longer counts payments on purchases older than its first line. Anything brought forward, or a printed period, still counts them all.
  - `STATEMENT_READER_VERSION` 2, so stored readings are read again.

## [6.86.1] - 2026-10-30

### Fixed
- The document reader got invoices whose unit prices include VAT wrong (Screwfix layout: Unit Price, Sub Total and Gross include VAT, Net is the real line total).
  - Line prices are now net (Net ÷ quantity), so quantity × price is the line total, which is what the entry checks and KashFlow expect. Before, the line had the VAT-inclusive price and the net total.
  - Total goods comes from the Net column on the totals row, not the gross "Sub total". The VAT column's heading sits over two rows, and its top row ("VAT" over "Applied") was out of reach, so no VAT figure was found and the goods + VAT = total check couldn't run.
  - `READER_VERSION` 7, so stored readings are read again.

## [6.86.0] - 2026-10-30

### Added
- **Weekly attendance home tile.** The weekly attendance overview was only a card inside Projects and Human Resources, so it never appeared among the home page's overview tiles. It is now a top-level tile (admin and accountant) that opens `/overview/weekly`. This works through a new area option, `opens: '<nodeId>'`: a tile for a node's generated overview, with no area page of its own. Saved home layouts keep their own tiles, so tick it under **Customise home** to add it.

## [6.85.0] - 2026-10-30

### Added
- Weekly attendance flow reads **approved holiday requests** and **bank and company holidays**. Holiday requests stay the record of leave (approving one already adds to the employee's taken days), so the flow never writes holiday attendance.
  - Days covered by an approved request show as "On holiday", "Unpaid leave" or "On leave" (linking to the request) and can't be recorded as work. Recording also skips them on the server.
  - Bank holidays (England and Wales) and company holidays start unticked and are labelled, but can still be ticked for people who worked them.
  - New check: **Work recorded on an approved holiday**.

### Fixed
- An employee on approved holiday all week was flagged as "Assigned but no attendance on any weekday".
- People with only holiday, sick or off days were flagged as "Attendance from people not on any assignment"; only work and training need an assignment.

## [6.84.0] - 2026-10-30

### Added
- **Weekly attendance overview** (`/overview/weekly`, admin and accountant, the same as the flow): a card in both Projects and Human Resources. It shows this payroll week step by step (contracts, assignments, attendance, review), each step linking straight to its place in the flow, and a "Needs fixing this week" list of the flow's open checks. It also has the attendance-awaiting-approval and this-week's-assignments figures, and a **Do weekly attendance** button. Both lists can be pinned to the home page.

### Changed
- The weekly attendance flow's breadcrumbs follow the overview hierarchy (Home › Projects › Weekly attendance › Tax week N).

## [6.83.0] - 2026-10-30

### Added
- **Weekly attendance flow** (`/weekly-flow/:year?/:week?`, admin and accountant): one payroll week (Saturday to Friday) done in four steps, with a tick on each step once it's complete.
  1. **Contracts** running this week (Planned or In Progress, dates covering the week), each with its linked KashFlow project. Flags contracts with no project, still Planned after their start date, or ending mid-week.
  2. **Assignments**: who is on which contract this week. Add an assignment per contract (employees, CIS-verified subcontractors) or **copy last week's assignments** for contracts still running (skipping any already copied).
  3. **Days worked**: a day grid per assignment. Tick the days each person worked and record them as pending `work` attendance against the assignment, its contract, the contract's KashFlow project and location. Weekdays are ticked by default; employees' hours per day default from their contract terms (hours per week ÷ working days). Days that already have a record are shown, never overwritten. Locked payroll periods are skipped for non-admins.
  4. **Review and approve**: checks for contracts without a project or without anyone assigned, assigned people with no weekday attendance, attendance from people not on an assignment, work with no contract, and assignments on contracts not running this week; then **Approve all pending** (admin, the existing bulk approve).
- Projects overview: a **Do weekly attendance** button, shown to those who can open the flow. Area pages can now carry actions, gated by the route rule like node actions.

### Changed
- `attendanceService.resolvePayrollWeek()` holds the payroll week maths the weekly grid used inline, so the grid and the flow agree on week numbers and dates.

## [6.82.1] - 2026-10-30

### Fixed
- Documents stayed in the Paperless `inbox` after being entered and sent to KashFlow. Paperless only drops `inbox` when a document is saved in its web interface, and the old send wiped every tag, so nothing removed it once entry moved to hcs-app. Complete entry and the KashFlow send now remove `inbox` in the same `modify_tags` call (new `inbox` key in `paperlessTagsConfig.js`, id 3, `PAPERLESS_TAG_INBOX_ID`). Documents already sent keep the tag until it is bulk-removed in Paperless.

## [6.82.0] - 2026-10-30

### Added
- **Where to send documents** (`/paperless/mail-rules`, the same access as the other Paperless pages: admins, or a grant for the route plus the documents department): one line per document type with the address to email it to and what that address takes (PDF attachments only, or the email body too), read live from the Paperless mail rules. Paperless stays the only place the addresses are set; there is no hcs-app setting for them. The read is cached for 5 minutes (`PAPERLESS_MAIL_RULES_CACHE_MS`); when Paperless can't be reached the page says so calmly and shows the addresses as last seen. Linked from the document queues, and from the bank statements page for those who can open it (`mailRuleService.js`).
- Mail rule history under the guide: a dated entry whenever a rule's address, document type, tags, scope, attachment filter or enabled flag changes, or a rule is added or removed (e.g. "bank@ rule disabled"). Saved in the new `MailRuleSnapshot` model (PAPERLESS namespace) only when something changed, with rule settings only, never document contents. Checked by the new `paperless-mail-rules` job every 6 hours and on page view.
- Paperless settings page: a **Mail rules** check listing any document type or tag hcs-app picks up that no enabled rule assigns, disabled rules, and rules pointing at a type or tag id that no longer exists.
- Paperless client: `listMailRules` and `listMailAccounts` (`GET /api/mail_rules/`, `/api/mail_accounts/`), with five example.test rules in the mock fixtures.

### Changed
- The bank statements page names the live bank statements address instead of "the bank statements mailbox".

## [6.81.2] - 2026-10-30

### Fixed
- Invoice line reader: a table whose headings carry the currency ("Unit Price (£)", "Subtotal (£)", "Price [GBP]") gave no lines, because no column was taken for the amount. The currency is now ignored when naming a column (`columnType` in `invoice-line-finder.js`).
- A reverse charge note printed under the lines ("Reverse VAT - 20%", "Customer to account to HMRC…") ends the table instead of being added to the last line's description.
- Due date: "Payment due by 29 August 2026" (or "Due on …") wasn't read, because the label stopped at "due" and "by 29 August 2026" isn't a date (`FIELDS` in `invoice-field-finder.js`). Stored readings are redone (`READER_VERSION` 6).
- Picking a date off the document: clicking a phrase with a date in it ("Payment due by 29 August 2026") said "That isn't a Due date"; the date inside it is now taken (`pickValue` in `entry-checks.js`).

## [6.81.1] - 2026-10-30

### Fixed
- A correspondent with no code whose name fits two KashFlow suppliers (one entered twice) no longer matches whichever the database returns first. The entry screen asks which supplier it is, with a button for each code, and the CIS deduction and supplier statement say why there's no supplier. The KashFlow draft pre-selects neither, and the send refuses until one is picked. If only one of them is still active in KashFlow, that one is used (`supplierMatch` in `documentReadingService.js`).

### Changed
- `bankStatementIngestService` no longer names the bank statements email address, which was out of date. hcs-app finds statements by their Paperless tag, so the address is only set in the Paperless mail rule.

## [6.81.0] - 2026-10-30

### Added
- Subcontractor Invoices: the CIS deduction worked out here (the KashFlow supplier's rate on the labour lines entered) is kept on the document when it's sent to KashFlow (`cisAtSend`), and set against the CIS lines added by hand to the purchase in KashFlow once hcs-sync brings it back (`cisCheck`: matches, differs, missing, not synced). Checked hourly for every sent invoice not yet known to match (`paperless-cis-check` job), and again whenever the document is opened (`cisCheckService.js`). HMRC sets no rounding for fractions of a penny (the CIS300 only asks for pounds and pence), so KashFlow's figure matches when it's ours (to the nearest penny) or the same rounded down, as many subcontractors' invoices do.
- **CIS to check** document queue: sent subcontractor invoices whose deduction hasn't been added in KashFlow yet, or doesn't match, with ours, KashFlow's and the difference.
- Entry screen: a sent subcontractor invoice shows the deduction it was sent with and whether KashFlow has the same.
- CIS dashboard: a **Worked out** column per subcontractor (the deductions kept at send, for the purchases sent from a document; red when KashFlow's CIS lines on those purchases differ), and a warning on each purchase whose deduction is missing or different in KashFlow.

## [6.80.2] - 2026-10-30

### Fixed
- The first page load after a deploy ran the previous release's scripts: the service worker served cached JS and CSS first and only fetched the new files in the background, so a fix (such as 6.80.1's line reading) only showed on the second load. Code (`/resources/js/`, `/resources/css/`, `/resources/vendor/`) is now fetched from the network first, with the cached copy used only when offline; the server's `max-age=0` and ETag make an unchanged file a 304. Images are still served from the cache. The cache version is bumped to `v3`, so the old cache is dropped (`public/service-worker.js`).

## [6.80.1] - 2026-10-30

### Fixed
- Day-by-day subcontractor invoices: the invoice's own summary under the last day ("Invoice number …", then the month's labour total) was read as another line for that day. A day now ends at the first other row after its amounts (`findDayLines`).
- A subcontractor's CIS deduction ("CIS Deductions @ 20% = £…") is never read as the VAT, goods or invoice total, and when the printed "Invoice Total" is what's left after the deduction, the reader takes the gross before it ("Gross = £…", now a total label) (`findCisDeductions`, `findFields` in `invoice-field-finder.js`). Stored readings are redone (`READER_VERSION` 5).
- Entry screen, Subcontractor Invoices: a CIS deduction typed as the VAT, or an invoice total entered after the deduction, is explained ("CIS isn't VAT", "enter the gross") instead of three "doesn't add up" warnings, live and in Checks, using the supplier's CIS rate and the labour lines (`cisChecks` in `entry-checks.js`; `liveChecks`, `consistencyWarnings`).

## [6.80.0] - 2026-10-30

### Added
- Document entry screen, Purchase and Subcontractor Invoices: **This may not be a valid invoice** in Checks lists what an invoice legally has to show that this one doesn't seem to: its own number (and the number entered actually on it), a date, the supplier's address, us as the customer by name and address, and a VAT number when VAT is charged (otherwise the VAT can't be reclaimed). Read from the OCR text and what the reader found; our own name, short name, address and VAT number come from Configuration → Organisation (`invoiceProblems` in `documentEntryService.js`).
- Document entry screen: **Set / Change supplier** picks a KashFlow supplier and sets it as the document's correspondent in Paperless too, named `<Name> (<Code>)`: the supplier's coded correspondent if there is one, otherwise the one hand-made correspondent with exactly that name renamed to carry the code, otherwise a new one. Refused once the invoice is in KashFlow. Recorded in the audit log (`documentSupplierService.js`, `POST /paperless/ocr/:paperlessId/supplier`; history `field` gains `correspondent`).
- "Fill lines from the document" reads an invoice set out day by day instead of as a table (a date, the site, then `Labour - £…` and perhaps `Materials - what - £…`): each day is a line, and a day with labour and materials is two, already marked Labour or Materials (`findDayLines` in `invoice-line-finder.js`).
- `scripts/paperless-correspondent-codes.js`: renames existing hand-made correspondents that match a KashFlow supplier to `<Name> (<Code>)`. Dry run by default; `--apply` renames, creates any missing, and updates the name on hcs-app's copy of their documents. A correspondent two suppliers could both claim is listed and left alone.

### Changed
- Paperless correspondents for KashFlow suppliers are named `<Name> (<Code>)`, so a correspondent without a code is one made by hand. The `paperless-correspondent-sync` job creates new ones that way and renames coded ones when the supplier is renamed in KashFlow; it still never deletes, and leaves hand-made and non-supplier correspondents to the script above (`planCorrespondents` in `supplierCorrespondentSyncService.js`; `correspondentName.js`; `updateCorrespondent`, `updateDocumentCorrespondent` on the Paperless client and its mock).
- Matching a correspondent to its KashFlow supplier uses the code in brackets first, then the name as before: the draft's supplier, the VAT-number and duplicate checks, statement reading, and the entry screen's CIS and VAT checks. The draft's supplier name leaves the code off (`supplierFor` in `documentReadingService.js`, `paperlessController.js`, `purchaseDraftService.js`).
- Our own VAT number printed on an invoice (as the customer's) no longer counts as the supplier's in the subcontractor VAT check.

## [6.79.0] - 2026-10-30

### Added
- Document entry screen, Subcontractor Invoices: a VAT check in Checks says which of the three cases the invoice is, from what each step already knows: the VAT numbers read off the document and its OCR text (Paperless), the VAT entered here, and the supplier's `VatNumber` and `IsCISReverseCharge` synced from KashFlow. **Not VAT-registered** (no VAT number anywhere): green with no VAT, red if VAT is entered. **Reverse charge** (VAT-registered, no VAT): green, or amber when the invoice doesn't say "reverse charge", KashFlow doesn't have the supplier as CIS reverse charge, or the VAT number on the invoice isn't KashFlow's. **Charged normally** (VAT-registered, VAT charged): amber, naming when that's right (end user, zero-rated, employment business, not construction work), and red if the invoice also says reverse charge. Nothing is sent to KashFlow differently (`vatCase` in `documentEntryService.js`; `subcontractorChecks` in `documentEntryController.js`; `paperless/entry.ejs`).

## [6.78.0] - 2026-10-30

### Changed
- Document entry screen, Subcontractor Invoices: 6.77.0's separate Labour and Materials boxes are gone, because subcontractor invoices list real lines (a day with both labour and materials is two lines). Total goods is a normal box again, and each line is marked **Labour** or **Materials** with a picker beside its line number. A line with no mark yet (from Paperless, an earlier save, or filled from the document) is guessed from its description: materials if it says so, otherwise labour. The CIS box now adds up the labour and materials lines, and takes the deduction off the labour lines. Complete entry needs a line again, as for purchases (`lineRole`, `parseEntryForm`, `formValues`, `completionErrors` in `documentEntryService.js`; `paperless/entry.ejs`, `document-suggestions.js`).
- Subcontractor draft: each line's mark reaches the draft (`Role_LineN` from `entryOverlay.js`, `Role` on the draft's line items, never sent to KashFlow), so a Materials line defaults to the materials nominal; an unmarked line that says materials still does (`purchaseDraftService.js`, `paperless/draft.ejs`).

## [6.77.0] - 2026-10-30

### Added
- Document entry screen: a Subcontractor Invoice gets its own form. **Labour £** and **Materials £** replace Total goods, which is worked out from them and any other lines. Each becomes a line (with a `role` on the entry) ahead of any lines added by hand under **Other lines**, so the KashFlow draft gets a Labour and a Materials line. Their VAT rate is worked out from Total VAT when it comes out at 0, 5 or 20%. Below the totals the form shows the CIS deduction at the supplier's KashFlow rate on the labour, and what is left to pay. Complete entry asks for labour or materials rather than a line. Values not split yet (the Paperless fields, or a save on the plain invoice form) are split by line description. Purchase Invoices are unchanged (`isSubcontractorEntry`, `cisDeduction`, `parseEntryForm` and `formValues` in `documentEntryService.js`; `OcrDocument.entry` gains `labour`, `materials` and line `role`; `paperless/entry.ejs`).

### Changed
- Subcontractor draft: a line whose description says materials defaults to the materials nominal rather than the subcontract one (`paperless/draft.ejs`).

### Security
- `npm audit fix` (lockfile only): body-parser 1.20.9 (GHSA-27r3-jxmh-p828), multer 2.5.0 (GHSA-q7qp-rjg7-q26m), nodemailer 10.3.1 (GHSA-8c8m-p3m8-cjg8, GHSA-m943-m63m-w62w, GHSA-85x2-q946-cp5h) and qs 6.16.2 (GHSA-6pq8-jhm2-2vcw). CI's `npm audit --audit-level=high` failed on the first two.

## [6.76.0] - 2026-10-23

### Changed
- Document entry screen: rebuilt as three columns so nothing sits below the fold. A status rail on the left shows where the document is on its way to KashFlow (received, read from the PDF, needs data entry, ready, in KashFlow, with the current step marked and each step's time), the supplier and type, every check in one place (validation errors, totals that don't add up, no text in the PDF, kept out of the queues, locked in KashFlow), the rarely used actions (credit note, not for KashFlow, resend, reopen) as compact disclosures, and the notifications as a short list. The document takes the centre and stays pinned while the form on the right scrolls; the OCR text folds under it. Statements get a wider right column for the reconciliation. An excluded invoice's strip ends at the exclusion reason rather than a queue it isn't in (`paperless/entry.ejs`).

### Added
- Document entry screen: admins get an **Audit log** tab beside Entry listing everything that happened to the document, newest first: state and flag changes, saves on the entry screen, server readings, type checks and notifications, each with who and when (`auditTimeline` in `documentEntryService.js`). Each save that changes something now adds an `entry` row to `processingHistory` saying which fields and lines changed, so the log shows the keying history and not only the last save (`entryChanges`, `saveEntry`; `OcrDocument` history `field` enum gains `entry`).

## [6.75.6] - 2026-10-23

### Fixed
- Paperless data entry: the "Click a value on the document to fill …" banner floats over the top of the document viewer, and in dark mode its background was 30% translucent, so the white page showed through and the blue text sat on it unreadably. The banner now has a solid dark-blue background, light text and a visible border in dark mode, on both the entry and supplier-reading pages (`paperless/entry.ejs`, `paperless/supplierReading.ejs`). Light mode is unchanged.

## [6.75.5] - 2026-10-23

### Changed
- Tasks: completing a task is now a labelled **Mark done** button (outline green, filling on hover) instead of a bare bordered square whose tick only appeared on hover. The dashboard task cards show it on the right of each row (`partials/taskCard.ejs`), and the Tasks list page gains the same button on the viewer's own open tasks, which it could not complete before (`partials/listTable.ejs`; `res.locals.currentUsername` tells the view which rows are the viewer's). Completing a task returns to the page the button was on (dashboard or `/tasks`) rather than always the home page, and the success toast names the task (`indexController.completeTask`).

## [6.75.4] - 2026-10-23

### Fixed
- CIS print footer: the third line (company name and address) fell inside the printer's unprintable strip and was cut off on paper. Chromium centres a margin box's content vertically whatever its alignment, so the footer sat lower than intended. The bottom-left and bottom-right boxes now carry 8mm of bottom padding and the page's bottom margin is 26mm, which puts the lowest line about 15mm from the paper edge (`cis/partials/_printStyles.ejs`).

## [6.75.3] - 2026-10-23

### Changed
- CIS print footer: the monthly and yearly return reports (one subcontractor and all) printed one long centred line squeezed beside the page count, so the subcontractor, tax year and company address ran together and wrapped. The footer is now three left-aligned lines under a hairline, repeated on every page so a loose page still identifies itself: the report type in capitals, then the subcontractor (or All subcontractors), period, tax year and the print date and time, then the company name, address and contact email from Admin → Configuration → Organisation. The page count stays bottom-right and the bottom page margin grows from 18mm to 24mm (`cis/partials/_printFooter.ejs`, `cis/partials/_printStyles.ejs`). The partial now takes `footerTitle` and `footerParts` instead of one preformatted string.

## [6.75.2] - 2026-10-17

### Fixed
- Sidebar navigation style: the header breadcrumb showed only the active area (e.g. "CIS") and dropped the trail the page itself shows. It now uses the page's own overview crumbs when the page has them (list and overview pages), linking each step, followed by the page title; pages without crumbs keep the area → title fallback.

## [6.75.1] - 2026-10-17

### Fixed
- Sidebar navigation style: the main area's left offset was exactly the sidebar's width, so the page gutter vanished and pages that go full-bleed by cancelling that gutter (Help and the API reference) pulled their own topic list 32px underneath the sidebar, clipping its first letters and search box. The offset now includes the gutter.

## [6.75.0] - 2026-10-17

### Added
- Five navigation styles, chosen per person. **Icon tabs** (the header as it was), **Grouped menus** (brand left; Home and People / Money / Work / System dropdowns; Create, Jump to, Help, theme and the account avatar right), **Two-tier** (a slim utility bar over a horizontally scrolling row of area tabs with a green underline), **Command rail** (pinned icon+label chips, a More menu grouped by area, a centred Jump to box with the Ctrl+K hint) and **Sidebar** (a slim header with breadcrumb plus a 232px left sidebar grouped People / Money / Work with a More fold for System; a drawer below the lg breakpoint). `mongoose/views/tailwindcss/partials/nav/`.
- Account Settings → Navigation: a radio per style with a one-line description, the list of areas pinned to the command rail, and a "Use the company default" button. Saving applies on the next page load (`POST /user/account/navigation`, `INTERNAL.navPreference`, `mongoose/services/navPreferenceService.js`).
- Appearance group at `/admin/config` with `NAV_STYLE_DEFAULT`, the style everyone sees until they choose their own. Resolution is own choice → company default → Icon tabs.
- `services/navigationService.js` builds, once per request, the ordered list of areas this person may open (the same `canDept` and `showInNav` rules as before), their groups, the active item and the pinned set; every style draws from it. Each entry in `mongoose/config/departmentsConfig.js` now carries a `group` (`people | money | work | system`).
- The search box in the grouped, two-tier, command and sidebar headers is a GET form to the database-wide search (`/search?q=`, PR #177), so Enter runs a real search; as you type it also filters the navigation client-side and shows matching areas as suggestions. Ctrl+K or Cmd+K focuses it. Menus and the sidebar drawer are the `navMenu` Alpine component: `aria-expanded`, Escape closes and refocuses the trigger, arrow keys move between entries, clicking outside closes.

### Changed
- The header moved out of `layout.ejs` into `partials/nav/tabs.ejs`. Its markup is unchanged: a test renders the old inline block and the new partial for every role and path and asserts they are identical, so nobody sees a difference until they opt in.

## [6.74.0] - 2026-10-17

### Added
- Database-wide search at `/search`. One box searches every area the signed-in person may list — employees, customers, suppliers, invoices, quotes, purchases, projects, nominal codes, vehicles, tasks, contracts, assignments, locations, users and Paperless documents — and groups a few hits from each, every hit linking to its page and every group to its list view with the same term. `?type=` shows up to 50 for one area. Access is the list pages' own: the role must be able to list the model, the read route's middleware must admit the role, and the ownership scoping that limits employees, subcontractors and clients to their own records is ANDed into every query (`mongoose/services/searchService.js`). Matching is the list pages' type-aware rule (case-insensitive contains on strings, exact on numbers); queries are capped and time-limited, with no new indexes needed at current sizes.
- Help → Navigation mentions `/search`.

## [6.73.2] - 2026-10-16

### Fixed
- The compose file defaulted to the image tag `ci-latest`, which CI stopped publishing some time ago: a pure-defaults `docker compose up` pulled a stale build with the old wizard and never became healthy. The default is now `latest`, the tag the workflow pushes on every master build (verified by pulling it and running the first-run flow with no variables set).

## [6.73.1] - 2026-10-16

### Fixed
- CI builds failed with `toomanyrequests: Data limit exceeded` pulling the Node base image from public ECR (the mirror adopted in 6.66.0 after Docker Hub rate-limited the runners). The Dockerfile now pulls `node:24-alpine` from Google's Docker Hub mirror (`mirror.gcr.io`), which the workflow already uses for buildkit.

## [6.73.0] - 2026-10-16

### Added
- `docker-compose.yml` is now the whole stack and the deployment template: the app plus a bundled `mongo:8`, bind-mounted `./storage` (documents and the generated encryption key), `./uploads` and `./logs`, an optional `compose.env` (`required: false`), a health-gated start, and variables for the host port, image, pull policy, Tailscale key and mailsiem mount. `BUNDLED_MONGO=0` scales the bundled database to zero for an external MongoDB. Verified end to end from an empty directory: `docker compose up -d` → `/setup` creates the first administrator → login → `/admin/config`, with the encryption key and session secret surviving a container recreate.
- Cloudflare Turnstile keys are managed settings (Security group, `services/turnstileService.js`). The login and registration CAPTCHA is enforced only when both keys are set; a fresh deployment has neither and could not log its first administrator in ("CAPTCHA token missing"). `SKIP_TURNSTILE=true` remains the explicit development bypass.
- `COMPANY_NUMBER` and `COMPANY_VAT_NUMBER` in the Organisation group. The footer and the privacy policy read them (and hide the line when blank) instead of carrying one company's registration numbers in the templates.
- `.gitattributes` keeps shell scripts LF: an image built from a Windows checkout had a CRLF shebang in `docker-entrypoint.sh` and restarted forever with "No such file or directory". The Dockerfile also strips CR from the entrypoint for checkouts that predate the attribute.

### Changed
- `.dockerignore` excludes `config/app-config.json`, `compose.env`, `storage/`, `uploads/`, `logs/` and `mailsiem/`, so an image built from a working checkout never carries that deployment's database connection, secrets or key file.

### Removed
- `docker-compose.local.yml` and the Tailscale sidecar container: the single compose file covers local and production, and Tailscale runs inside the app container when `TS_AUTHKEY` is set (`docker-entrypoint.sh`).

## [6.72.0] - 2026-10-16

### Added
- Zero-file bootstrap. A deployment is `docker compose up` and a browser: no file has to be edited by hand and nothing is written under `/app/config`. When the environment leaves them unset, `ENCRYPTION_KEY` is generated once into `FILE_STORAGE_DIR/.bootstrap/encryption.key` (mode 0600, on the storage volume; the log says where it is and that losing it loses every stored secret) and `SESSION_SECRET` is generated once and kept encrypted in `INTERNAL.appconfigs`. A value set in the environment still wins for both (`services/bootstrapSecretsService.js`).
- First-run page. While the user collection is empty every request is sent to `/setup`, which creates the first administrator directly in the database (bcrypt) and seeds the Organisation settings and `BASE_URL` through the managed store. No restart (`services/firstRunService.js`, `mongoose/controllers/firstRunController.js`).
- With neither `MONGO_URI` nor `MONGO_HOST` set, the app tries `hcs-mongo`, `mongodb` and `localhost` before asking.
- `BASE_URL` is seeded from the first signed-in request's origin when it has no value anywhere.
- Maintenance mode and the unsubscribe-link rotation toggle are managed settings (Maintenance group and Email (SMTP) group at `/admin/config`).

### Changed
- The Content-Security-Policy's own-origin entries (default-src, connect-src, img-src and the WebSocket origin) derive from the managed `BASE_URL`, read per response, instead of hard-coded hostnames. The third-party origins (Cloudflare Turnstile, OpenStreetMap, Creative Commons) are unchanged.
- `BASE_URL` moved from the Email (SMTP) group to Organisation at `/admin/config`.
- The setup wizard is now only the database step, and only when nothing names a reachable MongoDB. It saves the connection to `FILE_STORAGE_DIR/.bootstrap/bootstrap.json` on the storage volume and continues startup in the same process instead of exiting. Company details and the first admin moved to the first-run page.
- `config/app-config.json` is read as a legacy fallback but nothing writes it any more; `configService.save`/`remove` are gone. The maintenance and rotation toggles write to the managed store instead.
- `docker-compose.yml` and `docker-compose.local.yml` mount `./storage` at `/app/storage` so the generated key survives an image pull; `compose.env.example`, the README and Help → First Login & Setup describe the new flow.

### Removed
- The `_bootstrapAdmin` path, which kept the first admin's password in plaintext in `config/app-config.json` until the next restart.
- The wizard's `config/wizard-draft.json` and its constant session secret.

### Security
- The first admin's password never touches disk; it is hashed and stored in the database from the form.
- The generated encryption key is owner-only on disk and written atomically.

## [6.71.2] - 2026-10-16

### Changed
- `npm audit fix`: nodemon 3.1.14 and tailwindcss 3.4.19 (dev dependencies). The remaining `braces` advisory has no fixed release and only reaches dev tooling.

### Fixed
- The test that checks no view or service names the company now passes on Windows checkouts too; its allowlist was being compared against backslash paths.

## [6.71.1] - 2026-10-16

### Security
- The password-reset, email-verification, login and forgot-password lookups only accept a plain string for the token or username. A bracketed form field, which the body parser turns into an object, is now treated as missing instead of reaching the database query, and those lookups run with Mongoose's filter sanitising on.
- The client IP used for rate limiting, account-lockout audit and request logs is the one Express resolves from the `trust proxy` setting. The `CF-Connecting-IP`, `X-Real-IP` and `Forwarded` headers are no longer read, so a caller can no longer pick their own rate-limit bucket.
- Employees and subcontractors using the generic attendance create route can only file a record against their own linked employee or subcontractor, it is always saved as pending, and the pay rate, overtime hours and overtime rate are left for an admin to set, matching the self-service submit form. Naming someone else is refused with a 403.

## [6.71.0] - 2026-10-16

### Added
- Supplier statements are set against KashFlow. hcs-app reads the statement's lines (reference, date, amount), its period, closing balance and payments total off the OCR text, matches the lines to that supplier's purchases by reference and then by amount and date, and shows the result on the statement's entry screen: matched lines, lines on the statement with no purchase, purchases the statement leaves out, and the balance and payments on each side. "Check again" reruns it. Statements to Review shows a one-line summary per statement.
- A statement is checked when it arrives, when its entry screen opens, and by a new `paperless-read-statements` job for anything still unread.
- Marking a statement reviewed records how it stood against KashFlow in the document's history.

## [6.70.2] - 2026-10-12

### Changed
- The supplier panels on the CIS Monthly Returns list now use the browser's built-in collapsible sections. Opening one still closes the others, and they work before any script loads.

### Removed
- `public/js/toggleAccordion.js`, which is no longer needed.

## [6.70.1] - 2026-10-12

### Fixed
- An invoice that's already been sent to KashFlow no longer warns that it's a duplicate of its own purchase. The duplicate check now leaves out the purchase the document is linked to.
- The "already in KashFlow as purchase …" warning now links to that purchase's page.

## [6.70.0] - 2026-10-10

### Added
- **List sort, tabs and filters in Overview settings.** The "On the list page" section now also sets:
  - the list's default order
  - its tabs (the field, and each tab's value and name), or no tabs
  - its filters (yes/no, a choice with its options, date range or number range)
  
  Changes apply straight away. Breakdown links on overview pages follow them. Lists nobody has changed keep the built-in settings.

### Fixed
- Saving an overview in Overview settings without changing anything no longer stores empty panel and "Elsewhere" lists as a change.

## [6.69.0] - 2026-10-10

### Added
- **List columns are set on the overview.** An overview can now name the columns its list page shows, in order. Only those columns show: a new field stays off the list until someone adds it, and a column no longer goes missing because the first record lacks it.
  - **Editing:** admins change the columns in Overview settings, in the overview's new "On the list page" section, or pick "Automatic" to go back to the older rules.
  - **Defined for every generated list on an overview,** using each list's current column order and headings:
    - HR: employees, attendance, tasks, holiday requests
    - Fleet: vehicles, services, fuel, mileage
    - Projects: contracts, assignments, KashFlow projects
    - Finance: invoices, purchases, customers, suppliers, quotes
    - Subcontractors
    - Users
  - **What changes:** fields that only appeared because a record happened to hold them no longer show. Payroll and Policies keep their own pages.

### Fixed
- **Home page by role** for a role with no saved layout started with every area ticked, including ones that role can't open. It now starts from that role's own areas.

### Security
- Overview list columns can no longer be set to secret fields (passwords, 2FA secrets, reset tokens).
## [6.68.2] - 2026-10-10

### Security
- `shell-quote` is pinned to 1.11.0 through `overrides`, clearing a critical Dependabot alert: command injection in `quote()`. It only reaches the project through `concurrently`, which runs `npm run dev`, so the deployed app was never exposed. `concurrently` 9.2.4 pins the affected 1.9.0 exactly.

## [6.68.1] - 2026-10-10

### Fixed
- **Customise home and Home page by role returned a 500.** The pages passed the chosen pins to the template as `layout`, which express-ejs-layouts reads as the page template's path. A test now checks that both pages render without it.

## [6.68.0] - 2026-10-10

### Added
- **Customise home** (`/home/customise`, a link on the home page's Overviews card). Each person picks:
  - which area tiles appear, and in what order
  - figures to pin as numbers at the top of home
  - lists to pin (their first five records)
  
  Every pin links to its full list. Only things the person may open are offered, and each pin is checked again every time home is drawn.
- **Home page by role** (`/admin/overviews/home/:role`, admin; on Overview settings). Sets the starting home page for each role. People with that role see it until they customise their own, and each person still sees only what their permissions allow.
- New INTERNAL `homeLayout` collection holding personal and role layouts. Without either, home is unchanged: every area the person may open.

### Changed
- The list card on overview pages is now a shared partial, also used on home. An empty pinned list says "Nothing here right now."

## [6.67.0] - 2026-10-09

### Added
- **Overview Settings** (`/admin/overviews`, admin only; tile on the Admin dashboard and an article in Help). Admins can change what every generated area and overview shows, without code:
  - **Areas:** name, icon, description, position on the home page, hide, and which overviews they hold. Adding an overview to an area also adds the area to its places, so breadcrumbs lead back.
  - **Overviews:**
    - name and where it sits
    - each figure's label, hint, highlight, and whether it counts or adds up a field
    - a **guided filter builder**: field, a comparison such as "is one of", "within the last … days", "is more than … days ago", "is empty", "is the person viewing" or "this tax year", and a value
    - add and remove figures
    - which figures show on the area card and the overview
    - breakdowns, lists (rename, rows, order, remove, add with chosen columns), built-in panels (hide) and "Elsewhere" figures
  - **New areas and overviews**, with who may open them.
  - **Reset to default**, or Delete for anything added here.
- **Only what's changed is stored,** so an unchanged form stores nothing and later improvements to the defaults still arrive. Filters the builder can't show (a few built-in ones that combine conditions) are kept as they are. Every save goes through the 6.66.0 validation, and a refused change says why.
- A test that loads the help articles file, so a stray quote in it fails the tests instead of stopping the app at startup.

## [6.66.0] - 2026-10-09

### Added
- **Overview settings can be stored in the database** (`overviewConfig`, INTERNAL). The definitions in `config/overviews/` are now the shipped defaults. A company's changes are stored as overrides and merged on top at startup and on every save.
  - **What a change can do:** relabel; reorder or hide areas; remove or add figures; change lists, breakdowns and actions.
  - **New areas and overviews** can be created, with the roles that may open them.
  - **Reset to default** removes the override.
  - There's no editor yet; it comes next. Nothing changes until something is stored.
- **Stored changes are checked strictly before saving:**
  - only known settings, with the right shapes
  - filter fields must exist on the model
  - operators come from a fixed list; nothing that runs code or scans text (`$where`, `$function`, `$expr`, `$regex`) is accepted
  - totals must be a plain field
  - custom panels can be removed or reordered but not added
  - links must stay inside the app
  - the merged hierarchy must still hang together
  A stored change that no longer fits after an upgrade is skipped and logged, and the defaults keep working. Changes are recorded in the audit log.
- **Overview pages are found per request** (`/overview/:id`), so areas and overviews added or hidden in the database work without a restart.
- **Access for new pages:** built-in pages keep their code rule (`routeAccess`), which a stored change can't widen. Pages created in the database are opened by the roles stored with them.

### Changed
- **The Docker build pulls its Node base image from Amazon's public mirror of the official images** (`public.ecr.aws/docker/library/node:24-alpine`), not Docker Hub. It's the same image, but anonymous Docker Hub pulls from CI were being refused for too many requests, which failed the build twice.
- **CI's Docker builder image** (`moby/buildkit`) likewise comes from Google's Docker Hub mirror (`mirror.gcr.io`), after Docker Hub timed out on it.

## [6.65.0] - 2026-10-09

### Added
- **Payroll is a generated area** (`/overview/payroll`, admin and accountant). It has two new overviews:
  - **Payroll runs** (`/overview/payrollRun`): runs this tax year, draft runs, locked runs not yet submitted, and year-to-date gross, tax, employee and employer NI, and net pay. The RTI deadline and month-by-month table are unchanged.
  - **HMRC submissions** (`/overview/payrollSubmission`): submissions this tax year, generated but not sent, rejected and accepted.
- **Policies is a generated area** (`/overview/policies`). The new **Policies** overview (`/overview/policyDocument`) shows published and draft policies, policies past or near their review date, and individual employee documents.
- **Admin is a generated area** (`/overview/admin`). The new **Users** overview (`/overview/user`) shows accounts waiting for a role, unverified email, users without two-factor sign-in, accounts idle for 90 days, users by role, and signed-in sessions.
- **Overviews for records with their own pages.** A node whose list is a custom page uses that page's route rule for access (`listRoute`), links rows to its own detail page (`readPath`), and opens the list page from its figures.
- **"This tax year"** in overview filters (`$currentTaxYear`).

### Fixed
- **The Holiday overview listed Scottish and Northern Irish bank holidays.** Upcoming holidays now use England and Wales, like the rest of the app.

### Removed
- The hand-built Payroll, Policies and Admin pages (`adminOverviewService`, `policiesOverviewService`, and their templates). The payroll monthly table moved to `overview/panels/payrollMonthly.ejs`.

## [6.64.0] - 2026-10-09

### Added
- **The Holiday overview is generated** (`/overview/holiday`, under Human Resources). It shows:
  - holiday requests to approve, people on holiday today, approved holiday starting in the next 30 days, and requests decided in the last 30 days, each opening the matching requests
  - lists of the requests behind each
  - current holiday balances, lowest first (entitlement plus carry-over, minus taken), flagged when someone has 3 or fewer left
  - bank and company holidays in the next 60 days, each listed once
- **Group overviews.** A node that groups several models can have its own overview, with lists drawn from its children's figures.
- **"Now or later" dates** in overview filters (`$afterNow`).

### Removed
- The hand-built Holiday page (`holidayOverviewService`, `overview/holiday.ejs`), replaced by the generated overview.
## [6.63.1] - 2026-10-09

### Security
- Removed customer and supplier names, amounts and live record counts from recent changelog entries, code comments and the overview design doc. Business data doesn't belong in the repository.

## [6.63.0] - 2026-10-09

### Changed
- **The home page's Overviews grid shows the top-level areas only, from the same list that defines the hierarchy** (`config/overviews/areas.js`). The grid is Human Resources, Fleet, Finance, Projects, Subcontractors, Payroll, Documents, Policies and Admin.
  - Holiday is no longer on home; it's reached through Human Resources.
  - Policies, which wasn't on home before, now is.
- **Tiles are shown by one rule: whether you can open the page.** The old extra department check is gone. An accountant sees Finance, Subcontractors and Payroll; HMRC sees Subcontractors.
- Payroll, Documents, Policies and Admin are still hand-built pages, listed as areas until they're converted.

### Fixed
- **Finance showed £0.00 owed while invoices were overdue.** KashFlow's due amount isn't filled in by the sync: it reads £0.00 on unpaid invoices and purchases. "Owed" figures and columns now use gross minus paid. Overview totals can now be calculated (`sum` accepts an expression), and list columns can show one field minus another (`minus`).

## [6.62.0] - 2026-10-09

### Added
- **Finance is a generated area** (`/overview/finance`), with new overviews for:
  - **Invoices** (`/overview/invoice`): owed to us, unpaid and overdue (count and value), invoiced and paid in the last 30 days.
  - **Purchases** (`/overview/purchase`): what we owe, unpaid and overdue, due in the next 7 days, purchases in the last 30 days.
  - **Customers** (`/overview/customer`): customers owing us, slow payers (average over 60 days to pay), new customers.
  - **Suppliers** (`/overview/supplier`): suppliers we owe and how much, suppliers with no purchase in a year.
  - **Quotes** (`/overview/quote`): waiting on an answer (count and value), waiting over 30 days, accepted in the last 90 days.
  Each overview links to related figures in other areas, such as the customers behind overdue invoices.
- **Subcontractors now sits under two areas, Finance and Subcontractors.** Its breadcrumb follows the way you came in (Home › Finance › Subcontractors, or Home › Subcontractors). Finance and the Finance overviews are open to admin and accountant users.

### Removed
- The hand-built Finance page (`financeOverviewService`, `overview/finance.ejs`), replaced by the generated area.
- The "Work in progress (value)" figure on the KashFlow projects overview. On the live data it showed a large negative total, and what KashFlow's work-in-progress field means isn't clear enough to show it as a figure.

## [6.61.0] - 2026-10-09

### Added
- **Projects is a generated area** (`/overview/projects`) with three new overviews:
  - **Contracts** (`/overview/contract`): in progress, planned, past their end date, ending or starting in 30 days, and in-progress contracts nobody is assigned to.
  - **Assignments** (`/overview/assignment`): this week, the next four weeks, and assignments not done with nobody on them.
  - **KashFlow projects** (`/overview/project`): projects with income below target or ready to close, and work-in-progress value. The financial health table, Run Financial Check and Mark Complete are here, unchanged.
- **Custom panels can have their own markup** (forms, modals), for features the generic figures and lists can't express. The project financial check is the first.

### Changed
- After Run Financial Check or Mark Complete you return to the KashFlow projects overview (`/overview/project`). The routes are unchanged.

### Fixed
- **Compliance reminder figures counted every admin's copy.** The Vehicles overview showed 8 open reminders for one vehicle, because each of 8 admins gets a copy. The figure now counts the viewer's own reminders ("Your open vehicle compliance reminders"), one per reminder. HR reminders are counted the same way. Figures can now match the viewing user (`$me`).
- **Overview figure tiles wrapped unevenly** (7 on one row, 1 on the next). Tiles now share the row evenly at any width.

### Removed
- The hand-built Projects page (`projectsOverviewService`, `overview/projects.ejs`), replaced by the generated area. Its financial section moved to `overview/panels/projectFinancials.ejs`.

## [6.60.0] - 2026-10-09

### Added
- **Fleet is a generated area** (`/overview/fleet`) with four new overviews:
  - **Vehicles** (`/overview/vehicle`): MOT, insurance or tax expired or due in 30 days, vehicles off the road, who has each vehicle, leases ending, and breakdowns by status, type, fuel and ownership.
  - **Services** (`/overview/vehicleService`): services booked or in progress, next services due, MOT fails, spend over the last 30 days and the last year.
  - **Fuel** (`/overview/vehicleFuelLog`): spend, litres and fill-ups over the last 30 days, and fuel paid personally (to reimburse).
  - **Mileage** (`/overview/vehicleMileageLog`): journeys, miles and claimable miles over the last 30 days.
- **Totals in overviews** (spend, litres, miles). Like counts, each total opens the records it adds up.
- **Open compliance reminders** now appear under "Elsewhere": vehicle reminders on the Vehicles overview, HR reminders on the Employees overview. Each opens the matching tasks.

### Removed
- The hand-built Fleet page (`fleetService`, `overview/fleet.ejs`), replaced by the generated area.

## [6.59.1] - 2026-10-09

### Fixed
- **"Subcontractors" included almost every supplier.** A subcontractor was any supplier with a WHT rate of 0% or more. KashFlow stores 0% for suppliers that aren't in CIS at all, so the list, the new overview and the subcontractor pickers counted nearly every supplier, including ordinary trade suppliers.
  - A subcontractor is now a supplier with CIS details: withholding tax applied in KashFlow, a WHT rate above 0%, a CIS rate set in hcs-app (Edit CIS details), or HMRC references recorded.
  - That one rule (`cisService.cisSupplierQuery`) now drives the Subcontractors list and overview, the subcontractor pickers on the attendance, assignment and other forms, and the assignment list's subcontractor filter.
  - A gross-paid (0%) subcontractor still counts, as long as it has CIS details.
- **Overview wording, from checking the live pages.**
  - Area cards ended with "Open tasks", which read like the "Open tasks" figure above it. They now say "Tasks overview".
  - Figures under "Elsewhere" now name where they come from ("Attendance · Awaiting approval", not just "Awaiting approval").
  - The "no current assignment" panel's link says "Open assignments" instead of "View all 8": it goes to all assignments, not those 8 employees.

## [6.59.0] - 2026-10-09

### Added
- **Overview hierarchy, first area.** Overviews are now generated from definitions in `mongoose/config/overviews/` (see `docs/OVERVIEW-HIERARCHY.md`) and form a chain: home → area → model overview → list. Each level links one level down, and every figure opens its list already filtered to exactly the records it counts (`?view=`), with a "Showing: …" bar and a Show all link.
- **Human Resources** (`/overview/human`) is the first generated area. It shows Employees, Holiday, Attendance and Tasks, each with its key figures. The Holiday section opens the Holiday overview instead of the holiday records list.
- **New overviews for Employees, Attendance and Tasks** (`/overview/employee`, `/overview/attendance`, `/overview/task`). Each has figures, breakdowns, lists of what needs attention, and links to related figures in other areas.
  - Employees: ended and ending fixed-term contracts, right-to-work checks due, recent hires, employees with no current assignment, holiday and attendance waiting for approval, vehicles with an employee.
- **Subcontractors** (`/overview/subcontractors`) is the second generated area. Its new overview (`/overview/subcontractor`) shows:
  - subcontractors by deduction rate, each rate opening its tab of the list
  - those not verified with HMRC, and those deducted at 30%
  - balances outstanding
  - subcontractor purchases in the last 30 days, matched to KashFlow purchases by supplier code
  - IR35 workers paid as subcontractors, and subcontractor portal users
  Counts match the Subcontractors list exactly: both use suppliers with a WHT rate. HMRC and accountant users see the subcontractor figures, but not the employee and user figures their role can't open.
- **Breadcrumbs** on generated overviews and on the lists beneath them (e.g. Home › Human Resources › Holiday › Holiday requests).

### Changed
- The old hand-built HR and Subcontractors pages (`humanOverviewService`, `subcontractorsOverviewService` and their templates) are replaced by generated areas. Their detail moved one level down into the new overviews.
- The Subcontractors overview now counts subcontractors the way the Subcontractors list does: suppliers with a WHT rate. The old page used a broader CIS test (CIS rate, withholding-tax flag or references), so its figures didn't match the list.
- Contract-ending figures now count active employees only; an ended contract for someone who has left isn't something to act on.

### Fixed
- **Home showed overview tiles some users couldn't open.** For example, Holiday was shown to management users although `/overview/holiday` is admin-only. A tile now only appears if the user can open its page, using the same rule as the route.

## [6.58.0] - 2026-10-09

### Added
- **Task reminder emails.** The "Task reminders" email type (`task-due`) was seeded and on by default but nothing sent it. A new `task-due-reminder` job sends each user one email a day listing their open tasks that are overdue or due in the next 24 hours. Users can turn it off in their email preferences.
- **Tasks record when they were completed and by whom** (`completedAt`, `completedBy`). The Tasks list shows "Completed <date>" on finished tasks.

### Fixed
- **Recurring tasks never repeated.** `processRecurringTasks` existed but nothing ran it. Now completing a recurring task creates the next one straight away, one period after the old due date. Periods that have already gone by are skipped, so a weekly task finished three weeks late isn't followed by copies that are overdue on arrival. A new hourly `recurring-tasks` job catches any that failed to spawn. An overdue recurring task now stays a single overdue task: the old logic would have added another copy every period it was left open. Monthly tasks on the 29th–31st land on the last day of shorter months instead of rolling into the next month. Recurring tasks completed before this release are not restarted.
- **Completed compliance reminders came back the next day.** Vehicle and HR compliance tasks were matched by title among open tasks only. Completing one without changing the date made the next daily check create it again, and an item going from EXPIRING to EXPIRED got a second task alongside the first. Each reminder now has a stable key (record, field, expiry date). Once completed it isn't re-created, and when the date passes the same task changes to [EXPIRED] and becomes high priority. The description no longer gives a day count, which went stale while the task sat open. Open reminders from before this release are adopted by title, not duplicated.
- **Each admin had to complete their own copy of a compliance task.** Completing any admin's copy now completes all of them.
- **Compliance tasks stayed open after the date was renewed.** After a scan with no errors, the check closes open reminders that no longer apply: the date was updated, the vehicle was disposed, the employee is no longer active, or the record was deleted. These show as "Closed automatically" in the Tasks list.
- **Tasks assigned from the admin form didn't email the assignee.** Only quick add sent the "task assigned" email, and quick add always assigns to yourself. The form now emails the assignee. Nobody is emailed about a task they assigned to themselves, and system tasks don't send one per admin on top of the daily summary.
- **Non-admins' task titles on the dashboard linked to a page they can't open.** The task detail page is admin-only, so for everyone else the title is now plain text.
- **The Help pages described tasks wrongly.** They gave a 30-day compliance window (it's 90), said quick add is admin-only (anyone can use it), described recurrence incorrectly and didn't mention HR compliance. They now match the behaviour above.

### Removed
- `vehicleComplianceService.start()`/`stop()`, its old `setInterval` loop, which nothing called since the job scheduler took over.

## [6.57.2] - 2026-10-09

### Fixed
- **The shadow report called sends for deleted documents mismatches.** #1174, #1175 and #1177 (split copies, deleted in Paperless and then removed from hcs-app) showed as "hcs-app would send, Paperless didn't" for the new document post, though Paperless posts for every document added. With the document gone there's nothing left to compare, so these now count as "deleted since (not comparable)", shown in the summary but not as mismatches.

## [6.57.1] - 2026-10-08

### Fixed
- **Marking a credit note couldn't tick Credit Note in Paperless.** Credit Note (field 58) is a true/false field in Paperless, and hcs-app sent every custom field value as text, so Paperless refused `"true"` ("Error performing bulk edit") and the credit note email wasn't triggered (#253). Values now go in their field's type: true/false for boolean fields, numbers for integer and number fields, text for the rest. The Paperless mock now refuses text in a boolean field, as Paperless does, so the tests would have caught it.
- **An invoice kept out of the queues still had its queue's badge.** #252, marked not for KashFlow, said "Ready for KashFlow" at the top of its entry screen. The badge now says why it's kept out ("Not for KashFlow", "Keyed into KashFlow by hand" or "Original of several invoices"), and the back link goes to the list of queues instead of one it isn't in.

## [6.57.0] - 2026-10-08

### Added
- **Not for KashFlow.** A real invoice that must never be entered in KashFlow can now be marked as such on the entry screen, with a reason. The case that prompted it is Electricfix #252: a £12.99 purchase paid with the store credit from refund #253, so the pair nets to nothing and neither belongs in KashFlow. A marked invoice leaves Needs Data Entry and Ready for KashFlow, can't be entered or sent, and drops off the overview's to-do panels. It keeps its reason, who marked it and when, shown on the entry screen and the details page. It's tagged `not for kashflow` in Paperless (the tag is created on first use, no setup needed), and tagging a document there marks it here too. An admin can undo it, which puts the invoice back in its queue and removes the tag. Only an invoice waiting for entry or to be sent can be marked: a linked one must be unlinked first, and a credit note stays a credit note.

### Changed
- Tags with no configured id are looked up in Paperless by name when added or removed, and created when added for the first time. `PAPERLESS_TAG_NOT_FOR_KASHFLOW_ID` can pin the new tag's id.

## [6.56.7] - 2026-10-08

### Fixed
- **The reader missed dates printed without spaces.** Beers print "16Dec25" and "Invoice due for payment by 31Jan26"; the date parser needed a space or dash between day, month and year, so neither the invoice date nor the due date was read (#216). Run-together dates now read, as long as the letters are a real month ("16Dec25", "28Sept2026"; not "12ABC34"), and "Invoice due for payment by" is a due date label. Reader version 4, so stored readings are read again. A reference that is really a date, such as "3MAR22", is no longer taken for an invoice number.

## [6.56.6] - 2026-10-08

### Fixed
- **"Check the type" stayed on a document after it was marked as a credit note.** The type check only ran on ingest, on a reading and in the hourly sweep, so a document flagged as a credit note kept saying it "looks like a credit note" for up to an hour (#267). Every state change, and marking a statement reviewed, now checks the type again straight away.
- **The reader took Beers' invoice total as the VAT.** Beers print "VAT 20.00%  8.28" with no "@", and the OCR splits the word ("V AT"), so no VAT label matched and the reader fell back to where earlier Beers invoices had the VAT, landing on the TOTAL line below (#216: £49.68 instead of £8.28). A plain "VAT" label now counts, the amount taken from further along the row past the rate. It ranks last, and the goods + VAT = total check overrules it. Reader version 3, so stored readings are read again.
- **A PDF holding several Beers invoices wasn't flagged.** The multiple-invoices type check counted only "Invoice No" numbers, and Beers print "DOCUMENT No." (#216 holds I1389496 and I1389497). Document numbers now count too, kept apart from invoice numbers so an invoice with both isn't taken for two. Type check version 5, so the sweep checks every open document again.
- **Match Purchase couldn't find a reference spelled with different spacing, or by an all-digit reference.** KashFlow holds Beers' I1389496 as "I 1389496", and a search for digits only looked at purchase numbers. References now match ignoring spaces, and a number searches references as well as purchase numbers.

## [6.56.5] - 2026-10-08

### Fixed
- **The log viewer's "time ago" was wrong for most dates.** Log timestamps are written day first (`08-10-2026 17:59:16`), and the browser read them month first, so an entry from minutes ago on 8 October showed as "59d ago" (10 August). It now reads the day first. Entries from the 13th onwards, which month-first reading couldn't parse, showed no time at all and now show one too.
- **6.56.4's credit-note wording was wrong, and is reverted.** Supplier credit notes are entered in KashFlow: they're checked and keyed in by hand, never sent from hcs-app. The screens, messages and `PAPERLESS-MIGRATION.md` say "keyed into KashFlow by hand" again, and the Phase 2 credit note draft service is back in the backlog. Behaviour is unchanged.

## [6.56.4] - 2026-10-08

### Fixed
- **Credit notes were described as "keyed into KashFlow by hand".** Heron doesn't enter supplier credit notes in KashFlow at all; Bev is emailed each one. That phrase appeared on the entry screen's state badge and its Credit note panel, the message after marking one, the type-change message, and the refusal on the KashFlow draft and send. It now says credit notes aren't entered in KashFlow. Nothing changes in behaviour: a flagged credit note is still kept out of both queues and is never sent. The internal state keeps its name, `manual_kashflow`, to avoid a data migration.
- **PAPERLESS-MIGRATION.md:** PB-12 and the "credit notes resolved" item are corrected, and the Phase 2 credit note draft service is dropped.

## [6.56.3] - 2026-10-08

### Fixed
- **Pages split off an entered PDF arrived marked In KashFlow, with no way out.** Paperless's split copies the original's tags, so a page split from an invoice already sent arrived tagged `added`. hcs-app read that as sent, so #1178 (17V1593269, £250.80, not in KashFlow) went straight to In KashFlow. 6.55.4 had already stopped the copies being linked to the original's purchase, which left nothing to unlink.
  - **Arriving and following tags:** `added` now means sent only when the document is linked to a KashFlow purchase. That applies when it arrives and when its tags are followed later. A copy goes to Needs Data Entry instead, or to Ready for KashFlow if it's also tagged `data entry done`. The H7 backfill still reads tags as they are.
  - **The way out:** a document marked In KashFlow but linked to no purchase now has **Back to Needs Data Entry** on its details page, behind a confirmation box. It uses the Unlink action, which also removes `added` in Paperless.

## [6.56.2] - 2026-10-08

### Fixed
- **The Unlink from KashFlow wording was nearly unreadable in dark mode.** The green "Linked KashFlow Purchase" box stays pale green in dark mode, but the tick-box wording ("This document isn't purchase #…") turned light grey there, at 1.41:1 contrast, and the help line was 2.43:1. WCAG AA asks for 4.5:1. Both now use the box's own dark greens, about 9.6:1 and 6.8:1, in either theme.
- **The KashFlow draft's back link pointed at Ready for KashFlow for an invoice already in KashFlow.** It now links to the queue the invoice is in (Needs Data Entry or Ready for KashFlow), or to All documents when it's in none.

## [6.56.1] - 2026-10-08

### Fixed
- **Check the type counted a quoted invoice number as a second invoice.** Smiths Hire prints "Previous invoice number 17V1593269" on a continuing hire, so #1165, a single invoice, would have been flagged as holding two. A number labelled previous, prior, original, related, earlier, your, credited, replaces, against or for isn't counted any more.
  - **Checked live:** #1165, #1164 and #428 read as one invoice each, and #1169 and #1035 still read as several.
  - **Check version:** now 4.

## [6.56.0] - 2026-10-08

### Added
- **Check the type now flags a PDF holding several invoices.** It reads the invoice numbers in the document's text ("Invoice No:", "Invoice Number", "Invoice #"), and an invoice waiting for entry or sending that shows two or more different ones goes to the Check the type queue: "This PDF holds 5 invoices (17V1596463, 17V1596464, …). Split it in Paperless so each is entered on its own, and tag this one "original/multiple invoice one pdf"."
  - **Not counted:** a number repeated on each page of one invoice counts once, a credit note quoting the invoice it credits isn't counted, and documents already tagged as originals are left alone.
  - **Why:** Smiths Hire sends several invoices in one PDF, and only the first got entered. Eight invoices (£923.31) from #943, #970, #1019 and #1035 never reached KashFlow.
  - **Live test:** across 427 live purchase and subcontractor invoices (#1–#420 and #950–#1172) it flagged only Smiths Hire multi-invoice PDFs.
  - **Check version:** now 3, so every document in progress is checked again on the next run.

## [6.55.5] - 2026-10-08

### Fixed
- **The Documents overview disagreed with hcs-app.** Its panels were defined by Paperless tags and send history alone.
  - **Never Sent** listed #1139 (linked with Match Purchase) and the Smiths Hire split-outs, which are linked to purchases. It also listed #1158, which is flagged as a credit note.
  - **Unlinked** listed #1158 as well.
  - **The fix:** a document linked to a purchase isn't "never sent". The KashFlow-eligible filter also leaves out what hcs-app knows is never sent from here: flagged credit notes (`creditNote` / `manual_kashflow`) and excluded invoices (`excludedReason`).

### Security
- **Fix All could erase the only record of a KashFlow purchase.** For a document whose Paperless field has a KashFlow id that hcs-app doesn't hold, Fix All (`/paperless/repair-drift`) cleared the field whenever the purchase wasn't in hcs-app's synced copy of KashFlow. Not being in the copy doesn't prove the purchase is gone, since hcs-sync may simply not have it.
  - **Cleared now:** only when the copy records the purchase as deleted.
  - **Otherwise:** it's left alone, and the log says to check KashFlow.
  - **Copied links:** a purchase another document already holds isn't linked either (a Paperless split copy).
  - **Example:** nine invoices sent in January–February 2026 (#214–#295, purchases 13526–13666) were in this position.

## [6.55.4] - 2026-10-08

### Fixed
- **An invoice linked with Match Purchase stayed in Ready for KashFlow, and could be sent again as a second purchase.** #1139 (Mainsway, invoice 45219) was linked to purchase 14972 but stayed in Ready for KashFlow.
  - **Cause:** the double-send guard (`isAlreadyLinked` and `claimSend`) only counted a document as in KashFlow when its last send status was exactly 201, which only a send from hcs-app sets. Match Purchase writes 200, or no status at all. So the draft page didn't lock and the send would have created a duplicate. The repair job only looked at 201 too.
  - **Linked now means:** a purchase id, with the last send either successful (any 2xx) or no send at all. A failed send (4xx/5xx) can still be retried.
  - **Match Purchase**, and moving a link to a replacement document, now mark the invoice as in KashFlow straight away.
  - **`paperless-repair-unmarked-sends`** now runs hourly instead of every 6 hours and catches any linked invoice still in a queue, including #1139 and any others like it. No notifications are sent.
- **Invoices split out of a multi-invoice PDF were marked In KashFlow without being in it, and couldn't be unlinked.** Paperless's split tool copies the original's custom fields onto every invoice it splits out, including KashFlow Purchase Id and Number. hcs-app linked each copy to the original's purchase and treated it as sent. Ten Smiths Hire invoices (#1163–#1172) shared two purchases (14819, 14770), each of which is only one invoice, so they never reached Needs Data Entry.
  - **Ingest:** a link read from custom fields is no longer taken when another document already holds that purchase (`purchaseHeldElsewhere`). One purchase belongs to one document.
  - **Unlink from KashFlow:** a new button on the details page, with a confirmation box. Clearing the fields in Paperless didn't stick, because hcs-app writes them back while it holds the link. The action existed but nothing on any page called it.
  - **Where an unlinked invoice goes:** back to Needs Data Entry when nothing was ever entered (new `unlink_unentered` transition), otherwise to Ready for KashFlow as before.
  - **Entry screen:** for an invoice in KashFlow it now points to the Details page to unlink.

## [6.55.3] - 2026-10-08

### Fixed
- **"Open in Paperless" opened a page inside hcs-app.** The Paperless web address was set as `docs.heroncs.co.uk` with no `https://`. That made the links relative, so from #1158 the entry screen went to `/paperless/ocr/1158/docs.heroncs.co.uk/documents/1158/details`.
  - **Pages affected:** the entry screen, the queues, the shadow report and the KashFlow draft.
  - **Also affected:** the `{{doc_url}}` link in notification emails and Discord posts, which would have carried it once notifications go live.
  - **The fix:** `paperlessUiBase()` now always returns an absolute address, adding `https://` when it's missing, and the draft page uses it instead of its own copy.
- **The Paperless "Test connection" button failed with "Unexpected token '<', "<!doctype "... is not valid JSON"** while Paperless itself worked.
  - **Cause:** the test built its own address, `<base URL>/documents/`, without adding `/api` or the scheme as the app's client does. It got Paperless's web page instead of the API.
  - **The fix:** it now goes through the same client as the rest of the app (`listDocuments`), so a pass means the app can reach Paperless. It names the address it tested, and says plainly when the token is refused or when a web page comes back instead of the API.
  - **Code:** the client's address builder is exported as `buildPaperlessBaseURL()`.

## [6.55.2] - 2026-10-08

### Security
- **Real identifiers removed from tests.** The repository is public, and some test data had been copied from live documents: Heron's trade account numbers with three suppliers, a staff login name and a supplier's phone number. They are replaced with made-up values of the same shape. No behaviour changes. Supplier VAT numbers, and Heron's VAT and company numbers, are left as they are: they are printed on public documents and in the app's footer.

## [6.55.1] - 2026-10-08

### Fixed
- **Check the type flagged Travis Perkins invoices as remittance advices.** Their invoices say "Please email your remittance to:" (#1156). The remittance check now needs "remittance advice" near the top and no "invoice". The check version is now 2, so every document is checked again on the next run.

## [6.55.0] - 2026-10-08

### Added
- **Change a document's type from hcs-app.** The entry and details pages now have a type picker. It sets the type in Paperless, refreshes hcs-app's copy, and moves the document to the right queue, so docs.heroncs.co.uk isn't needed to fix a mistyped document.
  - **Statement typed as an invoice:** it leaves Needs Data Entry for Statements to Review.
  - **Upload with no type:** typed as an invoice, it joins Needs Data Entry and is read.
  - **Purchase ↔ Subcontractor Invoice:** the state and what was entered are kept.
  - **Invoice already in KashFlow:** its type can't change until it's unlinked.
  - **History:** every change is recorded in the document's history with who made it.
- **The "Check the type" queue.** It lists documents still being worked on that have no type, or whose text doesn't look like their type:
  - an invoice that reads like a statement, a remittance or a credit note;
  - an invoice the reader found no number or total on;
  - a statement that reads like an invoice.

  The check uses the Paperless OCR text and the invoice reader, runs on every ingest and reading, and runs hourly as job `paperless-type-check`. Each document shows why it was flagged. Fix the type, or press **The type is right** to dismiss that concern; a different concern shows again. Untyped documents more than 90 days old aren't listed. The check only suggests: it never changes a type itself.
- **Paperless client:** `listDocumentTypes()` and `updateDocumentType()`, in the real client and the mock.

## [6.54.4] - 2026-10-06

### Fixed
- **The document details page (`/paperless/ocr/:id`) had no way back to its queue,** only "← Back to list". It now links to the queue the document is waiting in: Needs Data Entry, Ready for KashFlow or Statements to Review. It also links to All documents, which is the only back link when the document is in no queue (sent, excluded or deleted).
- **The details page showed dates in the server's format.** Created, Modified, Last sent and the ingest times are now UK dates in London time.

## [6.54.3] - 2026-10-06

### Changed
- **Noted that the line reader doesn't handle discounts yet.** A `TODO(discounts)` in `invoice-line-finder.js` describes what happens today and how to build it. Today a discounted line keeps its printed price and the entry screen warns. Totals stay right, and the send refuses lines that don't add up. It is to be built against the first real discounted invoice. No change in behaviour.

## [6.54.2] - 2026-10-06

### Fixed
- **"Replace with the lines on the document" was hidden whenever the line totals matched,** even if the quantities, prices or VAT % didn't. On #1120 the bricks line was saved at 794.51 (the per-thousand price) with the right total, 0.79. So the button never offered the corrected price of 0.7945, and the warning "1 × 794.51 is 794.51, not 0.79" couldn't be cleared from the page. It is now hidden only when every figure on every line matches what the document says.

## [6.54.1] - 2026-10-06

### Fixed
- **Two fixes meant for 6.54.0 missed it.** They were pushed after #126 had already been merged:
  - **Lines priced per thousand or per hundred were read at the printed price.** Jewson prices bricks per thousand: "1.00 EA, 794.51 TH, 0.79". The reader took 794.51 as the price of one brick, so the entry screen warned "1 × 794.51 is 794.51, not 0.79".
    - **The fix:** the reader now divides the price by 1,000 or 100 when the unit column says so (`TH`, `M`, `per 1000`; `C`, `H`, `per 100`). With no unit column, it does so only when quantity × price ÷ 100 or 1,000 is the line total and quantity × price isn't. The price is kept to 4 places (0.7945).
    - **Totals check:** it now allows for that rounding on large quantities, a few pence on 5,000 bricks.
    - **Stored readings:** they are marked out of date (reader version 2), so the background job reads them again.
  - **A line's VAT % accepted a VAT amount.** VAT % allowed any whole number from 0 to 100. So £3.00 of VAT typed into it saved as 3%, while "20%" and 4.49 were refused with a bare "isn't valid".
    - **On save:** VAT % must now be 0, 5 or 20, with or without "%". Anything else is refused with "Line N VAT % is "4.49". VAT % is a percentage (0, 5, 20), not an amount."
    - **While typing:** the entry screen's live checks say the same, and a bad rate isn't counted in the VAT total check.
    - **Click-to-fill:** clicking a VAT amount on the PDF no longer fills VAT %.
    - **Earlier entries:** ones saved with an odd rate are warned about.

- **The KashFlow draft let a purchase be sent when its lines didn't add up to the invoice.** On #1120 the lines came to £1,038.32 against an £85.86 invoice. "Before sending" was all green and Send was enabled. KashFlow totals a purchase from its lines, so it would have been created for the wrong amount.
  - **The send:** it now refuses when the lines, including any added on the draft page, don't add up to the Net and VAT. VAT allows a penny of rounding a line. The message says what the lines come to.
  - **The checklist:** "Before sending" has a new item, **Lines add up to Net and VAT**, which links to Edit entry when they don't.
- **The draft page showed dates the American way** (9/24/2026). They're now 24/09/2026.
- **The draft page said the lines came from "Custom fields"** when they came from the entry screen. It now says "Entry".

## [6.54.0] - 2026-10-06

### Added
- **The KashFlow draft page links back.** It now has links to its queue (Ready for KashFlow, or Needs Data Entry if entry isn't complete) and to **Edit entry**, as well as to Details. Before, the only link was back to the document details.
- **Job `paperless-exclusion-tags` (hourly).** It finds invoices waiting for entry or sending whose exclusion doesn't match their Paperless tags and corrects them. Idempotent; sends no notifications.

### Fixed
- **Invoices tagged in Paperless as not for entry were still entered and sent.** The tags are `original/multiple invoice one pdf` (a PDF holding several invoices, each entered from its own document) and `manually added to kashflow`.
  - **When the tags count:** they only counted when the document first arrived. A tag added afterwards left the invoice in Needs Data Entry, and nothing stopped it being completed or sent.
  - **Tags added later:** they are now followed whenever hcs-app re-reads the document from Paperless, and by the new job.
  - **Removing a tag:** the invoice goes back to its queue, unless the exclusion was set by a person.
  - **Always followed:** this works whatever `PAPERLESS_FOLLOW_TAGS` is set to, since Paperless is still where these are marked.
  - **What an excluded invoice does now:** it is left out of Ready for KashFlow as well as Needs Data Entry. Its entry screen is read-only and says why. Saving and completing are refused, and the KashFlow draft and send refuse it. The background PDF reading skips it.
- **The KashFlow draft and send didn't refuse a flagged credit note.** A credit note is keyed into KashFlow by hand (PB-12), so they now refuse it.

## [6.53.2] - 2026-10-06

### Fixed
- **Saving an invoice on the entry screen gave "500 - TypeError: The "path" argument must be of type string. Received an instance of Object".** 6.52.0 passed the supplier's learned layout to the entry template as `layout`. The page layout library (`express-ejs-layouts`) treats that name as the layout file to render. While a supplier had nothing learned the value was empty and the page rendered normally. The first save teaches it a layout, so the page shown after saving, and every later entry page for that supplier, failed. It is now passed as `readerLayout`. Nothing that was saved or learned was lost, and those invoices open again with the learned layout in use. A test stops the entry controller passing `layout` again.

## [6.53.1] - 2026-10-06

### Fixed
- **Sending to KashFlow said "Direct send failed: OcrDocument is not defined" even though the purchase was created.** From 6.47.0 until this release, a successful send created the purchase in KashFlow, linked it to the document and updated Paperless, then failed when recording the send. So the result page said it had failed, and the document stayed in Ready for KashFlow instead of moving to In KashFlow. The webhook send had the same fault. The record step now uses the right model.
  - Nothing was sent twice. The purchase link was saved before the failure, and a linked document can't be sent again.
  - A new `paperless-repair-unmarked-sends` job, which runs at start-up and every 6 hours, moves any invoice that is linked to a KashFlow purchase but still waiting for entry or ready for KashFlow to In KashFlow. It doesn't send notifications.
  - A test checks the send handler never uses `OcrDocument` outside the block that declares it. Run against 6.53.0, it reports all three faulty lines.

### Security
- **`sharp` 0.35.4 → 0.35.5** (CVE-2026-96889, high, in its bundled librsvg; GHSA-wq5f-xc86-pv6w). The advisory came out after the last `master` build and failed CI's production audit. Only sharp and its prebuilt platform binaries changed.

## [6.53.0] - 2026-10-06

### Added
- **A reading page for each supplier** at `/paperless/reading/supplier/:id`. It's linked from each supplier on the accuracy report, and from "How it's read" beside the supplier on the entry screen. It shows one of the supplier's invoices with a box wherever hcs-app has learned each field sits, and hovering a field's card lights its box up. For each field you can:
  - **Point it out**: press it, then click the value on the invoice. That spot is saved for the supplier and ranked above anything learned from saves, so the next invoice is read from there.
  - **Forget**: clears what was learned for that field. **Start again for this supplier** forgets every learned place and every label word.
  - **Add label words**: phrases the supplier uses that the reader doesn't know, such as "Charged to Account" for the invoice total or "Our Reference" for the invoice number. For that supplier, both on the entry screen and on the server, the reader looks for these before its built-in labels, and the hint says when one of your words found the value.
- The supplier page also lists the supplier's recent invoices, saying for each whether what was read was kept or corrected when saved. Choosing one shows it.

### Changed
- The code that fits boxes to the text and works out what was clicked on the PDF (`public/js/pdf-marks.js`) is now shared by the entry screen and the supplier page.

## [6.52.0] - 2026-10-06

### Added
- **Invoices are read on the server as well, once each.** A new invoice is read as soon as it arrives. A new `paperless-read-documents` job works through the rest, 20 every 15 minutes, newest first, and also redoes readings made by an older version of the reader. Opening an unread invoice reads it too. The reader is the same code the entry screen runs, so both agree. The PDF's positioned text is kept (`DocumentText`), so reading again doesn't fetch the PDF from Paperless each time.
- **The queues show what was read.** Needs Data Entry and Ready for KashFlow have a *Read from PDF* column: the invoice number, the total, and how many lines there are, ticked when they add up to total goods. A PDF with no text is marked *No text*. **Best read first** puts the invoices with the most found at the top.
- **The reader learns each supplier's layout.** Whenever an invoice is saved, hcs-app notes where on the page each saved value was (`SupplierLayout`, one per correspondent). The next invoice from that supplier prefers a value in the same place. That fixes layouts with no recognisable label, and invoices with two "Total" lines.
- **Supplier VAT number check.** The entry screen compares the VAT number printed on the invoice with the KashFlow supplier matching its correspondent. When they differ, it says whose number it is ("It's Stark's"), so an invoice filed against the wrong supplier is caught. Your own VAT number is left out of the comparison: set `COMPANY_VAT_NUMBER`.
- **Duplicate invoice warning.** When the invoice number is already in KashFlow for that supplier (a purchase with that supplier reference, however it's spaced or punctuated), a red warning names the purchase. An amber one links to any other Paperless document with the same number. It checks again as you type the number.
- **Reading accuracy report** at `/paperless/reading`, linked from the queues. For each supplier and field, it shows how often what was read was saved unchanged, and it lists the invoices where something was corrected or typed in. **Fixture** on each of those downloads the invoice's text and saved values as a test case for `tests/fixtures/invoices/`. Every change to the reader is then checked against those cases (`tests/invoiceFixtures.test.js`).
- **PDFs with no text layer.** The entry screen says when a PDF has no text and offers **Ask Paperless to OCR it again**, which sends Paperless's reprocess request. **Read again** reads the PDF afresh at any time.

## [6.51.0] - 2026-10-06

### Added
- **The entry screen reads the line items too.** **Fill N lines from the document** fills description, quantity, price, net total and VAT % for every line, and adds line rows as needed. When lines are already filled in, the button offers to replace them. Each line gets a dashed box on the PDF, and focusing a line's inputs lights it up. The reader names the table's columns from its headings, including headings split over two or three rows or set one word per item. It handles:
  - descriptions printed above their figures (Stark) or running onto extra rows (Travis Perkins);
  - VAT given as a rate, a code (`S`) or an amount;
  - several tables on one invoice (labour, then parts).
  
  Lines with no VAT column take the invoice's rate when VAT ÷ goods is a standard rate. On the 37 queued documents, the lines add up to total goods on 36. The 37th is a supplier statement.
- **A due date worked out from the payment terms.** When an invoice prints no due date but does print terms ("STRICTLY 30 DAYS", "net 14", "30 days end of month", "end of month following"), the due date hint gives the date those terms produce from the invoice date. It says which terms it used and follows the invoice date as you change it. Returns and queries wording ("within 28 days to arrange collection") is ignored.
- **Click the PDF to fill a field.** With any invoice or line field focused, clicking a value on the document fills it in, reading what that field needs (an amount, a date, a quantity…). The field then gets the focus back, so you can Tab on and click again. A bar over the top of the document shows which field is waiting (it floats, so the page never moves under the pointer), and Esc stops it. Dragging to select text still selects text.
- **Live checks while you type.** Under the lines, a panel says when the lines don't add up to total goods, when VAT at the line rates isn't the total VAT (allowing a penny a line for rounding), or when goods + VAT isn't the invoice total. The warnings shown after saving now include the line-VAT check as well.
- **Where Paperless and the document disagree.** When the form was filled from the Paperless custom fields, a list at the top shows each field where the document says something different, with a **Use** button for each and one for all of them.

## [6.50.2] - 2026-10-06

### Fixed
- **Boxes on the document sit exactly on the text they mark.** A value that shares a line of text with its label, such as "Invoice No. A26825510698", was boxed by assuming every character is the same width. In a proportional font the box drifted right and cut off the start of the value (the "A"). The box is now measured from the PDF text layer, which draws each line of text over the printed one, so it fits the real characters. Without a text layer it falls back to the old estimate.

## [6.50.1] - 2026-10-06

### Fixed
- **Only invoices can be drafted or sent to KashFlow as a purchase.** The screens only ever offered the KashFlow draft for purchase and subcontractor invoices, but `GET /paperless/ocr/:id/draft` and `POST /paperless/ocr/:id/send` didn't check the document type, so a supplier statement could be drafted and sent by going to its URL. Both now refuse anything that isn't a purchase or subcontractor invoice and say why ("Supplier statements are reviewed, not sent to KashFlow as a purchase."). The send refuses before it claims the document, so nothing is left locked.

## [6.50.0] - 2026-10-06

### Added
- **The document entry screen now reads the invoice for you and shows where it looked.** Once the PDF loads, hcs-app picks out the invoice number, invoice date, due date, total goods, total VAT and invoice total from the PDF's text layer, and draws a box on the document around the text each came from. Under each field it says what the document says, with a **Use** button. A "Fill N empty fields from the document" button does them all at once. When a field already has a value, the hint turns green if the document agrees, or amber with the document's figure if it doesn't. Focusing a field or hovering its hint lights up its box and scrolls the document to it. A **Highlights** button in the document toolbar hides the boxes, and the browser remembers that choice. Nothing is saved until you press Save.
- The reader finds labels like "Document No.", "Invoice Number", "INV TOTAL £", "Tax Amount" and "Total (including Tax)" and takes the value beside them or just below them. It also handles labels that wrap over two lines (Cemex's "Sales Invoice / No:"), totals set out under Gross / Net / VAT column headings (Screwfix), and invoice numbers the PDF splits into pieces, including a hyphen drawn from a font's private-use slot (Xero's "INV-22121"). When several figures could be the totals, it prefers the set where goods + VAT = total. On the 37 invoices in the queues when this was built, every invoice got an invoice number and date, and 36 of 37 got totals that add up. The odd one out is a supplier statement, not an invoice.
- `public/js/invoice-field-finder.js` holds the reading logic, has no DOM, and is unit-tested against real supplier layouts. `public/js/document-suggestions.js` is the screen part. The PDF viewer now fires `hcs:pdf-loaded` and `hcs:pdf-page` events for scripts like this to hook into, so its rendering and text selection are unchanged.

## [6.49.9] - 2026-10-06

### Fixed
- **Text on the PDF in the document entry screen can now be selected and copied.** The Docker CSS build never copied `public/js` into the builder stage, so Tailwind purged classes used only from scripts, including `.hcs-pdf-page` from the PDF viewer. Without its `position: relative`, the invisible PDF.js text layer was placed against the wrong container and sat away from the rendered invoice, so dragging over the visible text selected nothing. The builder now copies `public/js`, and a test fails if any Tailwind `content` path is missing from it.
- **Selecting across blank parts of a page no longer jumps or collapses.** The viewer now builds its text layer with PDF.js's `TextLayerBuilder` (vendored as `pdf_viewer.mjs`) instead of the bare `TextLayer`, which adds the end-of-content element and selection listeners the PDF.js viewer relies on.

## [6.49.8] - 2026-10-06

### Changed
- **The deploy connects to server2 over Tailscale SSH instead of with an SSH key.** server2 keeps Tailscale SSH switched on, and that answers port 22 for tailnet connections and ignores keys, so the key-based login was dropped mid-handshake ("ssh: handshake failed: EOF"). The deploy now runs plain `ssh` to server2's tailnet address and Tailscale authorises it (`tag:dev-ci` → `tag:server`). `docs/DEPLOYMENT.md` has the policy rules and how to tag server2 without losing your own access. The `DEPLOY_SSH_KEY` secret and the deploy key on server2 are no longer used.

## [6.49.7] - 2026-10-06

### Fixed
- **The deploy job blamed the wrong step when Tailscale failed.** `tailscale/github-action` reports success even when every `tailscale up` attempt fails. The real cause, Tailscale rejecting the OAuth client (`404 not found`), then surfaced one step later as "server2-host is not on the tailnet". A new step checks the runner is actually connected and fails clearly if not. `docs/DEPLOYMENT.md` now covers creating the OAuth client and the `tag:dev-ci` tag owner.

### Security
- **`postcss-selector-parser` forced to 7.1.6** (Dependabot alert #40, CPU exhaustion from crafted selectors). This uses an npm override, because Tailwind 3 and `@tailwindcss/typography` still ask for the 6.x line, which has no fixed release. It's a build-time dependency only, and the built CSS is byte-for-byte unchanged.

## [6.49.6] - 2026-10-06

### Fixed
- **The deploy job could not find server2.** The runner joins the tailnet, but its DNS can't resolve the MagicDNS short name `server2-host` ("lookup server2-host … server misbehaving"). The job now asks Tailscale for server2's address (`tailscale ip -4`) and connects to that, failing with the tailnet status if server2 isn't visible.

### Security
- **`proxy-addr` 2.0.7 → 2.0.8** (CVE-2026-90711, merged from Dependabot #112). An address given in IPv4-mapped-IPv6 form (`::ffff:…`) could be wrongly trusted. Express uses this when `trust proxy` is set (loopback,172.16.0.0/12) to decide the client IP that rate limiting, login lockout and logging rely on.
- **`source-map-js` 1.2.1 → 1.2.2** (CVE-2026-93749, denial of service from malicious source maps). This is only used in the CSS build.

## [6.49.5] - 2026-10-06

### Fixed
- **The deploy job could not join Tailscale.** The workflow passed the OAuth secret as `oauth-client-secret`, but `tailscale/github-action` expects `oauth-secret`, so the action saw no credentials ("OAuth identity empty"). The optional Tailscale step in CI had the same typo and had never worked. Both are fixed. The Tailscale notes in `docs/DEPLOYMENT.md` now explain that the default allow-all policy needs nothing, and how to handle a stricter policy or Tailscale SSH.

## [6.49.4] - 2026-10-06

### Added
- **Automatic deploys to server2.** After a master build passes its tests and pushes the image, a new `deploy` job in CI joins the tailnet, SSHes to `server2-host`, pulls and recreates the hcs-app container, then waits until the live footer shows the new commit. It fails if the new commit isn't live within 5 minutes, or if the compose service isn't using the GHCR image. Deploys run in a GitHub `production` environment, so each one can be made to wait for approval. One-time setup is in `docs/DEPLOYMENT.md`.

## [6.49.3] - 2026-10-05

### Added
- **Document Queues and Shadow Report tiles on the Documents dashboard** (top menu → Documents). Before, the queues were only reachable from the Documents overview, and the shadow report only from the queues. The queues tile shows how many invoices are waiting for data entry and is highlighted when there are any.
- **Shadow report button on the Documents overview**, beside Queues.

### Changed
- **The queues page's "← Documents" link now goes to the Documents dashboard,** where its tile is, rather than the overview.

## [6.49.2] - 2026-10-03

### Changed
- **The entry screen and shadow report name recipients by role, not by person.** For example, "Resend to John" is now "Resend invoice email", and "which emails Bev" is now "which sends the credit note email". This matches the role-based recipient settings. The email and Discord text that copies Paperless word for word is unchanged.

### Fixed
- **Security events could be kept forever instead of expiring after 400 days.** `createdAt` was declared as a plain index as well as the TTL index. Both are named `createdAt_1`, so whichever MongoDB created first won. This also removes the "Duplicate schema index on createdAt" warning at startup. A database whose existing index has no expiry needs a one-off fix; see the PR.

## [6.49.1] - 2026-10-03

### Fixed
- **The shadow report flagged 27 new-document posts as missing.** They were for documents that arrived on 29–30 September, before hcs-app started recording. Comparisons now start from hcs-app's first shadow notification record, and the page says when that was. With nothing recorded yet, it says so instead of listing every document.

## [6.49.0] - 2026-10-03

### Added
- **Paperless migration H8: shadow report** at `/paperless/shadow-report`, linked from the queues. It compares what hcs-app recorded it would send with what Paperless actually sent, using Paperless's `notified/*` tags as the evidence for the email to John, the added-to-KashFlow post, the statement and credit note emails, and new-document posts.
  - **For each notification**, it lists what matched, what Paperless sent that hcs-app missed, what hcs-app would send that Paperless didn't, and what's too recent to judge.
  - **Each mismatch** links to the document and shows hcs-app's post, so it can be compared by eye with Discord.
  - **What's left out:** backfill history isn't counted. Re-sends to John are counted but can't be compared, because Paperless leaves no trace of them.
- **`paperless-shadow-report` job:** saves each day's report, so the shadow-run week can be read back as it was. The page lists the last 14 days and has the cutover checklist.

## [6.48.2] - 2026-10-03

### Changed
- **Document notification recipients are now chosen from a list.** The purchase invoice, supplier statement and credit note fields offer every user with an email, plus **Other…**, which shows a box for any other address.
- **Only valid addresses are saved.** The browser checks a typed address, and saving refuses anything that isn't one valid address, including an empty "Other" box or several addresses in one field.
- **Settings now support an `email` type** that works this way.

## [6.48.1] - 2026-10-03

### Changed
- **Document notification Mode is a dropdown:** Shadow (record only) or Live (send). Before, it was free text, so a typo like "Live " or "lve" was quietly treated as shadow.
- **Settings now support a `select` type** with a fixed list of options. Saving a value that isn't on the list is refused, with a message saying so.

## [6.48.0] - 2026-10-03

### Added
- **Paperless migration H7: `scripts/paperless-backfill.js`.** It gives every document hcs-app already holds the state its Paperless tags say it's in, and records the notifications Paperless has already sent, so nothing historical fires once hcs-app takes over sending:
  - `added` → sent, plus a `kashflow` record
  - tag 21 → statement reviewed, plus a `statement` record
  - tag 22 or field 58 → credit note, plus a `credit_note` record
  - tag 19 → a `john` record
  - tags 4 and 11 → kept out of the queues

  Every invoice and supplier statement is stamped `classifiedAt`, so they join the queues.
- **Dry run by default:** nothing is written without `--apply`. `--grab` refreshes everything from Paperless first.
- **Safe to repeat:** a second run changes nothing. Documents that already have a state are left alone, apart from stamping a missing `classifiedAt`. Notification records are added as `recorded` from the `backfill`, and never duplicate one already there.
- **Read-only towards Paperless:** it never writes to Paperless and never emails or posts anything.

## [6.47.1] - 2026-10-03

### Changed
- **Document notification recipients are named by what they receive, not who.** `NOTIFY_JOHN_EMAIL` and `NOTIFY_ADMIN_EMAIL` are replaced by three settings, so statements and credit notes can go to different people:
  - `NOTIFY_INVOICE_EMAIL` for purchase invoices and re-sends
  - `NOTIFY_STATEMENT_EMAIL` for supplier statements
  - `NOTIFY_CREDIT_NOTE_EMAIL` for credit notes

  Neither old setting had been set, so there's nothing to move across.

## [6.47.0] - 2026-10-03

### Added
- **Paperless migration H6: document notifications.** hcs-app now has its own versions of the six Paperless notification workflows (WF2, 3, 4, 5, 8, 9), using their exact email and Discord text. Each email has the PDF attached, and they're sent as "Heron CS | Documents".
  - **Exactly once:** a one-shot notification is claimed in NotificationLog before it's sent, so it can't fire twice. A re-send to John is logged on every click.
  - **Shadow mode by default:** `NOTIFY_MODE=shadow` records what would be sent and sends nothing, while Paperless keeps sending. Switch to `live` at cutover.
  - **Retries:** in live mode, failed sends are retried by the new `paperless-notification-retry` job. It resends only the email or post that failed, with backoff, up to 5 attempts.
- **Triggers:**

  | Notification | Sent when |
  |---|---|
  | New document post | A document arrives |
  | Email to John | Complete entry |
  | Re-send to John | The new Resend to John button |
  | Added-to-KashFlow post | A successful KashFlow send |
  | Credit note email to Bev | Marked as a credit note |
  | Statement email to Bev | The new Mark reviewed button on supplier statements |

- **Following Paperless until cutover:** when a document's tags show progress made in Paperless, hcs-app moves it forward and records the notification it would have sent. That covers `data entry done`, `added`, a credit note, and a statement already emailed. It never moves a document backwards, and `PAPERLESS_FOLLOW_TAGS=false` turns it off.
- **The entry screen lists each document's notifications.**
- **Email attachments:** `emailService.sendMail` now takes attachments and a sender display name, over both SMTP and Microsoft Graph. Graph is limited to 3 MB per attachment.
- **New settings:** a Document notifications settings page with `NOTIFY_MODE`, `NOTIFY_JOHN_EMAIL`, `NOTIFY_ADMIN_EMAIL` and `DISCORD_WEBHOOK_URL`, plus `PAPERLESS_FOLLOW_TAGS` on the Paperless page.

### Changed
- **A successful KashFlow send now moves the invoice to `sent`.** If it was sent straight from the draft screen, it goes through `entered` first.
- **Unlinking from KashFlow moves the invoice back to `entered` and removes the `added` tag in Paperless.** `notified/kashflow` is kept, so a later re-send isn't announced twice.

## [6.46.0] - 2026-10-03

### Added
- **Paperless migration H5: document entry screen** at `/paperless/ocr/:id/entry`, reached from the queues and the document page.
  - **Viewer:** the PDF is shown beside a form chosen by document type. It's rendered with PDF.js and has a text layer, so text can be selected and copied straight out of the invoice. The OCR text is in a collapsible panel.
  - **Invoice form:** the header fields plus any number of lines. A missing line total is worked out from quantity × price, and totals that don't add up are flagged.
  - **Other forms:** bank statements get the five statement fields. Supplier statements and remittances have no form.
  - **Pre-filling:** the form starts from what's already in the Paperless custom fields, so nothing is typed twice.
- **Where entered values go:** they're saved in hcs-app only and aren't written back to Paperless. The KashFlow draft now reads them first and falls back to the Paperless fields for anything left blank.
- **Complete entry:** requires the invoice number, date, total and one line. It moves the invoice to Ready for KashFlow and adds `data entry done` in Paperless, so Paperless still emails John until cutover.
- **Mark as credit note:** takes the invoice out of both invoice queues and sets Credit Note in Paperless, which emails Bev. Undoing it is admin-only.
- **Reopen entry (admin):** moves the invoice back to Needs Data Entry and removes the Paperless tag.
- In each of these actions, the change in hcs-app counts even if Paperless can't be updated. The screen then says what to do in Paperless by hand.
- **The PDF is streamed through hcs-app** (`/paperless/ocr/:id/file`), so the browser never needs Paperless access and no file is stored twice. PDF.js is served from our own vendor assets, not a CDN.

## [6.45.1] - 2026-10-03

### Fixed
- **Statements to Review listed all 41 historical supplier statements.** `statementReviewed` defaults to false, so a statement nobody had classified yet looked unreviewed, even though Paperless shows every one was emailed to Bev (tag 21).
  - Classification now stamps a new `classifiedAt` field on invoices and on every supplier statement, reviewed or not.
  - The statements queue only holds statements that have been classified.
  - The page's note now counts unclassified statements as well as invoices.
  - Older statements join the queue only once the H7 backfill classifies them.

## [6.45.0] - 2026-10-03

### Added
- **Paperless migration H4: document queues** at `/paperless/queues`. There are three tabs, oldest first, each with a count and the number of days each document has waited:
  - **Needs Data Entry:** purchase and subcontractor invoices awaiting entry, leaving out "original/multiple" and "manually added".
  - **Ready for KashFlow:** entered invoices, each with a link to its KashFlow draft.
  - **Statements to Review:** unreviewed supplier statements.

  They mirror the Paperless saved views 12, 4 and 13, but are driven by each document's state in hcs-app, so opening and saving a document doesn't move it. Credit notes are in neither invoice queue, and documents deleted in Paperless are in no queue.

  Invoices with no state yet are counted in a note rather than silently missing; the H7 backfill gives them a state. The pages are read-only, and the Documents overview links to them.

## [6.44.0] - 2026-10-02

### Added
- **Configuration → Pensions page** (`/admin/config/pensions`) for the People's Pension API key, which used to sit on the Paperless page with nothing to do with it. Its help text now says the API upload isn't built yet, so payroll uses the CSV download either way. A value that's already saved carries over unchanged.
- **More Paperless settings on the Paperless page.** These were read by the code but couldn't be set from the UI:
  - Web UI URL (`PAPERLESS_UI_URL`), used for "open in Paperless" links.
  - The SSH tunnel settings. The "Use SSH tunnel" toggle was there before without any of them.
  - The list-page grab debounce.

### Changed
- **The Paperless page is grouped:** connection, then SSH, then ingest (webhook secret first), then diagnostics. The help text now gives the defaults for page size, concurrency and the Accept header.
- **Settings help text shows `code` properly.** Backticks in help text were displayed literally; they're now styled the same as the other code on the page. The text is still escaped first.

## [6.43.0] - 2026-10-02

### Added
- **Paperless migration H3: ingest trigger.** `POST /api/paperless/webhook` takes Paperless's "Document added" webhook and ingests the document straight away. It authenticates with `PAPERLESS_WEBHOOK_SECRET` (as `Authorization: Bearer …` or `X-Webhook-Secret`), is exempt from the session guard and CSRF, and stays off (503) until the secret is set. The body needs `doc_url` or `doc_id`.
- **`paperless-ingest-reconcile` job** (every 15 minutes) is the backstop for a lost webhook. It ingests any document modified in the last `PAPERLESS_RECONCILE_LOOKBACK_HOURS` (default 48) that hcs-app is missing or holds an older copy of.
- **First processing state from Paperless tags.** After ingest, an invoice gets its starting state from the H7 table: `added` → sent, credit note (tag 22 or the Credit Note field) → manual_kashflow, `data entry done` → entered, otherwise awaiting_entry. Tags 4 and 11 set `excludedReason`, and tag 21 marks a supplier statement reviewed. This only fills an empty state, so it never overrides a person, and repeat deliveries change nothing. Documents outside the lookback window are left to the H7 backfill. Nothing is sent and nothing reads the state yet.

## [6.42.13] - 2026-10-02

### Fixed
- **The draft screen's "already sent" message still described the old tag-based lock.** Since 6.42.11 the lock depends only on the KashFlow linkage (purchase id and a 201 send status), but the message said "only the 'added' tag is present" and suggested removing the `added` tag, which no longer unlocks sending. It now says to clear the KashFlow linkage and that Paperless tags don't affect the lock.

## [6.42.12] - 2026-10-02

### Added
- **Document processing state** (Paperless migration H2). `OcrDocument` gains `processingState` (`awaiting_entry` → `entered` → `sent`, plus `manual_kashflow` for credit notes), `statementReviewed`, `creditNote` and `excludedReason`, each with who and when it last changed, plus a `processingHistory` trail. Existing documents start with no state; nothing reads these fields yet, so there is no visible change. Transition rules, admin-only steps and compare-and-set writes live in `documentStateService`.
- **`NotificationLog`** (PAPERLESS namespace): a ledger of document notifications with a partial unique index on (paperlessId, kind) for one-shot kinds, replacing the `notified/*` tags as the exactly-once guarantee. `notificationLogService.claimOneShot` claims a notification before it is sent; re-sends to John are recorded every time.

## [6.42.11] - 2026-10-02

### Fixed
- **Sending to KashFlow wiped every other Paperless tag** (Paperless migration H1). After a successful direct send the document's tags were *replaced* with just `added`, stripping `notified/*`, `credit/refund`, `inbox`, the type tags, `original/multiple invoice one pdf` and `manually added to kashflow`. It now uses Paperless `bulk_edit` `modify_tags` to add `added` and remove `data entry done` in one atomic call, leaving everything else alone. Paperless still fires its "Document updated" workflows for bulk edits, so WF4 ("added to KashFlow" Discord post) keeps working, and because `notified/kashflow` is no longer wiped it can't fire twice.
- **Writing KashFlow references back to Paperless could revert newer custom-field edits** (migration doc 5.3). `updatePaperlessWithKashFlowInfo` PATCHed the document's *entire* `custom_fields` array rebuilt from MongoDB's cached copy, so anything changed in Paperless since the last ingest — e.g. Credit Note ticked — was silently undone on send, re-link, match or drift repair. It now sets only the four KashFlow fields with `bulk_edit` `modify_custom_fields` (new `paperlessClient.setDocumentCustomFields`), falling back to re-reading the document's current fields from Paperless before PATCHing if the bulk edit fails. `clearPaperlessKashFlowFields` (run when a KashFlow purchase is deleted) had the same flaw and now removes only those four fields the same way (new `paperlessClient.removeDocumentCustomFields`). The `existingCf` option is gone from all twelve callers, and the cached-array writer `updateDocumentCustomFieldsDirect` has been removed so it can't be reintroduced.
- **The draft screen stopped showing an invoice as sent once any other tag was added.** `alreadySentLock` required `added` to be the *only* tag. It now uses the same test as the server-side `claimSend` guard (KashFlow purchase id present and last send status 201), shared as `kashflowSendClaimService.isAlreadyLinked`.

### Added
- **Mock Paperless client for development** (`PAPERLESS_URL=mock`). An in-memory fake of `paperlessClient` seeded with invented fixtures that use the live tag, document type and custom field ids. Its write semantics copy Paperless's, including whole-array custom-field PATCHes and tag ancestor/descendant expansion on `modify_tags`.

## [6.42.10] - 2026-10-02

### Security
- **nodemailer 9.1.1 → 10.0.13** (`npm audit`: 1 high). Fixes GHSA-6vj9-mwq6-2f5v (process-global DNS cache reused the TLS `servername` across transports, risking SMTP credential disclosure), GHSA-8vvx-rff5-p5rq, GHSA-g57g-f23g-4646, GHSA-v53p-9fqp-m79j and GHSA-prgh-xp8r-p3m5 (recipient/addressparser DoS and malformed envelopes). v10's only breaking change is requiring Node 20+; hcs-app already requires Node ≥20 and builds on `node:24-alpine`. `npm audit fix --force` reported a fix but didn't apply it, because it's a major-version bump of a direct dependency.
- **In-range updates from `npm audit fix`:** axios 1.20.0 (prototype-pollution gadgets, header injection, ReDoS, SSRF via `maxRedirects: 0` on fetch), brace-expansion (CPU/stack DoS), engine.io 6.6.11 (protocol revision DoS), moment 2.31.0 (locale path traversal). `npm audit` now reports 0 vulnerabilities.

## [6.42.9] - 2026-09-23

### Fixed
- **Single-document Paperless ingest saved custom fields without names.** `ingestOnePaperlessDoc` (run after send-to-KashFlow, match, re-ingest, reassign and friends) relied on Paperless expanding `custom_fields__field`, which it doesn't — entries arrive as `{ field: <id>, value }`. Every field was stored nameless (shown as "-" on `/paperless/ocr/:id`), the "KashFlow Purchase Id" CF lookup missed, and the drift guard appended a duplicate "KashFlow Purchase Id" row and queued a write-back to Paperless — bumping `modified` a second after the send and raising a false "Document modified after last send" warning. The custom-field definitions map (id → name) is now a shared `fetchAllCustomFieldsMap(api)` used by both the grab and single-doc paths.

## [6.42.8] - 2026-09-23

### Fixed
- **Vehicle dropdowns showed the raw ObjectId instead of the vehicle.** Vehicles have no name/title field, and the reference-data query only selected name-style fields, so the Vehicle select on `/vehicleService/create` (and the fuel log, mileage log and deployment forms) listed options like `69fddcf8…`. The query now also selects `registrationNumber make model`, and a shared `vehicleLabel` `referenceLabelFormat` on those four models labels vehicles as "AB12 CDE – Ford Transit" (registration only if make/model are empty).

## [6.42.7] - 2026-09-23

### Fixed
- **Documents dashboard: the OCR Documents tile's "Review" link looped back to `/documents`.** It pointed at the generic `/paperless` list, which is shadowed by the legacy `/paperless` → `/documents` redirect. The tile is now a custom tile (still keyed `OcrDocument`, so it keeps its icon and "unlinked" badge) linking to `/paperless/ocr?unlinked=1`, the documents the badge counts.
- **OCR Ingest Log showed a "New" button that 404'd** (`/OcrDocumentIngest/create`). The list template's `deny: ['c']` check read a `config` local that was never passed; `listController` now passes `canCreate`, so "New" is hidden on every list whose config denies create.
- **Not-found and bad-request pages returned a 500.** Eleven handlers in `paperlessController`, `appConfigController` and `loggerController` rendered a non-existent `error` view, so e.g. `/paperless/ocr/<unknown id>` crashed instead of returning 404. They now render `tailwindcss/error` like the rest of the app, with the correct status.

## [6.42.6] - 2026-09-19

### Changed
- **Compliance reminders now look 90 days ahead (was 30).** 30 days wasn't enough lead time to arrange MOT/insurance/road-tax or contract/right-to-work renewals. `DEFAULT_DAYS_AHEAD` is now 90 in both `vehicleComplianceService` and `hrComplianceService` (and their job descriptions updated to match).
- **Tasks list (`/tasks`) redesigned as purpose-built cards that highlight what matters.** Instead of the generic row layout, tasks now render as cards with a coloured left accent (red = overdue, indigo = system-generated, green = normal, grey = done), inline **System** / **High** / **Low** / recurrence / **Done** badges, and a clear due-date line that turns red with an "Overdue" marker once past due. Assignee and related contract are shown as links. Added **Origin** (Manual / System) and **Priority** filters. Only the task list's row rendering changed; the shared table view, tabs, search, CSV export and pagination are untouched.

## [6.42.5] - 2026-09-18

### Changed
- **Tasks model and creation redesigned around the task's actual job.** The create form (`/task/create`) previously leaked a raw "Id" field (showing the ObjectId default function), was titled "Create Tasks" (plural), and buried the required assignee below optional fields. The form now hides internal fields, reads "Create Task", and orders fields around the workflow: **Title → Assignee → Due date → Priority → Recurrence → Description → Related contract** (with `strictOrder` so stray schema fields can't reappear). Labels clarified (User → Assignee, Contract → Related contract). The Tasks list gains Priority and Origin columns, sorts by due date (soonest first), and drops the noisy description column. The home-page task card now shows a High/Low priority badge, a "System" badge for auto-generated tasks, and renders overdue tasks in red.
- **New `priority` field** on tasks (`low` / `normal` / `high`, default `normal`).
- **System-generated tasks are now marked and prioritised.** A new `source` field (`manual` / `system`, default `manual`) distinguishes hand-assigned tasks from those auto-created by the HR and vehicle compliance services. Those services now tag their tasks `source: 'system'` and set priority by urgency (`high` when the item has already expired, `normal` when only expiring soon). Recurring spawns inherit the parent task's source. `source` is stripped from the manual-create POST body, so a manual task cannot spoof `system`.

### Fixed
- **`taskService.createTask` silently dropped the contract link.** It passed a `jobId` field that does not exist on the task schema (the field is `contractId`), so contract associations set through the service — and carried by recurring tasks — were lost. Corrected to `contractId` throughout (no caller passed `jobId`).

## [6.42.4] - 2026-09-18

### Fixed
- **Registration form returned a 500 ("Failed to lookup view").** `renderRegistrationForm` rendered `mongoose/user/register`, but the view file lives at `views/tailwindcss/user/register.ejs` and every other user view already uses the `tailwindcss/...` prefix — so `/user/register` threw a view-lookup error. Corrected the render path to `tailwindcss/user/register`.

### Security
- **Microsoft SSO sign-in no longer reveals whether an account exists for a given address.** When no hcs-app account was linked to the authenticated Microsoft email, the failure told the user exactly that ("No hcs-app account is linked to that Microsoft address..."), enabling account enumeration. It now shows a generic "Microsoft sign-in failed. Please contact your administrator." — the real reason stays in the logs and the `login_failed` audit entry. The callback catch-all also stopped interpolating the raw exception message into the user-facing flash (potential internal-detail leak); the full error is still logged.

### Changed
- Login page copy: "For existing accounts only. A Microsoft login will not create a new account." (removed em dash / contraction).

## [6.42.3] - 2026-09-17

### Changed
- **Supplier→correspondent sync now creates new correspondents with Auto matching.** Paperless's own default for a new correspondent is "Any" with an empty match string, which never auto-assigns to a document — so every synced supplier's correspondent sat inert until manually picked. New correspondents are now created with `matching_algorithm: 6` (Auto), so each learns from the invoices filed against it and is auto-assigned to future documents. `paperlessClient.createCorrespondent` takes an optional `matchingAlgorithm` (default Auto). Existing correspondents were flipped to Auto as a one-off data change. No effect on documents, and matching stays additive.

## [6.42.2] - 2026-09-17

### Fixed
- **Supplier→correspondent sync no longer creates duplicate Paperless correspondents that differ only by a legal suffix.** KashFlow stores supplier names with their legal form ("Beers LTD", "Titan Land and Building Ltd"), while the correspondents already in Paperless were typed without it ("Beers", "Titan Land & Building"). The sync matched exact-normalised names only (case + whitespace), so each such supplier spawned a twin correspondent with 0 documents — 10+ found in production. The sync now also compares a **canonical key** that folds an unambiguous legal suffix (`ltd`/`limited`/`llp`/`plc`/`inc`), a leading "The", `&`↔`and`, and punctuation/spacing, so a supplier reuses its existing correspondent instead of duplicating it. Scope is deliberately tight (it does **not** strip words like "Services", "Group" or "Co") so genuinely distinct suppliers (e.g. B&M vs B&Q) stay separate. Still one-way, additive and idempotent — nothing is renamed or deleted, only creation is suppressed. Internal-initial spacing (e.g. "F H Brundle" vs "FH Brundle") is intentionally left for manual cleanup, as folding it risks merging distinct initials.

## [6.42.1] - 2026-09-17

### Changed
- **Every list-backed department tile now shows an ambient count, not just the few with bespoke providers.** After the tile redesign, only tiles with a hand-written count provider (e.g. Suppliers) showed a number, which looked inconsistent across a hub. Any model-backed tile now gets a total for free via `estimatedDocumentCount` (O(1) collection metadata, still cached and time-boxed), with thousands separators. The two bespoke *attention* counts (holiday requests pending, OCR documents unlinked) are unchanged. Action and external tiles (Payroll, Bank Reconciliation, KashFlow Payroll) have no record count, as before.

## [6.42.0] - 2026-09-17

### Changed
- **Department hub tiles redesigned: compact rows by default, promoted to cards only when something needs attention.** The hubs were a flat grid of identical cards ("View all X records in a table", same table icon, one green button). Now each tile is a compact row with a per-entity icon and, where available, an inline count; a tile is promoted to a highlighted card **only when a count crosses an attention threshold** (e.g. holiday requests pending, OCR documents unlinked), so the layout follows the data — a calm hub is a tidy list, and only the things needing action stand out. HR additionally groups its tiles (People / Holiday / Attendance); other hubs render one flat list. Everything degrades gracefully: a tile with no icon/group/count still renders as a plain row.
  - New `dashboardTileMetaConfig.js` (per-entity icons; department-scoped groups) and `dashboardCountService.js` (best-effort counts — cached ~60s, each provider time-boxed to 2s and wrapped so a slow or failing query can never break or noticeably delay a hub load). Wired counts: holiday requests pending, OCR documents unlinked (attention), plus ambient employee/supplier/vehicle totals.
  - `getDashboardModels` is now async and decorates tiles with `icon`, `group`, `external` and `count`; `renderDepartment` awaits it. Tunable via `DASHBOARD_COUNT_TTL_MS` / `DASHBOARD_COUNT_TIMEOUT_MS`.

## [6.41.5] - 2026-09-17

### Changed
- **Overview dashboards now live only on the home page, not inside departments.** The home page already shows an "Overviews" section (role-gated, linking to each `/overview/*`), but the same overviews were also duplicated as department tiles — "Payroll Overview" (payroll/finance), "Fleet Overview" (maintenance) and "Holiday Overview" (HR/management). Those three department tiles were removed so overviews have a single home. The home page's Payroll overview gate was widened to `payroll` **or** `finance` so finance users don't lose the access the removed finance tile gave them.

## [6.41.4] - 2026-09-17

### Fixed
- **"My GDPR Requests" had no way back.** `/gdpr/requests` is reached from the User hub tile but offered no link back to it. Added a "← User" back link at the top of the page.

## [6.41.3] - 2026-09-17

### Fixed
- **Notification Settings was a navigation dead-end.** `/user/account/settings/notifications` linked back to Account, but the Account Settings page had no link to it — the only way in was the User hub tile. Added a "Notification Settings" link alongside "View Profile" at the top of `/user/account`, so the account pages link to each other both ways.

## [6.41.2] - 2026-09-17

### Changed
- **Tidied the Permissions section of the profile page (`/user/profile`).** Data Access showed raw internals — the admin catch-all as `_wildcard` and its operations as a single `crudl` chip; it now reads **"All data models"** with individual **Create / Read / Update / Delete / List** chips (any multi-letter code is expanded, and `:own`-scoped ops keep their "(own)" marker). Accessible Pages listed parameterised route patterns like `/paperless/ocr/:paperlessId/draft`, which need an id, aren't standalone pages, and rendered as broken links; those are now filtered out and the remaining pages are sorted. Presentational — no permissions or behaviour changed.

## [6.41.1] - 2026-09-17

### Changed
- **Tidied the Account Settings page (`/user/account`).** Removed the duplicated Account Details block — it showed the current username and email read-only *and* again in pre-filled "New Username"/"New Email" fields (four inputs for two values); it's now a single set of editable fields labelled "Username" and "Email", with a note that changing the email re-verifies it. Removed the large empty gap in the Two-Factor column (the card no longer stretches to match the taller column and `justify-between` no longer pushes the backup-codes block to the bottom). Trimmed the Active Sessions table from 12 columns to 9 by dropping Username, Email and Role, which were the signed-in user's own identity repeated on every row and were what forced the table to scroll horizontally; the "Current" badge now sits with the IP address. No routes, form fields, or behaviour changed.

## [6.41.0] - 2026-09-16

### Added
- **Sign in with Microsoft (Entra SSO) — sign-in only, no sign-up.** Users can log in with their Microsoft 365 account via OpenID Connect (Authorization Code flow with PKCE, state + nonce). It is deliberately sign-in only: the verified Microsoft email is matched to an existing hcs-app account and **refused if there is no match** — a Microsoft login never creates an account. Password login is unchanged and continues to work alongside it; a "Sign in with Microsoft" button appears on the login page only when the feature is enabled. The app's own 2FA still applies (a user with TOTP is asked for their code after the Microsoft step), and the SSO session is established identically to a password login (shared `authSessionService`, session regenerated, denormalised session record). New public routes `GET /auth/microsoft` and `/auth/microsoft/callback` (per-IP rate limited, state-protected). Configured at Admin → Configuration → **Microsoft Sign-in (SSO)** with an enable toggle plus Tenant ID / Client ID / Client secret / optional Redirect URI, all managed (store-over-env) with a "Test connection" that checks the tenant's OpenID metadata. Inert until the toggle is turned on. Full setup documented in Help → Administration → **Signing in with Microsoft (SSO)**.

## [6.40.1] - 2026-09-16

### Fixed
- **Application Logs now sort newest-first as intended.** The JSON log writes timestamps as `DD-MM-YYYY HH:mm:ss`, which `new Date()` cannot parse — so every `new Date(a) - new Date(b)` comparator (initial page render, the `/logs/api` "newest-first" pagination, and the in-view sort) returned `NaN` and silently did nothing, leaving entries in file order (oldest-first). Added a `logTsMs()` parser for the real format (with ISO fallback) and used it in both sort paths; removed the redundant, non-functional in-view sort.

## [6.40.0] - 2026-09-16

### Added
- **Send outbound email via Microsoft Graph (app-only), toggleable from the config page.** Microsoft 365 blocks Basic-auth SMTP for shared mailboxes (the classic `535 5.7.3` on `noreply@`), so the app can now send through Microsoft Graph instead — app-only OAuth (client-credentials), no mailbox password and no SMTP AUTH, and it sends as a shared mailbox natively. A new **Email (Microsoft Graph)** config group (`/admin/config/graph`) holds a **"Use Microsoft Graph" toggle** plus Tenant ID, Client ID, Client secret and Sender mailbox; when the toggle is on and Graph is configured, `emailService` sends via `POST /users/{sender}/sendMail`, otherwise it falls back to SMTP (and to log-only if neither is set). Graph settings honour the same store-over-env precedence and reset the mail client on save, so switching takes effect with no redeploy.
- **"Test connection" for Graph** acquires an app-only token to verify tenant/client/secret without sending (Mail.Send and the Application Access Policy are exercised on the first real send).
- **Help → Administration → "Sending Email via Microsoft Graph"** documents what Graph sending is and the full setup: register an Entra app, grant Mail.Send (application) + admin consent, create a client secret, scope it to the sending mailbox with an Application Access Policy, then fill in the fields and flip the toggle. The existing "Account & Application Settings" article was also corrected to describe the `/admin/config` page (store-over-env) rather than the old env-only wording.

## [6.39.0] - 2026-09-16

### Fixed
- **SMTP settings saved in the admin config page now actually take effect.** `emailService` read `SMTP_HOST/PORT/USER/PASS/SECURE/FROM` straight from `process.env`, so the managed store (the `/admin/config` → Email (SMTP) page) was ignored by the actual sender — you could save new mail settings and nothing changed, and if the value was set in `compose.env` there was no way to override it without a redeploy. The sender now reads through `configService` like every other setting, so the managed store is authoritative (store → env → file → default) and can override `compose.env` without a redeploy. Environments that set SMTP only via env are unaffected — the store simply falls through to env.

### Added
- **SMTP changes apply without a restart.** Saving the Email (SMTP) group now runs an after-save hook that resets the cached nodemailer transporter, so the next email uses the new settings immediately (same pattern as the SMS client and Paperless cache).
- **`SMTP_SECURE` is now a managed setting** on the Email (SMTP) config page (true / false / blank to auto-detect from the port), and the "Test connection" button uses the same secure logic as the sender so a passing test matches how mail is really sent.

## [6.38.0] - 2026-09-16

### Added
- **Paperless OCR ingest now runs on a schedule instead of being triggered by opening a page.** A new `paperless-ocr-grab` background job (every 30 min) is the primary ingest path, matching how `bank-statement-grab` already works. Opening `/paperless/ocr` previously fired a full, unfiltered `grabPaperlessOCR()` as fire-and-forget work on *every* fresh view; that on-view trigger is now debounced — it only fires when the last grab finished more than `PAPERLESS_AUTOINGEST_DEBOUNCE_MS` ago (default 10 min) and none is running, so refreshing or re-opening the list no longer kicks off a sweep each time while a quiet-spell refresh still works.
- **Bulk "retry all failed" on the email outbox.** The notification outbox had per-message resend but no way to re-queue every give-up at once, so the "Failed (gave up)" figure only accumulated. `POST /admin/emails/outbox/retry-failed` resets all `status:'failed'` notifications to pending (attempts 0, next attempt now, error cleared); a "Retry all failed (N)" button appears on the outbox page only when there are failures.

### Changed
- **Paperless OCR list pagination gained First/Last, a page jump, and 25/50/100 page-size links.** It previously offered only Prev/Next across ~40 pages. A single helper builds each link while preserving the active filters; the page jump is a GET form so it stays CSP-safe.

### Fixed
- **Dashboard hub tiles no longer render the same entry twice.** A model-driven tile and a custom tile could point at the same route (e.g. Holiday Requests at `/holidayrequests` and `/holidayRequests`), showing "Holiday Requests" twice on the HR and Management pages. Tiles are now deduped by normalised destination; the redundant custom tile was removed and its description moved onto the model config.
- **The OCR list showed US-format dates** (`M/D/YYYY, h:mm AM/PM`) because it used locale-less `toLocaleString()`. It now uses the shared `slimDateTime` helper (`dd/MM/yyyy HH:mm`), matching the rest of the app.
- **The 404 page's "Return to Home" button was red (the danger colour)** for a harmless navigation; it now uses the primary green (403 stays amber, 500 stays red).
- **The Help role table showed a meaningless "Required: Optional" column** for every role, because it reused the form-field table. The Required column is now hidden when no row is actually required.
- **The internal Media Library tile was blue**, the colour reserved for external links (which also carry the box-arrow icon); it is now green like the other in-app tiles.

## [6.37.1] - 2026-09-16

### Fixed
- **Department hub tiles no longer say "View X" on buttons that don't view anything.** Every tile on a department landing page was rendered by one partial that hardcoded its call-to-action as `View <title>` with a table icon. That is right for the list tiles it was built for, but wrong everywhere the same partial is reused for a different action: the **Create** hub showed "View Assignments / View Employees" on buttons that open a *create* form (`/{model}/create`), and the **User** hub showed "View Logout" on the sign-out tile. The partial now takes an optional per-tile `cta` label and `icon`, falling back to the old `View <title>` + `bi-table` so every existing tile is unchanged. The Create hub now reads "New <title>" with a plus icon, and the Logout tile reads "Log out" with a sign-out icon. No routes or destinations changed — labels only.

## [6.37.0] - 2026-09-16

### Added
- **KashFlow suppliers are mirrored into Paperless-ngx as correspondents.** The Purchase Invoice Capture Process needs each document's Paperless "Corresponder" to match the KashFlow Supplier Name exactly — otherwise the downstream match on send breaks — but new suppliers had to be hand-created as correspondents, and any typo was silent. A new background job, `paperless-correspondent-sync` (every 12 h, plus a **Run now** button on `/admin/jobs`), reads every active supplier from the synced `suppliers` mirror and creates a Paperless correspondent for each name that doesn't already have one, spelled exactly as KashFlow holds it.

  **One-way, additive and idempotent by design.** It only ever *creates* missing correspondents — it never renames, never deletes, and never touches correspondents that have no matching supplier (Paperless also holds correspondents for customers, HMRC and banks, none of which are ours to prune). Matching is case- and whitespace-insensitive so it won't create near-duplicates, archived suppliers are skipped, and a Paperless unique-name rejection (`400`) is treated as already-present rather than a failure. The Paperless client gained `listCorrespondents` and `createCorrespondent` (it could previously only read a correspondent by id), and the pure matching helper (`computeMissingCorrespondents`) is unit-tested without a database in `tests/supplierCorrespondentSync.test.js`.

## [6.36.0] - 2026-09-08

### Added
- **The website Media Library grew from upload-and-delete into a full editor (website department — admin only).** Six additions, all server-rendered forms and links because the CSP forbids inline scripts:
  - **Edit alt text in place.** Each image in the grid carries an inline field and `Save` (`POST /website/media/:uuid`), so the default alt the manifest publishes can be corrected without re-uploading. The brief treats alt text as content, not decoration, and the grid still flags images that have none.
  - **Deletes are guarded against images still in use.** A delete now names every page referencing the image and refuses, unless the editor confirms with the grid's **Delete anyway** (`force=1`). A published page pointing at a deleted uuid renders as a hole on the live site, so this stops that happening by accident — and when forced, the success message still warns which pages now reference a missing image.
  - **Search and pagination.** The grid takes `?q=` (filename, original name or alt, regex-escaped) and `?page=` at 24 per page, rather than loading every image's metadata at once. The form pickers still receive the full list.
  - **Replace an image, keeping every page pointed at it.** A replacement is stored as a **new** record with a new uuid — never a rewrite of the old bytes in place — then every case-study, service, gallery and settings field that referenced the old uuid is repointed to the new one and the old record is deleted. This is deliberate: the public API caches `/api/web/media/:uuid` as immutable for a year, so reusing a uuid for different bytes would serve the stale image from any cache in front of `heroncs.co.uk`. The replacement inherits the old image's default alt, so accessibility does not silently regress on a swap.
  - **Bulk upload.** The upload form takes several files at once (`upload.array('images', 12)`), deduping each by content hash and reporting a summary (`3 uploaded, 1 already in the library, 1 failed`). A single-file upload still accepts the alt field; a batch gets alt text added per image from the grid.
  - **Usage is visible on every card.** Each image lists the pages that use it, linked straight to their editor, with drafts marked — the read side of the same reverse lookup the delete guard and replace rely on.

  Reference tracking lives in the new `services/webMediaUsageService.js` and is derived from `webContentConfig`, not hardcoded: any `image`, `panel` or `gallery` field added to a content type is scanned automatically. Its pure helpers (`mediaRefsInRecord`, `repointInRecord`) are unit-tested against the live config without a database in `tests/webMediaUsage.test.js`. The two multipart routes (upload, replace) keep the established multer-before-CSRF ordering, pinned in `tests/websiteRoutesGuards.test.js`.

## [6.35.1] - 2026-09-02

### Fixed
- **Sibling subdomains can load the shared brand assets again.** hcs-sync (`sync.heroncs.co.uk`) references the logo, favicon and PWA manifest icons served here at `/resources/images`, but Helmet's default `Cross-Origin-Resource-Policy: same-origin` blocked the cross-origin load — the sync debug page logged `ERR_BLOCKED_BY_RESPONSE.NotSameOrigin` and its installed-app icon failed to download. That route now sends `Cross-Origin-Resource-Policy: same-site`: app and sync are both `heroncs.co.uk`, so same-site admits the sibling while still refusing any unrelated origin. Scoped to the branding-images route only; every other response keeps `same-origin`.

## [6.35.0] - 2026-09-02

### Added
- **Bulk supplier payments at `/payments/bulk` (finance department — admin and accountant).** Select many outstanding purchase invoices and record one payment against them in KashFlow, the write half of the reconciliation story `bankLinkService` already reads (a `purchasebatchpayment` bank line resolved via `PaymentLines.BulkPaymentNumber`). The KashFlow write is `POST /purchases/bulk/payments` (BulkPayment_Create), issued directly from `bulkPaymentService.js` using the same session-token auth (`withKfAuth` + `KfToken`) that the paperless flow uses to create purchases — hcs-sync has no wrapper for it because that service is a read-only mirror by design.

  **The flow is three stateless steps — select, preview, confirm — because this moves real money.** The outstanding list is read from the synced `purchases` mirror, which lags the live KashFlow ledger, so every selected line is re-verified live (`GET /purchases/:number`) at the preview step and **again server-side at the moment of the write**: a line that has since been settled, deleted, or drawn beyond its remaining balance is excluded rather than paid, and if anything shifts between preview and confirm the confirm bounces back rather than silently paying a subset. Amounts are editable per line, defaulting to the full amount due and capped at it.

  **Payment `Method` is a raw KashFlow numeric code with datalist suggestions from past payments**, matching how the paperless purchase draft already handles it. The "pay from" account comes from the synced `bankAccount` collection.

  Every completed run writes a manual `auditLog` entry (`collectionName: 'bulkPayment'`, `op: 'create'`) naming the actor, account, total and purchase numbers — the write lands in KashFlow, not a Mongo model, so the global audit plugin never sees it — and the paid purchases are re-fetched into the mirror immediately so the list and bank reconciliation reflect the payment without waiting for the next sync. The confirm route carries a strict rate limiter on top of CSRF, and `/payments` is pinned to `['admin', 'accountant']` in `rolePermissionsConfig.routeAccess`.

## [6.34.0] - 2026-08-28

### Added
- **Reassign a KashFlow link onto a replacement Paperless document.** The OCR match page handled the KashFlow-side case — a linked purchase deleted in KashFlow shows the "purchase not found in REST" panel and lets you re-link to another purchase — but had no symmetric handling for the Paperless side. When a document was deleted in Paperless and the same invoice re-uploaded under a new Paperless ID, the KashFlow link was stranded on the dead record and the custom-field write-back 404'd against the missing doc.

  Added the mirror-image flow. `POST /paperless/ocr/:id/reassign` (`reassignPaperlessDocument`) moves the KashFlow linkage and send history onto the replacement document — fetching it from Paperless on demand if it hasn't been ingested yet — writes the KashFlow custom fields back onto the live copy, and removes the dead record (or clears its linkage and Paperless fields if it unexpectedly still exists). The match page and the document read page now show a "deleted in Paperless" banner when a document is flagged `deletedInPaperlessAt`, and the match page's **Replacement Document** panel takes the new Paperless ID.

## [6.33.0] - 2026-08-21

### Changed
- **`/mail` is a log again: it lists recent decisions with no search term and no filter.** It previously refused to list anything until you searched or ticked "stopped only", on the reasoning that a partial list invites being read as a complete one. That reasoning was right about the risk and wrong about the remedy — the fix is to label a partial list honestly, not to withhold it, and the page was useless for its most obvious purpose, which is reading what just happened. A "Clear filters" link appears once anything is narrowing the view, and a page-size control offers 100/200/500.

  It stays cheap because of how the reader is now ordered: each day file contributes its newest rows and the scan stops once a page is filled, so **a browse reads one day file however wide the window is**. Measured over three files of 4,000 decisions, a 30-day and a 90-day browse both read a single file in ~45 ms.

### Fixed
- **A capped list was showing the oldest rows, while calling them the first.** Day files are read newest-first, but each file is written in chronological order, so taking the first N matches and stopping returned the *oldest* N of the newest day. Sorting afterwards could not recover rows that were never read, so "Showing the first 200 matches" was reliably the wrong end of the log — and on a busy day, the 200 shown could all be hours older than the ones being looked for.

  The reader now keeps each file's newest N in a circular buffer and takes them newest-first. A circular buffer rather than an array with `shift()`: the latter is O(n·cap) and is noticeably slow over a wide window, while this is O(1) per line and bounded by the page size. The banner says "the most recent N … older ones exist", which is what it always should have said.

  This was latent in search results from 6.32.0 and would have been much more visible as a browse view, since browsing is exactly the case where "most recent" is the whole point.

## [6.32.0] - 2026-08-21

### Added
- **The inbound mail filtering log is now readable in the app, at `/mail` (admin only).** Inbound mail to heroncs.co.uk was being silently rejected by the SpamExperts/StrikeMail filter — Quarantine response was set to *Rejected*, so legitimate senders got a 550 and we never saw it. There was no local record of any of it, which made "did my email reach you?" a support ticket rather than a question anyone here could answer. The `mailsiem` collector on the host now receives a syslog line per filtering decision and writes one NDJSON file per day; this release is hcs-app's read-only window onto those files.

  The page shows how much mail was stopped, **why** — `extra_class` is the filter's own account of a classification, and a run of identical reasons across unrelated senders is what a misconfigured quarantine response looks like from the outside — and a search across sender, recipient, sending IP, message-id and filtering id. `/mail/message/:id` shows every decision recorded under one filtering id: a message to several recipients is several decisions, and they can differ, so one recipient's mail can be delivered while another's is stopped.

  **The log is deliberately not in Mongo, and must not be moved there.** These records are third-party personal data — every line names a sender and a recipient, including people who appear nowhere else in this system and never chose to deal with us — held under a 90-day rule enforced by a deletion job on the collector host. Mongo is dumped nightly with its own 90-day archive retention, and those archives are browsable, so ingesting would leave copies alive for up to ~180 days against a 90-day policy and take the deletion job out of the critical path. Reading the files keeps the collector the sole owner: when a day file is deleted it is gone everywhere, including here. `mailFilterLogService.js` touches no database and there is no model, no namespace and no Mongo grant to add — a test strips comments and asserts the service and controller contain no database call at all, because both files *explain* this decision in prose and matching the explanation rather than the code would fail the moment someone documented it properly.

  Consequences of that choice, all deliberate. There is no index, so every query is a bounded scan: the window is capped at the collector's 90-day retention, each entry point takes an explicit day count, and the summary on the landing page uses its own narrower 7-day window rather than being widened by the search. A bare page load scans nothing and lists nothing — returning "the most recent hundred" would invite reading it as a complete list. Lines are filtered as **raw text before `JSON.parse`**, which is what makes this fast enough to be a page: parsing every line of a wide window to discard almost all of it is the whole cost of the query. Measured at 12,000 decisions across three day files, the summary is ~65 ms and a search ~40 ms.

  **The search term is a substring test and never a `RegExp`.** User input compiled into a pattern is a ReDoS vector, and none of these lookups need patterns; a test asserts `new RegExp` does not appear in the service.

  **Read-only by absence.** The module registers `GET` routes and nothing else — the same enforcement style as the missing KashFlow wrappers in hcs-sync and the read-only content API in the website module. It is not that writes are disabled; there is no route to receive one, which is also why nothing here needs CSRF. A test fails if any other verb appears in `mailRoutes.js`, and the views are asserted to contain no `POST` form.

  **Admin only, which is narrower than the finance department pattern used by `/bank`,** because the subject category here is anyone who writes to the business. Widening it is one entry in `rolePermissionsConfig.routeAccess` plus the route guard, and should be a decision rather than a drift; a test pins the entry to exactly `['admin']`.

  **Sender-controlled values are escaped and asserted to be.** The sender chooses their own address and HELO string, so these records are attacker-influenced in a way most of this app's data is not.

### Changed
- **The Article 30 register records the mail filtering log (`ropaConfig` A8).** Its subject category is `any_inbound_correspondent` — wider than any other activity in the register, and the fact worth writing down: this is the one place the platform holds data about people it has no relationship with. Lawful basis is legitimate interests, retention is the 90-day host deletion job, and the cross-border position is recorded honestly as unassessed, since the filtering cluster's region is unconfirmed and the syslog transport it offers has no TLS option — which is why the template carries no message content and no subject lines. The filtering provider is listed as a processor. A test fails if the activity or the processor entry goes missing.

### Deployment
- **Needs a read-only bind mount; without it the page says so rather than breaking.** `docker-compose.yml` mounts `/mnt/data/mailsiem/events` (override with `MAILSIEM_HOST_DIR`) at `/app/mailsiem/events:ro`, and `MAILSIEM_EVENTS_DIR` overrides the path the app reads. The mount must stay read-only: hcs-app is a reader, and the host's retention job is what makes the 90-day policy true. Unmounted — which is the state this ships in, since the image deploys before the stack change — `/mail` renders a "collector not mounted" banner, which is deliberately a different message from an empty log.
- No schema change: `requiredSchemasVersion` stays 3.0.0, so the three-step `hcs-schemas` deploy does not apply to this release.

## [6.31.0] - 2026-08-21

### Security
- **The CSRF cookie is gone, and the session cookie takes the `__Host-` prefix where the deployment can guarantee Secure.** A scan flagged `hms.csrf` as script-readable and unprefixed.

  **The cookie was removed rather than hidden.** It was deliberately readable — "a read-only convenience copy for JS clients that echo it back in `X-CSRF-Token`" — but nothing read it. Every `fetch` in this app takes the token from `<meta name="csrf-token">`, which the layout emits on every page, and no other service in the estate reads it. It was also never accepted during validation: the supplied token is compared against `req.session.csrfToken` and nothing else. So it carried no authority, removing it changes no behaviour, and what it *did* do was hand any XSS the token directly. A stale copy left by an earlier release is cleared on the next request — it is a session cookie and would go when the browser closes anyway, but a token sitting in a jar invites someone to start trusting it again.

  Making it `httpOnly` would have closed the finding while leaving a cookie that nothing reads and nothing validates. Absence is the stronger enforcement, and the same style as the missing KashFlow wrappers in hcs-sync and the read-only-by-absence API in the website module.

  **The prefix.** `__Host-` is enforced by the browser: it requires Secure, `Path=/` and **no** `Domain`, which is what makes it worth having — a sibling subdomain cannot set it, closing cookie fixation across the other names on this edge. Where a cookie domain is configured, `__Secure-` is used instead, since `__Host-` forbids one.

  **The prefix is claimed only when this process knows every response is Secure** — `COOKIE_SECURE=true`, or `TRUST_EDGE_TLS=true` which makes every request read as HTTPS. Under the default `auto`, secure is decided per request and cannot be promised at the moment the cookie is named. This matters because **a browser rejects a mis-prefixed cookie silently**: no console message, no error, just no cookie — and on the session cookie that means nobody can log in. Local HTTP development keeps the bare name for the same reason.

  **Names now come from one module.** `hms.sid` was hardcoded in five files including `res.clearCookie("hms.sid")` at logout, so renaming it would have quietly stopped logout clearing the cookie. `services/cookieNameService.js` owns it; logout clears **every** name the cookie may carry — the prefixed one and the pre-prefix one — restating `Path` and `Secure`, since a `__Host-` cookie is only cleared by matching attributes.

  The public cookie policy now lists one cookie, and renders its live name rather than hardcoding it: a policy page that disagrees with what the browser shows is worse than none.

  **Deploying this logs everyone out once.** The session cookie's name changes, so existing sessions are not recognised. There is no way round that short of not adopting the prefix.

## [6.30.1] - 2026-08-21

### Changed
- **Version corrected after a merge-order collision.** The 6.29.1 header fix was branched from master before 6.30.0 landed, so when it merged second its `package.json` bump took the version *backwards* — master read 6.29.1 while carrying every 6.30.0 change. Nothing shipped wrong: CI publishes only `:latest` and `:sha-<short>`, never a version tag. But `docker exec <c> node -e "…package.json…"` is how this estate answers "what is actually deployed", and that answer was lower than the code. The 6.29.1 entry below is left as written, since it describes the change accurately; this bump just puts the version ahead of 6.30.0 again.

## [6.30.0] - 2026-08-21

### Added
- **Configuration is now managed in the app, at `/admin/config`, and stored in Mongo.** Previously the settings UI covered **24 of the 122** environment variables the code actually reads, and it could not durably change any of them: `configService` resolved env before file, so a key set in `compose.env` could only ever be overridden for the lifetime of the process. Every field carried an "Env" lock badge saying so. Changing a setting meant editing `compose.env` on the host and recreating the container.

  Three things had to change together for this to be real.

  **Precedence is inverted.** The managed store now wins over the environment, which is what makes adopting a key out of `compose.env` possible. Everything unmanaged resolves from the environment exactly as before.

  **The store moved to Mongo** (`INTERNAL.appconfigs`, `mongoose/models/mongoose/INTERNAL/appConfig.js`). The old `config/app-config.json` sits inside the image — the container mounts only `./storage` and `./logs`, and `pull_policy` is `always` — so it was destroyed by every deploy, the same fault the volume comment in `docker-compose.yml` describes. Mongo is dumped nightly, and being an INTERNAL model the collection picks up `auditPlugin`, so every change records who made it and what it replaced. Secrets are encrypted with `encryptionService` before storage, so the audit trail shows that a secret changed without recording it.

  **The UI is generated from a registry.** `services/configRegistry.js` is the single list of what is configurable — 53 keys in 7 groups (Paperless, KashFlow, SMTP, SMS, Security, Sessions & SSO, Audit) — and the pages, the adoption flow and the tests all read from it. This replaces four hand-maintained `*_KEYS` arrays and four bespoke views (~530 lines of EJS) with one registry and two generic templates. Adding a key to the registry is now the whole of the work.

  Details worth knowing:

  - **Adoption never changes a value.** "Adopt from compose.env" copies what the environment currently supplies into the store, so the effective value is identical before and after; the `compose.env` line can then be deleted at the next deploy with nothing to co-ordinate. The page marks lines that have become redundant, and the startup log lists them — the migration has a finish line rather than being a thing someone remembers to do.
  - **Reverting restores the startup environment value, and deletes rather than blanks a key the environment never set.** `''` reads as "set but empty" to plenty of callers — `parseInt('') || 20000` and `process.env.X ? … : …` disagree about it.
  - **~14 keys are read at import time** (`BLOCKED_IPS`, the auto-block window, the `AUDIT_*` trio, `ENABLE_HSTS`, `COOKIE_SECURE`, `PAPERLESS_CF_CACHE_MS`, `SESSION_COOKIE_DOMAIN`). A save cannot reach them before the next restart, so the registry marks them `restart: true`, the field carries a badge, and saving one flashes a warning. A setting that silently does nothing is the failure this exists to prevent.
  - **Saved values are written into `process.env`.** 122 places read `process.env` directly; rewriting them all would have been a far riskier change than applying the store to the environment once at startup and after each save.
  - **Caches that hold a copy of a setting are dropped on save** — the Twilio client, and Paperless's custom-field definitions. That is the same class of silent no-op as the restart keys, without a badge to warn you.
  - **Bootstrap keys cannot be managed, by construction**: `MONGO_*`, `SESSION_SECRET`, `ENCRYPTION_KEY`/`_SALT`, `NODE_ENV`, `HOST`, `PORT`, `FILE_STORAGE_DIR`, `TRUST_PROXY`. They are needed before there is a database to read settings from, and `ENCRYPTION_KEY` is what encrypts the store's own secrets. The registry throws at import if one is listed as manageable. They are shown read-only on the hub so the page describes the whole configuration rather than implying they are unset.
  - Secrets are never sent to the browser, not even to the admin who set them; the field shows a mask, and saving the mask unchanged is ignored. Blank means "keep" — clearing a value is `Revert`, deliberately a separate action, or every save of a form with a masked field would wipe the secret.
  - The old `/admin/connections/*` URLs redirect (`307` for the POSTs, preserving the body), because they are in bookmarks and in the admin menu, and a 404 on a settings page reads as the feature having been removed. The live connection tester stays exactly where it was.

### Changed
- `connectionSettingsController.js` is now only the connection tester — 340 lines to 96. The settings pages live in `appConfigController.js`.

## [6.29.1] - 2026-08-21

### Fixed
- **Security headers were mounted too low in the stack, so anything answered before the router carried none of them.** `generateNonce`, `permissionsPolicy` and `helmet` sat on `appRouter` beside the body sanitiser. Plenty of responses never get that far: `requestBlocklistService` answers a bare `403` to anything that looks like a scanner, and `/favicon.ico`, `/healthz` and the maintenance `503` are all served earlier. Those replies went out with **no CSP, no `X-Frame-Options` and no `X-Content-Type-Options`**.

  A vulnerability scan reported exactly that — missing CSP, missing clickjacking protection, content sniffing allowed — while a headers scan of the same URL minutes earlier graded it A with all three present. Both were right: **92% of the scanner's requests were 403s**, because it tripped the blocklist, and it graded the responses it actually received. It also detected no technologies, for the same reason.

  Reproduced by hitting a blocklisted path fourteen times from a container on `hcs-net` and then requesting `/`: `403 Forbidden`, `Content-Type`, `ETag`, `Date` — and nothing else.

  The headers are now mounted at the top of the stack, immediately after `trust proxy` and `trustEdgeTls`, so every response carries them. **The body sanitiser deliberately stays on `appRouter`**: it rewrites `req.body` and so has to run after the body parsers, whereas headers only get later and less useful the further down they are mounted. `securityService`'s default export is unchanged for existing importers; the new `securityHeaders` and `xssSanitize` named exports are what `app.js` mounts.

## [6.29.0] - 2026-08-21

### Security
- **Added the `Permissions-Policy` header.** helmet stopped setting it at v5, so it was simply absent — the one finding in an otherwise clean securityheaders.com scan of `app.heroncs.co.uk`. Everything the app never asks for is denied outright (`camera`, `microphone`, `geolocation`, `payment`, `usb`, `display-capture`, `serial`, `midi`, `publickey-credentials-get`, and the rest); a feature name a browser does not know is ignored, so listing more costs nothing.

  Two entries are deliberately not `()`. **`clipboard-write` is left at its default of `self`** because the admin log viewer copies with `navigator.clipboard`, and denying it would break a working control to satisfy a scanner. **`fullscreen=(self)`** rather than `()`, since it is the one feature a bundled table or chart widget may reach for without us calling it.

- **Both cookies now carry `Secure` behind the TLS edge**, via `TRUST_EDGE_TLS` (default off, mounted in `app.js` before the session middleware).

  The scan reported `hms.csrf` and `hms.sid` without the flag, and neither was a coding oversight: TLS terminates at the edge, which hands the request to frps, which forwards to frpc over plain HTTP **and stamps `X-Forwarded-Proto: http`**. So the header is not missing — it is present and wrong, on every request (1,516 of 1,516 in a two-hour sample of the deployment's logs). `req.secure` is therefore false, which resolves express-session's `cookie.secure: 'auto'` to false and makes csrfService's `secure: !!req.secure` false too. The same reading also governs the SSO cookie in `ssoController.getCookieSecure`.

  **`COOKIE_SECURE=true` is not the fix.** With `cookie.secure: true`, express-session refuses to send the cookie *at all* on a connection it believes is plain HTTP (`debug('not secured')`, `index.js:235`) — that locks everyone out rather than protecting them. The scheme has to be corrected before the session middleware reads it, which is what `trustEdgeTls` does.

  It is opt-in because it is only true of a deployment whose TLS really does terminate upstream. This container publishes no port and is reachable only through that tunnel. Express still ignores `X-Forwarded-Proto` unless the peer is a trusted proxy, so a client able to reach the app directly cannot use this to forge a secure connection.

  `tests/securityHeaders.test.js` drives a real express app over a real socket for both halves: a header set on the wrong router, or the override mounted after the session middleware, would still read correctly in the source. The override is tested against an incoming `X-Forwarded-Proto: http` specifically — it has to beat a header that is present and wrong, not merely supply a missing one.

## [6.28.1] - 2026-08-21

### Fixed
- **Every Paperless call was failing with HTTP 406, because the Accept header named an API version Paperless had retired.** `paperlessClient.js` asks for `application/json; version=6`; paperless-ngx 3.0.5 dropped API versions 1-8 and serves only 9 and 10, so DRF answered `406 {"detail":"Invalid version in \"Accept\" header."}` to everything at once — `GET /documents/`, `GET /custom_fields/`, `[bankStatementIngest] listing documents failed` on each 6-hourly run, and `Grab failed: Request failed with status code 406` from `/paperless/ingest`.

  The client already had the fallback for this: it retries once **without** the Accept header, letting the server pick its own default version. It only fired on a **400**. Some installs do answer 400, but DRF's `AcceptHeaderVersioning` answers **406**, which is the case that actually occurs — so nothing self-healed and the integration simply stopped. The retry now covers 400 and 406 alike, drops both header spellings, and logs at **warn** naming the rejected value and `PAPERLESS_ACCEPT`; it was previously silent unless `PAPERLESS_VERBOSE` was on, and a silent version drift takes the whole Paperless integration down with no line in the log saying why.

  `tests/paperlessClient.test.js` drives a real HTTP server for this rather than reading the source, because what matters is the retry *completing* — the interceptor is registered on an axios instance built inside `makeClient()`. It also pins that the fallback gives up after one attempt when the unversioned request is refused too, so a server that 406s everything cannot put the client in a loop.

  **The header should still be pinned to a version the server serves** — the fallback is a net, not the fix. `PAPERLESS_ACCEPT=application/json; version=10` is set on the deployment, and `compose.env.example` now explains why the value goes stale. Version 9 differs from 10 only by an extra `all` array of every matching id in list responses, which nothing here reads; `custom_fields` entries are `{field:<int>, value}` in both, the shape `updateDocumentCustomFields` expects.

## [6.28.0] - 2026-08-19

### Changed
- **Promoted 35 spec-derived operations into the curated API docs.** The generator had found endpoints on entities the app already documents by hand — supplier and customer transaction feeds, journal templates, reminder letters, bulk email, four bulk deletes — and they were rendering as machine text under groups full of curated prose. They are now hand-written entries with real descriptions, and the generated file no longer carries them.

  Hand-written **213 → 248** across the same 28 groups; generated **492 → 457** across 53. **Merged stays 705** — nothing gained or lost, 35 moved. The removal was not done by hand: promoting an operation into `apiDocsConfig.js` is exactly what stops `scripts/generate-api-docs.mjs` emitting it, so re-running the generator did the deletion and a second run is byte-identical. Operation ids were kept unchanged so existing `/help/api` anchors still resolve.

  Field tables are still the spec's — that is the part machine generation gets right. What was written by hand is the prose around them, and the useful half of that is where KashFlow's published surface and this estate's actual usage disagree:

  - **`GET /vatrates` is not the path hcs-sync calls.** It reads `GET /vat/settings/vatrates` — two published paths for one dataset. Same pattern for `GET /currencies/list` vs `/currencies` and `GET /products/list` vs `/products`. Anyone reconciling documented endpoints against synced collections hits this and concludes something is broken.
  - **`DELETE /journallist` is unwrapped in hcs-sync, but `DELETE /journals/{number}` is wrapped.** The bulk form is the one with no safe failure mode — a partial success leaves no record of what went — and the docs now say so rather than leaving the asymmetry to be rediscovered.
  - **`POST /journals/template` returns `LineItems[]` with `NominalCode`, `Debit`, `Credit`.** That is the nominal detail the journal *list* endpoint does not return, and it is the shape anything reconciling a bank line against a journal would need.
  - **`GET /nominals/{nominalcode}/products` is why a product is keyed on `(nominalCode, code)`** — the catalogue hangs off the chart of accounts, so the same product code can exist under more than one nominal.
  - KashFlow's own summary for `GET /suppliers/{code}/recurringpurchases` says "by customer code". The spec text is wrong, not the path.
  - The six GoCardless mandate operations are documented and marked unused — GoCardless is not connected on this account.
  - `POST /internal/invoices/refund/baddebt` sits under `/internal/`, KashFlow's own application API. Published in the spec, but unsupported and liable to change.

  The remaining 457 generated operations stay generated, and deliberately: they are whole KashFlow subsystems this business does not touch (ITSA, Dropbox, ViaPost, GoCardless, Fixed Asset Register, 66 report endpoints). Moving them would relabel 41,000 lines of machine text as curated prose, which is the one thing the `generated` flag exists to prevent.

## [6.27.0] - 2026-08-18

[#79](https://github.com/CappyTech/hcs-app/pull/79) · pairs with [hcs-web#7](https://github.com/CappyTech/hcs-web/pull/7)

### Added
- **A website content editor at `/website`, and a read-only API the public site pulls from.** Every content file in [hcs-web](https://github.com/CappyTech/hcs-web) — `blogData.js`, `caseStudyData.js`, `servicesData.js`, `accreditationsData.js`, `siteData.js` — carries the same comment: *"Swap this in-memory array for a DB/CMS later without touching the service, controller, or views."* Until now a copy change was a developer, a commit, and a manual **Update from Remote → Deploy HEAD Commit** in cPanel. The Website Design Brief asks the site to be evidence rather than advertising — real projects, real accreditations, `[TO SUPPLY]` wherever a fact is missing — and the people who can fill those gaps are not the people who can run `git push`.

  **hcs-web is a cache of this data, not a client of it.** It pulls the payload, writes it to disk and serves the public site from that copy, so heroncs.co.uk keeps working with hcs-app switched off entirely — which is what makes it safe to put the company's public site behind a service on a domestic connection. hcs-app being reachable governs *editing*, never *serving*. Nothing here should acquire a behaviour that assumes the consumer is live at the moment of a change; the revalidate hook in `webRevalidateService.js` is an optimisation over the consumer's own polling and is deliberately fire-and-forget.

- **A fourth Mongo namespace, `WEB`** (`MONGO_DBNAME_WEB`, default `hcs-webdb`), holding six models: `webCaseStudy`, `webPost`, `webService`, `webAccreditation`, `webSiteSettings` and `webMedia`.

  **The `hcs_app` Mongo user needs `readWrite` + `dbAdmin` on the new database.** It is scoped to `rest-kashflowdb`, `kashflowdb` and `paperless-kashflowdb`; without the grant the app connects and then every write fails `Unauthorized`. That is the step most likely to be missed on deploy, and the symptom does not name the cause.

  `auditPlugin` now attaches to `WEB` as well as `INTERNAL`. It was INTERNAL-only, so a new namespace would have had no audit trail at all — and "who changed this published copy, and when" is the whole point of an editorial trail. The plugin's `sanitize()` already renders Buffers as `[Buffer N bytes]`, so this does not copy every photograph into the audit log.

- **Draft/publish per record, with publishing on its own route.** `status` is not a form field: `webContentConfig.fields[]` is the write whitelist and the controller builds every update from it, so a record cannot be pushed onto the public internet by adding a hidden input. `publishedAt` is stamped once, on first publication — it is the date the site displays, not a "last touched" timestamp, so fixing a typo does not move an article back to the top of the blog.

- **Images are stored in Mongo, resized on upload.** The storage volume at `~/docker/app/storage` is in **none** of the five nightly backup jobs while Mongo is dumped at 02:00, so bytes in Mongo are backed up, survive a `docker compose pull` redeploy, and need no sixth cron job.

  `sharp` is a new dependency — the app had no image processing of any kind. Uploads are re-encoded to WebP down a ladder that steps **quality first, then dimensions**, because quality alone does not converge: pure noise at the old floor still came out at 634KB against the brief's 300KB ceiling, and foliage, gravel and brickwork — most of what this company photographs — compress much like noise. **EXIF is stripped**, which matters more than it sounds: these photographs are taken on phones on customers' estates, and EXIF carries GPS coordinates. **SVG is rejected**, unlike the letterhead upload it is otherwise modelled on: these bytes are mirrored and served by heroncs.co.uk, and an SVG is a script-bearing document.

### Changed
- **`WEB` is reported by `/healthz` but is not part of `ok`, and is excluded from `maintenanceService.dbState()`.** `mdb.connect()` awaits all four connections, so a misconfigured namespace fails loudly at boot; losing it later must not mark the container unhealthy or 503 CIS, payroll and attendance over marketing copy. The models are also not registered with the generic CRUD/list controllers, which iterate REST and INTERNAL — website content is edited only through `/website`, which owns the draft/publish gate.

- **The Quill initialiser in `layout.ejs` now binds `closest('form')`** rather than the hardcoded `#policy-form`, so any page opting in with `quillEditor: true` works without registering its form id there. It is still **one editor per page** — the `#quill-editor`, `#quill-toolbar` and `#contentHtml-input` ids are hardcoded, and a second instance would silently write into the first one's hidden input, saving one of the two fields empty. `tests/webContentService.test.js` asserts no content type declares more than one `richtext` field.

### Notes
Three things worth knowing before touching this next.

- **The API is the only route surface in this app that answers without a session.** `"/api/web/"` is in `PUBLIC_PREFIXES`, so everything under it skips `ensureAuthenticated` — the same shape as the `/resources/` prefix that once silently defeated that guard. It is GET-only, token-guarded and rate-limited, and `tests/websiteRoutesGuards.test.js` pins all three plus the prefix itself. A POST added there would inherit the bypass while carrying no CSRF protection.
- **The token fails closed.** With `WEB_API_TOKEN` unset the endpoint answers 503 rather than serving: an unconfigured deployment that refuses is a problem someone notices, one that answers 200 to the whole internet is not.
- **The path may not contain `db`, `backup` or `database`, or end `.zip`/`.gz`/`.sql`.** `requestBlocklistService` 403s those *and* counts them toward a one-hour autoban of the caller — which, here, would be the public website.

`scripts/seed-web-content.js --from ~/code/hcs-web` imports the live site's content and its 7.3MB of photographs, idempotent by slug and by image hash, so the editor opens on the real site rather than an empty one. It takes a path rather than bundling a fixture, so the photographs are not carried in every image build for the sake of a script that runs once.

### Verification
Run against a throwaway `mongo:8.0`, never the production database.

- **1285 tests pass**, up from 1205 — new coverage for the route guards, the payload, the image pipeline, and every view at every declared field.
- The seed imported the live site whole: 10 images, 2 case studies, 1 post, 6 services, 5 accreditations, site settings. `Living wage LOGO.png` came down from 321KB to 90KB.
- The API answered 401 without a token, 200 with, 304 on a matching ETag, and carried no image bytes in the manifest.
- **Unpublishing a case study removed it from the payload** on the next request.
- hcs-web pulled it and rendered every page; **with this app killed and hcs-web restarted, every page still rendered, images included**, from its disk mirror. Deleting the mirror fell through to the seed arrays.

### Deploying
1. Grant the Mongo user `readWrite` + `dbAdmin` on `hcs-webdb` (above).
2. `MONGO_DBNAME_WEB` and `WEB_API_TOKEN` in `docker/app/compose.env` — `env_file:` vars need `docker compose up -d`, not `restart`.
3. Deploy, then check the log for the WEB connection opening and no `Unauthorized`.
4. `node scripts/seed-web-content.js --from ~/code/hcs-web` once.
5. Then the hcs-web side.

hcs-web is safe to deploy at any point: with no token or no API it serves its built-in seed content, which is what the site shows today. There is no window where the public site is broken.

## [6.26.0] - 2026-08-18

### Added
- **Seven KashFlow collections that hcs-sync has been mirroring hourly are now readable.** `journals`, `vatreturns`, `accountingperiods`, `countries`, `currencies`, `quotecategories` and `purchaseordercategories` were synced on every run and read by nothing. They were never *unreachable* — the generic list route is registered for every model in the namespace whether or not it has a config — but with no `listControllerConfig` entry they had no title, no field order, no hidden sync metadata, and above all **no `department`**, which is what puts a tile on a dashboard. So they existed for admins only, rendered raw, at URLs nothing linked to.

  Each is read-only (`deny: ['c','u','d']`) and on the finance dashboard, with the accountant granted `r,l`. KashFlow remains the system of record.

  **Surfacing one of these takes four declarations that do not share a key**, and the two path keys are the trap: `listRoutes.js` reads `pathOverride` for the route, `indexController.js` reads `listPath` for the tile link, neither falls back to the other, and both default to a naive `model + 's'`. An irregular plural therefore yields a tile pointing at `/countrys` while the route is `/countries`. `tests/listConfigPaths.test.js` pins route-equals-tile for **every** entry that earns a tile, not just the new ones.

- **`product` and `purchaseOrder` are deliberately left unconfigured**, and a test asserts it. Both return 0 rows from KashFlow on every run — this business uses neither the product catalogue nor purchase orders — so a tile would advertise a permanently empty page. The models and routes already exist if that changes.

### Fixed
- **The "OCR Documents" dashboard tile linked to a page that does not exist.** `OcrDocument` sets `pathOverride: '/paperless'`, which moves the route; the tile link comes from `listPath`, which was unset, so it fell back to `/OcrDocuments` — a path no router registers. The documents dashboard has been advertising a 404. This is the same shape as the 6.23.0 tile bug (dashboards advertising links that answer 403) and was missed for the same reason: the two halves are declared in different files under different names.

  Eight further entries (`employeeHoliday`, `holidayRequest`, `holidayDismissal`, `holidayCustom`, `OcrDocumentIngest`, `vehicleFuelLog`, `vehicleMileageLog`, `vehicleService`) had camelCase tile links against lowercased routes. Those worked, but only because Express routing is case-insensitive by default — a framework default nobody set on purpose. All now state the path explicitly.

- **`fieldOrder` orders columns but does not restrict them**, so every field not in `hideFields` was appended after it — the VAT returns table came out 22 columns wide, nine of them VAT boxes, and `countries` grew a stray KashFlow `Id`. All seven now set `strictOrder`, which makes `fieldOrder` definitive and stops a field KashFlow starts returning from arriving as an unannounced column (`PVABoxTextChangeFrom` did exactly that). The VAT return list is eight columns — Box 5, the net payable, being the one box worth a column — while the detail page still shows all 21 fields, via a `fieldOrder` in `CRUDControllerConfig`, which wins in `getMergedConfig`.

- **A filter type that silently filtered nothing.** `applyFilterParams` implements `boolean`, `select`, `daterange` and `numberrange`; anything else renders a control that never applies. The VAT return payment filter is a `select` over KashFlow's real values (`Paid`, `Unpaid`, `-`).

### Notes
Two things found while reading the synced data that are **not** fixed here, because both belong upstream in `@cappytech/hcs-schemas`:

- **The `journal` entity does not describe the payload KashFlow actually returns.** It declares `Id`, `Date`, `Description` and `Lines`; the list endpoint returns none of them (0 of 400 rows have `Id` or `Date`). The real fields are `Number`, `JournalName`, `JournalDate`, `Comment`, `TotalAmount` and friends, which survive only because the model is `strict: false`. **`Lines` — the nominal debit/credit pairs — is not synced at all**, existing only on the per-journal detail endpoint that hcs-sync never calls. Anything intending to reconcile a bank line against a journal needs that fetch added to hcs-sync first; note also that `LockedBankLines` is 0 on all 400 rows, so no journal in this ledger currently touches a bank line.
- **`accountingPeriod.IsLocked` does not exist.** 0 of 8 rows carry it. `IsCurrentPeriod` is the field that distinguishes the open period. A period-close check must derive "closed" from the dates and `IsCurrentPeriod`, not from `IsLocked`.

Dates in all three of these collections are stored as `"YYYY-MM-DDTHH:mm:ss"` **strings**, not `Date`s — the same cause as the `banktransactions.Date` migration (hcs-sync upserts through the native driver with `$literal` and never hits Mongoose casting). Sorting works, since that format is lexicographically chronological; date-range filters would not, so none are configured. `vatreturns.FileDate` carries the .NET sentinel `0001-01-01T00:00:00` for "never filed".

## [6.25.0] - 2026-08-18

### Added
- **`/help/api` now documents KashFlow's whole published surface, not just the curated quarter of it.** `scripts/generate-api-docs.mjs` reads IRIS KashFlow's Swagger 2.0 spec and emits `mongoose/config/apiDocsGenerated.js`; `apiDocsConfig.js` folds the two together. 213 hand-written operations across 28 groups, plus 492 generated ones across 65 — 705 in total, up from 213.

  **The generator only emits operations that are not already documented by hand**, so curated prose is never overwritten by spec text. That is why `apiDocsConfig.js` exports `handWrittenApiDocs` separately: the generator imports *that*, not the default export. Read the merged array instead and every generated operation looks covered, so the next run emits an empty file — `mergeGenerated()` copies rather than mutates for the same reason, and a test pins the invariant (`hand + generated === merged`).

  A generated group whose `tag` matches a hand-written one is appended into it rather than added alongside, or the sidebar would grow a second "Customer" section; hand-written operations therefore always sort first within a group, which is deliberate. Generated operations carry `generated: true` — that flag is how the page distinguishes curated wording from spec-derived wording.

  Re-run it after KashFlow ships new endpoints (`--spec kf.json` to work from a saved copy, `--dry` to report without writing); the diff shows exactly what they added.

  Three limits in the generator are tuned to what the view can actually render, not to the spec: request nesting stops at depth 3 because `renderFieldTableHtml` indents with `pl-{4*depth}` and only those classes are in the build; responses flatten at depth 2 because the view renders them flat; and tables cap at 60 rows, since a few KashFlow models run past 300 properties and stop being documentation. Spec descriptions are stripped of HTML because the view interpolates them unescaped.

### Fixed
- **Three hand-written endpoints were documented at paths that do not exist.** `POST /suppliers/suggestedcode` was listed as `GET`; the zero-rated VAT report was listed at `/reports/vat/zeroquoted` rather than `/reports/vat/zerorated`. Found by generating from the spec and reconciling — the generator refuses to emit a duplicate, so a hand-written entry that matches nothing in the spec surfaces as an operation that got generated anyway.

- **A product is addressed by `(nominalCode, code)`, not by a bare id.** Get, update and delete were all documented as `/products/{id}`. The same product code can exist under more than one nominal, which is why the spec keys on both. Noted on the operation that hcs-sync's client calls `/products/${id}`, which is not in the published spec at all.

- **Nested API-doc field tables rendered with no indent.** `renderFieldTableHtml` builds `pl-${depth * 4}` in `mongoose/controllers/helpController.js`, and controllers are not in Tailwind's `content` globs, so `pl-8` and `pl-12` were purged from the build — every second- and third-level request field sat flush against the first. Both are now in the static safelist.

### Changed
- The three destructive KashFlow endpoints (`PUT /bankaccounts/{id}/transactionlist`, `POST /bankaccounts/assign-transaction-to-new-entity`, and the batch assign) now say in their notes that hcs-sync deliberately ships no wrapper for them, and that the absence is what keeps KashFlow the system of record. The rule was only recorded outside the codebase; anyone reading the API docs to build an integration is exactly who needed to see it.

## [6.24.0] - 2026-08-07

### Added
- **Accountants can open the daily and weekly attendance views.** Payroll is an `admin, accountant` department whose dashboard linked to `/daily` and `/weekly`, but those routes admitted only `admin, employee, subcontractor` — so an accountant could not open the attendance that running payroll depends on. 6.23.0 hid the broken tiles; this grants the access they were advertising.

  Granted deliberately and unscoped (`attendance: 'r,l'`, not `:own`): a payroll run reads the whole period, not the accountant's own records. The weekly controller already treated `accountant` as payroll-privileged when deciding whether to strip pay figures — `!["admin", "accountant"].includes(role)` — so the intent was there all along and only the route guard had never caught up. Changed in all three places that have to agree: `roleModelAccess`, the two `ensureRoles` guards, and `routeAccess`.

### Fixed
- **The attendance controller treated "denied" and "unrestricted" as the same thing.** `scopeQuery` returns `null` when a role may not read a model at all and `{}` when it may read all of it — opposite outcomes. Both the daily filter (`if (!filter || Object.keys(filter).length === 0) return records`) and the weekly scoping block (`if (filter && Object.keys(filter).length > 0)`) fell through to *no filtering* on `null`, so a denial produced exactly the output of unrestricted access.

  Latent rather than live: every role that could reach these routes already held an attendance grant, so the `null` branch was unreachable. That was a property of the route guard, not of the scoping — and this release widens that guard, which is precisely when it would have started returning every employee's attendance to a role the permission system had just refused. Fixed first, then the widening applied on top.

## [6.23.0] - 2026-08-07

### Fixed
- **`Gov-Client-Timezone` sent `UTC+697:00` to HMRC between 00:00 and 01:00 BST.** `_londonOffset()` formatted the current time in `Europe/London` and `UTC` using `'en-GB'` — `DD/MM/YYYY` — then fed both strings back to `new Date()`, which reads them as `MM/DD/YYYY`. Both sides misparsed *identically* for most of the day, so the subtraction came out right and the fault stayed invisible.

  Between midnight and 01:00 BST the two zones fall on different dates. At 00:01 on 7 August, London formatted as `07/08/2026` (read as 8 July) and UTC as `06/08/2026` (read as 8 June) — 30 days apart, i.e. `UTC+697:00`, sent as a fraud-prevention header on any RTI submission made in that hour. Past the 12th of a month the same round-trip yields `Invalid Date` and `UTCNaN:NaN` instead.

  Now asks `Intl` for the offset directly via `timeZoneName: 'longOffset'`. Verified across midsummer, midwinter, both DST transitions, the 00:xx window in each direction, and a day-of-month past 12. The existing test was correct all along — it simply had a one-hour-a-day window in which to catch this, and happened to run inside it.

- **Dashboard tiles ignored role entirely.** `rbac.canAccess` returns `{ allowed, ownOnly }`; every consumer destructures `.allowed` except the two filters in `indexController`, which used the bare return value. An object is always truthy, so both filters passed for every role and every model — a department showed its whole tile list to anyone who could open it. Never a permission bypass, since the list and CRUD routes carry their own guards, but the dashboards advertised links that answer 403.

- **Custom tiles are now filtered by the route they point at.** They were filtered by department alone, so any department wider than the pages inside it advertised 403s. Two were live: a subcontractor was shown *CIS Dashboard* and *Edit CIS Details*, and *Edit CIS Details* was also shown to accountant and hmrc despite being admin-only. The check derives from `routeAccess` rather than a per-tile role list, so it cannot drift from the guard it describes; external links and paths with no entry fall back to department membership, both meaning "routeAccess has no opinion".

### Changed
- **`routeAccess` now covers the ten `/overview/*` pages.** They were guarded only by `ensureRole*` in `overviewRoutes.js` with no entry in the registry that claims to be the single source of truth — so `matchRoutePattern` returned nothing and tiles pointing at them could not be role-filtered at all. Every entry mirrors the guard already on its route, so nothing gains or loses access. Deliberately not a blanket `/overview`: `/overview/finance` and `/overview/payroll` are wider than the other eight, and longest-prefix matching would have hidden that.

- **Dashboard filing.** Users moves from HR to Admin — HR manages *employees*, this manages *login accounts*, and every route behind it was already `ensureRole:admin` while the landing page's own admin overview is captioned "Users, roles & 2FA". Attendances gains the Attendance department alongside Management. The duplicate `AdminSettings` tile is removed (byte-for-byte identical to `UserSettings`, same `/user/account` link), and Notification Settings is under User only — an admin's own password is not an admin tool. The Users list gains an **Auditor** tab for the role added in 6.22.0.

  Holiday Overview, Holiday Requests and the `holidayRequest` list stay in **both** HR and Management: approving holiday is a management job and administering it is an HR job. A tile belongs wherever the work happens, so the same tool in two departments is the system working rather than duplication to tidy away.

### Note
Two gaps are now visible rather than fixed, both instances of permissions having been dropped down route by route from an originally admin-only default while the department gates stayed put:

- Payroll is `admin, accountant`, but `/daily` and `/weekly` admit only `admin, employee, subcontractor` — so an accountant cannot open the attendance that running payroll needs. The tiles are hidden rather than 403ing; widening the route is an access decision.
- Five department gates are narrower than the routes inside them (`maintenance`, `human-resources`, `management`, `payroll`, `finance`). `session` and `meta` are **not** among them: both carry `deny: ['c','r','u','d','l']` because they hold auth tokens, CSRF state and TOTP data, and are hidden on purpose.

## [6.22.0] - 2026-08-06

### Added
- **A read-only bank reconciliation portal for an external accountant, at `/accountant`.** Seven pages — overview, per-account ledger, single line, statements, one statement, queries, signed periods — all reading through the same services `/bank` uses, so the two views of the data cannot drift apart.

  It is a **separate surface rather than `/bank` with its buttons hidden**, because read-only had to be a fact about the routing table rather than a claim about the templates. `accountantRoutes.js` registers no `POST`, `PUT`, `PATCH` or `DELETE` at all; `tests/accountantRoutes.test.js` fails the build if one appears, and separately asserts the controller calls no write method.

  The ordering is deliberately **statement-first**. The house method is to reconcile from a printed statement, writing the KashFlow number beside each line; the portal leads with statements and the statement page carries a "KashFlow no." column that is the on-screen form of that annotation, with a print stylesheet so it prints as the same marked-up sheet. Leading with KashFlow's own ledger would put the screen in the opposite order from the work.

  Two smaller differences from `/bank`, both deliberate. The ledger defaults to **all lines, not `outstanding`** — "awaiting review" is a positive filter on holding a proposal, so it hides every line nothing has explained, which is what an accountant most wants to see. And the line page shows **the other half of an internal transfer**, which appears once on a statement but as two ledger lines under one KashFlow number.

- **New `auditor` role: external, read-only.** It has **no `roleModelAccess` entry at all** — that absence is what keeps it off every generic CRUD route in the app — and `routeAccess` maps it to `/accountant` only. `matchRoutePattern` takes the longest matching prefix, so a request to `/bank` matches the more specific `/bank` pattern and is refused for auditors by the global `ensureRouteAccess` middleware before any route guard runs. The write half of the module is unreachable by routing.

  The portal gets **its own department** rather than widening `finance`: `ensureDepartment('finance')` would also have handed an external login the finance dashboard and every KashFlow-synced tile on it. `admin` and `accountant` can open the portal too — one nobody in-house can see is one nobody in-house can support.

### Changed
- `REQUIRE_2FA_ROLES` now defaults to `admin,accountant,auditor`. `auditor` is the one role issued to somebody outside the company, reaching a public hostname; leaving it out would have made the least-trusted account the only one without a second factor.

## [6.21.2] - 2026-08-06

### Fixed
- **The test runner was silently discarding up to 49 tests per run.** `scripts/run-tests.js` passed `--test-force-exit`, which brings the process down as soon as the runner believes it is finished — racing the slower test files still reporting their results. Those tests were **dropped, not failed**, so the run reported success either way. The visible symptom was a test count wandering between 1,037 and 1,086 across runs, which read like harmless flakiness; it meant a regression in the affected files could never surface. `tests/bankViews.test.js` (39 tests) was the usual casualty, and is perfectly deterministic in isolation.

  The flag is normally a workaround for a leaked handle keeping the process alive. There is no such handle here — without it the suite exits 0 on its own in ~1.6s, and five consecutive runs report exactly **1086 passed**. Verified on Node 20 and Node 24 (CI's version).

### Changed
- **CI now installs dependencies and runs the tests.** `npm test` was commented out in `.github/workflows/ci.yml` and there was no `npm ci` step at all, so this repo's tests had **never run in CI** — every image was published on the strength of a local run. Both steps now run before the image is built, because the box deploys from `:latest` and a failing suite must not reach that tag.

  Enabling this depended on the fix above: enforcing a suite whose own count moved by 49 between runs would have produced exactly the kind of unexplained red build that gets commented out again.

## [6.21.1] - 2026-08-06

### Added
- **The build fails when the `hcs-schemas` pin is stale.** `npm ci` installs the commit pinned in `package-lock.json`, so merging hcs-schemas to its default branch does not update this repo. That step has now been missed twice, both times publishing an image built against the wrong schema — most recently 6.21.0 itself, pinned to schemas 2.1.0 whose `bankTransaction` still declared the unique `Id` index that release exists to replace. Deploying it would have recreated the index hcs-sync 0.11.0's migration removes.

  `scripts/check-schemas-version.js` compares the installed version against `requiredSchemasVersion` in package.json and fails with the exact fix command. It runs in the **Dockerfile builder stage**, not the workflow: CI has no `npm ci` step of its own, and this way it guards the exact image being published, before it can reach `:latest`. Verified by building with a deliberately stale requirement — exit 1, no image.

### Changed
- `bank-stranded-lines` logs when it acts. The scheduler keeps `lastResult` for `/admin/jobs` but logs nothing on success, and this job soft-deletes rows and rewrites match lines; that belongs somewhere more durable than a UI panel. Silent on a no-op, which is its normal state.

### Note
`npm test` is commented out in `.github/workflows/ci.yml` and there is no install step, so this repo's 1,076 tests **do not run in CI**. Unchanged here, but worth fixing.

## [6.21.0] - 2026-08-05

Requires **hcs-schemas 3.0.0** and pairs with **hcs-sync 0.11.0**. A bank line is now identified by *(account, KashFlow Id)* rather than Id alone, throughout `/bank`.

### Fixed
- **A bank line is two things when it is an internal transfer, and `/bank` treated it as one.** KashFlow returns a transfer between two company accounts in **both** accounts' feeds — each rendered from that account's point of view, `PaidIn`/`PaidOut` swapped, `Balance` being that account's running balance, `Type` naming the *other* account — and the mirror's unique index on `Id` merged the two into a single document. hcs-schemas 3.0.0 stores both halves; everything here stops assuming an Id resolves to one line.

  On the live database that merge had been costing 422 documents rewritten twice per hourly sync, and 483 lines fetched under the main trading account (611594) stored under a counterparty account instead — absent from its ledger, so the account with the largest outstanding balance could not reconcile.

  `bankTransferService` is the clearest casualty: it exists to pair the two halves of a transfer, and its own header describes them correctly ("appears twice — once leaving one account, once arriving in another"), but the merge destroyed the pairs before it ran. It recorded finding 22 candidate pairs across 2,547 unlinked lines and called transfers "rare in this dataset". They are not rare; they were being deleted.

### Changed
- **`bankLineKey(line)`** — `"<AccountId>:<Id>"`, the same materialised-composite device `bankReconciliation.ReconKey` already uses. Every place that identifies, claims, or de-duplicates a bank line now keys on it.
- **`bankMatch.bankLines[]` carries `bankAccountId` and `bankLineKey`**, and `statementLine` carries `matchedBankAccountId`. The `confirmed_bankline_unique` index moves to `bankLines.bankLineKey`: keyed on `bankTransactionId`, a confirmed match on one account's half would have blocked the other account's half from ever being matched, though it is a separate ledger line that may settle something else entirely. `findConflicts()` — the write-time guard that exists because that index cannot be relied on alone — moves with it.
- **`claimedLines()`** replaces eight hand-rolled `distinct('bankLines.bankTransactionId')` claimed-sets. Claiming used to be expressible as `Id: { $nin: [...] }`; it no longer is, because excluding by Id hides the *other* half the moment either is matched. It returns a query fragment excluding only Ids whose every live half is claimed, plus the key set for an exact filter afterwards. That preserves the property the `$nin` was there for in the first place — `limit` must not be spent on already-processed rows, the bug that capped the first production run at exactly 5,000 suggestions — because the only rows surviving the query-side exclusion are half-claimed transfers, which *are* still worth processing.
- **`findTransferPairs()` keys its `used` set on the composite.** The two halves of a transfer share an Id, so an Id-keyed `used` set would mark both spent the moment either was taken — dropping every genuine pair, precisely as the service started being able to see them.
- **The worklist derives its state filter from keys, then narrows to ids.** It is always scoped to one account, and within one account an Id is unique again, so the id list is exact. Note a `distinct` filtered on `bankLines.bankAccountId` would *not* work: the filter selects whole match documents, so a match spanning two accounts contributes both of its ids.
- **`GET /bank/lines/:bankTransactionId` → `GET /bank/lines/:bankAccountId/:bankTransactionId`.** The account is part of the line's identity; without it the lookup returned an arbitrary half. All nine links across `account.ejs`, `exceptions.ejs` and `statementReview.ejs` updated.

### Added
- **`scripts/backfill-bank-line-keys.js`** — stamps `bankAccountId`/`bankLineKey` onto all 13,176 existing `bankmatches` lines and onto `statementlines`. **Must run before hcs-sync 0.11.0 deploys**: it reads each match's account off the single document that Id still resolves to, and once both halves exist nothing records which one a pre-existing match meant. It refuses to run if any Id already has two documents, rather than guessing. Idempotent, `--dry-run` supported, writes through the native driver so a migration does not appear in the audit log as a decision.
- **`bank-stranded-lines`** (6-hourly, `/admin/jobs`) — retires the rows the re-key leaves behind. 105 bank lines are stored under an account KashFlow no longer lists: that `AccountId` names the account a transaction was *entered against*, not the ledger it belongs to, and those rows still arrived inside a listed account's feed. From hcs-sync 0.11.0 each is rewritten under the account whose feed returns it, and the original strands — no feed writes to it, and the soft-delete sweep cannot reach it either, since the sweep is scoped `{ AccountId: accountId, … }` and no listed account matches. Left alone it would sit in the worklist forever as a duplicate of the line that replaced it, with 37 matches pointing at a row nothing maintains.

  A job rather than a migration script, because it is idempotent and self-healing: it only ever acts where a replacement genuinely exists, so it is a no-op before the sync re-keys and a no-op forever after it has caught up, and nobody has to run it at exactly the right moment.

  Three guards, all tested: a stranded row with **no** replacement is left untouched (a line on an archived account is real history, not debris); an Id present on **two** listed accounts is skipped rather than guessed at (that is a transfer — both halves are real, and neither replaces a third row); and an **empty** account list does nothing at all, since failing closed is the only safe reading when the alternative retires the whole collection. Rows are soft-deleted with a `supersededBy` key, never removed.
- Tests for the composite key, `claimedLines()`'s under-exclusion, and — the one that would have caught the original bug — `findTransferPairs()` pairing two halves that share a KashFlow Id.

## [6.20.2] - 2026-08-04

Restores printf-style logging, which has never worked.

### Fixed
- **Every `logger.info('… %s', value)` call logged the placeholder verbatim and discarded the argument.** winston only interpolates `%s`/`%d` when `format.splat()` is in the format chain, and `services/loggerService.js` combined `timestamp()` with `json()` and nothing else. So the 12 printf-style call sites across the app — 9 of them in `ssoController.js` — have been writing `invalid credentials for "%s"` to the log with no username attached, for as long as the logger has existed. This is not cosmetic: a failed hcs-sync SSO login recorded *which endpoint* rejected the attempt but never *whose account*, so a locked-out user could only be identified by scanning the users collection for a non-zero `loginAttempts`. `splat()` now sits between `timestamp()` and `json()`, which fixes all 12 sites at once. It has to precede any format that consumes `message` — putting it after `json()` would silently do nothing, which is the failure mode being fixed.

### Security
- **`logger.sanitize` had no callers.** It strips newlines and control characters to stop a user-controlled value forging a second log line, and it was written for exactly this interpolation — but since interpolation never happened, nothing was ever injectable and the helper was never wired up. Turning `splat()` on makes those arguments land in the log for the first time, so the one attacker-controlled site is now sanitised: `ssoController.js` logs the `username` straight off the SSO request body. The other 11 sites interpolate an `err.message` or a `user.username` already loaded from the database and are left as they are.

### Added
- `tests/loggerService.test.js` — 7 cases. Interpolation of a single `%s`, of mixed `%d`/`%s`, and the no-placeholder-with-meta case that must stay untouched; then sanitising: newline stripping against a forged-log-line payload, control characters and the length cap, nullish input, and reachability via the default export. The two interpolation cases fail against the unfixed logger; the no-placeholder case passes either way, since it is guarding against a regression from `splat()` rather than the bug itself.

## [6.20.1] - 2026-08-04

### Changed
- **"Confirm selected" now sits above the worklist table rather than below it.** With 50 rows a page it was off-screen at the point you had finished ticking, so every batch ended with a scroll back down.

## [6.20.0] - 2026-08-04

### Added
- **Bank statements are now ingested from Paperless.** Statements emailed to `bank.statements@heroncs.co.uk` are filed by a Paperless mail rule with document type `Bank Statement` and tag `bank-statement`; `bankStatementIngestService` reads their OCR text, parses it, and writes the outcome back as `bank-statement/parsed`, `/needs-review` or `/failed`. Runs six-hourly as `bank-statement-grab`, or on demand from **Fetch from Paperless** on `/bank/statements`.

  Everything lands in the same `statementImport` / `statementLine` models the CSV/OFX upload uses, so three-way matching and the exceptions page work identically whichever route a line took.

  Three decisions worth keeping:
  - **Documents are selected by tag id, never by a `tag:` search string.** A pre-existing `statements` tag holds 33 *supplier* statements of account — a different document that happens to share a word — and an id cannot be renamed into matching it.
  - **The outcome tag is merged, not replaced.** Replacing would drop `bank-statement` and make the document invisible to the next run.
  - **An account is never guessed.** Resolution is the `Bank Account ID` custom field, then a correspondent-id map, then nothing — a statement attributed to the wrong account produces a confidently wrong reconciliation, so an unresolvable one is held for a human and tagged `needs-review`.

  Idempotent on two levels: a document whose OCR text is unchanged is skipped outright, and `importStatement` no-ops on an unchanged source hash.

- `listDocuments` in the Paperless client accepts `tagsIdAll` and `fields`.

## [6.19.3] - 2026-08-04

### Fixed
- **"Generate suggestions" reported four zeros when there was simply nothing left to do**, which reads as total failure. It only ever showed what that run *added*, and the six-hourly jobs normally get there first — so the usual outcome was `0 from KashFlow links, 0 transfers, 0 inter-account movements, 0 from rules`. It now reports the resulting state ("13,174 bank lines now have a suggestion; 255 need a rule or a decision of their own") and says plainly when there is nothing new.

## [6.19.2] - 2026-08-04

### Fixed
- **Every `/bank` page with a date on it returned a 500.** The views called `slimDateTime(date, true)`, but the signature is `(dateString, options = [], timezone)` and it calls `options.includes(...)` — which a boolean does not have. The default already produces `dd/MM/yyyy`, so the second argument was wrong *and* unnecessary; all 17 calls are removed.

  The view tests missed it because they stubbed `slimDateTime` with a one-argument fake, which silently ignored the bad second argument. They now use the **real** `dateService` and `currencyService`, and a new assertion rejects any boolean passed as options. Reintroducing the bug fails five tests with the same error production gave.

  All 22 occurrences were in the bank views, across 17 lines — several lines carried two calls. A repo-wide check confirms no other caller passes a boolean; everything else correctly uses `['displayFormat']`, `['includeTime']` or the default.

## [6.19.1] - 2026-08-04

### Fixed
- **Suggestion generation stalled once it hit its row limit.** All four generators fetched the newest `limit` bank lines and *then* filtered out ones already carrying a match. After the first run every one of those rows was claimed, so each subsequent run re-read the same set and created nothing — the older backlog was never reached. Caught on the first production run: 13,429 lines, a 5,000 limit, and exactly 5,000 suggestions that would never have grown. Claimed ids are now excluded in the query, so the limit applies to unprocessed rows. Affects `generateSuggestions`, `applyRules`, `detectTransfers` and `detectAccountNamedMovements`.

## [6.19.0] - 2026-08-04

Bank reconciliation. Nobody was reconciling the bank: 459 of 13,429 transactions were marked reconciled in KashFlow (3.4%), and on the main trading account 7,470 of 7,908 lines were outstanding going back to 2016. There was no view anywhere in the app of bank accounts, balances, or which payments had been accounted for.

**KashFlow is never written to.** It stays the system of record; the app holds its own account of what has been reconciled and who said so. The two destructive KashFlow endpoints (`PUT /bankaccounts/{id}/transactionlist` and `POST /bankaccounts/assign-transaction-to-new-entity`, both of which delete the source transaction) have no client wrapper in hcs-sync at all — their absence is the enforcement mechanism.

97.9% of all bank lines now arrive with a suggestion for review.

### Added
- **`/bank`** — accounts with reconciliation progress, and a one-button sweep that runs every detector in order.
- **`/bank/accounts/:id`** — the worklist. Filter by state, kind, date range and free text; open a line; or tick many and confirm them in a single action. Bulk confirm is the point: 12,991 outstanding lines were never going to be reviewed one modal at a time. Each selected line is still validated individually, and one failure reports itself without abandoning the batch.
- **`/bank/lines/:id`** — one line, its resolution, its allocations (editable before confirming) and its history.
- **`/bank/rules`** — accountant-authored rules for lines that settle no document, with a preview that reports what a rule would claim before it is turned on, and a set of starter rules.
- **`/bank/statements`** — import a CSV or OFX statement and review what was read from it.
- **`/bank/signoff`** — close a period per account, with variance against the statement balance.
- **`/bank/exceptions`** — six sections of what needs a human.

- **Link resolution.** 81% of bank lines already carry KashFlow's own link to the document they settle, via `EntityName` + `ResourceNumber`. `bankLinkService` resolves all four shapes: direct purchase/invoice, batch payments fanning out to every document a batch settled, and journals. Measured against a copy of the live database, **10,882 of 10,882 linked lines resolve and all 10,870 allocations agree on amount**. `scripts/verify-bank-links.js` is the harness (read-only, developer-only, not wired into the app).
- **Rules engine** for the 2,547 lines that settle nothing. These are not unmatched purchases waiting to be found — they are postings to nominal accounts, and KashFlow already names the nominal in `Type`: only 47 distinct values, the top 20 covering 92.5%. From those 2,547 lines: 1,861 matched by rule, 409 inter-account movements, 22 paired transfers — **2,292 covered (90%)**, the rest left for a human or a rule of their own.
- **Inter-account movements are detected, not seeded.** KashFlow writes the counterparty account's *name* into `Type` for a movement between two of our own accounts. Compared against the live account list rather than hardcoded, so a new account is recognised without a code change. Recorded as one-sided on purpose: money-in rows outnumber money-out roughly thirty to one, so pairing them like a true transfer would misrepresent what is there.
- **Statement import** (CSV/OFX now; Paperless when its mail rule exists). `statementParserService` is pure and testable against fixtures. **The balance chain is the safety mechanism**: every UK statement carries a running balance, so `balance[n-1] + amount[n] === balance[n]` is asserted down the page, plus opening + movement === closing. If it does not hold the parse is wrong, the import is marked `needs-review`, and **none of its lines are trusted**. OCR can transpose a digit and produce a perfectly plausible line; this is what makes that detectable. OFX carries no running balance, so an OFX import can never reach `parsed` — it is trusted by the reviewer, not the parser.
- **Three-way matching** — statement line ↔ bank transaction ↔ document. The finding worth acting on is a statement line with no KashFlow transaction: money that moved and was never booked, which reconciling KashFlow against itself cannot find. Only balance-verified statements are used, and gaps are reported only inside periods a statement actually covers — otherwise every transaction outside the imported range reads as missing and the report is noise.
- Five background jobs: `bank-link-resolve`, `bank-rule-apply`, `bank-statement-reconcile`, and the existing sweep. All idempotent — `bankMatch` is INTERNAL so `auditPlugin` records every write, and a job rewriting the same suggestions each run would bury the audit log.
- RoPA activity **A7**. Bank narrative is personal data: individual payee names, wage transfers and subcontractor payments, including people who appear nowhere else in the system.

### Fixed
- **Document types were matched by literal name**, so renaming one in Paperless silently broke three queries — `attendanceService.fetchStatementsForWeek`, `documentsOverviewService.KF_ELIGIBLE_MATCH` and the unlinked-docs query in `paperlessController`. None of them error; they match nothing and return empty. The breakage had not surfaced only because hcs-app caches `documentType.name` and all 814 cached documents still held the pre-rename names — it would have appeared gradually as the grab refreshed them. Now resolved by id (what Paperless uses as its key, and what survives a rename) through `mongoose/config/paperlessTypesConfig.js`, falling back to any known past or present name.
- **Tags were matched by literal name** in the same way — the `NOT_FOR_KASHFLOW` exclusions, the `manually added to kashflow` exclusion, the `added` requirement, and the duplicate-send lock's "the only tag is `added`" check. Now resolved by tag id through `mongoose/config/paperlessTagsConfig.js`, with a `res.locals.hasTag` helper for views. Note the live tag is `data entry done` with spaces while the code has always said `data-entry-done`; that one was safe (its filter uses a separator-tolerant regex) and both spellings are now registered.

### Notes
- Requires `@cappytech/hcs-schemas` ≥ 2.1.0. Invoice `PaymentLines` become a typed sub-document; `invoice.fields.PaymentLines` deliberately stays `[{}]` there so a consumer that only spreads `...invoice.fields` keeps working.
- **A statement's account is never parsed out of a correspondent's name.** Names carry the KashFlow id by convention but nothing validates them — the live `Petty Cash - 5714888` has an extra digit, and parsing it would have resolved to an account that does not exist. Resolution is the `Bank Account ID` custom field, then a correspondent-id map, then nothing.
- **No document-scoring matcher.** It was planned, and the data says it would find nothing: against the properly-computed unsettled set (1,333 purchases, 108 invoices genuinely unreferenced by any bank line), exactly **one** of the 2,547 unlinked lines has an exact-amount candidate within a week, and it is a coincidence. Relaxing to ±5% over 60 days reaches 29%, which is the false-positive explosion rather than a signal. Left out rather than shipped as noise.
- Money is compared in integer pence throughout. `Math.abs(100 - 100.01)` is `0.010000000000005`, so a float comparison rejects an exact penny.

## [6.18.0] - 2026-07-31

Makes every outgoing email a responsive HTML email. They were not merely unstyled for mobile — they were structurally incapable of it.

### Fixed
- **Emails had no `<html>` or `<head>` at all.** Every message was a bare `<div style="max-width:600px">` fragment handed straight to nodemailer. No `<head>` means no `<style>`, and no `<style>` means **no media queries** — nothing could respond to screen width under any circumstances. `services/emailLayout.js` now supplies a real document and every email is delivered inside it.
- **No `<meta name="viewport">`**, so mobile clients chose their own scale and the recipient pinch-zoomed to read a notification.
- **`max-width` on a `<div>` does nothing in Outlook for Windows**, which renders through Word. The body stretched the full width of the window. Centring is now a table plus an MSO conditional fixed-width table, which Word does honour.
- **The action buttons collapsed in Outlook.** They were an inline `<a>` carrying `padding` and `background-color` — both ignored by Word — so "Verify Email" and "Reset Password" arrived as bare underlined text. They are now the standard bulletproof construction: background on the `<td>`, padding on the `<a>`.
- **The KashFlow "below income target" alert was a five-column currency table** with no mobile handling, unreadable on a phone. It goes through `emailLayout.dataTable`, which stays a table on desktop and becomes one labelled card per project below 600px.
- `tests/emailNotifications.test.js` — the "queues a subscribed system notification" case threw instead of asserting, because signing an unsubscribe token needs a server secret the test never set. Unrelated to this work, but it was the only red test in the suite.

### Added
- **`services/emailLayout.js`** — the responsive shell and the primitives built on it (`button`, `buttonRow`, `dataTable`, `note`, `link`, plus `escapeHtml`/`safeUrl` moved here so `emailService` can use them without importing the notification service). The document carries a viewport meta, a `<style>` block with a 600px breakpoint, `color-scheme` and a `prefers-color-scheme: dark` block, and Outlook conditionals. Below 600px the container goes fluid, outer gutters shrink, buttons become full-width tap targets, and data tables stack into labelled rows.
- **Every style is inline *as well as* in the stylesheet.** Gmail's web client keeps `<style>` in the head (so the media queries work) but plenty of clients strip it, so the inline styles carry the desktop rendering on their own and the classes only ever *override* for small screens. Do not move a style that matters into the stylesheet alone.
- **Preheader support** — the hidden line clients show beside the subject in the inbox list. Without one they scrape whatever visible text comes first, which for a branded email is the header or an image alt.
- `tests/emailLayout.test.js` — 38 cases covering the document structure, the breakpoint and dark-mode blocks, the Outlook conditionals, button escaping and URL sanitising, the stacking data table, preheader hiding/escaping, and `isDocument` round-tripping.

### Changed
- `emailService.sendMail` is now the guaranteed wrapping point: any caller's fragment gets the responsive document, and anything already a full document is left alone. `notificationService.enqueue` wraps the assembled email itself so the unsubscribe and automated-message footers sit *below* the card rather than inside it; the wrap is idempotent, so it is not applied twice.
- The email-type preview (`renderPreviewDocument`) renders through the same shell, so previewing now shows the real responsive behaviour. `PREVIEW_CSP` already allowed `'unsafe-inline'` styles and needed no change.
- Notification headings are `<h1>` rather than `<h2>`, and the KashFlow alert's indigo links now match the app's emerald.

## [6.17.2] - 2026-07-31

### Fixed
- **The password reset 2FA forms asked for the one-time code first, so it could expire before the form was submitted.** `verify-totp-reset.ejs` and `verify-sms-otp.ejs` both put the code field at the top, above the new password and confirm-password fields. An authenticator code lives 30 seconds; a user reading it off their phone, then typing a password twice, then finding the button, can easily post a code that has already rolled. `verifyTOTP` allows a ±1 step window, which absorbs clock skew, not a slow form. The code is now the last field before submit on both views, the passwords come first (with `autofocus` on the new password), and the intro copy leads with the password step. This matches `login.ejs`, which has always asked for the password before the 2FA code.
- **A rejected code also cost the user both passwords.** Both verification handlers redirect on failure, which clears the whole form — so an expired code meant retyping the new password and the confirmation as well, against a fresh 30-second clock. The two password fields now survive one failed attempt (`services/passwordResetDraft.js`) and the form comes back filled in, with focus moved to the code field so the retry is a single entry. A password rejected by the HIBP breach check is deliberately *not* carried back: it needs replacing, not editing.

### Added
- `services/passwordResetDraft.js` — holds the carried-over password for exactly one redirect. Scoped tightly on purpose, since it is a plaintext password in session state: it lives **inside** `req.session.passwordResetPending`, so every existing teardown of the reset flow (success, "start over", session expiry) already removes it; `take()` is single-use, so re-visiting the page starts blank; a 5-minute TTL covers a redirect that is never followed; and a `dropOnLeave` middleware discards it the moment the browser navigates to any page outside the reset flow. Only top-level navigations count as leaving — the page's own assets, service worker and favicon do not. Sessions are stored via connect-mongo with `crypto.secret` set, so the draft is encrypted at rest.
- `tests/resetOtpFieldOrder.test.js` — asserts the code field follows both password fields and precedes the submit button on both reset views, keeps `autocomplete="one-time-code"`, repopulates through escaped (`<%=`) interpolation only, and pins the same order on the login form.
- `tests/passwordResetDraft.test.js` — round trip, single-use, TTL expiry, teardown with the parent flow, and the navigation rules for `dropOnLeave` (22 cases).

## [6.17.1] - 2026-07-30

### Security
- **Pinned `quill` back to 2.0.2** ([GHSA-v3m3-f69x-jf25](https://github.com/advisories/GHSA-v3m3-f69x-jf25) — XSS via the HTML export feature, affects exactly 2.0.3, no patched release). 6.16.0 vendored Quill from the CDN and pinned 2.0.3, a version bump the app never asked for; 2.0.2 is what it had been loading all along and is unaffected. Practical exposure was low — the advisory targets `getSemanticHTML()`, which this app does not call — but there is no reason to carry it. `npm audit` is now clean.

## [6.17.0] - 2026-07-30

### Security
- **Uploaded documents were publicly downloadable.** `fileController.getBaseDir()` wrote every upload into `public/<model>/`, and `services/authService.js` listed `/resources/` in `PUBLIC_PREFIXES` — so `isPublicPath()` returned true for it and the `ensureAuthenticated` guard on the `/resources` static mount in `app.js` never gated anything. Any document attached to any record (CIS, HR, payroll, project) could be fetched by anyone with the URL, no session required. Confirmed live before the fix. The store now lives outside `public/` (`services/fileStorage.js`, `FILE_STORAGE_DIR`) and is reachable only through the authenticated file routes. `PUBLIC_PREFIXES` is narrowed to the four static asset subtrees the logged-out login and setup pages actually need.
- **File routes now authorise against the parent record instead of a flat role check.** They were gated on `ensureRole("admin")`, which said nothing about whether the caller may see the record a document hangs off. `services/ensureCanAccessRecord.js` reuses the existing RBAC primitives — `rbac.canAccess(role, model, op)` for model access and `rbac.getOwnershipConfig()` for own-only roles — and loads the parent record through that ownership filter; if it does not come back, the request 404s (not 403, which would confirm the record exists). Reading a document needs `r` on the model, adding or removing one needs `u`. Admin keeps its existing bypass.
- Added path-traversal backstops in `resolveFilePath()` for the view, download, delete and upload paths.

### Fixed
- **Uploads did not survive a deploy.** multer's `dest: "uploads/"` was relative, resolving against the process working directory, and the final store sat in the container's writable layer with no volume behind it. With `pull_policy: always`, every deploy destroyed everything uploaded since the last one. Both the temp dir and the store are now absolute and under `FILE_STORAGE_DIR`, which must be mounted. **Deploy note: `docker-compose.yml` needs a volume at that path — the existing `./uploads:/uploads` bind pointed at a path nothing uses and can be replaced.**
- Model directory names are now lowercased on both the write and read paths. Uploads went to `public/<model>/` while `viewFile` built URLs with a capitalised name — different paths on a case-sensitive filesystem.
- multer's temp dir now shares a root with the destination, so the `fs.rename` into place cannot fail with `EXDEV`.

### Removed
- `public/Project/a7430e9e-…/` — two real client files (a photo and a Word document) committed in `515833e1` (2025-07-18) and baked into every image since. They remain in git history; purging that requires a history rewrite and force-push, which has not been done.

## [6.16.0] - 2026-07-30

Makes the app genuinely installable and usable on a phone. The PWA scaffolding has been in the repo for a long time but has never done anything; this wires it up and fixes the mobile navigation.

### Fixed
- **Alpine.js was never loading.** The layout pulled `alpinejs@3.x.x/dist/alpine-csp.min.js` from jsDelivr — a path that returns **404** — so every Alpine-driven component in the app has been silently dead. Alpine's CSP build moved to its own package (`@alpinejs/csp`) at 3.15; it is now installed, pinned and self-hosted.
- **The service worker controlled nothing.** It was registered from `/resources/js/service-worker.js`, and a worker's scope is the path it is served from, so its scope was `/resources/js/` — it could never intercept `/`, `/cis`, `/payroll` or any real page. Now served and registered from `/service-worker.js`.
- **The manifest and worker sat behind `ensureAuthenticated`.** Both redirected to the login page for logged-out visitors, which is precisely when the browser evaluates installability. Both are now served from unauthenticated routes, along with `/resources/images` and `/resources/vendor` (branding and vendored libraries, needed by the login and setup pages).
- **The manifest could not trigger an install prompt.** Icons were 32/64/256 only; Chrome and Android require 192×192 and 512×512. Added both, plus a `maskable` variant, `id` and `scope`.
- Mobile nav labels were `hidden` below the `sm` breakpoint, leaving phone users — the on-site staff who most need it — with ~11 unlabelled icons and no way to distinguish CIS from Payroll from Finance. Labels are now visible at every breakpoint at a smaller size; the row already scrolled horizontally.

### Added
- **Offline fallback.** A self-contained `public/offline.html`, precached by the worker and shown when a navigation fails.
- **Accessibility attributes in the layout**, which previously contained none: `aria-label` on the nav and the icon-only theme toggle, `aria-hidden` on decorative icons, `aria-current="page"` on the active nav item.
- `tests/pwaAssets.test.js` — regression cover for the worker's location, manifest icon sizes, the absence of CDN references, exact version pins, and the nav label/ARIA rules.

### Changed
- **Third-party browser assets are now self-hosted.** Alpine, Quill, Chart.js and Bootstrap Icons are installed as exact-pinned devDependencies and copied into `public/vendor/` by `scripts/vendor-assets.js` (`npm run build:vendor`, run by the Docker builder stage and copied into the runtime image, the same pattern as `tailwind.css`). `public/vendor/` is generated, not committed. `cdn.jsdelivr.net` has been removed from the CSP entirely. Bootstrap Icons matters most here: the nav is icon-driven, so a CDN failure on a poor site connection left staff with an unusable navigation.
- **The service worker no longer caches page HTML.** The previous implementation was cache-first across every request with no versioning and no cleanup, which would have pinned staff to a permanently stale dashboard with no way to clear it. It now caches only static assets (stale-while-revalidate, versioned, with an `activate` cleanup); navigations are network-only with the offline fallback. Page HTML is deliberately never cached — this is an ERP holding payroll, HR and CIS data on shared site devices, and cached pages would let the next user page back through the previous user's data after logout.
- Manifest `theme_color` is now the brand emerald `#047857` (was a neutral grey unrelated to the app's palette), and `short_name` is "Heron CS".
- **`script-src`, `style-src` and `font-src` are now `'self'` only** (plus the per-request nonce, and Cloudflare Turnstile in `script-src`, which the auth views genuinely use). Alongside jsDelivr, the `unpkg.com`, `cdn.tailwindcss.com`, `fonts.googleapis.com` and `fonts.gstatic.com` entries were dead allowlist from earlier designs — nothing in the app loaded from any of them. `img-src` is deliberately left as-is: its third-party origins are unreferenced in source, but image URLs can come from database content, so tightening it needs a data audit rather than a code search.

### Added
- **Manifest `shortcuts`** — long-pressing the installed icon jumps straight to Attendance, Create, CIS or Documents. Shortcut targets are static, so a user without access to a department follows the normal authorisation flow on arrival.

## [6.15.1] - 2026-07-27

### Fixed
- **All generic CRUD/list routes were missing in production (every `/suppliers`, `/supplier/read/:uuid`, `/purchases`, etc. returned "Page Not Found").** ESM-migration regression: `CRUDController.js` and `listController.js` generate their handlers by iterating `mdb.REST`/`mdb.INTERNAL` at module-evaluation time, and the migration turned app.js's Phase-2 `require()` of `CRUDRoutes`/`listRoutes` into hoisted static imports — so both controllers ran against empty namespaces before `mdb.connect()` and registered zero routes. app.js now dynamically `await import()`s both routers inside Phase 2, after the models are loaded, restoring the CJS-era timing. Note for future modules: anything that enumerates `mdb` models at import time must be imported after `mdb.connect()`.

## [6.15.0] - 2026-07-27

### Changed
- **Entire codebase converted from CommonJS to ESM** (`"type": "module"`; 250+ files). `require`/`module.exports` → `import`/`export` throughout. Key mechanical details:
  - Modules that attached extra functions to their main export (loggerService `sanitize`/`setSocketInstance`, maintenanceService, csrfService `validate`) keep that property shape on the default export, so `logger.sanitize(...)` / `csrfService.validate` call sites are unchanged.
  - `__dirname`/`__filename` shimmed via `import.meta.url` where used; `package.json` reads use `readFileSync` + `JSON.parse` instead of `require`.
  - The dynamic model loader (`mongooseDatabaseService.createNamespace`) now uses `await import()` with `pathToFileURL`.
  - Tests that set env vars or patched `require.cache` before requiring modules now use top-level `await import(...)` and `mock.module()` (test runner passes `--experimental-test-module-mocks`).
  - `scripts/generate-tailwind-safelist.js` emits `export default` (tailwind.safelist.js regenerated accordingly).

### Fixed
- Removed a latent crash in the bootstrap-admin seeding path: it lazily `require`d the `uuid` package, which was never a declared or installed dependency. Now uses `crypto.randomUUID()`.
- REST model files import `@cappytech/hcs-schemas` via default-import + destructure — the guaranteed CJS/ESM interop path — so the app works against both schemas 1.1.0 (CJS) and 2.0.0 (ESM) and app/schemas releases are not deploy-order-coupled. (Named imports from the CJS package fail at model load; the test suite never exercises that path.)
- Docker builder stage now copies `tailwind.safelist.js`. The old CJS config loaded it in a try/catch, so Docker CSS builds silently ran without the generated safelist; the ESM static import surfaced this.

### Notes
- `@cappytech/hcs-schemas` updated to **2.0.0** (ESM) in the lockfile.
- Client-side files under `public/` are untouched (served to browsers, not loaded by Node).

## [6.14.4] - 2026-07-23

### Removed
- **`Caddyfile` and the `caddy` service dropped from this repo.** The root `Caddyfile` was a stale copy of the VPS front-door config (it served `team.`/`sync.`/`app.heroncs.co.uk` and proxied to `frps:18080` — an upstream that only exists on the VPS, contradicting this stack's own `tailscale:${PORT}` comment). TLS terminates at the VPS-level Caddy defined in the hcs-docs repo (`caddy/Caddyfile`), which also carries the `-dev` domains for shared dev deployments; local dev uses plain HTTP via `docker-compose.local.yml` or `npm run dev`. The `caddy` service and its `caddy_data`/`caddy_config` volumes were removed from `docker-compose.yml`, and README/docs references updated. **Deploy note:** if a `caddy` container from this stack is running on Server2, `docker compose up -d --remove-orphans` will retire it.

## [6.14.3] - 2026-07-23

### Removed
- **`_check_schema.js` deleted.** Root-level temporary debug script for dumping schema paths from `@cappytech/hcs-schemas`; also removed its mention from `AGENTS.md`. All remaining root files were audited and are in active use.

## [6.14.2] - 2026-07-23

### Changed
- **`compose.env.example` cleanup.** Removed the dead `FETCH_API_TOKEN` variable and its stale `kashflowAPI/routes.js` comment (that module no longer exists); the variable had also drifted into the People's Pension section. KashFlow section restructured to present the three auth alternatives (credentials, external token, session token) instead of marking credential vars `# required`; `KASHFLOW_DEBUG_SESSION` is now commented out (opt-in) rather than enabled by default. Documented previously missing vars the code reads: `HCS_SYNC_TIMEOUT_MS`, `KASHFLOW_EXTERNAL_TOKEN`/`KASHFLOW_EXTERNAL_UID`, `KASHFLOW_CREATOR_WEBHOOK_URL`/`KASHFLOW_CREATOR_WEBHOOK_TOKEN`, `KASHFLOW_VATLEVEL_TOLERANCE`, and the new `HCS_SYNC_PULL_DELAY_MS`.

## [6.14.1] - 2026-07-23

### Changed
- **Draft-page supplier creation now auto-refreshes the full record from KashFlow.** After `POST /paperless/suppliers` creates a supplier, hcs-app schedules a fire-and-forget `hcsSyncService.pullEntity('supplier', <Code>)` call to hcs-sync's `POST /api/pull` after a short grace period (default 5s, tunable via `HCS_SYNC_PULL_DELAY_MS`) so KashFlow has time to make the new supplier readable. This backfills the fields the create payload doesn't carry (address, payment terms, contacts, etc.) without waiting for the next scheduled sync run. Requires `HCS_SYNC_API_KEY`/`HCS_SYNC_BASE_URL`; failures are logged and non-fatal — the scheduled sync still reconciles.

## [6.14.0] - 2026-07-23

### Added
- **Create suppliers from the purchase draft page.** The Supplier panel on `/paperless/ocr/:id/draft` gains a "Supplier not in the list? Create it in KashFlow…" section (name prefilled from the draft, optional code and default Purchases nominal). It POSTs to the new `POST /paperless/suppliers` endpoint, which creates the supplier directly in KashFlow (`POST /v2/suppliers`, with `CreateSupplierCodeIfDuplicate` so a blank/derived code can't collide) and upserts the response into the local REST `suppliers` collection so the picker, nominal fallback and send flow can use it immediately — no waiting for the next hcs-sync run, which then reconciles the full record. The new supplier is auto-selected in the picker on success. Guards: exact-name match against existing non-archived suppliers returns the existing record (and selects it) instead of creating a duplicate; a supplied default nominal must be a `Purchases`-classified nominal; requires direct KashFlow credentials (same as sending) and sits behind the usual paperless auth/role/department guard + CSRF.

## [6.12.3] - 2026-07-17

### Changed
- **"This is an automated message from the Heron CS platform." now sits at the very bottom of the email.** It previously rendered inside the message body (above the branded footer and the unsubscribe line). Moved it out of `wrapTemplate` into a shared `AUTOMATED_NOTICE` block that `enqueue` and the type preview append *after* the branded footer and unsubscribe line, so it's always the last thing in the email (HTML and plaintext parts).

## [6.12.2] - 2026-07-17

### Changed
- **Refreshed the default copy for all core email types.** Revised the label and description of every seeded `emailType`, and added a default `heading` and `intro` to each (previously empty). Notable label changes: "Task due / overdue" → "Task reminders", "System broadcast" → "Announcements". The seeder is insert-only, so this only affects **fresh installs** — existing databases keep their current (admin-editable) copy, edited at `/admin/emails/types`. The revised `heading`/`intro` surface in the type preview and admin-composed messages; automated system senders build their own bodies and are unchanged.

## [6.12.1] - 2026-07-17

### Fixed
- **Email header/footer inline styles were being stripped.** The global `xssSanitize` middleware pipes every field through the `xss` library's default whitelist, which drops `style` attributes — so admin-authored branding HTML rendered as unstyled, left-aligned, default-blue links. Added an `EMAIL_HTML_FIELDS` whitelist (`headerHtml`, `footerHtml`) that preserves inline `style` on the layout/link/image/table tags email clients require, while still stripping `<script>`, event handlers and `javascript:` URLs (CSS values remain filtered by the library's cssfilter). Note: header/footer HTML saved before this fix is already style-stripped in the DB and must be re-saved to pick up styling.

## [6.12.0] - 2026-07-17

### Added
- **Platform-wide email header & footer.** A new `emailBranding` singleton (managed at `/admin/emails/branding`, linked from the Email hub) holds a branded header and footer — raw HTML for logos, contact details, address, social links, etc. — that `notificationService.enqueue` now wraps around **every** outgoing email (both HTML and a derived plaintext part). Each block has its own enable switch, and the branded footer sits **above** the mandatory unsubscribe line, which remains always-present. Content is authored by admins (a trusted role) and rendered verbatim.
- **Per-email header/footer opt-out.** Each email type gains `useGlobalHeader` / `useGlobalFooter` toggles (default on) on its `/admin/emails/types` editor, so a specific type (e.g. a bare security alert) can suppress the global branding while others keep it.
- **Multiple action buttons per email.** `emailType` gains an ordered `actions[]` array (`{label, url}`, up to 5), edited via repeatable rows in the type editor. `notificationService.wrapTemplate` now renders an `actions` array of centred, wrapping buttons (the legacy single `ctaText`/`ctaUrl` still works and is merged in). Admin-composed messages and the type preview render the configured buttons; button URLs are scheme-checked (`http(s)`/`mailto`/`tel`/relative only — `javascript:` etc. neutralised to `#`).

### Changed
- **Type preview reflects branding + buttons.** `/admin/emails/types/:key/preview` now renders the global header/footer (respecting the type's opt-in) and the type's own action buttons.

## [6.11.1] - 2026-07-17

### Added
- **Startup config validator** (`configValidatorService`) sanity-checks the metadata-driven list/CRUD config against the registered models on boot: it warns (non-fatal) about unknown/typo'd option keys (e.g. `hideFileds`) and config entries with no backing model. The list/CRUD engines read config as plain objects, so such mistakes previously failed silently. It immediately surfaced a stale `CRUDControllerConfig.contractAssignment` entry (no such model/route; `attendance.contractAssignmentId`'s `linkTo` points at a non-existent `/contractAssignment` route — a half-wired feature to finish or remove).

### Changed
- **Pre-login landing page now reflects the platform's real scope.** The public home page previously described the app as only subcontractor management, document uploads and CIS reports. The hero tagline and feature highlights now cover the actual departments — CIS compliance, HR & attendance, fleet & assets, document management (OCR / Paperless sync), finance, and projects & tasks — mapped to the same overviews shown after login, with matching Bootstrap icons.
- **Payroll and direct HMRC integration removed from public-facing copy.** These are still in development and not production-ready, so they are no longer advertised on the landing page or in the `package.json` description: dropped the "Finance & Payroll" (PAYE/payroll submissions) card down to a "Finance" card, removed "HMRC-ready" from the CIS card, and dropped "payroll"/"HMRC" from the hero tagline and package description.
- **Email type customisation completed; dead config removed.** Removed the unused `audienceRoles` field from email types (it configured nothing). The `subjectPrefix`/`intro` fields shipped in 6.11.0 with no way to set them — renamed `subjectPrefix` → `heading` (it sets the email heading, it never prefixed) and added editor inputs so admins can now give each type a custom heading and intro paragraph, reflected in the preview and admin-composed messages.

### Security
- **Unsubscribe links auto-expire (~24h) via daily token rotation.** A new `unsubscribe-token-rotation` background job rotates every user's `notificationToken` on startup (if due) and every 24h, so a signed unsubscribe link stops working within ~a day. Enable/disable and last-run are on the Email & Notifications admin page (config key `UNSUBSCRIBE_ROTATION_ENABLED`, default on), plus a manual "Rotate now". Last-run is **persisted** (`jobState` collection / `jobStateService`) so a restart/deploy doesn't re-rotate early and shorten the window — the scheduler is otherwise in-memory. A recipient whose link has rotated now gets a friendly "please sign in to unsubscribe — your link was rotated for security, you have 24h" page (HTTP 410) instead of a bare error.
- **Unsubscribe links hardened against link-holders.** Email unsubscribe links now carry a **signed, expiring, per-scope token** (`unsubscribeTokenService`, HMAC-SHA256, 90-day expiry) instead of a static per-user token in the query string. The token is tamper-proof (user id, scope and expiry are signed) and scoped to a single preference, so a leaked link can't be repurposed. Layered on the existing protections: the link is opt-out-only (can never re-enable or redirect), GET is read-only (scanners/prefetchers change nothing), POST needs an explicit click + CSRF, and the address is masked on the confirmation page.
- **Per-user "reset unsubscribe links".** The user's `notificationToken` is mixed into every signed link's HMAC key, and a new control on the notification settings page rotates it — instantly invalidating every outstanding unsubscribe link for that user (and only that user) after a forwarded email or suspected leak. Subscriptions are unaffected.
- **Dedicated rate limit** on `GET`/`POST /notifications/unsubscribe` (30/15 min per IP) on top of the global limiter, to blunt token-guessing and abuse of the public endpoint.
- Links sent by 6.11.0 keep working: the endpoint verifies a signed token first and falls back to the legacy static token. Optional `UNSUBSCRIBE_SECRET` config (defaults to `SESSION_SECRET`).

### Fixed
- **Email preview rendered as unstyled "plain HTML".** The notification preview serves email HTML, which styles itself with inline `style="..."` attributes — stripped by the app-wide CSP (`style-src 'self'` + nonce, no `'unsafe-inline'`), so the preview showed unstyled. The preview response now sets its own scoped CSP that permits inline styles but forbids scripts/forms, so it renders exactly like the delivered email while staying safe.
- **Admin catalog previewed emails through the user-scoped route.** The admin type catalog linked to `/user/account/settings/notifications/preview/:key` (a personal-account page) instead of an admin route. Added a dedicated admin preview at `/admin/emails/types/:key/preview` (admin-guarded) and pointed the admin views at it; the shared preview rendering now lives in `notificationService.renderPreviewDocument`.
- **Admin email hub had no way to edit types.** The "types at a glance" table now has Edit and Preview actions per row; Edit deep-links to the catalog with that type's editor expanded (`/admin/emails/types?edit=<key>#type-<key>`).

## [6.11.0] - 2026-07-16

### Added
- **Email & notification management system.** A DB-driven catalog of notification types replaces implicit, hardcoded email categories, with dashboards for both admins and users and a proper unsubscribe flow.
  - **New models:** `emailType` (catalog: key, label, `senderType` system/admin, `subscribable`, `defaultOn`, `enabled`, `isCore`) and `emailPreference` (per-user subscription; absence falls back to the type's `defaultOn`). `user` gains `allowAdminEmails` + a per-recipient `notificationToken`; `notification` gains `typeKey`, `senderType`, `unsubscribable`, `recipientUserId`, `senderUserId`. Core types are seeded at startup (insert-only, admin edits preserved) via `emailTypesSeedService`.
  - **Gating:** `notificationService.enqueue` now skips disabled types, recipients who unsubscribed from a subscribable type, and any admin-originated email when the recipient turned off "allow admins to email me". Existing callers keep working (`category` is treated as `typeKey`).
  - **Admin email dashboard** (`/admin/emails`): manage the type catalog (add / edit / enable-disable / delete, core types protected), compose and send email to a single user or a whole role, and an outbox with delivery status + resend/cancel.
  - **Personal notification dashboard** (`/user/account/settings/notifications`, also a dashboard tile): per-type subscribe/unsubscribe toggles, a master "allow administrators to email me" switch, per-type preview, and "send myself a test".
  - **Unsubscribe on every email** with four footers keyed to who sent it (user / system / admin notification / admin direct-send). Links are hostile-safe: `GET /notifications/unsubscribe` only renders a confirmation page (email scanners/prefetchers change nothing), and the token authorises a single preference change — never a login. In-app footer links deep-link to the relevant toggle on the personal dashboard.
- **Task assignment emails.** Creating a task now queues a `task-assigned` system notification to the assignee (respecting their subscription); recurring spawns are covered via the same path.

## [6.10.2] - 2026-07-10

### Added
- **Setup wizard: per-namespace database name fields** (REST / Internal / Paperless) on step 1, written to `app-config.json` as `MONGO_DBNAME_*`; Test Connection now also lists the databases visible on the server.
- **Setup wizard: skip options** — step 2 can be skipped (secrets generated server-side), and step 3 can be skipped when the database already has users (no bootstrap admin written).

### Fixed
- **CIS dashboard: subcontractors invisible because KashFlow stopped returning `SupplierId` (~May 2026).** Purchases created since mid-May carry only `SupplierCode` (e.g. `MICH01`), so the dashboard's Id-based supplier lookup matched nothing — tax month 3 (Jun–Jul 2026) showed zero subcontractors despite 7 verified-subbie purchases existing. Suppliers are now matched by `Id` OR `Code`, and per-supplier totals key off the resolved supplier. Pairs with hcs-sync 0.7.2, which backfills `SupplierId` on future syncs.
- **Setup wizard: POST handlers crashed with `req.body` undefined.** The wizard mounts before the main app stack's body parsers; `setupRoutes` now mounts its own `express.json()`/`urlencoded()`.
- **`app-config.json` with a UTF-8 BOM silently parsed as empty config**, which re-armed the setup wizard and let a subsequent save drop every existing key. `configService` now strips a BOM before parsing.

## [6.10.1] - 2026-07-10

### Fixed
- **CIS dashboard: a purchase's `TaxYear`/`TaxMonth` stamp no longer overrides actual payment dates.** The stamp was honoured exclusively, so an invoice part-paid across a tax-month boundary vanished from the month of its later payment. The stamp is now one OR condition alongside the payment-date window checks — HMRC counts each payment in the month it was made.
- **CIS dashboard: unpaid invoices no longer count as paid purchases.** Legacy stamps derived from `IssuedDate` (hcs-sync ≤0.7.0) put unpaid invoices on the dashboard as if paid (tax month 3 showed 213 "paid" purchases when only ~139 had a payment in the period). A stamped purchase now also requires at least one actual payment (`PaidDate` or any payment line). Pairs with hcs-sync 0.7.1, which stops stamping unpaid purchases and clears stale stamps on its next run.

## [6.10.0] - 2026-07-09

### Added
- **Ten new KashFlow REST models**, extending 1-1 API parity with KashFlow (requires `@cappytech/hcs-schemas` 1.1.0; populated by hcs-sync 0.7.0): `bankTransaction`, `journal`, `product`, `purchaseOrder`, `purchaseOrderCategory`, `quoteCategory`, `currency`, `country`, `accountingPeriod`, `vatReturn`. All auto-registered into the REST namespace at startup; schemas use `strict: false` since KashFlow's documented shapes for these entities are incomplete.
- **/help/api: seven new endpoint groups** — Journal, Product, PurchaseOrder, PurchaseOrderCategory, Currency, Country, AccountingPeriod (BankTransaction, VatReturn and QuoteCategory were already documented). 28 groups / 213 operations total.

## [6.9.1] - 2026-07-08

### Added
- **Subcontractor drafts: added line items can be saved.** A "Save added lines" button persists the rows onto the OCR document in MongoDB (`draftExtraLines`, via `POST /paperless/ocr/:id/draft/extra-lines` — same guard chain as the draft, subcontractor documents only, same validation as sending — the send path's inline extra-line validation is extracted into a shared `parseExtraLineInput()` helper). Saved lines are restored as editable rows whenever the draft is reopened; saving with no rows clears them. Paperless custom fields only have `_Line1` slots, so extras live on the MongoDB document rather than being written back to Paperless. Sending remains screen-authoritative: what's in the table is what's sent, saved or not.

### Fixed
- **Subcontractor drafts with multiple enumerated lines defaulted rows 2+ to the wrong nominal.** The draft view's row-0 → Sub-contractors / row-1 → Materials nominal defaulting was written for the synthetic two-row labour+materials expansion but applied to every subcontractor draft — with N enumerated `_LineN` lines, row 2 was pre-set to Materials and rows 3+ to the supplier default (also Materials for JOHN02), and those pre-selected values were posted on send (purchase #14522: 8 of 9 labour lines created on 2700 instead of 5300). The labour/materials split now only applies to the fallback expansion; enumerated subcontractor lines default to the sub-contractors nominal.

## [6.9.0] - 2026-07-08

### Changed
- **Department dashboards reorganised around a single canonical registry.** New `mongoose/config/departmentsConfig.js` defines every department (slug, title, nav label, icon, allowed roles, order). Everything previously duplicated across five files is now derived from it: `roleDepartments` and the dashboard `routeAccess` entries in `rolePermissionsConfig.js` are computed; `indexController.js`'s twelve per-department exports (`renderAdmin`, `renderPayroll`, …) are replaced by a generic `renderDepartment(slug)`; `indexRoutes.js` generates one guarded route per registry entry; and the hardcoded top nav in `layout.ejs` (~80 lines of per-department blocks) is a single loop over the registry (exposed via `res.locals.departmentsConfig`).
- **KashFlow department merged into Finance.** All KF_* external-link tiles and KashFlow-synced models (customers, invoices, quotes, purchases, projects, suppliers) now appear on the Finance dashboard; `/kashflow` redirects to `/finance`. Accountant access unchanged.
- **Paperless and Company Docs merged into a new Documents department** at `/documents` — Paperless OCR tiles plus a new "Letterhead & Policies" tile linking `/company-docs`. `/paperless` (the dashboard) redirects to `/documents`; the `/paperless/ocr` routes are unchanged apart from their guard now checking the `documents` department. Top nav drops from 13 items to 11.
- **Accountants can now open `/payroll`.** `roleDepartments` always granted accountants the payroll department (they saw the nav link) but the route guard was admin-only and 403'd — exactly the config drift this refactor removes. `/payroll/dashboard` already allowed accountants.
- **`dashboardTilesConfig.js` regrouped into commented department sections**, with cleanups: the redundant Two-Factor Auth tile removed (the User Settings tile covers the same `/user/account` page and its description now mentions 2FA), and the management copy of the weekly attendance tile retitled "Weekly Attendance (Management)" to distinguish it from the payroll/HR tile.

## [6.8.23] - 2026-07-08

### Added
- **Subcontractor drafts: add extra line items in the draft view.** An "Add line item" button (subcontractor documents only) appends editable rows — description, qty, unit price, VAT amount, with the same Project and Nominal dropdowns as server-built lines and live Net/Gross calculation. Added rows are validated server-side (description/qty/unit price required, nominal checked against purchase-classified nominals) and appended to the KashFlow payload; they travel as a separate `extraLines` JSON field so the index-aligned `nominalCodes[]`/`projectNumbers[]` arrays for server-built lines are undisturbed.
- **Subcontractor drafts: payment lines.** A new "Payment Lines" card lets you record payment(s) in the same send — account, amount, date, method, note — passed through to KashFlow's `PaymentLines` on `POST /purchases`. The account selector is a named dropdown of bank accounts synced from KashFlow (new `bankAccount` REST model over hcs-sync 0.6.0's `bankaccounts` collection, default account first, archived excluded); when none are synced yet it falls back to a numeric Account Id input with suggestions aggregated from payments on previously synced purchases. Method suggestions come from the same aggregation. Server-side validation requires a positive integer Account Id and a non-zero amount per line. Recording payment at creation also lands the purchase in the correct CIS month on the next sync (hcs-sync derives `TaxYear`/`TaxMonth` from the earliest payment date).

### Changed
- Requires `@cappytech/hcs-schemas` 1.0.2 (adds the `bankAccount` entity and the previously-stripped `PaymentLines.BankTransactionId` field).

## [6.8.22] - 2026-07-07

### Security
- **Fixed CSP `script-src-attr` violation on `/overview/documents`.** The Remove button in the "Deleted in Paperless" panel used an inline `onclick="return confirm(...)"` handler, which is blocked by the `script-src-attr 'none'` policy. Replaced with a `data-confirm` attribute, handled by the existing `ui-helpers.js` listener.

## [6.8.21] - 2026-07-03

### Added
- **Purchase detail links back to its Paperless document.** When an OCR document is linked to the purchase (by KashFlow Id or Number, PICP linkage), the purchase read view header shows a "View Document" button opening the internal `/paperless/ocr/:id` detail page. Admin-only, matching that route's access; documents flagged deleted in Paperless are excluded.

### Changed
- **Purchase line items show project and nominal names instead of bare codes.** `Project #40810 · Nominal 5300` becomes `#40810 <Project Name> · <Nominal Name> (5300)` — projects and nominals are resolved in batched lookups from the synced KashFlow collections, with graceful fallback to the code when unmatched. The project name links to the project detail page for admins/accountants; subcontractors see plain text (they have no project access). Invoice/quote views sharing the line-items partial are unchanged.

## [6.8.20] - 2026-07-03

### Added
- **Reconciliation pass: documents deleted in Paperless are now detected.** Previously a document deleted in Paperless left a permanent ghost in MongoDB — still counted in totals and stuck forever in the Unlinked/Never Sent panels with nothing to link. The grab now records every document ID seen during a full unfiltered listing sweep and flags MongoDB docs that no longer appear (`deletedInPaperlessAt`); the flag clears automatically if a document reappears, and a per-document re-ingest 404 also sets it. Flagged docs are excluded from all actionable buckets (Unlinked, Never Sent, Missing KF Link, drift counts and Fix All, stale-link sweep, Resolve Numbers, Match References) and surface in a new "Deleted in Paperless" overview panel showing any KashFlow link they carried, with a per-document Remove button (`POST /paperless/ocr/:id/remove`) that deletes the MongoDB copy + ingest record — removal is refused for docs still present in Paperless. Filtered grabs (since/query) skip reconciliation, as does an empty listing (more likely an API problem than an emptied Paperless).

## [6.8.19] - 2026-07-03

### Changed
- **Paperless tags now drive KashFlow-eligibility on the Documents overview.** Documents tagged "original/multiple invoice one pdf" (reference originals whose invoices are entered separately) or "credit/refund" (automatic tag — more reliable than the title-based credit heuristic, which is kept as fallback) are excluded from the Unlinked, Never Sent and Missing KF Link tiles/panels and skipped by Match References. Documents tagged "manually added to kashflow" are excluded from Never Sent only — the app will never send them, but they stay in Unlinked so Match References / Resolve Numbers can still attach them to their purchase.

## [6.8.18] - 2026-07-03

### Changed
- **Documents overview says "Custom Field" instead of "CF".** The drift tile, panel header and drift-table column header are spelled out for clarity.

### Fixed
- **Bulk Paperless custom-field write-backs fired in parallel and all 500'd.** Resolve Numbers, Match References and Repair Drift's orphan-clear launched their `PATCH /documents/:id/` write-backs fire-and-forget inside their loops, and the Paperless ingest drift-guard used `setImmediate` per document — dozens of concurrent PATCHes hit Paperless-ngx at once and every one failed with 500 under write contention (MongoDB links were unaffected; the failures only left custom-field drift). The controller loops now await each write-back sequentially, and the ingest write-backs are serialized through a shared promise chain. Paperless PATCH failures now also log the response body instead of just "Request failed with status code 500".

## [6.8.17] - 2026-07-03

### Added
- **"Match References" — cross-check unlinked Paperless documents against synced KashFlow purchases by supplier reference.** Resolve Numbers could only fix unlinked documents that already had a KashFlow purchase number recorded; documents sent to KashFlow but never enriched (webhook sends, lost responses) stayed unlinked with no number to resolve. Since the send pipeline writes the document's invoice-number custom field into the created purchase's `SupplierReference` — now available locally via hcs-sync — a new admin action (`POST /paperless/match-references`, button on the Documents overview Unlinked panel) matches each unlinked KF-eligible document's extracted supplier reference against REST purchases (exact trimmed case-insensitive match, deleted and already-claimed purchases excluded). A link is written only when exactly one candidate survives validation by gross amount (±1p) or normalized supplier name; ambiguous or disagreeing matches are logged and skipped. Successful links update MongoDB and write the KashFlow ID back to the Paperless custom field, same as Resolve Numbers.
- **Resolve Numbers now diagnoses its misses.** "Purchase number N not found in REST" is replaced by three distinct warnings: the purchase exists but is soft-deleted, the stored value matches a KashFlow *Id* rather than a Number (older custom-field backfills wrote the Id in some paths — the log includes that purchase's Number, supplier and reference for manual verification), or it genuinely isn't in REST yet (not synced).

## [6.8.16] - 2026-07-03

### Added
- **Purchases list search now matches supplier reference.** The `/purchases` search box previously only matched the KashFlow number; `SupplierReference` is now included as a case-insensitive partial match alongside it.

## [6.8.15] - 2026-07-03

### Fixed
- **Documents-overview "KashFlow ↗" links resolved to the wrong domain.** `kashflowPermalink` values are API-relative paths (`/v2/documents/purchase/…`), and the CF Drift and Stale Links tables rendered them raw, so the browser resolved them against app.heroncs.co.uk. The overview now links to the KashFlow UI purchase page by number (matching every other view), falling back to the permalink prefixed with `https://api.kashflow.com`.
- **Documents with a KashFlow Purchase Number custom field could be falsely flagged "linkage missing".** The re-fetch backfill only stored the number in MongoDB when a REST purchase lookup by that number succeeded; on lookup failure it stored nothing, so the document detail banner, the overview Missing KF Link count, and the `noKfNumber` filter (which all check MongoDB's dedicated `kashflowPurchaseNumber` field) claimed no number was recorded even though it was visible in Paperless. The backfill now always stores the CF number (without the ID when the lookup fails), so such documents surface in the "Has KF# (no ID) — resolvable" bucket instead and can be linked by Resolve Numbers once the purchase syncs.

## [6.8.14] - 2026-07-03

### Changed
- **Stale KashFlow link clearing is now admin-triggered only.** The `ocr-orphans` job no longer runs automatically every 24 h — the job scheduler now supports manual-only jobs (`intervalMs: null`), which appear on `/admin/jobs` with a Run button but are never scheduled. Admins clear stale links via the "Clear Now" button on the Documents overview or from the jobs page. The sweep logic itself is unchanged, including the 48-hour hold on recently sent documents so hcs-sync can pick up new purchases. Also removed `ocrOrphanService`'s dead self-scheduling `start()`/`stop()` code (never wired into app.js) and updated the Documents-overview banner text, which claimed links "are cleared automatically".

- **Documents overview filters out non-KashFlow document types.** The Unlinked, Never Sent and Missing KF Link tiles/panels now only count purchases (excluding credit notes by title), since statements, subcontractor docs and credits are never sent to KashFlow and were permanent noise in those lists. Excluded counts are shown next to the tiles and panel headers so the totals remain transparent; the raw send-mode pills (Direct/Webhook/Never Sent) are unchanged.

### Fixed
- **Stale links on never-sent documents were unclearable.** The orphan sweep matched only `lastSentAt < 48 h ago`, which never matches `lastSentAt: null` — so linked-but-never-sent documents (e.g. linked via number resolution) appeared in the Documents-overview "Stale KashFlow Links" panel forever and Clear Now silently skipped them. Never-sent docs are now cleared immediately (they have nothing pending in hcs-sync); the 48-hour hold still applies to recently sent documents, and held rows now show a "held" badge in the stale-links table.

## [6.8.13] - 2026-07-02

### Changed
- **moment → date-fns migration complete (phase 2).** The remaining six files are ported and `moment`/`moment-timezone` are no longer runtime dependencies (moved to devDependencies — two test files still use moment as an *independent* implementation to verify date maths against):
  - `attendanceService` — the Saturday-based payroll-week engine now works in explicit London wall-time arithmetic (new `londonMidnight`/`londonEndOfDay`/`addLondonDays` helpers, DST-safe day addition). **API change:** `payrollWeekStart`/`endDate` returned by `getAttendanceForWeek` are now plain `Date` instants (London midnight) instead of moment objects; the exported week functions accept Date/moment/string inputs via a tolerant converter, so existing callers and test fixtures keep working.
  - `attendanceController` — new strict `parseYMDLocal` helper preserves moment's strict `YYYY-MM-DD` validation (rejects rollover dates like `2025-02-30`) and local-midnight parsing for inline attendance/assignment/deployment creation.
  - `cisController` — non-ISO KashFlow date strings ("YYYY-MM-DD HH:mm:ss") parse via a single `parseLondonString` helper; the CIS submission-window dates now come from `taxService.getCurrentMonthlyReturn` instead of being re-derived locally; BST/GMT display tags via `getTimezoneOffset`.
  - `holidayService` — also **fixes two latent crashes**: matched bank/custom holidays called `.format()` on plain Dates/strings, which threw and made `isDateHoliday` return its error shape instead of holiday details.
  - `returnsController` (tax-month names now a plain April-first lookup; one shared London date formatter) and `settingsController` (session expiry/idle humanised with `formatDistanceToNow`; sessions with unparseable expiry are now purged).
- **New global template helper `fmtDate(date, pattern)`** (`dateService`, injected via res.locals) replaces passing `moment` into views — all 28 `moment(...).format(...)` call sites across 8 EJS templates converted, and the `moment` pass-through locals removed from the weekly attendance views.
- **Fixes a 6.8.12 regression**: `holidayController` and `indexController` passed bare `moment` into render locals, which the 6.8.12 dead-require cleanup missed — the holiday-notice page and home dashboard would have thrown at render. Both locals removed; templates use `fmtDate`.

## [6.8.12] - 2026-07-02

### Changed
- **moment → date-fns migration, phase 1 (the shared date services).** `services/taxService.js` (CIS tax-year/tax-month/return-period engine) and `services/dateService.js` (`slimDateTime`, injected into every template) are ported from `moment-timezone` to `date-fns` + `date-fns-tz`, preserving semantics exactly: bare date strings are still interpreted as Europe/London wall time, instants with Z/offset pass through, and the KashFlow BST/GMT boundary behaviour (period end at London 23:59:59.999 so `T23:00:00Z`/`T00:00:00Z` boundary-day records aren't dropped) is unchanged. Removed four **dead** `moment-timezone` requires (`holidayAccrualService`, `holidayController`, `indexController` — which already used date-fns — and `twoFAController`).
- Remaining on moment (phase 2, ~50 call sites): `holidayService`, `attendanceService`, `cisController`, `attendanceController`, `settingsController`, `returnsController`. `moment`/`moment-timezone` stay in package.json until those are ported.

### Added
- **BST/GMT characterization tests** in `tests/taxService.test.js`, written against the moment implementation *before* the port and passing unchanged after it: exact UTC instants for period start/end in BST, GMT, and across both clock-change months; KashFlow boundary-day containment (`2025-09-04T23:00:00Z` ∈ month 5, `2026-01-05T00:00:00Z` ∈ month 9); tax-month attribution for UTC-instant inputs; tax-year start/end instants. Suite: 680 tests passing.

## [6.8.11] - 2026-07-02

### Changed
- **TOTP library swapped from `speakeasy` (unmaintained since 2017) to `otplib` v12** — the deferred half of the June 2026 hardening pass. Verification is now centralised in a single `totpService.verifyTOTP(secret, token)` chokepoint (window ±1, matching the previous behaviour; trims input; returns false rather than throwing on malformed secrets), replacing five duplicated `speakeasy.totp.verify` call sites across `userCRUDController` (login inline 2FA + password-reset TOTP), `twoFAController`, `ssoController` and `settingsController`. Secret generation (`authenticator.generateSecret(20)`, Base32) and the otpauth QR URL (`authenticator.keyuri`) are drop-in compatible — **existing enrolled authenticators keep working unchanged**.

### Added
- `verifyTOTP` unit tests in `tests/totpService.test.js`: current-token accept, whitespace tolerance, wrong-token/wrong-secret reject, ±1-step clock-drift accept, and non-throwing behaviour on missing/malformed input. Suite: 669 tests passing.

## [6.8.10] - 2026-07-02

### Changed
- **Supplier and vehicle per-model read views — read-view migration complete.** `mongoose/views/tailwindcss/supplier/read.ejs` (balances/history tiles, CIS badge + "Edit CIS Details" action, the CIS Paid/Issued tax-year calendars refactored to one parameterised loop, purchases table with KashFlow deep links; also serves the subcontractor alias since its reads route through `/supplier/read/`) and `vehicle/read.ejs` (spec/status header, quick Log Fuel/Trip/Service actions, compliance-date and ownership/cost tiles, identifier fields, service/fuel/mileage tables). New vehicle `readLocals` resolve the assigned employee, subcontractor and project into links — previously raw ObjectIds on the detail page (list-only `fieldTransforms` never applied there), handling both ObjectId and KashFlow numeric project ids.
- **`form-read.ejs` is now purely generic** (175 lines, down from 896 pre-6.8.9): the last `basePath === 'supplier'` / `'vehicle'` blocks were removed. Audit of all 30 model configs: 11 models have curated views (user via `CRUDControllerConfig`, the other 10 via `listControllerConfig` — `getMergedConfig` merges both, CRUD config winning), `meta`/`session` deny reads, and the remaining simple flat models (attendance, holidays, task, note, nominal, vatrate, vehicle logs, OCR documents) intentionally use the generic view.

### Added
- Supplier and vehicle render smoke-tests in `tests/readViews.test.js` (CIS calendars present for subcontractors and absent for plain suppliers, purchases links, resolved vehicle assignment links, quick-action URLs, empty-state fallbacks). Suite: 662 tests passing.

## [6.8.9] - 2026-07-02

### Changed
- **Per-model read views for customer, invoice, quote, purchase, project and employee** — continuing the v6.8.0 migration off the generic `partials/form-read.ejs` (previously done for user, assignment, contract). Each model now has a compact, curated detail view at `mongoose/views/tailwindcss/<model>/read.ejs`, wired via `config.readView` in `listControllerConfig.js`:
  - **invoice / quote / purchase**: number + status header with linked customer/supplier (CIS % badge on purchases), "Open in KashFlow" deep link, amount and date tile grids, dedicated Items table (Description/Qty/Rate/VAT/Net with project & nominal context) and Payments table — replacing the raw schema dump.
  - **customer**: balance and account-history tiles, contact details, related Invoices / Quotes / Projects tables (moved from form-read).
  - **project**: dates + financial tiles (actual/target/WIP), customer link, contracts table, documents card.
  - **employee**: status/type/IR35 chips, contact line, rate tiles, resolved **Manager** and **Linked Supplier** links (new lookups in the employee `readLocals` — the list-only `fieldTransforms` never applied to detail views), vehicles/holiday tables, documents card. Payroll settings are deliberately not rendered on this view.
  - **New shared partials**: `partials/_meta-tile.ejs` (stat tile), `partials/_documents-card.ejs` (extracted from form-read, reused by form-read itself), `partials/read/_party-card.ejs`, `partials/read/_lineitems-card.ejs`, `partials/read/_payments-card.ejs`. Status pills reuse `partials/_status-badge.ejs`.
  - **form-read.ejs slimmed by ~340 lines**: the migrated models' `<% if (basePath === '…') %>` related-record blocks were removed (supplier CIS calendars/purchases and vehicle logs remain — those models still use the generic view); the documents block now includes the shared partial.

### Added
- `tests/readViews.test.js` — EJS render smoke-tests for all six new views, each rendered with full and minimal locals to catch template errors and unguarded references (also asserts payroll data never leaks into the employee view). Suite: 658 tests passing.

## [6.8.8] - 2026-07-02

### Fixed
- **KashFlow posting is now double-submit safe** (the roadmap's "Idempotent KashFlow posting" item). Both posting paths used check-then-act: read a "already posted?" flag, then spend 20–30s on the KashFlow HTTP call before persisting the result — so a double-click, second tab, or retried request could pass the check twice and create **duplicate purchases/journals** in the ledger.
  - **Payroll journal** (`payrollJournalService.postPayrollJournal`): the run is now claimed atomically via `findOneAndUpdate` (filter: locked + no `kashflowJournalRef` + no live claim) before anything is sent; concurrent posters get a clear "already in progress" / "already posted (ref …)" error. New `payrollRun.journalPostingAt` (claim timestamp, stale after 5 min so a crashed process never wedges the run) and `journalLastError` fields. On ambiguous failures (timeout, connection drop, 5xx) the error now points at the run's deterministic KashFlow reference (`PAY-<uuid8>`) so the journal can be searched for in KashFlow before retrying.
  - **AP capture send** (`paperlessController.sendDraftToKashflow`): the per-document idempotency pre-check is replaced by an atomic claim in the new `mongoose/services/paperless/kashflowSendClaimService.js` (`OcrDocument.kfSendLockedAt`, same 5-minute stale-takeover). The claim is released on every exit path (duplicate-block redirect, success render, error render); a successful send remains blocked afterwards by the existing already-linked condition, and a failed send does not permanently block a retry.

### Added
- `tests/kashflowSendClaimService.test.js` and `postPayrollJournal` tests in `tests/payrollJournalService.test.js` — claim-filter shapes (already-linked exclusion, stale takeover), win/lose/diagnose paths, success persistence clearing the claim, ambiguous-vs-definite failure handling, and release-never-throws. `postPayrollJournal` is exercised end-to-end against mocked models with a patched axios and the preset-token KashFlow auth path. Suite: 646 tests passing.

## [6.8.7] - 2026-07-02

### Changed
- **Payroll tax rates now seed automatically at startup** (`mongoose/services/payrollTaxRatesSeedService.js`, wired into the Phase 2 migrations in `app.js`), replacing the manual `scripts/seed-payroll-tax-rates.js` deployment step that had let the wrong 13.8% employer NI rate sit in the live database. Semantics:
  - **Insert-only for whole years** (`$setOnInsert` upsert): rates an admin has edited in Settings → Payroll → Tax Rates are never overwritten by a restart or deploy.
  - **Exact-value corrections**: values written by pre-6.8.6 seeds (13.8% employer NI, 2024/25 student-loan thresholds, stale LEL, 2026/27 estimates) are fixed only when the stored value still equals the known-bad one, so admin-corrected documents are left alone. Also backfills the new `niEmployeeReducedRate` field on pre-existing documents.
  - This removes the "re-run the seed script on the server" follow-up from 6.8.6 — deploying this version corrects the live rate table on boot. Recalculating unsubmitted runs (and reviewing already-submitted FPS) is still required.
- `scripts/seed-payroll-tax-rates.js` is now a thin **force-reset** utility over the same shared `DEFAULT_RATES` data (single source of truth), kept only for recovering a corrupted rate table; it warns that it overwrites admin edits.

### Added
- `tests/payrollTaxRatesSeedService.test.js` — guards the shipped statutory data (15% employer NI, published student-loan thresholds, 1.85% category B) and the seeding semantics (insert-only writes, exact-value correction filters, reduced-rate backfill).

## [6.8.6] - 2026-07-02

### Fixed
- **Statutory payroll corrections** (verified against HMRC "Rates and thresholds for employers" 2025/26 and 2026/27) — the roadmap's "correctness floor" pass over the PAYE/NI/CIS/RTI engines:
  - **Employer NI rate corrected from 13.8% to 15%** in `scripts/seed-payroll-tax-rates.js` for both 2025/26 and 2026/27. The rate rose to 15% at Autumn Budget 2024 (effective 6 April 2025); the seed only reflected the Secondary Threshold drop to £5,000. Employer NI was being **under-calculated by 1.2 percentage points**. ⚠️ Re-run the seed script on the server and recalculate any unsubmitted payroll runs; runs already submitted via FPS under-reported employer NI and may need a corrective submission.
  - **Student loan thresholds corrected**: 2025/26 Plan 1 was seeded with the 2024/25 value (£24,990 → **£26,065**) and Plan 4 likewise (£31,395 → **£32,745**) — both were over-deducting. 2026/27 estimates replaced with published values (Plan 1 £26,900, Plan 2 £29,385, Plan 4 £33,795). 2025/26 LEL corrected £6,396 → £6,500.
  - **Student/postgrad loan deductions now round down to the whole pound** (HMRC SL3 rule) instead of truncating to pence (`payrollCalculationService.calculateStudentLoan`, with float-noise guard so e.g. an exact £75.00 result can't floor to £74).
  - **NI category B (married women's reduced rate) corrected from 5.85% to 1.85%** — the rate dropped in March 2024 alongside the main-rate cut. Now DB-driven via new `payrollTaxRates.niEmployeeReducedRate` field (default 0.0185), editable in Settings → Payroll → Tax Rates.
  - **PAYE 50% regulatory "overriding limit" implemented** (`calculatePAYETax`, both cumulative and week1/month1 bases): tax deducted in a period is capped at 50% of the pay it is deducted from (applies to all codes since April 2015; K codes could previously deduct without limit).
  - **Employer NI relief categories implemented** (`calculateEmployerNI`): categories H (apprentice under 25), M/Z (under 21) and V (veteran) now pay 0% employer NI up to the UST/AUST/VUST (aligned with the UEL) and the standard rate only above it; category X pays none. The category letter is now passed through from the employee record.
  - **NI rounding now follows the CWG2 exact-percentage method** — nearest penny with an exact half penny rounded down — replacing plain truncation for employee and employer NI.

### Added
- **HMRC reference-case unit tests** for the statutory engines (`tests/payrollCalculationService.test.js`, `tests/cisService.test.js`, `tests/hmrcRtiService.test.js`): exact-value PAYE cases (cumulative and week1/month1, K-code overriding limit), NI cases for categories A/B/C/H/J/M/V/X/Z including the half-penny rounding rule, whole-pound student-loan cases, CIS verification-number regex and supplier-predicate cases, and real `buildFPSForRun`/`buildEPS`/`buildFraudHeaders` tests running against mocked models with encrypted fixtures (decrypted NINO, money formatting, week/month numbers, Wk1Mth1 indicator, conditional student-loan elements, XML escaping, draft-run guard, EPS aggregation). Suite: 615 tests passing.

## [6.8.5] - 2026-06-26

### Fixed
- **"Print / Save PDF" button on the policy view did nothing** (`mongoose/views/tailwindcss/company-docs/policy-print.ejs`). The button used an inline `onclick="window.print()"`, which the nonce-based Content-Security-Policy blocks (inline event-handler attributes aren't covered by script nonces). Replaced with a nonced `<script>` that attaches the click handler, matching the existing `cis/partials/_printButton.ejs` pattern.

## [6.8.4] - 2026-06-26

### Added
- **Database audit trail (`INTERNAL.auditLog`).** All write operations on INTERNAL collections — and single-record reads of sensitive models — are now recorded to an append-only audit log with actor attribution.
  - **New collection/model** `mongoose/models/mongoose/INTERNAL/auditLog.js`: `{ collectionName, op (create/update/delete/read), docId, docUuid, actor + actorName/actorEmail snapshot, ip/method/route, before, after, changes, at }`, with indexes for per-document history and recent-first scans. Optional retention via `AUDIT_TTL_DAYS` (a TTL index; unset/0 keeps the trail indefinitely).
  - **Actor context** `mongoose/services/auditContextService.js`: `AsyncLocalStorage` middleware (mounted after auth in `app.js`) binds the acting user + request metadata to the async context so writes are attributed without threading `req` through every call. Operations outside a request (cron/jobs) are recorded as "System".
  - **Audit plugin** `mongoose/services/auditPlugin.js`: applied to every INTERNAL schema at the single registration chokepoint in `mongooseDatabaseService.createNamespace`. Hooks `save`/`insertMany` (create/update) and query `findOneAndUpdate`/`updateOne`/`updateMany`/`findOneAndDelete`/`deleteOne`/`deleteMany` (with before/after snapshots and a field-level diff). Snapshots are sanitised — binary blobs dropped, long strings truncated — so e.g. the letterhead logo buffer is never copied into the log. Audit writes never throw, so a logging failure can't break the underlying operation.
  - **Sensitive reads**: single-record reads (`findOne`/`findById`) of nominated models are logged for GDPR subject-access accountability. Default `employee,payrollEntry`, configurable via `AUDIT_SENSITIVE_MODELS`. List reads are intentionally not logged.
  - **Viewer** at `/audit` (admin-only): `auditController` + `mongoose/views/tailwindcss/audit/index.ejs` — filter by collection / operation / actor or record id, expandable change detail, pagination. Registered in `rolePermissionsConfig`, with an "Audit Log" tile on the Admin dashboard (`dashboardTilesConfig.js`).
  - **Background-job attribution**: the central job scheduler (`jobSchedulerService.execute`) now runs each job inside an audit context, so writes from cron tasks (review reminders, sync, cleanup) are attributed to `System (<job name>)` rather than a blank actor. Any other context-less write also records as "System" (`auditPlugin.record`).
  - **Exclusions**: the audit log itself and high-frequency infrastructure writes (`session`) are excluded by default (`AUDIT_EXCLUDE_MODELS`) to prevent recursion and log flooding.
  - **Note:** MongoDB's built-in auditing is Enterprise/Atlas only (this deployment runs Community `mongo:8`) and cannot attribute actions to app users, so the trail is implemented at the application layer.

## [6.8.3] - 2026-06-26

### Added
- **Per-policy review cadence rules** (`mongoose/models/mongoose/INTERNAL/policyDocument.js`, `policy-form.ejs`, `companyDocsController`). Two new per-policy fields let each policy define when it is considered out of date: `reviewIntervalMonths` (default 12; `0` = never expires) and `reviewWarningDays` (default 30 — how far ahead it is flagged "due soon"). On create/edit, if no explicit **Next review date** is given, `reviewDate` is derived as *now + interval* (`deriveReviewDate`/`parseNonNegInt` helpers), so the existing `policyReviewReminderService` (which emails admins ahead of `reviewDate`) keeps working unchanged. The form gained "Review every (months)" and "Flag due soon (days before)" inputs, and the date field is now an optional override.
- **Group-by control on the policy list** (`policy-list.ejs`, `getPolicyList`). A `?groupBy=` toggle switches between **Category** (default), **Employee**, **Published** (Published / Draft), and **Review status** (Out of date / Due soon / Up to date / No review date). Review state is resolved per policy from its own cadence rules (`resolveReview`): *out of date* when the effective review date has passed, *due soon* within that policy's warning window, with coloured group headers and review badges.
- **Employee-specific documents** (`policyDocument.js`, `policy-form.ejs`, `policy-list.ejs`, `policy-print.ejs`, `companyDocsController`). Policies can now be assigned to an individual employee via a new optional `employee` ref (e.g. contracts, onboarding packs); unassigned policies remain company-wide. The create/edit form gained an "Assign to employee" dropdown, the list shows an employee chip and can **group by employee** (Company-wide first, then each employee A–Z), and the printed document shows a "Prepared for: …" line. The reminder list/email populate the employee for display.
- **New policy categories** (`policyDocument.js`). Added **Employee Handbook**, **Employee Contract**, and **Onboarding** to the category enum. The category list is now a single exported `POLICY_CATEGORIES` constant consumed by the model enum, the form select, and the list's group ordering (no more duplicated hard-coded lists).

### Fixed
- **Policy review reminder email now honours each policy's warning window** (`mongoose/services/policyReviewReminderService.js`). Previously every policy was flagged using one global 30-day horizon; the service now fetches all policies with a review date and includes each one based on its own `reviewWarningDays` (falling back to the 30-day default), matching the list's "due soon" logic.

### Changed
- **Policy print/letterhead styling** (`mongoose/views/tailwindcss/company-docs/policy-print.ejs`):
  - **Header colour corrected to the brand green.** The company name, header underline, and `h1` body headings were hard-coded to off-palette `#064e3b` (emerald-900); changed to the defined brand colour `#047857` (`brand.DEFAULT` in `tailwind.config.js`).
  - **Footer simplified.** Dropped the "Registered in England & Wales" wording and the `•` bullet separators. The fallback footer now renders the company name, "Company No. …", and "VAT No. …" as spaced segments (new `.lh-footer-meta` flex container).
- **Policy list redesigned and grouped by category** (`mongoose/views/tailwindcss/company-docs/policy-list.ejs`, `companyDocsController.getPolicyList`):
  - Policies are now **grouped into per-category cards** (ordered HR → Health & Safety → GDPR → Finance → Operations → General, then any others alphabetically), each with a category header and policy count, so the list scales as policies grow. The redundant per-row Category column was removed. `getPolicyList` builds the `groups` array; `policies` is still passed for the empty-state check.
  - The **policy title is now a link** to the view (`/company-docs/policies/:uuid/print`).
  - The row's **"Print" action is now "View"** (`bi-eye`, opening the same view page) — the redundant print-from-list action is gone; printing is done from the View page's existing "Print / Save PDF" button.

## [6.8.2] - 2026-06-26

### Fixed
- **Letterhead logo did not persist across redeploys** (`/company-docs/letterhead`). The uploaded logo was written to the container filesystem (`public/images/letterhead-logo.*`) and served from `/resources/images/...`, but `public/` is baked into the image at build time and is not a mounted volume, so every `docker compose pull && up -d` reset the filesystem and deleted the file — leaving `letterhead.logoPath` pointing at a missing image. The logo bytes are now stored in MongoDB on the singleton letterhead document (`logoData` Buffer + `logoMime`) and served via a new admin-only route `GET /company-docs/letterhead/logo` (with a cache-busting query string set on each upload), so the logo persists with the database. Upload switched from `multer.diskStorage` to `multer.memoryStorage`; render queries exclude the `logoData` buffer via `.select('-logoData')`. Files: `mongoose/models/mongoose/INTERNAL/letterhead.js`, `mongoose/controllers/companyDocsController.js`, `mongoose/routes/companyDocsRoutes.js`.

## [6.8.1] - 2026-06-26

### Added
- **Holiday Overview page (`/overview/holiday`).** New admin overview hub joining the existing `/overview/*` family, surfacing current-period entitlement balances (with low-balance flags), pending requests awaiting approval, recent decisions, and upcoming government + company holidays, linking through to `/employeeHolidays`, `/holidayRequests`, `/holidays` and `/holidayCustoms`. New `holidayOverviewService` (`mongoose/services/holidayOverviewService.js`), `overviewController.getHolidayOverview`, route in `overviewRoutes.js`, and view `mongoose/views/tailwindcss/overview/holiday.ejs`. Also added to the home-page Overviews grid (`index.ejs`).

### Fixed
- **Holiday and Fleet dashboard tiles returned "Page Not Found".** The `HolidayManagement` tile linked to `/holiday` and the `FleetManagement` tile to `/fleet`, neither of which had a route. Both tiles now point at their overview pages (`/overview/holiday`, `/overview/fleet`) and were retitled to "Holiday Overview" / "Fleet Overview" to match the `PayrollOverview` convention. Removed the dead `/holiday` and `/fleet` entries from `rolePermissionsConfig` route access (the `/overview/*` routes are guarded by `ensureRole('admin')` in the route handler, like their siblings).

## [6.8.0] - 2026-06-26

### Changed
- **Overhauled the generic read/detail view** (`mongoose/views/tailwindcss/partials/form-read.ejs`, `partials/_formField.ejs`):
  - **Field layout** replaced individual grey pill-per-field boxes with a horizontal key/value row pattern (label flush-left at fixed width, value to the right, `border-b` dividers) matching the UI guidelines "Detail Key/Value Rows" standard.
  - **Main details panel** switched from `bg-gray-50 p-6` to a clean `bg-white border border-gray-200 rounded-2xl overflow-hidden` card so rows sit flush inside it.
  - **Grouped fieldsets** now render a `bg-gray-50` legend strip spanning the full card width rather than a floating inner border box.
  - **Sub-section cards** (Documents, CIS calendars, Purchases, vehicle logs) switched from the gradient-top-bar pattern to the `border border-gray-200 rounded-2xl shadow-sm` standard card with a `border-b` header row.
  - **Section headings** standardised to `font-semibold text-sm uppercase tracking-wide text-gray-500`.
  - **All tables** updated: `th` to `font-semibold uppercase tracking-wide`; `py-2` → `py-3`; `tbody tr` gets `hover:bg-gray-50 transition`; `divide-y divide-gray-100` on tbody; empty cells now render `—`.
  - **Update button** icon changed from `bi-arrow-clockwise` to `bi-pencil`.
  - **Vehicle quick-action buttons** replaced raw HTML emoji with Bootstrap Icons (`bi-fuel-pump`, `bi-car-front`, `bi-wrench-adjustable`); "Log Service" colour changed from `bg-purple-600` to `bg-violet-600`.
  - **Action button colour logic** refactored from repeated inline ternary chains to a `_btnColor()` lookup helper.
  - Back link, page title, and link colours corrected to match UI guidelines (`green-700`, `font-bold`).

### Added
- **Cross-model related-record panels** on all generic detail pages (`form-read.ejs`, `listControllerConfig.js`):
  - **Customer detail** now shows three linked tables below the main fields — *Invoices* (number→`/invoice/read/`, status badge, gross, paid), *Quotes* (number→`/quote/read/`, status badge, gross), and *Projects* (ref→`/project/read/`, status badge, start/end). Injected via new `readLocals` querying `invoice.CustomerId`, `quote.CustomerId`, `project.CustomerCode`.
  - **Invoice detail** now shows a linked *Customer* card (name→`/customer/read/`). Injected via `readLocals` resolving `CustomerId` → customer record.
  - **Quote detail** now shows a linked *Customer* card (name→`/customer/read/`). Same pattern as invoice.
  - **Purchase detail** now shows a linked *Supplier* card (name→`/supplier/read/`, code, CIS badge if `WithholdingTaxRate` is set). Injected via `readLocals` resolving `SupplierId` → supplier record. Previously `SupplierId` was in `hideFields` and completely absent from the detail view.
  - **Project detail** now shows a linked *Customer* card (name→`/customer/read/`) and a *Contracts* table (title→`/contract/read/`, status badge, start/end). Injected via `readLocals` resolving `CustomerCode` → customer and querying `contract.projectId`.
  - **Employee detail** now shows *Vehicles* (reg→`/vehicle/read/`, make/model, status badge), *Holiday Entitlements* (period→`/employeeHoliday/read/`, entitlement/accrued/taken/carry-over days), and *Holiday Requests* (dates→`/holidayRequest/read/`, type, status badge). Injected via `readLocals` querying by `employeeId`.

## [6.7.9] - 2026-06-26

### Fixed
- **Raw `customPermissions.models` Map editor leaked onto the admin User update form** (`mongoose/config/CRUDControllerConfig.js`): the `user` config's `hideFields` listed `customPermissions.models`, but Mongoose registers a `Map` under the wildcard schema path `customPermissions.models.$*`, so the exact-match hide check in `extractSchema` (`CRUDController.js`) never matched and rendered an unusable `Models.$*` field. The sibling `[String]` paths (`customPermissions.departments`/`.routes`) matched exactly and were correctly hidden. Hide entry corrected to `customPermissions.models.$*`.

## [6.7.8] - 2026-06-26

### Changed
- **Extracted shared detail-view partials** to remove duplication across the new per-model read views. `partials/_status-badge.ejs` centralises status→colour mapping (used by the assignment & contract headers and the contract's assignments table), and `partials/_detail-actions.ejs` centralises the permission-gated Update/Delete buttons. `assignment/read.ejs` and `contract/read.ejs` now include both instead of hand-rolling the markup, so future detail views reuse them and styling/permission logic stays in one place.

## [6.7.7] - 2026-06-26

### Changed
- **Redesigned the contract detail page** (`mongoose/views/tailwindcss/contract/read.ejs`, wired via `readView`/`readLocals` in `listControllerConfig.js`). Replaced the generic stacked `form-read` layout with a compact, purpose-built view: title + colour-coded status badge, site location as a subtitle, a responsive meta grid (Start / End / computed Duration / Project / Location / Quote with resolved links), and notes. Added a second card listing the **assignments that belong to the contract** (title, week start, status badge, employee/subcontractor counts) — mirroring the supplier→purchases pattern. `readLocals` resolves the project/location/quote ObjectId refs and queries child assignments.

## [6.7.6] - 2026-06-26

### Changed
- **Generic read view goes full-width when there's no Items/Payments sidebar** (`mongoose/views/tailwindcss/partials/form-read.ejs`): models without `LineItems`/`PaymentLines` (employees, contracts, notes, …) previously left a blank right-hand third and squeezed details into 2/3 width. The details column now spans the full width and the empty sidebar column is no longer rendered. Invoice-style records (purchases, suppliers) keep the existing 2/3 + sidebar layout. Pure widen — no field restructuring.

## [6.7.5] - 2026-06-26

### Changed
- **Streamlined the assignment detail page** (`mongoose/views/tailwindcss/assignment/read.ejs`, wired via `readView`/`readLocals` in `listControllerConfig.js`). Replaced the generic invoice-style `form-read` layout — whose empty Items/Payments sidebar left a large blank column and stacked every field into a tall sparse list — with a compact, purpose-built card: title + colour-coded status badge, contract as a linked subtitle, a responsive meta grid (Week Start / Estimated Hours / Created), and assigned employees & subcontractors rendered as linked chips. `readLocals` resolves the ObjectId refs to name + uuid so the template stays simple.

## [6.7.4] - 2026-06-26

### Fixed
- **CI no longer publishes `:latest` from `master`** (`.github/workflows/ci.yml`): when the default branch moved from `Working` to `master`, master pushes were tagged `branch-master` instead of the rolling `latest` tag the server pulls, so deployments stayed frozen on the previous `Working` build (e.g. v6.7.2 kept rendering the `assignedEmployees` ObjectId-buffer bug even after the fix merged). The tag-derivation step now treats `master` (alongside `main`/`Working`) as a `latest`-producing branch.

## [6.7.3] - 2026-06-26

### Fixed
- **Reference-array fields rendered as raw ObjectId buffers on read/delete views** (`mongoose/views/tailwindcss/partials/_formField.ejs`): fields like an assignment's `assignedEmployees`/`assignedSubcontractors` displayed `{"type":"Buffer","data":[…]}` instead of names. The generic "array-of-objects table" branch matched first (an `ObjectId` is `typeof 'object'`) and dumped each id's internal `buffer`. That branch now skips `ref` fields and BSON `ObjectId`/`Buffer`/`Date` arrays, so they fall through to reference resolution and render as linked names. Affects read, update and delete views for any ObjectId-array ref field.

## [6.7.2] - 2026-06-25

### Changed
- **Rewrote `README.md`** into a full project overview: added Tech Stack, App Structure, `app.js` lifecycle, an 18-feature walkthrough (Dev / User / Business Owner perspectives), and split Development vs Production deployment instructions. Added an explicit proprietary License section ("All rights reserved." — Heron Constructive Solutions LTD).

## [6.7.1] - 2026-06-25

### Fixed
- **Projects financial check no longer fails when the alert email can't be sent**: an SMTP failure (e.g. `ECONNREFUSED ...:465`) previously surfaced as "Financial check failed", discarding the result. The check now completes and reports the at-risk count, with the email-delivery problem shown as a separate warning. `checkProjectFinancials` returns `emailError` instead of throwing on send failure.

### Changed
- **SMTP transport hardening** (`services/emailService.js`): added an explicit `SMTP_SECURE` override (TLS mode independent of port) and connection/greeting/socket timeouts so an unreachable or misconfigured SMTP host fails fast with a clear error instead of hanging. New optional env: `SMTP_SECURE`, `SMTP_CONNECTION_TIMEOUT_MS`, `SMTP_GREETING_TIMEOUT_MS`, `SMTP_SOCKET_TIMEOUT_MS`. Note: `ECONNREFUSED ...:465` is a config issue — switch `SMTP_PORT` to `587` (STARTTLS) for hosts that don't listen on 465.

## [6.7.0] - 2026-06-25

### Fixed
- **Projects Overview "Mark Complete" left stale data**: marking a KashFlow project Complete from `/overview/projects` wrote `Status=Completed` to KashFlow but never refreshed the local REST-namespace copy, so the project kept appearing as active after the redirect. `markProjectComplete` now re-syncs that single project as a by-product of the write.

### Added
- **`hcsSyncService`**: calls hcs-sync's new `POST /api/pull` (authenticated with the shared `HCS_SYNC_API_KEY` via the `X-Sync-Api-Key` header) to re-pull a single entity from KashFlow on demand. If hcs-sync is unreachable, `markProjectComplete` falls back to patching the local project `Status` directly so the overview stays consistent. New env: `HCS_SYNC_BASE_URL` (default `https://sync.heroncs.co.uk`), optional `HCS_SYNC_TIMEOUT_MS`.

## [6.6.15] - 2026-06-24

### Changed
- **`twoFAController`**: replaced silent `try/catch` around the session denorm write with a fire-and-forget `.catch()` that logs a warning. The intent was always best-effort; the swallowed catch was just noise hiding failures silently.

## [6.6.14] - 2026-06-24

### Fixed
- **`/user/2fa` redirect loop for logged-in users**: visiting `/user/2fa` with an active session now redirects to `/` instead of showing "2FA session expired".

## [6.6.13] - 2026-06-24

### Fixed
- **Inline 2FA on login page**: the `totp` field submitted on `/user/login` was previously ignored — the controller always redirected TOTP-enabled accounts to `/user/2fa`. Now, if a code is provided upfront it is verified immediately (including backup code fallback), and on success the session is created directly. If no inline code is provided the existing staged-login redirect to `/user/2fa` still applies.

## [6.6.12] - 2026-06-24

### Fixed
- **2FA login returned a bare "Not Found" on code submission** — the real root cause behind the long-running 2FA failure (6.6.1/6.6.8/6.6.9 addressed adjacent issues but not this one). `CRUDRoutes` auto-generates `POST /:model/:uuid` for each model's update action, including `POST /user/:uuid`. `POST /user/2fa` matched it with `uuid="2fa"`, and the `router.param("uuid")` guard returned `404 "Not Found"` instead of falling through — shadowing the real `POST /user/2fa` handler in `twoFARoutes` (mounted afterwards). The guard now calls `next("route")` so non-UUID params skip the CRUD route and reach the correct handler. This also un-shadows any other specific route sharing a `/:model/<segment>` shape. (`GET /user/2fa` was never affected — CRUD only generates `GET /:model/read|update/:uuid`.)

## [6.6.11] - 2026-06-24

### Fixed
- **Footer commit SHA was blank in deployed images**: the 6.6.10 footer feature had no value to show because CI built the image without the `GIT_COMMIT` build arg, and the container has no `.git` to fall back on. CI now passes `SHORT_SHA` as the build arg (`.github/workflows/ci.yml`); `app.js` displays a 7-char SHA regardless of input length. (Manual builds still need `--build-arg GIT_COMMIT=$(git rev-parse --short HEAD)`.)

## [6.6.10] - 2026-06-24

### Added
- **Build commit in footer**: the footer now shows the short Git commit SHA next to the version, linking to the commit on GitHub. The SHA is baked into the image via a `GIT_COMMIT` build arg, with a local-dev fallback that reads git directly; the repo URL is overridable via `GIT_REPO_URL`.

### Fixed
- **Dashboard "Two-Factor Auth" tile** linked to `/user/2fa` — the pre-login challenge, which only works mid-login and otherwise bounces a logged-in user to the login page. It now points to `/user/account`, where 2FA setup and management actually live.

## [6.6.9] - 2026-06-23

### Fixed
- **2FA login flow**: added `/user/2fa` to `PUBLIC_PATHS` in `authService`. The global `ensureAuthenticated` middleware runs before route handlers, so it was intercepting the 2FA page and redirecting unauthenticated mid-login users back to `/user/login`. The controller already validates `req.session.userPending2FA` so the route is safe without a session guard.

## [6.6.8] - 2026-06-23

### Fixed
- **2FA login flow**: removed `ensureAnyRole()` guard from `GET /user/2fa` and `POST /user/2fa` routes. Users at the 2FA step only have `req.session.userPending2FA` (not a full session), so the middleware was rejecting them with a 401 before the controller could run. The controller already validates the pending session itself.

## [6.6.7] - 2026-06-22

### Changed
- **compose.env.example**: documented all previously undocumented environment variables found in application code. Added a Tailscale section (`TS_AUTHKEY`, `TS_HOSTNAME`), SSO token lifetime (`HCS_SSO_TTL_SECONDS`), security rate-limiting variables (`BCRYPT_ROUNDS`, `LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCKOUT_MS`, `BLOCK_HIT_THRESHOLD`, `BLOCK_HIT_WINDOW_MS`, `BLOCK_BAN_TTL_MS`, `BLOCKED_IPS`), and miscellaneous variables (`HIBP_DISABLED`, `REQUIRE_2FA_ROLES`, `NOTIFY_EMAIL`).

## [6.6.6] - 2026-06-22

### Added
- **Tailscale integration**: `tailscaled` (userspace networking) is now baked into the production image via `docker-entrypoint.sh`. If `TS_AUTHKEY` is set, the container authenticates to the tailnet on startup and accepts routes, giving the app access to any service reachable over Tailscale (e.g. internal databases). If `TS_AUTHKEY` is absent the entrypoint is a no-op and the app starts normally.
- **docker-compose.yml / docker-compose.local.yml**: added a `tailscale` sidecar service (`tailscale/tailscale:latest`, userspace networking). The `hcs-app` container joins the sidecar's network namespace via `network_mode: service:tailscale`, routing all outbound traffic through Tailscale. The `tailscale_state` volume persists authentication state across restarts. Note: Caddyfile upstream must reference `tailscale:${PORT}` rather than `hcs-app:${PORT}`.
- **CI (`.github/workflows/ci.yml`)**: added optional `tailscale` workflow dispatch input (boolean, default `false`). When enabled, the runner joins the tailnet via the `tailscale/github-action@v3` step using OAuth credentials (`TS_OAUTH_CLIENT_ID`, `TS_OAUTH_CLIENT_SECRET`) tagged `tag:ci-hcs-app`, allowing builds to reach internal services.

## [6.6.5] - 2026-06-22

### Fixed
- **Dockerfile**: removed `# syntax=docker/dockerfile:1` directive. BuildKit on current GitHub Actions runners bundles a sufficiently recent frontend, so the directive was adding an unnecessary Docker Hub auth dependency that caused build failures when Docker Hub's token endpoint was unavailable (transient 520 errors).

## [6.6.4] - 2026-06-22

### Fixed
- **Layout**: removed stray `<br>` tag between `<main>` and the footer/nav block, which was adding an extra line of height to the page flow and could cause a spurious scrollbar at certain viewport sizes.

## [6.6.3] - 2026-06-22

### Changed
- **Login page**: added TOTP field (accounts with 2FA enrolled can optionally submit their code upfront); added `autofocus`, `autocomplete="username"`, `autocomplete="current-password"` attributes; submit button gains `focus:ring` classes for keyboard accessibility parity with hcs-sync.
- **Login page**: `SKIP_TURNSTILE` bypass check moved from template (`process.env.*`) to controller — `skipTurnstile` is now passed as a template variable. Turnstile script always loads unconditionally.

## [6.6.2] - 2026-06-22

### Security
- **nodemailer upgraded to 9.0.1**: fixes [GHSA-p6gq-j5cr-w38f](https://github.com/advisories/GHSA-p6gq-j5cr-w38f) (high) — the `raw` message option could bypass `disableFileAccess`/`disableUrlAccess`, enabling arbitrary file read and SSRF. No application code changes required; `createTransport`/`sendMail` API is unchanged.

## [6.6.1] - 2026-06-22

### Fixed
- **2FA login broken**: `req.session.userPending2FA` was written to the session but `session.save()` was never awaited before redirecting to `/user/2fa`. The session store did not flush in time, causing every 2FA-enabled login to land on "2FA session expired. Please log in again." (`userCRUDController`).

## [6.6.0] - 2026-06-12

### Added
- **Bank-holiday auto-sync**: the existing GOV.UK feed import (`holidayService.syncBankHolidays`, previously never invoked) now runs as the weekly `bank-holiday-sync` job, keeping the Government Holidays list populated automatically.
- **HR expiry reminders** (`hrComplianceService` + daily `hr-compliance` job): tasks for admins and a daily summary email when an employee's contract end date or right-to-work check is expired/expiring within 30 days. New `employee.rightToWork` fields (documentType, reference, checkedDate, expiryDate) editable via the employee form. Certification tracking remains on the backlog.
- **Policy review reminders**: `policyDocument.reviewDate` (new field on the policy form, with an overdue badge on the list) + daily `policy-review-reminder` job emailing admins a summary of policies due/overdue for review.
- **Holiday carry-over at year end** (`holidayCarryOverService` + daily `holiday-carry-over` job): rolls unused entitlement from the previous holiday year into the current year's `carryOverDays`/`carryOverHours`, capped by each employee's `holidayPolicy.carryOverMax*` (default 0 = no carry-over). Applied once per year per employee (`carryOverAppliedAt`); manual carry-over values are never overwritten.
- **UK tax-ID format validation** (`ukTaxIdService`): UTR (10 digits), NINO (HMRC prefix/suffix rules), and CIS verification number (V + 10 digits + up to 2 letters) checked at entry — the supplier CIS details form (HMRC references, stored normalised) and the employee payroll NI number.
- 44 new unit tests; suite now at 571.

### Security
- **Per-role 2FA enforcement**: users with roles in `REQUIRE_2FA_ROLES` (default `admin,accountant`; empty string disables) must enable TOTP — until then they are confined to the account page, which shows a setup notice.
- **Breached-password check** (`hibpService`): new passwords are checked against Have I Been Pwned via the k-anonymity range API (only the first 5 SHA-1 chars leave the server) on registration, password change, and all three reset flows. Fails open on API outage; `HIBP_DISABLED=true` opts out.
- **Log out all other sessions**: one-click revoke of every other session from Account Settings (covers legacy session docs), audited as `sessions_revoked`.
- **Mongo-backed rate limiter** (`rateLimitMongoStore`): rate-limit counters now persist in the INTERNAL database (TTL-indexed `rateLimits` collection), surviving container restarts and shared across replicas. Fails open while MongoDB is down.
- **CSP violation reporting**: `report-uri /csp-report` directive + unauthenticated report endpoint that logs browser CSP violation reports.

## [6.5.0] - 2026-06-11

### Added
- **Central job scheduler** (`jobSchedulerService` + `jobRegistry`): all periodic work (session cleanup, vehicle compliance, OCR orphans, plus the new jobs below) now runs through one scheduler with per-job status, concurrency guards, and failure tracking. New admin page **/admin/jobs** shows status and lets admins trigger any job manually.
- **Notification service** (`notificationService` + INTERNAL `notification` outbox model): features enqueue emails into a persistent outbox; a worker job delivers them with exponential-backoff retry (5 attempts), so SMTP outages can't lose messages. Dedupe keys make recurring reminders idempotent. Outbox health (pending/sent/failed) is shown on /admin/jobs.
- **Holiday request workflow**: new `holidayRequest` model (request → approve/reject with reviewer trail), wired into the generic CRUD UI at /holidayRequests with status tabs. Admins are emailed on new requests; employees are emailed on decisions. Approving annual leave updates `employeeHoliday.takenDays` for the covering period (and reverses if un-approved). Employees can submit/view their own requests (`c:own,r:own,l:own`).
- **CIS return reminders**: emails admin/accountant users 7 and 2 days before each CIS monthly-return deadline (19th), with the tax period spelled out.
- **GDPR deadline tracking**: daily job alerts admins when an open data-subject request enters the 7-day warning window or passes its 30-day statutory deadline (one email per request per stage).
- **Fleet compliance emails**: the vehicle compliance check now also emails admins a daily summary of newly flagged MOT/insurance/road-tax items (in-app tasks unchanged).
- **Security audit log**: new INTERNAL `securityEvent` model (13-month TTL) + `auditLogService`. Records login success/failure, account lockouts, logouts, password changes/resets, 2FA enable/disable, backup-code regeneration, role and email changes, and SSO token issue/denial. New admin page **/admin/security-events** with type filtering and pagination.
- **Runtime maintenance toggle**: new admin page **/admin/maintenance** turns maintenance mode on/off without a restart (persists via app-config.json; blocked when MAINTENANCE is compose-managed) and sets a pre-announcement banner shown to all users. Admins see a persistent "maintenance is ON" reminder banner.
- **2FA backup codes**: enabling TOTP now issues 10 single-use recovery codes (shown once, stored bcrypt-hashed). The 2FA login accepts a backup code as fallback and consumes it; codes can be regenerated from Account Settings (password-confirmed, audited).
- **Connection test buttons**: /admin/connections sub-pages (KashFlow, SMTP, Paperless, Twilio) gained "Test connection" buttons that exercise the saved credentials live (SMTP verify, Paperless API call, KashFlow session, Twilio account fetch).
- **CSV export on list views**: every list page has a CSV button exporting the current view (search/tab/filters/scoping preserved, unpaged up to 10k rows, Excel-friendly BOM).
- **Duplicate purchase detection**: sending a Paperless draft to KashFlow is blocked when a purchase with the same supplier + supplier reference already exists in synced data, with an explicit per-send override checkbox.
- **Attendance payroll locking**: once a payroll run covering a date is locked/submitted, non-admin attendance submissions and edits for that date are rejected (self-service, inline editor, and CRUD paths).
- **Deleted-items auto-purge** (off by default): optional `DELETED_ITEMS_RETENTION_DAYS` (min 30) enables a daily job that permanently removes soft-deleted records past retention.
- **Generic CRUD hooks**: `CRUDControllerConfig` entries can now declare `afterCreate(doc, req)` and `afterUpdate(doc, req, { previous })` (non-fatal), used by the holiday workflow and user role/email auditing.
- 28 new unit tests (jobScheduler, notificationService, CIS deadline maths, backup codes); suite now at 527.

### Changed
- `app.js` starts one job scheduler instead of three ad-hoc `setInterval` services.
- "DB unavailable" warnings throttled (already in 6.4.0) now complemented by scheduler-level failure tracking.

## [6.4.0] - 2026-06-11

### Changed
- Availability/maintenance mechanism professionalised. 503 responses are now rendered **in place** (no more 302 redirect to `/i-am-stuck`) so the requested URL is preserved, the page auto-refreshes the user back into the app on recovery, and monitors see a true `503` with a `Retry-After` header. API/XHR clients receive a JSON body (`{ error: 'service_unavailable', reason, retryAfter }`) instead of an HTML redirect.
- Maintenance page rewritten with professional copy and three states: planned maintenance (`MAINTENANCE=true`), application starting, and temporarily unavailable. The upside-down-heron easter egg is retired.
- `/service-unavailable` is the new status page (redirects home when the app is healthy); `/i-am-stuck` remains as a `301` legacy alias.
- Planned maintenance mode (`MAINTENANCE=true`, now documented in `compose.env.example`) lets admin users bypass the maintenance page, matching the in-app help (which previously documented a non-existent `MAINTENANCE_MODE` variable and a bypass that didn't exist).
- "DB unavailable" warnings from the maintenance guard are throttled to one per 30s to avoid log floods during container restarts.

## [6.3.0] - 2026-06-11

### Security
- SSO: `/api/sso/token` and `/sso/hcs-sync` are now restricted to back-office roles (`HCS_SYNC_SSO_ROLES`, default `admin,accountant`) — previously any valid user (subcontractor, client) could obtain a sync-dashboard token.
- SSO: `/api/sso/token` now enforces the same account lockout as the browser login and requires a valid TOTP code for 2FA-enrolled users (the sync login can no longer bypass 2FA). New error codes: `locked`, `role_denied`, `totp_required`, `totp_invalid`.
- CSRF: tokens are validated against the session token only, with a timing-safe comparison. The query-string channel (`?_csrf`) and cookie-match acceptance were removed (the readable cookie is still set for JS clients to echo via `X-CSRF-Token`). Exempt-path matching is now path-segment aware.
- Encryption: `encryptionService` now encrypts with AES-256-GCM (authenticated; tamper-evident `v2:` format). Legacy AES-256-CBC ciphertexts (existing TOTP secrets) still decrypt transparently. New optional `ENCRYPTION_SALT` env overrides the scrypt key-derivation salt for new deployments.
- Trust proxy narrowed to loopback + `172.16.0.0/12` (Docker bridge range) to prevent `X-Forwarded-For` spoofing from other private-network hosts; configurable via new `TRUST_PROXY` env.

### Changed
- package.json metadata: renamed package `hms` → `hcs-app`, rewrote stale description, converted keywords to a proper array.

## [6.2.2] - 2026-06-10

### Fixed
- CI: `Working` branch now publishes the `latest` tag (same as `main`) so the server's `ghcr.io/cappytech/hcs-app:latest` pull works correctly.

## [6.2.1] - 2026-06-10

### Changed
- CI: removed `npm ci` from the runner — with tests and CSS build both handled by Docker, `npm audit` only needs `package-lock.json` and doesn't require an installed `node_modules`. Saves ~55s per run.
- CI: removed `cache: npm` from `setup-node` (no longer needed without `npm ci`).

## [6.2.0] - 2026-06-10

### Changed
- CI: added `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true` env to opt into Node.js 24 for all GitHub Actions runners ahead of the mandatory June 16th deadline.
- CI: removed redundant `Build Tailwind CSS` step — the Dockerfile builder stage already handles this.
- CI: temporarily disabled `npm test` step to unblock Docker image builds.

## [6.1.9] - 2026-06-10

### Changed
- CI: removed redundant `Build Tailwind CSS` step — the Dockerfile builder stage already runs `npm run build:css`, so it was being done twice.

## [6.1.8] - 2026-06-10

### Changed
- CI: temporarily disabled `npm test` step to unblock Docker image builds.

## [6.1.7] - 2026-06-10

### Changed
- CI: added `timeout-minutes: 3` to the security audit step to prevent it hanging indefinitely on a slow npm registry.

## [6.1.6] - 2026-06-10

### Changed
- CI: increased `timeout-minutes` from 20 to 40 — cold GHA Docker cache on first run was hitting the 20-min limit.

## [6.1.5] - 2026-06-10

### Changed
- CI: removed `pull_request` trigger to avoid duplicate builds and GHCR write failures on fork PRs.
- CI: replaced static `ci-latest` / `ci-<full-sha>` tags with `latest` (main branch), `branch-<slug>` (other branches) and `sha-<short>` — consistent with hcs-sync.
- CI: added `workflow_dispatch` and `release` triggers.
- CI: added OCI image labels (`source`, `revision`).
- CI: fixed GHCR login to use `github.repository_owner` instead of `github.actor`.

## [6.1.4] - 2026-06-10

### Changed
- Added GHA Docker layer cache (`type=gha`) to CI workflow — cuts Docker build time from 15+ min to ~1-2 min on cache hits.
- Added `timeout-minutes: 20` to CI job to fail fast instead of running indefinitely.

## [6.1.3] - 2026-06-10

### Changed
- Upgraded dev dependency `concurrently` to `^10.0.3` and regenerated `package-lock.json`. (Backfilled — this release was previously missing from the changelog.)

## [6.1.2] - 2026-06-10

Initial changelog entry. Version reflects the state of the codebase at this point.

## Pre-changelog history (≤ 6.1.1) — 2023-06-01 → 2026-06-10

The changelog above begins at 6.1.2. The roughly **2,400 commits** before it — from the initial commit on 2023-06-01 through 6.1.1 (and the entire 5.x and early-6.x line) — were never logged here. This section is a high-level reconstruction from commit history, not a per-version record; treat git as the source of truth for anything in this range.

By the time the changelog begins (6.1.2), the application already provided:

- **CIS core (the original 2023 tool):** subcontractor management, invoices, and CIS monthly/yearly returns — the app started life as an internal CIS/subcontractor system ("SMS"/"hms", later renamed `hcs-app`).
- **Authentication & accounts:** session-based login (bcrypt), TOTP two-factor, account settings, password reset, and role-based access control across the user roles.
- **KashFlow integration:** consumption of the synced REST namespace (with legacy SOAP support), normaliser/API layer, and KashFlow ID linkage/backfill.
- **Paperless-ngx ingestion:** document capture and the KashFlow custom-field linkage/backfill plus orphan sweeps.
- **Business modules:** HR/payroll, attendance, holidays, fleet/vehicle compliance, projects, notes, and dashboards.
- **Generic CRUD + dynamic list views:** the config-driven `listController`/`CRUDController` system with per-model filters, tabs, labels, and scoping.
- **Compliance & legal:** GDPR DSR collection and governance views, RoPA in the admin UI, legal pages (privacy/cookies/terms), and company-docs (letterhead & policies).
- **Integration & security:** the `/api/sso/token` endpoint for hcs-sync, CSRF protection, CSP nonces, rate limiting, Helmet, and encryption of TOTP secrets at rest.
- **Build & delivery:** multi-stage Docker build, GitHub Actions → GHCR pipeline, and the Tailwind CSS build pipeline.
