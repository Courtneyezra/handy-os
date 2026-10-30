# Data protection impact assessment: first release

> **DRAFT for human review before the live trial.** Nothing here is legal advice and nothing here has
> been signed off. It records what the code does, what it is for and the risks as the builders see
> them, so that the founder and an adviser can review it before any real customer's data is
> processed (PRD section 11; TECHNICAL-DECISIONS.md decision 22). Written for WP11.

Controller: Handy Services. Processors: [the processor register](processors.md). Retention and
erasure are built in `packages/compliance` ([its README](../../packages/compliance/README.md) cites the
journey or test that proves each rule).

## Why a DPIA

The first release records phone calls, keeps customers' photos and videos of their homes, lets AI
models read conversations and write replies, keeps a log of every agent decision, and builds
evaluation fixtures from production conversations. Recording calls and systematic automated
processing of conversations are the kinds of processing the ICO expects a DPIA for, and ICO guidance
treats testing and evaluation as a purpose of its own that needs its own assessment.

## The processing, entry by entry

### 1. Call recordings and transcripts

|                   |                                                                                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What              | Ben's call-first bridge and inbound calls are recorded dual-channel by Twilio, copied into Handy's object store, and transcribed by Deepgram. The transcript lands on the case as the call's turn; facts from it are extracted into the brief.                                                     |
| Whose             | Customers (and anyone else in the home who speaks), Ben, handymen.                                                                                                                                                                                                                                 |
| Purpose and basis | To keep an accurate record of what was asked for, so the job is scoped and quoted correctly without asking again. Legitimate interests; the Lawful Business Practice Regulations require that both parties are informed, not that they consent.                                                    |
| Informing         | A recorded-call notice is played to both legs before they are connected. The wording is configuration (`call.recording_notice` in `packages/comms/src/call-settings.ts`; default "This call is recorded so it can be kept on the job."). The final wording is an open question in PRD section 11.  |
| Retention         | Recording audio: 90 days by default. Transcript (the turn, transcript document and case-file copy, including amendments): 365 days by default. Both are settings (`compliance.retention.call_recording_days`, `compliance.retention.transcript_days`). Twilio's own copy: see the register's note. |
| Erasure           | The audio and transcript files are deleted and the turn's words removed on a verified erasure request.                                                                                                                                                                                             |
| Risks             | Recording a third party in the home; sensitive information said on a call (health, vulnerability); a recording kept longer than needed; a transcript error becoming a "fact".                                                                                                                      |
| Measures          | Notice on every bridged call; the shortest default period for audio; transcripts feed facts with their source, and Ben confirms call facts; access to recordings only through the desk.                                                                                                            |

### 2. Customer photos and videos

|                   |                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What              | Photos and videos a customer sends on WhatsApp are copied into the object store, described by a model (Google Gemini, reached through OpenRouter; directly only when the gateway is opted out), and shown to Ben and the offered or assigned handyman. |
| Purpose and basis | To scope and price the job without a visit. Legitimate interests / steps at the customer's request before a contract.                                                                                                                                  |
| Retention         | 730 days by default from receipt (`compliance.retention.customer_media_days`). Handymen's before-and-after photos are part of the job record and are not swept in this release.                                                                        |
| Erasure           | Files deleted and document rows marked erased on a verified erasure request.                                                                                                                                                                           |
| Risks             | Photos of the inside of a home can show people, children, documents, valuables and the address; photo metadata (EXIF) can carry GPS position and device identifiers.                                                                                   |
| Measures          | Private bucket, short-lived signed read links, only the job's handyman can read them; photo metadata stripped before any photo becomes an eval fixture (`stripPhotoMetadata`). Stripping metadata on intake is a follow-up (not built).                |

### 3. The decision log

