# @handy-os/compliance

Retention, erasure, the eval-fixture pipeline and its gate, and the processor register (WP11;
TECHNICAL-DECISIONS.md decision 22; PRD non-negotiables 2 and 10). The DPIA and the readable
register are drafts in [`docs/compliance/`](../../docs/compliance/), for review before the live trial.

## How a row loses its personal data

The application role cannot delete a row (AGENTS.md), and the rows that point at one would break if it
went. So erasure and retention **redact in place**: the row stays with its personal content removed
and a mark saying when (`erased_at` or `redacted_at`), the stored file is deleted from the object store,
and each change is written with its own event (`party.erased`, `party.identifier_erased`,
`job.redacted`, `objective.redacted`, `job.completion_redacted`, `quote.version_redacted`,
`property.redacted`, `turn.redacted`, `casefile.redacted`, `document.erased`, `bridge.redacted`,
`exception.redacted`, `agent.rationale_redacted`, `inbound_receipt.redacted`, `email_log.redacted`) whose payload is the reason and the request id. The event record is untouched.
An erased phone number or email address holds `erased:<its id>`, so nothing can reach or match the
person by it again. Files are deleted before rows are marked, so a failed delete is retried.

## Rules and what proves them

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Where                                                                                                | Proved by                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A verified erasure removes the person's name, numbers, email (their spam tags included), property address, messages, the desk's case record, photos, recordings, transcripts, call summaries, the call whisper, Ben's notes (the office's notes on the person, and on a home whose address goes) and the agents' rationales on their cases                                                                                                                                                                                                                 | `erasure.ts` `eraseParty`, `redact.ts`                                                               | V1 journey `erasure-request-forgets-the-customer` (`apps/api/src/compliance-journeys.test.ts`); `erasure.test.ts` "removes their words…"; `landlord-erasure.test.ts` "removes the office's notes…" |
| A message intake could not take in is kept with its words before it is a turn; erasure removes the ones sent from the person's numbers, and retention removes it with the messages                                                                                                                                                                                                                                                                                                                                                                         | `erasure.ts`, `retention.ts`, `redact.ts` `redactInboundReceipt`                                     | `erasure.test.ts` "removes a kept message…"; `retention.test.ts` "removes a kept message…"                                                                                                         |
| Erasing a customer erases any payer they named on a quote                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `erasure.ts`                                                                                         | `erasure.test.ts` "erases the payer they named"                                                                                                                                                    |
| Erasure keeps invoices, quotes, payments, the ledger, certificates, receipts and price photos (legal obligation), and records counts of what it redacted and kept                                                                                                                                                                                                                                                                                                                                                                                          | `erasure.ts` `KEPT_DOCUMENT_KINDS`, `erasure_requests`                                               | the same journey (`invoice-kept`); `erasure.test.ts`                                                                                                                                               |
| Erasure and retention leave the event record unchanged and write ids and reasons only                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `redact.ts`                                                                                          | both journeys (`eventRecordIntact`); `erasure.test.ts`                                                                                                                                             |
| An erasure is recorded before it is carried out, and a failed one finishes on the next attempt                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `erasure.ts`                                                                                         | `erasure.test.ts` "finishes a request whose file delete failed…"                                                                                                                                   |
| A home's certificates are kept documents (`certificate`): erasure and retention leave the file, and `home_papers` holds only ids, the kind, the day it runs out and what the landlord typed from the paper (a gas record's issue date, an energy certificate's or a licence's number, whether the tenant was given the certificate)                                                                                                                                                                                                                        | `erasure.ts` `KEPT_DOCUMENT_KINDS`; `packages/orchestration` `home-papers.ts`                        | `retention.test.ts` "changes only turns, documents and case files…" (the kept kinds)                                                                                                               |
| Erasing a tenant ends their tenancy, removes the name they were added under and, on repairs they reported, their days and words; on a landlord's own job they were only noted on for the visit, only the days they gave go, and the landlord's words, quote text and named payer stay. Erasing a landlord also stops their link, removes the words of Ben's notes about them, removes the words of their homes' files (where things are, and each inventory item's name, make and model) and the photos of its items and ends the tenancies in their homes | `erasure.ts`, `redact.ts` `redactTenancy`, `redactLandlordNote`, `redactHomePlace`, `redactHomeItem` | `landlord-erasure.test.ts`                                                                                                                                                                         |
| Erasing a homeowner ends their account in Your homes (no link opens, the customer role goes), cannot be undone by the job they paid for, and clears the getting-in words they wrote on a home other people share and the words they left for a visit on its job; the office's words stay. A pass of retention leaves `portal_accounts` as it is                                                                                                                                                                                                            | `erasure.ts` `eraseParty`, `packages/identity` `portal.ts` `notes.ts`                                | `landlord-erasure.test.ts` "closes the account, stops its link…"; `retention.test.ts` "changes only turns, documents and case files…"                                                              |
| Erasing a landlord takes their booked visits out of the diary, stops their report links and removes the photos and words of their visits. Erasing a tenant removes the photos and words of the visits made while they rented the home                                                                                                                                                                                                                                                                                                                      | `erasure.ts`, `redact.ts` `redactHomeVisitCheck`                                                     | `apps/api/src/home-visits.test.ts` "erasing someone whose home was visited"                                                                                                                        |
| Erasure is refused for a handyman (their Gas Safe card included) or staff, and while work is in hand                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `erasure.ts`                                                                                         | `erasure.test.ts` "refuses…"; `compliance-journeys.test.ts` (409 from the route)                                                                                                                   |
| Only `data.erase` (owner, admin, operator) may erase, through `POST /v1/desk/people/:partyId/erasure`                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `packages/contracts` `roles.ts`, `api.ts`; `apps/api`                                                | `apps/api/src/routes.test.ts` (401 for everyone signed out); `compliance-journeys.test.ts`                                                                                                         |
| Each record kind has its own retention period, as configuration with conservative defaults                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `retention-policy.ts`                                                                                | `retention.test.ts` "has conservative defaults…", "reads a shorter period…"                                                                                                                        |
| Recordings go at 90 days, transcripts at a year, messages, the closed case record and customer media at two years; job and financial records, landlords, tenancies, Ben's notes on landlords, the office's notes on customers and homes, a home's certificates, a home's file (where things are and its inventory, with each item's photo) and home visits with their photos are not swept (a room's clip is, at a year)                                                                                                                                   | `retention.ts` `sweepRetention`                                                                      | V1 journey `retention-ages-out-recordings-and-media`; `retention.test.ts`                                                                                                                          |
| A retention pass changes only turns, kept messages, kept staff emails, documents and case files, and never a kept document kind, even one recorded as `transient`                                                                                                                                                                                                                                                                                                                                                                                          | `retention.ts` `due`, `KEPT_DOCUMENT_KINDS`                                                          | `retention.test.ts` "changes only turns, documents and case files…", "removes a kept message that never became a turn once the conversation period runs out"                                       |
| Erasure removes the customer's words from the job's title and scope, the quote's prose and the completion's reason and access notes; the quote's lines and amounts and the handyman's work record stay                                                                                                                                                                                                                                                                                                                                                     | `erasure.ts`, `redact.ts`, `@handy-os/quoting` `redactQuoteVersionWords`                             | `erasure.test.ts` "the customer's words on the job's own records"                                                                                                                                  |
| Mail kept from a staff address (the email log) goes with the person who sent it, found by the party stamped when it was kept or by the sender's email address, attachments included; it ages out with the conversation period                                                                                                                                                                                                                                                                                                                              | `erasure.ts` `keptEmailsOf`, `redact.ts` `redactEmailLog`, `retention.ts`                            | `erasure.test.ts` "removes mail the customer sent to a staff address"; `retention.test.ts` "removes a kept staff email and its attachment…"                                                        |
| Retention runs nothing until the business switches it on                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `retention-policy.ts`, `apps/worker` hourly pass                                                     | `retention.test.ts` "does nothing while it is switched off"                                                                                                                                        |
| The switch and each period are written only as values the policy reader accepts, through the one settings writer                                                                                                                                                                                                                                                                                                                                                                                                                                           | `retention-policy.ts` `setRetentionEnabled`, `setRetentionDays`                                      | `retention.test.ts` "reads a shorter period…", "refuses a retention value…"                                                                                                                        |
| A production fixture is pseudonymised, reviewed by a person and stamped before it may be used                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `pseudonymise.ts`                                                                                    | `fixture-gate.test.ts` "the pseudonymisation pipeline"                                                                                                                                             |
| A fixture cannot enter `packages/evals/fixtures` without passing the pipeline; CI refuses it after its keep-until date passes                                                                                                                                                                                                                                                                                                                                                                                                                              | `fixture-gate.ts`                                                                                    | `fixture-gate.test.ts` "admits nothing under packages/evals/fixtures…" (runs over the real directory)                                                                                              |
| Photos lose their EXIF, XMP, IPTC, comments and PNG text chunks; anything but JPEG or PNG is refused                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `photo-metadata.ts`                                                                                  | `photo-metadata.test.ts`                                                                                                                                                                           |
| The processor register lists every processor and its no-training term, with the page’s processor names checked against the data                                                                                                                                                                                                                                                                                                                                                                                                                            | `processors.ts`, `docs/compliance/processors.md`                                                     | `processors.test.ts`                                                                                                                                                                               |

Kept elsewhere, by ownership:

| Rule                                                                                                                                 | Where                                                                                 | Proved by                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Marketing consent is a flag separate from service contact; a STOP withdraws it; marketing waits for it when the business requires it | `packages/identity/src/consent.ts` (the consent ledger), `packages/comms/src/gate.ts` | `packages/comms/src/gate.test.ts` "marketing waits for consent…"                                         |
| STOP handling                                                                                                                        | `packages/comms/src/opt-out-detect.ts`, `packages/identity/src/consent.ts`            | `packages/comms/src/inbound.test.ts` (a STOP is recorded); `gate.test.ts` "a plain STOP bars marketing…" |
| The recorded-call notice is configuration and is played before a recorded call connects                                              | `packages/comms/src/call-settings.ts` (`call.recording_notice`), `call-bridge.ts`     | `packages/comms/src/call-bridge.test.ts` "reads the notice when it is spoken…"                           |

For the desk’s lookup and confirmation controls, see [the web guide](../../apps/web/README.md).

The erasure request body names `verifiedBy`: `same_number` for a request from the number on record,
`call_back` for a call back to that number, or `written` for a written request matched to the address
on record. Verification evidence stays outside the event payload.

Erasure keeps a property when another customer has a job there, or another party owns or manages it;
this includes service properties linked only through `jobs.propertyId`. Kept properties appear in the
request's counts (`erasure.test.ts`). An open payable checkout also counts as work in hand: erasure
refuses with `work_in_hand` and does not cancel it or contact Stripe. Eligibility is checked under
locks before file deletion and again before redaction. Checkout admission shares those locks and
refuses a customer with an unfinished erasure request or an erased contact
(`apps/api/src/checkout-erasure.test.ts`).

Customer erasure replaces the current `customerTimeframe.label` with `[erased]` and removes
`scope.originalCustomerTimeframe`, including its copied timing label. The remaining current timing
fields stay; each changed job records `job.redacted` (`redactJob`, `erasure.test.ts`).

### Free text on the job's own records: what goes and what stays

The job, its quote and its completion are kept, and each holds free text. Erasure draws the line by
whose words they are and what the kept record needs (`erasure.ts`, `redact.ts`; proved by
`erasure.test.ts` "the customer's words on the job's own records").

| Record                                                                                          | On erasure                  | Why                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `objectives.title`                                                                              | replaced with `[erased]`    | The customer's description of the work, used as a label. Nothing kept depends on it.                                                                                                             |
| `jobs.scope`: `summary`, and each line's `title`, `detail`, `assumptions`, `notIncluded`        | replaced with `[erased]`    | Their account of their home and the job, taken down before anything was sold. Each line keeps its `lineId` and `category`, and every other key of the scope stays.                               |
| `quote_versions`: `explanation`, `clarification`, `open_questions`, `messaging`                 | replaced, emptied or nulled | Prose about the customer's situation: the page's opening words, the handyman's answer about their home, the unsettled questions. No amount depends on any of it.                                 |
| `job_completions.reason`                                                                        | replaced with `[erased]`    | The customer's own words on why they were not happy. The verdict stays.                                                                                                                          |
| `job_completions.access_notes`                                                                  | replaced with `[erased]`    | How to get into their home, as the property's own access notes already go.                                                                                                                       |
| `quote_lines` (description, time, price, the customer's answer) and every amount on the version | **kept**                    | What was sold and for how much: the record the invoice carries and the law keeps for six years. Written by the quote agent and the handyman as a description of work, not the customer's words.  |
| `job_completions`: verdict, sign-offs, `snags`, `extras`                                        | **kept**                    | The handyman's record of the work done and left to do, which is what a workmanship claim is answered from inside the limitation period. With the name, numbers and address gone it names nobody. |
| The event record                                                                                | **never altered**           | It holds ids and state only.                                                                                                                                                                     |

A replaced value is `[erased]` rather than empty where the table's own checks need one (a reason
beside `not_happy`, something reported on a completion). Quote rows are written only by the price
writer, so the quote's prose goes through `redactQuoteVersionWords` in `@handy-os/quoting`, which
writes no price. These rows carry no redaction mark of their own: a row is found by its content, so
erasing a customer again after this change reaches words an earlier erasure left (each such event
is keyed by its request). A customer erased before 12 Nov 2026 still has these words; ask for their
erasure again to remove them.

The kept lines and the handyman's snags and extras are free text and are not read for personal
detail a person might have typed into them. That is a judgement for the DPIA review, not something
the code can settle.

Customer erasure also follows the job's `masked_sessions.customerPartyId` link to turns on that
job, including relayed copies in the handyman's conversation, and to recordings of calls initiated
by the handyman. His records on unrelated jobs remain untouched. Proved by
`apps/api/src/masked-erasure.test.ts`.

Late recordings and transcripts cannot restore an erased party's or call's content: admission and
storage check the erased state inside their transactions (`packages/comms/src/call-content.ts`,
`recording-copy.test.ts`, `erasure.test.ts`).

## The customer privacy notice

The web app publishes the notice at `/privacy` (`apps/web/src/privacy`, where its wording and sign-off
live). `loadPrivacyNotice` (`privacy-notice.ts`) gives it what is the business's own: the trading
name, the privacy contact, the retention periods and the processors. The contact is the
`compliance.privacy_contact` setting, written only through `setPrivacyContact`; unset, the notice
gives the desk's numbers and nothing is made up. The periods are given only while the sweep is on, so
the notice never promises a period nothing applies. The processors are the register's `in_use`
entries, in its words. Proved by `privacy-notice.test.ts` and `apps/api/src/privacy-notice.test.ts`.

## Configuration

| Setting                                    | Default | Meaning                                                       |
| ------------------------------------------ | ------- | ------------------------------------------------------------- |
| `compliance.retention_enabled`             | off     | The retention sweep removes nothing until this is `true`      |
| `compliance.retention.call_recording_days` | 90      | Call audio                                                    |
| `compliance.retention.transcript_days`     | 365     | Call turns' words and summaries, and their case-file copies   |
| `compliance.retention.customer_media_days` | 730     | Customers' photos and videos                                  |
| `compliance.retention.conversation_days`   | 730     | Message words, and the desk's record of a closed conversation |
| `compliance.retention.transient_days`      | 30      | Anything recorded as `transient`                              |
| `compliance.retention.fixture_days`        | 365     | Production eval fixtures, from their review                   |
| `compliance.marketing_requires_consent`    | off     | Marketing sends wait for a live marketing consent             |
| `compliance.privacy_contact`               | unset   | The email and postal address the privacy notice gives         |

The transcript cutoff also clears the case-file copy's call text and amendments, even in an open
case. Each sweep selects only case files with expired transcript content, within its case-file limit;
it releases their locks before deleting stored files (`retention.test.ts`).

A bridged call's transcript is kept as the words on the call's turn and its case-file copy, and its
summary beside the words on the turn, which is where retention and erasure remove them. No `voice_note_transcript` document is recorded for it: no
file was ever written under its key, so the row stood for nothing (`call-bridge.test.ts` "fills an
empty turn once the recording can be read"). A call transcribed before 12 Nov 2026 still has such a
row; the sweep and erasure mark it erased like any other, and deleting its absent file is not an
error.

## Switching retention on (runbook)

The sweep is **off** and stays off until the founder decides otherwise. This is what that decision
does and how it is carried out.

**What the first passes remove, with the default periods.** For the one business the worker runs
for, each hourly pass takes up to 500 records of each sort, oldest first, so a backlog is worked
off over several hours.

| Older than | What goes                                                                                                                                                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 90 days    | The stored audio of every call (`call_recording` documents).                                                                                                                                                                                                                                                 |
| 365 days   | The words of every call's transcript and its summary: on the call's turn, and the transcript's copy on its case file, open or closed.                                                                                                                                                                        |
| 730 days   | Every photo and video a customer sent, whatever job it belongs to; the words, subject and attachments of every message either way, the handyman's own conversations with the desk included, and of a kept message that never became one; and the desk's whole record of a conversation closed that long ago. |
| 30 days    | Anything recorded as `transient`. Nothing is recorded that way today.                                                                                                                                                                                                                                        |

**What it never touches.** It changes `turns`, `inbound_receipts`, `email_log` (a kept staff email's sender, subject, words and
attachments, past the conversation period; its files go as `email_attachment` documents), `documents` and `case_files` and
no other table: not a person's name, number or address, not a job, a quote or its lines, an invoice, a payment, the
ledger or a completion. Among documents it never removes an invoice, a quote, a certificate, a
receipt or a price photo, whatever class one was recorded under, nor (recorded as job records, as
they are) the handyman's before and after photos or a signature. A message recorded as a job or financial record keeps its words. Another
business is never read. Proved by `retention.test.ts` "changes only turns, documents and case
files, and never a financial or job record", which compares every other table row for row. "removes
a kept message that never became a turn once the conversation period runs out" proves the pass on
`inbound_receipts`.

**What cannot be undone.** A deleted file and a redacted message are gone. Switching the sweep off
again stops further passes and brings nothing back. Twilio's own copy of a recording is not
removed (see "Not built here").

**Before switching on.**

1. The DPIA review has agreed the periods (they are assumptions until then).
2. Set each agreed period first; a period left unset keeps its default.
3. Know what is already past its period: on the day the sweep is switched on, everything older
   goes within hours. If photos of a job still in hand or in dispute are older than the media
   period, lengthen that period first. The sweep does not check a job's stage.

**How.** Through the one settings writer, never by editing a `settings` row. From the
[operator program](../../docs/deploy.md#the-privacy-notice):

```bash
node /app/dist/operator.js setting-set --business "$HANDY_BUSINESS_ID" --key compliance.retention.call_recording_days --value 90 --confirm
```

```bash
node /app/dist/operator.js setting-set --business "$HANDY_BUSINESS_ID" --key compliance.retention_enabled --value true --confirm
```

The program prints the warning and writes through `setRetentionEnabled` and `setRetentionDays`,
which call `writeSetting`, so each change is in `setting_versions` with who made it. To stop:
the same command with `--value false`.

**After.** The privacy notice starts printing the periods (it prints none while the sweep is off).
Each pass's redactions are in the event record as `turn.redacted`, `document.erased`,
`casefile.redacted` and `email_log.redacted` with `reason: retention`; a failed pass is reported by the worker as `retention`
and retried the next hour.

The periods are assumptions: the PRD does not fix them (section 11), and the DPIA calls for their review.

## Making a fixture from a production conversation

Storage and repository admission follow the [eval data rules](../../docs/handover/EVALS.md#9-data-rules).

```ts
import { pseudonymiseFixture, stampReviewed, stripPhotoMetadata } from '@handy-os/compliance';

const { fixture, review } = pseudonymiseFixture(raw, { names: ['…'], addresses: ['…'] });
// A person reads every string in `review` and edits `fixture` until nothing identifies anyone.
const admitted = stampReviewed(fixture, { by: 'ben', on: '2026-11-03', retentionDays: 365 });
// Store `admitted` in the private fixture store outside git; strip photo metadata first.
```

## Not built here

- Stripping photo metadata on intake (only fixtures are stripped).
- Deleting Twilio's own copy of a recording after the worker copies it.
- Erasure of a handyman's or staff member's records, their Gas Safe card included (tax and pay obligations; by hand, with the adviser).
