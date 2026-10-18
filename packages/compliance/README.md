# @handy-os/compliance

Retention, erasure, the eval-fixture pipeline and its gate, and the processor register (WP11;
TECHNICAL-DECISIONS.md decision 22; PRD non-negotiables 2 and 10). The DPIA and the readable
register are drafts in [`docs/compliance/`](../../docs/compliance/), for review before the live trial.

## How a row loses its personal data

The application role cannot delete a row (AGENTS.md), and the rows that point at one would break if it
went. So erasure and retention **redact in place**: the row stays with its personal content removed
and a mark saying when (`erased_at` or `redacted_at`), the stored file is deleted from the object store,
and each change is written with its own event (`party.erased`, `party.identifier_erased`,
`property.redacted`, `turn.redacted`, `casefile.redacted`, `document.erased`, `bridge.redacted`,
`exception.redacted`) whose payload is the reason and the request id. The event record is untouched.
An erased phone number or email address holds `erased:<its id>`, so nothing can reach or match the
person by it again. Files are deleted before rows are marked, so a failed delete is retried.

## Rules and what proves them

| Rule                                                                                                                                                                                | Where                                                  | Proved by                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| A verified erasure removes the person's name, numbers, email, property address, messages, the desk's case record, photos, recordings, transcripts, the call whisper and Ben's notes | `erasure.ts` `eraseParty`, `redact.ts`                 | V1 journey `erasure-request-forgets-the-customer` (`apps/api/src/compliance-journeys.test.ts`); `erasure.test.ts` "removes their words…" |
| Erasure keeps invoices, quotes, payments, the ledger, certificates and receipts (legal obligation), and records counts of what it redacted and kept                                 | `erasure.ts` `KEPT_DOCUMENT_KINDS`, `erasure_requests` | the same journey (`invoice-kept`); `erasure.test.ts`                                                                                     |
| Erasure and retention leave the event record unchanged and write ids and reasons only                                                                                               | `redact.ts`                                            | both journeys (`eventRecordIntact`); `erasure.test.ts`                                                                                   |
| An erasure is recorded before it is carried out, and a failed one finishes on the next attempt                                                                                      | `erasure.ts`                                           | `erasure.test.ts` "finishes a request whose file delete failed…"                                                                         |
| Erasure is refused for a handyman or staff, and while work is in hand                                                                                                               | `erasure.ts`                                           | `erasure.test.ts` "refuses…"; `compliance-journeys.test.ts` (409 from the route)                                                         |
| Only `data.erase` (owner, admin, operator) may erase, through `POST /v1/desk/people/:partyId/erasure`                                                                               | `packages/contracts` `roles.ts`, `api.ts`; `apps/api`  | `apps/api/src/routes.test.ts` (401 for everyone signed out); `compliance-journeys.test.ts`                                               |
| Each record kind has its own retention period, as configuration with conservative defaults                                                                                          | `retention-policy.ts`                                  | `retention.test.ts` "has conservative defaults…", "reads a shorter period…"                                                              |
| Recordings go at 90 days, transcripts at a year, messages, the closed case record and customer media at two years; job and financial records are not swept                          | `retention.ts` `sweepRetention`                        | V1 journey `retention-ages-out-recordings-and-media`; `retention.test.ts`                                                                |
| Retention runs nothing until the business switches it on                                                                                                                            | `retention-policy.ts`, `apps/worker` hourly pass       | `retention.test.ts` "does nothing while it is switched off"                                                                              |
| A production fixture is pseudonymised, reviewed by a person and stamped before it may be used                                                                                       | `pseudonymise.ts`                                      | `fixture-gate.test.ts` "the pseudonymisation pipeline"                                                                                   |
| A fixture cannot enter `packages/evals/fixtures` without passing the pipeline; it leaves when its keep-until date passes                                                            | `fixture-gate.ts`                                      | `fixture-gate.test.ts` "admits nothing under packages/evals/fixtures…" (runs over the real directory)                                    |
| Photos lose their EXIF, XMP, IPTC, comments and PNG text chunks; anything but JPEG or PNG is refused                                                                                | `photo-metadata.ts`                                    | `photo-metadata.test.ts`                                                                                                                 |
| The processor register lists every processor and its no-training term, and the page matches the data                                                                                | `processors.ts`, `docs/compliance/processors.md`       | `processors.test.ts`                                                                                                                     |

Kept elsewhere, by ownership:

| Rule                                                                                                                                 | Where                                                                                 | Proved by                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Marketing consent is a flag separate from service contact; a STOP withdraws it; marketing waits for it when the business requires it | `packages/identity/src/consent.ts` (the consent ledger), `packages/comms/src/gate.ts` | `packages/comms/src/gate.test.ts` "marketing waits for consent…"                                         |
| STOP handling                                                                                                                        | `packages/comms/src/opt-out-detect.ts`, `packages/identity/src/consent.ts`            | `packages/comms/src/inbound.test.ts` (a STOP is recorded); `gate.test.ts` "a plain STOP bars marketing…" |
| The recorded-call notice is configuration and is played before a recorded call connects                                              | `packages/comms/src/call-settings.ts` (`call.recording_notice`), `call-bridge.ts`     | `packages/comms/src/call-bridge.test.ts` "reads the notice when it is spoken…"                           |

## Configuration

| Setting                                    | Default | Meaning                                                       |
| ------------------------------------------ | ------- | ------------------------------------------------------------- |
| `compliance.retention_enabled`             | off     | The retention sweep removes nothing until this is `true`      |
| `compliance.retention.call_recording_days` | 90      | Call audio                                                    |
| `compliance.retention.transcript_days`     | 365     | Transcript documents and the words on a call's turn           |
| `compliance.retention.customer_media_days` | 730     | Customers' photos and videos                                  |
| `compliance.retention.conversation_days`   | 730     | Message words, and the desk's record of a closed conversation |
| `compliance.retention.transient_days`      | 30      | Anything recorded as `transient`                              |
| `compliance.retention.fixture_days`        | 365     | Production eval fixtures, from their review                   |
| `compliance.marketing_requires_consent`    | off     | Marketing sends wait for a live marketing consent             |

The periods are assumptions: the PRD does not fix them (section 11), and the DPIA lists them for review.

## Making a fixture from a production conversation

```ts
import { pseudonymiseFixture, stampReviewed, stripPhotoMetadata } from '@handy-os/compliance';

const { fixture, review } = pseudonymiseFixture(raw, { names: ['…'], addresses: ['…'] });
// A person reads every string in `review` and edits `fixture` until nothing identifies anyone.
const admitted = stampReviewed(fixture, { by: 'ben', on: '2026-11-03', retentionDays: 365 });
// Write `admitted` under packages/evals/fixtures/<suite>/; photos through stripPhotoMetadata first.
```

## Not built here

- Stripping photo metadata on intake (only fixtures are stripped).
- Deleting Twilio's own copy of a recording after the worker copies it.
- Erasure of a handyman's or staff member's records (tax and pay obligations; by hand, with the adviser).
- A desk page for the erasure command; the API route is built and the web app does not call it yet.
