# Filing the CIS300 monthly return to HMRC from hcs-app

Status: research and proposal, written 2026-12-13. Nothing in this document is built yet.

Today hcs-app works out the monthly return figures and reminds us of the deadline. Someone then keys the figures into HMRC's CIS online service by hand. This document sets out how hcs-app could send the return to HMRC itself.

Each fact below is marked by where it came from:

- **(HMRC)** read from an HMRC page or document listed under [Sources](#sources).
- **(code)** read from this repository.
- **(to confirm)** from general knowledge of the service, not confirmed from a source. Check before building on it.

---

## 1. The ways a return can reach HMRC

| Route | What it is | Verdict |
|-------|------------|---------|
| HMRC CIS online | Key the figures in on HMRC's website. | What we do now. Free, no build. |
| Commercial CIS software | A recognised product files for us. | Costs money and holds a second copy of the figures. |
| XML through the Transaction Engine | Our own software sends an XML return through the Government Gateway. | The only route open to in-house software. This document covers it. |
| EDI | An older bulk channel for large filers. | Not suitable. |
| REST API on the HMRC Developer Hub | — | None exists for the contractor monthly return. The only CIS API there is "CIS Deductions (MTD)", which is for a subcontractor's own income tax. **(HMRC, searched 2026-12-13)** |

---

## 2. What we need from HMRC before writing code

1. **Register as a software developer.** Email the Software Developer Support Team at `SDSTeam@hmrc.gov.uk` with the company name, contact names, email addresses, and the XML service we want to develop for (CIS monthly return). **(HMRC)**
2. **Vendor ID and test credentials.** HMRC says both are needed to use the test services and come from registering. **(HMRC)**
3. **Ask SDST three things in the same email:**
   - Is HMRC recognition needed for software one company uses only for its own returns? The HMRC pages describe recognition for commercial products and do not say. Recognition means sending HMRC the XML for a set of test scenarios ("CIS Recognition v1.0" pack); HMRC aims to reply within 10 working days. **(HMRC)**
   - What are the message class names for the CIS monthly return, live and test-in-live?
   - Are schema version 1.2 and the 2019 validation rules still current, given the April 2026 rule changes?
4. **Our own Government Gateway sign-in.** The live return is sent with the user ID and password of the Gateway account that is enrolled for CIS, the same one used to file on HMRC's website today. **(to confirm)**

---

## 3. What a submission is made of

Three layers, one inside the next:

```
GovTalkMessage            the envelope: who is sending, what kind of message
└─ Body
   └─ IRenvelope          namespace http://www.govtalk.gov.uk/taxation/CISreturn
      ├─ IRheader         which contractor, which period, the IRmark
      └─ CISreturn        the figures and declarations
```

### 3.1 The envelope (GovTalkMessage)

From the Transaction Engine Document Submission Protocol 2.0 **(HMRC)**:

- `Class` names the kind of document. For the monthly return this is thought to be `IR-CIS-CIS300MR`, with `-TIL` added for test-in-live. **(to confirm with SDST)**
- `Qualifier` is `request`, `Function` is `submit`.
- `SenderID` is the Gateway user ID. `Method` must be `clear` and `Value` holds the password in plain text. The MD5 method is no longer accepted. The connection is HTTPS.
- `ChannelRouting` (vendor ID, product name, version) is optional in the protocol. Send it anyway, with the Vendor ID from SDST.
- `GovTalkDetails/Keys` identify the taxpayer. For CIS these are thought to be `TaxOfficeNumber` and `TaxOfficeReference`, the two halves of the employer PAYE reference. **(to confirm)**

### 3.2 The header (IRheader)

Defined in HMRC's core schema v2.0, which this research did not read. Expected contents **(to confirm)**: the same Keys again, `PeriodEnd`, `DefaultCurrency` (GBP), `IRmark`, and `Sender` (e.g. `Company`).

`PeriodEnd` rules from HMRC's error-message list **(HMRC)**: the day must always be the 5th, not earlier than 5 May 2006, and not more than three return periods ahead.

### 3.3 The return (CISreturn, schema v1.2)

Read from `CISreturn-v1-2.xsd` **(HMRC)**.

| Element | Rule in the schema | Where hcs-app holds it today |
|---------|--------------------|------------------------------|
| `Contractor/UTR` | Required. | **Not held.** No setting for the company's own UTR was found. |
| `Contractor/AOref` | Required. 13 characters: 3 digits, `P`, a letter, 8 more. | Payroll settings hold an Accounts Office reference, encrypted (`payrollConfig.accountsOfficeRef`). Confirm the CIS one is the same reference. |
| `NilReturn` | Optional. Only value is `yes`. No subcontractor payments allowed with it. | Not held. Derivable: no paid CIS purchases in the tax month. |
| `Subcontractor` | Zero or more, no upper limit. | One per supplier on `/CIS/returns/all/:year/:month`. |
| → `Name` or `TradingName` | Exactly one of the two. `Name` is a structured person's name; `TradingName` is up to 56 characters. | Supplier `Name` only. We do not record whether a supplier is a person or a business. |
| → `WorksRef` | Optional, up to 20 characters. | Supplier `Code` would fit. |
| → `UnmatchedRate` | Optional. Only value is `yes`. | Not held as a flag. A 30% rate implies it. **(to confirm)** |
| → `UTR` | Optional in the schema. | Supplier `WithholdingTaxReferences` entry named `UTR Number`. |
| → `CRN` | Optional. Company number. | Not held for CIS. |
| → `NINO` | Optional. | `WithholdingTaxReferences` entry named `NI Number` on some suppliers. |
| → `VerificationNumber` | Optional. `V`, 10 digits, then up to two letters. No slash. | `WithholdingTaxReferences` entry named `Verification Number`. Our own check allows 7 to 10 digits and a `/` before the letters, so values need tidying before sending. |
| → `TotalPayments` | Not negative. Type is "whole units": pounds only. Maximum 99,999,999. | Gross (labour + materials, no VAT) from `returnsController`. |
| → `CostOfMaterials` | As `TotalPayments`. | Materials from `returnsController`. |
| → `TotalDeducted` | Not negative. Pounds and pence. | CIS deduction from `returnsController`. |
| `Declarations/EmploymentStatus` | Optional, yes/no. | Not held. |
| `Declarations/Verification` | Optional, yes/no. | Not held. |
| `Declarations/InformationCorrect` | Required. Only value is `yes`. | Not held. |
| `Declarations/Inactivity` | Optional. Only value is `yes`. | Not held. |

Points that follow from this:

- **No negative values.** HMRC's guidance says to enter 0 instead. **(HMRC)**
- **Whole pounds.** The two payment fields are whole-pound types, while a comment in `cisCheckService.js` says the CIS300 wants pounds and pence. The rounding rule (up, down or nearest) is in HMRC's "quality standard and business validation specification 2.2", which this research did not read. Settle it before building.
- **Which identifiers to send for whom.** The schema leaves UTR, NINO, CRN and verification number all optional; the validation specification says which are needed for which kind of subcontractor. The usual rule is that the verification number is only sent for subcontractors on the unmatched (30%) rate. **(to confirm)**
- **The employment status declaration matters.** HMRC says the return must declare that the subcontractors listed are not employees, and a wrong status can bring a penalty of up to £3,000. **(HMRC)** A person, not the app, must make these declarations each month.

### 3.4 The IRmark

A fingerprint of the return that lets us prove what we sent. From HMRC's generic IRmark specification **(HMRC)**:

1. Take the `Body` of the message with the `IRmark` element left out.
2. Canonicalise the XML (c14n).
3. Hash it with SHA-1.
4. Base64 encode the result (28 characters) and put it in `<IRmark Type="generic">` in the header.
5. Show and print the same hash in base32 (32 characters, upper case) for people to read.

HMRC recalculates it. Error `2021` means it did not match; `2022` means it was missing. The CIS monthly return error list includes both codes, so treat the IRmark as required. HMRC's success response carries a signed receipt with the same IRmark. Keep that receipt with the XML we sent: the law presumes HMRC's copy is right unless we can prove otherwise.

---

## 4. The conversation with the Transaction Engine

From the Document Submission Protocol 2.0 **(HMRC)**. A submission is not finished when HMRC first replies.

1. **Submit.** POST the GovTalkMessage.
2. **Acknowledgement.** HMRC replies with a `CorrelationID`, an address to poll, and a `PollInterval` in seconds. This only means "received". It does not mean accepted.
3. **Poll.** Wait at least the poll interval, then send a poll message with the same `Class` and the `CorrelationID`. Repeat while HMRC keeps answering with an acknowledgement.
4. **Response or error.** A business response means the return passed. For the CIS300 the success message is code `9007`, "The CIS300 Monthly Return has been processed and passed full validation". An error response lists what failed, for example `5012` for a value that breaks the schema.
5. **Delete.** Send a delete request so HMRC removes its stored copy of the response. If we do not, HMRC removes it after 60 days. After an error, correct the return and send it as a new submission.

Addresses **(HMRC)**:

| Purpose | Address |
|---------|---------|
| Test, submit | `https://test-transaction-engine.tax.service.gov.uk/submission` |
| Test, poll | `https://test-transaction-engine.tax.service.gov.uk/poll` |
| Live, submit | `https://transaction-engine.tax.service.gov.uk/submission` |

---

## 5. Testing, in order

**(HMRC)** unless marked.

1. **Schema check on our side.** Validate every generated return against `CISreturn-v1-2.xsd` and compare with HMRC's "Valid samples" pack.
2. **CIS Desktop Checker / Local Test Service.** HMRC's offline tools. They check the body of the message only.
3. **External Test Service.** The test Transaction Engine checks the envelope and test credentials, then passes the body to HMRC's validation service. Needs the Vendor ID and test credentials.
4. **Recognition scenarios**, if SDST says we need recognition.
5. **Test in live.** Send to the live address with our real credentials and the `-TIL` class. HMRC validates the return and discards it. Only if the CIS service supports it. **(to confirm)**
6. **First live return.** File one month both ways: through hcs-app, and check the result on HMRC's website.

---

## 6. What hcs-app already has, and what it lacks

**Already there (code):**

- The figures per subcontractor per tax month: `returnsController.js`, `/CIS/returns/all/:year/:month`.
- Tax month dates: `taxService.getCurrentMonthlyReturn()`.
- Deadline reminders: `cisReturnReminderService.js`.
- Encrypted storage for a Gateway user ID, password, PAYE reference and Accounts Office reference: `payrollConfig`.
- A GovTalk sender written for payroll: `services/hmrcRtiService.js`.

**Do not reuse the payroll sender as it stands (code).** It has never been used live, because payroll runs in Staffology, and it differs from the protocol in ways that matter:

- It treats the first acknowledgement as "accepted". It never polls for the real result and never sends the delete request.
- It has no IRenvelope, IRheader or IRmark.
- Its live address is `https://www.tax.service.gov.uk/submission`, not the one in HMRC's guide.
- It sends no vendor details.
- It sends fraud prevention headers. HMRC's XML guides do not mention these; they belong to the REST APIs. Harmless, but not needed.

**Missing:**

- The company's own UTR, and a place to set it.
- Any record of a return: there is no model for one, so nothing stores that a month was filed, by whom, or HMRC's receipt.
- The declarations, and a nil return.
- Whether each subcontractor is a person or a business, and a tidy verification number.
- **Everyone who was paid.** The returns page lists a supplier only if they have a well-formed verification number. A real return must list every subcontractor paid in the month, including any at 0%. Anyone the filter drops today would be left off the return.

---

## 7. Proposed build, in steps

Each step is its own branch and pull request.

1. **A return record.** New INTERNAL model `cisReturn`, one per tax month: the period, a frozen copy of the figures, status (draft, sent, accepted, rejected), who sent it and when, the XML, the IRmark, the correlation ID and HMRC's response. The figures are frozen when the return is prepared so later changes in KashFlow cannot alter what we say we filed.
2. **Checks before sending.** A page listing what blocks the month: subcontractors paid but missing a UTR or name type, negative figures, purchases with no tax month, company details not set.
3. **Settings.** Company UTR, Accounts Office reference, PAYE reference, Gateway user ID and password (encrypted, like payroll), Vendor ID. Admin only.
4. **XML builder.** Builds the IRenvelope from a frozen return, validates it against the schema, and adds the IRmark. Pure functions with unit tests against HMRC's sample files. Sends nothing.
5. **Gateway client.** One shared service for submit, poll, delete and error parsing, with test and live addresses. Later the payroll sender can move onto it.
6. **The filing page.** Review the figures, tick the declarations, send, watch the status, then view and print the receipt. Includes nil returns. Needs its own permission: sending to HMRC is a bigger step than viewing figures.
7. **Test with HMRC**, then first live month alongside the website.

Safeguards to build in:

- A switch in settings that keeps the app in test mode until someone turns live filing on.
- One accepted return per tax month; refuse a second.
- Never log the Gateway password or the full XML envelope.
- A person presses send. No scheduled or automatic filing.

---

## 8. The rules the feature must respect

- **Deadline:** the return for the tax month ending on the 5th must reach HMRC by the 19th. **(HMRC)**
- **Every month, from 6 April 2026:** file a return, or a nil return, or tell HMRC in advance with an inactivity request. **(CIPP article; HMRC's page states the monthly requirement without the date)**
- **Late filing penalties:** £100 at one day late, £200 at two months, then the higher of £300 or 5% of the deductions at six and at twelve months. **(HMRC)**
- **Corrections:** how to amend a return already accepted was not researched. Assume it is done on HMRC's website or by phone until confirmed.

---

## 9. Decisions needed

1. Is this worth building, given filing on HMRC's website takes a few minutes a month? The gain is one less place to retype figures and a stored receipt beside our own figures.
2. Who may press send: admin only, or the Director group as well?
3. Is the Gateway account that files CIS today a company account we are happy to store (encrypted) in hcs-app?
4. Should the people check in step 2 of section 7 be built first on its own? It is useful even if we keep filing by hand, because it shows anyone the return page leaves out.

---

## Sources

HMRC and others, read 2026-12-13:

- [Construction Industry Scheme Online: support for software developers](https://www.gov.uk/government/collections/construction-industry-scheme-online-support-for-software-developers)
- [Schema and technical specifications for CIS](https://www.gov.uk/government/publications/construction-industry-scheme-schema-and-technical-specifications): return schema v1.2, error messages v1.1, validation specification 2.2 (not read), valid samples (not read), recognition pack (not read)
- [CIS generic technical specifications](https://www.gov.uk/government/publications/construction-industry-scheme-generic-technical-specifications): test service guide 2.5, hints and tips on GovTalk and IRheader 1.3a, core schema v2.0 (none of the three read)
- [Basic guide for XML software developers](https://www.gov.uk/guidance/basic-guide-for-xml-software-developers)
- [Register as a software developer](https://www.gov.uk/government/collections/register-as-a-software-developer)
- [Transaction Engine: Document Submission Protocol 2.0](https://www.gov.uk/government/publications/transaction-engine-document-submission-protocol)
- [HMRC IRmark: generic IRmark specification](https://www.gov.uk/government/publications/hmrc-irmark-generic-irmark-specification)
- [File your monthly returns](https://www.gov.uk/what-you-must-do-as-a-cis-contractor/file-your-monthly-returns)
- [CIS commercial software suppliers](https://www.gov.uk/government/publications/construction-industry-scheme-cis-commercial-software-suppliers/construction-industry-scheme-cis-commercial-software-suppliers)
- [CIPP: CIS, what is changing in April 2026](https://www.cipp.org.uk/resources/news/cis-what-is-changing-in-april-2026.html) (not an HMRC source)

The HMRC schema pages were last updated in September 2022. Section 2 asks SDST whether they are still current.