|                   |                                                                                                                                                                                                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What              | Every agent decision is to be recorded as an `agent.decided` event (EVALS.md section 8). The event writer and review event are implemented; see [the desk guide](../../packages/desk/README.md) for implementation and regression proofs. Recording every turn is WP3 work.        |
| Purpose and basis | Accountability for automated decisions, replay, and promotion or demotion on the autonomy ladder. Legitimate interests.                                                                                                                                                            |
| Retention         | The event record is append-only and is never erased (AGENTS.md). The rationale is not in it: it is a `decision_rationales` row the event names by `decisionId`, emptied by erasure.                                                                                                |
| Risks             | A model-written rationale may name a person or repeat their words, so it requires erasable storage and a retention policy. The immutable event no longer contains that text; see the [desk guide](../../packages/desk/README.md) for the storage contract.                         |
| Measures          | The rationale is kept in an erasable `decision_rationales` row the event points at, so the event itself stays ids and state; erasure empties the row (`agent.rationale_redacted`), proved by `packages/compliance/src/erasure.test.ts`. The retention sweep does not reach it yet. |

### 4. The eval pipeline

|                       |                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What                  | Reviewed production conversations become eval fixtures (EVALS.md section 9), run against the agents in CI and nightly, with results sent to the eval vendor (Langfuse, TECHNICAL-DECISIONS.md decision 21; see the register).                                                                                                                                                                                                              |
| Purpose and basis     | Testing that the agents behave before a change ships: a distinct purpose from serving the customer. Legitimate interests, with the pseudonymisation below so that what is processed for testing no longer identifies anyone.                                                                                                                                                                                                               |
| How a fixture is made | `pseudonymiseFixture` replaces the names, numbers, addresses and email addresses it is given, then every phone number outside Ofcom's drama ranges, every email address outside `.invalid`, every full postcode (cut to its district) and every street address it finds; a person reviews the remaining free text; `stampReviewed` records the reviewer, the date, a keep-until date and a digest. Photos go through `stripPhotoMetadata`. |
| The gate              | Storage and repository admission follow the [eval data rules](../handover/EVALS.md#9-data-rules). The existing compliance validator checks review stamps, digests, expiry, personal data and photo metadata; its repository test scans committed fixtures. Enforcement at the private fixture store remains WP11 work.                                                                                                                     |
| Retention             | Production fixtures: 365 days from review by default; the gate fails a fixture past its date, so it must be removed or re-reviewed.                                                                                                                                                                                                                                                                                                        |
| Risks                 | Re-identification from free text (a nickname, a workplace, a neighbour); unauthorised copying from the private fixture store; the eval vendor training on fixtures.                                                                                                                                                                                                                                                                        |
| Measures              | Human review of free text; processor terms forbidding training; the eval vendor receives fixtures only, never live conversations. The first release uses new conversations only; nothing from the previous business is imported.                                                                                                                                                                                                           |

### 5. Customer context (profiling)

|                    |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What               | The desk reads, from what a customer tells us about the job, whose property it is in (their own home, a property they let, one they manage for others, business premises) and what matters most to them this time (hands-off, a list of small jobs, urgent, price, reassurance when they ask). The extraction pass records the customer's own words with how sure it is; code adds what the record already shows (a company named, a company email by its class only, how many jobs, an urgent timeframe); a rule in code (`readCustomerContext`) turns that into a reading, and an unsure reading is the default. It lives on the case file beside the brief (`context`), and Ben sees it with its evidence and marks it right or wrong. |
| Is it profiling    | Yes: an automated evaluation used to predict a customer's preferences (UK GDPR art. 4(4)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| State              | The shadow version only: the reading is made and recorded (`case.context_read`, axis values and bands, never the words) and nothing the customer sees changes. Tailored presentation is switched on only after Ben's marks show about 90% precision and the privacy-notice line below is live.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Purpose and basis  | To set out a quote in the way most useful to the customer: which words lead, and the order of the date tiers and service options. Legitimate interests (art. 6(1)(f)). The interest is a clearer quote; it is necessary because nothing less intrusive tailors anything; the impact is low, because price, date-tier prices, extras, the guarantee, terms and service are identical for every reading, and the customer can object.                                                                                                                                                                                                                                                                                                       |
| Art. 22            | Not engaged: no solely automated decision has a legal or similarly significant effect, because price, terms and access to service do not change. This holds only while the price fence holds: the price-parity tests (`apps/worker/src/customer-context-parity.test.ts`, `apps/api/src/customer-context-parity.test.ts`) and the lint fence on the price side (`eslint.config.mjs`).                                                                                                                                                                                                                                                                                                                                                      |
| What is never read | Age, sex, health, disability, pregnancy, race, religion, sexual orientation, gender reassignment, marital or family circumstance, who someone lives with or whether they live alone, nationality, or an area's demographics (Equality Act 2010 s.4; art. 9). The signal vocabulary is closed (`CONTEXT_SIGNAL_KINDS`, `packages/contracts`) and none of its kinds can hold these; a quote that says such a thing is never kept (`protectedDetailIn`); golden conversation 201 is the trap case.                                                                                                                                                                                                                                           |
| Retention          | With the case file (730 days by default), and redacted with it on erasure. Events carry no quote.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Risks              | A wrong confident reading shown to a customer; a proxy for a protected characteristic slipping in through the words quoted; the reading reaching a price; telling the customer their segment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Measures           | Shadow first, with Ben's marks as the precision measure; an unsure reading is the default; the closed vocabulary and the quote check; the parity tests and lint fence; the reading never goes to the reply writer in this release, and the later presentation step receives directives, never the label. A customer's objection (art. 21) gives the default page for good once `objected` is set on the block; the desk command that sets it is built with tailored presentation, before it is switched on, because in the shadow version every customer already gets the default page. A correction is Ben's mark, which becomes a `staff_set` signal (art. 16).                                                                         |

## Retention policy

The [compliance configuration](../../packages/compliance/README.md#configuration) owns the retention
settings and defaults. Transcript retention covers the document, call turn and case-file copy,
including amendments in an open case. Job and financial records are not swept in this release;
six years remains a working assumption for adviser review. The event record is never erased.
Retention stays off until the business enables it after review of this assessment.

## Rights of the people concerned

- **Erasure.** A verified customer request removes personal content while preserving the event log
  and records kept for legal obligations. Shared properties are protected, and work in hand,
  including an open payable checkout, prevents erasure. The
  [compliance rules](../../packages/compliance/README.md#rules-and-what-proves-them) own the command,
  permission, exclusions and verification evidence. Staff and handyman requests need adviser review.
- **Objection to marketing.** The [compliance rules](../../packages/compliance/README.md#rules-and-what-proves-them)
  own marketing consent; the [communication preference policy](../../README.md#notification-and-message-tone)
  owns interpretation of withdrawals and call-only preferences.
- **Access and rectification** are handled by hand from the desk in this release. A subject-access
  answer includes the case's customer context: its signals with the words quoted, the reading and
  Ben's marks (entry 5). A correction is Ben's mark; an objection to profiling sets `objected`
  (the command comes with tailored presentation, entry 5).

## Open before sign-off

1. Recorded-call notice wording (PRD section 11).
2. Retention periods in the compliance configuration, and the six-year keep for job and financial records.
3. The decision log's rationale rows under the retention sweep (entry 3): erasure empties them, retention does not yet.
4. Processor agreements and no-training terms (register).
5. Whether marketing must wait for consent, or the soft opt-in stands for enquiry follow-ups.
6. Stripping photo metadata on intake, and deleting Twilio's copy of each recording after the copy.
7. The privacy-notice line for customer context (entry 5): the draft wording is in
   [privacy-notice-customer-context-draft.md](privacy-notice-customer-context-draft.md). Tailored
   presentation stays off until it is signed off and live.

Reviewed by: _(nobody yet)_ · Date: _(not reviewed)_

Stripe’s missing training prohibition remains open for founder and adviser review before the live trial: obtain a prohibition, accept with justification, or limit what is sent.
