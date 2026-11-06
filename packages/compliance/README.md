# @handy-os/compliance

Retention, erasure, the eval-fixture pipeline and its gate, and the processor register (WP11;
TECHNICAL-DECISIONS.md decision 22; PRD non-negotiables 2 and 10). The DPIA and the readable
register are drafts in [`docs/compliance/`](../../docs/compliance/), for review before the live trial.

## How a row loses its personal data

The application role cannot delete a row (AGENTS.md), and the rows that point at one would break if it
went. So erasure and retention **redact in place**: the row stays with its personal content removed
and a mark saying when (`erased_at` or `redacted_at`), the stored file is deleted from the object store,
and each change is written with its own event (`party.erased`, `party.identifier_erased`,
`job.redacted`, `property.redacted`, `turn.redacted`, `casefile.redacted`, `document.erased`, `bridge.redacted`,
`exception.redacted`, `agent.rationale_redacted`) whose payload is the reason and the request id. The event record is untouched.
An erased phone number or email address holds `erased:<its id>`, so nothing can reach or match the
person by it again. Files are deleted before rows are marked, so a failed delete is retried.

## Rules and what proves them

| Rule                                                                                                                                                                                                                       | Where                                                           | Proved by                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| A verified erasure removes the person's name, numbers, email, property address, messages, the desk's case record, photos, recordings, transcripts, the call whisper, Ben's notes and the agents' rationales on their cases | `erasure.ts` `eraseParty`, `redact.ts`                          | V1 journey `erasure-request-forgets-the-customer` (`apps/api/src/compliance-journeys.test.ts`); `erasure.test.ts` "removes their words…" |
| Erasure keeps invoices, quotes, payments, the ledger, certificates, receipts and price photos (legal obligation), and records counts of what it redacted and kept                                                          | `erasure.ts` `KEPT_DOCUMENT_KINDS`, `erasure_requests`          | the same journey (`invoice-kept`); `erasure.test.ts`                                                                                     |
| Erasure and retention leave the event record unchanged and write ids and reasons only                                                                                                                                      | `redact.ts`                                                     | both journeys (`eventRecordIntact`); `erasure.test.ts`                                                                                   |
| An erasure is recorded before it is carried out, and a failed one finishes on the next attempt                                                                                                                             | `erasure.ts`                                                    | `erasure.test.ts` "finishes a request whose file delete failed…"                                                                         |
| Erasure is refused for a handyman or staff, and while work is in hand                                                                                                                                                      | `erasure.ts`                                                    | `erasure.test.ts` "refuses…"; `compliance-journeys.test.ts` (409 from the route)                                                         |
| Only `data.erase` (owner, admin, operator) may erase, through `POST /v1/desk/people/:partyId/erasure`                                                                                                                      | `packages/contracts` `roles.ts`, `api.ts`; `apps/api`           | `apps/api/src/routes.test.ts` (401 for everyone signed out); `compliance-journeys.test.ts`                                               |
| Each record kind has its own retention period, as configuration with conservative defaults                                                                                                                                 | `retention-policy.ts`                                           | `retention.test.ts` "has conservative defaults…", "reads a shorter period…"                                                              |
| Recordings go at 90 days, transcripts at a year, messages, the closed case record and customer media at two years; job and financial records are not swept                                                                 | `retention.ts` `sweepRetention`                                 | V1 journey `retention-ages-out-recordings-and-media`; `retention.test.ts`                                                                |
| Retention runs nothing until the business switches it on                                                                                                                                                                   | `retention-policy.ts`, `apps/worker` hourly pass                | `retention.test.ts` "does nothing while it is switched off"                                                                              |
| The switch and each period are written only as values the policy reader accepts, through the one settings writer                                                                                                           | `retention-policy.ts` `setRetentionEnabled`, `setRetentionDays` | `retention.test.ts` "reads a shorter period…", "refuses a retention value…"                                                              |
| A production fixture is pseudonymised, reviewed by a person and stamped before it may be used                                                                                                                              | `pseudonymise.ts`                                               | `fixture-gate.test.ts` "the pseudonymisation pipeline"                                                                                   |
| A fixture cannot enter `packages/evals/fixtures` without passing the pipeline; CI refuses it after its keep-until date passes                                                                                              | `fixture-gate.ts`                                               | `fixture-gate.test.ts` "admits nothing under packages/evals/fixtures…" (runs over the real directory)                                    |
| Photos lose their EXIF, XMP, IPTC, comments and PNG text chunks; anything but JPEG or PNG is refused                                                                                                                       | `photo-metadata.ts`                                             | `photo-metadata.test.ts`                                                                                                                 |
| The processor register lists every processor and its no-training term, with the page’s processor names checked against the data                                                                                            | `processors.ts`, `docs/compliance/processors.md`                | `processors.test.ts`                                                                                                                     |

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
fields stay; each changed job records `job.redacted` (`redactJobTimeframe`, `erasure.test.ts`).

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
| `compliance.retention.transcript_days`     | 365     | Transcript documents, call turns and their case-file copies   |
| `compliance.retention.customer_media_days` | 730     | Customers' photos and videos                                  |
| `compliance.retention.conversation_days`   | 730     | Message words, and the desk's record of a closed conversation |
| `compliance.retention.transient_days`      | 30      | Anything recorded as `transient`                              |
| `compliance.retention.fixture_days`        | 365     | Production eval fixtures, from their review                   |
| `compliance.marketing_requires_consent`    | off     | Marketing sends wait for a live marketing consent             |
| `compliance.privacy_contact`               | unset   | The email and postal address the privacy notice gives         |

The transcript cutoff also clears the case-file copy's call text and amendments, even in an open
case. Each sweep selects only case files with expired transcript content, within its case-file limit;
it releases their locks before deleting stored files (`retention.test.ts`).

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
- Erasure of a handyman's or staff member's records (tax and pay obligations; by hand, with the adviser).
